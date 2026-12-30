// 작업 컨테이너 흐름 — 가짜 저장소(메모리) · 가짜 브로커(띄우기·걷기 기록) · 가짜 토큰 · 가짜 시계로 **부작용**을 본다 (#4490).
//  (행의 상태 · 띄우기/걷기에 나간 호출 · 토큰 발급/폐기 · 뒤로 미룬 일). 행 번호(V·B·X·R·S·P)는 지식 agent-job-container-research-4490 의 엣지 표다.
//  ⚠ 가짜 저장소는 SQL 조건을 흉내 낼 뿐이다 — 조건 자체(테넌트 잠금 안의 셈 · «이 상태일 때만» 쓰기 · 침묵 재확인)는
//   store.pg-test.mjs 가 실제 Postgres 에서 잰다. 여기선 흐름이 그 조건을 **부르는가**(배선)를 본다.
import assert from "node:assert/strict";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import type { LivelyUser } from "../context.js";
import zlibSync from "node:zlib";
import {
  dispatchAgentJobs, submitAgentJob, onBoot, onBootFailed, onTick, onResult, onTranscript, transcriptGate, sweepAgentJobs, cancelAgentJobFor, endWork, stopAgentJob, getAgentJobFor, listAgentJobsFor, canSeeJob, reapJob, pruneAgentJobRecords,
  assertSharedSeatJob,
  enqueueAgentJob, publicJob,
  REAP_DELAY_MS, REAP_GIVE_UP_MS, MAX_LAUNCH_ATTEMPTS, LAUNCH_RETRY_GAP_SEC, stoppedReason, type AgentJobDeps,
} from "./service.js";
import { JOB_SHELL_HEADER, planClaims, TRANSCRIPT_GZ_MAX, TRANSCRIPT_RAW_MAX, STEP_INPUT_MAX, STEPS_MAX, type AgentJobStep } from "./plan.js";
import { EFFORT_LEVELS, MCP_CONFIG_PLACEHOLDER, RUNNER_SOURCE, SYSTEM_PROMPT_PLACEHOLDER, type Effort } from "./runner.js";
import { hashJobSecret, secretMatches, type AgentJobRow, type NewAgentJob } from "./store.js";
import { DEFAULT_AGENT_JOB_POLICY, type AgentJobPolicy } from "../org/policies/agent-job-policy.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => {
  try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};
const httpErr = (status: number, re?: RegExp) => (e: unknown): boolean => {
  assert.ok(e instanceof HttpError, `HttpError 가 아니다: ${String(e)}`);
  assert.equal(e.status, status, `상태 ${e.status} ≠ ${status}: ${e.message}`);
  if (re) assert.match(e.message, re);
  return true;
};

// ── 가짜 세계 ─────────────────────────────────────────────────────────────────
interface World {
  deps: AgentJobDeps;
  rows: Map<number, AgentJobRow>;
  launched: Array<{ id: number; boot: string; sid: string | null }>;
  killed: string[];
  minted: number[];
  /** 작업 토큰 굽기에 넘어간 도구 상한(부를 때마다 · 작업 번호와 함께) — 판이 뜰 때 작업 행의 목록이 상한으로 가는지 본다(도구 허용 목록 T19). */
  mintCeilings: Array<{ id: number; toolCeiling: readonly string[] | null }>;
  /** #5806 작업 토큰 굽기에 넘어간 권한 상한(부를 때마다 · 작업 번호와 함께). */
  mintScopeCeilings: Array<{ id: number; scopeCeiling: readonly string[] | null }>;
  /** #5806 보낸 주체의 상한(callerCeiling 가짜 — 사람 id → 상한). 없으면 null. */
  callerCeilings: Map<string, string[]>;
  revoked: string[];
  later: Array<{ fn: () => Promise<unknown>; ms: number }>;
  setNow(ms: number): void;
  /** 띄우기 실패 흉내 — 'permanent'(그 작업 탓) · 'transient'(컨테이너 확보가 막힘). */
  failLaunch: false | "permanent" | "transient";
  /** 걷기(kill)가 확답 아닌 실패로 던지나. */
  killError: boolean;
  /** 토큰 폐기가 던지나. */
  revokeError: boolean;
  /** 작업 토큰 발급이 던지나(동의 철회 등). */
  mintError: string | null;
  /** 토큰 발급 중에 일어날 일(그 사이 취소 흉내). */
  onMint: ((id: number) => void) | null;
  /** 끝내기 직전에 일어날 일(감시가 읽은 뒤 박동이 오는 흉내). */
  beforeFinish: ((id: number) => void) | null;
  /** 시작 실패로 끝내기 직전에 일어날 일(비밀 대조 뒤 첫 박동이 끼어드는 흉내 · #4829). */
  beforeFailBoot: ((id: number) => void) | null;
  /** 보존 기간 설정을 읽는 것이 던지나(#4828 — DB 가 잠깐 막힘). */
  policyRowError: boolean;
  claims: number;
  /** #5081 배차가 자리 주기에 넘긴 공용 시트 묶음(부를 때마다) · 공용 시트 목록 읽기가 던지나. */
  claimSeats: Array<ReadonlySet<string> | undefined>;
  /** 저장소에 넣으려던 접수(#5081 — 공용 시트 표시를 본다). */
  inserted: NewAgentJob[];
  sharedSeats: Set<string> | "error";
  listening: number;
  /** 다음 부트를 «다른 판이 먼저 물었다» 로 만든다(한 번). */
  bootRace: boolean;
  available: boolean;
  policy: AgentJobPolicy;
  usable: Set<string>;     // `${member}:${app}` — 그 앱을 쓸 수 있다
  inactive: Set<string>;   // 비활성이 된 실행 계정
  projects: Set<string>;   // `${member}:${project}` — 그 프로젝트 폴더에서 셸을 띄울 수 있다
  /** 보존 정리(#4828)가 저장소에 넘긴 보존 일수들. */
  prunedWith: number[];
  /** #5101 API 키 작업의 대화 기록(COLS 밖 칸 — 행 모양에 없다) · 기록 정리가 넘긴 보존 일수들. */
  transcripts: Map<number, { conv: string; gz: Buffer; raw: number }>;
  prunedTranscriptsWith: number[];
  /** 도구 호출 단계(COLS 밖 칸 — 행 모양에 없다) · 적기 · 읽기가 던지나. */
  steps: Map<number, AgentJobStep[]>;
  stepsWriteThrows: boolean;
  stepsReadThrows: boolean;
  drain(maxMs?: number): Promise<void>;
}
/** 가짜 작업 토큰 해시 — 진짜처럼 64자 16진(작업 토큰 판별이 앞자리로 대조한다). */
const tokHash = (id: number): string => hashJobSecret(`tok-${id}`);

function world(): World {
  const rows = new Map<number, AgentJobRow>();
  const sharedIds = new Set<number>();            // shared_seat 표시(#5081 — COLS 밖 칸이라 행 모양에 없다)
  const requeuedAt = new Map<number, number>();   // 되돌린 시각(SQL 의 updated_at 자리)
  let seq = 0, now = 1_000_000_000_000, hex = 0;
  const w = {} as World;
  const ended = (s: string): boolean => ["done", "failed", "timeout", "canceled"].includes(s);
  const store: AgentJobDeps["store"] = {
    async insertAgentJob(j: NewAgentJob, p) {
      w.inserted.push(j);
      const queued = [...rows.values()].filter((r) => r.status === "queued").length;
      const running = [...rows.values()].filter((r) => r.status === "starting" || r.status === "running").length;
      const room = p.max_queued > 0 ? queued < p.max_queued : running < p.max_running && queued === 0;
      if (!room) return { full: { queued, running } };
      const id = ++seq;
      const row: AgentJobRow = {
        id, status: "queued", requester: j.requester, account_kind: j.accountKind, account_member: j.accountMember, app_id: j.appId,
        project_id: j.projectId, cwd: j.cwd, harness: j.harness, model: j.model, label: j.label, prompt: j.prompt,
        resume_conversation: j.resumeConversation, resume_job_id: j.resumeJobId, timeout_sec: j.timeoutSec, bare: j.bare === true, homeless: j.homeless === true, session_id: null,
        boot_hash: null, fail_hash: null, secret_hash: null, mcp_token_hash: null, conversation_id: null, output_tail: "", result: null, exit_code: null,
        error: null, cancel_requested: false, cancel_reason: null, attempts: 0, created_at: new Date(now), claimed_at: null, started_at: null,
        last_tick_at: null, ended_at: null, reaped: false,
      };
      rows.set(id, row);
      if (j.sharedSeat === true) sharedIds.add(id);
      return { row: { ...row } };
    },
    async agentJobSharedSeat(id) { return sharedIds.has(id); },
    async claimAgentJobs(p, mint, o = {}) {
      w.claims++;
      const gapMs = (o.retryGapSec ?? 0) * 1000;
      const live = [...rows.values()].filter((r) => r.status === "starting" || r.status === "running");
      const queued = [...rows.values()]
        .filter((r) => r.status === "queued" && !r.cancel_requested && (r.attempts === 0 || now - (requeuedAt.get(r.id) ?? 0) >= gapMs))
        .sort((a, b) => a.id - b.id);
      w.claimSeats.push(o.sharedSeats);
      const pick = planClaims(live, queued, p, o.sharedSeats);
      return pick.map((id) => {
        const m = mint(id);
        const r = rows.get(id)!;
        Object.assign(r, { status: "starting", claimed_at: new Date(now), session_id: m.sessionId, boot_hash: m.boot.hash, fail_hash: m.boot.hash, error: null, attempts: r.attempts + 1 });
        return { row: { ...r }, bootSecret: m.boot.secret };
      });
    },
    async getAgentJob(id) { const r = rows.get(id); return r ? { ...r } : null; },
    async getAgentJobAuth(id) { const r = rows.get(id); return r ? { id: r.id, status: r.status, boot_hash: r.boot_hash, fail_hash: r.fail_hash, secret_hash: r.secret_hash, account_kind: r.account_kind, session_id: r.session_id } : null; },
    async requeueAgentJob(id, why, maxAttempts) {
      const r = rows.get(id);
      if (!r || r.status !== "starting" || r.cancel_requested || r.attempts >= maxAttempts) return false;
      Object.assign(r, { status: "queued", session_id: null, boot_hash: null, fail_hash: null, claimed_at: null, error: why });
      requeuedAt.set(id, now);
      return true;
    },
    async isAgentJobToken(prefix) {
      return [...rows.values()].some((r) => (!ended(r.status) || !r.reaped) && !!r.mcp_token_hash && r.mcp_token_hash.startsWith(prefix));
    },
    async bootAgentJob(id, bootHash, secretHash) {
      if (w.bootRace) { w.bootRace = false; return null; }   // 다른 판이 먼저 물었다(같은 비밀로 겹친 부트)
      const r = rows.get(id);
      if (!r || r.status !== "starting" || r.boot_hash !== bootHash) return null;
      Object.assign(r, { status: "running", started_at: new Date(now), last_tick_at: new Date(now), boot_hash: null, secret_hash: secretHash });
      return { ...r };
    },
    async setAgentJobMcpToken(id, h) {
      const r = rows.get(id);
      if (!r || r.status !== "running") return false;
      r.mcp_token_hash = h;
      return true;
    },
    async tickAgentJob(id, o) {
      const r = rows.get(id);
      if (!r || r.status !== "running") return null;
      Object.assign(r, { last_tick_at: new Date(now), output_tail: o.tail, conversation_id: o.conversationId ?? r.conversation_id, fail_hash: null });
      return { cancel: r.cancel_requested };
    },
    async finishAgentJob(id, o) {
      w.beforeFinish?.(id);
      const r = rows.get(id);
      const from = (o.from ?? ["queued", "starting", "running"]) as string[];
      if (!r || !from.includes(r.status)) return null;
      if (o.silentSec != null) {
        const heard = +(r.last_tick_at ?? r.started_at ?? r.claimed_at ?? r.created_at);
        if (!(heard < now - o.silentSec * 1000)) return null;
      }
      Object.assign(r, {
        status: o.status, error: o.status === "canceled" && r.cancel_reason ? r.cancel_reason : (o.error ?? null),
        result: o.result ?? r.result, exit_code: o.exitCode ?? r.exit_code,
        conversation_id: o.conversationId ?? r.conversation_id, output_tail: o.tail ?? r.output_tail, ended_at: new Date(now), boot_hash: null, fail_hash: null,
        reaped: r.session_id === null && r.mcp_token_hash === null,
      });
      return { ...r };
    },
    //  실 SQL(store.failBootAgentJob)의 조건을 흉내 낸다 — 비밀이 맞고 열린(띄우는 중 · 도는 중) 작업만. 첫 박동이 비밀을 지운다(조건 자체는 store.pg-test 블록 BF).
    async failBootAgentJob(id, failHash, error, result = null) {
      w.beforeFailBoot?.(id);
      const r = rows.get(id);
      if (!r || r.fail_hash !== failHash || !(r.status === "starting" || r.status === "running")) return null;
      Object.assign(r, { status: "failed", error, result: result ?? r.result, ended_at: new Date(now), boot_hash: null, fail_hash: null, reaped: r.session_id === null && r.mcp_token_hash === null });
      return { ...r };
    },
    async requestCancelAgentJob(id, reason = null) {
      const r = rows.get(id);
      if (!r || ended(r.status)) return null;
      r.cancel_requested = true;
      r.cancel_reason = reason ?? r.cancel_reason;
      return { ...r };
    },
    async openAgentJobs() { return [...rows.values()].filter((r) => !ended(r.status) || !r.reaped).sort((a, b) => a.id - b.id).map((r) => ({ ...r })); },
    async markAgentJobReaped(id) { const r = rows.get(id); if (r && ended(r.status)) r.reaped = true; },
    async listAgentJobs(f) {
      return [...rows.values()].filter((r) => (!f.requester || r.requester === f.requester) && (!f.appId || r.app_id === f.appId) && (!f.status || r.status === f.status))
        .sort((a, b) => b.id - a.id).slice(0, f.limit).map((r) => {
          const { prompt: _p, output_tail: _o, result, boot_hash: _b, fail_hash: _f, secret_hash: _s, mcp_token_hash: _m, ...rest } = r;
          const text = result && typeof (result as { text?: unknown }).text === "string" ? (result as { text: string }).text : null;
          return { ...rest, result_preview: text ? text.slice(0, 280) : null, has_result: result !== null };
        });
    },
    async queuePosition(id) { return [...rows.values()].filter((r) => r.status === "queued" && r.id < id).length; },
    newJobSecret: () => { const secret = `s${++hex}`; return { secret, hash: hashJobSecret(secret) }; },
    secretMatches,
    //  실 SQL(store.pruneAgentJobs)의 조건을 흉내만 낸다 — 조건 자체는 store.pg-test(블록 P)가 잰다. 여기선 정비가 무엇을 넘기나를 본다.
    async pruneAgentJobs(keepDays, batch = 1000) {
      w.prunedWith.push(keepDays);
      const old = [...rows.values()]
        .filter((r) => ended(r.status) && r.reaped && r.ended_at && now - +r.ended_at > keepDays * 86_400_000)
        .sort((a, b) => +a.ended_at! - +b.ended_at!).slice(0, batch);
      for (const r of old) rows.delete(r.id);
      return old.length;
    },
    async agentJobPolicyRow() {
      if (w.policyRowError) throw new Error("db 가 잠깐 막혔다");
      return { ...w.policy };
    },
    //  #5101 실 SQL(store.setAgentJobTranscript)의 조건을 흉내 낸다 — 도는 API 키 작업만(#5082 o.subscription 이면 구독 작업도) · 한 번만(조건 자체는 store.pg-test 블록 TR).
    async setAgentJobTranscript(id, conv, gz, raw, o) {
      const r = rows.get(id);
      if (!r || r.status !== "running" || (r.account_kind !== "api_key" && o?.subscription !== true) || w.transcripts.has(id)) return false;
      w.transcripts.set(id, { conv, gz, raw });
      return true;
    },
    //  실 SQL(store.setAgentJobSteps)의 조건을 흉내 낸다 — 도는 작업에만(조건 자체는 store.pg-test 블록 I5).
    async setAgentJobSteps(id, steps) {
      if (w.stepsWriteThrows) throw new Error("db 가 잠깐 막혔다");
      if (rows.get(id)?.status !== "running") return false;
      w.steps.set(id, steps);
      return true;
    },
    async agentJobSteps(id) {
      if (w.stepsReadThrows) throw new Error("db 가 잠깐 막혔다");
      return w.steps.get(id) ?? null;
    },
    async agentJobTranscript(id) { const x = w.transcripts.get(id); return x ? { conv: x.conv, gz: x.gz } : null; },
    async agentJobTranscriptConv(id) { return w.transcripts.get(id)?.conv ?? null; },
    async pruneAgentJobTranscripts(days, batch = 1000) {
      w.prunedTranscriptsWith.push(days);
      if (!(days >= 0)) return 0;
      const old = [...rows.values()].filter((r) => w.transcripts.has(r.id) && ended(r.status) && r.ended_at && now - +r.ended_at >= days * 86_400_000).slice(0, batch);
      for (const r of old) w.transcripts.delete(r.id);
      return old.length;
    },
  };
  Object.assign(w, {
    rows, launched: [], killed: [], minted: [], mintCeilings: [], mintScopeCeilings: [], callerCeilings: new Map<string, string[]>(), revoked: [], later: [], failLaunch: false, killError: false, revokeError: false,
    mintError: null, onMint: null, beforeFinish: null, beforeFailBoot: null, policyRowError: false, claims: 0, claimSeats: [], inserted: [], sharedSeats: new Set<string>(), listening: 0, bootRace: false, available: true,
    policy: { ...DEFAULT_AGENT_JOB_POLICY }, usable: new Set<string>(), inactive: new Set<string>(), projects: new Set<string>(), prunedWith: [],
    transcripts: new Map(), prunedTranscriptsWith: [],
    steps: new Map(), stepsWriteThrows: false, stepsReadThrows: false,
    setNow: (ms: number) => { now = ms; },
  });
  w.deps = {
    store,
    policy: async () => w.policy,
    available: async () => w.available,
    launch: async (job, boot) => {
      w.launched.push({ id: job.id, boot, sid: job.session_id });
      if (w.failLaunch === "permanent") throw new Error("작업 폴더를 만들지 못했습니다(가짜)");
      if (w.failLaunch === "transient") throw Object.assign(new Error("작업 컨테이너를 확보하지 못했습니다(가짜 — 노드 자리 없음)"), { transient: true });
    },
    kill: async (sid) => { w.killed.push(sid); if (w.killError) throw new Error("중계 시간 초과(가짜)"); },
    assertJobAllowed: async (job) => {
      if (w.inactive.has(String(job.account_member))) throw new HttpError(409, `실행 계정(${job.account_member})이 활성 구성원이 아닙니다`);
      if (job.app_id && !w.usable.has(`${job.account_member}:${job.app_id}`)) throw new HttpError(403, `앱 '${job.app_id}' 사용 동의(grant)가 없습니다`);
    },
    listeningSince: () => w.listening,
    mintMcpToken: async (job, opts) => {
      w.minted.push(job.id);
      w.mintCeilings.push({ id: job.id, toolCeiling: opts.toolCeiling });
      w.mintScopeCeilings.push({ id: job.id, scopeCeiling: opts.scopeCeiling });
      w.onMint?.(job.id);
      if (w.mintError) throw new HttpError(403, w.mintError);
      return { token: `tok-${job.id}`, tokenHash: tokHash(job.id) };
    },
    revokeToken: async (h) => { w.revoked.push(h); if (w.revokeError) throw new Error("폐기 실패(가짜)"); },
    assertProjectCwd: async (u, pid) => { if (!w.projects.has(`${u.userId}:${pid}`)) throw new HttpError(404, "경로를 찾을 수 없습니다"); },
    assertAppUsable: async (u, app) => { if (!w.usable.has(`${u.userId}:${app}`)) throw new HttpError(403, `앱 '${app}' 사용 동의(grant)가 없습니다`); },
    later: (fn, ms) => { w.later.push({ fn, ms }); },
    workspaceSlug: () => "acme-1234",
    sharedSeats: async () => { if (w.sharedSeats === "error") throw new Error("설정을 못 읽었다(가짜)"); return w.sharedSeats; },
    jobMcpOnly: async () => false,   // 작업 행의 «MCP 만» 값(필수 의존성) — 기본은 종전 작업. 필요한 시험이 덮어 쓴다.
    jobToolAllowlist: async () => null,   // 작업 행의 도구 허용 목록(필수 의존성) — 기본은 종전 작업(목록 없음). 필요한 시험이 덮어 쓴다.
    jobDeniedTools: async () => [],   // #5827 그 앱의 에이전트에게 금지된 결정 유형의 도구(필수 의존성) — 기본은 에이전트가 아닌 앱(없음). 필요한 시험이 덮어 쓴다.
    jobEffort: async () => null,   // 작업 행의 생각 깊이(필수 의존성) — 기본은 종전 작업(하네스 기본). 필요한 시험이 덮어 쓴다.
    //  #5806 작업 행의 권한 상한(필수 의존성) — 가짜 저장소에 넣은 입력(inserted)의 scopeCeiling 을 그대로 돌려준다(작업 번호 = 넣은 차례).
    jobScopeCeiling: async (job) => { const c = w.inserted[job.id - 1]?.scopeCeiling; return c == null ? null : [...c]; },
    //  #5806 보낸 주체의 상한(필수 의존성) — 기본은 좁지 않은 주체(null). 필요한 시험이 callerCeilings 에 넣는다.
    callerCeiling: async (u) => w.callerCeilings.get(u.userId) ?? null,
    hex8: () => (++hex).toString(16).padStart(8, "0"),
    now: () => now,
  };
  //  뒤로 미룬 일을 다 돌린다(그 일이 또 미룬 것까지). maxMs 이하 지연만.
  w.drain = async (maxMs = Number.MAX_SAFE_INTEGER) => {
    for (let guard = 0; guard < 100; guard++) {
      const i = w.later.findIndex((x) => x.ms <= maxMs);
      if (i < 0) return;
      const [x] = w.later.splice(i, 1);
      await x!.fn();
    }
    throw new Error("뒤로 미룬 일이 끝나지 않는다");
  };
  return w;
}

const human = (id: string, scopes: string[] = ["context"]): LivelyUser => ({ userId: id, scopes } as LivelyUser);
const appUser = (id: string, app: string): LivelyUser => ({ userId: id, scopes: ["context"], appId: app } as LivelyUser);
/** 앱 화면 다리(app-tool-call.ts)를 지나 온 호출의 표식. */
const UI = { source: "app-ui" };

