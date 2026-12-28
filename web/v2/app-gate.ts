// app-gate.ts — 앱 문(#5965 · 2026-12-07 셀프서브 온보딩): 브라우저에서 앱을 받기 전까지 서는 전체 화면.
//
//  한 줄: **가입과 워크스페이스 만들기는 웹에서, 그 뒤는 데스크톱 앱에서 잇는다.**
//  ★ 2026-12-11 원준(윈도우 실가입 신고 «앱 깔기 유도도 전에 웹브라우저에서 #/welcome 뜸 · 우리 다 이거 앱에서 띄우기로 했잖아») —
//   #6055 가 이 문을 걷어 브라우저에서도 처음 설정이 곧장 섰다. 문을 되살리되, 그때 지시(«홈 위에 뒤 비치는 모달은 없앤다»)대로
//   뒤가 비치지 않는 **전체 화면**으로 세운다(56-app-gate.css). 아래 «모달» 은 이 화면을 말한다.
//   브라우저에서 — 아직 앱을 거치지 않은 사람에게 홈 위로 모달을 띄우고 뒤 화면을 잠근다(2026-12-08 원준 — 걸음을 다시 짰다):
//     ① 동료 초대(관리자만 · 건너뛸 수 있다)
//     ② 앱 받기(받기를 눌러야 넘어간다)
//     ③ 받는 중 — 맥만(계정 서버 중계로 퍼센트 · 끝을 안다 — 아래 «받는 길»). ★ 윈도우는 이 장면이 없다(#6173 2026-12-13 공동창업자
//        «다운로드 완료 · Lively-Setup.exe 파일 열기 그림이 먼저») — 도우미(90KB)는 누르는 순간 받아져 곧장 ④ 로 간다(lib afterGetStep).
//        ④ 윈도우는 세 걸음 · 걸음마다 그림: 1 다운로드 목록의 Lively-Setup · 2 설치 도우미 창(앱 약 100MB 를 더 받는다) · 3 끝나면 열린다.
//        받는 동안 이 화면 위에는 아무것도 띄우지 않는다(원준 2026-12-14 — 소개 카드를 걷었다. 영상은 앱에서 설치를 기다리며 본다 · setup-film.ts).
//        2026-12-10(원준 «앱 받는 파이차트 뜨는 거에 동시에 굳이 파일 올리는 거 있을 필요 없을 것 같음») — 여기 있던 파일 올리기는
//        앱의 처음 설정 첫 단계로 옮겼다(apps/builtin/connect/ui/app.ts · hub-upload.ts). 이 화면은 이미 남은 올린 수를 지우지 않을 뿐, 올리지 않는다.
//        ★ 종전 «다 받아도 저절로 넘어가지 않는다»(2026-12-09 원준)는 여기서 파일을 올리던 때의 규칙이다(올리던 사람이 끊겼다).
//         올리기가 앱으로 간 뒤로 이 화면에는 할 일이 없어, 다 받은 사람을 붙들면 «완료됐다는 느낌이 안 든다»(2026-12-12 원준).
//        끝을 모르면(맥) 고리를 돌리지 않는다 — 끝을 모르는 채 «받는 중» 으로 도는 것이 그 느낌의 다른 반쪽이었다.
//     ④ 설치 안내(맥 · 윈도우가 다르다) — 머리는 «다운로드 완료», 가운데는 받은 파일이 어디에 어떤 모습으로 있는지(그림).
//        [라이블리 열기] 는 그 아래 보조 단추다 — 누르면 **계정 서버 화면을 거치지 않고** 앱이 로그인된 채 열린다.
//        ★ 2026-12-12 원준 «파란 [라이블리 열기] 를 누르고 싶지, 받은 파일을 열어 설치해야겠다는 느낌이 안 든다» — 설치 전에는 열 앱이 없다.
//     ⑤ 앱에서 이어 하기 — 앱이 열리기를 기다린다. 열린 것을 보면 «앱에서 열렸습니다 · 브라우저에서 계속 사용» 으로 바뀐다(슬랙처럼).
//   ★ 얼굴(2026-12-08 원준 — «글이 너무 많다 · 슬랙과 똑같이»): 슬랙의 앱 열기 화면 꼴이다. 워크스페이스 타일 · 큰 제목 · 한두 줄 · 단추 하나 · 작은 링크.
//     글 붙은 진행 줄 대신 점으로만 걸음을 보이고, 설치 안내는 말 대신 «설치 창» 그림으로 보인다. 화면 글에 겹화살괄호를 쓰지 않는다.
//   ★ «브라우저에서 사용»(받기 · 여는 중 얼굴의 작은 링크): 모달을 닫고 뒤 화면을 푼다 — 슬랙처럼 «뜨기는 뜨게». 그 탭 세션 동안만이고
//     서버의 문 상태와 자리는 그대로 둔다(lib/app-gate-rules.ts webChosen).
//   앱에서 — 모달을 띄우지 않는다. 처음 오는 사람은 곧장 연결 화면(처음 설정)으로 간다(main.ts 부팅).
//  ⚠ 모달은 한 겹이다: 안에 자기 테두리 · 그림자를 가진 카드를 또 세우지 않는다(모달 안의 모달처럼 보였다).
//
//  ── 받는 길 — 운영체제마다 하나(#6152 · 2026-12-12 원준 «어디서는 108MB 어디서는 83KB, 이게 더 문제 아니냐») ──
//   윈도우는 늘 설치 도우미(90KB · SmartScreen 평판을 모은 고정 파일 — 누르자마자 받아진다), 맥은 늘 같은 .dmg.
//   ★ 맥은 계정 서버 중계로 받는다(2026-12-12 원준 «다 받았는지 감지를 못하고 계속 받는 중이라고 해») — 파일은 GitHub 원본과 같고,
//    계정 서버가 보낸 양을 적어 두므로 화면이 퍼센트와 끝을 안다. 다 받으면 저절로 설치 안내(그림)로 간다.
//    중계를 못 타면(계정 로그인 없음 등) 계정 서버가 원본으로 돌려보낸다 — 그때만 끝을 모른다.
//   판정은 lib/app-gate-rules.ts dlWay · dlFaceFor · dlFace.
//  ── 앱은 어떻게 열리나 ──
//   [라이블리 열기] 는 이 탭을 계정 서버의 «바로 열기» 주소(gate.launch_url)로 보낸다. 계정 서버는 로그인을 확인하고 곧장 앱 주소
//   (lively://open?ws=&code=)로 돌려보낸다 — 브라우저는 보던 화면에 남고 앱이 열린다. 로그인 코드는 이 화면의 스크립트가 볼 수 없다.
//   옛 계정 서버면(launch_url 없음) 종전 «앱에서 열기» 화면(open_url)으로 간다.
//   ★ 누른 뒤 «여는 중» 장면으로 넘어가는 것은 **앱이 열린 기색이 있을 때만**이다(2026-12-10 원준 «설치 안 하면 앱 열기가 작동 안 하고
//     자동으로 마지막 페이지로 넘어가더라»). 브라우저가 앱을 열거나 «열까요?» 창을 띄우면 이 창이 초점을 잃는다 — 그것을 본다.
//     잠깐 기다려도 그대로면 앱이 없는 것으로 보고 그 자리에 남아 한 줄로 말한다. 웹 화면은 내려받은 설치 파일을 실행할 수 없다(브라우저가 막는다).
//     초점을 못 봤는데 실제로는 열린 경우에도 갇히지 않는다 — 문 상태를 계속 물어 «앱에서 열렸습니다» 로 바뀐다.
//
//  판정은 lib/app-gate-rules.ts(순수), 문 상태는 서버(GET /api/ui/me/app-gate — 계정 서버의 멤버십 app_gate)가 준다.
//  ⚠ 이 잠금은 «앱을 쓰게 이끄는» 것이지 접근 통제가 아니다. 계정 서버는 웹 입장을 막지 않는다 — 사람은 이미 이 워크스페이스의 구성원이다.
//  ⚠ 못 읽으면 잠그지 않는다 — 계정 서버가 잠깐 죽었다고 화면이 통째로 막히면 안 된다.
import { api, el, state, sv, toast } from '../core.js';
import { AI_LOGO } from '../lib/ai-logos.js';
import { svcLogo } from '../svc-logos.js';
import { confirmDialog } from '../ui-primitives.js';
import { desktopDownloader, desktopOs } from './desktop-download.js';
import { bgUploadLeaveOnce } from './bg-upload.js';
import {
  addInviteChips, afterGetStep, coverAtBoot, dlFace, dlFaceFor, dlFinal, dlWay, fmtBytes, gatePlan, gateProgress, gateTitle, installArt, installDone, installStepArt, installSteps, markWebChosen, nextGateStep,
  noteGateClear, parseInviteEmails, readGateClear, readGateSaved, readGateUpload, readPrior, readWebChosen, splitInviteDraft, teamGateAway, wsInitial, COVER_MAX_MS, DL_DONE_ADVANCE_MS, HELPER_READY_MS, PID_RE,
  type DlFace, type DlProgress, type GatePlan, type GateState, type GateStep, type GateUpload, type InviteChip, type PriorProgress,
} from '../lib/app-gate-rules.js';
import { touchText } from '../lib/touch-only.js';

export interface AppGate {
  state: GateState;
  /** «앱에서 열기» 화면(계정 서버) — 바로 여는 주소가 없을 때의 길. */
  open_url: string | null;
  /** 앱을 바로 여는 주소(계정 서버가 앱 주소로 돌려보낸다). 옛 계정 서버면 null. */
  launch_url: string | null;
  /** 받기 중계(계정 서버) — base/<os>?pid= 로 받고 progress?pid= 로 받은 양을 읽는다. 옛 계정 서버 · 셀프호스트면 null(맥도 원본에서 받는다). */
  download: { base: string; progress: string } | null;
  workspace: { id: string; name: string } | null;
  can_invite: boolean;
  /** 팀 온보딩(lvly.io/team)이 세운 워크스페이스 — 받기 · 받는 중 얼굴이 팀용(리브 소개)이다. 없거나 거짓이면 일반 얼굴. */
  team?: boolean;
}
const NO_GATE: AppGate = { state: null, open_url: null, launch_url: null, download: null, workspace: null, can_invite: false };

/**
 * 문구 — 바꿀 말은 여기 한 곳에 모은다.
 *  규칙(2026-12-08 원준): 해야 할 동작만 한 줄로. 설명 · 약속 · 꾸밈말을 붙이지 않는다. 겹화살괄호를 쓰지 않는다.
 *  운영체제가 보이는 이름(파일 · 아이콘 · 브라우저의 묻는 창)은 그 글자 그대로 Lively, 우리가 하는 말은 라이블리.
 */
