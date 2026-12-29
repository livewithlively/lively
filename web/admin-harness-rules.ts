// admin-harness-rules.ts: 자산 하나(시작 문구 · 스킬 · 서브에이전트 · 커맨드 · 훅 · 도구)를 누구에게 어떻게 배정하는가(#6666 · org_harness_rule).
//  «받는 사람» 이 구성원만 다루는 것과 달리 팀 · 에이전트까지 고르고, 본인이 바꿀 수 있는 기본값과 바꿀 수 없는 금지 · 필수를 가른다.
//  저장 단추와 따로 바로 적용된다. 본문을 고치는 일과 누가 받는지를 정하는 일은 서로 다른 일이다.
//  돌려주는 것은 줄들이다. 제목은 부르는 쪽이 단다(group('팀과 에이전트별 배정', …)). 묶음 밖에 놓으면 제 상자를 그린다(st-x-c-as).
import { api, el, toast } from './core.js';
import { button, failed, loading, none, paint, row, select, value, type Opt } from './settings-ui.js';
import { RULE_LABEL, SUBJECT_LABEL, ruleHint } from './lib/harness-rule-text.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rule = { asset_kind: string; asset_id: string; subject_kind: string; subject_id: string; rule: string; note?: string | null };
const WIDE = new Set(['all', 'people', 'agents']);

/** 배정 칸. isNew(아직 저장하지 않은 자산)면 안내만 보인다. 없는 것에는 배정하지 않는다. */
export function harnessRulesField(kind: string, id: string, isNew = false): HTMLElement {
  const root = el('div', { class: 'st-x-c-as' }) as HTMLElement;
  if (isNew) { root.append(none('추가한 뒤에 팀과 에이전트에 배정할 수 있습니다')); return root; }
  const names = new Map<string, string>(), list = el('div', { class: 'st-x-c-as' }) as HTMLElement, hint = el('span') as HTMLElement;
  const whoIs = (r: Rule): string => (WIDE.has(r.subject_kind) ? SUBJECT_LABEL[r.subject_kind] : names.get(`${r.subject_kind}:${r.subject_id}`) ?? r.subject_id);
  let subject = '', rule = kind === 'tool' ? 'forbid' : 'on';
  const save = async (r: Pick<Rule, 'subject_kind' | 'subject_id'>, to: string | null): Promise<void> => {
    const out: any = await api('/api/ui/org/harness-rules', { method: 'POST', body: JSON.stringify({ asset_kind: kind, asset_id: id, subject_kind: r.subject_kind, subject_id: r.subject_id, rule: to }) });
    draw(out?.rules ?? []);
  };
  const draw = (rules: Rule[]): void => paint(list, rules.length ? rules.map((r) => row(whoIs(r), { sub: [WIDE.has(r.subject_kind) ? '' : SUBJECT_LABEL[r.subject_kind] ?? '', r.note || ''].filter(Boolean).join(', '), help: ruleHint(kind, r.rule, `${r.subject_kind}:`) || null },
    value(RULE_LABEL[r.rule] ?? r.rule, r.rule === 'forbid' ? 'bad' : ''),
    button('지우기', async () => { await save(r, null); toast('배정을 지웠습니다.'); }, '', { label: `${whoIs(r)} 배정 지우기` }))) : none('따로 배정하지 않음'));

  //  도구를 켜는 배정은 에이전트에게만 한다. 사람에게는 막는 것만 된다(서버도 같은 규칙). 거절당할 것을 고르게 두지 않는다.
  const how: Opt[] = kind === 'tool' ? [['forbid', RULE_LABEL.forbid], ['on', '켬 (에이전트만)']] : ['on', 'off', 'require', 'forbid'].map((r) => [r, RULE_LABEL[r]] as const);
  const tell = (): void => {
    const on = kind === 'tool' ? Array.from(ways.options).find((x) => x.value === 'on') : null;
    if (on) { on.disabled = !!subject && !/^agents?:/.test(subject); if (on.disabled && rule === 'on') { rule = 'forbid'; ways.value = rule; } }
    hint.textContent = ruleHint(kind, rule, subject);
  };
  const who = select([['', '대상 고르기']], '', (v) => { subject = v; tell(); }, { label: '배정할 대상', width: 170 });
  const ways = select(how, rule, (v) => { rule = v; tell(); }, { label: '배정 방식' });
  const add = async (): Promise<void> => {
    const [sk, ...rest] = subject.split(':');
    if (!sk) { toast('배정할 대상을 골라 주세요.', true); who.focus(); return; }
    await save({ subject_kind: sk, subject_id: rest.join(':') }, rule);
    toast('배정했습니다. 다음 세션부터 적용됩니다.');
  };
  tell();

  const load = async (): Promise<void> => {
    paint(list, loading());
    const [rules, people, teams, agents] = await Promise.all([api(`/api/ui/org/harness-rules?asset_kind=${encodeURIComponent(kind)}&asset_id=${encodeURIComponent(id)}`),
      api('/api/ui/dash/members').catch(() => ({ members: [] })), api('/api/ui/teams').catch(() => ({ teams: [] })), api('/api/ui/record/agents').catch(() => ({ agents: [] }))]) as any[];
    const groups: Array<[string, Array<[string, string]>]> = [
      ['전체', (['all', 'people', 'agents'] as const).filter((k) => k !== 'agents' || (agents?.agents ?? []).length).map((k) => [`${k}:`, SUBJECT_LABEL[k]])],
      ['에이전트', (agents?.agents ?? []).map((a: any) => [`agent:${a.key}`, String(a.name || a.key)])],
      ['팀', (teams?.teams ?? []).map((t: any) => [`team:${t.id}`, String(t.name || t.key)])],
      ['구성원', (people?.members ?? []).filter((m: any) => m?.id).map((m: any) => [`member:${m.id}`, String(m.display_name || m.id)])],
    ];
    who.querySelectorAll('optgroup').forEach((g) => g.remove());
    for (const [label, rows] of groups) {
      if (!rows.length) continue;
      for (const [v, t] of rows) names.set(v, t);
      who.append(el('optgroup', { label }, ...rows.map(([v, t]) => el('option', { value: v, text: t }))));
    }
    draw(rules?.rules ?? []);
  };
  const start = (): void => { load().catch((e: unknown) => paint(list, failed(e, '배정을 불러오지 못했습니다.', start))); };
  start();
  root.append(list, row('배정 추가', { help: hint }, who, ways, button('배정', add)));
  return root;
}
