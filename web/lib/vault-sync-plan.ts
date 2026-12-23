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

/**
 * (#6211) 토큰으로만 로그인한 데스크톱 앱 — 서버는 그 앱의 [암호 관리] 요청을 사람의 것으로 받지 않는다(apps/builtin/passwords/server/gate.ts HUMAN_ONLY ·
 *  REGISTER_NEEDS_SESSION). 새 컴퓨터 연결은 사람이 웹에 로그인한 화면(쿠키 세션)에서만 되고, 토큰 이름표는 사람의 증거가 아니기 때문이다
 *  (AI 가 제 토큰으로 기기 로그인 토큰을 만들 수 있다 — 격리 리뷰 2026-12-05). 맥미니 앱이 바로 이 경우였다(2026-12-14 실측 — 앱 창의
 *  기본 세션에 lively_sess 쿠키가 없고 ~/.lively/token 으로 들어와 있었다). 서버 문구는 AI 를 막는 말이라 사람에게는 할 일을 말한다.
 */
export const TOKEN_LOGIN_HELP =
  '이 데스크톱 앱은 이 컴퓨터의 연결 토큰으로만 로그인돼 있어서, 라이블리가 이 컴퓨터를 [암호 관리]에 연결하지 못합니다(새 컴퓨터 연결은 사람이 로그인한 화면에서만 받습니다). ' +
  '이 컴퓨터의 웹 브라우저에서 라이블리에 로그인한 뒤 [앱에서 열기]로 앱을 열면, 앱이 그 로그인을 넘겨받아 연결할 수 있습니다';
/**
 * (#6238) 새 앱 — [계정으로 로그인] 단추가 있다(livelyDesktop.login). 매니지드는 계정 서버, 셀프호스팅은 그 회사 서버에서 브라우저 로그인을
 *  넘겨받는다(앱이 정한다). 넘겨받은 뒤 앱 창은 사람 로그인으로 열리고, 토큰은 AI 도구용으로만 남는다.
 */
export const TOKEN_LOGIN_UPGRADE_HELP =
  '이 데스크톱 앱은 이 컴퓨터의 연결 토큰으로만 로그인돼 있어서, 라이블리가 이 컴퓨터를 [암호 관리]에 연결하지 못합니다(새 컴퓨터 연결은 사람이 로그인한 화면에서만 받습니다). ' +
  '[계정으로 로그인]을 누르면 브라우저에서 로그인을 넘겨받아 앱이 사람 로그인으로 다시 열립니다';
const TOKEN_LOGIN_RE = /사람만 열고 고칠 수 있습니다|새 컴퓨터 등록은 웹에 로그인한 화면에서만/;

/** 이 거절이 «토큰으로만 로그인한 앱» 의 것인가(서버 문구 두 가지). */
export function isTokenLoginRefusal(msg: string): boolean {
  return TOKEN_LOGIN_RE.test(String(msg || ''));
}

/** 서버의 [암호 관리] 거절 문구 → 사람에게 보일 말. 토큰 로그인 앱이 받는 두 문구는 할 일로 바꾸고, 나머지는 그대로.
 *  canUpgrade — 앱에 [계정으로 로그인] 다리가 있나(#6238). 있으면 그 단추를, 없으면(구 앱) 웹의 [앱에서 열기]를 말한다. */
export function friendlyVaultError(msg: string, canUpgrade = false): string {
  if (!isTokenLoginRefusal(msg)) return String(msg || '');
  return canUpgrade ? TOKEN_LOGIN_UPGRADE_HELP : TOKEN_LOGIN_HELP;
}
