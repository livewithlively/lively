// 「애자일」 앱(#5975)의 화면 틀 · 스크럼 · 회고(#5918).
//  원준이 만든 «스크럼 · 회고» 앱(앱 저장소 scrum-retro)의 화면과 손맛을 그대로 옮겨 왔다 — 원준 2026-12-09
//  «애자일 앱 UI 를 싹 내가 만든 스크럼/회고 앱으로 갈아줘. 계획 칸도 같은 디자인 시스템으로».
//  달라진 것은 밑바닥뿐이다: 그 앱의 표(scrums · retros · people) 대신 에이전트 기록의 도구(server/plan.ts)을 읽고 쓴다 —
//  스크럼은 사람 × 날, 회고는 사람 × 주기(plan_cycle). 줄은 기록의 줄(번호 · 끝냄 · 처음 계획한 날 · 계획 항목)이다.
//
//  화면(주소가 정본 — 들머리는 app.ts)
//   · 페이지 넷: 계획 · 스크럼 · 회고 · 백로그(크게, 맨 위). 계획 · 백로그는 app.ts 가 이 틀 안의 #aj-planView · #aj-backlogView 에 그린다.
//   · 스크럼: 팀 보기(요일별 · 일 이어 보기) / 내 스크럼 쓰기(직전 영업일 → 오늘 두 칸, 슬랙 형식 복사, 내 한 주, 지난주와 견주기).
//   · 회고: 팀 회고(Keep · Problem · Try 세 칸) / 내 회고 쓰기(지난 회고의 Try · 이 주기에 끝낸 일). 주기를 옮겨 본다.
//  같은 일 알아보기 · 붙여 넣은 글 읽기 · 슬랙 글 만들기는 shared/model.ts(규칙 — AI 를 쓰지 않는다).
//  CSS 는 agile.css — 모든 이름에 aj- 가 붙는다(h() 가 붙인다). 색은 3판 토큰만.
/* eslint-disable @typescript-eslint/no-explicit-any, no-var */
import { api as netApi, deviceStore, loadPeopleAvatars, onPeopleChanged, personDisplayName, personFace, state } from '@lively/shell';
import { toast as shellToast, touchOnly, touchText } from '@lively/ui';
import { scrumSlackControls } from './slack-publish.js';
import {
  C_SIM, KPT_SECS, SIM,
  addDays, bizBetween, itemOfLine, linesOfItems, mondayOf, parseLines, prevBusinessDay, retroSlackHtml, retroSlackText, scrumParts, scrumSlackHtml, scrumSlackText, simText, slackScrumRows, weekDays,
  type Cycle, type SlackMsg,
} from '../shared/model.js';


const doc: any = document;
var COARSE = matchMedia('(pointer: coarse)');
var FIELD_SIZING = !!(window.CSS && CSS.supports && CSS.supports('field-sizing', 'content'));
var IS_MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
var KM = IS_MAC ? '⌘' : 'Ctrl+';
var KA = IS_MAC ? '⌥' : 'Alt+';

// ───────── 도우미
function $(s: string, r?: any): any { return (r || P.page).querySelector(s); }
function h(tag: string, a?: any, ..._kids: any[]): any {
  var el: any = doc.createElement(tag), k, v;
  if (a) for (k in a) {
    v = a[k];
    if (v == null || v === false) continue;
    if (k === 'class') el.className = pfx(v);
    else if (k === 'id') el.id = 'aj-' + v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);
  return el;
}
function add(el: any, c: any): void {
  if (c == null || c === false) return;
  if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); return; }
  el.appendChild(typeof c === 'string' || typeof c === 'number' ? doc.createTextNode(String(c)) : c);
}
var ICON: any = {
  check: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.6 8.3l2.8 2.8 6-6.1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  left: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5L7 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  right: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5L13 10l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  more: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="4.5" cy="10" r="1.6"/><circle cx="10" cy="10" r="1.6"/><circle cx="15.5" cy="10" r="1.6"/></svg>',
  carry: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3.5v3.2A2.8 2.8 0 0 0 5.8 9.5H13M10 6.5l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  arrow: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.8 8h10M9.3 4.5 12.8 8l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  plus: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  copy: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.2" y="5.2" width="8" height="8" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.8 3.6A1.6 1.6 0 0 0 9.2 2.4H4.2a1.8 1.8 0 0 0-1.8 1.8v5a1.6 1.6 0 0 0 1.2 1.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
};
function uid() { return Math.random().toString(36).slice(2, 10); }
function pad(n?: any) { return (n < 10 ? '0' : '') + n; }
function keyOf(d?: any) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function dateOf(k?: any) { var p = String(k).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
function dow(k?: any) { return (dateOf(k).getDay() + 6) % 7; }
function todayKey() { return keyOf(new Date()); }
var DOW: any = ['월', '화', '수', '목', '금', '토', '일'];
function md(k?: any) { var d = dateOf(k); return (d.getMonth() + 1) + '/' + d.getDate(); }
function mdw(k?: any) { return md(k) + ' (' + DOW[dow(k)] + ')'; }
function mdLong(k?: any) { var d = dateOf(k); return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + DOW[dow(k)] + ')'; }
function weekName(mon?: any) { var thu = dateOf(addDays(mon, 3)); return (thu.getMonth() + 1) + '월 ' + Math.ceil(thu.getDate() / 7) + '주'; }
function hhmm(iso?: any) { var d = new Date(iso); return isNaN(+d) ? '' : pad(d.getHours()) + ':' + pad(d.getMinutes()); }
function norm(t?: any) { return String(t || '').replace(/\s+/g, ' ').trim().toLowerCase(); }


// ───────── 상태
function scrumOf(m?: any, day?: any) { for (var i: any = 0; i < S.scrums.length; i++) { var r = S.scrums[i]; if (r.member === m && r.day === day) return r; } return null; }
function retroOf(m?: any, wk?: any) { for (var i: any = 0; i < S.retros.length; i++) { var r = S.retros[i]; if (r.member === m && r.week === wk) return r; } return null; }
function isMe(m?: any) { return !!S.me && m === S.me.id; }

// 얼굴 — 워크스페이스 얼굴 명부(lively.people)를 그대로 칠한다. 라이블리가 다 계산한 얼굴(사진 · 또는 글자 + 색)이라
//  워크스페이스 화면과 늘 같고, 누가 프로필을 고치면 onPeopleChange 로 새 명부가 와서 그 자리에서 다시 칠한다.
//  명부를 못 받는 옛 라이블리에서만 아래 규칙(web/lib/avatar.ts 와 같다)과 people 표에 적어 둔 값으로 그린다.
// 명부가 바뀌면(누가 프로필을 고쳤다) 떠 있는 얼굴만 그 자리에서 다시 칠한다 — 쓰던 글이 날아가지 않게 화면 전체를 다시 그리지 않는다.
//  이름이 바뀐 사람이 있으면, 글을 쓰는 중이 아닐 때만 화면을 다시 그린다(쓰는 중이면 다음 새로 읽기에 맞춰진다).

// 글을 그린다 — 맨 앞 (태그)는 칩, 주소는 링크
function richText(t?: any) {
  var frag = doc.createDocumentFragment(), s = String(t), m, n: any = 0, w: any = null;
  while (n < 3 && (m = /^\s*[(\[]([^()\[\]]{1,12})[)\]]\s*/.exec(s)) && m[0].length < s.length) { frag.appendChild(h('span', { class: 'tag' }, m[1])); s = s.slice(m[0].length); n++; }
  var wm = /\s*,?\s*(?:\(\s*w\/\s*([^()]{1,16}?)\s*\)|\bw\/\s*([가-힣A-Za-z]{1,8}))\s*$/i.exec(s);
  if (wm && wm.index > 0) { w = (wm[1] || wm[2]).replace(/\s+/g, ' '); s = s.slice(0, wm.index); }
  var re = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g, last: any = 0, mm;
  while ((mm = re.exec(s))) {
    if (mm.index > last) frag.appendChild(doc.createTextNode(s.slice(last, mm.index)));
    var url = mm[0];
    frag.appendChild(h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)));
    last = mm.index + url.length;
  }
  if (last < s.length) frag.appendChild(doc.createTextNode(s.slice(last)));
  if (w) frag.appendChild(h('span', { class: 'with', title: w + ' 님과 함께' }, 'w/ ' + w));
  return frag;
}

// ───────── 알림 띠 · 복사
// html 을 주면 서식 글(HTML)도 함께 넣는다 — 슬랙 · 노션 · 구글 문서는 서식 글을 읽어 굵은 제목 · 글머리 목록으로 붙인다.
//  서식을 못 읽는 곳(메모장 · 카톡 등)에는 보통 글(text)이 붙는다.
function copyText(text?: any, html?: any) {
  function done(ok?: any) { toast(ok ? '복사했습니다.' : '복사하지 못했습니다. 글을 골라 직접 복사해 주세요.'); }
  function fallback() {
    var ta = h('textarea', { style: 'position:fixed;top:-1000px;left:0;opacity:0', 'aria-hidden': 'true' });
    function onCopy(e?: any) { if (!e.clipboardData) return; e.clipboardData.setData('text/plain', text); if (html) e.clipboardData.setData('text/html', html); e.preventDefault(); }
    ta.value = text; doc.body.appendChild(ta); ta.select();
    doc.addEventListener('copy', onCopy, true);
    var ok = false; try { ok = doc.execCommand('copy'); } catch (e) { ok = false; }
    doc.removeEventListener('copy', onCopy, true);
    ta.remove();
    done(ok);
  }
  // 라이블리 안 srcdoc 프레임은 clipboard-write 권한이 없다 — 막혀 있으면 부르지 않고 바로 옛 방식으로(콘솔 오류 없이)
  var pol = doc.permissionsPolicy || doc.featurePolicy, allowed = true, cb = navigator.clipboard;
  try { if (pol && pol.allowsFeature) allowed = pol.allowsFeature('clipboard-write'); } catch (e) { allowed = true; }
  if (!allowed || !cb) return fallback();
  if (html && cb.write && typeof ClipboardItem === 'function') {
    var item;
    try { item = new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) }); } catch (e) { return fallback(); }
    cb.write([item]).then(function () { done(true); }, fallback);
  } else if (cb.writeText) cb.writeText(text).then(function () { done(true); }, fallback);
  else fallback();
}
// 윗줄마다 그 밑 세부 항목을 묶는다(윗줄 없이 시작한 세부 항목은 윗줄로 본다)
// «직전 영업일 한 일» 은 끝낸 일의 제목만 적는다(세부 항목은 그날 «오늘 할 일» 에 이미 적었다 — 팀이 슬랙에 쓰던 꼴)
// 보통 글 — 제목 줄, «• 할 일», 세부 항목은 «    ◦ », 칸 사이는 빈 줄
// 서식 글 — 슬랙에 붙여 넣으면 굵은 제목과 글머리 목록(세부 항목은 한 단 들여서)으로 보인다
var KPT = KPT_SECS;
// 회고는 팀 템플릿 꼴 그대로 — «• Keep — 계속 유지할 것» 아래에 한 단 들여서 적은 것

