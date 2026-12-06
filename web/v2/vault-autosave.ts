// 암호 관리(#5918) — 사람이 라이블리 브라우저(웹 칸)에서 **직접 로그인하면** 데스크톱 앱이 «이 컴퓨터에 저장할까요?» 를 묻는다.
//  원준 2026-12-06 «방금 로그인 했는데 왜 암호 관리 관련한거 안띄워?».
//  이 화면이 하는 일은 둘뿐이다 — 값은 이 화면을 지나지 않는다(앱의 탭 preload → 메인 → 앱 창 → 키체인):
//   1) 앱에 «이 사람 · 이 워크스페이스는 암호 관리가 켜져 있다» 를 알린다(꺼져 있거나 모르면 앱은 묻지 않는다).
//   2) 저장이 끝나면 앱이 준 서명 메타(값 없음)를 서버에 올린다 — AI 의 vault_list 에 그 로그인이 보이게.
import { state, featureOn } from '../lib/state.js';
import { currentWorkspace } from '../lib/net.js';
import { toast } from '../core.js';
import { registerLocalMeta, vaultBridge, type LocalMeta } from './vault-api.js';
import { syncVaultMail } from './vault-pair.js';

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
  startMailLoop();
}

//  믿는 컴퓨터끼리의 동기화(다른 컴퓨터 승인 뒤 · web/v2/vault-pair.ts) — 앱이 켜져 있는 동안 20초마다 · 창에 돌아올 때.
//   새 승인 요청(다른 컴퓨터가 «내 로그인 가져오기»)은 한 번만 알린다. 이 컴퓨터가 연결 안 됐거나 꺼진 워크스페이스면 5분 쉬었다 다시.
const MAIL_EVERY_MS = 20_000;
const MAIL_IDLE_MS = 5 * 60_000;
const told = new Set<string>();
let mailTimer = 0;
let mailBusy = false;
let toldBehind = false;
function startMailLoop(): void {
  const v = vaultBridge();
  if (!v || typeof v.sync !== 'function' || mailTimer) return;   // 구 앱 — 동기화 없는 판
  const tick = async (): Promise<void> => {
    if (mailBusy) return;   // 창에 돌아온 것(focus)과 시간이 겹치면 한 번만 — 타이머가 둘로 갈라지지 않게
    mailBusy = true;
    window.clearTimeout(mailTimer);
    const c = autosaveContext(state.me as { member_id?: unknown } | null, featureOn('vault'), currentWorkspace());
    let wait = MAIL_EVERY_MS;
    if (!c.on) wait = MAIL_IDLE_MS;
    else {
      const r = await syncVaultMail(c.member).catch(() => null);
      if (!r) wait = MAIL_IDLE_MS;
      else {
        const fresh = r.waiting.filter((w) => !told.has(w.id));
        fresh.forEach((w) => told.add(w.id));
        if (fresh.length && !location.hash.startsWith('#/passwords')) toast(`«${fresh[0].label}» 에서 내 로그인을 가져오려고 합니다 — [암호 관리]에서 확인하세요`);
        //  우편을 놓쳤다는 표시가 처음 보이면 한 번 알린다(암호 관리 화면이 «다시 가져오기» 를 띄운다).
        const newlyBehind = r.behind && !toldBehind;
        toldBehind = r.behind;
        if (newlyBehind && !location.hash.startsWith('#/passwords')) toast('이 컴퓨터가 다른 컴퓨터에서 바뀐 로그인 일부를 받지 못했습니다 — [암호 관리]에서 다시 가져오세요');
        if (fresh.length || r.applied || r.removed || r.peers || newlyBehind) window.dispatchEvent(new CustomEvent('lively:vault-changed'));
      }
    }
    mailBusy = false;
    mailTimer = window.setTimeout(() => { void tick(); }, wait);
  };
  mailTimer = window.setTimeout(() => { void tick(); }, 3000);
  window.addEventListener('focus', () => { void tick(); });
}

export type { LocalMeta };
