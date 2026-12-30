// v2/me-auto.ts: [전체 설정 / AI 주입 문구] 화면(#1898, 원준 2026-08-25 · 새 모양 #6702).
//
//  무엇인가: [수집 · 증류 / AI 주입기 설정] 화면이 하는 일을 세 순간으로 다시 놓은 것이다.
//   세션을 시작할 때 · 실행되는 동안 · 응답을 마칠 때. 순간마다 탭 하나이고 맨 위 스위치가 그 순간의 동작을 켜고 끈다.
//
//  ⚠ **정본은 하나다 — 저 화면과 이 화면은 같은 행을 본다.** 새 테이블도, 사본도, 캐시도 만들지 않는다:
//    · 주입 문구(섹션) = knowledge(injection='always')  — GET /api/ui/org · POST /api/ui/org/section[/delete]
//                    · POST /api/ui/org/sections/order
//    · 스위치      = org_runtime_config             — POST /api/ui/org/runtime-config (부분 갱신)
//    · 전문 미리보기 = GET /api/ui/org/hooks/preview (게이트웨이 조립물 그대로)
//   그래서 여기서 고치면 저 화면이, 거기서 고치면 여기가 **다음에 열 때 그대로 보인다**. 이 화면은 처음 펼 때(그리고
//   문구를 저장할 때마다) 서버에서 다시 읽으므로 한쪽이 낡은 값을 들고 있을 창이 없다.
//
//  ⚠ 말: 'SessionStart' · '훅 이벤트' · '키트' 를 쓰지 않는다. '주입' 은 원준 지시(2026-08-25)로 쓴다.
//   개발자가 골라 넣는 값(work_roots · pull_tools)만 정확한 이름을 괄호로 붙인다(원준 2026-09-28).
import { api, el, renderMarkdown, toast } from '../core.js';
import { openRunSettings } from '../run-settings.js';
import { CTX_APP_NAME, CTX_TAB } from '../lib/ctx-names.js';   // #4233 앱 · 탭 이름은 한 곳에서
import { area, ask, button, dialog, draft, failed, group, ico, input, item, loading, none, paint, row, tabs, toggle, value, when, type Kid } from '../settings-ui.js';

const GUIDE = 'context-ontology-guide';
/** 같은 것을 자세히 다루는 화면. 직접 만든 훅과 기록 요청 문구는 거기서 고친다(입구가 둘이어도 집은 하나다). */
const DEEP = '#/context/deliver/injection', DEEP_NAME = `${CTX_APP_NAME} 앱의 ${CTX_TAB.deliver}`;

interface Sec { name: string; body_md: string; sort: number; version: number; updated_at?: string | null }

