// 팀 랜딩 온보딩 도구(org_team_onboarding_run · #6584)의 계약 — 계정 서버 · DB · 기록 서비스 · 다리 · 슬랙을 갈아 끼워 잰다.
//  실행: npm run build && node --test dist/capabilities/team-onboarding.test.js      (진짜 DB 로 도는 끝단은 team-onboarding.pg-test.mjs)
//
//  이게 틀리면: 표시가 없는 워크스페이스에서 에이전트 스위치가 켜지고 에이전트가 판정 없이 확정되거나, 관리자가 아닌 사람 · 앱 · 에이전트가 이 길을 타거나,
//   끝난 온보딩이 다시 돌거나, 첫 인사가 팀 채널에 두 번 올라가거나, 부르는 세션의 AI 가 에이전트의 손발 · 요청 관계를 넓혀 적는다.
//
//  사양 엣지 표(행 = 시험 하나 이상)
//   문
//   G1 표시 없음 → 403 team_onboarding_off · 관리자가 불러도 · 아무것도 하지 않는다(스위치 · 에이전트 · 다리 · 인사 · 기록 쓰기 0건)
//   G2 관리자 아님 403 · 앱의 자격 403 · 에이전트의 작업 토큰 403 · 신원 없음 401 → 아무것도 하지 않는다
//   G3 이미 끝남 → 409 already_done · 아무것도 하지 않는다(인사가 다시 올라가지 않는다)
//   G4 입력 — 동의 없음(없음 · false) 400 + 안내 글 · 채널 꼴(이름 · DM · 빈 값) 400 · 예시 수(2 · 4) · 길이 초과 400 → 아무것도 하지 않는다
//   G5 다른 입력을 받지 않는다 — 에이전트 정의 · 다리 모양을 주면 REST 는 400 이고 도구 목록의 스키마는 모르는 이름을 거절한다
//   걸음
//   R1 처음 부름 — 넷이 차례로 done · done:true · 인사 한 번 · 끝 표시 · 감사 한 줄 · 에이전트 정의와 다리 모양은 코드의 기본값
//   R2 스위치를 켜지 못함 → 그 걸음 failed · 뒤는 pending · 끝나지 않음
//   R3 에이전트가 바로 확정되지 않음 → failed · 다리와 인사는 하지 않는다 / 이미 있으면 새로 만들지 않는다 / 멈춘 에이전트면 failed
//   R4 다리 실패(토큰 칸이 빔) → failed 와 토큰 저장 안내 · 다시 부르면 끝난 걸음(스위치 · 에이전트)은 다시 하지 않고 다리부터
//   R4b 같은 id 의 다른 다리(앱으로 넘기는 다리)가 있으면 덮지 않는다 / 이미 바라는 모양이면 다시 저장하지 않는다
//   R5 에이전트가 답할 실행 계정이 없음 → 인사 failed · 글을 올리지 않고 자리도 잡지 않는다 · 계정이 생긴 뒤 다시 부르면 올린다
//   R6 슬랙이 거절(봇이 채널에 없음) → failed · 자리를 놓는다 · 다시 부르면 올린다(합쳐서 한 번)
//   R7 슬랙의 답을 못 받음 → unknown · 자리를 쥔다 · 다시 부르면 (a) 채널에 있으면 확인만 (b) 없고 2분 안이면 기다림 (c) 없고 정확히 2분이면 다시 올림
//   R8 다른 호출이 자리를 먼저 잡음 → unknown · 올리지 않는다
//   R9 인사는 올라갔는데 끝 표시만 없음 → 다시 올리지 않고 끝낸다
//   R10 예시 — 주면 그 세 줄 · 안 주면 기본 세 줄 · 인사는 자기소개 한 줄과 «시켜 보세요» 세 줄
//   R11 한 일이 없는 호출(첫 걸음 실패)은 감사 기록을 남기지 않는다 · 한 일이 있으면 누가 무엇을 했나 남는다(토큰 없음)
//   보기 · 배선
//   V1 한눈 보기 — 표시 없음이면 { on:false } 뿐(진행 기록을 읽지 않는다) · 켜짐이면 관리자만 can_run · 끝나면 can_run 거짓
//   W1 등록부 — 관리자 권한 · 세션 도구 · 모르는 입력 거절 · 권한 표 admin · 표시가 없으면 세션의 도구 목록에서 빠진다
//   P1 기본값 — 손발은 지식 읽기뿐 · 요청 관계는 구성원 전체와 바깥 사람 · 다리는 소켓 · 에이전트만 · 멘션과 DM · 바깥 사람 켬 · 넘길 앱 없음
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  makeTeamOnboardingCapability, teamOnboardingView, bridgeReady, GREETING_PENDING_MS, TEAM_ONBOARDING_TOOL,
  type OnboardingAgent, type TeamOnboardingDeps, type StepResult,
  teamSurveyDeps, TEAM_SURVEY_CHOICES, TEAM_SURVEY_KEY,
} from "./team-onboarding.js";
import { registry } from "./index.js";
import { CAPABILITY_PERMISSIONS } from "./permission-map.js";
import { gatedOffToolNames } from "../mcp/mcp-surface.js";
import { setTeamOnboardingFlagForTest } from "../org/team-onboarding/flag.js";
import { teamOnboardingStateOf, type TeamOnboardingState } from "../org/team-onboarding/state.js";
import {
  TEAM_AGENT_KEY, TEAM_AGENT_TOOLS, TEAM_BRIDGE_ID, DEFAULT_GREETING_EXAMPLES, GREETING_EXAMPLE_MAX,
  teamAgentDefinition, teamBridgeInput, greetingExamples, greetingText, greetingRefusal, isGreeting,
} from "../org/team-onboarding/plan.js";
import { normalizeBridgeInput } from "../org/bridge/input.js";
import { normalizeAgentRoutes, type AgentRoute } from "../org/bridge/agent-plan.js";
import type { BridgeRow } from "../org/bridge/plan.js";
import type { LivelyUser } from "../context.js";

const ADMIN = { userId: "boss", email: "b@example.invalid", scopes: ["items", "context", "memory", "admin"], projects: ["*"] } as unknown as LivelyUser;
const MEMBER = { userId: "mate", email: "m@example.invalid", scopes: ["items", "context", "memory"], projects: ["*"] } as unknown as LivelyUser;
const CH = "C0TEAM0001";
const OK_INPUT = { channel: CH, external_ack: true };
const BOT_TOKEN = ["xoxb", "1", "2", "faketokenfaketoken"].join("-");