// ───────── 요청 시간 제한(#6578) — 답이 오지 않는 요청 하나가 화면을 멈추지 않게, 이 화면의 읽기와 스크럼 · 회고 저장에만 건다.
//  잠자기 · 네트워크 전환 뒤 fetch 가 끝나지 않으면 저장 줄(chains)이 영원히 기다리고 refresh() 는 «쓰는 중» 이라 받은 값을 계속 버렸다.
//  정해진 시간이 지나면 요청을 끊고(abort) 실패로 처리한다. 끊는 것을 fetch 가 듣지 않아도 시간이 되면 실패가 된다(race).
//  ⚠ 이 화면의 다른 쓰기(주기 만들기 등)에는 걸지 않는다 — 다시 보내면 두 번 쓰일 수 있다. 저장은 op_key 로 다시 보내므로 안전하다(아래).
var READ_MS = 15000, WRITE_MS = 20000;
function timed(path: string, opts: any, ms: number): Promise<any> {
  var ctl = typeof AbortController === 'function' ? new AbortController() : null, t: any = 0;
  var call = netApi(path, Object.assign({}, opts, ctl && !opts.signal ? { signal: ctl.signal } : {}));
  call.catch(function () { /* 시간이 지난 뒤의 실패는 아래 race 가 이미 냈다 */ });
  var limit = new Promise(function (_, reject) {
    t = setTimeout(function () { if (ctl) ctl.abort(); var e: any = new Error('응답이 오지 않습니다.'); e.timeout = true; reject(e); }, ms);
  });
  return Promise.race([call, limit]).finally(function () { clearTimeout(t); });
}
/** 이 화면의 읽기 — 시간 제한이 붙는다. 쓰기(POST 등)는 그대로 보낸다(위 ⚠). */
function api(path: string, opts?: any): Promise<any> {
  var o = opts || {};
  return String(o.method || 'GET').toUpperCase() === 'GET' ? timed(path, o, READ_MS) : netApi(path, o);
}
function newOpKey(): string { return 'agile-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }
/** 서버에 닿았는지 모르는 실패 — 시간 초과 · 네트워크 · 5xx · 같은 열쇠가 처리 중(409 retry). 이때는 같은 몸통을 같은 열쇠로 다시 보낸다. */
function unsure(err: any): boolean {
  return !!(err && (err.timeout || !err.status || err.status >= 500 || (err.status === 409 && err.body && err.body.retry)));
}

// ───────── 저장(묶어서 · 줄 세워서 · 실패하면 다시)
//  #6578 — 보낸 저장이 서버에 닿았는지 모르게 끝나면(unsure) 그 저장을 **몸통 · 열쇠(op_key) 그대로** 먼저 다시 보낸다(pend[key].exact).
//   서버는 같은 열쇠의 두 번째 호출에 처음의 응답(줄 번호)을 돌려주고 다시 쓰지 않으므로 줄이 두 번 들어가지 않고,
//   늦게 도착한 처음 요청도 열쇠가 이미 쓰였으니 새 저장을 덮지 못한다. 그 사이 고친 것은 later[key] 에 모았다가 그 뒤에 새 열쇠로 보낸다.
var pend: any = {}, later: any = {}, flying: any = {}, chains: any = {}, flushT: any = {}, writeEpoch: any = 0, flyingN: any = 0, failN: any = 0;
function keyFor(table?: any, match?: any) { return table + '|' + JSON.stringify(match); }
function findRow(table?: any, match?: any) {
  var rows = localRows(table);
  for (var i: any = 0; i < rows.length; i++) { var r = rows[i], ok = true; for (var k in match) if (r[k] !== match[k]) { ok = false; break; } if (ok) return r; }
  return null;
}
function applyLocal(table?: any, match?: any, fields?: any) {
  var r = findRow(table, match);
  if (!r) { r = Object.assign({ id: null }, match); localRows(table).unshift(r); }
  Object.assign(r, fields);
  return r;
}
function queueSave(table?: any, match?: any, fields?: any, delay?: any) {
  var key = keyFor(table, match);
  var cur = pend[key];
  noteBase(key, table, match, fields);
  if (cur && cur.exact) later[key] = { table: table, match: match, fields: Object.assign({}, later[key] && later[key].fields, fields) };
  else pend[key] = { table: table, match: match, fields: Object.assign({}, cur && cur.fields, fields) };
  applyLocal(table, match, fields);
  keepDrafts();
  clearTimeout(flushT[key]);
  flushT[key] = setTimeout(function () { flush(key); }, delay == null ? 550 : delay);
  setSaveState();
}
function hasPending(table?: any, match?: any) { var k = keyFor(table, match); return !!(pend[k] || later[k] || flying[k]); }
function flush(key?: any, keepalive?: boolean) {
  clearTimeout(flushT[key]); delete flushT[key];
  var prev = chains[key] || Promise.resolve();
  var next = prev.then(function () { return doFlush(key, keepalive); });
  chains[key] = next.catch(function () {});
  return next;
}
function flushAll(keepalive?: boolean) { Object.keys(pend).forEach(function (k) { flush(k, keepalive === true); }); }
function doFlush(key?: any, keepalive?: boolean) {
  var p = pend[key]; if (!p) return Promise.resolve();
  if (!p.op) p.op = newOpKey();
  if (p.ver === undefined) p.ver = verFor(key, p);
  delete pend[key]; flying[key] = p; flyingN++;
  setSaveState();
  return upsert(p.table, p.match, p.fields, p.op, keepalive, p.ver).then(function (res: any) {
    delete flying[key]; flyingN--; writeEpoch++; failN = 0;
    //  보던 판을 옮긴다 — 보낸 글은 칸에서 온 것이라 칸은 이제 이 판 위에 있다. 합쳐 보낸 것(merged)은 칸이 그 글을 아직 모르므로 판은 옮기지 않는다(다음 저장도 다시 합친다).
    //  다만 보던 글은 합칠 때의 내 글(mine)로 옮긴다 — 그 글은 이미 서버에 있으니, 같은 칸에서 계속 쓰면 그것을 고친 것이지 남이 더한 줄이 아니다.
    //  보던 글을 그대로 두면 쓰다 만 글이 «보던 글에 없던 줄» 로 남아 고칠 때마다 한 줄씩 쌓였다.
    if (!p.merged && res && res.updated_at) { syncPt[key] = { ver: String(res.updated_at), fields: Object.assign({}, syncPt[key] && syncPt[key].fields, p.fields) }; delete mergeSaid[key]; }
    //  합쳐 보낸 것 — 칸은 여전히 옛 판 위에 있지만 칸의 글은 보낸 그대로(mine)다. 다음 저장의 보던 글을 그것으로 옮겨야 칸에서 고친 줄이 옛 줄과 둘로 남지 않는다.
    if (p.merged) syncPt[key] = { ver: p.syncVer, fields: Object.assign({}, syncPt[key] && syncPt[key].fields, p.mine) };
    if (!pend[key] && !later[key]) { restoredDrafts[key] = 1; delete staleN[key]; }   // 확인된 글 — 기기에 남은 옛 것을 되살리지 않는다
    var nx = later[key]; delete later[key];
    if (nx) { pend[key] = { table: nx.table, match: nx.match, fields: Object.assign({}, nx.fields, pend[key] && pend[key].fields) }; flush(key); }   // pend 가 later 보다 새것이다
    savedBase(key, p.fields);
    keepDrafts();
    setSaveState();
  }, function (err) {
    if (err && err.status === 409 && err.body && err.body.code === 'stale') return mergeStale(key, p);   // 다시 읽어 합칠 때까지 flying 에 둔다(그 사이 refresh 가 칸 · 보던 판을 옮기지 않게)
    delete flying[key]; flyingN--; failN++;
    var now = pend[key];
    if (err && err.status === 400 && err.body && err.body.code === 'unknown_input' && p.ver !== undefined) {
      //  보던 판을 모르는 옛 서버 — 확인 없이(종전처럼) 곧바로 다시 보낸다. 입력 검사에서 막혀 아무것도 쓰이지 않았다.
      noBaseCheck = true; failN = Math.max(0, failN - 1);
      var held = later[key]; delete later[key];   // 같은 열쇠 다시 보내기 동안 뒤로 미룬 글도 함께 — 남기면 다음 성공 뒤에 새 글을 덮는다
      pend[key] = { table: p.table, match: p.match, fields: Object.assign({}, p.fields, held && held.fields, now && now.fields) };
      flush(key);
      return;
    }
    if (unsure(err)) {
      //  닿았는지 모른다 — 같은 몸통 · 같은 열쇠로 먼저 다시. 그 사이 고친 것은 뒤로(later).
      if (now) later[key] = { table: now.table, match: now.match, fields: Object.assign({}, later[key] && later[key].fields, now.fields) };
      pend[key] = { table: p.table, match: p.match, fields: p.fields, op: p.op, ver: p.ver, merged: p.merged, mine: p.mine, syncVer: p.syncVer, exact: true };
    } else {
      //  서버가 거절했다(쓰지 않았다) — 그 사이 고친 것과 합쳐 새 열쇠로 다시. 합쳐 보낸 것이면 합치기 전의 내 글로(다음 저장이 다시 합친다 — 합친 글에 든 남의 줄을 내 줄로 여기지 않게).
      //  뒤로 미룬 글(later)도 여기서 합친다 — 남겨 두면 그 뒤 새 글의 저장이 성공할 때 더 옛 글로 다시 보내져 새 글을 덮는다.
      var held2 = later[key]; delete later[key];
      pend[key] = { table: p.table, match: p.match, fields: Object.assign({}, p.mine || p.fields, held2 && held2.fields, now && now.fields) };
    }
    keepDrafts();
    setSaveState(err);
    clearTimeout(flushT[key]);
    flushT[key] = setTimeout(function () { flush(key); }, Math.min(30000, 2000 * Math.pow(2, Math.min(failN, 4))));
  });
}

// ───────── 저장하지 못한 글을 기기에 둔다(#6578) — 서버가 저장을 확인할 때까지. 앱을 껐다 켜면 되살려 저장한다.
//  열쇠는 워크스페이스별(deviceStore), 안은 사람별({ [member]: { [저장 열쇠]: {table, match, fields, base} } }).
//  base = 고치기 시작할 때 서버에 있던 그 칸의 글. 되살릴 때 서버 글이 base 그대로면 내 글을 보내고, 이미 내 글이면 지우고,
//  둘 다 아니면(그 사이 다른 곳에서 고쳤다) 줄을 합쳐(서버 줄 + 서버에 없는 내 줄) 보낸다 — 어느 쪽도 조용히 잃지 않는다.
var DRAFT_STORE = deviceStore('lively_agile_drafts');
var bases: any = {}, restoredDrafts: any = {};
function draftTable(table: string): boolean { return table === 'scrums' || table === 'retros'; }
function noteBase(key: string, table: string, match: any, fields: any): void {
  if (!draftTable(table)) return;
  var b = bases[key] || (bases[key] = {}), r = findRow(table, match) || {};
  Object.keys(fields || {}).forEach(function (f) { if (!(f in b)) b[f] = r[f] == null ? '' : r[f]; });
}
function savedBase(key: string, fields: any): void {
  if (!pend[key] && !later[key] && !flying[key]) { delete bases[key]; return; }
  var b = bases[key] || (bases[key] = {});
  Object.keys(fields || {}).forEach(function (f) { b[f] = fields[f]; });
}
function readDrafts(): any { try { var v = JSON.parse(localStorage.getItem(DRAFT_STORE) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { return {}; } }
function keepDrafts(): void {
  if (!S.me || !S.me.id) return;
  var all = readDrafts(), mine: any = {};
  [flying, pend, later].forEach(function (src) {
    Object.keys(src).forEach(function (k) {
      var p = src[k]; if (!draftTable(p.table)) return;
      var d = mine[k] || (mine[k] = { table: p.table, match: p.match, fields: {}, base: bases[k] || {} });
      Object.assign(d.fields, p.fields);
    });
  });
  // 아직 되살리지 않은 글(읽은 범위 밖의 날 등)은 그대로 둔다
  var old = all[S.me.id] || {};
  Object.keys(old).forEach(function (k) { if (!restoredDrafts[k] && !mine[k]) mine[k] = old[k]; });
  if (Object.keys(mine).length) all[S.me.id] = mine; else delete all[S.me.id];
  try { if (Object.keys(all).length) localStorage.setItem(DRAFT_STORE, JSON.stringify(all)); else localStorage.removeItem(DRAFT_STORE); } catch (e) { /* 저장 칸이 없으면 이번 화면에서만 다시 시도한다 */ }
}
function sameText(f: string, a: any, b: any): boolean {
  if (f === 'note') return String(a || '').trim() === String(b || '').trim();
  return cdump(parseItems(a)) === cdump(parseItems(b));
}
/** 서버 글과 내 글을 합친다 — 서버 줄을 그대로 두고, 서버에 없는 내 줄을 뒤에 붙인다(그 줄의 옛 번호는 뗀다). */
function mergeText(f: string, server: any, mine: any): any {
  if (f === 'note') { var a = String(server || '').trim(), b = String(mine || '').trim(); return !a ? b : !b || a.indexOf(b) >= 0 ? a : a + '\n' + b; }
  var srv = parseItems(server), have: any = {};
  srv.forEach(function (x) { have[x.t.trim()] = 1; });
  parseItems(mine).forEach(function (x) { if (!have[x.t.trim()]) { have[x.t.trim()] = 1; srv.push({ t: x.t, l: x.l, d: x.d, c: x.c, pi: x.pi, cf: null, id: null, k: uid() }); } });
  return dumpItems(srv);
}
// ───────── 보던 판(#6578 F) — 스크럼 저장에 «이 칸이 보고 있던 그날의 판(updated_at)» 을 싣는다(base_updated_at).
//  plan · extra 는 통째로 맞추기라, 옛 화면에서 한 글자만 고쳐도 그 사이 다른 곳(세션 · 다른 창)에서 더한 줄이 지워졌다.
//  판이 다르면 서버는 쓰지 않고 stale 로 답하고, 화면은 그날을 다시 읽어 세 갈래로 합친 뒤(보던 글 · 내 글 · 서버 글) 다시 보낸다.
//  syncPt[key] = 칸의 글이 서 있는 판과 그때의 글. 다시 읽기는 그 칸을 쓰고 있지 않고 보낼 것도 없을 때만 옮긴다(쓰는 칸은 다시 읽은 글로 바뀌지 않는다).
var syncPt: any = {}, lastWs: Array<[string, string]> = [], noBaseCheck = false, mergeSaid: any = {}, staleN: any = {};
function editingDay(day: string): boolean {
  var a = doc.activeElement;
  return !!(compose && compose.el && a && compose.el.contains(a) && (compose.day === day || compose.pd === day));
}
function verFor(key: string, p: any): string | undefined {
  if (p.table !== 'scrums' || noBaseCheck) return undefined;
  if (syncPt[key]) return syncPt[key].ver;
  var d = p.match.day;   // 읽은 범위 안인데 줄이 없던 날 = 아직 없던 날('')
  return lastWs.some(function (w) { return d >= w[0] && d <= w[1]; }) ? 'none' : undefined;   // 'none' = 아직 없던 날(REST 는 빈 글자를 버린다)
}
function noteSyncPts(): void {
  if (!S.me) return;
  S.scrums.forEach(function (r: any) {
    if (String(r.member) !== String(S.me.id)) return;
    var key = keyFor('scrums', { member: r.member, day: r.day });
    if (pend[key] || later[key] || flying[key] || editingDay(r.day)) return;
    syncPt[key] = { ver: r.ver || 'none', fields: { plan: r.plan, extra: r.extra, note: r.note } };
    delete mergeSaid[key];
  });
}
/** 세 갈래 합치기 — 서버 글을 바탕으로, 보던 글에 있었는데 내가 지운 줄은 빼고, 내가 더한 줄은 붙인다(base 가 없으면 서버 줄 + 서버에 없는 내 줄). */
function merge3(f: string, base: any, mine: any, server: any): any {
  if (f === 'note') { var b0 = String(base || '').trim(), m0 = String(mine || '').trim(), s0 = String(server || '').trim(); return m0 === b0 ? s0 : s0 === b0 ? m0 : mergeText(f, s0, m0); }
  var inBase: any = {}, inMine: any = {}, inSrv: any = {};
  var attrs = function (x: any) { return JSON.stringify([x.l ? 1 : 0, !!x.d, x.c || null, x.pi || null]); };
  parseItems(base).forEach(function (x) { inBase[x.t.trim()] = x; });
  var my = parseItems(mine); my.forEach(function (x) { inMine[x.t.trim()] = x; });
  var gone: any = {};   // 내가 지우거나 고친 서버 줄의 번호 — 고친 줄은 그 번호를 이어받아 제자리에서 고친다
  var out = parseItems(server).filter(function (x) {
    var t = x.t.trim(), b = inBase[t], m = inMine[t];
    inSrv[t] = 1;
    if (b && !m) { if (x.id) gone[x.id] = 1; return false; }
    //  같은 줄의 끝냄 · 들여쓰기 · 이어진 항목 — 서버가 보던 그대로면 내가 바꾼 것을 따른다
    if (b && m && attrs(x) === attrs(b)) { x.l = m.l; x.d = m.d; x.c = m.c; x.pi = m.pi; }
    return true;
  });
  my.forEach(function (x, i) {
    var t = x.t.trim(); if (inSrv[t] || inBase[t]) return;
    inSrv[t] = 1;
    var at = 0;   // 내 글에서 바로 앞에 있던 줄 뒤에 둔다(고친 줄이 맨 끝으로 가지 않게)
    for (var j = i - 1; j >= 0; j--) { var pt = my[j].t.trim(), ix = out.findIndex(function (o) { return o.t.trim() === pt; }); if (ix >= 0) { at = ix + 1; break; } }
    var reuse = x.id && gone[x.id] ? x.id : null; if (reuse) delete gone[reuse];
    out.splice(at, 0, { t: x.t, l: x.l, d: x.d, c: x.c, pi: x.pi, cf: x.cf, id: reuse, k: reuse ? x.k : uid() });
  });
  return dumpItems(out);
}
/** stale — 그날을 다시 읽어 합치고 곧바로 다시 보낸다. 칸이 아직 그 글을 모르므로 보던 판은 그대로 둔다(다음 저장도 다시 합친다). */
function mergeStale(key: string, p: any): Promise<void> {
  var d = p.match.day;
  var base = (syncPt[key] && syncPt[key].fields) || {}, syncVer = p.merged ? p.syncVer : p.ver;   // 보낼 때의 보던 판 — 읽는 사이 refresh 가 옮겨도 이것으로 합친다
  return api(`/api/ui/record/scrum?from=${d}&to=${d}&owner=me`).then(function (res: any) {
    delete flying[key]; flyingN--;
    var e = ((res && res.entries) || []).filter(function (x: any) { return x && x.day === d; })[0] || null;
    var srv: any = { plan: e ? itemsJson(e.plan) : '[]', extra: e ? itemsJson(e.extra) : '[]', note: (e && e.note_md) || '' };
    var nx = later[key]; delete later[key];
    //  내 글 = 칸의 글(합쳐 보낸 것이 다시 stale 이면 합치기 전의 내 글 — 합친 글에 든 남의 줄을 내 줄로 여기지 않게)
    var mine = Object.assign({}, p.merged ? p.mine : p.fields, nx && nx.fields, pend[key] && pend[key].fields), out: any = {};
    Object.keys(mine).forEach(function (f) { out[f] = merge3(f, base[f], mine[f], srv[f]); });
    pend[key] = { table: p.table, match: p.match, fields: out, ver: (e && e.updated_at) ? String(e.updated_at) : 'none', merged: true, mine: mine, syncVer: syncVer };
    applyLocal(p.table, p.match, out);
    keepDrafts();
    if (!mergeSaid[key]) { mergeSaid[key] = 1; toast('다른 곳에서 바뀐 글과 합쳐 저장합니다.'); }
    //  거듭 stale 이면(서로 어긋난 채 도는 것) 늦춰 가며 다시 — 요청이 쏟아지지 않게
    staleN[key] = (staleN[key] || 0) + 1;
    if (staleN[key] <= 3) flush(key);
    else { clearTimeout(flushT[key]); flushT[key] = setTimeout(function () { flush(key); }, Math.min(30000, 2000 * Math.pow(2, Math.min(staleN[key] - 3, 4)))); setSaveState({}); }
  }, function (err: any) {
    delete flying[key]; flyingN--; failN++;
    var now = pend[key], held = later[key]; delete later[key];   // 뒤로 미룬 글도 함께(doFlush 의 거절 가지와 같은 까닭)
    pend[key] = { table: p.table, match: p.match, fields: Object.assign({}, p.mine || p.fields, held && held.fields, now && now.fields) };   // 다시 읽지 못했다 — 내 글로 두고 다시(위와 같은 까닭)
    setSaveState(err);
    clearTimeout(flushT[key]);
    flushT[key] = setTimeout(function () { flush(key); }, Math.min(30000, 2000 * Math.pow(2, Math.min(failN, 4))));
  });
}
/** 읽은 범위 안의 저장하지 못한 글을 되살린다 — refresh 가 서버 글을 받은 뒤 부른다. */
function restoreDrafts(ws: Array<[string, string]>): void {
  if (!S.me || !S.me.id) return;
  var mine = readDrafts()[S.me.id]; if (!mine) return;
  var merged = 0;
  Object.keys(mine).forEach(function (key) {
    var d = mine[key];
    if (restoredDrafts[key] || !d || !draftTable(d.table) || !d.match || String(d.match.member) !== String(S.me.id)) return;
    var inView = d.table === 'scrums' ? ws.some(function (w) { return d.match.day >= w[0] && d.match.day <= w[1]; }) : !!(S.cycle && d.match.week === 'c' + S.cycle.id);
    if (!inView) return;
    restoredDrafts[key] = 1;
    if (pend[key] || later[key] || flying[key]) return;   // 이 화면이 이미 그 글을 다루고 있다
    var r = findRow(d.table, d.match) || {}, out: any = {}, n = 0, conflict = false;
    Object.keys(d.fields || {}).forEach(function (f) {
      if (sameText(f, r[f], d.fields[f])) return;
      var base = d.base && f in d.base ? d.base[f] : undefined;
      if (base !== undefined && sameText(f, r[f], base)) out[f] = d.fields[f];
      else { out[f] = merge3(f, base, d.fields[f], r[f]); conflict = true; }
      n++;
    });
    if (!n) return;
    bases[key] = {}; Object.keys(out).forEach(function (f) { bases[key][f] = r[f] == null ? '' : r[f]; });
    pend[key] = { table: d.table, match: d.match, fields: out };
    applyLocal(d.table, d.match, out);
    if (conflict) merged++;
    flush(key);
  });
  keepDrafts();
  if (merged) toast('저장하지 못했던 글을 되살려 서버 글과 합쳤습니다.');
}
var savedT: any = 0;
function setSaveState(err?: any) {
  var el = $('#aj-saveState'), t = $('.aj-st-t', el), cls = '', msg = '';
  var loud = function (k) { return k.indexOf('people|') !== 0; };   // 얼굴 · 이름 저장은 사람이 한 일이 아니라 알리지 않는다
  var waiting = Object.keys(pend).some(loud), flyingLoud = Object.keys(flying).some(loud);
  if (err || (failN > 0 && waiting)) { cls = 'error'; msg = '저장하지 못했습니다. 다시 시도합니다.'; }
  else if (flyingLoud) { cls = 'saving'; msg = '저장하고 있습니다.'; }
  else if (waiting) { cls = 'pending'; msg = '저장하고 있습니다.'; }
  else if (/\baj-(saving|pending|error)\b/.test(el.className)) {
    cls = 'saved'; msg = '저장했습니다.';
    clearTimeout(savedT); savedT = setTimeout(function () { if (!Object.keys(flying).some(loud) && !Object.keys(pend).some(loud)) { el.className = 'aj-savestate'; t.textContent = ''; el.title = ''; } }, 2200);
  } else return;
  el.className = 'aj-savestate aj-' + cls; t.textContent = msg; el.title = msg;
}
window.addEventListener('pagehide', function () { flushAll(true); });   // keepalive — 창이 닫혀도 보낸 저장이 끊기지 않게(#6578)
doc.addEventListener('visibilitychange', function () { if (doc.hidden) flushAll(); else if (live()) refresh(); });

// ───────── 읽기
function showBanner(msg?: any, act?: any, fn?: any) {
  var b = $('#aj-banner'); b.textContent = '';
  b.appendChild(h('span', null, msg));
  if (act) b.appendChild(h('button', { type: 'button', class: 'chip', onclick: fn }, act));
  b.hidden = false;
}
function hideBanner() { $('#aj-banner').hidden = true; }
/** 다시 읽기가 거듭 실패했다(#6578) — 보이는 글이 최신이 아닐 수 있다고 작게 알리고 다시 불러오는 단추를 둔다. 계획 · 백로그(agile.ts)도 쓴다. */
export function staleNotice(retry: () => void): void { if (P.page) showBanner('최신 내용을 불러오지 못했습니다.', '다시 불러오기', retry); }
export function clearStaleNotice(): void { if (P.page) hideBanner(); }
/** 보이는 스크럼 · 회고를 지금 다시 읽는다 — 셸이 이 창을 다시 켰을 때(app.ts). */
export function refreshAgile(): void { if (live() && (S.tab === 'scrum' || S.tab === 'retro')) void refresh(); }

// ───────── 글 줄 편집기 — 줄마다 칸 하나, Enter 다음 줄, Tab 들여쓰기, ⌘Z 되돌리기(줄을 넘나들어도)
var EDITORS = new WeakMap();
var mirrorEl: any = null;
function caretTop(ta?: any, pos?: any) {
  if (!mirrorEl) mirrorEl = h('div', { class: 'mirror', 'aria-hidden': 'true' });
  if (mirrorEl.parentNode !== P.page) P.page.appendChild(mirrorEl);
  var cs = getComputedStyle(ta), st = mirrorEl.style;
  ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'wordSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'textIndent', 'wordBreak', 'overflowWrap', 'whiteSpace', 'tabSize'].forEach(function (p) { st[p] = cs[p]; });
  st.width = ta.getBoundingClientRect().width + 'px';
  mirrorEl.textContent = ta.value.slice(0, pos);
  var sp = doc.createElement('span'); sp.textContent = ta.value.slice(pos) || '.';
  mirrorEl.appendChild(sp);
  return sp.offsetTop;
}
function onFirstLine(ta?: any) { return caretTop(ta, ta.selectionStart) <= caretTop(ta, 0) + 1; }
function onLastLine(ta?: any) { return caretTop(ta, ta.selectionEnd) >= caretTop(ta, ta.value.length) - 1; }
function autosize(ta?: any) {
  if (FIELD_SIZING || !ta.isConnected) return;
  var sc = $('#aj-main'), top = sc.scrollTop;
  ta.style.height = 'auto';
  ta.style.height = ta.scrollHeight + 'px';
  if (sc.scrollTop !== top) sc.scrollTop = top;
}
function reveal(el?: any) {
  requestAnimationFrame(function () {
    if (!el.isConnected) return;
    var r = el.getBoundingClientRect(), vv = window.visualViewport, vh = vv ? vv.height : innerHeight;
    var bottom = vh - 16 - (parseFloat(getComputedStyle(doc.documentElement).getPropertyValue('--lively-inset-bottom')) || 0);
    var topEdge = $('#aj-main').getBoundingClientRect().top + 8;
    if (r.bottom > bottom || r.top < topEdge) el.scrollIntoView({ block: 'nearest' });
  });
}

function ListEditor(o?: any) {
  var levels = o.levels || 1;
  var root = h('div', { class: 'le' + (o.checkable ? ' le-check' : ''), role: 'list', 'aria-label': o.label || '' });
  var items: any = [], els: any = {}, undoS: any = [], redoS: any = [], lastAt: any = 0, lastRow = -1, lastKind = '', softBreak = false;
  function fresh(x?: any): any { x = x || {}; return { t: String(x.t || ''), l: x.l && levels > 1 ? 1 : 0, d: !!x.d, c: x.c || null, id: x.id || null, pi: x.pi || null, cf: x.cf || null, k: x.k || uid() }; }
  function setAll(arr?: any) { items = (arr && arr.length ? arr : [{}]).map(fresh); if (items[0].l) items[0].l = 0; }
  setAll(o.items);

  function idxOf(el?: any) { var r = el.closest && el.closest('.aj-le-row'); return r ? +r.dataset.i : -1; }
  function rowEl(i?: any) { var it = items[i]; return it ? els[it.k] : null; }
  function taAt(i?: any) { var r = rowEl(i); return r ? r.children[1] : null; }
  function snap() {
    var a = doc.activeElement, f: any = null;
    if (a && a.tagName === 'TEXTAREA' && root.contains(a)) f = { i: idxOf(a), s: a.selectionStart, e: a.selectionEnd };
    return { items: items.map(function (x) { return Object.assign({}, x); }), f: f };
  }
  function pushUndo() { undoS.push(snap()); if (undoS.length > 300) undoS.shift(); redoS = []; lastAt = 0; }
  function noteTyping(i?: any, kind?: any) {
    var now = Date.now();
    if (now - lastAt > 900 || i !== lastRow || kind !== lastKind) { undoS.push(snap()); if (undoS.length > 300) undoS.shift(); redoS = []; }
    lastAt = now; lastRow = i; lastKind = kind;
  }
  function restore(s?: any) {
    items = s.items.map(function (x) { return Object.assign({}, x); });
    sync(s.f || null); lastAt = 0; changed();
  }
  function doUndo() { if (!undoS.length) return false; redoS.push(snap()); restore(undoS.pop()); return true; }
  function doRedo() { if (!redoS.length) return false; undoS.push(snap()); restore(redoS.pop()); return true; }

  function makeRow(it?: any) {
    var row = h('div', { class: 'le-row', role: 'listitem' });
    var gut = o.checkable
      ? h('button', { type: 'button', class: 'gut cb', role: 'checkbox', tabindex: '-1', 'data-menu': 'le', html: ICON.check })
      : h('span', { class: 'gut dot', 'data-menu': 'le' });
    var ta = h('textarea', { class: 'le-ta', rows: '1', spellcheck: 'false', autocomplete: 'off', enterkeyhint: touchOnly() ? 'done' : null, 'aria-label': o.label || '' });
    row.appendChild(gut); row.appendChild(ta); row.appendChild(h('span', { class: 'tail' }));
    return row;
  }
  function phFor(i?: any) {
    var it = items[i], ta = taAt(i); if (!ta) return;
    var ph = '';
    if (!it.t) { if (items.length === 1) ph = o.placeholder || ''; else if (doc.activeElement === ta) ph = o.rowHint || ''; }
    if (ta.placeholder !== ph) ta.placeholder = ph;
  }
  function updateRow(row?: any, it?: any, i?: any) {
    row.dataset.i = i;
    row.classList.toggle('aj-l1', it.l === 1);
    row.classList.toggle('aj-done', !!it.d);
    var gut = row.children[0], ta = row.children[1], tail = row.children[2];
    if (o.checkable) { gut.classList.toggle('aj-on', !!it.d); gut.setAttribute('aria-checked', String(!!it.d)); gut.setAttribute('aria-label', (it.d ? '끝냄 취소: ' : '끝냄 표시: ') + (it.t || '빈 줄')); }
    if (ta.value !== it.t) ta.value = it.t;
    var pin = it.pi ? planItemName(it.pi) : '', want = (it.c ? md(it.c) : '') + '|' + pin;
    if (tail.dataset.c !== want) {
      tail.dataset.c = want; tail.textContent = '';
      if (it.c) tail.appendChild(h('span', { class: 'carry-badge', title: md(it.c) + '에 처음 계획해 넘겨 온 일입니다.', html: ICON.carry + '<span>' + md(it.c) + '</span>' }));
      if (pin) tail.appendChild(h('span', { class: 'pi-badge', title: '계획 항목 "' + pin + '"의 일입니다.' }, pin));
    }
    phFor(i);
    autosize(ta);
  }
  function sync(focus?: any) {
    var keep: any = {};
    items.forEach(function (it) { keep[it.k] = 1; });
    Object.keys(els).forEach(function (k) { if (!keep[k]) { els[k].remove(); delete els[k]; } });
    var prev: any = null;
    items.forEach(function (it, i) {
      var el = els[it.k];
      if (!el) { el = makeRow(it); els[it.k] = el; }
      var want = prev ? prev.nextSibling : root.firstChild;
      if (el !== want) root.insertBefore(el, want);
      updateRow(el, it, i);
      prev = el;
    });
    if (focus) focusAt(focus.i, focus.s, focus.e);
  }
  function focusAt(i?: any, s?: any, e?: any) {
    i = Math.max(0, Math.min(items.length - 1, i));
    var ta = taAt(i); if (!ta) return;
    if (doc.activeElement !== ta) ta.focus({ preventScroll: true });
    var len = ta.value.length;
    s = s == null ? len : Math.max(0, Math.min(s, len));
    e = e == null ? s : Math.max(s, Math.min(e, len));
    try { ta.setSelectionRange(s, e); } catch (x) { /* 고를 수 없는 상태면 그대로 둔다 */ }
    items.forEach(function (_, j) { phFor(j); });
    reveal(ta);
  }
  function relink() {
    items.forEach(function (it, i) {
      var c = it.t.trim() && !it.l ? o.link(it) : null, r;
      if (c) { if (it.c === c) it.ac = true; else if (!it.c || it.ac) { it.c = c; it.ac = true; r = rowEl(i); if (r) updateRow(r, it, i); } }
      else if (it.ac) { it.c = null; it.ac = false; r = rowEl(i); if (r) updateRow(r, it, i); }
    });
  }
  function changed() { if (o.link) relink(); if (o.onChange) o.onChange(api); }
  function pop(i?: any) { var r = rowEl(i); if (!r) return; r.classList.remove('aj-pop'); void r.offsetWidth; r.classList.add('aj-pop'); setTimeout(function () { r.classList.remove('aj-pop'); }, 320); }

  // 줄 다루기
  function split(i?: any, s?: any, e?: any) {
    pushUndo();
    var it = items[i], before = it.t.slice(0, s), after = it.t.slice(e);
    if (!before && !after && it.l > 0) { it.l = 0; sync({ i: i, s: 0, e: 0 }); changed(); return; }
    if (!before && after) {
      it.t = after;
      items.splice(i, 0, fresh({ l: it.l }));
      sync({ i: i + 1, s: 0, e: 0 }); changed(); return;
    }
    it.t = before;
    items.splice(i + 1, 0, fresh({ t: after, l: it.l }));
    sync({ i: i + 1, s: 0, e: 0 }); changed();
  }
  function mergeUp(i?: any) {
    pushUndo();
    var prev = items[i - 1], pos = prev.t.length;
    prev.t += items[i].t;
    items.splice(i, 1);
    sync({ i: i - 1, s: pos, e: pos }); changed();
  }
  function mergeDown(i?: any) {
    pushUndo();
    var cur = items[i], pos = cur.t.length;
    cur.t += items[i + 1].t;
    items.splice(i + 1, 1);
    sync({ i: i, s: pos, e: pos }); changed();
  }
  function removeAt(i?: any, focus?: any) {
    pushUndo();
    items.splice(i, 1);
    if (!items.length) items = [fresh()];
    if (items[0].l) items[0].l = 0;
    var j = Math.max(0, Math.min(i, items.length) - (i >= items.length ? 1 : 0));
    sync(focus ? { i: i > 0 ? i - 1 : 0, s: null } : null); changed();
    return j;
  }
  function indent(i?: any, d?: any) {
    if (levels < 2) return;
    var it = items[i], nl = Math.max(0, Math.min(1, it.l + d));
    if (nl === it.l || (nl === 1 && i === 0)) return;
    var ta = taAt(i), s = ta ? ta.selectionStart : 0, e = ta ? ta.selectionEnd : 0, had = doc.activeElement === ta;
    pushUndo(); it.l = nl;
    sync(had ? { i: i, s: s, e: e } : null); changed();
  }
  function move(i?: any, d?: any) {
    var j = i + d; if (j < 0 || j >= items.length) return;
    var ta = taAt(i), s = ta ? ta.selectionStart : 0, e = ta ? ta.selectionEnd : 0, had = doc.activeElement === ta;
    pushUndo();
    var t = items[i]; items[i] = items[j]; items[j] = t;
    if (items[0].l) items[0].l = 0;
    sync(had ? { i: j, s: s, e: e } : null); changed();
  }
  function toggle(i?: any) {
    if (!o.checkable || !items[i]) return;
    var ta = taAt(i), had = doc.activeElement === ta, s = ta ? ta.selectionStart : 0, e = ta ? ta.selectionEnd : 0;
    pushUndo();
    items[i].d = !items[i].d;
    updateRow(rowEl(i), items[i], i); pop(i);
    if (had) { try { ta.setSelectionRange(s, e); } catch (x) { /* 그대로 */ } }
    changed();
  }
  function insertLines(i?: any, s?: any, e?: any, lines?: any) {
    if (!lines.length) return;
    pushUndo();
    var it = items[i], before = it.t.slice(0, s), after = it.t.slice(e), first = lines[0];
    it.t = before + first.t;
    if (!before.trim()) { it.l = levels > 1 ? first.l : 0; if (o.checkable && first.d) it.d = true; }
    var more = lines.slice(1).map(function (x) { return fresh({ t: x.t, l: x.l, d: o.checkable && x.d }); });
    items.splice.apply(items, ([i + 1, 0] as any[]).concat(more) as any);
    var last = more.length ? more[more.length - 1] : it, caret = last.t.length;
    last.t += after;
    if (items[0].l) items[0].l = 0;
    sync({ i: i + more.length, s: caret, e: caret }); changed();
  }
  function jump(i?: any, j?: any, ta?: any, up?: any) {
    var s = ta.selectionStart, ls = ta.value.lastIndexOf('\n', s - 1) + 1, col = s - ls, t = items[j].t, pos;
    if (up) { var st = t.lastIndexOf('\n') + 1; pos = Math.min(st + col, t.length); }
    else { var en = t.indexOf('\n'); if (en < 0) en = t.length; pos = Math.min(col, en); }
    focusAt(j, pos, pos);
  }

  // 자판
  root.addEventListener('keydown', function (e) {
    var ta = e.target; if (!ta.classList || !ta.classList.contains('aj-le-ta')) return;
    var i = idxOf(ta); if (i < 0) return;
    if (e.key === 'Enter') softBreak = e.shiftKey && !(e.metaKey || e.ctrlKey);
    else if (e.key !== 'Shift') softBreak = false;
    if (e.isComposing || e.keyCode === 229) return;   // 한글을 짓는 중의 키는 입력기 몫이다
    var mod = e.metaKey || e.ctrlKey, s = ta.selectionStart, en = ta.selectionEnd;
    if (e.key === 'Enter' && mod && !e.altKey) {
      e.preventDefault();
      if (o.checkable) toggle(i); else if (o.onSubmit) o.onSubmit();
      return;
    }
    if (mod && !e.altKey && (e.code === 'KeyZ' || e.key === 'z' || e.key === 'Z')) { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (mod && !e.altKey && !e.shiftKey && (e.code === 'KeyY' || e.key === 'y') && !IS_MAC) { e.preventDefault(); doRedo(); return; }
    if (e.key === 'Tab' && !mod && !e.altKey && levels > 1) { e.preventDefault(); indent(i, e.shiftKey ? -1 : 1); return; }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.shiftKey && (e.altKey || mod)) { e.preventDefault(); move(i, e.key === 'ArrowUp' ? -1 : 1); return; }
    if (e.key === 'Backspace' && s === 0 && en === 0 && !mod && !e.altKey) {
      if (items[i].l > 0) { e.preventDefault(); indent(i, -1); return; }
      if (i > 0) { e.preventDefault(); mergeUp(i); return; }
      if (!ta.value && items.length > 1) { e.preventDefault(); removeAt(i); focusAt(0, 0, 0); return; }
      return;
    }
    if (e.key === 'Delete' && s === en && s === ta.value.length && i < items.length - 1 && !mod) { e.preventDefault(); mergeDown(i); return; }
    if (e.key === 'ArrowUp' && !e.shiftKey && !mod && !e.altKey && s === en && i > 0 && onFirstLine(ta)) { e.preventDefault(); jump(i, i - 1, ta, true); return; }
    if (e.key === 'ArrowDown' && !e.shiftKey && !mod && !e.altKey && s === en && i < items.length - 1 && onLastLine(ta)) { e.preventDefault(); jump(i, i + 1, ta, false); return; }
    if (e.key === 'Escape') { e.preventDefault(); ta.blur(); }
  });
  root.addEventListener('beforeinput', function (e) {
    var ta = e.target; if (!ta.classList || !ta.classList.contains('aj-le-ta')) return;
    var i = idxOf(ta), t = e.inputType || '';
    if (t === 'historyUndo') { e.preventDefault(); doUndo(); return; }
    if (t === 'historyRedo') { e.preventDefault(); doRedo(); return; }
    if ((t === 'insertLineBreak' || t === 'insertParagraph') && !softBreak && !e.isComposing) {
      e.preventDefault();
      split(i, ta.selectionStart, ta.selectionEnd);
      return;
    }
    noteTyping(i, /^delete/.test(t) ? 'del' : 'ins');
  });
  root.addEventListener('input', function (e) {
    var ta = e.target; if (!ta.classList || !ta.classList.contains('aj-le-ta')) return;
    var i = idxOf(ta); if (i < 0) return;
    // beforeinput 을 막을 수 없는 자판(일부 안드로이드)에서 들어온 줄바꿈 → 다음 줄로
    if ((e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') && !softBreak) {
      var p = ta.selectionStart;
      if (p > 0 && ta.value.charAt(p - 1) === '\n') {
        ta.value = ta.value.slice(0, p - 1) + ta.value.slice(p);
        items[i].t = ta.value;
        split(i, p - 1, p - 1);
        return;
      }
    }
    softBreak = false;
    // 줄 맨 앞에 «- » «• » «[ ] » «[x] » «◦ » 를 치면 표시를 걷고 그 뜻대로
    if (e.inputType === 'insertText' && e.data === ' ') {
      var v = ta.value, pos = ta.selectionStart, m = /^(?:[-*•·]|\[\s?\]|\[[xX]\]|◦|\d{1,2}[.)])\s$/.exec(v.slice(0, pos));
      if (m) {
        var tok = m[0].trim();
        items[i].t = v.slice(pos);
        if (tok === '◦' && levels > 1 && i > 0) items[i].l = 1;
        if (/\[[xX]\]/.test(tok) && o.checkable) items[i].d = true;
        updateRow(rowEl(i), items[i], i);
        ta.setSelectionRange(0, 0);
        changed(); return;
      }
    }
    items[i].t = ta.value;
    autosize(ta);
    if (!ta.value || ta.placeholder) phFor(i);
    changed();
  });
  root.addEventListener('paste', function (e) {
    var ta = e.target; if (!ta.classList || !ta.classList.contains('aj-le-ta')) return;
    var text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    if (!/\n/.test(text.trim())) return;   // 한 줄이면 그대로 둔다
    e.preventDefault();
    var lines = parseLines(text), i = idxOf(ta);
    if (o.onRoute && lines.some(function (x) { return x.head; }) && o.onRoute(lines, api)) return;
    insertLines(i, ta.selectionStart, ta.selectionEnd, lines.filter(function (x) { return !x.head; }));
  });
  root.addEventListener('mousedown', function (e) { if (e.target.closest('.aj-gut') && e.button === 0) e.preventDefault(); });
  root.addEventListener('click', function (e) {
    var g = e.target.closest('.aj-gut'); if (!g || !root.contains(g)) return;
    var i = idxOf(g);
    if (o.checkable) toggle(i); else focusAt(i, null, null);
  });
  root.addEventListener('focusin', function () { items.forEach(function (_, j) { phFor(j); }); });
  root.addEventListener('focusout', function () { setTimeout(function () { items.forEach(function (_, j) { phFor(j); }); }, 0); });
  if (!FIELD_SIZING && window.ResizeObserver) {
    var lastW: any = 0;
    new ResizeObserver(function (en) { var w = en[0].contentRect.width; if (Math.abs(w - lastW) > 1) { lastW = w; items.forEach(function (_, j) { var t = taAt(j); if (t) autosize(t); }); } }).observe(root);
  }

  function nthIndex(n?: any) { var c = -1; for (var i: any = 0; i < items.length; i++) { if (items[i].t.trim()) { c++; if (c === n) return i; } } return -1; }
  var api: any = {
    root: root,
    get: function () { return items.filter(function (x) { return x.t.trim(); }).map(function (x) { return { t: x.t, l: x.l, d: x.d, c: x.c, id: x.id || ID_BY_K[x.k] || null, pi: x.pi || null, cf: x.cf || null, k: x.k }; }); },
    dump: function () { return dumpItems(api.get()); },
    set: function (arr) { setAll(arr); undoS = []; redoS = []; sync(null); },
    focused: function () { return root.contains(doc.activeElement); },
    texts: function () { return items.map(function (x) { return norm(x.t); }); },
    append: function (arr) {
      pushUndo();
      if (items.length === 1 && !items[0].t.trim()) items = [];
      arr.forEach(function (x) { items.push(fresh(x)); });
      if (items[0] && items[0].l) items[0].l = 0;
      sync(null); changed();
    },
    focusEnd: function () { focusAt(items.length - 1, null, null); },
    focusAt: focusAt,
    undo: doUndo,
    setPi: function (i, id) { if (!items[i]) return; pushUndo(); items[i].pi = id; updateRow(rowEl(i), items[i], i); changed(); },
    toggleNth: function (n) { var i = nthIndex(n); if (i >= 0) toggle(i); },
    removeNth: function (n) { var i = nthIndex(n); if (i >= 0) removeAt(i); },
    // 조건에 맞는 윗줄을 그 밑 세부 항목과 함께 뺀다(되돌리기 한 번에)
    removeTops: function (pred) {
      var out: any = [], drop = false, n: any = 0;
      items.forEach(function (x) { if (!x.l) drop = !!(x.t.trim() && pred(x)); if (drop) n++; else out.push(x); });
      if (!n) return 0;
      pushUndo();
      items = out.length ? out : [fresh({})];
      if (items[0].l) items[0].l = 0;
      sync(null); changed();
      return n;
    },
    menu: function (i) {
      var it = items[i], out: any = [];
      if (!it) return null;
      if (o.checkable) out.push({ label: it.d ? '끝냄 취소' : '끝냄 표시', kbd: KM + '↵', run: function () { toggle(i); } });
      if (o.extraMenu) out = out.concat(o.extraMenu(it, i, api) || []);
      if (levels > 1) out.push(it.l ? { label: '내어쓰기', kbd: '⇧Tab', run: function () { indent(i, -1); } } : { label: '들여쓰기', kbd: 'Tab', disabled: i === 0, run: function () { indent(i, 1); } });
      out.push({ label: '위로 옮기기', kbd: KA + '⇧↑', disabled: i === 0, run: function () { move(i, -1); } });
      out.push({ label: '아래로 옮기기', kbd: KA + '⇧↓', disabled: i === items.length - 1, run: function () { move(i, 1); } });
      out.push('-');
      out.push({ label: '글 복사', disabled: !it.t.trim(), run: function () { copyText(it.t); } });
      out.push({ label: '이 줄 지우기', danger: true, run: function () { removeAt(i); toast('줄을 지웠습니다.', '되돌리기', doUndo); } });
      return { title: it.t || '빈 줄', items: out };
    }
  };
  EDITORS.set(root, api);
  sync(null);
  return api;
}

// ───────── 메뉴(우클릭 · 길게 누르기 · ⋯ · Shift+F10)
var Menu = (function () {
  var el: any = null, back: any = null, host: any = null, btns: any = [], restoreTo: any = null, openedAt: any = 0, sheet = false;
  function close(refocus?: any) {
    if (!el) return;
    var e0 = el, b0 = back;
    el = null; back = null;
    if (sheet) { e0.classList.remove('aj-in'); setTimeout(function () { e0.remove(); }, 200); if (b0) b0.remove(); }
    else e0.remove();
    if (host) host.classList.remove('aj-menu-on');
    host = null;
    if (refocus && restoreTo && restoreTo.isConnected) restoreTo.focus({ preventScroll: true });
  }
  function open(spec?: any, at?: any, h0?: any) {
    close(false);
    if (!spec || !spec.items || !spec.items.length) return;
    restoreTo = doc.activeElement; host = h0 || null; openedAt = Date.now();
    if (host) host.classList.add('aj-menu-on');
    sheet = COARSE.matches && innerWidth < 720;
    el = h('div', { class: 'menu ds3' + (sheet ? ' sheet' : ''), role: 'menu', tabindex: '-1', 'aria-label': (spec.title || '메뉴').slice(0, 60) });
    if (sheet && spec.title) el.appendChild(h('div', { class: 'menu-title' }, spec.title));
    btns = [];
    var lastSep = true;
    spec.items.forEach(function (it) {
      if (!it) return;
      if (it === '-') { if (!lastSep) el.appendChild(h('div', { class: 'menu-sep', role: 'separator' })); lastSep = true; return; }
      lastSep = false;
      var b = h('button', { type: 'button', class: 'menu-i' + (it.danger ? ' danger' : ''), role: 'menuitem', tabindex: '-1', disabled: it.disabled ? true : null },
        h('span', null, it.label), it.kbd && !sheet ? h('kbd', null, it.kbd) : null);
      b.addEventListener('click', function (ev) { ev.stopPropagation(); close(!sheet); try { it.run(); } catch (x) { console.error(x); toast('하지 못했습니다. ' + (x && x.message || '')); } });
      el.appendChild(b);
      if (!it.disabled) btns.push(b);
    });
    if (el.lastChild && el.lastChild.className === 'aj-menu-sep') el.lastChild.remove();
    if (sheet) {
      back = h('div', { class: 'menu-back ds3', onclick: function () { close(false); } });
      doc.body.appendChild(back);
      el.appendChild(h('button', { type: 'button', class: 'menu-i cancel', onclick: function () { close(false); } }, '닫기'));
    }
    doc.body.appendChild(el);
    if (!sheet) place(at || { x: 40, y: 40 });
    requestAnimationFrame(function () { if (el) el.classList.add('aj-in'); });
    if (!sheet && btns[0]) btns[0].focus({ preventScroll: true }); else el.focus({ preventScroll: true });
  }
  function place(at?: any) {
    var r = el.getBoundingClientRect(), x = at.x, y = at.y;
    if (x + r.width > innerWidth - 8) x = Math.max(8, innerWidth - 8 - r.width);
    if (y + r.height > innerHeight - 8) y = Math.max(8, (at.y2 != null ? at.y2 : at.y) - r.height);
    el.style.left = Math.round(x) + 'px'; el.style.top = Math.round(y) + 'px';
    if (y < at.y) el.style.transformOrigin = 'bottom left';
  }
  function key(e?: any) {
    if (!el) return false;
    var i = btns.indexOf(doc.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); close(true); return true; }
    if (e.key === 'ArrowDown') { e.preventDefault(); (btns[(i + 1) % btns.length] || btns[0]).focus(); return true; }
    if (e.key === 'ArrowUp') { e.preventDefault(); (btns[(i - 1 + btns.length) % btns.length] || btns[btns.length - 1]).focus(); return true; }
    if (e.key === 'Home') { e.preventDefault(); if (btns[0]) btns[0].focus(); return true; }
    if (e.key === 'End') { e.preventDefault(); if (btns.length) btns[btns.length - 1].focus(); return true; }
    if (e.key === 'Tab') { e.preventDefault(); close(true); return true; }
    if ((e.key === 'Enter' || e.key === ' ') && i >= 0) { e.preventDefault(); btns[i].click(); return true; }
    return false;
  }
  doc.addEventListener('pointerdown', function (e) { if (el && !el.contains(e.target) && !sheet) close(false); }, true);
  window.addEventListener('blur', function () { if (!sheet) close(false); });
  window.addEventListener('resize', function () { if (!sheet) close(false); });
  return { open: open, close: close, key: key, isOpen: function () { return !!el; }, since: function () { return Date.now() - openedAt; } };
})();

function hostAt(el?: any) {
  if (!el || !el.closest || !P.page || !P.page.contains(el)) return null;
  if (el.classList && el.classList.contains('aj-le-ta')) { var r = el.closest('.aj-le-row'); return r ? r.querySelector('.aj-gut') : null; }
  return el.closest('[data-menu]');
}
function specFor(host?: any) {
  var t = host.getAttribute('data-menu'), ds = host.dataset;
  if (t === 'le') { var le = host.closest('.aj-le'), api = le && EDITORS.get(le); return api ? api.menu(+host.closest('.aj-le-row').dataset.i) : null; }
  if (t === 'si') return itemMenu(ds.m, ds.day, ds.sec, +ds.i);
  if (t === 'sc') return cellMenu(ds.m, ds.day);
  if (t === 'rv') return reviewMenu(+ds.i);
  if (t === 'ri') return retroItemMenu(ds.m, ds.week, ds.sec, +ds.i);
  if (t === 'rc') return retroCardMenu(ds.m, ds.week);
  return null;
}
function openMenuFor(host?: any, at?: any) {
  var spec = specFor(host); if (!spec) return;
  if (!at) { var r = host.getBoundingClientRect(); at = { x: r.left + Math.min(24, r.width / 2), y: r.bottom + 4, y2: r.top - 4 }; }
  menuScrollAt = $('#aj-main').scrollTop;
  Menu.open(spec, at, host.closest('.aj-ck-i, .aj-tl-tr, .aj-db, .aj-kp, .aj-rv, .aj-le-row, .aj-wk-c') || host);
}
doc.addEventListener('contextmenu', function (e) {
  if (!live()) return;
  if (e.shiftKey) return;                                  // Shift+우클릭은 브라우저 기본 메뉴
  var t = e.target;
  if (t.closest && t.closest('textarea, input')) return;   // 글 칸에서는 붙여넣기 · 맞춤법 같은 기본 메뉴
  var host = hostAt(t); if (!host) return;
  var sel = getSelection();
  if (sel && !sel.isCollapsed && String(sel).trim() && host.contains(sel.anchorNode)) return;   // 고른 글이 있으면 기본 메뉴(복사)
  e.preventDefault();
  if (Menu.isOpen() && Menu.since() < 700) return;
  openMenuFor(host, { x: e.clientX, y: e.clientY });
});
// 손가락으로 길게 누르기
var lp: any = null, eatClick: any = null;
doc.addEventListener('pointerdown', function (e) {
  if (!live()) return;
  if (e.pointerType !== 'touch' || e.target.closest('textarea, input, .aj-menu')) return;
  var host = hostAt(e.target); if (!host) return;
  var st: any = { x: e.clientX, y: e.clientY, host: host, fired: false };
  st.t = setTimeout(function () {
    st.fired = true; eatClick = { x: st.x, y: st.y, until: Date.now() + 900 };
    if (navigator.vibrate) { try { navigator.vibrate(8); } catch (x) { /* 진동 없음 */ } }
    openMenuFor(host, { x: st.x, y: st.y });
  }, 460);
  lp = st;
}, { passive: true });
function lpCancel() { if (lp) { clearTimeout(lp.t); lp = null; } }
doc.addEventListener('pointermove', function (e) { if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 9) lpCancel(); }, { passive: true });
doc.addEventListener('pointerup', lpCancel, { passive: true });
doc.addEventListener('pointercancel', lpCancel, { passive: true });
// 길게 누른 손가락을 뗄 때 오는 클릭 한 번은 버린다 — 막 열린 시트의 배경이나 항목을 누른 것으로 치지 않게(누른 자리 근처의 첫 클릭만)
doc.addEventListener('click', function (e) {
  var k = eatClick; if (!k) return;
  if (Date.now() > k.until) { eatClick = null; return; }
  if (Math.hypot(e.clientX - k.x, e.clientY - k.y) > 24 && e.detail) return;
  eatClick = null; e.preventDefault(); e.stopPropagation();
}, true);

doc.addEventListener('keydown', function (e) {
  if (Menu.isOpen() && Menu.key(e)) return;
  if (!live()) return;
  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
    var host = hostAt(doc.activeElement);
    if (host) { e.preventDefault(); openMenuFor(host, null); }
    return;
  }
  if (e.target.closest && e.target.closest('textarea, input, [contenteditable]')) return;
  if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !(S.tab === 'scrum' && S.mode === 'mine')) { e.preventDefault(); goWeek(e.key === 'ArrowLeft' ? -1 : 1); }
});
var menuScrollAt: any = 0;

