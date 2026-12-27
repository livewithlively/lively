// v2/run-prefs.ts — 새 세션 실행 설정의 **기억**(localStorage)과 실행 노드 규칙. run-picker.ts · session-defaults.ts 가 나눠 쓰는 잎 모듈.
//
//  ── 기억 = 클래식 '새 AI 세션' 폼과 같은 키 ──
//  lively_term_create_prefs(사용자별 → 옛 전역 키 폴백). 그 모듈(terminal/session-form.ts)을 import 하지 않는 이유:
//  v2 → terminal 방향의 런타임 의존을 만들지 않으려고(check-imports 순환 게이트). 키 규약만 공유한다.
//
//  ── 새 세션 기본값(#3778 안 C, 원준 2026-09-09) ──
//  홈·프로젝트 컴포저의 [⚙]는 **기본값 편집**이다 — 라이블리 모드·실행 승인·기록 범위. 세션마다 다르게
//  열 길은 두지 않는다(그건 클래식 폼의 몫). 종전엔 이 셋 중 자동 승인만 클래식 폼의 마지막 값이 **말없이** 따라왔고
//  (quick-session.ts), 모드는 늘 일반이었다. 이제 셋 다 여기 한 곳에서 읽고 [⚙]가 그 값을 보여 준다.
//
//  ── 실행 컴퓨터는 줄로 돌아왔다(#3778, 원준 2026-09-19) ──
//  첫 판은 실행 컴퓨터도 [⚙] 안에 넣었다(«자주 안 바꾼다» 는 가정). 실제로는 자주 바꾸는 값이라 매번 창을 여는 게
//  짐이 됐다 — 그래서 줄 맨 앞 칸으로 다시 뺐다(run-picker.ts). 값의 집(nodeDefault)과 뜻은 그대로다:
//  ''=자동(규칙) · 'central'=중앙 · 그 밖=노드 id. 기본은 여전히 **규칙**(#2172 — 켜진 내 컴퓨터 > 켜진 공유 컴퓨터 > 중앙)이고,
//  사람이 칸에서 중앙이나 특정 노드를 고른 경우만 그 값을 쓰며, 고른 노드가 꺼지면 규칙으로 돌아간다.
import { state } from '../core.js';

// 실행 노드(#869·#1744) — 서버 /terminal/config 의 cfg.nodes 그대로. harnesses = 그 PC 가 띄울 수 있는 하네스 키(미보고면 기준선).
export interface RunNode {
  id: string; name?: string; kind?: string; shared?: boolean; online?: boolean; harnesses?: string[];
  // #2172 — 기본 노드 규칙이 쓰는 두 값. mine=내 소유인가(shared 와 직교: 내 노드를 관리자가 공유로 지정할 수 있다),
  //  connectedAt=지금 연결이 붙은 시각(ms, 오프라인이면 null). 구 게이트웨이는 둘 다 안 준다 → 아래에서 폴백한다.
  mine?: boolean; connectedAt?: number | null;
  // #3833 — 그 노드에서 **지금 돌고 있는 세션 수**. 내 컴퓨터끼리 동률일 때 «내가 실제로 쓰는 곳» 을 고르는 축.
  sessions?: number;
  // #5962 — 그 PC 의 AI 가 실제로 고를 수 있는 모델(하네스 키 → 목록 · 강도). 없으면 카탈로그(lib/model-menu).
  models?: Record<string, { models: string[]; efforts: Record<string, string[]> }> | null;
  // #6237 — 그 PC 의 AI 가 로그인돼 있나(노드 보고 — 하네스 키 → 참 · 거짓, 없는 키 = 모름). null · 생략 = 모름(꺼짐 · 구 번들).
  memberProfile?: boolean;
  logins?: Record<string, boolean> | null;
  // #6314 — 실행 OS(process.platform). 세션 제목 Windows pane 제외의 근거. 구 게이트웨이는 생략.
  platform?: string | null;
  /**
   * #6707 — 내 맥·윈도우 안의 격리 실행 환경. asleep = 꺼 두었지만 고르면 켜진다(그때 online 은 참이다). hostNode = 같은 기기에서 직접 도는 노드.
   *  used = 한 번이라도 켜져서 붙은 적이 있다(처음 준비하는 중이면 거짓).
   */
  guest?: { state: string; reason?: string | null; asleep?: boolean; hostNode?: string | null; used?: boolean };
  /** #6707 — 지금 앞에 있는 컴퓨터의 격리 실행인가. 서버가 아니라 데스크톱 앱이 알려 준다(run-picker markHere). 브라우저에서는 없다. */
  here?: boolean;
}

