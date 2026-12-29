// admin-widgets.ts — 관리탭 공용 위젯·프리미티브 (#1313 R37, admin.ts 에서 verbatim 분리).
//  admin.ts 와 분리된 패널 모듈(admin-audit/automation/preview…)이 **함께** 쓰는 조각만 둔다.
//  여기 있는 것들은 어떤 패널도 import 해도 순환이 안 생기는 잎(leaf) 이어야 한다 — core.js·ui-primitives.js 외 의존 금지.
//  ⚠ 앱 전역 프리미티브(field·overlay·copyButton·confirmDialog…)는 여기 있지 않다 — web/ui-primitives.ts 소유(#1313 R27).
//   관리탭 밖에서도 쓰이던 것들이라 여기로 내려오면 정의가 두 벌이 된다. 필요하면 아래처럼 거기서 직접 받는다.
import { api, busy, el, relTime, state, toast, uiText } from './core.js';
import { area, ask, button, check, clip, draft, failed, group, loading, mono, none, notice, paint, row, search, segment, select, status, value } from './settings-ui.js';   // 이것도 잎이다(core · ui-primitives 만 본다)

// ════════════════════════════════════════════════════════════════════
// 화면 내 서브탭 (#837) — 여러 탭으로 갈라져 있던 **한 개념**을 한 화면에 접는다.
//  좌측 nav 는 개념 단위로만 두고(16개), 그 개념의 여러 표면은 여기서 가른다. 라우팅은 섹션 단위 그대로라
//  URL 은 안 늘어난다. 선택은 state.admin.tab[sectionKey] 에 남아 패널 자체의 재렌더(목록 갱신 등)에도 살아남는다.
//  고아로 남아 있던 .seg-tabs 스타일을 되살려 쓴다(새 시각 언어 X — styles.css:534).
//  tabs: [{ key, label, show?, render(host) }] — show 가 false 면 권한 없음 → 탭 자체를 안 그린다.
// ⚠ #1313 R39 로 admin.ts 에서 여기로 내려왔다 — 셸(admin.ts)의 병합 섹션들과 분리된 패널(admin-storage)이
//  **함께** 쓰는 조각이라, 셸에 두면 패널 → 셸 역방향 import 가 생긴다.
function segTabs(sectionKey, tabs) {
  const live = tabs.filter((t) => t.show !== false);
  const host = el('div', {});
  if (!live.length) return host;
  state.admin.tab = state.admin.tab || {};
  let cur = state.admin.tab[sectionKey];
  if (!live.some((t) => t.key === cur)) cur = live[0].key;
  state.admin.tab[sectionKey] = cur;

  const body = el('div', { class: 'seg-body' });   // 탭 내용 구획(카드)들이 여백 없이 붙지 않게 세로 간격(#req)
  const bar = el('div', { class: 'seg-tabs', role: 'tablist' });
  const paint = () => {
    for (const b of bar.children as any) b.classList.toggle('on', b.dataset.k === state.admin.tab[sectionKey]);
    // 비우기는 busy 로 — 서브탭 본문 렌더는 대개 비동기(fetch)라, 그냥 비우면 그 사이 문서가 무너져
    //  스크롤이 위로 클램프된다(#1635). 높이를 예약해 두면 다음 내용이 들어올 때 자동으로 풀린다.
    //  ⚠ 여기서 먼저 비우고 render 안에서 busy 를 부르면 이미 높이가 0 이라 예약할 것이 없다 — 순서가 계약이다.
    busy(body);
    (live.find((t) => t.key === state.admin.tab[sectionKey]) as any).render(body);
  };
  for (const t of live) {
    const b = el('button', { type: 'button', role: 'tab', text: t.label });
    (b as any).dataset.k = t.key;
    b.addEventListener('click', () => { state.admin.tab[sectionKey] = t.key; paint(); });
    bar.append(b);
  }
  // 탭이 하나뿐이면(권한으로 나머지가 숨음) 탭 바 자체가 의미 없다 — 본문만.
  if (live.length > 1) host.append(bar);
  host.append(body);
  paint();
  return host;
}

