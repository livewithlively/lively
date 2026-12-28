#!/usr/bin/env node
// html 미리보기의 옆 파일 끼워 넣기 · 세션 파일을 못 읽을 때 프로젝트 사본으로 (#5869, 원준 2026-12-02)
//
//  «다 깨져있음» — 그림을 옆 폴더에서 읽는 index.html 을 뷰어로 열자 그림 72장이 전부 빠졌다(격리 프레임 srcdoc 은 옆 파일을 못 받는다).
//  «눌러서 열어보려고 해도 파일을 읽지 못했어요 … 왜이러냐» — 끝났거나 다시 이어 번호가 바뀐 세션의 경로를 누르면 세션 파일 API 가
//   404(session-gone)를 주는데, 뷰어는 사연 없이 한 줄로 끝났고 프로젝트 자료에 올라가 있는 사본으로 넘어가지도 않았다.
//
// 사양(엣지 표 — 행마다 단언 하나 이상):
//  R1 isLocalRef — 상대경로만 참(`a.png` · `./a.png` · `../a/b.css` · `shots/한글 이름.png`)
//  R2 isLocalRef — 스킴(https: · data: · blob: · mailto: · javascript:) · `//host` · `/abs` · `#조각` · `?q` · 빈 글 · 글이 아닌 값은 거짓
//  R3 refPath — 쿼리·조각을 떼고 퍼센트 인코딩을 푼다 · 못 푸는 글은 그대로
//  R4 relJoin — 파일 폴더 기준 · `..` 로 뿌리 위로 가면 null · 절대경로 파일은 절대경로로
//  R5 rewriteCssUrls — 따옴표 셋(큰 · 작은 · 없음) · 스킴 붙은 것은 그대로 · pick 이 null 이면 그대로 · @import "a.css"
//  R6 parseSrcset — `a.png 1x, b.png 2x` · 설명자 없는 것
//  R7 mimeOfPath — 확장자 대소문자 무관 · 모르면 빈 글
//  F1 sessFallbackPath — 읽혔으면 null · alt 없으면(null · 빈 글) null · 프로젝트 없으면 null · `..`·맨 앞 `/`·빈 마디는 null · 그 밖엔 alt
//  F2 viewerFailText — 세션 404/410 은 «세션이 끝났거나 다시 이어져서» · status 0 은 «불러오지 못했어요» · 403 권한 · 프로젝트 404 «그 자리에 없어요» · 그 밖엔 상태 번호
//  I1 img src 상대경로 → data:(MIME 은 확장자의 것) · 같은 파일은 한 번만 받는다
//  I2 https: 그림 · data: 그림 · `/abs` 그림은 그대로 · 못 받은(404) 그림은 그대로이고 skipped 로 센다
//  I3 link stylesheet → <style> 로 · 그 CSS 안의 url() 은 **CSS 파일 자리 기준**으로 풀린다
//  I4 <style> · style 속성의 url() → data:
//  I5 script src → 인라인 글 · `</script` 가 끼어도 뒤 내용이 남는다
//  I6 srcset 후보마다 · video poster
//  I7 하나도 바꿀 게 없으면 받은 글 **그대로**(같은 문자열) · <base href> 가 있으면 손대지 않는다(받지도 않는다) · 전부 못 받아도 원문 그대로
//  I8 상한(경계) — 낱개 크기 **정확히 상한**은 받고 1바이트 넘으면 그대로 · 개수 상한을 넘는 것은 받지 않는다 · 합계 상한을 넘기는 것은 그대로
//  I9 받는 경로 — 하위 폴더의 html 은 그 폴더 기준 · `../` 은 위로 · 퍼센트 인코딩된 한글 이름
//  W1 file-preview — html 이고 path·fetchRel 이 있을 때만 끼워 넣고, 렌더에만 쓴다(원문·편집은 받은 글)
//  W2 panes-parts — 시안(page) 갈래가 끼워 넣은 글로 프레임을 세운다 · fetch 세 자리가 viaAlt 를 지난다 · 신호의 alt 를 받는다 · 못 읽은 사연을 말한다
//  W3 panes — openOut 이 노드 갈래에 alt(프로젝트 자료 경로)를 싣고 신호로 넘긴다
//
// fail-first: 변경 전 web/(WEB_SRC 로 origin/main 판을 물림)에서 빨강을 먼저 봤다. 변이 결과는 커밋 메시지에.
// ⚠ 크롬이 없는 면에서는 런타임 절(I*)을 조용히 건너뛴다.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BREATHE_URL, dumpDom, findChrome } from "./headless-chrome.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL  ${n} — ${why}`); };
const check = (cond, n, why = "기대와 다르다") => (cond ? ok(n) : bad(n, why));
const done = () => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); };
const j = (o) => JSON.stringify(o);
const WEB = process.env.WEB_SRC || path.join(ROOT, "web");

