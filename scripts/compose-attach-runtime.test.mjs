// #6694 — 새 세션 입력칸의 첨부 타일(web/v2/compose-attach.ts)과 이미지 크게 보기(web/lib/image-viewer.ts)를 실제 브라우저에서 잰다.
//  신고(원준 2026-12-22): 붙여넣은 이미지가 이름만 적힌 알약으로 서고, 눌러도 볼 수 없다.
//  엣지 표 — B1 붙여넣은 그 순간 전부 선다(글칸엔 안 들어간다) · B2 썸네일이 올라가기 전에 그려진다 · B3 그 밖은 파일 카드 ·
//   B4 진행률이 타일을 다시 만들지 않는다 · B5 크게 보기(화살표 · Esc · 바깥 · 초점 복귀 · 키가 뒤로 안 샌다) · B6 하나면 넘기기 없음 ·
//   B7 올리는 중 빼기 · B8 못 그리는 이미지는 카드 · B9 실패 · B10 상한 정확히/초과 · B11 보내는 중엔 안 받는다 · B12 꼬리 · 비우기.
//  신고(원준 2026-12-23): 홈에 올린 PDF 는 눌러도 미리보기가 없다.
//   F1 올리는 중인 PDF 도 눌러서 본다 · F2 이미지와 파일을 섞어 넘긴다 · F3 글 · 표 · md(원문 단추) · F4 못 여는 그림은 말로 ·
//   F5 빨리 넘기면 늦게 끝난 앞 파일이 덮지 않는다 · F6 닫으면 미리보기 주소를 놓는다(썸네일 주소는 둔다) · F7 탭이 창 안에서 돈다 ·
//   F8 앱이 올리는 파일(#6565) — 올리는 중엔 까닭을, 다 올라가면 올린 자리에서 받아 보인다 · F9 빈 파일.
// fail-first: ATTACH_SRC=<고치기 전 compose-attach.ts> 로 돌리면 첫 단언(B1)부터 빨간불이다.
import assert from "node:assert/strict";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const chrome = findChrome();
if (!chrome) { console.log("skip  크롬이 없어 첨부 타일 검증을 건너뜁니다"); process.exit(0); }
const bundle = buildSync({
  stdin: { contents: `export { composerAttach } from '${process.env.ATTACH_SRC || "./web/v2/compose-attach.ts"}';`, resolveDir: path.resolve(import.meta.dirname, "..") },
  bundle: true, format: "iife", globalName: "Att", write: false, platform: "browser", target: "es2020",
  define: { "import.meta.url": "location.href" },
}).outputFiles[0].text;

