// v2/sess-merge.ts — 세션 목록의 **재료 맞추기** 한 벌: 라이브(terminal/sessions) + 기록(v6/sessions) → Sess 한 목록.
//  v2/views.ts 에서 내려왔다(#4865). 셸(main.ts loadData)과 프로젝트 보드의 리스트 뷰(projects/session-list.ts)가 같은 함수를 쓴다 —
//  views.ts 는 셸 화면 전부(대화창·런처·알림)를 끌고 오는 모듈이라 보드가 직접 들이면 무겁고 순환이 생긴다.
//  ⚠ 사본을 두지 마라: 두 화면이 «같은 세션을 한 줄로 접는 규칙»을 따로 가지면 한쪽에만 같은 이름 두 줄이 선다(#762).
//  views.ts 는 여기 것을 그대로 다시 내보낸다 — 기존 import 자리는 바뀌지 않는다.
import { state } from '../core.js';
import { sessIsDead, sessLabel, sessStateKey, stoppedDotKey, stoppedIsPast } from '../session-status.js';
import { taskMarkOf, type TaskMark } from '../lib/liv-work.js';   // #4551 — 위탁 워커 표식(누가 시켰나)
import { isWinNodePlatform, nodePlatformOf } from '../lib/node-platform.js';

export interface Sess {
  participated?: boolean;
  pendingAsk?: boolean;
  kind?: string;
  id: string; label: string; projectId: number | null; node: string | null;
  live: boolean; alive: boolean; owned: boolean; stateKey: string; stateLabel: string; lastSeen: number; raw: any;
  /** 만든 때(ms) — 박스는 `created`(초), 기록만 남은 것은 `first_seen`. 둘 다 있으면 이른 쪽(되살린 박스는 대화가 먼저다).
   *  [AI 세션] 목록의 「만든 때」 열이 읽는다(#4233, 원준 2026-09-26 «생성시각도 하나 열로»). 0 = 모른다. */
  createdAt?: number;
  // 중앙 기록 좌표(대화 uuid) — 라이브 행에 접힌 기록(mergeSessions). 기록만 있는 행은 id 자체가 uuid 라 비어 있다.
  logId?: string | null; logNode?: string | null;
  /** 접힌 기록이 말하는 마지막 활동(ms). lastSeen 은 박스가 도는 동안 «지금» 으로 밀리는데 이 값은 안 밀린다(기록은 턴 끝에만 올라온다) — v2/recent-sess. */
  logAt?: number;
  // 접힌 기록의 **대화 제목**(= 그 세션에 처음 시킨 말). 멈춘 세션은 pane 제목(raw.title)이 비어 있어 이름 자리가
  //  프로젝트명 되풀이로 떨어지는데(dev 실측: 한 프로젝트의 지난 세션 7건 중 5건이 같은 이름), 이 값이 그 자리를 받는다.
  logTitle?: string | null;
  /** #6254 — 위 logTitle 이 **옮겨 이어 온 더 오래된 대화**(continued_in 사슬)의 제목이면 그 대화 id. 이 줄의 발자취(얇은 판)는 지금 대화의
   *  기록이라 그 옛 대화의 앞까지 닿는다고 믿을 수 없다 — 옛 대화가 크면 앞이 잘리고, 다른 박스도 가진 대화면 통째로 빠진다
   *  (실측 2026-12-15: 77.7MB 옛 대화가 빠지고 «처음 시킨 것» 이 옮긴 뒤 첫 말 «안녕»). 콘솔은 이 값이 있으면 제목을 «처음» 으로 쓴다
   *  (lib/console-phase firstAskText 의 chained). */
  continuedFrom?: string;
  /** 이 줄로 접힌 **옛 박스 id** 들 (#762) — 되살리기가 새 박스를 만들면 그 대화의 옛 주소·핀이 여기 남는다.
   *  찾기(findSess·renderSession)가 이 값도 받아, 옛 주소를 든 탭이 죽은 자리로 떨어지지 않는다. */
  altIds?: string[];
  // #1851 휴지통 — 휴지통에 있는 시각(ISO). 있으면 사이드바 '지난 세션'에서 빠지고 「휴지통」 화면(#/trash)에만 보인다.
  trashedAt?: string | null;
  // #1851 — 프로젝트를 통째로 버릴 때 함께 들어간 세션이면 그 프로젝트 id. 없으면 '지난 세션'에서 따로 버린 것 — 휴지통 화면이 둘을 가른다.
  trashedWith?: number | null;
  /** 위탁 워커이면 «누가 시켰나» 표식(#4551, lib/liv-work). 사람이 연 세션은 없다. */
  task?: TaskMark | null;
  /** 위탁 워커가 사이드바에서 **설** 프로젝트(#4551, lib/liv-work placeLivWork). ⚠ 소속(projectId)이 아니다 — 자리만 정한다. */
  standId?: number | null;
  /**
   * #4783 — 꺼진 세션의 **목록 줄 겉모습**(session-status.ts stoppedDotKey · stoppedIsPast). 도는 세션엔 없다.
   *  stopDot: 점('' · waiting · done · error) — 시스템이 끈 세션은 끄기 직전 모습, 고장은 «오류».
   *  stopPast: «지난 세션» 으로 접나 — 사람이 끝냈다고 아는 판만 참(시스템이 끈 것·고장·사유 모름은 거짓). ⚠ 생사(live·alive)와 다른 축이다 — 터미널을 붙일지는 alive 가 정한다.
   */
  stopDot?: '' | 'waiting' | 'done' | 'error';
  stopPast?: boolean;
}

