// 구성원 ChatGPT 앱 확인의 **스크립트·출력 판정** (#5999 · 설계 #4930 §3) — 확인 스크립트는 그 사람 자리의 셸이 돌리는 문자열이라
//  TS 컴파일러가 안 본다. 그래서 실제 sh 로 가짜 codex 를 돌려 «무엇이 실제로 불렸나 · 어떤 env 로 · 무엇이 건너왔나» 를 본다.
//  픽스처는 codex-cli 0.172.0 app-server 실측 모양(2026-12-13 맥 · 읽기 전용)이고 값은 전부 가짜다.
//
//  엣지 표(사양 → 시나리오)
//   P1 @@nocli → no-cli                             P2 정상(답 차례 뒤섞임 · 알림 끼어듦) → 업무 앱 줄만 · 이름은 표의 것
//   P3 기본 앱만 → 빈 전체 목록([])                 P4 앱이 전부 꺼짐(기본 앱 포함) → external-policy
//   P5 요구사항 apps=false → external-policy(목록이 멀쩡해 보여도)   P6 업무 앱만 꺼 둔 사람 → 목록(그 앱은 unknown)
//   P7 @@exit 없이 잘림 → probe-output              P8 답 하나가 빠짐(2 · 3 · 4 각각) → probe-output
//   P9 @@codex 없음 · 빈 출력 → probe-output        P10 마지막 줄이 중간에 잘림 → 그 답이 없는 것 → probe-output
//   P11 로그인 없음(account null · apps 빈 목록 — 실측) → not-logged-in(빈 목록으로 읽지 않는다)
//   P12 API 키 로그인 → api-key-login · 모르는 종류 → not-chatgpt-login
//   P13 갱신 실패 문장(account · app/installed 어느 답이든) → login-expired     P14 그 밖 오류 답 → account-read-failed · apps-check-failed
//   P15 exit 124 → timeout · exit 1 → app-server-exit-1                       P16 요구사항이 오류 답(메서드 모름) → 요구사항 없이 간다
//   P17 서버가 보낸 요청(같은 id · method) · 두 번째 답 → 안 고른다              P18 apps 가 배열이 아님 → probe-output
//   P19 결과에 이메일 · 워크스페이스 · 사용자 id · 오류 문장이 실리지 않는다(지우지 않은 출력을 넣어도)
//   P20 사유 코드는 전부 기록 표의 모양 안이다(모양 밖이면 저장이 «failed» 로 접는다)
//   X1 실제 sh + 가짜 codex · 토큰 env · CODEX_HOME 켠 채 → 가짜가 그 env 를 못 본다 · LIVELY_OFF=1 · HOME=준 홈 ·
//      «앱 켬» 덮어쓰기 뒤 app-server · stdin 에 다섯 줄이 차례대로 · 해석 성공
//   X2 건너온 글자에 이메일 · 워크스페이스 이름 · 사용자 id · 계정 id 가 없다(칸 값 + 오류 문장에 섞인 메일)
//   X3 PATH 에 codex 없음 → no-cli(아무것도 안 부른다)      X4 홈 경로에 작은따옴표 → HOME 그대로
//   X5 codex 가 0 이 아닌 값으로 끝남 → 그 값이 @@exit 에 실린다(sed 의 0 이 아니다)      X6 timeout 이 있으면 그것으로 감싼다
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CODEX_PROBE_SEAT_KEY, CODEX_PROBE_WAIT_S, codexProbeScript, parseCodexProbeOutput } from "./member-ai-connector-probe-codex.js";
import { PROBE_SEAT_KEY } from "./member-ai-connector-probe.js";
import { scanErrorCode } from "../org/store/member-ai-connectors.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