const tscOut = (lib, tag) => {
  const out = mkdtempSync(path.join(tmpdir(), tag));
  execFileSync(path.join(ROOT, "node_modules/typescript/bin/tsc"), [lib, "--outDir", out, "--module", "esnext", "--target", "es2022", "--lib", "es2022,dom,dom.iterable", "--skipLibCheck"], { stdio: "inherit" });
  return path.join(out, path.basename(lib).replace(/\.ts$/, ".js"));
};

// ───────────────────────── R · F. 순수 규칙
const LIB = path.join(WEB, "lib/html-assets.ts"), FB = path.join(WEB, "lib/sess-file-fallback.ts");
if (!existsSync(LIB)) bad("E0 web/lib/html-assets.ts 가 있다", "없다 — html 의 옆 파일을 끼워 넣는 자리가 없다");
else {
  const { isLocalRef: L, refPath, relJoin, rewriteCssUrls, cssLocalRefs, parseSrcset, mimeOfPath } = await import(tscOut(LIB, "html-assets-"));
  check(["a.png", "./a.png", "../a/b.css", "shots/한글 이름.png", "a.png?v=2#x"].every(L), "R1 상대경로는 참");
  check(["https://x/a.png", "data:image/png;base64,AA", "blob:abc", "mailto:a@b", "javascript:void(0)", "//cdn/x.js", "/abs/a.png", "#top", "?q=1", "", "  ", null, undefined, 3].every((u) => !L(u)),
    "R2 스킴 · // · / · # · ? · 빈 글 · 글이 아닌 값은 거짓");
  check(refPath("a%20b.png?v=2#x") === "a b.png" && refPath("%EC%95%88.png") === "안.png" && refPath("100%.png") === "100%.png", "R3 refPath", j([refPath("a%20b.png?v=2#x"), refPath("100%.png")]));
  check(relJoin("docs/a.html", "img/b.png") === "docs/img/b.png" && relJoin("docs/a.html", "../img/b.png") === "img/b.png" && relJoin("a.html", "shots/x.png") === "shots/x.png"
    && relJoin("a.html", "../x.png") === null && relJoin("/abs/dir/a.html", "b.png") === "/abs/dir/b.png" && relJoin("d/a.html", "./b.png") === "d/b.png",
    "R4 relJoin — 폴더 기준 · 뿌리 위는 null · 절대경로는 절대경로로");
  const css = `a{background:url("a.png")} b{background:url('b.png')} c{background:url(c.png)} d{background:url(https://x/d.png)} e{background:url(data:image/png;base64,AA)} @import "f.css";`;
  const re = rewriteCssUrls(css, (r) => (r === "b.png" ? null : "X:" + r));
  check(re.includes('url("X:a.png")') && re.includes("url('b.png')") && re.includes('url("X:c.png")') && re.includes("url(https://x/d.png)") && re.includes("url(data:image/png;base64,AA)") && re.includes('@import url("X:f.css")'),
    "R5 rewriteCssUrls — 따옴표 셋 · 스킴은 그대로 · null 이면 그대로 · @import", re);
  check(j(cssLocalRefs(css)) === '["a.png","b.png","c.png","f.css"]', "R5b cssLocalRefs — 상대경로만 · 나온 순서", j(cssLocalRefs(css)));
  check(j(parseSrcset("a.png 1x, b.png 2x")) === '[{"url":"a.png","desc":"1x"},{"url":"b.png","desc":"2x"}]' && j(parseSrcset("only.png")) === '[{"url":"only.png","desc":""}]', "R6 parseSrcset", j(parseSrcset("a.png 1x, b.png 2x")));
  check(mimeOfPath("a/b.PNG") === "image/png" && mimeOfPath("f.woff2") === "font/woff2" && mimeOfPath("x.unknown") === "" && mimeOfPath("noext") === "", "R7 mimeOfPath");
}
if (!existsSync(FB)) bad("E0b web/lib/sess-file-fallback.ts 가 있다", "없다 — 세션 파일을 못 읽을 때의 판정 자리가 없다");
else {
  const { sessFallbackPath: P, viewerFailText: T } = await import(tscOut(FB, "sess-fb-"));
  check(P({ ok: true, alt: "a.html", projectId: 7 }) === null && P({ ok: false, alt: null, projectId: 7 }) === null && P({ ok: false, alt: undefined, projectId: 7 }) === null && P({ ok: false, alt: "", projectId: 7 }) === null
    && P({ ok: false, alt: "a.html", projectId: 0 }) === null && P({ ok: false, alt: "../a.html", projectId: 7 }) === null && P({ ok: false, alt: "/a.html", projectId: 7 }) === null
    && P({ ok: false, alt: "d//a.html", projectId: 7 }) === null && P({ ok: false, alt: "sub/a.html", projectId: 7 }) === "sub/a.html" && P({ ok: false, alt: "a.html", projectId: 7 }) === "a.html",
    "F1 sessFallbackPath — 읽혔으면 · 자리 모르면 · 프로젝트 없으면 · 위험한 경로면 null, 그 밖엔 alt");
  check(/세션이 끝났거나 다시 이어져서/.test(T({ status: 404, session: true })) && /세션이 끝났거나/.test(T({ status: 410, session: true }))
    && /불러오지 못했습니다/.test(T({ status: 0, session: true })) && /불러오지 못했습니다/.test(T({ status: 0, session: false }))
    && /권한/.test(T({ status: 403, session: false })) && /그 위치에 없습니다/.test(T({ status: 404, session: false })) && /\(502\)/.test(T({ status: 502, session: true }))
    && T({ status: 404, session: true }) !== T({ status: 404, session: false }),
    "F2 viewerFailText — 사연마다 다른 말(세션 끝남 · 무응답 · 권한 · 없음 · 상태 번호)");
}

