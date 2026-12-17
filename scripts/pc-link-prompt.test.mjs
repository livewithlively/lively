#!/usr/bin/env node
// #6501 — 데스크톱 앱으로 워크스페이스에 들어왔는데 이 PC 가 여기에 연결돼 있지 않으면 한 번 묻는다
//  (web/lib/pc-link-prompt-rules.ts 판정 · web/v2/pc-link-prompt.ts 창과 동작).
//  계기: 상민 2026-12-17 — 앱에서 로그아웃 뒤 새 계정으로 다시 로그인했더니 이 PC 가 새 워크스페이스에 붙지 않았고,
//   가져오기의 연결 도우미가 «내 PC» 를 못 찾아 중앙 컴퓨터에서 열렸다. 연결하는 길(설정 «내 컴퓨터»)은 있었지만 거기까지 가야 보였다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  R. 무엇을 권할까(linkPromptAction)
//   R1 상태 없음(null · undefined)                         → 묻지 않는다
//   R2 앱이 «여기에 연결할 수 있다(available)» · 도구 최신(canLink) → link
//   R3 available · 도구가 추가 연결을 모름(canLink 거짓 · 빠짐) → kit-update
//   R4 이미 연결됨(connected)                               → 묻지 않는다
//   R5 앱이 모름(workspaceLink 없음 — 구 앱 · 회사 서버 토큰 로그인 · 처음 설정 전) → 묻지 않는다
//   R6 available 이어도 앱이 도는 작업이 있다(busy)          → 묻지 않는다
//   R7 available 이어도 도구가 없거나 망가졌다               → 묻지 않는다(설정의 일)
//   R8 앱이 준 날 값(readComputerState 를 거친 것)으로도 같다 — 모르는 workspaceLink 값은 «모름» · "true" 문자열은 거짓
//  S. 미뤄 둠(linkPromptSnoozed) — 7일
//   S1 기록 없음 · 숫자 아님 · NaN · 무한 · 객체              → 미루지 않았다
//   S2 하루 전 · 7일에서 1ms 모자람 · 방금                   → 미뤘다
//   S3 ★경계 — 정확히 7일 전 · 그보다 전                     → 미루지 않았다(다시 묻는다)
//   S4 앞날의 값(시계가 뒤로 갔다)                          → 미루지 않았다(영영 안 묻게 굳지 않는다)
//  P. 띄울 주소(linkPromptRouteOk)
//   P1 홈 · 세션 · ★처음 설정(#/welcome) · ★가져오기(#/connect) → 띄운다
//   P2 승인(activate · app-grant) · 앱 열기 · 크게 보기 · 안내 카드 → 띄우지 않는다(뒤에 붙은 경로 · 질의도)
//   P3 이름 앞부분만 같은 주소(#/fullscreen 등)는 지나가는 자리가 아니다
//  C. 문구(linkPromptCopy) — 문구 자체는 단언하지 않는다. 꼴만 본다
//   C1 제목은 묻는 말(?로 끝남) · 묻는 말에 답하는 단추 둘이 다르다
//   C2 이름이 있으면 본문에 «이름» · 이름이 비었으면 이름 자리를 비우지 않는다(«» 가 없다)
//   C3 kit-update 의 확인 단추는 link 와 다르다(업데이트가 먼저라는 것을 단추가 말한다)
//  D. 창과 동작(런타임 — 헤드리스 크롬 · 가짜 다리). 부른 동작 · 저장소 · 알림 수로 단언한다
//   D1 다리 없음(브라우저) · 다리에 연결 동작 없음(구 앱)  → 상태도 안 읽고 끝 · 창 없음
//   D2 연결됨                                              → 상태 1회 · 창 없음
//   D3 available → 창 · [나중에] → 연결 0회 · 미룬 때 기록
//   D4 미뤄 둔 동안 다시 부름                              → 상태도 안 읽음
//   D5 [연결] → 연결 동작('add') 정확히 1회 · 미룬 때 지움 · 성공 알림 · 오류 알림 0
//   D6 [연결] 뒤 앱 확인 창에서 취소                        → 미룬 때 기록 · 오류 알림 0
//   D7 [연결] 뒤 실패                                      → 앱이 준 사유가 오류 알림으로 · [내 컴퓨터] 단추 → 여는 함수 1회 · 미루지 않음
//   D7b 실패 · 여는 함수를 안 줬다(새 값 부재)              → 오류 알림 1 · 단추 없음 · 멈추지 않음
//   D8 kit-update → 확인 → 업데이트 1회 → 상태 다시 읽음 → 연결 1회(순서)
//   D9 업데이트 뒤에도 앱이 추가 연결을 모른다             → 연결 0회 · 미룬다(다음에 같은 업데이트를 또 권하지 않게)
//   D9b 업데이트만으로 이미 연결됨                          → 연결 0회 · 연결됨으로 끝
//   D10 다른 창(공유 안내 덮개)이 떠 있으면 기다렸다가 닫히면 띄운다 · 기다리는 동안 상태도 안 읽는다
//   D10b ★ 숨은 창 요소(곁칸 [웹] 의 페이지 대화상자 카드 — hidden 안의 aria-modal)는 «떠 있는 창» 이 아니다 → 바로 띄운다
//        보이는 aria-modal 은 떠 있는 창이다 → 기다린다
//   D11 지나가는 주소(#/activate)에서는 기다렸다가 처음 설정(#/welcome)으로 오면 띄운다
//   D12 한 번만 돈다 — 두 번째 부름은 상태도 안 읽는다(again 없이)
//   D13 기다림 상한을 넘기면 포기 — 창 없음 · 상태 0
//   D14 저장소가 예외를 던진다(프라이빗 모드)               → 그래도 묻는다 · [나중에] 뒤에도 멈추지 않는다
//   D15 앱 상태를 못 읽는다(다리가 거절)                    → 창 없음
//   D16 연결 동작이 예외를 던진다                           → 실패로 알린다(오류 알림 1)
//   D17 ★ 처음 읽을 때 앱이 다른 작업 중(busy)               → 그동안 묻지 않고, 앱이 작업을 끝냈다고 밀어 주면(onChange) 그 상태로 묻는다
//   D17b 작업이 상한까지 안 끝난다                          → 포기 · 창 없음 · 구독을 끊는다
//  K. 앱 · 도구와의 약속(소스 계약)
//   K1 앱은 이 PC 에 살아 있는 연결(CLI 로그인 · 노드 · 여러 곳 목록)이 있을 때만 workspaceLink 를 싣는다(#6535 — computerLinkView).
//      ★ 로그아웃이 남긴 gateway-url 한 줄은 연결이 아니다 — 그 PC 에는 이 안내가 뜨지 않고, 처음 설정(auto-tool)이 지금 워크스페이스에 잇는다.
//      종전(#6501)엔 그 한 줄로 이 안내를 띄웠는데, 옛 도구면 [업데이트하고 연결] 이 옛 워크스페이스의 CLI 로그인을 요구해
//      «먼저 `lively login` 을 실행하세요» 로 막혔다(윈도우 실측 2026-12-17).
//   K2 `lively logout`(앱의 로그아웃이 부른다)은 토큰과 노드 접속정보를 지운다 — 그래서 로그아웃 뒤의 PC 는 «연결 없음» 이다
//  크롬이 없는 면에서는 런타임 행(D)을 건너뛴다 — 순수 행은 늘 돈다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const HERE = path.resolve(import.meta.dirname, "..");
const ROOT = process.env.SRC_ROOT || HERE;
const out = mkdtempSync(path.join(tmpdir(), "pc-link-prompt-"));
execFileSync(path.join(HERE, "node_modules/typescript/bin/tsc"),
  [path.join(ROOT, "web/lib/pc-link-prompt-rules.ts"), path.join(ROOT, "web/lib/computer-rules.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "inherit" });
const { linkPromptAction, linkPromptSnoozed, linkPromptRouteOk, linkPromptCopy, LINK_PROMPT_SNOOZE_MS } = await import(path.join(out, "pc-link-prompt-rules.js"));
const { readComputerState } = await import(path.join(out, "computer-rules.js"));

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

const base = (o = {}) => ({
  appVersion: "0.1.457", kitVersion: "0.1.457", cli: { found: true, outdated: false, broken: false }, setup: { done: true, skipped: false },
  tools: [{ id: "claude", label: "Claude Code", detected: true, installed: true }], node: { running: false, connected: null, id: null },
  autolaunch: true, gatewayUrl: "https://a.example.test", account: "me@example.test", busy: null, ...o,
});

t("R1 상태가 없으면 묻지 않는다", () => {
  assert.equal(linkPromptAction(null), null);
  assert.equal(linkPromptAction(undefined), null);
});
t("R2 ★ 여기에 연결할 수 있고 도구가 추가 연결을 알면 바로 연결을 권한다", () => {
  assert.equal(linkPromptAction(base({ workspaceLink: "available", canLink: true })), "link");
});
t("R3 ★ 여기에 연결할 수 있는데 도구가 추가 연결을 모르면 업데이트 뒤 연결을 권한다", () => {
  assert.equal(linkPromptAction(base({ workspaceLink: "available", canLink: false })), "kit-update");
  assert.equal(linkPromptAction(base({ workspaceLink: "available" })), "kit-update", "canLink 가 빠지면(모름) 업데이트 쪽이다 — 연결을 부르면 앱이 거절한다");
});
t("R4 ★ 이미 연결됐으면 묻지 않는다", () => {
  assert.equal(linkPromptAction(base({ workspaceLink: "connected", canLink: true })), null);
});
t("R5 ★ 앱이 연결 여부를 모르면(구 앱 · 토큰 로그인 · 처음 설정 전) 묻지 않는다", () => {
  assert.equal(linkPromptAction(base()), null);
  assert.equal(linkPromptAction(base({ setup: { done: false, skipped: false } })), null, "처음 설정 전 PC 는 처음 설정이 잇는다(#6004) — 겹쳐 묻지 않는다");
});
t("R6 도는 작업이 있으면 묻지 않는다", () => {
  assert.equal(linkPromptAction(base({ workspaceLink: "available", canLink: true, busy: "setup" })), null);
});
t("R7 도구가 없거나 망가졌으면 묻지 않는다(설정의 일)", () => {
  assert.equal(linkPromptAction(base({ workspaceLink: "available", canLink: true, cli: { found: false, outdated: false, broken: false } })), null);
  assert.equal(linkPromptAction(base({ workspaceLink: "available", canLink: true, cli: { found: true, outdated: false, broken: true } })), null);
});
t("R8 앱이 준 날 값으로도 같다 — 모르는 workspaceLink 값은 «모름» · \"true\" 문자열은 거짓", () => {
  assert.equal(linkPromptAction(readComputerState(base({ workspaceLink: "available", canLink: true }))), "link");
  assert.equal(linkPromptAction(readComputerState(base({ workspaceLink: "available", canLink: "true" }))), "kit-update");
  assert.equal(linkPromptAction(readComputerState(base({ workspaceLink: "maybe", canLink: true }))), null);
  assert.equal(linkPromptAction(readComputerState({ nope: 1 })), null);
});

const NOW = Date.UTC(2026, 11, 17, 9, 0, 0);
const DAY = 86_400_000;
t("S1 미룬 기록이 없거나 숫자가 아니면 미루지 않았다", () => {
  for (const v of [null, undefined, "123", NaN, Infinity, -Infinity, {}]) assert.equal(linkPromptSnoozed(v, NOW), false, String(v));
});
t("S2 ★ 7일 안에는 다시 묻지 않는다", () => {
  assert.equal(LINK_PROMPT_SNOOZE_MS, 7 * DAY);
  assert.equal(linkPromptSnoozed(NOW - DAY, NOW), true);
  assert.equal(linkPromptSnoozed(NOW - 7 * DAY + 1, NOW), true);
  assert.equal(linkPromptSnoozed(NOW, NOW), true);
});
t("S3 ★ 경계 — 정확히 7일이 지나면 다시 묻는다", () => {
  assert.equal(linkPromptSnoozed(NOW - 7 * DAY, NOW), false);
  assert.equal(linkPromptSnoozed(NOW - 30 * DAY, NOW), false);
});
t("S4 앞날의 값이면 미루지 않았다(영영 안 묻게 굳지 않는다)", () => {
  assert.equal(linkPromptSnoozed(NOW + DAY, NOW), false);
});

t("P1 ★ 홈 · 세션 · 처음 설정 · 가져오기에서는 띄운다", () => {
  for (const h of ["", "#/", "#/s/box-a-1", "#/welcome", "#/welcome?resume=1", "#/connect", "#/connect/clickup", "#/projects"]) assert.equal(linkPromptRouteOk(h), true, h);
});
t("P2 지나가는 자리에서는 띄우지 않는다", () => {
  for (const h of ["#/activate", "#/activate?code=1", "#/app-grant/x", "#/app-open", "#/full", "#/full/s/x", "#/share-guide"]) assert.equal(linkPromptRouteOk(h), false, h);
});
t("P3 이름 앞부분만 같은 주소는 지나가는 자리가 아니다", () => {
  for (const h of ["#/fullscreen", "#/activated", "#/app-opener"]) assert.equal(linkPromptRouteOk(h), true, h);
});

t("C1 제목은 묻는 말 · 답하는 단추 둘이 다르다", () => {
  for (const a of ["link", "kit-update"]) {
    const c = linkPromptCopy(a, "팀");
    assert.match(c.title, /\?$/);
    assert.ok(c.confirmText && c.cancelText && c.confirmText !== c.cancelText);
  }
});
t("C2 이름이 있으면 본문에 «이름» · 이름이 비었으면 이름 자리를 비우지 않는다", () => {
  assert.ok(linkPromptCopy("link", "내 워크스페이스").message.includes("«내 워크스페이스»"));
  assert.ok(!linkPromptCopy("link", "  ").message.includes("«"));
  assert.ok(!linkPromptCopy("kit-update", "").message.includes("«"));
});
t("C3 업데이트가 먼저인 경우 확인 단추가 다르다", () => {
  assert.notEqual(linkPromptCopy("kit-update", "팀").confirmText, linkPromptCopy("link", "팀").confirmText);
});

import { readFileSync } from "node:fs";
const src = (f) => readFileSync(path.join(ROOT, f), "utf8");
/** 함수 본문 — `async function NAME(` 부터 줄머리 `}` 까지(이 저장소의 최상위 함수 꼴). */
const bodyOf = (text, name) => { const i = text.indexOf(`async function ${name}(`); if (i < 0) return null; const j = text.indexOf("\n}\n", i); return j < 0 ? null : text.slice(i, j); };
t("K1 ★ 앱은 살아 있는 연결이 있을 때만 «여기에 연결할 수 있다» 를 싣는다 — 로그아웃이 남긴 주소 한 줄로는 싣지 않는다(#6535)", () => {
  const main = src("desktop/main/main.mjs");
  const cs = main.slice(main.indexOf("const computerState = () => {"), main.indexOf("let computerSent ="));
  assert.match(cs, /computerLinkView\(\{ live: pcLive\(\),/, "앱이 workspaceLink 를 싣는 조건이 바뀌었다 — 이 안내가 뜨는 때를 다시 재라");
  const view = src("desktop/main/computer-bridge.mjs");
  assert.match(view, /if \(live === true && \(url \|\| links\)\) out\.workspaceLink = linked \? "connected" : "available";/, "연결이 없는 PC 에도 workspaceLink 를 싣는다");
});
t("K2 ★ 로그아웃은 토큰과 노드 접속정보를 지운다 — 그래서 로그아웃 뒤의 PC 는 이 안내 대신 처음 설정이 잇는다", () => {
  const logout = bodyOf(src("kit/cli/lively.mjs"), "cmdLogout");
  assert.ok(logout, "cmdLogout 을 못 찾았다");
  assert.match(logout, /const p = join\(LIVELY, "token"\);[\s\S]*rmSync\(p, \{ force: true \}\);/, "로그아웃이 토큰을 지우지 않는다 — 로그아웃 뒤에도 «연결됨» 으로 읽혀 처음 설정이 돌지 않는다");
  const unbind = bodyOf(src("kit/cli/cmd-node.mjs"), "nodeUnbind");
  assert.ok(unbind, "nodeUnbind 를 못 찾았다");
  const removed = [...unbind.matchAll(/rmSync\(([^,)]+)/g)].map((m) => m[1].trim());
  assert.deepEqual(removed, ["NODE_ENV_FILE"], `노드 해제가 지우는 것이 바뀌었다: ${removed.join(", ")}`);
});

// ── 런타임 ──
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 런타임 행(D)을 건너뜁니다(CHROME_BIN 으로 지정)"); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }
const CSS = ["01-base.css", "03-components.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: { contents: "export { maybePromptPcLink } from './web/v2/pc-link-prompt.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "PL", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const PL = (new Function(document.getElementById("src").textContent + "\n;return PL;"))();
  const KEY = "lively.pcLinkPrompt.snoozedAt";
  const base = (o) => Object.assign({
    appVersion: "0.1.457", kitVersion: "0.1.457", cli: { found: true, outdated: false, broken: false }, setup: { done: true, skipped: false },
    tools: [{ id: "claude", label: "Claude Code", detected: true, installed: true }], node: { running: false, connected: null, id: null },
    autolaunch: true, gatewayUrl: "https://other.example.test", account: "me@example.test", busy: null,
  }, o || {});
  //  가짜 다리 — 부른 것을 적고, 답은 행마다 갈아 끼운다. 답의 꼴은 계약 그대로(desktop/main/ipc-contract.mjs IPC_WEB):
  //   state 는 상태, workspace 는 { ok, error?, cancelled? }, kitUpdate 는 { ok, text, cancelled? }.
  //   answer[name] 가 함수면 그 함수가 답한다(던지기 · 거절을 흉내 낸다).
  const calls = []; let states = []; let answer = {};
  const reply = (name, arg) => {
    calls.push(arg === undefined ? [name] : [name, arg]);
    const a = answer[name];
    return typeof a === "function" ? a() : Promise.resolve(a || { ok: true });
  };
  const bridge = {
    state: () => { calls.push(["state"]); if (typeof answer.state === "function") return answer.state(); return Promise.resolve(states.length > 1 ? states.shift() : states[0]); },
    workspace: (a) => reply("workspace", a), kitUpdate: () => reply("kitUpdate"),
    nodeStart: () => reply("nodeStart"), nodeStop: () => reply("nodeStop"), setAutolaunch: () => reply("setAutolaunch"),
    setupApply: () => reply("setupApply"), setupSkip: () => reply("setupSkip"), doctor: () => reply("doctor"),
    checkUpdate: () => reply("checkUpdate"), logTail: () => reply("logTail"),
    onChange: (cb) => { subs.add(cb); return () => { subs.delete(cb); offs++; }; }, onProgress: () => () => {},
  };
  const subs = new Set(); let offs = 0;
  const push = (st) => { for (const cb of [...subs]) cb(st); };
  const count = (n) => calls.filter((c) => c[0] === n).length;
  const dialog = () => document.querySelector(".ov-confirm-back");
  const waitDialog = async (ms = 3000) => { for (let i = 0; i < ms / 20; i++) { if (dialog()) return dialog(); await sleep(20); } return null; };
  const press = (which) => { const d = dialog(); const b = d && d.querySelector(which === "ok" ? ".ov-confirm-acts .btn-primary" : ".ov-confirm-acts .btn-ghost"); if (b) b.click(); return !!b; };
  //  알림은 개수 차이가 아니라 «이번에 새로 생긴 알림 요소» 로 센다 — 앞 행의 알림이 사라지는 중이면 개수 차이가 어긋난다.
  const toastEls = () => Array.from(document.querySelectorAll("#toasts > .toast"));
  const since = (before) => toastEls().filter((e) => !before.includes(e));
  const errsSince = (before) => since(before).filter((e) => e.classList.contains("coral"));
  const oksSince = (before) => since(before).filter((e) => !e.classList.contains("coral"));
  const fresh = () => { calls.length = 0; answer = {}; localStorage.removeItem(KEY); };
  //  창이 뜨면 안 되는 행은 상한을 두고 기다린다 — 잘못 뜬 창은 닫고 «떴다» 로 적는다(누를 사람이 없어 페이지가 멈추면 결과를 통째로 잃는다).
  //  ★ 감시는 그 행의 부름이 끝나는 순간 멈춘다 — 남겨 두면 다음 행에서 뜬 창을 대신 닫아 버린다.
  const settleNoDialog = async (pr, ms = 1500) => {
    let popped = false, settled = false;
    pr.then(() => { settled = true; }, () => { settled = true; });
    for (let i = 0; i < ms / 20 && !settled; i++) {
      if (dialog()) { popped = true; press("cancel"); break; }
      await sleep(20);
    }
    const out = await Promise.race([pr, sleep(ms).then(() => "timeout")]);
    return { out, popped };
  };
  const run = (o) => PL.maybePromptPcLink(Object.assign({ again: true, pollMs: 20, maxWaitMs: 5000, name: () => "내 워크스페이스" }, o || {}));
  location.hash = "#/";

  // D12 — 한 번만 돈다(again 없이 두 번). ★ 맨 앞에서 — 뒤 행들의 again 부름도 막음을 세운다. 첫 부름은 연결됨이라 묻지 않는다.
  window.livelyDesktop = { computer: bridge };
  fresh(); states = [base({ workspaceLink: "connected", canLink: true })];
  R.d12 = { first: await PL.maybePromptPcLink({ pollMs: 20 }), firstState: count("state") };
  R.d12.second = await PL.maybePromptPcLink({ pollMs: 20 }); R.d12.secondState = count("state");

  // D1 — 다리 없음 · 구 앱
  delete window.livelyDesktop;
  R.d1 = { none: await run() };
  window.livelyDesktop = { computer: Object.assign({}, bridge, { workspace: undefined }) };
  fresh(); states = [base({ workspaceLink: "available", canLink: true })];
  R.d1.old = await run(); R.d1.oldState = count("state"); R.d1.dialog = !!dialog();
  window.livelyDesktop = { computer: bridge };

  // D2 — 연결됨
  fresh(); states = [base({ workspaceLink: "connected", canLink: true })];
  R.d2 = { out: await run(), state: count("state"), dialog: !!dialog() };

  // D3 — [나중에]
  fresh(); states = [base({ workspaceLink: "available", canLink: true })];
  let p = run(); const d3 = await waitDialog();
  R.d3 = { shown: !!d3, title: d3 ? d3.querySelector("h3").textContent : "", body: d3 ? d3.textContent : "" };
  press("cancel"); R.d3.out = await p; R.d3.ws = count("workspace"); R.d3.snoozed = Number(localStorage.getItem(KEY)) > 0;

  // D4 — 미뤄 둔 동안
  calls.length = 0;
  { const r4 = await settleNoDialog(run()); R.d4 = { out: r4.out, state: count("state"), popped: r4.popped }; }

  // D5 — [연결] → ok (8일 전에 미뤄 둔 기록이 있어도 지났으니 묻는다)
  fresh(); states = [base({ workspaceLink: "available", canLink: true })]; localStorage.setItem(KEY, String(Date.now() - 8 * 86400000));
  let before = toastEls();
  p = run(); const d5 = await waitDialog(); press("ok"); R.d5 = { shown: !!d5, out: await p, ws: calls.filter((c) => c[0] === "workspace").map((c) => c[1]) };
  await sleep(50); R.d5.snooze = localStorage.getItem(KEY); R.d5.err = errsSince(before).length; R.d5.ok = oksSince(before).length;

  // D6 — 앱 확인 창 취소
  fresh(); states = [base({ workspaceLink: "available", canLink: true })]; answer.workspace = { ok: false, cancelled: true };
  before = toastEls();
  p = run(); await waitDialog(); press("ok"); R.d6 = { out: await p }; await sleep(50);
  R.d6.snoozed = Number(localStorage.getItem(KEY)) > 0; R.d6.err = errsSince(before).length;

  // D7 — 실패 · [내 컴퓨터]
  fresh(); states = [base({ workspaceLink: "available", canLink: true })]; answer.workspace = { ok: false, error: "다른 계정으로 연결한 PC입니다. 기존 계정에서 로그아웃한 뒤 다시 시도해 주세요." };
  let opened = 0; before = toastEls();
  p = run({ openComputer: () => { opened++; } }); await waitDialog(); press("ok"); R.d7 = { out: await p }; await sleep(50);
  let errs = errsSince(before), errEl = errs[0] || null;
  R.d7.err = errs.length; R.d7.text = errEl ? errEl.textContent : ""; R.d7.snooze = localStorage.getItem(KEY);
  const act = errEl && errEl.querySelector(".toast-act"); R.d7.actLabel = act ? act.textContent : ""; if (act) act.click(); R.d7.opened = opened;

  // D7b — 실패 · 여는 함수 없음
  fresh(); states = [base({ workspaceLink: "available", canLink: true })]; answer.workspace = { ok: false, error: "연결하지 못했습니다(시험)." };
  before = toastEls();
  p = run(); await waitDialog(); press("ok"); R.d7b = { out: await p }; await sleep(50);
  errs = errsSince(before); errEl = errs[0] || null;
  R.d7b.err = errs.length; R.d7b.act = !!(errEl && errEl.querySelector(".toast-act"));

  // D8 — 업데이트하고 연결
  fresh(); states = [base({ workspaceLink: "available", canLink: false }), base({ workspaceLink: "available", canLink: true })];
  p = run(); const d8 = await waitDialog(); R.d8 = { okText: d8 ? d8.querySelector(".ov-confirm-acts .btn-primary").textContent : "" };
  press("ok"); R.d8.out = await p; R.d8.order = calls.map((c) => c[0]); R.d8.ws = count("workspace"); R.d8.kit = count("kitUpdate");

  // D9 — 업데이트 뒤에도 추가 연결을 모른다
  fresh(); states = [base({ workspaceLink: "available", canLink: false })];
  p = run(); await waitDialog(); press("ok"); R.d9 = { out: await p, ws: count("workspace"), kit: count("kitUpdate") }; R.d9.snoozed = Number(localStorage.getItem(KEY)) > 0;

  // D9b — 업데이트만으로 이미 연결됨
  fresh(); states = [base({ workspaceLink: "available", canLink: false }), base({ workspaceLink: "connected", canLink: true })];
  p = run(); await waitDialog(); press("ok"); R.d9b = { out: await p, ws: count("workspace"), kit: count("kitUpdate") };

  // D10 — 다른 창이 떠 있다
  fresh(); states = [base({ workspaceLink: "available", canLink: true })];
  const cover = document.createElement("div"); cover.className = "sg-back"; document.body.appendChild(cover);
  p = run(); await sleep(250);
  R.d10 = { shownWhileCovered: !!dialog(), stateWhileCovered: count("state") };
  cover.remove(); const d10 = await waitDialog(); R.d10.shownAfter = !!d10; press("cancel"); R.d10.out = await p;

  // D10b — 숨은 aria-modal(곁칸 [웹] 의 페이지 대화상자 카드와 같은 꼴)은 세지 않는다 · 보이는 것은 센다
  fresh(); states = [base({ workspaceLink: "available", canLink: true })];
  const webDlg = document.createElement("div"); webDlg.className = "pn-web-dlg"; webDlg.hidden = true;
  const webCard = document.createElement("div"); webCard.className = "pn-web-dlg-card"; webCard.setAttribute("role", "alertdialog"); webCard.setAttribute("aria-modal", "true");
  webDlg.appendChild(webCard); document.body.appendChild(webDlg);
  p = run(); const d10b = await waitDialog(1500);
  R.d10b = { shownWithHidden: !!d10b }; press("cancel"); R.d10b.out = await p;
  fresh(); states = [base({ workspaceLink: "available", canLink: true })];
  webDlg.hidden = false;
  p = run(); await sleep(250); R.d10b.shownWithVisible = !!dialog(); R.d10b.stateWithVisible = count("state");
  webDlg.remove(); const d10c = await waitDialog(); R.d10b.shownAfterRemove = !!d10c; press("cancel"); R.d10b.out2 = await p;

  // D11 — 지나가는 주소
  fresh(); states = [base({ workspaceLink: "available", canLink: true })]; location.hash = "#/activate";
  p = run(); await sleep(250);
  R.d11 = { shownOnActivate: !!dialog(), state: count("state") };
  location.hash = "#/welcome"; const d11 = await waitDialog(); R.d11.shownOnWelcome = !!d11; press("cancel"); R.d11.out = await p;
  location.hash = "#/";

  // D13 — 기다림 상한
  fresh(); states = [base({ workspaceLink: "available", canLink: true })];
  const cover2 = document.createElement("div"); cover2.className = "ov-back"; document.body.appendChild(cover2);
  { const r13 = await settleNoDialog(run({ maxWaitMs: 150 })); R.d13 = { out: r13.out, dialog: r13.popped, state: count("state") }; }
  cover2.remove();

  // D14 — 저장소가 예외를 던진다
  fresh(); states = [base({ workspaceLink: "available", canLink: true })];
  const SP = Storage.prototype, keep = { get: SP.getItem, set: SP.setItem, rm: SP.removeItem };
  SP.getItem = () => { throw new Error("denied"); }; SP.setItem = () => { throw new Error("denied"); }; SP.removeItem = () => { throw new Error("denied"); };
  let threw = false;
  try { p = run(); const d14 = await waitDialog(); R.d14 = { shown: !!d14 }; press("cancel"); R.d14.out = await p; }
  catch (e) { threw = true; R.d14 = Object.assign(R.d14 || {}, { error: String(e) }); }
  finally { SP.getItem = keep.get; SP.setItem = keep.set; SP.removeItem = keep.rm; }
  R.d14.threw = threw;

  // D15 — 앱 상태를 못 읽는다
  fresh(); answer.state = () => Promise.reject(new Error("허용되지 않은 출처입니다."));
  R.d15 = { out: await run(), dialog: !!dialog() };

  // D16 — 연결 동작이 던진다
  fresh(); states = [base({ workspaceLink: "available", canLink: true })]; answer.workspace = () => Promise.reject(new Error("다리가 끊겼습니다."));
  before = toastEls();
  p = run(); await waitDialog(); press("ok"); R.d16 = { out: await p }; await sleep(50); R.d16.err = errsSince(before).length;

  // D17 — 처음 읽을 때 앱이 바쁘다 → 끝났다고 밀어 주면 묻는다
  fresh(); states = [base({ workspaceLink: "available", canLink: true, busy: "kit-update" })];
  p = run(); await sleep(250);
  R.d17 = { shownWhileBusy: !!dialog(), subs: subs.size };
  push(base({ workspaceLink: "available", canLink: true, busy: "kit-update" }));   // 아직 바쁘다 — 묻지 않는다
  await sleep(100); R.d17.shownStillBusy = !!dialog();
  push(base({ workspaceLink: "available", canLink: true, busy: null }));
  const d17 = await waitDialog(); R.d17.shownAfter = !!d17; press("cancel"); R.d17.out = await p; R.d17.subsAfter = subs.size; R.d17.states = count("state");

  // D17b — 상한까지 안 끝난다
  fresh(); offs = 0; states = [base({ workspaceLink: "available", canLink: true, busy: "setup" })];
  { const r = await settleNoDialog(run({ maxWaitMs: 300 })); R.d17b = { out: r.out, dialog: r.popped, subs: subs.size, offs }; }

  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre><div id="root"></div>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "pc-link-prompt-", virtualTimeBudget: 30000, timeoutMs: 90000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);

t("D1 ★ 브라우저 · 구 앱이면 상태도 읽지 않고 끝 · 창 없음", () => {
  assert.equal(R.d1.none, "no-bridge");
  assert.equal(R.d1.old, "no-bridge");
  assert.equal(R.d1.oldState, 0);
  assert.equal(R.d1.dialog, false);
});
t("D2 연결됨이면 상태 한 번 · 창 없음", () => {
  assert.deepEqual(R.d2, { out: "not-needed", state: 1, dialog: false });
});
t("D3 ★ 연결할 수 있으면 묻는다 · [나중에] 는 연결을 부르지 않고 미룬 때를 적는다", () => {
  assert.equal(R.d3.shown, true);
  assert.match(R.d3.title, /\?$/);
  assert.ok(R.d3.body.includes("«내 워크스페이스»"), "문구에 지금 워크스페이스 이름이 없다");
  assert.equal(R.d3.out, "dismissed");
  assert.equal(R.d3.ws, 0);
  assert.equal(R.d3.snoozed, true);
});
t("D4 미뤄 둔 동안 다시 부르면 상태도 읽지 않는다", () => {
  assert.deepEqual(R.d4, { out: "snoozed", state: 0, popped: false });
});
t("D5 ★ [연결] → 연결 동작 정확히 한 번 · 성공 알림 · 미룬 때 지움(7일 지난 기록이면 다시 묻는다)", () => {
  assert.equal(R.d5.shown, true);
  assert.equal(R.d5.out, "linked");
  assert.deepEqual(R.d5.ws, ["add"]);
  assert.equal(R.d5.snooze, null);
  assert.equal(R.d5.err, 0);
  assert.ok(R.d5.ok >= 1, "성공을 알리지 않았다");
});
t("D6 앱 확인 창에서 취소하면 실패가 아니다 · 미룬다", () => {
  assert.equal(R.d6.out, "cancelled");
  assert.equal(R.d6.snoozed, true);
  assert.equal(R.d6.err, 0);
});
t("D7 ★ 실패하면 앱이 준 사유를 오류 알림으로 · [내 컴퓨터] 로 이어진다 · 미루지 않는다", () => {
  assert.equal(R.d7.out, "failed");
  assert.equal(R.d7.err, 1);
  assert.ok(R.d7.text.includes("다른 계정으로 연결한 PC입니다"), R.d7.text);
  assert.ok(R.d7.actLabel.length > 0, "실패 알림에 이어 갈 단추가 없다");
  assert.equal(R.d7.opened, 1);
  assert.equal(R.d7.snooze, null);
});
t("D7b 실패 · 여는 함수를 안 줬으면 단추 없이 알림만", () => {
  assert.deepEqual(R.d7b, { out: "failed", err: 1, act: false });
});
t("D8 ★ 업데이트가 먼저면 — 업데이트 한 번 → 상태 다시 읽기 → 연결 한 번(순서)", () => {
  assert.equal(R.d8.out, "linked");
  assert.equal(R.d8.kit, 1);
  assert.equal(R.d8.ws, 1);
  assert.ok(R.d8.okText.length > 0);
  const k = R.d8.order.indexOf("kitUpdate"), w = R.d8.order.indexOf("workspace");
  assert.ok(k >= 0 && w > k && R.d8.order.slice(k, w).includes("state"), R.d8.order.join(","));
});
t("D9 업데이트 뒤에도 앱이 추가 연결을 모르면 연결을 부르지 않고 미룬다", () => {
  assert.deepEqual(R.d9, { out: "updated-only", ws: 0, kit: 1, snoozed: true });
});
t("D9b 업데이트만으로 이미 연결됐으면 연결을 다시 부르지 않는다", () => {
  assert.deepEqual(R.d9b, { out: "linked", ws: 0, kit: 1 });
});
t("D10 ★ 다른 창이 떠 있으면 닫힐 때까지 기다린다(그동안 상태도 안 읽는다)", () => {
  assert.equal(R.d10.shownWhileCovered, false);
  assert.equal(R.d10.stateWhileCovered, 0);
  assert.equal(R.d10.shownAfter, true);
  assert.equal(R.d10.out, "dismissed");
});
t("D10b ★ 숨은 창 요소(곁칸 [웹] 의 대화상자 카드)는 세지 않고 바로 묻는다 · 보이면 기다린다", () => {
  assert.equal(R.d10b.shownWithHidden, true, "숨은 aria-modal 때문에 묻지 않았다 — [웹] 칸이 열려 있으면 영영 안 묻는다");
  assert.equal(R.d10b.out, "dismissed");
  assert.equal(R.d10b.shownWithVisible, false);
  assert.equal(R.d10b.stateWithVisible, 0);
  assert.equal(R.d10b.shownAfterRemove, true);
  assert.equal(R.d10b.out2, "dismissed");
});
t("D11 ★ 지나가는 주소에서는 기다렸다가 처음 설정 화면으로 오면 띄운다", () => {
  assert.equal(R.d11.shownOnActivate, false);
  assert.equal(R.d11.state, 0);
  assert.equal(R.d11.shownOnWelcome, true);
  assert.equal(R.d11.out, "dismissed");
});
t("D12 한 번만 돈다 — 두 번째 부름은 상태도 읽지 않는다", () => {
  assert.equal(R.d12.first, "not-needed");
  assert.equal(R.d12.firstState, 1);
  assert.equal(R.d12.second, "not-needed");
  assert.equal(R.d12.secondState, 1);
});
t("D13 기다림 상한을 넘기면 포기 — 창 없음", () => {
  assert.deepEqual(R.d13, { out: "gave-up", dialog: false, state: 0 });
});
t("D14 저장소가 예외를 던져도 묻고, [나중에] 뒤에도 멈추지 않는다", () => {
  assert.equal(R.d14.threw, false, R.d14.error);
  assert.equal(R.d14.shown, true);
  assert.equal(R.d14.out, "dismissed");
});
t("D15 앱 상태를 못 읽으면 묻지 않는다", () => {
  assert.deepEqual(R.d15, { out: "not-needed", dialog: false });
});
t("D16 연결 동작이 예외를 던지면 실패로 알린다", () => {
  assert.deepEqual(R.d16, { out: "failed", err: 1 });
});

t("D17 ★ 앱이 바쁘면 그동안 묻지 않고, 작업을 끝냈다고 밀어 주면 그 상태로 묻는다(상태를 다시 묻지 않는다)", () => {
  assert.equal(R.d17.shownWhileBusy, false);
  assert.equal(R.d17.subs, 1, "앱이 밀어 주는 상태를 듣지 않는다");
  assert.equal(R.d17.shownStillBusy, false, "아직 바쁜데 물었다");
  assert.equal(R.d17.shownAfter, true);
  assert.equal(R.d17.out, "dismissed");
  assert.equal(R.d17.subsAfter, 0, "듣기를 끊지 않았다");
  assert.equal(R.d17.states, 1);
});
t("D17b 작업이 상한까지 안 끝나면 포기 · 창 없음 · 듣기를 끊는다", () => {
  assert.deepEqual(R.d17b, { out: "gave-up", dialog: false, subs: 0, offs: 1 });
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