// ── 접수 ──────────────────────────────────────────────────────────────────────
await t("V1 접수 검증 — 빈 프롬프트 · 너무 김 · 폴더 없음 · 앱이 남의 앱 폴더 · 모델 이름", async () => {
  const w = world();
  w.usable.add("alice:memo");
  await assert.rejects(submitAgentJob({ prompt: "  " }, human("alice"), w.deps), httpErr(400, /비었/));
  await assert.rejects(submitAgentJob({ prompt: "x".repeat(100_001), app_id: "memo" }, human("alice"), w.deps), httpErr(400, /너무 깁/));
  await assert.rejects(submitAgentJob({ prompt: "일" }, human("alice"), w.deps), httpErr(400, /작업 폴더/));
  await assert.rejects(submitAgentJob({ prompt: "일", app_id: "crm" }, appUser("alice", "memo"), w.deps, UI), httpErr(403, /제 앱 폴더/));
  await assert.rejects(submitAgentJob({ prompt: "일", app_id: "../x" }, human("alice"), w.deps), httpErr(400));
  await assert.rejects(submitAgentJob({ prompt: "일", app_id: "memo", model: "--evil" }, human("alice"), w.deps), httpErr(400, /model/));
  assert.equal(w.rows.size, 0, "거절된 요청이 행을 남겼다");
});

await t("V1 폴더 판정 — 앱을 못 쓰는 사람(동의 없음) · 프로젝트 폴더를 못 여는 사람은 거절", async () => {
  const w = world();
  await assert.rejects(submitAgentJob({ prompt: "일", app_id: "memo" }, human("bob"), w.deps), httpErr(403, /동의/));
  await assert.rejects(submitAgentJob({ prompt: "일", project_id: 7 }, human("bob"), w.deps), httpErr(404));
  assert.equal(w.rows.size, 0);
});

await t("V1 접수 성공 — 앱 화면이면 그 앱 폴더 · 본인 구독 · 실행 시간 접기 · 곧바로 배차를 미룬다", async () => {
  const w = world();
  w.usable.add("alice:memo");
  const out = await submitAgentJob({ prompt: " 요약해 ", timeout_min: 999, label: "요약" }, appUser("alice", "memo"), w.deps, UI);
  const row = w.rows.get(out.id as number)!;
  assert.equal(row.cwd, "/work/apps/memo");
  assert.equal(row.app_id, "memo");
  assert.equal(row.project_id, null);
  assert.equal(row.requester, "alice");
  assert.equal(row.account_kind, "subscription");
  assert.equal(row.account_member, "alice");
  assert.equal(row.prompt, "요약해");
  assert.equal(row.timeout_sec, DEFAULT_AGENT_JOB_POLICY.max_timeout_min * 60);
  assert.equal(out.status, "queued");
  assert.equal(out.queue_position, 0);
  assert.ok(!("prompt" in out), "접수 응답에 프롬프트를 되싣지 않는다");
  assert.equal(w.later.length, 1);
  assert.equal(w.later[0]!.ms, 0);
});

await t("V1 앱 화면 + project_id — 프로젝트 폴더에서 돌고 앱은 그 안에 붙는다(앱 id 유지)", async () => {
  const w = world();
  w.usable.add("alice:memo"); w.projects.add("alice:42");
  const out = await submitAgentJob({ prompt: "일", project_id: 42 }, appUser("alice", "memo"), w.deps, UI);
  const row = w.rows.get(out.id as number)!;
  assert.equal(row.cwd, "/work/shared/project/42");
  assert.equal(row.app_id, "memo");
  assert.equal(row.project_id, 42);
});

await t("V1 이어받기 — 같은 사람·같은 앱의 끝난 작업만 · 대화 id 필요 · 폴더는 그 작업 것", async () => {
  const w = world();
  w.usable.add("alice:memo"); w.usable.add("bob:memo");
  const a = await submitAgentJob({ prompt: "처음" }, appUser("alice", "memo"), w.deps, UI);
  const id = a.id as number;
  await assert.rejects(submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI), httpErr(409));   // 아직 안 끝남
  Object.assign(w.rows.get(id)!, { status: "done", conversation_id: "0a1b2c3d-0000-4000-8000-000000000009" });
  await assert.rejects(submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("bob", "memo"), w.deps, UI), httpErr(404));    // 남의 작업
  await assert.rejects(submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "crm"), w.deps, UI), httpErr(404));   // 다른 앱
  const b = await submitAgentJob({ prompt: "이어서", resume_job_id: id, app_id: "zzz" }, appUser("alice", "memo"), w.deps, UI);
  const row = w.rows.get(b.id as number)!;
  assert.equal(row.resume_conversation, "0a1b2c3d-0000-4000-8000-000000000009");
  assert.equal(row.resume_job_id, id);
  assert.equal(row.cwd, "/work/apps/memo");
});

await t("V2 대기열이 차면 429 — 행을 남기지 않는다", async () => {
  const w = world();
  w.usable.add("alice:memo");
  w.policy = { ...w.policy, max_queued: 2 };
  await submitAgentJob({ prompt: "1" }, appUser("alice", "memo"), w.deps, UI);
  await submitAgentJob({ prompt: "2" }, appUser("alice", "memo"), w.deps, UI);
  await assert.rejects(submitAgentJob({ prompt: "3" }, appUser("alice", "memo"), w.deps, UI), httpErr(429, /대기 중/));
  assert.equal(w.rows.size, 2);
});

await t("V3 매니지드가 아니면 501", async () => {
  const w = world();
  w.available = false; w.usable.add("alice:memo");
  await assert.rejects(submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI), httpErr(501));
});

await t("설치형 자동 설정은 에이전트가 맡은 일만 받는다. 도커가 없으면 노드 작업만 배정한다", async () => {
  const w = world();
  w.usable.add("alice:memo");
  Object.assign(w.deps, { autoDocker:true });
  w.available = true;
  await assert.rejects(submitAgentJob({ prompt:"일" },appUser("alice","memo"),w.deps,UI),httpErr(501));
  const filters: unknown[] = [];
  w.deps.store.claimAgentJobs = async (_p,_mint,o) => { filters.push(Reflect.get(o ?? {}, "only")); return []; };
  await dispatchAgentJobs(w.deps);
  w.available = false;
  await dispatchAgentJobs(w.deps);
  assert.deepEqual(filters,["agents","nodes"]);
  assert.equal(w.rows.size,0);
});

await t("V3b 못 띄우는 배포의 501 은 실행면이 준 문장(무엇을 켜면 되는지)을 그대로 싣는다 · 행을 만들지 않는다(#5082 B7)", async () => {
  const w = world();
  w.available = false; w.usable.add("alice:memo");
  w.deps.unavailableMessage = () => "관리자가 LIVELY_AGENT_JOBS=host 를 켜면 됩니다(가짜)";
  await assert.rejects(submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI), httpErr(501, /LIVELY_AGENT_JOBS=host/));
  assert.equal(w.rows.size, 0);
});

// ── 배차 · 부트 · 박동 · 결과 ────────────────────────────────────────────────
async function startedJob(w: World, who = "alice", app = "memo"): Promise<{ id: number; boot: string; sid: string }> {
  w.usable.add(`${who}:${app}`);
  const out = await submitAgentJob({ prompt: "일" }, appUser(who, app), w.deps, UI);
  await w.drain(0);
  const id = out.id as number;
  const l = w.launched.find((x) => x.id === id)!;
  return { id, boot: l.boot, sid: w.rows.get(id)!.session_id! };
}

await t("X0 배차 — 기본 상한(동시 5 · 한 사람당 2)만큼 띄우고(세션 id job-…) 나머지는 기다린다", async () => {
  const w = world(), order = ["alice", "alice", "alice", "bob", "carol", "dave", "erin"];
  for (const who of order) { w.usable.add(`${who}:memo`); await submitAgentJob({ prompt: "일" }, appUser(who, "memo"), w.deps, UI); }
  await w.drain(0);
  assert.deepEqual(w.launched.map((x) => x.id), [1, 2, 4, 5, 6], "alice 의 셋째는 한 사람당 2 에, erin 은 동시 5 에 걸린다");
  assert.match(w.rows.get(1)!.session_id!, /^job-1-[0-9a-f]{8}$/);
  assert.deepEqual([w.rows.get(3)!.status, w.rows.get(7)!.status], ["queued", "queued"]);
});

await t("B1 부트 — 비밀 틀림 401 · 두 번째 부트 401(부트 비밀은 쓰면 지운다) · 끝난 작업의 부트 401 · 없는 작업 401", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  await assert.rejects(onBoot(id, "wrong", w.deps), httpErr(401));
  await onBoot(id, boot, w.deps);
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(401));       // 부트 비밀은 지워졌다(다시 못 쓴다)
  const j2 = await startedJob(w, "bob");
  await w.deps.store.finishAgentJob(j2.id, { status: "canceled", error: "x" });
  await assert.rejects(onBoot(j2.id, j2.boot, w.deps), httpErr(401)); // 끝내기도 부트 비밀을 지운다
  await assert.rejects(onBoot(999, "x", w.deps), httpErr(401));       // 없는 작업도 401(있나 없나를 엿볼 수 없게)
});

await t("B1b 콜백 인증 — 틀린 비밀은 끝난 작업이어도 401(상태를 흘리지 않는다) · 맞는 비밀 + 끝난 작업은 410", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  await w.deps.store.finishAgentJob(id, { status: "canceled", error: "x" });
  await assert.rejects(onTick(id, "wrong", {}, w.deps), httpErr(401));
  await assert.rejects(onResult(id, "wrong", {}, w.deps), httpErr(401));
  await assert.rejects(onTick(id, job.secret, {}, w.deps), httpErr(410));
  await assert.rejects(onResult(id, job.secret, {}, w.deps), httpErr(410));
  await assert.rejects(onTick(424242, job.secret, {}, w.deps), httpErr(401));
});

await t("B2 부트 성공 — 콜백 비밀 · 판 본체 · 하네스 인자(훅 끔·strict MCP·자리표) · 작업용 토큰 발급·해시 저장 · running", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  const row = w.rows.get(id)!;
  assert.equal(row.status, "running");
  assert.ok(row.boot_hash === null, "부트 비밀 해시를 지워야 한다");
  assert.ok(secretMatches(row.secret_hash, job.secret), "콜백 비밀이 저장된 해시와 맞아야 한다");
  assert.notEqual(job.secret, boot);
  assert.equal(job.code, RUNNER_SOURCE);
  assert.equal(job.prompt, "일");
  assert.equal(job.cwd, "/work/apps/memo");
  assert.deepEqual(w.minted, [id]);
  assert.equal(row.mcp_token_hash, tokHash(id));
  assert.equal(job.argv[job.argv.indexOf("--settings") + 1], JSON.stringify({ disableAllHooks: true }));
  assert.ok(job.argv.includes("--strict-mcp-config"));
  assert.equal(job.argv[job.argv.indexOf("--mcp-config") + 1], MCP_CONFIG_PLACEHOLDER);
  const lv = (job.mcp as any).mcpServers.lively;
  assert.equal(lv.url, "http://127.0.0.1:8080/mcp");
  assert.equal(lv.headers.Authorization, `Bearer tok-${id}`);
  assert.equal(lv.headers["x-lively-workspace"], "acme-1234");
  assert.equal(lv.headers[JOB_SHELL_HEADER], "1", "셸이 있는 작업이라고 알린다(#6705)");
  assert.equal(job.timeoutMs, row.timeout_sec * 1000);
});

await t("B2h·G1 판이 받는 자리는 실행면이 준다(#5082 D) — 박스 위 판의 작업 폴더(박스 위 경로) · MCP = 그 게이트웨이 /mcp · 판 env 도 같은 게이트웨이 · 워크스페이스 · 행의 작업 폴더는 그대로", async () => {
  const w = world();
  const seenRows: number[] = [];
  const envAt: Array<{ gateway: string; workspace: string | null }> = [];
  w.deps.paneView = async (job) => { seenRows.push(job.id); return { cwd: "/srv/lively/apps/memo", gateway: "http://127.0.0.1:18080", workspace: "acme-1234" }; };
  w.deps.jobEnv = async (_job, at) => { envAt.push(at); return { ANTHROPIC_BASE_URL: `${at.gateway}/api/llm/anthropic` }; };
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  assert.deepEqual(seenRows, [id], "그 작업으로 한 번 묻는다");
  assert.equal(job.cwd, "/srv/lively/apps/memo");
  assert.equal((job.mcp as any).mcpServers.lively.url, "http://127.0.0.1:18080/mcp");
  assert.equal((job.mcp as any).mcpServers.lively.headers["x-lively-workspace"], "acme-1234", "워크스페이스 머리는 그대로");
  assert.deepEqual(envAt, [{ gateway: "http://127.0.0.1:18080", workspace: "acme-1234" }], "판 env 는 판이 보는 게이트웨이 · 워크스페이스로 만든다");
  assert.equal(job.env.ANTHROPIC_BASE_URL, "http://127.0.0.1:18080/api/llm/anthropic");
  assert.equal(w.rows.get(id)!.cwd, "/work/apps/memo", "행에는 컨테이너 경로가 남는다(이어받기 · 홈 없는 작업 판정이 그 꼴을 본다)");
});

await t("G1b 실행면이 자리를 안 주면(매니지드 기본) — 판 env 는 종전 루프백 게이트웨이 · 워크스페이스 없이", async () => {
  const w = world();
  const envAt: Array<{ gateway: string; workspace: string | null }> = [];
  w.deps.jobEnv = async (_job, at) => { envAt.push(at); return {}; };
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  assert.deepEqual(envAt, [{ gateway: "http://127.0.0.1:8080", workspace: null }]);
  assert.equal((job.mcp as any).mcpServers.lively.url, "http://127.0.0.1:8080/mcp");
});

await t("J1 #5082 앱 판 지시가 있으면 — 판이 받는 job 에 system · 하네스 인자에 지시 파일 자리표와 작업 폴더 설정 끔(--setting-sources user)", async () => {
  const w = world();
  const asked: number[] = [];
  w.deps.jobSystem = async (job) => { asked.push(job.id); return "정책 표를 조회해 답하라"; };
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  assert.deepEqual(asked, [id], "그 작업으로 한 번 묻는다");
  assert.equal(job.system, "정책 표를 조회해 답하라");
  const at = job.argv.indexOf("--append-system-prompt-file");
  assert.ok(at > 0, JSON.stringify(job.argv));
  assert.equal(job.argv[at + 1], SYSTEM_PROMPT_PLACEHOLDER, "글은 명령줄에 싣지 않고 판이 쓴 파일 경로 자리표만");
  assert.equal(job.argv[job.argv.indexOf("--setting-sources") + 1], "user", "작업 폴더의 CLAUDE.md · .claude/skills · 설정을 읽지 않는다");
  assert.ok(!job.argv.includes("정책 표를 조회해 답하라"));
});

await t("J2 앱 판 지시가 없으면(null · 묻는 자리 없음) — system 칸 · 지시 인자 · 설정 끔 모두 없다(매니지드 · 종전 작업 무회귀)", async () => {
  for (const sys of [undefined, async () => null]) {
    const w = world();
    if (sys) w.deps.jobSystem = sys;
    const { id, boot } = await startedJob(w);
    const job = await onBoot(id, boot, w.deps);
    assert.ok(!("system" in job), "system 칸이 없다");
    assert.ok(!job.argv.includes("--append-system-prompt-file") && !job.argv.includes("--setting-sources"), JSON.stringify(job.argv));
  }
});

await t("J3 앱 판 지시를 못 구하면(던짐) 그 작업은 돌지 않는다 — 실패(사유) · 방금 만든 토큰 폐기 · 410", async () => {
  const w = world();
  w.deps.jobSystem = async () => { throw new Error("작업 'answer' 의 앱 지시 파일(ai/answer.md)을 그 판에서 찾지 못했습니다(가짜)"); };
  const { id, boot } = await startedJob(w);
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(410));
  const row = w.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.match(row.error ?? "", /실행 환경을 만들지 못했습니다: 작업 'answer' 의 앱 지시 파일/);
  assert.deepEqual(w.revoked, [tokHash(id)], "판에 안 간 토큰은 바로 버린다");
});

await t("B2i 판이 볼 자리를 못 구하면(실행면이 던짐) 그 작업은 돌지 않는다 — 실패(사유) · 방금 만든 토큰 폐기 · 410", async () => {
  const w = world();
  w.deps.paneView = async () => { throw new Error("작업 폴더를 박스 위 자리로 옮길 수 없습니다(가짜)"); };
  const { id, boot } = await startedJob(w);
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(410));
  const row = w.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.match(row.error ?? "", /실행 환경을 만들지 못했습니다: 작업 폴더를 박스 위 자리로/);
  assert.deepEqual(w.revoked, [tokHash(id)], "판에 안 간 토큰은 바로 버린다");
});

await t("박동 — 비밀이 맞을 때만 · 진행 꼬리·대화 id 를 싣고 취소 요청을 돌려준다", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  await assert.rejects(onTick(id, boot, {}, w.deps), httpErr(401));
  assert.deepEqual(await onTick(id, job.secret, { tail: "진행", conversation_id: "0A1B2C3D-0000-4000-8000-000000000001" }, w.deps), { cancel: false });
  assert.equal(w.rows.get(id)!.output_tail, "진행");
  assert.equal(w.rows.get(id)!.conversation_id, "0a1b2c3d-0000-4000-8000-000000000001");
  await w.deps.store.requestCancelAgentJob(id);
  assert.deepEqual(await onTick(id, job.secret, {}, w.deps), { cancel: true });
});

await t("ST2 도구 호출 단계 — 박동 · 결과가 판이 보낸 단계를 걸러 적고(안 보내면 · 비었으면 그대로) · 결과는 끝내기 전에 적는다 · 본인 하나 보기에만 싣는다 · 판에 상한을 넘긴다", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  assert.equal((job as any).stepsMax, STEPS_MAX);
  assert.equal((job as any).stepInputMax, STEP_INPUT_MAX);
  const s1 = { id: "toolu_1", name: "mcp__lively__knowledge_search", input: "{\"q\":\"x\"}", started_at: "2026-11-02T08:00:00.000Z", ended_at: null, is_error: false };
  await onTick(id, job.secret, { tail: "진행", steps: [s1, { name: "", started_at: "x" }] }, w.deps);
  assert.deepEqual(w.steps.get(id), [s1], "모양이 틀린 단계는 버린다");
  await onTick(id, job.secret, { tail: "진행 2" }, w.deps);
  assert.deepEqual(w.steps.get(id), [s1], "단계를 안 보낸 박동(옛 판)은 저장된 단계를 덮지 않는다");
  await onTick(id, job.secret, { tail: "진행 3", steps: [] }, w.deps);
  assert.deepEqual(w.steps.get(id), [s1], "빈 단계는 적을 것이 없다");
  const done1 = { ...s1, ended_at: "2026-11-02T08:00:01.500Z" };
  await onResult(id, job.secret, { exit_code: 0, result: { text: "답", is_error: false }, steps: [done1] }, w.deps);
  assert.deepEqual(w.steps.get(id), [done1], "결과의 단계는 끝내기 전에 적는다 — 끝난 작업엔 적기가 막힌다(가짜 · 실 SQL 모두 도는 작업에만)");
  const row = w.rows.get(id)!;
  assert.equal(row.status, "done");
  assert.ok(!("steps" in row), "행 모양에는 없다(COLS 밖 — store.STEPS_COL)");
  const mine = await getAgentJobFor(id, human("alice"), w.deps);
  assert.deepEqual(mine.steps, [done1], "본인 하나 보기에 싣는다");
  assert.ok(!("steps" in (await getAgentJobFor(id, human("root", ["context", "admin"]), w.deps))), "남(관리자)에게는 싣지 않는다");
  assert.ok(!("steps" in publicJob(row, { own: true })), "읽지 않은 자리(접수 · 취소 응답)는 칸을 싣지 않는다 — 빈 배열로 거짓말하지 않는다");
  assert.ok(!("steps" in publicJob(row, { own: false, steps: [done1] })), "남에게는 넘겨도 싣지 않는다");
  assert.deepEqual(publicJob(row, { own: true, steps: null }).steps, [], "단계가 없으면 빈 배열");
});

await t("ST2b 단계는 곁기록이다 — 못 적어도 박동 · 결과가 그대로 가고(답이 사라지지 않는다) · 못 읽어도 하나 보기가 된다", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  const s = { id: "toolu_1", name: "Read", input: "", started_at: "2026-11-02T08:00:00.000Z", ended_at: null, is_error: false };
  const warned: string[] = [];
  const warn = logger.warn;
  (logger as { warn: unknown }).warn = (_o: unknown, m: string) => { warned.push(m); };
  try {
    w.stepsWriteThrows = true;
    assert.deepEqual(await onTick(id, job.secret, { tail: "진행", steps: [s] }, w.deps), { cancel: false });
    assert.equal(w.rows.get(id)!.output_tail, "진행");
    const out = await onResult(id, job.secret, { exit_code: 0, result: { text: "답", is_error: false }, steps: [s] }, w.deps);
    assert.deepEqual(out, { ok: true, status: "done" });
    assert.equal((w.rows.get(id)!.result as { text?: string })?.text, "답");
    assert.equal(w.steps.has(id), false);
    assert.equal(warned.filter((m) => /단계를 적지 못했다/.test(m)).length, 2, "못 적은 사실은 로그에 남긴다");
  } finally { (logger as { warn: unknown }).warn = warn; }
  w.stepsReadThrows = true;
  assert.deepEqual((await getAgentJobFor(id, human("alice"), w.deps)).steps, [], "못 읽으면 빈 배열");
});