/** 주입 문구의 제목. 본문 첫 제목(# …)이 있으면 그것을, 없으면 지은 이름을 그대로. */
function titleOf(s: Sec): string {
  if (s.name === GUIDE) return '라이블리 사용 설명서';
  const m = (s.body_md || '').match(/^#{1,3}\s+(.+)$/m);
  return (m && m[1].trim()) || s.name;
}
/** 목록에 보일 본문 한 줄. 제목 줄과 꾸밈 글자를 걷는다. */
const plain = (s: Sec): string => (s.body_md || '').replace(/^#{1,3}\s+.+$/m, '').replace(/[#*`>]/g, '').replace(/\n+\s*-?\s*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);

const md = (text: string): HTMLElement => el('div', { class: 'md-rendered' }, renderMarkdown(text || '')) as HTMLElement;

export interface AutoPaneDeps {
  /** 창 닫기. 자세히 다루는 화면으로 건너갈 때 부른다. */
  close: () => void;
  /** 화면 하나 = [제목 · 설명 · 내용] 규격을 틀이 쥐고 있어 그대로 받아 쓴다. */
  pane: (title: string, hint: Kid, ...kids: any[]) => HTMLElement;
}

export function autoPane(deps: AutoPaneDeps): { node: HTMLElement; init: () => void } {
  const node = el('div') as HTMLElement, host = el('div', {}, loading()) as HTMLElement;
  const go = button('열기', () => { deps.close(); location.hash = DEEP; }, 'link');
  const hooks = el('p', { style: 'margin-top:6px', hidden: true }) as HTMLElement;   // 훅 수는 자료가 온 뒤에 적는다. 펼쳐 둔 설명이 접히지 않게 글만 채운다
  const pane = deps.pane('AI 주입 문구', ['이 워크스페이스의 모든 AI 세션에 적용됩니다. 구성원의 AI 세션에도 똑같이 적용됩니다.', hooks], host);
  pane.classList.add('v2me-pane-wide');
  node.append(pane);
  let tab = 'start';
  // ── 데이터 한 번 읽고 그리기. 문구를 저장한 뒤에도 이 함수로 되돌아온다(한쪽만 낡는 일이 없게). ──
  const load = async (): Promise<void> => {
    let data: any;
    try { data = await api('/api/ui/org'); }
    catch (e) { host.replaceChildren(failed(e, '설정을 불러오지 못했습니다', () => { void load(); })); return; }
    hooks.replaceChildren(`직접 만든 훅 ${(data.orgHooks || []).length.toLocaleString('ko-KR')}개는 ${DEEP_NAME}에서 관리합니다. `, go);
    hooks.hidden = false;
    paint(host, render(data, () => { void load(); }, go, tab, (k) => { tab = k; }));
  };
  return { node, init: () => { void load(); } };
}

function render(data: any, reload: () => void, goDeep: HTMLElement, tab: string, onTab: (k: string) => void): HTMLElement {
  //  관리자는 runtimeConfig(전량), 구성원은 injectionConfig(주입 축만 — work_roots · 보안 필드 없음)를 받는다.
  //   종전엔 runtimeConfig 만 읽어, 관리자가 아닌 구성원에겐 스위치가 실제 값이 아니라 기본값(켜짐)으로 그려졌다(#5801).
  const isAdmin = !!data.canEdit;                   // org_overview: canEdit = admin
  const rc = data.runtimeConfig || data.injectionConfig;
  //  원준 2026-09-28: 관리자만 보는 화면을 두지 않는다 — 모두 같은 화면이다. 스위치는 구성원 누구나 바꾼다.
  const canEdit = !!(data.canManage ?? data.canEdit) && !!rc, disabled = !canEdit;
  //  #5801(상민 2026-11-25) — AI 에 **글로** 주입되는 것(주입 문구 본문 · 순서 · 삭제, 기록 요청 문구)은 관리자만 고친다.
  //   모든 구성원의 AI 세션에 지시문으로 들어가는 글이기 때문이다. 내용은 누구나 그대로 본다(같은 화면 — 단추만 없다).
  //   서버가 같은 판정을 한다(org_update_section 등 admin). 여기는 안내일 뿐이다.
  const canText = isAdmin;
  const hooks = (rc && rc.hooks) || {};
  const guideOn = (): boolean => (rc ? rc.inject_ontology_guide : data.injectOntologyGuide) !== false;
  const secs: Sec[] = Object.entries(data.sections || {})
    .map(([name, s]: any) => ({ name, ...(s as any) }))
    .sort((a, b) => (Number(a.sort) || 0) - (Number(b.sort) || 0) || a.name.localeCompare(b.name));
  const mine = secs.filter((s) => s.name !== GUIDE);   // 사람이 고칠 수 있는 것
  const guide = secs.find((s) => s.name === GUIDE);

  //  관리자는 runtime-config(전량), 구성원은 주입 축 전용 저장(자세히 다루는 화면 admin-injection.ts 와 같은 갈래).
  async function saveRuntime(patch: any): Promise<void> {
    await api(isAdmin ? '/api/ui/org/runtime-config' : '/api/ui/org/injection-config', { method: 'POST', body: JSON.stringify(patch) });
    //  스위치는 hooks 를 통째로 실어 보낸다. 저장한 값을 여기 반영해 두지 않으면, 스위치 하나를 바꾼 뒤 다른 스위치를
    //   누를 때 앞 스위치의 **옛 값**이 다시 실려 가 방금 바꾼 것이 되돌아간다.
    if (patch.hooks) Object.assign(hooks, patch.hooks);
    if (rc) for (const k of Object.keys(patch)) if (k !== 'hooks') rc[k] = patch[k];   // 탭을 오가며 다시 그릴 때 방금 저장한 값으로
  }
  /** 이 순간의 동작을 켜고 끈다. 서버 기본값이 켜짐이라 !== false 로 읽는다. */
  const main = (name: string, hook: string, help: Kid): HTMLElement | null =>
    group('', null, row(name, { help }, toggle(hooks[hook] !== false, (v) => saveRuntime({ hooks: { ...hooks, [hook]: v } }), { disabled })));
  const see = (what: string, open: () => void): HTMLElement => button('보기', open, '', { label: what + ' 보기' });

  // ── 세션을 시작할 때 ──
  function start(host: HTMLElement): void {
    host.replaceChildren(...[
      main('문구 주입', 'session_preload', '새 AI 세션을 열면 아래 주입 문구가 AI에 자동으로 주입됩니다. 바꾼 설정은 새로 여는 AI 세션부터 적용됩니다.'),
      group('', null, row('공통·목적별 실행 안내문', null, button('열기', openRunSettings))),
      group('주입 문구', { help: canText ? null : '모든 AI 세션에 주입되는 글이라 관리자만 추가하고 수정합니다.', right: canText ? button('추가', () => editor(null)) : null },
        mine.length ? mine.map((s, i) => item({ name: titleOf(s), sub: plain(s), one: true, open: () => (canText ? editor(s) : viewText(s)),
          right: [when(s.updated_at, ''), canText && mine.length > 1 ? el('span', { class: 'st-x-gen-mv' }, mover(s, i, -1), mover(s, i, +1)) : null] })) : none()),
      guide ? group('기본 제공', null, row('라이블리 사용 설명서', { help: 'AI가 라이블리를 쓰는 방법을 설명한 문서입니다. 수정할 수 없고 새 버전이 나오면 자동으로 바뀝니다. 끄면 AI가 라이블리를 쓰는 방법을 알 수 없습니다.' },
        see('라이블리 사용 설명서', () => viewDoc('라이블리 사용 설명서', guide.body_md)), toggle(guideOn(), (v) => saveRuntime({ inject_ontology_guide: v }), { disabled }))) : null,
      group('', null, row('AI에 주입되는 전체 내용', null, see('AI에 주입되는 전체 내용', viewPreview))),
    ].filter((x): x is HTMLElement => !!x));
  }
  const mover = (s: Sec, i: number, d: number): HTMLElement => el('button', { type: 'button', class: 'st-ib', 'aria-label': titleOf(s) + (d < 0 ? ' 위로' : ' 아래로'), title: d < 0 ? '위로' : '아래로', disabled: i + d < 0 || i + d >= mine.length,
    onclick: () => { void move(s, mine[i + d]); } }, ico([d < 0 ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'])) as HTMLElement;
  /** 옆 문구와 자리를 바꾼다. 서버는 전체 순서를 받으므로 기본 제공 문서까지 든 순서에서 둘만 맞바꾼다. */
  async function move(s: Sec, to: Sec): Promise<void> {
    const order = secs.map((x) => (x === s ? to.name : x === to ? s.name : x.name));
    try { await api('/api/ui/org/sections/order', { method: 'POST', body: JSON.stringify({ order }) }); reload(); }
    catch (e: any) { toast('순서를 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); }
  }

  // ── 실행되는 동안 ──
  function during(host: HTMLElement): void {
    //  ⚠ work-flag.mjs 는 이 값이 false 면 맨 앞에서 끝나서 상태 보고(작업 중·확인 필요·완료, #1221) · 작업 플래그 ·
    //   이어 열기용 대화 번호(#1059)가 **모두** 멈춘다. 끄면 무엇이 멈추는지 함께 말한다.
    const dev = el('div') as HTMLElement;
    host.replaceChildren(main('작업 상태와 내역 기록', 'work_flag', [el('p', { text: 'AI 세션이 작업 중인지, 확인을 요청했는지, 응답을 마쳤는지 라이블리에 알립니다. 파일 수정, 외부 자료, 기록 여부도 함께 확인합니다.' }),
      el('p', { text: '끄면 사이드바의 AI 세션 상태와 그에 따른 알림이 멈추고, 응답을 마칠 때 보내는 기록 요청도 멈춥니다.' })]) as HTMLElement, dev);
    const list = (v: string, by: RegExp): string[] => v.split(by).map((x) => x.trim()).filter(Boolean);
    const d = draft(dev, { roots: ((rc && rc.work_roots) || []).join('\n'), pull: ((rc && rc.pull_tools) || []).join(', ') }, {
      //  work_roots 는 구성원 컴퓨터의 폴더 경로라 관리자 몫이다 — 구성원용 저장(injection-config)은 이 키를 받지 않는다. 서버는 배열만 받는다.
      save: (p) => saveRuntime({ ...(p.roots != null && isAdmin ? { work_roots: list(p.roots, /\r?\n/) } : {}), ...(p.pull != null ? { pull_tools: list(p.pull, /,/) } : {}) }),
      redraw: () => draw(),
    });
    const draw = (): void => paint(dev, group('기록 요청 대상', null,
      isAdmin ? row('작업 폴더 (work_roots)', { wide: true, help: '여기 적은 폴더에서 연 AI 세션이 응답을 마칠 때 기록 요청을 받습니다. 그 밖의 폴더에서 연 세션은 라이블리 도구를 쓴 경우에만 받습니다. AI 대화 기록의 작업 폴더와 같은 목록입니다.' },
        area(d.cur.roots, (v) => d.set({ roots: v }), { rows: Math.min(6, Math.max(2, d.cur.roots.split('\n').length)), mono: true, placeholder: '한 줄에 하나씩', disabled })) : null,
      row('외부 자료로 볼 도구 이름 (pull_tools)', { wide: true, help: '이 글자로 시작하는 도구를 쓴 세션은 응답을 마칠 때 기록 요청을 받습니다. 여러 개는 쉼표로 나눕니다.' },
        input(d.cur.pull, (v) => d.set({ pull: v }), { mono: true, full: true, placeholder: 'mcp__lively__ext__', disabled }))));
    draw();
  }

  // ── 응답을 마칠 때 ── 세션을 닫을 때가 아니다. AI 가 응답 한 번을 마칠 때마다 불리고, 조건이 맞으면 세션당 한 번 보낸다.
  function end(host: HTMLElement): void {
    host.replaceChildren(main('기록 요청 보내기', 'stop_writeback_gate', 'AI가 파일을 고쳤거나 외부 자료를 가져왔는데 라이블리에 기록을 남기지 않았을 때 한 번 보냅니다.') as HTMLElement,
      group('', null, row('기록 요청 문구', null, value(rc && rc.writeback_notice ? '직접 수정한 문구' : '기본 문구', 'mut'), see('기록 요청 문구', viewNotice))) as HTMLElement);
  }

  return tabs([{ key: 'start', label: '세션을 시작할 때', render: start }, { key: 'during', label: '실행되는 동안', render: during }, { key: 'end', label: '응답을 마칠 때', render: end }], tab, onTab);

  // 본문에 쓰인 ${…} 자리 안내. 사람 말로 적는다.
  function slotHint(body: string): string {
    const names = [body.includes('${team}') ? '내 팀 이름' : '', body.includes('${categories}') ? '카테고리 목록' : '', body.includes('${wiki}') ? '위키에 고정한 지식의 제목 목록' : ''].filter(Boolean);
    return names.length ? 'AI 세션마다 자동으로 채워지는 곳: ' + names.join(', ') : '';
  }

  // ── 문구 창 ── 새로 만들 때만 이름(키)을 받는다. 저장 경로는 자세히 다루는 화면과 같은 하나다.
  function editor(s: Sec | null): void {
    const cur = { key: s?.name || '', body: s?.body_md || '' };
    const body = el('div') as HTMLElement, count = value('', 'mut'), slot = el('div', { class: 'st-rd' }) as HTMLElement;
    const note = (): void => { count.textContent = cur.body.length.toLocaleString('ko-KR') + '자'; slot.textContent = slotHint(cur.body); };
    const put = async (): Promise<void> => {
      await api('/api/ui/org/section', { method: 'POST', body: JSON.stringify({ section: cur.key.trim().toLowerCase(), body_md: cur.body }) });
      win.close(); reload();
    };
    const d = s ? draft(body, { body: cur.body }, { save: put, redraw: () => { cur.body = d!.cur.body; draw(); } }) : null;
    const text = (): HTMLElement => row('내용', { wide: true, right: count, help: '비밀번호나 API 키는 적지 마세요. 저장하면 새로 여는 AI 세션부터 적용됩니다.' },
      area(cur.body, (v) => { cur.body = v; note(); d?.set({ body: v }); }, { rows: 20, placeholder: 'AI가 항상 알아야 할 내용을 적습니다.\n\n보고는 결론부터.\n금액은 원 단위로 말한다.\n삭제하기 전에 먼저 묻는다.' }), slot);
    const draw = (): void => {
      paint(body, group('', null, s ? null : row('이름', { help: '영문 소문자, 숫자, 하이픈으로 적습니다. 목록에서 구분하는 데만 씁니다. AI에는 주입되지 않습니다.' }, input(cur.key, (v) => { cur.key = v; }, { placeholder: 'team-rules', max: 64 })), text()),
        s ? group('', null, row('주입 문구 삭제', null, button('삭제', () => del(s, () => win.close()), 'danger'))) : null);
      note();
    };
    const add = async (): Promise<void> => {
      //  서버와 같은 규칙(org_update_section). 누르기 전에 무엇이 틀렸는지 말한다.
      if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(cur.key.trim().toLowerCase())) { toast('이름은 영문 소문자, 숫자, 하이픈으로 두 자 이상 적어 주세요.', true); return; }
      if (secs.some((x) => x.name === cur.key.trim().toLowerCase())) { toast('같은 이름의 주입 문구가 있습니다.', true); return; }
      if (!cur.body.trim()) { toast('내용을 적어 주세요.', true); return; }
      await put(); toast('추가했습니다. 새로 여는 AI 세션부터 적용됩니다.');
    };
    const win = dialog({ title: s ? titleOf(s) : '주입 문구 추가', kind: 'side', body, foot: s ? undefined : (close) => [button('취소', () => close()), button('추가', add, 'primary')] });
    draw();
  }
  async function del(s: Sec, done: () => void): Promise<void> {
    //  #3778 — 지식과 같은 길로 지워 휴지통의 지식 탭에 선다.
    if (!await ask({ title: '이 주입 문구를 삭제할까요?', body: '새로 여는 AI 세션부터 주입되지 않습니다. 휴지통의 지식에서 되살릴 수 있습니다.', yes: '삭제', danger: true })) return;
    await api('/api/ui/org/section/delete', { method: 'POST', body: JSON.stringify({ section: s.name }) });
    toast('삭제했습니다.'); done(); reload();
  }

  // ── 보기 ──
  function viewDoc(title: string, text: string): void { dialog({ title, kind: 'side', body: md(text) }); }
  function viewText(s: Sec): void { const h = slotHint(s.body_md || ''); dialog({ title: titleOf(s), kind: 'side', body: [h ? el('p', { class: 'st-rd', text: h }) : null, md(s.body_md)] }); }
  function viewNotice(): void {
    const win = dialog({ title: '기록 요청 문구', help: canText ? null : '모든 AI 세션에 주입되는 글이라 관리자만 수정합니다.',
      body: [el('div', { class: 'st-x-gen-txt', text: (rc && rc.writeback_notice) || data.writebackNoticeDefault || '' })],
      foot: canText ? () => button(DEEP_NAME + '에서 수정', () => { win.close(); goDeep.click(); }) : undefined });
  }
  // 실제로 조립돼 나가는 전문. 게이트웨이가 만든 그대로다(여기서 다시 조립하지 않는다).
  function viewPreview(): void {
    const box = el('div', {}, loading()) as HTMLElement;
    dialog({ title: 'AI에 주입되는 전체 내용', kind: 'side', body: box });
    const get = async (): Promise<void> => {
      try {
        const r: any = await api('/api/ui/org/hooks/preview');
        const sp = ((r && r.hooks) || []).find((h: any) => h.id === 'session-preload');
        box.replaceChildren(sp && sp.message ? md(sp.message) : el('p', { class: 'st-rd', text: '주입되는 내용이 없습니다.' }));
      } catch (e) { box.replaceChildren(failed(e, 'AI에 주입되는 내용을 불러오지 못했습니다', () => { void get(); })); }
    };
    void get();
  }
}
