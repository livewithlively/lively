// admin-hooks-assets.ts: [스킬과 훅] 화면의 두 패널(#1313 R40 에서 분리, #6702 에서 새 모양).
//  둘 다 runtime 권한이고 둘 다 '구성원 컴퓨터에서 도는 것'을 정의한다. 자산의 paired_hook_id 가 훅을 참조하므로 한 파일에 둔다.
//  이름을 누르면 옆 창이 열리고, 그 안에서 [내용] 과 [받는 사람] 을 따로 저장한다. 서버는 보내지 않은 칸을 그대로 둔다(#970).
//  재렌더는 R37 의 rerenderPanel('custom-hooks'/'harness-assets') 레지스트리 경유(셸↔패널 순환 절단).
import { api, el, state, toast } from './core.js';
import { loadAdmin, rerenderPanel } from './admin-rerender.js';
import { targetMembersField } from './admin-widgets.js';
import { harnessRulesField } from './admin-harness-rules.js';
import { HOOK_EVENTS } from './me-assets.js';
import {
  actions, area, ask, button, clip, dialog, draft, group, input, item, mono, none, notice, num, paint, row, search, select, status, tag, toggle, value, when, type Kid, type Opt,
} from './settings-ui.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Panel = 'harness-assets' | 'custom-hooks';
type SetForm = (patch: any, again?: boolean) => void;
const HARNESSES: readonly Opt[] = [['all', '모든 AI'], ['claude', 'Claude Code'], ['codex', 'Codex'], ['openclaw', 'OpenClaw'], ['opencode', 'OpenCode'], ['antigravity', 'Antigravity'], ['grok', 'Grok Build'], ['cursor', 'Cursor']];
const KINDS: readonly Opt[] = [['skill', '스킬'], ['subagent', '서브에이전트'], ['command', '커맨드']];
const post = (path: string, body: unknown): Promise<any> => api(path, { method: 'POST', body: JSON.stringify(body) });
const nameOf = (list: readonly Opt[], v: string): string => list.find(([k]) => k === v)?.[1] || v;
/** 목록에 없는 값도 고른 채로 보인다. 다른 값으로 저절로 바뀌지 않게. */
const withCur = (list: readonly Opt[], cur: string): readonly Opt[] => (!cur || list.some(([k]) => k === cur) ? list : [...list, [cur, cur]]);
const memberName = (id: string): string => String((state.admin.data?.members || []).find((m: any) => m.id === id)?.display_name || id);
const refresh = async (detail: HTMLElement, key: Panel): Promise<void> => { await loadAdmin(true); if (detail.isConnected) rerenderPanel(detail, key, state.admin.data); };
const mayShip = (): Promise<boolean> => ask({ title: '구성원에게 배포할까요?', body: '구성원의 컴퓨터에서 그 사람의 권한으로 실행됩니다. 구성원이 다음에 여는 AI 세션부터 적용됩니다.', yes: '저장' });
const titled = (x: any, locked: boolean): Kid => [x.label || x.id, locked ? el('span', { class: 'st-x-c-tt' }, ' ', tag('기본 제공')) : null];
const audience = (x: any): HTMLElement => (x.enabled === false ? status('꺼짐') : value(x.target_members?.length ? x.target_members.length + '명' : '모두', 'mut'));

/** 위험한 명령이 든 채로 저장하려는 까닭을 적는 창. 그만두면 빈 글자를 준다. */
const riskReason = (why: string): Promise<string> => new Promise((done) => {
  let v = '', said = '';
  const w = dialog({ title: '위험한 명령이 있습니다', kind: 'small', closed: () => done(said),
    body: [notice('warn', why), group('', null, row('문제없는 이유', { sub: '변경 기록에 남습니다.' }, input('', (x) => { v = x; }, { enter: () => ok() })))],
    foot: (close) => [button('취소', () => close()), button('이유를 남기고 저장', () => ok(), 'primary')] });
  const ok = (): void => { if (!v.trim()) { toast('이유를 적어 주세요.', true); return; } said = v.trim(); w.close(); };
});
// 위험 패턴 차단(서버 org/harness-asset-risk.ts): 서버가 risk_ack 로 넘길 수 있다고 알려 오면 이유를 받아 한 번 다시 보낸다.
//  차단이 꺼진 조직에선 저장은 되고 risk_findings 가 경고로 온다. 그때는 건수를 알린다. 이유를 적지 않으면 저장하지 않은 것이다(false).
async function postAssetWithRiskAck(path: string, payload: Record<string, unknown>): Promise<boolean> {
  let res: { risk_findings?: unknown[]; risk_acked?: boolean } | undefined;
  try {
    res = await post(path, payload);
  } catch (e) {
    const err = e as { message?: string; body?: { risk_ack_allowed?: boolean } };
    if (!err?.body?.risk_ack_allowed) throw e;
    const reason = await riskReason(err.message ?? '');
    if (!reason) return false;
    res = await post(path, { ...payload, risk_ack: reason });
  }
  const n = Array.isArray(res?.risk_findings) ? res.risk_findings.length : 0;
  if (n && !res?.risk_acked) toast(`위험할 수 있는 명령이 ${n}건 있습니다. 본문을 확인하세요.`, true);
  return true;
}