await t("X2 결과 — 끝 상태와 답을 적고, 걷기는 조금 뒤(kill · 토큰 폐기), 다음 대기 작업을 띄운다", async () => {
  const w = world();
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  const { id, boot, sid } = await startedJob(w);
  const second = await submitAgentJob({ prompt: "둘째" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  assert.equal(w.rows.get(second.id as number)!.status, "queued", "상한 1 이라 기다린다");
  const job = await onBoot(id, boot, w.deps);
  const out = await onResult(id, job.secret, {
    exit_code: 0, stopped: null, conversation_id: "0a1b2c3d-0000-4000-8000-000000000002", model: "m",
    result: { text: "답", is_error: false, subtype: "success", num_turns: 1, duration_ms: 5, cost_usd: 0.01, usage: { input_tokens: 9 } },
    stderr_tail: "", tail: "꼬리",
  }, w.deps);
  assert.deepEqual(out, { ok: true, status: "done" });
  const row = w.rows.get(id)!;
  assert.equal(row.status, "done");
  assert.equal((row.result as any).text, "답");
  assert.equal(row.conversation_id, "0a1b2c3d-0000-4000-8000-000000000002");
  assert.equal(row.reaped, false);
  assert.deepEqual(w.killed, [], "걷기는 곧바로가 아니라 판이 빠질 틈 뒤다");
  assert.ok(w.later.some((x) => x.ms === REAP_DELAY_MS));
  await w.drain();
  assert.deepEqual(w.killed, [sid]);
  assert.deepEqual(w.revoked, [tokHash(id)]);
  assert.equal(w.rows.get(id)!.reaped, true);
  assert.equal(w.rows.get(second.id as number)!.status, "starting", "자리가 나서 다음 작업이 떴다");
  await assert.rejects(onResult(id, job.secret, {}, w.deps), httpErr(410));   // 두 번째 보고는 끝난 작업
});

await t("X1b(#5101) 결과 보고의 대화 기록 까닭(transcript_note) — 작업 번호와 함께 경고 로그 · 작업은 그대로 done · 오류 글에 섞이지 않는다", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  const warned: unknown[][] = [];
  const orig = logger.warn;
  (logger as unknown as { warn: (...a: unknown[]) => void }).warn = (...a: unknown[]) => { warned.push(a); };
  try {
    const out = await onResult(id, job.secret, {
      exit_code: 0, conversation_id: "0a1b2c3d-0000-4000-8000-000000000003", result: { text: "답", is_error: false },
      stderr_tail: "", tail: "", transcript_note: "transcript skipped: 압축 9437184 > 8388608\n",
    }, w.deps);
    assert.equal(out.status, "done");
  } finally { (logger as unknown as { warn: typeof orig }).warn = orig; }
  const hit = warned.find((a) => /대화 기록/.test(String(a[1])));
  assert.ok(hit, "경고 로그가 남는다(관측 장치 확인)");
  assert.deepEqual(hit![0], { job: id, note: "transcript skipped: 압축 9437184 > 8388608\n" }, "작업 번호와 그 까닭");
  assert.equal(w.rows.get(id)!.error, null, "끝난 작업의 오류 칸은 그대로 비어 있다");
});

await t("X2 결과 — 판이 끊은 보고는 그 사유로(timeout · canceled), 자격 문제는 «AI 연결 필요»", async () => {
  for (const [body, want, re] of [
    [{ stopped: "timeout", exit_code: null, signal: "SIGTERM" }, "timeout", /시간/],
    [{ stopped: "canceled" }, "canceled", /취소/],
    [{ exit_code: 1, stderr_tail: "Not logged in · Please run /login" }, "failed", /AI 연결 필요/],
  ] as const) {
    const w = world();
    const { id, boot } = await startedJob(w);
    const job = await onBoot(id, boot, w.deps);
    const out = await onResult(id, job.secret, body, w.deps);
    assert.equal(out.status, want);
    assert.match(w.rows.get(id)!.error ?? "", re);
  }
});

await t("X2b(#6667) 자격 실패의 말은 그 작업의 실행 계정을 따른다 — API 키 작업이면 키, 구독 작업이면 로그인", async () => {
  for (const [account, re] of [["api_key", /워크스페이스 API 키가 맞지 않/], ["subscription", /Claude 로그인/]] as const) {
    const w = world(), { id, boot } = await keyJob(w, { account }), job = await onBoot(id, boot, w.deps);
    await onResult(id, job.secret, { exit_code: 1, stderr_tail: "Invalid API key · Please run /login" }, w.deps);
    assert.match(w.rows.get(id)!.error ?? "", re, account);
  }
});

await t("B0(#6667) 띄우는 중인 작업의 첫 말을 거절하면 까닭을 남긴다 — 없는 작업 · 도는 작업의 틀린 비밀은 남기지 않는다", async () => {
  const w = world(), { id, boot } = await startedJob(w), warned: unknown[][] = [], orig = logger.warn;
  const heard = async (fn: () => Promise<unknown>): Promise<unknown[]> => { warned.length = 0; await assert.rejects(fn(), httpErr(401)); return warned.filter((a) => /첫 말을 거절/.test(String(a[1]))).map((a) => a[0]); };
  (logger as unknown as { warn: (...a: unknown[]) => void }).warn = (...a: unknown[]) => { warned.push(a); };
  try {
    assert.deepEqual(await heard(() => onBoot(id, "wrong", w.deps)), [{ job: id, said: "boot", secret: "mismatch" }]);
    assert.deepEqual(await heard(() => onBootFailed(id, "wrong", {}, w.deps)), [{ job: id, said: "fail", secret: "mismatch" }]);
    assert.deepEqual(await heard(() => onBoot(999, boot, w.deps)), [], "없는 작업");
    await onBoot(id, boot, w.deps);
    assert.deepEqual(await heard(() => onBoot(id, boot, w.deps)), [], "이미 도는 작업");
    assert.deepEqual(await heard(() => onTick(id, "wrong", {}, w.deps)), [], "박동의 틀린 비밀");
  } finally { (logger as unknown as { warn: typeof orig }).warn = orig; }
});

await t("X1 띄우기 실패(그 작업 탓) — 그 작업은 failed, 걷기(kill), 다음 작업을 띄운다", async () => {
  const w = world();
  w.failLaunch = "permanent";
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  w.usable.add("alice:memo");
  const out = await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI);
  const next = await submitAgentJob({ prompt: "다음" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  const row = w.rows.get(out.id as number)!;
  assert.equal(row.status, "failed");
  assert.match(row.error ?? "", /폴더/);
  assert.ok(w.killed.includes(row.session_id!));
  assert.equal(row.reaped, true);
  assert.ok(w.launched.some((x) => x.id === next.id), "자리가 나서 다음 작업을 띄우러 갔다");
});

await t("X1b 띄우기 일시 실패(컨테이너 확보가 막힘) — 대기열로 되돌리고 이번 배차는 멈춘다 · 다음 감시가 새 세션 id 로 다시 띄운다", async () => {
  const w = world();
  w.failLaunch = "transient";
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  w.usable.add("alice:memo");
  const a = await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI);
  const b = await submitAgentJob({ prompt: "다음" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  const row = w.rows.get(a.id as number)!;
  assert.equal(row.status, "queued", "실패로 끝내지 않는다");
  assert.equal(row.session_id, null);
  assert.match(row.error ?? "", /다시 기다립니다/);
  assert.equal(w.rows.get(b.id as number)!.status, "queued", "뒤 작업까지 줄줄이 실패시키지 않는다");
  assert.deepEqual(w.launched.map((x) => x.id), [a.id], "이번 배차는 멈췄다(같은 판에서 다시 띄우지 않는다)");
  assert.equal(w.killed.length, 1, "반쯤 만든 자리를 걷으러 간다");
  w.failLaunch = false;
  w.setNow(1_000_000_000_000 + (LAUNCH_RETRY_GAP_SEC + 1) * 1000);   // 되돌린 뒤 쉬는 시간이 지났다
  await sweepAgentJobs(w.deps);
  await w.drain(0);
  const again = w.launched.filter((x) => x.id === a.id);
  assert.equal(again.length, 2, "다음 감시가 같은 작업을 다시 띄운다(먼저 온 순서)");
  assert.notEqual(again[1]!.sid, again[0]!.sid, "새 세션 id 로");
  assert.equal(w.rows.get(a.id as number)!.status, "starting");
});

await t("X1c 동의 철회 — 대기 중에 앱 동의를 거두면 띄우지 않고 failed(그 앱 폴더에서 돌지 않는다)", async () => {
  const w = world();
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  w.usable.add("alice:memo"); w.usable.add("bob:memo");
  const first = await startedJob(w, "bob");
  const waiting = await submitAgentJob({ prompt: "대기" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  w.usable.delete("alice:memo");                      // 기다리는 사이 동의를 거뒀다
  await w.deps.store.finishAgentJob(first.id, { status: "done" });
  await sweepAgentJobs(w.deps);
  await w.drain(0);
  const row = w.rows.get(waiting.id as number)!;
  assert.equal(row.status, "failed");
  assert.match(row.error ?? "", /동의/);
  assert.ok(!w.launched.some((x) => x.id === waiting.id), "띄우러 가지 않았다");
});

// ── 취소 · 감시 ────────────────────────────────────────────────────────────────
await t("X3 취소 — 대기 중이면 바로 끝내고 알린다 · 도는 중이면 취소를 표시한다", async () => {
  const w = world();
  const notified: number[] = [];
  w.deps.onJobEnded = async (job) => { notified.push(job.id); };
  w.usable.add("alice:memo");
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  const { id: runningId, boot } = await startedJob(w);
  await onBoot(runningId, boot, w.deps);
  const q = await submitAgentJob({ prompt: "대기" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  const qOut = await cancelAgentJobFor(q.id as number, appUser("alice", "memo"), w.deps);
  assert.equal(qOut.status, "canceled");
  assert.equal(w.rows.get(q.id as number)!.reaped, true);
  const rOut = await cancelAgentJobFor(runningId, appUser("alice", "memo"), w.deps);
  assert.equal(rOut.status, "running");
  assert.equal(rOut.cancel_requested, true);
  await w.drain(0);
  assert.deepEqual(notified, [q.id], "정리할 자원이 없는 작업도 한 번 종료를 알린다");
  assert.deepEqual(w.killed, []);
  assert.deepEqual(w.revoked, []);
  await assert.rejects(cancelAgentJobFor(runningId, appUser("bob", "memo"), w.deps), httpErr(404));
});

await t("감시 — 대기 초과 failed · 판 무응답 failed + 걷기 · 끝났는데 안 걷은 작업 걷기 · 그 뒤 배차", async () => {
  const w = world();
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  const t0 = 1_000_000_000_000;
  const { id, boot, sid } = await startedJob(w);
  await onBoot(id, boot, w.deps);
  const q = await submitAgentJob({ prompt: "대기" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  w.setNow(t0 + (w.policy.silent_sec + 1) * 1000);
  const r1 = await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(id)!.status, "failed");
  assert.match(w.rows.get(id)!.error ?? "", /응답하지 않/);
  assert.deepEqual(w.killed, [sid]);
  assert.deepEqual(w.revoked, [tokHash(id)]);
  assert.equal(r1.ended, 1);
  assert.equal(w.rows.get(q.id as number)!.status, "starting", "자리가 나면 같은 판에서 다음 작업을 띄운다");
});

await t("감시 — 대기 상한을 넘긴 작업은 failed, 살아 있는 도는 작업은 그대로", async () => {
  const w = world();
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  const t0 = 1_000_000_000_000;
  const a = await startedJob(w);
  await onBoot(a.id, a.boot, w.deps);
  const waiting = await submitAgentJob({ prompt: "대기" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  const later = t0 + (w.policy.queue_wait_min * 60 + 1) * 1000;
  w.setNow(later);
  //  도는 작업은 방금 박동했고 상한 안이다(살아 있다).
  Object.assign(w.rows.get(a.id)!, { started_at: new Date(later - 60_000), last_tick_at: new Date(later - 1000) });
  await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(waiting.id as number)!.status, "failed");
  assert.match(w.rows.get(waiting.id as number)!.error ?? "", /자리가/);
  assert.equal(w.rows.get(a.id)!.status, "running");
  assert.deepEqual(w.killed, [], "살아 있는 작업을 걷지 않는다");
});

await t("B3 작업 AI 의 신원(토큰)을 못 만들면 돌리지 않는다 — failed · 걷기 · 판에 410", async () => {
  const w = world();
  const { id, boot, sid } = await startedJob(w);
  w.mintError = "앱 'memo' 사용 동의(grant)가 없습니다";
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(410));
  const row = w.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.match(row.error ?? "", /신원.*동의/);
  await w.drain(0);
  assert.deepEqual(w.killed, [sid]);
  assert.equal(w.rows.get(id)!.reaped, true);
});

await t("B4 토큰을 다는 사이 작업이 끝났으면 — 방금 만든 토큰을 바로 폐기하고 410", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  w.onMint = (jid) => { void w.deps.store.finishAgentJob(jid, { status: "canceled", error: "취소" }); };
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(410));
  assert.ok(w.revoked.includes(tokHash(id)), "걷기가 모르는 토큰이 남지 않는다");
});

await t("P1 누가 보낼 수 있나 — 앱 서버 대리 403 · 앱 토큰 직접(다리 아님) 403 · 작업 AI 의 토큰 403 · 사람 본인·앱 화면은 받는다", async () => {
  const w = world();
  w.usable.add("alice:memo"); w.projects.add("alice:42");
  const server = { ...appUser("alice", "memo"), appServer: true } as LivelyUser;
  await assert.rejects(submitAgentJob({ prompt: "일" }, server, w.deps, UI), httpErr(403, /앱 서버/));
  await assert.rejects(submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps), httpErr(403, /앱 토큰/));
  await assert.rejects(submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, { source: "mcp" }), httpErr(403, /앱 토큰/));
  assert.equal(w.rows.size, 0, "거절된 요청이 행을 남겼다");
  const j = await startedJob(w);
  await onBoot(j.id, j.boot, w.deps);
  const jobTok = { ...human("alice"), tokenHashPrefix: tokHash(j.id).slice(0, 12) } as LivelyUser;
  await assert.rejects(submitAgentJob({ prompt: "또", project_id: 42 }, jobTok, w.deps), httpErr(403, /작업 안/));
  const before = w.rows.size;
  const ok = await submitAgentJob({ prompt: "사람", project_id: 42 }, { ...human("alice"), tokenHashPrefix: "f".repeat(12) } as LivelyUser, w.deps);
  assert.equal(ok.status, "queued");
  assert.equal(w.rows.size, before + 1);
});

await t("X3b 취소 — 띄우는 중(starting)이면 바로 canceled · 컨테이너를 걷고 · 다음 작업을 띄운다 · 늦은 부트는 401", async () => {
  const w = world();
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  const { id, boot, sid } = await startedJob(w);
  const next = await submitAgentJob({ prompt: "다음" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  assert.equal(w.rows.get(id)!.status, "starting");
  const out = await cancelAgentJobFor(id, appUser("alice", "memo"), w.deps);
  assert.equal(out.status, "canceled");
  assert.deepEqual(w.killed, [sid]);
  assert.equal(w.rows.get(id)!.reaped, true);
  await w.drain(0);
  assert.equal(w.rows.get(next.id as number)!.status, "starting", "자리가 나서 다음 작업이 떴다");
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(401));
});

await t("S4 감시 — 띄우는 중 상한을 넘기면 failed + 걷기 + 같은 판에서 다음 작업", async () => {
  const w = world();
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  const t0 = 1_000_000_000_000;
  const { id, sid } = await startedJob(w);
  const next = await submitAgentJob({ prompt: "다음" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  w.setNow(t0 + (w.policy.start_timeout_sec + 1) * 1000);
  const r = await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(id)!.status, "failed");
  assert.match(w.rows.get(id)!.error ?? "", /180초 안에 시작하지 못했습니다/);
  assert.deepEqual(w.killed, [sid]);
  assert.equal(r.launched, 1);
  assert.equal(w.rows.get(next.id as number)!.status, "starting");
});

await t("S5 무응답 판정은 쓰는 순간 다시 잰다 — 감시가 읽은 뒤 박동이 왔으면 끝내지 않는다", async () => {
  const w = world();
  const t0 = 1_000_000_000_000;
  const { id, boot } = await startedJob(w);
  await onBoot(id, boot, w.deps);
  const later = t0 + (w.policy.silent_sec + 5) * 1000;
  w.setNow(later);
  w.beforeFinish = (jid) => { if (jid === id) { w.rows.get(id)!.last_tick_at = new Date(later); w.beforeFinish = null; } };
  const r = await sweepAgentJobs(w.deps);
  assert.equal(r.ended, 0);
  assert.equal(w.rows.get(id)!.status, "running");
  assert.deepEqual(w.killed, []);
});

await t("S6 재기동 직후 — 게이트웨이가 못 들은 시간은 침묵으로 세지 않는다(살아 있는 판을 한꺼번에 끊지 않는다)", async () => {
  const w = world();
  const t0 = 1_000_000_000_000;
  const { id, boot } = await startedJob(w);
  await onBoot(id, boot, w.deps);
  const restart = t0 + 300_000;                        // 5분 동안 게이트웨이가 내려가 있었다
  w.listening = restart;
  w.setNow(restart + 10_000);
  await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(id)!.status, "running", "듣기 시작한 지 10초 — 판정 보류");
  w.setNow(restart + (w.policy.silent_sec + 1) * 1000);
  await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(id)!.status, "failed", "듣기 시작한 뒤에도 silent_sec 동안 말이 없으면 끊긴 것");
});

await t("S7 기다리는 작업이 없으면 감시가 자리 주기(잠금 트랜잭션)를 돌지 않는다", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  await onBoot(id, boot, w.deps);
  const before = w.claims;
  const r = await sweepAgentJobs(w.deps);
  assert.equal(r.launched, 0);
  assert.equal(w.claims, before);
  const empty = world();
  await sweepAgentJobs(empty.deps);
  assert.equal(empty.claims, 0, "작업이 없는 워크스페이스");
});

await t("S8 대기 상한 — 일시 실패로 되돌린 작업이면 마지막 띄우기 실패 사유를 붙인다", async () => {
  const w = world();
  const t0 = 1_000_000_000_000;
  w.failLaunch = "transient";
  w.usable.add("alice:memo");
  const a = await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  w.setNow(t0 + (w.policy.queue_wait_min * 60 + 1) * 1000);
  await sweepAgentJobs(w.deps);
  const row = w.rows.get(a.id as number)!;
  assert.equal(row.status, "failed");
  assert.match(row.error ?? "", /자리가 .*마지막 띄우기 실패: .*확보하지 못했/);
});

await t("R1 걷기 실패(확답 아님) — «걷음» 으로 적지 않는다 · 토큰은 바로 폐기 · 다음 감시가 다시 걷는다", async () => {
  const w = world();
  const { id, boot, sid } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  await onResult(id, job.secret, { exit_code: 0, result: { text: "답", is_error: false } }, w.deps);
  w.killError = true;
  await w.drain();
  assert.equal(w.rows.get(id)!.reaped, false, "못 걷은 것을 걷었다고 적지 않는다");
  assert.ok(w.revoked.includes(tokHash(id)), "kill 이 막혀도 작업 토큰은 끊는다");
  w.killError = false;
  w.setNow(+w.rows.get(id)!.ended_at! + REAP_DELAY_MS);   // 미룬 걷기는 결과 뒤 REAP_DELAY 에 돈다 — 그 뒤의 감시
  const r = await sweepAgentJobs(w.deps);
  assert.equal(r.reaped, 1);
  assert.equal(w.rows.get(id)!.reaped, true);
  assert.deepEqual(w.killed, [sid, sid], "두 번 걷으러 갔다");
});

await t("R2 걷기를 10분 동안 못 하면 놓는다 — 영구 실패가 감시 목록을 막지 않게(토큰은 폐기)", async () => {
  const w = world();
  const t0 = 1_000_000_000_000;
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  await onResult(id, job.secret, { exit_code: 0, result: { text: "답", is_error: false } }, w.deps);
  w.killError = true;
  await w.drain();
  w.setNow(t0 + REAP_GIVE_UP_MS - 1000);
  await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(id)!.reaped, false, "10분 전에는 계속 다시 걷는다");
  w.setNow(t0 + REAP_GIVE_UP_MS + 1000);
  await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(id)!.reaped, true, "10분이 지나면 놓는다");
  assert.ok(w.revoked.includes(tokHash(id)));
});

await t("R3 작업의 것이 아닌 세션 id 가 실린 끝난 행 — kill 을 보내지 않는다(토큰은 폐기하고 걷음으로 적는다)", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  await onBoot(id, boot, w.deps);
  const ended = (await w.deps.store.finishAgentJob(id, { status: "failed", error: "x" }))!;
  assert.equal(await reapJob({ ...ended, session_id: "alice-main" }, w.deps), true);
  assert.deepEqual(w.killed, [], "사람 세션을 끄는 길이 열리면 안 된다");
  assert.ok(w.revoked.includes(tokHash(id)));
  //  위탁의 판(box-)은 사람의 세션과 id 의 꼴이 같다 — 그 배선(seat)이 없는 곳에서는 끄지도, 걷음으로 적지도 않는다. 위탁의 실행에 이어진 작업인지는 closePane 이 본다(delegated-live.pg-test).
  assert.equal(await reapJob({ ...ended, session_id: "box-alice-0a1b2c3d" }, w.deps), false);
  assert.deepEqual(w.killed, []);
});

// ── #6830 위탁의 판(box-) ── 여기서는 적고 넘기는 것만 본다. 넘겨받은 쪽(접수 기록 · 실행)은 agent-runtime/delegated-live.pg-test 가 실제 DB 로 본다.
interface Seat { said: unknown[]; ended: number[]; endThrows: boolean; keep: boolean; refuse: string | null }
/** 위탁의 판이 자리를 잡은 작업 — 도는 중이면 콜백 비밀은 "cb" 다. cwd = 게이트웨이가 지켜보는 판이면 그 폴더. */
function workWorld(status: "starting" | "running", cwd = "."): { w: World; id: number; seat: Seat; row: () => AgentJobRow } {
  const w = world(), id = 77, seat: Seat = { said: [], ended: [], endThrows: false, keep: false, refuse: null }, at = new Date(1_000_000_000_000), run = status === "running";
  w.rows.set(id, {
    id, status, requester: "lively:alice", account_kind: "subscription", account_member: "alice", app_id: null, project_id: null, cwd, harness: "claude", model: null, label: "위탁 #5", prompt: "",
    resume_conversation: null, resume_job_id: null, timeout_sec: 600, bare: false, homeless: false, session_id: "box-alice-0a1b2c3d", boot_hash: run ? null : hashJobSecret("bt"), fail_hash: hashJobSecret("bt"),
    secret_hash: run ? hashJobSecret("cb") : null, mcp_token_hash: null, conversation_id: null, output_tail: "", result: null, exit_code: null, error: null, cancel_requested: false, cancel_reason: null,
    attempts: 1, created_at: at, claimed_at: at, started_at: run ? at : null, last_tick_at: run ? at : null, ended_at: null, reaped: false,
  } as AgentJobRow);
  w.deps.seat = {
    boot: async (job, said) => { seat.said.push([job.id, said]); return { id: job.id } as never; },
    ended: async (n) => { seat.ended.push(n); if (seat.endThrows) throw new Error("db 가 잠깐 막혔다"); },
    keeps: async () => seat.keep,
    refusal: async () => seat.refuse,
  };
  return { w, id, seat, row: () => w.rows.get(id)! };
}

