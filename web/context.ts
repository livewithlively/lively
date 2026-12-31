// context.ts — [맥락 관리] 탭 셸(#1419 T6). 구 [분류체계] 탭의 자리를 넓혀 파이프라인 전체를 담는다.
//
//  요구 원문: "지금의 분류체계탭을 맥락 관리로 바꾸고 … 맥락관리에는 수집기, 증류지, 분류기 및
//   수집-증류-분류 파이프라인을 다 관리할수있게. 비개발자도 쉽게관리할수있어야하고."
//
//  ── 전면 재구성(#762, 2026-08-31 원준 확정 — 프로토타입 v5) ──────────────────────────
//  원준 지적: "아직 직관적으로 하나도 이해 안 간다 · 우리 수집기·증류기·카테고리를 여기서 이해시켜야 한다 ·
//   표지는 2안(흐름 지도)". 그래서 #1841 의 「단계 ▸ 화면 알약」 2층을 걷고 이렇게 바꾼다:
//   ① **표지 = 흐름 지도**(context-map.ts) — 수집기 → 자료 → [증류기] → 지식 → [전달] → AI 세션.
//     역·게이트가 전부 눌리고 상단 탭과 1:1 — 지도가 곧 목차다.
//   ② **탭은 1층뿐** — 현황 · 수집기 · 증류기 · 카테고리 · 점검 · AI 전달. 탭 이름이 우리 기계 이름
//     그대로다(숨기지 않고 가르친다). 한 탭 = 한 화면이고, 화면 안은 스크롤 섹션으로만 나눈다(알약 폐지).
//   ③ **사람 몫은 「확인할 것」 하나** — 승인 대기 · 카테고리 제안 · 점검 발견이 탭 줄 오른쪽 트레이로 모인다.
//  기능은 하나도 버리지 않았다 — 13화면의 패널을 그대로 부르고(복제 0), 옛 URL 은 LEGACY 표가 새 자리로 넘긴다.
//  저장 경로(API)는 하나도 안 바꿨다 — **합치는 건 화면이지 데이터가 아니다**(#837 불변식).
//
//  (구) #1841 — 탭 이름을 사람 말(가져오는 곳·지식 만들기·갈래·점검)로 바꿨으나, 2층 알약이 남았고
//   화면 안은 기계어 그대로라 "뭐하는 곳인지 감이 안 온다"가 반복됐다. #762 가 이를 뒤집는다:
//   이름은 기계의 정식 명칭으로 되돌리되(수집기·증류기·카테고리), **정의 한 줄 + 실물 예시**가 가르친다.
//  (구) #1584 — 좌측 사이드바. #1841 에서 가로 머리 3층으로 뒤집혔고, 이번엔 그 3층에서 알약 층을 걷는다.
import { onAppChange } from './app-impact.js';
import { openAppScreen } from './app-ui.js';
import { api, el, hasScope, sv } from './core.js';
import { skeleton } from './ui-primitives.js';
import { stageHealthDetails } from './context-pipeline.js';
import { inboxCount, renderContextInbox, renderContextMapScreen } from './context-map.js';   // #762 표지(흐름 지도) + 확인할 것
import { renderRunsPage } from './context-runs-page.js';   // #4135 3판 — 자동 실행 기록(현황의 「자세히 보기」)
import { renderCollectors } from './context-collectors.js';
import { renderBrainHistory } from './context-history.js';
import { renderClaudeRunsScreen } from './context-claude-runs.js';   // #4213 T11 Claude 커넥터 수집 — 지표 + 수집 세션 크기
import { openTaxonomyApp } from './taxonomy-link.js';   // #4233 카테고리 탭은 분류체계 앱으로 나갔다
import { collectorPresetEditor } from './admin-collector-presets.js';  // 새 소스 만들기 — 수집기 화면의 하위 갈래
import { sourceVisPolicyPanel } from './source-vis-policy.js';         // 자료 공개범위(#1291 v4) — 수집기 ▸ 자료를 볼 사람 (AI 주입기 설정 ▸ 공개범위에도 선다)
import { DELIVER_ALIAS, DELIVER_PAGES, renderDeliver } from './context-deliver.js';   // #5159 AI 주입기 설정 — 왼쪽 목차 + 세부 페이지
import { phoneWidth } from './lib/phone-layout.js';
import { CTX_APP_NAME, CTX_TAB } from './lib/ctx-names.js';   // #4233 앱 · 탭 이름은 한 곳에서
import { isDistillerDetailPath } from './lib/distiller-path.js';
import { PRODUCT_MARKS_MSG, type ProductMark } from './lib/product-routes.js';
import { ICONS } from './lib/icon-paths.js';   // #4233 선 아이콘 한 벌

