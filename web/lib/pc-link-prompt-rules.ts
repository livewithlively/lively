// pc-link-prompt-rules.ts — 데스크톱 앱으로 워크스페이스에 들어왔는데 이 PC 가 **여기에** 연결돼 있지 않을 때 먼저 묻는 안내의 판정(#6501).
//
//  왜: 앱에서 로그아웃하면 이 PC 의 연결도 풀린다(앱의 로그아웃 → `lively logout` → 노드 토큰 회수 · node-agent.env 삭제 · 노드 중지).
//   다시 로그인(다른 계정 · 새 워크스페이스)해도 앱 로그인만 되고 이 PC 는 어디에도 붙지 않는다. 연결하는 길(설정 «내 컴퓨터» 의
//   [이 PC를 여기에도 연결])은 있지만 거기까지 가야 보였다. 그 사이 가져오기 · 새 세션은 «내 PC» 를 못 찾아 중앙 컴퓨터에서 열렸다
//   (상민 2026-12-17 실측 — 새 계정으로 만든 워크스페이스에 PC 가 한 번도 등록되지 않아 연결 도우미가 중앙에서 떴다).
//  판정은 앱이 주는 상태(ComputerState)만 본다 — 앱이 «여기에 연결할 수 있다(available)» 고 말할 때만 묻는다.
//   연결됨 · 모름(구 앱 · 회사 서버 토큰 로그인 · 처음 설정 전)은 묻지 않는다. 처음 설정 전 PC 는 처음 설정이 이 PC 를 잇는다(#6004).
//  ★ 로그아웃 뒤에도 available 이 나오는 근거는 둘이다 — 바뀌면 이 안내가 조용히 멈춘다(시험 K 행이 지킨다):
//   · 앱은 계정으로 들어온 판에서 이 PC 의 연결 주소(~/.lively/gateway-url)나 추가 연결이 하나라도 있으면 workspaceLink 를 싣는다
//     (desktop/main/main.mjs computerState — `state.gatewayUrl || pcLinks()`).
//   · `lively logout` 은 토큰 · 노드 접속정보만 지우고 gateway-url 은 남긴다(kit/cli/lively.mjs cmdLogout · cmd-node.mjs nodeUnbind).
//  DOM · 다리를 모른다(표로 시험한다 — scripts/pc-link-prompt.test.mjs).
import type { ComputerState } from './computer-rules.js';

/** link = 바로 연결 · kit-update = 라이블리 도구를 올린 뒤 연결(구 도구는 추가 연결을 모른다 — 앱이 canLink 로 알린다). */
export type LinkPromptAction = 'link' | 'kit-update';

/**
 * 지금 무엇을 권할까 — null 이면 묻지 않는다.
 *  · 앱이 도는 작업이 있으면 묻지 않는다(설치 · 설정 도중에 또 다른 일을 권하지 않는다).
 *  · 도구가 없거나 망가졌으면 묻지 않는다 — 그건 연결이 아니라 설정의 일이고, 설정 «내 컴퓨터» 가 그 말을 한다.
 */
export function linkPromptAction(s: ComputerState | null | undefined): LinkPromptAction | null {
  if (!s || s.busy) return null;
  if (s.workspaceLink !== 'available') return null;
  if (!s.cli.found || s.cli.broken) return null;
  return s.canLink ? 'link' : 'kit-update';
}

/** [나중에] 를 누르면 이만큼은 다시 묻지 않는다 — 이 워크스페이스 · 이 앱에서. */
export const LINK_PROMPT_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 미뤄 둔 때(ms)를 보고 지금은 묻지 말아야 하나.
 *  못 읽은 값(숫자 아님 · 무한) · 앞날의 값(시계가 뒤로 갔다)은 «미루지 않았다» 로 본다 — 영영 안 묻는 쪽으로 굳지 않게.
 */
export function linkPromptSnoozed(snoozedAt: unknown, now: number): boolean {
  if (typeof snoozedAt !== 'number' || !Number.isFinite(snoozedAt) || snoozedAt > now) return false;
  return now - snoozedAt < LINK_PROMPT_SNOOZE_MS;
}

/**
 * 이 주소에서 띄워도 되나. 승인(activate · app-grant) · 앱 열기 · 크게 보기 · 안내 카드 같은 지나가는 자리에서는 띄우지 않는다.
 *  ★ 처음 설정(#/welcome)과 가져오기(#/connect)에서는 띄운다 — 새 계정으로 들어오면 곧장 거기로 가고, 거기서 여는 연결 도우미가
 *   어느 컴퓨터에서 돌지가 바로 이 연결에 달려 있다(공유 안내 shareGuideAutoAllowed 와 다른 점).
 */
export function linkPromptRouteOk(hash: string): boolean {
  return !/^#\/(activate|full|app-grant|app-open|share-guide)(?:[/?]|$)/.test(hash || '');
}

export interface LinkPromptCopy { title: string; message: string; note: string; confirmText: string; cancelText: string }

/**
 * 묻는 창의 문구. name = 지금 워크스페이스의 이름(없으면 «이 워크스페이스»).
 *  [연결] 을 누르면 앱이 네이티브 확인 창을 한 번 더 띄운다(이 PC 를 웹에 여는 동작은 페이지가 조용히 못 한다 — desktop main COMPUTER_WORKSPACE).
 *  그래서 이 창은 «왜 연결하나 · 안 하면 어떻게 되나» 를 말하고, 앱의 창이 «무엇을 바꾸나» 를 말한다.
 */
export function linkPromptCopy(action: LinkPromptAction, name: string): LinkPromptCopy {
  const ws = name.trim() ? `«${name.trim()}»` : '이 워크스페이스';
  const why = `연결하면 ${ws}에서 여는 새 세션과 가져오기가 이 컴퓨터의 AI로 실행됩니다. 연결하지 않으면 중앙 컴퓨터에서 실행됩니다.`;
  //  왼쪽 아래 프로필 그림(«내 프로필 · 환경설정» — v2/rail.ts · side.ts)이 설정 창을 연다. 그 안의 «내 컴퓨터» 칸에 [이 PC를 여기에도 연결] 이 있다.
  const note = '나중에 연결하려면 왼쪽 아래 내 프로필 그림을 누르고 「내 컴퓨터」에서 연결할 수 있습니다.';
  if (action === 'kit-update') {
    return {
      title: '이 컴퓨터를 이 워크스페이스에 연결할까요?',
      message: `먼저 이 컴퓨터의 라이블리 도구를 업데이트한 뒤 연결합니다. ${why}`,
      note, confirmText: '업데이트하고 연결', cancelText: '나중에',
    };
  }
  return { title: '이 컴퓨터를 이 워크스페이스에 연결할까요?', message: why, note, confirmText: '연결', cancelText: '나중에' };
}
