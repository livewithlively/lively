// 모든 실행을 같은 말로 본다(#6667) — 맡기기 · 조회 · 말 보태기 · 멈추기. 도구 · REST 는 capabilities/runs.
//  새 저장소도 새 권한도 아니다. 길마다 있던 기능을 그대로 불러(d.call) 같은 꼴로 옮긴다 — 볼 수 있는 것 · 멈출 수 있는 것은 그 기능이 정한 그대로다.
//
//   길             무엇                                            종류
//   conversation   등록 에이전트의 실행(메신저 대화 · 정기 업무 · 깨우기)     agent
//   ai             앱 AI 실행                                      agent · one_shot(모델 한 번 — 도구 없음)
//   job            작업 컨테이너에 직접 보낸 작업                      agent
//   node           노드 · 중앙 위탁(정기 헤드리스 포함)                  agent · server_work(AI 없는 노드 작업)
//   app_job        앱 서버의 뒷작업(AI 없음)                          server_work
//   session        사람이 연 대화형 세션 · 상시 세션                     session
//  정기 업무(schedule)는 실행이 아니라 계기다 — 맡기는 곳(to)으로만 있고, 그것이 낳은 실행은 conversation · node 에 나온다.
//  수집 전용 실행(terminal/collect-run)은 여기 없다 — 제 권한과 제 도구(collect_claude_run)를 그대로 쓴다.
//
//  «맡겼다» 와 «끝났다» 를 가른다: 세션에 글을 넣은 것은 delivered 다. 그 세션이 언제 끝냈는지는 세션의 상태(running · waiting · idle)로 본다.
import { HttpError } from "../http-error.js";
import { preferencesFor, requestMessage, requestPreferences } from "./entry-settings.js";

export type RunSource = "conversation" | "ai" | "job" | "node" | "app_job" | "session";
export type RunKind = "agent" | "one_shot" | "server_work" | "session";
export type RunState = "queued" | "running" | "waiting" | "stopping" | "delivered" | "idle" | "done" | "failed" | "cancelled";
const ENDED: ReadonlySet<RunState> = new Set(["done", "failed", "cancelled"]);

export interface RunInfo {
  /** «길:번호» — 어디서 받은 번호든 이 꼴로만 주고받는다(길마다 숫자가 겹친다). */
  ref: string;
  source: RunSource; kind: RunKind; state: RunState;
  title: string;
  /** 맡긴 쪽 · 도는 곳 — 모르면 null. */
  requester: string | null; where: string | null;
  /** 위탁을 맡은 에이전트(#6830). 위탁에만 싣고, 모르면 null. */
  agent?: { key: string; name: string } | null;
  started_at: string | null; ended_at: string | null;
  /** 하나 보기에서만, 볼 수 있는 사람에게만. */
  result?: string | null;
  /** 실패한 까닭 · 지금 상태에 붙는 설명. */
  note: string | null;
  /** 할 수 있으면 true, 못 하면 까닭. */
  can: { cancel: true | string; say: true | string };
}