// ── 픽스처(가짜 값) ──────────────────────────────────────────────────────────
const EMAIL = "someone@example.invalid", WORKSPACE = "Secret Workspace", USER_ID = "user-FAKE0000000000000000000000", ACCOUNT_ID = "00000000-fake-4000-8000-000000000000";
const SLACK = "asdk_app_69a1d78e929881919bba0dbda1f6436d", NOTION = "asdk_app_69c18c28f1188191bf5b8445c4ab0a2e";
const app = (id: string, runtimeName: string, enabled = true, callable = true) => ({ id, runtimeName, enabled, callable });
const DEFAULT_APPS = [
  app("connector_20205bf7d4e99a89d7154bb849718324", "Sites"), app("connector_openai_chatgpt_pets", "Pets"),
  app("connector_openai_codex_document_control", "Codex Document Control"), app("connector_openai_hotline", "Hotline"),
  app("connector_openai_pages", "ChatGPT Space"), app("connector_openai_plugin_management", "Plugin Management"),
];
const line = (v: unknown): string => JSON.stringify(v);
const INIT = line({ id: 1, result: { userAgent: "codex/0.172.0", codexHome: "/home/x/.codex", platformFamily: "unix", platformOs: "linux" } });
const NOTE_REMOTE = line({ method: "remoteControl/status/changed", params: { status: "disabled", serverName: "box", installationId: "i", environmentId: null }, emittedAtMs: 1 });
const NOTE_ACCOUNT = line({ method: "account/updated", params: { authMode: "chatgpt", planType: "edu", reason: "x" }, emittedAtMs: 2 });
const ACC_OK = line({ id: 2, result: {
  account: { type: "chatgpt", email: EMAIL, planType: "edu", workspaceName: WORKSPACE }, userId: USER_ID, requiresOpenaiAuth: true,
  workspaceRouting: { chatgptAccountId: ACCOUNT_ID, backendOrigin: "https://chatgpt.com", accountRoutingOverride: "none" },
} });
const ACC_NONE = line({ id: 2, result: { account: null, userId: null, requiresOpenaiAuth: true, workspaceRouting: null } });
const acc = (account: unknown) => line({ id: 2, result: { account, userId: null, requiresOpenaiAuth: true, workspaceRouting: null } });
const req = (featureRequirements: unknown) => line({ id: 3, result: { supportsIndependentSpeedModes: true, requirements: {
  allowedLoginMethods: ["api", "chatgpt"], allowManagedHooksOnly: null, featureRequirements, hooks: null,
  models: { newThread: { model: "gpt-x", modelReasoningEffort: "medium", serviceTier: "default" } },
} } });
const REQ_OK = req({ chronicle: false, ultrafast_mode: false });
const REQ_NULL = line({ id: 3, result: { supportsIndependentSpeedModes: true, requirements: null } });
const apps = (list: unknown) => line({ id: 4, result: { apps: list } });
const APPS_WORK = apps([DEFAULT_APPS[0], app(SLACK, "Slack"), app(NOTION, "Notion", true, false), ...DEFAULT_APPS.slice(1)]);
const err = (id: number, message: string) => line({ id, error: { code: -32603, message } });
/** 스크립트가 찍는 모양 — 실측대로 답은 보낸 차례가 아니라 3 → 4 → 2 로, 알림이 사이에 낀다. */
const out = (lines: string[], exit: string | null = "0"): string =>
  `@@codex\n${[INIT, NOTE_REMOTE, ...lines].join("\n")}\n${exit === null ? "" : `@@exit ${exit}\n`}`;
const OK = [REQ_OK, APPS_WORK, NOTE_ACCOUNT, ACC_OK];
const fail = (error: string) => ({ servers: null, error });

t("P1 CLI 가 없으면 no-cli", () => {
  assert.deepEqual(parseCodexProbeOutput("@@nocli\n"), fail("no-cli"));
});

t("P2 정상이면 업무 앱 줄만 — 답 차례가 뒤섞이고 알림이 끼어도 · 이름은 표의 것", () => {
  assert.deepEqual(parseCodexProbeOutput(out(OK)), { servers: [{ name: "Slack", status: "connected" }, { name: "Notion", status: "unknown" }], error: null });
  assert.deepEqual(parseCodexProbeOutput(out([ACC_OK, REQ_OK, APPS_WORK])).servers?.length, 2, "보낸 차례대로 와도 같다");
});

t("P3 기본 앱만 있으면 빈 전체 목록이다(연결한 업무 앱이 없다 — 실패가 아니다)", () => {
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, apps(DEFAULT_APPS), ACC_OK])), { servers: [], error: null });
  assert.deepEqual(parseCodexProbeOutput(out([REQ_NULL, apps([]), ACC_OK])), { servers: [], error: null }, "설치된 앱이 아예 없어도 빈 전체 목록");
});

t("P4 설치된 앱이 기본 앱까지 전부 꺼져 있으면 external-policy — 목록으로 적지 않는다", () => {
  const allOff = [...DEFAULT_APPS, app(SLACK, "Slack")].map((a) => ({ ...a, enabled: false, callable: false }));
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, apps(allOff), ACC_OK])), fail("external-policy"));
});