type CtxItem = {
  key: string;
  label: string;
  /** 관리자만 **조회**까지 되는 화면(#1618) — 서버가 GET 부터 admin scope 로 막는다. 비-admin 에겐 내비에서도 숨긴다. */
  adminOnly?: boolean;
  draw: (b: HTMLElement) => Promise<void>;
};
type CtxStage = {
  key: string;
  label: string;
  /** 이 탭이 무엇을 하는 자리인지 — **정의 한 줄**. 빵부스러기 옆에 그대로 선다(#762: 기계마다 정의 한 문장). */
  hint: string;
  /** 탭 줄에 세우지 않는 스테이지(확인할 것 — 오른쪽 트레이가 대신 선다). */
  tray?: boolean;
  /** 탭 줄에 없는 하위 화면 — 들어오면 parent 탭이 켜진다(자동 실행 기록 → 현황, #4135). */
  parent?: string;
  items: CtxItem[];
};

/**
 * 정보구조(#762 전면 재구성) — **탭 1층 = 기계 하나 = 화면 하나**. URL 은 `#/context/<tab>[/<item>]`.
 *  items 가 여럿인 탭도 알약을 세우지 않는다 — 첫 항목이 그 탭의 화면이고, 나머지는 화면 안 링크로만
 *  들어가는 하위 갈래(새 소스 만들기)거나 옛 주소 호환용이다.
 */
const STAGES: CtxStage[] = [
  {
    key: 'home', label: CTX_TAB.home,
    hint: '자료가 지식이 되어 AI에게 전달되기까지, 지금 어디에서 멈췄는지 봅니다',
    items: [{ key: 'home', label: CTX_TAB.home, draw: (b) => renderContextMapScreen(b) }],
  },
  {
    //  #4135 3판 — 현황 아래 「자동 실행」 패널의 「자세히 보기 →」. 탭이 아니라 현황의 하위 화면(빵부스러기로 돌아간다).
    key: 'runs', label: CTX_TAB.runs, parent: 'home',
    hint: '수집과 증류 업무를 자동으로 실행한 기록입니다. 날짜, 종류, 작업, 결과로 거르고, 줄을 누르면 오른쪽에서 봅니다',
    items: [{ key: 'runs', label: CTX_TAB.runs, draw: (b) => renderRunsPage(b) }],
  },
  {
    key: 'inbox', label: CTX_TAB.inbox, tray: true,
    hint: '사람이 확인해야 하는 것(승인, 카테고리 제안)',
    items: [{ key: 'inbox', label: CTX_TAB.inbox, draw: (b) => renderContextInbox(b) }],
  },
  {
    key: 'sources', label: CTX_TAB.sources,
    hint: '외부 앱의 내용을 자료함으로 가져옵니다. 무엇을 얼마나 자주 가져올지 정합니다',
    items: [
      { key: 'collectors', label: '수집기', draw: (b) => sourcesScreen(b) },
      { key: 'presets', label: '새 소스 만들기', draw: (b) => presetsScreen(b) },
      { key: 'source-vis', label: '자료를 볼 사람', adminOnly: true, draw: async (b) => { await sourceVisPolicyPanel(b); } },
      //  #4213 T11 — 수집 실행 지표(실패율·메모리)와 수집 세션 크기. 수집기 설정 화면 맨 위 한 줄(입구)은 걷어냈다 — 주소로 연다.
      { key: 'claude', label: 'Claude 커넥터 수집', adminOnly: true, draw: (b) => renderClaudeRunsScreen(b) },
    ],
  },
  {
    key: 'distill', label: CTX_TAB.distill,
    hint: '자료를 읽어 지식으로 쓰고, 미분류 지식에는 카테고리를 정하는 자동 규칙입니다',
    items: [{ key: 'distillers', label: '증류 업무', draw: (b) => openDistill(b) }],
  },
  //  카테고리 탭은 #4233(원준 2026-09-26)에서 「분류체계」 앱으로 나갔다. 옛 주소는 renderContext 초입에서 그 앱으로 보낸다.
  {
    key: 'checks', label: CTX_TAB.checks,
    hint: '라이블리에 쌓인 맥락이 낡지 않도록 AI가 알아서 관리하는 기능입니다.',
    items: [{ key: 'managers', label: CTX_TAB.checks, draw: (b) => checksScreen(b) }],
  },
  {
    //  #5159 — 세부 페이지마다 항목 하나(세션 시작 · 작업 중 · … · 공개범위). 목차는 화면(context-deliver)이 그린다.
    key: 'deliver', label: CTX_TAB.deliver,
    hint: '지식을 AI 세션에 전달하는 방법을 정합니다. 세션 주입, 의미 검색, 접근 권한을 설정합니다.',
    items: DELIVER_PAGES.map((p) => ({ key: p.key, label: p.label, adminOnly: !!p.admin, draw: (b) => renderDeliver(b, p.key) })),
  },
];