async function exercise() {
  const out = {};
  try {
    const xhrs = [];
    window.XMLHttpRequest = class {
      upload = {};
      open(_m, url) { this.url = url; }
      setRequestHeader() {}
      send() { xhrs.push(this); }
      abort() { this.aborted = true; this.onabort?.(); this.onloadend?.(); }
      ok(body) { this.status = 200; this.responseText = JSON.stringify(body); this.onload(); this.onloadend(); }
      fail() { this.onerror(); this.onloadend(); }
    };
    const revoked = [];
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (u) => { revoked.push(u); revoke(u); };
    const until = async (pred) => { for (let i = 0; i < 100 && !pred(); i++) await new Promise((r) => setTimeout(r, 20)); return !!pred(); };
    const png = await new Promise((r) => { const c = document.createElement("canvas"); c.width = 40; c.height = 20; c.getContext("2d").fillRect(0, 0, 40, 20); c.toBlob(r, "image/png"); });
    const pic = (name) => new File([png], name, { type: "image/png" });
    const toasts = () => document.getElementById("toasts").textContent;

    const att = Att.composerAttach({ projectId: () => 7 });
    const ta = document.createElement("textarea");
    document.getElementById("host").append(att.chips, ta, att.btn, att.fileIn);
    att.wirePaste(ta);
    const paste = (...files) => {
      const items = files.map((f) => ({ kind: "file", type: f.type, getAsFile: () => f }));
      const e = new Event("paste", { cancelable: true });
      Object.defineProperty(e, "clipboardData", { value: { items } });
      ta.dispatchEvent(e);
    };
    const tiles = () => [...att.chips.children];
    const view = () => document.querySelector(".imgv");
    const viewName = () => view().querySelector(".imgv-name").textContent;
    const key = (k) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    let leaked = 0;
    document.addEventListener("keydown", () => { leaked++; });

    out.hidden0 = att.chips.hidden;
    paste(pic("a.png"), pic("b.png"), new File(["x".repeat(2048)], "보고서.pdf", { type: "application/pdf" }));
    out.sync = { n: tiles().length, hidden: att.chips.hidden, busy: att.busy(), tail: att.tail(), typed: ta.value };
    out.images = tiles().map((t) => !!t.querySelector("img"));
    out.card = tiles()[2].textContent;
    const first = tiles()[0], img = first.querySelector("img");
    out.drawn = await until(() => img.naturalWidth === 40);
    await until(() => xhrs.length === 1);
    out.oneByOne = xhrs.length;
    const ring = first.querySelector("[role=progressbar]"), x = first.querySelector(".att-x");
    xhrs[0].upload.onprogress({ lengthComputable: true, loaded: 42, total: 100 });
    out.progress = { now: ring.getAttribute("aria-valuenow"), same: tiles()[0] === first && first.querySelector("img") === img, x: x.title };
    xhrs[0].ok({ path: "/srv/a.png", ref: "project:7/a.png" });
    await until(() => xhrs.length === 2);
    out.done = { ring: ring.hidden, x: x.title };

    const open = img.closest("button");
    open.focus(); open.click();
    await until(() => view().querySelector("img").naturalWidth);
    out.view = { modal: view().getAttribute("aria-modal"), name: viewName(), w: view().querySelector("img").naturalWidth, focusIn: view().contains(document.activeElement) };
    key("ArrowRight"); out.next = viewName();
    key("ArrowRight"); out.pdf = viewName();
    key("ArrowRight"); out.wrap = viewName();
    view().querySelector("img").click(); out.imgKeeps = !!view();
    key("Escape"); out.esc = { closed: !view(), back: document.activeElement === open, leaked };
    open.click(); view().querySelector(".imgv-stage").click(); out.backdrop = !view();

    const second = tiles()[1], url = second.querySelector("img").src;
    second.querySelector(".att-x").click();
    out.cancel = { aborted: !!xhrs[1].aborted, n: tiles().length, revoked: revoked.includes(url), toasts: toasts() };
    // ── 파일 미리보기 — 보고서.pdf 는 아직 올리기 전이다 ──
    const doc = () => view()?.querySelector(".imgv-doc");
    const card = (i) => tiles()[i].querySelector(".att-file");
    card(1).focus(); card(1).click();
    out.f1 = { shown: await until(() => doc()?.querySelector("iframe")), waiting: att.busy(), name: viewName(), full: doc()?.classList.contains("full"), focusIn: view().contains(document.activeElement) };
    const pdfUrl = doc().querySelector("iframe").getAttribute("src").split("#")[0];
    const pdfBlob = await (await fetch(pdfUrl)).blob();
    out.f1b = { type: pdfBlob.type, size: pdfBlob.size };
    doc().click(); out.docKeeps = !!view();
    const names = new Set(); let inside = true;
    for (let i = 0; i < 8; i++) { key("Tab"); inside = inside && view().contains(document.activeElement); names.add(document.activeElement.className); }
    out.f7 = { inside, seen: ["imgv-close", "imgv-prev", "imgv-next", "imgv-doc"].every((c) => [...names].some((n) => n.includes(c))) };
    view().querySelector(".imgv-close").focus();
    key("ArrowLeft"); out.f2 = { name: viewName(), img: !!view().querySelector(".imgv-img"), doc: !!doc(), released: revoked.includes(pdfUrl) };
    key("Escape"); out.f6 = !revoked.includes(img.src);
    await until(() => xhrs.length === 3);
    xhrs[2].ok({ path: "/srv/보고서.pdf", ref: "project:7/보고서.pdf" });
    await until(() => !att.busy());

    paste(new File(["not an image"], "broken.png", { type: "image/png" }), new File(["h"], "x.heic", { type: "image/heic" }));
    out.broken = await until(() => tiles().length === 4 && !tiles()[2].querySelector("img") && tiles()[2].textContent.includes("broken.png"));
    out.heic = !tiles()[3].querySelector("img");
    out.tail = att.tail();
    await until(() => xhrs.length === 4);
    xhrs[3].fail();
    await until(() => tiles().length === 3);
    out.failed = { n: tiles().length, toast: /broken\.png 파일을 올리지 못했습니다/.test(toasts()) };

    const sized = (name, size) => { const f = new File(["z"], name); Object.defineProperty(f, "size", { value: size }); return f; };
    paste(sized("edge.bin", 1024 ** 3), sized("over.bin", 1024 ** 3 + 1));
    out.limit = { n: tiles().length, edge: /edge\.bin/.test(tiles()[3].textContent), toast: /over\.bin.*너무 큽니다/.test(toasts()) };
    att.btn.inert = true; paste(pic("late.png")); out.inert = tiles().length; att.btn.inert = false;
    att.clear();

    // ── 형식마다 ──
    paste(new File(["# 제목\n\n본문"], "글.md"), new File(["이름,값\n가,1\n나,2"], "표.csv"), new File(["첫 줄"], "메모.txt"), new File(["not"], "가짜.png"), new File([""], "빈.zzz"));
    const openAt = async (i, pred) => { card(i).click(); const ok = await until(() => doc() && pred(doc())); return { ok, text: doc()?.textContent || "" }; };
    out.md = await openAt(0, (d) => d.querySelector("h1"));
    const raw = view().querySelector(".imgv-tool");
    out.mdTool = raw?.textContent; raw?.click(); out.mdRaw = doc().textContent;
    key("ArrowRight"); out.toolsGone = !view().querySelector(".imgv-tool"); key("Escape");
    out.csv = await openAt(1, (d) => d.querySelectorAll("tbody tr").length === 2); key("Escape");
    out.txt = await openAt(2, (d) => /첫 줄/.test(d.textContent)); key("Escape");
    out.fakePng = await openAt(3, (d) => /열 수 없습니다/.test(d.textContent)); key("Escape");
    out.empty = await openAt(4, (d) => /빈 파일/.test(d.textContent)); key("Escape");
    card(0).click(); key("ArrowRight"); key("ArrowRight");
    await until(() => /첫 줄/.test(doc().textContent)); await new Promise((r) => setTimeout(r, 200));
    out.race = { name: viewName(), text: doc().textContent, tools: view().querySelector(".imgv-tools").textContent }; key("Escape");
    att.clear();

    // ── 앱이 올리는 파일(#6565) ──
    let at = "", asked = null;
    const realFetch = window.fetch;
    window.fetch = async (u, o) => { asked = { u: String(u), headers: !!o?.headers }; return new Response("서버에서 온 글"); };
    const up = att.external({ name: "공유.txt", size: 10 }, { start: (u) => { at = u; }, cancel() {} });
    out.extBusy = await openAt(0, (d) => /다 올라가면/.test(d.textContent)); out.extAsked = asked; key("Escape");
    up.done({ path: "/srv/공유.txt", ref: "project:7/공유.txt" });
    out.ext = await openAt(0, (d) => /서버에서 온 글/.test(d.textContent));
    out.extUrl = !!at && asked?.u === at && asked.headers;
    out.single = { name: viewName(), close: !!view().querySelector(".imgv-close"), nav: view().querySelectorAll(".imgv-prev, .imgv-next").length }; key("Escape");
    window.fetch = realFetch;
    att.clear();
    out.cleared = { n: tiles().length, hidden: att.chips.hidden, busy: att.busy(), tail: att.tail() };
  } catch (e) { out.error = String(e.stack || e); }
  return out;
}

