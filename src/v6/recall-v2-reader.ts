// 자동 소환 v2 읽는 모델(#6183) — 후보 15건을 읽고 0~100 점을 매기는 작은 LLM. 게이트웨이가 직접 부른다(컨테이너 없음).
//
//  두 갈래 — 같은 자리(게이트웨이)에서 자격만 다르다.
//   · api_key      — 워크스페이스 API 키(자격 금고 anthropic_api_key)로 Messages API 한 번(ai-runs/anthropic singleShot).
//   · subscription — 요청한 구성원 **본인의** Claude 구독. 본인이 등록한 헤드리스 토큰(claude_setup_token)으로 손대지 않은 Claude Code
//                    실행 파일을 `claude -p` 로 한 번 띄운다. 도구 없음 · MCP 없음 · 설정 파일 안 읽음 · 세션 안 남김 — 할 수 있는 일은 글 한 번 쓰기뿐이다.
//     ⚠ 약관(#4423) — 구독 토큰으로 Messages API 를 직접 부르지 않는다(«collect, store, or intermediate» · OAuth 는 Claude Code 같은 Anthropic 앱 전용).
//       그래서 실행 파일을 거친다. 남의 구독으로 다른 사람의 요청을 읽지 않는다 — 토큰 주인 = 요청한 사람일 때만 쓴다(앱 AI 구독 선 결정과 같은 선).
//       본인 토큰을 금고에 두고 본인 일에 쓰는 것은 기존 헤드리스 위탁과 같은 자리(#4423 1a)다.
//  모델은 실험(#6183 E5)과 같은 Claude Haiku 5.5 — 기준선 65점은 그 모델의 점수 분포에서 잰 값이라 모델을 바꾸면 다시 잰다.
//
//  셋째 갈래(2026-12-14) — decision: 결정모델 둘(Microsoft Decision-1.1 · OpenAI luna 결정 API)을 OpenRouter Decisions 로 동시에 부른다.
//   워크스페이스 자격 openrouter_api_key(조직 통합 · 관리자 [자격] 화면)로 나간다. 규칙(상태 글 · 질문 · 평균 · 눈금)은 recall-v2-decision.ts.
//   ⚠ 보내는 것: 직전 대화 끝부분(2,000자) · 요청(1,200자) · 후보 15건의 제목 · 절 · 요약. 요청마다 provider.data_collection="deny" 를 실어
//     데이터를 학습 · 보관하는 공급자로는 보내지 않는다. 받는 쪽은 Microsoft(Azure) · OpenAI 다.
import { spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RecallV2Reader } from "./recall-v2-config.js";
import { DECISION_MODELS, aggregateDecision, buildDecisionState, decisionQuestions, decisionToReaderScore } from "./recall-v2-decision.js";
import type { ReaderCandidate } from "./recall-v2-logic.js";

export const READER_MODEL = "claude-haiku-5-5";
/** 표본 판정 모델(#6183 세 방식 나란히 기록) — 읽는 모델과 같은 지시문 · 같은 눈금으로 후보를 채점한다. API 키로만 부른다. */
export const JUDGE_MODEL = "claude-sonnet-5-5";
export const READER_TIMEOUT_MS = 30_000;
export const READER_MAX_TOKENS = 4_000;
/** 한 프로세스에서 동시에 띄우는 `claude -p` 상한 — 넘치면 그 요청은 읽는 모델 없이 간다(첫 단계 상위 2건). */
export const SUBSCRIPTION_CONCURRENCY = 4;
export const API_CONCURRENCY = 8;
/** 헤드리스 토큰의 자격 금고 kind — 위탁 리스(node/task-scheduler LEASE_SECRET)와 같은 칸이다. */
export const CLAUDE_TOKEN_KIND = "claude_setup_token";

/** 결정모델 자격(OpenRouter 키)의 금고 kind — 조직 통합(owner=gateway)으로만 읽는다. */
export const DECISION_KEY_KIND = "openrouter_api_key";
/** 결정모델 한 번(두 모델 동시)의 시간 상한 — 뒤에서 기다릴 때. 요청 안에서는 부르는 쪽이 더 짧게 끊는다(recall-v2 DECISION_SYNC_MS). */
export const DECISION_TIMEOUT_MS = 10_000;
/** 한 프로세스에서 동시에 도는 결정모델 요청(두 모델 한 쌍이 하나) 상한 — HTTP 한 번이라 가볍다. 넘치면 그 요청은 대체 읽는 모델로 간다. */
export const DECISION_CONCURRENCY = 16;