// ── 화면 조립 — 한 탭 = 한 화면. 여러 패널을 세로로 쌓는다(각자 실패는 자기 자리에서). ──────────
//  패널은 **함께** 그린다(#5147) — 자리(host)를 먼저 순서대로 세워 두므로 늦게 끝난 패널도 제자리에 선다.
//   종전엔 한 패널이 다 그려져야 다음 패널이 읽기 시작해, 화면 시간이 패널 시간의 합이었다.
async function stack(b: HTMLElement, parts: Array<(h: HTMLElement) => Promise<void> | void>): Promise<void> {
  const hosts = parts.map(() => el('div', { class: 'ctx-stacked' }));
  b.replaceChildren(...hosts);
  await Promise.all(parts.map(async (part, i) => {
    try { await part(hosts[i]); }
    catch (e) { hosts[i].replaceChildren(el('div', { class: 'card' }, el('p', { class: 'admin-hint', say: '불러오지 못했습니다. ' + (e as Error).message }))); }
  }));
}

/** 수집기 — 목록 하나. 「새 소스 만들기」(직접 정의하는 방식)는 만들기 흐름 안의 링크로만 들어간다(#3830 — 비개발자
 *  화면에서 개발자용 입구를 상시 카드로 세우지 않는다). */
async function sourcesScreen(b: HTMLElement): Promise<void> {
  //  #4213 T11 의 맨 위 한 줄(Claude 커넥터 수집 최근 7일 요약)은 원준 2026-10-30 요청으로 걷어냈다 — "통째로 날려".
  //   지표·크기 화면 자체(#/context/sources/claude)는 그대로 둔다.
  await stack(b, [(h) => renderCollectors(h)]);
}

/** 새 소스 만들기(수집 방식 프리셋) — 수집기 화면의 하위 갈래. 돌아갈 길을 화면이 준다. */
async function presetsScreen(b: HTMLElement): Promise<void> {
  await stack(b, [
    (h) => { h.replaceChildren(el('p', { class: 'admin-hint' }, el('a', { href: '#/context/sources', glyph: ['‹', CTX_TAB.sources + '으로'] }))); },
    (h) => collectorPresetEditor(h),
  ]);
}

/** 증류기 목록과 설정 페이지는 증류 앱이 그린다(apps/builtin/distill/ui). 앱이 주소를 읽어 둘 가운데 하나를 세운다. */
async function openDistill(root: HTMLElement): Promise<void> {
  const at = location.hash;
  await openAppScreen(root, 'distill', { route: () => location.hash, classic: true }, () => root.isConnected && location.hash === at);
}

/** 점검 — #4173(원준·상민 2026-09-21): 지금 도는 점검기는 아직 미완성이라 규칙·결과(발견·확인 필요 수)를 **보이지 않는다**.
 *  그래도 라이블리는 «관리해 주는 서비스» 라 탭 자리와 정의 한 줄(탭 hint)은 남긴다 — 제대로 만든 점검기가 붙을 자리(#4174).
 *  규칙 목록(renderManagers)은 그 점검기가 생길 때 여기로 돌아온다. */
async function checksScreen(b: HTMLElement): Promise<void> {
  b.replaceChildren(el('div', { class: 'card ctx-empty-slot' },
    el('b', { text: '지금 켜진 점검이 없습니다' }),
    el('p', { class: 'admin-hint', text: '지식이 오래되거나 서로 맞지 않는 것을 AI가 찾아 고치는 점검이 여기에 하나씩 추가됩니다.' })));
}