/** 내 소유인가 — 구 게이트웨이(mine 미보고)면 '공유가 아니면 내 것'으로 본다(서버가 내 소유 ∪ 공유만 주므로 정확한 폴백). */
const nodeIsMine = (n: RunNode): boolean => (typeof n.mine === 'boolean' ? n.mine : !n.shared);

/** 이 칸이 후보로 삼는 하네스인가 — **셸은 AI 가 아니다**(이 칸은 '무엇에게 시킬까'를 묻는다). */
export const isAiHarness = (key: string): boolean => key !== 'shell';

/**
 * 이 노드로 **AI 세션을 열 수 있나**(#2172 후속) — 그 PC 가 보고한 하네스에 AI 가 하나라도 있나.
 *  미보고(구 번들)는 '제한 없음'으로 본다 — nodeAllow() 와 **같은 규칙**이라야 목록과 기본값이 갈리지 않는다.
 *  ⚠ 이게 없으면 defaultNodeId 가 **AI 가 하나도 없는 PC 를 기본으로 뽑는다**(실측 윤상민 2026-08-28: 윈도우 PC 가 shell 만
 *   보고하는데 그게 기본이 되어 세 칸이 잠긴 채 기억해 둔 하네스로만 열렸다).
 */
export const nodeCanRunAi = (n: RunNode): boolean =>
  !Array.isArray(n.harnesses) || !n.harnesses.length || n.harnesses.some(isAiHarness);

/**
 * 새 세션의 **기본 실행 노드**(#2172) — 켜져 있는 내 컴퓨터 > 켜져 있는 공유 컴퓨터 > 중앙('').
 *  후보에서 빠지는 것 둘 — ⓐ 꺼진 노드(서버 409) ⓑ AI 를 하나도 못 띄우는 노드(nodeCanRunAi). 사람이 직접 고르는 건 그대로 된다.
 *
 *  ── 동률 깨기(#3833, 2026-09-09) ──
 *  내 컴퓨터가 둘 이상 켜져 있으면 **지금 세션이 많이 돌고 있는 쪽**이 이긴다. 종전 기준은 connectedAt(가장 최근에
 *  붙은 것) 하나였는데, 그것은 «내가 어디서 일하나» 를 재는 값이 아니었다 — 게이트웨이가 재시작하면 전 노드가
 *  **동시에** 재접속하므로(실측 2026-09-09: 두 노드의 connectedAt 이 134ms 차) 사실상 핸드셰이크 경주 결과가
 *  기본 컴퓨터를 정했다. 그래서 세션 23개가 도는 맥북을 두고 세션 0개인 PC 가 기본으로 뽑혔다(윤상민 신고).
 *  connectedAt 은 마지막 동률 깨기로 남는다(둘 다 세션 0인 경우).
 *  ⚠ 세션 수 축은 **내 컴퓨터끼리만** 쓴다 — 공유 컴퓨터는 남의 세션도 세므로 그 수가 «내가 쓰는 곳» 을 뜻하지 않는다.
 *
 *  ── 격리 실행이 기본이다(#6707, 상민 2026-12-23) ──
 *  격리 실행을 준비한 컴퓨터에서 직접 실행은 사람이 고를 때만 쓴다(sandboxOf). 어느 컴퓨터인지는 종전 규칙 그대로 고른다:
 *  지금 앞에 있는 컴퓨터 > 세션이 많은 컴퓨터(직접 도는 것과 격리 실행의 세션을 더한다) > 최근에 붙은 것.
 */