await t("K1 위탁의 첫 말 — 판이 알린 제 자리와 함께 그대로 넘긴다. 비밀이 틀리면 넘기지 않고, 작업의 신원(라이블리 토큰)은 만들지 않는다", async () => {
  const { w, id, seat, row } = workWorld("starting");
  await assert.rejects(onBoot(id, "틀린 비밀", w.deps, {}), httpErr(401));
  assert.deepEqual(seat.said, []);
  assert.deepEqual(await onBoot(id, "bt", w.deps, { task_dir: "/w/t" }), { id });
  assert.deepEqual(seat.said, [[id, { task_dir: "/w/t" }]]);
  assert.deepEqual(w.minted, [], "시킨 사람의 컴퓨터에서 그 사람의 설정으로 돈다");
  assert.equal(row().status, "starting", "비밀을 쓰는 것은 넘겨받은 쪽의 한 거래다");
});

await t("K2 위탁의 결과 — 끝난 모양마다 상태를 적고 보고는 통째로 남긴다. 접수 기록은 곧바로 맞추고 판은 조금 뒤 걷는다", async () => {
  for (const [work, status] of [[{ exit: 0 }, "done"], [{ exit: 3 }, "failed"], [{ exit: 0, stop: "stall" }, "failed"], [{ exit: 143, stop: "timeout" }, "timeout"], [{ exit: 143, stop: "canceled" }, "canceled"], [{}, "failed"]] as const) {
    const { w, id, seat, row } = workWorld("running");
    await onResult(id, "cb", { exit_code: 0, conversation_id: null, work }, w.deps);
    assert.equal(row().status, status, JSON.stringify(work));
    assert.equal((row().result as { work: { exit: number } }).work.exit, (work as { exit?: number }).exit ?? 1, "종료 코드를 못 읽었으면 실패다");
    await w.drain(0);
    assert.deepEqual([seat.ended, w.killed], [[id], []], "걷기는 아직이다");
    await w.drain();
    assert.deepEqual([w.killed, row().reaped], [["box-alice-0a1b2c3d"], true]);
    await assert.rejects(onResult(id, "cb", { work }, w.deps), httpErr(410), "같은 보고가 또 오면 받지 않는다");
  }
});

await t("K3 밖에서 닫힌 판 — 그 컴퓨터가 꺼지는 중인지 보려고 걷을 때까지 판정을 미룬다", async () => {
  const { w, id, seat } = workWorld("running");
  await onResult(id, "cb", { work: { exit: 143, stop: "closed" } }, w.deps);
  await w.drain(0);
  assert.deepEqual(seat.ended, []);
  await w.drain();
  assert.deepEqual(seat.ended, [id]);
});

await t("K4 접수 기록을 못 맞췄으면 걷지 않는다 — 다음 감시가 다시 한다. 실패한 판의 세션은 닫지 않고 걷음으로만 적는다", async () => {
  const { w, id, seat, row } = workWorld("running");
  seat.endThrows = seat.keep = true;
  await onResult(id, "cb", { work: { exit: 1 } }, w.deps);
  await w.drain(REAP_DELAY_MS - 1).catch(() => undefined);
  await w.drain();
  assert.equal(row().reaped, false, "걷음으로 적으면 다시 볼 사람이 없다");
  seat.endThrows = false;
  w.setNow(+row().ended_at! + REAP_DELAY_MS);
  assert.equal((await sweepAgentJobs(w.deps)).reaped, 1);
  assert.deepEqual([w.killed, row().reaped], [[], true]);
});

await t("K5 위탁의 감시 — 뜨는 중이면 오래 걸려도 두고(저장소를 받는 중), 도는 판이 조용하면 «답이 끊김» 으로 끝낸다. 상한 안이면 둔다", async () => {
  const a = workWorld("starting");
  a.w.setNow(1_000_000_000_000 + 3_600_000);
  await sweepAgentJobs(a.w.deps);
  assert.equal(a.row().status, "starting");
  const { w, seat, id, row } = workWorld("running");
  w.setNow(1_000_000_000_000 + w.policy.silent_sec * 1000);
  await sweepAgentJobs(w.deps);
  assert.equal(row().status, "running", "정확히 상한이면 아직이다");
  w.setNow(1_000_000_000_000 + w.policy.silent_sec * 1000 + 1);
  await sweepAgentJobs(w.deps);
  assert.deepEqual([row().status, row().result, seat.ended], ["failed", { lost: true }, [id]]);
  //  시간 상한을 넘긴 판은 답이 끊긴 것이 아니다 — 다시 돌리지 않는다.
  const c = workWorld("running");
  c.w.setNow(1_000_000_000_000 + 3_600_000);
  c.row().last_tick_at = new Date(1_000_000_000_000 + 3_600_000);
  await sweepAgentJobs(c.w.deps);
  assert.deepEqual([c.row().status, c.row().result], ["timeout", null]);
});

await t("K6 시킨 사람이 비활성이 되면 멈춘다 — 앱 · 실행 계정의 판정은 쓰지 않는다", async () => {
  const { w, seat, row } = workWorld("running");
  w.inactive.add("alice");
  await sweepAgentJobs(w.deps);
  assert.equal(row().cancel_requested, false);
  seat.refuse = "시킨 사람이 활성 구성원이 아닙니다";
  await sweepAgentJobs(w.deps);
  assert.deepEqual([row().cancel_requested, row().cancel_reason], [true, stoppedReason(seat.refuse)]);
});

await t("K7 뜨지 못한 판 — 다시 띄워도 되는지와 답이 끊긴 것인지를 함께 적는다", async () => {
  for (const [status, body, mark] of [
    ["starting", { stage: "prepare", status: 401, message: "저장소 인증 실패" }, { unlaunched: { code: "spawn_error", fatal: true } }],
    ["starting", { stage: "prepare", status: 502, message: "받지 못함" }, { unlaunched: { code: "spawn_error" } }],
    ["starting", { stage: "prepare", status: 0, message: "tmux 없음" }, { unlaunched: { code: "spawn_error" } }],
    ["running", { stage: "boot", status: 401, message: "답을 못 받음" }, { lost: true }],
    ["running", { stage: "runner", status: 0, message: "본체가 뜨지 못함" }, {}],
  ] as const) {
    const { w, id, seat, row } = workWorld(status);
    await onBootFailed(id, "bt", body, w.deps);
    assert.deepEqual([row().status, row().result], ["failed", mark], JSON.stringify(body));
    await w.drain(0);
    assert.deepEqual(seat.ended, [id]);
  }
  //  작업 컨테이너의 판에는 적지 않는다(종전 그대로).
  const w = world(), { id, boot } = await startedJob(w);
  await onBootFailed(id, boot, { stage: "boot", status: 500, message: "x" }, w.deps);
  assert.equal(w.rows.get(id)!.result, null);
});

await t("K8 게이트웨이가 지켜보는 판 — 말이 없어도, 시간 상한을 넘겨도 감시가 끝내지 않는다(지켜보는 쪽이 본다). 시킨 사람이 비활성이 되면 멈추라고 한다", async () => {
  for (const status of ["starting", "running"] as const) {
    const { w, seat, row } = workWorld(status, "/var/lib/lvly/tasks/acme/5-a1/out");
    w.setNow(1_000_000_000_000 + 3_600_000);
    assert.deepEqual([(await sweepAgentJobs(w.deps)).ended, row().status, seat.ended, w.killed], [0, status, [], []]);
    seat.refuse = "시킨 사람이 활성 구성원이 아닙니다";
    await sweepAgentJobs(w.deps);
    assert.deepEqual([row().status, row().cancel_requested], [status, status === "running"], "뜨는 중이면 떴는지부터 확인한다");
  }
});

await t("K9 멈추라고 할 때 — 지켜보는 판은 뜨는 중에도 표시만 한다(뒤늦게 뜬 판을 아무도 보지 않게 되지 않도록). 스스로 말하는 판은 그 자리에서 끝낸다", async () => {
  const box = workWorld("starting", "/var/lib/lvly/tasks/acme/5-a1/out"), own = workWorld("starting");
  assert.equal((await stopAgentJob(box.id, null, box.w.deps))?.cancel_requested, true);
  assert.deepEqual([box.row().status, box.seat.ended], ["starting", []]);
  await stopAgentJob(own.id, null, own.w.deps);
  assert.deepEqual([own.row().status, own.seat.ended], ["canceled", [own.id]]);
});

await t("K10 끝난 모양을 적는다 — 종료 코드를 모르면 실패다. 이미 끝난 작업이면 바꾸지 않는다", async () => {
  const work = { exit: 0, stop: null, summary: "끝", failure: "", said: "", conversation: null, error: "", metrics: null, tz: "UTC" } as const;
  for (const [over, status, error] of [
    [{}, "done", null], [{ exit: null }, "failed", "exit=?"], [{ exit: 3 }, "failed", "exit=3"], [{ exit: null, stop: "timeout" }, "timeout", "exit=? (timeout)"],
    [{ exit: 0, stop: "canceled" }, "canceled", "exit=0 (canceled)"], [{ exit: null, stop: "stall" }, "failed", "exit=? (stall)"],
  ] as const) {
    const { w, id, row } = workWorld("running", "/var/lib/lvly/tasks/acme/5-a1/out"), said = { ...work, ...over };
    assert.ok(await endWork(id, said, w.deps));
    assert.deepEqual([row().status, row().error, row().result], [status, error, { work: said }], JSON.stringify(over));
    assert.equal(await endWork(id, { ...work, summary: "또" }, w.deps), null);
    assert.deepEqual(row().result, { work: said });
  }
  const early = workWorld("starting", "/var/lib/lvly/tasks/acme/5-a1/out");
  assert.equal(await endWork(early.id, work, early.w.deps), null, "뜬 것으로 적기 전이다");
});

await t("R4 토큰 폐기 실패 — 걷음으로 적지 않는다(다음 감시가 다시 폐기한다)", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  await onBoot(id, boot, w.deps);
  const ended = (await w.deps.store.finishAgentJob(id, { status: "failed", error: "x" }))!;
  w.revokeError = true;
  assert.equal(await reapJob(ended, w.deps), false);
  assert.equal(w.rows.get(id)!.reaped, false);
});

await t("T1 박동의 진행 꼬리에서 NUL 을 뺀다(Postgres text 가 받지 않는다)", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  await onTick(id, job.secret, { tail: "a\u0000b" }, w.deps);
  assert.equal(w.rows.get(id)!.output_tail, "ab");
});

await t("L1 목록은 요약만 — 프롬프트·결과 전문·진행 꼬리·비밀 해시 없음 · 답 앞머리(result_preview) · 전문은 하나 보기로", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  await onResult(id, job.secret, { exit_code: 0, result: { text: "가".repeat(1000), is_error: false }, tail: "꼬리" }, w.deps);
  const list = await listAgentJobsFor({}, human("alice"), w.deps);
  const row = (list.jobs as Array<Record<string, unknown>>)[0]!;
  for (const k of ["prompt", "result", "output_tail", "boot_hash", "secret_hash", "mcp_token_hash"]) assert.ok(!(k in row), `${k} 를 싣지 않는다`);
  assert.equal((row.result_preview as string).length, 280);
  assert.equal(row.has_result, true);
  //  관리자 목록 — 남의 작업은 답이 있어도 앞머리를 싣지 않는다(있다는 것만).
  const asAdmin = (await listAgentJobsFor({}, human("root", ["context", "admin"]), w.deps)).jobs as Array<Record<string, unknown>>;
  assert.equal(asAdmin[0]!.result_preview, null);
  assert.equal(asAdmin[0]!.has_result, true);
  const one = await getAgentJobFor(id, human("alice"), w.deps);
  assert.equal(((one.result as { text: string }).text).length, 1000, "전문은 하나 보기로");
});

await t("V4 접수 — 지시에 NUL 이 있으면 400(고쳐 담지 않는다) · 라벨의 NUL 은 뺀다", async () => {
  const w = world();
  w.usable.add("alice:memo");
  await assert.rejects(submitAgentJob({ prompt: "a\u0000b" }, appUser("alice", "memo"), w.deps, UI), httpErr(400, /NUL/));
  assert.equal(w.rows.size, 0);
  const out = await submitAgentJob({ prompt: "일", label: "이\u0000름" }, appUser("alice", "memo"), w.deps, UI);
  assert.equal(w.rows.get(out.id as number)!.label, "이름");
});

await t("P2 앱 주소의 `/_lively/*`(app-front)도 사람의 앱 화면이다 — 받는다", async () => {
  const w = world();
  w.usable.add("alice:memo");
  const out = await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, { source: "app-front" });
  assert.equal(out.status, "queued");
  assert.equal(w.rows.get(out.id as number)!.cwd, "/work/apps/memo");
});

await t("X5 띄우기 일시 실패가 상한(MAX_LAUNCH_ATTEMPTS)까지 이어지면 «N번 시도» 로 실패한다 — 앞줄을 오래 막지 않게", async () => {
  const w = world();
  w.failLaunch = "transient";
  w.usable.add("alice:memo");
  const a = await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  for (let i = 1; i < MAX_LAUNCH_ATTEMPTS; i++) {
    assert.equal(w.rows.get(a.id as number)!.status, "queued", `${i}번째 실패 뒤엔 다시 기다린다`);
    w.setNow(1_000_000_000_000 + i * (LAUNCH_RETRY_GAP_SEC + 1) * 1000);
    await sweepAgentJobs(w.deps);
    await w.drain(0);
  }
  const row = w.rows.get(a.id as number)!;
  assert.equal(row.attempts, MAX_LAUNCH_ATTEMPTS);
  assert.equal(row.status, "failed");
  assert.match(row.error ?? "", new RegExp(`${MAX_LAUNCH_ATTEMPTS}번 시도`));
  assert.equal(w.launched.filter((x) => x.id === a.id).length, MAX_LAUNCH_ATTEMPTS);
});

await t("X1d 일시 실패인데 그 사이 취소가 걸렸으면 되돌리지 않고 끝낸다", async () => {
  const w = world();
  w.failLaunch = "transient";
  w.usable.add("alice:memo");
  const a = await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI);
  //  자리를 받은 뒤 · 띄우기가 실패하기 전에 취소 요청이 걸린 경합을 흉내 낸다.
  const launch = w.deps.launch;
  w.deps.launch = async (job, boot) => { w.rows.get(job.id)!.cancel_requested = true; return launch(job, boot); };
  await w.drain(0);
  const row = w.rows.get(a.id as number)!;
  assert.equal(row.status, "failed", "취소가 걸린 작업을 대기열로 되돌리지 않는다");
  assert.match(row.error ?? "", /확보하지 못했/);
  assert.equal(row.reaped, true, "끝냈으면 걷는다");
});

await t("R5 도는 앱 작업 — 동의를 거두면 감시가 멈춘다(사유는 «앱을 더 쓸 수 없게 돼») · 띄우는 중이면 바로 끝내고 걷는다", async () => {
  const w = world();
  const run = await startedJob(w, "alice");
  const job = await onBoot(run.id, run.boot, w.deps);
  const st = await startedJob(w, "bob");          // 띄우는 중(부트 전)
  w.usable.delete("alice:memo"); w.usable.delete("bob:memo");
  await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(run.id)!.cancel_requested, true, "도는 작업엔 취소를 건다(판의 다음 박동이 받는다)");
  assert.equal(w.rows.get(st.id)!.status, "canceled");
  assert.match(w.rows.get(st.id)!.error ?? "", /^더 돌릴 수 없게 돼 멈췄습니다 — .*동의/);
  assert.ok(w.killed.includes(st.sid));
  assert.deepEqual(await onTick(run.id, job.secret, {}, w.deps), { cancel: true });
  await onResult(run.id, job.secret, { stopped: "canceled" }, w.deps);
  assert.equal(w.rows.get(run.id)!.status, "canceled");
  assert.equal(w.rows.get(run.id)!.error, stoppedReason(`앱 'memo' 사용 동의(grant)가 없습니다`), "사람이 누른 취소처럼 보이지 않게 사유를 남긴다");
});

await t("R6 앱 판정이 «못 쓴다» 가 아니라 실패(DB 가 잠깐 막힘)면 멈추지 않는다", async () => {
  const w = world();
  const run = await startedJob(w, "alice");
  await onBoot(run.id, run.boot, w.deps);
  w.deps.assertJobAllowed = async () => { throw new Error("connection terminated"); };
  await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(run.id)!.cancel_requested, false);
  assert.equal(w.rows.get(run.id)!.status, "running");
});

await t("V5 이어받기 — 끝났어도 done 이 아니면(failed) 409", async () => {
  const w = world();
  w.usable.add("alice:memo");
  const a = await submitAgentJob({ prompt: "처음" }, appUser("alice", "memo"), w.deps, UI);
  Object.assign(w.rows.get(a.id as number)!, { status: "failed", conversation_id: "0a1b2c3d-0000-4000-8000-000000000009" });
  await assert.rejects(submitAgentJob({ prompt: "이어서", resume_job_id: a.id }, appUser("alice", "memo"), w.deps, UI), httpErr(409));
});

await t("S9 감시의 끝내기는 «읽은 상태일 때만» — 읽은 뒤 자리를 받은 작업을 대기 상한으로 끝내지 않는다", async () => {
  const w = world();
  const t0 = 1_000_000_000_000;
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  const first = await startedJob(w, "alice");
  await onBoot(first.id, first.boot, w.deps);
  const q = await submitAgentJob({ prompt: "대기" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  w.setNow(t0 + (w.policy.queue_wait_min * 60 + 1) * 1000);
  Object.assign(w.rows.get(first.id)!, { started_at: new Date(t0 + 1), last_tick_at: new Date(t0 + (w.policy.queue_wait_min * 60) * 1000) });
  w.beforeFinish = (jid) => { if (jid === q.id) { w.rows.get(jid)!.status = "starting"; w.beforeFinish = null; } };
  await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(q.id as number)!.status, "starting", "대기 상한 판정이 띄우는 중인 작업을 끝내면 안 된다");
});

await t("B5 같은 비밀로 두 판이 겹쳐 물면 늦은 쪽은 409", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  w.bootRace = true;
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(409));
});

await t("R7 동의를 거둔 뒤 판이 죽었으면 — 취소만 걸린 채 남지 않고 무응답 판정으로 끝난다(자리가 새지 않게)", async () => {
  const w = world();
  const t0 = 1_000_000_000_000;
  const run = await startedJob(w, "alice");
  await onBoot(run.id, run.boot, w.deps);
  w.usable.delete("alice:memo");
  await sweepAgentJobs(w.deps);                                    // 취소를 건다 — 판은 이미 죽어 박동이 없다
  assert.equal(w.rows.get(run.id)!.cancel_requested, true);
  w.setNow(t0 + (w.policy.silent_sec + 1) * 1000);
  await sweepAgentJobs(w.deps);
  const row = w.rows.get(run.id)!;
  assert.equal(row.status, "failed", "취소가 걸린 작업도 무응답 판정은 탄다");
  assert.ok(w.killed.includes(run.sid));
});

await t("R8 실행 계정이 비활성이 되면 프로젝트 작업도 멈춘다(앱 작업만이 아니다)", async () => {
  const w = world();
  w.projects.add("alice:42");
  const out = await submitAgentJob({ prompt: "일", project_id: 42 }, human("alice"), w.deps);
  await w.drain(0);
  const id = out.id as number;
  const boot = w.launched.find((x) => x.id === id)!.boot;
  await onBoot(id, boot, w.deps);
  w.inactive.add("alice");
  await sweepAgentJobs(w.deps);
  assert.equal(w.rows.get(id)!.cancel_requested, true);
  assert.match(w.rows.get(id)!.cancel_reason ?? "", /활성 구성원이 아닙니다/);
});

await t("X1e 배차 직전 판정을 못 했으면(DB 가 잠깐 막힘) 끝내지 않고 일시로 되돌린다", async () => {
  const w = world();
  w.usable.add("alice:memo");
  w.deps.assertJobAllowed = async () => { throw new Error("connection terminated unexpectedly"); };
  const a = await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  const row = w.rows.get(a.id as number)!;
  assert.equal(row.status, "queued");
  assert.match(row.error ?? "", /판정하지 못했습니다/);
  assert.equal(w.launched.length, 0, "판정 못 한 채 띄우지 않는다");
});