/** 옛 주소 → 새 자리. 북마크·문서·화면 안 링크가 살아 있어야 한다(#1841 방식 승계). */
const LEGACY_STAGE: Record<string, string> = {
  //  topics · classify(옛 카테고리 단계 이름)는 여기 없다. #4233 에서 분류체계 앱이 됐고 renderContext 초입이 그리로 보낸다.
  overview: 'home', collect: 'sources', knowledge: 'distill', manage: 'checks',
};
const LEGACY_ITEM: Record<string, string> = {
  overview: 'home', 'ingest-policy': 'distillers', classifiers: 'categories', findings: 'inbox',
};

/** 셸이 이 액자 위에 제품 메뉴를 보이는가(#6933). 그러면 그 메뉴가 화면을 고르므로 머리를 한 번 더 세우지 않는다. 새 창(?solo=1)에는 제품 메뉴가 없다. */
const shellMenu = (): boolean => {
  if (!document.body.classList.contains('embed') || window.parent === window) return false;
  try { return !window.parent.document.querySelector('#v2-root.solo'); } catch { return true; }
};

export async function renderContext(view: HTMLElement, sub?: string | null, sub2?: string | null): Promise<void> {
  if (sub === 'records' || sub === 'recall') { await renderBrainHistory(view, sub); return; }
  // 증류기 설정(#/context/distill/<key>)은 **이 셸 밖**의 전용 페이지다(#1564).
  if (isDistillerDetailPath(sub, sub2)) { await openDistill(view); return; }

  //  #4194 — 옛 「분류기」 자리(#/context/topics/classifiers · classify/classifiers · category/classifiers)는 증류기 탭의
  //   카테고리 붙이기 절로 간다(북마크·알림·문서의 옛 링크). LEGACY_ITEM 이 'categories' 로 보내던 것을 여기서 먼저 가로챈다.
  if (sub2 === 'classifiers' && (sub === 'topics' || sub === 'classify' || sub === 'category')) { location.replace('#/context/distill'); return; }
  //  #4233. 카테고리 탭(과 그 옛 이름 topics · classify)은 분류체계 앱이 됐다. 셸 창을 그 앱으로 옮긴다(taxonomy-link.ts).
  if (sub === 'category' || sub === 'topics' || sub === 'classify') { openTaxonomyApp(); return; }
  // 옛 주소(단계 이름)로 들어오면 새 자리로 조용히 옮긴다 — 북마크·문서·화면 안 링크 보존.
  if (sub && !STAGES.some((s) => s.key === sub) && LEGACY_STAGE[sub]) {
    const it = sub2 ? (LEGACY_ITEM[sub2] || sub2) : '';
    // 옛 「점검 ▸ 확인할 것」은 스테이지가 통째로 바뀐다(#762 큐 통합).
    if (it === 'inbox') { location.replace('#/context/inbox'); return; }
    location.replace('#/context/' + LEGACY_STAGE[sub] + (it ? '/' + it : ''));
    return;
  }
  if (sub === 'checks' && sub2 === 'findings') { location.replace('#/context/inbox'); return; }
  //  #5159 — AI 주입기 설정의 옛 화면 키(#1618: injection · embeddings · visibility)는 세부 페이지로 넘긴다.
  if (sub === 'deliver' && sub2 && DELIVER_ALIAS[sub2]) { location.replace('#/context/deliver/' + DELIVER_ALIAS[sub2]); return; }
  const stage = STAGES.find((s) => s.key === sub) ?? STAGES[0];
  // adminOnly 화면(#1618)은 비-admin 에게 **주소로도** 열리지 않는다 — 그 탭의 첫 볼 수 있는 화면으로 떨군다.
  const canSee = (i: CtxItem) => !i.adminOnly || hasScope('admin');
  const visible = stage.items.filter(canSee);
  const asked = stage.items.find((i) => i.key === sub2);
  const item = (asked && canSee(asked) ? asked : null) ?? visible[0] ?? stage.items[0];

  const host = el('div', {}, skeleton('불러오는 중'));
  //  정의 한 줄(#3830) — 머리에서 내려왔다. 현황은 지도가 자기 캡션을 갖고 있어 중복이라 뺀다.
  const body = el('div', { class: 'ctx-body' },
    //  현황·수집기·증류기는 화면이 자기 머리(제목 + 한 줄 설명)를 갖고 있어 정의 한 줄이 두 번 선다(#3830) — 거기선 뺀다.
    //  AI 주입기 설정(#5159)도 세부 페이지마다 자기 머리를 갖는다.
    ['home', 'sources', 'distill', 'runs', 'deliver'].includes(stage.key) ? null : el('p', { class: 'ctx-hint', text: stage.hint }),
    host);
  //  data-stage — 화면별 여백을 CSS 가 고를 수 있게(#5159: 실시간 현황은 한 화면에 들게 바닥 여백을 줄인다).
  view.replaceChildren(el('div', { class: 'pjv-board-wrap ctx-board-wrap', 'data-stage': stage.key },
    el('div', { class: 'card pjv-listboard ctx-board' }, shellMenu() ? null : buildHeader(stage), body)));
  void paintStageHealth(view);
  onAppChange(host, () => { void paintStageHealth(view); if (stage.key === 'home') void item.draw(host); });

  // 화면 본문. 실패는 자기 자리에서 처리한다(내비까지 죽이지 않는다 — 다른 화면으로는 갈 수 있어야 한다).
  try { await item.draw(host); }
  catch (e) {
    host.replaceChildren(el('div', { class: 'card' },
      el('p', { class: 'admin-hint', say: '불러오지 못했습니다. ' + (e as Error).message })));
  }
}