/** 가짜 세계 — 진행 기록 · 스위치 · 에이전트 · 다리 · 슬랙 채널을 기억하고, 바깥으로 나간 호출을 센다. */
function world(o: Partial<{
  flag: boolean; state: Partial<TeamOnboardingState>; recordOn: boolean; agent: { key: string; name: string; stage: string; external?: boolean } | null; keyTaken: boolean; openStatus: string;
  tokens: boolean; apiKey: boolean; switchFails: boolean; defineStatus: string; slack: "ok" | "not_in_channel" | "throw"; otherBridge: boolean; claimLost: boolean;
}> = {}) {
  let now = Date.parse("2026-12-18T03:00:00.000Z");
  const w = {
    flag: o.flag ?? true,
    state: teamOnboardingStateOf(o.state ?? null),
    recordOn: o.recordOn ?? false,
    agent: (o.agent ? { ...o.agent, external: o.agent.external ?? true } : null) as OnboardingAgent | null,
    tokens: o.tokens ?? true, apiKey: o.apiKey ?? true, switchFails: o.switchFails ?? false, defineStatus: o.defineStatus ?? "applied",
    slack: o.slack ?? "ok" as "ok" | "not_in_channel" | "throw", claimLost: o.claimLost ?? false, dm: "ok" as "ok" | "unknown" | "throw",
    signup: null as string | null,
    bridge: (o.otherBridge ? { id: TEAM_BRIDGE_ID, transport: "slack_socket", app_id: "policy", route: "/api/x", enabled: true, agent_only: false, bot_token_ref: { owner: "gateway", kind: "k", scope_key: "x" } } : null) as BridgeRow | null,
    routes: [] as AgentRoute[],
    channelPosts: [] as Array<{ channel: string; text: string; ts: string }>,
    calls: { greet: [] as string[], flag: 0, readState: 0, switch: 0, define: [] as Array<Record<string, unknown>>, open: [] as string[], ensure: 0, asked: [] as string[], save: [] as Array<Record<string, unknown>>, post: 0, find: 0, audit: [] as Array<Record<string, unknown>>, stateWrites: 0, log: 0 },
    tick: (ms: number) => { now += ms; },
  };
  const d: TeamOnboardingDeps = {
    flagOn: async () => { w.calls.flag++; return w.flag; },
    readState: async () => { w.calls.readState++; return teamOnboardingStateOf(JSON.parse(JSON.stringify(w.state))); },
    patchState: async (p) => { w.calls.stateWrites++; Object.assign(w.state, p); },
    markStep: async (s, at) => { w.calls.stateWrites++; w.state.steps[s] = at; },
    claimGreeting: async (g) => { if (w.claimLost || w.state.greeting) return false; w.calls.stateWrites++; w.state.greeting = { channel: g.channel, claimed_at: g.at, ts: null, by: g.by }; return true; },
    releaseGreeting: async () => { w.calls.stateWrites++; w.state.greeting = null; },
    setGreetingTs: async (ts) => { w.calls.stateWrites++; if (w.state.greeting) w.state.greeting.ts = ts; },
    recordOn: async () => w.recordOn,
    switchRecordOn: async () => { w.calls.switch++; if (w.switchFails) throw new Error("DB 가 응답하지 않습니다"); const changed = !w.recordOn; w.recordOn = true; return { changed, app: "installed" }; },
    currentAgent: async () => w.agent,
    keyTaken: async () => o.keyTaken ?? false,
    ensureDefault: async () => { w.calls.ensure++; w.agent ??= { key: "liv", name: "리브", stage: "working", external: false }; return w.agent; },
    openExternal: async (a) => {
      w.calls.open.push(a.key);
      const status = o.openStatus ?? "applied";
      if (status === "applied" && w.agent) w.agent = { ...w.agent, external: true };
      return { status };
    },
    defineAgent: async (def) => {
      w.calls.define.push(def);
      if (w.defineStatus === "applied") w.agent = { key: String(def.key), name: String(def.name), stage: "learning", external: true };
      return { status: w.defineStatus, ...(w.defineStatus === "applied" ? {} : { note: "판정을 기다린다" }) };
    },
    managedSlack: async () => null,
    signupInstall: async (id, member) => !!w.signup && w.bridge?.id === id && w.signup === member,
    getBridge: async () => w.bridge,
    bridgeRoutes: async () => w.routes,
    saveBridge: async (raw, user) => {
      w.calls.save.push(raw);
      if (!w.tokens) throw new Error("app_token_ref — 금고 칸(slack_bridge_app:team)에 값이 없습니다. org_credential_set { kind: \"slack_bridge_app\", scope_key: \"team\", secret } 으로 먼저 넣으세요");
      const { agent_routes, ...rest } = raw;
      const b = normalizeBridgeInput(rest, null, user.userId);   // 진짜 판정을 지난다 — 넘길 앱 없는 다리가 저장 모양으로 받아들여지는지까지 본다
      w.bridge = { ...b, status: { connected: true }, created_at: null, updated_at: null, updated_by: user.userId } as BridgeRow;
      const n = normalizeAgentRoutes(agent_routes);
      assert.deepEqual(n.errors, [], "다리 경로 입력이 받는 꼴이다");
      w.routes = n.routes;
      return { row: w.bridge, created: true, warnings: ["에이전트 경로 1 — 바깥 사람 요청을 켰습니다"] };
    },
    bridgeConnected: async () => (w.bridge ? true : null),
    readSecret: async () => (w.tokens ? BOT_TOKEN : null),
    botUserId: async () => "U0BOT00001",
    postGreeting: async (_t, channel, text) => {
      w.calls.post++;
      if (w.slack === "throw") { w.channelPosts.push({ channel, text, ts: "1766026800.000100" }); throw new Error("timeout"); }   // 올라갔지만 답을 못 받은 경우
      if (w.slack === "not_in_channel") return { ok: false, ts: null, error: "not_in_channel" };
      const ts = `17660268${String(w.channelPosts.length).padStart(2, "0")}.000100`;
      w.channelPosts.push({ channel, text, ts });
      return { ok: true, ts, error: null };
    },
    findGreeting: async (_t, channel) => { w.calls.find++; return w.channelPosts.find((p) => p.channel === channel)?.ts ?? null; },
    greetInstaller: async (id) => { w.calls.greet.push(id); if (w.dm === "throw") throw new Error("channel_not_found"); return w.dm === "ok"; },
    cannotAnswer: async (key) => { w.calls.asked.push(key); return (w.apiKey ? null : "에이전트는 워크스페이스 API 키로 돕니다 — 지금은 등록된 키가 없어 답하지 못합니다"); },
    audit: async (before, after, actor, source) => { w.calls.audit.push({ before, after, actor, source }); },
    logCall: async () => { w.calls.log++; },
    now: () => new Date(now),
  };
  const cap = makeTeamOnboardingCapability(d);
  const run = (user: LivelyUser = ADMIN, input: Record<string, unknown> = OK_INPUT) =>
    cap.handler(input as never, user, { source: "mcp", session: "s-1" } as never) as Promise<{ done: boolean; steps: StepResult[]; next: string; bridge: { id: string; connected: boolean | null } | null; greeting: { channel: string; ts: string | null } | null }>;
  return { w, d, cap, run };
}
const statuses = (steps: StepResult[]): string => steps.map((s) => `${s.step}:${s.status}`).join(" ");
const rejects = async (p: Promise<unknown>, status: number, code?: string): Promise<Error> => {
  let err: unknown = null;
  try { await p; } catch (e) { err = e; }
  assert.ok(err, `${status} 로 거절돼야 하는데 지나갔다`);
  assert.equal((err as { status?: number }).status, status, `상태 ${status} 를 기대 — ${String((err as Error).message)}`);
  if (code) assert.equal(((err as { body?: { code?: string } }).body ?? {}).code, code);
  return err as Error;
};
/** 아무것도 하지 않았다 — 스위치 · 에이전트 · 다리 · 인사 · 기록 쓰기 · 감사가 0건. */
const nothingDone = (w: ReturnType<typeof world>["w"], what: string): void => {
  assert.equal(w.calls.switch, 0, `★ ${what} — 에이전트 스위치를 건드렸다`);
  assert.equal(w.calls.define.length, 0, `★ ${what} — 에이전트를 만들었다`);
  assert.equal(w.calls.save.length, 0, `★ ${what} — 다리를 저장했다`);
  assert.equal(w.calls.post, 0, `★ ${what} — 슬랙에 글을 올렸다`);
  assert.equal(w.calls.stateWrites, 0, `★ ${what} — 진행 기록을 썼다`);
  assert.equal(w.calls.audit.length, 0, `${what} — 감사 기록을 남겼다`);
};