await t("X1f 되돌린 작업은 쉬는 동안 다시 받지 않는다 — 접수·결과 같은 다른 배차에도 · 그 자리는 뒤 작업이 쓴다", async () => {
  const w = world();
  const t0 = 1_000_000_000_000;
  w.policy = { ...w.policy, max_running: 1, max_running_per_member: 1 };
  w.usable.add("alice:memo"); w.usable.add("bob:memo");
  w.failLaunch = "transient";
  const a = await submitAgentJob({ prompt: "앞" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  assert.equal(w.rows.get(a.id as number)!.status, "queued");
  w.failLaunch = false;
  w.setNow(t0 + (LAUNCH_RETRY_GAP_SEC - 1) * 1000);
  const b = await submitAgentJob({ prompt: "뒤" }, appUser("bob", "memo"), w.deps, UI);   // 접수가 배차를 부른다
  await w.drain(0);
  assert.equal(w.rows.get(a.id as number)!.attempts, 1, "쉬는 동안엔 다시 받지 않는다");
  assert.equal(w.rows.get(b.id as number)!.status, "starting", "그 자리는 뒤 작업이 쓴다");
});

await t("P3 앱 주체의 REST(`web`) · MCP(`mcp`) 호출은 앱 화면이 아니다 — 403", async () => {
  const w = world();
  w.usable.add("alice:memo");
  for (const source of ["web", "mcp", ""]) {
    await assert.rejects(submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, { source }), httpErr(403, /앱 토큰/), source);
  }
});

await t("X6 취소 응답 — 본인에게도 지시를 되싣지 않고 · 관리자에게는 남의 답·진행 꼬리도 없다", async () => {
  const w = world();
  const own = await startedJob(w, "alice");
  const job = await onBoot(own.id, own.boot, w.deps);
  await onTick(own.id, job.secret, { tail: "남의 진행" }, w.deps);
  const mine = await cancelAgentJobFor(own.id, appUser("alice", "memo"), w.deps);
  assert.ok(!("prompt" in mine), "취소 응답엔 지시를 싣지 않는다");
  assert.equal(mine.output_tail, "남의 진행", "본인은 진행 꼬리를 본다");
  const other = await startedJob(w, "bob");
  const ojob = await onBoot(other.id, other.boot, w.deps);
  await onTick(other.id, ojob.secret, { tail: "밥의 진행" }, w.deps);
  const byAdmin = await cancelAgentJobFor(other.id, human("root", ["context", "admin"]), w.deps);
  for (const k of ["prompt", "result", "output_tail"]) assert.ok(!(k in byAdmin), `관리자 취소 응답에 ${k} 가 없다`);
  assert.equal(byAdmin.cancel_requested, true);
});

// ── 보기 ─────────────────────────────────────────────────────────────────────
await t("X4 보기 — 본인 · 앱 화면은 그 앱의 제 작업만 · 관리자는 다(앱 화면 밖) · 프롬프트는 본인에게만", async () => {
  const w = world();
  w.usable.add("alice:memo");
  const a = await submitAgentJob({ prompt: "비밀 지시" }, appUser("alice", "memo"), w.deps, UI);
  const id = a.id as number;
  const mine = await getAgentJobFor(id, human("alice"), w.deps);
  assert.equal(mine.prompt, "비밀 지시");
  await assert.rejects(getAgentJobFor(id, human("bob"), w.deps), httpErr(404));
  await assert.rejects(getAgentJobFor(id, appUser("alice", "crm"), w.deps), httpErr(404));
  const admin = await getAgentJobFor(id, human("root", ["context", "admin"]), w.deps);
  assert.ok(!("prompt" in admin), "관리자에게도 남의 프롬프트 원문은 안 준다");
  assert.ok(!("result" in admin) && !("output_tail" in admin), "관리자에게도 남의 답·진행 꼬리는 안 준다(상태·오류만)");
  assert.equal(canSeeJob(w.rows.get(id)!, { userId: "root", scopes: ["admin"], appId: "memo" } as LivelyUser, false), false, "앱 화면 안의 관리자는 관리자로 안 본다");
  //  #4488 — 초대받은 사람이 보내 내 구독·내 자리로 도는 작업은 그 구독의 주인도 본다(취소도 같은 판정). API 키 작업은 보낸 사람만.
  const invitedJob = { ...w.rows.get(id)!, requester: "bob", account_kind: "subscription", account_member: "alice" } as AgentJobRow;
  assert.equal(canSeeJob(invitedJob, { userId: "alice", scopes: ["context"] } as LivelyUser, false), true, "구독 주인은 본다");
  assert.equal(canSeeJob(invitedJob, { userId: "carol", scopes: ["context"] } as LivelyUser, false), false);
  assert.equal(canSeeJob({ ...invitedJob, account_kind: "api_key", account_member: null } as AgentJobRow, { userId: "alice", scopes: ["context"] } as LivelyUser, false), false, "API 키 작업은 보낸 사람만");
  const list = await listAgentJobsFor({}, human("bob"), w.deps);
  assert.deepEqual(list.jobs, []);
  const listAdmin = await listAgentJobsFor({}, human("root", ["admin"]), w.deps);
  assert.equal((listAdmin.jobs as unknown[]).length, 1);
  assert.equal((listAdmin.jobs as Array<Record<string, unknown>>)[0]!.result_preview, null, "관리자 목록엔 남의 답 앞머리가 없다");
  const adminInApp = await listAgentJobsFor({}, { userId: "root", scopes: ["admin"], appId: "memo" } as LivelyUser, w.deps);
  assert.deepEqual(adminInApp.jobs, [], "앱 화면 안의 관리자는 관리자로 안 본다 — 남의 작업이 목록에 안 뜬다");
});

/** 끝났고 걷은 작업 하나(#4828 보존 정리 시험) — 끝난 때를 지금(가짜 시계 = 접수 시각)에서 며칠 전으로 둔다. */
async function endedJob(w: World, prompt: string, endedAgoDays: number): Promise<number> {
  const r = await w.deps.store.insertAgentJob({
    requester: "alice", accountKind: "subscription", accountMember: "alice", appId: null, projectId: 1, cwd: "/work/shared/project/1",
    harness: "claude", model: null, label: null, prompt, resumeConversation: null, resumeJobId: null, timeoutSec: 900, homeless: false, sharedSeat: false, appServerOwn: false, mcpOnly: false, toolAllowlist: null, effort: null,
  }, { ...w.policy, max_queued: 500 });
  assert.ok("row" in r);
  const row = w.rows.get(r.row.id)!;
  Object.assign(row, { status: "done", reaped: true, ended_at: new Date(+row.created_at - endedAgoDays * 86_400_000) });
  return r.row.id;
}

await t("Z1 보존 정리(#4828) — 정책 보존 일수(기본 90일)를 저장소에 넘겨 지난 기록만 지우고 · 0(무기한)이면 저장소를 부르지도 않는다", async () => {
  const w = world();
  const old = await endedJob(w, "91일 전에 끝남", 91);
  const fresh = await endedJob(w, "10일 전에 끝남", 10);
  assert.deepEqual(await pruneAgentJobRecords(w.deps), { deleted: 1, keep_days: 90, transcripts: 0, transcript_keep_days: 14 });
  assert.deepEqual(w.prunedWith, [90], "기본 보존 일수는 90일(상민 2026-10-19)");
  assert.ok(!w.rows.has(old) && w.rows.has(fresh), "보존 기간이 지난 것만 지운다");
  w.policy = { ...w.policy, keep_days: 0 };
  assert.deepEqual(await pruneAgentJobRecords(w.deps), { deleted: 0, keep_days: 0, transcripts: 0, transcript_keep_days: 14 });
  assert.deepEqual(w.prunedWith, [90], "0(무기한)이면 저장소를 부르지 않는다");
});

await t("Z2 보존 기간 설정을 못 읽으면 지우지 않고 던진다 — 기본값(90일)으로 지우지 않게(0 = 무기한을 지킨다 · 격리 리뷰)", async () => {
  const w = world();
  w.policy = { ...w.policy, keep_days: 0 };
  const old = await endedJob(w, "400일 전에 끝남", 400);
  w.policyRowError = true;
  await assert.rejects(pruneAgentJobRecords(w.deps), /막혔다/);
  assert.deepEqual(w.prunedWith, [], "저장소의 지우기를 부르지 않는다");
  assert.ok(w.rows.has(old));
  w.policyRowError = false;
  assert.deepEqual(await pruneAgentJobRecords(w.deps), { deleted: 0, keep_days: 0, transcripts: 0, transcript_keep_days: 14 }, "읽히면 저장된 0(무기한)을 따른다");
  assert.ok(w.rows.has(old));
});

await t("Z3 꽉 찬 판이 이어지면 한 번의 정비에서 여러 판을 돈다(상한까지) — 밀린 기록을 몇 주에 걸쳐 지우지 않게", async () => {
  const w = world();
  for (let i = 0; i < 7; i++) await endedJob(w, `밀린 ${i}`, 100 + i);
  const fresh = await endedJob(w, "어제 끝남", 1);
  assert.deepEqual(await pruneAgentJobRecords(w.deps, { batch: 2, maxRounds: 3 }), { deleted: 6, keep_days: 90, transcripts: 0, transcript_keep_days: 14 });
  assert.equal(w.prunedWith.length, 3, "꽉 찬 판 셋 — 상한에서 멈춘다");
  assert.deepEqual(await pruneAgentJobRecords(w.deps, { batch: 2, maxRounds: 3 }), { deleted: 1, keep_days: 90, transcripts: 0, transcript_keep_days: 14 });
  assert.equal(w.prunedWith.length, 4, "덜 찬 판이 나오면 멈춘다");
  assert.ok(w.rows.has(fresh), "보존 기간 안의 것은 남는다");
});

await t("F1 시작 실패 보고(#4829) — 띄우는 중인 작업은 그 사유로 곧바로 실패 · 컨테이너를 걷고 다음 작업을 띄운다", async () => {
  const w = world();
  const { id, boot, sid } = await startedJob(w);
  assert.deepEqual(await onBootFailed(id, boot, { stage: "boot", status: 503, message: "게이트웨이 바쁨\n둘째 줄" }, w.deps), { ok: true });
  const row = w.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.equal(row.error, "작업 컨테이너가 게이트웨이에서 시작 응답을 받지 못했습니다(503): 게이트웨이 바쁨 둘째 줄");
  assert.equal(row.fail_hash, null, "한 번 쓰면 닫힌다");
  await w.drain(0);
  assert.deepEqual(w.killed, [sid], "컨테이너를 곧바로 걷는다");
  await assert.rejects(onBootFailed(id, boot, { stage: "boot", status: 503 }, w.deps), httpErr(401), "끝난 작업엔 다시 못 쓴다(비밀이 지워졌다)");
});

await t("F2 시작을 받고 응답을 못 받은 판(도는 중 · 박동 전)의 401 보고 — «응답이 컨테이너에 닿지 않았다» 로 끝내고 작업 토큰도 걷는다", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  await onBoot(id, boot, w.deps);                       // 게이트웨이는 시작을 받았다(부트 비밀은 지워졌다)
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(401), "응답을 못 받은 판이 다시 물으면 401");
  await onBootFailed(id, boot, { stage: "boot", status: 401, message: "작업 비밀이 맞지 않습니다" }, w.deps);
  const row = w.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.match(row.error ?? "", /시작 응답을 받지 못했습니다\(게이트웨이는 시작을 받았지만 응답이 컨테이너에 닿지 않았습니다\)/);
  await w.drain(0);
  assert.ok(w.revoked.length >= 1, "도는 중에 만든 작업 AI 토큰을 걷는다");
});

await t("F3 박동이 온 판(살아 있다)은 시작 실패로 못 끝낸다 — 첫 박동이 비밀을 지운다(401) · 대조 뒤 박동이 끼면 409 · 틀린 비밀 · 없는 작업 401", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  await onTick(id, job.secret, { tail: "도는 중" }, w.deps);
  assert.equal(w.rows.get(id)!.fail_hash, null, "첫 박동이 실패 보고 비밀을 지운다");
  await assert.rejects(onBootFailed(id, boot, { stage: "runner", message: "x" }, w.deps), httpErr(401));
  assert.equal(w.rows.get(id)!.status, "running", "도는 작업은 그대로");
  w.usable.add("bob:memo");
  const other = await startedJob(w, "bob");
  await onBoot(other.id, other.boot, w.deps);
  w.beforeFailBoot = (jid) => { w.rows.get(jid)!.fail_hash = null; w.beforeFailBoot = null; };   // 비밀 대조와 끝내기 사이에 첫 박동이 왔다
  await assert.rejects(onBootFailed(other.id, other.boot, { stage: "boot", status: 401 }, w.deps), httpErr(409));
  assert.equal(w.rows.get(other.id)!.status, "running", "경합에서도 도는 작업은 그대로");
  await assert.rejects(onBootFailed(id, "wrong", {}, w.deps), httpErr(401));
  await assert.rejects(onBootFailed(424242, boot, {}, w.deps), httpErr(401));
  await assert.rejects(onBootFailed(id, job.secret, {}, w.deps), httpErr(401), "콜백 비밀로는 열리지 않는다");
});

await t("F4 일시 실패로 대기열에 되돌린 작업 — 앞 컨테이너의 비밀로는 실패를 알릴 수 없다(다음 자리가 새 비밀을 단다)", async () => {
  const w = world();
  w.usable.add("alice:memo");
  w.failLaunch = "transient";
  const out = await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  const id = out.id as number;
  const first = w.launched.find((x) => x.id === id)!.boot;
  assert.equal(w.rows.get(id)!.status, "queued", "일시 실패는 되돌린다");
  await assert.rejects(onBootFailed(id, first, { stage: "boot", status: 0, message: "ECONNREFUSED" }, w.deps), httpErr(401));
  assert.equal(w.rows.get(id)!.status, "queued", "되돌린 작업은 그대로 기다린다");
});

await t("F5 감시는 결과를 받은 지 REAP_DELAY 가 안 된 작업을 걷지 않는다(판이 스스로 빠질 틈) · 지나면 걷는다(#4834 곁가지)", async () => {
  const w = world();
  const { id, boot, sid } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  await onResult(id, job.secret, { exit_code: 0, result: { text: "답", is_error: false } }, w.deps);
  w.later.length = 0;                                   // 결과 보고가 미룬 걷기를 잃었다고 치자(게이트웨이가 내려갔다)
  const t0 = +w.rows.get(id)!.ended_at!;
  w.setNow(t0 + 500);
  await sweepAgentJobs(w.deps);
  assert.deepEqual(w.killed, [], "0.5초 뒤의 감시는 걷지 않는다");
  w.setNow(t0 + REAP_DELAY_MS + 1);
  await sweepAgentJobs(w.deps);
  assert.deepEqual(w.killed, [sid], "틈이 지난 다음 감시가 걷는다");
  assert.equal(w.rows.get(id)!.reaped, true);
});

await t("HL3 홈 없는 작업(#4891) — 접수 표시가 행 · 보기 응답(homeless)에 실린다 · 사람 도구로 보낸 작업은 false", async () => {
  const w = world();
  const row = await enqueueAgentJob({
    requester: "alice", accountKind: "api_key", accountMember: null, appId: "crm", projectId: null, cwd: "/work/apps/crm", harness: "claude",
    model: null, label: null, prompt: "앱 서버가 보낸 일", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: true, sharedSeat: false, appServerOwn: false, mcpOnly: false, toolAllowlist: null, effort: null,
  }, w.policy, w.deps);
  assert.equal(row.homeless, true);
  assert.equal(publicJob(row, { own: true }).homeless, true);
  w.usable.add("alice:memo");
  const mine = await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI);
  assert.equal(mine.homeless, false, "사람이 보낸 작업은 사람 자리");
  assert.equal(w.rows.get(mine.id as number)!.homeless, false);
});

await t("SS1 공용 시트(#5081) — 배차가 시트 묶음을 자리 주기에 넘긴다(보낸 사람당 + 시트 전체) · 못 읽으면 빈 묶음 · 사람 도구 접수는 표시 false", async () => {
  const shared = (requester: string): NewAgentJob => ({
    requester, accountKind: "subscription", accountMember: "seat", appId: "crm", projectId: null, cwd: "/work/apps/crm", harness: "claude",
    model: null, label: null, prompt: `${requester} 의 질문`, resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: true, appServerOwn: false, mcpOnly: false, toolAllowlist: null, effort: null,
  });
  const w = world();
  w.policy = { ...w.policy, max_running: 4, max_running_per_member: 1, max_running_per_service_seat: 2 };
  w.sharedSeats = new Set(["seat"]);
  w.usable.add("seat:crm");   // 가짜 판정은 자리의 구성원으로 본다(진짜 판정 — 보낸 사람의 동의 — 은 service.assertSharedSeatJob · SS3)
  for (const who of ["alice", "bob", "carol"]) await enqueueAgentJob(shared(who), w.policy, w.deps);
  await w.drain(0);
  assert.ok(w.claimSeats.length > 0 && w.claimSeats.every((s) => s?.has("seat")), "배차가 시트 묶음을 넘겼다(관측 장치)");
  assert.deepEqual(w.launched.map((l) => w.rows.get(l.id)!.requester), ["alice", "bob"], "보낸 사람당 1 · 시트 전체 2 — 셋째는 기다린다");
  assert.equal(w.inserted.every((j) => j.sharedSeat === true), true);
  //  공용 시트 목록을 못 읽으면 빈 묶음으로 — 시트 계정 하나로 세는 종전 셈(더 좁다)으로 하나만 띄운다.
  const e = world();
  e.policy = { ...e.policy, max_running: 4, max_running_per_member: 1, max_running_per_service_seat: 2 };
  e.sharedSeats = "error";
  e.usable.add("seat:crm");
  for (const who of ["alice", "bob"]) await enqueueAgentJob(shared(who), e.policy, e.deps);
  await e.drain(0);
  assert.ok(e.claimSeats.length > 0 && e.claimSeats.every((s) => s !== undefined && s.size === 0), "읽기 실패 → 빈 묶음");
  assert.equal(e.launched.length, 1, "시트 계정 하나로 센다");
  //  사람 도구(agent_job_run)로 보낸 작업은 공용 시트 표시를 달지 않는다(본인 구독뿐).
  const h = world();
  h.usable.add("alice:memo");
  await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), h.deps, UI);
  assert.equal(h.inserted.at(-1)!.sharedSeat, false);
});

await t("SS2 공용 시트(#5081) 작업 보기 — 시트 계정(구독 주인)은 남의 작업을 못 보고 못 끊는다 · 보낸 사람은 본다 · 공용 시트가 아닌 구독 주인은 종전대로", async () => {
  const w = world();
  const r = await w.deps.store.insertAgentJob({
    requester: "alice", accountKind: "subscription", accountMember: "seat", appId: "crm", projectId: null, cwd: "/work/apps/crm", harness: "claude",
    model: null, label: null, prompt: "앨리스의 질문", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: true, appServerOwn: false, mcpOnly: false, toolAllowlist: null, effort: null,
  }, w.policy);
  assert.ok("row" in r);
  const id = r.row.id;
  await assert.rejects(getAgentJobFor(id, human("seat"), w.deps), httpErr(404), "시트 계정은 공용 시트 작업을 못 본다");
  await assert.rejects(cancelAgentJobFor(id, human("seat"), w.deps), httpErr(404), "시트 계정은 공용 시트 작업을 못 끊는다");
  assert.equal(w.rows.get(id)!.cancel_requested, false);
  assert.equal((await getAgentJobFor(id, human("alice"), w.deps)).prompt, "앨리스의 질문", "보낸 사람은 본다");
  const admin = await getAgentJobFor(id, human("root", ["context", "admin"]), w.deps);
  assert.ok(!("prompt" in admin), "관리자는 상태 · 오류만(종전)");
  assert.equal(canSeeJob(w.rows.get(id)!, human("seat"), true), false);
  assert.equal(canSeeJob(w.rows.get(id)!, human("seat"), false), true, "표시가 없으면 구독 주인 가지(종전 #4488)");
  //  공용 시트가 아닌 구독(초대받은 사람이 주인 세션에서 보냄)은 주인이 여전히 보고 끊는다.
  const inv = await w.deps.store.insertAgentJob({
    requester: "bob", accountKind: "subscription", accountMember: "seat", appId: "crm", projectId: null, cwd: "/work/apps/crm", harness: "claude",
    model: null, label: null, prompt: "밥의 일", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: false, appServerOwn: false, mcpOnly: false, toolAllowlist: null, effort: null,
  }, { ...w.policy, max_queued: 50 });
  assert.ok("row" in inv);
  assert.equal((await getAgentJobFor(inv.row.id, human("seat"), w.deps)).status, "queued", "공용 시트가 아닌 구독 주인은 본다");
  await cancelAgentJobFor(inv.row.id, human("seat"), w.deps);
  assert.equal(w.rows.get(inv.row.id)!.status, "canceled", "공용 시트가 아닌 구독 주인은 끊는다");
});

await t("SS3 공용 시트 재판정(#5081 assertSharedSeatJob) — 시트의 사실은 시트 계정으로 · 보낸 사람의 사실은 보낸 사람으로 · 앱 동의는 보낸 사람의 것", async () => {
  const job = { account_kind: "subscription", account_member: "seat", requester: "alice", app_id: "crm", project_id: null, cwd: "/work/apps/crm" } as const;
  type F = { active: boolean; elevated: boolean };
  const loaders = (o: { consented?: boolean; seat?: F; alice?: F; appOk?: Set<string> } = {}) => {
    const seen = { consented: [] as string[], facts: [] as string[], app: [] as string[] };
    return {
      seen,
      l: {
        seatConsented: async (m: string) => { seen.consented.push(m); return o.consented ?? true; },
        memberFacts: async (m: string) => { seen.facts.push(m); return (m === "seat" ? o.seat : m === "alice" ? o.alice : undefined) ?? { active: true, elevated: false }; },
        assertAppUsable: async (m: string, app: string) => { seen.app.push(`${m}:${app}`); if (o.appOk && !o.appOk.has(m)) throw new HttpError(403, `앱 '${app}' 사용 동의(grant)가 없습니다`); },
      },
    };
  };
  const ok1 = loaders({ appOk: new Set(["alice"]) });
  await assertSharedSeatJob(job, ok1.l);
  assert.deepEqual(ok1.seen.consented, ["seat"], "지정은 시트 계정으로 본다");
  assert.deepEqual(ok1.seen.facts.sort(), ["alice", "seat"]);
  assert.deepEqual(ok1.seen.app, ["alice:crm"], "앱 동의는 보낸 사람의 것(시트 계정의 동의가 아니다)");
  //  시트만 높은 권한 · 보낸 사람은 기본 권한 → 거절(사실을 바꿔 읽으면 통과해 버린다)
  await assert.rejects(assertSharedSeatJob(job, loaders({ seat: { active: true, elevated: true } }).l), httpErr(409, /높은 권한/));
  //  보낸 사람만 비활성 · 시트는 활성 → 거절
  await assert.rejects(assertSharedSeatJob(job, loaders({ alice: { active: false, elevated: false } }).l), httpErr(409, /보낸 사람\(alice\)/));
  //  시트만 비활성 → 거절
  await assert.rejects(assertSharedSeatJob(job, loaders({ seat: { active: false, elevated: false } }).l), httpErr(409, /공용 시트 계정\(seat\)이 활성/));
  //  보낸 사람이 높은 권한이어도 시트가 기본 권한이면 통과(보낸 사람의 권한은 작업 토큰이 따로 좁힌다 — 앱 동의 ∩ 그 사람)
  await assertSharedSeatJob(job, loaders({ alice: { active: true, elevated: true } }).l);
  //  지정이 풀림 → 거절 · 보낸 사람의 앱 동의 없음 → 403 · 그때 시트 계정에 동의가 있어도 소용없다
  await assert.rejects(assertSharedSeatJob(job, loaders({ consented: false }).l), httpErr(409, /지정이 풀렸습니다/));
  await assert.rejects(assertSharedSeatJob(job, loaders({ appOk: new Set(["seat"]) }).l), httpErr(403, /동의/));
  //  모양이 틀리면(프로젝트 폴더) 사실과 무관하게 거절하고 앱 판정까지 가지 않는다
  const shape = loaders();
  await assert.rejects(assertSharedSeatJob({ ...job, project_id: 3, cwd: "/work/shared/project/3" }, shape.l), httpErr(409, /프로젝트 폴더/));
  assert.deepEqual(shape.seen.app, []);
});

