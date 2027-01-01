//  가벼운 증류 시험의 실제 배선(#6126) — 접수 · 뒤에서 실행 · 조회. 판정 · 조립은 run.ts(순수 실행기)가 하고 여기는 DB · 모델 · 검색을 꽂는다.
//
//  ⚠ 저장하지 않는다: 이 파일이 쓰는 표는 org_distill_trial(시험 기록) 하나다. 지식 · 자료 연결 · 판정 기록(org_distiller_seen)은 읽기만 한다.
//  모델은 워크스페이스 API 키(자격 금고 anthropic_api_key — 앱 AI 실행이 읽는 그 자리)로 부른다. 키가 없으면 접수 때 409 로 알린다.
//  by=lively 면 이 파일의 순서를 쓰지 않고 라이블리 AI와 주고받는다(#6128 lively-ai/trial.ts) — 실제로 도는 길과 같고, 키가 필요 없다.
import { currentTenant, derivedEnforced, getWritingFormat, hybridSearchKnowledge, isExemptKnowledge, itemsPool, knowledgeVisWhere, lintWriting, listCategories, lively, one, q, readableSources, singleShot, sourceVisWhere, withTenant, workspaceAnthropicWorkspaceId, workspaceApiKey } from "../../core.js";
import type { Viewer } from "../../../../../../src/v6/visibility.js";
import type { DistillerRow } from "../distiller.js";
import { DEFAULT_EFFORT, DEFAULT_ESCALATE_MODEL, DEFAULT_MODEL, runLeanTrial, type KnowledgeDoc, type LeanDeps, type LlmCall, type LlmReply, type StyleNote } from "./run.js";
import { schemaRejected, withInlineSchema } from "./schema.js";
import { countActiveTrials, createTrial, finishTrial, getTrial, markTrialRunning, type TrialRow } from "./trial-store.js";

/** 한 번에 돌릴 수 있는 자료 수 — 시험은 사람이 결과를 읽는 일이라 작게 둔다. */
export const TRIAL_MAX_SOURCES = 40;
/** 모델 호출 하나의 시간 상한. */
export const LLM_TIMEOUT_MS = 6 * 60_000;
/** 이보다 오래 «실행 중» 이면 끊긴 실행으로 본다(게이트웨이가 교대되면 뒤에서 돌던 실행은 사라진다). */
export const TRIAL_STALE_MS = 30 * 60_000;
/** 한 사람이 동시에 돌릴 수 있는 시험 수 — 실행은 게이트웨이 프로세스 안에서 돌고 워크스페이스 API 키로 돈이 나간다. */
export const TRIAL_MAX_ACTIVE = 2;
const PG_INT_MAX = 2_147_483_647;
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const MODEL_RE = /^[a-z0-9][a-z0-9.\-]{2,63}$/;

export interface TrialStartInput {
  by?: unknown; key?: unknown; source_ids?: unknown; limit?: unknown;
  model?: unknown; escalate_model?: unknown; effort?: unknown; exclude_derived?: unknown;
}

interface Plan {
  distiller: DistillerRow; rows: Record<string, unknown>[];
  model: string; escalateModel: string | null; effort: string | null; excludeDerived: boolean;
  from: "inbox" | "source_ids";
}

const modelArg = (v: unknown, name: string): string | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  const s = String(v).trim();
  if (!MODEL_RE.test(s)) throw lively.error(400, `${name} '${s}' 은 모델 id 꼴이 아닙니다(예: claude-haiku-5-5)`);
  return s;
};

/** 스코프가 빈 증류기 — 자료 id 만 주고 증류기를 안 고른 시험이 기본 기준으로 돈다. */
function blankDistiller(): DistillerRow {
  return {
    id: 0, key: "", label: "기본 기준", enabled: true, priority: 0, match_kinds: null, match_system: null, include_channels: null, exclude_channels: null,
    include_authors: null, exclude_authors: null, exclude_bots: false, min_chars: 0, lookback_days: null, criteria_md: null, format_md: null,
    target_category: null, default_type: null, name_prefix: null, thread_aware: true,
  } as unknown as DistillerRow;
}

