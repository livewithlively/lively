//  가벼운 증류의 두 단계가 내는 답의 모양(#6126) — 구조화 출력에 싣는 JSON Schema 와, 받은 답을 다시 거르는 순수 검증.
//
//  구조화 출력이 모양은 보장하지만 뜻은 보장하지 않는다 — 대상 id 가 빠지거나 두 단위에 겹치는 것은 스키마로 못 막는다.
//   그리고 모델 · 제공자가 바뀌어 구조화 출력이 없는 길로 가도 같은 검증이 답을 거른다(그래서 파싱을 스키마에 기대지 않는다).
//  ⚠ 스키마 제약: 객체마다 additionalProperties:false + required 전부 · 문자열 길이 · 배열 길이 제약은 쓸 수 없다(Anthropic 구조화 출력).

export type Verdict = "skip" | "write" | "need_view";
export type ItemAction = "create" | "append" | "edit" | "link_only" | "skip";
export const VERDICTS: readonly Verdict[] = ["skip", "write", "need_view"];
export const ITEM_ACTIONS: readonly ItemAction[] = ["create", "append", "edit", "link_only", "skip"];
export const KNOWLEDGE_TYPES: readonly string[] = ["decision", "concept", "how-to", "reference", "research", "entity"];

export interface Stage1Unit {
  source_ids: number[]; verdict: Verdict;
  /** 이 판정에 확신이 있나 — skip 인데 false 면 큰 모델이 그 단위만 다시 본다. */
  confident: boolean;
  update_target: string; queries: string[]; reason: string;
}
export interface Stage2Item {
  action: ItemAction; target_name: string; name: string; title: string; type: string; category: string;
  lifecycle: "active" | "pending"; body_md: string; edits: Array<{ old: string; new: string }>; derived_from: number[]; reason: string;
}

const str = { type: "string" } as const;
export const STAGE1_SCHEMA: Record<string, unknown> = {
  type: "object", additionalProperties: false, required: ["units"],
  properties: {
    units: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["source_ids", "verdict", "confident", "update_target", "queries", "reason"],
        properties: {
          source_ids: { type: "array", items: { type: "integer" } },
          verdict: { type: "string", enum: [...VERDICTS] },
          confident: { type: "boolean", description: "이 판정에 확신이 있으면 true. 버릴지 남길지 망설였으면 false" },
          update_target: { type: "string", description: "갱신 대상 지식 name. 없으면 빈 문자열" },
          queries: { type: "array", items: str },
          reason: str,
        },
      },
    },
  },
};

export const STAGE2_SCHEMA: Record<string, unknown> = {
  type: "object", additionalProperties: false, required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["action", "target_name", "name", "title", "type", "category", "lifecycle", "body_md", "edits", "derived_from", "reason"],
        properties: {
          action: { type: "string", enum: [...ITEM_ACTIONS] },
          target_name: { type: "string", description: "append · edit · link_only 의 대상 지식 name. create · skip 이면 빈 문자열" },
          name: { type: "string", description: "create 일 때 새 지식 name(영문 소문자 · 숫자 · 하이픈). 아니면 빈 문자열" },
          title: { type: "string", description: "create 일 때 제목. 아니면 빈 문자열" },
          type: { type: "string", description: `create 일 때 ${KNOWLEDGE_TYPES.join(" · ")} 중 하나. 아니면 빈 문자열` },
          category: { type: "string", description: "카테고리 key. 맞는 것이 없거나 갱신이면 빈 문자열" },
          lifecycle: { type: "string", enum: ["active", "pending"] },
          body_md: { type: "string", description: "create 면 본문 전문, append 면 덧붙일 절. 그 밖엔 빈 문자열" },
          edits: { type: "array", items: { type: "object", additionalProperties: false, required: ["old", "new"], properties: { old: str, new: str } } },
          derived_from: { type: "array", items: { type: "integer" } },
          reason: str,
        },
      },
    },
  },
};

/** (순수) 모델이 낸 글에서 JSON 객체 하나를 꺼낸다 — 구조화 출력이면 글 전체가 JSON 이고, 아니면 코드 울타리 · 앞뒤 말을 걷는다. 못 꺼내면 null. */
export function extractJson(text: string): unknown {
  const t = String(text ?? "").trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { /* 아래로 */ }
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) { try { return JSON.parse(fenced[1].trim()); } catch { /* 아래로 */ } }
  const i = t.indexOf("{"), j = t.lastIndexOf("}");
  if (i >= 0 && j > i) { try { return JSON.parse(t.slice(i, j + 1)); } catch { /* 못 꺼냄 */ } }
  return null;
}

const asStr = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const asIds = (v: unknown): number[] => (Array.isArray(v) ? [...new Set(v.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))] : []);

export interface Stage1Parse { units: Stage1Unit[]; problems: string[] }