// ── 목록 ──
//  찾던 글자와 펼친 목록은 저장 뒤 다시 그려도 남는다. 같은 자리(host)로 다시 그리므로 자리에 묶어 둔다.
const VIEW = new WeakMap<HTMLElement, { q: string; all: boolean }>();
function board(detail: HTMLElement, list: any[], line: (x: any) => HTMLElement): HTMLElement[] {
  const v = VIEW.get(detail) || { q: '', all: false }, box = el('div', { class: 'st-x-c-b' }) as HTMLElement;
  VIEW.set(detail, v);
  const draw = (): void => {
    const q = v.q.trim().toLowerCase(), hit = q ? list.filter((x) => [x.id, x.label, x.summary, x.description, x.provider_title].some((t) => String(t || '').toLowerCase().includes(q))) : list;
    const rows = hit.map(line), shown = q || v.all ? rows : clip(rows), rest = shown[shown.length - 1];
    if (rest instanceof HTMLElement && rest.classList.contains('st-rst')) rest.addEventListener('click', () => { v.all = true; });
    paint(box, group('', null, rows.length ? shown : none(q ? '찾는 이름이 없습니다' : '없음')));
  };
  draw();
  return [el('div', { class: 'st-bar' }, search('이름으로 찾기', (t) => { v.q = t; draw(); }, v.q), el('span', { class: 'st-tx mut', text: list.length + '개' })) as HTMLElement, box];
}

// ── 옆 창의 [받는 사람] ──
function whoTab(o: { kind: 'harness_asset' | 'org_hook'; now: () => any; save: (b: { target_members: string[] | null | undefined; enabled: boolean }) => Promise<unknown>; rules: HTMLElement }): HTMLElement {
  const host = el('div', {}) as HTMLElement, box = el('div', { class: 'st-x-c-b' }) as HTMLElement;
  let tm: ReturnType<typeof targetMembersField>;
  const make = (): void => { tm = targetMembersField(o.kind, o.now(), false, () => d.set({ who: tm.key() })); box.replaceChildren(tm.node); };
  make();
  const d = draft(host, { who: tm!.key() }, { check: () => tm.validate(), save: () => o.save({ target_members: tm.targetMembers(), enabled: tm.enabled() }), redraw: make });
  host.append(box, assigned(o.rules));
  return host;
}
const assigned = (rules: HTMLElement): HTMLElement => group('팀과 에이전트별 배정', { help: '위에서 정한 값보다 팀이나 에이전트에 배정한 값이 먼저 적용됩니다. 바로 반영됩니다.' }, rules)!;

// ── 스킬 · 서브에이전트 · 커맨드 (org_harness_asset): runtime 권한 ──
// 멤버 셀프업로드(#990) 초안 = draft- 네임스페이스 + 비활성 + 제출자. 관리자가 [승인]으로 배포한다.
const isDraft = (a: any): boolean => !!(a.id && a.id.indexOf('draft-') === 0 && a.enabled === false && a.created_by);
const assetForm = (a: any): any => ({ label: a.label || '', kind: a.kind || 'skill', harness: a.harness || 'all', description: a.description || '', summary: a.summary || '', body: a.body || '',
  frontmatter: a.frontmatter && Object.keys(a.frontmatter).length ? JSON.stringify(a.frontmatter, null, 2) : '', paired_hook_id: a.paired_hook_id || '' });
