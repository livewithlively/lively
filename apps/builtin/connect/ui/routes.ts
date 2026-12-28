// routes.ts — [외부 앱 연결]의 «연결 길» (#4970, 상민님 2026-10-23).
//
//  목록은 앱마다 한 줄이다 — 어떤 길로 연결돼 있나 · 내가 할 다음 걸음 하나. 상세는 그 앱의 길을 우선순위대로 쌓는다 —
//   권하는 길은 펼쳐 두고, 나머지는 «다른 길» 아래에 접는다. 셀프호스트의 앱 등록도 여기서 끝까지 한다(걸음 · 붙여 넣을 값 ·
//   넣을 칸 · [등록]). 길과 상태는 서버가 정한다(org_connect_status — src/org/connect-routes.ts). 이 파일은 그리기만 하고,
//   말은 lib/connect-routes-view.ts(순수 — 시험 있음)가 정한다. 같은 판정을 화면이 다시 하면 AI(연결 스킬)와 화면이 서로 다른 길을 권한다.
//  비밀 값은 이 화면에서만 받는다 — 금고로 바로 가고 다시 보이지 않는다. 칸은 type=password 가 아니다(#1250 — 브라우저가 이 사이트
//   로그인 비밀번호로 저장하려 든다). 레포 도우미 secretInput · secretRow(가림 · 비밀번호 관리자 막기 · [보기])를 쓴다.
//  (#4991) 등록한 뒤에도 같은 칸에서 «앱 등록 보기 · 바꾸기 · 지우기» 를 한다 — 종전엔 등록 칸이 등록 전에만 보여 Client ID 를
//   다른 앱으로 바꾸거나 지울 길이 화면에 없었다(위시스트 2026-10-25). 보일지는 서버가 정하고(can_edit_registration — 매니지드는
//   라이블리가 앱을 쥐어 늘 false), 바꾸거나 지우면 무엇이 끊기는지도 서버가 말한다(org_connect_registration impact — 스킬과 같은 문장).
import {
  aiBrand, aiOffConfirm, aiOffToast, aiRouteProvider, api, chatgptScanErrorText, chatgptSkipText, chatgptWhat, CLAUDE_CONNECTORS_URL, type ConnectAppIn, connectHeadWord,
  isChatgptRoute, looksLikePrivateKey, looksLoopbackAddress, memberOffRoute, openMeModal, type RegistrationIn, regValues, routeBlurb, routeChoiceView, routeCollects, type RouteIn,
  routeLinked, routeName, routeOrder, routeSoonNote, routeStateText, type RowBucket, rowSummary, rowView, scanErrorText, withLoginFirst,
} from '@lively/shell';
import { confirmDialog, el, secretInput, secretRow, svcTile, toast } from '@lively/ui';
import { renderAppClaude, renderChatgptUnits } from './board.js';

export interface ConnectAppStatus extends ConnectAppIn {
  can_register: boolean;
  /** (#4991) 등록한 앱을 이 사람이 보고 바꾸고 지울 수 있나 — 셀프호스트 · 등록 권한 · 앱 준비됨. 옛 서버는 이 칸이 없다(= 안 보인다). */
  can_edit_registration?: boolean;
  connect_url: string | null;
  skill: string;
  note: string | null;
  /** (#5040) 켜져 있는데 자동 수집이 멈춘 수집기 — 연속 실패로 자동 정지. 옛 서버는 이 칸이 없다(= 멈춤 표시 없음). */
  stalled_collectors?: Array<{ id: number; label: string; note: string }>;
}
export interface ConnectStatus {
  prereq: { vault_ready: boolean; callback_url: string | null };
  can_collect?: boolean;
  gateway_url: string | null;
  apps: ConnectAppStatus[];
}

/**
 * 상세의 길 칸에 쓸 앱 — 서버가 그 앱을 길 목록에 실었으면 그것(그 앱만 못 읽었으면 error 가 실려 온다).
 *  상태를 통째로 못 읽었으면 «못 읽음» 칸(다시 불러오기). 길 목록에 원래 없는 앱(관리자가 등록한 앱 · 내려 둔 앱)이면 null —
 *  칸을 세우지 않는다(못 읽은 것이 아니다 — 다시 불러와도 같다).
 */
export function routesAppFor(status: ConnectStatus | null, key: string, label: string): ConnectAppStatus | null {
  if (status) return status.apps.find((a) => a.app === key) ?? null;
  return {
    app: key, label, app_ready: null, routes: null, recommended: null, blocked_before: null,
    can_register: false, connect_url: null, skill: '', note: null, error: '연결 상태를 불러오지 못했습니다',
  };
}

export async function loadConnectStatus(): Promise<ConnectStatus> {
  const r: any = await api('/api/ui/org/connect-status');
  return { prereq: r?.prereq || { vault_ready: true, callback_url: null }, can_collect: typeof r?.can_collect === 'boolean' ? r.can_collect : undefined, gateway_url: r?.gateway_url ?? null, apps: Array.isArray(r?.apps) ? r.apps : [] };
}

// ══ 목록 ═══════════════════════════════════════════════════════════════════════════

const GROUPS: Array<{ b: RowBucket[]; title: string; note: string }> = [
  { b: ['half'], title: '하나만 더 하면 됩니다', note: '수집 상태나 로그인을 확인해 주세요.' },
  { b: ['off'], title: '바로 연결할 수 있습니다', note: '눌러서 안내대로 하면 됩니다' },
  { b: ['on'], title: '연결돼 있습니다', note: '모으고 있거나, Claude 커넥터로 연결해 두었습니다' },
  { b: ['soon'], title: '먼저 준비가 필요합니다', note: '관리자나 라이블리가 먼저 할 일이 있습니다' },
  { b: ['err'], title: '상태를 불러오지 못했습니다', note: '앱을 누르면 그 앱만 다시 불러옵니다' },
];

/** 앱 한 줄 — 이름 · «어떻게 연결돼 있나» · 막힌 앞 길 한 줄 · 다음 걸음 단추. 줄 전체가 그 앱 상세로 간다(걸음은 상세가 이끈다). */
function appRow(a: ConnectAppStatus): HTMLElement {
  const v = rowView(a);
  return el('a', { class: 'cn-row cn-rt-row b-' + v.bucket, href: '#/connect/' + encodeURIComponent(a.app), title: a.label },
    svcTile(a.app, a.label, v.bucket !== 'soon' && v.bucket !== 'err'),
    el('span', { class: 'cn-row-main' },
      el('span', { class: 't' }, el('span', { text: a.label }), v.bucket === 'on' ? el('span', { class: 'cn-dot on', 'aria-label': '모으는 중' }) : null),
      el('span', { class: 'm cn-rt-word', text: v.word }),
      v.blockedNote ? el('span', { class: 'm cn-rt-blk', text: v.blockedNote }) : null),
    v.button ? el('span', { class: 'btn btn-ghost btn-sm cn-rt-btn', text: v.button }) : null,
    el('span', { class: 'cn-row-go', 'aria-hidden': 'true', glyph: '›' }));
}