export function defaultNodeId(nodes: RunNode[], want?: RunWant | null): string {
  //  내 컴퓨터는 켜져 있는데 그 안의 격리 실행을 잠깐 못 쓰면 내 다른 컴퓨터나 중앙에서 연다. 공유 컴퓨터(남의 것일 수 있다)로 새지 않는다.
  const resting = restingIn(nodes, want);
  const live = nodes.filter((n) => n.online && nodeCanRunAi(n) && !sandboxOf(nodes, n, want) && (!resting || nodeIsMine(n)));
  if (!live.length) return '';
  const rank = (n: RunNode): number => (nodeIsMine(n) ? 1 : 0);
  const load = (n: RunNode): number => (n.sessions || 0) + ((n.guest && hostOf(nodes, n)?.sessions) || 0);
  const best = (pool: RunNode[]): string => pool.slice().sort((a, b) =>
    rank(b) - rank(a)
    || (b.here ? 1 : 0) - (a.here ? 1 : 0)     // #6707 — 격리 실행을 준비한 컴퓨터 앞에 있으면 그 컴퓨터가 먼저다(다른 컴퓨터에 세션이 더 많아도).
    || (rank(a) === 1 ? load(b) - load(a) : 0)
    || (b.connectedAt || 0) - (a.connectedAt || 0))[0]?.id || '';
  if (!want || !want.ai) return best(live);
  //  (#6237) 쓸 AI 를 알면 — 그 AI 가 로그인된(또는 모르는) 내 컴퓨터가 먼저다. 내 컴퓨터 세션은 그 PC 의 평소 로그인으로 돈다(#1541).
  //   그런 내 컴퓨터가 없고 중앙에 그 AI 로그인이 있으면 중앙 — 로그인 전인 PC 에서 열면 세션이 로그인 화면에서 멈춘다.
  //   둘 다 아니면 종전 규칙(내 컴퓨터가 먼저 — 그 PC 의 세션 안에서 로그인을 묻는다).
  const ready = live.filter((n) => nodeIsMine(n) && nodeHasAi(n, want.ai) && (nodeAiLogin(n, want.ai) !== false || (!!want.ask && !!n.guest)));
  if (ready.length) return best(ready);
  if (want.central === true) return '';
  return best(live);
}

/**
 * (#6237) 새 세션이 쓸 AI 와 그 AI 의 중앙 컴퓨터 로그인 — 자리를 고를 때 «그 AI 가 로그인된 곳» 을 먼저 본다.
 *  ai: 하네스 키 · label: 사람 말(문구용, 없으면 키) · central: 중앙 컴퓨터(서버의 내 홈)에 그 AI 로그인이 있나(모르면 null).
 *  ask: 로그인이 없으면 열기 전에 묻는 자리인가(#6707 — 새 세션 입력창). 그런 자리에서만 로그인 전인 격리 실행을 고른다. 묻지 않는 자리에서 고르면 세션이 로그인 화면에서 멈춘다.
 */
export interface RunWant { ai: string; label?: string; central: boolean | null; ask?: boolean }
/** (#6237) 그 노드가 이 AI 를 띄울 수 있나 — 보고가 없으면(구 번들) 제한 없음(nodeCanRunAi 와 같은 규칙). */
export const nodeHasAi = (n: RunNode, ai: string): boolean => !Array.isArray(n.harnesses) || !n.harnesses.length || n.harnesses.includes(ai);
/**
 * (#6237) 그 노드에서 이 AI 가 로그인돼 있나 — 노드가 알린 표. 표가 없거나(구 번들 · 꺼짐) 그 AI 를 잴 줄 모르면 null(모름).
 *  공유받은 컴퓨터에서는 내 프로필을 확인한 응답만 쓴다.
 */
export function nodeAiLogin(n: RunNode, ai: string): boolean | null {
  if (!nodeIsMine(n) && !n.memberProfile) return null;
  const v = n.logins && typeof n.logins === 'object' ? (n.logins as Record<string, unknown>)[ai] : undefined;
  return typeof v === 'boolean' ? v : null;
}