type Row = Record<string, any>;
const FROM: Record<string, RunState> = { queued: "queued", dispatched: "queued", starting: "queued", running: "running", done: "done", failed: "failed", timeout: "failed", canceled: "cancelled" };
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const line = (s: unknown, max = 80): string => { const t = String(s ?? "").split("\n").map((x) => x.trim()).find(Boolean) ?? ""; return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const NO_LIVE_INPUT = "도는 중에는 말을 더 받지 못합니다 — 끝난 뒤 새로 맡깁니다";
/** 멈추라고 했지만 아직 도는 것은 stopping 이다 — 멈췄다고 말하지 않는다. */
const base = (source: RunSource, r: Row, o: { kind: RunKind; title: string; where?: string | null; result?: unknown; say?: true | string }): RunInfo => {
  const raw = FROM[String(r.status)] ?? "running", state = !ENDED.has(raw) && r.cancel_requested === true ? "stopping" : raw;
  return {
    ref: `${source}:${r.id}`, source, kind: o.kind, state, title: o.title, requester: r.requester ?? null, where: o.where ?? null, started_at: iso(r.started_at), ended_at: iso(r.ended_at ?? r.finished_at),
    ...(o.result === undefined ? {} : { result: o.result === null ? null : typeof o.result === "string" ? o.result : JSON.stringify(o.result) }), note: r.error ? String(r.error) : null,
    can: { cancel: ENDED.has(state) ? "이미 끝났습니다" : state === "stopping" ? "이미 멈추는 중입니다" : true, say: ENDED.has(state) ? "이미 끝났습니다" : o.say ?? NO_LIVE_INPUT },
  };
};

// ── 길마다의 꼴 → 같은 꼴 ──
export const fromAi = (r: Row): RunInfo => base("ai", r, {
  kind: r.kind === "single" ? "one_shot" : "agent", title: r.label || line(r.prompt ?? r.prompt_preview) || `AI 실행 #${r.id}`, where: r.executor === "job" ? "작업 컨테이너" : r.executor === "agent" ? "에이전트" : "모델 호출",
  result: r.result === undefined ? undefined : r.result?.json ?? r.result?.text ?? null,
});
export const fromJob = (r: Row): RunInfo => base("job", r, { kind: "agent", title: r.label || line(r.prompt) || `작업 #${r.id}`, where: "작업 컨테이너", result: r.result === undefined ? undefined : r.result?.text ?? null });
export const fromTask = (r: Row, full = false): RunInfo => ({ ...base("node", r, {
  kind: ["action", "app"].includes(r.exec_profile) ? "server_work" : "agent", title: line(r.prompt) || `위탁 #${r.id}`, where: r.node_id ?? null, ...(full ? { result: r.result?.summary ?? r.result?.text ?? r.result ?? null } : {}),
}), agent: r.agent ?? null });
export const fromAppJob = (r: Row): RunInfo => base("app_job", r, { kind: "server_work", title: r.label || `${r.app_id} ${r.route ?? ""}`.trim(), where: "앱 서버", result: r.result === undefined ? undefined : r.result });
export const fromSession = (s: Row): RunInfo => {
  const state: RunState = s.awaiting || s.agentState === "waiting" ? "waiting" : s.working || s.agentState === "busy" ? "running" : "idle";
  const gone = s.agentState === "exited";
  return {
    ref: `session:${s.id}`, source: "session", kind: "session", state, title: s.label || String(s.id), requester: s.owner ?? null, where: s.node?.name ?? s.node?.id ?? null, started_at: s.created ? new Date(s.created * 1000).toISOString() : null, ended_at: null,   // 세션의 created 는 초다
    note: gone ? "세션은 열려 있지만 AI 가 끝나 있습니다" : null,
    can: { cancel: state === "idle" ? "지금 하는 일이 없습니다" : s.node ? "다른 컴퓨터의 세션은 여기서 멈추지 못합니다 — 그 터미널에서 멈춥니다" : true, say: gone ? "AI 가 끝나 있어 말을 받지 못합니다 — 세션을 다시 엽니다" : true },
  };
};
const RUNTIME_STATE: Record<string, RunState> = { queued: "queued", starting: "queued", running: "running", resuming: "running", waiting: "waiting", done: "done", failed: "failed", cancelled: "cancelled" };
export function conversationState(raw: string, stopping: boolean): RunState {
  const state=Object.hasOwn(RUNTIME_STATE,raw) ? RUNTIME_STATE[raw]! : "running";
  return stopping && !ENDED.has(state) ? "stopping" : state;
}
const CONV_SAY = "맡긴 메신저의 그 대화에서 이어 말합니다";
export const fromConversation = (r: { id: string; state: string; stopping: boolean; title: string | null; agent: string | null; requester: string | null; where: string; startedAt: string | null; endedAt: string | null; note: string | null; result?: string | null }): RunInfo => {
  const state = conversationState(r.state,r.stopping);
  return {
    ref: `conversation:${r.id}`, source: "conversation", kind: "agent", state, title: r.title ?? `${r.agent ?? "에이전트"} 와의 대화(내용은 맡긴 사람만 봅니다)`, requester: r.requester, where: r.where, started_at: r.startedAt, ended_at: r.endedAt,
    ...(r.result === undefined ? {} : { result: r.result }), note: r.note,
    can: { cancel: ENDED.has(state) ? "이미 끝났습니다" : state === "stopping" ? "이미 멈추는 중입니다" : true, say: ENDED.has(state) ? "이미 끝났습니다" : CONV_SAY },
  };
};

// ── 부르기 ──
export interface RunsDeps {
  /** 이 사람의 자격으로 기존 기능 하나를 부른다 — 그 기능의 권한이 없으면 던진다. */
  call(capability: string, input: Record<string, unknown>): Promise<any>;
  /** 작업 컨테이너의 작업 가운데 ai · conversation 이 띄운 것 — 그쪽에서 이미 보인다. */
  jobsOfRuns(ids: number[]): Promise<Set<number>>;
  /** 앱이 부른 에이전트의 번호(ai)가 가리키는 대화 실행(«r71» 꼴) — 같은 일이라 한 번만 보인다. */
  coreRunsOf(ids: number[]): Promise<string[]>;
  conversation: { list(o: { open: boolean; limit: number }): Promise<RunInfo[]>; get(id: string): Promise<RunInfo | null>; cancel(id: string): Promise<void> };
  session: { list(): Promise<Row[]>; say(id: string, text: string): Promise<void>; interrupt(id: string): Promise<void> };
  defaultAgent(): Promise<string | null>;
}
const refuse = (status: number, code: string, message: string): HttpError => new HttpError(status, message, { body: { code } });
const SOURCES: readonly RunSource[] = ["conversation", "ai", "job", "node", "app_job", "session"];
export function parseRef(ref: unknown): { source: RunSource; id: string } {
  const m = /^([a-z_]+):([A-Za-z0-9][A-Za-z0-9_.-]{0,127})$/.exec(String(ref ?? ""));
  if (!m || !SOURCES.includes(m[1] as RunSource)) throw refuse(400, "bad_ref", `ref 는 «길:번호» 꼴입니다(길 = ${SOURCES.join(" · ")} · 예 ai:12)`);
  if (["ai", "job", "node", "app_job"].includes(m[1]!) && !/^[1-9][0-9]{0,15}$/.test(m[2]!)) throw refuse(400, "bad_ref", "이 길의 번호는 숫자입니다");
  return { source: m[1] as RunSource, id: m[2]! };
}

export async function getRun(ref: string, d: RunsDeps): Promise<RunInfo> {
  const { source, id } = parseRef(ref), n = Number(id);
  const none = (): never => { throw refuse(404, "no_such_run", "그 번호의 실행이 없거나 볼 수 없습니다"); };
  switch (source) {
    case "conversation": return (await d.conversation.get(id)) ?? none();
    case "ai": return fromAi(await d.call("app_ai_run_get", { id: n }));
    case "job": return fromJob(await d.call("agent_job_get", { id: n }));
    case "node": return fromTask((await d.call("delegate_status", { id: n })).task, true);
    case "app_job": return fromAppJob(await d.call("app_job_get", { id: n }));
    case "session": { const s = (await d.session.list()).find((x) => x.id === id); return s ? fromSession(s) : none(); }
  }
}

/** open 이면 끝나지 않은 것만(쉬는 세션은 뺀다). 권한이 없거나 꺼진 길은 빼고, 어느 길을 못 읽었는지 함께 준다 — «없다» 와 «못 봤다» 를 가른다. */
export async function listRuns(o: { source?: RunSource; open: boolean; limit: number }, d: RunsDeps): Promise<{ runs: RunInfo[]; unavailable: Partial<Record<RunSource, string>> }> {
  const limit = Math.min(Math.max(Math.trunc(o.limit) || 20, 1), 100), twice = new Set<string>();
  const read: Record<RunSource, () => Promise<RunInfo[]>> = {
    conversation: () => d.conversation.list({ open: o.open, limit }),
    //  앱이 부른 에이전트는 앱의 번호로 보인다 — 맡긴 사람이 결과를 보는 자리가 그쪽이다.
    ai: async () => { const rs = (await d.call("app_ai_runs", { limit })).runs as Row[], asked = rs.filter((r) => r.executor === "agent").map((r) => Number(r.id)); if (asked.length) for (const id of await d.coreRunsOf(asked)) twice.add(`conversation:${id}`); return rs.map(fromAi); },
    job: async () => { const js = (await d.call("agent_job_list", { limit })).jobs as Row[]; const own = await d.jobsOfRuns(js.map((j) => Number(j.id))); return js.filter((j) => !own.has(Number(j.id))).map(fromJob); },
    node: async () => ((await d.call("delegate_list", { limit })).tasks as Row[]).map((t) => fromTask(t)),
    app_job: async () => ((await d.call("app_jobs", { limit })).jobs as Row[]).map(fromAppJob),
    session: async () => (await d.session.list()).map(fromSession),
  };
  const unavailable: Partial<Record<RunSource, string>> = {};
  const got = await Promise.all((o.source ? [o.source] : SOURCES).map(async (s) => { try { return await read[s](); } catch (e) { if (!(e instanceof HttpError)) throw e; unavailable[s] = e.message; return []; } }));
  const runs = got.flat().filter((r) => !twice.has(r.ref)).filter((r) => !o.open || (!ENDED.has(r.state) && r.state !== "idle"));
  runs.sort((a, b) => (b.started_at ?? "9").localeCompare(a.started_at ?? "9"));   // 아직 시작하지 않은 것이 맨 앞
  return { runs: runs.slice(0, limit), unavailable };
}

export async function cancelRun(ref: string, d: RunsDeps): Promise<RunInfo> {
  const { source, id } = parseRef(ref), n = Number(id), now = await getRun(ref, d);
  if (now.can.cancel !== true) throw refuse(409, "cannot_cancel", now.can.cancel);
  switch (source) {
    case "conversation": await d.conversation.cancel(id); break;
    case "ai": await d.call("app_ai_run_cancel", { id: n }); break;
    case "job": await d.call("agent_job_cancel", { id: n }); break;
    case "node": await d.call("delegate_cancel", { id: n }); break;
    case "app_job": await d.call("app_job_cancel", { id: n }); break;
    case "session": await d.session.interrupt(id); break;
  }
  const after = await getRun(ref, d);
  //  멈추라는 말은 닿았고 아직 돌고 있다 — 다음 박동에 멎는다.
  return ENDED.has(after.state) || after.state === "idle" ? after : { ...after, state: "stopping", can: { ...after.can, cancel: "이미 멈추는 중입니다" } };
}

export async function sayToRun(ref: string, text: string, d: RunsDeps, once?: unknown): Promise<RunInfo> {
  const { source, id } = parseRef(ref);
  if (!text.trim()) throw refuse(400, "bad_input", "보낼 말이 비었습니다");
  const now = await getRun(ref, d);
  if (now.can.say !== true) throw refuse(409, "cannot_say", now.can.say);
  if (source !== "session") throw refuse(409, "cannot_say", NO_LIVE_INPUT);
  await d.session.say(id, requestMessage(text, preferencesFor(requestPreferences, once)));   // 대화 입력창과 같은 방식으로 그 말에만 붙인다
  return { ...now, state: "delivered", note: "세션에 글을 넣었습니다. 일을 끝냈다는 뜻이 아닙니다 — run_get 으로 상태를 봅니다" };
}

/** 맡기기 — to: agent · agent:<key> · node · node:<id> · schedule:<id> · session:<id>. 돌려주는 것은 «받았다» 까지다. */
export async function startRun(o: { to: string; prompt?: string }, d: RunsDeps): Promise<RunInfo> {
  const m = /^(agent|node|schedule|session)(?::([A-Za-z0-9][A-Za-z0-9_.:-]{0,127}))?$/.exec(o.to);
  if (!m || ((m[1] === "schedule" || m[1] === "session") && !m[2])) throw refuse(400, "bad_input", "to 는 agent · agent:<key> · node · node:<id> · schedule:<id> · session:<id> 가운데 하나입니다");
  const [, where, id] = m, prompt = (o.prompt ?? "").trim();
  if (where === "schedule") {
    if (prompt) throw refuse(400, "bad_input", "정기 업무는 적어 둔 지시로 돕니다 — prompt 를 주지 않습니다");
    const r = await d.call("cron_run_now", { id }), s = (r.summary && typeof r.summary === "object" ? r.summary : {}) as Row;
    const why = String(s.error ?? s.skipped ?? s.reason ?? s.deferred ?? (typeof r.summary === "string" ? r.summary : "")) || null;
    if (r.status !== "ok" || s.skipped) throw refuse(409, "not_started", why ?? "시작하지 못했습니다");
    if (s.run != null) return getRun(String(s.run).includes(":") ? String(s.run) : `ai:${s.run}`, d);
    if (s.task_id != null) return getRun(`node:${s.task_id}`, d);
    //  상시 세션에 주입한 것은 글을 넣은 데까지다. 그 밖(동기화 · 정리 같은 서버 작업)은 부른 자리에서 끝났다.
    const sent = s.injected === true;
    return { ref: sent && s.tmux ? `session:${s.tmux}` : `schedule:${id}`, source: sent ? "session" : "app_job", kind: sent ? "session" : "server_work", state: sent ? "delivered" : "done", title: String(id), requester: null, where: null, started_at: null, ended_at: null,
      note: sent ? "상시 세션에 글을 넣었습니다. 일을 끝냈다는 뜻이 아닙니다" : null, can: { cancel: sent ? true : "이미 끝났습니다", say: sent ? true : "이미 끝났습니다" } };
  }
  if (where === "agent") {
    //  깨우는 것이다 — 무엇을 할지는 그 에이전트가 정한다. 누가 깨울 수 있는지는 agent_run_now 가 본다(사람의 화면 · 책임자나 관리자).
    if (prompt) throw refuse(400, "bad_input", "에이전트는 깨우기만 합니다 — prompt 를 주지 않습니다. 글로 맡기는 것은 메신저에서 그 에이전트를 부릅니다");
    const key = id ?? (await d.defaultAgent());
    if (!key) throw refuse(409, "no_agent", "이 워크스페이스에는 아직 기본 에이전트가 없습니다 — agent:<key> 로 고릅니다");
    return getRun(String((await d.call("agent_run_now", { agent: key })).run.ref), d);
  }
  if (!prompt) throw refuse(400, "bad_input", "무엇을 할지(prompt)가 비었습니다");
  if (where === "session") return sayToRun(`session:${id}`, prompt, d);
  const r = await d.call("delegate_run", { prompt, ...(id ? { node: id } : {}), wait: false, queue: true });
  if (!r.task) throw refuse(409, "no_capacity", r.reason ? `지금 맡길 수 있는 노드가 없습니다 — ${r.reason}` : "지금 맡길 수 있는 노드가 없습니다");
  return fromTask(r.task);
}
