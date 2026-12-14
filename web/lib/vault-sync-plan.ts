// 암호 관리(#6211) — 이 컴퓨터의 로그인 중 무엇을 서버 목록에 올릴지 정하는 순수 판정(화면 · DOM 없이 시험한다: scripts/browser-computer.test.mjs).
//  web/v2/vault-sync.ts 가 쓴다 — 거기 머리말이 «왜» 다(연결 전 컴퓨터에 저장된 로그인이 목록에 영영 안 올라가던 것).

/** 데스크톱 앱이 서명해 준 메타에서 견주기에 쓰는 것(값은 없다 — desktop/main/vault-local.mjs metaOf). */
export interface MetaLike { id: string; title: string; hosts: string[]; fields: string[]; ai_policy: string }
/** 서버 칸(/api/ui/vault/state 의 items 한 줄)에서 견주기에 쓰는 것. */
export interface ServerItemLike { id: string; store?: string; title: string; hosts: string[]; fields: string[]; ai_policy: string }

/** 메타가 서버 칸과 같은가 — 이름 · 사이트 · 칸 종류 · 권한(passwords.ts syncLocal 과 같은 견주기). 서버 칸이 컴퓨터 보관 칸이 아니면 다르다. */
export function sameMeta(meta: MetaLike, cur: ServerItemLike | undefined): boolean {
  if (!cur || cur.store !== 'device') return false;
  return `${cur.id}|${cur.title}|${cur.hosts.join(',')}|${cur.fields.join(',')}|${cur.ai_policy}` === `${meta.id}|${meta.title}|${meta.hosts.join(',')}|${meta.fields.join(',')}|${meta.ai_policy}`;
}

/**
 * 올릴 것 — 이 컴퓨터의 칸 중 서버에 없거나 다른 것.
 *  다른 곳에서 지운 칸(무덤표 — 서버가 되살리지 않는다)과 사람이 [남겨 두기]로 고른 칸은 뺀다.
 */
export function toUpload<T extends { meta: MetaLike }>(local: readonly T[], items: readonly ServerItemLike[], tombstones: readonly string[], kept: ReadonlySet<string>): T[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const tomb = new Set(tombstones);
  return local.filter(({ meta }) => !tomb.has(meta.id) && !kept.has(meta.id) && !sameMeta(meta, byId.get(meta.id)));
}
