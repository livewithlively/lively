// 암호 관리(#6211) — 이 컴퓨터에 저장한 개인 로그인이 [암호 관리] 목록(서버)에 오르게 한다.
//
//  원인(상민 2026-12-14 «맥미니에서 비밀번호 몇 개 저장해 놨는데 하나도 안 뜬다»):
//   개인 로그인은 그 컴퓨터의 키체인 파일에만 저장되고, 서버에는 이름 · 사이트 · 칸 종류 · 권한(메타)만 그 컴퓨터의 서명과 함께 올라간다.
//   서버는 [연결된 컴퓨터]의 서명만 받는다(src/vault/local.ts). 그런데 «이 컴퓨터에 저장할까요?»(자동 묻기 · vault-autosave.ts)는
//   컴퓨터가 연결 전이어도 저장 창을 띄워 그 컴퓨터에 저장했고, 메타 올리기가 403 으로 막힌 것을 조용히 삼켰다. [암호 관리] 화면의 맞추기도
//   «연결된 컴퓨터일 때만» 돌았다. 그래서 그 컴퓨터에는 로그인이 있는데 서버 · AI · 다른 컴퓨터에는 0개였다(연결된 컴퓨터 0대).
//  이제: 이 컴퓨터에 저장한 로그인이 있으면 컴퓨터를 먼저 [연결된 컴퓨터]에 올리고(사람이 로그인한 이 화면의 세션으로만 — 서버 문은 그대로),
//   서버에 없거나 다른 메타를 올린다. 이 컴퓨터에 로그인을 저장했다는 것이 곧 이 컴퓨터를 암호 관리에 쓰겠다는 뜻이다.
//  값은 이 화면을 지나지 않는다 — 앱이 준 메타(값 없음)와 서명만 다룬다.
import { localVault, registerLocalMeta, vaultBridge, vapi, type LocalMeta } from './vault-api.js';

/** 서버 칸(/api/ui/vault/state 의 items 한 줄)에서 맞추기에 쓰는 것. */
export interface ServerItemLike { id: string; store?: string; title: string; hosts: string[]; fields: string[]; ai_policy: string }
export interface VaultStateLike { me: string; this_device: string | null; items: ServerItemLike[]; tombstones?: string[] }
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

/**
 * 이 컴퓨터를 [연결된 컴퓨터]에 올린다 — 이미 올라가 있으면 그대로(서버가 existed 로 답한다).
 *  새 컴퓨터를 올리는 것은 사람이 로그인한 화면(웹 로그인 세션)에서만 된다(src/vault/gate.ts · routes.ts) — 토큰으로만 로그인한 앱이면 서버가 거절하고, 그 문구를 그대로 던진다.
 */
export async function connectThisComputer(member: string): Promise<{ existed: boolean }> {
  const v = vaultBridge();
  if (!v) throw new Error('이 화면은 라이블리 데스크톱 앱이 아닙니다 — 컴퓨터 연결은 데스크톱 앱에서 합니다');
  if (!member) throw new Error('내 계정을 알지 못했습니다 — 화면을 새로 고친 뒤 다시 하세요');
  const id = await v.identity();
  if (!id?.ok || !id.enc_pub || !id.sign_pub) throw new Error(id?.error || '이 컴퓨터의 열쇠를 만들지 못했습니다');
  const ts = Date.now();
  const s = await v.sign({ kind: 'register', member, ts });
  if (!s?.ok || !s.sig) throw new Error(s?.error || '서명하지 못했습니다');
  const r = await vapi('/api/ui/vault/devices', 'POST', { label: id.label, enc_pub: id.enc_pub, sign_pub: id.sign_pub, ts, proof: s.sig });
  return { existed: !!r?.existed };
}

/** 메타가 서버 칸과 같은가 — 이름 · 사이트 · 칸 종류 · 권한(passwords.ts syncLocal 과 같은 견주기). */
export function sameMeta(meta: Pick<LocalMeta, 'id' | 'title' | 'hosts' | 'fields' | 'ai_policy'>, cur: ServerItemLike | undefined): boolean {
  if (!cur || cur.store !== 'device') return false;
  return `${cur.id}|${cur.title}|${cur.hosts.join(',')}|${cur.fields.join(',')}|${cur.ai_policy}` === `${meta.id}|${meta.title}|${meta.hosts.join(',')}|${meta.fields.join(',')}|${meta.ai_policy}`;
}

/** 올릴 것 — 이 컴퓨터의 칸 중 서버에 없거나 다른 것. 다른 곳에서 지운 칸(무덤표)과 사람이 [남겨 두기]로 고른 칸은 뺀다(되살리지 않는다). */
export function toUpload<T extends { meta: LocalMeta }>(local: readonly T[], st: Pick<VaultStateLike, 'items' | 'tombstones'>, kept: ReadonlySet<string>): T[] {
  const byId = new Map(st.items.map((i) => [i.id, i]));
  const tomb = new Set(st.tombstones || []);
  return local.filter(({ meta }) => !tomb.has(meta.id) && !kept.has(meta.id) && !sameMeta(meta, byId.get(meta.id)));
}

/** 다른 곳에서 지운 칸을 사람이 [남겨 두기]로 고른 것(passwords.ts 와 같은 자리) — 다시 올리지 않는다. */
const KEPT_KEY = 'lively.vault.keptDrops';
function keptDrops(): Set<string> { try { return new Set(JSON.parse(localStorage.getItem(KEPT_KEY) || '[]') as string[]); } catch { return new Set(); } }

/**
 * 이 컴퓨터의 로그인(메타)을 서버 목록과 맞춘다. 이 컴퓨터에 로그인이 있는데 연결 전이면 먼저 연결한다.
 *  st — 이미 받아 둔 상태(암호 관리 화면). 없으면 받는다. 이 컴퓨터에 로그인이 하나도 없으면 아무것도 하지 않는다(연결도 안 한다).
 */
export async function syncThisComputer(member: string, given?: VaultStateLike): Promise<SyncResult> {
  const v = localVault();
  const out: SyncResult = { local: 0, uploaded: 0, connectedNow: false, connected: false, failed: 0 };
  if (!v?.local || !member) return out;
  const mine = await v.local({ member });
  if (!mine?.ok || !Array.isArray(mine.items)) { out.error = mine?.error || '이 컴퓨터의 로그인 목록을 읽지 못했습니다'; return out; }
  out.local = mine.items.length;
  let st: VaultStateLike = given ?? await vapi('/api/ui/vault/state');
  out.connected = !!st.this_device;
  if (!out.local) return out;
  if (!out.connected) {
    try { await connectThisComputer(member); }
    catch (e) { out.error = (e as Error)?.message || String(e); return out; }
    out.connectedNow = true;
    st = await vapi('/api/ui/vault/state');
    out.connected = !!st.this_device;
    if (!out.connected) { out.error = '컴퓨터를 연결했지만 서버가 이 컴퓨터의 서명을 아직 알아보지 못했습니다 — 화면을 새로 고쳐 보세요'; return out; }
  }
  for (const { meta, sig } of toUpload(mine.items, st, keptDrops())) {
    try { await registerLocalMeta(meta, sig); out.uploaded++; }
    catch (e) { out.failed++; out.error = out.error || (e as Error)?.message || String(e); }
  }
  return out;
}