/** 목록 — 묶음 넷(정할 것 · 바로 연결 · 모으는 중 · 준비 필요)과 요약. 못 읽으면 그 사실만 말한다(거짓 «연결 전» 을 만들지 않는다). */
export function appRows(status: ConnectStatus | null, q = ''): HTMLElement {
  if (!status) return el('p', { class: 'v2-desc', style: 'color:var(--warn-text)', text: '앱 연결 상태를 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.' });
  const hit = status.apps.filter((a) => !q || a.label.toLowerCase().includes(q) || a.app.includes(q));
  const n = rowSummary(status.apps);
  const sum = el('div', { class: 'cn-sum' },
    el('span', { class: 'cn-sum-i on' }, el('b', { text: String(n.on) }), el('span', { text: '연결됨' })),
    ...(n.half ? [el('span', { class: 'cn-sum-i half' }, el('b', { text: String(n.half) }), el('span', { text: '하나만 더' }))] : []),
    el('span', { class: 'cn-sum-i' }, el('b', { text: String(n.off) }), el('span', { text: '바로 연결할 수 있음' })),
    ...(n.soon ? [el('span', { class: 'cn-sum-i soon' }, el('b', { text: String(n.soon) }), el('span', { text: '준비 필요' }))] : []));
  const groups = GROUPS.map((g) => {
    const items = hit.filter((a) => g.b.includes(rowView(a).bucket));
    if (!items.length) return null;
    return el('section', { class: 'cn-group' },
      el('div', { class: 'cn-gh' }, el('b', { text: g.title }), el('span', { class: 'n', text: String(items.length) }), el('span', { class: 'h', text: g.note })),
      el('div', { class: 'cn-list cn-rt-list' }, ...items.map(appRow)));
  }).filter(Boolean) as HTMLElement[];
  const warn = status.prereq.vault_ready === false
    ? el('p', { class: 'cn-arrived off' }, el('b', { text: '연결 정보를 저장할 수 없는 상태입니다. ' }),
      el('span', { text: '라이블리를 설치하고 운영하는 분에게 인증 정보 저장용 키(CONNECTOR_SECRET_KEY)를 설정해 달라고 부탁해 주세요. 설정하기 전에는 어떤 앱도 연결할 수 없습니다.' }))
    : null;
  return el('div', { class: 'cn-rt-list-wrap' }, ...(warn ? [warn] : []), sum,
    ...(groups.length ? groups : [el('p', { class: 'v2-empty', text: q ? `'${q}' 와(과) 맞는 앱이 없습니다.` : '연결할 수 있는 앱이 없습니다.' })]));
}

/** 내 연결 표(me-logins SvcView)의 줄 — 길 목록 밖의 줄을 그리는 데 쓰는 칸만. */
export interface OtherAppIn { key: string; label: string; dynamic?: boolean }

/**
 * 길 목록(org_connect_status 의 앱 아홉) 밖의 줄.
 *  · 관리자가 등록한 «표에 없는 앱»(me-logins svcFromConnector — dynamic) — AI 가 내 계정으로 직접 쓰는 연결이라 자료를 모으는 길은 없다.
 *    원준 2026-08-21 «표에 없는 커넥터도 흘려보내지 않는다».
 *  · 연결 상태를 못 읽었을 때(권한 · 서버 오류) — 앱마다 상세로 들어갈 줄만(거짓 «연결 전» 을 만들지 않는다).
 */
export function otherRows(view: { all: OtherAppIn[]; connected: OtherAppIn[] } | null, status: ConnectStatus | null, q: string): HTMLElement[] {
  if (!view) return [];
  const hit = (s: OtherAppIn): boolean => !q || s.label.toLowerCase().includes(q) || s.key.includes(q);
  const isOn = (s: OtherAppIn): boolean => view.connected.some((x) => x.key === s.key);
  const row = (s: OtherAppIn, word: string): HTMLElement => el('a', { class: 'cn-row cn-rt-row b-off', href: '#/connect/' + encodeURIComponent(s.key), title: s.label },
    svcTile(s.key, s.label, true),
    el('span', { class: 'cn-row-main' },
      el('span', { class: 't' }, el('span', { text: s.label }), isOn(s) ? el('span', { class: 'cn-dot on', 'aria-label': '연결됨' }) : null),
      el('span', { class: 'm cn-rt-word', text: word })),
    el('span', { class: 'cn-row-go', 'aria-hidden': 'true', glyph: '›' }));
  const group = (title: string, note: string, items: HTMLElement[]): HTMLElement => el('section', { class: 'cn-group' },
    el('div', { class: 'cn-gh' }, el('b', { text: title }), el('span', { class: 'n', text: String(items.length) }), el('span', { class: 'h', text: note })),
    el('div', { class: 'cn-list cn-rt-list' }, ...items));
  const out: HTMLElement[] = [];
  const known = new Set((status?.apps ?? []).map((a) => a.app));
  if (!status) {
    const base = view.all.filter((s) => !s.dynamic && hit(s));
    if (base.length) out.push(group('앱', '앱을 누르면 그 앱의 연결을 볼 수 있습니다', base.map((s) => row(s, isOn(s) ? '내 계정으로 연결됨' : '앱을 눌러 연결 상태를 봐 주세요'))));
  }
  const dyn = view.all.filter((s) => s.dynamic && !known.has(s.key) && hit(s));
  if (dyn.length) out.push(group('그 밖에 연결할 수 있는 앱', '관리자가 등록한 앱입니다. AI가 내 계정으로 직접 쓰고, 자료로 저장하지는 않습니다',
    dyn.map((s) => row(s, isOn(s) ? '내 계정으로 연결됨' : '아직 연결하지 않았습니다. 계정으로 한 번 허용하면 됩니다'))));
  return out;
}

// ══ 상세 — 연결 길 ═══════════════════════════════════════════════════════════════════

export interface RoutesCtx {
  /**
   * (#5999) 이 앱의 연결을 AI 세션에 맡긴다 — 데스크톱 앱에서 연결된 AI 가 있을 때만 온다(연결 화면이 건넨다). 있으면 [연결] 은 이것이고,
   *  종전의 직접 연결(계정 허용 · 토큰 넣기 · 범위 정하기)은 그 옆의 작은 단추로 남는다(세션이 막혔을 때의 길).
   */
  aiConnect?: (() => void) | null;
  /**
   * (#5999) 이 앱을 **그 AI 계정(ChatGPT)에 연결하는 일**을 연결 도우미에게 맡긴다 — ChatGPT 길 칸의 [ChatGPT 로 연결] 이 부른다.
   *  aiConnect 와 따로다: aiConnect 는 «이 앱을 연결» (도우미가 권하는 길을 고른다)이고, 이것은 사람이 고른 길을 말에 싣는다.
   *  이미 다른 길로 이어진 앱의 상세에도 온다(그 앱의 [연결] 은 맡길 것이 없어도 ChatGPT 길은 따로 이을 수 있다). 없으면 직접 여는 링크만 남는다.
   */
  aiVia?: ((provider: 'claude' | 'chatgpt') => void) | null;
  /**
   * (#5999 · 2026-12-15) 그 AI 의 로그인이 라이블리에 없는 것이 확인됐으면 «로그인하고 이어서 연결» 을 시작하는 일, 아니면(있다 · 모른다) null.
   *  가져오기 화면이 건넨다 — 카드의 [로그인하기] 가 다른 창을 여는 대신 가져오기의 로그인 차례로 가고, 끝나면 그 연결로 이어진다.
   */
  loginFirst?: ((provider: 'claude' | 'chatgpt') => (() => void) | null) | null;
  /** 라이블리 앱으로 그 자리에서 계정 연결을 시작한다(슬랙·깃허브처럼 한 번에 되는 앱). 없으면 아래 «자료 가져오기» 칸으로 보낸다. */
  startAppConnect: (() => void) | null;
  /** 아래 «자료 가져오기» 칸으로 — 범위 정하기 · 켜기 · 그 앱만의 연결 단추가 거기 있다. */
  toCollect: () => void;
  /** 개인 토큰 창. */
  openToken: (() => void) | null;
  /** (#6921) 저장해 둔 토큰을 앱에 다시 물어본다 — 확인하지 못한 토큰의 [다시 확인]. */
  recheckToken?: (() => Promise<void>) | null;
  /** 다시 그린다(서버를 다시 읽는다). */
  reload: () => void;
  /** 워크스페이스 관리 권한 — 공개 주소 넣기. */
  canManage: boolean;
}