export const AG_COPY = {
  inviteTitle: '동료 초대',
  inviteBody: '함께 쓸 동료의 이메일을 입력하세요.',
  inviteGo: '초대 보내기', inviteSkip: '건너뛰기', inviteNext: '다음',
  inviteDone: (n: number): string => n > 1 ? `초대 메일 ${n}통을 보냈어요` : '초대 메일을 보냈어요',
  //  초대 칸(#6173) — 한 명씩 칩으로. 아래 줄은 해요체로(2026-12-13).
  inviteHint: touchText('이메일을 입력하고 [완료]를 누르면 한 명씩 추가돼요. 여러 주소를 한 번에 붙여 넣어도 돼요.', '이메일을 입력하고 Enter를 누르면 한 명씩 추가돼요. 여러 주소를 한 번에 붙여 넣어도 돼요.'),
  inviteMore: '한 명 더 추가',
  inviteInputLabel: '초대할 이메일 주소', inviteListLabel: '초대할 사람',
  inviteRemove: (email: string) => `${email} 빼기`,
  inviteChipBad: '이메일 형식이 아니에요', inviteChipSelf: '내 주소는 초대할 수 없어요',
  inviteBad: (bad: readonly string[]) => '이메일 형식이 아니에요: ' + bad.join(', '),
  inviteSelf: '내 주소는 초대할 수 없어요.',
  inviteEmpty: '초대할 사람의 이메일을 입력해 주세요.',
  inviteNoWs: '워크스페이스 정보를 읽지 못했어요. 건너뛰고 나중에 초대해 주세요.',
  inviteSending: '보내는 중…',
  inviteFailed: (failed: readonly string[]) => '보내지 못했어요: ' + failed.join(' · '),
  getGo: '앱 받기', getGoOther: '앱 받는 곳 열기',
  getTail: '를 눌러 데스크톱 앱을 설치합니다.',
  //  (#6584 원준 2026-12-21 «디자인팀 시작 저게 뭐야 · 쓸데없는 말 말고 앱을 왜 받아야 하는지 이해시키는 장면») 받기 얼굴의 제목과 까닭 세 가지.
  //  (원준 2026-12-22 «글이 너무 많다 · 책 쓰냐 · 누구 맘대로 ○○ 워크스페이스래») 제목 하나 · 한 줄 · 짧은 낱말 셋. 워크스페이스 이름은 싣지 않는다.
  //  (원준 2026-12-23 «전체적으로 슬랙을 리브가 조작하는 것처럼 나와 있다 · 슬랙은 우리가 직접 기본 브라우저 열어서 한다») 리브가 대신 누른다는 말을 걷는다. 사람이 평소 브라우저에서 두 번 허용한다.
  //  (원준 2026-12-23 «말이 너무 많다 · 뭘 원하는지 요청이 명확하게 · 뭘 허용하는지 적어라») 부탁 하나와 앱에서 할 일 두 가지만. 회색 설명은 없다. 계정 서버의 앱 받기 화면(lvly-cloud getapptour.ts WHY)과 같은 글이다.
  getWhyT: '리브를 슬랙에 초대하려면 앱을 설치해 주세요',
  getWhyRowsT: '앱에서 할 일',
  getWhy: [[['claude', 'codex'], 'Claude나 ChatGPT에 로그인'], [['slack'], '슬랙에 Lively 앱 추가']] as ReadonlyArray<readonly [readonly string[], string]>,
  getNoDevice: 'Mac 또는 Windows 컴퓨터에서 이 주소를 열어 앱을 설치합니다.',
  getHave: '이미 설치했나요? ', getOpen: '앱 열기', getCant: '설치할 수 없나요? ', getWeb: '브라우저에서 사용',
  recvTitle: '앱을 내려받는 중',
  recvWaiting: '내려받기를 시작하는 중…',
  recvBlind: '브라우저에서 다운로드가 끝나면 다음을 누르세요.',
  recvDoneTitle: '다운로드 완료',
  recvDone: '완료',
  recvStopped: '멈춤',
  recvStoppedSay: '내려받기가 멈췄어요. 다시 받아 주세요.',
  recvAgain: '다시 받기', recvNext: '다음',
  installTitle: '앱 설치', installDoneTitle: '다운로드 완료',
  installOpen: '라이블리 열기', installLost: '파일이 없나요? ', installAgain: '다시 받기',
  launching: '여는 중…',
  launchMiss: '앱이 열리지 않았나요? 설치를 끝낸 뒤 다시 눌러 주세요.',
  handAsk: 'Lively 열기', handTail: '를 눌러 데스크톱 앱을 실행합니다.',
  handTrouble: '작동하지 않나요? ', handOpen: '다시 열기', handBack: '설치 방법 보기', handWeb: '브라우저에서 사용',
  openedTitle: '앱에서 열렸습니다',
  openedBody: '이 탭은 닫아도 됩니다.',
  openedClose: '탭 닫기',
  openedCount: (s: number) => `${s}초 뒤에 이 탭을 닫아요`,
  openedCant: (mac: boolean) => touchText('이 창을 자동으로 닫지 못했어요. 직접 닫아 주세요.', `브라우저가 막았어요. ${mac ? '⌘W' : 'Ctrl+W'}로 닫아 주세요.`),
  openedWeb: '브라우저에서 계속 사용',
  /** (#6543) 중앙 컴퓨터 안내 창에서 연 문 — 받는 중 · 설치 안내에서 쓰던 화면으로 돌아가는 링크. */
  noticeBack: '브라우저로 돌아가기',
} as const;

export const inDesktopApp = (): boolean => { try { return !!(window as unknown as { livelyDesktop?: unknown }).livelyDesktop; } catch (_) { return false; } };
const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

/** 계정 체계를 쓰는 워크스페이스(매니지드)인가 — 아니면 문 상태를 묻지 않는다. */
export const managedWs = (): boolean => !!(state.me as { workspace?: { hub_url?: string | null } } | null)?.workspace?.hub_url;
const meId = (): string | number | null => (state.me as { userId?: string | number } | null)?.userId ?? null;
const localStore = (): Storage | null => { try { return window.localStorage; } catch (_) { return null; } };

/** 문 상태를 읽는다. 계정 체계를 쓰지 않는 워크스페이스(셀프호스트)는 묻지 않는다. **던지지 않는다.** */
export async function fetchAppGate(): Promise<AppGate> { return (await readAppGate()).gate; }
/** 문 상태와 «서버가 답했나»(answered — 요청이 실패했으면 false). 덮개 표식은 답을 받았을 때만 적는다. */
async function readAppGate(): Promise<{ gate: AppGate; answered: boolean }> {
  if (!managedWs()) return { gate: NO_GATE, answered: false };
  try {
    const r = (await api('/api/ui/me/app-gate')) as Partial<AppGate> | null;
    if (!r || (r.state !== 'pending' && r.state !== 'done')) return { gate: NO_GATE, answered: !!r };
    const d = r.download;
    return { answered: true, gate: {
      state: r.state,
      open_url: typeof r.open_url === 'string' ? r.open_url : null,
      launch_url: typeof r.launch_url === 'string' && r.launch_url ? r.launch_url : null,
      download: d && typeof d.base === 'string' && d.base && typeof d.progress === 'string' && d.progress ? { base: d.base, progress: d.progress } : null,
      workspace: r.workspace && typeof r.workspace.id === 'string' ? { id: r.workspace.id, name: String(r.workspace.name ?? '') } : null,
      can_invite: r.can_invite === true,
      ...(r.team === true ? { team: true } : {}),
    } };
  } catch (_) { return { gate: NO_GATE, answered: false }; }
}

// ── 덮개(#6173) — 문 상태를 읽는 동안 셸을 가린다 ────────────────────────────────────
//  2026-12-13 공동창업자 «동료 초대가 뜨기 바로 전에 잠깐 워크스페이스가 반짝». 부팅은 셸 뿌리를 곧바로 드러내고 골격을 그린 뒤에야
//   문 상태를 물었다(계정 서버까지 한 바퀴). 문이 설 수 있는 부팅이면 셸을 드러내는 그 자리에서 이 덮개를 **동기로** 깐다(첫 그림 전에).
//   모달과 같은 바탕(.apg-back)이라 모달이 그 위에 서고 덮개가 걷혀도 이음매가 없다. 판정은 lib/app-gate-rules.ts coverAtBoot.
//   걷는 자리: 부팅 판정이 «잠그지 않음»(planAppGate) · 모달이 섰다(startAppGate) · 한도(COVER_MAX_MS — 무슨 일이 있어도).
let cover: HTMLElement | null = null;
let coverT: ReturnType<typeof setTimeout> | null = null;
/** 덮개를 걷는다. 없으면 아무것도 하지 않는다. */
export function dropAppGateCover(): void {
  if (coverT) clearTimeout(coverT);
  coverT = null;
  cover?.remove();
  cover = null;
}
/** 부팅 맨 앞(셸을 그리기 전)에 한 번 — 문이 설 수 있으면 덮는다. 덮었으면 true. maxMs 는 시험이 줄인다. */
export function coverAppGate(maxMs = COVER_MAX_MS): boolean {
  if (cover) return true;
  if (!coverAtBoot({ managed: managedWs(), inDesktop: inDesktopApp(), webChosen: webChosen(), knownClear: readGateClear(localStore(), meId()) })) return false;
  cover = el('div', { class: 'apg-back apg-cover', 'aria-hidden': 'true' }) as HTMLElement;
  document.body.appendChild(cover);
  coverT = setTimeout(dropAppGateCover, maxMs);
  return true;
}

/**
 * 이 화면이 읽어 둔 문 상태 — 부팅(planAppGate)과 처음 설정 화면이 같은 답을 쓴다(두 번 묻지 않는다).
 *  ⚠ «대상 아님» 으로 읽힌 답은 붙들지 않는다 — 계정 서버를 잠깐 못 읽은 것일 수 있다. 그때는 다시 묻는다
 *   (붙들면 그 사람은 이 창을 닫을 때까지 옛 처음 설정을 본다). 계정 체계가 없는 워크스페이스는 물어도 요청이 나가지 않는다.
 */
let lastGate: Promise<AppGate> | null = null;
export async function appGateOnce(): Promise<AppGate> {
  const g = lastGate ? await lastGate : null;
  if (g && g.state != null) return g;
  lastGate = fetchAppGate();
  return lastGate;
}

/** 부팅 때 읽은 처음 설정의 진행 — 자리를 남길 때 그 위에 얹는다(더 나아간 사람의 자리를 덮지 않게). */
let prior: PriorProgress | null = null;

/**
 * 팀 온보딩 중인 사람이 브라우저로 왔을 때 문 상태를 기다리는 한도 · 다시 묻는 간격 · «대상 아님» 을 다시 확인하는 횟수(#6783).
 *  한도가 짧으면 답이 늦은 날 앱 받기 창 대신 브라우저의 옛 처음 설정이 선다(QA 실측 2026-12-25: 답이 4초 걸리자 그랬다). 기다리는 동안은 덮개가 화면을 가린다.
 *  «대상 아님» 은 계정 서버를 못 읽었을 때의 답이기도 하다(delivery/managed-cp.ts readAppGate) — 그래서 두 번 더 묻되, 정말 대상이 아닌 사람을 오래 붙들지 않는다.
 */
const TEAM_GATE_WAIT_MS = 20_000, TEAM_GATE_AGAIN_MS = 2500, TEAM_GATE_NULLS = 3;
/** 답을 받을 때까지 겹쳐 묻는다 — 매달린 요청 하나가 다음 물음을 막지 않게. 먼저 온 답을 쓴다. */
function readTeamGate(maxMs: number, againMs: number): Promise<{ gate: AppGate; answered: boolean }> {
  return new Promise((done) => {
    let nulls = 0, over = false;
    const end = (r: { gate: AppGate; answered: boolean }): void => { if (over) return; over = true; clearInterval(every); clearTimeout(last); done(r); };
    const ask = (): void => { void readAppGate().then((r) => { if (r.gate.state != null || (r.answered && ++nulls >= TEAM_GATE_NULLS)) end(r); }); };
    const every = setInterval(ask, againMs), last = setTimeout(() => end({ gate: NO_GATE, answered: false }), maxMs);
    ask();
  });
}