// '이게 뭐예요?' — 기본은 화면에 설명을 깔지 않고 작은 트리거 하나만 둔다. 궁금한 사람이 누르면
//  팝업(overlay)으로 전체 설명(요약·누가/언제/어디·예시)을 보여준다. 예전엔 항상-펼침(이후 한 줄 요약+토글)
//  이라 9개 섹션마다 같은 골격이 반복돼 화면이 무거웠다(윤상민 06-22 지적: "반복·둥둥 뜸"). 단일 함수라
//  모든 섹션에 일괄 적용. tone 색·카피는 팝업 안에서 그대로 보존.

// 두 번째 인자(m)는 옛 meaning 객체 또는 설명 문자열이다. **객체(효과 카드)는 폐기됐으므로 무시**하고,
//  문자열일 때만 설명으로 쓴다(호출부를 한꺼번에 고치지 않아도 되게 인자 자리는 남겨 둔다).
//  ⚠ **페이지 제목의 설명은 ⓘ 로 접지 않는다** — 한 페이지가 무엇을 하는 곳인지는 들어오자마자 보여야 한다
//   (사용자 요구: 큰 페이지 설명은 이전대로). ⓘ 는 박스(카드) 안 섹션 제목 전용(cardHead).
function sectionTitle(titleText, m) {
  const isText = typeof m === 'string';
  return el('div', {},
    el('div', { class: 'section-title' }, el('h2', { text: titleText })),
    isText ? el('p', { class: 'admin-hint' }, ...uiText(m)) : null);
}

/**
 * 이 패널이 **관리 화면 밖의 칸 안에** 펴져 있나(#2556). 새 셸 [외부 앱 연결]이 관리 패널 몇 개를 자기
 *  화면의 한 칸으로 흡수했는데(노션 ▸ 내보내기 · 클릭업 ▸ 내보내기 · 코드 저장소 · 데이터베이스), 그 칸은
 *  이미 제목을 갖고 있어 패널의 sectionHead 가 두 번째 제목이 된다. 그래서 그 자리에서만 머리를 접는다.
 * ⚠ 표식을 **호스트에** 붙이는 이유: 이 패널들은 저장·삭제 뒤 같은 host 로 자기를 다시 그리는데(지역 rerender
 *  클로저 · 레지스트리 rerenderPanel 둘 다), 인자로 받으면 그 재렌더에서 값이 떨어져 머리가 되살아난다.
 *  host 에 붙여 두면 누가 다시 그리든 따라온다 — 흡수한 쪽은 host 하나만 표시하면 된다(markEmbedded).
 */
function embeddedHost(host): boolean {
  return !!(host && host.dataset && host.dataset.embedded === '1');
}
/** 흡수한 화면이 자기 칸(host)에 붙이는 표식 — 그 안에서 도는 패널은 머리를 접는다. */
function markEmbedded<T>(host: T): T {
  try { (host as any).dataset.embedded = '1'; } catch (_) { /* dataset 없는 노드 — 표식 없이 평소대로 그린다 */ }
  return host;
}

// 섹션 머리 — 제목 + 한 줄 설명 + '이게 뭐예요?'. 병합 섹션이 "여기 뭐가 들었나"를 먼저 말해준다.
function sectionHead(title, hint, m?) {
  // admin-sechead: 제목 블록 아래 일관 여백. 페이지 설명(hint)은 종전대로 제목 아래 한 줄로 보인다.
  return el('div', { class: 'admin-sechead' }, sectionTitle(title, m || null), hint ? el('p', { class: 'admin-hint' }, ...uiText(hint)) : null);
}

// ── ps-block 폼 조각 — 종전엔 openCronForm·openManagedSessionForm·openPreviewEnvForm·openRepoForm 이
//  각자 함수 안에 **글자 하나까지 같은** 사본을 하나씩 들고 있었다(4벌). 마크업·클래스명 그대로 한 곳에.
const psInputStyle = 'width:100%;padding:6px 8px;font:inherit;box-sizing:border-box';
const psBlock = (title, hint, ctrl) => el('section', { class: 'ps-block' },
  el('h3', { class: 'ps-block-title', text: title }),
  hint ? el('p', { class: 'ps-block-hint' }, ...uiText(hint)) : null, ctrl);