t("P5 요구사항이 apps=false 면 external-policy — 목록이 멀쩡해 보여도", () => {
  assert.deepEqual(parseCodexProbeOutput(out([req({ chronicle: false, apps: false }), APPS_WORK, ACC_OK])), fail("external-policy"));
  //  apps=true · 칸 없음 · requirements null 은 막힌 것이 아니다.
  for (const r of [req({ apps: true }), req({}), req(null), REQ_NULL]) assert.equal(parseCodexProbeOutput(out([r, APPS_WORK, ACC_OK])).error, null, r);
});

t("P6 업무 앱만 꺼 둔 사람은 목록이다(그 앱은 unknown) — external-policy 가 아니다", () => {
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, apps([...DEFAULT_APPS, app(SLACK, "Slack", false, false)]), ACC_OK])),
    { servers: [{ name: "Slack", status: "unknown" }], error: null });
});

t("P7 @@exit 없이 잘렸으면 답이 다 있어도 믿지 않는다(probe-output)", () => {
  assert.deepEqual(parseCodexProbeOutput(out(OK, null)), fail("probe-output"));
});

t("P8 답 하나가 빠지면 probe-output — 계정 · 요구사항 · 앱 목록 어느 것이든", () => {
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, APPS_WORK])), fail("probe-output"), "account/read 없음");
  assert.deepEqual(parseCodexProbeOutput(out([APPS_WORK, ACC_OK])), fail("probe-output"), "configRequirements/read 없음");
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, ACC_OK])), fail("probe-output"), "app/installed 없음");
});

t("P9 시작 표식이 없거나 빈 출력이면 probe-output", () => {
  assert.deepEqual(parseCodexProbeOutput(""), fail("probe-output"));
  assert.deepEqual(parseCodexProbeOutput(`${[ACC_OK, REQ_OK, APPS_WORK].join("\n")}\n@@exit 0\n`), fail("probe-output"));
});

t("P10 줄이 중간에 잘렸으면 그 답은 없는 것이다(probe-output)", () => {
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, ACC_OK, APPS_WORK.slice(0, 80)])), fail("probe-output"));
});

t("P11 로그인이 없으면 not-logged-in — app/installed 의 빈 목록을 «연결한 앱이 없다» 로 읽지 않는다(실측 모양)", () => {
  assert.deepEqual(parseCodexProbeOutput(out([ACC_NONE, apps([]), REQ_NULL])), fail("not-logged-in"));
});

t("P12 ChatGPT 로그인이 아니면 사유 — API 키 · 모르는 종류", () => {
  assert.deepEqual(parseCodexProbeOutput(out([acc({ type: "apiKey" }), REQ_NULL, apps(DEFAULT_APPS)])), fail("api-key-login"));
  assert.deepEqual(parseCodexProbeOutput(out([acc({ type: "something-new" }), REQ_NULL, apps(DEFAULT_APPS)])), fail("not-chatgpt-login"));
  assert.deepEqual(parseCodexProbeOutput(out([acc({}), REQ_NULL, apps(DEFAULT_APPS)])), fail("not-chatgpt-login"));
});

t("P13 갱신 실패 문장이면 login-expired — 어느 답에 실려 와도", () => {
  const used = "Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.";
  const expired = "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.";
  const other = "…because you have since logged out or signed in to another account. Please sign in again.";
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, err(4, used), ACC_OK])), fail("login-expired"));
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, err(4, expired), ACC_OK])), fail("login-expired"));
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, err(4, other), ACC_OK])), fail("login-expired"));
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, APPS_WORK, err(2, "Not logged in")])), fail("login-expired"));
  assert.deepEqual(parseCodexProbeOutput(out([err(3, expired), APPS_WORK, ACC_OK])), fail("login-expired"));
});

t("P14 그 밖의 오류 답은 사유 코드로만 — 목록으로 적지 않는다", () => {
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, err(4, "403 Forbidden"), ACC_OK])), fail("apps-check-failed"));
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, APPS_WORK, err(2, "internal error")])), fail("account-read-failed"));
});

t("P15 codex 가 시간 초과(124)로 끝나면 timeout · 다른 값이면 app-server-exit-N", () => {
  assert.deepEqual(parseCodexProbeOutput(out(OK, "124")), fail("timeout"));
  assert.deepEqual(parseCodexProbeOutput(out(OK, "1")), fail("app-server-exit-1"));
});

