// 원본에서 지운 것을 자료함에 반영한다(#6921) — 이어 읽기를 쓰는 커넥터(파일 앱 · 구글 캘린더)가 함께 쓴다.
//  자료의 삭제는 보통의 삭제 창구(deleteSource)로 한다 — 전문이 감사 기록에 남아 되살릴 수 있고, 그 자료로 만든 지식은 남는다.
//  ⚠ 한 계정(external_instance) 안에서만 지운다. 계정을 바꿔 다시 연결해도 옛 계정의 자료는 건드리지 않는다.
import type pg from "pg";

export interface GoneRows {
  /** 저장된 자료의 (자료 번호, 원본 id) — 조건은 부르는 쪽이 SQL 로. */
  find(where: string, params: unknown[]): Promise<Array<{ id: number; external_id: string }>>;
  remove(id: number): Promise<void>;
}

export function sourceGoneRows(pool: pg.Pool, system: string, instance: string): GoneRows {
  return {
    async find(where, params) {
      const r = await pool.query(
        `SELECT id, external_id FROM source WHERE external_system=$1 AND external_instance=$2 AND external_id IS NOT NULL AND (${where})`,
        [system, instance, ...params]);
      return r.rows.map((x) => ({ id: Number(x.id), external_id: String(x.external_id) }));
    },
    async remove(id) {
      const { deleteSource } = await import("../../v6/source-store.js");
      try { await deleteSource(id, { actor: `connector:${system}`, source: "remote_deleted" }); }
      catch (e) { if (!/ 없음$/.test((e as Error).message)) throw e; }   // 그새 사람이 지웠다
    },
  };
}

/** 원본 id 로 — 이번 실행에서 «있다» 고 본 것(keep)은 뺀다. */
export async function removeByIds(rows: GoneRows, ids: Iterable<string>, keep: ReadonlySet<string>): Promise<number> {
  const gone = [...new Set(ids)].filter((id) => !keep.has(id));
  let n = 0;
  for (let i = 0; i < gone.length; i += 500) {
    for (const r of await rows.find("external_id = ANY($3::text[])", [gone.slice(i, i + 500)])) { await rows.remove(r.id); n++; }
  }
  return n;
}

/** 처음부터 다 읽은 실행 — 저장돼 있는데 이번 목록에 없는 것을 지운다. 목록을 끝까지 읽었을 때만 불러라. */
export async function removeMissing(rows: GoneRows, listed: ReadonlySet<string>, where = "true", params: unknown[] = []): Promise<number> {
  let n = 0;
  for (const r of await rows.find(where, params)) if (!listed.has(r.external_id)) { await rows.remove(r.id); n++; }
  return n;
}