// 접속해도 되는 곳(SSRF 허용 목록) — runtime-config 의 목록을 도구 · 서버 · DB 화면 안에서 고친다.
//  fields: [{key,label,initial,placeholder,hint}]. 한 줄에 하나, 저장은 고친 칸만 patch 병합(POST runtime-config, admin 전용 — 아니면 읽기전용).
function allowlistCard(data, title, intro, fields) {
  const host = el('div', {}) as HTMLElement, canEdit = !!data.canEdit;
  const d = draft<Record<string, string>>(host, Object.fromEntries(fields.map((f) => [f.key, (f.initial || []).join('\n')])), {
    save: async (p) => {
      const patch = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v).split('\n').map((l) => l.trim()).filter(Boolean)]));
      const r = await api('/api/ui/org/runtime-config', { method: 'POST', body: JSON.stringify(patch) });
      if (r && r.runtimeConfig) data.runtimeConfig = r.runtimeConfig;
      for (const k of Object.keys(patch)) if (data.toolPolicy && k in data.toolPolicy) data.toolPolicy[k] = patch[k];   // 도구 창이 고른 목록을 바로 읽는다
    },
    redraw: () => draw(),
  });
  const draw = () => paint(host, group(title, { help: intro ? uiText(intro) : null }, ...fields.map((f) =>
    row(f.label, { wide: true, help: f.hint ? uiText(f.hint) : null },
      area(d.cur[f.key], (v) => d.set({ [f.key]: v }), { rows: Math.min(10, Math.max(3, (f.initial || []).length + 1)), mono: true, placeholder: f.placeholder || '', disabled: !canEdit })))));
  draw();
  return host;
}

// 경과시간(초) → 사람 단위 한 줄. 관측창(게이트웨이 가동시간·attach 나이)을 게이지 밑에 그대로 쓰기 위한 것.
function fmtElapsed(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return s + '초';
  const m = Math.floor(s / 60);
  if (m < 60) return m + '분';
  const h = Math.floor(m / 60);
  if (h < 24) return h + '시간' + (m % 60 ? ' ' + (m % 60) + '분' : '');
  return Math.floor(h / 24) + '일' + (h % 24 ? ' ' + (h % 24) + '시간' : '');
}

function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (i === 0 || v >= 100 ? Math.round(v) : v.toFixed(1)) + units[i];
}

// ── [받는 사람](#860): 정책(모두 · 고른 사람만 · 아무도 안 받음)과 구성원별 예외를 한 자리에. 스킬 · 훅 공용. ──
//  전원 on/off 를 **정책 레이어**(enabled·target_members)에 두는 게 이 화면의 핵심 결정이다. 구성원 전원에게
//  예외 행(org_asset_pref)을 일괄로 박는 방식도 가능하지만, 그러면 그 뒤 합류한 구성원은 행이 없어 정책
//  기본값으로 새고 관리자는 "전원 껐다"고 믿게 된다. 정책은 신규 구성원에게도 자동 적용되므로 그 구멍이 없다.
//
//  ⚠ 두 레이어는 **저장 시점이 다르다**: 정책은 [저장] 을 눌러야 반영되고, 예외는 고르는 즉시 반영된다(별개 객체 org_asset_pref).
//  그래서 정책만 고치고 저장 안 한 동안 구성원별 켜짐 · 꺼짐은 **옛 정책 기준**이다. 그 사실을 목록 위에 적는다.
//
//  실효 상태는 서버가 SoT(src/org/asset-visibility.ts)로 계산해 준 값만 그린다. 여기서 재계산하면 그 파일이
//  "세 곳이 똑같이 구현한다 — 드리프트 금지"라고 못박은 규칙의 4번째 사본이 된다(web/ 는 src/ 를 import 못 함).
//  저장한 뒤에는 부르는 쪽이 이 칸을 새로 만든다.
// 구성원 한 명이 받은 버전은 컴퓨터마다 적는다. 버전 계산은 서버(src/org/asset-delivery.ts)가 한다.
// 컨테이너·자동화 세션은 뜰 때마다 새 컴퓨터로 관측돼 한 사람에게 여러 대가 쌓인다(서버는 보고할 때 30일 안 · 최근 50대까지만
//  남긴다: src/org/store/members.ts HARNESS_MACHINE_KEEP_*). 판정과 표시는 최근 관측만 쓰고,
//  최근 관측이 없으면 마지막 한 대만 쓴다. 이 창을 넓히면 꺼진 옛 컨테이너가 «버전 모름» 으로 요약을 계속 끌어내린다.
const DELIVERY_WINDOW_MS = 7 * 24 * 3600 * 1000;
const DELIVERY_SHOWN = 3;
function recentCopies(copies) {
  const since = Date.now() - DELIVERY_WINDOW_MS;
  const recent = copies.filter((c) => c.at && Date.parse(c.at) >= since);
  return recent.length ? recent : copies.slice(0, 1);
}