const html = `<!doctype html><meta charset="utf-8"><div id="toasts"></div><div id="host"></div><pre id="out"></pre>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${exercise})().then(r => { document.getElementById("out").textContent = JSON.stringify(r) + "ENDRESULT"; });</script>`;
const dumped = readOut(await dumpDom(chrome, { html, serve: true, prefix: "compose-attach-" }));
assert.ok(dumped.text, dumped.out || "첨부 타일 결과 없음");
const r = JSON.parse(dumped.text);
assert.equal(r.hidden0, true);
assert.deepEqual(r.sync, { n: 3, hidden: false, busy: true, tail: "", typed: "" }, "B1 붙여넣은 그 순간 셋 다 선다 · 글칸엔 아무것도 안 들어간다");
assert.ok(!r.error, r.error);
assert.deepEqual(r.images, [true, true, false], "B2·B3");
assert.match(r.card, /보고서\.pdf.*PDF.*2/, "B3 이름 · 종류 · 크기");
assert.equal(r.drawn, true, "B2 다 올라가기 전에 썸네일이 그려진다");
assert.equal(r.oneByOne, 1, "하나씩 올린다");
assert.deepEqual(r.progress, { now: "42", same: true, x: "올리기 취소" }, "B4 진행률이 타일을 다시 만들지 않는다");
assert.deepEqual(r.done, { ring: true, x: "첨부 빼기" }, "B4 다 올리면 고리가 걷힌다");
assert.deepEqual(r.view, { modal: "true", name: "a.png · 1/3", w: 40, focusIn: true }, "B5");
assert.deepEqual([r.next, r.pdf, r.wrap], ["b.png · 2/3", "보고서.pdf · 3/3", "a.png · 1/3"], "B5 · F2 화살표로 이미지와 파일을 돈다");
assert.equal(r.imgKeeps, true, "B5 그림을 눌러도 닫히지 않는다");
assert.deepEqual(r.esc, { closed: true, back: true, leaked: 0 }, "B5 Esc 는 뒤 화면으로 새지 않고 초점이 돌아온다");
assert.equal(r.backdrop, true, "B5 바깥을 누르면 닫힌다");
assert.deepEqual(r.single, { name: "공유.txt", close: true, nav: 0 }, "B6 하나면 넘기기가 없다");
assert.deepEqual(r.f1, { shown: true, waiting: true, name: "보고서.pdf · 2/2", full: true, focusIn: true }, "F1 올리는 중인 PDF 를 눌러 본다");
assert.deepEqual(r.f1b, { type: "application/pdf", size: 2048 }, "F1 고른 파일 그대로 · PDF 형식으로");
assert.equal(r.docKeeps, true, "F1 내용을 눌러도 닫히지 않는다");
assert.deepEqual(r.f2, { name: "a.png · 1/2", img: true, doc: false, released: true }, "F2 · F6");
assert.equal(r.f6, true, "F6 썸네일 주소는 놓지 않는다");
assert.deepEqual(r.f7, { inside: true, seen: true }, "F7");
assert.equal(r.md.ok, true, "F3 md 를 그린다");
assert.match(r.mdTool, /원문/, "F3 원문 단추");
assert.match(r.mdRaw, /# 제목/, "F3 원문");
assert.equal(r.toolsGone, true, "F3 다음 파일로 넘기면 단추가 걷힌다");
assert.equal(r.csv.ok, true, "F3 표 " + r.csv.text);
assert.equal(r.txt.ok, true, "F3 글 " + r.txt.text);
assert.equal(r.fakePng.ok, true, "F4 " + r.fakePng.text);
assert.deepEqual(r.race, { name: "메모.txt · 3/5", text: "첫 줄", tools: "" }, "F5");
assert.equal(r.extBusy.ok, true, "F8 " + r.extBusy.text);
assert.equal(r.extAsked, null, "F8 올리는 중엔 서버에 묻지 않는다");
assert.equal(r.ext.ok, true, "F8 " + r.ext.text);
assert.equal(r.extUrl, true, "F8 올린 자리에서 자격과 함께 받는다");
assert.equal(r.empty.ok, true, "F9 " + r.empty.text);
assert.deepEqual(r.cancel, { aborted: true, n: 2, revoked: true, toasts: "" }, "B7 취소는 실패로 말하지 않는다");
assert.equal(r.broken, true, "B8 깨진 이미지는 파일 카드로");
assert.equal(r.heic, true, "B8 HEIC");
assert.deepEqual(r.failed, { n: 3, toast: true }, "B9");
assert.deepEqual(r.limit, { n: 4, edge: true, toast: true }, "B10");
assert.equal(r.inert, 4, "B11");
assert.equal(r.tail, "\n\n첨부한 자료:\n- a.png  [lively:project:7/a.png]\n- 보고서.pdf  [lively:project:7/보고서.pdf]", "B12 다 올라간 것만");
assert.deepEqual(r.cleared, { n: 0, hidden: true, busy: false, tail: "" }, "B12");
console.log("ok  첨부 타일 · 진행률 · 크게 보기 · 파일 미리보기 · 취소 · 실패 · 상한 · 비우기");