/** 상세 맨 위 «연결 길» 칸 — 권하는 길 펼침 + «다른 길». */
export function routesSection(a: ConnectAppStatus, ctx: RoutesCtx): HTMLElement {
  const head = el('div', { class: 'cn-gh' }, el('b', { role: 'heading', 'aria-level': '2', text: '연결하는 길' }), el('span', { class: 'h', text: '위에 있을수록 권장하는 방법입니다' }));
  if (a.error || !Array.isArray(a.routes)) {
    //  못 읽었으면 막다른 칸으로 두지 않는다 — 다시 불러오기 단추와, 그래도 안 되면 할 수 있는 일(아래 칸 · [연결 도와줘]).
    return el('section', { class: 'cn-sect cn-rt', id: 'cn-routes' }, head,
      el('div', { class: 'cn-rt-card' },
        el('p', { class: 'cn-rt-st', style: 'color:var(--warn-text)', text: `${a.label} 연결 상태를 불러오지 못했습니다.` }),
        el('p', { class: 'cn-rt-bl', text: '잠시 뒤 다시 불러와 주세요. 그동안은 아래 칸에서 직접 켜거나, 목록 위 [연결 도와줘]로 AI에게 맡길 수 있습니다.' }),
        el('div', { class: 'cn-rt-body' }, el('div', { class: 'cn-rt-acts' }, btn('다시 불러오기', ctx.reload, true)))));
  }
  const { first, rest } = routeOrder(a);
  const kids: HTMLElement[] = [];
  if (first) {
    const c = routeCard(first, a, ctx, true);
    kids.push(c.node);
    c.load?.();
  }
  if (rest.length) {
    const cards = rest.map((r) => routeCard(r, a, ctx, false));
    const more = el('details', { class: 'cn-rt-more' },
      el('summary', { text: `다른 길 ${rest.length}가지` }), ...cards.map((c) => c.node)) as HTMLDetailsElement;
    //  접힌 칸은 펼 때 불러온다 — 구성원·수집 단위 조회 다섯 건을 아무도 안 보는 칸 때문에 매번 부르지 않게.
    let loaded = false;
    more.addEventListener('toggle', () => { if (more.open && !loaded) { loaded = true; for (const c of cards) c.load?.(); } });
    kids.push(more);
  }
  if (!kids.length) kids.push(el('p', { class: 'v2-desc', text: `지금은 ${a.label} 앱을 연결할 수 있는 방법이 없습니다.` }));
  const choice = routeChoiceRow(a, ctx);
  if (choice) kids.push(choice);
  return el('section', { class: 'cn-sect cn-rt', id: 'cn-routes' }, head, ...kids);
}

/**
 * (#5999 결정 6) 관리자에게만 — 이 워크스페이스가 이 앱을 어느 길로 연결할지. 구성원에게는 늘 길 하나만 보인다(서버가 고른다).
 *  길이 하나뿐인 앱 · 바꿀 수 없는 사람에게는 그리지 않는다(routeChoiceView 가 null).
 */
function routeChoiceRow(a: ConnectAppStatus, ctx: RoutesCtx): HTMLElement | null {
  const v = routeChoiceView(a);
  if (!v) return null;
  const sel = el('select', { class: 'dst-in dst-in-sm', 'aria-label': `${a.label} 연결 방식` }) as HTMLSelectElement;
  for (const o of v.options) sel.append(el('option', { value: o.value, text: o.text }));
  sel.value = v.value;
  sel.addEventListener('change', async () => {
    sel.disabled = true;
    try {
      await api('/api/ui/org/connect/route', { method: 'POST', body: JSON.stringify({ app: a.app, route: sel.value }) });
      toast('연결 방식을 바꿨습니다');
      ctx.reload();
    } catch (e) {
      toast(`바꾸지 못했습니다. ${(e as Error)?.message || e}`, true);
      sel.value = v.value; sel.disabled = false;
    }
  });
  return el('details', { class: 'cn-rt-more' },
    el('summary', { text: '연결 방식 정하기(관리자)' }),
    el('div', { class: 'cn-rt-card' },
      el('p', { class: 'cn-rt-bl', text: `구성원에게는 ${a.label} 연결 방법이 하나만 보입니다. 어떤 방법을 보여 줄지 여기서 정합니다. 이미 다른 방법으로 연결해 자료를 가져오고 있는 사람의 연결은 그대로 둡니다.` }),
      el('div', { class: 'cn-rt-body' }, sel)));
}

/**
 * (#5999 결정 4) 상세 화면의 길 칸들을 **자리별로** 내준다 — 화면은 «연결 한 번 → 켜고 끄기» 로 선다(detail.ts).
 *  · connect — 구성원 토큰 길 하나(서버가 이미 하나로 추렸다). 이 앱을 잇는 유일한 «연결» 칸이다. 없으면 null.
 *  · claude  — 내 Claude 계정으로 모으는 길. 연결이 아니라 켜고 끄는 것 쪽이라 화면이 «더 보기» 아래에 둔다. 없으면 null.
 *  · chatgpt — (#5999) 내 ChatGPT 계정에 연결해 두는 길(켜진 워크스페이스의 그 앱에만 온다). Claude 길 아래에 둔다. 없으면 null.
 *  · admin   — 관리자의 «연결 방식 정하기»(길이 둘 이상인 앱만). 없으면 null.
 *  상태를 못 읽었으면 connect 에 «다시 불러오기» 칸이 온다(막다른 칸으로 두지 않는다).
 */
export function routeParts(a: ConnectAppStatus, ctx: RoutesCtx): {
  connect: HTMLElement | null; claude: { node: HTMLElement; load: (() => void) | null } | null;
  chatgpt: { node: HTMLElement; load: (() => void) | null } | null; admin: HTMLElement | null;
  /** 구성원 토큰 길로 이미 이어져 있나(모으는 중 · 범위만 남음). 상태를 못 읽었으면 false. */
  linked: boolean;
} {
  if (a.error || !Array.isArray(a.routes)) {
    return {
      connect: el('div', { class: 'cn-rt-card' },
        el('p', { class: 'cn-rt-st', style: 'color:var(--warn-text)', text: `${a.label} 연결 상태를 불러오지 못했습니다.` }),
        el('div', { class: 'cn-rt-body' }, el('div', { class: 'cn-rt-acts' }, btn('다시 불러오기', ctx.reload, true)))),
      claude: null, chatgpt: null, admin: null, linked: false,
    };
  }
  const mine = a.routes.find((r) => r.kind !== 'ai') ?? null;
  //  ai 길은 제공자로 가른다 — 첫 ai 길을 Claude 칸에 그리면, Claude 길이 없는 앱에서 ChatGPT 길이 «내 Claude 계정으로 모으기» 아래에 선다.
  //  (#5999) 로그인이 빠진 것을 화면이 알면 «로그인부터» 를 싣는다 — 서버가 확인한 적이 없어도(needs 없음) 카드의 말과 단추가 하나다.
  const first = (r: RouteIn | null): RouteIn | null => (r && ctx.loginFirst?.(aiRouteProvider(r)) ? withLoginFirst(r) : r);
  const ai = first(a.routes.find((r) => r.kind === 'ai' && !isChatgptRoute(r)) ?? null);
  const gpt = first(a.routes.find((r) => isChatgptRoute(r)) ?? null);
  const c = mine ? routeCard(mine, a, ctx, true, true) : null;
  c?.load?.();
  return {
    connect: c ? c.node : null, claude: ai ? routeCard(ai, a, ctx, false) : null, chatgpt: gpt ? routeCard(gpt, a, ctx, false) : null,
    admin: routeChoiceRow(a, ctx), linked: routeLinked(mine),
  };
}