const DELIVERY_LABEL = { current: '최신 버전', older: '이전 버전', unknown: '버전 모름', shadowed: '같은 이름의 본인 파일 있음', none: '설치 기록 없음' };

function deliveredNode(copies, latestVersion: number | null): HTMLElement {
  if (!copies.length) return el('span', { text: DELIVERY_LABEL.none });
  const label = (c) => DELIVERY_LABEL[c.status] + (c.status === 'older' ? ` (${c.version}${latestVersion != null ? ', 최신은 ' + latestVersion : ''})` : c.status === 'current' && c.version != null ? ` (${c.version})` : '');
  const recent = recentCopies(copies), shown = recent.slice(0, DELIVERY_SHOWN), more = recent.length - shown.length;
  const host = (c): string => c.host || '이름을 모르는 컴퓨터', same = recent.every((c) => label(c) === label(recent[0]));   // 상태가 모두 같으면 한 번만 적는다
  return el('span', { title: shown.map((c) => `${c.host || c.machine_id} ${c.harness || ''} ${c.at ? relTime(c.at) + ' 확인' : '확인한 시각 없음'}`).join('\n'),
    text: (same ? label(recent[0]) + ': ' + shown.map(host).join(', ') : shown.map((c) => `${host(c)}: ${label(c)}`).join(', ')) + (more ? ` 외 ${more}대` : '') });
}