/** 자격이 어디 것인가 — workspace(그 워크스페이스가 등록) · platform(매니지드 «우리 키» — recall-v2-platform-key). 기록 줄 reader_usage.key 에 남는다. */
export type KeySource = "workspace" | "platform";

export type ReaderPlan =
  | { kind: "api_key"; apiKey: string; workspaceId: string | null; source?: KeySource }
  | { kind: "subscription"; token: string; bin: string }
  | { kind: "decision"; key: string; source?: KeySource }
  | { kind: "none"; why: string };
/** 지시문 한 덩어리를 읽는 갈래(Haiku) — runReader 가 받는다. 결정모델은 runDecision. */
export type PromptReaderPlan = Extract<ReaderPlan, { kind: "api_key" | "subscription" }>;

/** 자격 하나 — 글자만 주면 워크스페이스 것으로 본다(시험 · 옛 의존). */
export type KeyLike = string | { key: string; source?: KeySource; meta?: Record<string, unknown> } | null | undefined;

export interface ReaderDeps {
  /** 읽는 모델 API 키 — 워크스페이스 → (매니지드) 우리 키. peek = 상태 화면(우리 키 하루 상한을 세지 않는다). */
  apiKey: (o?: { peek?: boolean }) => Promise<KeyLike>;
  apiWorkspaceId: () => Promise<string | null>;
  /** 그 구성원 본인의 헤드리스 토큰 — 활성 구성원이 아니면 null. */
  memberToken: (member: string) => Promise<string | null>;
  claudeBin: () => string | null;
  /** 결정모델 키(OpenRouter) — 워크스페이스 → (매니지드) 우리 키. 없으면 null. 안 주면 없음으로 본다. */
  decisionKey?: (o?: { peek?: boolean }) => Promise<KeyLike>;
  /**
   * #6493 — 라이블리 AI(우리 키)를 지금 못 쓰는 까닭(AI 크레딧을 다 씀). 쓸 수 있으면 null. 키를 거르는 것은 우리 키 해소가 한다 —
   *  이것은 읽는 모델 없이 갈 때 그 까닭(why · 회수 기록 reader_error)에 싣기만 한다.
   */
  platformBlocked?: () => Promise<string | null>;
}

const normKey = (v: KeyLike): { key: string; source: KeySource; meta: Record<string, unknown> } | null => {
  if (typeof v === "string") return v.trim() ? { key: v.trim(), source: "workspace", meta: {} } : null;
  const key = String(v?.key ?? "").trim();
  return key ? { key, source: v?.source === "platform" ? "platform" : "workspace", meta: v?.meta ?? {} } : null;
};
const ANTHROPIC_WORKSPACE_ID = /^[A-Za-z0-9_-]{1,128}$/;   // ai-runs/anthropic ANTHROPIC_WORKSPACE_ID_RE 와 같다(정적 가져오기를 피한다)

/**
 * 이번 요청을 무엇으로 읽나. member = 요청한 사람(구독은 그 사람 것만 쓴다).
 *  auto 는 API 키를 먼저 본다 — 워크스페이스가 비용을 지기로 한 자격이 있으면 구성원 구독 한도를 쓰지 않는다.
 *  decision 은 OpenRouter 키를 먼저 보고, 없으면 auto 와 같은 차례로 간다(키를 빼먹었다고 소환이 읽는 모델 없이 가지 않게).
 */