/** 그 격리 실행이 들어 있는, 직접 도는 내 컴퓨터. */
const hostOf = (nodes: RunNode[], g: RunNode): RunNode | undefined => nodes.find((n) => !n.guest && !!g.guest?.hostNode && n.id === g.guest.hostNode);
/** 이 컴퓨터 안의 격리 실행. 지금 쓸 수 있는지는 묻지 않는다(이름을 붙일 때 쓴다). 앱의 자료를 지우고 다시 설치한 컴퓨터에는 옛것이 남아 있을 수 있어, 켜져 있는 것을 먼저 본다. */
const guestIn = (nodes: RunNode[], n: RunNode): RunNode | undefined => {
  const inside = n.guest || !nodeIsMine(n) ? [] : nodes.filter((g) => nodeIsMine(g) && g.guest?.hostNode === n.id);
  return inside.find((g) => g.online) ?? inside[0];
};
/**
 * 이 컴퓨터에서 여는 세션을 맡을 격리 실행(#6707). 있으면 직접 실행은 사람이 고를 때만 쓴다.
 *  처음 준비하는 중이거나, 사람이 꺼 두었거나, 그 AI 를 거기서 띄울 수 없으면 없다. 그때는 쓰던 대로 직접 실행이다.
 *  한 번 준비한 뒤에 잠깐 못 쓰는 것(앱을 껐다 · 다시 켜는 중)이면 있는 것으로 본다. 말없이 직접 실행으로 바꾸지 않고, 자동은 중앙으로 간다.
 */
export function sandboxOf(nodes: RunNode[], n: RunNode, want?: RunWant | null): RunNode | undefined {
  const g = guestIn(nodes, n);
  if (!g || !(g.online || (g.guest!.used === true && g.guest!.reason !== 'disabled')) || !nodeCanRunAi(g)) return undefined;
  if (want?.ai && (!nodeHasAi(g, want.ai) || (nodeAiLogin(g, want.ai) === false && !want.ask))) return undefined;
  return g;
}

/** 켜져 있는 내 컴퓨터 가운데, 준비해 둔 격리 실행을 지금 쓸 수 없는 것(앱을 껐다 · 다시 켜는 중). 그 격리 실행을 준다. */
const restingIn = (nodes: RunNode[], want?: RunWant | null): RunNode | undefined =>
  nodes.map((n) => (n.online && nodeCanRunAi(n) ? sandboxOf(nodes, n, want) : undefined)).find((g) => g && !g.online);

/**
 * «실행 컴퓨터» 설정값(nodeDefault) — '' = 자동(규칙) · 'central' = 항상 중앙 · 노드 id = 그 컴퓨터 · 'direct:<노드 id>' = 그 컴퓨터에서 격리하지 않고(#6707).
 *  격리 실행을 준비하기 전에 골라 둔 컴퓨터는 노드 id 만 적혀 있다. «그 컴퓨터에서» 라는 뜻이라, 준비한 뒤에는 그 안의 격리 실행에서 연다.
 */
export const NODE_CENTRAL = 'central';
const DIRECT = 'direct:';
/** 설정값이 가리키는 노드 id. 자동과 중앙은 그대로 돌려준다. 서버에는 이 값을 보낸다. */
export const prefNode = (pref: string): string => (pref.startsWith(DIRECT) ? pref.slice(DIRECT.length) : pref);
/** 그 노드를 고른 것으로 적을 값. */
export const nodePrefOf = (nodes: RunNode[], n: RunNode): string => (guestIn(nodes, n) ? DIRECT + n.id : n.id);
/** 설정값대로면 쓸 노드. 지금 쓸 수 있는지는 묻지 않는다. */
function prefTarget(nodes: RunNode[], pref: string, want?: RunWant | null): RunNode | undefined {
  const n = nodes.find((x) => x.id === prefNode(pref));
  return n && !pref.startsWith(DIRECT) ? sandboxOf(nodes, n, want) ?? n : n;
}
/** 왜 고른 컴퓨터가 아닌 데서 열리는가 — 화면이 그 사실을 **말할 수 있게** 사유를 함께 낸다(#3833). */
export interface NodeFallback { id: string; name: string; why: 'offline' | 'gone' | 'no-ai' | 'resting' }
export interface NodeChoice { id: string; fellBack: NodeFallback | null }
/**
 * 기본값 설정을 실제 노드 id 로 — 고른 노드가 꺼졌거나 사라졌으면 규칙(#2172)으로 돌아간다. '' = 중앙.
 *  폴백은 **조용히 하지 않는다**: 사람이 «이 컴퓨터에서» 라고 골라 둔 것을 화면이 말없이 바꾸면, 딴 PC 에서 열린
 *  세션을 보고서야 알게 된다(윤상민 2026-09-09 — 그마저도 «왜?» 가 화면 어디에도 없었다).
 *  자동도 같다(#6707): 격리 실행을 쓸 수 있었으면 거기서 열렸을 세션이 다른 데서 열리면 그 까닭(resting)을 낸다.
 */