const assetBad = (f: any): string | null => {
  if (!f.frontmatter.trim()) return null;
  try { const v = JSON.parse(f.frontmatter); return v && typeof v === 'object' && !Array.isArray(v) ? null : '추가 설정은 중괄호로 묶은 JSON 이어야 합니다.'; } catch { return '추가 설정이 올바른 JSON 이 아닙니다.'; }
};
/** 화면의 값을 서버가 받는 꼴로 바꾼다. 준 칸만 담는다. */
const assetPayload = (p: any): any => ({ ...p,
  ...(p.label === undefined ? {} : { label: p.label.trim() }),
  ...(p.frontmatter === undefined ? {} : { frontmatter: p.frontmatter.trim() ? JSON.parse(p.frontmatter) : {} }),
  ...(p.paired_hook_id === undefined ? {} : { paired_hook_id: p.paired_hook_id || null }) });

/** 이 항목을 기본으로 제공하는 앱. 워크스페이스가 만든 것에는 없다. */
const provided = (x: { provider_title?: string }): Kid => (x.provider_title ? row('제공 앱', null, value(x.provider_title)) : null);

function assetFields(f: any, set: SetForm, o: { id: Kid; locked?: boolean; from?: Kid }): Kid[] {
  const off = { disabled: !!o.locked }, hooks: Opt[] = (state.admin.data?.orgHooks || []).map((h: any) => [h.id, h.label || h.id] as const);
  //  Codex 엔 형식을 바꿔 깐다(kit/hooks/harness-registry.mjs codex assets): 서브에이전트는 agents/<id>.toml(이름·설명·본문만 옮긴다),
  //  커맨드는 스킬(skills/<id>/SKILL.md · `$<id>`. Codex 0.170 에서 커스텀 프롬프트가 빠졌다).
  const codex = !['codex', 'all'].includes(f.harness) ? null
    : f.kind === 'subagent' ? 'Codex에는 이름, 설명, 본문만 설치합니다. model, tools 같은 Claude 전용 설정은 빠집니다.'
      : f.kind === 'command' ? 'Codex에는 스킬로 바꿔 설치하고 $아이디로 부릅니다. argument-hint, allowed-tools 같은 Claude 전용 설정은 빠집니다.' : null;
  return [
    group('', null,
      row('이름', null, input(f.label, (label) => set({ label }), { ...off, width: 260, placeholder: o.locked ? '' : '선택' })),
      row('아이디', { help: o.locked ? null : '영문 소문자, 숫자, 밑줄, 붙임표를 씁니다. 스킬은 이 아이디로 부릅니다.' }, o.id),
      o.from,
      row('종류', null, select(withCur(KINDS, f.kind), f.kind, (kind) => set({ kind }, true), off)),
      row('적용할 AI', { sub: codex }, select(withCur(HARNESSES, f.harness), f.harness, (harness) => set({ harness }, true), off)),
      row('함께 도는 훅', { help: '스킬은 도구와 명령을 실행할 수 있습니다. 위험한 일을 막는 훅이 있으면 여기에서 고릅니다.' },
        select(withCur([['', '없음'], ...hooks], f.paired_hook_id), f.paired_hook_id, (paired_hook_id) => set({ paired_hook_id }), { ...off, width: 260 }))),
    group('설명', null,
      row('구성원에게 보일 한 줄', { wide: true }, input(f.summary, (summary) => set({ summary }), { ...off, full: true, placeholder: '예: 코드 변경만 보고 기능을 유추해 문서화 품질을 점검합니다' })),
      row('AI가 언제 쓸지', { wide: true, help: 'AI가 이 글을 읽고 언제 쓸지 정합니다.' }, area(f.description, (description) => set({ description }), { ...off, rows: 3 }))),
    group('내용', null,
      row('본문 (마크다운)', { wide: true }, area(f.body, (body) => set({ body }), { ...off, mono: true, rows: 14 })),
      row('추가 설정 (JSON)', { wide: true }, area(f.frontmatter, (frontmatter) => set({ frontmatter }), { ...off, mono: true, rows: 3, placeholder: o.locked ? '' : '{"model":"opus","allowed-tools":["Read","Grep"]}' }))),
  ];
}
const assetWho = (a: any, isNew: boolean): HTMLElement => harnessRulesField(a.kind || 'skill', a.id, isNew);

