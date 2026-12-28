// (#5999 · 2026-12-12 상민 «이 대화 세션이 사이드바에 덜렁 뜨는데 경험 너무 안 좋다») 연결 도우미 세션은 목록에 세우지 않는다.
//  서버가 세션 목록 행에 helper:"connect" 를 단다(src/terminal/routes.ts — 그 사람의 도우미 자리). 화면은 그 행을 사이드바 · 목록에서 빼고
//  숨은 목록(V2Data.hidden)에 둬 세션 화면 · 가져오기 창은 찾게 한다. 그 세션을 가리키는 알림은 가져오기(#/connect)로 간다.
//
//  엣지 표
//   HS1 helper:"connect" 만 도우미다 — 다른 값 · 빈 값 · 없는 행 · 종류(kind)만 task 인 행은 아니다
//   HS2 도우미 id 자리 — 채우면 알고 · 갈아 끼우면 앞의 것은 잊고 · 빈 id 는 무시
//   HS3 주소 — 도우미면 해당 연결 창 · 아니면 #/s/<id>(id 는 주소 안전하게) · 모르면(목록을 못 읽었다) 세션 화면
//   HS4 ★ 배선 — 셸이 목록을 읽을 때 도우미를 빼 숨은 목록에 두고 도우미 id 를 채운다 · 세션 찾기 · 세션 화면이 숨은 목록도 본다 ·
//       브라우저 넘기기 알림이 그 주소를 쓴다
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const out = mkdtempSync(path.join(tmpdir(), "helper-sessions-"));
execFileSync(path.join(path.resolve(import.meta.dirname, ".."), "node_modules/typescript/bin/tsc"),
  [path.join(root, "web/lib/proj-none.ts"), path.join(root, "web/lib/helper-sessions.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "pipe" });
const P = await import(path.join(out, "proj-none.js"));
const H = await import(path.join(out, "helper-sessions.js"));

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 3).join("\n     ")}`); }
};

t("HS1 helper:\"connect\" 만 도우미다", () => {
  assert.equal(P.isHelperSessRow({ helper: "connect" }), true);
  for (const r of [{ helper: "liv" }, { helper: "" }, {}, null, undefined, { kind: "task", label: "연결 도우미" }]) {
    assert.equal(P.isHelperSessRow(r), false, `★ 도우미가 아닌 행을 숨긴다: ${JSON.stringify(r)}`);
  }
});

t("HS2 도우미 id 자리 — 채우면 알고 · 갈아 끼우면 앞의 것은 잊고 · 빈 id 는 무시", () => {
  H.setHelperSessions(["box-a", "", "box-b"]);
  assert.deepEqual([H.isHelperSession("box-a"), H.isHelperSession("box-b"), H.isHelperSession(""), H.isHelperSession(null)], [true, true, false, false]);
  H.setHelperSessions(["box-c"]);
  assert.deepEqual([H.isHelperSession("box-a"), H.isHelperSession("box-c")], [false, true], "갈아 끼웠는데 앞의 도우미를 아직 안다");
});

t("HS3 주소 — 도우미면 가져오기 · 아니면 세션 화면(주소 안전하게) · 모르면 세션 화면", () => {
  H.setHelperSessions(["box-help"]);
  assert.equal(H.sessionRoute("box-help"), "#/connect?helper=box-help", "★ 도우미 알림이 숨은 세션 화면으로 간다");
  assert.equal(H.sessionRoute("box-x#1"), "#/s/box-x%231");
  H.setHelperSessions([]);
  assert.equal(H.sessionRoute("box-help"), "#/s/box-help", "목록을 못 읽었는데 가져오기로 보낸다");
});

t("목록이 늦게 와도 새 도우미의 브라우저 요청이 일반 세션을 열지 않는다", () => {
  H.rememberHelperSession("box-new");
  H.setHelperSessions(["old"]);
  assert.equal(H.sessionRoute("box-new"), "#/connect?helper=box-new");
  H.setHelperSessions(["box-new", "alias"]);
  assert.equal(H.sessionRoute("alias"), "#/connect?helper=alias");
  H.setHelperSessions([]);
  assert.equal(H.sessionRoute("box-new"), "#/s/box-new");
  assert.equal(H.helperRoute("box-a&take=x"), "#/connect?helper=box-a%26take%3Dx");
});

t("HS4 ★ 배선 — 셸 · 세션 화면 · 알림이 도우미를 빼고 · 숨은 목록에서 찾고 · 가져오기로 보낸다", () => {
  const main = readFileSync(path.join(root, "web/v2/main.ts"), "utf8");
  assert.match(main, /const sessions = listed\.filter\(\(s\) => !isHelperSessRow\(s\.raw\)\);/, "★ 셸이 도우미 세션을 목록에 세운다");
  assert.match(main, /const hidden = listed\.filter\(\(s\) => isHelperSessRow\(s\.raw\)\);\s*setHelperSessions\(hidden\.flatMap\(\(s\) => \[s\.id, s\.logId .*s\.altIds/, "도우미를 숨은 목록 · id 자리에 안 둔다");
  assert.match(main, /data = \{ projects, sessions, hidden,/, "숨은 목록을 셸 데이터에 안 싣는다");
  assert.match(main, /const findSess = \(id: string\): Sess \| undefined => findSessIn\(data\.sessions, id\) \?\? findSessIn\(data\.hidden \?\? \[\], id\);/, "★ 세션 찾기가 숨은 목록을 안 본다(가져오기 창의 세션 화면이 «찾을 수 없어요»)");
  const views = readFileSync(path.join(root, "web/v2/views.ts"), "utf8");
  assert.match(views, /const s = findSessIn\(data\.sessions, id\) \?\? findSessIn\(data\.hidden \?\? \[\], id\);/, "★ 세션 화면이 숨은 목록을 안 본다");
  const host = readFileSync(path.join(root, "web/v2/browser-host.ts"), "utf8");
  assert.match(host, /if \(S && S !== SESSIONLESS\) location\.hash = sessionRoute\(S\);/, "넘기기 알림이 도우미를 세션 화면으로 보낸다");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
