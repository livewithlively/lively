// #6336 — 실행에 성공한 사람 세션만 개인별·하네스별 기본값으로 기억한다.
// 기존 member_shell_pref의 서버 전용 칸을 사용한다. 브라우저 개인화 허용목록에 넣지 않아
// 단순 선택/오래된 탭의 설정 동기가 실행 이력을 덮지 못한다. ~patched는 전체 교체도 막는다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool, q } from "../db/client.js";
import { logger } from "../log.js";

export type UsedModelFlags = { "--model": string; "--effort": string };
export type LastUsedModels = Partial<Record<"claude" | "codex", UsedModelFlags>>;
const KEY = "~last-used-models";
const isHarness = (v: string): v is "claude" | "codex" => v === "claude" || v === "codex";
const valid = (v: unknown): v is string => typeof v === "string" && /^(?:[A-Za-z0-9][A-Za-z0-9._:-]{0,63})?$/.test(v);

export function usedModelFlags(raw: Record<string, unknown>): UsedModelFlags | null {
  const model = raw["--model"] ?? "", effort = raw["--effort"] ?? "";
  return valid(model) && valid(effort) ? { "--model": model, "--effort": effort } : null;
}

export async function getLastUsedModels(member: string): Promise<LastUsedModels> {
  if (!member) return {};
  const rows = await q(itemsPool, `SELECT prefs -> $2 AS models FROM member_shell_pref WHERE member_id = $1`, [member, KEY]);
  const raw = rows[0]?.models;
  const out: LastUsedModels = {};
  for (const h of ["claude", "codex"] as const) {
    const value = raw?.[h];
    if (!value || typeof value !== "object") continue;
    const flags = usedModelFlags(value);
    if (flags) out[h] = flags;
  }
  return out;
}

export async function saveLastUsedModel(member: string, harness: "claude" | "codex", flags: UsedModelFlags, at = Date.now()): Promise<void> {
  // 한 문장으로 한 하네스만 병합한다. 다른 기기의 다른 하네스/셸 설정을 지우지 않는다.
  await q(dataStores.shell(itemsPool), `INSERT INTO member_shell_pref(member_id, prefs, updated_at)
    VALUES ($1, jsonb_build_object('~patched', true, $2::text, jsonb_build_object($3::text, $4::jsonb)), now())
    ON CONFLICT (tenant_id, member_id) DO UPDATE SET
      prefs = jsonb_set(
        CASE WHEN jsonb_typeof(member_shell_pref.prefs) = 'object' THEN member_shell_pref.prefs ELSE '{}'::jsonb END,
        ARRAY[$2::text],
        (CASE WHEN jsonb_typeof(member_shell_pref.prefs -> $2) = 'object' THEN member_shell_pref.prefs -> $2 ELSE '{}'::jsonb END)
          || jsonb_build_object($3::text, $4::jsonb)) || '{"~patched":true}'::jsonb,
      updated_at = now()
    WHERE CASE WHEN jsonb_typeof(member_shell_pref.prefs -> $2 -> $3 -> '~at') = 'number'
      THEN (member_shell_pref.prefs -> $2 -> $3 ->> '~at')::double precision ELSE 0 END <= $5`,
    [member, KEY, harness, JSON.stringify({ ...flags, '~at': at }), at]);
}

interface UsedSession { owner: string; kind?: string | null; harness: string; flags: Record<string, unknown>; usedAt?: number }
/** 성공한 생성/전환 뒤에만 부른다. 복원은 원 세션의 종류/주인을 넘긴다. */
export async function rememberUsedModel(
  actor: string, session: UsedSession,
  save: typeof saveLastUsedModel = saveLastUsedModel,
): Promise<void> {
  if (!actor || actor !== session.owner || session.kind !== "human" || !isHarness(session.harness)) return;
  const flags = usedModelFlags(session.flags);
  if (!flags) return;
  try { await save(actor, session.harness, flags, session.usedAt ?? Date.now()); }
  catch (err) { logger.warn({ err, member: actor, harness: session.harness }, "최근 사용 모델 저장 실패"); }
}