// ── 문 ──
test("G1 표시 없음 — 관리자가 불러도 403 · 아무것도 하지 않는다", async () => {
  const { w, run } = world({ flag: false });
  await rejects(run(ADMIN), 403, "team_onboarding_off");
  assert.equal(w.calls.flag, 1, "G1 표시를 실제로 물었다(배선)");
  nothingDone(w, "G1 표시 없음");
  assert.equal(w.recordOn, false); assert.equal(w.agent, null); assert.equal(w.bridge, null);
});

test("G2 관리자 아님 · 앱의 자격 · 에이전트의 작업 토큰 · 신원 없음 — 거절 · 아무것도 하지 않는다", async () => {
  let x = world();
  await rejects(x.run(MEMBER), 403, "not_admin"); nothingDone(x.w, "G2 관리자 아님");
  x = world();
  await rejects(x.run({ ...ADMIN, appId: "some-app" } as LivelyUser), 403, "app_principal"); nothingDone(x.w, "G2 앱의 자격");
  x = world();
  await rejects(x.run({ ...ADMIN, appServer: true } as LivelyUser), 403, "app_principal"); nothingDone(x.w, "G2 앱 서버");
  x = world();
  await rejects(x.run({ ...ADMIN, toolCeiling: ["knowledge_search"] } as LivelyUser), 403, "agent_job"); nothingDone(x.w, "G2 에이전트의 작업 토큰");
  x = world();
  await rejects(x.run({ ...ADMIN, toolCeiling: [] } as unknown as LivelyUser), 403, "agent_job"); nothingDone(x.w, "G2 빈 도구 상한도 작업 토큰이다");
  x = world();
  await rejects(x.run({ scopes: ["admin"] } as unknown as LivelyUser), 401); nothingDone(x.w, "G2 신원 없음");
});

test("G3 이미 끝남 — 409 · 인사가 다시 올라가지 않는다", async () => {
  const { w, run } = world({ state: { done_at: "2026-12-18T02:00:00.000Z", done_by: "boss", agent_key: TEAM_AGENT_KEY, bridge_id: TEAM_BRIDGE_ID,
    steps: { agent_record: "t", agent: "t", bridge: "t", greeting: "t" }, greeting: { channel: CH, claimed_at: "t", ts: "1.1", by: "boss" } } as never });
  const e = await rejects(run(ADMIN), 409, "already_done");
  assert.match(e.message, /이미 끝났습니다/);
  nothingDone(w, "G3 이미 끝남");
});

test("G4 입력 — 동의 · 채널 꼴 · 예시 수와 길이", async () => {
  for (const [what, input] of [
    ["동의 없음", { channel: CH }], ["동의 false", { channel: CH, external_ack: false }], ["동의가 글자", { channel: CH, external_ack: "true" }],
  ] as const) {
    const { w, run } = world();
    const e = await rejects(run(ADMIN, input as Record<string, unknown>), 400, "external_ack_required");
    assert.match(e.message, /가입하지 않은/, `G4 ${what} — 사람에게 전할 안내가 온다`);
    nothingDone(w, `G4 ${what}`);
  }
  for (const channel of ["#general", "general", "", "D0DIRECT01", "U0USER0001", "c0lower001"]) {
    const { w, run } = world();
    await rejects(run(ADMIN, { channel, external_ack: true }), 400); nothingDone(w, `G4 채널 '${channel}'`);
  }
  for (const [what, examples] of [["둘", ["하나", "둘둘"]], ["넷", ["가가", "나나", "다다", "라라"]], ["길이 초과", ["가".repeat(GREETING_EXAMPLE_MAX + 1), "나나", "다다"]], ["빈 줄", ["가가", "  ", "다다"]], ["글이 아님", ["가가", 3, "다다"]]] as const) {
    const { w, run } = world();
    await rejects(run(ADMIN, { ...OK_INPUT, examples }), 400); nothingDone(w, `G4 예시 ${what}`);
  }
  assert.equal(greetingExamples(["가".repeat(GREETING_EXAMPLE_MAX), "나나", "다다"]).ok, true, "G4 정확히 상한 길이는 받는다");
});

test("G5 다른 입력을 받지 않는다 — 에이전트 정의 · 다리 모양", async () => {
  const cap = registry.get(TEAM_ONBOARDING_TOOL)!;
  assert.deepEqual(Object.keys(cap.input).sort(), ["channel", "examples", "external_ack"], "G5 입력은 셋뿐");
  assert.equal(cap.strictInput, true, "G5 세션 도구는 모르는 이름을 거절한다");
  const mount = (cap.expose.rest as unknown as Array<{ parse: (req: { body?: unknown }) => unknown }>)[0]!;
  for (const extra of [{ tools: ["knowledge_save"] }, { agent: { key: "evil", tools: ["org_member_upsert"] } }, { requesters: [{ kind: "all" }] }, { name: "다른 이름" }, { instructions_md: "…" }, { agent_routes: [] }, { app_id: "x" }, { bridge: "other" }]) {
    assert.throws(() => mount.parse({ body: { ...OK_INPUT, ...extra } }), (e: unknown) => (e as { status?: number }).status === 400, `★ G5 ${Object.keys(extra)[0]} 를 받았다`);
  }
  assert.deepEqual(mount.parse({ body: OK_INPUT }), OK_INPUT, "G5 바른 입력은 그대로");
  //  핸들러에 직접 다른 칸을 밀어 넣어도 에이전트 정의는 코드의 기본값이다.
  const { w, run } = world();
  await run(ADMIN, { ...OK_INPUT, tools: ["knowledge_save"], requesters: [{ kind: "member", id: "x" }], name: "다른 이름" });
  assert.deepEqual(w.calls.define[0], teamAgentDefinition("boss"), "★ G5 입력이 에이전트 정의에 섞였다");
});

// ── 걸음 ──
function withManagedSlack() {
  const x = world();
  x.d.managedSlack = async () => ({ teamId: "T12345", teamName: "테스트팀", ready: true });
  return x;
}

test("M0 통합 설치는 관리자의 새 연결에서만 제안한다", async () => {
  const { d } = withManagedSlack();
  const before = { relay: process.env.SLACK_AGENT_RELAY_URL, unified: process.env.SLACK_UNIFIED_APP };
  try {
    process.env.SLACK_AGENT_RELAY_URL = "https://cp.example/oauth/slack-agent/start";
    process.env.SLACK_UNIFIED_APP = "1";
    const v = await teamOnboardingView(ADMIN, d);
    assert.ok(v.on && v.slack_app.unified && v.slack_app.name === "Lively");
    const m = await teamOnboardingView(MEMBER, d);
    assert.ok(!m.on || !m.slack_app.unified);
    delete process.env.SLACK_UNIFIED_APP;
    const off = await teamOnboardingView(ADMIN, d);
    assert.ok(off.on && !off.slack_app.unified);
  } finally {
    if (before.relay === undefined) delete process.env.SLACK_AGENT_RELAY_URL;
    else process.env.SLACK_AGENT_RELAY_URL = before.relay;
    if (before.unified === undefined) delete process.env.SLACK_UNIFIED_APP;
    else process.env.SLACK_UNIFIED_APP = before.unified;
  }
});

test("M1 대화용 앱 설치 대기 중에는 새 봇을 만들거나 첫 인사를 올리지 않는다", async () => {
  const { w, d, run } = withManagedSlack();
  const v = await teamOnboardingView(ADMIN, d);
  assert.ok(v.on && !v.slack_app.create_url && v.slack_app.install_tool === "org_messenger_install");
  assert.deepEqual(v.bridge.token_targets, []);
  await rejects(run(), 409);
  assert.deepEqual([w.calls.save.length, w.calls.post, w.calls.switch], [0, 0, 0]);
});

