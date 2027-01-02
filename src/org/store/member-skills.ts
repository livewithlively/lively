// member_skill · member_skill_device 의 읽고 쓰기(#7117). 누구의 것인지는 부르는 쪽이 로그인한 사람으로 정한다.
import { dataStores } from "../../db/data-stores.js";
import { itemsPool, withTx } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import { skillDescription, skillHash, type SkillFile } from "../skill-bundle.js";

export interface MemberSkill {
  member_id: string; id: string; description: string; content_hash: string; memo: string; enabled: boolean;
  off_machines: string[]; resolve: Record<string, "account" | "computer">; origin_machine: string | null; origin_host: string | null;
  shared_at: string | null; shared_note: string; source_member: string | null; source_hash: string | null;
  created_at: string; updated_at: string; deleted_at: string | null; paths: string[];
}
export type DeviceItem = { s: "ok" | "diff" | "blocked"; why?: string; hash?: string };
export interface SkillDevice { machine_id: string; host: string | null; at: string; items: Record<string, DeviceItem> }

const COLS = `member_id, id, description, content_hash, memo, enabled, off_machines, resolve, origin_machine, origin_host, shared_at, shared_note,
  source_member, source_hash, created_at, updated_at, deleted_at, COALESCE((SELECT jsonb_agg(f->>'path') FROM jsonb_array_elements(files) f), '[]'::jsonb) AS paths`;
const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
const map = (r: Record<string, unknown>): MemberSkill => ({ ...(r as unknown as MemberSkill), shared_at: iso(r.shared_at), created_at: iso(r.created_at)!, updated_at: iso(r.updated_at)!, deleted_at: iso(r.deleted_at) });
export const MEMBER_SKILL_MAX = 200;

/** 지운 것까지 모두. 컴퓨터가 무엇을 지워야 하는지 알아야 한다. */
export const listMemberSkills = async (member: string): Promise<MemberSkill[]> =>
  (await itemsPool.query(`SELECT ${COLS} FROM member_skill WHERE member_id = $1 ORDER BY created_at DESC, id`, [member])).rows.map(map);
export const listSharedSkills = async (): Promise<MemberSkill[]> =>
  (await itemsPool.query(`SELECT ${COLS} FROM member_skill WHERE shared_at IS NOT NULL AND deleted_at IS NULL ORDER BY shared_at DESC, id LIMIT 500`)).rows.map(map);
export async function getMemberSkill(member: string, id: string): Promise<(MemberSkill & { files: SkillFile[] }) | null> {
  const r = (await itemsPool.query(`SELECT ${COLS}, files FROM member_skill WHERE member_id = $1 AND id = $2`, [member, id])).rows[0];
  return r ? { ...map(r), files: r.files as SkillFile[] } : null;
}

