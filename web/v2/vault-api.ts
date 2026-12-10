// 암호 관리(#5918) — 사람 문을 지나는 요청(vapi)과 데스크톱 앱 다리(browserVault)의 꼴. 암호 관리 화면(passwords.ts)과
//  AI 브라우저 호스트(browser-host.ts — AI 가 저장을 부탁할 때)가 같이 쓴다.
//  ⚠ 개인 로그인의 값은 이 화면을 지나지 않는다 — 데스크톱 앱이 직접 띄우는 창에서 넣고, 여기로는 메타(값 없음)와 그 컴퓨터의 서명만 온다.
import { api } from '../core.js';
import { currentWorkspace } from '../lib/net.js';

export type VaultOutcome = 'saved' | 'declined' | 'refused' | 'failed';
/** 데스크톱 앱이 서명한 메타 — 값은 없다(desktop/main/vault-local.mjs metaOf). */
export interface LocalMeta {
  v: 1; op: 'put'; id: string; member: string; key_id: string; ts: number;
  title: string; hosts: string[]; fields: Array<'username' | 'password' | 'otp'>; ai_policy: 'always' | 'ask' | 'never';
}
export interface LocalSaveResult { outcome: VaultOutcome; meta?: LocalMeta; sig?: string; where?: string; label?: string; reason?: string }

export interface BrowserVault {
  identity: () => Promise<{ ok: boolean; key_id?: string; enc_pub?: string; sign_pub?: string; label?: string; error?: string }>;
  sign: (a: Record<string, unknown>) => Promise<{ ok: boolean; sig?: string; key_id?: string; error?: string }>;
  fill?: (a: Record<string, unknown>) => Promise<any>;
  //  이 컴퓨터에만 두는 개인 로그인(새 앱부터) — 있고 없음이 능력 선언이다.
  save?: (a: { id?: number; member: string; title?: string; message?: string; hosts?: string[] }) => Promise<LocalSaveResult>;
  edit?: (a: { item: string; member: string }) => Promise<LocalSaveResult>;
  local?: (a: { member: string; drop?: string[] }) => Promise<{ ok: boolean; items?: Array<{ meta: LocalMeta; sig: string }>; error?: string }>;
  remove?: (a: { item: string; member: string }) => Promise<{ ok: boolean; removed?: boolean; declined?: boolean; error?: string }>;
  policy?: (a: { item: string; member: string; ai_policy: string }) => Promise<LocalSaveResult>;
  //  사람이 웹 칸에서 직접 로그인하면 앱이 묻는다(web/v2/vault-autosave.ts) — 새 앱부터.
  context?: (a: { on: boolean; member: string; ws: string }) => Promise<{ ok: boolean; on?: boolean; error?: string }>;
  onSaved?: (cb: (p: { meta: LocalMeta; sig: string; where?: string }) => void) => () => void;
  //  다른 컴퓨터 승인 · 믿는 컴퓨터끼리의 동기화(web/v2/vault-pair.ts) — 새 앱부터. 번호는 앱 창에만 — 여기로 오지 않는다.
  pair?: (a: Record<string, unknown>) => Promise<any>;
  sync?: (a: Record<string, unknown>) => Promise<any>;
}

export const vaultBridge = (): BrowserVault | null =>
  ((window as unknown as { livelyDesktop?: { browserVault?: BrowserVault | null } }).livelyDesktop?.browserVault) || null;
/** 이 컴퓨터에 개인 로그인을 둘 수 있는 앱인가(저장 창이 있는 판). 부르는 것마다 지금 워크스페이스(ws)를 싣는다 —
 *  이 컴퓨터의 칸은 (게이트웨이 · 워크스페이스 · 사람)마다 따로라, 한 워크스페이스의 개인 로그인이 다른 워크스페이스 서버로 올라가지 않는다. */
export function localVault(): BrowserVault | null {
  const v = vaultBridge();
  if (!v || typeof v.save !== 'function') return null;
  const ws = currentWorkspace();
  const add = <T extends object>(a: T): T & { ws: string } => ({ ...a, ws });
  return {
    ...v,
    save: (a) => v.save!(add(a)),
    ...(v.edit ? { edit: (a: Parameters<NonNullable<BrowserVault['edit']>>[0]) => v.edit!(add(a)) } : {}),
    ...(v.local ? { local: (a: Parameters<NonNullable<BrowserVault['local']>>[0]) => v.local!(add(a)) } : {}),
    ...(v.remove ? { remove: (a: Parameters<NonNullable<BrowserVault['remove']>>[0]) => v.remove!(add(a)) } : {}),
    ...(v.policy ? { policy: (a: Parameters<NonNullable<BrowserVault['policy']>>[0]) => v.policy!(add(a)) } : {}),
    ...(v.pair ? { pair: (a: Record<string, unknown>) => v.pair!(add(a)) } : {}),
    ...(v.sync ? { sync: (a: Record<string, unknown>) => v.sync!(add(a)) } : {}),
  };
}

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 사람 문을 지나는 요청 — 데스크톱 앱이면 이 컴퓨터의 서명을 싣는다(경로는 쿼리 없이 · 본문은 보내는 글 그대로). */
export async function vapi(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<any> {
  const text = method === 'GET' ? '' : JSON.stringify(body ?? {});
  const headers: Record<string, string> = {};
  const v = vaultBridge();
  if (v) {
    try {
      const ts = Date.now();
      const r = await v.sign({ kind: 'request', method, path: path.replace(/\?.*$/, ''), ts, body_sha: await sha256Hex(text) });
      if (r?.ok && r.sig && r.key_id) headers['x-lively-vault-sig'] = `${r.key_id}.${ts}.${r.sig}`;
    } catch { /* 서명 없이 — 웹 로그인 세션이면 그대로 지난다 */ }
  }
  return api(path, method === 'GET' ? { headers } : { method, headers, body: text });
}

/** 이 컴퓨터가 서명한 메타를 서버에 올린다(값 없음 — 서버가 서명을 확인한다). */
export function registerLocalMeta(meta: LocalMeta, sig: string): Promise<any> {
  return vapi('/api/ui/vault/local-items', 'POST', { meta, sig });
}