/** 부팅 때 한 번 — 문 상태와 판정 재료를 모아 «무엇을 띄울까» 를 정한다. 기다리는 한도를 넘으면 아무것도 띄우지 않는다. */
export async function planAppGate(waitMs = 3500, leave = (u: string): void => { location.replace(u); }, againMs = TEAM_GATE_AGAIN_MS): Promise<{ gate: AppGate; plan: GatePlan }> {
  const none = { gate: NO_GATE, plan: { mode: 'none' } as GatePlan };
  const me = state.me as { first_run?: boolean; team_first_run?: boolean } | null;
  const teamMe = managedWs() && !inDesktopApp() && !webChosen() && me?.first_run === true && me.team_first_run === true;
  if (teamMe) { waitMs = Math.max(waitMs, TEAM_GATE_WAIT_MS); if (cover) { if (coverT) clearTimeout(coverT); coverT = setTimeout(dropAppGateCover, waitMs); } }
  const got: { gate: AppGate; plan: GatePlan; away?: string } = await withTimeout((async (): Promise<{ gate: AppGate; plan: GatePlan; away?: string }> => {
    const read = teamMe ? readTeamGate(waitMs - 500, againMs) : readAppGate();
    lastGate = read.then((r) => r.gate);   // 부팅은 늘 새로 묻는다 — 그 답을 처음 설정 화면이 이어 쓴다
    const { gate, answered } = await read;
    //  다음 부팅의 덮개 — 답을 받았을 때만 적는다(대기면 덮고, 그 밖이면 덮지 않는다).
    if (answered) noteGateClear(localStore(), meId(), gate.state);
    if (gate.state == null) return none;
    //  앱에서는 모달이 없다 · 앱을 거친 사람(done)은 브라우저에서도 잠그지 않는다 — 진행을 더 묻지 않는다.
    if (inDesktopApp() || gate.state !== 'pending') return { gate, plan: { mode: 'none' } as GatePlan };
    //  이 탭에서 «브라우저에서 사용» 을 골랐다 — 잠그지 않는다. 자리(진행)는 읽을 일이 없다.
    if (webChosen()) return { gate, plan: gatePlan({ state: gate.state, inDesktop: false, firstRun: false, canInvite: gate.can_invite, saved: null, webChosen: true }) };
    //  팀 온보딩을 시작한 본인은 이 화면을 세우지 않는다 — 계정 서버의 앱 받기 창으로 보낸다(아래). 자리(진행)는 읽을 일이 없다.
    //   팀 표시는 서버가 1.5초 안에 못 읽으면 빠진다 — 내 정보에 이미 실려 있으면 그것을 믿는다(빠지면 동료 초대부터 묻는 화면이 선다).
    const away = teamGateAway(teamMe ? { ...gate, team: true } : gate);
    if (away) return { gate, plan: { mode: 'none' } as GatePlan, away };
    const firstRun = (state.me as { first_run?: boolean } | null)?.first_run === true;
    const w = await (api('/api/ui/me/welcome').catch(() => null) as Promise<{ progress?: unknown } | null>);
    prior = readPrior(w?.progress);
    const plan = gatePlan({ state: gate.state, inDesktop: false, firstRun, canInvite: gate.can_invite, saved: readGateSaved(prior?.state.gate) });
    return { gate, plan };
  })(), waitMs, none);
  //  가입 직후에 본 그 창으로 — 열어 둔 탭 · 즐겨찾기로 여기 바로 닿은 사람이 동료 초대부터 묻는 일반 화면을 보지 않는다(원준 2026-12-25).
  //   덮개를 둔 채 넘어간다: 부팅은 여기서 멈추고(답하지 않는다) 셸도 처음 설정도 그리지 않는다.
  if (got.away) { leave(got.away); return new Promise<never>(() => { /* 화면이 넘어간다 */ }); }
  //  모달이 서지 않는다 — 덮개를 곧바로 걷는다(서면 startAppGate 가 모달을 세운 뒤 걷는다).
  if (got.plan.mode === 'none') dropAppGateCover();
  return got;
}

const tabStore = (): Storage | null => { try { return window.sessionStorage; } catch (_) { return null; } };
/** 이 탭 세션에서 «브라우저에서 사용» 을 골랐나. */
const webChosen = (): boolean => readWebChosen(tabStore());

/** 하다 만 자리를 서버에 남긴다 — 앱에서 같은 자리부터 잇는다. 실패해도 삼킨다(화면은 그대로 간다). */
function saveGate(step: GateStep, up: GateUpload | null, keepalive = false): Promise<unknown> {
  return api('/api/ui/me/welcome/progress', Object.assign(
    { method: 'POST', body: JSON.stringify(gateProgress(step, prior, up)) }, keepalive ? { keepalive: true } : {})).catch(() => { /* 비치명 */ });
}

/** 이 탭이 [앱 받기] 를 누른 때 — 새로고침해도 같은 탭이면 받는 화면을 잇는다(없으면 설치 안내부터). */
/** 받기 번호 — 이 탭이 고른 무작위 글자. 계정 서버는 이 번호를 아는 쪽에만 받은 양을 말해 준다. */
export function newPid(): string {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  let s = ''; for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const DL_KEY = 'lively-apg-dl';
/** 이 탭이 시작한 받기 — 누른 시각, 중계로 받았으면 그 번호. */
interface DlMark { at: number; pid?: string }
function loadDl(): DlMark | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(DL_KEY) || 'null') as Partial<DlMark> | null;
    if (!v || typeof v.at !== 'number') return null;
    return typeof v.pid === 'string' && PID_RE.test(v.pid) ? { at: v.at, pid: v.pid } : { at: v.at };
  } catch (_) { return null; }
}
function saveDl(m: DlMark | null): void {
  try { if (m) sessionStorage.setItem(DL_KEY, JSON.stringify(m)); else sessionStorage.removeItem(DL_KEY); } catch (_) { /* 프라이빗 */ }
}

interface Shell { /** 뒤 화면(셸)을 잠그거나 푼다. */ lock(on: boolean): void }
export interface AppGateOpts {
  gate: AppGate; plan: GatePlan; shell: Shell;
  /** 모달이 사람의 선택으로 닫혔다. web = «브라우저에서 사용»(앱을 거치기 전) · opened = 앱에서 열린 뒤 «브라우저에서 계속 사용». */
  onUnlock?: (why: 'web' | 'opened') => void;
  /** 이 탭을 그 주소로 보내는 법 — 기본은 location.href. */
  go?: (url: string) => void;
  /** 받기를 시작하는 법 — 기본은 이 운영체제의 설치 파일 주소를 그 자리에서 연다(desktop-download.ts desktopDownloader). 시험이 바꾼다. */
  download?: () => void;
  /** 중계 주소에서 받기를 시작하는 법 — 기본은 숨긴 프레임(이 화면이 떠나지 않는다). 시험이 바꾼다. */
  relay?: (url: string) => void;
  /** 받은 양을 읽는 법 — 기본은 fetch(쿠키 없이). */
  readProgress?: (url: string) => Promise<DlProgress | null>;
  /** 받은 양을 다시 읽는 간격(ms). */
  progressEveryMs?: number;
  /** 받는 중 소개 장면이 저절로 넘어가는 간격(시험용). */
  tourEveryMs?: number;
  /** 윈도우 설치 도우미를 «다 받았다» 로 보기까지(기본 HELPER_READY_MS) — 시험이 줄인다. */
  helperReadyMs?: number;
  /** 다 받은 뒤 설치 안내로 넘어가기까지(기본 DL_DONE_ADVANCE_MS) — 시험이 줄인다. */
  doneAdvanceMs?: number;
  /** 열린 뒤 탭을 닫기까지(기본 10초) · 한 번 세는 간격(기본 1초) — 시험이 줄인다. */
  closeAfterMs?: number;
  closeTickMs?: number;
  /** [라이블리 열기] 를 누른 뒤 앱이 열린 기색(이 창이 초점을 잃음)을 기다리는 시간(기본 3초) — 시험이 줄인다. */
  launchWaitMs?: number;
  /**
   * 어디서 연 문인가(#6543). boot(기본) = 부팅의 앱 문. notice = 중앙 컴퓨터 안내 창의 [앱 받기] —
   *  ① 연 순간이 곧 [앱 받기] 를 누른 순간이다: 받기를 시작하고 그 다음 장면(받는 중 · 윈도우는 설치 안내)부터 선다(lib afterGetStep).
   *     ⚠ 부르는 쪽은 사람이 누른 그 클릭 안에서 동기로 불러야 한다 — 제스처가 풀리면 받기가 막힌다.
   *  ② 처음 설정의 자리를 서버에 남기지 않는다 — 온보딩을 이미 지난 사람의 진행을 덮지 않는다.
   *  ③ 문 상태를 다시 묻지 않는다 — 앱을 이미 한 번 연 사람(done)이면 «앱에서 열렸습니다» 로 바뀌어 탭을 닫아 버린다.
   *  ④ 받는 중 · 설치 안내에 «브라우저로 돌아가기» 링크를 둔다 — 쓰던 화면(보내려던 글)으로 돌아갈 길.
   */
  entry?: 'boot' | 'notice';
}

//  이 프레임은 모달이 사라져도 남는다 — 받고 있던 파일은 끝까지 받아야 한다.
const frameDownload = (url: string): void => {
  let fr = document.getElementById('lively-dl-frame') as HTMLIFrameElement | null;
  if (!fr) {
    fr = document.createElement('iframe');
    fr.id = 'lively-dl-frame'; fr.hidden = true; fr.setAttribute('aria-hidden', 'true'); fr.tabIndex = -1;
    document.body.appendChild(fr);
  }
  fr.src = url;
};
const fetchProgress = async (url: string): Promise<DlProgress | null> => {
  try {
    const r = await fetch(url, { cache: 'no-store', credentials: 'omit' });
    if (!r.ok) return null;
    const j = await r.json() as Partial<DlProgress> | null;
    return j && typeof j.state === 'string' ? { state: j.state, sent: Number(j.sent) || 0, total: typeof j.total === 'number' ? j.total : null } : null;
  } catch (_) { return null; }
};
/** 받은 양을 묻는 한도 — 계정 서버가 받은 양을 들고 있는 시간(lvly-cloud appdl.ts DL_PROGRESS_TTL_MS)과 같다. */
const DL_ASK_MAX_MS = 30 * 60_000;
/** 시작을 한참 못 본 동안(blind)은 이 간격으로만 묻는다. */
const DL_SLOW_ASK_MS = 3000;

/**
 * 받기 고리 — 누른 직후(waiting)만 돈다(apg-spin). 다 받았으면(윈도우 설치 도우미) 꽉 찬 고리에 «완료».
 *  ★ 끝을 모를 때(blind — 맥 · 브라우저가 받는다)는 **돌지 않는다**: 빈 고리에 받기 그림만 둔다. 끝을 모르는 채 돌면
 *   다 받은 뒤에도 «받는 중» 으로 보인다(2026-12-12 원준 «10초면 받는데 계속 내려받는 중이라고 떠 있고 완료됐다는 느낌이 안 든다»).
 */
const RING_R = 52;
const RING_C = 2 * Math.PI * RING_R;
/** bar — 팀 온보딩은 고리 대신 화면 아래 직선 막대다(원준 2026-12-22 «하단에 직선형 프로그레스바»). 이름(apg-ring*)은 둘이 함께 쓴다. */
function ringNode(bar: boolean): { node: HTMLElement; set(face: DlFace): void } {
  const fill = el('i', { class: 'apg-bar-fill' }) as HTMLElement;
  const arc = sv('circle', { class: 'apg-ring-arc', cx: '60', cy: '60', r: String(RING_R), 'stroke-dasharray': String(RING_C), 'stroke-dashoffset': String(RING_C) }) as SVGElement;
  const big = el('b', { class: 'apg-ring-pct' }) as HTMLElement;
  const sub = el('span', { class: 'apg-ring-sub' }) as HTMLElement;
  //  받기 그림(아래 화살표 + 받침) — 받은 양을 모를 때만 보인다(56-app-gate.css).
  const ico = sv('svg', { class: 'apg-ring-ico', viewBox: '0 0 24 24', 'aria-hidden': 'true' },
    sv('path', { d: 'M12 4.5v10.5M7.5 10.5 12 15l4.5-4.5M5.5 19.5h13' })) as SVGElement;
  const node = el('div', { class: bar ? 'apg-ring apg-bar' : 'apg-ring', role: 'progressbar', 'aria-label': '앱 내려받기', 'aria-valuemin': '0', 'aria-valuemax': '100' },
    ...(bar
      ? [el('div', { class: 'apg-bar-row' }, ico, big, sub), el('div', { class: 'apg-bar-track' }, fill)]
      : [sv('svg', { class: 'apg-ring-svg', viewBox: '0 0 120 120', 'aria-hidden': 'true' }, sv('circle', { class: 'apg-ring-bg', cx: '60', cy: '60', r: String(RING_R) }), arc),
        el('div', { class: 'apg-ring-mid' }, big, sub, ico)])) as HTMLElement;
  return {
    node,
    set(face: DlFace): void {
      node.dataset.face = face.kind;
      const pct = face.kind === 'done' ? 100 : face.kind === 'progress' ? face.pct : null;
      node.classList.toggle('apg-spin', face.kind === 'waiting' || face.kind === 'counting');
      if (bar) fill.style.width = face.kind === 'blind' ? '0%' : pct == null ? '28%' : pct + '%';
      else arc.setAttribute('stroke-dashoffset', String(face.kind === 'blind' ? RING_C : pct == null ? RING_C * 0.72 : RING_C * (1 - pct / 100)));
      if (pct == null) node.removeAttribute('aria-valuenow'); else node.setAttribute('aria-valuenow', String(pct));
      big.textContent = pct == null ? (face.kind === 'stopped' ? AG_COPY.recvStopped : face.kind === 'counting' ? fmtBytes(face.sent) : '') : pct + '%';
      sub.textContent = face.kind === 'progress' ? `${fmtBytes(face.sent)} / ${fmtBytes(face.total)}` : face.kind === 'done' ? AG_COPY.recvDone : '';
    },
  };
}

