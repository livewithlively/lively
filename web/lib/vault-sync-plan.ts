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

export interface SyncResult {
  /** 이 컴퓨터에 저장된(이 사람 · 이 워크스페이스) 로그인 수 */
  local: number;
  /** 이번에 서버 목록에 올린 수 */
  uploaded: number;
  /** 이 컴퓨터를 이번에 새로 연결했나 */
  connectedNow: boolean;
  /** 끝난 뒤 이 컴퓨터가 연결돼 있나 */
  connected: boolean;
  /** 올리지 못한 수 */
  failed: number;
  error?: string;
}
/** 다리 · 서버 길(시험은 가짜를 준다 — web/v2/vault-sync.ts 가 진짜를 준다). */
export interface SyncDeps<T extends { meta: MetaLike; sig: string }> {
  /** 이 컴퓨터의 로그인 목록(메타 + 서명) — 데스크톱 앱 */
  local: () => Promise<{ ok?: boolean; items?: T[]; error?: string } | null | undefined>;
  /** 서버의 지금 목록 · 이 컴퓨터가 연결돼 있나(this_device) */
  state: () => Promise<{ this_device: string | null; items: ServerItemLike[]; tombstones?: string[] }>;
  /** 이 컴퓨터를 [연결된 컴퓨터]에 올린다 */
  connect: () => Promise<unknown>;
  /** 메타 하나를 서버 목록에 올린다 */
  upload: (meta: T['meta'], sig: string) => Promise<unknown>;
  /** 사람이 [남겨 두기]로 고른 칸 */
  kept: ReadonlySet<string>;
}
const msgOf = (e: unknown): string => (e as Error)?.message || String(e);

/**
 * 이 컴퓨터의 로그인(메타)을 서버 목록과 맞춘다 — 이 컴퓨터에 로그인이 있는데 연결 전이면 먼저 연결한다.
 *  ★ 이 컴퓨터에 로그인이 하나도 없으면 연결하지 않는다 — 저절로 연결하는 근거는 «사람이 이 컴퓨터에 로그인을 저장했다» 뿐이다.
 *  given — 이미 받아 둔 서버 목록(암호 관리 화면). 어느 단계에서 실패해도 그때까지 센 값과 까닭을 돌려준다(던지지 않는다).
 */
export async function syncWith<T extends { meta: MetaLike; sig: string }>(
  deps: SyncDeps<T>, given?: { this_device: string | null; items: ServerItemLike[]; tombstones?: string[] },
): Promise<SyncResult> {
  const out: SyncResult = { local: 0, uploaded: 0, connectedNow: false, connected: false, failed: 0 };
  let mine: Awaited<ReturnType<SyncDeps<T>['local']>>;
  try { mine = await deps.local(); } catch (e) { out.error = msgOf(e); return out; }
  if (!mine?.ok || !Array.isArray(mine.items)) { out.error = mine?.error || '이 컴퓨터의 로그인 목록을 읽지 못했습니다'; return out; }
  out.local = mine.items.length;
  let st = given;
  if (!st) { try { st = await deps.state(); } catch (e) { out.error = msgOf(e); return out; } }
  out.connected = !!st.this_device;
  if (!out.local) return out;
  if (!out.connected) {
    try { await deps.connect(); } catch (e) { out.error = msgOf(e); return out; }
    out.connectedNow = true;
    try { st = await deps.state(); } catch (e) { out.error = msgOf(e); return out; }
    out.connected = !!st.this_device;
    if (!out.connected) { out.error = '컴퓨터를 연결했지만 서버가 이 컴퓨터의 서명을 아직 알아보지 못했습니다 — 화면을 새로 고쳐 보세요'; return out; }
  }
  for (const { meta, sig } of toUpload(mine.items, st.items, st.tombstones || [], deps.kept)) {
    try { await deps.upload(meta, sig); out.uploaded++; }
    catch (e) { out.failed++; out.error = out.error || msgOf(e); }
  }
  return out;
}