/**
 * 머리 2층(#762) — 빵부스러기(앱 이름 + 정의 한 줄) + 탭 1층.
 *  탭 이름이 우리 기계 이름 그대로다(수집기·증류기·카테고리) — 탭 줄이 곧 파이프라인 순서이고,
 *  표지(현황)의 지도와 1:1 이다. 「확인할 것」은 탭이 아니라 **오른쪽 트레이**(배지 = 사람 몫 수).
 *  #1841 의 셋째 층(화면 알약)은 폐지 — 한 탭 = 한 화면, 화면 안은 스크롤 섹션이다.
 */
function buildHeader(selStage: CtxStage): HTMLElement {
  //  #3830 — 머리 3층(앱 이름+정의 / 탭 / 지도 캡션)을 **한 줄**로 접었다. 원준 2026-09-09: *"이게 너무 위에
  //   있어서 좀 갑갑해보이니까 위치 너가 적당히 잘 조절해봐."* 실측으로 지도가 y=156 에서야 시작하고 있었다.
  //   앱 이름은 탭 줄 왼쪽 문패로 들어가고(세로 구분선 하나), 탭이 그 오른쪽에 잇는다. 정의 한 줄(hint)은
  //   화면 안 캡션으로 내려간다 — 현황은 지도 캡션이 그 일을 이미 하고, 나머지 탭은 아래 renderContext 가 붙인다.
  //  휴대폰에서는 다른 화면과 같은 선택 탭(seg-tabs — lib/selection-motion.ts)으로 선다(#6920). 프로젝트의 뷰 탭을 숨기는 휴대폰 규칙(.pjv-vtabs)에
  //   함께 걸려 이 탭 줄이 통째로 사라져 있었다 — 휴대폰에서 설정으로 가는 길이 없었다.
  const tabs = el('div', { class: 'pjv-vtabs ctx-vtabs', role: 'tablist', 'aria-label': CTX_APP_NAME }) as HTMLElement;
  const dress = (): void => { tabs.classList.toggle('seg-tabs', phoneWidth(tabs, dress)); };
  dress();
  //  #5147(원준 2026-10-30) — 앱 이름은 **첫 화면(실시간 현황)으로 가는 링크**다. 종전엔 글자뿐이라, 처음 화면으로 돌아가려는 사람이
  //   이 이름을 누르고 아무 일도 안 일어나는 일이 반복됐다(앱 이름 = 그 앱의 처음 화면, 웹의 로고 링크와 같은 약속).
  tabs.append(el('a', { class: 'ctx-hd-app', href: '#/context', title: CTX_TAB.home + '으로 갑니다' }, ctxAppIcon(), el('span', { text: CTX_APP_NAME })));
  for (const s of STAGES) {
    if (s.tray || s.parent) continue;   // 확인할 것 — 아래 트레이가 대신 선다 · 하위 화면은 탭이 아니다
    const on = s.key === selStage.key || s.key === selStage.parent;
    const tab = el('a', {
      class: 'pjv-vtab ctx-vtab' + (on ? ' active' : '') + (s.key === 'home' ? ' ctx-vtab-ov' : ''),
      href: '#/context/' + s.key,
      role: 'tab', 'aria-selected': String(on), 'data-stage': s.key,
      title: s.hint,
    },
      el('span', { class: 'ctx-vtab-label', text: s.label }),
      // 건강 점은 '지금 문제가 있는 탭'에만 붙는다(paintStageHealth 가 ok 면 지운다) — 늘 켜진 점은 신호가 아니라 장식이다.
      HEALTH_TAB[s.key] ? el('span', { class: 'ctx-vtab-dot', 'aria-hidden': 'true' }) : null);
    tabs.append(tab);
  }
  // 확인할 것 트레이 — 탭 줄 오른쪽 끝. 배지는 paintStageHealth 가 채운다(사람 몫이 0이면 배지 없음).
  tabs.append(el('span', { class: 'ctx-vtabs-sp', 'aria-hidden': 'true' }));
  tabs.append(el('a', {
    class: 'pjv-vtab ctx-vtab ctx-vtab-tray' + (selStage.key === 'inbox' ? ' active' : ''),
    href: '#/context/inbox', role: 'tab', 'aria-selected': String(selStage.key === 'inbox'),
    title: '사람이 확인해야 하는 것(승인, 카테고리 제안)',
  },
    el('span', { class: 'ctx-vtab-label', text: CTX_TAB.inbox }),
    el('b', { class: 'ctx-tray-n num', hidden: true })));
  return el('div', { class: 'pjv-board-header ctx-board-header' }, tabs);
}

