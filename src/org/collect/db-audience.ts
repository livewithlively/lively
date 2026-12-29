// 데이터베이스에서 모은 자료를 볼 사람(#6921) — 그 DB 소스를 조회할 수 있는 활성 구성원과 같게 맞춘다.
//  판정은 db_query 와 같은 함수(dbSourceAllowed)다. 수집할 때마다, 그리고 조회 대상을 바꿀 때 바로 맞춘다.
import { effectiveScopes, grantsField } from "../../auth/permissions.js";
import type { LivelyUser } from "../../context.js";
import { applyVisibility } from "../../v6/source-vis-policy.js";
import { derivedEnforced, reconcileDerivedVisibility, withDerivedTx } from "../../v6/derived-visibility.js";
import { axisOn } from "../../v6/visibility-axes.js";
import { listMembers, workspacePersonIds } from "../store/members.js";
import { dbSourceAllowed } from "../store/db-source-grants.js";
import { managedMode } from "../tenancy/state.js";

const SYSTEM = "database";

/** 이 소스를 조회할 수 있는 활성 구성원과, 조회할 수 없는 사람이 있는가. */
export async function dbSourceReaders(source: string): Promise<{ readers: string[]; othersExist: boolean }> {
  const people = await workspacePersonIds({ managed: managedMode() });
  const readers: string[] = [];
  let othersExist = false;
  for (const m of await listMembers()) {
    if (m.state !== "active") continue;
    const user: LivelyUser = { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m), ...grantsField(m), projects: ["*"] };
    if (await dbSourceAllowed(user, source)) readers.push(m.id);
    else if (people.has(m.id)) othersExist = true;
  }
  return { readers: readers.sort(), othersExist };
}

/** 이미 모은 자료의 공개 대상을 맞춘다. 달라진 자료만 고치고, 그 자료에서 나온 지식도 같은 트랜잭션에서 좁힌다. */
export async function applyDbSourceAudience(source: string, readers: readonly string[]): Promise<number> {
  const enforced = await derivedEnforced();
  return withDerivedTx(async (client) => {
    const r = await client.query<{ id: number; visibility: string; subjects: string[] }>(
      `SELECT s.id, s.visibility, ARRAY(SELECT m.subject_kind || ':' || m.member_id FROM source_member m WHERE m.source_id = s.id) AS subjects
         FROM source s WHERE s.external_system=$1 AND s.external_instance=$2 ORDER BY s.id FOR UPDATE OF s`, [SYSTEM, source]);
    const want = JSON.stringify(readers.map((id) => `member:${id}`).sort());
    const stale = r.rows.filter((x) => x.visibility !== "members" || JSON.stringify([...x.subjects].sort()) !== want).map((x) => Number(x.id));
    for (const id of stale) await applyVisibility(client, id, readers.map((member_id) => ({ subject_kind: "member" as const, member_id })));
    if (stale.length) await reconcileDerivedVisibility(client, { sourceIds: stale }, { actor: `connector:${SYSTEM}`, source: "db-source-access" }, "db_source_access", enforced);
    return stale.length;
  });
}

/**
 * 수집 전에 부른다 — 볼 사람을 돌려주고, 이미 모은 자료를 먼저 맞춘다.
 *  볼 사람이 없거나, 조회할 수 없는 사람이 있는데 자료 · 지식의 공개 제한이 꺼져 있으면 모으지 않는다(전원에게 보이게 된다).
 */
export async function alignDbSourceAudience(source: string): Promise<string[]> {
  const { readers, othersExist } = await dbSourceReaders(source);
  await applyDbSourceAudience(source, readers);
  if (!readers.length) throw new Error("이 데이터베이스를 조회할 수 있는 사람이 없습니다. 조회할 수 있는 사람이나 팀을 먼저 정해 주세요");
  if (othersExist && !((await axisOn("source", { fresh: true })) && (await axisOn("knowledge", { fresh: true })))) {
    throw new Error("자료나 지식의 공개 제한이 꺼져 있어 모으지 않았습니다. 지금 모으면 이 데이터베이스를 조회할 수 없는 사람에게도 보입니다. 공개 제한을 켜거나 모두가 조회할 수 있게 바꿔 주세요");
  }
  return readers;
}