export function resolveNodeChoice(nodes: RunNode[], pref: string, want?: RunWant | null): NodeChoice {
  if (pref === NODE_CENTRAL) return { id: '', fellBack: null };
  if (pref) {
    const n = prefTarget(nodes, pref, want);
    if (n && n.online && nodeCanRunAi(n)) return { id: n.id, fellBack: null };
    const why: NodeFallback['why'] = !n ? 'gone' : !n.online ? 'offline' : 'no-ai';
    return { id: defaultNodeId(nodes, want), fellBack: { id: prefNode(pref), name: n ? nodeLabel(nodes, n) : prefNode(pref), why } };
  }
  const id = defaultNodeId(nodes, want), g = restingIn(nodes, want);
  const missed = !!g && defaultNodeId(nodes.map((n) => (n === g ? { ...n, online: true } : n)), want) === g.id;
  return { id, fellBack: missed ? { id: g!.id, name: nodeLabel(nodes, g!), why: 'resting' } : null };
}
/** 위의 id 만 — 사유가 필요 없는 자리(칸 그리기·하네스 거르기)가 쓴다. */
export function resolveNodeDefault(nodes: RunNode[], pref: string, want?: RunWant | null): string {
  return resolveNodeChoice(nodes, pref, want).id;
}

/** 이 노드로 지금 열 수 있나 — 켜져 있고 AI 를 띄울 수 있다. 칸의 선택지가 잠기는 기준(resolveNodeChoice 와 같은 조건). */
export const nodeUsable = (n: RunNode): boolean => !!n.online && nodeCanRunAi(n);
/** 화면에 보일 이름. 한 컴퓨터에 두 자리가 있으면 어느 쪽인지까지 말한다. */
export function nodeLabel(nodes: RunNode[], n: RunNode): string {
  const host = n.guest && hostOf(nodes, n);
  return host ? `${host.name || host.id} (분리된 공간에서 실행)` : (n.name || n.id) + (guestIn(nodes, n) ? ' (직접 실행)' : '');
}
const nodeName = (nodes: RunNode[], id: string): string => { const n = nodes.find((x) => x.id === id); return '🖥 ' + (n ? nodeLabel(nodes, n) : id); };
/** 목록의 차례. 격리 실행은 그것이 들어 있는 컴퓨터 바로 앞에 둔다. */
export const nodesInOrder = (nodes: RunNode[]): RunNode[] => nodes.filter((n) => !(n.guest && hostOf(nodes, n)))
  .flatMap((n) => [...nodes.filter((g) => g.guest && hostOf(nodes, g)?.id === n.id), n]);

/**
 * 줄의 «실행 컴퓨터» 칸 선택지(#3778, 2026-09-19). 첫 줄 «자동» 은 **지금 어디로 풀리는지**를 이름으로 함께 적는다 —
 *  닫힌 칸에 「자동」 만 보이면 결국 어디서 열리는지 알려고 다시 무언가를 열어야 한다(이 칸을 줄로 뺀 이유가 그것이다).
 *  지금 못 여는 노드(꺼짐 · AI 를 못 찾음)는 **잠근다**: 줄은 «지금 값» 이라 고른 것과 열리는 곳이 달라지면 안 된다.
 *  ⚠ «AI 를 못 찾음» 은 단정이 아니다(#2172 — PATH 를 못 물려받은 노드 에이전트는 깔린 AI 도 못 찾는다).
 */