// ───────── 스크럼 항목 다루기
function linkedPlanEditor(day?: any) { return compose && compose.day === day ? compose.plan : null; }
function toggleScrumItem(m?: any, day?: any, sec?: any, n?: any) {
  if (!isMe(m)) return;
  var ed = sec === 'plan' ? linkedPlanEditor(day) : null;
  if (ed) { ed.toggleNth(n); return; }
  var r = scrumOf(m, day), arr = parseItems(r && r[sec]); if (!arr[n]) return;
  arr[n].d = !arr[n].d;
  var f: any = {}; f[sec] = dumpItems(arr);
  saveScrum(day, f);
  renderSoon();
}
/** 팀 보기의 할 일 동그라미 — 내 줄이면 눌러서 끝냄을 바꾸고, 남의 줄이면 null(그림으로만 그린다). */
function ownToggle(m: string, day: string): ((n: number) => void) | null {
  return isMe(m) ? function (n: number) { toggleScrumItem(m, day, 'plan', n); } : null;
}
function removeScrumItem(m?: any, day?: any, sec?: any, n?: any) {
  if (!isMe(m)) return;
  var ed = sec === 'plan' ? linkedPlanEditor(day) : (compose && sec === 'extra' && compose.pd === day ? compose.extra : null);
  if (ed) { ed.removeNth(n); toast('줄을 지웠습니다.', '되돌리기', ed.undo); return; }
  var r = scrumOf(m, day), arr = parseItems(r && r[sec]), gone = arr[n]; if (!gone) return;
  var before = (r && r[sec]) || '[]';
  arr.splice(n, 1);
  var f: any = {}; f[sec] = dumpItems(arr);
  saveScrum(day, f); renderSoon();
  toast('줄을 지웠습니다.', '되돌리기', function () { var g: any = {}; g[sec] = before; saveScrum(day, g); renderSoon(); });
}
function carryToToday(list?: any, fromDay?: any) {
  var day = planDay(), word = day === todayKey() ? '오늘' : DOW[dow(day)] + '요일';
  function fresh(have?: any) {
    var out: any = [], keepTop: any = null;
    list.forEach(function (x) {
      if (!x.l || keepTop === null) { keepTop = !have.some(function (t) { return simText(t, x.t) >= SIM; }); if (keepTop) out.push({ t: x.t, l: 0, c: x.c || fromDay || null, pi: x.pi || null }); }
      else if (keepTop) out.push({ t: x.t, l: 1, c: null });
    });
    return out;
  }
  function topsN(a?: any) { return a.filter(function (x) { return !x.l; }).length; }
  if (compose && compose.day === day) {
    var add = fresh(compose.plan.get().filter(function (x) { return !x.l; }).map(function (x) { return x.t; }));
    if (!add.length) { toast('이미 ' + word + ' 할 일에 있습니다.'); return; }
    compose.plan.append(add);
    renderReview(compose);
    toast(topsN(add) + '개를 ' + word + ' 할 일로 이어서 썼습니다.', '되돌리기', function () { compose.plan.undo(); renderReview(compose); });
    return;
  }
  var r = scrumOf(S.me.id, day), arr = parseItems(r && r.plan);
  var add2 = fresh(arr.filter(function (x) { return !x.l; }).map(function (x) { return x.t; }));
  if (!add2.length) { toast('이미 ' + word + ' 할 일에 있습니다.'); return; }
  saveScrum(day, { plan: dumpItems(arr.concat(add2)) }, true);
  renderSoon();
  toast(topsN(add2) + '개를 ' + word + ' 할 일로 이어서 썼습니다.');
}
/** 스크럼 · 회고의 한 줄을 백로그에 올린다(#6639) — 그 줄의 글로 주기 없는 계획 항목을 적는다. 맡은 쪽은 비워 두고(쌓은 사람 = 누른 사람 · 서버가 적는다), 어디서 올렸는지는 자세한 내용에 남긴다. 원래 줄은 그대로 둔다. */
function raiseToBacklog(text: string, from: string): void {
  var statement = String(text || '').replace(/\s+/g, ' ').trim();
  if (!statement) return;
  post('/api/ui/record/plan/items', { statement: statement, owner: { none: true }, detail_md: from }).then(function () {
    toast('백로그에 올렸습니다', '백로그에서 보기', function () { navTab('backlog'); });
  }, function (e: any) { toast('백로그에 올리지 못했습니다. ' + ((e && e.message) || '')); });
}
function itemMenu(m?: any, day?: any, sec?: any, n?: any) {
  var r = scrumOf(m, day), it = parseItems(r && r[sec])[n]; if (!it) return null;
  var own = isMe(m), write = own && S.mode === 'mine', out: any = [];
  if (own && sec === 'plan') out.push({ label: it.d ? '끝냄 취소' : '끝냄 표시', run: function () { toggleScrumItem(m, day, sec, n); } });
  if (write && sec === 'plan' && !it.d && day < todayKey()) out.push({ label: '오늘 할 일로 넘기기', run: function () { carryToToday([it], day); } });
  if (!own) out.push({ label: '내 오늘 할 일에 넣기', run: function () { carryToToday([{ t: it.t, l: 0, c: null }], null); } });
  out.push({ label: '글 복사', run: function () { copyText(it.t); } });
  out.push({ label: '백로그에 올리기', run: function () { raiseToBacklog(it.t, '스크럼 ' + mdw(day) + ' ' + shortName(m) + '의 줄에서 올림'); } });
  out.push('-');
  if (own) out.push({ label: write ? '이 날 스크럼 고치기' : '내 스크럼에서 고치기', run: function () { editDay(day); } });
  if (write) { out.push('-'); out.push({ label: '이 줄 지우기', danger: true, run: function () { removeScrumItem(m, day, sec, n); } }); }
  return { title: it.t, items: out };
}
function cellMenu(m?: any, day?: any) {
  var own = isMe(m), write = own && S.mode === 'mine', r = scrumOf(m, day), plan = parseItems(r && r.plan), open = plan.filter(function (x) { return !x.d; }), out: any = [];
  if (write && open.length && day < todayKey()) out.push({ label: '안 끝낸 ' + open.length + '개 오늘로 넘기기', run: function () { carryToToday(open, day); } });
  if (own) out.push({ label: write ? '이 날 스크럼 고치기' : '내 스크럼에서 고치기', run: function () { editDay(day); } });
  if (out.length) out.push('-');
  out.push({ label: '슬랙 형식으로 복사', run: function () { copyText(scrumText(m, day), scrumHtml(m, day)); } });
  out.push({ label: '글로 복사', run: function () { copyText(scrumText(m, day)); } });
  return { title: shortName(m) + ' · ' + mdw(day), items: out };
}
function reviewMenu(n?: any) {
  if (!compose) return null;
  var pr = scrumOf(S.me.id, compose.pd), it = parseItems(pr && pr.plan)[n]; if (!it) return null;
  var out: any = [{ label: it.d ? '끝냄 취소' : '끝냄 표시', run: function () { toggleScrumItem(S.me.id, compose.pd, 'plan', n); } }];
  if (!it.d) out.push({ label: '오늘 할 일로 넘기기', run: function () { carryToToday([it], compose.pd); } });
  out.push({ label: '글 고치기', run: function () { setTimeout(function () { var row = compose && compose.review.children[n], tx = row && row.querySelector('.aj-rv-t'); if (tx) editReviewText(compose, n, tx); }, 0); } });
  out.push({ label: '글 복사', run: function () { copyText(it.t); } });
  out.push('-', { label: '이 줄 지우기', danger: true, run: function () { removeScrumItem(S.me.id, compose.pd, 'plan', n); renderReview(compose); } });
  return { title: it.t, items: out };
}