t("P16 요구사항이 오류 답이면(그 메서드를 모르는 codex) 요구사항 없이 목록을 본다", () => {
  assert.deepEqual(parseCodexProbeOutput(out([err(3, "Method not found"), APPS_WORK, ACC_OK])).servers?.map((s) => s.name), ["Slack", "Notion"]);
  //  그때도 «전부 꺼짐» 은 잡는다.
  const allOff = DEFAULT_APPS.map((a) => ({ ...a, enabled: false, callable: false }));
  assert.deepEqual(parseCodexProbeOutput(out([err(3, "Method not found"), apps(allOff), ACC_OK])), fail("external-policy"));
});

t("P17 서버가 보낸 요청(같은 id 에 method)과 두 번째 답은 고르지 않는다", () => {
  const serverRequest = line({ id: 4, method: "item/tool/requestUserInput", params: {} });
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, serverRequest, APPS_WORK, ACC_OK])).servers?.length, 2);
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, ACC_OK, serverRequest])), fail("probe-output"), "요청을 답으로 읽지 않는다");
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, APPS_WORK, apps([]), ACC_OK])).servers?.length, 2, "먼저 온 답");
});

t("P18 apps 가 배열이 아니면 probe-output(빈 목록으로 읽지 않는다)", () => {
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, line({ id: 4, result: {} }), ACC_OK])), fail("probe-output"));
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, line({ id: 4, result: { apps: null } }), ACC_OK])), fail("probe-output"));
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, APPS_WORK, line({ id: 2, result: null })])), fail("probe-output"));
  //  목록을 바로 준 꼴(옛 판의 기록)은 받는다.
  assert.deepEqual(parseCodexProbeOutput(out([REQ_OK, line({ id: 4, result: [app(SLACK, "Slack")] }), ACC_OK])), { servers: [{ name: "Slack", status: "connected" }], error: null });
});

t("P19 결과에 이메일 · 워크스페이스 · 사용자 id · 오류 문장이 실리지 않는다 — 지우지 않은 출력을 넣어도", () => {
  const leaky = `could not reach ${EMAIL} in ${WORKSPACE}`;
  for (const lines of [OK, [REQ_OK, apps(DEFAULT_APPS), ACC_OK], [REQ_OK, err(4, leaky), ACC_OK], [REQ_OK, APPS_WORK, err(2, leaky)], [ACC_NONE, apps([]), REQ_NULL]]) {
    const s = JSON.stringify(parseCodexProbeOutput(out(lines)));
    assert.ok(!s.includes("@"), s);
    for (const secret of [EMAIL, WORKSPACE, USER_ID, ACCOUNT_ID, "edu", "could not reach"]) assert.ok(!s.includes(secret), `${secret} · ${s}`);
  }
});

t("P20 사유 코드는 전부 기록 표의 모양 안이다 — 저장이 «failed» 로 접지 않는다", () => {
  const codes = new Set<string>();
  for (const o of [
    "@@nocli\n", "", out(OK, null), out(OK, "124"), out(OK, "7"), out([ACC_NONE, apps([]), REQ_NULL]), out([acc({ type: "apiKey" }), REQ_NULL, apps([])]),
    out([acc({ type: "x" }), REQ_NULL, apps([])]), out([REQ_OK, err(4, "refresh token has expired"), ACC_OK]), out([REQ_OK, err(4, "boom"), ACC_OK]),
    out([REQ_OK, APPS_WORK, err(2, "boom")]), out([req({ apps: false }), APPS_WORK, ACC_OK]),
  ]) codes.add(String(parseCodexProbeOutput(o).error));
  assert.deepEqual([...codes].sort(), ["account-read-failed", "api-key-login", "app-server-exit-7", "apps-check-failed", "external-policy", "login-expired",
    "no-cli", "not-chatgpt-login", "not-logged-in", "probe-output", "timeout"]);
  for (const c of codes) assert.equal(scanErrorCode(c), c, c);
});

t("자리 이름 — Claude 확인 자리와 다르다(한쪽 정리가 다른 쪽 러너를 죽이지 않게)", () => {
  assert.equal(CODEX_PROBE_SEAT_KEY, "ac-codex");
  assert.notEqual(CODEX_PROBE_SEAT_KEY, PROBE_SEAT_KEY);
});

