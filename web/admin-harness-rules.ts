// admin-harness-rules.ts — 자산 하나(시작 문구 · 스킬 · 서브에이전트 · 커맨드 · 훅 · 도구)를 누구에게 어떻게 배정하는가(#6666 · org_harness_rule).
//  «대상 구성원» 이 구성원만 다루는 것과 달리 팀 · 에이전트까지 고르고, 본인이 바꿀 수 있는 기본값과 바꿀 수 없는 금지 · 필수를 가른다.
//  저장 단추와 따로 바로 적용된다 — 본문을 고치는 일과 누가 받는지를 정하는 일은 서로 다른 일이다.
import { api, el, toast, uiText } from './core.js';
import { RULE_LABEL, SUBJECT_LABEL, ruleHint } from './lib/harness-rule-text.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rule = { asset_kind: string; asset_id: string; subject_kind: string; subject_id: string; rule: string; note?: string | null };
const WIDE = new Set(['all', 'people', 'agents']);

/** 배정 칸. isNew(아직 저장하지 않은 자산)면 안내만 — 없는 것에는 배정하지 않는다. */
export function harnessRulesField(kind: string, id: string, isNew = false): HTMLElement {
  const root = el('div', { class: 'tm-box hr-box' }) as HTMLElement;
  if (isNew) { root.append(el('p', { class: 'tm-hint' }, ...uiText('추가한 뒤에 팀과 에이전트에 배정할 수 있습니다.'))); return root; }
  const names = new Map<string, string>();
  const keyOf = (k: string, i: string): string => `${k}:${i}`;
  const whoIs = (r: Rule): string => (WIDE.has(r.subject_kind) ? SUBJECT_LABEL[r.subject_kind] : `${SUBJECT_LABEL[r.subject_kind] ?? r.subject_kind} · ${names.get(keyOf(r.subject_kind, r.subject_id)) ?? r.subject_id}`);
  const list = el('div', { class: 'hr-list' }) as HTMLElement;
  const sel = (label: string, opts: Array<[string, string]>): HTMLSelectElement => el('select', { 'aria-label': label }, ...opts.map(([v, t]) => el('option', { value: v, text: t }))) as HTMLSelectElement;
  const subject = sel('누구에게', [['', '누구에게 배정할지 고르기']]);
  //  도구를 켜는 배정은 에이전트에게만 한다. 사람에게는 막는 것만 된다(서버도 같은 규칙).
  const rule = sel('어떻게', kind === 'tool' ? [['forbid', RULE_LABEL.forbid], ['on', '켬(에이전트만)']] : ['on', 'off', 'require', 'forbid'].map((r) => [r, RULE_LABEL[r]] as [string, string]));
  const hint = el('p', { class: 'tm-hint' }) as HTMLElement;
  const paintHint = (): void => { hint.replaceChildren(...uiText(ruleHint(kind, rule.value, subject.value))); };
  rule.addEventListener('change', paintHint); subject.addEventListener('change', paintHint); paintHint();
  //  도구에서 사람 쪽을 고르면 «켬» 을 고를 수 없게 한다 — 서버가 거절할 것을 누르게 두지 않는다.
  if (kind === 'tool') {
    subject.addEventListener('change', () => {
      const onOpt = Array.from(rule.options).find((x) => x.value === 'on')!;
      onOpt.disabled = !!subject.value && !/^agents?:/.test(subject.value);
      if (onOpt.disabled && rule.value === 'on') { rule.value = 'forbid'; paintHint(); }
    });
  }
  const save = async (r: Rule, value: string | null): Promise<void> => {
    const out: any = await api('/api/ui/org/harness-rules', { method: 'POST', body: JSON.stringify({ asset_kind: kind, asset_id: id, subject_kind: r.subject_kind, subject_id: r.subject_id, rule: value }) });
    paint(out?.rules ?? []);
  };
  const paint = (rules: Rule[]): void => {
    list.replaceChildren(...(rules.length ? rules.map((r) => {
      const del = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '지우기', 'aria-label': `${whoIs(r)} 배정 지우기` }) as HTMLButtonElement;
      del.addEventListener('click', async () => { del.disabled = true; try { await save(r, null); toast('배정을 지웠습니다'); } catch (e: any) { del.disabled = false; toast(e?.message || '실패', true); } });
      return el('div', { class: 'hr-row' }, el('b', { text: whoIs(r) }), el('span', { class: 'pill' + (r.rule === 'forbid' ? ' pill-warn' : ''), text: RULE_LABEL[r.rule] ?? r.rule, title: ruleHint(kind, r.rule, `${r.subject_kind}:`) }), r.note ? el('span', { class: 'admin-hint', text: r.note }) : null, del);
    }) : [el('p', { class: 'tm-hint', style: 'margin:0' }, ...uiText(kind === 'tool' ? '따로 배정한 것이 없습니다. 권한이 되는 사람은 모두 쓰고, 에이전트는 손발 설정대로 씁니다.' : kind === 'opening' ? '따로 배정한 것이 없습니다.' : '따로 배정한 것이 없습니다. 위의 대상 설정대로 갑니다.'))]));
  };
  const add = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '배정하기' }) as HTMLButtonElement;
  add.addEventListener('click', async () => {
    const [sk, ...rest] = subject.value.split(':');
    if (!sk) { toast('누구에게 배정할지 골라 주세요', true); return; }
    add.disabled = true;
    try { await save({ asset_kind: kind, asset_id: id, subject_kind: sk, subject_id: rest.join(':'), rule: rule.value }, rule.value); toast('배정했습니다 — 다음 세션부터 적용됩니다'); }
    catch (e: any) { toast(e?.message || '실패', true); }
    finally { add.disabled = false; }
  });
  const load = async (): Promise<void> => {
    const [rules, people, teams, agents] = await Promise.all([api(`/api/ui/org/harness-rules?asset_kind=${encodeURIComponent(kind)}&asset_id=${encodeURIComponent(id)}`),
      api('/api/ui/dash/members').catch(() => ({ members: [] })), api('/api/ui/teams').catch(() => ({ teams: [] })), api('/api/ui/record/agents').catch(() => ({ agents: [] }))]) as any[];
    const groups: Array<[string, Array<[string, string]>]> = [
      ['넓게', (['all', 'people', 'agents'] as const).filter((k) => k !== 'agents' || (agents?.agents ?? []).length).map((k) => [`${k}:`, SUBJECT_LABEL[k]])],
      ['에이전트', (agents?.agents ?? []).map((a: any) => [`agent:${a.key}`, String(a.name || a.key)])],
      ['팀', (teams?.teams ?? []).map((t: any) => [`team:${t.id}`, String(t.name || t.key)])],
      ['구성원', (people?.members ?? []).filter((m: any) => m?.id).map((m: any) => [`member:${m.id}`, String(m.display_name || m.id)])],
    ];
    for (const [label, rows] of groups) {
      if (!rows.length) continue;
      for (const [v, t] of rows) names.set(v, t);
      subject.append(el('optgroup', { label }, ...rows.map(([v, t]) => el('option', { value: v, text: t }))));
    }
    paint(rules?.rules ?? []);
  };
  list.append(el('p', { class: 'tm-hint', style: 'margin:0', text: '불러오는 중입니다.' }));
  void load().catch((e: any) => list.replaceChildren(el('p', { class: 'tm-hint', style: 'margin:0', text: e?.message || '불러오지 못했습니다.' })));
  root.append(list, el('div', { class: 'hr-add' }, subject, rule, add), hint);
  return root;
}