export async function planReader(pref: RecallV2Reader, member: string | null, deps: ReaderDeps): Promise<ReaderPlan> {
  if (pref === "none") return { kind: "none", why: "읽는 모델 꺼짐(reader=none)" };
  //  읽는 모델 없이 갈 때 — 우리 키를 AI 크레딧 때문에 못 쓴 것이면 그 까닭을 앞에 싣는다(기록을 읽는 사람이 «키가 없다» 로 오해하지 않게).
  const none = async (why: string): Promise<ReaderPlan> => {
    const blocked = await deps.platformBlocked?.().catch(() => null);
    return { kind: "none", why: blocked ? `${blocked} · ${why}` : why };
  };
  const api = async (): Promise<ReaderPlan | null> => {
    const k = normKey(await deps.apiKey().catch(() => null));
    if (!k) return null;
    //  우리 키면 그 키의 Anthropic 워크스페이스 id 는 운영 워크스페이스 자격의 meta 에 있다(지금 워크스페이스의 칸이 아니다).
    const wid = k.source === "platform"
      ? (typeof k.meta.workspace_id === "string" && ANTHROPIC_WORKSPACE_ID.test(k.meta.workspace_id.trim()) ? k.meta.workspace_id.trim() : null)
      : await deps.apiWorkspaceId().catch(() => null);
    return { kind: "api_key", apiKey: k.key, workspaceId: wid, source: k.source };
  };
  let subWhy = "요청한 구성원을 모른다";
  const sub = async (): Promise<ReaderPlan | null> => {
    if (!member) return null;
    const bin = deps.claudeBin();
    if (!bin) { subWhy = "게이트웨이에서 claude 실행 파일을 찾지 못했다"; return null; }
    const tok = await deps.memberToken(member).catch(() => null);
    if (!tok) { subWhy = "본인 Claude 헤드리스 토큰(claude_setup_token)이 등록돼 있지 않다"; return null; }
    return { kind: "subscription", token: tok, bin };
  };
  if (pref === "api_key") return (await api()) ?? none("워크스페이스 API 키가 없다");
  if (pref === "subscription") return (await sub()) ?? { kind: "none", why: subWhy };
  if (pref === "decision") {
    const k = normKey(await deps.decisionKey?.().catch(() => null));
    if (k) return { kind: "decision", key: k.key, source: k.source };
    return (await api()) ?? (await sub()) ?? none(`결정모델 키(${DECISION_KEY_KIND})와 API 키가 없고 ${subWhy}`);
  }
  return (await api()) ?? (await sub()) ?? none(`API 키가 없고 ${subWhy}`);
}

/**
 * 결정모델 계획 — 결정모델 키가 있을 때만(없으면 null). planReader("decision") 와 달리 API 키 · 구독으로 갈아타지 않는다
 *  (나란히 기록의 비교 갈래 — 없는 방식을 다른 방식으로 채우면 비교가 아니다). API 키 칸을 읽지 않으므로 우리 키 상한도 건드리지 않는다.
 */
export async function decisionPlanOnly(deps: ReaderDeps): Promise<Extract<ReaderPlan, { kind: "decision" }> | null> {
  const k = normKey(await deps.decisionKey?.().catch(() => null));
  return k ? { kind: "decision", key: k.key, source: k.source } : null;
}

export interface ReaderRun { ok: boolean; text: string; ms: number; error: string | null; usage: { input_tokens: number; output_tokens: number } | null }

const busy = { api_key: 0, subscription: 0, decision: 0 };

/** 읽는 모델 한 번. 실패는 던지지 않고 ok:false 로 — 부르는 쪽이 첫 단계 상위 2건으로 간다. */
export async function runReader(
  plan: PromptReaderPlan, prompt: string,
  o: { timeoutMs?: number; fetchImpl?: typeof fetch; spawnImpl?: typeof nodeSpawn; model?: string } = {},
): Promise<ReaderRun> {
  const timeoutMs = o.timeoutMs ?? READER_TIMEOUT_MS;
  const cap = plan.kind === "api_key" ? API_CONCURRENCY : SUBSCRIPTION_CONCURRENCY;
  if (busy[plan.kind] >= cap) return { ok: false, text: "", ms: 0, error: "동시 실행 상한", usage: null };
  busy[plan.kind]++;
  try {
    return plan.kind === "api_key"
      ? await runApi(plan.apiKey, plan.workspaceId, prompt, timeoutMs, o.fetchImpl, o.model ?? READER_MODEL)
      : await runClaudeCli(plan.bin, plan.token, prompt, timeoutMs, o.spawnImpl);
  } finally { busy[plan.kind]--; }
}

async function runApi(apiKey: string, workspaceId: string | null, prompt: string, timeoutMs: number, f?: typeof fetch, model: string = READER_MODEL): Promise<ReaderRun> {
  const t0 = Date.now();
  try {
    const { singleShot } = await import("../ai-runs/anthropic.js");
    const r = await singleShot(apiKey, { model, prompt, system: null, maxTokens: READER_MAX_TOKENS, workspaceId }, AbortSignal.timeout(timeoutMs), f);
    const usage = { input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens };
    return r.ok ? { ok: true, text: r.text, ms: Date.now() - t0, error: null, usage } : { ok: false, text: "", ms: Date.now() - t0, error: r.error ?? `HTTP ${r.status}`, usage };
  } catch (e) {
    return { ok: false, text: "", ms: Date.now() - t0, error: (e as Error)?.name === "TimeoutError" ? "시간 초과" : String((e as Error)?.message ?? e).slice(0, 200), usage: null };
  }
}