// ───────── 스크럼 쓰기 칸
var compose: any = null;
function buildCompose(day?: any) {
  var me = S.me.id, pd = prevBiz(day), ctx: any = { key: me + '|' + day, day: day, pd: pd };
  var r = scrumOf(me, day), pr = scrumOf(me, pd), t = todayKey(), cur = day === planDay(), isToday = day === t;
  var dname = DOW[dow(day)] + '요일';
  ctx.cur = cur;
  ctx.word = isToday ? '오늘' : cur ? dname : '이 날';
  function copyButton(position: string) {
    return h('button', { type: 'button', class: 'chip primary copy ' + position, title: '슬랙에 그대로 붙여 넣을 수 있는 꼴로 복사합니다.', onclick: function () { copyText(scrumText(me, day), scrumHtml(me, day)); } }, h('span', { html: ICON.copy }), '슬랙 형식으로 복사');
  }
  ctx.slack = scrumSlackControls(day, async function () {
    if (doc.activeElement && ctx.el.contains(doc.activeElement)) doc.activeElement.blur();
    await Promise.resolve();
    for (var attempt = 0; attempt < 3; attempt++) {
      await Promise.all(Object.keys(pend).map(function (key) { return flush(key); }));
      await Promise.all(Object.values(chains));
      if (!Object.keys(pend).length && !Object.keys(flying).length) return;
    }
    throw new Error('스크럼을 저장하지 못해 게시를 멈췄습니다. 저장 상태를 확인해 주세요.');
  });
  ctx.el = h('section', { class: 'card compose scrum-compose', 'aria-label': '스크럼 쓰기' });
  ctx.el.appendChild(h('div', { class: 'c-head' },
    h('div', { class: 'c-tt' },
      h('span', { class: 'c-title' }, isToday ? '오늘 스크럼' : cur ? dname + ' 스크럼' : mdw(day) + ' 스크럼'),
      h('span', { class: 'c-date' }, isToday ? mdLong(day) : cur ? mdLong(day) + ' · 주말이라 다음 영업일 것을 미리 씁니다.' : '지난 날을 고치고 있습니다.')),
    h('div', { class: 'c-acts' + (cur ? ' copy-only' : '') },
      cur ? null : h('button', { type: 'button', class: 'chip', onclick: function () { editDay(null); } }, dow(t) < 5 ? '오늘로 돌아가기' : '다음 영업일로'),
      ctx.slack.mount('head', copyButton('copy-head')))));
  // 내 한 주 — 날을 누르면 그날 것을 고친다
  ctx.weekEl = h('div', { class: 'wds', role: 'group', 'aria-label': '내 한 주입니다. 날짜를 누르면 그날 스크럼을 고칩니다' });
  ctx.el.appendChild(ctx.weekEl);

  // ① 직전 영업일 한 일 — 줄마다 끝냄 표시 · «오늘로» 이어 쓰기
  ctx.revProg = h('span', { class: 'sec-d' });
  ctx.carryAll = h('button', { type: 'button', class: 'chip carry-all', hidden: true });
  ctx.review = h('div', { class: 'review', role: 'list', 'aria-label': '직전 영업일에 하기로 한 일' });
  ctx.extra = ListEditor({
    items: parseItems(pr && pr.extra), levels: 2, label: '직전 영업일에 한 일 추가', placeholder: touchText('한 일을 더 적고 [완료]를 누르세요.', '한 일을 더 적고 Enter를 누르세요.'), rowHint: touchText('적고 [완료]를 누르세요', '적고 Enter를 누르세요'),
    onChange: function (ed) { saveScrum(pd, { extra: ed.dump() }); renderSoon(); renderPreview(ctx); },
    onRoute: function (lines) { return route(ctx, lines); }
  });

  // ② 오늘 할 일
  var planName = ctx.planName = ctx.word + ' 할 일';
  ctx.plan = ListEditor({
    items: parseItems(r && r.plan), checkable: true, levels: 2, label: planName, placeholder: planName + touchText('을 적고 [완료]를 누르세요.', '을 적고 Enter를 누르세요.'), rowHint: touchText('적고 [완료]를 누르세요', '적고 Enter를 누르세요'),
    onChange: function (ed) { saveScrum(day, { plan: ed.dump() }, true); renderReview(ctx); renderSoon(); },
    onRoute: function (lines) { return route(ctx, lines); },
    extraMenu: planItemMenu,
    link: function (it) { var y = prevOpenMatch(me, pd, it.t); return y ? (y.c || pd) : null; }
  });
  var left = h('div', { class: 'sec yday' },
    h('div', { class: 'sec-h' }, h('span', { class: 'step', 'aria-hidden': 'true' }, '1'), h('span', { class: 'sec-t' }, '직전 영업일 한 일'), h('span', { class: 'sec-s' }, mdw(pd)), ctx.carryAll),
    ctx.revProg, ctx.review, ctx.extra.root);
  var right = h('div', { class: 'sec today' },
    h('span', { class: 'c-flow', 'aria-hidden': 'true', html: ICON.arrow }),
    h('div', { class: 'sec-h' }, h('span', { class: 'step', 'aria-hidden': 'true' }, '2'), h('span', { class: 'sec-t' }, planName), ctx.planSub = h('span', { class: 'sec-s' })),
    ctx.plan.root);
  ctx.el.appendChild(h('div', { class: 'c-grid' }, left, right));

  ctx.pv = h('div', { class: 'pv-t pv-r' });
  ctx.pvd = h('details', { class: 'pv' }, h('summary', null, '슬랙에 올릴 글 미리 보기'), ctx.pv);
  ctx.pvd.addEventListener('toggle', function () { renderPreview(ctx); });
  ctx.el.appendChild(h('div', { class: 'c-foot' }, ctx.slack.mount('foot', copyButton('copy-foot')), ctx.pvd, touchOnly() ? null : h('details', { class: 'keys' }, h('summary', null, '키보드로 쓰기'), h('p', { class: 'hint' },
    h('kbd', null, 'Enter'), ' 다음 줄 · ', h('kbd', null, '⇧Enter'), ' 줄 안에서 줄바꿈 · ', h('kbd', null, 'Tab'), ' 세부 항목으로 들여쓰기 · ', h('kbd', null, KM + 'Enter'), ' 끝냄 표시 · ', h('kbd', null, KM + 'Z'), ' 되돌리기 · ', h('kbd', null, KA + '⇧↑↓'), ' 줄 옮기기. 글머리를 우클릭하면 메뉴가 열립니다. 슬랙 스크럼을 통째로 붙여 넣으면 칸에 나눠 담습니다.'))));
  renderReview(ctx);
  ctx.slack.start();
  return ctx;
}
// 슬랙에서 통째로 붙여 넣으면 «직전 영업일 한 일 / 오늘 할 일» 을 알아서 나눈다
function route(ctx?: any, lines?: any) {
  var cur: any = null, done: any = [], plan: any = [], linked: any = 0;
  lines.forEach(function (x) {
    if (x.head) { cur = x.head; return; }
    if (cur === 'done') done.push(x); else if (cur !== 'note') plan.push(x);
  });
  if (!cur) return false;
  if (done.length) {
    var p0 = scrumOf(S.me.id, ctx.pd), pp = parseItems(p0 && p0.plan), touched = false, used: any = {};
    var rest = done.filter(function (x) {
      var bi = -1, bs: any = 0;
      pp.forEach(function (y, yi) { if (used[yi]) return; var v = simText(y.t, x.t); if (v >= SIM && v > bs) { bs = v; bi = yi; } });
      if (bi >= 0) { used[bi] = 1; if (!pp[bi].d) { pp[bi].d = true; touched = true; linked++; } return false; }
      return true;
    });
    if (touched) saveScrum(ctx.pd, { plan: dumpItems(pp) });
    if (rest.length) ctx.extra.append(rest.map(function (x) { return { t: x.t, l: x.l }; }));
  }
  if (plan.length) ctx.plan.append(plan.map(function (x) { return { t: x.t, l: x.l, d: x.d }; }));
  renderReview(ctx); renderSoon();
  toast('붙여 넣은 스크럼을 칸에 나눠 담았습니다.' + (linked ? ' 한 일 ' + linked + '개는 ' + md(ctx.pd) + ' 계획에 끝냄으로 이었습니다.' : ''));
  return true;
}
// ① 칸 — 직전 영업일 계획. 줄을 누르면 끝냄, «오늘로» 를 누르면 오늘 할 일로 이어 쓴다(같은 일인지는 규칙으로: simText ≥ SIM)
function renderReview(ctx?: any) {
  if (ctx.editing) return;   // 글을 고치는 중에는 다시 그리지 않는다(고치던 칸이 사라진다)
  var pr = scrumOf(S.me.id, ctx.pd), items = parseItems(pr && pr.plan);
  var today = ctx.plan.get().filter(function (x) { return !x.l; }).map(function (x) { return x.t; });
  function inToday(t?: any) { return today.some(function (u) { return simText(u, t) >= SIM; }); }
  var word = ctx.word;
  // Keep the rows above the focused textarea attached while today's text changes.
  // WKWebView scrolls #aj-main when those rows are removed, even if replaced immediately.
  var reviewKey = JSON.stringify([ctx.pd, pr && pr.plan, ctx.cur, word]);
  var rebuild = ctx.reviewKey !== reviewKey;
  if (rebuild) ctx.review.textContent = '';
  if (rebuild && !items.length) ctx.review.appendChild(h('p', { class: 'empty' }, mdw(ctx.pd) + '에 적은 계획이 없습니다.'));
  var topN: any = 0, doneN: any = 0, rest: any = [], cur: any = null;
  items.forEach(function (it, i) {
    var carried = !it.l && inToday(it.t);
    if (!it.l) { topN++; if (it.d) doneN++; cur = !it.d && !carried ? { it: it, subs: [] } : null; if (cur) rest.push(cur); }
    else if (cur && !it.d) cur.subs.push(it);
    var row = !rebuild && ctx.review.children[i];
    var cy: any = row ? row.querySelector('.aj-cy') : null;
    var carry = function (e) { e.stopPropagation(); if (carried) uncarry(ctx, it); else carryToToday(withSubs(items, i), ctx.pd); };
    if (ctx.cur && !it.l && (!it.d || carried)) {
      var label = carried ? word + '로 넘김' : word + '로';
      if (!cy) cy = h('button', { type: 'button', class: 'cy' }, h('span'), doc.createTextNode(label));
      cy.classList.toggle('aj-on', carried);
      cy.setAttribute('aria-pressed', String(carried));
      cy.title = carried ? word + ' 할 일에 있습니다. 누르면 ' + word + ' 할 일에서 뺍니다.' : word + ' 할 일로 이어서 씁니다.';
      cy.onclick = carry;
      var icon = carried ? ICON.check : ICON.carry;
      if (cy.firstChild.innerHTML !== icon) cy.firstChild.innerHTML = icon;
      if (cy.lastChild.textContent !== label) cy.lastChild.textContent = label;
    } else cy = null;
    if (row) {
      row.classList.toggle('aj-carried', carried);
      var tail = row.lastChild;
      if (cy && tail !== cy) row.replaceChild(cy, tail);
      else if (!cy && tail.classList.contains('aj-cy')) row.replaceChild(h('span'), tail);
      return;
    }
    row = h('div', { class: 'rv' + (it.l ? ' l1' : '') + (it.d ? ' done' : '') + (carried ? ' carried' : ''), role: 'listitem', 'data-menu': 'rv', 'data-i': i },
      h('button', { type: 'button', class: 'gut cb' + (it.d ? ' on' : ''), role: 'checkbox', 'aria-checked': String(it.d), 'aria-label': (it.d ? '끝냄 취소: ' : '끝냄 표시: ') + it.t, html: ICON.check }),
      h('span', { class: 'rv-t' }, richText(it.t), it.c && !it.l ? h('span', { class: 'carry-badge', title: md(it.c) + '에 처음 계획한 일입니다.', html: ICON.carry + '<span>' + md(it.c) + '</span>' }) : null),
      cy || h('span'));
    row.addEventListener('click', function (e) {
      if (e.target.closest('a, .aj-cy, .aj-rv-ed')) return;
      var sel = getSelection(); if (sel && String(sel).trim() && !sel.isCollapsed) return;
      // 글을 누르면 고친다 — 직전 영업일에 적은 일도 글을 바로잡을 수 있게(원준 2026-12-11). 끝냄은 동그라미 · 줄의 빈 곳.
      var tx = e.target.closest('.aj-rv-t'); if (tx) { editReviewText(ctx, i, tx); return; }
      toggleScrumItem(S.me.id, ctx.pd, 'plan', i);
      renderReview(ctx);
      var b = ctx.review.children[i] && ctx.review.children[i].querySelector('.aj-cb'); if (b) { b.parentNode.classList.add('aj-pop'); setTimeout(function () { b.parentNode.classList.remove('aj-pop'); }, 300); }
    });
    ctx.review.appendChild(row);
  });
  ctx.reviewKey = reviewKey;
  ctx.revProg.textContent = '';
  if (topN) {
    var pct = Math.round(doneN / topN * 100);
    ctx.revProg.appendChild(h('i', null, h('b', { style: 'width:' + pct + '%' })));
    ctx.revProg.appendChild(h('span', null, topN + '개 중 ' + doneN + '개 끝냄'));
  }
  ctx.revProg.hidden = !topN;
  var all: any = [];
  rest.forEach(function (g) { all.push(g.it); g.subs.forEach(function (s) { all.push(s); }); });
  ctx.carryAll.hidden = !(ctx.cur && rest.length >= 2);
  ctx.carryAll.textContent = '';
  ctx.carryAll.appendChild(h('span', { html: ICON.carry }));
  ctx.carryAll.appendChild(h('span', null, '남은 ' + rest.length + '개 모두 ' + word + '로'));
  ctx.carryAll.title = '안 끝낸 일을 ' + word + ' 할 일로 한꺼번에 이어서 씁니다.';
  ctx.carryAll.onclick = function () { carryToToday(all, ctx.pd); };
  var plan = tops(ctx.plan.get()), pd2 = plan.filter(function (x) { return x.d; }).length;
  ctx.planSub.textContent = plan.length ? plan.length + '개' + (pd2 ? ' · ' + pd2 + '개 끝냄' : '') : '';
  renderPreview(ctx);
}
/** 직전 영업일 줄의 글을 그 자리에서 고친다 — Enter · 칸을 벗어나면 저장, Esc 는 그대로 둔다. 비우면 고치지 않는다(지우기는 메뉴). */
function editReviewText(ctx: any, i: number, tx: any): void {
  var pr = scrumOf(S.me.id, ctx.pd), items = parseItems(pr && pr.plan), it = items[i]; if (!it || tx.querySelector('.aj-rv-ed')) return;
  var ta = h('textarea', { class: 'rv-ed', rows: '1', spellcheck: 'false', 'aria-label': mdw(ctx.pd) + ' 할 일 고치기' }) as HTMLTextAreaElement;
  ta.value = it.t;
  var fit = function () { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
  var done = false;
  var finish = function (save: boolean) {
    if (done) return; done = true; ctx.editing = false;
    ctx.reviewKey = null; // Restore the read row even when Escape/blur saves no change.
    var v = ta.value.replace(/\s+$/, '');
    if (save && v.trim() && v !== it.t) setScrumItemText(S.me.id, ctx.pd, i, v);
    renderReview(ctx);
  };
  ta.addEventListener('input', fit);
  ta.addEventListener('keydown', function (e: KeyboardEvent) {
    if (e.isComposing || (e as any).keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  ta.addEventListener('blur', function () { finish(true); });
  ta.addEventListener('click', function (e) { e.stopPropagation(); });
  ctx.editing = true;
  tx.textContent = ''; tx.appendChild(ta);
  fit(); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
}
function setScrumItemText(m: string, day: string, n: number, t: string): void {
  if (!isMe(m)) return;
  var r = scrumOf(m, day), arr = parseItems(r && r.plan); if (!arr[n]) return;
  var before = (r && r.plan) || '[]';
  arr[n].t = t;
  saveScrum(day, { plan: dumpItems(arr) });
  renderSoon();
  toast('글을 고쳤습니다.', '되돌리기', function () { saveScrum(day, { plan: before }); if (compose && compose.pd === day) renderReview(compose); renderSoon(); });
}
// 윗줄 하나와 그 밑의 안 끝낸 세부 항목
function withSubs(items?: any, i?: any) {
  var out: any = [items[i]];
  for (var j = i + 1; j < items.length && items[j].l; j++) if (!items[j].d) out.push(items[j]);
  return out;
}
// «오늘로 넘김» 을 다시 누르면 오늘 할 일에서 그 일(과 세부 항목)을 뺀다 — 되돌리기 가능
function uncarry(ctx?: any, it?: any) {
  var n = ctx.plan.removeTops(function (x) { return simText(x.t, it.t) >= SIM; });
  if (!n) return;
  renderReview(ctx);
  toast(ctx.planName + '에서 뺐습니다.', '되돌리기', function () { ctx.plan.undo(); renderReview(ctx); });
}
function renderPreview(ctx?: any) {
  if (!ctx || !ctx.pvd || !ctx.pvd.open) return;
  ctx.pv.innerHTML = scrumHtml(S.me.id, ctx.day).replace(/^<meta[^>]*>/, '');
}
function syncCompose(ctx?: any) {
  var me = S.me.id, r = scrumOf(me, ctx.day), pr = scrumOf(me, ctx.pd);
  if (!ctx.plan.focused() && !hasPending('scrums', { member: me, day: ctx.day })) {
    var want = (r && r.plan) || '[]'; if (cdump(parseItems(want)) !== cdump(ctx.plan.get())) ctx.plan.set(parseItems(want));
  }
  if (!ctx.extra.focused() && !hasPending('scrums', { member: me, day: ctx.pd })) {
    var w2 = (pr && pr.extra) || '[]'; if (cdump(parseItems(w2)) !== cdump(ctx.extra.get())) ctx.extra.set(parseItems(w2));
  }
  renderReview(ctx);
}
function editDay(day?: any) {
  S.editDay = day && day !== planDay() ? day : null;
  if (S.tab !== 'scrum') { S.tab = 'scrum'; navTab('scrum'); }
  S.mode = 'mine';
  S.week = mondayOf(S.editDay || todayKey());
  renderAll();
  savePrefs();
  $('#aj-main').scrollTo({ top: 0, behavior: 'smooth' });
  setTimeout(function () { if (compose) compose.plan.focusEnd(); }, 60);
}

// ───────── 통계
function weekStats(m?: any, wk?: any) {
  var st: any = { days: 0, plan: 0, done: 0, extra: 0, carried: 0 };
  for (var i: any = 0; i < 7; i++) {
    var d = addDays(wk, i), r = scrumOf(m, d); if (!r) continue;
    var p = tops(parseItems(r.plan)), x = tops(parseItems(r.extra));
    if (p.length) st.days++;
    st.plan += p.length; st.extra += x.length;
    p.forEach(function (it) { if (it.d) st.done++; if (it.c) st.carried++; });
  }
  st.rate = st.plan ? Math.round(st.done / st.plan * 100) : null;
  return st;
}
function bizDaysIn(wk?: any) { var n: any = 0, t = todayKey(); for (var i: any = 0; i < 5; i++) if (addDays(wk, i) <= t) n++; return n || 5; }
function staleItems(m?: any, wk?: any) {
  var map: any = {};
  for (var i: any = 0; i < 7; i++) {
    var d = addDays(wk, i), r = scrumOf(m, d); if (!r) continue;
    parseItems(r.plan).forEach(function (it, n) {
      if (!it.c) return;
      var age = bizBetween(it.c, d); if (age < 2) return;
      var k = norm(it.t), cur = map[k];
      if (!cur || d >= cur.day) map[k] = { t: it.t, c: it.c, day: d, age: age, d: it.d, n: n };
    });
  }
  return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.age - a.age; });
}

// ───────── 그리기
// 위계 — ① 페이지: 스크럼 · 회고  ② 보기: 팀 보기(읽기) · 쓰기(내 것)  ③ 그 보기의 도구: 주 옮기기 · 계획 밖 보기
// 스크럼을 쓰는 날 — 평일이면 오늘, 주말이면 다음 월요일(월요일 스크럼 = 금요일에 한 일 + 월요일 할 일)
function planDay() { var t = todayKey(); return dow(t) < 5 ? t : addDays(t, 7 - dow(t)); }
function hasScrum(r?: any) { return !!r && !!(parseItems(r.plan).length || parseItems(r.extra).length || String(r.note || '').trim()); }
var renderT: any = 0;
function renderSoon() { clearTimeout(renderT); renderT = setTimeout(renderLive, 220); }
// 쓰고 있는 칸(편집기)은 그대로 두고 둘레만 다시 그린다
function renderLive() {
  if (!S.me || !$('#aj-scrumView')) return;
  if (S.tab === 'scrum') { if (S.mode === 'team') renderTeam(); else renderWriteSide(); }
  else if (S.rmode === 'team') renderRetroTeam(); else renderRetroSide();
  updateNudges();
}


function seg(label?: any, opts?: any, cur?: any, onPick?: any, cls?: any) {
  var g = h('div', { class: 'seg ' + (cls || ''), role: 'radiogroup', 'aria-label': label });
  opts.forEach(function (o) {
    g.appendChild(h('button', { type: 'button', role: 'radio', 'aria-checked': String(cur === o[0]), 'data-v': o[0], onclick: function () { if (cur !== o[0]) onPick(o[0]); } }, o[1]));
  });
  return g;
}
function ensureCompose() {
  var slot = $('#aj-composeSlot');
  var day = S.editDay || planDay(), key = S.me.id + '|' + day;
  if (!compose || compose.key !== key) { if (compose) compose.slack.dispose(); compose = buildCompose(day); slot.textContent = ''; slot.appendChild(compose.el); }
  else { if (compose.el.parentNode !== slot) { slot.textContent = ''; slot.appendChild(compose.el); } syncCompose(compose); }
}

// ───────── 목록(읽기) — 윗줄만 보이고, 들여 쓴 세부 항목은 «세부 N개» 를 눌러야 펼쳐진다
function tops(a?: any) { return a.filter(function (x) { return !x.l; }); }
function progEl(plan?: any) {
  plan = tops(plan);
  var d = plan.filter(function (x) { return x.d; }).length, pct = plan.length ? Math.round(d / plan.length * 100) : 0;
  return h('span', { class: 'prog', title: '할 일 ' + plan.length + '개 중 ' + d + '개 끝냄' }, h('i', null, h('b', { style: 'width:' + pct + '%' })), d + '/' + plan.length);
}
function moreBtn(label?: any) { return h('button', { type: 'button', class: 'more', 'aria-label': label || '더 보기', title: '메뉴(우클릭과 같습니다)', html: ICON.more, onclick: function (e) { e.stopPropagation(); var host = e.currentTarget.closest('[data-menu]'); openMenuFor(host, null); } }); }
function itemRow(it?: any, n?: any, ctx?: any) {
  var own = isMe(ctx.m);
  var li = h('li', { class: 'ck-i' + (it.d ? ' done' : ''), 'data-menu': ctx.kind || 'si', 'data-m': ctx.m, 'data-sec': ctx.sec, 'data-i': n });
  if (ctx.day) li.dataset.day = ctx.day; if (ctx.week) li.dataset.week = ctx.week;
  if (ctx.mark === 'status') {
    var can = own && ctx.toggle;
    li.appendChild(h(can ? 'button' : 'span', can
      ? { type: 'button', class: 'st-ic', role: 'checkbox', 'aria-checked': String(!!it.d), 'aria-label': (it.d ? '끝냄 취소: ' : '끝냄 표시: ') + it.t, html: ICON.check, onclick: function (e) { e.stopPropagation(); ctx.toggle(n); } }
      : { class: 'st-ic', role: 'img', 'aria-label': it.d ? '끝냄' : '안 끝냄', html: ICON.check }));
  } else if (ctx.mark === 'tick') li.appendChild(h('span', { class: 'tick', html: ICON.check }));
  else li.appendChild(h('span', { class: 'bul' }));
  // 요일별 보기는 같은 일 잇기(weekFlow)로 «처음 계획한 날» 과 «이어 간 날» 을 단다
  var fl = ctx.flow && ctx.sec === 'plan' && !it.l ? ctx.flow[ctx.day + '|' + n] : null;
  if (fl && fl.th) li.dataset.th = fl.th;
  var from = ctx.flow ? fl && fl.from : it.c;
  var body = h('div', { class: 'ck-b' }, h('span', { class: 'ck-t' }, richText(it.t),
    from && ctx.sec === 'plan' ? h('span', { class: 'carry-badge', title: md(from) + '에 처음 계획한 일입니다.' + (fl && fl.age ? ' 이 날이 ' + fl.age + '영업일째입니다.' : ''), html: ICON.carry + '<span>' + md(from) + '</span>' }) : null,
    fl && fl.next ? h('span', { class: 'go', title: '끝내지 않고 ' + mdw(fl.next) + '에 이어서 했습니다.', html: ICON.arrow + '<span>' + md(fl.next) + '</span>' }) : null));
  li.appendChild(body);
  return li;
}
function itemList(items?: any, ctx?: any) {
  var ul = h('ul', { class: 'ck' }), groups: any = [];
  items.forEach(function (it, n) { if (it.l && groups.length) groups[groups.length - 1].subs.push({ it: it, n: n }); else groups.push({ it: it, n: n, subs: [] }); });
  groups.forEach(function (g) {
    var li = itemRow(g.it, g.n, ctx);
    if (g.subs.length) {
      var key: any = [ctx.kind || 'si', ctx.m, ctx.day || ctx.week, ctx.sec, g.n].join('|'), open = !ctx.fold || !!S.open[key];
      var sub = h('ul', { class: 'ck subs', hidden: !open });
      g.subs.forEach(function (s) { sub.appendChild(itemRow(s.it, s.n, ctx)); });
      var body = $('.aj-ck-b', li);
      if (ctx.fold) {
        var dn = g.subs.filter(function (s) { return s.it.d; }).length;
        var btn = h('button', { type: 'button', class: 'subs-btn', 'aria-expanded': String(open), title: '세부 항목 보기/접기',
          onclick: function (e) { e.stopPropagation(); var o = !S.open[key]; if (o) S.open[key] = 1; else delete S.open[key]; btn.setAttribute('aria-expanded', String(o)); sub.hidden = !o; } },
          h('span', { html: ICON.right }), '세부 ' + g.subs.length + '개' + (ctx.mark === 'status' && dn ? ' · ' + dn + '개 끝냄' : ''));
        body.appendChild(btn);
      }
      body.appendChild(sub);
    }
    ul.appendChild(li);
  });
  return ul;
}
// 처음 고를 날 — 평일이면 오늘, 아니면 그 주에서 누가 쓴 가장 늦은 날
function pickDay(days?: any, ms?: any) {
  if (S.day && days.indexOf(S.day) >= 0) return S.day;
  var t = todayKey();
  if (days.indexOf(t) >= 0 && dow(t) < 5) return t;
  var best: any = null, past: any = null;
  days.forEach(function (d) { if (d > t) return; past = d; if (ms.some(function (m) { return hasScrum(scrumOf(m, d)); })) best = d; });
  return best || past || days[0];
}

// ───────── 스크럼 — 팀 보기(읽기)
// ───────── 같은 일 알아보기(규칙) — 넘겨 온 날짜(c) · 같은 글 · 비슷한 글(글자 두 개씩 겹침 0.6 이상, 한쪽이 다른 쪽을 품음)
// 직전 영업일 계획에서 이 글과 같은 일(안 끝낸 것) — 이어 쓴 일의 «처음 계획한 날» 을 찾는다
function prevOpenMatch(m?: any, pd?: any, t?: any) {
  var r = scrumOf(m, pd), best: any = null, bs: any = 0;
  parseItems(r && r.plan).forEach(function (y) { if (y.l || y.d) return; var s = simText(y.t, t); if (s >= SIM && s > bs) { bs = s; best = y; } });
  return best;
}

function renderTeam() { if (S.tview === 'thread') renderThreads(); else renderBoard(); }
// ───────── 스크럼 — 팀 보기 기본: 요일별. 사람마다 한 줄, 요일마다 한 칸에 그날 적은 할 일을 그대로.
// 같은 일은 규칙으로 잇는다(weekThreads) — 넘겨 받은 일엔 «↪ 처음 계획한 날», 다음 날로 넘긴 일엔 «→ 이어 간 날».
// 줄에 마우스를 올리면(손가락은 누르면) 한 주 안의 같은 일이 함께 밝아진다.
function weekFlow(m?: any, days?: any) {
  var flow: any = {};
  weekThreads(m, days, 'plan').forEach(function (tr, ti) {
    tr.occ.forEach(function (o, k) {
      var j = k; while (j > 0 && !tr.occ[j - 1].it.d) j--;
      var from = j === 0 ? tr.origin : tr.occ[j].day;
      var f: any = { th: tr.occ.length > 1 ? m + ':' + ti : null, from: from < o.day ? from : null, next: !o.it.d && k < tr.occ.length - 1 ? tr.occ[k + 1].day : null };
      if (f.from) f.age = bizBetween(f.from, o.day) + 1;
      flow[o.day + '|' + o.n] = f;
    });
  });
  return flow;
}
function renderBoard() {
  var root = $('#aj-scrumTeam'); if (!root || !S.me) return;
  var main = $('#aj-main'), keep = main.scrollTop, old = $('.aj-wk-scroll', root), keepX = old && root.dataset.week === S.week ? old.scrollLeft : null;
  var ms = members(), days = shownDays(S.week, ms), t = todayKey();
  root.textContent = ''; root.dataset.week = S.week;
  var grid = h('div', { class: 'wk', style: '--n:' + days.length }), n = days.length;
  // 휴대폰에서는 칸을 날짜별로 위아래로 쌓는다(최근 날이 위) — --o 가 그 순서
  var later = days.map(function (d) { return d > t && !ms.some(function (m) { return hasScrum(scrumOf(m, d)); }); });
  days.forEach(function (d, ci) {
    grid.appendChild(h('div', { class: 'wk-dh' + (d === t ? ' today' : '') + (later[ci] ? ' later' : ''), 'data-day': d, title: mdLong(d), style: '--o:' + (n - 1 - ci) * 100 },
      h('b', null, DOW[dow(d)]), h('span', null, md(d)), d === t ? h('em', null, '오늘') : null));
  });
  ms.forEach(function (m, pi) {
    var st = weekStats(m, S.week), nb = bizDaysIn(S.week), flow = weekFlow(m, days);
    grid.appendChild(h('div', { class: 'wk-p' }, h('div', { class: 'wk-pin' }, person(m),
      h('span', { class: 'wk-ps' }, st.days + '/' + nb + '일 씀' + (st.rate == null ? '' : ' · 할 일 ' + st.plan + '개 중 ' + st.done + '개 끝냄')))));
    days.forEach(function (d, ci) {
      var c = boardCell(m, d, flow, t);
      c.style.setProperty('--o', (n - 1 - ci) * 100 + 1 + pi);
      if (later[ci]) c.classList.add('aj-later');
      grid.appendChild(c);
    });
  });
  var sc = h('div', { class: 'wk-scroll' }, grid);
  root.appendChild(h('section', { class: 'card wkc', 'aria-label': weekName(S.week) + ' 팀 스크럼' }, sc));
  wireFlow(grid);
  main.scrollTop = keep;
  if (sc.scrollWidth > sc.clientWidth + 4) {
    if (keepX != null) sc.scrollLeft = keepX;
    else {
      var tgt = $('.aj-wk-dh.aj-today', grid);
      if (!tgt) { var hs = grid.querySelectorAll('.aj-wk-dh'); for (var i = hs.length - 1; i >= 0; i--) { if (hs[i].dataset.day <= t && ms.some(function (m) { return hasScrum(scrumOf(m, hs[i].dataset.day)); })) { tgt = hs[i]; break; } } }
      if (tgt) sc.scrollLeft = Math.max(0, tgt.offsetLeft);
    }
  }
}
function boardCell(m?: any, d?: any, flow?: any, t?: any) {
  var r = scrumOf(m, d), plan = parseItems(r && r.plan), ex = parseItems(r && r.extra), note = String((r && r.note) || '').trim();
  var has = plan.length || note || (S.showExtra && ex.length);
  var c = h('div', { class: 'wk-c' + (d === t ? ' today' : '') + (has ? '' : ' is-empty'), 'data-menu': 'sc', 'data-m': m, 'data-day': d, 'aria-label': shortName(m) + ' ' + mdw(d) + ' 스크럼' });
  var who = h('span', { class: 'wk-who' }, person(m));
  if (!has) {
    var none = h('div', { class: 'wk-ch empty' }, who, d <= t && dow(d) < 5 ? h('p', { class: 'wk-none' }, d === t ? '아직 안 썼습니다.' : '안 썼습니다.') : null);
    c.appendChild(none);
    if (isMe(m) && d === planDay()) (narrow(599) ? none : c).appendChild(h('button', { type: 'button', class: 'chip', onclick: function () { editDay(d); } }, '스크럼 쓰기'));
    return c;
  }
  var head = h('div', { class: 'wk-ch' }, who);
  if (plan.length) head.appendChild(progEl(plan));
  if (r && r.written_at && plan.length) head.appendChild(h('span', { class: 'pc-time', title: '처음 쓴 시각입니다.' }, hhmm(r.written_at)));
  head.appendChild(h('span', { class: 'grow' }));
  head.appendChild(moreBtn(shortName(m) + ' ' + mdw(d) + ' 메뉴'));
  c.appendChild(head);
  // 내 줄은 동그라미를 눌러 끝냄을 바꾼다(남의 줄은 보기만 — 원준 2026-12-09 «내 줄은 눌러서 체크되게»)
  if (plan.length) c.appendChild(itemList(plan, { m: m, day: d, sec: 'plan', mark: 'status', fold: true, flow: flow, toggle: ownToggle(m, d) }));
  if (S.showExtra && ex.length) c.appendChild(h('div', { class: 'wk-x' }, h('div', { class: 'wk-xt' }, '계획에 없이 한 일'), itemList(ex, { m: m, day: d, sec: 'extra', mark: 'tick', fold: true })));
  if (note) c.appendChild(h('div', { class: 'wk-note', title: note }, note));
  return c;
}
function wireFlow(grid?: any) {
  var cur: any = null;
  function set(th?: any) {
    if (th === cur) return; cur = th;
    grid.classList.toggle('aj-flowing', !!th);
    Array.prototype.forEach.call(grid.querySelectorAll('.aj-hl'), function (x) { x.classList.remove('aj-hl'); });
    if (th) Array.prototype.forEach.call(grid.querySelectorAll('[data-th="' + th + '"]'), function (x) { x.classList.add('aj-hl'); });
  }
  grid.addEventListener('mouseover', function (e) { if (COARSE.matches) return; var li = e.target.closest && e.target.closest('[data-th]'); set(li ? li.dataset.th : null); });
  grid.addEventListener('mouseleave', function () { if (!COARSE.matches) set(null); });
  grid.addEventListener('click', function (e) {
    if (!COARSE.matches || e.target.closest('button, a')) return;
    var li = e.target.closest('[data-th]'); set(li && li.dataset.th !== cur ? li.dataset.th : null);
  });
}
// ───────── 스크럼 — 팀 보기(읽기) 둘째 꼴: 한 주 이어 보기 + 고른 날 스크럼
// 사람마다 할 일을 «같은 일» 끼리 한 줄로 잇는다. 줄 = 일, 칸 = 요일. 안 끝내고 다음 날 또 적으면 선으로 이어진다.
function weekThreads(m?: any, days?: any, sec?: any) {
  var th: any = [];
  days.forEach(function (d, col) {
    var r = scrumOf(m, d), items = parseItems(r && r[sec]), groups: any = [], used: any = {};
    items.forEach(function (it, n) { if (it.l && groups.length) groups[groups.length - 1].subs.push({ it: it, n: n }); else groups.push({ it: it, n: n, subs: [] }); });
    groups.forEach(function (g) {
      var best = -1, bs: any = 0;
      th.forEach(function (tr, ti) {
        if (used[ti]) return;
        var last = tr.occ[tr.occ.length - 1]; if (last.col >= col) return;
        var s = simText(last.it.t, g.it.t);
        // 넘겨 온 일(c)은 c 날에 있던 일과 잇는다 — 다만 날짜만으로는 그날의 어느 일인지 모르니 글도 조금은 닮아야 한다(C_SIM).
        //  예: «경영전략 팀플»(12/1) → «경영 팀플»(12/2, c=12/1) 은 0.5 라 SIM 에 못 미치지만 잇는다. 같은 날 처음 적은 다른 일과는 잇지 않는다.
        if (g.it.c && s >= C_SIM && (tr.origin === g.it.c || tr.occ.some(function (o) { return o.day === g.it.c; }))) s = Math.max(s, 0.95 + s / 100);
        s += last.col / 1000;   // 비슷하면 가까운 날 것과 잇는다
        if (s >= SIM && s > bs) { bs = s; best = ti; }
      });
      var oc: any = { col: col, day: d, it: g.it, n: g.n, subs: g.subs };
      if (best >= 0) { used[best] = 1; th[best].occ.push(oc); }
      else { th.push({ origin: g.it.c || d, occ: [oc] }); used[th.length - 1] = 1; }
    });
  });
  return th;
}
function subThreads(tr?: any) {
  var st: any = [];
  tr.occ.forEach(function (o) {
    var used: any = {};
    o.subs.forEach(function (s) {
      var best = -1, bs: any = 0;
      st.forEach(function (x, xi) { if (used[xi]) return; var l = x.occ[x.occ.length - 1]; if (l.col >= o.col) return; var v = simText(l.it.t, s.it.t) + l.col / 1000; if (v >= SIM && v > bs) { bs = v; best = xi; } });
      var oc: any = { col: o.col, day: o.day, it: s.it, n: s.n };
      if (best >= 0) { used[best] = 1; st[best].occ.push(oc); } else { st.push({ occ: [oc] }); used[st.length - 1] = 1; }
    });
  });
  return st;
}
function renderThreads() {
  var root = $('#aj-scrumTeam'); if (!root || !S.me) return;
  var keep = $('#aj-main').scrollTop;
  delete root.dataset.week;
  var ms = members(), days = shownDays(S.week, ms), sel = pickDay(days, ms), t = todayKey();
  root.textContent = '';
  var tl = h('section', { class: 'card tl', style: '--n:' + days.length, 'aria-label': weekName(S.week) + ' 할 일 이어 보기' });
  var head = h('div', { class: 'tl-row tl-head' }, h('div', { class: 'tl-lab' }, h('span', { class: 'tl-cap' }, '한 주 할 일'),
    h('span', { class: 'tl-legend', 'aria-hidden': 'true' }, h('i', { class: 'mk done', html: ICON.check }), '끝냄', h('i', { class: 'mk' }), '안 끝냄', h('i', { class: 'lg-ln' }), '안 끝내고 넘김', h('i', { class: 'lg-ln again' }), '끝낸 뒤 또 적음')));
  days.forEach(function (d) {
    head.appendChild(h('button', { type: 'button', class: 'tl-dh' + (d === t ? ' today' : '') + (d === sel ? ' sel' : ''), 'aria-pressed': String(d === sel), 'data-day': d, title: mdLong(d) + ' 스크럼 보기',
      onclick: function () { S.day = d; renderTeam(); var p = $('.aj-dayp'); if (p && narrow(1279)) p.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, h('b', null, DOW[dow(d)]), h('span', null, h('i', null, md(d).split('/')[0] + '/'), md(d).split('/')[1]), d === t ? h('em', null, '오늘') : null));
  });
  tl.appendChild(head);
  ms.forEach(function (m) { personBlock(tl, m, days, sel, t); });
  root.appendChild(h('div', { class: 'team' }, tl, dayPanel(sel, ms)));
  $('#aj-main').scrollTop = keep;
}
function personBlock(tl?: any, m?: any, days?: any, sel?: any, t?: any) {
  var st = weekStats(m, S.week), nb = bizDaysIn(S.week);
  var ph = h('div', { class: 'tl-row tl-p' }, h('div', { class: 'tl-lab' }, person(m), h('span', { class: 'tl-ps' }, st.days + '/' + nb + '일 씀' + (st.rate == null ? '' : ' · 끝냄 ' + st.rate + '%'))));
  days.forEach(function (d) {
    var r = scrumOf(m, d), plan = tops(parseItems(r && r.plan)), dn = plan.filter(function (x) { return x.d; }).length;
    ph.appendChild(h('div', { class: 'tl-c tl-pc' + (d === sel ? ' sel' : '') + (plan.length ? '' : ' none'), title: shortName(m) + ' · ' + mdw(d) + (plan.length ? ' · 할 일 ' + plan.length + '개 중 ' + dn + '개 끝냄' : '') }, plan.length ? dn + '/' + plan.length : d > t ? '' : '—'));
  });
  tl.appendChild(ph);
  var th = weekThreads(m, days, 'plan');
  if (!th.length) tl.appendChild(h('div', { class: 'tl-row tl-none' }, h('div', { class: 'tl-lab' }, h('span', { class: 'emptyline' }, '이 주에 쓴 스크럼이 없습니다.'))));
  th.forEach(function (tr) { threadRows(tl, m, tr, days, sel, 'plan'); });
  if (S.showExtra) {
    var xt = weekThreads(m, days, 'extra');
    if (xt.length) { tl.appendChild(h('div', { class: 'tl-row tl-xh' }, h('div', { class: 'tl-lab' }, '계획에 없이 한 일'))); xt.forEach(function (tr) { threadRows(tl, m, tr, days, sel, 'extra'); }); }
  }
}
function threadRows(tl?: any, m?: any, tr?: any, days?: any, sel?: any, sec?: any) {
  var first = tr.occ[0], last = tr.occ[tr.occ.length - 1], pre = !!(first.it.c && first.it.c < days[0]);
  var subs = subThreads(tr), key: any = ['tl', m, sec, first.day, first.n].join('|'), open = !!S.open[key];
  var tx = h('div', { class: 'tl-tx' }, richText(last.it.t));
  if (pre) tx.appendChild(h('span', { class: 'carry-badge', title: md(first.it.c) + '에 처음 계획한 일입니다.', html: ICON.carry + '<span>' + md(first.it.c) + '부터</span>' }));
  if (sec === 'plan' && !last.it.d) {
    var k = tr.occ.length - 1; while (k > 0 && !tr.occ[k - 1].it.d) k--;
    var from = k === 0 ? tr.origin : tr.occ[k].day, age = bizBetween(from, last.day) + 1;
    if (age >= 3) tx.appendChild(h('span', { class: 'tl-age', title: md(from) + '부터 ' + age + '영업일째 안 끝낸 채 이어 오고 있습니다.' }, age + '일째'));
  }
  var earlier = tr.occ.filter(function (o) { return norm(o.it.t) !== norm(last.it.t); }).map(function (o) { return md(o.day) + ' «' + o.it.t + '»'; });
  var lab = h('div', { class: 'tl-lab', title: earlier.length ? '같은 일로 이었습니다: ' + earlier.join(', ') : null }, tx);
  var subRows: any = [];
  if (subs.length) {
    var btn = h('button', { type: 'button', class: 'subs-btn', 'aria-expanded': String(open), onclick: function (e) {
      e.stopPropagation(); var o = !S.open[key]; if (o) S.open[key] = 1; else delete S.open[key];
      btn.setAttribute('aria-expanded', String(o)); subRows.forEach(function (r) { r.hidden = !o; });
    } }, h('span', { html: ICON.right }), '세부 ' + subs.length + '개');
    lab.appendChild(btn);
  }
  var row = h('div', { class: 'tl-row tl-tr' + (last.it.d ? ' done' : '') + (sec === 'extra' ? ' x' : ''), 'data-menu': 'si', 'data-m': m, 'data-day': last.day, 'data-sec': sec, 'data-i': last.n }, lab);
  tlCells(row, m, days, tr.occ, sel, sec, pre);
  tl.appendChild(row);
  subs.forEach(function (s) {
    var sl = s.occ[s.occ.length - 1];
    var r = h('div', { class: 'tl-row tl-tr sub' + (sl.it.d ? ' done' : ''), hidden: !open, 'data-menu': 'si', 'data-m': m, 'data-day': sl.day, 'data-sec': sec, 'data-i': sl.n }, h('div', { class: 'tl-lab' }, h('div', { class: 'tl-tx' }, richText(sl.it.t))));
    tlCells(r, m, days, s.occ, sel, sec, false);
    subRows.push(r); tl.appendChild(r);
  });
}
// 요일 칸 — 그날 적었으면 동그라미(끝냄은 채움), 이어진 날 사이는 선. 안 끝내고 이어 가면 진한 선, 끝낸 뒤 또 적었으면 점선.
function tlCells(row?: any, m?: any, days?: any, occ?: any, sel?: any, sec?: any, pre?: any) {
  var at: any = {}; occ.forEach(function (o) { at[o.col] = o; });
  var lo = occ[0].col, hi = occ[occ.length - 1].col;
  function before(ci?: any, incl?: any) { var b: any = null; occ.forEach(function (o) { if (incl ? o.col <= ci : o.col < ci) b = o; }); return b; }
  function kind(o?: any) { return sec === 'extra' || o.it.d ? 'again' : 'carry'; }
  days.forEach(function (d, ci) {
    var o = at[ci], c = h('div', { class: 'tl-c' + (days[ci] === sel ? ' sel' : '') });
    if (ci >= lo && ci <= hi) {
      if (ci > lo) c.appendChild(h('i', { class: 'ln l ' + kind(before(ci, false)) }));
      if (ci < hi) c.appendChild(h('i', { class: 'ln r ' + kind(before(ci, true)) }));
    }
    if (pre && ci === lo) c.appendChild(h('i', { class: 'ln l carry pre' }));
    if (o) {
      var st = sec === 'extra' ? '계획 밖에 한 일' : o.it.d ? '끝냄' : '안 끝냄';
      c.appendChild(h('span', { class: 'mk' + (sec === 'extra' ? ' x' : o.it.d ? ' done' : ''), 'data-menu': 'si', 'data-m': m, 'data-day': o.day, 'data-sec': sec, 'data-i': o.n, title: mdw(o.day) + ' · ' + st + (o.it.t !== occ[occ.length - 1].it.t ? '\n' + o.it.t : ''), html: o.it.d || sec === 'extra' ? ICON.check : '' }));
    }
    row.appendChild(c);
  });
}
// 오른쪽: 고른 날의 스크럼을 슬랙 꼴 그대로(직전 영업일 한 일 · 할 일 · 메모)
function dayPanel(sel?: any, ms?: any) {
  var card = h('section', { class: 'card scard dayp' }, h('h3', null, mdLong(sel) + ' 스크럼', h('span', null, sel === todayKey() ? '오늘' : '요일을 눌러 바꿉니다')));
  ms.forEach(function (m) { card.appendChild(dayBlock(m, sel)); });
  return h('aside', { class: 'side', 'aria-label': mdLong(sel) + ' 스크럼' }, card);
}
function dayBlock(m?: any, d?: any) {
  var r = scrumOf(m, d), plan = parseItems(r && r.plan), note = String((r && r.note) || '').trim(), t = todayKey();
  var pd = prevBiz(d), pr = scrumOf(m, pd), done = parseItems(pr && pr.plan).filter(function (x) { return x.d; });
  if (S.showExtra) done = done.concat(parseItems(pr && pr.extra));
  if (done.length && done[0].l) done[0] = Object.assign({}, done[0], { l: 0 });
  var has = plan.length || note || (S.showExtra && parseItems(r && r.extra).length);
  var b = h('div', { class: 'db' + (has ? '' : ' is-empty'), 'data-menu': 'sc', 'data-m': m, 'data-day': d, tabindex: '0', 'aria-label': shortName(m) + ' ' + mdw(d) + ' 스크럼' });
  var head = h('div', { class: 'pc-h' }, person(m));
  if (r && r.written_at && plan.length) head.appendChild(h('span', { class: 'pc-time', title: '처음 쓴 시각입니다.' }, hhmm(r.written_at)));
  head.appendChild(h('span', { class: 'grow' }));
  if (plan.length) head.appendChild(progEl(plan));
  if (has || isMe(m)) head.appendChild(moreBtn(shortName(m) + ' ' + mdw(d) + ' 메뉴'));
  b.appendChild(head);
  if (!has) {
    b.appendChild(h('p', { class: 'emptyline' }, d > t ? '아직 오지 않은 날입니다.' : d === t ? '아직 쓰지 않았습니다.' : '이 날은 쓰지 않았습니다.'));
    if (isMe(m) && d <= planDay() && dow(d) < 5) b.appendChild(h('button', { type: 'button', class: 'chip', style: 'margin-top:12px', onclick: function () { editDay(d); } }, d === planDay() ? '스크럼 쓰기' : '이 날 스크럼 쓰기'));
    return b;
  }
  if (done.length) b.appendChild(h('div', { class: 'db-sec', 'data-sec': 'done' }, h('div', { class: 'db-t' }, '직전 영업일 한 일', h('span', null, mdw(pd))), itemList(done, { m: m, day: pd, sec: 'done', kind: 'x', mark: 'tick', fold: true })));
  if (plan.length) b.appendChild(h('div', { class: 'db-sec', 'data-sec': 'plan' }, h('div', { class: 'db-t' }, d === t ? '오늘 할 일' : '할 일'), itemList(plan, { m: m, day: d, sec: 'plan', mark: 'status', fold: true, toggle: ownToggle(m, d) })));
  var ex = parseItems(r && r.extra);
  if (S.showExtra && ex.length) b.appendChild(h('div', { class: 'db-sec xsec', 'data-sec': 'extra' }, h('div', { class: 'db-t' }, '계획에 없이 한 일'), itemList(ex, { m: m, day: d, sec: 'extra', mark: 'tick', fold: true })));
  if (note) b.appendChild(h('div', { class: 'note' }, h('b', null, '메모'), note));
  return b;
}

// ───────── 스크럼 — 쓰기 곁(내 한 주 · 지난주와 견주기 · 계속 넘어오는 일)
function kpi(v?: any, label?: any, delta?: any, unit?: any, dir?: any, prev?: any) {
  var em: any = null;
  // dir: 1 = 늘면 좋음, -1 = 늘면 나쁨(넘겨 온 일), 0 = 좋고 나쁨이 없음
  if (delta != null && delta !== 0) em = h('em', { class: !dir ? 'flat' : (delta > 0) === (dir > 0) ? 'up' : 'down' }, (delta > 0 ? '+' : '') + delta + (unit || ''));
  return h('div', { class: 'kpi' }, h('span', { class: 'kl' }, label), h('b', null, v == null ? '–' : String(v), em), prev != null ? h('span', { class: 'kp0' }, '지난주 ' + prev) : null);
}
function renderWriteSide() {
  var side = $('#aj-writeSide'); if (!side || !compose || !S.me) return;
  renderMyWeek(compose);
  if (compose.pvd && compose.pvd.open) renderPreview(compose);
  var m = S.me.id, day = compose.day, t = todayKey(), w1 = mondayOf(day > t ? t : day), w0 = addDays(w1, -7);
  side.textContent = '';
  var a = weekStats(m, w0), b = weekStats(m, w1);
  side.appendChild(h('section', { class: 'card scard' }, h('h3', null, '지난주 대비', h('span', null, md(w0) + ' – ' + md(addDays(w0, 4)))),
    h('div', { class: 'kpis' },
      kpi(b.days + '일', '스크럼 쓴 날', b.days - a.days, '일', 1, a.days + '일'),
      kpi(b.rate == null ? null : b.rate + '%', '할 일 끝낸 비율', b.rate != null && a.rate != null ? b.rate - a.rate : null, '%p', 1, a.rate == null ? '–' : a.rate + '%'),
      kpi(b.carried + '개', '넘겨 온 일', b.carried - a.carried, '', -1, a.carried + '개'),
      kpi(b.extra + '개', '계획 밖에 한 일', b.extra - a.extra, '', 0, a.extra + '개'))));
  var stale = staleItems(m, w1);
  if (stale.length) {
    var ul = h('ul', { class: 'ck' });
    stale.forEach(function (s) {
      ul.appendChild(h('li', { class: 'ck-i' + (s.d ? ' done' : ''), 'data-menu': 'si', 'data-m': m, 'data-day': s.day, 'data-sec': 'plan', 'data-i': s.n },
        h('span', { class: 'st-ic', html: ICON.check }),
        h('div', { class: 'ck-b' }, h('span', { class: 'ck-t' }, richText(s.t)), h('span', { class: 'age' }, md(s.c) + '부터 ' + (s.age + 1) + '일째' + (s.d ? ' · 끝냄' : '')))));
    });
    side.appendChild(h('section', { class: 'card scard stale' }, h('h3', null, '계속 넘어오는 일', h('span', null, stale.length + '개')), ul));
  }
}
// 쓰기 칸 머리의 내 한 주 — 날마다 끝낸 수, 누르면 그날 것을 고친다
function renderMyWeek(ctx?: any) {
  var el = ctx && ctx.weekEl; if (!el) return;
  // 주말엔 막 끝난 주 + 다음 월요일(쓰는 날)
  var m = S.me.id, day = ctx.day, t = todayKey(), pd = planDay(), w1 = mondayOf(day > t ? t : day), list: any = [];
  for (var i: any = 0; i < 5; i++) list.push(addDays(w1, i));
  if (list.indexOf(day) < 0) list.push(day);
  el.textContent = '';
  list.forEach(function (d) {
    var r = scrumOf(m, d), plan = tops(parseItems(r && r.plan)), dn = plan.filter(function (x) { return x.d; }).length, later = d > pd;
    el.appendChild(h('button', { type: 'button', class: 'wd' + (d === t ? ' today' : ''), 'aria-pressed': String(d === day), 'data-day': d, disabled: later ? true : null,
      title: mdLong(d) + (plan.length ? ' · 할 일 ' + plan.length + '개 중 ' + dn + '개 끝냄' : later ? '' : ' · 안 씀'),
      onclick: function () { if (d !== day) editDay(d); } },
      h('b', null, DOW[dow(d)]), h('span', { class: 'wd-d' }, md(d)), h('span', { class: 'wd-n' + (plan.length ? '' : ' none') }, plan.length ? dn + '/' + plan.length : later ? '' : '—')));
  });
}

// ───────── 회고
var retroEd: any = null;
var PH: any = {
  keep: ['계속 유지할 것', '목표를 달성하거나 긍정적인 결과를 만든 행동과 습관을 적습니다.', '일정 관리 툴을 매일 점검해 마감 기한을 지켰다.'],
  problem: ['아쉬웠거나 막혔던 것', '비난이나 자책 대신 사실과 원인 중심으로 불편했던 지점을 적습니다.', '요구사항 변경을 늦게 공유해 재작업 시간이 길어졌다.'],
  tries: ['다음번에 시도할 액션', 'Problem을 해결할 구체적이고 실행 가능한 행동 1~2가지를 정합니다.', '변경 사항이 생기면 당일 채널에 바로 공유하고 영향 범위를 함께 적는다.']
};
var TIPS: any = [['사실 기반', '추상적인 감상보다 구체적인 상황과 결과를 적습니다.'], ['실행 중심', '개선할 점은 \'더 열심히 하기\'보다 \'어떻게 행동을 바꿀지\'로 적습니다.'], ['우선순위 제한', '개선 항목은 한 번에 너무 많이 잡지 않고 핵심만 골라 다음 주기에 적용합니다.']];
function tipsBox() {
  var box = h('details', { class: 'tips' }, h('summary', null, '작성 팁과 예시'));
  var ul = h('ul');
  KPT.forEach(function (k, idx) { ul.appendChild(h('li', null, h('b', { class: 'kpt-c ' + 'KPT'.charAt(idx) }, k[1]), ' ' + PH[k[0]][1], h('span', { class: 'ex' }, '예) ' + PH[k[0]][2]))); });
  TIPS.forEach(function (t) { ul.appendChild(h('li', null, h('b', null, t[0]), ' ' + t[1])); });
  box.appendChild(ul);
  return box;
}
function hasRetro(r?: any) { return !!r && KPT.some(function (k) { return parseItems(r[k[0]]).length; }); }
// wk 앞에서 가장 가까운, 쓴 회고가 있는 주(5주 안). who 를 주면 그 사람 것만 본다
function routeRetro(ctx?: any, lines?: any) {
  var cur: any = null, got: any = { keep: [], problem: [], tries: [] };
  lines.forEach(function (x) {
    if (x.head === 'keep' || x.head === 'problem') { cur = x.head; return; }
    if (x.head === 'try') { cur = 'tries'; return; }
    if (x.head) return;
    if (cur) got[cur].push({ t: x.t, l: x.l });
  });
  if (!cur) return false;
  // 슬랙 회고 꼴은 제목이 «•», 항목이 «◦» 라 항목을 한 칸 들여 쓴 것으로 읽힌다 — 한 칸씩 당긴다
  Object.keys(got).forEach(function (k) {
    var arr = got[k]; if (arr.length && arr.every(function (x) { return x.l === 1; })) arr.forEach(function (x) { x.l = 0; });
    if (arr.length) ctx.eds[k].append(arr);
  });
  toast('붙여 넣은 회고를 Keep, Problem, Try로 나눠 담았습니다.');
  return true;
}
// ───────── 회고 — 팀 회고(읽기): Keep · Problem · Try 세 칸, 칸 안에서 사람별로
// ───────── 회고 — 내 회고 쓰기 곁(지난 회고의 Try · 이번 주에 한 일)

// ───────── 주 옮기기 · 페이지 바꾸기
var VV: any = window.visualViewport;
if (VV) {
  var vvSet = function () { var kb = Math.max(0, innerHeight - VV.height - VV.offsetTop); doc.documentElement.style.setProperty('--kb', (kb > 80 ? kb : 0) + 'px'); };
  VV.addEventListener('resize', vvSet);
}

// ───────── 개인 설정(보던 칸)

// ───────── 시작


// ═══ 셸에 옮기며 새로 쓴 것 — 상태 · 페이지 · 기록 잇기 · 회고(주기) ═════════════════════════════════════════════════

// ───────── 상태
var S: any = {
  me: null, owners: {}, scrums: [], retros: [],
  tab: 'scrum', week: mondayOf(todayKey()), mode: null, rmode: null, showExtra: false, tview: 'days',
  day: null, open: {}, editDay: null, today: todayKey(), loaded: false,
  rc: null,            // 보는 회고의 주기 번호(null = 오늘을 품은 주기)
  cycle: null,         // 보는 회고의 주기
  cycles: [],          // 최근 주기(새것부터)
  prev: null,          // 앞 회고({cycle, authors:[{author, tries}]})
  doneItems: [],       // 이 주기에 끝낸 계획 항목
  myItems: [], myItemsDay: null, itemNames: {},
  slack: null,         // 슬랙에서 가져오기 카드({ch, chs, busy, err, plan}) — 닫혀 있으면 null
};
/** 지금 붙어 있는 페이지 · 그 페이지를 품은 셸 칸 · 계획을 그리는 쪽(app.ts) · 주소의 물음표 뒤. */
var P: any = { page: null, center: null, hooks: null, params: null, applied: {} };
/** 이 화면이 지금 보이나 — 셸의 다른 화면에 있을 때는 문서 전체의 사건(우클릭 · 자판)을 건드리지 않는다. */
function live(): boolean { return !!(P.page && P.page.isConnected && !P.page.closest('[hidden]')); }
/** 셸 창이 아니라 이 화면의 너비로 판단한다(사이드바가 열려 있으면 둘이 다르다). */
function narrow(w: number): boolean { return !!P.page && P.page.clientWidth <= w; }
var NOPFX = /^(ds3|pv-face|pava)$/;
function pfx(v: any): string { return String(v).split(/\s+/).filter(Boolean).map(function (c) { return NOPFX.test(c) || c.indexOf('aj-') === 0 ? c : 'aj-' + c; }).join(' '); }
/** 알림은 셸의 것 — 되돌리기 같은 단추 하나를 달 수 있다. */
function toast(msg: string, actLabel?: string, act?: () => void): void {
  shellToast(msg, actLabel && act ? { action: { label: actLabel, run: act }, ms: 6000 } : null);
}
var prevBiz = prevBusinessDay;
/** 그 주에 보일 날 — 월~금, 그리고 누가 쓴 주말. */
function shownDays(wk: string, ms: string[]): string[] {
  var written = new Set<string>();
  for (var i = 5; i < 7; i++) { var d = addDays(wk, i); if (ms.some(function (m) { return hasScrum(scrumOf(m, d)); })) written.add(d); }
  return weekDays(wk, written);
}
function daysSpan(a: string, b: string): number { return Math.round((Date.parse(b) - Date.parse(a)) / 864e5); }

// ───────── 항목(화면의 줄) — 기록의 줄 번호는 k(화면 열쇠)로 이어 둔다
//  저장하면 서버가 줄마다 번호를 돌려준다(line_ids). 그 번호를 같은 열쇠의 줄에 달아야 다음 저장이 그 줄을 제자리에서 고친다
//  (안 그러면 저장할 때마다 줄을 지우고 새로 넣어 끝낸 시각 · 이어 온 Try 가 끊긴다).
var ID_BY_K: Record<string, number> = {};
function parseItems(s: any): any[] {
  if (!s) return [];
  var a = s;
  if (typeof s === 'string') { try { a = JSON.parse(s); } catch (e) { return s.split('\n').filter(function (x) { return x.trim(); }).map(function (t) { return { t: t.trim(), l: 0, d: false, c: null, k: uid() }; }); } }
  if (!Array.isArray(a)) return [];
  return a.filter(function (x) { return x && typeof x.t === 'string' && x.t.trim(); }).map(function (x) {
    return { t: x.t, l: x.l ? 1 : 0, d: !!x.d, c: x.c || null, id: x.id || (x.k && ID_BY_K[x.k]) || null, pi: x.pi || null, cf: x.cf || null, k: x.k || (x.id ? 'i' + x.id : uid()) };
  });
}
function dumpItems(a: any[]): string {
  return JSON.stringify(a.filter(function (x) { return x.t && x.t.trim(); }).map(function (x) {
    if (!x.k) x.k = x.id ? 'i' + x.id : uid();
    var o: any = { t: x.t.replace(/\s+$/, ''), k: x.k };
    if (x.l) o.l = 1; if (x.d) o.d = true; if (x.c) o.c = x.c;
    var id = x.id || ID_BY_K[x.k]; if (id) o.id = id;
    if (x.pi) o.pi = x.pi; if (x.cf) o.cf = x.cf;
    return o;
  }));
}
/** 글만 견준다(번호 · 열쇠는 빼고) — 다시 읽은 것과 쓰던 칸이 같은지. */
function cdump(a: any[]): string { return JSON.stringify(a.filter(function (x) { return x.t && x.t.trim(); }).map(function (x) { return [x.t.replace(/\s+$/, ''), x.l ? 1 : 0, !!x.d, x.c || null, x.pi || null]; })); }
function itemsJson(lines: any[]): string { return dumpItems((lines || []).map(itemOfLine)); }

// ───────── 사람 — 이름과 얼굴은 워크스페이스 명부(셸의 personFace)에서
function ownerOf(id: string): any { return S.owners[id] || null; }
function memberIdOf(id: string): string { var o = ownerOf(id); return o && o.kind === 'agent' ? String(o.member_id || '') : String(id || ''); }
function nameOf(id: string): string {
  var o = ownerOf(id), mid = memberIdOf(id), n = mid ? personDisplayName(mid) : '';
  return n || (o && o.name) || (isMe(id) && S.me.name) || String(id || '');
}
function shortName(id: string): string { return nameOf(id); }
function avatar(id: string): any {
  var o = ownerOf(id);
  if (o && o.kind === 'agent' && !o.member_id) return h('span', { class: 'av agent', 'aria-hidden': 'true' }, (o.name || '?').trim().slice(0, 1));
  var f: any = personFace(memberIdOf(id), 'aj-av', nameOf(id));
  f.setAttribute('aria-hidden', 'true');
  return f;
}
function person(id: string): any { var o = ownerOf(id); return h('span', { class: 'who', title: nameOf(id) + (o && o.kind === 'agent' ? '(에이전트)' : '') }, avatar(id), shortName(id)); }
function members(): string[] {
  var seen: Record<string, 1> = {}, out: string[] = [];
  function push(id: any) { if (id && !seen[id]) { seen[id] = 1; out.push(String(id)); } }
  if (S.me) push(S.me.id);
  S.scrums.forEach(function (r: any) { push(r.member); });
  S.retros.forEach(function (r: any) { push(r.member); });
  var me = out.shift();
  out.sort(function (a, b) {
    var ag = (ownerOf(a) && ownerOf(a).kind === 'agent' ? 1 : 0) - (ownerOf(b) && ownerOf(b).kind === 'agent' ? 1 : 0);
    return ag || nameOf(a).localeCompare(nameOf(b), 'ko');
  });
  if (me) out.unshift(me);
  return out;
}
function noteOwner(o: any): void { if (o && o.id) S.owners[String(o.id)] = o; }

// ───────── 쓰기 — 묶어 둔 고침을 코어 기록에 보낸다(scrum_write · retro_write)
/** 쓰기. save = 스크럼 · 회고 저장(#6578) — 열쇠(op_key)를 싣고 보내므로 시간 제한을 걸고, 창이 닫힐 때는 keepalive 로 보낸다(위 «요청 시간 제한»). */
const post = (path: string, body: Record<string, unknown>, save?: { keepalive?: boolean }): Promise<any> => save
  ? timed(path, { method: 'POST', body: JSON.stringify(body), keepalive: save.keepalive || undefined }, WRITE_MS)
  : api(path, { method: 'POST', body: JSON.stringify(body) });
function localRows(table: string): any[] { return table === 'scrums' ? S.scrums : S.retros; }
function adopt(json: any, ids: any): void {
  if (json == null || !Array.isArray(ids)) return;
  var sent = parseItems(json).filter(function (x) { return x.t.trim(); });
  sent.forEach(function (x, n) { if (ids[n] != null && x.k) ID_BY_K[x.k] = Number(ids[n]); });
}
function relabel(table: string, match: any, keys: string[]): void {
  var r = findRow(table, match); if (!r) return;
  keys.forEach(function (k) { if (r[k] != null) r[k] = dumpItems(parseItems(r[k])); });
}
function upsert(table: string, match: any, fields: any, op?: string, keepalive?: boolean, ver?: string): Promise<any> {
  if (table === 'scrums') {
    var body: any = { day: match.day };
    if (fields.plan !== undefined) body.plan = linesOfItems(parseItems(fields.plan));
    if (fields.extra !== undefined) body.extra = linesOfItems(parseItems(fields.extra));
    if (fields.note !== undefined) { var v = String(fields.note || '').trim(); if (v) body.note_md = v; else body.clear = ['note_md']; }
    if (body.plan === undefined && body.extra === undefined && body.note_md === undefined && !body.clear) return Promise.resolve();
    if (op) body.op_key = op;
    if (ver !== undefined) body.base_updated_at = ver;   // 보던 판(#6578 F)
    return post('/api/ui/record/scrum', body, { keepalive: keepalive }).then(function (res) {
      var ids = (res && res.line_ids) || {};
      adopt(fields.plan, ids.plan); adopt(fields.extra, ids.extra);
      relabel(table, match, ['plan', 'extra']);
      var r = findRow(table, match); if (r && !r.written_at && body.plan && body.plan.length) r.written_at = new Date().toISOString();
      if (r && res && res.updated_at) r.ver = String(res.updated_at);
      return res;
    });
  }
  var cid = Number(String(match.week).slice(1));
  var rb: any = { cycle_id: cid };
  KPT.forEach(function (k) { if (fields[k[0]] !== undefined) rb[k[0]] = linesOfItems(parseItems(fields[k[0]])); });
  if (Object.keys(rb).length < 2) return Promise.resolve();
  if (op) rb.op_key = op;
  return post('/api/ui/record/retro', rb, { keepalive: keepalive }).then(function (res) {
    var ids = (res && res.line_ids) || {};
    KPT.forEach(function (k) { adopt(fields[k[0]], ids[k[0]]); });
    relabel(table, match, ['keep', 'problem', 'tries']);
  });
}
function saveScrum(day: string, fields: any, _markWritten?: boolean): void {
  queueSave('scrums', { member: S.me.id, day: day }, fields);
  updateNudges();
}

// ───────── 읽기 — 보는 주 · 쓰는 날의 주(각각 앞 주까지, 지난주와 견주려고) · 보는 회고의 주기
var loadSeq = 0, refreshT: any = 0, lastSig = '', readFailN = 0;
function refreshSoon(ms?: number): void { clearTimeout(refreshT); refreshT = setTimeout(refresh, ms == null ? 150 : ms); }
function windows(): Array<[string, string]> {
  var need = [S.week, mondayOf(todayKey())];
  if (S.editDay) need.push(mondayOf(S.editDay));
  var ws: Array<[string, string]> = need.map(function (mon) { return [addDays(mon, -10), addDays(mon, 6)] as [string, string]; });
  if (S.cycle && S.tab === 'retro') { var a = S.cycle.period[0], b = S.cycle.period[1]; ws.push([a, daysSpan(a, b) > 90 ? addDays(a, 90) : b]); }
  ws.sort(function (x, y) { return x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0; });
  var out: Array<[string, string]> = [];
  ws.forEach(function (w) {
    var l = out[out.length - 1];
    if (l && w[0] <= addDays(l[1], 1) && daysSpan(l[0], w[1] > l[1] ? w[1] : l[1]) <= 90) { if (w[1] > l[1]) l[1] = w[1]; }
    else out.push([w[0], w[1]]);
  });
  return out;
}
/** 읽은 창들이 그 주기의 (오늘까지 · 앞 90일) 날을 다 품었나. windows() 가 주기를 알면 늘 품으니 되풀이되지 않는다. */
function covered(ws: Array<[string, string]>, c: Cycle): boolean {
  var a = c.period[0], t = todayKey(), b = c.period[1] < t ? c.period[1] : t;
  if (daysSpan(a, b) > 90) b = addDays(a, 90);
  return b < a || ws.some(function (w) { return w[0] <= a && w[1] >= b; });
}
function takeScrums(res: any[]): any[] {
  var rows: any[] = [], seen: Record<string, 1> = {};
  res.forEach(function (r) {
    if (r && r.me && S.me && String(r.me) !== S.me.id) S.me.id = String(r.me);
    ((r && r.entries) || []).forEach(function (e: any) {
      if (!e || !e.owner) return;
      noteOwner(e.owner);
      var key = e.owner.id + '|' + e.day; if (seen[key]) return; seen[key] = 1;
      [].concat(e.plan || [], e.extra || []).forEach(function (l: any) { if (l && l.plan_item_id && l.plan_item_statement) S.itemNames[l.plan_item_id] = l.plan_item_statement; });
      rows.push({ id: e.id, member: String(e.owner.id), day: e.day, plan: itemsJson(e.plan), extra: itemsJson(e.extra), note: e.note_md || '', written_at: e.written_at || null, imported_from: e.imported_from || null, ver: e.updated_at ? String(e.updated_at) : '' });
    });
  });
  return rows;
}
function takeRetro(rt: any, plan: any): any[] {
  if (plan && Array.isArray(plan.cycles)) S.cycles = plan.cycles;
  else if (rt && Array.isArray(rt.cycles)) S.cycles = rt.cycles;
  S.cycle = (rt && rt.cycle) || null;
  S.prev = (rt && rt.previous) || null;
  S.doneItems = (rt && rt.done_items) || [];
  S.doneItems.forEach(function (d: any) { noteOwner(d.owner); });
  if (S.cycle && !S.cycles.some(function (c: any) { return c.id === S.cycle.id; })) S.cycles = [S.cycle].concat(S.cycles).sort(function (a: any, b: any) { return a.period[0] < b.period[0] ? 1 : -1; });
  var rows: any[] = [];
  if (S.cycle) ((rt && rt.authors) || []).forEach(function (a: any) {
    if (!a || !a.author) return;
    noteOwner(a.author);
    var from = S.prev && S.prev.cycle ? S.prev.cycle.period[0] : null;
    rows.push({ member: String(a.author.id), week: 'c' + S.cycle.id, keep: itemsJson(a.keep), problem: itemsJson(a.problem),
      tries: dumpItems((a.tries || []).map(function (l: any) { var x = itemOfLine(l); if (x.cf && !x.c) x.c = from; return x; })), imported_from: a.imported_from || null });
  });
  if (S.prev && S.prev.cycle) (S.prev.authors || []).forEach(function (a: any) {
    if (!a || !a.author) return;
    noteOwner(a.author);
    rows.push({ member: String(a.author.id), week: 'c' + S.prev.cycle.id, tries: itemsJson(a.tries) });
  });
  return rows;
}
function signature(): string {
  return JSON.stringify([S.scrums.map(function (r: any) { return [r.member, r.day, r.plan, r.extra, r.note]; }), S.retros.map(function (r: any) { return [r.member, r.week, r.keep, r.problem, r.tries]; }),
    S.cycle && S.cycle.id, S.cycles.length, S.doneItems.length]);
}
function refresh(): Promise<void> {
  if (!S.me || !live()) return Promise.resolve();
  var seq = ++loadSeq, ep = writeEpoch, ws = windows(), retro = S.tab === 'retro';
  return Promise.all([
    Promise.all(ws.map(function (w) { return api(`/api/ui/record/scrum?from=${w[0]}&to=${w[1]}`); })),
    api('/api/ui/record/retro' + (S.rc ? `?cycle_id=${encodeURIComponent(String(S.rc))}` : '')),
    retro || !S.cycles.length ? api('/api/ui/record/plan').catch(function () { return null; }) : Promise.resolve(null),
  ]).then(function (res: any[]) {
    if (seq !== loadSeq) return;
    if (ep !== writeEpoch || flyingN > 0) { refreshSoon(400); return; }   // 쓰는 사이에 받은 옛 목록은 버린다
    S.scrums = takeScrums(res[0]);
    S.retros = takeRetro(res[1], res[2]);
    // 아직 못 보낸 내 글을 덮어 둔다
    Object.keys(pend).forEach(function (k) { var p = pend[k]; applyLocal(p.table, p.match, p.fields); });
    Object.keys(flying).forEach(function (k) { var p = flying[k]; applyLocal(p.table, p.match, p.fields); });
    Object.keys(later).forEach(function (k) { var p = later[k]; applyLocal(p.table, p.match, p.fields); });
    lastWs = ws; noteSyncPts();
    // 지난번에 저장하지 못하고 기기에 남은 글(#6578)
    restoreDrafts(ws);
    readFailN = 0;
    // 처음 연 회고 주기(주소의 ?c=)는 읽기 전엔 기간을 몰라 그 기간의 스크럼을 못 읽었다 — 알게 됐으니 곧 한 번 더 읽는다
    if (retro && S.cycle && !covered(ws, S.cycle)) refreshSoon(0);
    var sig = signature(), dayChanged = S.today !== todayKey();
    if (dayChanged) { S.today = todayKey(); if (!S.editDay && S.week === mondayOf(addDays(S.today, -1))) S.week = mondayOf(S.today); }
    hideBanner();
    if (!S.loaded || sig !== lastSig || dayChanged) { lastSig = sig; S.loaded = true; renderAll(); }
  }, function (err) {
    if (seq !== loadSeq) return;
    if (!S.loaded) {
      showBanner('스크럼을 불러오지 못했습니다. (' + ((err && err.message) || '알 수 없는 문제') + ')', '다시 불러오기', function () { refresh(); });
      var ld = $('#aj-loading'); if (ld) ld.textContent = '불러오지 못했습니다.';
    } else if (++readFailN >= 2) staleNotice(function () { refresh(); });   // #6578 — 한 번 실패로는 띄우지 않는다
  });
}

// ───────── 스크럼 글(슬랙 형식) — 모양은 shared/model.ts
function scrumPartsOf(m: string, day: string): any {
  var r = scrumOf(m, day), pr = scrumOf(m, prevBiz(day));
  return scrumParts(parseItems(pr && pr.plan), parseItems(pr && pr.extra), parseItems(r && r.plan), (r && r.note) || '');
}
function scrumText(m: string, day: string): string { return scrumSlackText(scrumPartsOf(m, day)); }
function scrumHtml(m: string, day: string): string { return scrumSlackHtml(scrumPartsOf(m, day)); }
function retroKpt(m: string, key: string): any { var r = retroOf(m, key); return { keep: parseItems(r && r.keep), problem: parseItems(r && r.problem), tries: parseItems(r && r.tries) }; }
function retroText(m: string, key: string): string { return retroSlackText(retroKpt(m, key)); }
function retroHtml(m: string, key: string): string { return retroSlackHtml(retroKpt(m, key)); }

// ───────── 계획 항목 — 스크럼의 할 일을 계획 항목에 잇는다(줄 메뉴). 이어진 줄은 끝에 항목 이름이 붙는다.
function loadMyItems(day: string): void {
  if (S.myItemsDay === day) return;
  S.myItemsDay = day;
  api(`/api/ui/record/plan?on=${encodeURIComponent(day)}&owner=me`).then(function (b: any) {
    S.myItems = ((b && b.items) || []).filter(function (x: any) { return ['planned', 'active', 'done'].indexOf(x.status) >= 0; });
    S.myItems.forEach(function (x: any) { S.itemNames[x.id] = x.statement; });
    if (compose && compose.day === day) syncCompose(compose);
  }, function () { S.myItemsDay = null; });
}
function planItemName(id: any): string { return S.itemNames[id] || ('계획 항목 #' + id); }
function planItemMenu(it: any, i: number, ed: any): any[] {
  var list = S.myItems.filter(function (x: any) { return x.status !== 'done' || x.id === it.pi; }).slice(0, 8);
  if (!list.length && !it.pi) return [];
  var out: any[] = ['-'];
  list.forEach(function (x: any) { out.push({ label: (x.id === it.pi ? '✓ ' : '') + '계획 항목: ' + x.statement, run: function () { ed.setPi(i, x.id === it.pi ? null : x.id); } }); });
  if (it.pi && !list.some(function (x: any) { return x.id === it.pi; })) out.push({ label: '계획 항목에서 떼기', run: function () { ed.setPi(i, null); } });
  out.push('-');
  return out;
}

// ───────── 회고 — 주기마다(plan_cycle). 회고의 열쇠는 'c' + 주기 번호
function rkey(): string | null { return S.cycle ? 'c' + S.cycle.id : null; }
function prevKey(): string | null { return S.prev && S.prev.cycle ? 'c' + S.prev.cycle.id : null; }
function cycleName(c: Cycle | null): string { return c ? (c.title || (md(c.period[0]) + ' – ' + md(c.period[1]))) : ''; }
function periodText(c: Cycle | null): string { return c ? md(c.period[0]) + ' – ' + md(c.period[1]) : ''; }
function isCurCycle(c: Cycle | null): boolean { var t = todayKey(); return !!c && c.period[0] <= t && t <= c.period[1]; }
function saveRetro(key: string, fields: any): void { queueSave('retros', { member: S.me.id, week: key }, fields); updateNudges(); }
function buildRetroEditor(key: string): any {
  var me = S.me.id, r = retroOf(me, key), ctx: any = { key: me + '|' + key, week: key, eds: {} }, cy = S.cycle;
  ctx.el = h('section', { class: 'card compose rcompose', 'aria-label': '내 회고 쓰기' });
  ctx.el.appendChild(h('div', { class: 'c-head' },
    h('div', { class: 'c-tt' }, h('span', { class: 'c-title' }, '내 회고'), h('span', { class: 'c-date' }, (isCurCycle(cy) ? '이번 주기 · ' : '') + periodText(cy))),
    h('div', { class: 'c-acts' },
      earlierCycles(cy).length ? h('button', { type: 'button', class: 'chip copy-last', title: '내가 가장 최근에 쓴 회고의 Keep · Problem · Try 를 이번 회고에 붙입니다. 붙인 뒤 고쳐 쓰세요.', onclick: function (e: any) { copyLastRetro(ctx, e.currentTarget); } }, h('span', { html: ICON.copy }), '지난 회고 복사') : null,
      h('button', { type: 'button', class: 'chip primary copy', title: '슬랙에 그대로 붙여 넣을 수 있는 꼴로 복사합니다.', onclick: function () { copyText(retroText(me, key), retroHtml(me, key)); } }, h('span', { html: ICON.copy }), '슬랙 형식으로 복사'))));
  // Keep · Problem · Try 를 가로 세 칸으로 — 스크럼의 «직전 영업일 → 오늘» 두 칸과 같은 판(칸 머리는 검은 동그라미 글자)
  var row = h('div', { class: 'c-grid c3' });
  KPT.forEach(function (k: any, idx: number) {
    var sec = k[0];
    ctx.eds[sec] = ListEditor({
      items: parseItems(r && r[sec]), levels: 2, label: k[1], placeholder: PH[sec][1], rowHint: touchText('적고 [완료]를 누르세요', '적고 Enter를 누르세요. Tab을 누르면 들여씁니다'),
      onChange: function (ed: any) { var f: any = {}; f[sec] = ed.dump(); saveRetro(key, f); renderSoon(); },
      onRoute: function (lines: any) { return routeRetro(ctx, lines); }
    });
    row.appendChild(h('div', { class: 'sec rsec' }, h('div', { class: 'sec-h' }, h('span', { class: 'step', 'aria-hidden': 'true' }, 'KPT'.charAt(idx)), h('span', { class: 'sec-t' }, k[1]), h('span', { class: 'sec-s' }, PH[sec][0])), ctx.eds[sec].root));
  });
  ctx.el.appendChild(row);
  ctx.el.appendChild(h('div', { class: 'c-foot' },
    touchOnly() ? null : h('details', { class: 'keys' }, h('summary', null, '키보드로 쓰기'), h('p', { class: 'hint' }, h('kbd', null, 'Enter'), ' 다음 줄 · ', h('kbd', null, 'Tab'), ' 세부 항목으로 들여쓰기 · ', h('kbd', null, KM + 'Z'), ' 되돌리기. 슬랙의 회고 글(Keep · Problem · Try)을 통째로 붙여 넣으면 칸마다 나눠 담습니다.')),
    tipsBox()));
  return ctx;
}
/** 이 주기보다 앞선 주기들 — 가까운 것부터. */
function earlierCycles(cy: any): any[] {
  if (!cy) return [];
  return (S.cycles || []).filter(function (c: any) { return c && c.id !== cy.id && c.period[0] < cy.period[0]; })
    .sort(function (a: any, b: any) { return a.period[0] < b.period[0] ? 1 : -1; });
}
/** 지난 회고 복사(#6081 · 12/11 회의 «이전 회고를 복사해 오면 편할 듯 — 거기서 수정하는 게 편하니까»).
 *  앞 주기부터 거슬러 올라가며(여섯 주기까지) 내가 쓴 회고를 찾아 Keep · Problem · Try 를 이번 회고 끝에 붙인다. 이미 같은 글이 있는 줄은 건너뛴다.
 *  Try 는 못 지킨 것이면 «이어 온 Try»(앞 Try 를 가리킴)로 붙여 지켰는지가 이어진다. 붙이면 바로 저장되고, 알림의 [되돌리기]로 한 번에 거둔다. */
function copyLastRetro(ctx: any, btn: any): void {
  var list = earlierCycles(S.cycle).slice(0, 6);
  if (!list.length) { toast('앞 주기가 없습니다.'); return; }
  btn.disabled = true;
  var me = String(S.me.id);
  function at(i: number): Promise<any> {
    if (i >= list.length) return Promise.resolve(null);
    return api('/api/ui/record/retro?cycle_id=' + encodeURIComponent(String(list[i].id))).then(function (res: any) {
      var mine = ((res && res.authors) || []).filter(function (a: any) { return a && a.author && String(a.author.id) === me; })[0];
      var any = mine && KPT.some(function (k: any) { return (mine[k[0]] || []).length; });
      return any ? { cycle: list[i], lines: mine } : at(i + 1);
    });
  }
  at(0).then(function (hit: any) {
    btn.disabled = false;
    if (!hit) { toast('앞 주기에 쓴 회고가 없습니다.'); return; }
    var n = 0, used: any[] = [];
    KPT.forEach(function (k: any) {
      var sec = k[0], ed = ctx.eds[sec]; if (!ed) return;
      var have: any = {}; ed.texts().forEach(function (t: string) { have[t] = 1; });
      var add = (hit.lines[sec] || []).filter(function (l: any) { return l && l.body && !have[norm(l.body)]; }).map(function (l: any) {
        var x: any = { t: l.body, l: l.depth ? 1 : 0 };
        if (sec === 'tries' && !l.done && l.id != null) { x.cf = l.id; x.c = hit.cycle.period[0]; }
        return x;
      });
      if (add.length) { ed.append(add); n += add.length; used.push(ed); }
    });
    updateTryBtn(ctx);
    if (!n) { toast(cycleName(hit.cycle) + ' 회고의 글이 이미 다 들어 있습니다.'); return; }
    toast(cycleName(hit.cycle) + ' 회고에서 ' + n + '줄을 복사했습니다. 고쳐 쓰세요.', '되돌리기', function () { used.forEach(function (ed: any) { ed.undo(); }); updateTryBtn(ctx); });
  }, function (err: any) { btn.disabled = false; toast('앞 회고를 읽지 못했습니다. ' + ((err && err.message) || '')); });
}
/** 앞 회고(바로 앞 주기를 건너뛰었으면 그 전 것)의 열쇠 — who 를 주면 그 사람이 Try 를 적었을 때만. */
function lastRetroWeek(_key: string, who?: string): string | null {
  var pk = prevKey(); if (!pk) return null;
  if (!who) return pk;
  var r = retroOf(who, pk);
  return r && parseItems(r.tries).length ? pk : null;
}
function lastTriesOpen(key: string): any[] {
  var lw = lastRetroWeek(key, S.me.id), pr = lw && retroOf(S.me.id, lw);
  return parseItems(pr && pr.tries).filter(function (x) { return !x.d; });
}
function updateTryBtn(ctx: any): void {
  if (!ctx.tryBtn) return;
  var have: any = {}; ctx.eds.tries.texts().forEach(function (t: string) { have[t] = 1; });
  var left = lastTriesOpen(ctx.week).filter(function (x) { return !have[norm(x.t)]; });
  ctx.tryBtn.hidden = !left.length;
  $('.aj-cb-t', ctx.tryBtn).textContent = '못 지킨 Try ' + left.length + '개를 이번 회고로 이어 가기';
}
function pullTries(ctx: any): void {
  var have: any = {}; ctx.eds.tries.texts().forEach(function (t: string) { have[t] = 1; });
  var left = lastTriesOpen(ctx.week).filter(function (x) { return !have[norm(x.t)]; });
  if (!left.length) return;
  var from = S.prev && S.prev.cycle ? S.prev.cycle.period[0] : null;
  ctx.eds.tries.append(left.map(function (x) { return { t: x.t, l: x.l, c: x.c || from, cf: x.id || null }; }));
  updateTryBtn(ctx);
  toast(left.length + '개를 이번 회고 Try로 이어 왔습니다.', '되돌리기', function () { ctx.eds.tries.undo(); updateTryBtn(ctx); });
}
function syncRetroEditor(ctx: any): void {
  var r = retroOf(S.me.id, ctx.week);
  if (!hasPending('retros', { member: S.me.id, week: ctx.week })) {
    KPT.forEach(function (k: any) { var ed = ctx.eds[k[0]]; if (ed.focused()) return; var want = (r && r[k[0]]) || '[]'; if (cdump(parseItems(want)) !== cdump(ed.get())) ed.set(parseItems(want)); });
  }
  updateTryBtn(ctx);
}
function toggleRetroItem(m: string, key: string, sec: string, n: number): void {
  if (!isMe(m)) return;
  var r = retroOf(m, key), arr = parseItems(r && r[sec]); if (!arr[n]) return;
  arr[n].d = !arr[n].d;
  var f: any = {}; f[sec] = dumpItems(arr);
  queueSave('retros', { member: m, week: key }, f);
  renderLive();
  if (retroEd) updateTryBtn(retroEd);
}
function retroItemMenu(m: string, key: string, sec: string, n: number): any {
  var r = retroOf(m, key), it = parseItems(r && r[sec])[n]; if (!it) return null;
  var own = isMe(m), cur = rkey(), older = key !== cur, out: any[] = [];
  if (own && sec === 'tries' && older) out.push({ label: it.d ? '지킴 취소' : '지켰음 표시', run: function () { toggleRetroItem(m, key, sec, n); } });
  if (own && older && retroEd && retroEd.week === cur) {
    out.push({ label: '이번 회고 Try로 이어 가기', run: function () { retroEd.eds.tries.append([{ t: it.t, l: 0, c: it.c || (S.prev && S.prev.cycle ? S.prev.cycle.period[0] : null), cf: it.id || null }]); updateTryBtn(retroEd); toast('이번 회고 Try에 추가했습니다.', '되돌리기', retroEd.eds.tries.undo); } });
    out.push({ label: '이번 회고 Problem에 옮겨 적기', run: function () { retroEd.eds.problem.append([{ t: it.t, l: 0 }]); toast('이번 회고 Problem에 추가했습니다.', '되돌리기', retroEd.eds.problem.undo); } });
  }
  out.push({ label: '글 복사', run: function () { copyText(it.t); } });
  if (sec === 'problem' || sec === 'tries') out.push({ label: '백로그에 올리기', run: function () {
    var cy = S.cycles.find(function (c: any) { return 'c' + c.id === key; }) || (S.prev && S.prev.cycle && 'c' + S.prev.cycle.id === key ? S.prev.cycle : S.cycle);
    raiseToBacklog(it.t, cycleName(cy) + ' 회고 ' + (sec === 'problem' ? 'Problem' : 'Try') + ', ' + shortName(m) + '의 줄에서 올림');
  } });
  return { title: it.t, items: out };
}
function retroCardMenu(m: string, key: string): any {
  var out: any[] = [
    { label: '슬랙 형식으로 복사', run: function () { copyText(retroText(m, key), retroHtml(m, key)); } },
    { label: '글로 복사', run: function () { copyText(retroText(m, key)); } }
  ];
  if (isMe(m) && S.rmode === 'team') out.push('-', { label: '내 회고 고치기', run: function () { setRMode('mine'); } });
  return { title: shortName(m) + ' · ' + cycleName(S.cycle) + ' 회고', items: out };
}
function ensureRetroEditor(): void {
  var mine = $('#aj-retroMine'), key = rkey();
  if (!key) { retroEd = null; mine.textContent = ''; mine.appendChild(noCycleBox()); return; }
  var k2 = S.me.id + '|' + key;
  if (!retroEd || retroEd.key !== k2) { retroEd = buildRetroEditor(key); mine.textContent = ''; mine.appendChild(retroEd.el); }
  else { if (retroEd.el.parentNode !== mine) { mine.textContent = ''; mine.appendChild(retroEd.el); } syncRetroEditor(retroEd); }
}
/** 회고는 주기마다 쓴다 — 이 날을 품은 주기가 없으면 여기서 만든다(한 주짜리). */
function noCycleBox(): any {
  var t = todayKey();
  var make = h('button', { type: 'button', class: 'chip primary', onclick: function () {
    make.disabled = true;
    post('/api/ui/record/plan/cycles', { period_start: mondayOf(t) }).then(function () { toast('이번 주로 주기를 만들었습니다.'); S.rc = null; lastSig = ''; return refresh(); },
      function (e) { make.disabled = false; toast('주기를 만들지 못했습니다. ' + ((e && e.message) || '')); });
  } }, '이번 주로 주기 만들기');
  return h('div', { class: 'card emptybox' }, h('p', null, S.rc ? '이 주기를 찾지 못했습니다.' : '회고는 주기마다 씁니다. 오늘을 품은 주기가 아직 없습니다.'),
    h('div', { class: 'acts' }, make, h('button', { type: 'button', class: 'chip', onclick: function () { navTab('plan'); } }, '계획에서 주기 보기')));
}
function renderRetroTeam(): void {
  var root = $('#aj-retroTeam'); if (!root || !S.me) return;
  var keep = $('#aj-main').scrollTop;
  root.textContent = '';
  var key = rkey();
  if (!key) { root.appendChild(noCycleBox()); return; }
  var ms = members();
  var wrote = ms.filter(function (m) { return hasRetro(retroOf(m, key)); });
  var stRow = h('div', { class: 'status-row', 'aria-label': '회고를 쓴 사람' });
  ms.forEach(function (m) { var ok = wrote.indexOf(m) >= 0; stRow.appendChild(h('span', { class: 'st ' + (ok ? 'ok' : 'no') }, avatar(m), shortName(m), h('i', null, ok ? '씀' : '아직'))); });
  var mineDone = wrote.indexOf(S.me.id) >= 0;
  root.appendChild(h('div', { class: 'h2row' }, h('h2', null, '팀 회고'), h('span', { class: 'meta' }, ms.length + '명 중 ' + wrote.length + '명이 썼습니다.'), stRow,
    wrote.length && !mineDone && isCurCycle(S.cycle) ? h('button', { type: 'button', class: 'chip primary', onclick: function () { setRMode('mine'); } }, '내 회고 쓰기') : null));
  if (!wrote.length) {
    var pk = lastRetroWeek(key);
    root.appendChild(h('div', { class: 'card emptybox' }, h('p', null, '이 주기 회고는 아직 아무도 쓰지 않았습니다.'),
      h('div', { class: 'acts' }, h('button', { type: 'button', class: 'chip primary', onclick: function () { setRMode('mine'); } }, '내 회고 쓰기'),
        pk ? h('button', { type: 'button', class: 'chip', onclick: function () { goCycleId(S.prev.cycle.id); } }, cycleName(S.prev.cycle) + ' 회고 보기') : null)));
    $('#aj-main').scrollTop = keep;
    return;
  }
  var grid = h('div', { class: 'wk rk', style: '--n:3' }), counts = [0, 0, 0];
  wrote.forEach(function (m) { KPT.forEach(function (k: any, ci: number) { counts[ci] += parseItems(retroOf(m, key)[k[0]]).filter(function (x) { return !x.l; }).length; }); });
  KPT.forEach(function (k: any, ci: number) {
    grid.appendChild(h('div', { class: 'wk-dh', style: '--o:' + ci * 100 }, h('b', null, k[1]), h('span', null, k[2]), h('i', { class: 'wk-n' }, counts[ci] + '개')));
  });
  wrote.forEach(function (m, pi) {
    var a = retroOf(m, key);
    grid.appendChild(h('div', { class: 'wk-p', 'data-menu': 'rc', 'data-m': m, 'data-week': key, 'aria-label': shortName(m) + ' 회고' },
      h('div', { class: 'wk-pin' }, person(m),
        h('span', { class: 'wk-ps' }, KPT.map(function (k: any) { return k[1] + ' ' + parseItems(a[k[0]]).filter(function (x) { return !x.l; }).length; }).join(' · '))),
      moreBtn(shortName(m) + ' 회고 메뉴')));
    KPT.forEach(function (k: any, ci: number) {
      var items = parseItems(a[k[0]]);
      var c = h('div', { class: 'wk-c', 'aria-label': shortName(m) + ' ' + k[1], style: '--o:' + (ci * 100 + 1 + pi) },
        h('div', { class: 'wk-ch' + (items.length ? '' : ' empty') }, h('span', { class: 'wk-who' }, person(m)), items.length ? null : h('p', { class: 'wk-none' }, '적은 것이 없습니다.')));
      if (items.length) c.appendChild(itemList(items, { m: m, week: key, sec: k[0], kind: 'ri', mark: k[0] === 'tries' ? 'status' : 'bul', fold: true }));
      grid.appendChild(c);
    });
  });
  root.appendChild(h('section', { class: 'card wkc', 'aria-label': cycleName(S.cycle) + ' 팀 회고' }, h('div', { class: 'wk-scroll' }, grid)));
  $('#aj-main').scrollTop = keep;
}
function renderRetroSide(): void {
  var side = $('#aj-retroSide'); if (!side || !S.me) return;
  side.textContent = '';
  var me = S.me.id, key = rkey(); if (!key) return;
  side.appendChild(prevTriesCard(me));
  side.appendChild(doneCard(me));
}
/** 앞 회고에서 정한 Try — 팀 모두의 것을 보이고, 내 것만 지켰는지 체크한다. 못 지킨 내 Try 는 이번 회고로 이어 간다. */
function prevTriesCard(me: string): any {
  var pk = prevKey(), card = h('section', { class: 'card scard ptries' });
  var hd = h('h3', null, '앞 회고에서 정한 Try', S.prev && S.prev.cycle ? h('span', null, cycleName(S.prev.cycle)) : null);
  card.appendChild(hd);
  var who = pk ? members().filter(function (m) { var r = retroOf(m, pk); return r && parseItems(r.tries).length; }) : [];
  who.sort(function (a, b) { return (isMe(a) ? 0 : 1) - (isMe(b) ? 0 : 1); });
  if (!who.length) { card.appendChild(h('p', { class: 'empty' }, pk ? '앞 회고에 적은 Try 가 없습니다.' : '앞 주기에는 회고가 없습니다.')); return card; }
  var mine = parseItems((retroOf(me, pk) || {}).tries);
  if (mine.length) hd.appendChild(h('em', null, mine.filter(function (x) { return x.d; }).length + '/' + mine.length + ' 지킴'));
  if (mine.length) card.appendChild(h('p', { class: 'tryq' }, '지켰으면 동그라미를 눌러 체크해 주세요.'));
  who.forEach(function (m) {
    var own = isMe(m), tries = parseItems(retroOf(m, pk).tries);
    card.appendChild(h('div', { class: 'pt' }, h('div', { class: 'pt-h' }, person(m)),
      itemList(tries, { m: m, week: pk, sec: 'tries', kind: 'ri', mark: 'status', fold: true, toggle: own ? function (n: number) { toggleRetroItem(me, pk as string, 'tries', n); } : null })));
  });
  if (retroEd) {
    retroEd.tryBtn = h('button', { type: 'button', class: 'chip carry-btn', hidden: true, onclick: function () { pullTries(retroEd); } }, h('span', { html: ICON.carry }), h('span', { class: 'cb-t' }));
    card.appendChild(retroEd.tryBtn);
    updateTryBtn(retroEd);
  }
  return card;
}
/** 이 주기에 끝낸 일 — 끝냄이 된 계획 항목(팀 모두), 그리고 내 스크럼에 끝냄 표시한 일(접어 둔다). */
function doneCard(m: string): any {
  var card = h('section', { class: 'card scard' }), items = S.doneItems || [], cy = S.cycle, t = todayKey();
  card.appendChild(h('h3', null, '이 주기에 끝낸 일', h('em', null, items.length + '개')));
  var q = isCurCycle(cy) ? '' : 'c=' + cy.id + '&';
  if (items.length) card.appendChild(h('ul', { class: 'ck dlist' }, items.map(function (x: any) {
    return h('li', { class: 'ck-i done' }, h('span', { class: 'tick', html: ICON.check }),
      h('div', { class: 'ck-b' }, h('a', { class: 'ck-t', href: '#/agile?' + q + 'i=' + x.id }, x.statement), x.owner ? h('div', { class: 'd-who' }, person(String(x.owner.id))) : null));
  })));
  else card.appendChild(h('p', { class: 'empty' }, '이 주기에 끝냄으로 적힌 계획 항목이 없습니다.'));
  // 내 스크럼에서 끝낸 일
  var n = 0, open = 0, body = h('div'), end = cy.period[1] < t ? cy.period[1] : t;
  for (var d = cy.period[0]; d <= end; d = addDays(d, 1)) {
    var r = scrumOf(m, d); if (!r) continue;
    var done = parseItems(r.plan).filter(function (x) { return x.d; }).concat(parseItems(r.extra));
    open += parseItems(r.plan).filter(function (x) { return !x.d && !x.l; }).length;
    if (!done.length) continue;
    n += done.filter(function (x) { return !x.l; }).length;
    body.appendChild(h('div', { class: 'dday' }, mdw(d)));
    body.appendChild(itemList(done, { m: m, day: d, sec: 'done', kind: 'x', mark: 'tick', fold: true }));
  }
  if (n || open) card.appendChild(h('details', { class: 'sdone' }, h('summary', null, '내 스크럼에서 끝낸 일 ' + n + '개', open ? h('span', { class: 'sec-s' }, '· 못 끝낸 일 ' + open + '개') : null), body));
  return card;
}

// ───────── 페이지 — 계획 · 스크럼 · 회고 · 백로그(크게, 맨 위). 백로그는 맨 뒤다(#6639 · 원준 2026-12-21 «회고보다도 오른쪽»)
var TABS: Array<{ key: string; id: string; label: string }> = [{ key: 'plan', id: 'Plan', label: '계획' }, { key: 'scrum', id: 'Scrum', label: '스크럼' }, { key: 'retro', id: 'Retro', label: '회고' }, { key: 'backlog', id: 'Backlog', label: '백로그' }];
function navTab(t: string): void { location.hash = '#/agile' + (t === 'plan' ? '' : '/' + t); }
function buildPage(): any {
  var page = h('div', { class: 'page ds3' });
  var tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': '애자일 페이지' }, TABS.map(function (t) {
    return h('button', { type: 'button', role: 'tab', id: 'tab' + t.id, 'data-tab': t.key, 'aria-selected': 'false', onclick: function () { if (S.tab !== t.key) navTab(t.key); } }, t.label, h('span', { class: 'nudge', hidden: true }));
  }));
  tabs.addEventListener('keydown', function (e: any) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    var i = TABS.findIndex(function (t) { return t.key === S.tab; }), j = (i + (e.key === 'ArrowLeft' ? -1 : 1) + TABS.length) % TABS.length;
    navTab(TABS[j].key);
  });
  page.appendChild(h('header', { class: 'top' }, tabs, h('div', { class: 'savestate', id: 'saveState', 'aria-live': 'polite' }, h('span', { class: 'st-t' }))));
  var main = h('main', { class: 'scroll', id: 'main' }, h('div', { class: 'banner', id: 'banner', hidden: true }), h('div', { class: 'wrap', id: 'view' }, h('div', { class: 'loading', id: 'loading' }, '불러오고 있습니다.')));
  main.addEventListener('scroll', function () {
    if (!Menu.isOpen() || COARSE.matches) return;
    var y = main.scrollTop;
    if (Menu.since() < 250) { menuScrollAt = y; return; }
    if (Math.abs(y - menuScrollAt) > 24) Menu.close(false);
  }, { passive: true });
  page.appendChild(main);
  return page;
}
// ───────── 슬랙에서 가져오기 — 보는 주의 빈 날만 슬랙 채널의 스크럼 글로 채운다. 이미 적힌 날은 건드리지 않는다(원준 2026-12-09 «빈거만 채우고 있는걸 수정하진 못하게»).
//  슬랙은 누른 사람의 슬랙 연결로 읽고(서버 scrum_slack_read), 줄 나누기 · 끝냄 · 넘겨 온 날은 slackScrumRows 가 맞추고, 적기는 옮겨 적기(replace 없이 — 이미 있는 날은 서버가 건너뛴다)가 한다.
var SLACK_CH_KEY = 'aj.slackChannel';
/** [채울 첫날, 채울 끝날, 읽을 끝날] — 끝냄을 맞추려고 다음 주 월요일 글까지 읽는다(오늘을 넘지 않는다). */
function slackRange(): [string, string, string] {
  var t = todayKey(), end = addDays(S.week, 6), next = addDays(S.week, 7);
  return [S.week, end < t ? end : t, next < t ? next : t];
}
function errText(e: any): string { return String((e && e.message) || e || '알 수 없는 오류'); }
function openSlack(): void {
  var s: any = S.slack = { ch: null, chs: null, busy: '슬랙 채널을 불러오고 있습니다.', err: null, plan: null };
  renderSlack(); renderBar();
  api('/api/ui/record/scrum/slack').then(function (b: any) {
    if (S.slack !== s) return;
    var chs = (b && b.channels) || [], saved: string | null = null;
    try { saved = localStorage.getItem(SLACK_CH_KEY); } catch (x) { /* 저장소 없음 */ }
    var pick = chs.find(function (c: any) { return c.id === saved; }) || chs.find(function (c: any) { return /애자일|스크럼|scrum|standup|agile/i.test(c.name); }) || null;
    s.chs = chs; s.ch = pick ? pick.id : null; s.busy = null;
    if (pick) previewSlack(); else renderSlack();
  }).catch(function (e: any) { if (S.slack !== s) return; s.busy = null; s.err = errText(e); renderSlack(); });
}
function previewSlack(): void {
  var s = S.slack; if (!s || !s.ch) { renderSlack(); return; }
  var r = slackRange(), ch = s.ch, week = S.week;
  s.busy = '슬랙 글을 읽고 있습니다.'; s.err = null; s.plan = null; renderSlack();
  api(`/api/ui/record/scrum/slack?channel=${encodeURIComponent(ch)}&from=${r[0]}&to=${r[2]}`).then(function (b: any) {
    if (S.slack !== s || s.ch !== ch || S.week !== week) return;
    var name = ((s.chs || []).find(function (c: any) { return c.id === ch; }) || {}).name || ch;
    var res = slackScrumRows((b && b.messages) || [] as SlackMsg[], function (m: string, d: string) { var row = scrumOf(m, d); return row ? parseItems(row.plan) : null; },
      r[0], r[1], function (p: any) { return '슬랙 #' + name + ' · 글 ' + p.ts; });
    s.plan = { rows: res.rows, skipped: res.skipped, unknown: res.unknown, truncated: !!(b && b.truncated), name: name, week: week };
    s.busy = null; renderSlack();
  }).catch(function (e: any) { if (S.slack !== s) return; s.busy = null; s.err = errText(e); renderSlack(); });
}
function fillSlack(): void {
  var s = S.slack, pl = s && s.plan; if (!pl || !pl.rows.length || s.busy) return;
  s.busy = '채우고 있습니다.'; renderSlack();
  post('/api/ui/record/plan/import', { source: '슬랙 #' + pl.name, scrum: pl.rows, op_key: 'slack-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) }).then(function (b: any) {
    var made = (b && b.scrum && b.scrum.created) || 0, kept = (b && b.scrum && b.scrum.skipped && b.scrum.skipped.length) || 0;
    try { localStorage.setItem(SLACK_CH_KEY, s.ch); } catch (x) { /* 저장소 없음 */ }
    if (S.slack === s) S.slack = null;
    renderSlack(); renderBar(); refreshSoon(0);
    toast('슬랙에서 ' + made + '개 날을 채웠습니다.' + (kept ? ' 그사이 적힌 ' + kept + '개는 그대로 두었습니다.' : ''));
  }).catch(function (e: any) { if (S.slack !== s) return; s.busy = null; s.err = errText(e); renderSlack(); });
}
function renderSlack(): void {
  var slot = $('#aj-slackSlot'); if (!slot) return;
  var s = S.slack; slot.textContent = '';
  slot.hidden = !s || S.tab !== 'scrum' || S.mode !== 'team';
  if (!s) return;
  if (s.plan && s.plan.week !== S.week && !s.busy) { previewSlack(); return; }   // 주를 옮겼으면 그 주를 다시 읽는다
  var r = slackRange();
  var card = h('section', { class: 'card scard slk', 'aria-label': '슬랙에서 가져오기' },
    h('h3', null, '슬랙에서 가져오기', h('span', null, md(r[0]) + ' – ' + md(r[1]) + ' · 빈 날만 채우고, 이미 적힌 날은 건드리지 않습니다')));
  if (s.chs) {
    card.appendChild(h('div', { class: 'slk-row' }, h('label', { for: 'aj-slkCh' }, '채널'),
      h('select', { id: 'slkCh', disabled: !!s.busy, onchange: function (e: any) { s.ch = e.target.value || null; previewSlack(); } },
        h('option', { value: '' }, s.chs.length ? '채널을 고르세요' : '읽을 수 있는 채널이 없습니다'),
        s.chs.map(function (c: any) { return h('option', { value: c.id, selected: c.id === s.ch }, '#' + c.name); }))));
  }
  var pl = s.plan;
  if (s.busy) card.appendChild(h('p', { class: 'slk-msg' }, s.busy));
  else if (s.err) card.appendChild(h('p', { class: 'slk-msg err', role: 'alert' }, s.err));
  else if (pl) {
    var by: any = {};
    pl.rows.forEach(function (x: any) { (by[x.owner.member] = by[x.owner.member] || []).push(x); });
    var who = Object.keys(by);
    card.appendChild(h('p', { class: 'slk-msg' }, pl.rows.length ? '#' + pl.name + ' 의 스크럼 글로 빈 날 ' + pl.rows.length + '개를 채웁니다.' : '#' + pl.name + ' 에서 채울 빈 날을 찾지 못했습니다.'));
    if (who.length) card.appendChild(h('ul', { class: 'slk-list' }, who.map(function (m: string) {
      return h('li', null, person(m), h('span', null, by[m].map(function (x: any) { return mdw(x.day) + ' 할 일 ' + x.plan.length + '개' + (x.plan.some(function (l: any) { return l.done; }) ? '(끝냄 ' + x.plan.filter(function (l: any) { return l.done; }).length + ')' : ''); }).join(' · ')));
    })));
    var notes: string[] = [];
    if (pl.skipped.length) notes.push('이미 적힌 ' + pl.skipped.length + '개 날은 그대로 둡니다.');
    if (pl.unknown) notes.push('구성원과 이어지지 않은 슬랙 사람 ' + pl.unknown + '명의 글은 뺐습니다.');
    if (pl.truncated) notes.push('글이 많아 앞부분만 읽었습니다.');
    if (pl.rows.length) notes.push('끝냄은 다음 영업일 글의 [직전 영업일 한 일]로 맞춥니다.');
    if (notes.length) card.appendChild(h('p', { class: 'slk-note' }, notes.join(' ')));
  }
  var n = pl && !s.busy && !s.err ? pl.rows.length : 0;
  card.appendChild(h('div', { class: 'slk-acts' },
    h('button', { type: 'button', class: 'chip primary', disabled: !n, onclick: fillSlack }, n ? '빈 날 ' + n + '개 채우기' : '채울 빈 날 없음'),
    h('button', { type: 'button', class: 'chip', onclick: function () { S.slack = null; renderSlack(); renderBar(); } }, '닫기')));
  slot.appendChild(card);
}
function renderAll(): void {
  if (!S.me || !P.page) return;
  var t0 = todayKey();
  renderTop();
  var view = $('#aj-view');
  if (!$('#aj-scrumView')) {
    view.textContent = '';
    view.appendChild(h('div', { class: 'bar', id: 'bar' }));
    view.appendChild(h('div', { id: 'backlogView' }));
    view.appendChild(h('div', { id: 'planView' }));
    view.appendChild(h('div', { id: 'scrumView' },
      h('div', { id: 'slackSlot', hidden: true }),
      h('div', { id: 'scrumTeam' }),
      h('div', { class: 'write', id: 'scrumWrite' }, h('div', { id: 'composeSlot' }), h('aside', { class: 'side', id: 'writeSide', 'aria-label': '내 한 주' }))));
    view.appendChild(h('div', { class: 'retro', id: 'retroView' },
      h('div', { id: 'retroMine' }),
      h('aside', { class: 'side', id: 'retroSide', 'aria-label': '앞 회고의 Try · 이 주기에 끝낸 일' }),
      h('div', { id: 'retroTeam' })));
    view.appendChild(h('div', { class: 'loading', id: 'loading' }, '불러오고 있습니다.'));
  }
  //  백로그 · 계획은 app.ts 가 그린다(own) — 그 두 탭에서는 이 틀의 막대 · 스크럼 · 회고 칸을 숨긴다.
  var tab = S.tab, plan = tab === 'plan', backlog = tab === 'backlog', own = plan || backlog, scrum = tab === 'scrum';
  $('#aj-backlogView').hidden = !backlog;
  $('#aj-planView').hidden = !plan; $('#aj-bar').hidden = own || !S.loaded;
  $('#aj-scrumView').hidden = !scrum || !S.loaded; $('#aj-retroView').hidden = scrum || own || !S.loaded;
  var ld = $('#aj-loading'); if (ld) ld.hidden = own || S.loaded;
  if (own || !S.loaded) { view.classList.remove('aj-doc'); updateNudges(); return; }
  if (!S.mode) { var r0 = scrumOf(S.me.id, t0); S.mode = dow(t0) < 5 && !(r0 && parseItems(r0.plan).length) ? 'mine' : 'team'; }
  // 회고도 스크럼처럼 두 보기 — 팀 보기(모두의 Keep · Problem · Try) / 내 회고 쓰기(쓰는 칸 + 곁). 원준 2026-12-11
  if (!S.rmode) S.rmode = rkey() && !hasRetro(retroOf(S.me.id, rkey() as string)) && isCurCycle(S.cycle) ? 'mine' : 'team';
  var reading = scrum && S.mode === 'team', rteam = !scrum && S.rmode === 'team';
  $('#aj-scrumTeam').hidden = !reading; $('#aj-scrumWrite').hidden = reading;
  $('#aj-retroTeam').hidden = !rteam; $('#aj-retroMine').hidden = rteam; $('#aj-retroSide').hidden = rteam;
  $('#aj-retroView').classList.toggle('aj-rteam', rteam);
  view.classList.toggle('aj-doc', scrum && !reading);
  renderBar();
  renderSlack();
  if (scrum) { if (reading) renderTeam(); else { ensureCompose(); loadMyItems(compose.day); renderWriteSide(); } }
  else if (rteam) renderRetroTeam();
  else { ensureRetroEditor(); renderRetroSide(); }
  updateNudges();
}
function renderTop(): void {
  TABS.forEach(function (t) { var b = $('#aj-tab' + t.id); if (!b) return; b.setAttribute('aria-selected', String(S.tab === t.key)); b.tabIndex = S.tab === t.key ? 0 : -1; });
}
function updateNudges(): void {
  if (!S.me || !P.page || !S.loaded) return;
  var t = todayKey(), r = scrumOf(S.me.id, t), noScrum = dow(t) < 5 && !(r && parseItems(r.plan).length);
  var ts = $('#aj-tabScrum'), tr = $('#aj-tabRetro');
  $('.aj-nudge', ts).hidden = !noScrum;
  ts.title = noScrum ? '오늘 스크럼을 아직 쓰지 않았습니다.' : '';
  var noRetro = !S.rc && isCurCycle(S.cycle) && dow(t) >= 4 && !hasRetro(retroOf(S.me.id, rkey() as string));
  $('.aj-nudge', tr).hidden = !noRetro;
  tr.title = noRetro ? '이번 주기 회고를 아직 쓰지 않았습니다.' : '';
}
function renderBar(): void {
  var bar = $('#aj-bar'); bar.textContent = '';
  var scrum = S.tab === 'scrum';
  if (scrum) bar.appendChild(seg('스크럼 보기', [['team', '팀 보기'], ['mine', '내 스크럼 쓰기']], S.mode, setMode, 'modes'));
  else bar.appendChild(seg('회고 보기', [['team', '팀 보기'], ['mine', '내 회고 쓰기']], S.rmode, setRMode, 'modes'));
  if (scrum) { if (S.mode !== 'mine') bar.appendChild(weekNav()); }
  else if (S.cycle || S.cycles.length) bar.appendChild(cycleNav());
  var tools = h('div', { class: 'tools' });
  if (scrum && S.mode === 'team') tools.appendChild(seg('팀 보기 꼴', [['days', '요일별'], ['thread', '일 이어 보기']], S.tview, function (v: string) { S.tview = v; S.day = null; savePrefs(); renderAll(); }, 'sm tview'));
  if (scrum && S.mode === 'team') tools.appendChild(h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(S.showExtra), title: '계획에 없이 한 일을 보이거나 숨깁니다.',
    onclick: function () { S.showExtra = !S.showExtra; savePrefs(); renderAll(); } }, h('i'), '계획 밖에 한 일'));
  if (scrum && S.mode === 'team') tools.appendChild(h('button', { type: 'button', class: 'chip', 'aria-expanded': String(!!S.slack), title: '슬랙 채널의 스크럼 글로 이 주의 빈 날을 채웁니다. 이미 적힌 날은 건드리지 않습니다.',
    onclick: function () { if (S.slack) { S.slack = null; renderSlack(); renderBar(); } else openSlack(); } }, '슬랙에서 가져오기'));
  if (scrum && S.mode === 'team') tools.appendChild(barMore('스크럼', function () {
    return [{ label: S.showExtra ? '계획 밖에 한 일 숨기기' : '계획 밖에 한 일 보기', run: function () { S.showExtra = !S.showExtra; savePrefs(); renderAll(); } },
      { label: '슬랙에서 가져오기', run: function () { if (!S.slack) openSlack(); } }];
  }));
  if (tools.firstChild) bar.appendChild(tools);
}
/** 휴대폰의 [⋯] — 조작 줄이 넉 줄로 접히지 않게 덜 쓰는 것을 단추 하나에 모은다. 넓은 화면에서는 단추가 그대로 서고 이것이 숨는다(agile.css .aj-barmore). */
export function barMore(title: string, items: () => any[]): any {
  return h('button', { type: 'button', class: 'ib barmore', 'aria-label': title + ' 메뉴', 'aria-haspopup': 'menu', html: ICON.more, onclick: function (e: any) {
    var b = e.currentTarget.getBoundingClientRect();
    Menu.open({ title: title, items: items() }, { x: b.left, y: b.bottom + 4, y2: b.top - 4 }, null);
  } });
}
function weekNav(): any {
  var cur = S.week === mondayOf(todayKey());
  return h('div', { class: 'weeknav' },
    h('button', { type: 'button', class: 'ib', id: 'wPrev', 'aria-label': '이전 주', title: '이전 주 (' + KA + '←)', html: ICON.left, onclick: function () { goWeek(-1); } }),
    h('div', { class: 'wlabel', id: 'wLabel', title: mdLong(S.week) + '부터 ' + mdLong(addDays(S.week, 6)) + '까지' },
      h('b', null, cur ? '이번 주' : weekName(S.week)), h('span', null, md(S.week) + ' – ' + md(addDays(S.week, 4)))),
    h('button', { type: 'button', class: 'ib', id: 'wNext', 'aria-label': '다음 주', title: '다음 주 (' + KA + '→)', html: ICON.right, onclick: function () { goWeek(1); } }),
    cur ? null : h('button', { type: 'button', class: 'chip', id: 'wNow', onclick: function () { S.week = mondayOf(todayKey()); S.day = null; renderAll(); refreshSoon(0); } }, '이번 주로'));
}
/** 회고의 주기 옮기기 — 주기 목록은 새것부터 온다. */
function cycleIdx(): number { return S.cycle ? S.cycles.findIndex(function (c: any) { return c.id === S.cycle.id; }) : -1; }
function cycleNav(): any {
  var i = cycleIdx(), cy = S.cycle, older = i >= 0 ? S.cycles[i + 1] : S.cycles[0], newer = i > 0 ? S.cycles[i - 1] : null, cur = !S.rc || isCurCycle(cy);
  return h('div', { class: 'weeknav' },
    h('button', { type: 'button', class: 'ib', id: 'wPrev', 'aria-label': '앞 주기', title: '앞 주기 (' + KA + '←)', html: ICON.left, disabled: older ? null : true, onclick: function () { goWeek(-1); } }),
    h('div', { class: 'wlabel', id: 'wLabel', title: cy ? mdLong(cy.period[0]) + '부터 ' + mdLong(cy.period[1]) + '까지' : '' },
      h('b', null, cy ? (isCurCycle(cy) ? '이번 주기' : cycleName(cy)) : '주기 없음'), cy ? h('span', null, periodText(cy)) : null),
    h('button', { type: 'button', class: 'ib', id: 'wNext', 'aria-label': '뒤 주기', title: '뒤 주기 (' + KA + '→)', html: ICON.right, disabled: newer ? null : true, onclick: function () { goWeek(1); } }),
    cur ? null : h('button', { type: 'button', class: 'chip', id: 'wNow', onclick: function () { goCycleId(null); } }, '이번 주기로'));
}
function goCycleId(id: number | null): void {
  S.rc = id;
  var c = id == null ? null : S.cycles.find(function (x: any) { return x.id === id; });
  if (c) S.cycle = c;
  retroEd = null; lastSig = '';
  refresh();
}
function setMode(mode: string): void {
  if (S.tab !== 'scrum') return;
  S.mode = mode; if (mode === 'team') S.editDay = null;
  renderAll(); savePrefs();
  $('#aj-main').scrollTop = 0;
}
function setRMode(mode: string): void {
  if (S.tab !== 'retro') return;
  if (S.rmode === 'mine' && retroEd) KPT.forEach(function (k: any) { var ed = retroEd.eds[k[0]]; if (ed && ed.focused()) (doc.activeElement as any).blur(); });
  S.rmode = mode;
  renderAll(); savePrefs();
  $('#aj-main').scrollTop = 0;
}
/** ⌥← ⌥→ · 단추 — 스크럼은 주를, 회고는 주기를 옮긴다. */
function goWeek(d: number): void {
  if (S.tab === 'retro') {
    var i = cycleIdx(), c = i < 0 ? (d < 0 ? S.cycles[0] : null) : S.cycles[i - d];
    if (c) goCycleId(isCurCycle(c) ? null : c.id);
    return;
  }
  if (S.tab !== 'scrum') return;
  S.week = addDays(S.week, d * 7); S.day = null; if (S.editDay && mondayOf(S.editDay) !== S.week) S.editDay = null;
  renderAll(); refreshSoon(0);
}
// 개인 설정(보던 칸) — 이 기기에 둔다. 페이지는 주소가 정본이다.
var PREF_KEY = 'lively_agile_sr';
var prefsT: any = 0;
function savePrefs(): void {
  clearTimeout(prefsT);
  prefsT = setTimeout(function () { try { localStorage.setItem(PREF_KEY, JSON.stringify({ mode: S.mode, rmode: S.rmode, showExtra: S.showExtra, tview: S.tview })); } catch (e) { /* 저장 칸이 없으면 그대로 */ } }, 400);
}
function loadPrefs(): void {
  var p: any = null; try { p = JSON.parse(localStorage.getItem(PREF_KEY) || 'null'); } catch (e) { p = null; }
  if (!p) return;
  if (p.mode === 'team' || p.mode === 'mine') S.mode = p.mode;
  if (p.rmode === 'team' || p.rmode === 'mine') S.rmode = p.rmode;
  if (typeof p.showExtra === 'boolean') S.showExtra = p.showExtra;
  if (p.tview === 'days' || p.tview === 'thread') S.tview = p.tview;
}