async function planOf(input: TrialStartInput, viewer: Viewer | undefined): Promise<Plan> {
  const { getDistiller, listDistillers, listDistillerInbox, INBOX_SEL } = await import("../distiller.js");
  const key = String(input.key ?? "").trim();
  const ids = Array.isArray(input.source_ids) ? [...new Set(input.source_ids.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0 && n <= PG_INT_MAX))] : [];
  if (!key && !ids.length) throw lively.error(400, "key(증류 업무) 또는 source_ids(자료 id) 중 하나는 필요합니다");
  if (ids.length > TRIAL_MAX_SOURCES) throw lively.error(400, `자료는 한 번에 ${TRIAL_MAX_SOURCES}건까지 돌립니다(받은 것 ${ids.length}건)`);
  const saved = key ? await getDistiller(key) : undefined;
  if (key && !saved) throw lively.error(404, `증류 업무 '${key}' 없음`);
  const distiller = saved ?? blankDistiller();
  const effortRaw = input.effort === undefined || input.effort === null || input.effort === "" ? DEFAULT_EFFORT : String(input.effort).trim();
  if (!EFFORTS.has(effortRaw)) throw lively.error(400, `effort 는 ${[...EFFORTS].join(" · ")} 중 하나입니다`);
  const model = modelArg(input.model, "model") ?? DEFAULT_MODEL;
  //  escalate_model: 안 주면 기본 큰 모델 · "none" 이면 다시 보지 않는다.
  const escRaw = String(input.escalate_model ?? "").trim();
  const escalateModel = escRaw === "none" ? null : (modelArg(input.escalate_model, "escalate_model") ?? DEFAULT_ESCALATE_MODEL);

  let rows: Record<string, unknown>[];
  if (ids.length) {
    //  자료 id 지정 — 부른 사람이 볼 수 있는 자료만(잠긴 자료를 관리자가 시험으로 열어 보지 못하게 자료 가시성 술어를 그대로 건다).
    const params: unknown[] = [ids];
    const vis = await sourceVisWhere(viewer, params);
    rows = await readableSources(await q(itemsPool, `SELECT ${INBOX_SEL} FROM source s WHERE s.id = ANY($1::int[]) AND s.lifecycle='active' AND ${vis} ORDER BY s.occurred_at NULLS LAST, s.id`, params));
    const got = new Set(rows.map((r) => Number(r.id)));
    const missing = ids.filter((id) => !got.has(id));
    if (missing.length) throw lively.error(404, `자료를 찾지 못했습니다(없거나 · 지워졌거나 · 볼 수 없는 자료): ${missing.join(",")}`);
  } else {
    const limit = Math.min(Math.max(1, Number(input.limit) || 3), 10);
    rows = (await listDistillerInbox(distiller, await listDistillers(), limit)).slice(0, TRIAL_MAX_SOURCES);
    //  인박스는 증류기의 실행 신원으로 걸러져 온다 — 부른 사람이 못 보는 자료는 뺀다(시험 결과에 자료 내용이 실리므로 그 사람의 가시성도 지나야 한다).
    if (rows.length) {
      const params: unknown[] = [rows.map((r) => Number(r.id))];
      const vis = await sourceVisWhere(viewer, params);
      const ok = new Set((await q(itemsPool, `SELECT s.id FROM source s WHERE s.id = ANY($1::int[]) AND ${vis}`, params)).map((r) => Number(r.id)));
      rows = rows.filter((r) => ok.has(Number(r.id)));
    }
    if (!rows.length) throw lively.error(409, `증류 업무 '${key}' 의 인박스가 비어 있습니다 — 지금 돌릴 미증류 자료가 없습니다(이미 증류된 자료로 보려면 source_ids 를 주세요)`);
  }
  return { distiller, rows, model, escalateModel, effort: effortRaw, excludeDerived: input.exclude_derived === true || (ids.length > 0 && input.exclude_derived !== false), from: ids.length ? "source_ids" : "inbox" };
}