function routeCard(r: RouteIn, a: ConnectAppStatus, ctx: RoutesCtx, primary: boolean, plain = false): { node: HTMLElement; load: (() => void) | null } {
  const body = el('div', { class: 'cn-rt-body' });
  const node = el('div', { class: 'cn-rt-card' + (primary ? ' primary' : '') + ' s-' + r.state },
    el('div', { class: 'cn-rt-hd' },
      //  plain — 길이 하나뿐인 «연결» 칸. 길 이름 대신 «연결됐나» 를 말하고, «권하는 길» 딱지는 달지 않는다(고를 것이 없다).
      el('b', { text: plain ? connectHeadWord(r) : routeName(r) }),
      primary && !plain ? el('span', { class: 'cn-rt-rec', text: '권하는 길' }) : null,
      plain && r.state === 'collecting' && !r.stalled ? null : el('span', { class: 'cn-rt-st', text: routeStateText(r, a) })),
    //  이미 이어진 «연결» 칸에는 길 설명을 되풀이하지 않는다 — 연결할 때만 읽을 글이다.
    //  (#5999) 맡길 길이 있고 아직 연결 전이면 «AI 가 대신 한다» 를 먼저 말한다 — 그때 사람이 읽을 것은 길의 절차가 아니라 자기 몫(로그인)이다.
    //  (#5999) ChatGPT 길은 제 말을 쓴다 — 그 칸의 단추는 [연결] 이 아니라 [ChatGPT 로 연결] 이고, 로그인할 곳도 그 앱이 아니라 ChatGPT 다.
    //  (#5999) 내가 꺼 둔 길 — 길의 절차 대신 «다시 켜면 어떻게 되나» 한 줄(켜는 단추가 바로 아래 선다).
    plain && routeLinked(r) ? null : el('p', { class: 'cn-rt-bl', text: r.connection_only
      ? (memberOffRoute(r) ? '라이블리에서 이 연결을 다시 사용할 수 있습니다.' : routeBlurb(r, a.label, a.app))
      : memberOffRoute(r) ? MEMBER_OFF_BLURB : isChatgptRoute(r)
      ? (ctx.aiVia && !r.needs && (r.state === 'connect' || r.state === 'reconnect') ? aiViaBlurb(r) : routeBlurb(r, a.label, a.app))
      : ctx.aiConnect && (r.state === 'connect' || (r.state === 'register' && !!a.registration))
        ? aiConnectBlurb(a.label, r.state) : routeBlurb(r, a.label, a.app) }),
    //  (#5999) 아직 모으지 못하는 길(ChatGPT) — 연결해도 수집이 시작되지 않는다는 한 줄을 단추보다 먼저 보인다(거짓 «모으는 중» 을 만들지 않는다).
    routeSoonNote(r) ? el('p', { class: 'cn-rt-bl cn-rt-soon', style: 'color:var(--warn-text)', text: routeSoonNote(r)! }) : null,
    body);
  return { node, load: fillRouteBody(body, r, a, ctx, plain) };
}

/** (#5999) 맡길 때의 한 줄 — 사람 몫이 무엇인지만 말한다. */
function aiConnectBlurb(label: string, state: string): string {
  if (state === 'register') return `${label} 쪽 앱 준비부터 AI가 옆 브라우저에서 대신 합니다. 로그인만 해 주시면 됩니다.`;
  return `[연결]을 누르면 AI가 옆 브라우저에서 대신 연결합니다. ${label} 로그인만 해 주시면 됩니다.`;
}

/** (#5999) ChatGPT 길을 맡길 때의 한 줄 — 누가 무엇을 하고 사람 몫이 무엇인지. */
function aiViaBlurb(r: RouteIn): string {
  const ai = aiBrand(r);
  return `[${ai}로 ${r.state === 'reconnect' ? '다시 ' : ''}연결]을 누르면 AI가 옆 브라우저에서 ${ai}에 대신 연결합니다. 로그인이나 권한 확인이 필요할 때 알려 드립니다.`;
}

/** (#5999) 내가 꺼 둔 길의 한 줄 — 다시 켜면 무엇이 일어나고 무엇이 그대로인지. */
const MEMBER_OFF_BLURB = '다시 켜면 그때부터 계속 모읍니다. 이미 모은 자료는 그대로 있습니다.';

/**
 * (#5999 · 2026-12-14) 이 앱의 그 `ai` 길을 나에게만 켜고 끈다(서버 me_connect_route_set). 성공하면 true — 알림은 여기서 낸다.
 *  끄기 전 확인은 부르는 쪽이 한다(detail.ts appDisconnector) — 켜기는 묻지 않는다(잃는 것이 없다).
 */
export async function setAiRoutes(a: Pick<ConnectAppIn, 'app' | 'label'>, routes: ReadonlyArray<Pick<RouteIn, 'kind' | 'provider'>>, on: boolean): Promise<boolean> {
  let done = 0;
  try {
    for (const r of routes) {
      await api('/api/ui/me/connect/route', { method: 'POST', body: JSON.stringify({ app: a.app, provider: aiRouteProvider(r), enabled: on }) });
      done++;
    }
    toast(aiOffToast(a.label, routes, on));
    return true;
  } catch (e: any) {
    //  두 길을 차례로 바꾸다 둘째에서 실패하면 첫째는 이미 바뀌었다 — 그렇게 말하고 true 를 돌려 부른 쪽이 화면을 다시 읽게 한다.
    toast(`${done ? '일부만 ' : ''}${on ? '다시 켜지' : '끄지'} 못했습니다. ${(e && e.message) || e}`, true);
    return done > 0;
  }
}

/** (#5999) 내가 꺼 둔 길의 [다시 켜기] — 켜고 나면 화면을 다시 그린다(길 상태가 바뀐다). */
function turnOnBtn(a: ConnectAppStatus, r: RouteIn, reload: () => void): HTMLButtonElement {
  const b = btn('다시 켜기', async () => {
    b.disabled = true; b.textContent = '켜는 중…';
    await setAiRoutes(a, [r], true);
    reload();
  }, true);
  return b;
}

function btn(text: string, onclick: () => void, primary = false): HTMLButtonElement {
  return el('button', { class: 'btn btn-sm ' + (primary ? 'btn-primary' : 'btn-ghost'), type: 'button', text, onclick }) as HTMLButtonElement;
}

