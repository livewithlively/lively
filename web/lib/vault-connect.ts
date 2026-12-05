// 암호 관리(#5918) — 이 컴퓨터를 AI 가 값을 넣을 곳으로 쓸 수 있나. 순수 판정(화면 없이 잰다 — scripts/vault-connect.test.mjs).
//  왼쪽 아래 상태 · [연결된 컴퓨터] 화면(web/v2/passwords.ts)이 같은 판정을 쓴다.
//  원준 2026-12-06 «연결된 컴퓨터 없음 / 라이블리 데스크톱 앱에서 이 화면을 열고 [이 컴퓨터 연결하기]를 누르세요?? 이건 왜이러니» —
//   데스크톱 앱 안에서 보고 있는데 «데스크톱 앱에서 여세요» 라고 했다. 그 앱이 암호 관리가 들어가기 전 판(v0.1.433)이라 열쇠 다리(browserVault)가 없었다.
//   그래서 «다리가 없다» 를 둘로 가른다: 앱 안인데 다리가 없다 = 앱을 새 버전으로 · 앱 밖(웹 브라우저) = 데스크톱 앱에서 연결.

export type ConnectAction = 'register' | 'update' | 'download' | null;
export interface ConnectState { tone: 'ok' | 'warn'; title: string; sub: string; action: ConnectAction }
export interface ConnectInput {
  /** 이 화면에 이 컴퓨터의 열쇠 다리(livelyDesktop.browserVault)가 있다 — 암호 관리가 든 데스크톱 앱 */
  bridge: boolean;
  /** 이 화면이 데스크톱 앱 안이다(livelyDesktop 이 있다 — 판이 낡아 다리가 없어도) */
  inDesktop: boolean;
  /** 서버가 이 컴퓨터의 서명을 알아봤다(이미 연결됨) */
  thisDevice: boolean;
  /** 끊지 않은 연결된 컴퓨터 수(다른 컴퓨터 포함) */
  active: number;
}

export function connectState(i: ConnectInput): ConnectState {
  const active = Math.max(0, Math.floor(Number(i.active) || 0));
  if (i.bridge) {
    return i.thisDevice
      ? { tone: 'ok', title: '이 컴퓨터 연결됨', sub: 'AI 가 이 컴퓨터의 브라우저에서 로그인 값을 넣을 수 있습니다.', action: null }
      : { tone: 'warn', title: '이 컴퓨터는 연결 전', sub: '연결해야 AI 가 여기서 로그인 값을 넣습니다.', action: 'register' };
  }
  if (i.inDesktop) {
    return {
      tone: 'warn', title: '데스크톱 앱을 새 버전으로 바꿔 주세요',
      sub: '지금 데스크톱 앱은 암호 관리가 들어가기 전 판입니다. 새 버전으로 다시 시작하면 여기에 [이 컴퓨터 연결하기]가 생깁니다.'
        + (active ? ` 다른 컴퓨터 ${active}대는 연결돼 있습니다.` : ''),
      action: 'update',
    };
  }
  if (active) return { tone: 'ok', title: `연결된 컴퓨터 ${active}대`, sub: 'AI 는 그 컴퓨터의 데스크톱 앱에서 값을 넣습니다.', action: null };
  return {
    tone: 'warn', title: '연결된 컴퓨터 없음',
    sub: '지금은 웹 브라우저로 보고 있습니다. 컴퓨터 연결은 라이블리 데스크톱 앱에서 이 화면을 열고 [이 컴퓨터 연결하기]를 눌러서 합니다(열쇠가 그 컴퓨터 안에 있어야 합니다).',
    action: 'download',
  };
}