/**
 * (순수) 1단계 답 → 단위 목록 + 문제.
 *
 *  «모든 대상 id 는 정확히 한 단위에» 를 여기서 본다: 대상에 없는 id 는 빼고(문제로 적는다), 두 단위에 겹친 id 는 앞 단위에만 남기고,
 *   어느 단위에도 없는 id 는 문제로 적는다 — 빠진 자료를 조용히 «버림» 으로 세면 아무도 안 본 자료가 판정된 것처럼 보인다.
 *  write 인데 검색어가 없는 단위는 그대로 둔다(검색 후보가 비어도 스레드 지식 · 지목한 갱신 대상으로 2단계는 돈다).
 */
export function parseStage1(raw: unknown, targetIds: readonly number[]): Stage1Parse {
  const problems: string[] = [];
  const arr = (raw && typeof raw === "object" ? (raw as { units?: unknown }).units : null);
  if (!Array.isArray(arr)) return { units: [], problems: ["답에 units 배열이 없다"] };
  const targets = new Set(targetIds);
  const seen = new Set<number>();
  const units: Stage1Unit[] = [];
  arr.forEach((u, idx) => {
    const o = (u && typeof u === "object" ? u : {}) as Record<string, unknown>;
    const verdict = asStr(o.verdict) as Verdict;
    if (!VERDICTS.includes(verdict)) { problems.push(`단위 ${idx}: verdict '${asStr(o.verdict)}' 는 없는 값이라 뺐다`); return; }
    const ids: number[] = [];
    for (const id of asIds(o.source_ids)) {
      if (!targets.has(id)) { problems.push(`단위 ${idx}: 대상에 없는 자료 id ${id} 를 뺐다`); continue; }
      if (seen.has(id)) { problems.push(`단위 ${idx}: 자료 id ${id} 가 앞 단위와 겹쳐 뺐다`); continue; }
      seen.add(id); ids.push(id);
    }
    if (!ids.length) { problems.push(`단위 ${idx}: 남은 자료 id 가 없어 뺐다`); return; }
    const queries = Array.isArray(o.queries) ? [...new Set(o.queries.map(asStr).filter(Boolean))].slice(0, 4) : [];
    units.push({ source_ids: ids, verdict, confident: o.confident !== false, update_target: asStr(o.update_target), queries, reason: asStr(o.reason) });
  });
  const missing = targetIds.filter((id) => !seen.has(id));
  if (missing.length) problems.push(`어느 단위에도 들어가지 않은 자료 id: ${missing.join(",")}`);
  return { units, problems };
}

export interface Stage2Parse { items: Stage2Item[]; problems: string[] }

/** (순수) 2단계 답 → 건 목록 + 문제. 모양만 고른다(없는 action 은 뺀다) — 대상이 후보에 있나 · 고칠 문장이 본문에 있나는 verify.ts 가 본다. */
export function parseStage2(raw: unknown): Stage2Parse {
  const problems: string[] = [];
  const arr = (raw && typeof raw === "object" ? (raw as { items?: unknown }).items : null);
  if (!Array.isArray(arr)) return { items: [], problems: ["답에 items 배열이 없다"] };
  const items: Stage2Item[] = [];
  arr.forEach((it, idx) => {
    const o = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
    const action = asStr(o.action) as ItemAction;
    if (!ITEM_ACTIONS.includes(action)) { problems.push(`건 ${idx}: action '${asStr(o.action)}' 는 없는 값이라 뺐다`); return; }
    const edits = Array.isArray(o.edits)
      ? o.edits.map((e) => ({ old: typeof (e as { old?: unknown })?.old === "string" ? (e as { old: string }).old : "", new: typeof (e as { new?: unknown })?.new === "string" ? (e as { new: string }).new : "" })).filter((e) => e.old)
      : [];
    items.push({
      action, target_name: asStr(o.target_name), name: asStr(o.name), title: asStr(o.title), type: asStr(o.type), category: asStr(o.category),
      lifecycle: asStr(o.lifecycle) === "pending" ? "pending" : "active",
      body_md: typeof o.body_md === "string" ? o.body_md : "", edits, derived_from: asIds(o.derived_from), reason: asStr(o.reason),
    });
  });
  return { items, problems };
}

/** (순수) 구조화 출력 자체가 거절됐나 — 400 이고 오류가 output_config · format · schema 를 말할 때만(자격 · 한도 · 과부하 오류는 다시 부르지 않는다). */
export function schemaRejected(status: number, error: string | null): boolean {
  return status === 400 && /output_config|output_format|json_schema|schema|structured output/i.test(String(error ?? ""));
}

/** (순수) 구조화 출력 없이 부를 때의 프롬프트 — 스키마를 글로 싣는다. */
export function withInlineSchema(prompt: string, schema: Record<string, unknown>): string {
  return `${prompt}\n\n[출력 형식]\n아래 JSON Schema 에 맞는 JSON 객체 하나만 출력한다. 앞뒤에 다른 글 · 코드 울타리를 붙이지 않는다.\n${JSON.stringify(schema)}`;
}