/** 길 칸 안 — 그 길의 단추와 칸. 따로 불러올 것이 있으면(Claude 길의 구성원·모으는 곳) 그 일을 돌려준다(펼칠 때 부른다). */
function fillRouteBody(body: HTMLElement, r: RouteIn, a: ConnectAppStatus, ctx: RoutesCtx, plain = false): (() => void) | null {
  const acts = el('div', { class: 'cn-rt-acts' });
  if (r.kind === 'app') {
    if (r.state === 'register' && a.registration) {
      //  앱 등록(관리자)도 맡길 수 있다 — 그 앱의 연결 스킬이 «앱 준비» 부터 한다. 직접 넣는 칸은 그대로 아래에 둔다.
      if (ctx.aiConnect) body.appendChild(el('div', { class: 'cn-rt-acts' }, btn('AI에게 맡기기', ctx.aiConnect, true)));
      body.appendChild(registrationPanel(a, a.registration, ctx, true));
      return null;
    }
    if (r.state === 'ask_admin' && a.app_ready === false) {
      body.appendChild(adminAsk(a, '라이블리 관리자에게 이 화면 주소를 보내 앱 등록을 부탁해 주세요.'));
      if (a.registration) body.appendChild(el('details', { class: 'cn-rt-more' }, el('summary', { text: '관리자가 할 일 보기' }), registrationPanel(a, a.registration, ctx, false)));
      return null;
    }
    if (r.state === 'connect') {
      if (ctx.aiConnect) acts.append(btn('연결', ctx.aiConnect, true), btn('직접 연결', ctx.startAppConnect || ctx.toCollect));
      else acts.appendChild(ctx.startAppConnect ? btn('연결', ctx.startAppConnect, true) : btn('아래 [자료 가져오기]에서 켜기', ctx.toCollect, true));
    }
    if (r.state === 'set_scope') acts.appendChild(btn('수집 설정', ctx.toCollect, true));
    if (r.state === 'collecting' && r.stalled) body.appendChild(stallPanel(a, ctx));
    if (r.state === 'collecting' && !plain) acts.appendChild(btn('모으는 범위 보기 ↓', ctx.toCollect));   // «연결» 칸(plain)에서는 바로 아래 줄이 범위다
    if (r.state === 'ask_admin') body.appendChild(adminAsk(a, '수집을 켜는 건 관리자가 합니다. 관리자에게 이 화면 주소를 보내 주세요.'));
    if (a.can_edit_registration) {
      //  등록한 뒤의 칸은 접어 둔다 — 늘 쓰는 일이 아니고, 펼 때 불러온다(구성원 연결 수를 세는 조회를 아무도 안 보는 칸 때문에 매번 부르지 않게).
      if (acts.childNodes.length) body.appendChild(acts);
      body.appendChild(registrationManage(a, ctx));
      return null;
    }
  } else if (r.connection_only && r.kind === 'ai') {
    if (memberOffRoute(r)) { acts.appendChild(turnOnBtn(a, r, ctx.reload)); body.append(acts); return null; }
    if (r.state === 'off') return null;
    const provider = aiRouteProvider(r), ai = aiBrand(r);
    if (r.needs) {
      acts.appendChild(btn(`${ai} 로그인하기`, ctx.loginFirst?.(provider) ?? (() => openMeModal({ tab: 'aiacct' })), true));
    } else if (r.state === 'connected') {
      acts.appendChild(btn('라이블리에서 끄기', async () => {
        if (await confirmDialog({ ...aiOffConfirm(a.label, [r]), danger: true }) && await setAiRoutes(a, [r], false)) ctx.reload();
      }));
    } else {
      const label = `${ai}로 ${r.state === 'reconnect' ? '다시 ' : ''}연결`;
      if (ctx.aiVia) acts.appendChild(btn(label, () => ctx.aiVia!(provider), true));
      const url = provider === 'claude' ? CLAUDE_CONNECTORS_URL : httpsUrl(r.ai_connect_url);
      if (url) acts.appendChild(el('a', { class: 'btn btn-sm ' + (ctx.aiVia ? 'btn-ghost' : 'btn-primary'),
        href: url, target: '_blank', rel: 'noopener noreferrer', glyph: [ctx.aiVia ? `${ai}에서 직접 열기` : label, '↗'] }));
    }
    acts.appendChild(refreshBtn(ctx.reload, r.provider));
    body.append(acts);
    return null;
  } else if (isChatgptRoute(r)) {
    // ChatGPT에 연결해 둔 지메일 · 슬랙은 [모으기 시작]을 눌러 도우미가 범위와 첫 수집을 확인한다.
    if (memberOffRoute(r)) { body.append(el('div', { class: 'cn-rt-acts' }, turnOnBtn(a, r, ctx.reload))); return null; }
    if (r.state === 'off') return null;
    const ai = aiBrand(r);
    if (r.needs === 'chatgpt_login') {
      acts.appendChild(btn(`${ai} 로그인하기`, ctx.loginFirst?.('chatgpt') ?? (() => openMeModal({ tab: 'aiacct' })), true));
      //  «로그인부터» 는 마지막 확인 기록의 사유다 — 로그인을 마친 뒤 다시 재야 풀린다. 이 단추가 없으면 카드가 «로그인부터» 에 머문다(격리 리뷰).
      acts.appendChild(refreshBtn(ctx.reload, 'chatgpt'));
    } else {
      if (r.state === 'connect' || r.state === 'reconnect') {
        const again = r.state === 'reconnect';
        //  데스크톱 도우미는 ChatGPT 웹에서 연결하고 로그인과 권한 동의를 넘긴다. 직접 여는 링크는 서버가 준 https 주소만 쓴다.
        if (ctx.aiVia) acts.appendChild(btn(again ? `${ai}로 다시 연결` : `${ai}로 연결`, () => ctx.aiVia!('chatgpt'), true));
        const url = httpsUrl(r.ai_connect_url);
        if (url) {
          acts.appendChild(el('a', { class: 'btn btn-sm ' + (ctx.aiVia ? 'btn-ghost' : 'btn-primary'), href: url, target: '_blank', rel: 'noopener noreferrer',
            glyph: [ctx.aiVia ? `${ai}에서 직접 열기` : again ? `${ai}에서 다시 연결` : `${ai}에서 연결`, '↗'],
            title: `${ai} 웹의 앱 화면을 엽니다. 라이블리에 로그인해 둔 그 ${ai} 계정이어야 합니다.` }));
        }
      }
      if (r.state === 'connected' && routeCollects(r)) {
        const what = chatgptWhat(r, a.label);
        if (ctx.aiVia) acts.appendChild(btn(`${what} 모으기 시작`, () => ctx.aiVia!('chatgpt'), true));
        else body.append(el('p', { class: 'cn-rt-bl', text: `데스크톱 앱의 가져오기에서 ${what} 수집을 켤 수 있습니다.` }));
      }
      acts.appendChild(refreshBtn(ctx.reload, 'chatgpt'));
    }
    body.append(acts);
    if (r.state === 'collecting') {
      const units = el('div');
      body.append(units);
      return () => { void renderChatgptUnits(units, r.ai_app === 'slack' ? 'slack' : 'gmail', ctx.reload); };
    }
    return null;
  } else if (r.kind === 'ai') {
    //  (#5999) 내가 꺼 둔 길 — [다시 켜기] 하나. 관리자가 끈 길 · 못 읽은 길은 종전대로 단추가 없다(내가 켤 수 없다).
    if (memberOffRoute(r)) { body.append(el('div', { class: 'cn-rt-acts' }, turnOnBtn(a, r, ctx.reload))); return null; }
    if (r.state === 'off') return null;
    //  (#6921) 다른 계정의 메일함이 연결돼 있으면 «연결됨» 이어도 다시 연결해야 모인다.
    const again = r.state === 'reconnect' || (!!r.trouble && r.trouble.code !== 'stuck');
    if (r.needs === 'claude_login') acts.appendChild(btn('Claude 로그인하기', ctx.loginFirst?.('claude') ?? (() => openMeModal({ tab: 'aiacct' })), true));
    else if (r.state === 'connect' || again) {
      //  (#6921) 아웃룩은 모으기 전부터 이 칸에서 도우미에게 맡길 수 있었다 — 모으는 길이 되어도 그 단추를 남긴다.
      const via = r.ai_app === 'outlook' ? ctx.aiVia : null;
      if (via) acts.appendChild(btn(`Claude로 ${again ? '다시 ' : ''}연결`, () => via('claude'), true));
      acts.appendChild(el('a', { class: 'btn btn-sm ' + (via ? 'btn-ghost' : 'btn-primary'), href: CLAUDE_CONNECTORS_URL, target: '_blank', rel: 'noopener', glyph: again ? 'Claude에서 다시 연결 ↗' : 'Claude에서 연결 ↗',
        title: 'Claude 웹의 커넥터 설정을 엽니다. 라이블리에 로그인해 둔 그 Claude 계정이어야 합니다.' }));
    }
    //  «로그인부터» 에도 [다시 확인] 을 둔다(ChatGPT 칸과 같은 까닭) — 이 말은 마지막 확인의 사유라, 로그인한 뒤 다시 재지 않으면 카드가 또 로그인을 청한다.
    acts.appendChild(refreshBtn(ctx.reload));
    const who = el('div', { class: 'cn-rt-who' });
    body.append(acts, who);
    //  공개범위·모을지를 바꿔도 길 상태는 그대로라 화면 전체를 다시 그리지 않는다(그 칸만 다시 그린다 — renderAppClaude 안의 repaint).
    const aiApp = r.ai_app;
    return aiApp ? () => { void renderAppClaude(who, aiApp); } : null;
  } else {
    if (r.token_check === 'unchecked' && ctx.recheckToken) {
      const again: HTMLButtonElement = btn('다시 확인', () => { again.disabled = true; again.textContent = '확인하는 중…'; void ctx.recheckToken!(); }, true);
      acts.appendChild(again);
      if (ctx.openToken) acts.appendChild(btn('토큰 다시 넣기', ctx.openToken));
    } else if (r.token_check) {
      //  거절된 토큰 — 먼저 할 일은 새 토큰을 넣는 것이다. AI 에게 맡기는 길은 옆에 남긴다.
      if (ctx.openToken) acts.appendChild(btn('토큰 다시 넣기', ctx.openToken, true));
      if (ctx.aiConnect) acts.appendChild(btn('AI에게 맡기기', ctx.aiConnect));
    }
    if (r.state === 'connect') {
      //  개인 토큰 길 — 맡기면 AI 가 그 서비스의 토큰 화면에서 만들어 저장한다(사람은 로그인만). 직접 넣는 창은 옆에 남긴다.
      if (ctx.aiConnect) { acts.appendChild(btn('연결', ctx.aiConnect, true)); if (ctx.openToken) acts.appendChild(btn('토큰 직접 넣기', ctx.openToken)); }
      else if (ctx.openToken) acts.appendChild(btn('토큰 넣기', ctx.openToken, true));
    }
    if (r.state === 'set_scope') acts.appendChild(btn('수집 설정', ctx.toCollect, true));
    if (r.state === 'collecting' && r.stalled) body.appendChild(stallPanel(a, ctx));
    if (r.state === 'collecting' && !plain) acts.appendChild(btn('모으는 범위 보기 ↓', ctx.toCollect));   // «연결» 칸(plain)에서는 바로 아래 줄이 범위다
    if (r.state === 'ask_admin') body.appendChild(adminAsk(a, '수집을 켜는 건 관리자가 합니다. 관리자에게 이 화면 주소를 보내 주세요.'));
  }
  if (acts.childNodes.length) body.appendChild(acts);
  return null;
}