// ───────── 들머리 — app.ts 가 주소마다 부른다
export type Tab = 'backlog' | 'plan' | 'scrum' | 'retro';
export interface AgileHooks { renderPlan: (host: HTMLElement, params: URLSearchParams) => Promise<void>; renderBacklog: (host: HTMLElement, params: URLSearchParams) => Promise<void> }
var started = false;
function startOnce(): void {
  if (started) return;
  started = true;
  loadPrefs();
  onPeopleChanged(function () { if (live() && S.loaded) renderLive(); });
  setInterval(function () { if (!doc.hidden && live() && (S.tab === 'scrum' || S.tab === 'retro') && !Menu.isOpen()) refresh(); }, 20000);
}
/** 주소의 물음표 뒤 — 스크럼 `?on=<날>`(그 날이 든 주) · `?d=<날>`(그 날 스크럼 쓰기), 회고 `?c=<주기>`. 바뀌었을 때만 따른다(안에서 옮긴 것을 덮지 않게). */
function applyParams(tab: string, params: URLSearchParams): void {
  var sig = params.toString();
  if (P.applied[tab] === sig) return;
  P.applied[tab] = sig;
  if (tab === 'scrum') {
    var on = params.get('on'), d = params.get('d');
    if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) { S.editDay = d !== planDay() ? d : null; S.mode = 'mine'; S.week = mondayOf(d); }
    else if (on && /^\d{4}-\d{2}-\d{2}$/.test(on)) { S.week = mondayOf(on); S.mode = 'team'; }
  } else if (tab === 'retro') {
    var c = Number(params.get('c')), w = params.get('w');
    S.rc = c > 0 ? c : null;
    if (w === 'mine' || w === 'team') S.rmode = w;
  }
}
/** 애자일 앱의 한 화면을 그린다 — 틀(페이지 탭)은 한 번 짓고 그대로 두며, 쓰던 칸(편집기)은 다시 그려도 살아 있다. */
export async function showAgile(center: HTMLElement, tab: Tab, params: URLSearchParams, hooks: AgileHooks): Promise<void> {
  P.hooks = hooks; P.params = params;
  var page = center.querySelector(':scope > .aj-page');
  if (!page) { page = buildPage(); center.replaceChildren(page as HTMLElement); }
  P.page = page; P.center = center;
  if (!S.me) {
    await loadPeopleAvatars().catch(function () { /* 명부를 못 받으면 기록의 이름으로 */ });
    var id = String((state.me as any)?.userId ?? '');
    S.me = { id: id, name: personDisplayName(id) || String((state.me as any)?.name || '') };
  }
  startOnce();
  var was = S.tab, rcWas = S.rc;
  applyParams(tab, params);
  S.tab = tab;
  if (tab === 'retro' && S.rc !== rcWas) { retroEd = null; lastSig = ''; }
  renderAll();
  if (tab === 'backlog') { await hooks.renderBacklog($('#aj-backlogView'), params); if (!S.loaded) void refresh(); return; }
  if (tab === 'plan') { await hooks.renderPlan($('#aj-planView'), params); if (!S.loaded) void refresh(); return; }
  if (!S.loaded || was !== tab || S.rc !== rcWas) await refresh();
  else void refresh();   // #6578 — 같은 탭을 다시 열어도 곧바로 한 번 읽는다(그리는 것은 글이 바뀌었을 때만)
}