// ───────────────────────── W. 배선(주석을 걷고 본다)
const strip = (f) => (existsSync(f) ? readFileSync(f, "utf8").replace(/^[ \t]*\/\/.*$/gm, "") : "");
const FP = strip(path.join(WEB, "lib/file-preview.ts")), PP = strip(path.join(WEB, "v2/panes-parts.ts")), PN = strip(path.join(WEB, "v2/panes.ts"));
check(/if \(HTML_EXTS\.has\(ext\) && host\.path != null && host\.fetchRel\) \{\s*try \{ viewHtml = \(await inlineHtmlAssets\(text, host\.path, host\.fetchRel\)\)\.html; \}/.test(FP)
  && /bridged\(htmlFrame\(viewHtml, name, cls\.html\)\)/.test(FP) && /if \(ta\) ta\.value = text;/.test(FP),
  "W1 file-preview — html 이고 path·fetchRel 이 있을 때만 끼워 넣고 렌더에만 쓴다(편집칸은 받은 글)");
check(/page = \(await inlineHtmlAssets\(txt, p2, \(p\) => fetch\(fileUrl\(p\), fetchOpts\)\)\)\.html;/.test(PP) && /htmlFrame\(withScrollKeeper\(page\), base\(p2\), 'pn-ed-pv full'\)/.test(PP)
  && (PP.match(/if \(!r \|\| !r\.ok\) \{ if \(!viaAlt\(r\)\) showFail\(r, p2\); return; \}/g) || []).length === 2
  && /fetchView: async \(\) => \{ const r = await fetch\(fileUrl\(p2\), fetchOpts\); if \(viaAlt\(r\)\) throw new Error\('sess-alt'\); return r; \}/.test(PP)
  && /if \(swapped\) return;/.test(PP) && /alt: d\.alt \? String\(d\.alt\) : null/.test(PP)
  && /sessFallbackPath\(\{ ok: !!r && r\.ok, alt: src \? src\.alt : null, projectId: ctx\.id \}\)/.test(PP) && /viewerFailText\(\{ status: r \? r\.status : 0, session: !src\.root \}\)/.test(PP),
  "W2 panes-parts — 시안은 끼워 넣은 글로 · fetch 세 자리가 viaAlt 를 지난다 · 신호의 alt 를 받는다 · 못 읽은 사연을 말한다");
check(/openViewerAt\(\{ path: rel, sid, node, alt: off !== null \? \(off \? off \+ '\/' \+ rel : rel\) : null \}\)/.test(PN) && /alt: d\?\.alt \|\| null, root: d\?\.root \|\| null \} \}\)\);/.test(PN)
  && PN.indexOf("const off = id > 0 ? projectOffsetOfDir(sessDir(sid), id) : null;") > 0
  && PN.indexOf("const off = id > 0 ? projectOffsetOfDir(sessDir(sid), id) : null;") < PN.indexOf("openViewerAt({ path: rel, sid, node, alt:"),
  "W3 panes — openOut 이 노드 갈래에 프로젝트 자료 경로(alt)를 싣고 신호로 넘긴다");

