// scripts/headless-chrome.mjs 의 DevToolsActivePort 읽기(parseDevtoolsActivePort · waitDevtoolsPort) — 2026-12-14.
//
// 무엇이 문제였나: CDP 로 크롬을 모는 런타임 시험(md-mermaid · app-ui-focus · frame-scroll-keep)이 프로필의 DevToolsActivePort 가
//  «있다» 만 보고 한 번 읽어 첫 줄을 포트로 썼다. 크롬은 이 파일을 만든 뒤에 쓴다 — 빈 순간에 읽으면 포트가 "" 가 되어 그 뒤
//  /json 이 내내 실패하고 «크롬 페이지 대상이 15초 안에 안 섰다» 로 끝났다(CI 머지 큐 run 48822372837 · 맥 -P 8 로 48회 중 1회).
//  실측: 8개를 함께 40번 띄워 촘촘히 읽자 3번 빈 파일을 먼저 봤다. 진짜 크롬으로는 드물어 회귀를 못 잡는다 — 그래서 파일을
//  빈 채로 먼저 만들고 나중에 채우는 «크롬 흉내» 로 그 순간을 매번 만든다.
//
// 표(행 = 시나리오):
//  D1 다 쓴 판(«포트\n/devtools/browser/<id>») → 포트
//  D2 빈 파일 → null                                   ← 이번 결함(종전 코드는 "" 를 포트로 썼다)
//  D3 포트 줄만 · 경로 줄이 아직 없다 → null(다 쓴 판이 아니다)
//  D4 모양이 다르다(숫자 아님 · 0 · 65535 초과) → null
//  D5 줄 끝이 CRLF 여도 → 포트
//  W1 파일이 빈 채로 먼저 있다가 나중에 채워지면 → 채운 포트(빈 순간에 끝내지 않는다)
//  W2 끝내 안 채워지면 → 상한 뒤 null(던지지 않는다 — 판정·문구는 시험이 한다)
//  W3 파일이 아예 안 생기면 → 상한 뒤 null
//
// fail-first(2026-12-14): parseDevtoolsActivePort 를 종전 읽기(`String(text).split("\n")[0]`)로 바꾸면 D2 · D3 · D4 · W1 이 빨갛다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseDevtoolsActivePort, waitDevtoolsPort } from "./headless-chrome.mjs";

let pass = 0;
const ok = (cond, name, detail) => { assert.ok(cond, `${name} — ${JSON.stringify(detail)}`); pass++; console.log(`ok  ${name}`); };

const P = parseDevtoolsActivePort;
ok(P("45678\n/devtools/browser/0b6f6c1e-8d2a-4f5e-9a51-1c2d3e4f5a6b") === 45678, "D1 다 쓴 판 → 포트", P("45678\n/devtools/browser/0b6f6c1e"));
ok(P("") === null && P(undefined) === null && P(null) === null, "D2 빈 파일 → null(종전 코드는 \"\" 를 포트로 썼다)", [P(""), P(undefined), P(null)]);
ok(P("45678") === null && P("45678\n") === null && P("45678\n/devtools/") === null && P("45678\n/devtools/browser/") === null,
  "D3 포트 줄만 · 경로가 덜 쓰였다 → null", [P("45678"), P("45678\n"), P("45678\n/devtools/"), P("45678\n/devtools/browser/")]);
ok(P("abc\n/devtools/browser/x") === null && P("0\n/devtools/browser/x") === null && P("70000\n/devtools/browser/x") === null && P(" 45678\n/devtools/browser/x") === null,
  "D4 모양이 다르다(숫자 아님 · 0 · 65535 초과 · 앞 공백) → null", [P("abc\n/devtools/browser/x"), P("0\n/devtools/browser/x"), P("70000\n/devtools/browser/x")]);
ok(P("45678\r\n/devtools/browser/x") === 45678 && P("1\n/devtools/browser/x") === 1 && P("65535\n/devtools/browser/x") === 65535,
  "D5 CRLF · 경계(1 · 65535) → 포트", [P("45678\r\n/devtools/browser/x"), P("1\n/devtools/browser/x"), P("65535\n/devtools/browser/x")]);

const dir = mkdtempSync(path.join(tmpdir(), "devtools-port-"));
try {
  //  W1 — 크롬 흉내: 빈 파일을 먼저 만들고 250ms 뒤에 채운다.
  const w1 = path.join(dir, "w1");
  mkdirSync(w1);
  writeFileSync(path.join(w1, "DevToolsActivePort"), "");
  const fill = setTimeout(() => writeFileSync(path.join(w1, "DevToolsActivePort"), "51234\n/devtools/browser/abc"), 250);
  const t0 = Date.now();
  const got = await waitDevtoolsPort(w1, { timeoutMs: 5000, stepMs: 20 });
  clearTimeout(fill);
  ok(got === 51234 && Date.now() - t0 >= 200, "W1 빈 채로 먼저 있다가 채워지면 → 채운 포트(빈 순간에 끝내지 않는다)", { got, ms: Date.now() - t0 });

  //  W2 — 끝내 빈 채로 남는다.
  const w2 = path.join(dir, "w2");
  mkdirSync(w2);
  writeFileSync(path.join(w2, "DevToolsActivePort"), "");
  const t2 = Date.now();
  const got2 = await waitDevtoolsPort(w2, { timeoutMs: 300, stepMs: 20 });
  ok(got2 === null && Date.now() - t2 >= 280, "W2 끝내 안 채워지면 → 상한 뒤 null(던지지 않는다)", { got2, ms: Date.now() - t2 });

  //  W3 — 파일이 아예 없다.
  const t3 = Date.now();
  const got3 = await waitDevtoolsPort(path.join(dir, "none"), { timeoutMs: 300, stepMs: 20 });
  ok(got3 === null && Date.now() - t3 >= 280, "W3 파일이 안 생기면 → 상한 뒤 null", { got3, ms: Date.now() - t3 });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\nDevToolsActivePort 읽기: ${pass} passed`);