/**
 * (#5040) 멈춘 자동 수집 — 무엇이 왜 멈췄나(서버가 쓴 문장 그대로) + [다시 켜기](관리 권한).
 *  다시 켜기는 수집기 켜기 저장이다 — 서버가 그 주기 잡을 켜며 연속 실패 횟수와 자동 정지 표시를 함께 푼다(collectors.ts syncCollectorJob).
 *  원인이 그대로면 다섯 번 실패한 뒤 다시 멈춘다 — 그래서 이유를 먼저 보여 준다.
 */
function stallPanel(a: ConnectAppStatus, ctx: RoutesCtx): HTMLElement {
  const list = Array.isArray(a.stalled_collectors) ? a.stalled_collectors : [];
  const box = el('div', { class: 'cn-rt-stall' },
    ...list.map((s) => el('p', { class: 'cn-rt-bl', style: 'color:var(--warn-text)', text: s.note })));
  if (ctx.canManage && list.length) {
    const b = btn('다시 켜기', async () => {
      b.disabled = true; b.textContent = '켜는 중…';
      try {
        for (const s of list) await api('/api/ui/org/collectors', { method: 'POST', body: JSON.stringify({ id: s.id, enabled: true }) });
        toast('자동 수집을 다시 켰습니다. 다음 주기부터 계속 모읍니다.');
      } catch (e: any) { toast(`다시 켜지 못했습니다. ${(e && e.message) || e}`, true); }
      ctx.reload();
    }, true);
    box.appendChild(el('div', { class: 'cn-rt-acts' }, b));
  } else if (list.length) {
    box.appendChild(el('p', { class: 'cn-rt-bl', text: '다시 켜는 건 관리자가 합니다. 관리자에게 이 화면 주소를 보내 주세요.' }));
  }
  return box;
}

/** 서버가 준 주소라도 여는 주소는 https 만 — javascript: · file: 등을 링크로 세우지 않는다. 아니면 null. */
function httpsUrl(u: string | null | undefined): string | null {
  try { return u && new URL(u).protocol === 'https:' ? u : null; } catch (_) { return null; }
}

/**
 * [다시 확인] — 서버가 내 AI 계정에 연결된 앱을 다시 본다(15초 안에 다시 누르면 방금 값).
 *  provider 를 주지 않으면 Claude(종전 — 빈 본문). 'chatgpt' 면 내 ChatGPT 계정에 연결된 앱을 본다(#5999).
 */
function refreshBtn(reload: () => void, provider?: 'chatgpt'): HTMLButtonElement {
  const b = btn('다시 확인', async () => {
    b.disabled = true; b.textContent = '확인하는 중…';
    try {
      const r: any = await api('/api/ui/me/ai-connectors/refresh', { method: 'POST', body: provider ? JSON.stringify({ provider }) : '{}' });
      if (provider === 'chatgpt') {
        const skip = chatgptSkipText(r?.skipped);
        if (skip) toast(skip);
        else if (r?.record?.scan && !r.record.scan.ok) toast(chatgptScanErrorText(r.record.scan.error));
        else toast('연결한 앱을 새로 확인했습니다.');
      }
      else if (r?.skipped === 'policy-off') toast('이 워크스페이스는 구성원의 Claude 커넥터를 쓰지 않습니다. 관리자가 정한 설정입니다.');
      else if (r?.skipped === 'recent') toast('방금 확인한 값입니다. 잠시 뒤 다시 눌러 주세요.');
      else if (r?.record?.scan && !r.record.scan.ok) toast(scanErrorText(r.record.scan.error));
      else toast('연결한 앱을 새로 확인했습니다.');
    } catch (e: any) { toast(`확인하지 못했습니다. ${(e && e.message) || e}`, true); }
    reload();
  });
  return b;
}

/** 남이 할 일 — 무엇을 부탁하면 되는지 한 줄과 이 화면 주소 복사. */
function adminAsk(a: ConnectAppStatus, say: string): HTMLElement {
  const url = a.connect_url || location.href;
  return el('div', { class: 'cn-rt-ask' },
    el('span', { text: say }),
    btn('주소 복사', () => { void copyText(url, '이 화면 주소를 복사했습니다. 관리자에게 보내 주세요.'); }));
}

async function copyText(text: string, done: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch (_) { toast('복사하지 못했습니다. 직접 선택해서 복사해 주세요.', true); }
}

// ══ 앱 등록 칸 ═══════════════════════════════════════════════════════════════════════

/**
 * 앱 등록 — 누가 · 몇 분 → (공개 주소가 없으면 그것부터) → 걸음(링크 · 붙여 넣을 값) → 넣을 칸 → [등록]. editable=false 면 읽기만(관리자가 할 일 보기).
 *  mode='replace'(#4991) 는 등록한 뒤 값을 바꿀 때 — 같은 앱의 값만 새로 넣는 일이 많아 걸음은 접어 두고, 단추는 [바꾸기].
 */