// ══ #5101 API 키 작업의 대화 기록 — 첫 말이 돌려준다(B1~B3) · 받기 전 문(G1) · 판이 올린다(T5~T8) · 정리(P1) — 태스크 #5101 · 지식 app-ai-run-resume-asbuilt-5101 ══
//  이게 틀리면: API 키 작업의 이어받기 · 형식 재시도가 «대화 없음» 으로 죽거나, 남의 대화가 되살아나거나, 구독 작업의 기록이 게이트웨이에 쌓이거나,
//  아무나 큰 본문 · 압축 폭탄으로 게이트웨이를 붙잡는다.
const CONV_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", CONV_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
/** 프로젝트 폴더의 API 키(또는 구독) 작업 하나를 넣고 띄운다 — 앞 작업(resumeJobId)과 그 대화를 이어받을 수도 있다. */
async function keyJob(w: World, o: { account?: "api_key" | "subscription"; resumeJobId?: number | null; resumeConv?: string | null } = {}): Promise<{ id: number; boot: string }> {
  const account = o.account ?? "api_key";
  const row = await enqueueAgentJob({
    requester: "alice", accountKind: account, accountMember: account === "subscription" ? "alice" : null, appId: null, projectId: 1, cwd: "/work/shared/project/1",
    harness: "claude", model: null, label: null, prompt: "일", resumeConversation: o.resumeConv ?? null, resumeJobId: o.resumeJobId ?? null, timeoutSec: 900,
    homeless: false, sharedSeat: false, appServerOwn: false, mcpOnly: false, toolAllowlist: null, effort: null,
  }, w.policy, w.deps);
  await w.drain(0);
  return { id: row.id, boot: w.launched.find((x) => x.id === row.id)!.boot };
}
const gz = (s: string): Buffer => zlibSync.gzipSync(Buffer.from(s, "utf8"));

await t("B1(#5101) 이어받는 API 키 작업 — 첫 말에 앞 작업의 대화 기록(같은 대화) · 올리기 켜짐(상한) · --resume <대화> --fork-session", async () => {
  const w = world();
  const first = await keyJob(w);
  const fj = await onBoot(first.id, first.boot, w.deps);
  assert.equal(fj.transcriptMax, TRANSCRIPT_GZ_MAX, "API 키 작업은 끝에 대화 기록을 올린다");
  assert.equal(fj.transcript, undefined, "새 대화는 되돌릴 기록이 없다");
  assert.ok(!fj.argv.includes("--resume") && !fj.argv.includes("--fork-session"));
  w.transcripts.set(first.id, { conv: CONV_A, gz: gz('{"type":"user"}\n'), raw: 16 });
  await w.deps.store.finishAgentJob(first.id, { status: "done", error: null, conversationId: CONV_A });
  const next = await keyJob(w, { resumeJobId: first.id, resumeConv: CONV_A });
  const nj = await onBoot(next.id, next.boot, w.deps);
  assert.equal(nj.transcript?.conv, CONV_A);
  assert.equal(zlibSync.gunzipSync(Buffer.from(nj.transcript!.gz, "base64")).toString("utf8"), '{"type":"user"}\n', "보관한 그대로");
  assert.equal(nj.transcriptRawMax, TRANSCRIPT_RAW_MAX);
  const i = nj.argv.indexOf("--resume");
  assert.ok(i > 0 && nj.argv[i + 1] === CONV_A && nj.argv[i + 2] === "--fork-session", "앞 대화를 갈라서 잇는다");
  assert.equal(w.rows.get(next.id)!.status, "running");
});

await t("B2(#5101) 이어받는 API 키 작업 — 기록이 없거나 다른 대화의 기록이면 돌리지 않는다(실패로 끝남 · 토큰 회수 · 걷기)", async () => {
  for (const kind of ["없음", "다른 대화"] as const) {
    const w = world();
    const first = await keyJob(w);
    await onBoot(first.id, first.boot, w.deps);
    if (kind === "다른 대화") w.transcripts.set(first.id, { conv: CONV_B, gz: gz("x"), raw: 1 });
    await w.deps.store.finishAgentJob(first.id, { status: "done", error: null, conversationId: CONV_A });
    const next = await keyJob(w, { resumeJobId: first.id, resumeConv: CONV_A });
    await assert.rejects(onBoot(next.id, next.boot, w.deps), httpErr(410), kind);
    const row = w.rows.get(next.id)!;
    assert.equal(row.status, "failed", kind); assert.match(row.error!, /이어받을 대화 기록이 없습니다/, kind);
    assert.ok(w.revoked.includes(tokHash(next.id)), `${kind} — 방금 만든 작업 토큰은 버린다`);
    await w.drain(0);
    assert.ok(w.killed.includes(row.session_id!), `${kind} — 걷는다`);
  }
});

await t("B3(#5101) 구독 작업 — 대화는 그 사람의 홈에 남는다: 올리기 꺼짐 · 되돌리기 없음 · 이어받기는 --fork-session", async () => {
  const w = world();
  const first = await keyJob(w, { account: "subscription" });
  const fj = await onBoot(first.id, first.boot, w.deps);
  assert.equal(fj.transcriptMax, undefined); assert.equal(fj.transcript, undefined);
  await w.deps.store.finishAgentJob(first.id, { status: "done", error: null, conversationId: CONV_A });
  const next = await keyJob(w, { account: "subscription", resumeJobId: first.id, resumeConv: CONV_A });
  const nj = await onBoot(next.id, next.boot, w.deps);
  assert.equal(nj.transcript, undefined, "게이트웨이 기록을 찾지 않는다");
  assert.ok(nj.argv.includes("--fork-session"));
  assert.equal(w.rows.get(next.id)!.status, "running");
});

await t("T5~T8(#5101) 판의 대화 기록 보고 — 비밀 틀림 401 · gzip 아님/대화 id 없음/풀면 상한 초과 400 · 끝난 작업 410 · 구독 작업은 안 적음 · 정상은 적는다(풀린 크기)", async () => {
  const w = world();
  const job = await keyJob(w);
  const b = await onBoot(job.id, job.boot, w.deps);
  const body = gz('{"a":1}\n{"b":2}\n');
  await assert.rejects(onTranscript(job.id, "wrong", body, CONV_A, w.deps), httpErr(401));
  await assert.rejects(onTranscript(job.id, b.secret, Buffer.from("not gzip"), CONV_A, w.deps), httpErr(400, /gzip/));
  await assert.rejects(onTranscript(job.id, b.secret, { a: 1 }, CONV_A, w.deps), httpErr(400, /gzip/), "JSON 으로 읽힌 본문");
  await assert.rejects(onTranscript(job.id, b.secret, body, undefined, w.deps), httpErr(400, /대화 id/));
  await assert.rejects(onTranscript(job.id, b.secret, body, "../../etc/passwd", w.deps), httpErr(400, /대화 id/));
  const bomb = zlibSync.gzipSync(Buffer.alloc(TRANSCRIPT_RAW_MAX + 1, 0x61));
  assert.ok(bomb.length < TRANSCRIPT_GZ_MAX, "압축하면 작다(폭탄)");
  await assert.rejects(onTranscript(job.id, b.secret, bomb, CONV_A, w.deps), httpErr(400, /풀 수 없습니다/));
  await assert.rejects(onTranscript(job.id, b.secret, Buffer.concat([Buffer.from([0x1f, 0x8b]), Buffer.alloc(TRANSCRIPT_GZ_MAX)]), CONV_A, w.deps), httpErr(413));
  assert.equal(w.transcripts.size, 0, "거절은 적지 않는다");
  assert.deepEqual(await onTranscript(job.id, b.secret, body, [CONV_A.toUpperCase()], w.deps), { ok: true, stored: true });
  assert.deepEqual(w.transcripts.get(job.id), { conv: CONV_A, gz: body, raw: 16 }, "대화 id(소문자) · 본문 그대로 · 풀린 크기");
  assert.deepEqual(await onTranscript(job.id, b.secret, gz("다른 것"), CONV_A, w.deps), { ok: true, stored: false }, "한 번만 받는다(되풀이해 큰 본문을 다시 쓰게 하지 않는다)");
  assert.deepEqual(w.transcripts.get(job.id)!.gz, body, "처음 것 그대로");
  const sub = await keyJob(w, { account: "subscription" });
  const sb = await onBoot(sub.id, sub.boot, w.deps);
  assert.deepEqual(await onTranscript(sub.id, sb.secret, body, CONV_A, w.deps), { ok: true, stored: false }, "구독 작업은 게이트웨이에 안 둔다");
  await w.deps.store.finishAgentJob(job.id, { status: "done", error: null });
  await assert.rejects(onTranscript(job.id, b.secret, body, CONV_A, w.deps), httpErr(410));
});

await t("B4(#5082) 도커 실행면의 구독 작업 — projects/ 를 작업마다 덮어 대화가 홈에 남지 않는다: 올리기 켜짐 · 이어받으면 보관한 기록을 돌려준다 · 없으면 돌리지 않는다 · 받는 문은 구독 작업도 받는다", async () => {
  const w = world();
  w.deps.subscriptionTranscripts = true;
  const first = await keyJob(w, { account: "subscription" });
  const fj = await onBoot(first.id, first.boot, w.deps);
  assert.equal(fj.transcriptMax, TRANSCRIPT_GZ_MAX, "구독 작업도 끝에 대화 기록을 올린다");
  assert.equal(fj.transcriptRawMax, TRANSCRIPT_RAW_MAX);
  assert.equal(fj.transcript, undefined, "새 대화는 되돌릴 기록이 없다");
  assert.deepEqual(await transcriptGate(first.id, fj.secret, w.deps), { take: true }, "받는 문이 구독 작업도 받는다");
  assert.deepEqual(await onTranscript(first.id, fj.secret, gz('{"type":"user"}\n'), CONV_A, w.deps), { ok: true, stored: true });
  await w.deps.store.finishAgentJob(first.id, { status: "done", error: null, conversationId: CONV_A });
  const next = await keyJob(w, { account: "subscription", resumeJobId: first.id, resumeConv: CONV_A });
  const nj = await onBoot(next.id, next.boot, w.deps);
  assert.equal(nj.transcript?.conv, CONV_A, "형식 재시도 · 앱의 이어받기는 보관한 그 대화를 되돌려 잇는다");
  assert.equal(zlibSync.gunzipSync(Buffer.from(nj.transcript!.gz, "base64")).toString("utf8"), '{"type":"user"}\n');
  const i = nj.argv.indexOf("--resume");
  assert.ok(i > 0 && nj.argv[i + 1] === CONV_A && nj.argv[i + 2] === "--fork-session");
  //  기록이 없으면 — 홈에도 없으니 돌리지 않는다(하네스가 «대화 없음» 으로 죽기 전에 까닭을 남긴다).
  const lone = await keyJob(w, { account: "subscription" });
  await onBoot(lone.id, lone.boot, w.deps);
  await w.deps.store.finishAgentJob(lone.id, { status: "done", error: null, conversationId: CONV_B });
  const orphan = await keyJob(w, { account: "subscription", resumeJobId: lone.id, resumeConv: CONV_B });
  await assert.rejects(onBoot(orphan.id, orphan.boot, w.deps), httpErr(410));
  assert.match(w.rows.get(orphan.id)!.error!, /이어받을 대화 기록이 없습니다/);
  //  끄면 종전 그대로(B3 와 같다) — 받는 문도 구독 작업은 안 받는다.
  w.deps.subscriptionTranscripts = false;
  const off = await keyJob(w, { account: "subscription" });
  const ob = await onBoot(off.id, off.boot, w.deps);
  assert.equal(ob.transcriptMax, undefined);
  assert.deepEqual(await transcriptGate(off.id, ob.secret, w.deps), { take: false });
  assert.deepEqual(await onTranscript(off.id, ob.secret, gz("x"), CONV_A, w.deps), { ok: true, stored: false });
});

await t("V1b(#5082) 사람 도구의 이어받기 — 구독 작업의 기록 자리를 덮는 실행면(도커)이면 게이트웨이가 보관한 그 대화 기록이 있어야 접수한다(없거나 다른 대화면 409 — 띄운 뒤 부트에서야 실패하지 않게) · 끄면 종전대로(대화가 홈에 남는다)", async () => {
  const w = world();
  w.usable.add("alice:memo");
  w.policy = { ...w.policy, max_running: 5, max_running_per_member: 5 };
  w.deps.subscriptionTranscripts = true;
  const a = await submitAgentJob({ prompt: "처음" }, appUser("alice", "memo"), w.deps, UI);
  const id = a.id as number;
  Object.assign(w.rows.get(id)!, { status: "done", conversation_id: CONV_A });
  const before = w.rows.size;
  await assert.rejects(submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI), httpErr(409, /이어받을 대화 기록이 없습니다.*transcript_keep_days/));
  w.transcripts.set(id, { conv: CONV_B, gz: gz("x"), raw: 1 });
  await assert.rejects(submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI), httpErr(409, /이어받을 대화 기록이 없습니다/));
  assert.equal(w.rows.size, before, "접수하지 않았다(행 없음)");
  w.transcripts.set(id, { conv: CONV_A, gz: gz("x"), raw: 1 });
  const b = await submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI);
  assert.equal(w.rows.get(b.id as number)!.resume_job_id, id);
  w.deps.subscriptionTranscripts = false;
  w.transcripts.delete(id);
  const c = await submitAgentJob({ prompt: "또", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI);
  assert.equal(w.rows.get(c.id as number)!.resume_conversation, CONV_A, "끄면 기록 없이 접수(종전)");
});

await t("P1(#5101) 대화 기록 정리 — transcript_keep_days(기본 14)로 기록만 비운다 · keep_days 0(행 무기한)이어도 돈다 · 0(보관 안 함)이면 끝난 작업의 기록을 다 비운다", async () => {
  const w = world();
  const old = await endedJob(w, "20일 전", 20);
  const fresh = await endedJob(w, "3일 전", 3);
  w.transcripts.set(old, { conv: CONV_A, gz: gz("x"), raw: 1 }); w.transcripts.set(fresh, { conv: CONV_B, gz: gz("y"), raw: 1 });
  w.policy = { ...w.policy, keep_days: 0 };
  assert.deepEqual(await pruneAgentJobRecords(w.deps), { deleted: 0, keep_days: 0, transcripts: 1, transcript_keep_days: 14 });
  assert.deepEqual(w.prunedTranscriptsWith, [14]);
  assert.ok(!w.transcripts.has(old) && w.transcripts.has(fresh), "지난 기록만");
  assert.ok(w.rows.has(old), "행은 남는다");
  w.policy = { ...w.policy, transcript_keep_days: 0 };
  assert.deepEqual(await pruneAgentJobRecords(w.deps), { deleted: 0, keep_days: 0, transcripts: 1, transcript_keep_days: 0 });
  assert.deepEqual(w.prunedTranscriptsWith, [14, 0], "0 은 «보관 안 함» — 남은 기록을 비운다");
  assert.ok(!w.transcripts.has(fresh) && w.rows.has(fresh), "3일 된 기록도 비우고 행은 남긴다");
});

await t("G1(#5101) 대화 기록 받기 전 문 — 비밀 틀림 401 · 끝난 작업 410 · 구독 작업 · 이미 받음 · 보관 꺼짐(0)이면 받지 않음(풀지도 않음) · 첫 말도 올리기를 끈다", async () => {
  const w = world();
  w.policy = { ...w.policy, max_running: 5, max_running_per_member: 5 };   // 한 사람의 작업 셋이 함께 돈다(기본 상한 2)
  const job = await keyJob(w);
  const b = await onBoot(job.id, job.boot, w.deps);
  await assert.rejects(transcriptGate(job.id, "wrong", w.deps), httpErr(401));
  assert.deepEqual(await transcriptGate(job.id, b.secret, w.deps), { take: true });
  const sub = await keyJob(w, { account: "subscription" });
  const sb = await onBoot(sub.id, sub.boot, w.deps);
  assert.deepEqual(await transcriptGate(sub.id, sb.secret, w.deps), { take: false }, "구독 작업");
  w.policy = { ...w.policy, transcript_keep_days: 0 };
  assert.deepEqual(await transcriptGate(job.id, b.secret, w.deps), { take: false }, "보관 꺼짐");
  assert.deepEqual(await onTranscript(job.id, b.secret, gz("x"), CONV_A, w.deps), { ok: true, stored: false });
  assert.equal(w.transcripts.size, 0);
  const off = await keyJob(w);
  assert.equal((await onBoot(off.id, off.boot, w.deps)).transcriptMax, undefined, "보관이 꺼지면 판이 올리지 않는다");
  w.policy = { ...w.policy, transcript_keep_days: 14 };
  await onTranscript(job.id, b.secret, gz("x"), CONV_A, w.deps);
  assert.deepEqual(await transcriptGate(job.id, b.secret, w.deps), { take: false }, "이미 받음");
  await w.deps.store.finishAgentJob(job.id, { status: "done", error: null });
  await assert.rejects(transcriptGate(job.id, b.secret, w.deps), httpErr(410));
});

// ══ 앱 AI 작업의 «라이블리 MCP 만»(매니페스트 ai.mcp_only) — 판이 뜰 때 하네스 인자(사양 S17 · S18 · S20~S23) · 사람이 보내는 작업의 이어받기(S24) ══
//  값은 접수 때 작업 행에 실렸다 — 판이 뜰 때는 그 행의 값(jobMcpOnly)만 읽는다.
//  이게 틀리면: «MCP 만» 작업이 셸 · 파일 · 웹을 연 채 돌거나(값을 못 읽고도 띄움 · 작업 폴더 설정의 명령), 선언하지 않은 작업이 도구를 잃는다.
/** 그 깃발들과 각각 바로 뒤 인자를 뺀 나머지 — «그것 말고는 같다» 를 대조한다. */
const without = (a: string[], ...flags: string[]): string[] =>
  flags.reduce((acc, f) => { const i = acc.indexOf(f); return i < 0 ? acc : [...acc.slice(0, i), ...acc.slice(i + 2)]; }, a);
const count = (a: string[], flag: string): number => a.filter((x) => x === flag).length;

await t("mcp_only S17·S22 «MCP 만» 작업(값 true) — `--tools` 바로 뒤 빈 문자열 · 라이블리 MCP(자리표 · 작업 토큰) 그대로 · 그 밖의 인자는 값 false 인 같은 작업과 같다(S23 설정 출처 말고)", async () => {
  const boot = async (mcpOnly: boolean) => {
    const w = world();
    const asked: number[] = [];
    w.deps.jobMcpOnly = async (job) => { asked.push(job.id); return mcpOnly; };
    const s = await startedJob(w);
    return { w, id: s.id, asked, job: await onBoot(s.id, s.boot, w.deps) };
  };
  const on = await boot(true), off = await boot(false);
  assert.ok(on.asked.length >= 1 && on.asked.every((x) => x === on.id), `그 작업의 값을 읽는다: ${JSON.stringify(on.asked)}`);
  const a = on.job.argv;
  const at = a.indexOf("--tools");
  assert.ok(at > 0, JSON.stringify(a));
  assert.equal(a[at + 1], "", "빈 문자열 인자 하나로 내장 도구를 모두 끈다");
  assert.equal(count(a, "--tools"), 1);
  assert.equal(a[a.indexOf("--mcp-config") + 1], MCP_CONFIG_PLACEHOLDER);
  assert.ok(a.includes("--strict-mcp-config"));
  assert.equal(a[a.indexOf("--settings") + 1], JSON.stringify({ disableAllHooks: true }));
  const lv = (on.job.mcp as any).mcpServers.lively;
  assert.equal(lv.headers.Authorization, `Bearer tok-${on.id}`, "작업 토큰으로 붙는 라이블리 MCP 는 그대로");
  assert.equal(JOB_SHELL_HEADER in lv.headers, false, "셸이 없으니 알리지 않는다(#6705)");
  assert.equal(on.w.rows.get(on.id)!.status, "running");
  assert.ok(!off.job.argv.includes("--tools"), `S19 «MCP 만» 이 아니면 없다: ${JSON.stringify(off.job.argv)}`);
  assert.deepEqual(without(a, "--tools", "--setting-sources"), off.job.argv);
});

await t("mcp_only S22 판이 뜰 때 값이 false 면 종전 인자 — `--tools` · `--setting-sources` 없음 · 라이블리 MCP 그대로", async () => {
  const w = world();
  w.deps.jobMcpOnly = async () => false;
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  assert.ok(!job.argv.includes("--tools"), JSON.stringify(job.argv));
  assert.ok(!job.argv.includes("--setting-sources"), `S23 앱 판 지시도 없으면 없다: ${JSON.stringify(job.argv)}`);
  assert.equal(job.argv[job.argv.indexOf("--mcp-config") + 1], MCP_CONFIG_PLACEHOLDER);
  assert.equal(w.rows.get(id)!.status, "running");
});

await t("mcp_only S22·S16 값을 읽는 자리(jobMcpOnly) · 접수 입력의 «MCP 만» 값은 필수 — 빠지면 타입 검사가 잡는다(빠진 배선이 조용히 «도구 열림» 이 되지 않게)", () => {
  const w = world();
  const needsDeps = (_: AgentJobDeps): void => undefined;
  needsDeps(w.deps);
  // @ts-expect-error 작업 행 읽기가 빠졌다
  needsDeps({ ...w.deps, jobMcpOnly: undefined });
  const needsJob = (_: NewAgentJob): void => undefined;
  const job: NewAgentJob = {
    requester: "alice", accountKind: "subscription", accountMember: "alice", appId: "memo", projectId: null, cwd: "/work/apps/memo", harness: "claude",
    model: null, label: null, prompt: "일", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: false, appServerOwn: false, mcpOnly: false, toolAllowlist: null, effort: null,
  };
  needsJob(job);
  // @ts-expect-error 접수 입력에 «MCP 만» 값이 없다
  needsJob({ ...job, mcpOnly: undefined });
});