// ── 실제 sh 로 돈다 ──────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ac-codex-probe-"));
const bin = path.join(tmp, "bin");
fs.mkdirSync(bin);
const log = path.join(tmp, "calls.log"), stdinLog = path.join(tmp, "stdin.log"), answers = path.join(tmp, "answers.jsonl");
//  가짜 codex — 받은 인자·env 를 적고, stdin 이 닫힐 때까지 읽어 적은 뒤(진짜 app-server 가 그때 끝난다), 준비된 답을 **지우지 않은 채** 낸다.
fs.writeFileSync(path.join(bin, "codex"), [
  "#!/bin/sh",
  `{ echo "ARGS=$*"; echo "OPENAI=\${OPENAI_API_KEY-unset}"; echo "CODEXKEY=\${CODEX_API_KEY-unset}"; echo "CODEXHOME=\${CODEX_HOME-unset}";`,
  `  echo "LIVELY_OFF=\${LIVELY_OFF-unset}"; echo "HOOKS_OFF=\${LIVELY_HOOKS_OFF-unset}"; echo "HOME=$HOME"; } >> "$PROBE_LOG"`,
  `cat > "$PROBE_STDIN"`,
  `echo "noise on stderr ${EMAIL}" >&2`,
  `cat "$PROBE_ANSWERS"`,
  `exit \${FAKE_EXIT:-0}`,
].join("\n"), { mode: 0o755 });
const LEAKY_NOTE = line({ method: "warning", params: { message: `signed in as ${EMAIL}` } });
fs.writeFileSync(answers, `${[INIT, NOTE_REMOTE, REQ_OK, APPS_WORK, NOTE_ACCOUNT, LEAKY_NOTE, ACC_OK].join("\n")}\n`);
const runScript = (home: string, pathEnv: string, extra: Record<string, string> = {}) => spawnSync("/bin/sh", ["-c", codexProbeScript(home, 0)], {   // 절대 경로 — X3 은 PATH 를 비운다
  encoding: "utf8",
  env: {
    ...extra, PATH: pathEnv, PROBE_LOG: log, PROBE_STDIN: stdinLog, PROBE_ANSWERS: answers,
    OPENAI_API_KEY: "leak-openai", CODEX_API_KEY: "leak-codex", CODEX_HOME: "/somewhere/else/.codex",
  },
});
const logged = (k: string): string[] => fs.readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith(`${k}=`));