function registrationPanel(a: ConnectAppStatus, reg: RegistrationIn, ctx: RoutesCtx, editable: boolean, mode: 'register' | 'replace' = 'register'): HTMLElement {
  const wrap = el('div', { class: 'cn-reg' });
  if (mode === 'register') wrap.appendChild(el('p', { class: 'cn-reg-who', text: `만들 것: ${reg.what} · 할 수 있는 사람: ${reg.who} · 약 ${reg.minutes}분` }));
  if (reg.missing.length) wrap.appendChild(addressFirst(ctx));
  const ol = el('ol', { class: 'cn-reg-steps' });
  for (const s of reg.steps) {
    //  번호는 목록이 붙인다(li 는 list-item 그대로) — 칸 배치는 안쪽 상자가 한다. li 를 flex 로 만들면 번호가 사라진다(화면 실측).
    //  바꾸기 칸의 단추는 [바꾸기] 다 — 걸음 글의 «[등록] 을 누릅니다» 를 단추 이름에 맞춘다(안내 데이터는 화면·스킬 한 벌이라 여기서만 바꾼다).
    const text = mode === 'replace' ? s.text.replace('[등록] 을', '[바꾸기] 를') : s.text;
    const li = el('div', { class: 'cn-reg-li' }, el('span', { class: 'cn-reg-t', text }));
    if (s.link) li.appendChild(stepLink(s.link));
    if (s.copy) {
      li.appendChild(s.copy.value
        ? el('div', { class: 'cn-reg-copy' }, el('code', { text: s.copy.value }), copyBtn(s.copy.what, s.copy.value))
        : el('div', { class: 'cn-reg-copy none', text: '공개 주소를 입력하면 여기에 붙여 넣을 값이 보입니다.' }));
    }
    ol.appendChild(el('li', {}, li));
  }
  wrap.appendChild(mode === 'replace'
    ? el('details', { class: 'cn-rt-more' }, el('summary', { text: `새 앱을 만드는 방법 보기 (${reg.who}, 약 ${reg.minutes}분)` }), ol)
    : ol);
  if (editable) wrap.appendChild(regForm(a, reg, ctx, mode));
  if (reg.notes.length) wrap.appendChild(el('div', { class: 'cn-reg-notes' }, el('b', { text: '알아 둘 것' }), el('ul', {}, ...reg.notes.map((n) => el('li', { text: n })))));
  return wrap;
}

/** [복사] — 같은 화면에 여럿이라 무엇을 복사하는지 이름으로 말한다(화면 읽기). */
function copyBtn(what: string, value: string): HTMLButtonElement {
  const name = what === 'callback_url' ? '돌아올 주소' : what === 'gateway_url' ? '라이블리 주소' : '값';
  const b = btn('복사', () => { void copyText(value, `${name}${name === '값' ? '을' : '를'} 복사했습니다.`); });
  b.setAttribute('aria-label', `${name} 복사`);
  return b;
}

function stepLink(link: NonNullable<RegistrationIn['steps'][number]['link']>): HTMLElement {
  if (link.kind === 'url') return el('a', { class: 'btn btn-ghost btn-sm', href: link.url, target: '_blank', rel: 'noopener noreferrer', glyph: [link.label, '↗'] });
  //  슬랙 — 이름·권한·돌아올 주소가 채워진 «앱 만들기» 링크는 서버가 만든다(이 워크스페이스의 공개 주소가 들어간다).
  const b = btn(link.label + ' ↗', async () => {
    b.disabled = true;
    try {
      const r: any = await api('/api/ui/org/slack/app-manifest');
      if (!r?.create_url) throw new Error('앱 만들기 링크를 받지 못했습니다');
      window.open(r.create_url, '_blank', 'noopener');
    } catch (e: any) { toast('앱 만들기 링크를 받지 못했습니다. ' + ((e && e.message) || ''), true); }
    b.disabled = false;
  }, true);
  return b;
}

/** 공개 주소가 없으면 돌아올 주소를 만들 수 없다 — 관리 권한이 있으면 이 자리에서 넣는다(지금 브라우저 주소가 기본값). */
function addressFirst(ctx: RoutesCtx): HTMLElement {
  if (!ctx.canManage) {
    return el('div', { class: 'cn-rt-ask' }, el('span', { text: '먼저 이 워크스페이스의 공개 주소가 필요합니다. 워크스페이스 관리자에게 공개 주소를 입력해 달라고 부탁해 주세요.' }));
  }
  const inp = el('input', { type: 'url', class: 'cn-scope-in', value: location.origin, 'aria-label': '이 워크스페이스의 공개 주소', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
  //  지금 주소가 «이 컴퓨터 자신» 이면 그대로 저장하지 않게 먼저 말한다 — 다른 사람의 브라우저는 그 주소로 못 돌아온다.
  const warn = el('p', { class: 'cn-reg-t', style: 'color:var(--warn-text)' });
  const check = (): void => { warn.textContent = looksLoopbackAddress(inp.value.trim()) ? '이 주소는 이 컴퓨터에서만 열립니다. 다른 사람이 라이블리를 여는 주소(예: https://lively.회사.com)를 입력해 주세요.' : ''; };
  inp.addEventListener('input', check);
  check();
  const save = btn('주소 저장', async () => {
    const v = inp.value.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^/\s]+/.test(v)) { toast('http:// 또는 https://로 시작하는 주소를 입력하세요.', true); inp.focus(); return; }
    save.disabled = true;
    try {
      await api('/api/ui/org/profile', { method: 'POST', body: JSON.stringify({ gateway_url: v }) });
      toast('공개 주소를 저장했습니다.');
      ctx.reload();
    } catch (e: any) { toast('저장하지 못했습니다. ' + ((e && e.message) || ''), true); save.disabled = false; }
  }, true);
  return el('div', { class: 'cn-reg-addr' },
    el('p', { class: 'cn-reg-t', text: '먼저 이 워크스페이스의 공개 주소를 입력하세요. 외부 앱이 연결을 마치고 돌아올 주소를 만드는 데 씁니다. 보통은 지금 브라우저 주소창에 보이는 주소의 앞부분입니다.' }),
    el('div', { class: 'cn-scope-row' }, inp, save), warn);
}