export interface NodeOpt { v: string; t: string; off: boolean }
/** (#6237) 그 자리에서 쓸 AI 가 로그인 전인가 — 노드는 그 PC 가 «로그인 전» 이라고 알렸을 때만, 중앙은 중앙 로그인이 «없다» 고 확인됐을 때만. */
export function needsLoginAt(nodes: RunNode[], id: string, want?: RunWant | null): boolean {
  if (!want || !want.ai) return false;
  if (!id) return want.central === false;
  const n = nodes.find((x) => x.id === id);
  return !!n && nodeHasAi(n, want.ai) && nodeAiLogin(n, want.ai) === false;
}
/** 로그인을 묻지 않는 화면(앱 만들기)에서 고른 격리 실행에 그 AI 의 로그인이 없으면, 로그인을 보고 다시 고를 값을 준다(#6707). 격리 실행이 아니면 없다. */
export function quietWant(nodes: RunNode[], id: string, ai: string): RunWant | undefined {
  const want: RunWant = { ai, central: null };
  return nodes.find((n) => n.id === id)?.guest && needsLoginAt(nodes, id, want) ? want : undefined;
}
const NEED_LOGIN = ' (로그인 필요)';
const GUEST_OFF: Record<string, string> = { preparing: ' (준비 중)', 'needs-consent': ' (준비 필요)', 'needs-reboot': ' (컴퓨터 재시작 필요)', unsupported: ' (이 컴퓨터에서 쓸 수 없음)' };
export function nodeOptions(nodes: RunNode[], want?: RunWant | null): NodeOpt[] {
  const auto = defaultNodeId(nodes, want);
  return [
    { v: '', t: '자동 · ' + (auto ? nodeName(nodes, auto) : '중앙 컴퓨터'), off: false },
    //  (#6237) 로그인 전인 자리는 잠그지 않는다 — 고를 수 있고, [시키기] 때 무엇을 해야 하는지 말한다(가져오기에서 로그인).
    { v: NODE_CENTRAL, t: '중앙 컴퓨터' + (needsLoginAt(nodes, '', want) ? NEED_LOGIN : ''), off: false },
    ...nodesInOrder(nodes).map((n) => ({
      v: nodePrefOf(nodes, n),
      t: nodeName(nodes, n.id) + (n.shared ? ' (공유)' : '') + (!n.online ? (n.guest && GUEST_OFF[n.guest.state]) || ' (지금 꺼짐)' : n.guest?.asleep && nodeCanRunAi(n) && !needsLoginAt(nodes, n.id, want) ? (n.guest.state === 'preparing' ? ' (켜는 중)' : ' (쉬는 중, 고르면 켜집니다)') : !nodeCanRunAi(n) ? ' (AI를 못 찾음)' : needsLoginAt(nodes, n.id, want) ? NEED_LOGIN : ''),   // «—» 대신 괄호(점검 7-1)
      off: !nodeUsable(n),
    })),
  ];
}
/** 설정값이 가리키는 선택지(nodeOptions 의 v). 목록에 없으면 ''. */
export function prefOption(nodes: RunNode[], pref: string, want?: RunWant | null): string {
  if (!pref || pref === NODE_CENTRAL) return pref;
  const n = prefTarget(nodes, pref, want);
  return n ? nodePrefOf(nodes, n) : '';
}
/** 지금 이 설정이면 어디서 열리나 — 한 문장. 칸의 title 이 이걸 싣는다(종전 [⚙] 창의 «지금 이 설정이면» 줄). */
export function nodeWhere(nodes: RunNode[], pref: string, want?: RunWant | null): string {
  const ch = resolveNodeChoice(nodes, pref, want);
  const at = ch.id ? nodeName(nodes, ch.id) + ' 에서' : '중앙 컴퓨터에서';
  //  (#6237) 그 자리에서 쓸 AI 가 로그인 전이면 무엇이 일어나는지 덧붙인다.
  const ai = (want && (want.label || want.ai)) || 'AI';
  const login = !needsLoginAt(nodes, ch.id, want) ? ''
    : ch.id ? ` 이 컴퓨터의 ${ai} 로그인은 가져오기에서 할 수 있습니다.`
    : ` 중앙 컴퓨터에 ${ai} 로그인이 필요합니다. 보낼 때 안내하겠습니다.`;
  if (ch.fellBack && ch.fellBack.why !== 'resting') {
    const why = ch.fellBack.why === 'offline' ? '지금 꺼져 있어' : ch.fellBack.why === 'gone' ? '지금 목록에 없어' : '띄울 수 있는 AI 를 못 찾아';
    return `${ch.fellBack.name} 컴퓨터가 ${why} 자동으로 ${at} 열립니다.` + login;
  }
  if (pref) return `${at} 열립니다.` + login;
  //  (#6707) 내 컴퓨터의 격리 실행을 지금 쓸 수 없다 — 직접 실행을 고를 수 있다는 것까지 말한다.
  if (ch.fellBack) return `${at} 열립니다(${ch.fellBack.name} 컴퓨터를 지금 쓸 수 없습니다). 이 컴퓨터에서 바로 열려면 직접 실행을 고르세요.` + login;
  if (!ch.id) {
    //  (#6237) 내 컴퓨터가 켜져 있는데 중앙으로 풀렸다 — 그 컴퓨터의 그 AI 가 로그인 전이라서다. 그 사실을 말한다.
    const mineOn = want && want.ai ? nodes.find((n) => n.online && nodeIsMine(n) && nodeHasAi(n, want.ai) && nodeAiLogin(n, want.ai) === false) : undefined;
    if (mineOn) return `${at} 열립니다(${mineOn.name || mineOn.id} 컴퓨터에는 ${ai} 로그인이 필요합니다).` + login;
    return `${at} 열립니다(켜져 있는 내 컴퓨터가 없습니다).` + login;
  }
  const n = nodes.find((x) => x.id === ch.id);
  return `${at} 열립니다(켜져 있는 ${n && nodeIsMine(n) ? '내' : '공유'} 컴퓨터).` + login;
}

