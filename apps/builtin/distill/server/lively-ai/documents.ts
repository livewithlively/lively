// 우리 서버가 돌려준 글을 지식으로 저장한다(#6128). 저장할 수 있는지 미리 묻는 물음(check)에도 여기서 답한다.
//  «저장할 수 있나» 는 저장과 같은 길을 끝까지 지난 뒤 확정하기 직전에 되돌려서 안다. 검사를 따로 두면 확인은 됐는데 저장이 안 되는 글이 생긴다.
import type { BatchSave } from "../../../../../src/capabilities/knowledge/batch-save.js";
import { citeFromBatch, itemsPool, knowledgeForAllWhoSee, orgTimezone, saveFromBatch } from "../core.js";
import { DISTILL_RULES } from "../distill/distill-tools.js";
import { KNOWLEDGE_TYPES } from "../distill/lean/schema.js";
import type { Can, DutyOut, Item, Problem } from "./contract.js";

/** 배치가 읽고 쓸 수 있는 범위. */
export interface Scope {
  /** 이 배치의 자료. */
  ids: readonly number[];
  /** 글쓴이로 남을 구성원. */
  member: string;
  /** 업무를 맡긴 사람. 없으면 빈 글자(모두에게 열린 것만). */
  viewer: string;
  duty: DutyOut;
  /** 시험에서 감출 지식 — 이 자료에서 이미 나온 것. */
  hide: ReadonlySet<string>;
  /** 이 배치에 보여 준 지식. 고치고 잇는 것은 여기 든 지식에만 된다. 보지 않은 글을 이름만 알고 고치지 못하게. */
  offered: Set<string>;
}

export interface Card { name: string; title: string | null; type: string | null; category: string | null; version: number; updated: string; body: string; can: Can; reviewing: boolean }

const BODY_MAX = 200_000;
/** 지식 이름의 꼴. 어긋나면 저장할 때 이름이 바뀌어 다른 글의 링크와 어긋난다. */
const NAME = /^[a-z0-9가-힣]+(?:-[a-z0-9가-힣]+)*$/;

/** 이 배치에 보여도 되는 지식을 읽는다. 없는 것과 볼 수 없는 것은 똑같이 빠진다. */
export async function cards(names: readonly string[], b: Pick<Scope, "ids" | "hide">): Promise<Map<string, Card>> {
  const ask = names.filter((n) => !b.hide.has(n));
  if (!ask.length) return new Map();
  //  distilled = 증류가 만든 글인가. 근거 자료와 함께 태어난 지식이다. 사람이 쓴 글에 나중에 근거가 이어진 것은 아니다.
  //   함께 태어났으면 이은 때가 만든 때와 같다(한 트랜잭션이다). 2026-10-17에 저장과 연결이 하나가 됐다(#4824). 그 전에는 저장하고 나서 따로 이었으므로, 배포된 날까지 넉넉히 잡아 그때의 글만 10분까지 본다.
  const { rows } = await itemsPool.query(
    `SELECT k.name, k.title, k.type, k.version, to_char(k.updated_at AT TIME ZONE $2, 'YYYY-MM-DD') AS updated, COALESCE(k.body_md, '') AS body,
            (SELECT c.key FROM knowledge_category kc JOIN category c ON c.id = kc.category_id WHERE kc.name = k.name AND kc.state <> 'rejected' LIMIT 1) AS category,
            (k.lifecycle IN ('active', 'pending') AND k.provenance <> 'observed' AND COALESCE(btrim(k.external_system), '') = '') AS ours,
            EXISTS (SELECT 1 FROM knowledge_revision r WHERE r.name = k.name AND r.status = 'pending' AND r.mode = 'staged') AS reviewing,
            EXISTS (SELECT 1 FROM knowledge_source ks WHERE ks.name = k.name AND ks.relation = 'derived_from' 
              AND (ks.created_at <= k.created_at OR (k.created_at < '2026-10-20' AND ks.created_at <= k.created_at + interval '10 minutes'))) AS distilled
       FROM knowledge k WHERE k.name = ANY($1::text[]) AND k.injection <> 'always' AND k.is_folder IS NOT TRUE`, [ask, await orgTimezone()]);
  const all = rows as Array<Omit<Card, "can"> & { ours: boolean; distilled: boolean }>, seen = await knowledgeForAllWhoSee(all.map((r) => r.name), b.ids);
  return new Map(all.filter((r) => seen.has(r.name)).map(({ ours, distilled, ...r }) => [r.name, { ...r, version: Number(r.version), can: !ours || r.reviewing ? "none" : distilled ? "edit" : "append" }]));
}