/** 받는 동안 넘겨 보는 리브 소개 — 한 장에 한 문장과 그림 하나(원준 2026-12-22). 글은 우리 것이고, 둘째 장(혼자 쓰는 AI 와 견줌)만 짜임을 Viktor 에게서 빌렸다. */
//  t = [앞, 힘준 말, 뒤] — 힘준 말만 민트로 선다.
const TOUR: ReadonlyArray<{ key: string; t: readonly [string, string, string]; s: string }> = [
  { key: 'slack', t: ['리브는 슬랙에서 일하는 ', 'AI 팀원', '이에요'], s: '채널에서 @리브를 부르면 그 채널에서 답해요.' },
  { key: 'multi', t: ['다른 AI는 혼자 쓰고, 리브는 ', '팀이 함께', ' 써요'], s: '리브 하나를 팀 모두가 불러요. 답은 채널에 남아요.' },
  { key: 'memory', t: ['우리 팀이 나눈 대화를 ', '다 알아', '요'], s: '지난주에 정한 것을 물으면 그 대화를 찾아 답해요.' },
  { key: 'sub', t: ['쓰던 ', 'Claude나 ChatGPT', '로 생각해요'], s: '이미 있는 구독 계정으로 한 번만 로그인하면 돼요.' },
  { key: 'setup', t: ['슬랙에 ', 'Lively 앱을 추가', '하면 시작해요'], s: '' },
];
const TOUR_EVERY_MS = 6000;
const TOUR_COPY = { go: '계속', again: '처음부터 보기' };
const tourFace = (cls: string): HTMLElement => el('img', { class: cls, src: 'media/liv-mascot.webp', alt: '', draggable: 'false' }) as HTMLElement;
/** 사진이 있는 사람 — 첫 장의 김민지(원준 2026-12-23 «얼굴 좀 넣자»). 팀 페이지가 쓰는 가상 인물 얼굴이다. 계정 서버의 같은 그림(lvly-cloud getapptour.ts photo)과 맞춘다. */
const tourPhoto = (): HTMLElement => el('img', { class: 'apg-tv-av', src: 'media/minji-face.jpg', alt: '', draggable: 'false' }) as HTMLElement;
/** 사람 아바타 — 성씨 한 글자 대신 사람 그림(원준 2026-12-22 «아바타가 김 이 박 최가 실화냐»). */
const tourPerson = (tone: string): HTMLElement => el('i', { class: 'apg-tv-av apg-tv-person', 'data-tone': tone },
  sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('circle', { cx: '12', cy: '9.2', r: '4.1' }), sv('path', { d: 'M3.6 23c.5-5 4-7.6 8.4-7.6s7.9 2.6 8.4 7.6z' }))) as HTMLElement;
/** 장면 안의 차례 — 6초 한 바퀴의 몇 % 에 나타나나(56-app-gate.css apg-s-NN). 장면은 보이는 동안 되풀이해 돈다. */
const tourStep = <T extends Element>(n: T, at: string): T => { n.setAttribute('data-s', at); return n; };
const tourSvc = (key: string, cls: string): HTMLElement => el('span', { class: cls }, svcLogo(key)) as HTMLElement;
const tourAt = (): HTMLElement => el('span', { class: 'apg-tv-at', text: '@리브' }) as HTMLElement;
const tourLogo = (html: string | null, cls: string): HTMLElement => { const n = el('span', { class: cls }) as HTMLElement; if (html) n.innerHTML = html; return n; };   // 정적 문자열(lib/ai-logos.ts)
const tourSlack = (cls: string): HTMLElement => el('span', { class: cls }, svcLogo('slack')) as HTMLElement;
const tourMsg = (who: HTMLElement, name: string, time: string, app: boolean, ...body: unknown[]): HTMLElement =>
  el('div', { class: 'apg-tv-msg' }, who, el('div', { class: 'apg-tv-b' },
    el('p', { class: 'apg-tv-who' }, el('b', { text: name }), app ? el('em', { text: '앱' }) : null, el('time', { text: time })), ...body)) as HTMLElement;
/** 가운데에서 바깥으로 흐르는 선 — viewBox 는 무대 칸과 같은 비율로 잡는다. */
const tourWires = (vb: string, lines: ReadonlyArray<readonly [number, number, number, number]>): SVGElement =>
  sv('svg', { class: 'apg-tv-wires', viewBox: vb, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
    ...lines.map(([x1, y1, x2, y2], i) => sv('line', { x1: String(x1), y1: String(y1), x2: String(x2), y2: String(y2), style: `--i:${i}` }))) as SVGElement;
function tourScene(key: string): HTMLElement {
  const box = (...kids: unknown[]): HTMLElement => el('div', { class: 'apg-tv', 'data-scene': key, 'aria-hidden': 'true' }, ...kids) as HTMLElement;
  if (key === 'slack') return box(el('div', { class: 'apg-tv-win apg-tv-slack' },
    el('aside', { class: 'apg-tv-side' }, el('b', { text: '우리 회사' }),
      ...['공지', '마케팅', '제품기획', '영업'].map((c, i) => el('span', { class: i === 1 ? 'apg-on' : '', text: '# ' + c })),
      el('span', { class: 'apg-tv-dm' }, tourFace('apg-tv-av apg-tv-liv'), '리브')),
    el('div', { class: 'apg-tv-main' },
      el('p', { class: 'apg-tv-ch' }, el('b', { text: '# 마케팅' }), tourSlack('apg-tv-slogo')),
      tourStep(tourMsg(tourPhoto(), '김민지', '오전 10:12', false, el('p', {}, tourAt(), ' 이번 주 캠페인 성과 정리해 줘')), '05'),
      el('div', { class: 'apg-tv-reply' },
        el('div', { class: 'apg-tv-typing' }, tourFace('apg-tv-av apg-tv-liv'), el('span', {}, el('i', {}), el('i', {}), el('i', {})), el('em', { text: '리브가 쓰는 중' })),
        tourStep(tourMsg(tourFace('apg-tv-av apg-tv-liv'), '리브', '오전 10:12', true,
          el('p', {}, '지난주보다 ', el('b', { text: '문의가 6건' }), ' 늘었어요.'),
          el('div', { class: 'apg-tv-rep' }, el('strong', { text: '이번 주 캠페인 성과' }),
            ...[['클릭', '12,480', '18%', '45'], ['문의', '42건', '6건', '50'], ['전환율', '3.1%', '0.4%p', '55']].map(([k, v, d, at]) =>
              tourStep(el('div', {}, el('span', { text: k }), el('b', { text: v }), el('em', { text: d })), at)))), '40')))));
  if (key === 'multi') return box(el('div', { class: 'apg-tv-vs' },
    el('div', { class: 'apg-tv-card apg-tv-solo' }, el('span', { class: 'apg-tv-tag', text: '다른 AI' }),
      el('div', { class: 'apg-tv-chat' },
        tourStep(el('p', { class: 'apg-tv-q' }, el('span', { text: '고객 안내문 써 줘' }), tourPerson('x')), '05'),
        tourStep(el('p', { class: 'apg-tv-a' }, el('i', { class: 'apg-tv-ai', text: 'AI' }), el('span', {}, el('i', {}), el('i', {}), el('i', {}))), '20'),
        tourStep(el('span', { class: 'apg-tv-only' }, el('i', { class: 'apg-tv-lock' }), '내 창에만 남아요'), '40')),
      el('b', { class: 'apg-tv-cap', text: '나 혼자 써요' }), el('span', { class: 'apg-tv-caps', text: '옆자리 동료는 그 답을 못 봐요' })),
    el('div', { class: 'apg-tv-card apg-tv-team' }, el('span', { class: 'apg-tv-tag', text: '리브' }),
      el('div', { class: 'apg-tv-hub' }, tourWires('0 0 180 120', [[90, 60, 24, 22], [90, 60, 156, 22], [90, 60, 24, 98], [90, 60, 156, 98]]),
        ...['a', 'b', 'c', 'd'].map((tone, i) => tourStep(el('span', { class: 'apg-tv-p', 'data-p': String(i + 1) }, tourPerson(tone)), ['05', '15', '25', '35'][i])),
        tourFace('apg-tv-core')),
      el('b', { class: 'apg-tv-cap', text: '팀이 함께 써요' }), el('span', { class: 'apg-tv-caps', text: '한 채널에서 모두가 불러요' }))));
  //  (원준 2026-12-22 «슬랙 말고 다른 로고에도 흩어져 있게 · 리브랑 점선으로 끝까지 이어져 있게») 네 앱의 기록이 흩어져 있고, 점선이 저마다 리브까지 닿는다.
  if (key === 'memory') return box(el('div', { class: 'apg-tv-mem' },
    tourWires('0 0 400 292', [[200, 138, 84, 54], [200, 138, 318, 62], [200, 138, 70, 176], [200, 138, 332, 184], [200, 138, 200, 232]]),
    ...([['slack', '# 제품기획', '3주 전', '출시는 1월 8일로 해요', '05'], ['notion', '출시 계획', '지난주', '가격은 회의에서 정한 대로', '13'],
      ['google-drive', '요금표', '어제', '요금제 세 가지', '21'], ['google-gmail', '안내 메일 초안', '그저께', '다음 주에 보내요', '29']] as const).map(([app, c, d, t, at], i) =>
      tourStep(el('div', { class: 'apg-tv-rec', 'data-r': String(i + 1) }, el('p', {}, tourSvc(app, 'apg-tv-slogo'), el('b', { text: c }), el('time', { text: d })), el('span', { text: t })), at)),
    tourFace('apg-tv-core'),
    tourStep(el('div', { class: 'apg-tv-ans' }, el('p', {}, el('b', { text: '리브' }), ' 출시는 1월 8일이에요. 가격과 메일 일정도 정리했어요.'),
      el('p', { class: 'apg-tv-srcs' }, ...(['slack', 'notion', 'google-drive', 'google-gmail'] as const).map((k) => tourSvc(k, 'apg-tv-slogo')), el('span', { text: '기록 4곳에서 찾았어요' }))), '50')));
  if (key === 'sub') return box(el('div', { class: 'apg-tv-subs' },
    tourWires('0 0 400 240', [[118, 62, 200, 168], [282, 62, 200, 168]]),
    el('div', { class: 'apg-tv-sub', 'data-ai': 'claude' }, tourLogo(AI_LOGO.claude, 'apg-tv-logo'), el('b', { text: 'Claude' }), el('span', { text: '내 구독' })),
    el('div', { class: 'apg-tv-sub', 'data-ai': 'codex' }, tourLogo(AI_LOGO.codex, 'apg-tv-logo'), el('b', { text: 'ChatGPT' }), el('span', { text: '내 구독' })),
    tourFace('apg-tv-core apg-tv-core-lg'), tourStep(el('span', { class: 'apg-tv-chip apg-tv-chip-on', text: '로그인 한 번' }), '45')));
  return box(el('div', { class: 'apg-tv-win apg-tv-brow' },
    el('div', { class: 'apg-tv-bar' }, el('i', {}), el('i', {}), el('i', {}), el('span', {}, tourSlack('apg-tv-slogo'), 'slack.com')),
    el('div', { class: 'apg-tv-page' },
      el('div', { class: 'apg-tv-form' }, el('b', { text: '워크스페이스에 Lively 추가' }), el('i', {}), el('i', {}), el('i', { class: 'apg-tv-short' }),
        el('span', { class: 'apg-tv-allow', text: '허용' })),
      el('ul', { class: 'apg-tv-todo' }, ...['Lively 앱 추가', '슬랙에 들어오기', '첫 인사 보내기'].map((t, i) => el('li', { style: `--i:${i}` }, el('i', {}), t)))),
    el('span', { class: 'apg-tv-cur' }, sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: 'M5 3l14 8-6.2 1.6L10 19z' })), el('em', { text: '나' }))));
}
/** 소개 장면 묶음 — 저절로 넘어가고, [계속] 이나 점을 누르면 그 장에 선다(그 뒤로는 저절로 넘기지 않는다). alive() 가 거짓이면 스스로 멈춘다. */
function tourNode(alive: () => boolean, everyMs: number): HTMLElement {
  let at = 0, auto = true;
  const stage = el('div', { class: 'apg-tour-stage' }, ...TOUR.map((x) => tourScene(x.key))) as HTMLElement;
  const t = el('h3', { class: 'apg-tour-t' }) as HTMLElement;
  const s = el('p', { class: 'apg-tour-s' }) as HTMLElement;
  const count = el('span', { class: 'apg-tour-n' }) as HTMLElement;
  const dots = TOUR.map((_, i) => el('button', { class: 'apg-tour-dot', type: 'button', 'aria-label': `${i + 1}번째 소개`, 'data-no-autofocus': '', onclick: () => { auto = false; show(i); } }) as HTMLButtonElement);
  const go = el('button', { class: 'apg-tour-go', type: 'button', 'data-no-autofocus': '', onclick: () => { auto = false; show((at + 1) % TOUR.length); } }) as HTMLButtonElement;
  const show = (i: number): void => {
    at = i;
    Array.from(stage.children).forEach((c, k) => { (c as HTMLElement).classList.toggle('apg-on', k === i); });
    const [a, b, c] = TOUR[i].t;
    t.replaceChildren(a, el('em', { text: b }), c); s.textContent = TOUR[i].s; s.hidden = !TOUR[i].s;
    dots.forEach((d, k) => { d.classList.toggle('apg-on', k === i); d.classList.toggle('apg-seen', k < i); });
    count.textContent = `${i + 1} / ${TOUR.length}`;
    go.textContent = i === TOUR.length - 1 ? TOUR_COPY.again : TOUR_COPY.go;
  };
  show(0);
  const timer = setInterval(() => { if (!alive()) { clearInterval(timer); return; } if (auto) show((at + 1) % TOUR.length); }, everyMs);
  return el('section', { class: 'apg-tour', 'aria-label': '리브 소개', 'aria-live': 'off' }, stage,
    el('div', { class: 'apg-tour-nav' }, el('div', { class: 'apg-tour-dots' }, ...dots), count),
    el('div', { class: 'apg-tour-say' }, t, s), go) as HTMLElement;
}

