// 암호 관리(#6211) — 이 컴퓨터에 저장한 개인 로그인이 [암호 관리] 목록(서버)에 오르게 한다.
//
//  원인(상민 2026-12-14 «맥미니에서 비밀번호 몇 개 저장해 놨는데 하나도 안 뜬다»):
//   개인 로그인은 그 컴퓨터의 키체인 파일에만 저장되고, 서버에는 이름 · 사이트 · 칸 종류 · 권한(메타)만 그 컴퓨터의 서명과 함께 올라간다.
//   서버는 [연결된 컴퓨터]의 서명만 받는다(apps/builtin/passwords/server/local.ts). 그런데 «이 컴퓨터에 저장할까요?»(자동 묻기 · vault-autosave.ts)는
//   컴퓨터가 연결 전이어도 저장 창을 띄워 그 컴퓨터에 저장했고, 메타 올리기가 403 으로 막힌 것을 조용히 삼켰다. [암호 관리] 화면의 맞추기도
//   «연결된 컴퓨터일 때만» 돌았다. 그래서 그 컴퓨터에는 로그인이 있는데 서버 · AI · 다른 컴퓨터에는 0개였다(연결된 컴퓨터 0대).
//  이제: 이 컴퓨터에 저장한 로그인이 있으면 컴퓨터를 먼저 [연결된 컴퓨터]에 올리고(사람이 로그인한 이 화면의 세션으로만 — 서버 문은 그대로),
//   서버에 없거나 다른 메타를 올린다. 이 컴퓨터에 로그인을 저장했다는 것이 곧 이 컴퓨터를 암호 관리에 쓰겠다는 뜻이다.
//  값은 이 화면을 지나지 않는다 — 앱이 준 메타(값 없음)와 서명만 다룬다.
import { localVault, registerLocalMeta, vaultBridge, vapi } from './vault-api.js';
import { type ServerItemLike, type SyncResult, friendlyVaultError, syncWith } from '../lib/vault-sync-plan.js';
import { loginBridge } from './login-upgrade.js';   // #6238 — 새 앱이면 안내가 [계정으로 로그인] 을 말한다

export interface VaultStateLike { me: string; this_device: string | null; items: ServerItemLike[]; tombstones?: string[] }
export type { SyncResult };

/**
 * 이 컴퓨터를 [연결된 컴퓨터]에 올린다 — 이미 올라가 있으면 그대로(서버가 existed 로 답한다).
 *  새 컴퓨터를 올리는 것은 사람이 로그인한 화면(웹 로그인 세션)에서만 된다(apps/builtin/passwords/server/gate.ts · routes.ts) — 토큰으로만 로그인한 앱이면 서버가 거절하고, 그 문구를 그대로 던진다.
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
  let r: any;
  //  토큰으로만 로그인한 앱이면 서버가 사람 문에서 거절한다 — 그 문구를 할 일로 바꿔 던진다(friendlyVaultError).
  try { r = await vapi('/api/ui/vault/devices', 'POST', { label: id.label, enc_pub: id.enc_pub, sign_pub: id.sign_pub, ts, proof: s.sig }); }
  catch (e) { throw new Error(friendlyVaultError((e as Error)?.message || String(e), !!loginBridge())); }
  return { existed: !!r?.existed };
}

/** 다른 곳에서 지운 칸을 사람이 [남겨 두기]로 고른 것(passwords.ts 와 같은 자리) — 다시 올리지 않는다. */
const KEPT_KEY = 'lively.vault.keptDrops';
function keptDrops(): Set<string> { try { return new Set(JSON.parse(localStorage.getItem(KEPT_KEY) || '[]') as string[]); } catch { return new Set(); } }

/**
 * 이 컴퓨터의 로그인(메타)을 서버 목록과 맞춘다. 이 컴퓨터에 로그인이 있는데 연결 전이면 먼저 연결한다(판정은 lib/vault-sync-plan.ts syncWith).
 *  given — 이미 받아 둔 상태(암호 관리 화면). 없으면 받는다. 이 컴퓨터에 로그인이 하나도 없으면 아무것도 하지 않는다(연결도 안 한다).
 */
export async function syncThisComputer(member: string, given?: VaultStateLike): Promise<SyncResult> {
  const v = localVault();
  if (!v?.local || !member) return { local: 0, uploaded: 0, connectedNow: false, connected: false, failed: 0 };
  return syncWith({
    local: () => v.local!({ member }),
    state: () => vapi('/api/ui/vault/state').catch((e: unknown) => { throw new Error(friendlyVaultError((e as Error)?.message || String(e), !!loginBridge())); }),
    connect: () => connectThisComputer(member),
    upload: (meta, sig) => registerLocalMeta(meta, sig),
    kept: keptDrops(),
  }, given);
}