/**
 * **내 세션인가** — 「확인할 것」 계열이 쓰는 단일 술어(#1875 사용자별 격리).
 *
 * 세션 목록은 내 것만 오지 않는다: 프로젝트 세션은 로그인한 전원에게 공개고(#452), 초대받은 세션도 온다.
 *  그래서 목록을 그냥 세면 **남이 답할 것이 내 「확인할 것」에 선다** — 원준 신고(2026-08-27):
 *  *"다른 사람이 만든 세션에서 그 사람이 확인할 것도 내가 확인할 것중에 하나로 뜬다."* 그 화면의 약속은
 *  "**내** 답을 기다리는 세션"이므로, 세는 자리·긋는 자리·배지가 전부 이 술어를 지나야 한다.
 *
 * `owned` 는 서버가 판정한 정본(terminal/sessions.ts — `d.owner === me`)이고, `raw.owner` 대조는
 *  그 값이 안 실린 행(구 응답·노드 raw 수집)용 폴백이다. 둘 다 없으면 **내 것이 아니다**(fail-closed —
 *  모르는 세션을 내 할 일로 세는 쪽이 더 나쁘다).
 */
export const isMineSess = (s: Pick<Sess, 'owned' | 'raw'>): boolean => {
  if (s.owned) return true;
  const me = String((state.me && (state.me as { userId?: string }).userId) || '');
  return !!me && String((s.raw && s.raw.owner) || '') === me;
};

/** 세션 행·raw.node 에서 실행 노드 platform 을 읽는다.
 *  배지에 실리면 그걸 쓰고, 없으면 노드 맵(rememberNodePlatforms)을 본다. 브라우저 OS 로 추측하지 않는다. */
export const sessNodePlatform = (s: Pick<Sess, 'raw' | 'node'>): string | null => {
  const node = s.raw?.node;
  if (node && typeof node === 'object' && node.platform != null && String(node.platform).trim()) {
    return String(node.platform).trim();
  }
  const nodeId = String((node && typeof node === 'object' ? node.id : node) || s.node || '').trim();
  return nodePlatformOf(nodeId);
};

/** 첫 지시로 지은 제목과 세션이 직접 정한 이름은 프로젝트가 같은 이름을 물려받아도 유지한다.
 *  노드가 생성 직후 먼저 보낸 목록에는 아직 이름의 출처가 없을 수 있다. */
