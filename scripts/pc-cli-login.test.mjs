#!/usr/bin/env node
// #6535 앱 로그인 → 이 PC 의 라이블리 도구(CLI) 로그인 — 앱이 주는 상태가 화면에서 무엇이 되나(데스크톱 판정 → 웹 판정을 잇는다).
//
//  재현(상민 2026-12-17 윈도우 PC): 로그아웃 뒤 새 계정으로 다른 워크스페이스에 들어왔다. ~/.lively 에는 gateway-url(옛 워크스페이스)만 남았고
//   token · node-agent.env · workspace-links 가 없다. 키트는 옛 판(workspace-links 를 모른다). 화면은 «라이블리 도구를 업데이트해 주세요»
//   [업데이트] 를 권했고, 그 업데이트가 «로그인이 필요합니다 — 먼저 `lively login` 을 실행하세요.» 로 막혔다.
//
//  이 파일은 데스크톱의 판정(desktop/main/cli-login.mjs pcLinkLive · computer-bridge.mjs computerStateOf · computerLinkView)으로 앱 상태를
//   그대로 만들고, 웹의 판정(web/lib/computer-rules.ts readComputerState · computerHead, web/lib/pc-link-prompt-rules.ts linkPromptAction)에
//   넣어 «화면이 무엇을 권하나» 를 단언한다. 문구가 아니라 권하는 동작(action)과 안내를 띄우나로 본다.
//
// ── 엣지 표 ────────────────────────────────────────────────────────────────
//  S. 앱 상태 → 화면 머리말 · 연결 안내(#6501)
//   S1 ★ 재현 상태(연결 없음 · 옛 주소 한 줄 · 옛 도구)      → 머리말은 «이 PC 설정»(setup) · 업데이트를 권하지 않는다 · 연결 안내를 띄우지 않는다
//   S2 같은 상태에서 «나중에» 를 눌러 둠                     → 그래도 setup(미뤄 둠) · 업데이트 아님
//   S3 연결 없음 · 같은 워크스페이스 주소(같은 계정으로 다시 로그인) → setup
//   S4 연결 있음(노드) · 다른 워크스페이스 · 옛 도구            → 종전 그대로 kit-update · 안내도 kit-update
//   S5 연결 있음(CLI 로그인) · 다른 워크스페이스 · 새 도구      → link · 안내도 link
//   S6 연결 있음 · 같은 워크스페이스                           → 연결 안내 없음
//  W. 옛 앱(0.1.458 까지)이 그대로 넘긴 CLI 글 — 웹이 바꾼다(appFacingText · actionResult)
//   W1 `lively login` 없는 글 → 그대로                        W2 안내 한 줄 → 옛 앱 안내(터미널 명령 없음)
//   W3 안내 줄이 여럿이면 한 번만 · 다른 줄은 그대로          W4 점검의 고치는 법 줄 → 들여쓰기 그대로 · 앱 업데이트
//   W5 ★ actionResult — error · text 칸 모두 바뀐다 · ok · cancelled 는 그대로 · 재현 문구
//   W6 새 앱이 이미 바꿔 보낸 글(desktop CLI_LOGIN_TEXT)은 다시 바꾸지 않는다
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HERE = path.resolve(import.meta.dirname, "..");
const ROOT = process.env.SRC_ROOT || HERE;
const out = mkdtempSync(path.join(tmpdir(), "pc-cli-login-"));
execFileSync(path.join(HERE, "node_modules/typescript/bin/tsc"),
  [path.join(ROOT, "web/lib/pc-link-prompt-rules.ts"), path.join(ROOT, "web/lib/computer-rules.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "inherit" });
const { linkPromptAction } = await import(pathToFileURL(path.join(out, "pc-link-prompt-rules.js")).href);
const web = await import(pathToFileURL(path.join(out, "computer-rules.js")).href);
const { pcLinkLive, CLI_LOGIN_TEXT } = await import(pathToFileURL(path.join(ROOT, "desktop/main/cli-login.mjs")).href);
const { computerStateOf, computerLinkView } = await import(pathToFileURL(path.join(ROOT, "desktop/main/computer-bridge.mjs")).href);

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 6).join("\n     ")}`); }
};

const HERE_WS = "https://ws-new.example.test";   // 지금 화면의 워크스페이스(새 계정 · 시험값)
const OLD_WS = "https://ws-old.example.test";    // gateway-url 에 남은 옛 워크스페이스
const TERMINAL = /lively\s+login/i;

/**
 * 데스크톱 main 의 computerState 와 같은 순서로 앱 상태를 만든다 — 사실(files) → 살아 있는 연결 → 칸 → 상태.
 *  files: token · tokenRejected · nodeAgent · linksIndex(그 PC 의 ~/.lively) · gatewayUrl(gateway-url 파일) · caps(`lively status` 의 caps)
 */
function appState({ files, gatewayUrl, caps = [], skipped = false }) {
  const st = {
    cliFound: true, cliOutdated: false, cliBroken: null, loggedIn: files.token === true, kitInstalled: true, tokenRejected: files.tokenRejected === true,
    gatewayUrl, nodeRegistered: files.nodeAgent === true, setupSkipped: skipped, appVersion: "0.1.459", kitVersion: "c61138eed188",
    harnessWired: {}, nodeRunning: files.nodeAgent === true ? true : null, nodeConnected: null, appAutoLaunch: true,
  };
  const present = String(gatewayUrl || "").replace(/\/+$/, "");
  const linked = !!present && present === HERE_WS;
  const { gatewayUrl: url, ...link } = computerLinkView({ live: pcLinkLive(files), linked, present, gatewayUrl, links: null, account: true, caps });
  return { ...computerStateOf({ state: { ...st, gatewayUrl: url }, detected: ["claude"], busy: null, account: "user@example.test" }), ...link };
}
const NOTHING = { token: false, tokenRejected: false, nodeAgent: false, linksIndex: false };
const screen = (raw) => { const s = web.readComputerState(raw); assert.ok(s, "앱 상태를 화면이 못 읽었다"); return { head: web.computerHead(s, HERE_WS), prompt: linkPromptAction(s) }; };

// ── S. 앱 상태 → 화면 ─────────────────────────────────────────────────────
t("S1 ★ 재현 상태 — 업데이트가 아니라 «이 PC 설정» 을 권하고, 연결 안내(업데이트하고 연결)를 띄우지 않는다", () => {
  const { head, prompt } = screen(appState({ files: NOTHING, gatewayUrl: OLD_WS }));
  assert.notEqual(head.action, "kit-update", `업데이트를 권한다 — 그 업데이트가 «lively login» 으로 막혔다 (${head.title})`);
  assert.equal(head.action, "setup");
  assert.equal(head.tone, "todo");
  assert.equal(prompt, null, "연결 안내를 띄운다(옛 도구면 [업데이트하고 연결] → 막힘)");
});
t("S2 «나중에» 를 눌러 둔 PC 도 setup(미뤄 둠)", () => {
  const { head } = screen(appState({ files: NOTHING, gatewayUrl: OLD_WS, skipped: true }));
  assert.equal(head.action, "setup");
});
t("S3 같은 계정으로 다시 로그인(옛 주소 = 지금 워크스페이스) → setup", () => {
  const { head, prompt } = screen(appState({ files: NOTHING, gatewayUrl: HERE_WS }));
  assert.equal(head.action, "setup"); assert.equal(prompt, null);
});
t("S4 노드가 다른 워크스페이스에 살아 있고 옛 도구 → 종전 그대로 업데이트를 권한다", () => {
  const { head, prompt } = screen(appState({ files: { ...NOTHING, nodeAgent: true }, gatewayUrl: OLD_WS }));
  assert.equal(head.action, "kit-update"); assert.equal(prompt, "kit-update");
});
t("S5 CLI 가 다른 워크스페이스에 로그인돼 있고 새 도구 → 여기에도 연결", () => {
  const { head, prompt } = screen(appState({ files: { ...NOTHING, token: true }, gatewayUrl: OLD_WS, caps: ["workspace-links"] }));
  assert.equal(head.action, "link"); assert.equal(prompt, "link");
});
t("S6 연결 있음 · 같은 워크스페이스 → 연결 안내 없음", () => {
  const { prompt } = screen(appState({ files: { ...NOTHING, token: true, nodeAgent: true }, gatewayUrl: HERE_WS }));
  assert.equal(prompt, null);
});

// ── W. 옛 앱이 넘긴 CLI 글 ─────────────────────────────────────────────────
const SEEN = "로그인이 필요합니다 — 먼저 `lively login` 을 실행하세요.";   // 스크린샷의 그 글
t("W1 `lively login` 없는 글은 그대로", () => {
  for (const s of ["", "키트를 업데이트했습니다.", "✓ CLI\n! PATH — d\n    → lively node --daemon"]) assert.equal(web.appFacingText(s), s);
});
t("W2 안내 한 줄 → 옛 앱 안내(터미널 명령 없음)", () => {
  assert.equal(web.appFacingText(SEEN), web.OLD_APP_LOGIN_TEXT);
  assert.ok(!TERMINAL.test(web.OLD_APP_LOGIN_TEXT));
});
t("W3 안내 줄이 여럿이면 한 번만 · 다른 줄은 그대로", () => {
  const s = `첫 줄\n${SEEN}\n토큰이 유효하지 않습니다 — \`lively login\` 으로 다시 등록하세요.\n끝 줄`;
  assert.equal(web.appFacingText(s), `첫 줄\n${web.OLD_APP_LOGIN_TEXT}\n끝 줄`);
});
t("W4 점검의 고치는 법 줄 → 들여쓰기 그대로", () => {
  const r = web.appFacingText("✗ 토큰 — 없음\n    → lively login");
  assert.ok(r.startsWith("✗ 토큰 — 없음\n    → "), r);
  assert.ok(!TERMINAL.test(r), r);
});
t("W5 ★ actionResult — error · text 칸 모두 바뀌고 ok · cancelled 는 그대로", () => {
  assert.deepEqual(web.actionResult({ ok: false, text: SEEN }), { ok: false, cancelled: false, text: web.OLD_APP_LOGIN_TEXT });
  assert.deepEqual(web.actionResult({ ok: false, error: SEEN }), { ok: false, cancelled: false, text: web.OLD_APP_LOGIN_TEXT });
  assert.deepEqual(web.actionResult({ ok: false, cancelled: true, text: SEEN }), { ok: false, cancelled: true, text: web.OLD_APP_LOGIN_TEXT });
  assert.deepEqual(web.actionResult({ ok: true, text: "키트를 업데이트했습니다." }), { ok: true, cancelled: false, text: "키트를 업데이트했습니다." });
});
t("W6 새 앱이 이미 앱의 말로 바꿔 보낸 글은 다시 바꾸지 않는다", () => {
  for (const v of Object.values(CLI_LOGIN_TEXT)) assert.equal(web.appFacingText(v), v);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