export interface SaveSkill { files: SkillFile[]; /** 이 내용을 고쳐 만들었다. 그사이 바뀌었으면 저장하지 않는다. 새로 만들 때는 null. */ base: string | null; machine?: string | null; host?: string | null; source?: { member: string; note?: string }; /** 실행 권한을 모르는 컴퓨터(윈도우)에서 올렸다. 있던 파일의 권한을 이어 쓴다. */ noMode?: boolean }
/** 내용을 저장한다. 지운 스킬을 다시 받은 것이면 새로 받은 것으로 되살린다. */
export async function saveMemberSkill(member: string, id: string, v: SaveSkill): Promise<string> {
  const hash = skillHash(v.files);
  return withTx(async (tx) => {
    //  두 컴퓨터가 같은 스킬을 동시에 처음 올려도 한쪽만 들어가게 사람마다 줄을 세운다.
    await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('member_skill:' || $1, 0))`, [member]);
    const cur = (await tx.query(`SELECT content_hash, deleted_at FROM member_skill WHERE member_id = $1 AND id = $2`, [member, id])).rows[0] as { content_hash: string; deleted_at: unknown } | undefined;
    const live = !!cur && !cur.deleted_at;
    if (live && cur.content_hash === hash) {
      if (v.source) await dataStores.agents(tx).query(`UPDATE member_skill SET source_member = $3, source_hash = $4 WHERE member_id = $1 AND id = $2`, [member, id, v.source.member, hash]);
      return hash;
    }
    if (live && cur.content_hash !== v.base) throw new HttpError(409, "그사이 다른 컴퓨터에서 바뀐 스킬입니다.", { body: { code: "skill_changed" } });
    //  고쳐 올리는 사이에 사람이 지웠다. 새로 받은 것(base 없음)만 되살린다.
    if (cur?.deleted_at && v.base !== null) throw new HttpError(409, "그사이 지운 스킬입니다.", { body: { code: "skill_changed" } });
    if (live && v.noMode) {
      const x = new Set((await tx.query(`SELECT f->>'path' AS p FROM member_skill, jsonb_array_elements(files) f WHERE member_id = $1 AND id = $2 AND (f->>'x')::boolean`, [member, id])).rows.map((r) => r.p as string));
      v = { ...v, files: v.files.map((f) => (x.has(f.path) ? { ...f, x: true as const } : f)) };
    }
    if (!live) {
      const n = (await tx.query(`SELECT count(*)::int AS n FROM member_skill WHERE member_id = $1 AND deleted_at IS NULL`, [member])).rows[0].n as number;
      if (n >= MEMBER_SKILL_MAX) throw new HttpError(409, `받은 스킬은 ${MEMBER_SKILL_MAX}개까지 저장할 수 있습니다.`, { body: { code: "skill_count" } });
      if (cur) await dataStores.agents(tx).query(`DELETE FROM member_skill WHERE member_id = $1 AND id = $2`, [member, id]);
      //  메모는 무엇을 하는 스킬인지로 시작한다(공유한 사람의 설명이 있으면 그것). 그 뒤로는 본인만 고친다.
      const about = skillDescription(v.files);
      await dataStores.agents(tx).query(`INSERT INTO member_skill(member_id, id, description, files, content_hash, origin_machine, origin_host, source_member, source_hash, memo)
        VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10)`,
        [member, id, about, JSON.stringify(v.files), hash, v.machine ?? null, v.host ?? null, v.source?.member ?? null, v.source ? hash : null, (v.source?.note || about).slice(0, 2000)]);
    } else {
      await dataStores.agents(tx).query(`UPDATE member_skill SET description = $3, files = $4::jsonb, content_hash = $5, resolve = '{}'::jsonb, updated_at = now(),
        source_member = COALESCE($6, source_member), source_hash = CASE WHEN $6::text IS NULL THEN source_hash ELSE $5 END
        WHERE member_id = $1 AND id = $2`, [member, id, skillDescription(v.files), JSON.stringify(v.files), hash, v.source?.member ?? null]);
    }
    return hash;
  });
}

/** 지우면 내용도 비운다. 이름과 지문만 남아 다른 컴퓨터가 지울 것을 안다. */
export const deleteMemberSkill = async (member: string, id: string): Promise<boolean> =>
  ((await dataStores.agents(itemsPool).query(`UPDATE member_skill SET deleted_at = now(), updated_at = now(), files = '[]'::jsonb, memo = '', shared_at = NULL, shared_note = ''
    WHERE member_id = $1 AND id = $2 AND deleted_at IS NULL`, [member, id])).rowCount ?? 0) > 0;
export const setSkillMemo = async (member: string, id: string, memo: string): Promise<boolean> =>
  ((await dataStores.agents(itemsPool).query(`UPDATE member_skill SET memo = $3 WHERE member_id = $1 AND id = $2 AND deleted_at IS NULL`, [member, id, memo])).rowCount ?? 0) > 0;
export const setSkillEnabled = async (member: string, id: string, on: boolean): Promise<boolean> =>
  ((await dataStores.agents(itemsPool).query(`UPDATE member_skill SET enabled = $3 WHERE member_id = $1 AND id = $2 AND deleted_at IS NULL`, [member, id, on])).rowCount ?? 0) > 0;
/** note 가 null 이면 공유를 멈춘다. */
export const setSkillShared = async (member: string, id: string, note: string | null): Promise<boolean> =>
  ((await dataStores.agents(itemsPool).query(`UPDATE member_skill SET shared_at = CASE WHEN $3::text IS NULL THEN NULL ELSE COALESCE(shared_at, now()) END, shared_note = COALESCE($3, '')
    WHERE member_id = $1 AND id = $2 AND deleted_at IS NULL`, [member, id, note])).rowCount ?? 0) > 0;
/** 컴퓨터 하나에서 쓰지 않게 하거나 다시 쓰게 한다. 동시에 눌러도 다른 컴퓨터의 값을 지우지 않게 한 문장으로 한다. */
export const setSkillMachineOff = async (member: string, id: string, machine: string, off: boolean): Promise<boolean> =>
  ((await dataStores.agents(itemsPool).query(`UPDATE member_skill SET off_machines = (off_machines - $3::text) || CASE WHEN $4 THEN to_jsonb(ARRAY[$3::text]) ELSE '[]'::jsonb END
    WHERE member_id = $1 AND id = $2 AND deleted_at IS NULL`, [member, id, machine, off])).rowCount ?? 0) > 0;
/** use 가 null 이면 고른 것을 지운다. */
export const setSkillResolve = async (member: string, id: string, machine: string, use: "account" | "computer" | null): Promise<boolean> =>
  ((await dataStores.agents(itemsPool).query(`UPDATE member_skill SET resolve = CASE WHEN $4::text IS NULL THEN resolve - $3::text ELSE resolve || jsonb_build_object($3::text, $4::text) END
    WHERE member_id = $1 AND id = $2 AND deleted_at IS NULL`, [member, id, machine, use])).rowCount ?? 0) > 0;

export const clearSkillResolve = async (member: string, machine: string, ids: string[]): Promise<void> => {
  if (ids.length) await dataStores.agents(itemsPool).query(`UPDATE member_skill SET resolve = resolve - $2::text WHERE member_id = $1 AND resolve ? $2 AND id = ANY($3::text[])`, [member, machine, ids]);
};

export const listSkillDevices = async (member: string): Promise<SkillDevice[]> =>
  (await itemsPool.query(`SELECT machine_id, host, items, at FROM member_skill_device WHERE member_id = $1`, [member])).rows.map((r) => ({ ...r, at: iso(r.at)! }) as SkillDevice);
export async function saveSkillDevice(member: string, machine: string, host: string | null, items: Record<string, DeviceItem>): Promise<void> {
  await dataStores.agents(itemsPool).query(`INSERT INTO member_skill_device(member_id, machine_id, host, items) VALUES ($1,$2,$3,$4::jsonb)
    ON CONFLICT (tenant_id, member_id, machine_id) DO UPDATE SET host = EXCLUDED.host, items = EXCLUDED.items, at = now()`, [member, machine, host, JSON.stringify(items)]);
  //  띄울 때마다 새 컴퓨터로 보이는 자리(컨테이너 · 자동 실행)가 쌓이지 않게 오래된 기록을 지운다. 기준은 설치 기록(HARNESS_MACHINE_KEEP_DAYS)과 같다.
  await dataStores.agents(itemsPool).query(`DELETE FROM member_skill_device WHERE member_id = $1 AND at < now() - interval '30 days'`, [member]);
}
export const removeSkillDevice = async (member: string, machine: string): Promise<void> => {
  await dataStores.agents(itemsPool).query(`DELETE FROM member_skill_device WHERE member_id = $1 AND machine_id = $2`, [member, machine]);
};