/** changed 는 정책(모두 · 고른 사람만 · 아무도)을 고칠 때마다 불린다. key 는 지금 고른 정책을 한 글자열로 준다(고쳤는지 견주는 값). */
function targetMembersField(targetKind, item, isNew, changed: () => void = () => {}) {
  const refId = item.id, picked = new Set<string>((item.target_members || []).map(String));
  let mode = item.enabled === false ? 'off' : picked.size ? 'some' : 'all';
  const key = (): string => mode + (mode === 'some' ? ':' + [...picked].sort().join(',') : ''), saved = key();
  const top = el('div', { class: 'st-x-c-b' }) as HTMLElement, list = el('div', { class: 'st-x-c-who' }) as HTMLElement, count = el('span', { class: 'st-tx mut' }) as HTMLElement, end = el('span', { class: 'st-end' }) as HTMLElement;
  const order = (l: any[]): any[] => [...l].sort((a, b) => Number(!!b.is_person) - Number(!!a.is_person));   // 사람 먼저
  let rows: any[] = isNew ? order(state.admin.data?.members || []) : [];   // 서버가 준 구성원별 상태(정책 기본값 · 예외 · 실효). 새 항목은 고를 명부뿐이다
  let bad: unknown = null, ready = isNew, q = '', all = false, latestVersion: number | null = null;
  const send = (path: string, body: unknown): Promise<any> => api(path, { method: 'POST', body: JSON.stringify(body) });

  const line = (r): HTMLElement => {
    const name = String(r.display_name || r.id), dead = r.state !== 'active' && !r.gone;   // 비활성은 인증부터 막힌다. 정책과 무관하게 아무것도 못 받는다
    const about = [r.gone ? '구성원 목록에 없음' : dead ? '비활성' : '', r.kind && r.kind !== 'human' ? (r.kind === 'agent' ? 'AI' : '시스템') : ''].filter(Boolean).join(', ');
    const copies = !isNew && Array.isArray(r.delivered) && (r.effective || r.delivered.length) ? deliveredNode(r.delivered, latestVersion) : null;
    const put = async (v: string): Promise<void> => {
      await send('/api/ui/org/asset-pref', { target_kind: targetKind, ref_id: refId, member_id: r.id, ...(v ? { state: v === 'on' } : { clear: true }) });
      await load();
    };
    return row(mode === 'some' ? check(name, picked.has(r.id), (on) => { if (on) picked.add(r.id); else picked.delete(r.id); changed(); draw(); }) : name,
      { sub: about && copies ? [about + ', ', copies] : about || copies },
      isNew || r.gone ? null : [status(r.effective ? '켜짐' : '꺼짐', r.effective ? 'ok' : ''),
        select([['', `기본값대로 (${r.byDefault ? '켬' : '끔'})`], ['on', '항상 켬'], ['off', '항상 끔']], r.override == null ? '' : r.override ? 'on' : 'off', put, { label: name + '의 예외' })]);
  };
  const draw = (): void => {
    if (bad) { paint(list, failed(bad, '구성원 상태를 불러오지 못했습니다.', () => { void load(); })); return; }
    if (!ready) { paint(list, loading()); return; }
    // #3872: «구성원 N명» 은 사람만 센다(서버 표식 is_person). 목록에는 운영 계정·세션 호스트·AI 행도 함께 있어 따로 적는다.
    const people = rows.filter((r) => r.is_person && r.state === 'active').length, others = rows.filter((r) => !r.is_person && r.state === 'active').length;
    const inactive = rows.filter((r) => r.state !== 'active').length, exceptions = isNew ? 0 : rows.filter((r) => r.override !== null).length;
    count.textContent = [`구성원 ${people}명`, others ? `사람 외 ${others}개` : '', inactive ? `비활성 ${inactive}명` : '', exceptions ? `예외 ${exceptions}명` : ''].filter(Boolean).join(', ');
    // 받은 버전(하네스 자산만 delivered 가 온다)은 실제로 받는 사람만 센다. 최근 관측한 컴퓨터 가운데 가장 나쁜 상태로 센다.
    const tally: Record<string, number> = {};
    for (const r of rows) if (!isNew && Array.isArray(r.delivered) && r.is_person && r.state === 'active' && r.effective) {
      const copies = recentCopies(r.delivered), s = copies.length ? ['shadowed', 'older', 'unknown', 'current'].find((w) => copies.some((c) => c.status === w)) : 'none';
      if (s) tally[s] = (tally[s] || 0) + 1;
    }
    const known = new Set(rows.map((r) => r.id)), gone = [...picked].filter((id) => !known.has(id)).map((id) => ({ id, gone: true }));
    const hit = [...rows, ...(mode === 'some' ? gone : [])].filter((r) => !q || [r.id, r.display_name].some((t) => String(t || '').toLowerCase().includes(q)));
    const lines = hit.map(line), shown = q || all ? lines : clip(lines), rest = shown[shown.length - 1];
    if (rest instanceof HTMLElement && rest.classList.contains('st-rst')) rest.addEventListener('click', () => { all = true; });
    paint(end, exceptions ? button('예외 모두 지우기', clearAll) : null);
    paint(list, !isNew && key() !== saved ? notice('', '받는 사람을 저장하면 아래의 켜짐과 꺼짐이 바뀝니다.') : null,
      group('', null,
        Object.keys(tally).length ? row('설치 상태', { help: '구성원의 컴퓨터가 최근 7일 안에 알린 내용입니다. 컴퓨터가 여러 대면 가장 뒤처진 상태로 셉니다.' }, value(['current', 'older', 'unknown', 'shadowed', 'none'].filter((s) => tally[s]).map((s) => `${DELIVERY_LABEL[s]} ${tally[s]}명`).join(', '))) : null,
        lines.length ? shown : none(q ? '찾는 사람이 없습니다' : '없음')));
  };
  //  seq: 빠르게 여러 번 고르면 먼저 보낸 GET 이 나중에 도착해 목록을 옛 상태로 덮을 수 있다. 마지막 요청만 그린다.
  let seq = 0;
  const load = async (): Promise<void> => {
    const mine = ++seq;
    try {
      const d: any = await api(`/api/ui/org/asset-members?target_kind=${encodeURIComponent(targetKind)}&ref_id=${encodeURIComponent(refId)}`);
      if (mine !== seq) return;
      rows = order(d.members || []); latestVersion = d.policy?.version ?? null; ready = true; bad = null;
    } catch (e) { if (mine !== seq) return; bad = e; }
    draw();
  };
  const clearAll = async (): Promise<void> => {
    if (!(await ask({ title: '예외를 모두 지울까요?', body: '모든 구성원이 위에서 정한 기본값을 따릅니다. 바로 반영됩니다.', yes: '지우기', danger: true }))) return;
    const r = await send('/api/ui/org/asset-prefs/clear', { target_kind: targetKind, ref_id: refId });
    toast(`예외 ${r.cleared}건을 지웠습니다.`); await load();
  };
  const who = el('div', {}, el('div', { class: 'st-bar' }, search('이름으로 찾기', (v) => { q = v.trim().toLowerCase(); draw(); }), count, end), list) as HTMLElement;
  const head = (): void => { who.hidden = isNew && mode !== 'some'; };
  paint(top, group('', null, row('받는 사람', { help: '모두를 고르면 앞으로 합류할 구성원도 받습니다. 고른 사람만을 고르면 나중에 합류한 구성원은 받지 않습니다. 아무도 안 받음을 고르면 아래에서 항상 켬으로 정한 사람도 받지 않습니다.' },
    segment([['all', '모두'], ['some', '고른 사람만'], ['off', '아무도 안 받음']], mode, (v) => { mode = v; changed(); head(); draw(); }))));
  head(); draw(); if (!isNew) void load();
  return {
    node: el('div', {}, top, who) as HTMLElement,
    key,
    enabled: () => mode !== 'off',
    // «아무도» 는 명단을 **안 보낸다**(undefined=보존). 잠깐 껐다 켜는 동안 골라 둔 명단이 사라지지 않게 한다. «모두» 는 명단을 비운다(null).
    targetMembers: () => (mode === 'off' ? undefined : mode === 'some' && picked.size ? [...picked] : null),
    // «고른 사람만» 인데 비어 있으면 서버가 «모두» 로 읽는다. 화면과 정반대가 되므로 저장하지 않는다.
    validate: () => (mode === 'some' && !picked.size ? '받을 사람을 한 명 이상 골라 주세요.' : null),
  };
}