function openAsset(detail: HTMLElement, id: string): void {
  const now = (): any => (state.admin.data.orgHarnessAssets || []).find((x: any) => x.id === id);
  const a = now(); if (!a) return;
  const locked = (state.admin.data.lockedAssetIds || []).includes(id);   // #4970: 라이블리가 배포하는 외부 앱 연결 스킬(코드가 SoT). 조직은 고치지도 끄지도 않는다.
  const save = async (payload: any): Promise<boolean> => {
    if (!(await mayShip()) || !(await postAssetWithRiskAck('/api/ui/org/harness-asset', { id, ...payload }))) return false;
    await refresh(detail, 'harness-assets'); return true;
  };
  const body = (): HTMLElement => {
    const host = el('div', {}) as HTMLElement;
    const d = draft(host, assetForm(now()), { check: assetBad, save: (p) => save(assetPayload(p)), redraw: () => draw() });
    const draw = (): void => paint(host, locked ? notice('', '라이블리가 제공하는 스킬입니다. 업데이트할 때 내용이 함께 바뀌고 모든 구성원이 항상 받습니다. 다른 절차가 필요하면 스킬을 새로 추가하세요.') : null,
      assetFields(d.cur, (p, again) => { d.set(p); if (again) draw(); }, { id: mono(id), locked, from: provided(a) }),
      locked ? null : group('', null, row('이 항목 제거', null, button('제거', async () => {
        if (!(await ask({ title: '이 항목을 제거할까요?', body: '구성원의 컴퓨터에서도 다음 세션부터 사라집니다. 접속하지 않은 컴퓨터에는 다음에 접속할 때까지 남습니다.', yes: '제거', danger: true }))) return;
        await post('/api/ui/org/harness-asset/remove', { id });
        w.close(); toast('제거했습니다.'); await refresh(detail, 'harness-assets');
      }, 'danger', { label: '이 항목 제거' }))));
    draw();
    return host;
  };
  const w = dialog({ title: titled(a, locked), kind: 'side', tabs: [
    { key: 'body', label: '내용', body },
    locked ? null : { key: 'who', label: '받는 사람', body: () => whoTab({ kind: 'harness_asset', now, save, rules: assetWho(a, false) }) },
  ] });
}

/** 새로 만드는 창. 두 탭이 한 양식을 나눠 갖고, [추가] 가 한 번에 보낸다. */
function openNew(o: { title: string; form: any; fields: (f: any, set: SetForm, id: Kid) => Kid[]; tm: ReturnType<typeof targetMembersField>; rules: HTMLElement; bad: (f: any) => string | null; taken: (id: string) => boolean; hint: string; add: (id: string, f: any) => Promise<boolean> }): void {
  const f = o.form, host = el('div', {}) as HTMLElement, who = el('div', {}, el('div', { class: 'st-x-c-b' }, o.tm.node), assigned(o.rules)) as HTMLElement;
  let id = '';
  const draw = (): void => paint(host, o.fields(f, (p, again) => { Object.assign(f, p); if (again) draw(); }, input(id, (v) => { id = v; }, { mono: true, width: 260, placeholder: o.hint })));
  const add = async (): Promise<void> => {
    const key = id.trim(), why = !key ? '아이디를 적어 주세요.' : o.taken(key) ? '이미 쓰는 아이디입니다. 다른 아이디를 적어 주세요.' : o.bad(f) || o.tm.validate();
    if (why) { toast(why, true); return; }
    if (await o.add(key, f)) { w.close(); toast('추가했습니다. 구성원의 다음 AI 세션부터 적용됩니다.'); }
  };
  draw();
  const w = dialog({ title: o.title, kind: 'side', tabs: [{ key: 'body', label: '내용', body: () => host }, { key: 'who', label: '받는 사람', body: () => who }],
    foot: (close) => [button('취소', () => close()), button('추가', add, 'primary')] });
}
function newAsset(detail: HTMLElement): void {
  const a = { id: '', kind: 'skill', label: '', harness: 'all', description: '', body: '', frontmatter: {}, target_members: null, paired_hook_id: '', enabled: true };
  const tm = targetMembersField('harness_asset', a, true);
  openNew({ title: '스킬 추가', form: assetForm(a), tm, rules: assetWho(a, true), bad: assetBad, hint: 'weekly-report', fields: (f, set, id) => assetFields(f, set, { id }),
    taken: (id) => (state.admin.data.orgHarnessAssets || []).some((x: any) => x.id === id),
    add: async (id, f) => {
      if (!(await mayShip()) || !(await postAssetWithRiskAck('/api/ui/org/harness-asset', { id, ...assetPayload(f), label: f.label.trim() || null, target_members: tm.targetMembers(), enabled: tm.enabled() }))) return false;
      await refresh(detail, 'harness-assets'); return true;
    } });
}