function relayBridge(): BridgeRow {
  return { id: "liv-t12345", enabled: true, transport: "slack_http", agent_only: true, app_id: "",
    slack_app: { mode: "relay", team_id: "T12345", app_id: "A12345", bot_user_id: "U12345", bot_id: "B12345", signing_secret_ref: null },
    bot_token_ref: { owner: "gateway", kind: "slack_bridge_bot", scope_key: "liv-t12345" },
    conversation: { enabled: true, colleagues: true, thread_replies: "requester" } } as BridgeRow;
}

test("M2 같은 팀의 대화용 앱이 있으면 기존 봇 하나로 고른 채널에 인사한다", async () => {
  const { w, d, run } = withManagedSlack();
  w.bridge = relayBridge();
  const v = await teamOnboardingView(ADMIN, d);
  assert.ok(v.on && v.slack_app.installed && !v.slack_app.create_url && !v.slack_app.install_tool);
  const r = await run();
  assert.ok(r.done);
  assert.deepEqual([r.bridge?.id, w.state.bridge_id, w.calls.save, w.calls.post], ["liv-t12345", "liv-t12345", [], 1]);
  const after = await teamOnboardingView(ADMIN, d);
  assert.deepEqual([v.chat_url, after.on && after.chat_url], [null, "https://slack.com/app_redirect?app=A12345&team=T12345"], "★ M2 끝난 뒤 리브와의 대화 주소를 주지 않는다");
  d.getBridge = async () => { throw new Error("db"); };
  const down = await teamOnboardingView(ADMIN, d);
  assert.equal(down.on && down.chat_url, null, "M2 주소를 못 읽어도 상태는 답한다");
  await rejects(run(), 409);
  assert.equal(w.calls.post, 1);
});

test("M2s 가입하며 앱을 추가한 사람에게만 signup 을 알린다 — 설치 전 · 이 창에서 설치 · 다른 관리자의 설치에는 없다", async () => {
  const signup = async (w: { signup: string | null }, d: TeamOnboardingDeps, by: string | null) => { w.signup = by; const v = await teamOnboardingView(ADMIN, d); assert.ok(v.on); return v.slack_app.signup; };
  const { w, d } = withManagedSlack();
  assert.equal(await signup(w, d, ADMIN.userId), undefined, "M2s 아직 설치되지 않았다");
  w.bridge = relayBridge();
  assert.equal(await signup(w, d, ADMIN.userId), true, "★ M2s 가입하며 추가한 설치를 알리지 않는다");
  assert.equal(await signup(w, d, null), undefined, "★ M2s 종전 설치의 답이 달라졌다");
  assert.equal(await signup(w, d, "someone"), undefined, "M2s 다른 사람의 설치다");
  d.signupInstall = async () => { throw new Error("db"); };
  assert.equal(await signup(w, d, ADMIN.userId), undefined, "M2s 못 읽으면 종전 답이다");
});

// (#6584 · 원준 2026-12-22 «슬랙 앱 추가만 하는 걸로») 라이블리 슬랙 앱을 설치했으면 채널 없이 끝난다 — 인사는 설치한 사람의 DM 한 번.
const NO_CHANNEL = { external_ack: true };
test("M2b 채널 없이 부르면 채널에 올리지 않고 설치한 사람에게 DM 으로 인사하고 끝난다", async () => {
  const { w, d, run } = withManagedSlack();
  w.bridge = { ...relayBridge(), conversation: { enabled: true, colleagues: false, thread_replies: "requester" } } as BridgeRow;
  d.saveBridge = async (raw) => {
    w.calls.save.push(raw);
    w.bridge = { ...w.bridge!, conversation: raw.conversation as BridgeRow["conversation"] };
    return { row: w.bridge, created: false, warnings: [] };
  };
  const r = await run(ADMIN, NO_CHANNEL);
  assert.ok(r.done, "★ M2b 앱 추가만으로 끝나지 않는다");
  assert.equal(statuses(r.steps), "agent_record:done agent:done bridge:done greeting:done");
  assert.deepEqual([w.calls.post, w.calls.greet, r.greeting, w.state.greeting], [0, ["liv-t12345"], null, null], "★ M2b 채널에 올렸거나 DM 을 보내지 않았다");
  assert.ok(w.state.steps.greeting && w.state.done_at);
  assert.deepEqual(w.calls.save.map((s) => (s.conversation as { colleagues?: boolean }).colleagues), [true], "M2b 동의 뒤 바깥 사람 요청을 켠다");
  await rejects(run(ADMIN, NO_CHANNEL), 409, "already_done");
  assert.equal(w.calls.greet.length, 1, "★ M2b 인사가 두 번 갔다");
});
test("M2c 리브가 아직 답할 수 없어도 · DM 을 못 보내도 앱 추가로 끝난다(인사가 온보딩을 막지 않는다)", async () => {
  for (const dm of ["ok", "unknown", "throw"] as const) {
    const { w, run } = withManagedSlack();
    w.bridge = relayBridge(); w.apiKey = false; w.dm = dm;
    const r = await run(ADMIN, NO_CHANNEL);
    assert.ok(r.done, `★ M2c(${dm}) 끝나지 않았다 — ${statuses(r.steps)}`);
    assert.deepEqual([w.calls.post, w.calls.greet.length, w.calls.asked.length], [0, 1, 0]);
    assert.equal(!!r.steps[3]?.warnings, dm !== "ok", `M2c(${dm}) 못 보낸 것을 알린다`);
  }
});
test("M2d 인사를 보내다 끊긴 뒤 다시 불려도 DM 이 두 번 가지 않는다", async () => {
  const { w, run } = withManagedSlack();
  w.bridge = relayBridge();
  w.state.steps.greeting = "2026-12-18T02:59:00.000Z";
  const r = await run(ADMIN, NO_CHANNEL);
  assert.ok(r.done);
  assert.deepEqual([w.calls.greet.length, w.calls.post, r.steps[3]?.status], [0, 0, "skipped"]);
});
test("M2e 채널 없는 호출은 라이블리 슬랙 앱을 설치했을 때만 된다 · 동의 없이는 안 된다 · 채널을 주면 종전대로 채널에 올린다", async () => {
  const own = world();
  await rejects(own.run(ADMIN, NO_CHANNEL), 400);
  nothingDone(own.w, "M2e 개별 앱인데 채널 없이");
  const wait = withManagedSlack();
  await rejects(wait.run(ADMIN, NO_CHANNEL), 409);
  nothingDone(wait.w, "M2e 설치 전인데 채널 없이");
  const noAck = withManagedSlack(); noAck.w.bridge = relayBridge();
  await rejects(noAck.run(ADMIN, { external_ack: false }), 400, "external_ack_required");
  nothingDone(noAck.w, "M2e 동의 없이");
  const withCh = withManagedSlack(); withCh.w.bridge = relayBridge();
  const r = await withCh.run();
  assert.deepEqual([r.done, withCh.w.calls.post, withCh.w.calls.greet.length], [true, 1, 0]);
});

