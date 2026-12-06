// 암호 관리(#5918) — 사람이 라이블리 브라우저(웹 칸)에서 **직접 로그인하면** 데스크톱 앱이 «이 컴퓨터에 저장할까요?» 를 묻는다.
//  원준 2026-12-06 «방금 로그인 했는데 왜 암호 관리 관련한거 안띄워?».
//  이 화면이 하는 일은 둘뿐이다 — 값은 이 화면을 지나지 않는다(앱의 탭 preload → 메인 → 앱 창 → 키체인):
//   1) 앱에 «이 사람 · 이 워크스페이스는 암호 관리가 켜져 있다» 를 알린다(꺼져 있거나 모르면 앱은 묻지 않는다).
//   2) 저장이 끝나면 앱이 준 서명 메타(값 없음)를 서버에 올린다 — AI 의 vault_list 에 그 로그인이 보이게.
import { state, featureOn } from '../lib/state.js';
import { currentWorkspace } from '../lib/net.js';
import { registerLocalMeta, vaultBridge, type LocalMeta } from './vault-api.js';

let started = false;
let lastKey = '';

/** 지금 알릴 것 — 켜져 있고 누구인지 알 때만 on. 순수 판정(시험 · 화면 없이). */
export function autosaveContext(me: { member_id?: unknown; vault?: unknown } | null, vaultOn: boolean, ws: string): { on: boolean; member: string; ws: string } {
  const member = me && typeof me.member_id === 'string' ? me.member_id : '';
  return vaultOn && member ? { on: true, member, ws } : { on: false, member: '', ws: '' };
}

export function startVaultAutosave(): void {
  const v = vaultBridge();
  if (started || !v || typeof v.context !== 'function') return;   // 구 앱(묻기 없는 판) · 웹 브라우저 — 할 일 없다
  started = true;
  v.onSaved?.((p) => {
    if (p && p.meta && typeof p.sig === 'string') void registerLocalMeta(p.meta, p.sig).catch(() => undefined);
  });
  const sync = (): void => {
    const c = autosaveContext(state.me as { member_id?: unknown } | null, featureOn('vault'), currentWorkspace());
    const key = c.on ? `${c.member}|${c.ws}` : 'off';
    if (key === lastKey) return;
    lastKey = key;
    void v.context!(c).catch(() => { lastKey = ''; });
  };
  sync();
  //  내 정보(me)는 조금 뒤에 오고, 워크스페이스는 화면 안에서 바뀐다 — 바뀔 때만 앱에 알린다.
  window.setInterval(sync, 5000);
  window.addEventListener('focus', sync);
}

export type { LocalMeta };