/** 구성원이 낸 초안. 배포할 이름을 정해 승인하면 그 이름으로 복제해 켜고 초안은 없앤다(#990). */
function draftRow(detail: HTMLElement, a: any): HTMLElement {
  let as = a.id.replace(/^draft-[0-9a-f]+-/, '');
  const ok = async (): Promise<void> => {
    const id = as.trim().toLowerCase();
    if (!id) { toast('배포할 이름을 적어 주세요.', true); return; }
    if (!(await ask({ title: `${id} 이름으로 배포할까요?`, body: '구성원의 컴퓨터에서 그 사람의 권한으로 실행됩니다. 초안은 목록에서 사라집니다.', yes: '승인' }))) return;
    if (!(await postAssetWithRiskAck('/api/ui/org/harness-asset/adopt', { draft_id: a.id, new_id: id, enabled: true }))) return;
    toast('승인하고 배포했습니다.'); await refresh(detail, 'harness-assets');
  };
  return row(a.label || as, { sub: [memberName(a.created_by), nameOf(KINDS, a.kind)].join(', ') }, button('내용 보기', () => openAsset(detail, a.id), 'link', { label: (a.label || as) + ' 내용 보기' }),
    input(as, (v) => { as = v; }, { mono: true, width: 190, label: (a.label || as) + ' 배포할 이름' }), button('승인', ok, '', { label: (a.label || as) + ' 승인' }));
}

function harnessAssetEditor(detail: HTMLElement, data: any): void {
  const all: any[] = data.orgHarnessAssets || [], drafts = all.filter(isDraft), locked: string[] = data.lockedAssetIds || [];
  detail.replaceChildren(...[
    group('승인할 초안', { note: '구성원이 올린 스킬입니다' }, drafts.map((a) => draftRow(detail, a))),
    ...board(detail, all.filter((a) => !isDraft(a)), (a) => item({ name: a.label || a.id, sub: String(a.summary || a.description || a.id).replace(/\*\*/g, ''), one: true, open: () => openAsset(detail, a.id),
      right: [el('span', { class: 'st-x-c-hm' }, tag(locked.includes(a.id) ? '기본 제공' : a.kind === 'skill' ? '' : nameOf(KINDS, a.kind))), audience(a)] })),
  ].filter((n): n is HTMLElement => !!n));
  actions(detail, button('스킬 추가', () => newAsset(detail), 'primary'));
}

// ── 훅 (org_hook): runtime 권한 ──
const hookForm = (h: any): any => ({ label: h.label || '', summary: h.summary || '', harness: h.harness || 'all', event: h.event || 'PostToolUse', matcher: h.matcher || '', source_code: h.source_code || '', timeout_sec: String(h.timeout_sec || 10) });
const hookPayload = (p: any): any => ({ ...p,
  ...(p.label === undefined ? {} : { label: p.label.trim() }),
  ...(p.matcher === undefined ? {} : { matcher: p.matcher.trim() || null }),
  ...(p.timeout_sec === undefined ? {} : { timeout_sec: Number(p.timeout_sec) || 10 }) });