// ── 결정모델(OpenRouter Decisions) ──────────────────────────────────────────────
export interface DecisionInput { ctx: string; request: string; cands: readonly ReaderCandidate[] }
export interface DecisionUsage { input_tokens: number; output_tokens: number; cost_usd: number }
/** scores = 읽는 모델 눈금(0~100 · 후보 순서). error = 실패 사유 — 성공이어도 한쪽 모델이 실패했으면 그 사유가 실린다. */
export interface DecisionRun { ok: boolean; scores: number[] | null; ms: number; error: string | null; usage: DecisionUsage | null }

/** 요청 주소 — LIVELY_OPENROUTER_BASE_URL(시험 · 사설 중계)이 있으면 그 아래, 없으면 OpenRouter. */
export function decisionUrl(): string {
  const base = String(process.env.LIVELY_OPENROUTER_BASE_URL ?? "").trim().replace(/\/+$/, "") || "https://openrouter.ai/api";
  return `${base}/alpha/decisions`;
}

type OneDecision = { ok: true; answers: Record<string, unknown>; usage: DecisionUsage } | { ok: false; error: string; usage: DecisionUsage | null };
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const usageOf = (u: unknown): DecisionUsage | null => {
  if (!u || typeof u !== "object") return null;
  const o = u as Record<string, unknown>;
  return { input_tokens: num(o.input_tokens), output_tokens: num(o.output_tokens), cost_usd: num(o.cost) };
};

async function callDecision(key: string, slug: string, state: string, questions: Record<string, unknown>, timeoutMs: number, f: typeof fetch): Promise<OneDecision> {
  try {
    const res = await f(decisionUrl(), {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: slug, state, questions, provider: { data_collection: "deny" } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let j: Record<string, unknown> | null = null;
    try { j = JSON.parse(text) as Record<string, unknown>; } catch { /* 아래에서 사유로 */ }
    if (!res.ok) {
      const e = j?.error && typeof j.error === "object" ? (j.error as Record<string, unknown>).message : null;
      return { ok: false, error: `HTTP ${res.status}${e ? ` ${String(e).slice(0, 120)}` : ""}`, usage: usageOf(j?.usage) };
    }
    const answers = j?.answers;
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) return { ok: false, error: "답(answers)이 없다", usage: usageOf(j?.usage) };
    return { ok: true, answers: answers as Record<string, unknown>, usage: usageOf(j?.usage) ?? { input_tokens: 0, output_tokens: 0, cost_usd: 0 } };
  } catch (e) {
    const name = (e as Error)?.name;
    return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? "시간 초과" : String((e as Error)?.message ?? e).slice(0, 160), usage: null };
  }
}

/**
 * 결정모델 한 번 — 두 모델을 같은 상태로 동시에 묻고 후보마다 «예» 확률을 평균해 읽는 모델 눈금으로 돌려준다.
 *  한쪽만 답하면 그쪽만으로(그때도 성공 · error 에 실패한 쪽). 둘 다 못 읽으면 ok:false. 실패는 던지지 않는다.
 */