async function liveDeps(viewer: Viewer | undefined, apiKey: string, workspaceId: string | null): Promise<LeanDeps> {
  const { listThreadKnowledge } = await import("../distiller.js");
  const fmt = await getWritingFormat().catch(() => null);
  return {
    llm: async (c: LlmCall): Promise<LlmReply> => {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), LLM_TIMEOUT_MS);
      try {
        const base = { model: c.model, system: c.system, maxTokens: c.maxTokens, workspaceId, ...(c.effort ? { effort: c.effort } : {}) };
        const r = await singleShot(apiKey, { ...base, prompt: c.prompt, outputSchema: c.schema }, ac.signal);
        //  구조화 출력을 그 모델 · 조직이 받지 않으면(400 — 예: 스키마 문법 · 고객 관리 키 조직) 스키마를 글로 실어 한 번만 다시 부른다.
        //   답의 모양은 schema.ts 의 검증이 다시 거르므로 구조화 출력 없이도 같은 길로 간다.
        if (schemaRejected(r.status, r.error)) {
          const again = await singleShot(apiKey, { ...base, prompt: withInlineSchema(c.prompt, c.schema) }, ac.signal);
          return { ok: again.ok, text: again.text, usage: again.usage, model: again.model, stopReason: again.stopReason, error: again.error, note: `구조화 출력이 거절돼(${String(r.error).slice(0, 160)}) 스키마를 글로 실어 다시 불렀다` };
        }
        return { ok: r.ok, text: r.text, usage: r.usage, model: r.model, stopReason: r.stopReason, error: r.error };
      } finally { clearTimeout(t); }
    },
    search: async (query) => (await hybridSearchKnowledge(query, { limit: 12, mode: "names" }, viewer)).map((r) => r.name),
    knowledge: async (name): Promise<KnowledgeDoc | null> => {
      const params: unknown[] = [name];
      const vis = await knowledgeVisWhere(viewer, params);
      const r = await one(itemsPool,
        `SELECT k.name, k.title, k.type, k.lifecycle, k.visibility, k.body_md,
                (SELECT string_agg(c.key, ',' ORDER BY c.key) FROM knowledge_category kc JOIN category c ON c.id=kc.category_id
                  WHERE kc.name=k.name AND kc.state='confirmed') AS category
           FROM knowledge k WHERE k.name=$1 AND k.is_folder IS NOT TRUE AND ${vis}`, params);
      return r ? { name: r.name, title: r.title ?? null, type: r.type ?? null, category: r.category ?? null, visibility: r.visibility ?? null, lifecycle: r.lifecycle ?? null, body: r.body_md ?? "" } : null;
    },
    categories: async () => (await listCategories(viewer, { light: true })).map((c) => ({ key: String(c.key), name: c.name == null ? null : String(c.name), definition: String((c as { should?: unknown }).should || (c as { description?: unknown }).description || "") })),
    threadKnowledge: async (rows) => {
      //  같은 스레드에 연결된 지식의 이름 · 제목이 1단계 프롬프트에 실린다 — 부른 사람이 못 보는 지식은 뺀다(listThreadKnowledge 는 가시성을 거르지 않는다).
      const all = await listThreadKnowledge(rows);
      if (!all.length) return [];
      const params: unknown[] = [[...new Set(all.map((k) => String(k.name)))]];
      const vis = await knowledgeVisWhere(viewer, params);
      const ok = new Set((await q(itemsPool, `SELECT k.name FROM knowledge k WHERE k.name = ANY($1::text[]) AND ${vis}`, params)).map((r) => String(r.name)));
      return all.filter((k) => ok.has(String(k.name))).map((k) => ({ name: String(k.name), title: k.title == null ? null : String(k.title), lifecycle: k.lifecycle == null ? null : String(k.lifecycle), ch: String(k.ch ?? ""), tid: String(k.tid ?? "") }));
    },
    derivedFrom: async (sourceIds) => (await q(itemsPool, `SELECT DISTINCT name FROM knowledge_source WHERE source_id = ANY($1::int[]) AND relation='derived_from'`, [sourceIds])).map((r) => String(r.name)),
    style: async (draft): Promise<StyleNote | null> => {
      if (!fmt || isExemptKnowledge(fmt, draft.name)) return null;
      const now = lintWriting({ title: draft.title, body_md: draft.body }, fmt, "knowledge");
      const had = new Set(draft.before ? lintWriting({ title: draft.before.title, body_md: draft.before.body }, fmt, "knowledge").map((f) => f.rule) : []);
      const fresh = now.filter((f) => !had.has(f.rule));
      return { rules: [...new Set(fresh.map((f) => String(f.rule)))], rejects: [...new Set(fresh.filter((f) => f.level === "reject").map((f) => String(f.rule)))] };
    },
    now: () => Date.now(),
  };
}

/** 뒤로 미룬다 — 요청의 테넌트 문맥을 그대로 들고 간다(매니지드 중앙 게이트웨이는 요청마다 테넌트가 다르다). 앱 AI 실행(ai-runs/live later)과 같은 결. */
async function later(fn: () => Promise<void>): Promise<void> {
  const t = currentTenant();
  setImmediate(() => {
    void Promise.resolve().then(() => (t ? withTenant(t, fn) : fn()))
      .catch((e) => lively.log.warn("[distill-trial] 뒤에서 돌던 시험 실패", { err: (e as Error)?.message ?? String(e) }));
  });
}

export function publicTrial(r: TrialRow, nowMs = Date.now()): Record<string, unknown> {
  const started = r.started_at ? new Date(r.started_at).getTime() : new Date(r.created_at).getTime();
  const stale = (r.status === "queued" || r.status === "running") && nowMs - started > TRIAL_STALE_MS;
  return {
    id: r.id, status: r.status, requester: r.requester, input: r.input, error: r.error,
    created_at: r.created_at, started_at: r.started_at, ended_at: r.ended_at,
    ...(stale ? { stale: true, note: "30분 넘게 끝나지 않았습니다 — 게이트웨이가 교대되면서 끊긴 실행으로 보입니다. 다시 시작하세요." } : {}),
    result: r.result,
  };
}