function hookFields(f: any, set: SetForm, o: { id: Kid; locked?: boolean; from?: Kid }): Kid[] {
  const off = { disabled: !!o.locked };
  return [
    group('', null,
      row('이름', null, input(f.label, (label) => set({ label }), { ...off, width: 260, placeholder: o.locked ? '' : '선택' })),
      row('아이디', { help: o.locked ? null : '영문 소문자, 숫자, 밑줄, 붙임표를 씁니다.' }, o.id),
      o.from,
      row('적용할 AI', null, select(withCur(HARNESSES, f.harness), f.harness, (harness) => set({ harness }), off)),
      row('구성원에게 보일 한 줄', { wide: true }, input(f.summary, (summary) => set({ summary }), { ...off, full: true, placeholder: '예: 세션이 끝날 때 기록을 남겼는지 점검합니다' }))),
    group('실행', null,
      row('시점', null, select(withCur(Object.entries(HOOK_EVENTS), f.event), f.event, (event) => set({ event }), off)),
      row('대상 도구', { help: '도구를 쓰기 전이나 쓴 뒤에 도는 훅은 도구 이름을 적습니다. 비우면 모든 도구에 실행합니다.' }, input(f.matcher, (matcher) => set({ matcher }), { ...off, mono: true, width: 260, placeholder: o.locked ? '' : 'Bash' })),
      row('시간 제한', null, num(f.timeout_sec, (timeout_sec) => set({ timeout_sec }), { ...off, unit: '초', min: 1, max: 120, placeholder: '10' })),
      row('코드 (Node.js)', { wide: true }, area(f.source_code, (source_code) => set({ source_code }), { ...off, mono: true, rows: 14, placeholder: '#!/usr/bin/env node\n// 입력은 stdin(JSON), 응답은 stdout 과 exit code' }))),
  ];
}
// 훅 건강(#892): 구성원 러너가 보고한 마지막 실행 실패. 훅이 죽어도 화면상 켜짐이라 아무도 몰랐다. 실패가 없으면 아무것도 안 그린다.
const REASON: Record<string, string> = { crash: '실행 중 멈춤', timeout: '시간 초과', hash_mismatch: '내용이 서버와 달라 실행하지 않음', spawn_error: '실행하지 못함',
  bad_output: '훅의 답을 읽을 수 없어 무시함' };   // 정상 종료했지만 출력이 결정으로 안 읽혀 하네스가 통째로 무시한 경우. 죽은 것과 결과가 같다
const failures = (h: any): HTMLElement | null => group('최근 실패', { help: '실패한 훅은 켜져 있어도 동작하지 않습니다.' }, Object.entries<any>(h.health || {}).map(([who, e]) =>
  row(memberName(who) + '의 컴퓨터', { wide: !!e?.stderr, sub: e?.exit_code != null ? '종료 코드 ' + e.exit_code : null, right: [value(REASON[e?.reason] || e?.reason || '알 수 없음', 'bad'), when(e?.at, '')] },
    e?.stderr ? el('pre', { class: 'st-x-c-log', text: String(e.stderr).slice(-400) }) : [value(REASON[e?.reason] || e?.reason || '알 수 없음', 'bad'), when(e?.at, '')])));
const hookWho = (h: any, isNew: boolean): HTMLElement => harnessRulesField('hook', h.id, isNew);

/** 요청에 맞는 지식을 소환하는 훅. 켬과 끔, 받는 사람은 컴퍼니 브레인의 지식 소환 화면에서만 정한다(#6933). */
const RECALL_HOOK = 'knowledge-recall';
/** 훅 하나의 받는 사람만 고치는 창. */
function openHookAudience(id: string, done: () => void): void {
  const now = (): any => (state.admin.data?.orgHooks || []).find((x: any) => x.id === id);
  if (!now()) return;
  const save = async (payload: any): Promise<boolean> => { await post('/api/ui/org/hook', { id, ...payload }); await loadAdmin(true); done(); return true; };
  dialog({ title: '받는 사람', kind: 'side', body: whoTab({ kind: 'org_hook', now, save, rules: hookWho(now(), false) }) });
}

