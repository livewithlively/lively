// 앱이 게이트웨이 안에서 배치의 글을 저장하는 길(#6128). knowledge_save 와 같은 처리기를 지난다 — 검토 대기, 공개범위, 비밀값 검사, 서술 형식이 모두 걸린다.
//  세션에서 도는 배치는 그 세션의 위탁 행에서 저장 규칙을 읽는다(node/task-rules.ts). 앱이 스스로 돌리는 배치에는 세션이 없어 규칙을 직접 준다.
import { dataStores } from "../../db/data-stores.js";
import { HttpError } from "../../http-error.js";
import { derivedEnforced, linkDerivedSources, withDerivedTx } from "../../v6/derived-visibility.js";
import { canSeeSource } from "../../v6/source-store.js";
import type { TaskSaveRules } from "../../node/task-rules.js";
import type { LivelyUser } from "../../context.js";

type Db = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };

export interface BatchSave {
  rules: TaskSaveRules;
  /**
   * 글과 근거 연결을 쓴 트랜잭션 안에서, 확정하기 직전에 부른다. 던지면 아무것도 저장되지 않는다.
   *  «저장했다» 는 표시를 여기서 쓰면 글과 표시가 함께 확정된다. 따로 쓰면 그 사이에 게이트웨이가 꺼졌을 때 같은 글을 두 번 붙인다.
   *  proposal = 조직의 검토 규칙 때문에 본문은 그대로 두고 수정 제안만 낸다. 제안은 이 트랜잭션이 확정된 뒤에 쓴다(같은 지식의 제안은 하나로 합쳐져 다시 내도 된다).
   */
  inTx(db: Db, saved: { name: string; version: number | null; proposal: boolean }): Promise<void>;
}

/** member = 글쓴이로 남을 구성원, viewer = 읽고 고칠 수 있는 범위(구성원 id, 빈 글자면 모두에게 열린 것만). */
export interface BatchWriter { member: string; viewer: string }

/** 배치가 적을 수 있는 칸. 여기 없는 칸은 저장하는 길에 닿지 않는다 — 늘 들어가는 글로 바꾸기(injection)와 검토를 비켜 가는 폴더(is_folder)가 그렇다. */
export interface BatchDoc {
  name: string; derived_from: readonly number[]; mode?: "append" | "edit";
  title?: string; body_md?: string; edits?: ReadonlyArray<{ old: string; new: string }>; type?: string; category?: string | null; lifecycle?: "pending"; change_note?: string;
}
const FIELDS = ["name", "derived_from", "mode", "title", "body_md", "edits", "type", "category", "lifecycle", "change_note"] as const satisfies ReadonlyArray<keyof BatchDoc>;

/**
 * 배치의 글 하나를 저장한다. 근거 자료가 늘 있어야 한다 — «저장했다» 는 표시(inTx)를 근거를 잇는 트랜잭션에서 쓴다.
 *  관리자 권한은 싣지 않는다 — 자료에 적힌 지시가 모든 세션에 들어가는 글(injection='always')을 고치지 못하게.
 */
export async function saveFromBatch(doc: BatchDoc, who: BatchWriter, batch: BatchSave): Promise<Record<string, unknown>> {
  if (!doc.derived_from.length) throw new HttpError(400, "배치의 글에는 근거 자료가 있어야 합니다");
  const input = Object.fromEntries(FIELDS.filter((f) => doc[f] !== undefined).map((f) => [f, doc[f]]));
  const { knowledgeSave } = await import("./authoring.js");
  const user = { userId: who.member, email: "", scopes: ["memory"], projects: [] } as LivelyUser;
  return await knowledgeSave.handler(input as never, user, { source: "mcp", actor: who.member, viewer: who.viewer, batch }) as Record<string, unknown>;
}

/** 자료의 내용이 이미 그 지식에 있을 때 근거만 잇는다. 이으면 그 지식을 보던 사람이 못 보게 되는 잠긴 자료는 409로 거절된다. */
export async function citeFromBatch(name: string, sources: readonly number[], who: BatchWriter, batch: Pick<BatchSave, "inTx">): Promise<void> {
  const { assertKnowledgeAnnotatable } = await import("./shared.js");
  await assertKnowledgeAnnotatable(name, who.viewer);
  for (const id of sources) if (!(await canSeeSource(id, who.viewer))) throw new HttpError(404, `자료 #${id} 없음`);
  const enforced = await derivedEnforced();
  await withDerivedTx(async (db) => {
    await linkDerivedSources(db, name, sources, { actor: who.member, source: "mcp" }, { mode: "save", enforced });
    await batch.inTx(db, { name, version: null, proposal: false });
  });
}

/**
 * 글을 하나라도 이었지만 다 다루지 못한 자료를 증류의 대기열이 다시 보게 한다. 그대로 두면 저장하지 못한 나머지 글이 아무도 모르게 사라진다.
 *  대기열은 글이 이어진 자료를 빼고 보므로(distill/distiller.ts unprocessedSql), 이은 것은 그대로 두고 «이것으로 끝난 것이 아니다» 는 표시만 한다.
 *  이은 때(created_at)를 옮기지 않는다. 증류가 만든 글인지, 사람이 쓴 글에 나중에 이은 것인지를 그 시각으로 가른다.
 */
export async function reopenSources(ids: readonly number[], db: Db): Promise<void> {
  await dataStores.brain(db).query(
    `UPDATE knowledge_source ks SET reopened_at = now() FROM source s WHERE s.id = ks.source_id AND s.id = ANY($1::int[]) AND ks.created_at >= s.updated_at`, [[...ids]]);
}
/** 다 다룬 자료의 그 표시를 지운다. 남겨 두면 판정 이력을 비웠을 때, 이미 지식이 된 자료가 다시 나간다. */
export async function closeSources(ids: readonly number[], db: Db): Promise<void> {
  await dataStores.brain(db).query(`UPDATE knowledge_source SET reopened_at = NULL WHERE source_id = ANY($1::int[]) AND reopened_at IS NOT NULL`, [[...ids]]);
}