const PREFS_KEY = 'lively_term_create_prefs';
const prefsKey = (): string => PREFS_KEY + '::' + ((state.me && (state.me.userId || state.me.email)) || 'anon');
export interface RunPrefs {
  harness?: string; flags?: Record<string, string>; autoApprove?: boolean; node?: string;
  // #3778 새 세션 기본값 — nodeDefault 는 줄의 실행 컴퓨터 칸, 나머지 둘은 컴포저 [⚙]가 편집한다. 클래식 폼은 이 셋을 안 읽는다(자기 스냅샷을 쓴다).
  nodeDefault?: string; mode?: string; writeVis?: string;
  [k: string]: unknown;
}
export function runPrefs(): RunPrefs {
  try {
    const raw = localStorage.getItem(prefsKey()) || localStorage.getItem(PREFS_KEY) || '{}';
    const p = JSON.parse(raw);
    return p && typeof p === 'object' ? p : {};
  } catch { return {}; }
}
/** 고른 값을 **덧쓴다**(통째 교체 아님) — 폼이 기억해 둔 나머지(스냅샷 등)를 지우지 않는다. */
export function saveRunPrefs(patch: RunPrefs): void {
  try { localStorage.setItem(prefsKey(), JSON.stringify({ ...runPrefs(), ...patch })); } catch { /* localStorage 불가 — 기억만 못 할 뿐 */ }
}

export type LivelyMode = 'normal' | 'readonly' | 'incognito';
export const MODE_OPTS: { key: LivelyMode; lbl: string; sub: string }[] = [
  { key: 'normal', lbl: '일반', sub: '라이블리를 읽고 기록합니다' },
  { key: 'readonly', lbl: '읽기전용', sub: '읽기만 하고 기록하지 않습니다' },
  { key: 'incognito', lbl: '인코그니토', sub: '라이블리를 사용하지 않습니다' },
];
// 기록 범위 선택지(#3778 재검증, 2026-09-10) — **실제 강제 지점 한 곳**(capabilities/activity.ts)에 맞춘 문구다.
//  거기서 하는 일은 «이 세션이 작업 기록을 어느 프로젝트에 붙일 수 있나» 하나뿐이다. 값이 open 이 아니면,
//  회사 전체가 볼 수 있는 프로젝트에 기록하려 할 때 400 으로 막는다(좁히는 것이 아니라 막는다).
//  ⚠ 그래서 audience 와 private 는 **지금 동작이 같다**(둘 다 «open 이 아님»으로만 쓰인다). 종전 문구는
//   «그 팀만 봄 / 나만 봄» 이라 보는 사람이 달라지는 것처럼 읽혔는데, 그런 구분은 이 축에 없다.
//   값을 지우면 그 설정을 가진 사람의 세션이 조용히 바뀌므로 선택지는 넷 다 남기고 **문구로 사실을 말한다**.
//  ⚠ 지식 저장(knowledge_save)은 이 값을 보지 않는다 — 이 축이 닿는 곳은 작업 기록뿐이다.
export const WRITE_VIS_OPTS: { v: string; t: string; d: string }[] = [
  { v: '', t: '자동', d: '세션이 열린 폴더를 따름' },
  { v: 'open', t: '제한 없음', d: '어느 프로젝트에나 기록' },
  { v: 'audience', t: '공개 프로젝트 제외', d: '전체 공개 프로젝트에는 기록 안 함' },
  { v: 'private', t: '공개 프로젝트 제외 (같음)', d: '위와 동작이 같음' },
];
/**
 * 「실행 승인」 세 칸(#5321, 원준 2026-11-04 «자동실행인데 코덱스가 계속 승인을 물어»).
 *  · ask    확인 후 실행 — 하네스의 «묻기» 를 argv 로 못 박는다(catalog askModeArgv: claude --permission-mode manual · codex 검토자=사람)
 *  · auto   오토모드 — 승인 요청을 AI 가 스스로 검토해 넘긴다(autoModeArgv: claude --permission-mode auto · codex --approve-for-me)
 *  · bypass 자동 승인 — 확인을 전부 건너뛴다(autoApproveFlag)
 *  종전엔 두 칸(확인 후 실행 · 자동 승인)뿐이었고 «확인 후 실행» 은 argv 에 아무것도 안 실어 **기기 설정**을 따랐다. 그래서 같은 값으로
 *  연 세션이 Claude 는 묻지 않고(~/.claude defaultMode=auto) Codex 는 명령마다 물었다 — 화면이 말한 값과 실제 동작이 하네스마다 갈렸다.
 *  기본은 오토모드다: 자동 승인(전부 건너뜀)보다 좁고, 사람이 매 명령 엔터를 치지 않아도 된다.
 */