function openHook(detail: HTMLElement, id: string): void {
  const now = (): any => (state.admin.data.orgHooks || []).find((x: any) => x.id === id);
  const h = now(); if (!h) return;
  const recall = id === RECALL_HOOK;
  const locked = (state.admin.data.lockedHookIds || []).includes(id);   // #1836: 라이블리가 배포하는 훅(코드가 SoT). 조직은 켜고 끄기와 대상만 정한다. 잠긴 칸을 보내면 서버가 409 로 막는다
  const save = async (payload: any): Promise<boolean> => {
    if (!locked && !(await mayShip())) return false;
    await post('/api/ui/org/hook', { id, ...payload });
    await refresh(detail, 'custom-hooks'); return true;
  };
  const body = (): HTMLElement => {
    const host = el('div', {}) as HTMLElement;
    const d = draft(host, hookForm(now()), { save: (p) => save(hookPayload(p)), redraw: () => draw() });
    const draw = (): void => paint(host, locked ? notice('', '라이블리가 제공하는 훅입니다. 업데이트할 때 내용이 함께 바뀌고, ' + (recall ? '받는 사람은 컴퍼니 브레인의 지식 소환에서 정합니다.' : '여기에서는 받는 사람만 정합니다.') + ' 다르게 동작해야 하면 이 훅을 끄고 새로 추가하세요.') : null, failures(now() || h),
      hookFields(d.cur, (p) => d.set(p), { id: mono(id), locked, from: provided(h) }),
      locked ? null : group('', null, row('이 훅 제거', null, button('제거', async () => {
        if (!(await ask({ title: '훅을 제거할까요?', body: '구성원의 다음 AI 세션부터 실행되지 않습니다. 접속하지 않은 컴퓨터에서는 다음에 접속할 때까지 실행됩니다.', yes: '제거', danger: true }))) return;
        await post('/api/ui/org/hook/remove', { id });
        w.close(); toast('제거했습니다.'); await refresh(detail, 'custom-hooks');
      }, 'danger', { label: '이 훅 제거' }))));
    draw();
    return host;
  };
  const w = dialog({ title: titled(h, locked), kind: 'side', tabs: [
    { key: 'body', label: '내용', body },
    { key: 'who', label: '받는 사람', body: () => recall
      ? group('', null, row('지식 소환', null, audience(now()), button('열기', () => { w.close(); location.hash = '#/context/recall?from=settings'; }, '', { label: '지식 소환 열기' })))
      : whoTab({ kind: 'org_hook', now, save, rules: hookWho(h, false) }) },
  ] });
}
function newHook(detail: HTMLElement): void {
  const h = { id: '', label: '', harness: 'all', event: 'PostToolUse', matcher: '', source_code: '', timeout_sec: 10, target_members: null, enabled: true };
  const tm = targetMembersField('org_hook', h, true);
  openNew({ title: '훅 추가', form: hookForm(h), tm, rules: hookWho(h, true), bad: () => null, hint: 'weekly-check', fields: (f, set, id) => hookFields(f, set, { id }),
    taken: (id) => (state.admin.data.orgHooks || []).some((x: any) => x.id === id),
    add: async (id, f) => {
      if (!(await mayShip())) return false;
      await post('/api/ui/org/hook', { id, ...hookPayload(f), label: f.label.trim() || null, target_members: tm.targetMembers(), enabled: tm.enabled() });
      await refresh(detail, 'custom-hooks'); return true;
    } });
}