/** 시험을 접수한다 — 대상 · 자격을 확인해 행을 만들고 곧바로 돌려준다. 실행은 뒤에서 돈다. */
export async function startTrial(input: TrialStartInput, requester: string, viewer: Viewer | undefined): Promise<Record<string, unknown>> {
  if (input.by === "lively") return startLivelyTrial(input, requester, viewer);
  //  자격부터 본다 — 키가 없으면 무엇을 넣어도 못 돌린다(대상 확인보다 먼저 알려 준다).
  const apiKey = await workspaceApiKey();
  if (!apiKey) throw lively.error(409, "가벼운 증류 시험은 워크스페이스 API 키로 모델을 부릅니다 — 관리자가 키를 등록해야 합니다(org_credential_set kind=anthropic_api_key)", { code: "account_unavailable" });
  const plan = await planOf(input, viewer);
  await assertRoom(requester);
  const workspaceId = await workspaceAnthropicWorkspaceId();
  const row = await createTrial(requester, {
    key: plan.distiller.key || null, from: plan.from, source_ids: plan.rows.map((r) => Number(r.id)),
    model: plan.model, escalate_model: plan.escalateModel, effort: plan.effort, exclude_derived: plan.excludeDerived,
  });
  await later(async () => {
    //  «실행 중» 표시도 try 안이다 — 여기서 깨져도 행이 queued 로 남지 않고 failed 로 끝난다.
    try {
      await markTrialRunning(row.id);
      const { buildDistillPolicySummary } = await import("../../jobs/distill.js");
      const result = await runLeanTrial({
        distiller: plan.distiller, rows: plan.rows, policySummary: await buildDistillPolicySummary(),
        writingFormat: await getWritingFormat().catch(() => undefined), lockEnforced: await derivedEnforced(),
        model: plan.model, escalateModel: plan.escalateModel, effort: plan.effort, excludeDerived: plan.excludeDerived,
      }, await liveDeps(viewer, apiKey, workspaceId));
      await finishTrial(row.id, { result });
    } catch (e) {
      await finishTrial(row.id, { error: (e as Error)?.message ?? String(e) }).catch(() => undefined);
      throw e;
    }
  });
  return { ...publicTrial(row), sources: plan.rows.length, note: "뒤에서 돌고 있습니다 — org_distill_trial_get 으로 결과를 봅니다(자료 수에 따라 1~5분). 저장은 하지 않습니다." };
}

async function assertRoom(requester: string): Promise<void> {
  const active = await countActiveTrials(requester, TRIAL_STALE_MS);
  if (active >= TRIAL_MAX_ACTIVE) throw lively.error(409, `시험은 한 사람이 동시에 ${TRIAL_MAX_ACTIVE}건까지 돌립니다(지금 ${active}건이 돌고 있습니다) — 끝난 뒤 다시 시작하세요`, { code: "trial_busy" });
}

/** 라이블리 AI로 돌리는 시험(#6128). 크레딧은 빠지지 않는다. */
async function startLivelyTrial(input: TrialStartInput, requester: string, viewer: Viewer | undefined): Promise<Record<string, unknown>> {
  const [{ askUse }, { trialRows, tryBatch }] = await Promise.all([import("../../lively-ai/use.js"), import("../../lively-ai/trial.js")]);
  const plan = await planOf({ key: input.key, source_ids: input.source_ids, limit: input.limit, exclude_derived: input.exclude_derived }, viewer), use = await askUse();
  if (use.state !== "open") throw lively.error(409, `${use.message}`, { code: "account_unavailable" });
  await assertRoom(requester);
  const rows = await trialRows(plan.rows.map((r) => Number(r.id))), duty = plan.distiller.id ? plan.distiller : null;
  const row = await createTrial(requester, { by: "lively", key: duty?.key ?? null, from: plan.from, source_ids: rows.map((r) => r.id), exclude_derived: plan.excludeDerived });
  await later(async () => {
    try { await markTrialRunning(row.id); await finishTrial(row.id, { result: await tryBatch(`t${row.id}`, duty, rows, plan.excludeDerived) }); }
    catch (e) { await finishTrial(row.id, { error: (e as Error)?.message ?? String(e) }).catch(() => undefined); throw e; }
  });
  return { ...publicTrial(row), sources: rows.length, note: "뒤에서 돌고 있습니다 — org_distill_trial_get 으로 결과를 봅니다. 저장도 크레딧 차감도 하지 않습니다." };
}

export async function readTrial(id: number, requester: string): Promise<Record<string, unknown>> {
  const r = await getTrial(id, requester);
  if (!r) throw lively.error(404, `시험 실행 ${id} 없음`);
  return publicTrial(r);
}