await t("mcp_only S20 앱 판 지시와 함께 — system · 지시 파일 자리표 · 설정 출처 user(한 번) · `--tools \"\"` · 라이블리 MCP 가 모두 실린다", async () => {
  const w = world();
  w.deps.jobSystem = async () => "정책 표를 조회해 답하라";
  w.deps.jobMcpOnly = async () => true;
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  assert.equal(job.system, "정책 표를 조회해 답하라");
  assert.equal(job.argv[job.argv.indexOf("--append-system-prompt-file") + 1], SYSTEM_PROMPT_PLACEHOLDER);
  assert.equal(count(job.argv, "--setting-sources"), 1, JSON.stringify(job.argv));
  assert.equal(job.argv[job.argv.indexOf("--setting-sources") + 1], "user");
  assert.equal(count(job.argv, "--tools"), 1, JSON.stringify(job.argv));
  assert.equal(job.argv[job.argv.indexOf("--tools") + 1], "");
  assert.equal(job.argv[job.argv.indexOf("--mcp-config") + 1], MCP_CONFIG_PLACEHOLDER);
});

await t("mcp_only S23 «MCP 만» 작업은 앱 판 지시가 없어도 `--setting-sources user`(작업 폴더 설정이 명령을 못 돌리게) · 둘 다면 한 번 · 지시만이면 종전대로 · 둘 다 없으면 없다", async () => {
  const argvOf = async (mcpOnly: boolean, system: string | null): Promise<string[]> => {
    const w = world();
    w.deps.jobMcpOnly = async () => mcpOnly;
    if (system !== null) w.deps.jobSystem = async () => system;
    const s = await startedJob(w);
    return (await onBoot(s.id, s.boot, w.deps)).argv;
  };
  for (const [mcpOnly, system, want] of [[true, null, 1], [true, "판 지시", 1], [false, "판 지시", 1], [false, null, 0]] as const) {
    const a = await argvOf(mcpOnly, system);
    const what = `MCP 만 ${mcpOnly} · 지시 ${system !== null}: ${JSON.stringify(a)}`;
    assert.equal(count(a, "--setting-sources"), want, what);
    if (want) assert.equal(a[a.indexOf("--setting-sources") + 1], "user", what);
  }
});

await t("mcp_only S18 단발(bare) 작업 — «MCP 만» 이어도 `--tools` 는 한 번 · MCP 없음 · 그 밖의 인자는 종전 단발과 같다(S23 설정 출처 말고)", async () => {
  const bootArgv = async (mcpOnly: boolean): Promise<string[]> => {
    const w = world();
    w.usable.add("alice:memo");
    w.deps.jobMcpOnly = async () => mcpOnly;
    const row = await enqueueAgentJob({
      requester: "alice", accountKind: "subscription", accountMember: "alice", appId: "memo", projectId: null, cwd: "/work/apps/memo", harness: "claude",
      model: null, label: null, prompt: "요약", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: false, appServerOwn: false, bare: true, mcpOnly, toolAllowlist: null, effort: null,
    }, w.policy, w.deps);
    await w.drain(0);
    return (await onBoot(row.id, w.launched.find((x) => x.id === row.id)!.boot, w.deps)).argv;
  };
  const both = await bootArgv(true), bare = await bootArgv(false);
  assert.equal(count(both, "--tools"), 1, JSON.stringify(both));
  assert.equal(both[both.indexOf("--tools") + 1], "");
  assert.ok(!both.includes("--mcp-config"), "단발은 MCP 없음");
  assert.ok(count(both, "--setting-sources") <= 1, JSON.stringify(both));
  assert.deepEqual(without(both, "--setting-sources"), without(bare, "--setting-sources"));
});

await t("mcp_only S21 판이 뜰 때 «MCP 만» 값을 못 읽으면(던짐) 그 작업은 돌지 않는다 — 실패(사유) · 만든 토큰 폐기 · 410", async () => {
  const w = world();
  w.deps.jobMcpOnly = async () => { throw new Error("작업 행의 «MCP 만» 칸을 읽지 못했습니다(가짜)"); };
  const { id, boot } = await startedJob(w);
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(410));
  const row = w.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.ok((row.error ?? "").trim().length > 0, "사유가 남는다");
  assert.deepEqual(w.minted.filter((m) => !w.revoked.includes(tokHash(m))), [], "판에 안 간 토큰을 남기지 않는다");
});

// ── S24 사람이 보내는 작업의 이어받기 — 앱 AI 실행이 «MCP 만» 으로 시작한 대화를 이 길로 이어도 도구를 열지 않는다 ──
/** 앱 AI 실행이 넣은 것과 같은 끝난 작업(alice · memo 앱 · 구독) 하나 — 그 행에 «MCP 만» 값을 싣는다. */
async function priorJob(w: World, mcpOnly: boolean): Promise<number> {
  w.usable.add("alice:memo");
  const row = await enqueueAgentJob({
    requester: "alice", accountKind: "subscription", accountMember: "alice", appId: "memo", projectId: null, cwd: "/work/apps/memo", harness: "claude",
    model: null, label: null, prompt: "앱 AI 실행의 질문", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: false, appServerOwn: false, mcpOnly, toolAllowlist: null, effort: null,
  }, w.policy, w.deps);
  Object.assign(w.rows.get(row.id)!, { status: "done", conversation_id: "0a1b2c3d-0000-4000-8000-00000000000a" });
  return row.id;
}
/** 작업 행에 실린 값(가짜) — 넣은 차례가 곧 작업 번호다. 읽은 작업 번호를 적는다. */
function rowMcpOnly(w: World): number[] {
  const read: number[] = [];
  w.deps.jobMcpOnly = async (job) => { read.push(job.id); return w.inserted[job.id - 1]?.mcpOnly === true; };
  return read;
}

await t("mcp_only S24 사람이 보내는 작업의 이어받기 — 앞 작업이 «MCP 만» 이면 새 작업도 · 아니면 false · 이어받기가 아닌 새 작업은 false", async () => {
  for (const prev of [true, false]) {
    const w = world();
    const read = rowMcpOnly(w);
    const id = await priorJob(w, prev);
    const out = await submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI);
    assert.equal(w.rows.get(out.id as number)!.resume_job_id, id, "앞 작업을 잇는다(관측 장치)");
    assert.equal(w.inserted.at(-1)!.mcpOnly, prev, `앞 작업 «MCP 만» ${prev} — 읽은 작업: ${JSON.stringify(read)}`);
  }
  const w = world();
  w.usable.add("alice:memo");
  w.deps.jobMcpOnly = async () => true;   // 무엇을 읽든 «MCP 만» — 그래도 이어받기가 아니면 false
  await submitAgentJob({ prompt: "새 일" }, appUser("alice", "memo"), w.deps, UI);
  assert.equal(w.inserted.at(-1)!.mcpOnly, false, "이어받기가 아닌 새 작업(작업 이름을 다는 앱 AI 실행만 ai.mcp_only 를 쓴다)");
});

await t("mcp_only S24b 사람이 보내는 작업의 이어받기 — 앞 작업의 값을 못 읽으면(던짐) 접수 실패 · 작업을 만들지 않는다", async () => {
  const w = world();
  const id = await priorJob(w, true);
  const rows = w.rows.size;
  w.deps.jobMcpOnly = async () => { throw new Error("작업 행의 «MCP 만» 칸을 읽지 못했습니다(가짜)"); };
  await assert.rejects(submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI));
  assert.equal(w.rows.size, rows, "작업 행을 만들지 않았다");
});

// ══ 앱 AI 작업의 도구 허용 목록(매니페스트 ai.tools) — 판이 뜰 때 작업 토큰의 도구 상한(사양 T19~T21) · 사람이 보내는 작업의 이어받기(T18) ══
//  목록은 접수 때 작업 행에 실렸다 — 판이 뜰 때는 그 행의 목록(jobToolAllowlist)을 읽어 토큰 굽기(mintMcpToken)에 상한으로 넘긴다.
//  가짜 작업 행 읽기는 넣은 차례(= 작업 번호)대로 그 작업에 실린 목록을 돌려준다(작업 행에 실린 값 그대로 — DB 읽기만 바꿔 끼운다).
//  이게 틀리면: 목록을 둔 작업의 AI 가 앱 동의 전체(store_sql 등)를 쥔 토큰으로 돌거나, 목록을 못 읽고도 상한 없는 토큰을 굽는다.
/** 작업 행에 실린 목록(가짜) — 읽은 작업 번호를 적는다. */
function rowTools(w: World): number[] {
  const read: number[] = [];
  w.deps.jobToolAllowlist = async (job) => { read.push(job.id); const l = w.inserted[job.id - 1]?.toolAllowlist; return l == null ? null : [...l]; };
  return read;
}
/** 앱 AI 실행이 넣은 것과 같은 작업(alice · memo 앱 · 구독)을 그 목록으로 넣고 띄운다. */
async function toolJob(w: World, list: string[] | null): Promise<{ id: number; boot: string }> {
  w.usable.add("alice:memo");
  const row = await enqueueAgentJob({
    requester: "alice", accountKind: "subscription", accountMember: "alice", appId: "memo", projectId: null, cwd: "/work/apps/memo", harness: "claude",
    model: null, label: null, prompt: "앱 AI 실행의 질문", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: false, appServerOwn: false, mcpOnly: false,
    toolAllowlist: list, effort: null,
  }, w.policy, w.deps);
  await w.drain(0);
  return { id: row.id, boot: w.launched.find((x) => x.id === row.id)!.boot };
}

await t("T19 판이 뜰 때 그 작업 행의 목록을 읽어 작업 토큰 굽기에 «도구 상한»으로 넘긴다 — 목록 그대로 · 빈 목록은 빈 상한 · null 은 상한 없음", async () => {
  for (const list of [["store_sql", "knowledge_search"], [], null]) {
    const w = world();
    const read = rowTools(w);
    const { id, boot } = await toolJob(w, list);
    const job = await onBoot(id, boot, w.deps);
    assert.ok(read.length >= 1 && read.every((x) => x === id), `그 작업의 행을 읽는다: ${JSON.stringify(read)}`);
    assert.deepEqual(w.mintCeilings, [{ id, toolCeiling: list }], `목록 ${JSON.stringify(list)} → 상한`);
    assert.equal(w.rows.get(id)!.status, "running");
    assert.equal((job.mcp as any).mcpServers.lively.headers.Authorization, `Bearer tok-${id}`, "그 상한으로 구운 토큰이 판의 라이블리 MCP 에 실린다");
  }
});

await t("T19 종전 작업(사람 도구로 보낸 작업 · 행 읽기가 null) — 상한 없이 굽는다(무회귀)", async () => {
  const w = world();
  const read = rowTools(w);
  const { id, boot } = await startedJob(w);
  await onBoot(id, boot, w.deps);
  assert.deepEqual(read, [id], "그 작업의 행을 읽는다(관측 장치)");
  assert.deepEqual(w.mintCeilings, [{ id, toolCeiling: null }]);
});

await t("T20 판이 뜰 때 작업 행의 목록을 못 읽으면(던짐) 그 작업은 돌지 않는다 — 실패(사유) · 410 · 토큰을 굽지 않는다", async () => {
  const w = world();
  const { id, boot } = await toolJob(w, ["store_sql"]);
  w.deps.jobToolAllowlist = async () => { throw new Error("작업 행의 도구 허용 목록 칸을 읽지 못했습니다(가짜)"); };
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(410));
  const row = w.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.ok((row.error ?? "").trim().length > 0, "사유가 남는다");
  assert.deepEqual(w.minted, [], "상한을 모른 채 토큰을 굽지 않는다");
  assert.equal(row.mcp_token_hash, null, "행에 작업 토큰이 걸리지 않는다");
});

await t("T21·T17 토큰 굽기의 상한 인자 · 작업 행의 목록 읽기(jobToolAllowlist) · 작업 행 입력의 목록 칸은 필수 — 빠지면 타입 검사가 잡는다", () => {
  const w = world();
  const needsDeps = (_: AgentJobDeps): void => undefined;
  needsDeps(w.deps);
  // @ts-expect-error 작업 행의 목록 읽기가 빠졌다
  needsDeps({ ...w.deps, jobToolAllowlist: undefined });
  //  부르지 않는 함수 — 타입 검사만 본다.
  const typeOnly = (d: AgentJobDeps, row: AgentJobRow): void => {
    void d.mintMcpToken(row, { toolCeiling: null, scopeCeiling: null });
    void d.mintMcpToken(row, { toolCeiling: ["store_sql"], scopeCeiling: ["memory"] });
    // @ts-expect-error #5806 권한 상한 칸이 빠졌다
    void d.mintMcpToken(row, { toolCeiling: null });
    // @ts-expect-error 상한 인자가 빠졌다
    void d.mintMcpToken(row);
    // @ts-expect-error 상한 칸이 빠졌다
    void d.mintMcpToken(row, {});
  };
  void typeOnly;
  const needsJob = (_: NewAgentJob): void => undefined;
  const job: NewAgentJob = {
    requester: "alice", accountKind: "subscription", accountMember: "alice", appId: "memo", projectId: null, cwd: "/work/apps/memo", harness: "claude",
    model: null, label: null, prompt: "일", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: false, appServerOwn: false, mcpOnly: false,
    toolAllowlist: null, effort: null,
  };
  needsJob(job);
  // @ts-expect-error 작업 행 입력에 목록 칸이 없다
  needsJob({ ...job, toolAllowlist: undefined });
});

// ── T18 사람이 보내는 작업(agent_job_run)의 이어받기 — 앱 AI 실행이 목록을 두고 시작한 대화를 이 길로 이어도 도구가 넓어지지 않는다 ──
/** 앞 작업(끝남 · alice · memo 앱 · 구독)을 그 목록으로 넣는다. */
async function priorToolJob(w: World, list: string[] | null): Promise<number> {
  w.usable.add("alice:memo");
  const row = await enqueueAgentJob({
    requester: "alice", accountKind: "subscription", accountMember: "alice", appId: "memo", projectId: null, cwd: "/work/apps/memo", harness: "claude",
    model: null, label: null, prompt: "앱 AI 실행의 질문", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: false, appServerOwn: false, mcpOnly: false,
    toolAllowlist: list, effort: null,
  }, w.policy, w.deps);
  Object.assign(w.rows.get(row.id)!, { status: "done", conversation_id: "0a1b2c3d-0000-4000-8000-00000000000b" });
  return row.id;
}

await t("T18 이어받기(resume_job_id) — 앞 작업의 목록을 그대로 잇는다(목록 · 빈 목록 · null)", async () => {
  for (const prev of [["store_sql", "knowledge_search"], [], null]) {
    const w = world();
    const read = rowTools(w);
    const id = await priorToolJob(w, prev);
    const out = await submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI);
    assert.equal(w.rows.get(out.id as number)!.resume_job_id, id, "앞 작업을 잇는다(관측 장치)");
    assert.deepEqual(w.inserted.at(-1)!.toolAllowlist, prev, `앞 작업 목록 ${JSON.stringify(prev)} — 읽은 작업: ${JSON.stringify(read)}`);
  }
});

await t("T18 이어받은 작업이 뜰 때 — 이은 목록이 그 작업 토큰의 상한이 된다(접수 → 행 → 판 부트 사슬)", async () => {
  const w = world();
  rowTools(w);
  const id = await priorToolJob(w, ["knowledge_search"]);
  const out = await submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  const next = out.id as number;
  const boot = w.launched.find((x) => x.id === next)!.boot;
  await onBoot(next, boot, w.deps);
  assert.deepEqual(w.mintCeilings, [{ id: next, toolCeiling: ["knowledge_search"] }]);
});

await t("T18 이어받기가 아닌 새 작업은 null — 행 읽기가 무엇을 주든", async () => {
  const w = world();
  w.usable.add("alice:memo");
  w.deps.jobToolAllowlist = async () => ["store_sql"];   // 무엇을 읽든 목록 — 그래도 이어받기가 아니면 null
  await submitAgentJob({ prompt: "새 일" }, appUser("alice", "memo"), w.deps, UI);
  assert.equal(w.inserted.length, 1, "접수했다(관측 장치)");
  assert.equal(w.inserted.at(-1)!.toolAllowlist, null);
});

await t("T18 이어받기에서 앞 작업의 목록을 못 읽으면(던짐) 접수 실패 · 작업을 만들지 않는다", async () => {
  const w = world();
  const id = await priorToolJob(w, ["store_sql"]);
  const rows = w.rows.size;
  w.deps.jobToolAllowlist = async () => { throw new Error("작업 행의 도구 허용 목록 칸을 읽지 못했습니다(가짜)"); };
  await assert.rejects(submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI));
  assert.equal(w.rows.size, rows, "작업 행을 만들지 않았다");
});

// ══ 앱 AI 실행의 생각 깊이(effort — 하네스 `claude -p --effort`) — 판이 뜰 때 작업 행의 값을 하네스 인자로 · 사람이 보내는 작업의 이어받기 ══
//  깊이는 접수 때 작업 행에 실렸다 — 판이 뜰 때는 그 행의 값(jobEffort)을 읽어 하네스 인자로 싣는다.
//  가짜 작업 행 읽기는 넣은 차례(= 작업 번호)대로 그 작업에 실린 값을 돌려준다(작업 행에 실린 값 그대로 — DB 읽기만 바꿔 끼운다).
//  이게 틀리면: 앱이 준 깊이가 하네스에 안 닿아 기본 깊이로 돌거나, 값을 못 읽고도 기본 깊이로 띄우거나, agent_job_run 이어받기가 깊이를 잃는다.
/** 작업 행에 실린 깊이(가짜) — 읽은 작업 번호를 적는다. */
function rowEffort(w: World): number[] {
  const read: number[] = [];
  w.deps.jobEffort = async (job) => { read.push(job.id); return w.inserted[job.id - 1]?.effort ?? null; };
  return read;
}
/** 앱 AI 실행이 넣은 것과 같은 작업(alice · memo 앱 · 구독)을 그 깊이로 넣는다 — done 이면 끝난 작업(이어받을 대화가 있다), 아니면 띄운다. */
async function effortJob(w: World, effort: Effort | null, o: { bare?: boolean; done?: boolean } = {}): Promise<{ id: number; boot: string | null }> {
  w.usable.add("alice:memo");
  const row = await enqueueAgentJob({
    requester: "alice", accountKind: "subscription", accountMember: "alice", appId: "memo", projectId: null, cwd: "/work/apps/memo", harness: "claude",
    model: null, label: null, prompt: "앱 AI 실행의 질문", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: false, appServerOwn: false,
    bare: o.bare === true, mcpOnly: false, toolAllowlist: null, effort,
  }, w.policy, w.deps);
  if (o.done) {
    Object.assign(w.rows.get(row.id)!, { status: "done", conversation_id: "0a1b2c3d-0000-4000-8000-00000000000c" });
    return { id: row.id, boot: null };
  }
  await w.drain(0);
  return { id: row.id, boot: w.launched.find((x) => x.id === row.id)!.boot };
}

await t("effort F1 판이 뜰 때 그 작업 행의 깊이를 읽어 하네스 인자(`--effort <값>`)로 싣는다 — 다섯 값 · 에이전트 작업 · 단발(bare) 모두", async () => {
  for (const effort of EFFORT_LEVELS) {
    for (const bare of [false, true]) {
      const w = world();
      const read = rowEffort(w);
      const { id, boot } = await effortJob(w, effort, { bare });
      const job = await onBoot(id, boot!, w.deps);
      const what = `${effort} bare=${bare} → ${JSON.stringify(job.argv)}`;
      assert.deepEqual(read, [id], `그 작업의 행을 읽는다 — ${what}`);
      assert.equal(count(job.argv, "--effort"), 1, what);
      assert.equal(job.argv[job.argv.indexOf("--effort") + 1], effort, what);
      assert.equal(job.env.CLAUDE_CODE_EFFORT_LEVEL, "", `물려받은 깊이 변수를 지운다(하네스가 인자보다 앞세운다) — ${what}`);
      assert.equal(w.rows.get(id)!.status, "running", what);
    }
  }
});

await t("effort F1b 깊이가 없는 작업(행 읽기 null — 사람 도구로 보낸 작업 · 종전 작업) — `--effort` 없이 띄운다(무회귀)", async () => {
  const w = world();
  const read = rowEffort(w);
  const { id, boot } = await startedJob(w);
  const job = await onBoot(id, boot, w.deps);
  assert.deepEqual(read, [id], "그 작업의 행을 읽는다(관측 장치)");
  assert.ok(!job.argv.includes("--effort"), JSON.stringify(job.argv));
  assert.ok(!("CLAUDE_CODE_EFFORT_LEVEL" in job.env), "깊이를 정하지 않은 작업은 환경을 건드리지 않는다(종전 그대로)");
  assert.equal(w.inserted.at(-1)!.effort, null, "사람 도구로 보낸 새 작업은 null(effort 는 앱 AI 실행이 받는다)");
});

await t("effort F2 판이 뜰 때 깊이를 못 읽으면(던짐 — DB 막힘 · 손상 값) 그 작업은 돌지 않는다 — 실패(사유) · 만든 토큰 폐기 · 410", async () => {
  const w = world();
  const { id, boot } = await effortJob(w, "max");
  w.deps.jobEffort = async () => { throw new Error("작업 #1 의 effort 값이 형식 밖입니다(가짜)"); };
  await assert.rejects(onBoot(id, boot!, w.deps), httpErr(410));
  const row = w.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.match(row.error ?? "", /effort/, "사유가 남는다");
  assert.deepEqual(w.minted.filter((m) => !w.revoked.includes(tokHash(m))), [], "판에 안 간 토큰을 남기지 않는다");
});

await t("effort F3 사람이 보내는 작업(agent_job_run)의 이어받기 — 앞 작업의 깊이를 잇는다(다섯 값 · null) · 이어받기가 아닌 새 작업은 null", async () => {
  for (const prev of [...EFFORT_LEVELS, null]) {
    const w = world();
    const read = rowEffort(w);
    const { id } = await effortJob(w, prev, { done: true });
    const out = await submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI);
    assert.equal(w.rows.get(out.id as number)!.resume_job_id, id, "앞 작업을 잇는다(관측 장치)");
    assert.equal(w.inserted.at(-1)!.effort, prev, `앞 작업 깊이 ${prev} — 읽은 작업: ${JSON.stringify(read)}`);
  }
  const w = world();
  w.usable.add("alice:memo");
  w.deps.jobEffort = async () => "max";   // 무엇을 읽든 깊이가 있다 — 그래도 이어받기가 아니면 null
  await submitAgentJob({ prompt: "새 일" }, appUser("alice", "memo"), w.deps, UI);
  assert.equal(w.inserted.at(-1)!.effort, null);
});