export const keepSessionLabel = (s: Pick<Sess, 'raw' | 'node'>): boolean => {
  const source = s.raw?.labelSource;
  return source === 'rule' || source === 'agent' || (!source && !!s.node);
};

/** '하던 일' 후보 — pane 제목 → 대화 제목 → (Windows 이거나 호스트 기본 제목이면) 프로젝트명.
 *
 *  ★ Windows(win32) 실행 노드(#6314/#6404 후속): raw pane title 은 어떤 값이든 후보에서 뺀다.
 *    유효 저장 이름은 sessNameFace 가 우선하고, 여기 남는 것은 대화 제목/첫 지시 → 프로젝트명 → 하네스·빈 이름이다.
 *  ★ macOS·그 밖: 실행 노드의 ID·표시명과 같은 기본 제목은 제외한다(.local 포함).
 *  플랫폼을 아직 모르면(#6404 배지 platform null · 노드 맵 미도착) Mac 과 같은 pane 규칙을 쓴다 —
 *    모르는 값을 Windows 로 단정하면 Mac 작업 제목이 사라진다. 노드 맵이 오면 다시 그린다. */
export const sessWork = (s: Pick<Sess, 'raw' | 'node' | 'logTitle'>, projectName = ''): string => {
  const pane = String(s.raw?.title || '').trim();
  const log = String(s.logTitle || '').trim();
  const proj = projectName.trim();
  if (isWinNodePlatform(sessNodePlatform(s))) return log || proj;
  const node = s.raw?.node;
  const nodeId = String((node && typeof node === 'object' ? node.id : node) || s.node || '').trim();
  const host = pane.toLowerCase().replace(/\.local$/, '');
  const hostTitle = !!host && [nodeId, node?.name].some(value =>
    host === String(value || '').trim().toLowerCase().replace(/\.local$/, ''));
  return (hostTitle ? '' : pane) || log || (hostTitle ? proj : '');
};

