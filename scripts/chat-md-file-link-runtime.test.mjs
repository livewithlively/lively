#!/usr/bin/env node
// #6464 — 대화창 AI 답의 마크다운 파일 링크가 파일 이름 전체로 곁칸 [자료] 뷰어에 열린다(꺾쇠 · 괄호 든 이름).
//
//  신고(2026-12-17): `[최종 요약본 Word](</work/shared/project/6430/학사_(26-2)요약본_1팀(테스트).docx>)` 를 누르면
//   첫 `)` 직전(`…학사_(26-2`)에서 잘리고 `/ui/` 뒤에 인코딩된 꺾쇠(`%3C`)가 남아 Cannot GET.
//  원인 둘: ① 링크 파서(web/lib/markdown.ts)가 목적지를 첫 `)` 에서 자르고 `<…>` 를 벗기지 않았다.
//          ② 대화창(web/lib/chat-links.ts relabelLinks)이 마크다운 링크의 **파일 경로** 목적지를 경로 링크로 보지 않아 기본 이동을 탔다.
//
//  엣지 표(행마다 시험 하나 · 대화창 두 문법 desktop(renderMarkdown) · tui(tuiMarkdown) 모두):
//   E1  꺾쇠 + 괄호 든 프로젝트 파일 경로        → a 하나 · data-path 전체 · href #/f…(전체) · 라벨 그대로 · 뒤 꼬리 글 없음
//   E2  같은 경로, 꺾쇠 없이(괄호 짝 맞음)       → E1 과 같은 data-path
//   E3  빈칸 든 경로(괄호 없음)                   → data-path 전체(종전 빈칸 허용 유지)
//   E4  외부 URL 의 짝 맞는 괄호                  → href 전체 · data-path 없음
//   E5  외부 URL 꺾쇠                             → href 꺾쇠 벗김 · data-path 없음
//   E6  빈 꺾쇠 `<>` · 빈 목적지 `()`              → 링크 없음 · 라벨 평문
//   E7  닫히지 않은 꺾쇠 `[a](<x.md)`              → 종전 길(첫 `)`) · 예외 없음
//   E8  짝 안 맞는 여는 괄호 `[a](/x(1.md)`         → 종전(첫 `)`) · 예외 없음
//   E9  위험 스킴 꺾쇠 `<javascript:alert(1)>`      → 링크 없음
//   E10 꺾쇠 경로 뒤 글                           → 링크 뒤 « 끝» 평문
//   E11 프로젝트 밖 절대 경로 · project/0           → data-path 없음
//   E12 E1 을 누른다                              → 곁칸 알림 kind 'path' · path 전체 · target {project 6430, rel 전체} · 기본 이동 막힘
//   E13 % 인코딩된 경로 · 깨진 %                   → 디코드한 경로 / 깨진 것은 글자 그대로
//   E14 세션 폴더 경로 `[a](docs/a.md)`            → 세션 화면에서만 data-path(href 없음 · role=link), 아니면 종전
//   E15 링크 뒤 괄호 글 `[a](…/a.md) (참고: b)`     → 링크는 첫 `)` 에서 끝 · « (참고: b)» 평문
//   E16 한 줄에 링크 둘(맨 · 꺾쇠)                 → 둘 다 따로 · 온전히
//   E17 프로토콜 상대 · 쿼리 붙은 주소               → data-path 없음(주소다)
//  fail-first(2026-12-17 실측): `SRC_ROOT=<옛 트리>`(HEAD 030e40e48 의 web/ · public/)로 돌리면 두 문법 모두 E1~E6 · E9 · E10 · E12~E16 이
//   빨갛다(26 실패) — 옛 E12 는 `…/%3C/work/shared/project/6430/학사_(26-2` 로 기본 이동(막히지 않음). E7 · E8 · E11 · E17 은 종전 유지 행이라 둘 다 초록.
//   크롬이 없는 면에서는 조용히 건너뛴다(종료코드 0).
import assert from "node:assert/strict";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 건너뜁니다(CHROME_BIN 으로 지정) — 대화창 마크다운 파일 링크 런타임 검증 미실행"); process.exit(0); }

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n")[0]}`); }
};