const count = (text: string, part: string): number => text.split(part).length - 1;
const problem = (code: Problem["code"], message: string): Problem => ({ code, message });

/** 저장하기 전에 알 수 있는 문제. */
async function early(it: Item, b: Scope): Promise<Problem[]> {
  if (it.op === "create") {
    const out: Problem[] = [];
    if (!NAME.test(it.name)) out.push(problem("bad_shape", `이름 '${it.name}'은 영문 소문자, 숫자, 한글, 하이픈으로만 짓는다`));
    //  이름은 워크스페이스에서 하나뿐이라 볼 수 없는 지식의 이름도 쓸 수 없다. 시험에서 감춘 지식은 없는 것으로 친다.
    else if (!b.hide.has(it.name) && (await itemsPool.query(`SELECT 1 FROM knowledge WHERE name = $1`, [it.name])).rows.length) out.push(problem("name_taken", `'${it.name}'은 이미 있는 이름이다`));
    if (!KNOWLEDGE_TYPES.includes(it.type)) out.push(problem("bad_type", `종류 '${it.type}'은 없다`));
    const category = it.category ?? b.duty.target_category;
    if (!category || !(await itemsPool.query(`SELECT 1 FROM category WHERE key = $1 AND state = 'active'`, [category])).rows.length) out.push(problem("bad_category", category ? `카테고리 '${category}'는 없거나 쓰지 않는다` : "카테고리가 비었다"));
    if (it.body.length > BODY_MAX) out.push(problem("too_long", `본문이 ${BODY_MAX}자를 넘는다`));
    return out;
  }
  const c = b.offered.has(it.name) ? (await cards([it.name], b)).get(it.name) : undefined;
  if (!c) return [problem("not_found", `'${it.name}'은 없거나 이 배치에 보여 준 지식이 아니다`)];
  if (it.op === "cite") return [];
  if (c.reviewing) return [problem("under_review", `'${it.name}'은 사람의 검토를 기다리는 고침이 있다`)];
  if (c.can === "none" || (it.op === "edit" && c.can !== "edit")) return [problem("cannot_edit", c.can === "append" ? `'${it.name}'은 사람이 쓴 글이라 덧붙이기만 된다` : `'${it.name}'은 고칠 수 없는 글이다`)];
  if (it.op === "append") return c.body.length + it.body.length + 2 > BODY_MAX ? [problem("too_long", `덧붙이면 본문이 ${BODY_MAX}자를 넘는다`)] : [];
  let text = c.body;
  for (const e of it.edits) {
    const n = count(text, e.old), head = e.old.slice(0, 60);
    if (n !== 1) return [n ? problem("old_many", `고칠 글이 본문에 ${n}번 나온다: ${head}`) : problem("old_not_found", `고칠 글이 본문에 없다: ${head}`)];
    text = text.replace(e.old, () => e.new);
  }
  return text.length > BODY_MAX ? [problem("too_long", `고치면 본문이 ${BODY_MAX}자를 넘는다`)] : [];
}

/** 저장하는 길이 던진 것을 문제의 이름으로 옮긴다. */
function late(e: unknown): Problem {
  const { status, message = String(e), body } = e as { status?: number; message?: string; body?: { code?: string; style?: { findings?: Array<{ message: string }> } } };
  if (status === 422) return problem("style", body?.style?.findings?.map((f) => f.message).join(" / ").slice(0, 800) || message.slice(0, 800));
  return problem(body?.code === "secret_in_content" || /평문 시크릿|비밀값이 그대로/.test(message) ? "secret" : "cannot_edit", message.slice(0, 400));
}