// ── 데이터 정규화 — 라이브(terminal/sessions) + 기록(v6/sessions) 를 한 목록으로 ─────────
//  같은 세션이 두 목록에 있으면 한 장으로: 라이브 행의 claudeSessionId(박스가 도는 대화 uuid) == 기록 행의 session_id 면
//  기록 행을 라이브 행에 접는다(logId·logNode). 종전엔 '박스 1장 + 그 대화의 기록 1장'이 나란히 떠 같은 세션이 둘로 보였다.
/** 초·밀리초가 섞여 오는 시각 값을 ms 로 — 자릿수로 가른다(lastSeen 이 쓰는 그 자와 같다). */
const msOf = (v: any): number => {
  const n = Number(v || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return String(Math.floor(n)).length > 11 ? n : n * 1000;
};

export function mergeSessions(liveRows: any[], logRows: any[]): Sess[] {
  const now = Date.now();
  const out = new Map<string, Sess>();
  const byUuid = new Map<string, Sess>();
  for (const r of liveRows || []) {
    const k = sessStateKey(r, now);
    const s: Sess = {
      // pane 제목은 작업 제목으로만 쓴다. label이 없다고 저장 이름으로 승격하면 호스트 필터를 우회한다(#6404).
      id: String(r.id), label: String(r.label || r.id), projectId: r.projectId ? Number(r.projectId) : null,
      task: taskMarkOf(r.task),   // #4551 — 위탁 워커 표식. 소속(projectId)은 서버가 준 그대로 둔다
      kind: typeof r.kind === 'string' ? r.kind : undefined,
      // 노드 세션의 node 는 {id,name,online[,platform]} 객체다 — id 만 든다(터미널 URL·중앙 기록 좌표에 문자열로 쓴다).
      //  platform 은 배지에 오면 raw 에 남기고, 없으면 노드 맵이 sessWork 에서 채운다(#6314 Windows pane 제외).
      node: r.node && typeof r.node === 'object' ? (String(r.node.id || '') || null) : (r.node ? String(r.node) : null),
      //  ⚠ **관측 못 한 행은 «살아 있다» 고도 말하지 않는다**(#2544 후속). 폴백 행은 `restorable` 을 안 실어
      //   `sessIsDead` 가 거짓이 되는데, 그 한 틱에 DB 의 세션 **전량**이 «도는 세션» 으로 서서 사이드바의
      //   날짜 컷(오늘 것만)을 통째로 우회했다. «모른다» 는 위(초록점)로도 아래(중단됨)로도 기울지 않는다 —
      //   점 없는 조용한 행으로 두고, 관측이 돌아오면 그때 제자리를 찾는다.
      //   (직전 관측이 있으면 여기 오기 전에 main.ts keepObserved 가 그 값으로 이어 준다 — 그때는 이 갈래에 안 온다.)
      live: true, alive: r.observed === false ? false : !sessIsDead(r, now), owned: !!r.owned, stateKey: k, stateLabel: sessLabel(r, now),
      lastSeen: Number(r.lastActive || r.created || 0) * (String(r.lastActive || r.created || 0).length > 11 ? 1 : 1000) || 0, raw: r,
      createdAt: msOf(r.created), 
      trashedAt: r.trashedAt ? String(r.trashedAt) : null,   // #1851 — 서버가 내 휴지통 표식을 행에 얹는다
      trashedWith: r.trashedWith != null ? Number(r.trashedWith) : null,
    };
    //  #4783 — 꺼진 박스면 **누가 끝냈나** 로 겉모습을 정한다. 관측 못 한 행(«모름»)은 정하지 않는다 — 꺼졌다는 사실부터 모른다.
    if (!s.alive && r.observed !== false) { s.stopDot = stoppedDotKey(r, now); s.stopPast = stoppedIsPast(r); }
    out.set(s.id, s);
    if (r.claudeSessionId && !byUuid.has(String(r.claudeSessionId))) byUuid.set(String(r.claudeSessionId), s);
  }
  //  ★ #6165 — 같은 대화가 중앙 기록에 **두 벌**(노드 이름이 다른 두 행) 있을 수 있다. 훅이 노드 이름을 모르고 올린 벌(node_id '')과
  //   그 컴퓨터 이름으로 올린 벌이 따로 쌓인 대화다(터미널에서 직접 열었다가 라이블리로 이어 연 세션 · 그 반대). 한 벌은 어느 시점에서 멈춰 있다.
  //   종전엔 뒤에 온 행이 좌표(logNode)를 덮었고 목록은 최신 순이라 **늘 낡은 벌**이 남았다 — 꺼진 노드 세션의 대화창이 그 벌을 읽어
  //   하루 전 답에서 끊겨 보였다(상민님 2026-12-12 신고 · 매니지드 실측: 두 벌인 대화 7건이 전부 낡은 벌을 골랐다).
  //   가장 최근까지 움직인 벌(last_seen · 같으면 더 큰 벌)을 고른다 — 행이 오는 순서에 기대지 않는다.
  const logAt = (r: any): number => { const t = r && r.last_seen ? new Date(r.last_seen).getTime() : 0; return Number.isFinite(t) ? t : 0; };
  const fresherLog = (a: any, b: any): boolean => logAt(a) > logAt(b) || (logAt(a) === logAt(b) && Number(a?.bytes || 0) > Number(b?.bytes || 0));
  const freshest = new Map<string, any>();
  for (const r of logRows || []) {
    const id = String(r.session_id);
    const had = freshest.get(id);
    if (!had || fresherLog(r, had)) freshest.set(id, r);
  }
  //  ★ #6254 — 같은 대화가 **새 id 로 옮겨 이어진** 기록(continued_in — 서버가 org_session_conv.continues 로 싣는다)은 한 대화다.
  //   Claude Code 는 사람이 보던 대화를 백그라운드 작업으로 옮길 때 새 대화 id 를 연다. 박스는 (훅이 보고하면) 새 id 를 돌리고, 옛 id 의
  //   기록은 그대로 남는다 — 따로 세우면 같은 세션이 두 줄이다(상민님 2026-12-15 신고 — 박스 줄 + «기록만 남은 세션» 줄).
  //   그래서 한 사슬(옛 대화 → 이어 간 대화 → …)은 **사슬의 끝**을 열쇠로 한 줄에 모은다: 그 사슬의 대화를 돌리는 박스 줄이 있으면 그 줄
  //   (박스가 옛 id 에 묶여 있어도 — 훅이 아직 새 id 를 못 알린 컴퓨터), 없으면 목록에 줄이 있는 가장 최근 대화의 기록 줄.
  //   접힌 대화 id 는 altIds 로 남겨 옛 주소·링크(#/s/<대화 id>)가 그 줄로 열리게 한다. 이어 간 대화가 목록에 없으면(목록 깊이 밖 ·
  //   아직 안 올라옴) 종전대로 따로 세운다 — 숨기지 않는다. /clear · 포크는 사슬이 아니다(서버가 적지 않는다).
  const nextOf = new Map<string, string>();
  for (const r of logRows || []) {
    const id = String(r.session_id), nx = r.continued_in ? String(r.continued_in) : '';
    if (nx && nx !== id && !nextOf.has(id)) nextOf.set(id, nx);
  }
  /** 사슬의 끝(이어 간 대화가 없으면 자기 자신). 고리 · 지나친 길이를 막는다. */
  const chainEnd = (id: string): string => {
    let cur = id;
    const seen = new Set<string>([cur]);
    for (let hop = 0; hop < 32; hop++) {
      const nx = nextOf.get(cur);
      if (!nx || seen.has(nx)) break;
      seen.add(nx); cur = nx;
    }
    return cur;
  };
  /** 사슬을 따라가며 만나는 대화 중 **기록 줄이 있는** 가장 최근 것(없으면 null). */
  const landingOf = (id: string): string | null => {
    let cur = id, land: string | null = null;
    const seen = new Set<string>([cur]);
    for (let hop = 0; hop < 32; hop++) {
      const nx = nextOf.get(cur);
      if (!nx || seen.has(nx)) break;
      seen.add(nx); cur = nx;
      if (freshest.has(nx)) land = nx;
    }
    return land;
  };
  //  같은 사슬을 도는 박스가 여럿이면 아래 «두 박스 접기» 가 이길 쪽(살아 있는 것 · 그다음 최근)을 미리 고른다 — 기록은 남을 줄에 접힌다.
  const winsOver = (a: Sess, b: Sess): boolean => (a.alive !== b.alive) ? a.alive : a.lastSeen >= b.lastSeen;
  const boxByEnd = new Map<string, Sess>();
  if (nextOf.size) {
    for (const s of out.values()) {
      const own = String((s.raw && s.raw.claudeSessionId) || '');
      if (!own) continue;
      const end = chainEnd(own);
      const had = boxByEnd.get(end);
      if (!had || winsOver(s, had)) boxByEnd.set(end, s);
    }
  }
  //  #6254 — 그 줄의 대화 제목(logTitle)을 준 대화의 시작 시각. 사슬에서 더 오래된 대화가 접혀 오면 그 대화의 제목으로 바꾼다(아래).
  //   줄의 «만든 때»(createdAt)와 따로 둔다 — 박스는 첫 대화보다 먼저 생기므로 그 값으로 견주면 옛 대화가 «더 오래됐다» 고 못 읽는다.
  const titleAt = new Map<Sess, number>();
  const firstMsOf = (r: any): number => { const t = r && r.first_seen ? new Date(r.first_seen).getTime() : 0; return Number.isFinite(t) ? t : 0; };
  /** 기록만 남은 대화의 줄(박스 줄에 접히지 않은 기록). */
  const logOnlyRow = (r: any, id: string): Sess => ({
    id, label: String(r.name || r.title || id), logTitle: r.title ? String(r.title) : undefined,
    projectId: r.project_id != null ? Number(r.project_id) : null, node: r.node_id || null,
    live: false, alive: false, owned: true, stateKey: 'log', stateLabel: '기록', lastSeen: r.last_seen ? new Date(r.last_seen).getTime() : 0, raw: r,
    createdAt: r.first_seen ? new Date(r.first_seen).getTime() : 0,
    trashedAt: r.trashed_at ? String(r.trashed_at) : null,
    trashedWith: r.trashed_with != null ? Number(r.trashed_with) : null,
  });
  const continued: Array<{ r: any; target?: Sess; land?: string }> = [];
  for (const r of logRows || []) {
    const id = String(r.session_id);
    if (out.has(id)) continue;
    const owner = byUuid.get(id);
    if (owner) {                                   // 라이브(또는 복원 가능) 박스가 이 대화를 돌린다 — 그 카드에 접는다
      //  좌표는 가장 최근까지 움직인 벌의 것(#6165) — 아래 시각 · 제목 · 휴지통 표식은 종전대로 두 벌 모두에서 모은다.
      if (freshest.get(id) === r) { owner.logId = id; owner.logNode = r.node_id || ''; }
      //  되살린 박스는 `created` 가 **다시 연 시각**이라 대화가 시작된 때보다 늦다 — 이른 쪽이 「만든 때」다.
      const firstMs = r.first_seen ? new Date(r.first_seen).getTime() : 0;
      if (firstMs && (!owner.createdAt || firstMs < owner.createdAt)) owner.createdAt = firstMs;
      //  #5577 — 시간 자리(lastSeen)는 **그 대화가 마지막으로 움직인 때**까지 올린다(늦은 쪽 — 앞당기지는 않는다).
      //   꺼진 노드 세션은 박스 활동 시각이 DB 에 없어(lastActive 없음) 만든 때로 폴백했다 — 12/9 까지 일한 세션이
      //   꺼져 있는 동안 왼쪽 칸 12/4 자리에 섰다(원준 2026-12-11 신고 · 매니지드 실측 꺼진 세션 44건이 그랬다).
      //   기록의 last_seen 은 대화 기록이 말하는 마지막 활동 시각이다(session-log-store #2050).
      const lastMs = r.last_seen ? new Date(r.last_seen).getTime() : 0;
      if (Number.isFinite(lastMs) && lastMs > owner.lastSeen) owner.lastSeen = lastMs;
      if (lastMs > (owner.logAt || 0)) owner.logAt = lastMs;
      if (r.title) { owner.logTitle = String(r.title); titleAt.set(owner, firstMsOf(r)); }   // 이름 자리의 폴백(위 logTitle 주석)
      if (!owner.projectId && r.project_id != null) owner.projectId = Number(r.project_id);
      if (!owner.trashedAt && r.trashed_at) { owner.trashedAt = String(r.trashed_at); owner.trashedWith = r.trashed_with != null ? Number(r.trashed_with) : null; }   // 두 이름 중 한쪽에만 표식이 있어도 그 세션은 휴지통
      continue;
    }
    //  #6254 — 같은 사슬의 대화를 도는 박스가 있으면 그 줄에, 사슬이 다른 기록 줄로 이어지면 그 줄이 다 선 뒤에(아래) 접는다.
    //   박스가 지금 돌리는 대화는 위에서 이미 접혔다(좌표 · 제목은 그 대화의 것이다).
    if (nextOf.size) {
      const box = boxByEnd.get(chainEnd(id));
      if (box) { continued.push({ r, target: box }); continue; }
      const land = landingOf(id);
      if (land) { continued.push({ r, land }); continue; }
    }
    //  ★ 이름은 `name`(서버가 이름 규칙을 태운 값) — `title`(대화 제목, 첫 지시 120자)이 아니다(#2234).
    //   종전엔 title 을 그대로 label 로 썼다. 그래서 박스가 사라져 기록만 남는 순간 같은 세션의 이름이
    //   짧은 이름에서 **첫 지시 원문 121자**로 늘어났고, 그게 좌측 목록의 이름 자리에 그대로 걸렸다
    //   (실측 2026-08-27: 「업데이트 준비가 완료되었습니다. 새 버전 0.1.358 …」). 제목은 logTitle 로 그대로 남는다.
    //  기록만 남은 대화가 두 벌이면 가장 최근까지 움직인 벌로 한 줄을 세운다(#6165 — 위 freshest). 그 줄의 node 가 읽을 벌의 좌표다.
    if (freshest.get(id) !== r) continue;
    const row = logOnlyRow(r, id);
    titleAt.set(row, firstMsOf(r));
    out.set(id, row);
  }
  //  #6254 — 옮겨 이어진 옛 기록을 이어 간 대화의 줄에 접는다(위 nextOf 머리말). 좌표(logId · logNode) · 제목 · 휴지통 표식은 그 줄이
  //   지금 대화의 것으로 갖고 있으니 건드리지 않는다 — 옛 기록은 «언제 시작했나»(이른 쪽) · 시간 자리(늦은 쪽) · 이름(altIds)만 보탠다.
  for (const c of continued) {
    const r = c.r;
    const id = String(r.session_id);
    const target = c.target || (c.land ? out.get(c.land) : undefined);
    if (!target) {                                 // 줄이 없다(그럴 일은 없지만) — 종전대로 따로 세운다
      if (freshest.get(id) !== r || out.has(id)) continue;
      out.set(id, logOnlyRow(r, id));
      continue;
    }
    if (target.id !== id && !(target.altIds || []).includes(id)) target.altIds = [...(target.altIds || []), id];
    const firstMs = r.first_seen ? new Date(r.first_seen).getTime() : 0;
    if (firstMs && (!target.createdAt || firstMs < target.createdAt)) target.createdAt = firstMs;
    const lastMs = r.last_seen ? new Date(r.last_seen).getTime() : 0;
    if (Number.isFinite(lastMs) && lastMs > target.lastSeen) target.lastSeen = lastMs;
    if (lastMs > (target.logAt || 0)) target.logAt = lastMs;
    if (!target.projectId && r.project_id != null) target.projectId = Number(r.project_id);
    //  #6254 — 사슬의 **가장 오래된 대화**가 이 세션의 «처음» 이다. 옮겨 간 새 대화의 제목은 옮기기 직전 대화의 꼬리에서 나온다
    //   (실측: 새 대화 4f2fcdfc 의 제목이 «안녕» — 압축 뒤 옮겨 담긴 꼬리의 첫 말). 이름 자리의 폴백과 콘솔의 «처음 시킨 것»
    //   (앞이 잘린 큰 세션은 이 제목을 읽는다 — lib/console-phase firstAskText)이 그 값을 읽으니, 더 오래된 대화의 제목으로 바꾼다.
    //   기록만 남은 줄이면 이름도 그 대화의 것으로(박스 줄의 이름은 박스가 정한다).
    const startMs = firstMsOf(r);
    if (r.title && startMs && startMs < (titleAt.get(target) ?? Infinity)) {
      target.logTitle = String(r.title);
      titleAt.set(target, startMs);
      target.continuedFrom = id;   // 이 제목은 옛 대화의 것이다 — 콘솔은 발자취의 첫 말 대신 이 제목을 «처음» 으로 쓴다(Sess.continuedFrom)
      if (!target.live && (r.name || r.title)) target.label = String(r.name || r.title);
    }
  }
  // ★ 같은 대화를 **두 박스가** 갖고 있으면 한 줄로 접는다 (#762, 원준 2026-09-04 신고).
  //  되살리기는 **새 박스 id** 를 만들고 옛 박스는 offline 으로 남는다. 둘 다 세우면 목록에 «같은 이름 두 줄»이
  //  서고, 죽은 쪽을 누르면 세션 칸이 그 세션을 못 찾아 **다른 세션으로 조용히 갈아탄다** — 사람 눈엔
  //  "안 누른 동명의 다른 세션이 열린다"(dev 실측: 두 줄 모두 box-yoon-459c2898 로 착지했다).
  //  살아 있는 쪽(같으면 최근 쪽)만 남기고, 접힌 id 는 altIds 로 남겨 옛 주소·핀이 그 줄을 계속 가리키게 한다.
  //  #6254 — 열쇠는 그 대화가 **옮겨 이어진 사슬의 끝**이다. 옛 대화를 쥔 박스와 이어 간 대화를 쥔 박스도 같은 대화다(위 nextOf).
  const byConv = new Map<string, Sess>();
  for (const s of [...out.values()]) {
    const own = String((s.raw && s.raw.claudeSessionId) || '');
    if (!own) continue;
    const conv = chainEnd(own);
    const prev = byConv.get(conv);
    if (!prev) { byConv.set(conv, s); continue; }
    //  이긴 쪽 = 살아 있는 것 우선, 그다음 최근에 쓴 것. 진 쪽은 목록에서 빠지고 id 만 이긴 줄에 남는다.
    const win = (s.alive !== prev.alive) ? (s.alive ? s : prev) : (s.lastSeen >= prev.lastSeen ? s : prev);
    const lose = win === s ? prev : s;
    win.altIds = [...(win.altIds || []), ...(lose.altIds || []), lose.id];
    if (!win.projectId && lose.projectId) win.projectId = lose.projectId;
    if (lose.lastSeen > win.lastSeen) win.lastSeen = lose.lastSeen;   // #5577 같은 대화다 — 마지막으로 일한 때는 둘 중 늦은 쪽(대화 기록은 먼저 선 박스에 접힌다)
    if ((lose.logAt || 0) > (win.logAt || 0)) win.logAt = lose.logAt;
    if (!win.trashedAt && lose.trashedAt) { win.trashedAt = lose.trashedAt; win.trashedWith = lose.trashedWith ?? null; }
    //  #6254 — 옛 대화를 쥔 박스가 지면 그 대화가 이 세션의 «처음» 이다 — 시작 시각(이른 쪽)과 대화 제목(더 오래된 대화의 것)을 넘긴다.
    if (lose.createdAt && (!win.createdAt || lose.createdAt < win.createdAt)) win.createdAt = lose.createdAt;
    const loseAt = titleAt.get(lose) ?? Infinity;
    if (lose.logTitle && loseAt < (titleAt.get(win) ?? Infinity)) {
      win.logTitle = lose.logTitle; titleAt.set(win, loseAt);
      //  진 쪽이 **다른 대화**(사슬의 앞)를 쥐었으면 이 제목은 옛 대화의 것이다. 같은 대화를 두 박스가 쥔 경우(#762)는 아니다.
      const loseOwn = String((lose.raw && lose.raw.claudeSessionId) || lose.logId || '');
      const winOwn = String((win.raw && win.raw.claudeSessionId) || win.logId || '');
      if (lose.continuedFrom) win.continuedFrom = lose.continuedFrom;
      else if (loseOwn && loseOwn !== winOwn) win.continuedFrom = loseOwn;
    }
    out.delete(lose.id);
    byConv.set(conv, win);
  }
  return [...out.values()];
}

// 상태 key(web/session-status.ts) → 점 색 클래스. 눈에 띄어야 할 셋만 색이다 — 작업 중(파랑·깜빡)·확인 필요(앰버)·작업 완료(민트 링).
//  나머지 살아 있는 것(대기·오프라인·셸)은 회색 계열로 조용히, 끝난 것(중단됨·종료됨·기록)은 빈 점.
/** (#4865) views.ts 에서 내려왔다 — 세션 표(sess-table.ts)가 액자 문서에서도 같은 점 색을 쓰게. */
export function dotCls(stateKey: string): string {
  if (stateKey === 'busy') return 'busy';
  if (stateKey === 'waiting') return 'wait';
  if (stateKey === 'done') return 'done';
  if (stateKey === 'idle') return 'idle';
  if (stateKey === 'offline') return 'off';
  if (stateKey === 'shell') return 'shell';
  return '';
}