const bundle = buildSync({
  stdin: { contents: "export { createChatView } from './web/chat-view.ts'; export { PANE_LINK_EVENT } from './web/lib/ui-link.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "CV", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

const P = "/work/shared/project/6430/학사_(26-2)요약본_1팀(테스트).docx";
const CASES = {
  e1: `[최종 요약본 Word](<${P}>)`,
  e2: `[x](${P})`,
  e3: "[x](/work/shared/project/12/a b.md)",
  e4: "[위키](https://en.wikipedia.org/wiki/Foo_(bar))",
  e5: "[a](<https://example.com/x>)",
  e6a: "[a](<>)", e6b: "[b]()",
  e7: "[a](<x.md) 끝",
  e8: "[a](/x(1.md)",
  e9: "[a](<javascript:alert(1)>)",
  e10: "[a](</work/shared/project/1/a (1).md>) 끝",
  e11a: "[a](/etc/passwd.txt)", e11b: "[a](/work/shared/project/0/a.md)",
  e13a: "[a](/work/shared/project/12/a%20b.md)", e13b: "[a](/work/shared/project/12/a%zz.md)",
  e14: "[a](docs/a.md)",
  e15: "[a](/work/shared/project/1/a.md) (참고: b)",
  e16: "[a](/work/shared/project/1/x.md) 와 [b](</work/shared/project/1/y (1).md>)",
  e17a: "[a](//cdn.example.com/project/3/a.png)", e17b: "[a](/api/ui/files?path=project/3/a.md)",
};

async function PAGE_MAIN(CASES) {
  const R = { errors: [] };
  window.addEventListener("error", (e) => R.errors.push(String(e.message || e)));
  //  곁칸 자리 — 대화창이 띄우는 알림을 받아 handled 를 켠다(panes onPaneLink 와 같은 계약).
  let pane = [];
  document.addEventListener(CV.PANE_LINK_EVENT, (e) => { pane.push(JSON.parse(JSON.stringify(e.detail.link))); e.detail.handled = true; });
  //  기본 이동 관측 — 맨 끝(window)에서 막힘 여부를 적고, 시험 페이지가 떠나지 않게 막는다.
  let nav = [];
  window.addEventListener("click", (e) => { const a = e.target.closest && e.target.closest("a"); nav.push({ prevented: e.defaultPrevented, href: a ? a.href : null }); e.preventDefault(); });
  const say = (view, md) => {
    const tn = view.turn("질문");
    view.event(tn, { type: "assistant", message: { id: "m" + Math.random(), content: [{ type: "text", text: md }] } });
    view.settle(tn);
    return tn.root;
  };
  const dump = (root) => {
    const said = root.querySelector(".md") || root;
    return {
      links: Array.from(said.querySelectorAll("a")).map((a) => ({ text: a.textContent, href: a.getAttribute("href"), path: a.getAttribute("data-path"), role: a.getAttribute("role") })),
      text: said.textContent,
    };
  };
  for (const style of ["desktop", "tui"]) {
    for (const sess of [false, true]) {
      const host = document.createElement("div"); document.body.append(host);
      const view = CV.createChatView(host, {
        who: { me: "나", ai: "AI" }, placeholder: "보내기", toolLabel: (n) => ({ label: n }), thinking: "fold", onSend: () => {}, style,
        ...(sess ? { pathSession: () => "sess-1" } : {}),
      });
      const r = {};
      for (const [k, md] of Object.entries(CASES)) {
        if (sess && k !== "e14" && k !== "e1") continue;
        const root = say(view, md);
        r[k] = dump(root);
        if (k === "e1") {
          pane = []; nav = [];
          const a = root.querySelector(".md a");
          if (a) a.click();
          r.e12 = { pane: pane.slice(), nav: nav.slice() };
        }
      }
      R[style + (sess ? "-sess" : "")] = r;
    }
  }
  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html><meta charset="utf-8"><body><pre id="out" style="position:fixed;left:-9999px">PENDING</pre>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})(${JSON.stringify(CASES)}).catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, prefix: "chatmdlink-" });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
if (R.fatal) { console.log("FAIL fatal " + R.fatal); process.exit(1); }
if (process.env.DUMP) console.log(JSON.stringify(R, null, 1));

const fHref = (p) => "#/f?root=shared&path=" + encodeURIComponent(p);
const one = (c) => { assert.equal(c.links.length, 1, JSON.stringify(c)); return c.links[0]; };
const none = (c) => assert.equal(c.links.length, 0, JSON.stringify(c));