export async function runDecision(
  plan: Extract<ReaderPlan, { kind: "decision" }>, input: DecisionInput,
  o: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<DecisionRun> {
  if (busy.decision >= DECISION_CONCURRENCY) return { ok: false, scores: null, ms: 0, error: "동시 실행 상한", usage: null };
  busy.decision++;
  const t0 = Date.now();
  try {
    const n = input.cands.length;
    if (!n) return { ok: true, scores: [], ms: 0, error: null, usage: null };
    const state = buildDecisionState(input.ctx, input.request, input.cands);
    const f = o.fetchImpl ?? fetch;
    const rs = await Promise.all(DECISION_MODELS.map((m) =>
      callDecision(plan.key, m.slug, state, decisionQuestions(n, m.questions), o.timeoutMs ?? DECISION_TIMEOUT_MS, f)));
    const usage = rs.reduce<DecisionUsage | null>((acc, r) => {
      if (!r.usage) return acc;
      const a = acc ?? { input_tokens: 0, output_tokens: 0, cost_usd: 0 };
      return { input_tokens: a.input_tokens + r.usage.input_tokens, output_tokens: a.output_tokens + r.usage.output_tokens, cost_usd: a.cost_usd + r.usage.cost_usd };
    }, null);
    const failed = rs.map((r, i) => (r.ok ? null : `${DECISION_MODELS[i].key}: ${r.error}`)).filter((x): x is string => !!x).join(" · ") || null;
    const probs = aggregateDecision(rs.map((r) => (r.ok ? r.answers : null)), n);
    const ms = Date.now() - t0;
    if (!probs) return { ok: false, scores: null, ms, error: failed ?? "답을 읽지 못했다", usage };
    return { ok: true, scores: probs.map((p) => decisionToReaderScore(p)), ms, error: failed, usage };
  } finally { busy.decision--; }
}

/** `claude -p` 에 넘기는 인자 — 실험(#6183 llm.py)과 같은 깃발. 도구 · MCP · 설정 파일 · 세션 저장을 모두 끈다. */
export const CLAUDE_ARGS: readonly string[] = Object.freeze([
  "-p", "--model", READER_MODEL, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--output-format", "json",
]);

/**
 * 손대지 않은 Claude Code 를 한 번 띄운다. 프롬프트는 표준입력으로(인자 · 프로세스 목록에 안 남게).
 *  환경은 허용목록만 — 게이트웨이의 DB 주소 · 비밀 값이 자식에 안 넘어간다. 홈 · 설정 폴더는 매번 새 임시 폴더이고 끝나면 지운다
 *  (다른 구성원의 실행과 설정 · 기록을 나누지 않는다). ANTHROPIC_API_KEY 는 싣지 않는다 — 실리면 구독이 아니라 그 키로 나간다.
 */
export function runClaudeCli(bin: string, token: string, prompt: string, timeoutMs: number, spawnImpl: typeof nodeSpawn = nodeSpawn): Promise<ReaderRun> {
  const t0 = Date.now();
  let dir: string;
  try { dir = fs.mkdtempSync(path.join(os.tmpdir(), "lively-recall-")); }
  catch (e) { return Promise.resolve({ ok: false, text: "", ms: 0, error: `임시 폴더: ${(e as Error)?.message}`, usage: null }); }
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: dir, CLAUDE_CONFIG_DIR: dir, TMPDIR: dir,
    LANG: process.env.LANG ?? "C.UTF-8",
    CLAUDE_CODE_OAUTH_TOKEN: token,
    // 이 실행에는 라이블리 훅 · 자동 갱신 · 부가 통신이 없다.
    LIVELY_HOOKS_OFF: "1", LIVELY_OFF: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  return new Promise<ReaderRun>((resolve) => {
    let out = "", err = "", done = false;
    //  타이머는 finish 보다 먼저 선언한다 — 띄우기가 곧바로 던지면 타이머 없이 finish 가 불린다(그때도 임시 홈을 지우고 ok:false 로 답해야 한다).
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: Omit<ReaderRun, "ms">) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 임시 폴더 — OS 가 치운다 */ }
      resolve({ ...r, ms: Date.now() - t0 });
    };
    //  자기 프로세스 묶음으로 띄운다(윈도우 밖) — 시간 초과 때 claude 가 띄운 자식까지 함께 끈다.
    const group = process.platform !== "win32";
    let child: ReturnType<typeof nodeSpawn>;
    try { child = spawnImpl(bin, [...CLAUDE_ARGS], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"], detached: group }); }
    catch (e) { finish({ ok: false, text: "", error: `실행 실패: ${(e as Error)?.message}`, usage: null }); return; }
    timer = setTimeout(() => {
      try { if (group && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); }
      catch { try { child.kill("SIGKILL"); } catch { /* 이미 끝남 */ } }
      finish({ ok: false, text: "", error: "시간 초과", usage: null });
    }, timeoutMs);
    child.stdout?.on("data", (c: Buffer) => { if (out.length < 2_000_000) out += c.toString("utf8"); });
    child.stderr?.on("data", (c: Buffer) => { if (err.length < 20_000) err += c.toString("utf8"); });
    child.on("error", (e) => finish({ ok: false, text: "", error: `실행 실패: ${e.message}`, usage: null }));
    child.on("close", (code) => {
      const parsed = parseCliResult(out);
      if (code === 0 && parsed && !parsed.isError) finish({ ok: true, text: parsed.text, error: null, usage: parsed.usage });
      else finish({ ok: false, text: "", usage: parsed?.usage ?? null,
        error: (parsed?.isError ? parsed.text : "") || `종료 코드 ${code}${err.trim() ? ` · ${err.trim().split("\n").pop()}` : ""}`.slice(0, 200) });
    });
    child.stdin?.on("error", () => { /* 자식이 먼저 닫힘 — close 가 사유를 말한다 */ });
    child.stdin?.end(prompt);
  });
}