export type ApproveMode = 'ask' | 'auto' | 'bypass';
export const APPROVE_OPTS: { v: ApproveMode; t: string; d: string }[] = [
  { v: 'ask', t: '확인 후 실행', d: '실행하기 전마다 나에게 묻습니다' },
  { v: 'auto', t: '오토모드', d: 'AI가 스스로 검토하고, 위험한 일만 막습니다' },
  { v: 'bypass', t: '자동 승인', d: '검토 없이 모두 바로 실행합니다' },
];
const isApprove = (v: unknown): v is ApproveMode => v === 'ask' || v === 'auto' || v === 'bypass';
export interface SessionDefaults { nodeDefault: string; mode: LivelyMode; approve: ApproveMode; autoApprove: boolean; writeVis: string }
/**
 * 새 세션 기본값 — 기억이 없거나 모르는 값이면 규칙대로 · 일반 · 오토모드 · 자동.
 *  승인 기억의 옮겨 읽기: approveMode 가 있으면 그 값, 없고 옛 autoApprove=true 면 자동 승인(고른 사람의 뜻 그대로), 나머지는 오토모드.
 *  ⚠ 옛 «false» 는 «확인 후 실행» 으로 읽지 않는다 — 그 값은 클래식 폼이 손대지 않아도 남기던 기본이었고, 그 시절 «확인 후 실행» 은
 *   실제로는 기기 설정(대부분 Claude auto)으로 돌았다. 그대로 ask 로 옮기면 지금까지 묻지 않던 Claude 세션이 갑자기 묻기 시작한다.
 */
export function sessionDefaults(): SessionDefaults {
  const p = runPrefs();
  const mode = MODE_OPTS.some((m) => m.key === p.mode) ? (p.mode as LivelyMode) : 'normal';
  const writeVis = WRITE_VIS_OPTS.some((o) => o.v === p.writeVis) ? String(p.writeVis) : '';
  const approve: ApproveMode = isApprove(p.approveMode) ? p.approveMode : p.autoApprove === true ? 'bypass' : 'auto';
  return { nodeDefault: typeof p.nodeDefault === 'string' ? p.nodeDefault : '', mode, approve, autoApprove: approve === 'bypass', writeVis };
}
/** [⚙] 창이 저장하는 셋 — 실행 컴퓨터(nodeDefault)는 줄의 칸이 따로 저장하므로 여기서 건드리지 않는다.
 *  autoApprove 도 함께 맞춰 둔다 — 같은 키를 읽는 클래식 폼의 체크가 «자동 승인» 일 때만 켜지도록. */
export function saveSessionDefaults(d: Omit<SessionDefaults, 'nodeDefault' | 'autoApprove'>): void {
  saveRunPrefs({ mode: d.mode, approveMode: d.approve, autoApprove: d.approve === 'bypass', writeVis: d.mode === 'normal' ? d.writeVis : '' });
}