/** 저장하는 길이 이 글을 받지 않은 것인가. 나머지는 데이터베이스나 연결의 오류다 — 글의 문제로 보면 멀쩡한 글을 버리게 된다. */
export const refused = (e: unknown): boolean => { const s = (e as { status?: unknown } | null)?.status; return typeof s === "number" && ((s >= 400 && s < 500) || s === 503); };

/** 데이터베이스가 이 글의 값을 받지 않은 것인가(값 · 제약 · 크기 · 방아쇠의 거절). 몇 번을 다시 해도 같다. 연결이 끊기거나 시간이 넘은 것은 아니다. */
export const rejected = (e: unknown): boolean => { const c = (e as { code?: unknown } | null)?.code; return typeof c === "string" && /^(22|23|54)...$|^P0001$/.test(c); };

/** 이 배치는 더는 내 것이 아니다 — 취소됐거나 다른 게이트웨이가 이어받았다. */
export class Lost extends Error {}
/** 저장하려던 글에 문제가 있어 저장하지 않았다. */
export class NotSaved extends Error { constructor(readonly problems: Problem[]) { super(problems.map((p) => p.message).join(" / ")); } }

type Mark = BatchSave["inTx"];
async function write(it: Item, b: Scope, mark: Mark): Promise<void> {
  const who = { member: b.member, viewer: b.viewer };
  if (it.op === "cite") return citeFromBatch(it.name, it.sources, who, { inTx: mark });
  const both = { name: it.name, derived_from: it.sources, ...(it.title ? { title: it.title } : {}), ...(it.why ? { change_note: it.why } : {}) };
  await saveFromBatch(
    it.op === "create" ? { ...both, type: it.type, category: it.category ?? b.duty.target_category, body_md: it.body, ...(it.lifecycle === "pending" ? { lifecycle: "pending" } : {}) }
      : it.op === "append" ? { ...both, mode: "append", body_md: it.body } : { ...both, mode: "edit", edits: it.edits },
    who, { rules: DISTILL_RULES.save!, inTx: mark });
}

/**
 * 글 하나를 저장한다. mark 는 글과 함께 확정되는 «저장했다» 는 표시다. 저장할 수 없는 글이면 NotSaved.
 *  다른 저장과 겹쳐 밀려난 것(409, 503)은 한 번 더 해 본다. 그래도 안 되면 저장하지 않은 것이다.
 */
export async function save(it: Item, b: Scope, mark: Mark): Promise<void> {
  for (let again = false; ; again = true) {
    const problems = await early(it, b);
    if (problems.length) throw new NotSaved(problems);
    try { await write(it, b, mark); b.offered.add(it.name); return; }
    catch (e) {
      if (!refused(e)) throw e;
      const { status } = e as { status: number };
      if (again || (status !== 409 && status !== 503)) throw new NotSaved([late(e)]);
    }
  }
}

const UNDO = new Error("확인만 했다");
/** 저장하면 생길 문제. 없으면 빈 목록. 아무것도 남기지 않는다. */
export async function problemsOf(it: Item | null, b: Scope): Promise<Problem[]> {
  if (!it) return [problem("bad_shape", "글의 모양이 규약과 다르거나 근거 자료가 이 배치의 것이 아니다")];
  const found = await early(it, b);
  if (found.length) return found;
  //  시험에서 감춘 지식과 이름이 같으면 저장하는 길은 «있는 글» 로 본다 — 다른 이름으로 확인한다.
  const probe = it.op === "create" && b.hide.has(it.name) ? { ...it, name: `${it.name.slice(0, 50)}-확인` } : it;
  try { await write(probe, b, async () => { throw UNDO; }); return []; }
  catch (e) { if (e === UNDO) return []; if (!refused(e)) throw e; return [late(e)]; }
}
