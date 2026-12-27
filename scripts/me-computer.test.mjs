#!/usr/bin/env node
// #5965 «창은 하나» — 설정 «내 컴퓨터»(web/v2/me-computer.ts · web/lib/computer-rules.ts · web/lib/my-computers.ts).
//  2026-12-09 원준 구성안: 내 컴퓨터 목록(이름 바꾸기 · 연결 끊기, 웹에서도) · 도구마다 [연결] · [설치하고 연결] · 웹에서 이 PC 쓰기 토글 ·
//   다 잘 될 때 초록 상자 없음 · 설정 «사용량».
//
//  데스크톱 앱이 따로 띄우던 창(AI 도구 연결 · 웹에서 이 컴퓨터 쓰기 · 점검)을 없애고 그 일을 설정 칸이 한다. 앱은 상태를 주고
//  이름 붙은 고정 동작만 받는다(window.livelyDesktop.computer). 여기서는 ① 상태를 읽고 무엇을 말할지 정하는 판정(순수 — 표),
//  ② 그 칸이 다리의 어떤 동작을 몇 번 · 무슨 값으로 부르는지(헤드리스 크롬 — 부작용)를 잰다. 문구는 단언하지 않는다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  C. 머리말 — 겹치면 먼저 풀 것부터
//   C1  도는 작업이 있다(다른 문제가 겹쳐도)              → busy · 버튼 없음
//   C1b 도는 작업의 글 — 아는 이름(설치 · 설정 · AI 로그인 · 점검 · 업데이트 · 켜기 · 끄기)은 저마다의 말 · 이름을 그대로 보이지 않는다
//       모르는 이름 · 객체에 원래 있는 이름(toString · constructor)도 이름을 보이지 않는다(기다려 달라고만)
//   C2  도구를 못 찾음                                    → warn · 설정
//   C3  도구가 손상됨(C2 와 말이 다르다)                  → warn · 설정
//   C4  설정 전                                           → todo · 설정
//   C5  설정을 미뤄 둠(C4 와 말이 다르다)                 → todo · 설정
//   C6  설정 끝 · 다른 워크스페이스에 매임                → warn · 설정 · 그 주소를 말한다
//   C7  설정 끝 · 같은 워크스페이스 · 도구가 낡음         → warn · 업데이트
//   C8  설정 끝 · 도는 중 · 연결됨                        → ok · 버튼 없음
//   C9  설정 끝 · 도는 중 · 연결 아님(false · 모름)       → todo · 버튼 없음
//   C10 설정 끝 · 꺼짐                                    → todo · 켜기
//   C11 순서 — 도구 없음 > 설정 전 > 다른 워크스페이스 > 낡음
//  B. 다른 워크스페이스에 매였나 — 매인 곳 모름 · 깨진 주소 → 아니다 / 같은 출처(경로만 다름) → 아니다 / 호스트 · 포트가 다름 → 그렇다
//  S. 상태 읽기 — 객체 아님 · 도구 목록 없음 → null / 빠진 칸은 «아니다 · 모른다» / id 없는 도구는 버림 / 참이 아닌 값("true")은 거짓
//  K. 미리 고를 도구 — 이 컴퓨터에 있는 것(연결됐든 아니든) / 하나도 없으면 빈 목록 / ★ 배선만 있고 이 PC 에 없는 도구는 고르지 않는다(#6173)
//  T. 도구 줄의 할 일 — 연결됨(표시) > 있음([연결]) > 없음([설치하고 연결]) / 한 도구를 이을 때 넘길 목록 = 이미 연결된 것 + 그 도구(화면 순서)
//     ★ #6173 «연결됨» = 이 PC 에 있고(detected) 라이블리가 이어 둔(installed) 것. 배선만 남고 도구가 없으면 연결됨이 아니다 —
//      라이블리 자신이 Claude Code 없는 PC 에 ~/.claude 훅을 박아(구 CLI 의 «하네스 없이 진행») Codex 만 연결한 사람에게 «Claude Code 연결됨» 이라 했다.
//      그 도구는 [설치하고 연결] 이고, 다른 도구를 이을 때 함께 넘기지 않는다(넘기면 Claude Code 를 깔아 버린다).
//  H. 머리말 상자를 그릴까 — 다 됐다(ok) · 꺼짐(토글이 같은 일) → 안 그린다 / 고칠 것 · 도는 중 · 연결 중 → 그린다
//  L. 내 컴퓨터 목록 — 모양 아님 → 빈 목록 · id 없는 줄 버림 · 이름 없으면 id · enabled 빠짐 = 끊지 않음(거짓 «끊음» 금지)
//     줄 표시 — 끊음 > 온라인 > 오프라인 · 이 PC 는 앱이 아는 연결도 본다 · 오프라인인 줄만 «마지막 연결» · 모르는 운영체제는 적지 않음
//     순서 — 이 PC > 연결됨 > 최근 / 지난 시각 — 1분 안 «방금» · 60분 = 1시간 · 24시간 = 1일 · 못 읽음 null
//  P. 잠자기 설정(#6555) — 하드웨어는 참·거짓만(그 밖 · 빠짐 = 모름) / 배터리 없음 확인 = 선택지 둘(방지 · 허용) · 노트북 · 모름 = 셋 /
//     데스크톱에 남은 «항상» 은 «방지» 로 보인다 / 덮개 없음 확인 = 덮개 안내 없음 · 모름 = 있음 / 허용이면 주의 문단 없음
//  U. 사용량 — available 아님 → null · ok 면 알림 없음 · 임박은 % 를 · 넘음은 남은 유예 또는 «자동화가 멈췄습니다» · 사유는 막는 칸만
//     막대 — 넘음 가득 · 비율 모름 0 · 0~100 / 유예 글 — 59분 · 1시간 · 1시간 30분
//  A. 동작 결과 — ok · 실패(error/text) · 그만둠(cancelled — 실패가 아니다) · 모양 아님
//  D. 설정 칸(런타임)
//   D1  다리가 없다 → 다룰 수 없다고 본다 / 다리가 있다 → 처음 펼 때 상태를 한 번 읽는다
//   D2  [설정 시작] → setupApply 1회 · 이 컴퓨터에 있는 도구만 · 화면 순서대로
//   D3  도구 줄 [연결] · [설치하고 연결] → setupApply 1회씩 · 이미 연결된 것 + 그 도구 / 연결된 줄에는 버튼이 없다
//   D4  도는 동안 버튼이 잠긴다 — 같은 버튼을 또 눌러도 한 번만 부른다 · 잠금이 풀린 버튼이 눌려도 더 부르지 않는다(문이 둘)
//   D5  꺼짐 → 토글 켬 = nodeStart 1회 / 켜짐 → 토글 끔 = nodeStop 1회 · 두 경우 다 머리말 상자가 없다
//   D12 켜짐 → 토글 끔 → 확인 창 · [취소] = nodeStop 0회 · 토글은 켜짐 그대로 / [끄기] = 1회
//   D13 켜고 끄는 동안 토글 아래 진행 막대(켜는 중 · 끄는 중) · 끝나면 사라지고 한 줄 알림 · CLI 의 날 글(step log)은 기록 상자에 안 쌓인다
//       실패 사유(step error)는 오류 알림으로 / 설정 중에도 날 글은 안 쌓이고 걸음 줄은 쌓인다
//   D14 ★ 켰는데 앱이 아직 꺼짐이라 답한다(에이전트가 뜨는 중) → 막대 · 토글은 켜짐(잠김) 그대로 기다리다, 앱이 켜짐을 알려 오면 그 자리에서 켜짐 · 알림
//       (원준 2026-12-09 «다 켜져도 토글이 on 이 안 되고 나갔다 들어와야 반영») / 앱 확인 창 [취소](진행 알림 없음) → 기다리지 않고 꺼짐으로
//   D6  자동 시작 스위치 → setAutolaunch 에 boolean 그대로
//   D7  사람이 그만둔 동작(cancelled) → 실패로 알리지 않는다
//   D8  앱이 알려 온 변화(onChange)로 다시 그린다 · 칸이 문서에서 떨어지면 구독을 푼다
//   D9  [점검] → doctor 1회 · 그 글이 보인다 / 진행(onProgress)의 글이 기록에 쌓인다
//   D10 앱 메뉴 «이 컴퓨터 설정…» — section=computer 일 때만 콜백 · 다리가 없으면 조용히
//   D11 [기록 보기] → logTail 1회 · 다리가 준 글(계약: 문자열 한 덩어리)이 그대로 보인다 / 빈 글이면 그 글 대신 «없다» 는 말(빈 칸이 아니다)
//   W1  다리가 없다(웹) → 목록과 «그 컴퓨터의 앱에서» 안내만 · 도구 칸 없음
//   W2  목록 — 이 PC 가 맨 위 · «이 PC» 표시 · 연결 끊은 줄은 «연결 끊음»
//   W3  이름 바꾸기 → POST …/name {name} 1회 · 줄 이름이 바뀐다
//   W4  ⋯ → 연결 끊기 → 확인 → POST …/enable {enabled:false} · 줄이 «연결 끊음» / 다시 연결 허용 → {enabled:true}(확인 없이)
//   W5  이 PC 를 끊었으면 머리말이 그 사실과 [다시 연결 허용] 을 준다
//   W6  잠자기 선택지(#6555) — 배터리 없음 확인 = 방지 · 허용 둘(예전 «항상» 은 «방지») · 노트북 · 옛 연결 프로그램 = 셋 · 데스크톱만 모니터 그림 /
//       데스크톱에서 «허용» → POST …/keep-awake {mode:"off"} 1회 · 확인 창 없음 · 답에 하드웨어가 없어도 선택지가 출렁이지 않는다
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
const out = mkdtempSync(path.join(tmpdir(), "computer-rules-"));
execFileSync(path.join(HERE, "node_modules/typescript/bin/tsc"),
  [path.join(ROOT, "web/lib/computer-rules.ts"), path.join(ROOT, "web/lib/my-computers.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "inherit" });
const { actionResult, boundElsewhere, busyText, computerHead, connectTools, defaultToolPicks, headShown, readComputerState, toolAction } = await import(path.join(out, "computer-rules.js"));
const MY = await import(path.join(out, "my-computers.js"));

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};

const HERE_URL = "https://acme.example.test";
const TOOLS = [
  { id: "claude", label: "Claude Code", detected: true, installed: true },
  { id: "codex", label: "Codex", detected: true, installed: false },
  { id: "cursor", label: "Cursor", detected: false, installed: false },
];
const st = (o = {}) => ({
  appVersion: "0.1.500", kitVersion: "0.1.500", cli: { found: true, outdated: false, broken: false }, setup: { done: true, skipped: false },
  tools: TOOLS, node: { running: true, connected: true, id: "mbp" }, autolaunch: true, gatewayUrl: HERE_URL, account: "me@example.test", busy: null, ...o,
});
const head = (o) => computerHead(st(o), HERE_URL);

t("C1 ★ 도는 작업이 있으면 그것만 말한다 — 다른 문제가 겹쳐도 버튼을 권하지 않는다", () => {
  const h = head({ busy: "이 컴퓨터 설정", cli: { found: false, outdated: true, broken: true }, setup: { done: false, skipped: false } });
  assert.equal(h.tone, "busy"); assert.equal(h.action, null);
});
t("C1b ★ 도는 작업의 글 — 앱이 보낸 동작 이름을 그대로 보이지 않는다 · 아는 이름은 저마다의 말이다", () => {
  const KNOWN = ["tool-install", "setup", "ai-login", "doctor", "kit-update", "node-start", "node-stop"];
  const body = (busy) => head({ busy }).body;
  for (const k of KNOWN) {
    const b = body(k);
    assert.ok(b.length > 0, `${k} — 글이 비었다`);
    assert.ok(!b.includes(k), `${k} — 동작 이름을 그대로 보인다: ${b}`);
    assert.ok(/[가-힣]/.test(b), `${k} — 사람 말이 아니다: ${b}`);
  }
  assert.equal(new Set(KNOWN.map(body)).size, KNOWN.length, "서로 다른 작업을 같은 말로 적는다");
  //  모르는 이름(새 앱의 새 동작) · 객체에 원래 있는 이름 — 이름을 보이지 않는다
  const unknown = body("install-multi");
  for (const k of ["install-multi", "toString", "constructor", "__proto__", "이름 모를 작업"]) {
    assert.equal(body(k), unknown, `${k} — 모르는 이름의 글이 따로 논다`);
    assert.ok(!body(k).includes(k), `${k} — 모르는 이름을 그대로 보인다`);
  }
  assert.ok(unknown.length > 0 && !KNOWN.map(body).includes(unknown));
  assert.equal(typeof busyText("setup"), "string");
});
t("C2·C3 도구를 못 찾았거나 손상됐다 — 고쳐야 한다 · 설정을 권한다 · 두 경우의 말이 다르다", () => {
  const none = head({ cli: { found: false, outdated: false, broken: false } });
  const broken = head({ cli: { found: true, outdated: false, broken: true } });
  for (const h of [none, broken]) { assert.equal(h.tone, "warn"); assert.equal(h.action, "setup"); }
  assert.notEqual(none.title, broken.title);
});
t("C4·C5 ★ 설정 전 · 미뤄 둠 — 할 일이 남았다 · 설정을 권한다 · 두 경우의 말이 다르다", () => {
  const fresh = head({ setup: { done: false, skipped: false } });
  const later = head({ setup: { done: false, skipped: true } });
  for (const h of [fresh, later]) { assert.equal(h.tone, "todo"); assert.equal(h.action, "setup"); }
  assert.notEqual(fresh.title, later.title);
});
t("C6 다른 곳에 연결된 PC는 추가 연결이 가능한 앱에서만 연결한다", () => {
  const other = { gatewayUrl: "https://other.example.test/ui/" };
  const legacy = head(other);
  assert.equal(legacy.action, null);
  assert.match(legacy.title, /업데이트/);
  const oldCli = head({ ...other, workspaceLink: "available", canLink: false });
  assert.equal(oldCli.action, "kit-update");
  const add = head({ ...other, workspaceLink: "available", canLink: true });
  assert.equal(add.action, "link");
  assert.match(add.body, /유지/);
});
t("C7 도구가 낡았다 — 업데이트를 권한다", () => {
  const h = head({ cli: { found: true, outdated: true, broken: false } });
  assert.equal(h.tone, "warn"); assert.equal(h.action, "kit-update");
});
t("C8 ★ 다 됐다 — 도는 중이고 연결됐다 · 권할 버튼이 없다", () => {
  const h = head(); assert.equal(h.tone, "ok"); assert.equal(h.action, null);
});
t("C9 도는데 아직 연결이 아니다(false · 모름) — 다 됐다고 하지 않는다", () => {
  for (const connected of [false, null]) { const h = head({ node: { running: true, connected } }); assert.equal(h.tone, "todo"); assert.equal(h.action, null); }
});
t("C10 ★ 꺼져 있다 — 켜기를 권한다(연결 표시가 남아 있어도)", () => {
  for (const connected of [false, null, true]) { const h = head({ node: { running: false, connected } }); assert.equal(h.tone, "todo"); assert.equal(h.action, "node-start"); }
});
t("C11 순서 — 도구 없음 > 설정 전 > 다른 워크스페이스 > 낡음", () => {
  const all = { cli: { found: false, outdated: true, broken: false }, setup: { done: false, skipped: false }, gatewayUrl: "https://other.example.test" };
  assert.match(head(all).title, /설치되지/);
  assert.equal(head({ ...all, cli: { found: true, outdated: true, broken: false } }).tone, "todo");                       // 설정 전
  assert.equal(head({ ...all, cli: { found: true, outdated: true, broken: false }, setup: { done: true, skipped: false } }).action, null);
  assert.equal(head({ cli: { found: true, outdated: true, broken: false } }).action, "kit-update");
});

t("B ★ 다른 워크스페이스에 매였나 — 모르면 아니다 · 같은 출처면 아니다 · 호스트나 포트가 다르면 그렇다", () => {
  assert.equal(boundElsewhere(null, HERE_URL), false);
  assert.equal(boundElsewhere("", HERE_URL), false);
  assert.equal(boundElsewhere("not a url", HERE_URL), false);
  assert.equal(boundElsewhere(HERE_URL, "not a url"), false);
  assert.equal(boundElsewhere(`${HERE_URL}/ui/#/x`, HERE_URL), false);
  assert.equal(boundElsewhere("https://other.example.test", HERE_URL), true);
  assert.equal(boundElsewhere("https://acme.example.test:8443", HERE_URL), true);
  assert.equal(boundElsewhere("http://acme.example.test", HERE_URL), true);
});

t("S ★ 상태 읽기 — 모양이 아니면 null, 빠진 칸은 «아니다 · 모른다», 참이 아닌 값은 거짓", () => {
  for (const bad of [null, undefined, "x", 3, [], {}, { tools: "claude" }]) assert.equal(readComputerState(bad), null, JSON.stringify(bad));
  assert.deepEqual(readComputerState({ tools: [] }), {
    appVersion: "", kitVersion: null, cli: { found: false, outdated: false, broken: false }, setup: { done: false, skipped: false },
    tools: [], node: { running: false, connected: null, id: null }, autolaunch: false, gatewayUrl: null, account: null, busy: null,
  });
  assert.equal(readComputerState({ tools: [], node: { id: "mbp" } }).node.id, "mbp", "이 PC 의 id 를 안 읽는다");
  assert.equal(readComputerState({ tools: [], node: { id: "" } }).node.id, null);
  const s = readComputerState({
    tools: [{ id: "claude", detected: "true", installed: 1 }, { label: "이름만" }, null, { id: "codex", label: "Codex", detected: true, installed: true }],
    setup: { done: "yes" }, node: { running: true, connected: "true" }, autolaunch: "on", busy: "", cli: null,
  });
  assert.deepEqual(s.tools, [{ id: "claude", label: "claude", detected: false, installed: false }, { id: "codex", label: "Codex", detected: true, installed: true }]);
  assert.equal(s.setup.done, false); assert.equal(s.node.connected, null); assert.equal(s.autolaunch, false); assert.equal(s.busy, null);
  assert.deepEqual(readComputerState(st()), st(), "온전한 상태는 그대로 읽힌다");
});
t("K 미리 고를 도구 — 이 컴퓨터에 있는 것(연결됐든 아니든). 하나도 없으면 고르지 않는다", () => {
  assert.deepEqual(defaultToolPicks(st()), ["claude", "codex"]);
  assert.deepEqual(defaultToolPicks(st({ tools: [{ id: "a", label: "A", detected: true, installed: true }, { id: "b", label: "B", detected: true, installed: false }, { id: "c", label: "C", detected: false, installed: false }] })), ["a", "b"]);
  assert.deepEqual(defaultToolPicks(st({ tools: [{ id: "a", label: "A", detected: false, installed: true }, { id: "b", label: "B", detected: false, installed: false }] })), [],
    "★ #6173 배선만 남은(이 PC 에 없는) 도구를 미리 골라 설정이 그 도구를 깔게 한다");
  assert.deepEqual(defaultToolPicks(st({ tools: [] })), []);
});
t("T ★ 도구 줄의 할 일 — 연결됨 > 있음([연결]) > 없음([설치하고 연결])", () => {
  assert.deepEqual(TOOLS.map(toolAction), ["linked", "connect", "install"]);
  assert.equal(toolAction({ id: "x", label: "X", detected: true, installed: true }), "linked");
  assert.equal(toolAction({ id: "x", label: "X", detected: true, installed: false }), "connect");
  assert.equal(toolAction({ id: "x", label: "X", detected: false, installed: false }), "install");
});
t("T1 ★ #6173 배선만 있고 이 PC 에 없는 도구는 «연결됨» 이 아니다 — [설치하고 연결]", () => {
  //  Codex 만 연결한 윈도우 PC: Claude Code 는 없는데(detected false) ~/.claude 훅이 남아 status 가 wired(installed true)라 했다.
  assert.equal(toolAction({ id: "claude", label: "Claude Code", detected: false, installed: true }), "install", "Claude Code 가 없는 PC 에 «연결됨» 이라 한다");
});
t("T2 ★ 한 도구를 이을 때 — 이미 연결된 것을 함께 넘긴다(그 도구만 넘기면 다른 연결을 건드릴 수 있다) · 화면 순서", () => {
  assert.deepEqual(connectTools(st(), "codex"), ["claude", "codex"]);
  assert.deepEqual(connectTools(st(), "cursor"), ["claude", "cursor"]);
  assert.deepEqual(connectTools(st({ tools: TOOLS.map((x) => ({ ...x, installed: false })) }), "cursor"), ["cursor"]);
  //  ★ #6173 — 배선만 남은 Claude(이 PC 에 없음)를 Codex 연결에 실어 보내면 setupApply 가 Claude Code 를 깐다.
  const ghost = st({ tools: [{ id: "claude", label: "Claude Code", detected: false, installed: true }, { id: "codex", label: "Codex", detected: true, installed: false }] });
  assert.deepEqual(connectTools(ghost, "codex"), ["codex"], "이 PC 에 없는 Claude Code 를 함께 넘긴다(깔아 버린다)");
  assert.deepEqual(connectTools(ghost, "claude"), ["claude"], "누른 도구는 늘 넘긴다");
});
t("H ★ 머리말 상자 — 다 됐거나 꺼짐이면 안 그린다 · 고칠 것 · 도는 중 · 연결 중이면 그린다", () => {
  assert.equal(headShown(head()), false, "★ 다 됐는데 초록 상자를 그린다");
  assert.equal(headShown(head({ node: { running: false, connected: null } })), false, "꺼짐 상자가 토글과 같은 일을 한다");
  assert.equal(headShown(head({ node: { running: true, connected: null } })), true, "연결 중을 숨긴다");
  assert.equal(headShown(head({ setup: { done: false, skipped: false } })), true);
  assert.equal(headShown(head({ cli: { found: true, outdated: true, broken: false } })), true);
  assert.equal(headShown(head({ busy: "설정" })), true);
});

const NOW = Date.parse("2026-12-09T12:00:00Z");
t("L1 ★ 내 컴퓨터 목록 읽기 — 모양이 아니면 빈 목록 · id 없는 줄 버림 · 이름 없으면 id · enabled 가 빠지면 끊었다고 하지 않는다", () => {
  for (const bad of [null, {}, { nodes: "x" }, []]) assert.deepEqual(MY.readMyComputers(bad), []);
  const l = MY.readMyComputers({ nodes: [{ id: "a", name: "A", platform: "darwin", enabled: true, online: true, last_seen: "2026-12-09T11:00:00Z" }, { name: "이름만" }, null, { id: "b" }, { id: "c", enabled: false }] });
  assert.deepEqual(l.map((x) => [x.id, x.name, x.enabled]), [["a", "A", true], ["b", "b", true], ["c", "c", false]]);
  assert.equal(l[1].online, false); assert.equal(l[1].platform, null);
});
t("L2 ★ 줄 표시 — 끊음 > 온라인 > 오프라인 · 이 PC 는 앱이 아는 연결도 본다 · 오프라인인 줄만 마지막 연결", () => {
  const c = (o) => ({ id: "a", name: "A", platform: "win32", enabled: true, online: false, lastSeen: "2026-12-06T12:00:00Z", ...o });
  assert.deepEqual(MY.pcRowView(c({ enabled: false, online: true }), { thisId: null, now: NOW }), { pill: "연결 끊음", tone: "cut", meta: "Windows", isThis: false });
  assert.equal(MY.pcRowView(c({ online: true }), { thisId: null, now: NOW }).tone, "ok");
  assert.equal(MY.pcRowView(c({ online: true }), { thisId: null, now: NOW }).meta, "Windows", "연결된 줄에 마지막 연결을 적는다");
  assert.deepEqual(MY.pcRowView(c({}), { thisId: null, now: NOW }), { pill: "오프라인", tone: "off", meta: "Windows · 마지막 연결 3일 전", isThis: false });
  const me = MY.pcRowView(c({}), { thisId: "a", thisConnected: true, now: NOW });
  assert.equal(me.pill, "온라인");
  assert.equal(me.isThis, true); assert.equal(me.tone, "ok", "이 PC 가 연결됐는데 서버 목록이 늦어 «오프라인» 이라 한다");
  assert.equal(MY.pcRowView(c({ platform: "freebsd", lastSeen: null }), { thisId: null, now: NOW }).meta, "", "모르는 운영체제를 적는다");
  assert.equal(MY.pcRowView(c({ platform: "darwin", online: true }), { thisId: null, now: NOW }).meta, "macOS");
  assert.equal(MY.pcRowView(c({ platform: "linux", online: true }), { thisId: null, now: NOW }).meta, "Linux");
});
t("L3 순서 — 이 PC > 연결됨 > 최근에 본 것 > 끊은 것", () => {
  const l = [
    { id: "old", name: "다", enabled: true, online: false, lastSeen: "2026-12-01T00:00:00Z" },
    { id: "cut", name: "가", enabled: false, online: false, lastSeen: "2026-12-09T00:00:00Z" },
    { id: "new", name: "라", enabled: true, online: false, lastSeen: "2026-12-08T00:00:00Z" },
    { id: "on", name: "마", enabled: true, online: true, lastSeen: null },
    { id: "me", name: "바", enabled: true, online: false, lastSeen: null },
  ];
  assert.deepEqual(MY.sortMyComputers(l, "me").map((x) => x.id), ["me", "on", "new", "old", "cut"]);
  assert.deepEqual(MY.sortMyComputers(l, null).map((x) => x.id), ["on", "new", "old", "me", "cut"]);
});
t("P1 ★ 잠자기 설정 읽기(#6555) — 하드웨어는 참·거짓만 믿고, 빠졌거나 모양이 아니면 모름(null)", () => {
  assert.equal(MY.awakeSetting(null), null);
  assert.equal(MY.awakeSetting({ mode: "sometimes", active: true }), null);
  assert.deepEqual(MY.awakeSetting({ mode: "ac", active: true }), { mode: "ac", failed: false, battery: null, lid: null, standby: null }, "옛 연결 프로그램(칸 없음)은 모름");
  assert.deepEqual(MY.awakeSetting({ mode: "ac", active: true, hardware: { battery: false, lid: false } }), { mode: "ac", failed: false, battery: false, lid: false, standby: null }, "최신 대기 칸이 없는 보고는 그것만 모름");
  assert.deepEqual(MY.awakeSetting({ mode: "ac", active: true, hardware: { battery: false, lid: false, standby: true } }).standby, true);
  assert.deepEqual(MY.awakeSetting({ mode: "ac", active: true, hardware: { battery: false, lid: false, standby: false } }).standby, false);
  assert.deepEqual(MY.awakeSetting({ mode: "off", active: false, hardware: { battery: "false", lid: 0, standby: 1 } }), { mode: "off", failed: false, battery: null, lid: null, standby: null }, "참·거짓이 아닌 값을 믿는다");
  assert.equal(MY.awakeSetting({ mode: "always", active: false, hardware: "x" }).failed, true);
});
t("P2 ★ 선택지(#6555) — 배터리 없음 확인 = 잠자기 방지 · 허용 둘 / 노트북 · 모름 = 셋 · 데스크톱의 «항상» 은 «방지» 로 보인다", () => {
  const vals = (a) => MY.awakeOptions(a).options.map((o) => o.value);
  assert.deepEqual(vals({ mode: "ac", battery: false }), ["ac", "off"]);
  assert.deepEqual(vals({ mode: "ac", battery: true }), ["ac", "always", "off"]);
  assert.deepEqual(vals({ mode: "ac", battery: null }), ["ac", "always", "off"], "모르는데 데스크톱 선택지로 줄인다 — 노트북에서 «항상» 을 고를 길이 사라진다");
  assert.equal(MY.awakeOptions({ mode: "always", battery: false }).selected, "ac", "선택지에 없는 값을 고른 채로 둔다");
  assert.equal(MY.awakeOptions({ mode: "off", battery: false }).selected, "off");
  for (const m of ["ac", "always", "off"]) assert.equal(MY.awakeOptions({ mode: m, battery: true }).selected, m);
  for (const b of [true, false, null]) {
    const { options, selected } = MY.awakeOptions({ mode: "ac", battery: b });
    assert.ok(options.some((o) => o.value === selected), "고른 값이 선택지에 있어야 한다");
    assert.equal(new Set(options.map((o) => o.text)).size, options.length, "선택지 글이 겹친다");
  }
});
t("P3 ★ 도움말 주의(#6555) — 덮개가 없다고 확인된 기기엔 덮개 얘기를 안 한다 · 모르면 한다 · 허용(끔)이어도 주의는 남는다", () => {
  const lidSaid = (a, p) => MY.awakeHelp(a, p).notes.some((s) => /덮개/.test(s));
  assert.equal(lidSaid({ mode: "ac", battery: false, lid: false }, "darwin"), false, "맥미니에 덮개를 말한다");
  assert.equal(lidSaid({ mode: "ac", battery: false, lid: false }, "win32"), false, "윈도우 데스크톱에 덮개를 말한다");
  assert.equal(lidSaid({ mode: "ac", battery: true, lid: true }, "darwin"), true);
  assert.equal(lidSaid({ mode: "off", battery: true, lid: true }, "darwin"), true, "선택지를 다 설명하는데 허용일 때만 주의를 뺀다");
  assert.equal(lidSaid({ mode: "ac", battery: null, lid: null }, "darwin"), true, "모르는데 덮개 안내를 뺀다");
  assert.equal(lidSaid({ mode: "ac", battery: null, lid: null }, "win32"), true);
  assert.deepEqual(MY.awakeHelp({ mode: "ac", battery: false, lid: false }, "darwin").notes, [], "맥미니엔 주의가 없다");
  assert.deepEqual(MY.awakeHelp({ mode: "always", battery: false, lid: false }, "darwin"), MY.awakeHelp({ mode: "ac", battery: false, lid: false }, "darwin"), "데스크톱의 «항상» 은 «방지» 와 같은 설명이어야 한다");
  assert.equal(MY.awakeHelp({ mode: "ac", battery: true, lid: true }, "darwin").intro, "다른 기기에서 접속하려면 컴퓨터가 잠들지 않게 설정하세요.", "섹션 설명에서 옮겨 온 문장이 맨 위에 와야 한다");
});
t("P4 ★ 도움말 선택지(#6555) — 그 기기의 선택지 전부를 같은 이름으로 · 지금 설정은 정확히 하나", () => {
  const cases = [
    [{ mode: "ac", battery: false, lid: false }, "ac"], [{ mode: "always", battery: false, lid: false }, "ac"], [{ mode: "off", battery: false, lid: false }, "off"],
    [{ mode: "ac", battery: true, lid: true }, "ac"], [{ mode: "always", battery: true, lid: true }, "always"], [{ mode: "off", battery: null, lid: null }, "off"],
  ];
  for (const [a, now] of cases) {
    const { items } = MY.awakeHelp(a, "darwin");
    assert.deepEqual(items.map((i) => [i.value, i.title]), MY.awakeOptions(a).options.map((o) => [o.value, o.text]), `선택지와 설명이 어긋난다 ${JSON.stringify(a)}`);
    assert.deepEqual(items.filter((i) => i.current).map((i) => i.value), [now], `지금 설정 표시 ${JSON.stringify(a)}`);
    assert.ok(items.every((i) => i.text), "설명이 빈 선택지");
    assert.equal(new Set(items.map((i) => i.text)).size, items.length, "선택지 설명이 겹친다");
  }
});
t("P5 ★ 윈도우 최신 대기(#6555, 원준 «오류가 날 수 있다는 걸 알면 조치를 적어 줘야지») — 쓰는 PC 는 «이 PC», 모르면 «일부», 안 쓰면 · 맥이면 없다 · 있으면 반드시 조치와 함께", () => {
  const standbyNote = (standby, p = "win32") => MY.awakeHelp({ mode: "ac", battery: false, lid: false, standby }, p).notes.filter((s) => /절전 방식/.test(s));
  const yes = standbyNote(true), unk = standbyNote(null), no = standbyNote(false), mac = standbyNote(true, "darwin");
  assert.equal(yes.length, 1); assert.match(yes[0], /^이 PC는/);
  assert.equal(unk.length, 1); assert.match(unk[0], /^일부 Windows PC는/);
  assert.equal(standbyNote(undefined).length, 1, "칸이 없으면 모름으로 본다");
  for (const s of [yes[0], unk[0]]) assert.ok(s.endsWith(MY.STANDBY_FIX), "문제만 말하고 할 일을 안 적는다");
  assert.ok(/\[안 함\]/.test(MY.STANDBY_FIX));
  assert.deepEqual(no, [], "안 쓴다고 잰 PC 에 겁을 준다");
  assert.deepEqual(mac, [], "맥에 윈도우 얘기를 한다");
});
t("L4 지난 시각 — 경계", () => {
  assert.equal(MY.agoText("2026-12-09T11:59:01Z", NOW), "방금");
  assert.equal(MY.agoText("2026-12-09T11:59:00Z", NOW), "1분 전");
  assert.equal(MY.agoText("2026-12-09T11:00:01Z", NOW), "59분 전");
  assert.equal(MY.agoText("2026-12-09T11:00:00Z", NOW), "1시간 전");
  assert.equal(MY.agoText("2026-12-08T12:00:00Z", NOW), "1일 전");
  assert.equal(MY.agoText("2026-12-10T00:00:00Z", NOW), "방금", "미래 시각을 음수로 적는다");
  assert.equal(MY.agoText("엉뚱함", NOW), null); assert.equal(MY.agoText(null, NOW), null);
});
const UROW = (o) => ({ key: "folder_gb", label: "폴더 용량", used: 1, limit: 2, text: "", ratio: 0.5, over: false, warn: false, enforced: true, ...o });
const UBASE = (o) => ({ available: true, status: "ok", restricted: false, grace_remaining_ms: null, week_start: "2026-12-07", rows: [UROW()], human_hours: 1, embed_month_chunks: 2, workspaces: [], ...o });
t("U0 사용량 — 플랜 칸: 없거나 모양이 아니면 null, 예고 중에는 넘어도 빨간 점이 없다 (#6266)", () => {
  const m = (o = {}) => ({ used: 21, limit: 20, over: true, warn: false, ...o });
  const plan = (o = {}) => ({ label: "무료", enforced: true, starts_at: null, resets_at: "2026-12-20T15:00:00.000Z", compute: m(), storage: m({ used: 1, limit: null, over: false }), block_compute: true, block_message: "다 썼습니다", ...o });
  for (const bad of [undefined, null, "x", {}, plan({ compute: null }), plan({ label: "" })]) assert.equal(MY.readUsage(UBASE({ plan: bad })).plan, null);
  const p = MY.readUsage(UBASE({ plan: plan() })).plan;
  assert.equal(p.blockMessage, "다 썼습니다");
  assert.equal(p.storage.limit, null, "한도 없음을 0 으로 읽으면 잠긴 것으로 보인다");
  assert.equal(MY.planOver(p), true);
  assert.equal(MY.planOver(MY.readPlan(plan({ enforced: false, block_compute: false }))), false);
  assert.equal(MY.planOver(null), false);
  assert.equal(MY.kstHourText(p.resetsAt), "12월 21일(월) 0시");
  assert.equal(MY.kstHourText("x"), "");
  //  #6267 — 요금 화면 주소는 https 만 받는다.
  assert.equal(MY.readUsage(UBASE({ plans_url: "https://lvly.io/plans?ws=a" })).plansUrl, "https://lvly.io/plans?ws=a");
  for (const bad of [undefined, null, "javascript:x", "/plans", 1]) assert.equal(MY.readUsage(UBASE({ plans_url: bad })).plansUrl, null);
});
t("U0-AI 사용량 — AI 크레딧 칸(#6493): 옛 계정 서버(칸 없음)는 null · 막을 때만 문장 · 다 쓰면 빨간 점", () => {
  const m = (o = {}) => ({ used: 3, limit: 20, over: false, warn: false, ...o });
  const plan = (o = {}) => ({ label: "무료", enforced: true, starts_at: null, resets_at: "2026-12-20T15:00:00.000Z", compute: m(), storage: m({ limit: 5 }), block_compute: false, block_message: null, ...o });
  const old = MY.readPlan(plan());
  assert.equal(old.ai, null, "K24 칸이 없으면 0/0 으로 그리지 않는다");
  assert.equal(old.aiMessage, null);
  assert.equal(MY.planOver(old), false);
  const open = MY.readPlan(plan({ ai: { used: 12, limit: 200, over: false, warn: false }, block_ai: false, ai_message: "숨겨야 할 문장" }));
  assert.deepEqual(open.ai, { used: 12, limit: 200, over: false, warn: false });
  assert.equal(open.aiMessage, null, "막지 않는데 문장을 그리지 않는다");
  const done = MY.readPlan(plan({ ai: { used: 200, limit: 200, over: true, warn: false }, block_ai: true, ai_message: "이번 주 AI 크레딧을 다 썼습니다" }));
  assert.equal(done.aiMessage, "이번 주 AI 크레딧을 다 썼습니다");
  assert.equal(MY.planOver(done), true, "AI 를 다 썼으면 사용량에 빨간 점");
  assert.equal(MY.planOver(MY.readPlan(plan({ enforced: false, ai: { used: 999, limit: 200, over: true, warn: false } }))), false, "예고 중에는 점이 없다");
  //  #6705 — 사양을 늘려 더 쓴 몫. 옛 계정 서버(칸 없음)와 0 이면 싣지 않는다.
  assert.equal(MY.readPlan(plan({ compute: m({ extra: 2.5 }) })).compute.extra, 2.5);
  for (const extra of [undefined, 0, -1, "2.5", NaN]) assert.equal("extra" in MY.readPlan(plan({ compute: m({ extra }) })).compute, false, String(extra));
  assert.equal(MY.readPlan(plan({ compute: m({ saved: 5 }) })).compute.saved, 5);
  assert.deepEqual(MY.readPlan(plan({ small: { mem_mb: 640, per_hour: 0.5 } })).small, { memMb: 640, perHour: 0.5 });
  for (const small of [undefined, null, {}, { mem_mb: 640 }, { mem_mb: 640, per_hour: 1 }, { mem_mb: 0, per_hour: 0.5 }, { mem_mb: "640", per_hour: 0.5 }]) assert.equal(MY.readPlan(plan({ small })).small, null, JSON.stringify(small));
});
t("앱 로그인으로 현재 팀의 요금표만 연다. 구 서버와 주소가 다른 경우는 브라우저로 보낸다", () => {
  const app = "https://app.lvly.io/plans?ws=acme-1";
  const view = (url) => MY.readUsage(UBASE({ plans_url: "https://lvly.io/plans?ws=acme-1", plans_app_url: url }));
  assert.equal(view(app).plansAppUrl, app);
  for (const len of [1, 63]) assert.equal(MY.appPlanPage(view(app), `https://${"a".repeat(len)}.app.lvly.io`), app);
  for (const origin of ["https://app.lvly.io", "http://a.app.lvly.io", "https://a.other.io", `https://${"a".repeat(64)}.app.lvly.io`]) {
    assert.equal(MY.appPlanPage(view(app), origin), null);
  }
  for (const url of [undefined, "", "/plans", app.replace("app.", "other."), app.replace("acme-1", "other"),
    app.replace("https:", "http:"), app.replace("plans", "account"), app + "&ws=other", app + "#extra"]) {
    assert.equal(MY.appPlanPage(view(url), "https://a.app.lvly.io"), null);
  }
});
t("U1 ★ 사용량 읽기 — available 아님 · 모양 아님 → null(탭이 «한도 없음» 을 말한다)", () => {
  //  #6128 라이블리 AI 증류의 크레딧 — 칸이 없거나 모양이 아니면 그리지 않는다
  assert.deepEqual(MY.readUsage(UBASE({ distill: { blocked: false, used: 120.5, limit: 800, priced: true } })).distill, { used: 120.5, limit: 800, priced: true });
  assert.deepEqual(MY.readUsage(UBASE({ distill: { used: 0, limit: null } })).distill, { used: 0, limit: null, priced: false });
  for (const bad of [undefined, null, "x", {}, { used: "3" }]) assert.equal(MY.readUsage(UBASE({ distill: bad })).distill, null, JSON.stringify(bad));
  for (const bad of [null, {}, { available: false }, { available: true, rows: "x" }]) assert.equal(MY.readUsage(bad), null, JSON.stringify(bad));
  const u = MY.readUsage(UBASE({ workspaces: [{ name: "A", folder_bytes: 5 }, { folder_bytes: 1 }] }));
  assert.equal(u.status, "ok"); assert.deepEqual(u.workspaces, [{ name: "A", folderBytes: 5 }]);
  assert.equal(MY.readUsage(UBASE({ status: "weird" })).status, "ok");
  assert.equal(MY.readUsage(UBASE({ status: "warn", restricted: true })).restricted, false, "임박인데 막혔다고 읽는다");
});
t("U2 ★ 맨 위 알림 — ok 는 없음 · 임박은 % · 넘음(유예 중)은 남은 시간 · 넘음(유예 끝)은 자동화 멈춤 · «절전» 을 말하지 않는다 · 사유는 막는 칸만", () => {
  assert.equal(MY.usageNotice(MY.readUsage(UBASE())), null);
  const w = MY.usageNotice(MY.readUsage(UBASE({ status: "warn", rows: [UROW({ warn: true, ratio: 0.86 }), UROW({ key: "weekly_session_hours", label: "세션 사용시간", enforced: false, over: true, ratio: 1.2 })] })));
  assert.equal(w.tone, "warn"); assert.match(w.body, /24시간 뒤부터 자동화/); assert.match(w.title, /폴더 용량/); assert.match(w.title, /86%/); assert.doesNotMatch(w.title, /세션 사용시간/, "재기만 하는 칸을 사유로 적는다");
  const g = MY.usageNotice(MY.readUsage(UBASE({ status: "over", grace_remaining_ms: 59_100_000, rows: [UROW({ over: true, ratio: 1.04 })] })));
  assert.equal(g.tone, "over"); assert.match(g.body, /16시간 25분 뒤부터 자동화\(수집·증류\)가 멈춥니다/);
  const r = MY.usageNotice(MY.readUsage(UBASE({ status: "over", restricted: true, rows: [UROW({ over: true, ratio: 1.04 })] })));
  assert.doesNotMatch(r.body, /뒤부터/); assert.match(r.body, /자동화\(수집·증류\)가 멈췄습니다/);
  //  #4193 T5 2단계 — 절전은 걷혔다. 없는 장치(«절전된 워크스페이스가 깨어나지 않는다»)를 말하지 않는다.
  for (const n of [w, g, r]) assert.doesNotMatch(n.body, /절전|깨어나지/);
});
t("U3 막대 · 유예 글 — 경계", () => {
  assert.equal(MY.barPct({ ratio: null, over: true }), 100); assert.equal(MY.barPct({ ratio: null, over: false }), 0);
  assert.equal(MY.barPct({ ratio: 1.4, over: false }), 100); assert.equal(MY.barPct({ ratio: -1, over: false }), 0); assert.equal(MY.barPct({ ratio: 0.426, over: false }), 43);
  assert.equal(MY.graceText(59 * 60000), "59분"); assert.equal(MY.graceText(60 * 60000), "1시간"); assert.equal(MY.graceText(90 * 60000), "1시간 30분"); assert.equal(MY.graceText(-5), "0분");
});
t("A2 ★ 상태로 답하는 동작 — ok 칸이 없고 상태 꼴(tools 목록)이면 해낸 것이다 · 상태 꼴도 아니면 실패", () => {
  assert.deepEqual(actionResult(st()), { ok: true, cancelled: false, text: "" });
  assert.deepEqual(actionResult({ tools: "x" }), { ok: false, cancelled: false, text: "" });
  assert.deepEqual(actionResult({ ok: false, tools: [] }), { ok: false, cancelled: false, text: "" }, "ok 칸이 있으면 그 값을 따른다");
  assert.deepEqual(actionResult([]), { ok: false, cancelled: false, text: "" });
});
t("A ★ 동작 결과 — 사람이 그만둔 것은 실패가 아니다 · 모양이 아니면 실패", () => {
  assert.deepEqual(actionResult({ ok: true, text: "끝" }), { ok: true, cancelled: false, text: "끝" });
  assert.deepEqual(actionResult({ ok: false, error: "안 됨" }), { ok: false, cancelled: false, text: "안 됨" });
  assert.deepEqual(actionResult({ ok: false, cancelled: true }), { ok: false, cancelled: true, text: "" });
  assert.deepEqual(actionResult({ ok: "true" }), { ok: false, cancelled: false, text: "" });
  for (const bad of [null, undefined, "ok", 1]) assert.deepEqual(actionResult(bad), { ok: false, cancelled: false, text: "" });
});

// ── 런타임 ──
const chrome = findChrome();
if (!chrome) { console.log("skip  크롬을 못 찾아 런타임 행(D)을 건너뜁니다(CHROME_BIN 으로 지정)"); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); }
const CSS = ["01-base.css", "03-components.css", "46-v2-me.css"].map((f) => path.join(ROOT, "public/styles", f)).filter(existsSync);
const bundle = buildSync({
  stdin: { contents: "export { computerPane, computerBridge, onOpenComputerSettings } from './web/v2/me-computer.ts';", resolveDir: ROOT, loader: "ts" },
  bundle: true, format: "iife", globalName: "MC", write: false, platform: "browser", target: "es2020", logLevel: "silent",
}).outputFiles[0].text;

async function PAGE_MAIN() {
  const R = {};
  const sleep = (ms) => new Promise((z) => setTimeout(z, ms));
  const MC = (new Function(document.getElementById("src").textContent + "\n;return MC;"))();
  const TOOLS = [
    { id: "claude", label: "Claude Code", detected: true, installed: true },
    { id: "codex", label: "Codex", detected: true, installed: false },
    { id: "cursor", label: "Cursor", detected: false, installed: false },
  ];
  const base = (o) => Object.assign({
    appVersion: "0.1.500", kitVersion: "0.1.500", cli: { found: true, outdated: false, broken: false }, setup: { done: false, skipped: false },
    tools: TOOLS, node: { running: false, connected: null, id: "pc-this" }, autolaunch: false, gatewayUrl: location.origin, account: "me@example.test", busy: null,
  }, o || {});
  //  가짜 서버 — 내 컴퓨터 목록과 이름 · 연결 끊기. 부른 것을 적는다.
  const api = [];
  let NODES = [];
  const resetNodes = () => { NODES = [
    { id: "pc-other", name: "회사 데스크톱", platform: "win32", enabled: true, online: false, last_seen: new Date(Date.now() - 3 * 864e5).toISOString() },
    { id: "pc-cut", name: "옛 노트북", platform: "darwin", enabled: false, online: false, last_seen: null },
    { id: "pc-this", name: "원준의 MacBook", platform: "darwin", enabled: true, online: true, last_seen: new Date().toISOString() },
  ]; };
  resetNodes();
  window.fetch = async (url, init) => {
    const u = new URL(String(url), location.href); const body = init && init.body ? JSON.parse(init.body) : null;
    api.push([init && init.method || "GET", u.pathname + u.search, body]);
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
    if (u.pathname === "/api/ui/nodes") return json({ nodes: NODES.map((n) => ({ ...n })) });
    const m = u.pathname.match(/^\/api\/ui\/nodes\/([^/]+)\/(name|enable)$/);
    if (m) { const n = NODES.find((x) => x.id === decodeURIComponent(m[1])); if (m[2] === "name") { n.name = body.name; return json({ ok: true, id: n.id, name: body.name }); } n.enabled = body.enabled; return json({ ok: true }); }
    //  #6555 — 잠자기 설정. 답에 하드웨어를 싣지 않는다(연결 프로그램이 아직 재는 중인 경우) — 화면이 앞서 알던 값을 지키는지 본다.
    const k = u.pathname.match(/^\/api\/ui\/nodes\/([^/]+)\/keep-awake$/);
    if (k) return json({ keep_awake: { mode: body.mode, active: body.mode !== "off", method: null, gaps: [] } });
    return json({ error: "없음" }, 404);
  };
  const posts = (kind) => api.filter((a) => a[0] === "POST" && a[1].endsWith("/" + kind)).map((a) => [a[1].split("/")[4], a[2]]);
  const pane = (title, hint, ...kids) => { const d = document.createElement("div"); d.className = "v2me-pane"; d.dataset.hint = hint; for (const k of kids) if (k) d.appendChild(k); return d; };
  //  오류 알림만 센다(web/lib/overlay.ts toast — 오류는 .coral). 알림은 쌓이므로 행마다 앞뒤의 차이를 본다.
  const toasts = () => document.querySelectorAll("#toasts > .toast.coral").length;

  // D1 — 다리가 없다
  R.d1 = { none: MC.computerBridge() === null };
  let settingsCb = 0;
  const offNone = MC.onOpenComputerSettings(() => { settingsCb++; });
  R.d10 = { offNoneIsFn: typeof offNone === "function" };

  //  가짜 다리 — 부른 것을 적고, 답은 행마다 갈아 끼운다.
  const calls = []; let state = base(); let hold = null; let answer = {};
  const subs = { change: new Set(), progress: new Set(), settings: new Set() }; const offs = { change: 0, progress: 0 };
  //  답의 꼴은 계약 그대로다(desktop/main/ipc-contract.mjs IPC_WEB) — 켜기 · 끄기 · 자동 시작 · 나중에는 **상태**로 답하고(ok 칸 없음),
  //   설정은 { ok, error?, cancelled?, state }, 점검 · 키트 업데이트는 { ok, text, cancelled? } 로, 기록 보기(logTail)는 **글 한 덩어리**로 답한다.
  const STATE_ANSWER = new Set(["nodeStart", "nodeStop", "setAutolaunch", "setupSkip"]);
  const answerOf = (name) => name in answer ? answer[name] : (STATE_ANSWER.has(name) ? state : name === "setupApply" ? { ok: true, state } : name === "logTail" ? "" : { ok: true, text: "" });
  const reply = (name, arg) => { calls.push(arg === undefined ? [name] : [name, arg]); if (hold) return hold.then(() => answerOf(name)); return Promise.resolve(answerOf(name)); };
  window.livelyDesktop = {
    computer: {
      state: () => { calls.push(["state"]); return Promise.resolve(state); },
      nodeStart: () => reply("nodeStart"), nodeStop: () => reply("nodeStop"),
      setAutolaunch: (on) => reply("setAutolaunch", on),
      setupApply: (o) => reply("setupApply", o), setupSkip: () => reply("setupSkip"),
      doctor: () => reply("doctor"), kitUpdate: () => reply("kitUpdate"), checkUpdate: () => reply("checkUpdate"), logTail: () => reply("logTail"),
      onChange: (cb) => { subs.change.add(cb); return () => { subs.change.delete(cb); offs.change++; }; },
      onProgress: (cb) => { subs.progress.add(cb); return () => { subs.progress.delete(cb); offs.progress++; }; },
    },
    onOpenSettings: (cb) => { subs.settings.add(cb); return () => subs.settings.delete(cb); },
  };
  const count = (n) => calls.filter((c) => c[0] === n).length;
  const argsOf = (n) => calls.filter((c) => c[0] === n).map((c) => c[1]);
  const host = document.getElementById("root");
  let P = null;
  const mount = async () => { host.replaceChildren(); P = MC.computerPane(pane); host.appendChild(P.node); P.init(); await sleep(30); };
  const btn = (text) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent.trim() === text);
  const headCls = () => (host.querySelector(".v2mc-head") || {}).className;
  const toolBtn = (id) => host.querySelector(`[data-tool="${id}"] button`);
  const swOf = (k) => host.querySelector(`input[data-sw="${k}"]`);

  // D1 — 다리가 있다
  await mount();
  R.d1.has = MC.computerBridge() !== null; R.d1.stateCalls = count("state"); R.d1.head = headCls();

  // D2 — 설정 시작(머리말의 주된 버튼)
  host.querySelector(".v2mc-head .btn-primary").click(); await sleep(40);
  R.d2 = { applies: argsOf("setupApply") };

  // D3 — 도구 줄의 버튼(설정이 끝난 상태에서 — 머리말 없이)
  state = base({ setup: { done: true, skipped: false }, node: { running: true, connected: true, id: "pc-this" } }); await mount();
  const a3 = count("setupApply");
  R.d3 = { claudeBtn: !!toolBtn("claude"), linkedPill: !!host.querySelector('[data-tool="claude"] .pill-ok'), codexText: (toolBtn("codex") || {}).textContent, cursorText: (toolBtn("cursor") || {}).textContent };
  toolBtn("codex").click(); await sleep(40);
  toolBtn("cursor").click(); await sleep(40);
  R.d3.applies = argsOf("setupApply").slice(a3);
  // D4 — 도는 동안 잠긴다(설정 전 — 머리말의 [설정 시작])
  state = base(); await mount();
  let release; hold = new Promise((z) => { release = z; });
  const a4 = count("setupApply");
  host.querySelector(".v2mc-head .btn-primary").click(); await sleep(20);
  //  잠그는 것은 «이 PC 설정»(앱 동작)이다 — 목록의 이름 · 연결 끊기는 서버에 묻는 일이라 앱 동작과 겹쳐도 된다.
  const disabledAll = Array.from(host.querySelectorAll(".v2mc-grp button, .v2mc-grp input")).every((b) => b.disabled);
  //  잠긴 버튼은 눌러도 아무 일이 없다. 그 잠금을 걷고 눌러도(다시 그리기 전의 버튼이 눌린 경우) 더 부르지 않아야 한다 — 문이 둘이다.
  const again = host.querySelector(".v2mc-head .btn-primary"); if (again) { again.click(); again.disabled = false; again.click(); }
  const dr = btn("점검"); if (dr) { dr.click(); dr.disabled = false; dr.click(); }
  await sleep(20);
  R.d4 = { disabledAll, applies: count("setupApply") - a4, doctor: count("doctor") };
  release(); hold = null; await sleep(40);
  R.d4.after = Array.from(host.querySelectorAll("button")).some((b) => !b.disabled);

  // D5 — 웹에서 이 PC 쓰기 토글
  const t5 = toasts();
  state = base({ setup: { done: true, skipped: false } }); await mount();
  R.d5 = { headOff: headCls() ?? null, swOff: swOf("node").checked };
  swOf("node").click(); await sleep(30);
  R.d5.start = count("nodeStart");
  state = base({ setup: { done: true, skipped: false }, node: { running: true, connected: true, id: "pc-this" } }); await mount();
  R.d5.headOn = headCls() ?? null; R.d5.swOn = swOf("node").checked;
  swOf("node").click(); await sleep(30);
  R.d12 = { dialog: !!document.querySelector(".ov-confirm"), stopBefore: count("nodeStop") };
  const c12 = document.querySelector(".ov-confirm .btn-ghost"); if (c12) c12.click(); await sleep(30);
  R.d12.afterCancel = count("nodeStop"); R.d12.swAfterCancel = swOf("node").checked;
  swOf("node").click(); await sleep(30);
  const ok12 = document.querySelector(".ov-confirm .btn-danger"); if (ok12) ok12.click(); await sleep(30);
  R.d5.stop = count("nodeStop");
  await sleep(1000);   // 진행 막대 최소 시간

  // D13 — 진행 막대 · 날 글 숨김 · 알림
  const okToasts = () => document.querySelectorAll("#toasts > .toast:not(.coral)").length;
  const logText = () => { const l = host.querySelector(".v2mc-log"); return l && !l.hidden ? l.textContent : ""; };
  state = base({ setup: { done: true, skipped: false }, node: { running: false, connected: null, id: "pc-this" } }); await mount();
  const ok13 = okToasts();
  let release13; hold = new Promise((z) => { release13 = z; });
  swOf("node").click(); await sleep(30);
  for (const cb of subs.progress) cb({ step: "log", text: "✅ 노드 데몬 해제(LaunchAgent)" });
  await sleep(10);
  R.d13 = { op: (host.querySelector(".v2mc-prog") || {}).dataset?.nodeOp ?? null, text: (host.querySelector(".v2mc-prog-t") || {}).textContent ?? null,
    bar: !!host.querySelector(".v2mc-prog-bar > i"), log: logText() };
  state = base({ setup: { done: true, skipped: false }, node: { running: true, connected: true, id: "pc-this" } });
  release13(); hold = null; await sleep(1000);
  R.d13.gone = !host.querySelector(".v2mc-prog"); R.d13.told = okToasts() - ok13;
  //  끄는 쪽 실패 — 사유는 오류 알림으로, 기록 상자는 그대로
  const e13 = toasts();
  let rel2; hold = new Promise((z) => { rel2 = z; });
  swOf("node").click(); await sleep(30);
  const ok13b = document.querySelector(".ov-confirm .btn-danger"); if (ok13b) ok13b.click(); await sleep(30);
  R.d13.offText = (host.querySelector(".v2mc-prog-t") || {}).textContent ?? null;
  for (const cb of subs.progress) cb({ step: "error", text: "프로세스를 끝내지 못했습니다" });
  rel2(); hold = null; await sleep(1000);
  R.d13.errTold = toasts() - e13; R.d13.logAfterErr = logText();
  //  앱이 트레이에서 켜는 중(busy) — 이 화면이 시작하지 않았어도 막대를 보인다
  for (const cb of subs.change) cb(base({ setup: { done: true, skipped: false }, busy: "node-start" }));
  await sleep(10);
  R.d13.trayOp = (host.querySelector(".v2mc-prog") || {}).dataset?.nodeOp ?? null;
  //  설정 중의 진행 — 날 글은 버리고 걸음 줄만
  state = base({ setup: { done: true, skipped: false } }); await mount();
  for (const cb of subs.progress) { cb({ step: "log", text: "· 노드 에이전트 내려받는 중…" }); cb({ step: "node", text: "웹에서 이 컴퓨터 쓰기 켜기 — 완료" }); }
  await sleep(10);
  R.d13.setupLog = logText();
  await mount();   // 뒤 행(D6 · D7 · D9)이 새 칸에서 시작하게

  // D14 — 켰는데 앱이 아직 옛 상태를 답한다
  state = base({ setup: { done: true, skipped: false }, node: { running: false, connected: null, id: "pc-this" } }); await mount();
  //  알림은 몇 초 뒤 사라진다 — 개수 차이 대신 새로 붙은 «켰습니다» 알림만 센다
  let on14 = 0;
  const mo14 = new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && !n.classList.contains("coral") && /켰습니다/.test(n.textContent)) on14++; });
  mo14.observe(document.getElementById("toasts"), { childList: true });
  let rel14; hold = new Promise((z) => { rel14 = z; });
  swOf("node").click(); await sleep(30);
  for (const cb of subs.progress) cb({ step: "log", text: "· 노드 에이전트 내려받는 중…" });
  rel14(); hold = null; await sleep(1100);   // 답은 «아직 꺼짐»(state 그대로)
  R.d14 = { waiting: !!host.querySelector(".v2mc-prog"), swOn: swOf("node").checked, swLocked: swOf("node").disabled, toldEarly: on14 };
  state = base({ setup: { done: true, skipped: false }, node: { running: true, connected: true, id: "pc-this" } });
  for (const cb of subs.change) cb(state);   // 앱이 켜졌다고 알려 온다(설정 칸을 다시 열지 않는다)
  await sleep(30);
  R.d14.after = { prog: !!host.querySelector(".v2mc-prog"), swOn: swOf("node").checked, swLocked: swOf("node").disabled, told: on14 };
  mo14.disconnect();
  //  앱 확인 창 [취소] — 진행 알림이 없고 상태도 그대로
  state = base({ setup: { done: true, skipped: false }, node: { running: false, connected: null, id: "pc-this" } }); await mount();
  swOf("node").click(); await sleep(1100);
  R.d14.cancel = { prog: !!host.querySelector(".v2mc-prog"), swOn: swOf("node").checked, swLocked: swOf("node").disabled };
  await mount();

  // D6 — 자동 시작
  swOf("auto").click(); await sleep(30);
  R.d6 = { args: argsOf("setAutolaunch") };

  // D5b — 상태로 답하는 동작이 해냈으면 오류로 알리지 않는다(켜기 · 끄기 · 자동 시작 — 위 D5 · D6 에서 이미 눌렀다)
  R.d5.toldAfterOk = toasts() - t5 - R.d13.errTold;   // D13 이 일부러 낸 실패 알림은 뺀다

  // D7 — 그만둔 동작(확인 창의 [취소]) · 진짜 실패
  answer = { kitUpdate: { ok: false, cancelled: true, text: "취소했습니다." } };
  const t7 = toasts();
  btn("라이블리 도구 업데이트").click(); await sleep(30);
  R.d7 = { told: toasts() - t7, kit: count("kitUpdate"), report: (host.querySelector(".v2mc-report") || {}).hidden === false ? host.querySelector(".v2mc-report").textContent : "" };
  answer = { kitUpdate: { ok: false, text: "" } };
  btn("라이블리 도구 업데이트").click(); await sleep(30);
  R.d7.toldOnFail = toasts() - t7;
  answer = {};

  // D9 — 점검 · 진행
  answer = { doctor: { ok: true, text: "✓ 연결 — 정상" } };
  btn("점검").click(); await sleep(30);
  R.d9 = { doctor: count("doctor"), report: (host.querySelector(".v2mc-report") || {}).textContent, reportShown: !(host.querySelector(".v2mc-report") || {}).hidden };
  for (const cb of subs.progress) cb({ step: "x", text: "도구 연결 — 완료" });
  await sleep(10);
  R.d9.log = (host.querySelector(".v2mc-log") || {}).textContent;
  answer = {};

  // D11 — 기록 보기(계약: 글 한 덩어리)
  const report = () => { const r = host.querySelector(".v2mc-report"); return r && !r.hidden ? r.textContent : null; };
  answer = { logTail: "노드 시작\n연결됨" };
  const l11 = count("logTail");
  btn("기록 보기").click(); await sleep(30);
  R.d11 = { calls: count("logTail") - l11, text: report() };
  answer = { logTail: "" };
  btn("기록 보기").click(); await sleep(30);
  R.d11.empty = report();
  answer = {};

  // D8 — 앱이 알려 온 변화 · 떨어지면 구독을 푼다
  R.d8 = { subs: subs.change.size };
  for (const cb of subs.change) cb(base({ setup: { done: true, skipped: false }, node: { running: false, connected: null } }));
  await sleep(20);
  R.d8.head = headCls() ?? null; R.d8.swOff = swOf("node") ? !swOf("node").checked : null;
  const o0 = Object.assign({}, offs);   // 앞 행들이 세웠다 걷은 칸의 해제는 빼고 센다
  host.replaceChildren(); await sleep(5);
  for (const cb of [...subs.change]) cb(base());
  await sleep(10);
  R.d8.after = { change: subs.change.size, progress: subs.progress.size, offs: { change: offs.change - o0.change, progress: offs.progress - o0.progress } };

  // W2 · W3 · W4 · W5 — 내 컴퓨터 목록(앱 안 — 이 PC 를 안다)
  resetNodes(); state = base({ setup: { done: true, skipped: false }, node: { running: true, connected: true, id: "pc-this" } }); await mount(); await sleep(20);
  const rows = () => Array.from(host.querySelectorAll(".v2mc-pc"));
  const pillOf = (id) => (host.querySelector(`[data-pc="${id}"] .pill`) || {}).textContent;
  R.w2 = { order: rows().map((r) => r.dataset.pc), thisTag: rows()[0] && !!rows()[0].querySelector(".v2mc-tag"), tagCount: host.querySelectorAll(".v2mc-tag").length,
    onlinePill: pillOf("pc-this"), offlinePill: pillOf("pc-other"),
    offlinePower: !!host.querySelector('[data-pc="pc-other"] .v2mc-power'),
    cutPill: pillOf("pc-cut"), menus: host.querySelectorAll("[data-menu]").length, listCalls: api.filter((a) => a[1].startsWith("/api/ui/nodes?")).map((a) => a[1]) };
  // W3 — 이름 바꾸기
  host.querySelector('[data-rename="pc-other"]').click(); await sleep(10);
  const inp = host.querySelector(".v2mc-ren-in"); inp.value = "  집  데스크톱 "; host.querySelector(".v2mc-ren").requestSubmit(); await sleep(40);
  R.w3 = { posts: posts("name"), name: (host.querySelector('[data-pc="pc-other"] .v2mc-pc-name b') || {}).textContent, editing: !!host.querySelector(".v2mc-ren") };
  // W4 — 연결 끊기(확인 창) · 취소하면 안 부른다 · 다시 허용은 확인 없이
  host.querySelector('[data-menu="pc-other"]').click(); await sleep(10);
  host.querySelector('[data-cut="pc-other"]').click(); await sleep(30);
  const cancelBtn = document.querySelector(".ov-confirm .btn-ghost"); R.w4 = { dialog: !!cancelBtn }; if (cancelBtn) cancelBtn.click(); await sleep(30);
  R.w4.afterCancel = posts("enable").length;
  host.querySelector('[data-menu="pc-other"]').click(); await sleep(10);
  host.querySelector('[data-cut="pc-other"]')?.click(); await sleep(30);   // 취소가 먹지 않았으면 이미 끊겨 없다 — 행이 말하게 둔다
  const okBtn = document.querySelector(".ov-confirm .btn-danger"); if (okBtn) okBtn.click(); await sleep(40);
  R.w4.posts = posts("enable"); R.w4.pill = pillOf("pc-other");
  host.querySelector('[data-menu="pc-cut"]').click(); await sleep(10);
  const allow = host.querySelector('[data-allow="pc-cut"]'); if (allow) allow.click(); await sleep(40);
  R.w4.postsAfterAllow = posts("enable"); R.w4.cutPill = pillOf("pc-cut"); R.w4.dialogs = document.querySelectorAll(".ov-confirm").length;
  // W5 — 이 PC 를 끊었다
  NODES.find((n) => n.id === "pc-this").enabled = false; await mount(); await sleep(20);
  R.w5 = { head: headCls() ?? null, allowBtn: !!(host.querySelector(".v2mc-head") && Array.from(host.querySelectorAll(".v2mc-head button")).some((b) => b.textContent.trim() === "다시 연결 허용")) };
  const e5 = posts("enable").length;
  Array.from(host.querySelectorAll(".v2mc-head button")).find((b) => b.textContent.trim() === "다시 연결 허용")?.click(); await sleep(40);
  R.w5.posts = posts("enable").slice(e5);

  // W1 — 웹(다리 없음): 목록과 안내만
  const keepBridge = window.livelyDesktop; delete window.livelyDesktop; resetNodes();
  const s1 = count("state"); await mount(); await sleep(20);
  //  #6702 — 웹에서 이 PC 설정이 어디 있는지 알리는 글은 제목 옆 ? 로 옮겼다(본문에 문장을 깔지 않는다).
  R.w1 = { rows: host.querySelectorAll(".v2mc-pc").length, note: /그 컴퓨터의 라이블리 앱에서 바꿉니다/.test(host.querySelector(".v2me-pane")?.dataset.hint || ""), tools: host.querySelectorAll(".v2mc-tool").length,
    switches: host.querySelectorAll("input[data-sw]").length, tag: host.querySelectorAll(".v2mc-tag").length, stateCalls: count("state") - s1, menus: host.querySelectorAll("[data-menu]").length };

  // W6 — 잠자기 선택지(#6555): 배터리 없음 확인 = 둘 · 노트북 · 모름(옛 연결 프로그램) = 셋 · 데스크톱 그림 · 고르면 그 모드를 보낸다
  const seen = new Date().toISOString();
  NODES = [
    //  이름은 일부러 잰 값과 어긋나게 둔다 — 그림은 이름이 아니라 잰 배터리를 따라야 한다(못 쟀을 때만 이름).
    { id: "pc-desk", name: "회의실 노트북", platform: "win32", enabled: true, online: true, last_seen: seen,
      keep_awake: { mode: "always", active: true, method: "win-execution-state", gaps: ["modern-standby"], hardware: { battery: false, lid: false, standby: true } } },
    { id: "pc-lap", name: "DESKTOP-7Q2", platform: "darwin", enabled: true, online: true, last_seen: seen,
      keep_awake: { mode: "ac", active: true, method: "caffeinate", gaps: ["clamshell", "battery"], hardware: { battery: true, lid: true } } },
    { id: "pc-old", name: "옛 연결", platform: "darwin", enabled: true, online: true, last_seen: seen,
      keep_awake: { mode: "ac", active: true, method: "caffeinate", gaps: ["clamshell", "battery"] } },
    { id: "pc-desk-fail", name: "맥미니", platform: "darwin", enabled: true, online: true, last_seen: seen,
      keep_awake: { mode: "always", active: false, method: null, gaps: [], reason: "spawn-failed", hardware: { battery: false, lid: false } } },
    { id: "pc-old-mac", name: "옛 MacBook Air", platform: "darwin", enabled: true, online: false, last_seen: seen,
      keep_awake: { mode: "ac", active: true, method: "caffeinate", gaps: ["clamshell", "battery"] } },
  ];
  await mount(); await sleep(20);
  const selOf = (id) => host.querySelector(`[data-awake="${id}"]`);
  const optsOf = (id) => (selOf(id) ? Array.from(selOf(id).options).map((o) => o.value) : null);
  const deskIcon = (id) => !!host.querySelector(`[data-pc="${id}"] .v2mc-pc-ic rect`);
  R.w6 = { desk: optsOf("pc-desk"), deskVal: selOf("pc-desk")?.value, lap: optsOf("pc-lap"), old: optsOf("pc-old"),
    icons: { desk: deskIcon("pc-desk"), lap: deskIcon("pc-lap"), old: deskIcon("pc-old"), oldMac: deskIcon("pc-old-mac") } };
  //  W7 — 섹션 설명 · 물음표(원준 2026-12-18): 누르기 전엔 닫혀 있고, 열면 왜 · 선택지 전부(지금 설정 하나) · 그 기기의 주의
  const helpOf = (id) => {
    const q = host.querySelector(`[data-pc="${id}"] .v2-def-q`); const tip = host.querySelector(`#v2mc-help-${id}`);
    const before = tip ? tip.hidden : null; if (q) q.click();
    return { before, open: tip ? !tip.hidden : null, intro: tip?.querySelector(".v2mc-help-intro")?.textContent ?? null,
      opts: tip ? Array.from(tip.querySelectorAll(".v2mc-help-opts li")).map((li) => li.dataset.opt) : null,
      now: tip ? Array.from(tip.querySelectorAll(".v2mc-help-opts li[aria-current]")).map((li) => li.dataset.opt) : null,
      nowTag: tip ? tip.querySelectorAll(".v2mc-help-now").length : null,
      notes: tip ? Array.from(tip.querySelectorAll(".v2mc-help-notes p")).map((p) => p.textContent) : null };
  };
  R.w7 = { hint: host.querySelector(".v2me-pane")?.dataset.hint ?? null, desk: helpOf("pc-desk"), lap: helpOf("pc-lap") };
  const k0 = posts("keep-awake").length;
  const sd = selOf("pc-desk");   //  없으면(선택지를 못 그렸으면) 페이지를 죽이지 않고 행이 말하게 둔다
  if (sd) { sd.value = "off"; sd.dispatchEvent(new Event("change")); await sleep(60); }
  R.w6.post = posts("keep-awake").slice(k0);
  R.w6.after = { desk: optsOf("pc-desk"), deskVal: selOf("pc-desk")?.value, dialogs: document.querySelectorAll(".ov-confirm").length };
  //  시작에 실패한 데스크톱(예전에 고른 «항상») — [다시 시도] 는 보이는 값(방지 = ac)으로 보내고 배터리 확인 창을 띄우지 않는다
  const k1 = posts("keep-awake").length;
  const retry = Array.from(host.querySelectorAll('[data-pc="pc-desk-fail"] .v2mc-power button')).find((b) => !b.classList.contains("v2-def-q"));
  if (retry) { retry.click(); await sleep(60); }
  R.w6.retry = { found: !!retry, post: posts("keep-awake").slice(k1), dialogs: document.querySelectorAll(".ov-confirm").length };
  window.livelyDesktop = keepBridge;

  // D10 — 앱 메뉴
  const off = MC.onOpenComputerSettings(() => { settingsCb++; });
  for (const cb of subs.settings) { cb({ section: "profile" }); cb(null); cb({ section: "computer" }); }
  R.d10.cb = settingsCb; R.d10.offIsFn = typeof off === "function";

  // G1 — 격리 실행(#6707) 칸의 자리. 앱과 웹에서 여는 세션의 기본 자리라, 쓸 수 있는 컴퓨터면 맨 앞이다
  const keepState = state; const guestAt = async (g, tools) => {
    const raw = { available: true, state: "needs-consent", reason: "not-enabled", enabled: false, bytes: 9e8, harnesses: [{ id: "claude", name: "Claude Code", vendor: "Anthropic", bytes: 1 }], folders: [], ...g };
    window.livelyDesktop = { ...keepBridge, guest: { state: async () => raw, onChange: () => () => {}, enable: async () => ({ ok: true }) } };
    state = { ...base(), tools: base().tools.map((x) => ({ ...x, detected: tools && x.detected, installed: tools && x.installed })) }; await mount(); await sleep(30);
    const all = Array.from(host.querySelectorAll("[data-guest-section], .v2mc-head, [data-tool]")); return { first: all.findIndex((e) => e.matches("[data-guest-section]")) === 0, shown: !host.querySelector("[data-guest-section]").hidden };
  };
  R.g1 = { fresh: await guestAt({}, false), own: await guestAt({}, true), cannot: await guestAt({ state: "unsupported", reason: "mac-intel" }, false) };

  document.getElementById("out").textContent = JSON.stringify(R) + "ENDRESULT";
}