/** `--output-format json` 의 결과 한 덩어리 → 글 · 사용량. 못 읽으면 null. */
export function parseCliResult(stdout: string): { text: string; isError: boolean; usage: { input_tokens: number; output_tokens: number } | null } | null {
  const s = String(stdout ?? "").trim();
  if (!s) return null;
  let j: Record<string, unknown>;
  try { j = JSON.parse(s.slice(s.indexOf("{"))); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const u = (j.usage && typeof j.usage === "object" ? j.usage : null) as Record<string, unknown> | null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const input = u ? n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens) : 0;
  return {
    text: typeof j.result === "string" ? j.result : "",
    isError: j.is_error === true || (typeof j.subtype === "string" && j.subtype !== "success"),
    usage: u ? { input_tokens: input, output_tokens: n(u.output_tokens) } : null,
  };
}

let binCache: { v: string | null; at: number } | null = null;
/**
 * 게이트웨이에서 claude 실행 파일 — LIVELY_RECALL_CLAUDE_BIN 이 있으면 그것, 없으면 PATH 를 훑는다(5분 기억).
 *  셀프호스트 게이트웨이의 PATH 에는 부팅 때 사용자 몫 폴더(~/.local/bin 등)가 붙는다(boot/user-bin-path).
 */
export function claudeBin(nowMs = Date.now()): string | null {
  const pinned = String(process.env.LIVELY_RECALL_CLAUDE_BIN ?? "").trim();
  if (pinned) return pinned;
  if (binCache && nowMs - binCache.at < 300_000) return binCache.v;
  let found: string | null = null;
  for (const d of String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const p = path.join(d, "claude");
    try { fs.accessSync(p, fs.constants.X_OK); found = p; break; } catch { /* 다음 폴더 */ }
  }
  binCache = { v: found, at: nowMs };
  return found;
}

/** 기록 줄 reader_usage.key — 누구 자격으로 냈나(subscription 은 요청한 구성원 본인). */
export const keySourceOf = (plan: ReaderPlan): KeySource | "member" | null =>
  plan.kind === "subscription" ? "member" : plan.kind === "api_key" || plan.kind === "decision" ? plan.source ?? "workspace" : null;

/** 살아 있는 의존 — 자격 금고 · 구성원 표. 시험은 ReaderDeps 를 직접 준다. 두 키는 워크스페이스 → (매니지드) 우리 키(recall-v2-platform-key). */
export async function liveReaderDeps(): Promise<ReaderDeps> {
  return {
    apiKey: async (o) => {
      const [{ livePlatformKey }, { ANTHROPIC_KEY_KIND }] = await Promise.all([import("./recall-v2-platform-key.js"), import("../ai-runs/live.js")]);
      return livePlatformKey(ANTHROPIC_KEY_KIND, o);
    },
    apiWorkspaceId: async () => (await import("../ai-runs/live.js")).workspaceAnthropicWorkspaceId(),
    memberToken: async (member) => {
      const { getMember } = await import("../org/store/members.js");
      if ((await getMember(member).catch(() => null))?.state !== "active") return null;
      const { getMemberSecret, memberOwner } = await import("../org/credentials/member-secret-store.js");
      const s = await getMemberSecret(memberOwner(member), CLAUDE_TOKEN_KIND, "").catch(() => null);
      const v = s?.secret?.trim();
      return v ? v : null;
    },
    claudeBin: () => claudeBin(),
    decisionKey: async (o) => (await import("./recall-v2-platform-key.js")).livePlatformKey(DECISION_KEY_KIND, o),
    platformBlocked: async () => ((await (await import("../capabilities/delivery/ai-credit.js")).liveAiCredit.check()).blocked
      ? "이번 주 AI 크레딧을 다 써서 라이블리 AI 를 쓰지 않았다" : null),
  };
}