t("배선 — 페이지 오류 없음 · 두 문법 결과가 다 왔다", () => {
  assert.deepEqual(R.errors, []);
  for (const s of ["desktop", "tui", "desktop-sess", "tui-sess"]) assert.ok(R[s] && R[s].e1, s);
});
for (const style of ["desktop", "tui"]) {
  const r = R[style];
  t(`${style} E1 꺾쇠 + 괄호 든 파일 경로 — 전체가 경로 링크 · 라벨 그대로 · 꼬리 글 없음`, () => {
    const a = one(r.e1);
    assert.equal(a.path, P);
    assert.equal(a.href, fHref("project/6430/학사_(26-2)요약본_1팀(테스트).docx"));
    assert.equal(a.text, "최종 요약본 Word");
    assert.equal(r.e1.text.trim(), "최종 요약본 Word");
  });
  t(`${style} E2 꺾쇠 없이 짝 맞는 괄호 — E1 과 같은 경로`, () => { assert.equal(one(r.e2).path, P); assert.equal(r.e2.text.trim(), "x"); });
  t(`${style} E3 빈칸 든 경로 — 전체`, () => assert.equal(one(r.e3).path, "/work/shared/project/12/a b.md"));
  t(`${style} E4 외부 URL 의 짝 맞는 괄호 — href 전체 · 경로 아님`, () => {
    const a = one(r.e4); assert.equal(a.href, "https://en.wikipedia.org/wiki/Foo_(bar)"); assert.equal(a.path, null); assert.equal(r.e4.text.trim(), "위키");
  });
  t(`${style} E5 외부 URL 꺾쇠 — 꺾쇠 벗김 · 경로 아님`, () => { const a = one(r.e5); assert.equal(a.href, "https://example.com/x"); assert.equal(a.path, null); });
  t(`${style} E6 빈 꺾쇠 · 빈 목적지 — 링크 없음 · 라벨 평문`, () => { none(r.e6a); assert.equal(r.e6a.text.trim(), "a"); none(r.e6b); assert.equal(r.e6b.text.trim(), "b"); });
  t(`${style} E7 닫히지 않은 꺾쇠 — 종전 길(첫 \`)\`) · 뒤 글 남음`, () => { const a = one(r.e7); assert.equal(a.href, "<x.md"); assert.ok(r.e7.text.endsWith(" 끝")); });
  t(`${style} E8 짝 안 맞는 괄호 — 종전(첫 \`)\`)`, () => assert.equal(one(r.e8).href, "/x(1.md"));
  t(`${style} E9 위험 스킴 꺾쇠 — 링크 없음`, () => none(r.e9));
  t(`${style} E10 꺾쇠 경로 뒤 글 — 링크 뒤 « 끝» 평문`, () => { assert.equal(one(r.e10).path, "/work/shared/project/1/a (1).md"); assert.equal(r.e10.text.trim(), "a 끝"); });
  t(`${style} E11 프로젝트 밖 · project/0 — 경로 링크 아님(종전)`, () => {
    assert.equal(one(r.e11a).path, null); assert.equal(one(r.e11a).href, "/etc/passwd.txt");
    assert.equal(one(r.e11b).path, null);
  });
  t(`${style} E12 E1 클릭 — 곁칸에 kind 'path'(전체 경로 · project 6430) · 기본 이동 막힘`, () => {
    assert.equal(r.e12.pane.length, 1, JSON.stringify(r.e12));
    const l = r.e12.pane[0];
    assert.equal(l.kind, "path"); assert.equal(l.path, P);
    assert.deepEqual(l.target, { kind: "project", id: 6430, rel: "학사_(26-2)요약본_1팀(테스트).docx" });
    assert.ok(!/%3C|<|\/work\//.test(l.url.replace(/#.*$/, "")), l.url);
    assert.equal(r.e12.nav.length, 1); assert.equal(r.e12.nav[0].prevented, true);
  });
  t(`${style} E13 % 인코딩 — 디코드 · 깨진 % 는 글자 그대로`, () => {
    assert.equal(one(r.e13a).path, "/work/shared/project/12/a b.md");
    assert.equal(one(r.e13b).path, "/work/shared/project/12/a%zz.md");
  });
  t(`${style} E14 세션 폴더 경로 — 세션 화면만 경로 링크(href 없음 · role=link)`, () => {
    const no = one(r.e14); assert.equal(no.path, null); assert.equal(no.href, "docs/a.md");
    const yes = one(R[style + "-sess"].e14); assert.equal(yes.path, "docs/a.md"); assert.equal(yes.href, null); assert.equal(yes.role, "link");
  });
  t(`${style} E15 링크 뒤 괄호 글 — 링크는 첫 \`)\` 에서 끝`, () => { assert.equal(one(r.e15).path, "/work/shared/project/1/a.md"); assert.equal(r.e15.text.trim(), "a (참고: b)"); });
  t(`${style} E16 한 줄 링크 둘 — 둘 다 온전히`, () => {
    assert.deepEqual(r.e16.links.map((a) => a.path), ["/work/shared/project/1/x.md", "/work/shared/project/1/y (1).md"]);
    assert.equal(r.e16.text.trim(), "a 와 b");
  });
  t(`${style} E17 프로토콜 상대 · 쿼리 주소 — 경로 아님`, () => { assert.equal(one(r.e17a).path, null); assert.equal(one(r.e17b).path, null); });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