t("X0 ★ 스크립트는 dash 에서도 문법이 선다 — `$((` 가 없고(산술 확장으로 읽힌다) · dash 가 있으면 문법 검사를 통과한다", () => {
  const script = codexProbeScript("/home/o x", 0);
  assert.equal(script.includes("$(("), false, "★ `$((` 가 있다 — 우분투의 /bin/sh(dash)가 산술 확장으로 읽어 «Missing '))'» 로 죽는다(매니지드에서 확인이 늘 실패한다)");
  for (const sh of ["/bin/dash", "/usr/bin/dash"]) {
    if (!fs.existsSync(sh)) continue;
    const r = spawnSync(sh, ["-n"], { input: script, encoding: "utf8" });
    assert.equal(r.status, 0, `★ ${sh} -n 이 문법 오류를 냈다: ${String(r.stderr).trim().slice(0, 200)}`);
  }
});
t("X1 실제 sh — 가짜 codex 는 토큰 env · CODEX_HOME 을 못 보고, 훅은 꺼지고, HOME 은 준 홈이며, «앱 켬» 덮어쓰기로 app-server 를 띄워 다섯 줄을 차례로 받는다", () => {
  fs.rmSync(log, { force: true });
  const home = path.join(tmp, "home");
  const r = runScript(home, `${bin}:/usr/bin:/bin`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(logged("ARGS"), ["ARGS=-c features.apps=true -c apps._default.enabled=true app-server"]);
  for (const k of ["OPENAI", "CODEXKEY", "CODEXHOME"]) assert.deepEqual(logged(k), [`${k}=unset`], `${k} 가 새어 들어갔다`);
  assert.deepEqual(logged("LIVELY_OFF"), ["LIVELY_OFF=1"]);
  assert.deepEqual(logged("HOOKS_OFF"), ["HOOKS_OFF=1"]);
  assert.deepEqual(logged("HOME"), [`HOME=${home}`]);
  const sent = fs.readFileSync(stdinLog, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { id?: number; method: string; params?: Record<string, unknown> });
  assert.deepEqual(sent.map((m) => [m.id ?? null, m.method]), [
    [1, "initialize"], [null, "initialized"], [2, "account/read"], [3, "configRequirements/read"], [4, "app/installed"],
  ]);
  assert.equal(sent[4].params?.forceRefresh, true, "캐시가 아니라 지금 목록");
  assert.equal(sent[2].params?.refreshToken, false, "로그인 파일을 읽기만 한다");
  assert.deepEqual(parseCodexProbeOutput(r.stdout), { servers: [{ name: "Slack", status: "connected" }, { name: "Notion", status: "unknown" }], error: null });
  assert.ok(codexProbeScript(home).includes(`sleep ${CODEX_PROBE_WAIT_S})`), "기본 대기 창");
});

t("X2 건너온 글자에 이메일 · 워크스페이스 이름 · 사용자 id · 계정 id 가 없다 — 칸 값도, 다른 줄에 섞인 메일도", () => {
  const r = runScript(path.join(tmp, "home"), `${bin}:/usr/bin:/bin`);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('"planType":"edu"'), "가짜 codex 의 답이 건너오지 않았다(관측 장치 배선)");
  for (const secret of [EMAIL, WORKSPACE, USER_ID, ACCOUNT_ID]) assert.ok(!r.stdout.includes(secret), `${secret} 가 건너왔다`);
  //  표식(@@codex · @@exit)을 뺀 본문에는 @ 가 한 글자도 없다.
  const body = r.stdout.split("\n").filter((l) => !/^@@(codex|exit \d+)$/.test(l)).join("\n");
  assert.ok(!body.includes("@"), body);
  for (const k of ["email", "workspaceName", "userId", "chatgptAccountId"]) assert.ok(body.includes(`"${k}":null`), `${k} 칸이 null 이 아니다`);
  assert.ok(!r.stderr.includes(EMAIL) && !r.stdout.includes("noise on stderr"), "codex 의 stderr 는 버린다");
});

t("X3 PATH 에 codex 가 없으면 no-cli(아무것도 안 부른다)", () => {
  fs.rmSync(log, { force: true });
  const empty = path.join(tmp, "empty");
  fs.mkdirSync(empty, { recursive: true });
  const r = runScript(path.join(tmp, "home"), empty);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(parseCodexProbeOutput(r.stdout), fail("no-cli"));
  assert.ok(!fs.existsSync(log), "codex 가 없는데 무언가 불렸다");
});

t("X4 홈 경로에 작은따옴표가 있어도 HOME 이 그대로 넘어간다", () => {
  fs.rmSync(log, { force: true });
  const home = path.join(tmp, "it's home");
  const r = runScript(home, `${bin}:/usr/bin:/bin`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(logged("HOME"), [`HOME=${home}`]);
});

t("X5 codex 가 0 이 아닌 값으로 끝나면 그 값이 @@exit 에 실린다 — 답이 다 있어도 목록으로 읽지 않는다", () => {
  const r = runScript(path.join(tmp, "home"), `${bin}:/usr/bin:/bin`, { FAKE_EXIT: "124" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^@@exit 124$/m);
  assert.deepEqual(parseCodexProbeOutput(r.stdout), fail("timeout"));
  const r3 = runScript(path.join(tmp, "home"), `${bin}:/usr/bin:/bin`, { FAKE_EXIT: "3" });
  assert.deepEqual(parseCodexProbeOutput(r3.stdout), fail("app-server-exit-3"));
});

t("X6 timeout 이 있는 자리면 codex 를 그것으로 감싼다(60초)", () => {
  fs.rmSync(log, { force: true });
  const tbin = path.join(tmp, "tbin");
  fs.mkdirSync(tbin);
  fs.writeFileSync(path.join(tbin, "timeout"), `#!/bin/sh\necho "TIMEOUT=$1" >> "$PROBE_LOG"\nshift\nexec "$@"\n`, { mode: 0o755 });
  const r = runScript(path.join(tmp, "home"), `${tbin}:${bin}:/usr/bin:/bin`);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(logged("TIMEOUT"), ["TIMEOUT=60"]);
  assert.equal(logged("ARGS").length, 1, "codex 는 한 번만");
  assert.equal(parseCodexProbeOutput(r.stdout).servers?.length, 2);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed`);
