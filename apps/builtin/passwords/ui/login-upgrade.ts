// [계정으로 로그인] — 토큰으로 열린 데스크톱 앱 창을 사람 로그인으로 바꾼다(#6238 · 상민 2026-12-14 «1번 ㄱㄱ»).
//  앱이 내어 주는 다리(window.livelyDesktop.login — desktop/preload/web.cjs)를 부를 뿐이다. 어디서 로그인을 받을지는 앱이 정한다:
//   매니지드는 계정 서버의 [Lively 앱 열기], 셀프호스팅은 그 회사 서버의 넘겨받기(브라우저에서 [계속] 한 번).
//  받은 뒤 앱이 창을 사람 로그인으로 다시 싣는다 — 이 화면은 그 사이 «브라우저에서 로그인을 마치세요» 와 [취소]만 보인다.
//  ⚠ 다리가 없으면(구 앱 · 브라우저에서 연 웹) 단추를 그리지 않는다 — 부른 쪽이 안내 글을 보인다.
import { el, toast } from '@lively/ui';

export interface LoginBridge {
  state(): Promise<{ mode?: string; upgrade?: string | null } | null>;
  upgrade(): Promise<{ ok?: boolean; mode?: string; already?: boolean; cancelled?: boolean; error?: string } | null>;
  cancel(): Promise<unknown>;
}

/** 앱의 다리 — 세 함수가 다 있을 때만. */
export function loginBridge(): LoginBridge | null {
  try {
    const l = (window as unknown as { livelyDesktop?: { login?: Partial<LoginBridge> } }).livelyDesktop?.login;
    return l && typeof l.state === 'function' && typeof l.upgrade === 'function' && typeof l.cancel === 'function' ? (l as LoginBridge) : null;
  } catch (_) { return null; }
}

/**
 * [계정으로 로그인] 단추 — 누르면 앱이 브라우저를 연다. 기다리는 동안 단추 자리는 «브라우저에서 로그인을 마치세요» 와 [취소].
 *  성공하면 앱이 창을 다시 싣는다(이 화면은 곧 사라진다). 실패하면 사유를 알리고 단추를 되살린다.
 */
export function upgradeLoginButton(bridge: LoginBridge, onDone?: () => void): HTMLElement {
  const box = el('div', { class: 'pw-upgrade' });
  const idle = (): void => {
    box.replaceChildren(el('button', {
      class: 'btn btn-primary btn-sm', type: 'button',
      onclick: () => { void run(); },
    }, '계정으로 로그인'));
  };
  const waiting = (): void => {
    box.replaceChildren(
      el('p', { class: 'pw-muted', text: '브라우저에서 로그인을 마치세요. 회사 서버면 브라우저에서 [계속]을 한 번 누릅니다.' }),
      el('button', { class: 'btn btn-sm', type: 'button', onclick: () => { void bridge.cancel(); } }, '취소'));
  };
  const run = async (): Promise<void> => {
    waiting();
    let r: Awaited<ReturnType<LoginBridge['upgrade']>> = null;
    try { r = await bridge.upgrade(); } catch (_) { r = { ok: false, error: '앱에 로그인을 요청하지 못했습니다.' }; }
    if (r && r.ok) { onDone?.(); return; }
    idle();
    if (r && r.cancelled) return;
    toast('로그인하지 못했습니다. ' + ((r && r.error) || '다시 시도하세요.'));
  };
  idle();
  return box;
}