await t("effort F3b 이어받은 작업이 뜰 때 — 이은 깊이가 하네스 인자가 된다(접수 → 행 → 판 부트 사슬)", async () => {
  const w = world();
  rowEffort(w);
  const { id } = await effortJob(w, "high", { done: true });
  const out = await submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI);
  await w.drain(0);
  const next = out.id as number;
  const job = await onBoot(next, w.launched.find((x) => x.id === next)!.boot, w.deps);
  assert.equal(job.argv[job.argv.indexOf("--effort") + 1], "high", JSON.stringify(job.argv));
  assert.equal(job.argv[job.argv.indexOf("--resume") + 1], "0a1b2c3d-0000-4000-8000-00000000000c", "그 대화를 갈라 잇는다(관측 장치)");
});

await t("effort F3c 이어받기에서 앞 작업의 깊이를 못 읽으면(던짐) 접수 실패 · 작업을 만들지 않는다", async () => {
  const w = world();
  const { id } = await effortJob(w, "xhigh", { done: true });
  const rows = w.rows.size;
  w.deps.jobEffort = async () => { throw new Error("작업 행의 effort 칸을 읽지 못했습니다(가짜)"); };
  await assert.rejects(submitAgentJob({ prompt: "이어서", resume_job_id: id }, appUser("alice", "memo"), w.deps, UI));
  assert.equal(w.rows.size, rows, "작업 행을 만들지 않았다");
});

await t("effort F4 작업 행의 깊이 읽기(jobEffort) · 작업 행 입력의 effort 칸은 필수 — 빠지면 타입 검사가 잡는다", () => {
  const w = world();
  const needsDeps = (_: AgentJobDeps): void => undefined;
  needsDeps(w.deps);
  // @ts-expect-error 작업 행의 깊이 읽기가 빠졌다
  needsDeps({ ...w.deps, jobEffort: undefined });
  const needsJob = (_: NewAgentJob): void => undefined;
  const job: NewAgentJob = {
    requester: "alice", accountKind: "subscription", accountMember: "alice", appId: "memo", projectId: null, cwd: "/work/apps/memo", harness: "claude",
    model: null, label: null, prompt: "일", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: false, sharedSeat: false, appServerOwn: false, mcpOnly: false,
    toolAllowlist: null, effort: "high",
  };
  needsJob(job);
  // @ts-expect-error 작업 행 입력에 effort 칸이 없다
  needsJob({ ...job, effort: undefined });
  // @ts-expect-error 목록 밖 값은 타입이 막는다
  needsJob({ ...job, effort: "ultra" });
});

// ══ #5827 결정권의 강제 — 그 앱에 묶인 에이전트에게 «금지» 인 결정 유형의 도구는 판이 뜰 때 작업 토큰의 도구 상한에서 빠진다 ══
//  금지 도구는 판이 뜰 때 읽는다(jobDeniedTools — 접수 뒤에 결정권이 바뀌어도 뜨는 때의 것을 따른다). 빼는 규칙 자체는 v6/record/denied-tools.test.ts 가 본다.
//  이게 틀리면: 금지된 유형의 도구가 작업 토큰에 남아 자율 실행이 그 일을 하거나, 금지 도구가 있는데 상한 없는(앱 동의 전체) 토큰으로 돈다.
//   D1 금지 도구가 있는 앱의 작업 — 토큰 굽기에 넘어간 상한에 그 도구가 없고(나머지는 순서 그대로) 작업은 돈다 · 그 작업의 행으로 읽는다
//   D2 금지 도구가 상한 전부 — 빈 상한으로 굽는다(상한 없음이 아니다)
//   D3 금지 도구가 있는데 상한 없는 작업(앱이 ai.tools 를 적지 않음) — 돌지 않는다: 실패(사유에 그 도구와 고칠 곳) · 410 · 토큰을 굽지 않는다
//   D4 금지 도구를 못 읽으면(던짐) — 돌지 않는다 · 토큰을 굽지 않는다
//   D5 금지 도구가 없는 앱 — 상한은 작업 행의 목록 그대로(무회귀 — 위 T19 가 기본값으로 본다) · 금지 도구 읽기는 필수 의존성(빠지면 타입 검사가 잡는다)
await t("D1 금지된 결정 유형의 도구는 작업 토큰의 상한에서 빠진다 — 나머지는 순서 그대로 · 작업은 돈다", async () => {
  const w = world();
  rowTools(w);
  const asked: number[] = [];
  w.deps.jobDeniedTools = async (job) => { asked.push(job.id); return ["refund_issue", "store_sql"]; };
  const { id, boot } = await toolJob(w, ["knowledge_search", "store_sql", "decision_record", "refund_issue"]);
  await onBoot(id, boot, w.deps);
  assert.deepEqual(asked, [id], "그 작업으로 금지 도구를 읽는다(관측 장치)");
  assert.deepEqual(w.mintCeilings, [{ id, toolCeiling: ["knowledge_search", "decision_record"] }]);
  assert.equal(w.rows.get(id)!.status, "running");
});

await t("D2 금지 도구가 상한 전부면 빈 상한으로 굽는다 — 상한 없음(앱 동의 전체)이 아니다", async () => {
  const w = world();
  rowTools(w);
  w.deps.jobDeniedTools = async () => ["store_sql"];
  const { id, boot } = await toolJob(w, ["store_sql"]);
  await onBoot(id, boot, w.deps);
  assert.deepEqual(w.mintCeilings, [{ id, toolCeiling: [] }]);
});

await t("D3 금지 도구가 있는데 상한 없는 작업은 돌지 않는다 — 실패(사유에 그 도구와 ai.tools) · 410 · 토큰을 굽지 않는다", async () => {
  const w = world();
  rowTools(w);
  w.deps.jobDeniedTools = async () => ["refund_issue"];
  const { id, boot } = await toolJob(w, null);
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(410));
  const row = w.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.ok((row.error ?? "").includes("refund_issue") && (row.error ?? "").includes("ai.tools"), `사유에 그 도구와 고칠 곳이 남는다: ${row.error}`);
  assert.deepEqual(w.minted, [], "금지 도구를 든 채 토큰을 굽지 않는다");
  assert.equal(row.mcp_token_hash, null);
});

await t("D4 금지 도구를 못 읽으면(던짐) 그 작업은 돌지 않는다 — 실패(사유) · 410 · 토큰을 굽지 않는다", async () => {
  const w = world();
  rowTools(w);
  const { id, boot } = await toolJob(w, ["store_sql"]);
  w.deps.jobDeniedTools = async () => { throw new Error("결정권을 읽지 못했습니다(가짜)"); };
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(410));
  const row = w.rows.get(id)!;
  assert.equal(row.status, "failed");
  assert.ok((row.error ?? "").trim().length > 0, "사유가 남는다");
  assert.deepEqual(w.minted, [], "금지 도구를 모른 채 토큰을 굽지 않는다");
});

await t("D5 금지 도구 읽기(jobDeniedTools)는 필수 의존성 — 빠지면 타입 검사가 잡는다", () => {
  const w = world();
  const needsDeps = (_: AgentJobDeps): void => undefined;
  needsDeps(w.deps);
  // @ts-expect-error 금지 도구 읽기가 빠졌다
  needsDeps({ ...w.deps, jobDeniedTools: undefined });
});

// ── #5806 작업은 보낸 주체의 권한을 넘지 않는다 — 접수 때 보낸 주체의 상한을 작업 행에 적고, 판이 뜰 때 그 상한으로 토큰을 굽는다 ──
//  엣지: S1 좁지 않은 주체(상한 null) → 행에 상한 없음 · S2 좁힌 주체 → 행에 그 상한 · S3 판이 뜰 때 행의 상한이 굽기로 간다(없으면 null)
//        S4 행의 상한을 못 읽으면(던짐) 그 작업은 돌지 않는다(구성원 전체로 띄우지 않는다) · S5 두 의존성은 필수(타입 검사)
await t("S1 좁지 않은 주체가 보낸 작업 — 행에 상한이 없다", async () => {
  const w = world();
  w.usable.add("alice:memo");
  await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI);
  assert.equal(w.inserted.length, 1, "넣었다(관측 장치)");
  assert.equal(w.inserted[0].scopeCeiling ?? null, null);
});

await t("S2 좁힌 주체가 보낸 작업 — 행에 그 주체의 상한이 실린다", async () => {
  const w = world();
  w.usable.add("alice:memo");
  w.callerCeilings.set("alice", ["db:crm", "memory"]);
  await submitAgentJob({ prompt: "일" }, appUser("alice", "memo"), w.deps, UI);
  assert.deepEqual(w.inserted[0].scopeCeiling, ["db:crm", "memory"]);
  //  다른 사람의 상한은 섞이지 않는다
  w.usable.add("bob:memo");
  await submitAgentJob({ prompt: "일" }, appUser("bob", "memo"), w.deps, UI);
  assert.equal(w.inserted[1].scopeCeiling ?? null, null);
});

await t("S3 판이 뜰 때 행의 상한이 토큰 굽기로 간다 — 상한 있는 작업 · 없는 작업", async () => {
  const w = world();
  w.callerCeilings.set("alice", ["memory"]);
  const a = await startedJob(w, "alice");
  await onBoot(a.id, a.boot, w.deps);
  const b = await startedJob(w, "bob");
  await onBoot(b.id, b.boot, w.deps);
  assert.deepEqual(w.mintScopeCeilings, [{ id: a.id, scopeCeiling: ["memory"] }, { id: b.id, scopeCeiling: null }]);
  assert.equal(w.rows.get(a.id)!.status, "running");
});

await t("S4 행의 상한을 못 읽으면 그 작업은 돌지 않는다 — 실패 · 410 · 토큰을 굽지 않는다", async () => {
  const w = world();
  const { id, boot } = await startedJob(w);
  w.deps.jobScopeCeiling = async () => { throw new Error("작업 행의 권한 상한 칸을 읽지 못했습니다(가짜)"); };
  await assert.rejects(onBoot(id, boot, w.deps), httpErr(410));
  assert.equal(w.rows.get(id)!.status, "failed");
  assert.deepEqual(w.minted, [], "상한을 모른 채 굽지 않는다");
});

await t("S5 상한 의존성 둘은 필수 — 빠지면 타입 검사가 잡는다", () => {
  const w = world();
  const needsDeps = (_: AgentJobDeps): void => undefined;
  needsDeps(w.deps);
  // @ts-expect-error 행의 권한 상한 읽기가 빠졌다
  needsDeps({ ...w.deps, jobScopeCeiling: undefined });
  // @ts-expect-error 보낸 주체의 상한이 빠졌다
  needsDeps({ ...w.deps, callerCeiling: undefined });
});

// ── LT 빌린 계정(#6745) — 홈 없이 계정의 접근 토큰만 빌려 도는 작업. 토큰은 몇 시간짜리라 도는 중에 바꿔야 한다. ──
const lentJob = (o: Partial<NewAgentJob> = {}): NewAgentJob => ({
  requester: "alice", accountKind: "subscription", accountMember: "boss", appId: "crm", projectId: null, cwd: "/work/apps/crm", harness: "claude",
  model: null, label: null, prompt: "일", resumeConversation: null, resumeJobId: null, timeoutSec: 600, homeless: true, sharedSeat: true, appServerOwn: false, mcpOnly: false, toolAllowlist: null, effort: null, ...o,
});
const bootedWith = async (o: Partial<NewAgentJob>, deps: Partial<AgentJobDeps> = {}): Promise<{ w: World; id: number; job: Awaited<ReturnType<typeof onBoot>>; d: AgentJobDeps }> => {
  const w = world(); w.usable.add("boss:crm"); w.usable.add("null:crm"); const d = { ...w.deps, ...deps }; const row = await enqueueAgentJob(lentJob(o), w.policy, w.deps); await w.drain(0);
  return { w, id: row.id, d, job: await onBoot(row.id, w.launched.find((l) => l.id === row.id)!.boot, d) };
};
await t("LT1 빌린 계정으로 도는 앱 작업은 입력을 열어 둔다 — 부분 답은 싣지 않는다 · 그 사람의 홈에서 도는 구독 작업과 API 키 작업은 종전 그대로다", async () => {
  const lent = await bootedWith({}); assert.equal(lent.job.live, true); assert.equal(lent.job.draft, undefined); assert.ok(lent.job.argv.includes("--input-format")); assert.equal(lent.job.computer, undefined, "대화 실행이 아니면 컴퓨터를 열지 않는다");
  for (const o of [{ homeless: false }, { accountKind: "api_key" as const, accountMember: null }]) { const x = await bootedWith(o); assert.equal(x.job.live, undefined, JSON.stringify(o)); assert.ok(!x.job.argv.includes("--input-format")); }
});
await t("LT2 ★ 도는 작업이 청하면 새 토큰을 준다 — 청하지 않았거나 멈추는 중이면 주지 않고, 못 빌리면 박동만 받는다", async () => {
  const asked: number[] = []; const { w, id, job, d } = await bootedWith({}, { renewToken: async (n) => { asked.push(n); return { token: "SEAT-2", until: 5 }; } });
  assert.deepEqual(await onTick(id, job.secret, { live: true, read: [] }, d), { cancel: false }); assert.deepEqual(await onTick(id, job.secret, { live: true, renew: true }, d), { cancel: false, token: "SEAT-2", token_until: 5 }); assert.deepEqual(asked, [id]);
  for (const renewToken of [async () => null, async () => { throw new Error("막힘"); }]) assert.deepEqual(await onTick(id, job.secret, { live: true, renew: true }, { ...d, renewToken }), { cancel: false });
  assert.deepEqual(await onTick(id, job.secret, { live: true, renew: true }, { ...d, renewToken: async () => { throw new HttpError(409, "승격이 해제돼 멈췄어요."); } }), { cancel: false, token_gone: true }, "기다려도 오지 않는다고 말하지 않았다");
  await assert.rejects(onTick(id, "틀린 비밀", { live: true, renew: true }, d), httpErr(401)); w.rows.get(id)!.cancel_requested = true; assert.deepEqual(await onTick(id, job.secret, { live: true, renew: true }, d), { cancel: true }); assert.deepEqual(asked, [id]);
});

await t("LT3 ★ 토큰만 빌린 작업에는 계정 주인의 id 를 싣지 않는다 — 보기 · 목록 · 취소 응답 모두. 본인의 계정이나 그 사람의 홈에서 도는 작업은 종전 그대로다", async () => {
  const { w, id } = await bootedWith({}); w.usable.add("alice:crm"); const alice = appUser("alice", "crm");
  const seen = [await getAgentJobFor(id, alice, w.deps), await listAgentJobsFor({}, alice, w.deps), publicJob(w.rows.get(id)!, { own: true }), await cancelAgentJobFor(id, alice, w.deps)];
  assert.ok(!JSON.stringify(seen).includes("boss"), JSON.stringify(seen)); assert.deepEqual((seen[0] as { account: unknown }).account, { kind: "subscription", shared: true });
  const mine = await bootedWith({ accountMember: "alice" }).catch(() => null); if (mine) assert.deepEqual(publicJob(mine.w.rows.get(mine.id)!, { own: true }).account, { kind: "subscription", member: "alice" });
  const seat = await bootedWith({ homeless: false }); assert.deepEqual(publicJob(seat.w.rows.get(seat.id)!, { own: true }).account, { kind: "subscription", member: "boss" });
});

await t("LT4 ★ 토큰을 기다리는 판에는 새 말을 주지 않는다 — 지금 넣으면 그 말의 턴도 실패한다. 읽은 말은 그대로 받는다", async () => {
  const asked: Array<{ read: number[]; take: boolean }> = []; const { id, job, d } = await bootedWith({}, { conversation: { is: async () => false, kit: async () => ({ files: [], hooks: null, browser: null }), tick: async (_id, x) => { asked.push({ read: x.read, take: x.take }); return x.take ? [{ id: 9, text: "추가" }] : []; } } });
  assert.deepEqual(await onTick(id, job.secret, { live: true, read: [3], hold: true }, d), { cancel: false }); assert.deepEqual(await onTick(id, job.secret, { live: true }, d), { cancel: false, inputs: [{ id: 9, text: "추가" }] }); assert.deepEqual(asked, [{ read: [3], take: false }, { read: [], take: true }]);
});

await t("일반 작업에도 시작 안내를 한 번 전달하고, 세션을 만들지 않고 요청자에게만 수신 이력을 돌려준다", async () => {
  const { defaultGuide } = await import("../agent-runtime/guidance.js");
  const guide = defaultGuide(true);
  const records: Array<{ id:number; report:any }> = [];
  const standalone: NonNullable<AgentJobDeps["standalone"]> = {
    guide: async () => guide,
    prepared: async (id, report) => { records.push({ id, report }); },
    read: async id => records.find(r=>r.id===id)?.report ?? null,
  };
  const regular = await bootedWith({ appId:null, accountMember:"alice", sharedSeat:false, projectId:42, prompt:"개인부탁", homeless:false }, { standalone });
  assert.ok(regular.job.system?.includes(guide.common));
  assert.ok(regular.job.system?.includes(guide.purposes.manual));
  assert.ok(!regular.job.argv.includes("--setting-sources"), "웍스 안내만 추가할 때 폴더 설정을 그대로 쓴다");
  assert.equal(regular.job.prompt, "개인부탁");
  const first = records.pop()!.report;
  assert.equal(first.identity, "member");
  assert.equal(first.purpose, "manual");
  assert.equal(first.decisions[62][0], "request");
  assert.equal(Object.keys(first.decisions).length, 120);
  assert.doesNotMatch(JSON.stringify(first),/개인부탁|alice|work\/|앞선 대화/);
  const app = await bootedWith({ prompt:"내부 접수", timeoutSec:481 }, { standalone, jobMcpOnly:async()=>true,
    jobToolAllowlist:async()=>["crm.read","crm.edit"], jobDeniedTools:async()=>["crm.edit"], jobSystem:async()=>guide.common });
  assert.equal(app.job.system!.split(guide.common).length, 2,"이미 받은 문구를 거듭 싣지 않는다");
  assert.ok(app.job.system!.includes(guide.purposes.app));
  assert.equal(app.job.argv[app.job.argv.indexOf("--setting-sources")+1],"user");
  const receipt = records.at(-1)!.report;
  assert.equal(receipt.identity, "app");
  assert.equal(receipt.timeoutSec, 481);
  assert.equal(receipt.tool_limit, 1);
  assert.equal(receipt.mcp_only, true);
  assert.equal(receipt.received, undefined);
  assert.equal(receipt.excluded[0]?.reason,"duplicate");
  assert.doesNotMatch(JSON.stringify(receipt),/crm|boss|alice|내부 접수|확인한 사실/);
  assert.deepEqual((await getAgentJobFor(app.id,appUser("alice","crm"),app.d)).settings, receipt);
  const bare = await bootedWith({ bare:true }, { standalone, jobSystem: async()=> "지정한 형식만 답함" });
  assert.equal(bare.job.system, "지정한 형식만 답함");
  assert.equal(bare.job.mcp, null);
  assert.equal(records.at(-1)!.report.applied.tools, 0);
  assert.equal(records.at(-1)!.report.excluded[0].reason, "single_call");
  await bootedWith({}, { standalone, conversation: { is:async()=>true, kit:async()=>({files:[],hooks:null,browser:null}), tick:async()=>[] } });
  assert.equal(records.length, 2,"구간이 있는 업무를 따로 기록하지 않는다");
});

await t("실행 이력은 판에 보낸 자산만 센다. 파일·훅 원문과 공통 실행기는 기록하지 않는다", async () => {
  const sent: unknown[] = [];
  const received: number[] = [];
  const conversation: NonNullable<AgentJobDeps["conversation"]> = {
    is: async () => true, tick: async () => [],
    kit: async () => ({
      files: ["skills/a/SKILL.md", "skills/b/SKILL.md", "skills/a/example.md", "commands/c.md", "agents/d.md",
        "hooks/one.mjs", "hooks/runner.mjs"].map(path => ({ path, text: "지시문 원문" })),
      hooks: { Stop: [{ hooks: [{ type: "command", command: "실행 원문" }] }] }, browser: null, left: ["빠진 훅"],
    }),
    prepared: async (id, data) => { sent.push({ id, data }); },
    received: async id => { received.push(id); },
  };
  const a = await bootedWith({ timeoutSec: 480 }, {
    conversation, mintMcpToken: async () => ({ token: "mock", tokenHash: "hash", toolCount: 3 }),
  });
  assert.equal(a.job.timeoutMs, 480000);
  assert.deepEqual(sent, [{ id: a.id, data: { harness: "claude", timeoutSec: 480,
    applied: { skills: 2, commands: 1, subagents: 1, hooks: 1, tools: 3 } } }]);
  await assert.rejects(onTick(a.id, "틀린 응답", {}, a.d), httpErr(401));
  assert.deepEqual(received, [], "실행기가 준비 응답을 받았다는 증거가 없다");
  await onTick(a.id, a.job.secret, {}, a.d);
  await onTick(a.id, a.job.secret, {}, a.d);
  assert.deepEqual(received, [a.id], "처음으로 인증을 통과한 박동을 기록한다");
  await bootedWith({}, { conversation: { ...conversation, is: async () => false } });
  await assert.rejects(bootedWith({}, { conversation, jobEnv: async () => { throw Error("준비 실패"); } }), httpErr(410));
  assert.equal(sent.length, 1, "실패한 준비나 별도 앱 작업을 대화 실행에 넣지 않는다");
  const b = await bootedWith({}, { conversation: { ...conversation, prepared: async () => { throw Error("이력 기록 실패"); } } });
  assert.equal(b.job.timeoutMs, 600000, "이력 쓰기 실패로 승인된 작업을 중단하지 않는다");
  await onResult(b.id, b.job.secret, { exit_code: 0, result: { text: "끝" } }, b.d);
  assert.deepEqual(received, [a.id, b.id], "첫 박동 전 끝나는 작업은 인증된 결과로 확인한다");
  let attempts = 0;
  const c = await bootedWith({}, { conversation: { ...conversation, received: async () => {
    if (++attempts === 1) throw Error("일시 장애");
  } } });
  await onTick(c.id, c.job.secret, {}, c.d);
  await onTick(c.id, c.job.secret, {}, c.d);
  assert.equal(attempts, 1, "박동마다 저장을 시도하지 않는다");
  await onResult(c.id, c.job.secret, { exit_code: 0, result: { text: "끝" } }, c.d);
  assert.equal(attempts, 2, "처음에 기록하지 못한 경우 결과 보고로 복구한다");
});

console.log(`# ${pass} pass`);