// ───────────────────────── I. 런타임(크롬)
const chrome = findChrome();
if (!chrome || !existsSync(LIB)) { console.log("skip  크롬(또는 모듈)이 없어 런타임 절을 건너뜁니다"); done(); }
const ESBUILD = path.join(ROOT, "node_modules/.bin/esbuild");
if (!existsSync(ESBUILD)) { console.error("FAIL  esbuild 가 없다(node_modules/.bin/esbuild)"); process.exit(1); }
const ENTRY_DIR = mkdtempSync(path.join(tmpdir(), "html-assets-entry-"));
const entry = path.join(ENTRY_DIR, "A.ts");
writeFileSync(entry, `export * from ${JSON.stringify(LIB)};`);
const BUNDLE = execFileSync(ESBUILD, [entry, "--bundle", "--format=iife", "--global-name=A", "--platform=browser", "--log-level=error"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).replace(/<\/script/gi, "<\\/script");

const PAGE = `<!doctype html><meta charset="utf-8"><pre id="out">PENDING</pre>
<script>${BUNDLE}</script>
<script>
(async function(){
  const R = {};
  //  blob 읽기 · FileReader 는 진짜 비동기라 가상 시간이 기다려 주지 않는다 — 끝날 때까지 실시간 요청을 걸어 둔다(headless-chrome BREATHE_URL).
  let finished = false;
  (async () => { while (!finished) { try { await fetch('${BREATHE_URL}'); } catch (_) { await new Promise((r) => setTimeout(r, 5)); } } })();
  try {
    const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const files = {
      'shots/a.png': PNG, 'shots/한 글.png': PNG, 'docs/img/b.png': PNG, 'img/up.png': PNG, 'poster.png': PNG,
      'exact.png': new Uint8Array(1000), 'over.png': new Uint8Array(1001),
      'css/site.css': 'body{background:url("../shots/a.png")} .x{background:url(bg/c.png)}', 'css/bg/c.png': PNG,
      'app.js': 'window.__ran = "yes"; var s = "</scr' + 'ipt>";',
    };
    let calls = [];
    const fetchRel = async (p) => {
      calls.push(p);
      const f = files[p];
      if (f == null) return new Response('nf', { status: 404 });
      return new Response(new Blob([f]), { status: 200 });
    };
    const run = async (html, file, lim) => { calls = []; const r = await A.inlineHtmlAssets(html, file || 'index.html', fetchRel, lim); return { ...r, calls: calls.slice(), doc: new DOMParser().parseFromString(r.html, 'text/html') }; };
    const at = (r, id, name) => r.doc.getElementById(id).getAttribute(name);

    // I1
    let r = await run('<!doctype html><html><body><img id="a" src="shots/a.png"><img id="b" src="shots/a.png"><img id="c" src="./shots/a.png?v=3"></body></html>');
    R.I1 = { a: at(r, 'a', 'src').slice(0, 22), c: at(r, 'c', 'src').slice(0, 22), calls: r.calls, inlined: r.inlined, doctype: /^<!doctype html>/i.test(r.html) };
    // I2
    r = await run('<img id="h" src="https://x.test/a.png"><img id="d" src="data:image/png;base64,AA"><img id="s" src="/abs/a.png"><img id="m" src="missing.png"><img id="k" src="shots/a.png">');
    R.I2 = { h: at(r, 'h', 'src'), d: at(r, 'd', 'src'), s: at(r, 's', 'src'), m: at(r, 'm', 'src'), k: at(r, 'k', 'src').slice(0, 15), skipped: r.skipped, calls: r.calls.slice().sort() };
    // I3
    r = await run('<html><head><link rel="stylesheet" href="css/site.css" media="screen"></head><body>x</body></html>');
    const st = r.doc.querySelector('style');
    R.I3 = { link: !!r.doc.querySelector('link[rel=stylesheet]'), media: st && st.getAttribute('media'), css: st ? st.textContent.replace(/base64,[A-Za-z0-9+\\/=]+/g, 'base64,…') : '', calls: r.calls.slice().sort() };
    // I4
    r = await run('<style>.h{background:url(shots/a.png)}</style><div id="z" style="background-image:url(\\'shots/a.png\\')">x</div>');
    R.I4 = { style: r.doc.querySelector('style').textContent.slice(0, 42), attr: at(r, 'z', 'style').slice(0, 44) };
    // I5
    r = await run('<body><script id="j" src="app.js"></scr' + 'ipt><p id="after">after</p></body>');
    R.I5 = { src: at(r, 'j', 'src'), has: /window\\.__ran/.test(r.doc.getElementById('j').textContent), after: !!r.doc.getElementById('after') && r.doc.getElementById('after').textContent === 'after' };
    // I6
    r = await run('<img id="q" srcset="shots/a.png 1x, https://x.test/b.png 2x"><video id="v" poster="poster.png"></video>');
    R.I6 = { set: at(r, 'q', 'srcset').replace(/base64,[A-Za-z0-9+\\/=]+/g, 'base64,…'), poster: at(r, 'v', 'poster').slice(0, 15) };
    // I7
    const plain = '<!doctype html><title>t</title><p>no assets <a href="https://x.test/">l</a></p>';
    r = await run(plain);
    const based = '<base href="https://x.test/"><img src="shots/a.png">'; const r7b = await run(based);
    const only404 = '<img src="nope.png">'; const r7c = await run(only404);
    R.I7 = { same: r.html === plain && r.calls.length === 0, base: r7b.html === based && r7b.calls.length === 0, miss: r7c.html === only404 && r7c.skipped === 1 };
    // I8 — 경계: 정확히 상한(1000)은 받고 1001 은 그대로
    r = await run('<img id="e" src="exact.png"><img id="o" src="over.png">', 'index.html', { maxAssets: 400, maxBytesEach: 1000, maxBytesTotal: 1e9 });
    const r8b = await run('<img id="a" src="shots/a.png"><img id="p" src="poster.png">', 'index.html', { maxAssets: 1, maxBytesEach: 1e9, maxBytesTotal: 1e9 });
    const r8c = await run('<img id="e" src="exact.png"><img id="a" src="shots/a.png">', 'index.html', { maxAssets: 400, maxBytesEach: 1e9, maxBytesTotal: 1000 });
    R.I8 = { exact: at(r, 'e', 'src').slice(0, 5), over: at(r, 'o', 'src'), calls1: r8b.calls.length, second: at(r8b, 'p', 'src'), first: at(r8b, 'a', 'src').slice(0, 5),
      total: [at(r8c, 'e', 'src').slice(0, 5), at(r8c, 'a', 'src').slice(0, 5)].sort() };
    // I9
    r = await run('<img id="a" src="img/b.png"><img id="u" src="../img/up.png"><img id="k" src="../shots/%ED%95%9C%20%EA%B8%80.png">', 'docs/page.html');
    R.I9 = { calls: r.calls.slice().sort(), all: ['a', 'u', 'k'].every((id) => at(r, id, 'src').startsWith('data:image/png;base64,')) };
  } catch (e) { R.error = String((e && e.stack) || e); }
  finished = true;
  document.getElementById('out').textContent = 'RESULT' + JSON.stringify(R) + 'ENDRESULT';
})();
</script>`;
const dom = await dumpDom(chrome, { html: PAGE, prefix: "html-assets-", args: ["--window-size=900,700"] });
const m = /RESULT(\{.*\})ENDRESULT/s.exec(dom.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
if (!m) { console.error("FAIL  결과 표지를 못 받았다 — 페이지가 끝까지 못 돌았다\n" + dom.slice(-600)); process.exit(1); }
const R = JSON.parse(m[1]);
if (R.error) { console.error("FAIL  페이지 예외 — " + R.error); process.exit(1); }
check(R.I1.a === "data:image/png;base64," && R.I1.c === "data:image/png;base64," && j(R.I1.calls) === '["shots/a.png"]' && R.I1.inlined === 3 && R.I1.doctype, "I1 img src → data:(확장자의 MIME) · 같은 파일은 한 번만 받는다", j(R.I1));
check(R.I2.h === "https://x.test/a.png" && R.I2.d === "data:image/png;base64,AA" && R.I2.s === "/abs/a.png" && R.I2.m === "missing.png" && R.I2.k === "data:image/png;" && R.I2.skipped === 1 && j(R.I2.calls) === '["missing.png","shots/a.png"]',
  "I2 스킴 · data: · /abs 는 그대로 · 못 받은 것은 그대로이고 skipped", j(R.I2));
check(!R.I3.link && R.I3.media === "screen" && R.I3.css === 'body{background:url("data:image/png;base64,…")} .x{background:url("data:image/png;base64,…")}' && j(R.I3.calls) === '["css/bg/c.png","css/site.css","shots/a.png"]',
  "I3 stylesheet → <style> · CSS 안의 url() 은 CSS 파일 자리 기준", j(R.I3));
check(R.I4.style.startsWith('.h{background:url("data:image/png;base64,') && R.I4.attr.startsWith('background-image:url("data:image/png;base64,'), "I4 <style> · style 속성의 url() → data:", j(R.I4));
check(R.I5.src === null && R.I5.has && R.I5.after, "I5 script src → 인라인 · </script 가 끼어도 뒤 내용이 남는다", j(R.I5));
check(R.I6.set === "data:image/png;base64,… 1x, https://x.test/b.png 2x" && R.I6.poster === "data:image/png;", "I6 srcset 후보마다 · poster", j(R.I6));
check(R.I7.same && R.I7.base && R.I7.miss, "I7 바꿀 게 없으면 받은 글 그대로 · <base href> 문서는 손대지 않는다 · 전부 못 받아도 원문 그대로", j(R.I7));
check(R.I8.exact === "data:" && R.I8.over === "over.png" && R.I8.calls1 === 1 && R.I8.first === "data:" && R.I8.second === "poster.png" && R.I8.total.filter((x) => x === "data:").length === 1,   // 합계 상한 — 둘 중 하나만 들어간다(어느 쪽이 먼저 받히느냐는 정하지 않는다)
  "I8 상한 경계 — 정확히 상한은 받고 1바이트 넘으면 그대로 · 개수 · 합계", j(R.I8));
check(j(R.I9.calls) === '["docs/img/b.png","img/up.png","shots/한 글.png"]' && R.I9.all, "I9 하위 폴더 기준 · ../ · 퍼센트 인코딩된 한글 이름", j(R.I9));
done();
