// #6694 — 새 세션 입력칸의 첨부 타일(web/v2/compose-attach.ts)과 이미지 크게 보기(web/lib/image-viewer.ts)를 실제 브라우저에서 잰다.
//  신고(원준 2026-12-22): 붙여넣은 이미지가 이름만 적힌 알약으로 서고, 눌러도 볼 수 없다.
//  엣지 표 — B1 붙여넣은 그 순간 전부 선다(글칸엔 안 들어간다) · B2 썸네일이 올라가기 전에 그려진다 · B3 그 밖은 파일 카드 ·
//   B4 진행률이 타일을 다시 만들지 않는다 · B5 크게 보기(화살표 · Esc · 바깥 · 초점 복귀 · 키가 뒤로 안 샌다) · B6 한 장이면 넘기기 없음 ·
//   B7 올리는 중 빼기 · B8 못 그리는 이미지는 카드 · B9 실패 · B10 상한 정확히/초과 · B11 보내는 중엔 안 받는다 · B12 꼬리 · 비우기.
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
    key("ArrowRight"); out.wrap = viewName();
    view().querySelector("img").click(); out.imgKeeps = !!view();
    key("Escape"); out.esc = { closed: !view(), back: document.activeElement === open, leaked };
    open.click(); view().querySelector(".imgv-stage").click(); out.backdrop = !view();

    const second = tiles()[1], url = second.querySelector("img").src;
    second.querySelector(".att-x").click();
    out.cancel = { aborted: !!xhrs[1].aborted, n: tiles().length, revoked: revoked.includes(url), toasts: toasts() };
    open.click(); out.single = { name: viewName(), buttons: view().querySelectorAll("button").length }; key("Escape");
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
    out.failed = { n: tiles().length, toast: /broken\.png 올리기 실패/.test(toasts()) };

    const sized = (name, size) => { const f = new File(["z"], name); Object.defineProperty(f, "size", { value: size }); return f; };
    paste(sized("edge.bin", 1024 ** 3), sized("over.bin", 1024 ** 3 + 1));
    out.limit = { n: tiles().length, edge: /edge\.bin/.test(tiles()[3].textContent), toast: /over\.bin.*너무 커요/.test(toasts()) };
    att.btn.inert = true; paste(pic("late.png")); out.inert = tiles().length; att.btn.inert = false;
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
assert.deepEqual(r.view, { modal: "true", name: "a.png · 1/2", w: 40, focusIn: true }, "B5");
assert.deepEqual([r.next, r.wrap], ["b.png · 2/2", "a.png · 1/2"], "B5 화살표로 돈다");
assert.equal(r.imgKeeps, true, "B5 그림을 눌러도 닫히지 않는다");
assert.deepEqual(r.esc, { closed: true, back: true, leaked: 0 }, "B5 Esc 는 뒤 화면으로 새지 않고 초점이 돌아온다");
assert.equal(r.backdrop, true, "B5 바깥을 누르면 닫힌다");
assert.deepEqual(r.single, { name: "a.png", buttons: 1 }, "B6 한 장이면 닫기뿐");
assert.deepEqual(r.cancel, { aborted: true, n: 2, revoked: true, toasts: "" }, "B7 취소는 실패로 말하지 않는다");
assert.equal(r.broken, true, "B8 깨진 이미지는 파일 카드로");
assert.equal(r.heic, true, "B8 HEIC");
assert.deepEqual(r.failed, { n: 3, toast: true }, "B9");
assert.deepEqual(r.limit, { n: 4, edge: true, toast: true }, "B10");
assert.equal(r.inert, 4, "B11");
assert.equal(r.tail, "\n\n첨부한 자료:\n- a.png  [lively:project:7/a.png]\n- 보고서.pdf  [lively:project:7/보고서.pdf]", "B12 다 올라간 것만");
assert.deepEqual(r.cleared, { n: 0, hidden: true, busy: false, tail: "" }, "B12");
console.log("ok  첨부 타일 · 진행률 · 크게 보기 · 취소 · 실패 · 상한 · 비우기");