test("M3 팀 불일치·꺼진 대화·실행 불가·다른 봇은 별도 설치로 우회하지 않는다", async () => {
  for (const condition of ["team", "off", "runtime", "id", "secret", "disabled", "direct"]) {
    const { w, d, run } = withManagedSlack();
    w.bridge = relayBridge();
    if (condition === "team") w.bridge.slack_app!.team_id = "T99999";
    if (condition === "off") w.bridge.conversation.enabled = false;
    if (condition === "runtime") d.managedSlack = async () => ({ teamId: "T12345", teamName: null, ready: false });
    if (condition === "id") w.bridge.id = "other";
    if (condition === "secret") w.bridge.bot_token_ref!.scope_key = "other";
    if (condition === "disabled") w.bridge.enabled = false;
    if (condition === "direct") w.bridge.slack_app!.mode = "direct";
    await rejects(run(), 409);
    assert.deepEqual([w.calls.save.length, w.calls.post, w.calls.switch], [0, 0, 0], condition);
  }
});

test("M4 진행 중인 개별 봇 설치를 다른 앱으로 바꾸지 않는다", async () => {
  const { w, d, run } = withManagedSlack();
  w.state.bridge_id = TEAM_BRIDGE_ID;
  const v = await teamOnboardingView(ADMIN, d);
  assert.ok(v.on && v.slack_app.create_url);
  const r = await run();
  assert.equal(r.bridge?.id, TEAM_BRIDGE_ID);
});

test("M5 동의한 뒤에만 새 대화 앱의 동료 요청을 켜고 기존 대화 설정을 지킨다", async () => {
  const { w, d, run } = withManagedSlack();
  w.bridge = { ...relayBridge(), conversation: { enabled: true, colleagues: false, thread_replies: "mention" } };
  d.saveBridge = async (raw) => {
    w.calls.save.push(raw);
    return { row: { ...w.bridge!, conversation: raw.conversation as BridgeRow["conversation"] }, created: false, warnings: [] };
  };
  await rejects(run(ADMIN, { ...OK_INPUT, external_ack: false }), 400);
  assert.deepEqual(w.calls.save, []);
  const r = await run();
  assert.ok(r.done);
  assert.deepEqual(w.calls.save, [{ id: "liv-t12345", conversation: { enabled: true, colleagues: true, thread_replies: "mention" } }]);
});

test("M6 기존 연결이 꺼져 있으면 재설치로 임의로 켜지 않는다", async () => {
  const { w, d } = withManagedSlack();
  w.bridge = { ...relayBridge(), enabled: false };
  const v = await teamOnboardingView(ADMIN, d);
  assert.ok(v.on && !v.slack_app.installed && !v.slack_app.install_tool && !v.slack_app.create_url);
});

test("R1 처음 부름 — 넷이 차례로 · 인사 한 번 · 끝 표시 · 감사 한 줄", async () => {
  const { w, run } = world();
  const out = await run();
  assert.equal(statuses(out.steps), "agent_record:done agent:done bridge:done greeting:done");
  assert.equal(out.done, true);
  assert.equal(w.recordOn, true); assert.equal(w.calls.switch, 1);
  assert.deepEqual(w.calls.define, [teamAgentDefinition("boss")], "R1 에이전트는 코드의 기본값으로 · 책임자는 부른 관리자");
  assert.deepEqual(w.calls.save, [teamBridgeInput()], "R1 다리는 코드의 기본 모양으로");
  assert.equal(w.bridge!.app_id, "", "R1 넘길 앱 없는 다리가 저장 판정을 지났다");
  assert.equal(w.calls.post, 1, "R1 인사는 한 번");
  assert.equal(w.channelPosts[0]!.channel, CH);
  assert.ok(w.state.done_at, "R1 끝 표시"); assert.equal(w.state.done_by, "boss");
  assert.deepEqual(Object.keys(w.state.steps).sort(), ["agent", "agent_record", "bridge", "greeting"]);
  assert.equal(w.state.greeting!.ts, w.channelPosts[0]!.ts);
  assert.deepEqual(out.bridge, { id: TEAM_BRIDGE_ID, connected: true });
  assert.equal(w.calls.audit.length, 1, "R1 감사 한 줄");
  assert.equal(w.calls.audit[0]!.actor, "boss"); assert.equal(w.calls.audit[0]!.source, "mcp");
  //  끝난 뒤 다시 부르면 문에서 막힌다(인사가 다시 올라가지 않는다).
  await rejects(run(), 409, "already_done");
  assert.equal(w.calls.post, 1);
});

test("R2 스위치를 켜지 못함 — 그 걸음 failed · 뒤는 pending", async () => {
  const { w, run } = world({ switchFails: true });
  const out = await run();
  assert.equal(statuses(out.steps), "agent_record:failed agent:pending bridge:pending greeting:pending");
  assert.equal(out.done, false);
  assert.match(out.steps[0]!.reason!, /DB 가 응답하지 않습니다/);
  assert.equal(w.calls.define.length, 0); assert.equal(w.calls.save.length, 0); assert.equal(w.calls.post, 0);
  assert.equal(w.state.done_at, null);
});