// 러너 전체에 걸리는 조직 정책 넷. 훅 하나가 아니라 모든 훅에 듣는다. 비-admin 은 runtimeConfig 를 못 받아 보이지 않는다.
//  ① PreToolUse 결정 전파(#892): 훅의 permissionDecision 중 무엇을 하네스로 넘길지.  ② 오프라인 유지 기간(#1008): 게이트웨이에 못 닿는 동안 마지막으로 받은 훅을 얼마나 더 실행할지.
//  ③ 같은 sort 동시 실행(#1470).  ④ 러너 안 실행(#5034): 끄면 훅마다 프로세스를 새로 띄운다.
const DECISIONS = ['deny', 'ask', 'defer', 'allow'] as const;
const KEEP: readonly Opt[] = [['', '기한 없음'], ['0', '바로 멈춤'], ['600000', '10분'], ['3600000', '1시간'], ['21600000', '6시간'], ['86400000', '1일'], ['604800000', '7일']];
function hookPolicy(detail: HTMLElement, rc: any): HTMLElement {
  const host = el('div', {}) as HTMLElement, relay: string[] = rc.hook_relay_decisions || ['deny', 'ask', 'defer'];
  const from = { deny: relay.includes('deny'), ask: relay.includes('ask'), defer: relay.includes('defer'), allow: relay.includes('allow'),
    keep: rc.hook_grace_ms == null ? '' : String(rc.hook_grace_ms), concurrent: rc.hooks?.concurrent === true, worker: rc.hooks?.runtime !== 'process' };
  const d = draft(host, from, {
    save: async (p, cur) => {
      // deny 를 빼는 건 allow 를 켜는 것보다 위험하다. 막는 훅이 조용히 무력해진다(#892 가 그 사고였다). 클릭 한 번에 만들지 않는다.
      if (p.deny === false && !(await ask({ title: '훅이 도구 실행을 막지 못하게 할까요?', body: '훅은 실행되지만 아무것도 막지 못합니다.', yes: '저장', danger: true }))) return false;
      if (p.allow && !(await ask({ title: '훅이 묻지 않고 실행하게 할까요?', body: '구성원의 동의 화면 없이 도구가 실행될 수 있습니다.', yes: '저장', danger: true }))) return false;
      const body: any = {};
      if (DECISIONS.some((k) => k in p)) body.hook_relay_decisions = DECISIONS.filter((k) => cur[k]);
      if (p.keep !== undefined) body.hook_grace_ms = p.keep === '' ? null : Number(p.keep);
      // hooks 는 묶음 저장이라 다른 스위치 값을 함께 보낸다(서버가 키별로 병합하지만 지금 값을 그대로 둔다).
      if ('concurrent' in p || 'worker' in p) body.hooks = { ...(rc.hooks || {}), ...('concurrent' in p ? { concurrent: cur.concurrent } : {}), ...('worker' in p ? { runtime: cur.worker ? 'worker' : 'process' } : {}) };
      await post('/api/ui/org/runtime-config', body);
      await refresh(detail, 'custom-hooks'); return true;
    },
    redraw: () => draw(),
  });
  const sw = (k: 'deny' | 'ask' | 'defer' | 'allow' | 'concurrent' | 'worker'): HTMLElement => toggle(d.cur[k], (on) => d.set({ [k]: on }));
  const draw = (): void => paint(host,
    group('훅의 판단', { help: '도구를 쓰기 전에 실행하는 훅은 네 가지 판단 가운데 하나를 고릅니다. 여기에서 끈 판단은 무시합니다.' },
      row('막기 (deny)', { help: '도구를 실행하지 않습니다. 훅이 적은 이유를 AI가 받습니다.' }, sw('deny')),
      row('사용자에게 묻기 (ask)', null, sw('ask')),
      row('판단 미루기 (defer)', { help: '사람 없이 실행할 때 판단을 나중으로 미룹니다.' }, sw('defer')),
      row('묻지 않고 실행 (allow)', { help: '구성원의 동의 화면이 사라집니다.' }, sw('allow'))),
    group('실행 방식', null,
      row('서버와 끊겼을 때 계속 쓰는 기간', { help: '연결이 끊긴 동안 마지막으로 받은 훅을 얼마나 더 실행할지 정합니다. 다시 연결되면 바로 새 내용을 받습니다.' },
        select(KEEP.some(([v]) => v === d.cur.keep) ? KEEP : [...KEEP, [d.cur.keep, Math.round(Number(d.cur.keep) / 1000) + '초']], d.cur.keep, (keep) => d.set({ keep }))),
      row('순서(sort)가 같은 훅 동시에 실행', { help: '한 번에 8개까지 실행합니다. 순서를 정하지 않은 훅은 모두 0이라 함께 실행됩니다. 같은 파일을 쓰거나 다른 훅이 끝난 뒤에 돌아야 하는 훅은 켜기 전에 sort 값을 더 크게 바꾸세요. 기본 제공 훅끼리는 이 설정과 관계없이 함께 실행합니다.' }, sw('concurrent')),
      row('프로그램 하나에서 함께 실행', { help: [el('p', { text: '훅마다 프로그램을 새로 띄우지 않아 기다리는 시간이 줄어듭니다. 직접 만든 훅은 본문에 lively-hook-runtime: worker 주석을 넣은 것만 해당합니다. 외부 명령이나 느린 디스크를 기다리는 훅에는 넣지 마세요. 시간이 넘어도 끊을 수 없습니다.' }),
        el('p', { text: '훅이 이상하게 동작하면 끄세요. 훅 하나만 따로 실행하려면 본문에 lively-hook-runtime: process 주석을 넣습니다.' })] }, sw('worker'))));
  draw();
  return host;
}

function customHookEditor(detail: HTMLElement, data: any): void {
  const locked: string[] = data.lockedHookIds || [];
  detail.replaceChildren(
    ...board(detail, data.orgHooks || [], (h) => {
      const failed = Object.keys(h.health || {}).length;   // #892: 죽은 훅을 목록에서 바로 보이게
      return item({ name: h.label || h.id, sub: [HOOK_EVENTS[h.event] || h.event, h.matcher, (h.harness || 'all') === 'all' ? '' : nameOf(HARNESSES, h.harness)].filter(Boolean).join(', '), one: true, open: () => openHook(detail, h.id),
        right: [failed ? status(failed + '명에게서 실패', 'bad') : null, el('span', { class: 'st-x-c-hm' }, tag(locked.includes(h.id) ? '기본 제공' : '')), audience(h)] });
    }),
    ...(data.runtimeConfig ? [hookPolicy(detail, data.runtimeConfig)] : []));
  actions(detail, button('훅 추가', () => newHook(detail), 'primary'));
}

export {
  RECALL_HOOK,
  customHookEditor,
  harnessAssetEditor,
  openHookAudience,
};