/** 모달을 세운다. plan.mode 가 none 이면 아무것도 하지 않는다. */
export function startAppGate(o: AppGateOpts): { destroy(): void } | null {
  if (o.plan.mode === 'none') { dropAppGateCover(); return null; }
  const goTo = o.go ?? ((u: string): void => { location.href = u; });
  const back = el('div', { class: 'apg-back', 'data-in': 'web', role: 'dialog', 'aria-modal': 'true' }) as HTMLElement;
  /** 팀 온보딩의 워크스페이스인가 — 받기 · 받는 중의 얼굴만 가른다(걸음 · 받는 길 · 저장은 같다). */
  const team = o.gate.team === true;
  const card = el('div', { class: 'apg-card', ...(team ? { 'data-team': 'true' } : {}) }) as HTMLElement;
  back.appendChild(card);
  document.body.appendChild(back);
  o.shell.lock(true);
  //  덮개(#6173)는 모달이 그 위에 선 뒤에 걷는다 — 같은 바탕이라 걷히는 순간에도 뒤 화면이 비치지 않는다.
  dropAppGateCover();

  let step: GateStep = o.plan.step;
  /** (#6543) 중앙 컴퓨터 안내 창에서 열었다 — 자리를 남기지 않고 문 상태를 묻지 않는다(위 AppGateOpts.entry). */
  const fromNotice = o.entry === 'notice';
  const save = (s: GateStep, keepalive = false): void => { if (!fromNotice) void saveGate(s, up, keepalive); };
  /** 앱으로 들어온 것을 봤다 — 마지막 얼굴(앱에서 열렸습니다). 저장하는 자리가 아니다(문이 이미 닫혔다). */
  let opened = false;
  let pollT: ReturnType<typeof setTimeout> | null = null;
  let fastUntil = 0;
  let dlT: ReturnType<typeof setTimeout> | null = null;
  /** 열린 뒤 «N초 뒤에 닫아요» 를 세는 타이머. */
  let countT: ReturnType<typeof setInterval> | null = null;
  const stopCount = (): void => { if (countT) clearInterval(countT); countT = null; };
  let gone = false;
  const getFile = o.download ?? desktopDownloader();   // 받기 주소를 지금 물어 둔다 — 누른 순간에 물으면 사용자 제스처가 풀려 막힌다
  /** 이 탭이 시작한 받기(누른 시각). 새로고침해도 같은 탭이면 이어 본다. */
  let dl: DlMark | null = loadDl();
  /** 이미 올린 파일(서버에 남은 값) — 이 화면은 올리지 않는다. 자리를 남길 때 그 수를 지우지 않으려고 쥔다. */
  const up: GateUpload = readGateUpload(prior?.state);
  /** [라이블리 열기] 를 누르고 앱이 열린 기색을 기다리는 중 · 기다렸는데 기색이 없었다(그 자리에 한 줄로 말한다). */
  let trying = false;
  let launchMiss = false;
  let tryOff: (() => void) | null = null;

  const startRelay = o.relay ?? frameDownload;
  const readProgress = o.readProgress ?? fetchProgress;
  /** 이 탭은 어느 길로 받나 — 윈도우 도우미 · 맥 중계 · 그 밖은 원본(lib dlWay). */
  const way = dlWay(desktopOs(), !!o.gate.download);
  /** 받기를 시작한다 — 이 운영체제의 한 길(윈도우 설치 도우미 · 맥 .dmg). 이 탭을 떠나지 않는다. */
  const startDownload = (): void => {
    bgUploadLeaveOnce();
    if (way === 'relay' && o.gate.download) {
      dl = { at: Date.now(), pid: newPid() };
      saveDl(dl);
      startRelay(`${o.gate.download.base}/mac?pid=${encodeURIComponent(dl.pid!)}`);
      return;
    }
    dl = { at: Date.now() };
    saveDl(dl);
    getFile();
  };

  //  Esc · 바깥 누르기로 닫히지 않는다 — «그 화면에서는 워크스페이스를 조작할 수 없다». Tab 은 모달 안에서 돈다.
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab') return;
    if (document.querySelector('.ov-back')) return;   // 이 위에 확인창이 떠 있다 — 초점은 그 창의 것이다
    const f = Array.from(back.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])')).filter((x) => !x.hasAttribute('disabled') && x.offsetParent !== null);
    if (!f.length) { e.preventDefault(); return; }
    const first = f[0]!, last = f[f.length - 1]!;
    if (!back.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey, true);

  /** 받는 화면을 그릴 때마다 하나씩 는다 — 다시 그리면 앞 화면의 묻기(응답을 기다리던 것까지)는 손을 뗀다. */
  let recvGen = 0;
  const stopDl = (): void => { if (dlT) clearTimeout(dlT); dlT = null; };
  const destroy = (): void => {
    if (gone) return; gone = true;
    if (pollT) clearTimeout(pollT);
    stopDl(); stopCount(); tryOff?.();
    document.removeEventListener('keydown', onKey, true);
    back.remove();
    o.shell.lock(false);
  };

  /** 걸음 — 글 없이 점으로만. 몇 걸음 가운데 어디인지는 읽어 주는 이름(aria-label)에 둔다. */
  const dots = (): HTMLElement => {
    const names: GateStep[] = o.gate.can_invite ? ['invite', 'get', 'install', 'handoff'] : ['get', 'install', 'handoff'];
    const shown: GateStep = step === 'recv' ? 'get' : step;
    const at = opened ? names.length : names.indexOf(shown);
    return el('ol', { class: 'apg-dots', 'aria-label': `${Math.min(at + 1, names.length)} / ${names.length} 단계` }, ...names.map((_, i) =>
      el('li', { class: i < at ? 'apg-done' : i === at ? 'apg-on' : '', ...(i === at ? { 'aria-current': 'step' } : {}) }))) as HTMLElement;
  };
  const tile = (): HTMLElement => el('div', { class: 'apg-tile', 'aria-hidden': 'true', text: wsInitial(o.gate.workspace?.name) }) as HTMLElement;
  const title = (text: string): HTMLElement => el('h2', { class: 'apg-title', id: 'apg-title', text }) as HTMLElement;
  const line = (cls: string, ...kids: unknown[]): HTMLElement => el('p', { class: cls }, ...kids) as HTMLElement;
  /** 글 안의 작은 링크 — 단추다(주소가 없다). */
  const link = (text: string, act: string, run: () => void): HTMLElement => el('button', { class: 'apg-a', type: 'button', text, 'data-act': act, onclick: run }) as HTMLElement;
  /** «브라우저에서 사용» — 모달을 닫고 뒤 화면을 푼다. 이 탭 세션 동안은 다시 잠그지 않는다. 서버의 문 상태 · 자리는 그대로다. */
  const useWeb = (): void => { if (gone) return; markWebChosen(tabStore()); destroy(); o.onUnlock?.('web'); };
  //  걸음을 옮기면 «앱이 열렸나» 를 보던 것도 그만 본다(옮긴 뒤에 «열리지 않았나요» 가 뒤늦게 뜨지 않게) — 열렸다면 문 상태 읽기가 알아챈다.
  const go = (next: GateStep): void => { tryOff?.(); trying = false; launchMiss = false; step = next; save(step); paint(); };

  /**
   * 초대 — 한 줄 칸에 주소를 적고 Enter(또는 쉼표 · 띄어쓰기)를 누르면 칩 하나가 된다(#6173 2026-12-13 공동창업자
   *  «여러 명 초대할 때 어떻게 써야 하는지 — 너무 넓고 광활한 텍스트 입력칸이라 감이 안 옴»). 여러 주소를 붙여 넣으면 한꺼번에 칩이 된다.
   *  칩은 그 자리에서 판정한다(lib addInviteChips — 모양 아님 · 내 주소). 보내는 요청과 몸통은 종전 그대로다(주소마다 한 번).
   */
  function paintInvite(): HTMLElement[] {
    const ws = o.gate.workspace;
    const mine = (state.me as { email?: string } | null)?.email;
    let chips: InviteChip[] = [];
    const input = el('input', { class: 'apg-chip-in', type: 'text', inputmode: 'email', autocomplete: 'off', spellcheck: 'false', 'aria-label': AG_COPY.inviteInputLabel, 'data-autofocus': '' }) as HTMLInputElement;
    const list = el('ul', { class: 'apg-chip-list', 'aria-label': AG_COPY.inviteListLabel }) as HTMLElement;
    const field = el('div', { class: 'apg-chips' }, list, input) as HTMLElement;
    const hint = el('p', { class: 'apg-hint', text: AG_COPY.inviteHint }) as HTMLElement;
    const note = el('p', { class: 'apg-note', 'aria-live': 'polite' }) as HTMLElement;
    const sent = el('ul', { class: 'apg-sent' }) as HTMLElement;
    const send = el('button', { class: 'btn btn-primary', type: 'button', text: AG_COPY.inviteGo }) as HTMLButtonElement;
    const skip = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.inviteSkip }) as HTMLButtonElement;
    //  보낸 뒤에는 [다음] 이 주 단추가 되어 오른쪽에 선다(주 단추는 늘 오른쪽).
    const acts = el('div', { class: 'apg-acts' }, skip, send) as HTMLElement;
    let sentAny = false; let confirmed = false;
    /** 칩 줄 아래 한 줄 — 빨간 칩(모양 아님)이 있으면 그 주소를, 내 주소가 섞였으면 그 말을. 없으면 비운다. */
    const judge = (): void => {
      const bad = chips.filter((c) => c.kind === 'bad').map((c) => c.email);
      note.textContent = bad.length ? AG_COPY.inviteBad(bad) : chips.some((c) => c.kind === 'self') ? AG_COPY.inviteSelf : '';
    };
    const drawChips = (): void => {
      list.replaceChildren(...chips.map((c) => el('li', { class: 'apg-chip' + (c.kind === 'bad' ? ' apg-chip-bad' : c.kind === 'self' ? ' apg-chip-self' : ''), 'data-kind': c.kind,
        ...(c.kind === 'bad' ? { title: AG_COPY.inviteChipBad } : c.kind === 'self' ? { title: AG_COPY.inviteChipSelf } : {}) },
        el('span', { class: 'apg-chip-t', text: c.email }),
        el('button', { class: 'apg-chip-x', type: 'button', 'aria-label': AG_COPY.inviteRemove(c.email), glyph: '×', onclick: (e: Event) => {
          e.stopPropagation();
          chips = chips.filter((x) => x.email !== c.email); drawChips(); judge(); input.focus();
        } }))));
      input.placeholder = chips.length ? AG_COPY.inviteMore : 'name@company.com';
    };
    /** 칸의 글을 칩으로 — final 이면 남은 글까지(Enter · 칸을 떠남 · 붙여 넣기 · 보내기), 아니면 나누는 글자 앞까지만. */
    const commit = (final: boolean, text = input.value): void => {
      const { done, rest } = splitInviteDraft(text, final);
      input.value = rest;
      if (!done.length) return;
      chips = addInviteChips(chips, done, mine);
      drawChips(); judge();
    };
    input.addEventListener('input', () => { if (/[\s,;]/.test(input.value)) commit(false); });
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.isComposing) return;   // 한글 조합 중의 Enter 는 글자를 끝낼 뿐이다
      if (e.key === 'Enter') { e.preventDefault(); commit(true); return; }
      if (e.key === 'Backspace' && !input.value && chips.length) { e.preventDefault(); chips = chips.slice(0, -1); drawChips(); judge(); }
    });
    input.addEventListener('paste', (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text') ?? '';
      if (!/[\s,;]/.test(text.trim())) return;   // 주소 하나면 칸에 그대로 붙인다(사람이 Enter 로 마저 넣는다)
      e.preventDefault();
      commit(true, input.value + ' ' + text);
    });
    input.addEventListener('blur', () => commit(true));
    field.addEventListener('mousedown', (e: MouseEvent) => { if (e.target === field || e.target === list) { e.preventDefault(); input.focus(); } });
    drawChips();
    skip.onclick = () => go(nextGateStep('invite'));
    send.onclick = async () => {
      commit(true);
      const p = parseInviteEmails(chips.map((c) => c.email).join(' '), mine);
      if (p.bad.length) { note.textContent = AG_COPY.inviteBad(p.bad); return; }
      if (p.self && !p.ok.length) { note.textContent = AG_COPY.inviteSelf; return; }
      if (!p.ok.length) { note.textContent = AG_COPY.inviteEmpty; input.focus(); return; }
      if (!ws) { note.textContent = AG_COPY.inviteNoWs; return; }
      //  개인 → 팀은 되돌릴 수 없다 — 첫 초대 한 번만 확인한다(구성원 창 ws-people.ts 의 확인과 같은 글 · 원준 2026-09-09).
      if (!confirmed) {
        const kind = await api('/api/ui/me/workspaces/people?slug=' + encodeURIComponent(ws.id)).then((d: any) => d?.kind_effective).catch(() => null);
        if (kind === 'personal') {
          const ok = await confirmDialog({
            title: `'${ws.name}' 에 다른 사람을 초대하면 팀 워크스페이스가 됩니다`,
            lines: [
              `${p.ok.join(', ')} 님이 초대를 수락하면 이 워크스페이스는 팀 워크스페이스가 되고, 여기 있는 자료·프로젝트를 초대받은 사람이 볼 수 있습니다.`,
              '한 번 공유하면 그분이 본 것은 되돌릴 수 없어요.',
            ],
            confirmText: '초대 메일 보내기', cancelText: '그만두기', danger: true });
          if (!ok) return;
        }
        confirmed = true;
      }
      send.disabled = true; skip.disabled = true; note.textContent = AG_COPY.inviteSending;
      const failed: string[] = [];
      let allMailed = true;
      for (const email of p.ok) {
        try {
          const r: any = await api('/api/ui/me/workspaces/invite', { method: 'POST', body: JSON.stringify({ slug: ws.id, email, role: 'member' }) });
          const mailed = r?.invite?.delivery === 'email';
          if (!mailed) allMailed = false;
          //  메일이 못 나갔으면 링크를 그대로 보여 준다 — «보냈다» 고 말하지 않는다(우리가 안 보냈다).
          sent.appendChild(el('li', {}, el('b', { text: email }), el('span', { text: mailed ? ': 초대 메일을 보냈습니다' : ': 메일을 보내지 못했습니다. 아래 링크를 직접 전달하세요.' }),
            !mailed && r?.invite?.url ? el('code', { class: 'apg-link', text: String(r.invite.url) }) : null));
          sentAny = true;
        } catch (e: any) { failed.push(`${email} — ${e?.message || e}`); }
      }
      send.disabled = false; skip.disabled = false;
      //  (#6205 원준 2026-12-14 «깜빡하고 똑같은 창이 또 뜨는데 어색함») 모두 메일로 나갔으면 이 창에 머물지 않는다 —
      //  알림 한 줄을 띄우고 다음 단계로 간다. 메일이 못 나간 주소(링크를 직접 전해야 함)나 실패가 있을 때만 남아서 보여 준다.
      if (!failed.length && allMailed) { toast(AG_COPY.inviteDone(p.ok.length)); go(nextGateStep('invite')); return; }
      //  보낸 칩은 걷고 못 보낸 칩만 남긴다(다시 보낼 수 있게). 내 주소 칩도 걷는다 — 보내지 않는다고 이미 말했다.
      if (sentAny) { chips = chips.filter((c) => c.kind === 'ok' && failed.some((f) => f.startsWith(c.email + ' '))); drawChips(); skip.textContent = AG_COPY.inviteNext; skip.className = 'btn btn-primary'; send.className = 'btn btn-ghost'; acts.appendChild(skip); }
      note.textContent = failed.length ? AG_COPY.inviteFailed(failed) : '';
    };
    return [tile(), title(AG_COPY.inviteTitle), line('apg-body', AG_COPY.inviteBody), field, hint, note, sent, acts];
  }


  function paintGet(): HTMLElement[] {
    const os = desktopOs();
    const can = os === 'mac' || os === 'win';
    const get = el('button', { class: 'btn btn-primary apg-get', type: 'button', text: can ? AG_COPY.getGo : AG_COPY.getGoOther, 'data-act': 'get' }) as HTMLButtonElement;
    //  윈도우(도우미)는 받는 중 고리를 거치지 않고 곧장 설치 안내(«다운로드 완료» 그림)로 — lib afterGetStep(#6173).
    get.onclick = () => { startDownload(); go(afterGetStep(way)); };
    const say = can ? line('apg-body', el('b', { text: AG_COPY.getGo }), AG_COPY.getTail) : line('apg-body', AG_COPY.getNoDevice);
    //  이미 설치한 사람은 받지 않고 곧장 연다 · 앱을 못 쓰는 자리에서는 브라우저로 — 여는 주소가 없으면 그 링크는 없다.
    const web = link(AG_COPY.getWeb, 'web', useWeb);
    //  (원준 2026-12-22 «브라우저에서 사용 저거 있어도 돼?») 팀 온보딩은 앱을 열 길이 있으면 이 얼굴에 브라우저 링크를 두지 않는다 — 처음 설정은 앱에서만 이어진다.
    //   눌러도 앱이 열리지 않은 사람(launchMiss)에게만 그 링크가 다시 선다 — 앱을 끝내 못 쓰는 사람이 갇히지 않게. 일반 워크스페이스는 늘 둔다.
    const alt = canLaunch()
      ? line('apg-sub', AG_COPY.getHave, link(AG_COPY.getOpen, 'open', () => launch()), ...(!team || launchMiss ? [' · ', web] : []))
      : line('apg-sub', AG_COPY.getCant, web);
    if (!team) return [tile(), title(gateTitle(o.gate.workspace?.name)), say, el('div', { class: 'apg-acts' }, get) as HTMLElement, alt, missLine()].filter(Boolean) as HTMLElement[];
    //  (#6584) 팀 온보딩 — 워크스페이스 이름 타일 + «○○ 시작» 대신 리브 얼굴과 앱을 받아야 하는 까닭 세 가지를 보인다. 받을 수 없는 기기에서는 종전 한 줄(getNoDevice)을 그대로 둔다.
    const face = el('img', { class: 'apg-liv', src: 'media/liv-mascot.webp', alt: '', width: '96', height: '96', draggable: 'false' }) as HTMLImageElement;
    face.onerror = () => { face.replaceWith(tile()); };
    const logo = (k: string): HTMLElement => { const n = el('span', { class: 'apg-why-lg' }) as HTMLElement; if (k === 'slack') n.append(svcLogo('slack') as Node); else n.innerHTML = AI_LOGO[k] ?? ''; return n; };
    const why = el('div', { class: 'apg-whyb' }, el('p', { class: 'apg-why-t', text: AG_COPY.getWhyRowsT }), el('ul', { class: 'apg-why' }, ...AG_COPY.getWhy.map(([ics, t]) =>
      el('li', {}, el('i', { class: 'apg-why-ics', 'aria-hidden': 'true' }, ...ics.map(logo)), el('b', { text: t }))))) as HTMLElement;
    return [face, title(AG_COPY.getWhyT), can ? null : say, can ? why : null, el('div', { class: 'apg-acts' }, get) as HTMLElement, alt, missLine()].filter(Boolean) as HTMLElement[];
  }

  /* ── 받는 중 ── */
  function paintRecv(): HTMLElement[] {
    const os = desktopOs();
    const ring = ringNode(team);
    const head = title(AG_COPY.recvTitle);
    const say = el('p', { class: 'apg-note apg-dl-say', 'aria-live': 'polite' }) as HTMLElement;
    const again = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.recvAgain, 'data-act': 'again' }) as HTMLButtonElement;
    const next = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.recvNext, 'data-act': 'next', onclick: () => go('install') }) as HTMLButtonElement;
    const show = (face: DlFace): void => {
      ring.set(face);
      head.textContent = face.kind === 'done' ? AG_COPY.recvDoneTitle : AG_COPY.recvTitle;
      say.textContent = face.kind === 'waiting' ? AG_COPY.recvWaiting : face.kind === 'blind' ? AG_COPY.recvBlind : face.kind === 'stopped' ? AG_COPY.recvStoppedSay : '';
      //  끝을 모르거나 다 받았으면 [다음] 이 앞에 선다 — 모르면 사람이 직접 넘어간다(다 받았으면 곧 저절로 넘어간다). 멈췄으면 [다시 받기] 가 앞에 선다.
      //  다 받았을 때 고리 아래에는 아무 말도 두지 않는다 — 고리의 «100% · 완료» 와 제목이 이미 말한다(2026-12-09 원준).
      next.className = face.kind === 'blind' || face.kind === 'done' ? 'btn btn-primary' : 'btn btn-ghost';
      again.className = face.kind === 'stopped' ? 'btn btn-primary' : 'btn btn-ghost';
    };
    const gen = ++recvGen;
    const advance = (mark: DlMark | null): void => {
      dlT = setTimeout(() => { if (!gone && !opened && step === 'recv' && dl === mark) go('install'); }, o.doneAdvanceMs ?? DL_DONE_ADVANCE_MS);
    };
    /** 중계 길 — 계정 서버에 받은 양을 묻는다. 끝을 말하면(다 받음 · 끊김 · 원본으로 돌림) 묻기를 멈춘다. */
    let lastKind = '';
    let lastAsk = 0;
    const tick = async (mark: DlMark & { pid: string }, progress: string): Promise<void> => {
      if (gone || step !== 'recv' || dl !== mark || gen !== recvGen) return;
      const again = (): void => { dlT = setTimeout(() => { void tick(mark, progress); }, o.progressEveryMs ?? 700); };
      if (Date.now() - mark.at > DL_ASK_MAX_MS) { show({ kind: 'blind' }); return; }
      //  한참 모르는 동안(blind)은 띄엄띄엄 묻는다 — 늦게라도 잡히면 받은 양으로 바뀐다.
      if (lastKind === 'blind' && Date.now() - lastAsk < DL_SLOW_ASK_MS) { again(); return; }
      lastAsk = Date.now();
      const p = await readProgress(`${progress}?pid=${encodeURIComponent(mark.pid)}`);
      if (gone || step !== 'recv' || dl !== mark || gen !== recvGen) return;
      const face = dlFace(p, Date.now() - mark.at);
      lastKind = face.kind;
      show(face);
      if (!dlFinal(p)) { again(); return; }
      if (face.kind === 'done') advance(mark);
    };
    /** 도우미 · 원본 길 — 누른 뒤 지난 시간으로 얼굴을 정한다. 윈도우면 «다 받았다» 를 잠깐 보인 뒤 설치 안내로. */
    //  minAt — 기다림 타이머가 울렸으면 그만큼은 지난 것으로 본다(시계가 뒤로 가거나 멈춰도 «받는 중» 에 갇히지 않는다).
    const watch = (minAt = 0): void => {
      stopDl();
      const mark = dl;
      if (mark?.pid && o.gate.download) {
        lastKind = ''; lastAsk = 0;
        show({ kind: 'waiting' });
        void tick(mark as DlMark & { pid: string }, o.gate.download.progress);
        return;
      }
      const readyMs = o.helperReadyMs ?? HELPER_READY_MS;
      const at = Math.max(minAt, mark ? Date.now() - mark.at : readyMs);
      const face = dlFaceFor(os, at, readyMs);
      show(face);
      if (face.kind === 'waiting') { dlT = setTimeout(() => watch(readyMs), Math.max(50, readyMs - at)); return; }
      if (face.kind === 'done') advance(mark);
    };
    again.onclick = () => { startDownload(); watch(); };
    watch();
    if (!team) {
      const dlBox = el('section', { class: 'apg-dl', 'aria-label': '내려받기' }, ring.node, say) as HTMLElement;
      return [head, dlBox, el('div', { class: 'apg-acts' }, again, next) as HTMLElement, noticeBack()].filter(Boolean) as HTMLElement[];
    }
    //  (원준 2026-12-22) 팀 온보딩 — 받는 동안 리브 소개를 한 장씩 넘겨 보이고, 받은 양은 맨 아래 직선 막대 하나로 둔다.
    const tour = tourNode(() => !gone && step === 'recv' && gen === recvGen, o.tourEveryMs ?? TOUR_EVERY_MS);
    const left = el('section', { class: 'apg-dl', 'aria-label': '내려받기' }, head, ring.node, say) as HTMLElement;
    return [tour, left, el('div', { class: 'apg-acts' }, again, next) as HTMLElement, noticeBack()].filter(Boolean) as HTMLElement[];
  }

  /**
   * 앱을 연다 — 이 탭을 «바로 열기» 주소로 보낸다(계정 서버가 앱 주소로 돌려보낸다 · 화면은 그대로 남는다).
   *  «여는 중» 장면으로는 앱이 열린 기색이 있을 때만 넘어간다 — 브라우저가 앱을 열거나 «열까요?» 를 물으면 이 창이 초점을 잃는다.
   *  기다려도 그대로면 그 자리에 남아 말한다(launchMiss). 옛 길(«앱에서 열기» 화면)은 이 화면을 떠나므로 종전대로 곧장 넘긴다.
   */
  const launch = (): void => {
    const url = o.gate.launch_url || o.gate.open_url;
    if (!url || trying || gone) return;
    fastUntil = Date.now() + 120_000;
    schedulePoll(1500);
    bgUploadLeaveOnce();   // 앱 주소로 가는 이동은 탭을 떠나는 것이 아니다 — 올리는 중이어도 묻지 않는다
    if (!o.gate.launch_url) {
      step = 'handoff'; launchMiss = false;
      save('handoff', true);   // 곧 이 화면을 떠난다 — 끝까지 가게 keepalive
      paint();
      goTo(url);
      return;
    }
    trying = true; launchMiss = false;
    paint();
    let waitT: ReturnType<typeof setTimeout> | null = null;
    const onAway = (): void => settle(true);
    const onHide = (): void => { if (document.visibilityState === 'hidden') settle(true); };
    const off = (): void => { if (waitT) clearTimeout(waitT); waitT = null; window.removeEventListener('blur', onAway); document.removeEventListener('visibilitychange', onHide); tryOff = null; };
    function settle(seen: boolean): void {
      if (!trying) return;
      off(); trying = false;
      if (gone || opened) return;
      if (seen) { step = 'handoff'; save('handoff'); } else launchMiss = true;
      paint();
    }
    tryOff = off;
    window.addEventListener('blur', onAway);
    document.addEventListener('visibilitychange', onHide);
    waitT = setTimeout(() => settle(false), o.launchWaitMs ?? 3000);
    goTo(url);
  };
  const canLaunch = (): boolean => !!(o.gate.launch_url || o.gate.open_url);

  /** 맥의 «설치 창» 그림 — 앱 아이콘을 Applications 폴더로. 말로 풀지 않고 사람이 곧 볼 창을 그대로 보인다. */
  function dmgArt(): HTMLElement {
    const t = (x: number, y: number, cls: string, text: string): SVGElement => { const n = sv('text', { x: String(x), y: String(y), class: cls, 'text-anchor': 'middle' }) as SVGElement; n.textContent = text; return n; };
    return el('div', { class: 'apg-art', 'data-art': 'dmg', role: 'img', 'aria-label': 'Lively 아이콘을 Applications 폴더로 끌어다 놓는 설치 창' },
      sv('svg', { viewBox: '0 0 360 168', 'aria-hidden': 'true' },
        sv('rect', { class: 'apg-art-win', x: '0.5', y: '0.5', width: '359', height: '167', rx: '12' }),
        sv('circle', { class: 'apg-art-dot', cx: '18', cy: '15', r: '4' }), sv('circle', { class: 'apg-art-dot', cx: '32', cy: '15', r: '4' }), sv('circle', { class: 'apg-art-dot', cx: '46', cy: '15', r: '4' }),
        t(180, 19, 'apg-art-cap', 'Lively'),
        //  앱 아이콘은 실제 라이블리 아이콘이다 — 초록 바탕에 흰 링(desktop/tools-gen-icon.mjs appIcon · 로그인 창의 로고와 같은 비율).
        sv('rect', { class: 'apg-art-app', x: '70', y: '50', width: '64', height: '64', rx: '16' }), sv('circle', { class: 'apg-art-ring', cx: '102', cy: '82', r: '15.1' }),
        sv('path', { class: 'apg-art-arrow', d: 'M152 82 H204 M196 74 L204 82 L196 90' }),
        sv('path', { class: 'apg-art-dir', d: 'M226 62a6 6 0 0 1 6-6h17l8 8h27a6 6 0 0 1 6 6v36a6 6 0 0 1-6 6h-52a6 6 0 0 1-6-6z' }),
        t(102, 138, 'apg-art-name', 'Lively'), t(258, 138, 'apg-art-name', 'Applications'))) as HTMLElement;
  }

  /**
   * 윈도우의 «받은 파일» 그림 — 브라우저 오른쪽 위 다운로드 단추와, 그 아래 펼친 목록의 Lively-Setup 파일 한 줄.
   *  웹 화면은 받은 파일을 대신 열 수 없다(브라우저가 막는다) — 그래서 사람이 곧 누를 자리를 그대로 보인다(크롬 · 엣지 모두 오른쪽 위).
   *  파일 아이콘은 실제 라이블리 아이콘(맥 그림과 같은 비율)이다. 판 번호는 붙이지 않는다(받은 파일 이름은 Lively-Setup-<판>.exe).
   */
  function dlArt(): HTMLElement {
    const t = (x: number, y: number, cls: string, text: string): SVGElement => { const n = sv('text', { x: String(x), y: String(y), class: cls }) as SVGElement; n.textContent = text; return n; };
    return el('div', { class: 'apg-art', 'data-art': 'dl', role: 'img', 'aria-label': '브라우저 오른쪽 위 다운로드 목록에 받은 Lively-Setup 파일이 있는 모습' },
      sv('svg', { viewBox: '0 0 360 168', 'aria-hidden': 'true' },
        sv('rect', { class: 'apg-art-win', x: '0.5', y: '0.5', width: '359', height: '167', rx: '12' }),
        sv('rect', { class: 'apg-art-addr', x: '14', y: '12', width: '236', height: '22', rx: '11' }),
        sv('circle', { class: 'apg-art-dot', cx: '270', cy: '23', r: '4' }), sv('circle', { class: 'apg-art-dot', cx: '290', cy: '23', r: '4' }),
        //  다운로드 단추 — 눌린 꼴(목록이 펼쳐져 있다)
        sv('circle', { class: 'apg-art-dlbtn', cx: '326', cy: '23', r: '14' }),
        sv('path', { class: 'apg-art-dlico', d: 'M326 15.5v11M321.5 22.5l4.5 4.5 4.5-4.5M319.5 31h13' }),
        sv('rect', { class: 'apg-art-pop', x: '110.5', y: '44.5', width: '239', height: '113', rx: '10' }),
        t(126, 66, 'apg-art-cap', '다운로드'),
        sv('rect', { class: 'apg-art-row', x: '118', y: '78', width: '224', height: '66', rx: '8' }),
        sv('rect', { class: 'apg-art-app', x: '132', y: '93', width: '36', height: '36', rx: '9' }), sv('circle', { class: 'apg-art-ring apg-art-ring-s', cx: '150', cy: '111', r: '8.5' }),
        t(182, 107, 'apg-art-name', 'Lively-Setup.exe'), t(182, 127, 'apg-art-open', '파일 열기'))) as HTMLElement;
  }
  /**
   * 윈도우의 «설치 도우미» 그림(#6173) — 받은 Lively-Setup 파일을 열면 뜨는 작은 창(desktop/installer-helper/Program.cs SetupForm)을 그대로 닮게:
   *  창 제목 «라이블리 설치» · 굵은 머리 «라이블리를 설치하고 있어요» · 상태 줄(받는 양) · 진행 막대 · [취소].
   *  받는 양은 그 창이 보이는 꼴(MB 는 1024² 로 센다 — Messages.Megabytes)로, 2026-12 설치 파일 108,340,904바이트 = 103MB 기준이다.
   *  판 번호는 붙이지 않는다(그 창에는 «최신 버전(0.1.448)» 처럼 판이 보이지만 그림은 판마다 바꾸지 않는다).
   */
  function helperArt(): HTMLElement {
    const t = (x: number, y: number, cls: string, text: string, anchor = 'start'): SVGElement => { const n = sv('text', { x: String(x), y: String(y), class: cls, 'text-anchor': anchor }) as SVGElement; n.textContent = text; return n; };
    return el('div', { class: 'apg-art', 'data-art': 'helper', role: 'img', 'aria-label': '설치 도우미 창이 앱 설치 파일(약 100MB)을 받고 있는 모습' },
      sv('svg', { viewBox: '0 0 360 132', 'aria-hidden': 'true' },
        //  창 — 몸은 흰 바탕, 제목 줄(위 32px)은 옅은 바탕
        sv('rect', { class: 'apg-art-pop', x: '0.5', y: '0.5', width: '359', height: '131', rx: '10' }),
        sv('path', { class: 'apg-art-win', d: 'M0.5 31.5V10.5a10 10 0 0 1 10-10h339a10 10 0 0 1 10 10v21z' }),
        //  창 제목 줄 — 왼쪽에 작은 앱 아이콘과 제목, 오른쪽 끝에 닫기(×)
        sv('rect', { class: 'apg-art-app', x: '12', y: '9', width: '14', height: '14', rx: '4' }), sv('circle', { class: 'apg-art-ring apg-art-ring-xs', cx: '19', cy: '16', r: '3.3' }),
        t(34, 20, 'apg-art-cap', '라이블리 설치'),
        sv('path', { class: 'apg-art-x', d: 'M338 12l8 8M346 12l-8 8' }),
        t(18, 56, 'apg-art-head', '라이블리를 설치하고 있어요'),
        t(18, 76, 'apg-art-stat', '설치 파일을 받고 있어요. 45% (46MB / 103MB)'),
        sv('rect', { class: 'apg-art-track', x: '18', y: '86', width: '324', height: '8', rx: '4' }),
        sv('rect', { class: 'apg-art-fill', x: '18', y: '86', width: '146', height: '8', rx: '4' }),
        sv('rect', { class: 'apg-art-btn', x: '286.5', y: '104.5', width: '56', height: '20', rx: '5' }),
        t(314.5, 118, 'apg-art-btnt', '취소', 'middle'))) as HTMLElement;
  }
  /** 다 받았다는 표시 — 초록 동그라미 속 체크. */
  const doneMark = (): HTMLElement => el('div', { class: 'apg-done-mark', 'aria-hidden': 'true' },
    sv('svg', { viewBox: '0 0 24 24' }, sv('path', { d: 'M6.5 12.5l3.8 3.8 7.2-8' }))) as HTMLElement;

  /** (#6543) 안내 창에서 연 문 — 쓰던 화면으로 돌아가는 한 줄. 부팅의 문이면 null(그 문은 받기 장면에 «브라우저에서 사용» 이 있다). */
  //   첫 초점은 받지 않는다(data-no-autofocus) — 받는 중 · 설치 안내는 주 단추가 없어 이 링크가 첫 링크가 되는데,
  //   거기 서면 Enter 한 번에 가이드가 닫힌다.
  const noticeBack = (): HTMLElement | null => {
    if (!fromNotice) return null;
    const a = link(AG_COPY.noticeBack, 'web', useWeb); a.dataset.noAutofocus = '';
    return line('apg-sub', a);
  };
  /** 눌렀는데 앱이 열린 기색이 없었다 — 그 자리에 한 줄. 없으면 null. */
  const missLine = (): HTMLElement | null => (launchMiss ? el('p', { class: 'apg-note apg-miss', role: 'status', text: AG_COPY.launchMiss }) as HTMLElement : null);

  /**
   * 설치 안내 — 머리는 «다운로드 완료»(이 화면이 설치 파일을 받은 맥 · 윈도우), 가운데는 받은 파일을 여는 그림과 두 걸음.
   *  [라이블리 열기] 는 보조 단추다 — 설치를 끝내야 열 앱이 있다. 주 단추(파란 상자)로 세우면 사람은 받은 파일 대신 그것부터 누른다
   *  (2026-12-12 원준). 초점은 제목에 둔다 — 그 단추에 두면 초점 테두리가 파랗게 둘려 다시 그것부터 눈에 띈다. Tab 한 번이면 그 단추다.
   */
  function paintInstall(): HTMLElement[] {
    const os = desktopOs();
    const done = installDone(os);
    const art = installArt(os);
    //  걸음마다 그 걸음의 그림(윈도우 — 1 다운로드 목록 · 2 설치 도우미 창, #6173). 그림은 글 칸 아래에 선다.
    const stepArt = (i: number): HTMLElement | null => { const a = installStepArt(os, i); return a === 'dl' ? dlArt() : a === 'helper' ? helperArt() : null; };
    const list = el('ol', { class: 'apg-next' }, ...installSteps(os).map((x, i) =>
      el('li', {}, el('span', { class: 'apg-next-n', 'aria-hidden': 'true', text: String(i + 1) }), el('span', { class: 'apg-next-t', text: x.t }), stepArt(i)))) as HTMLElement;
    const open = el('button', { class: 'btn btn-ghost', type: 'button', text: trying ? AG_COPY.launching : AG_COPY.installOpen, 'data-act': 'open', onclick: () => launch() }) as HTMLButtonElement;
    open.disabled = !canLaunch() || trying;
    const again = link(AG_COPY.installAgain, 'again', () => { startDownload(); go(afterGetStep(way)); });
    const head = title(done ? AG_COPY.installDoneTitle : AG_COPY.installTitle);
    head.tabIndex = -1; head.dataset.focus = '';
    return [done ? doneMark() : null, head, art === 'dmg' ? dmgArt() : null, list,
      el('div', { class: 'apg-acts' }, open) as HTMLElement, missLine(), line('apg-sub', AG_COPY.installLost, again), noticeBack()].filter(Boolean) as HTMLElement[];
  }

  /** 앱을 여는 중 — 슬랙의 그 화면 그대로: 브라우저가 띄운 묻는 창의 단추를 누르라고만 말하고, 안 될 때의 길을 작게 둔다. */
  function paintHandoff(): HTMLElement[] {
    const open = link(AG_COPY.handOpen, 'open', () => launch()) as HTMLButtonElement;
    open.disabled = !canLaunch() || trying;
    return [tile(), title(gateTitle(o.gate.workspace?.name)),
      line('apg-body', el('b', { text: AG_COPY.handAsk }), AG_COPY.handTail),
      line('apg-sub', AG_COPY.handTrouble, open, ' · ', link(AG_COPY.handBack, 'install', () => go('install')), ' · ', link(AG_COPY.handWeb, 'web', useWeb)),
      missLine()].filter(Boolean) as HTMLElement[];
  }

  /** 앱으로 들어온 것을 봤다 — 앱에서 이어 쓰라고 말하고, 브라우저에서 계속 쓰는 길은 작게 둔다. 누르면 풀린다. */
  //  2026-12-09 원준 «닫기 버튼 만들어 주고, 아무것도 안 누르면 10초 뒤에 자동으로 닫기 · 카운트다운 · 그 브라우저 탭만».
  //   window.close() 는 이 탭만 닫는다. 브라우저는 스크립트가 연 탭이거나 기록이 한 칸인 탭만 닫게 해 준다 — 못 닫았으면 단축키를 알려 준다.
  function paintOpened(): HTMLElement[] {
    const say = el('p', { class: 'apg-body apg-count', 'aria-live': 'polite' }) as HTMLElement;
    const close = el('button', { class: 'btn btn-primary', type: 'button', text: AG_COPY.openedClose, 'data-act': 'close' }) as HTMLButtonElement;
    const tryClose = (): void => {
      stopCount();
      try { window.close(); } catch (_) { /* 막힌 문맥 */ }
      //  닫혔으면 이 줄은 돌지 않는다. 남아 있으면 브라우저가 막은 것이다.
      setTimeout(() => { if (gone || window.closed) return; say.textContent = AG_COPY.openedCant(desktopOs() !== 'win'); close.disabled = true; }, 400);
    };
    const count = (): void => {
      stopCount();
      let left = Math.max(1, Math.round((o.closeAfterMs ?? 10_000) / 1000));
      say.textContent = AG_COPY.openedCount(left);
      countT = setInterval(() => {
        left -= 1;
        if (left <= 0) { tryClose(); return; }
        say.textContent = AG_COPY.openedCount(left);
      }, o.closeTickMs ?? 1000);
    };
    close.onclick = () => tryClose();
    count();
    return [tile(), title(AG_COPY.openedTitle), say, el('div', { class: 'apg-acts' }, close) as HTMLElement,
      line('apg-sub', link(AG_COPY.openedWeb, 'web', () => { destroy(); o.onUnlock?.('opened'); }))];
  }

  function paint(): void {
    if (step !== 'recv') stopDl();
    stopCount();
    card.replaceChildren();
    card.dataset.step = opened ? 'opened' : step;
    const body = opened ? paintOpened()
      : step === 'invite' ? paintInvite() : step === 'get' ? paintGet() : step === 'recv' ? paintRecv() : step === 'install' ? paintInstall() : paintHandoff();
    for (const n of body) if (n) card.appendChild(n);
    card.appendChild(dots());
    back.setAttribute('aria-labelledby', 'apg-title');
    //  초점 — 앞에 선 단추, 없으면(여는 중 · 열림) 첫 링크.
    //   설치 안내는 주 단추가 없다 — 초점을 받을 자리(제목)에 data-focus 를 단다.
    //   그것도 없으면(받는 중 — 두 단추가 다 보조다) 제목 — 초점이 갈 곳 없이 몸으로 빠지지 않게.
    //   초대는 주소 칸이 먼저다(#6173) — 적을 곳에 커서가 있어야 «어디에 쓰지» 를 묻지 않는다.
    let target = (card.querySelector('[data-autofocus]') ?? card.querySelector('.btn-primary:not([disabled])') ?? card.querySelector('[data-focus]:not([disabled])') ?? card.querySelector('.apg-a:not([disabled]):not([data-no-autofocus])')) as HTMLElement | null;
    if (!target) { target = card.querySelector<HTMLElement>('.apg-title'); if (target) { target.tabIndex = -1; target.dataset.focus = ''; } }
    target?.focus({ preventScroll: true });
  }
  //  받는 중인데 이 탭이 시작한 받기가 없다(다른 탭 · 새 창에서 이어 열었다) — 받은 양을 알 길이 없으니 설치 안내부터 선다.
  //   윈도우는 받는 중 장면이 없다(#6173 — 도우미는 누르는 순간 받아진다) — 옛 자리 · 새로고침이어도 설치 안내에 선다.
  //  (#6543) 안내 창의 [앱 받기] — 연 순간이 곧 누른 순간이다(그 클릭 안에서 불렸다). 받기를 시작하고 그 다음 장면부터 선다.
  if (fromNotice) { startDownload(); step = afterGetStep(way); }
  if (step === 'recv' && (!dl || afterGetStep(way) !== 'recv')) step = 'install';
  paint();

  //  앱으로 한 번 들어오면 계정 서버가 문을 닫는다 — 그걸 보고 «앱에서 열렸습니다» 로 바뀐다(브라우저를 새로 고치지 않아도).
  //   [라이블리 열기] 를 누른 뒤 2분 동안은 자주(2초) 묻는다 — 사람이 앱이 열리는 것을 보고 있는 동안이다.
  function schedulePoll(ms?: number): void {
    if (gone || opened || fromNotice) return;
    if (pollT) clearTimeout(pollT);
    pollT = setTimeout(() => {
      pollT = null;
      if (gone || opened) return;
      if (document.visibilityState === 'hidden' && Date.now() > fastUntil) { schedulePoll(); return; }
      void fetchAppGate().then((g) => {
        if (gone || opened) return;
        if (g.state === 'done') {
          opened = true; paint(); return;
        }
        schedulePoll();
      });
    }, ms ?? (Date.now() < fastUntil ? 2000 : 8000));
  }
  schedulePoll();
  return { destroy };
}

/**
 * (#6543) 중앙 컴퓨터 안내 창의 [앱 받기] — 앱 문을 «받기를 누른 바로 다음» 장면부터 연다(받기도 이 안에서 시작한다).
 *  ⚠ 사람이 누른 클릭 안에서 **동기로** 불러야 한다(받기는 사용자 제스처 안에서만 열린다). gate 는 미리 읽어 둔 문 상태,
 *   download 도 미리 만들어 둔 받기(desktop-download desktopDownloader — 누른 순간에 주소를 물으면 제스처가 풀린다).
 *  부팅의 문과 같은 잠금(셸 뿌리 inert)을 쓴다. 문 상태가 없으면(셀프호스트 · 못 읽음) 열지 않고 null.
 */
export function openAppGateFromNotice(gate: AppGate, download?: () => void): { destroy(): void } | null {
  if (gate.state == null) return null;
  const root = document.getElementById('v2-root');
  return startAppGate({
    gate, plan: { mode: 'web-lock', step: 'get' }, entry: 'notice', ...(download ? { download } : {}),
    shell: { lock: (on) => { root?.toggleAttribute('inert', on); root?.classList.toggle('apg-locked', on); } },
  });
}