test("R3 에이전트 — 확정되지 않으면 failed · 이미 있으면 새로 만들지 않는다 · 멈췄으면 failed", async () => {
  let x = world({ defineStatus: "proposed" });
  let out = await x.run();
  assert.equal(statuses(out.steps), "agent_record:done agent:failed bridge:pending greeting:pending");
  assert.match(out.steps[1]!.reason!, /바로 확정되지 않았습니다\(proposed/);
  assert.equal(x.w.calls.save.length, 0, "★ R3 확정되지 않은 에이전트로 다리를 만들었다"); assert.equal(x.w.calls.post, 0);
  assert.equal(x.w.state.steps.agent, undefined, "R3 끝난 걸음으로 적지 않는다");

  x = world({ agent: { key: TEAM_AGENT_KEY, name: "리브", stage: "working" } });
  out = await x.run();
  assert.equal(statuses(out.steps), "agent_record:done agent:skipped bridge:done greeting:done");
  assert.equal(x.w.calls.define.length, 0, "R3 이미 있는 에이전트를 다시 만들지 않는다");
  assert.equal(out.done, true);

  for (const stage of ["paused", "retired"]) {
    x = world({ agent: { key: TEAM_AGENT_KEY, name: "리브", stage } });
    out = await x.run();
    assert.equal(statuses(out.steps), "agent_record:done agent:failed bridge:pending greeting:pending", `R3 ${stage}`);
    assert.equal(x.w.calls.save.length, 0); assert.equal(x.w.calls.post, 0);
  }
});

test("R3b 기본 에이전트가 이미 있으면 새로 만들지 않는다 — 바깥 사람 요청만 더하고 다리 · 인사 · 실행 가능 판정이 모두 그 에이전트를 가리킨다", async () => {
  const { w, run } = world({ recordOn: true, agent: { key: "liv", name: "하루", stage: "working", external: false } });
  let out = await run();
  assert.equal(statuses(out.steps), "agent_record:done agent:done bridge:done greeting:done");
  assert.equal(w.calls.define.length, 0, "★ R3b 기본 에이전트가 있는데 하나 더 만들었다 — 둘이 함께 답한다");
  assert.deepEqual(w.calls.open, ["liv"]);
  assert.deepEqual(w.routes.map((r) => r.agent_key), ["liv", "liv"], "★ R3b 다리가 다른 에이전트로 간다");
  assert.deepEqual(w.calls.asked, ["liv"], "R3b 인사 전 검사가 다른 에이전트의 계정을 봤다");
  assert.match(w.channelPosts[0]!.text, /^안녕하세요, 오늘부터 함께 일하게 된 AI 팀원 하루예요/, "R3b 바꾼 이름으로 인사한다");
  assert.equal(w.state.agent_key, "liv");

  const again = world({ recordOn: true, agent: { key: "liv", name: "리브", stage: "working", external: true } });
  out = await again.run();
  assert.equal(statuses(out.steps), "agent_record:done agent:skipped bridge:done greeting:done");
  assert.equal(again.w.calls.open.length, 0, "R3b 이미 받는 에이전트를 다시 고치지 않는다");
});

test("R3c 온보딩의 key 를 사람이 만든 에이전트가 쓰고 있으면 그것을 건드리지 않고 기본 에이전트를 따로 세운다", async () => {
  const { w, run } = world({ keyTaken: true });
  const out = await run();
  assert.equal(statuses(out.steps), "agent_record:done agent:done bridge:done greeting:done");
  assert.equal(w.calls.define.length, 0, "★ R3c 사람이 만든 에이전트를 온보딩의 정의로 고치려 했다");
  assert.deepEqual(w.calls.open, ["liv"]);
  assert.equal(w.state.agent_key, "liv");
});

test("R3d 바깥 사람 요청을 켜지 못하면 거기서 멈춘다 — 다리 · 인사로 가지 않는다", async () => {
  const { w, run } = world({ recordOn: true, agent: { key: "liv", name: "리브", stage: "working", external: false }, openStatus: "proposed" });
  const out = await run();
  assert.equal(statuses(out.steps), "agent_record:done agent:failed bridge:pending greeting:pending");
  assert.equal(w.calls.save.length, 0); assert.equal(w.calls.post, 0); assert.equal(w.state.steps.agent, undefined);
});

test("R3e 새로 만들면 그 에이전트를 워크스페이스의 기본으로 정한다", async () => {
  const { w, run } = world();
  await run();
  assert.equal(w.calls.define.length, 1); assert.equal(w.calls.ensure, 1, "R3e 기본으로 정하지 않았다");
});

test("R4 다리 실패(토큰 칸이 빔) — 안내 · 다시 부르면 끝난 걸음은 건너뛴다", async () => {
  const { w, run } = world({ tokens: false });
  let out = await run();
  assert.equal(statuses(out.steps), "agent_record:done agent:done bridge:failed greeting:pending");
  assert.match(out.steps[2]!.reason!, /browser_capture_secret/, "R4 토큰을 어떻게 넣는지 알려 준다");
  assert.equal(out.done, false); assert.equal(w.calls.post, 0);
  assert.match(out.next, /bridge/);
  w.tokens = true;
  out = await run();
  assert.equal(statuses(out.steps), "agent_record:skipped agent:skipped bridge:done greeting:done");
  assert.equal(w.calls.switch, 1, "★ R4 끝난 걸음(스위치)을 다시 했다");
  assert.equal(w.calls.define.length, 1, "★ R4 끝난 걸음(에이전트)을 다시 했다");
  assert.equal(w.calls.post, 1); assert.equal(out.done, true);
  assert.equal(w.calls.audit.length, 2, "R4 한 일이 있는 호출마다 감사 한 줄");
});

test("R4b 같은 id 의 다른 다리는 덮지 않는다 · 이미 바라는 모양이면 다시 저장하지 않는다", async () => {
  let x = world({ otherBridge: true });
  let out = await x.run();
  assert.equal(statuses(out.steps), "agent_record:done agent:done bridge:failed greeting:pending");
  assert.equal(x.w.calls.save.length, 0, "★ R4b 남의 다리를 덮었다");
  assert.equal(x.w.bridge!.app_id, "policy");
  assert.equal(x.w.calls.post, 0);

  x = world();
  await x.run();                                   // 한 번 끝까지 — 다리가 섰다
  const ready = x.w.bridge!, routes = x.w.routes;
  assert.equal(bridgeReady(ready, routes), true);
  const y = world({ state: { steps: { agent_record: "t", agent: "t" }, agent_key: TEAM_AGENT_KEY } as never, recordOn: true, agent: { key: TEAM_AGENT_KEY, name: "리브", stage: "learning" } });
  y.w.bridge = ready; y.w.routes = routes;
  out = await y.run();
  assert.equal(statuses(out.steps), "agent_record:skipped agent:skipped bridge:skipped greeting:done");
  assert.equal(y.w.calls.save.length, 0, "R4b 선 다리를 다시 저장하지 않는다");
  //  바라는 모양이 아니면(경로가 하나뿐 · 바깥 사람 꺼짐 · 다리가 꺼짐 · 앱으로도 넘김) 준비된 것이 아니다.
  assert.equal(bridgeReady(ready, routes.filter((r) => r.match.on === "mention")), false);
  assert.equal(bridgeReady(ready, routes.map((r) => ({ ...r, external: false }))), false);
  assert.equal(bridgeReady(ready, routes.map((r) => ({ ...r, agent_key: "other" }))), false);
  assert.equal(bridgeReady({ ...ready, enabled: false }, routes), false);
  assert.equal(bridgeReady({ ...ready, agent_only: false }, routes), false);
  assert.equal(bridgeReady(null, routes), false);
});

test("R5 답할 실행 계정이 없음 — 인사를 올리지 않는다 · 생긴 뒤 다시 부르면 올린다", async () => {
  const { w, run } = world({ apiKey: false });
  let out = await run();
  assert.equal(statuses(out.steps), "agent_record:done agent:done bridge:done greeting:failed");
  assert.match(out.steps[3]!.reason!, /워크스페이스 API 키/);
  assert.equal(w.calls.post, 0, "★ R5 답하지 못하는 에이전트의 인사를 올렸다");
  assert.equal(w.state.greeting, null, "R5 자리도 잡지 않는다");
  assert.equal(out.done, false); assert.equal(w.state.done_at, null);
  w.apiKey = true;
  out = await run();
  assert.equal(statuses(out.steps), "agent_record:skipped agent:skipped bridge:skipped greeting:done");
  assert.equal(w.calls.post, 1); assert.equal(out.done, true);
});

test("R6 슬랙이 거절 — 자리를 놓고 · 다시 부르면 올린다(합쳐서 한 번)", async () => {
  const { w, run } = world({ slack: "not_in_channel" });
  let out = await run();
  assert.equal(statuses(out.steps), "agent_record:done agent:done bridge:done greeting:failed");
  assert.match(out.steps[3]!.reason!, /초대/);
  assert.equal(w.state.greeting, null, "R6 거절이면 자리를 놓는다");
  assert.equal(w.channelPosts.length, 0);
  w.slack = "ok";
  out = await run();
  assert.equal(out.done, true);
  assert.equal(w.channelPosts.length, 1, "R6 채널에 인사는 하나");
});

test("R7 슬랙의 답을 못 받음 — 자리를 쥐고 · 다시 부르면 채널을 확인한다", async () => {
  // (a) 실은 올라갔다 → 다시 부르면 확인만 하고 끝낸다
  let x = world({ slack: "throw" });
  let out = await x.run();
  assert.equal(statuses(out.steps), "agent_record:done agent:done bridge:done greeting:unknown");
  assert.equal(out.done, false);
  assert.ok(x.w.state.greeting && !x.w.state.greeting.ts, "R7 자리를 쥔 채다");
  x.w.slack = "ok";
  out = await x.run();
  assert.equal(statuses(out.steps), "agent_record:skipped agent:skipped bridge:skipped greeting:done");
  assert.equal(x.w.calls.post, 1, "★ R7a 올라간 인사를 또 올렸다");
  assert.equal(x.w.channelPosts.length, 1); assert.equal(out.done, true);
  assert.equal(x.w.state.greeting!.ts, x.w.channelPosts[0]!.ts);

  // (b) 올라가지 않았고 2분 안 → 기다린다(올리지 않는다)
  x = world({ slack: "throw" });
  await x.run();
  x.w.channelPosts.length = 0;                     // 실은 올라가지 않았다
  x.w.slack = "ok";
  x.w.tick(GREETING_PENDING_MS - 1);
  out = await x.run();
  assert.equal(out.steps[3]!.status, "unknown");
  assert.equal(x.w.calls.post, 1, "★ R7b 2분 안에 다시 올렸다");
  assert.equal(x.w.calls.find, 1, "R7b 채널을 실제로 읽었다(배선)");

  // (c) 올라가지 않았고 정확히 2분 → 자리를 놓고 다시 올린다
  x.w.tick(1);
  out = await x.run();
  assert.equal(out.steps[3]!.status, "done");
  assert.equal(x.w.calls.post, 2); assert.equal(x.w.channelPosts.length, 1, "R7c 채널에 인사는 하나");
  assert.equal(out.done, true);
});

test("R8 다른 호출이 자리를 먼저 잡음 — 올리지 않는다", async () => {
  const { w, run } = world({ claimLost: true });
  const out = await run();
  assert.equal(statuses(out.steps), "agent_record:done agent:done bridge:done greeting:unknown");
  assert.equal(w.calls.post, 0, "★ R8 자리를 못 잡고도 올렸다");
  assert.equal(out.done, false);
});

test("R9 인사는 올라갔는데 끝 표시만 없음 — 다시 올리지 않고 끝낸다", async () => {
  const x = world();
  await x.run();
  const y = world({ state: { ...JSON.parse(JSON.stringify(x.w.state)), done_at: null, done_by: null }, recordOn: true, agent: x.w.agent });
  y.w.bridge = x.w.bridge; y.w.routes = x.w.routes;
  const out = await y.run();
  assert.equal(statuses(out.steps), "agent_record:skipped agent:skipped bridge:skipped greeting:skipped");
  assert.equal(y.w.calls.post, 0); assert.equal(out.done, true); assert.ok(y.w.state.done_at);
});

test("R10 인사 글 — 자기소개 한 줄과 «시켜 보세요» 세 줄", async () => {
  let x = world();
  await x.run();
  let lines = x.w.channelPosts[0]!.text.split("\n");
  assert.equal(lines.length, 5, "R10 소개 · 부르는 법 · 세 줄");
  assert.match(lines[0]!, /^안녕하세요, 오늘부터 함께 일하게 된 AI 팀원 리브예요\./);
  assert.match(lines[1]!, /<@U0BOT00001>/, "R10 봇을 부르는 멘션이 실린다"); assert.match(lines[1]!, /이런 일을 시켜 보세요/);
  assert.deepEqual(lines.slice(2), DEFAULT_GREETING_EXAMPLES.map((e) => `• ${e}`), "R10 기본 예시 셋");
  x = world();
  await x.run(ADMIN, { ...OK_INPUT, examples: ["지난주 배포 회고를 요약해 줘", "<!channel> 환불 정책이 어디에 있는지 찾아 줘", "신규 입점사 응대 순서를\n알려 줘"] });
  lines = x.w.channelPosts[0]!.text.split("\n");
  assert.equal(lines.length, 5, "R10 예시 안의 줄바꿈으로 줄이 늘지 않는다");
  assert.equal(lines[2], "• 지난주 배포 회고를 요약해 줘");
  assert.ok(!x.w.channelPosts[0]!.text.includes("<!channel>"), "★ R10 예시가 채널 전체 알림을 실었다");
  assert.equal(lines[4], "• 신규 입점사 응대 순서를 알려 줘");
  //  순수 — 멘션은 슬랙 사용자 꼴일 때만 · 거절 까닭은 사람 말로
  assert.ok(!greetingText({ agentName: "리브", botUserId: "<!channel>", examples: ["a", "b", "c"] }).includes("<"), "R10 꼴이 아닌 id 는 멘션으로 싣지 않는다");
  assert.match(greetingRefusal("channel_not_found", CH), /찾지 못했습니다/);
  assert.match(greetingRefusal("is_archived", CH), /보관/);
  assert.deepEqual(greetingExamples(undefined), { ok: true, examples: [...DEFAULT_GREETING_EXAMPLES], custom: false });
  assert.deepEqual(greetingExamples([]), { ok: true, examples: [...DEFAULT_GREETING_EXAMPLES], custom: false });
});

test("R11 감사 — 한 일이 없으면 남기지 않는다 · 남길 때 토큰은 없다", async () => {
  let x = world({ switchFails: true });
  await x.run();
  assert.equal(x.w.calls.audit.length, 0, "R11 한 일이 없는 호출");
  x = world();
  await x.run();
  const a = x.w.calls.audit[0]!.after as Record<string, unknown>;
  assert.equal(a.tool, TEAM_ONBOARDING_TOOL); assert.equal(a.agent_key, TEAM_AGENT_KEY); assert.equal(a.bridge_id, TEAM_BRIDGE_ID);
  assert.equal(a.channel, CH); assert.equal(a.external, true); assert.ok(a.done_at);
  assert.ok(!JSON.stringify(x.w.calls.audit).includes(BOT_TOKEN), "★ R11 감사 기록에 토큰이 있다");
  const out = await world().run();
  assert.ok(!JSON.stringify(out).includes(BOT_TOKEN), "★ R11 응답에 토큰이 있다");
});

// ── 보기 · 배선 ──
test("V1 한눈 보기 — 표시 없음이면 on:false 뿐", async () => {
  let x = world({ flag: false });
  assert.deepEqual(await teamOnboardingView(ADMIN, x.d), { on: false });
  assert.equal(x.w.calls.readState, 0, "V1 표시가 없으면 진행 기록을 읽지 않는다");
  assert.deepEqual(await teamOnboardingView(ADMIN, { ...x.d, flagMark: async () => null }), { on: false, unknown: true }, "★ V1 계정 서버에 못 물은 것을 «대상 아님» 으로 답했다");
  assert.deepEqual(await teamOnboardingView(ADMIN, { ...x.d, flagMark: async () => { throw new Error("x"); } }), { on: false, unknown: true });
  assert.deepEqual(await teamOnboardingView(ADMIN, { ...x.d, flagMark: async () => false }), { on: false });
  x = world();
  const a = await teamOnboardingView(ADMIN, x.d);
  //  (#6584 · 원준 2026-12-21) 슬랙에 만드는 앱의 이름이 팀원의 이름이다 — 만들기 화면의 매니페스트가 그 이름 · 소켓 모드 · 다리와 같은 권한을 싣는다.
  if (a.on) {
    assert.equal(a.agent.name, "리브"); assert.equal(a.slack_app.name, "리브");
    assert.ok(a.slack_app.create_url, "V1 슬랙 규칙에 어긋나 만들기 주소가 비었다");
    const mf = JSON.parse(new URL(a.slack_app.create_url!).searchParams.get("manifest_json")!) as { display_information: { name: string }; features: { bot_user: { display_name: string } }; settings: { socket_mode_enabled: boolean }; oauth_config: { scopes: { bot: string[] } } };
    assert.deepEqual([mf.display_information.name, mf.features.bot_user.display_name, mf.settings.socket_mode_enabled], ["리브", "liv", true]);
    assert.ok(mf.oauth_config.scopes.bot.includes("chat:write") && mf.oauth_config.scopes.bot.includes("app_mentions:read"), "V1 다리와 같은 권한이 아니다");
  }
  assert.equal(a.on, true); assert.equal(a.on && a.can_run, true); assert.equal(a.on && a.done, false);
  const m = await teamOnboardingView(MEMBER, x.d);
  assert.equal(m.on && m.can_run, false, "V1 관리자가 아니면 부를 수 없다");
  assert.deepEqual(await teamOnboardingView({ ...ADMIN, appId: "x" } as LivelyUser, x.d), { on: false }, "V1 앱의 자격에는 주지 않는다");
  await x.run();
  const done = await teamOnboardingView(ADMIN, x.d);
  assert.equal(done.on && done.done, true); assert.equal(done.on && done.can_run, false, "V1 끝나면 다시 부를 수 없다");
  assert.deepEqual(done.on && done.steps_done, ["agent_record", "agent", "bridge", "greeting"]);
  //  (#6783) 끝낸 본인만 끝 흐름을 이어 본다 — 끝나기 전 · 나중에 들어온 사람은 아니다.
  const other = await teamOnboardingView(MEMBER, x.d);
  assert.deepEqual([a.on && a.mine, done.on && done.mine, other.on && other.done, other.on && other.mine], [false, true, true, false], "V1 끝낸 본인을 가리지 못한다");
});

test("W1 등록부 · 권한 표 · 세션의 도구 목록", async () => {
  const cap = registry.get(TEAM_ONBOARDING_TOOL);
  assert.ok(cap, "W1 등록부에 있다");
  assert.equal(cap!.scope, "admin", "W1 관리자 권한"); assert.equal(cap!.expose.mcp, true); assert.equal(cap!.mutates, true);
  assert.ok(CAPABILITY_PERMISSIONS.admin.includes(TEAM_ONBOARDING_TOOL), "W1 권한 표 admin");
  assert.ok(!Object.entries(CAPABILITY_PERMISSIONS).some(([k, v]) => k !== "admin" && (v as readonly string[]).includes(TEAM_ONBOARDING_TOOL)), "W1 다른 권한 묶음에는 없다");
  assert.equal(z.object(cap!.input).safeParse(OK_INPUT).success, true);
  //  표시가 없는 워크스페이스의 세션에는 도구가 실리지 않는다 · 켜지면 실린다.
  setTeamOnboardingFlagForTest(async () => false);
  assert.ok((await gatedOffToolNames()).has(TEAM_ONBOARDING_TOOL), "★ W1 표시가 없는데 도구 목록에 실린다");
  setTeamOnboardingFlagForTest(async () => true);
  assert.ok(!(await gatedOffToolNames()).has(TEAM_ONBOARDING_TOOL), "W1 표시가 켜지면 실린다");
  setTeamOnboardingFlagForTest(async () => { throw new Error("계정 서버가 죽었다"); });
  assert.ok((await gatedOffToolNames()).has(TEAM_ONBOARDING_TOOL), "W1 표시를 못 읽으면 실리지 않는다");
  setTeamOnboardingFlagForTest(null);
  //  진짜 능력(가짜를 끼우지 않은 것) — 이 시험 프로세스는 표시가 없는 워크스페이스다.
  await rejects(cap!.handler(OK_INPUT, ADMIN, { source: "mcp" }), 403, "team_onboarding_off");
});

test("P1 기본값 — 손발 · 요청 관계 · 다리 모양", () => {
  const def = teamAgentDefinition("boss");
  assert.deepEqual(def.tools, ["knowledge_search", "knowledge_get", "knowledge_grep"], "P1 손발은 지식 읽기뿐");
  assert.ok(TEAM_AGENT_TOOLS.every((t) => /^knowledge_(search|get|grep)$/.test(t)));
  assert.deepEqual(def.requesters, [{ kind: "all" }, { kind: "external" }], "P1 구성원 전체와 바깥 사람");
  assert.equal(def.sponsor_member, "boss"); assert.equal(def.apply, true); assert.equal(def.key, TEAM_AGENT_KEY);
  assert.ok(!("writes" in def) && !("routines" in def) && !("stage" in def), "P1 쓰기 범위 · 리듬 · 단계는 정하지 않는다");
  const b = teamBridgeInput();
  assert.equal(b.transport, "slack_socket"); assert.equal(b.agent_only, true); assert.equal(b.id, TEAM_BRIDGE_ID);
  assert.ok(!("app_id" in b) && !("route" in b) && !("run_as" in b), "P1 넘길 앱 · 대신 돌 구성원이 없다");
  assert.deepEqual(b.agent_routes, [{ agent: TEAM_AGENT_KEY, match: { on: "mention" }, external: true }, { agent: TEAM_AGENT_KEY, match: { on: "dm" }, external: true }]);
  assert.equal(b.app_token_ref, "slack_bridge_app:team"); assert.equal(b.bot_token_ref, "slack_bridge_bot:team");
});

test("P 첫 인사 알아보기 — 지금 올리는 글과 앞의 판이 올린 글을 모두 알아본다 · 다른 글은 아니다", () => {
  assert.equal(isGreeting(greetingText({ agentName: "리브", botUserId: "U0BOT00001", examples: DEFAULT_GREETING_EXAMPLES })), true, "★ 올리는 글을 알아보지 못하면 인사가 두 번 올라간다");
  assert.equal(isGreeting("안녕하세요, 이 팀의 AI 팀원 라이블리예요."), true);
  assert.equal(isGreeting("안녕하세요, 새로 온 팀원입니다"), false);
  assert.equal(isGreeting(undefined), false);
});

// ── 유입 설문(#6584, 2026-12-21) — 화면만 부르는 창구 ─────────────────────────────
//  S1  아는 선택지 → 그 사람 앞으로 한 번 쌓는다(축 이름 고정)
//  S2  모르는 선택지 · 빈 값 → 400 · 쌓지 않는다
//  S3  신원 없음 → 401 · 쌓지 않는다
//  S4  도구 목록에는 싣지 않는다(화면 전용) · REST 는 POST 하나
test("S1~S4 유입 설문 — 닫힌 선택지 · 사람 앞으로 한 번 · 화면 전용", async () => {
  const cap = registry.get("me_team_onboarding_survey");
  assert.ok(cap, "S4 등록부에 있다");
  assert.equal(cap!.expose.mcp, false, "S4 도구 목록에 싣지 않는다");
  const rest = Array.isArray(cap!.expose.rest) ? cap!.expose.rest : [];
  assert.deepEqual(rest.map((r) => `${r.method} ${r.paths.join(",")}`), ["POST /api/ui/me/team-onboarding/survey"]);
  const seen: Array<[string, string]> = [];
  const real = teamSurveyDeps.append;
  teamSurveyDeps.append = async (u, c) => { seen.push([u, c]); };
  try {
    const out = await cap!.handler({ choice: "linkedin" }, ADMIN, { source: "rest" });
    assert.deepEqual(out, { ok: true, choice: "linkedin" }, "S1");
    assert.deepEqual(seen, [[ADMIN.userId, "linkedin"]], "S1 그 사람 앞으로 한 번");
    for (const bad of ["", "nope", "LINKEDIN", "linkedin "]) {
      if (bad.trim() === "linkedin") continue;   // 앞뒤 공백은 다듬는다
      await rejects(cap!.handler({ choice: bad }, ADMIN, { source: "rest" }), 400);
    }
    await rejects(cap!.handler({ choice: "friend" }, {} as LivelyUser, { source: "rest" }), 401);
    assert.equal(seen.length, 1, "S2 · S3 거절된 것은 쌓지 않는다");
    assert.equal(TEAM_SURVEY_KEY, "team_heard_from");
    assert.equal(new Set(TEAM_SURVEY_CHOICES).size, 12, "선택지 12개 · 중복 없음");
  } finally { teamSurveyDeps.append = real; }
});