// MCP inputSchema(JSON Schema)의 properties → 필드 목록(이름:타입·필수여부·제약·설명). 하네스가 tools/list 에서 보는 입력 표면.
function mcpFieldsEl(schema) {
  const props = (schema && schema.properties) || {};
  const req = (schema && schema.required) || [];
  const keys = Object.keys(props);
  if (!keys.length) return value('넣을 값 없음', 'mut');
  return el('ul', { style: 'margin:2px 0; padding-left:18px' }, ...keys.map((k) => {
    const p = props[k] || {}, c: string[] = [];
    const t = p.enum ? p.enum.join(' | ') : p.type || (p.anyOf || p.oneOf ? 'union' : '?');
    if (p.minLength != null) c.push(p.minLength + '자 이상');
    if (p.maxLength != null) c.push(p.maxLength + '자 이하');
    if (p.minimum != null) c.push(p.minimum + ' 이상');
    if (p.maximum != null) c.push(p.maximum + ' 이하');
    return el('li', {}, mono(k), ' ', value([String(t), req.includes(k) ? '필수' : '선택', ...c].join(', '), 'mut'),
      p.description ? el('div', { class: 'st-rd' }, ...uiText(p.description)) : null);
  }));
}

export {
  allowlistCard,
  embeddedHost,
  fmtBytes,
  fmtElapsed,
  markEmbedded,
  mcpFieldsEl,
  psBlock,
  psInputStyle,
  sectionHead,
  sectionTitle,
  segTabs,
  targetMembersField,
};