const page = `<!doctype html><html data-theme="light"><meta charset="utf-8">
${CSS.map((f) => `<link rel="stylesheet" href="${path.basename(f)}">`).join("")}
<style>html,body{margin:0}</style><div id="toasts"></div><pre id="out" style="position:fixed;left:-9999px">PENDING</pre><div id="root"></div>
<script type="text/plain" id="src">${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${PAGE_MAIN.toString()})().catch(function (e) { document.getElementById('out').textContent = JSON.stringify({ fatal: String(e && e.stack || e) }) + 'ENDRESULT'; });</script>`;
const dom = await dumpDom(chrome, { html: page, serve: true, prefix: "me-computer-", virtualTimeBudget: 30000, timeoutMs: 90000, args: ["--window-size=1200,900"], copy: CSS });
const res = readOut(dom);
assert.ok(res.text !== null, `결과를 못 받았다 — ${res.out}`);
const R = JSON.parse(res.text);
assert.ok(!R.fatal, R.fatal);

t("D1 ★ 다리가 없으면 다룰 수 없다고 본다 · 있으면 처음 펼 때 상태를 한 번 읽는다", () => {
  assert.equal(R.d1.none, true, "★ 다리가 없는데 «이 컴퓨터» 를 다룰 수 있다고 한다");
  assert.equal(R.d1.has, true);
  assert.equal(R.d1.stateCalls, 1);
  assert.match(R.d1.head, /\bv2mc-todo\b/);
});
t("G1 ★ 격리 실행은 쓸 수 있는 컴퓨터면 맨 앞(쓰던 AI 도구가 있어도) · 쓸 수 없는 컴퓨터에서는 그 뒤", () => {
  assert.deepEqual(R.g1, { fresh: { first: true, shown: true }, own: { first: true, shown: true }, cannot: { first: false, shown: true } });
});
t("D2 ★ [설정 시작] → 설정을 한 번 청한다 — 이 컴퓨터에 있는 도구만, 화면 순서대로", () => {
  assert.deepEqual(R.d2.applies, [{ tools: ["claude", "codex"] }]);
});
t("D3 ★ 도구 줄 — 연결된 줄은 버튼 없이 연결됨 · [연결] · [설치하고 연결] 이 이미 연결된 것과 함께 그 도구를 청한다", () => {
  assert.equal(R.d3.claudeBtn, false, "연결된 도구에 버튼이 있다"); assert.equal(R.d3.linkedPill, true);
  assert.notEqual(R.d3.codexText, R.d3.cursorText, "있는 도구와 없는 도구의 버튼이 같다");
  assert.deepEqual(R.d3.applies, [{ tools: ["claude", "codex"] }, { tools: ["claude", "cursor"] }]);
});
t("D4 ★ 도는 동안은 잠긴다 — 같은 버튼 · 다른 버튼을 눌러도 더 부르지 않는다. 끝나면 풀린다", () => {
  assert.equal(R.d4.disabledAll, true, "도는 동안 누를 수 있는 것이 남아 있다");
  assert.equal(R.d4.applies, 1, `★ 설정을 ${R.d4.applies}번 청했다`);
  assert.equal(R.d4.doctor, 0, "도는 동안 점검이 돌았다");
  assert.equal(R.d4.after, true, "끝났는데 잠긴 채다");
});
t("D5b ★ 상태로 답하는 동작(켜기 · 끄기 · 자동 시작)이 해냈으면 오류로 알리지 않는다 — 계약의 답에는 ok 칸이 없다", () => {
  assert.equal(R.d5.toldAfterOk, 0, `알림 ${R.d5.toldAfterOk}개 — 해낸 동작을 실패로 알렸다`);
});
t("D5 ★ 웹에서 이 PC 쓰기 토글 — 꺼짐에서 켜면 켜고, 켜짐에서 끄면 끈다 · 두 경우 다 머리말 상자가 없다", () => {
  assert.equal(R.d5.swOff, false); assert.equal(R.d5.swOn, true);
  assert.equal(R.d5.start, 1); assert.equal(R.d5.stop, 1);
  assert.equal(R.d5.headOff, null, "꺼짐 상자가 토글과 같은 일을 한다");
  assert.equal(R.d5.headOn, null, "★ 다 됐는데 초록 상자를 그린다");
});
t("D12 ★ 끄기 전에 확인 — 취소하면 끄지 않고 토글도 켜짐 그대로 · 확인하면 한 번 끈다", () => {
  assert.equal(R.d12.dialog, true, "확인 창 없이 바로 끈다");
  assert.equal(R.d12.afterCancel, R.d12.stopBefore, "★ 취소했는데 껐다");
  assert.equal(R.d12.swAfterCancel, true, "취소했는데 토글이 꺼짐으로 남았다");
  assert.equal(R.d5.stop, R.d12.stopBefore + 1);
});
t("D13 ★ 켜고 끄는 동안 진행 막대 · 날 글 숨김 · 끝나면 한 줄 알림 · 실패는 오류 알림", () => {
  assert.equal(R.d13.op, "on"); assert.match(R.d13.text, /켜는 중/); assert.equal(R.d13.bar, true);
  assert.equal(R.d13.log, "", `★ CLI 날 글이 보인다: ${JSON.stringify(R.d13.log)}`);
  assert.equal(R.d13.gone, true, "끝났는데 막대가 남았다"); assert.equal(R.d13.told, 1, "켰다는 알림이 없다");
  assert.match(R.d13.offText, /끄는 중/);
  assert.equal(R.d13.errTold, 1, "실패를 알리지 않았다"); assert.equal(R.d13.logAfterErr, "", "실패 사유가 기록 상자로 갔다");
  assert.equal(R.d13.trayOp, "on", "앱이 켜는 중인데 막대가 없다");
  assert.equal(R.d13.setupLog, "웹에서 이 컴퓨터 쓰기 켜기 — 완료", `설정 기록: ${JSON.stringify(R.d13.setupLog)}`);
});
t("D14 ★ 켰는데 앱이 아직 꺼짐이라 답하면 기다렸다가, 켜졌다고 알려 오면 그 자리에서 켜짐 / 앱 확인 창 취소면 기다리지 않는다", () => {
  assert.equal(R.d14.waiting, true, "★ 앱이 아직 옛 상태인데 막대를 걷었다");
  assert.equal(R.d14.swOn, true, "기다리는 동안 토글이 꺼짐으로 돌아갔다"); assert.equal(R.d14.swLocked, true, "기다리는 동안 토글을 또 누를 수 있다");
  assert.equal(R.d14.toldEarly, 0, "켜지기 전에 켰다고 알렸다");
  assert.deepEqual(R.d14.after, { prog: false, swOn: true, swLocked: false, told: 1 }, "★ 앱이 켜짐을 알려 왔는데 화면이 그대로다");
  assert.deepEqual(R.d14.cancel, { prog: false, swOn: false, swLocked: false }, "취소했는데 기다린다");
});
t("D6 자동 시작 스위치 — 켬/끔을 boolean 그대로 넘긴다", () => assert.deepEqual(R.d6.args, [true]));
t("D7 ★ 사람이 그만둔 동작은 실패로 알리지 않는다 — 진짜 실패는 알린다", () => {
  assert.equal(R.d7.kit, 1, "버튼이 키트 업데이트를 부르지 않았다(관측 장치가 죽어 있다)");
  assert.equal(R.d7.told, 0, "★ 그만둔 것을 실패라고 알렸다");
  assert.equal(R.d7.report, "", "★ 그만둔 것의 글(«취소했습니다»)을 결과로 보였다");
  assert.ok(R.d7.toldOnFail >= 1, "실패를 알리지 않는다");
});
t("D8 ★ 앱이 알려 온 변화로 다시 그린다 · 칸이 문서에서 떨어지면 구독을 푼다(리스너가 쌓이지 않는다)", () => {
  assert.equal(R.d8.subs, 1);
  assert.equal(R.d8.swOff, true, "꺼졌다고 알려 왔는데 토글이 켜져 있다"); assert.equal(R.d8.head, null);
  assert.deepEqual(R.d8.after, { change: 0, progress: 0, offs: { change: 1, progress: 1 } });
});
t("D9 [점검] → 한 번 돌리고 그 결과를 보인다 / 진행 글이 기록에 쌓인다", () => {
  assert.equal(R.d9.doctor, 1); assert.equal(R.d9.report, "✓ 연결 — 정상"); assert.equal(R.d9.reportShown, true);
  assert.equal(R.d9.log, "도구 연결 — 완료");
});
t("D11 [기록 보기] → 한 번 부르고 다리가 준 글을 그대로 보인다 · 빈 글이면 «없다» 는 말", () => {
  assert.equal(R.d11.calls, 1, `logTail 부른 수: ${R.d11.calls}`);
  assert.equal(R.d11.text, "노드 시작\n연결됨", `★ 앱이 준 기록이 안 보인다: ${JSON.stringify(R.d11.text)}`);
  assert.ok(R.d11.empty && R.d11.empty !== "노드 시작\n연결됨", `빈 기록일 때 보인 것: ${JSON.stringify(R.d11.empty)}`);
});
t("W1 ★ 웹(다리 없음) — 목록과 안내만 · 도구 · 토글 · 이 PC 표시 없음 · 다리를 부르지 않는다", () => {
  assert.equal(R.w1.rows, 3); assert.equal(R.w1.note, true); assert.equal(R.w1.menus, 3, "웹에서 연결 끊기를 못 한다");
  assert.equal(R.w1.tools, 0); assert.equal(R.w1.switches, 0); assert.equal(R.w1.tag, 0); assert.equal(R.w1.stateCalls, 0);
});
t("W6 ★ 잠자기 선택지(#6555) — 데스크톱은 방지 · 허용 둘(예전의 «항상» 은 «방지» 로) · 노트북 · 옛 연결 프로그램은 셋 · 데스크톱만 모니터 그림", () => {
  assert.deepEqual(R.w6.desk, ["ac", "off"]);
  assert.equal(R.w6.deskVal, "ac", "데스크톱에 남은 «항상» 이 빈 선택으로 보인다");
  assert.deepEqual(R.w6.lap, ["ac", "always", "off"]);
  assert.deepEqual(R.w6.old, ["ac", "always", "off"], "모르는 컴퓨터에서 «항상» 을 고를 길이 사라졌다");
  //  잰 값이 이름을 이긴다(«회의실 노트북» 이어도 배터리가 없으면 모니터 · «DESKTOP-…» 이어도 배터리가 있으면 노트북).
  //  못 잰 컴퓨터만 이름을 본다 — 가져오기와 같은 판정(lib/computer-kind.ts).
  assert.deepEqual(R.w6.icons, { desk: true, lap: false, old: true, oldMac: false });
});
t("W6b 데스크톱에서 «허용» 을 고르면 off 를 한 번 보낸다(확인 창 없이) · 답에 하드웨어가 없어도 선택지가 셋으로 되돌아가지 않는다", () => {
  assert.deepEqual(R.w6.post, [["pc-desk", { mode: "off" }]]);
  assert.equal(R.w6.after.dialogs, 0, "좁히는 쪽(허용)에 확인 창을 띄운다");
  assert.deepEqual(R.w6.after.desk, ["ac", "off"], "답에 하드웨어가 빠지자 노트북 선택지로 출렁인다");
  assert.equal(R.w6.after.deskVal, "off");
});
t("W6c 시작에 실패한 데스크톱의 [다시 시도] — 예전의 «항상» 이 아니라 보이는 «방지»(ac)를 보낸다 · 배터리 확인 창이 없다", () => {
  assert.equal(R.w6.retry.found, true, "실패했는데 다시 시도 단추가 없다");
  assert.deepEqual(R.w6.retry.post, [["pc-desk-fail", { mode: "ac" }]]);
  assert.equal(R.w6.retry.dialogs, 0, "배터리 없는 컴퓨터에 «배터리 사용 중에도» 확인 창을 띄운다");
});
t("W7 ★ 섹션 설명과 물음표(원준 2026-12-18 · 2026-12-24 시안) — 제목 옆 ? 는 켜 두는 까닭과 이 PC 설정이 있는 곳 · 잠자기 문장은 물음표 맨 위 · 선택지 전부와 지금 설정 하나 · 그 기기의 주의와 할 일", () => {
  const INTRO = "다른 기기에서 접속하려면 컴퓨터가 잠들지 않게 설정하세요.";
  assert.equal(R.w7.hint, "다른 기기에서 접속하려면 컴퓨터가 절전 상태가 되지 않게 해 두세요. AI 도구 연결과 자동 시작은 그 컴퓨터의 라이블리 앱에서 바꿉니다.");
  const { desk, lap } = R.w7;
  for (const h of [desk, lap]) { assert.equal(h.before, true, "누르기 전부터 열려 있다"); assert.equal(h.open, true, "눌러도 안 열린다"); assert.equal(h.intro, INTRO); assert.equal(h.nowTag, 1); }
  //  윈도우 데스크톱(최신 대기를 쓰는 PC · 예전에 고른 «항상»): 둘 · 지금 «방지» · 덮개 없음 · «이 PC는» + 할 일
  assert.deepEqual(desk.opts, ["ac", "off"]); assert.deepEqual(desk.now, ["ac"]);
  assert.equal(desk.notes.length, 1); assert.match(desk.notes[0], /^이 PC는.*\[안 함\]으로 바꿔 주세요\.$/);
  //  맥북: 셋 · 지금 «충전 중일 때만» · 덮개 주의만(윈도우 얘기 없음)
  assert.deepEqual(lap.opts, ["ac", "always", "off"]); assert.deepEqual(lap.now, ["ac"]);
  assert.deepEqual(lap.notes, ["맥북은 덮개를 닫으면 잠들 수 있으니 열어 두세요."]);
});
t("W2 ★ 목록 — 내 것만 묻는다 · 이 PC 가 맨 위에 하나만 표시 · 끊은 줄은 끊음 · 줄마다 ⋯", () => {
  assert.ok(R.w2.listCalls.length >= 1 && R.w2.listCalls.every((u) => /[?&]mine=1\b/.test(u)), `목록을 묻는 길: ${R.w2.listCalls}`);
  assert.deepEqual(R.w2.order, ["pc-this", "pc-other", "pc-cut"]);
  assert.equal(R.w2.thisTag, true); assert.equal(R.w2.tagCount, 1);
  assert.equal(R.w2.onlinePill, "온라인");
  assert.equal(R.w2.offlinePill, "오프라인");
  assert.equal(R.w2.offlinePower, false);
  assert.equal(R.w2.cutPill, "연결 끊음"); assert.equal(R.w2.menus, 3, "이 PC 줄에도 ⋯ 이 있어야 한다");
});
t("W3 ★ 이름 바꾸기 — 한 번 · 앞뒤 공백을 걷어 보낸다 · 줄 이름이 바뀌고 입력이 닫힌다", () => {
  assert.deepEqual(R.w3.posts, [["pc-other", { name: "집  데스크톱" }]]);
  assert.equal(R.w3.name, "집  데스크톱"); assert.equal(R.w3.editing, false);
});
t("W4 ★ 연결 끊기 — 확인을 받는다(취소하면 부르지 않는다) · 끊으면 끊음 · 다시 허용은 확인 없이", () => {
  assert.equal(R.w4.dialog, true, "확인 없이 끊는다"); assert.equal(R.w4.afterCancel, 0, "★ 취소했는데 끊었다");
  assert.deepEqual(R.w4.posts, [["pc-other", { enabled: false }]]); assert.equal(R.w4.pill, "연결 끊음");
  assert.deepEqual(R.w4.postsAfterAllow, [["pc-other", { enabled: false }], ["pc-cut", { enabled: true }]]);
  assert.notEqual(R.w4.cutPill, "연결 끊음"); assert.equal(R.w4.dialogs, 0, "확인 창이 남아 있다");
});
t("W5 ★ 이 PC 를 끊었으면 — 머리말이 그 사실과 [다시 연결 허용] 을 준다 · 누르면 이 PC 를 허용한다", () => {
  assert.match(String(R.w5.head), /\bv2mc-warn\b/); assert.equal(R.w5.allowBtn, true);
  assert.deepEqual(R.w5.posts, [["pc-this", { enabled: true }]]);
});
t("D10 앱 메뉴 «이 컴퓨터 설정…» — 그 칸을 가리킬 때만 연다 · 다리가 없어도 조용하다", () => {
  assert.equal(R.d10.offNoneIsFn, true); assert.equal(R.d10.offIsFn, true);
  assert.equal(R.d10.cb, 1, `연 횟수: ${R.d10.cb}`);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