/** 건강 점을 붙일 수 있는 탭 — 판정이 있는 탭만(현황·AI 전달은 판정이 없다). 카테고리 탭은 기준표(정의 빈 칸)를 잰다(#4194). */
//  점검 탭은 #4173 으로 비웠다 — 판정할 것이 없으니 점도 없다.
const HEALTH_TAB: Record<string, 'collect' | 'distill'> = {
  sources: 'collect', distill: 'distill',
};

/** 탭의 건강 점 + 트레이 배지 — 개요 지도와 같은 판정·같은 수(잣대가 둘이면 화면끼리 다른 말을 한다). 셸이 제품 메뉴를 보이면 그 메뉴가 그리게 알린다. */
async function paintStageHealth(view: HTMLElement): Promise<void> {
  let d: any;
  try { d = await api('/api/ui/org/pipeline'); } catch { return; }
  const hs = stageHealthDetails(d);
  const n = inboxCount(d);
  const marks = new Map<string, ProductMark>();
  for (const [tabKey, stageKey] of Object.entries(HEALTH_TAB)) {
    const h = hs[stageKey];
    if (h.level === 'ok') continue;
    //  툴팁은 **그 문장** — 증류 탭은 두 종류(자료 → 지식 · 카테고리 붙이기)를 함께 판정하므로 어느 쪽 사정인지 말해야 한다(#4194).
    marks.set(tabKey, { href: '#/context/' + tabKey, level: h.level,
      title: h.line || (h.level === 'note' ? '살펴볼 것이 있습니다' : h.level === 'warn' ? '확인이 필요합니다' : '멈춰 있습니다') });
  }
  if (shellMenu()) {
    window.parent.postMessage({ type: PRODUCT_MARKS_MSG, marks: [...marks.values(), ...(n > 0 ? [{ href: '#/context/inbox', n }] : [])] }, location.origin);
    return;
  }
  for (const tabKey of Object.keys(HEALTH_TAB)) {
    const dotEl = view.querySelector('.ctx-vtab[data-stage="' + tabKey + '"] .ctx-vtab-dot') as HTMLElement | null;
    const mark = marks.get(tabKey);
    if (!dotEl || !dotEl.isConnected) continue;
    if (!mark) { dotEl.remove(); continue; }
    dotEl.classList.add('is-' + mark.level);
    dotEl.title = mark.title!;
  }
  const trayN = view.querySelector('.ctx-vtab-tray .ctx-tray-n') as HTMLElement | null;
  if (trayN && n > 0) { trayN.textContent = n > 999 ? '999+' : String(n); trayN.hidden = false; }
}

function ctxAppIcon(): SVGElement {
  const n = sv('svg', { class: 'pjv-crumb-ic ctx-crumb-ic', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  n.append(sv('path', { d: ICONS.ctx }));   // #4233: 레일 · 앱 화면과 같은 그림(왼쪽 세 선이 오른쪽 한 선으로 모인다). 획은 CSS(.ctx-crumb-ic)가 토큰으로 정한다
  return n;
}

export { renderContext as default };