/** 넣을 칸 + [등록] — 값은 금고로 바로 가고 다시 보이지 않는다. 빠진 칸은 서버에 보내기 전에 말한다. replace 는 같은 문으로 덮어쓴다(#4991). */
function regForm(a: ConnectAppStatus, reg: RegistrationIn, ctx: RoutesCtx, mode: 'register' | 'replace' = 'register'): HTMLElement {
  const verb = mode === 'replace' ? '바꾸기' : '등록';
  const vals: Record<string, string> = {};
  const rows = reg.fields.map((f) => {
    if (f.file) {
      //  고르기 전엔 말을 붙이지 않는다 — 브라우저가 이미 «선택된 파일 없음» 을 보인다(두 말이 겹친다).
      const name = el('span', { class: 'cn-reg-file-n' });
      const inp = el('input', { type: 'file', accept: '.pem,application/x-pem-file,text/plain', 'aria-label': f.label }) as HTMLInputElement;
      inp.onchange = async () => {
        const file = inp.files && inp.files[0];
        vals[f.key] = '';
        if (!file) { name.textContent = ''; return; }
        const text = await file.text().catch(() => '');
        if (!looksLikePrivateKey(text)) { name.textContent = `${file.name} 파일은 키 파일이 아닙니다`; toast('Private key 파일(.pem)을 골라 주세요. [Generate a private key]를 눌러 받은 파일입니다.', true); inp.value = ''; return; }
        vals[f.key] = text;
        name.textContent = `${file.name} 파일을 골랐습니다`;
      };
      return el('label', { class: 'cn-reg-f' }, el('span', { class: 'k', text: f.label }), el('span', { class: 'cn-reg-file' }, inp, name));
    }
    const inp = f.secret
      ? secretInput({ class: 'cn-scope-in', placeholder: f.label, 'aria-label': f.label })
      : el('input', { type: 'text', class: 'cn-scope-in', placeholder: f.label, 'aria-label': f.label, autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    inp.addEventListener('input', () => { vals[f.key] = String(inp.value || ''); });
    return el('label', { class: 'cn-reg-f' }, el('span', { class: 'k', text: f.label }), f.secret ? secretRow(inp) : inp);
  });
  const go = btn(verb, async () => {
    const v = regValues(reg.fields, vals);
    if (!v.ok) { toast(`[${v.missing}] 칸을 채워 주세요`, true); return; }
    go.disabled = true; go.textContent = mode === 'replace' ? '바꾸는 중…' : '등록하는 중…';
    try {
      await api('/api/ui/org/connect/register', { method: 'POST', body: JSON.stringify({ app: a.app, values: v.values }) });
      for (const k of Object.keys(vals)) vals[k] = '';
      toast(mode === 'replace' ? `${a.label} 앱 등록 값을 바꿨습니다.` : `${a.label} 앱을 등록했습니다. 위 [연결]의 다음 단추를 누르세요.`);
      ctx.reload();
    } catch (e: any) {
      toast((mode === 'replace' ? '앱 등록 값을 바꾸지 못했습니다. ' : '앱을 등록하지 못했습니다. ') + ((e && e.message) || ''), true);
      go.disabled = false; go.textContent = verb;
    }
  }, true);
  return el('div', { class: 'cn-reg-form' },
    el('b', { text: '라이블리에 넣기' }),
    el('span', { class: 'cn-reg-t', text: '여기에 입력한 값은 암호화해 저장하고 다시 보여 주지 않습니다. 대화에 붙여 넣지 마세요.' }),
    ...rows, el('div', { class: 'cn-rt-acts' }, go));
}

// ══ 앱 등록 보기 · 바꾸기 · 지우기 (#4991) ═════════════════════════════════════════════════════════

/** org_connect_registration 응답 — 비밀 값은 오지 않는다. */
export interface RegistrationInfo {
  current: { source: 'vault' | 'env' | 'relay' | null; client_id: string | null; app_id?: string | null; app_slug?: string | null; private_key?: boolean; updated_at: string | null };
  impact: { replace: string[]; remove: string[] };
  registration: RegistrationIn | null;
}

/** 등록한 뒤의 칸 — 접어 두고 펼 때 불러온다. 못 읽으면 그 사실과 [다시 불러오기]. */
function registrationManage(a: ConnectAppStatus, ctx: RoutesCtx): HTMLElement {
  const box = el('div', { class: 'cn-reg-man' });
  const det = el('details', { class: 'cn-rt-more cn-reg-mgr' }, el('summary', { text: '앱 등록 보기 · 바꾸기 · 지우기' }), box) as HTMLDetailsElement;
  let loaded = false;
  const paint = async (): Promise<void> => {
    box.replaceChildren(el('p', { class: 'cn-reg-t', text: '앱 등록을 불러오는 중입니다…' }));
    let g: RegistrationInfo;
    try { g = await api('/api/ui/org/connect/registration?app=' + encodeURIComponent(a.app)); }
    catch (e: any) {
      box.replaceChildren(
        el('p', { class: 'cn-reg-t', style: 'color:var(--warn-text)', text: `앱 등록을 불러오지 못했습니다. ${(e && e.message) || e}` }),
        el('div', { class: 'cn-rt-acts' }, btn('다시 불러오기', () => { void paint(); })));
      return;
    }
    box.replaceChildren(...manageBody(a, g, ctx));
  };
  det.addEventListener('toggle', () => { if (det.open && !loaded) { loaded = true; void paint(); } });
  return det;
}

/** 지금 등록 — 무엇이 등록돼 있는지 이름표와 값으로(Client ID 는 연결 화면 주소에 늘 실리는 공개 값이다). 비밀 값은 오지 않는다. */
function currentBlock(c: RegistrationInfo['current']): HTMLElement {
  if (c.source === 'relay') return el('p', { class: 'cn-reg-cur', text: '이 앱은 라이블리 클라우드로 연결합니다. 이 서버에는 바꾸거나 지울 앱 등록이 없습니다.' });
  if (c.source === 'env') return el('p', { class: 'cn-reg-cur', text: '지금은 서버 설정(환경 변수)에 있는 앱으로 연결합니다. 여기에 값을 입력하면 그 값을 먼저 씁니다.' });
  if (c.source !== 'vault') return el('p', { class: 'cn-reg-cur', text: '등록된 앱 값을 찾지 못했습니다.' });
  const rows: Array<[string, string]> = [];
  if (c.app_id) rows.push(['App ID', c.app_id]);
  rows.push(['Client ID', c.client_id || '읽지 못했습니다']);
  if (c.app_slug) rows.push(['앱 주소 이름', c.app_slug]);
  if (c.private_key !== undefined) rows.push(['키 파일', c.private_key ? '값이 저장되어 있습니다' : '아직 없습니다']);
  const when = c.updated_at ? new Date(c.updated_at) : null;
  if (when && !isNaN(when.getTime())) rows.push(['넣은 날', when.toLocaleDateString('ko-KR')]);
  return el('div', { class: 'cn-reg-cur' }, el('b', { text: '지금 등록된 앱' }),
    el('dl', {}, ...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })])));
}

function manageBody(a: ConnectAppStatus, g: RegistrationInfo, ctx: RoutesCtx): HTMLElement[] {
  const out: HTMLElement[] = [currentBlock(g.current)];
  if (g.current.source === 'relay') return out;
  const swap = el('div', { class: 'cn-reg-swap' });
  swap.hidden = true;
  let filled = false;
  const acts = el('div', { class: 'cn-rt-acts' });
  if (g.registration) {
    const reg = g.registration;
    acts.appendChild(btn(g.current.source === 'vault' ? '등록 값 바꾸기' : '등록 값 넣기', () => {
      if (!filled) {
        filled = true;
        swap.append(
          el('p', { class: 'cn-reg-t', text: '같은 앱의 값만 새로 받았다면(Client ID가 같으면) 이미 만든 연결은 그대로입니다. 다른 앱으로 바꾸면 이렇게 됩니다.' }),
          el('ul', { class: 'cn-reg-impact' }, ...g.impact.replace.map((t) => el('li', { text: t }))),
          registrationPanel(a, reg, ctx, true, 'replace'));
      }
      swap.hidden = !swap.hidden;
    }));
  }
  if (g.current.source === 'vault') {
    const del = btn('등록 지우기', () => { void removeRegistration(a, g, ctx); });
    del.classList.add('cn-dz-btn');
    acts.appendChild(del);
  }
  if (acts.childNodes.length) out.push(acts);
  out.push(swap);
  return out;
}

/**
 * [등록 지우기] — 끊기는 것을 먼저 보이고(서버 impact.remove), 확인을 받은 뒤 지운다. 지운 뒤 다시 그리면 등록 칸이 다시 선다.
 *  확인 창 직전에 다시 읽는다 — 칸을 편 채 두는 동안 연결 수가 바뀔 수 있고, 확인 창은 누르는 그때 참인 것만 말해야 한다.
 *  못 읽으면 칸을 펼 때 읽은 값으로 묻는다. 그새 누가 지웠으면(vault 아님) 묻지 않고 다시 그린다.
 */
async function removeRegistration(a: ConnectAppStatus, loaded: RegistrationInfo, ctx: RoutesCtx): Promise<void> {
  let g = loaded;
  try { g = await api('/api/ui/org/connect/registration?app=' + encodeURIComponent(a.app)); } catch (_) { g = loaded; }
  if (g.current.source !== 'vault') { toast('지울 앱 등록이 이미 없습니다. 화면을 새로 고칩니다.'); ctx.reload(); return; }
  const yes = await confirmDialog({
    title: `${a.label} 앱 등록을 지울까요?`, danger: true, confirmText: '등록 지우기',
    message: '라이블리에 저장한 이 앱의 등록 값을 지웁니다. 이미 만든 연결과 모은 자료는 지우지 않습니다.',
    lines: g.impact.remove,
  });
  if (!yes) return;
  try {
    const r: any = await api('/api/ui/org/connect/unregister', { method: 'POST', body: JSON.stringify({ app: a.app }) });
    if (!r?.deleted) toast('지울 앱 등록이 없었습니다.');
    else if (r.app_ready) toast(`${a.label} 앱 등록을 지웠습니다. 앞으로는 서버 설정에 있는 앱으로 연결합니다.`);
    else toast(`${a.label} 앱 등록을 지웠습니다. 위 [연결]에서 다시 등록할 수 있습니다.`);
  } catch (e: any) { toast('앱 등록을 지우지 못했습니다. ' + ((e && e.message) || ''), true); }
  ctx.reload();
}
