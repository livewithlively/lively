// 화면을 시험 장면대로 움직인다(#6915). 크롬과 시뮬레이터가 같은 파일을 쓴다. Playwright 의 필요한 부분만 흉내 낸다.
(() => {
  const SC = window.__SC, W = (ms) => new Promise((r) => setTimeout(r, ms));
  const vis = (e) => { if (!e.isConnected) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.ownerDocument.defaultView.getComputedStyle(e).visibility !== 'hidden' && (!e.checkVisibility || e.checkVisibility()); };
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const wins = (w = window) => { const out = [w]; for (const f of w.document.querySelectorAll('iframe')) { try { if (f.contentDocument) out.push(...wins(f.contentWindow)); } catch { /* 다른 출처 */ } } return out; };
  const ev = (w, C, type, init) => new w[C](type, { bubbles: true, cancelable: true, composed: true, view: w, ...init });
  class One {
    constructor(e) { this.e = e; }
    async isVisible() { return !!this.e && vis(this.e); }
    async boundingBox() { const r = this.e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; }
    async dispatchEvent(type, init = {}) { const w = this.e.ownerDocument.defaultView; this.e.dispatchEvent(ev(w, /^pointer/.test(type) ? 'PointerEvent' : /click|menu|mouse/.test(type) ? 'MouseEvent' : 'Event', type, init)); }
    async evaluate(fn) { return fn(this.e); }
    async click() {
      const e = this.e, w = e.ownerDocument.defaultView; e.scrollIntoView({ block: 'nearest', inline: 'nearest' }); await W(30);
      const r = e.getBoundingClientRect(), at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, detail: 1 }, hit = e.ownerDocument.elementFromPoint(at.clientX, at.clientY), t = hit && (e.contains(hit) || hit.contains(e)) && e.contains(hit) ? hit : e;
      const p = { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true };
      t.dispatchEvent(ev(w, 'PointerEvent', 'pointerdown', { ...p, buttons: 1 })); const go = t.dispatchEvent(ev(w, 'MouseEvent', 'mousedown', { ...at, buttons: 1 }));
      const f = t.closest('input,textarea,[contenteditable="true"],button,a[href],[tabindex]'); if (go && f) f.focus({ preventScroll: true });
      t.dispatchEvent(ev(w, 'PointerEvent', 'pointerup', p)); t.dispatchEvent(ev(w, 'MouseEvent', 'mouseup', at)); if (typeof t.click === 'function') t.click(); else t.dispatchEvent(ev(w, 'MouseEvent', 'click', at));
    }
    async tap() { return this.click(); }
    async pressSequentially(text) {
      const e = this.e, w = e.ownerDocument.defaultView; e.focus();
      if (e.isContentEditable) { for (const c of text) { e.ownerDocument.execCommand('insertText', false, c); await W(12); } return; }
      const set = Object.getOwnPropertyDescriptor((e.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement : w.HTMLInputElement).prototype, 'value').set;
      for (const c of text) { set.call(e, e.value + c); e.dispatchEvent(new w.InputEvent('input', { bubbles: true, data: c, inputType: 'insertText' })); await W(12); }
    }
    async setInputFiles(list) { const d = new DataTransfer(); for (const f of list) d.items.add(new File([f.buffer], f.name, { type: f.mimeType })); this.e.files = d.files; this.e.dispatchEvent(new Event('change', { bubbles: true })); }
  }
  class Loc {
    constructor(w, sel, has) { const m = /^(.*?)\s*>>\s*nth=(\d+)$/.exec(sel); this.w = w; this.sel = m ? m[1] : sel; this.i = m ? +m[2] : -1; this.has = has; }
    list() { let a = [...this.w.document.querySelectorAll(this.sel)]; if (this.has) { const t = norm(this.has); a = a.filter((e) => norm(e.innerText ?? e.textContent).includes(t)); } return this.i >= 0 ? a.slice(this.i, this.i + 1) : a; }
    filter(o) { return new Loc(this.w, this.sel, o.hasText); }
    async count() { return this.list().length; }
    nth(i) { return new One(this.list()[i]); }
    first() { return this.nth(0); }
  }
  const frame = (w) => ({ w, locator: (s) => new Loc(w, s), evaluate: async (fn, a) => fn(a) });
  const page = { __miss: [], waitForTimeout: W, evaluate: async (fn, a) => fn(a), locator: (s) => new Loc(window, s), mouse: { move: async () => {} },
    keyboard: { press: async (k) => { for (const t of ['keydown', 'keyup']) (document.activeElement || document.body).dispatchEvent(new KeyboardEvent(t, { key: k, code: k, bubbles: true, cancelable: true })); } } };
  let fr = new Map(); const wrap = (w) => { if (!fr.has(w)) fr.set(w, frame(w)); return fr.get(w); };
  page.mainFrame = () => wrap(window); page.frames = () => wins().map(wrap);
  // 배치 비교용 — 보이는 글과 단추의 자리(바깥 창 좌표).
  const boxes = () => { const out = []; const walk = (w, ox, oy, clip) => { const d = w.document, H = w.innerHeight, X = w.innerWidth;
      const it = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT); const rg = d.createRange();
      for (let n; (n = it.nextNode());) { const t = n.data.replace(/\s+/g, ' ').trim(); if (!t) continue; const p = n.parentElement; if (!p || /^(SCRIPT|STYLE|NOSCRIPT|TITLE)$/.test(p.tagName) || !vis(p) || (p.checkVisibility && !p.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) continue;
        rg.selectNodeContents(n); const r = rg.getBoundingClientRect(); if (r.width < 1 || r.bottom <= 0 || r.top >= H || r.right <= 0 || r.left >= X) continue;
        const c = w.getComputedStyle(p); out.push([t.slice(0, 40), +(r.left + ox).toFixed(1), +(r.top + oy).toFixed(1), +r.width.toFixed(1), +r.height.toFixed(1), c.fontSize, c.fontWeight, c.color, String(p.className?.baseVal ?? p.className).slice(0, 40)]); }
      for (const e of d.querySelectorAll('button,input,select,textarea,svg,img')) { if (!vis(e)) continue; const r = e.getBoundingClientRect(); if (r.bottom <= 0 || r.top >= H || r.right <= 0 || r.left >= X) continue; out.push(['<' + e.tagName.toLowerCase() + '>', +(r.left + ox).toFixed(1), +(r.top + oy).toFixed(1), +r.width.toFixed(1), +r.height.toFixed(1), '', '', '', String(e.className?.baseVal ?? e.className).slice(0, 40)]); }
      for (const f of d.querySelectorAll('iframe')) { try { if (vis(f) && f.contentDocument?.body) { const r = f.getBoundingClientRect(); walk(f.contentWindow, ox + r.left + f.clientLeft, oy + r.top + f.clientTop); } } catch { /* 다른 출처 */ } } };
    walk(window, 0, 0); return out; };
  const env = () => { const e = document.createElement('div'); e.style.cssText = 'position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)'; document.body.append(e); const c = getComputedStyle(e), r = [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft].map(parseFloat); e.remove(); return r; };
  const post = (p, b) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).catch(() => {});
  const taps = []; window.addEventListener('pointerdown', (e) => taps.push([Math.round(e.clientX), Math.round(e.clientY)]), true);
  const errs = []; window.addEventListener('error', (e) => errs.push(String(e.message).slice(0, 200)));
  let detail = null; window.addEventListener('lively:native-phone-ready', (e) => { detail = e.detail; });
  const report = async (phase, fail) => { await document.fonts.ready; await post('/__ctl/done', { n: SC.n, id: SC.id, phase, fail, miss: page.__miss, errs, w: innerWidth, h: innerHeight, dpr: devicePixelRatio, env: env(), taps, html: document.documentElement.className, native: detail, ua: navigator.userAgent, boxes: boxes() }); };
  const run = async () => {
    while (document.readyState !== 'complete') await W(50);
    const s = window.__scenes.find((x) => x.id === SC.id); await W(s?.term ? 2600 : 1900);
    try { if (s?.steps) await s.steps(page); await W(700); await report('done'); } catch (e) { await report('done', String(e && e.message || e)); }
  };
  const wait = async () => { for (;;) { try { const r = await fetch('/__ctl/next?n=' + SC.n); if (r.status === 200) { const j = await r.json(); if (j.report) { await report(j.report); await W(200); continue; } if (j.url) { history.replaceState(null, '', j.url); location.reload(); return; } } } catch { await W(500); } await W(100); } };
  window.addEventListener('DOMContentLoaded', () => { if (SC.id) void run(); void wait(); });
})();
