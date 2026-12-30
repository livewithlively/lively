// AI가 쓴 지식 확인 — 확인 정책(org_ingest_policy). 스위치 하나로 95%, 나머지는 「세부 규칙」(#783). 증류기 목록 아래에 선다.
//  확인하는 자리(검토 큐)는 코어의 화면이다(web/review.ts).
import { busy, confirmDialog, el, errorNote, overlayBox, skeleton, sv, toast } from '@lively/ui';
import { api } from '@lively/shell';

/** 스위치가 관리하는 규칙의 표식 — 사람이 손으로 만든 세부 규칙과 가른다(서버 org_ingest_policy.preset). */
const GATE_PRESET = 'agent-knowledge';

// 신규 저장 시 동작 — 「제목. 뜻」. 고르기 카드·규칙 줄·규칙 폼이 같은 표를 쓴다(#3830: 사람 말로).
const CREATE_ACTS: [string, string][] = [
  ['confirm', '확인한 뒤에 쓰기. 확인하기 전에는 검색, AI 세션, 목록에 나오지 않습니다'],
  ['auto', '바로 쓰기. 확인 없이 곧바로 지식이 됩니다'],
  ['drop', '막기. AI가 새 지식을 만들 수 없습니다'],
];
// 기존 지식 수정 시 동작.
const UPDATE_ACTS: [string, string][] = [
  ['review', '고친 대로 쓰고 나중에 확인. 바로 반영하고, 바뀐 내용을 확인 목록에 남깁니다'],
  ['stage', '확인한 뒤에 바꾸기. 확인하기 전까지는 예전 내용을 씁니다'],
  ['auto', '바로 바꾸기. 확인 없이 덮어씁니다'],
  ['drop', '막기. AI가 기존 지식을 고칠 수 없습니다'],
];
/** 「제목. 뜻」 한 줄을 둘로 — 제목에는 마침표를 쓰지 않는다. */
function actParts(list: [string, string][], v: string): [string, string] {
  const hit = list.find((x) => x[0] === v);
  const t = hit ? hit[1] : String(v || '');
  const i = t.indexOf('. ');
  return i > 0 ? [t.slice(0, i), t.slice(i + 2)] : [t, ''];
}
const HARNESSES = ['claude-code', 'codex', 'openclaw', 'cursor', 'cline', 'windsurf'];
const PAGE_TYPES = ['decision', 'concept', 'how-to', 'reference', 'research', 'entity'];
const TYPE_LABEL: Record<string, string> = {
  decision: '결정', concept: '개념', 'how-to': '런북', reference: '참조', research: '리서치', entity: '엔티티',
};

export async function ingestPolicyPanel(detail: HTMLElement): Promise<void> {
  //  #3830(2026-09-10 원준 "일반 사용자 대상 — 쉬운 말 · 어려운 건 고급 설정") — 증류기 탭 아래의 이 판을 수집기·증류기와 같은 문법으로.
  //   · 말: 「에이전트」→「AI」 · 「게이트」 없앰 · 「검토 후 반영」→「확인한 뒤에 쓰기」.
  //   · 선택은 드롭다운이 아니라 **뜻이 붙은 고르기 카드** — 무엇이 일어나는지를 고르기 전에 읽는다.
  //   · 세부 규칙은 맨 아래 접힌 「고급 설정」.
  //   · 비-관리자에게는 누를 수 없는 스위치·카드를 그리지 않는다(#1419 — 누를 수 없는 버튼은 미끼다). 지금 걸린 것만 문장으로.
  const reload = () => ingestPolicyPanel(detail);
  busy(detail, el('div', { class: 'card' }, skeleton('AI가 쓴 지식 확인 설정을 불러오는 중')));
  let policies: any[];
  let canEdit = false;
  try {
    const r = await api('/api/ui/org/ingest-policy');
    policies = (r && r.policies) || [];
    // 편집 가능 여부는 서버 판정을 그대로 받는다 — 프론트가 scope 를 재해석하면 '눌러도 403' 이 난다(#1419).
    canEdit = !!(r && r.canEdit);
  }
  catch (e) { detail.replaceChildren(el('div', { class: 'card' }, errorNote(e, 'AI가 쓴 지식 확인 설정을 불러오지 못했습니다'))); return; }
  const [obs, cats] = await Promise.all([
    api('/api/ui/org/ingest-observability?days=30').catch(() => null),
    api('/api/ui/categories?light=1').catch(() => null),
  ]);
  const catName = new Map<string, string>(((cats && cats.categories) || []).map((c: any) => [String(c.key), String(c.name || c.key)] as [string, string]));

  const preset = policies.find((p) => p.preset === GATE_PRESET) || null;
  const rules = policies.filter((p) => p.preset !== GATE_PRESET);   // 프리셋은 위 스위치가 관리 — 목록에서 제외(두 곳 편집 방지)

  const head = el('div', { class: 'cxc-head' },
    el('div', { class: 'cxc-head-main' },
      el('h3', { class: 'cxc-title' }, el('span', { text: 'AI가 쓴 지식 확인' })),
      el('p', { class: 'cxc-lead', text: 'AI가 새로 쓰거나 고친 지식을 사람이 확인한 뒤에 쓰이게 할지 정합니다. 사람이 웹에서 직접 쓴 지식에는 걸리지 않습니다.' })),
    el('div', { class: 'cxc-head-acts' },
      el('span', { class: 'cxc-ro', title: '워크스페이스 전체의 지식에 걸리는 설정입니다', text: canEdit ? '팀 설정' : '읽기 전용' })));
  //  꺼져 있으면 스위치 한 줄만 선다(#4135 · 9/22 회의 ④ «우리 같은 팀은 꺼야 돼»). 종전엔 꺼져 있어도 제목 · 대기 배너 ·
  //   누를 수 없는 고르기 카드 여섯이 화면 한 장을 차지했다. 켜면 종전 판(방식 고르기)이 펼쳐진다.
  //   세부 규칙은 이 스위치와 따로 걸리는 것이라, 있을 때는 접힌 「고급 설정」을 그대로 둔다.
  if (!(preset && preset.enabled)) {
    detail.replaceChildren(el('div', { class: 'cxc rvp is-one' }, gateOne(preset, reload, canEdit), rules.length ? rulesSection(rules, reload, canEdit, catName) : null));
    return;
  }
  detail.replaceChildren(el('div', { class: 'cxc rvp' }, head, gateCard(preset, obs, reload, canEdit), rulesSection(rules, reload, canEdit, catName)));
}

// 꺼져 있을 때의 한 줄 — 무엇이 일어나고 있는지 한 문장 + 스위치.
function gateOne(preset: any, reload: () => void, canEdit: boolean) {
  const createAct = (preset && preset.action) || 'confirm';
  const updateAct = (preset && preset.action_update) || 'review';
  const row = el('div', { class: 'rvp-one' },
    el('span', { class: 'svc-tile cxc-tile cxc-tile-machine', 'aria-hidden': 'true' }, shieldIcon()),
    el('div', { class: 'rvp-one-x' },
      el('div', { class: 'rvp-one-t' }, el('b', { text: 'AI가 쓴 지식을 사람이 확인한 뒤에 쓰기' }),
        el('span', { class: 'cxc-state' }, el('span', { class: 'cxc-state-dot', 'aria-hidden': 'true' }), el('span', { text: '꺼짐' }))),
      el('p', { class: 'rvp-one-d', text: canEdit
        ? '지금은 AI가 쓴 지식이 확인 없이 곧바로 검색과 AI 세션에 쓰입니다. 켜면 확인 방식(새 지식 / 고칠 때)을 고릅니다.'
        : '지금은 AI가 쓴 지식이 확인 없이 곧바로 검색과 AI 세션에 쓰입니다.' })));
  if (canEdit) {
    const sw = el('input', { type: 'checkbox', class: 'cxc-sw', role: 'switch', 'aria-label': '사람이 확인한 뒤에 쓰기' }) as HTMLInputElement;
    sw.addEventListener('change', () => {
      sw.disabled = true;
      void gateSave({ enabled: true, action: createAct, action_update: updateAct }, reload, '켰습니다. AI가 쓴 지식은 확인한 뒤에 쓰입니다',
        () => { sw.checked = false; sw.disabled = false; });
    });
    row.append(el('span', { class: 'rvp-one-sp' }), sw);
  }
  return row;
}

// 「사람이 확인한 뒤에 쓰기」 카드 — 스위치 + (켜져 있으면) 새 지식/고칠 때 고르기 카드.
function gateCard(preset: any, obs: any, reload: () => void, canEdit: boolean) {
  const on = !!(preset && preset.enabled);
  const createAct = (preset && preset.action) || 'confirm';
  const updateAct = (preset && preset.action_update) || 'review';
  const card = el('section', { class: 'rvp-card' });

  // 지금 무슨 일이 일어나는지 한 문장 — 설정값을 사람 말로 되풀이한다(스위치만 보고 결과를 상상하지 않도록).
  //  켜져 있어도 둘 다 「바로」면 실제로 확인하는 지식은 없다 — 스위치의 "켜짐"과 결과가 어긋나 보이지 않게 그 사실을 말한다.
  const noneChecked = on && createAct === 'auto' && (updateAct === 'auto' || updateAct === 'drop') || (on && createAct === 'drop' && updateAct === 'auto');
  const stateText = !on
    ? 'AI가 쓴 지식이 사람 확인 없이 곧바로 검색과 AI 세션에 쓰입니다.'
    : noneChecked
      ? `켜져 있지만 새 지식은 「${actParts(CREATE_ACTS, createAct)[0]}」, 고친 지식은 「${actParts(UPDATE_ACTS, updateAct)[0]}」로 골라 두어, 지금은 사람이 확인하는 지식이 없습니다.`
      : `AI가 새로 쓴 지식은 「${actParts(CREATE_ACTS, createAct)[0]}」, 고친 지식은 「${actParts(UPDATE_ACTS, updateAct)[0]}」로 다룹니다.`;
  const headRow = el('div', { class: 'rvp-head' },
    el('span', { class: 'svc-tile cxc-tile cxc-tile-machine', 'aria-hidden': 'true' }, shieldIcon()),
    el('div', { class: 'cxc-main' },
      el('div', { class: 'cxc-t' },
        el('b', { class: 'rvp-t', text: '사람이 확인한 뒤에 쓰기' }),
        el('span', { class: 'cxc-state' + (on ? ' is-on' : '') },
          el('span', { class: 'cxc-state-dot', 'aria-hidden': 'true' }), el('span', { text: on ? '켜짐' : '꺼짐' }))),
      el('p', { class: 'rvp-line', text: stateText })));
  if (canEdit) {
    const sw = el('input', { type: 'checkbox', class: 'cxc-sw', role: 'switch', 'aria-label': '사람이 확인한 뒤에 쓰기' }) as HTMLInputElement;
    sw.checked = on;
    sw.addEventListener('change', () => {
      const next = sw.checked;
      sw.disabled = true;
      void gateSave({ enabled: next, action: createAct, action_update: updateAct }, reload,
        next ? '켰습니다. AI가 쓴 지식은 확인한 뒤에 쓰입니다' : '껐습니다. AI가 쓴 지식이 곧바로 쓰입니다',
        () => { sw.checked = !next; sw.disabled = false; });
    });
    headRow.append(el('div', { class: 'cxc-acts' }, sw));
  }
  card.append(headRow);

  const waiting = obs ? (Number(obs.pending_now || 0) + Number(obs.rev_pending || 0)) : 0;
  if (waiting > 0) {
    card.append(el('div', { class: 'rvp-wait' },
      el('span', {}, el('b', { class: 'num', text: `${waiting.toLocaleString()}건` }), '이 사람의 확인을 기다리고 있습니다'),
      el('a', { class: 'btn btn-ghost btn-sm', href: '#/knowledge/review', text: '확인하러 가기' })));
  }
  if (obs && Number(obs.agent_auto || 0) > 0 && !on) {
    card.append(el('p', { class: 'rvp-note', text: `최근 30일 동안 AI가 확인 없이 곧바로 쓴 새 지식이 ${Number(obs.agent_auto).toLocaleString()}건입니다.` }));
  }
  if (!canEdit) return card;   // 읽는 사람에게는 위 문장이 전부다 — 누를 수 없는 고르기 카드는 그리지 않는다.

  const group = (title: string, name: string, list: [string, string][], cur: string, rec: string, pick: (v: string) => void) => {
    const opts = el('div', { class: 'rvp-opts', role: 'radiogroup', 'aria-label': title });
    for (const [v] of list) {
      const [t, dsc] = actParts(list, v);
      const r = el('input', { type: 'radio', name, value: v, ...(v === cur ? { checked: true } : {}), ...(on ? {} : { disabled: true }) }) as HTMLInputElement;
      r.addEventListener('change', () => { if (r.checked) pick(v); });
      opts.append(el('label', { class: 'rvp-opt' }, r,
        el('span', { class: 'rvp-opt-x' },
          el('b', {}, t, v === rec ? el('span', { class: 'rvp-rec', text: '추천' }) : null),
          dsc ? el('span', { text: dsc }) : null)));
    }
    return el('div', { class: 'rvp-group' + (on ? '' : ' is-off') }, el('p', { class: 'rvp-gt', text: title }), opts);
  };
  if (!on) card.append(el('p', { class: 'rvp-caption', text: '스위치를 켜면 아래 방식이 적용됩니다.' }));
  card.append(el('div', { class: 'rvp-groups' },
    group('AI가 새 지식을 쓸 때', 'rvp-create', CREATE_ACTS, createAct, 'confirm',
      (v) => { void gateSave({ enabled: true, action: v, action_update: updateAct }, reload, '바꿨습니다'); }),
    group('AI가 기존 지식을 고칠 때', 'rvp-update', UPDATE_ACTS, updateAct, 'review',
      (v) => { void gateSave({ enabled: true, action: createAct, action_update: v }, reload, '바꿨습니다'); })));
  return card;
}

// 프리셋 규칙 upsert — 축은 고정(AI 저작), 방식·켜짐만 사람이 고른다.
async function gateSave(patch: any, reload: () => void, msg: string, onFail?: () => void): Promise<void> {
  try {
    await api('/api/ui/org/ingest-policy', {
      method: 'POST',
      body: JSON.stringify({
        preset: GATE_PRESET,
        match_actor_kind: 'ai',        // 서버가 채널로 판정(MCP=에이전트) — 자기보고 아님
        match_provenance: 'authored',  // 커넥터 미러(observed)는 별도 규칙으로
        enabled: patch.enabled,
        action: patch.action,
        action_update: patch.action_update,
        priority: 0,
        note: '관리 화면의 스위치: 에이전트가 기록한 지식',
      }),
    });
    toast(msg);
    reload();
  } catch (e: any) { toast('저장하지 못했습니다. ' + e.message, true); onFail?.(); }
}

// 세부 규칙 — 전 축(카테고리·출처·작성자·AI 도구·종류…) CRUD. 맨 아래 접힌 「고급 설정」.
function rulesSection(rules: any[], reload: () => void, canEdit: boolean, catName: Map<string, string>) {
  const det = el('details', { class: 'dsl-adv rvp-adv' },
    el('summary', {},
      el('span', { class: 'dsl-adv-t', text: '고급 설정' }),
      el('span', { class: 'dsl-adv-d', text: rules.length
        ? `세부 규칙 ${rules.length}개. 카테고리, AI 도구, 출처마다 다르게 확인합니다`
        : '카테고리·AI 도구·출처마다 다르게 확인하고 싶을 때만 씁니다' })));
  const body = el('div', { class: 'dsl-adv-body' },
    el('p', { class: 'dst-intro', text: '위 설정은 AI가 쓴 지식 전부에 적용됩니다. 카테고리, AI 도구, 출처, 지식 종류마다 다르게 하고 싶을 때만 규칙을 추가하세요. 여러 규칙에 해당하면 가장 엄격한 규칙을 적용합니다(막기, 확인한 뒤에, 바로 순서). 「예외」로 만든 규칙은 다른 규칙과 겹쳐도 그 규칙대로 정합니다. 「전부 확인하되 이 카테고리만 바로 쓰기」처럼 확인을 줄이려면 예외로 만드세요.' }));
  if (canEdit) body.append(el('div', {}, el('button', { class: 'btn btn-ghost btn-sm', type: 'button', glyph: '+ 규칙 더하기', onclick: () => openIngestPolicyForm(null, reload) })));
  const list = el('div', { class: 'cxc-list' });
  if (!rules.length) list.append(el('div', { class: 'cxc-empty' }, el('p', { class: 'cxc-empty-d', text: '세부 규칙이 없습니다. 대부분 위 스위치 하나로 충분합니다.' })));
  for (const p of rules) list.append(ruleRow(p, reload, canEdit, catName));
  body.append(list);
  det.append(body);
  return det;
}

function ruleRow(p: any, reload: () => void, canEdit: boolean, catName: Map<string, string>) {
  const axes = [
    p.match_actor_kind && (p.match_actor_kind === 'ai' ? 'AI가 쓴 것' : '사람이 쓴 것'),
    p.match_agent && ('AI 도구 ' + p.match_agent),
    p.match_category && ('카테고리 「' + (catName.get(String(p.match_category)) || p.match_category) + '」'),
    p.match_type && ('종류 ' + (TYPE_LABEL[p.match_type] || p.match_type)),
    p.match_provenance && (p.match_provenance === 'observed' ? '외부 앱에서 가져온 자료' : '직접 쓴 것'),
    p.match_system && ('출처 ' + p.match_system),
    p.match_channel && ('채널 ' + p.match_channel),
    p.match_sensitive && ('민감도 ' + p.match_sensitive),
  ].filter(Boolean).join(' · ') || '모든 지식';
  const row = el('div', { class: 'cxc-row' + (p.enabled ? '' : ' is-off') },
    el('div', { class: 'cxc-main' },
      el('div', { class: 'cxc-t' },
        el('span', { class: 'cxc-name', text: axes }),
        p.is_exception ? el('span', { class: 'cxc-tag', text: '예외' }) : null,
        el('span', { class: 'cxc-state' + (p.enabled ? ' is-on' : '') },
          el('span', { class: 'cxc-state-dot', 'aria-hidden': 'true' }), el('span', { text: p.enabled ? '켜짐' : '꺼짐' }))),
      el('div', { class: 'cxc-m' },
        el('span', { text: '새 지식: ' + actParts(CREATE_ACTS, p.action)[0] }),
        el('span', { class: 'cxc-sep', 'aria-hidden': 'true', text: '·' }),
        el('span', { text: '고칠 때: ' + actParts(UPDATE_ACTS, p.action_update || 'auto')[0] }))));
  if (!canEdit) return row;
  const sw = el('input', { type: 'checkbox', class: 'cxc-sw', role: 'switch', 'aria-label': '이 규칙 켜기' }) as HTMLInputElement;
  sw.checked = !!p.enabled;
  sw.addEventListener('change', () => { sw.disabled = true; void ruleToggle(p, reload); });
  row.append(el('div', { class: 'cxc-acts' }, sw,
    el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '고치기', onclick: () => openIngestPolicyForm(p, reload) }),
    el('button', { class: 'btn-text btn-text-danger', type: 'button', text: '삭제', onclick: () => ruleDelete(p.id, reload) })));
  return row;
}

function shieldIcon(): SVGElement {
  const n = sv('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  n.append(sv('path', { d: 'M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6z' }), sv('path', { d: 'M9 12l2 2 4-4' }));
  return n;
}

async function ruleToggle(pol: any, reload: () => void): Promise<void> {
  try {
    await api('/api/ui/org/ingest-policy', { method: 'POST', body: JSON.stringify({ ...pol, enabled: !pol.enabled }) });
    reload();
  } catch (e: any) { toast('켜고 끄지 못했습니다. ' + e.message, true); reload(); }
}
async function ruleDelete(id: number, reload: () => void): Promise<void> {
  //  네이티브 confirm() 금지(DS §6.5 — 포커스가 확인에 놓여 파괴 동작이 오발된다). 잃는 것만 말한다.
  const ok = await confirmDialog({
    title: '이 규칙을 삭제할까요?',
    message: '이 규칙에 걸리던 지식은 위 기본 설정을 따르게 됩니다. 이미 확인했거나 쓰인 지식은 그대로 남습니다.',
    confirmText: '삭제', danger: true,
  });
  if (!ok) return;
  try { await api('/api/ui/org/ingest-policy/remove', { method: 'POST', body: JSON.stringify({ id }) }); toast('삭제했습니다'); reload(); }
  catch (e: any) { toast('삭제하지 못했습니다. ' + e.message, true); }
}

// 규칙 폼 — 8축 + 신규/수정 액션 + 예외.
async function openIngestPolicyForm(pol: any, reload: () => void): Promise<void> {
  const isNew = !pol;
  const block = (title: string, hint: string | null, ctrl: any) => el('section', { class: 'ps-block' },
    el('h3', { class: 'ps-block-title', text: title }),
    hint ? el('p', { class: 'ps-block-hint', text: hint }) : null, ctrl);
  const sel = (opts: [string, string][], cur: string | null) => {
    const s = el('select', { class: 'rvp-sel' }) as HTMLSelectElement;
    for (const [v, t] of opts) s.append(el('option', { value: v, text: t }));
    if (cur) { if (!opts.some((o) => o[0] === cur)) s.append(el('option', { value: cur, text: cur + ' (미등록)' })); s.value = cur; }
    return s;
  };

  let cats: any[] = [];
  try {
    cats = await api('/api/ui/categories?light=1').then((d: any) => (d && d.categories) || []);
  } catch { cats = []; }

  const actSel = sel(CREATE_ACTS, (pol && pol.action) || 'confirm');
  const updSel = sel(UPDATE_ACTS, (pol && pol.action_update) || 'auto');
  const whoSel = sel([['', '누가 쓰든'], ['ai', 'AI가 쓴 것'], ['human', '사람이 웹에서 쓴 것']], (pol && pol.match_actor_kind) || '');
  const agentSel = sel([['', '모든 AI 도구'], ...HARNESSES.map((h) => [h, h] as [string, string])], (pol && pol.match_agent) || '');
  const catSel = sel([['', '모든 카테고리'], ...cats.map((c: any) => [c.key, String(c.name || c.key)] as [string, string])], (pol && pol.match_category) || '');
  const typeSel = sel([['', '모든 종류'], ...PAGE_TYPES.map((t) => [t, TYPE_LABEL[t] || t] as [string, string])], (pol && pol.match_type) || '');
  const provSel = sel([['', '모두'], ['authored', '직접 쓴 것 (AI·사람)'], ['observed', '외부 앱에서 가져온 자료']], (pol && pol.match_provenance) || '');
  const sysSel = sel([['', '모든 앱'], ...['slack', 'notion', 'clickup', 'gmail', 'outlook', 'gdrive', 'onedrive', 'dropbox', 'gcalendar', 'discord'].map((s) => [s, s] as [string, string])], (pol && pol.match_system) || '');
  const chanInp = el('input', { type: 'text', class: 'rvp-sel', value: (pol && pol.match_channel) || '', placeholder: '특정 슬랙 채널이나 노션 폴더의 ID. 비우면 그 앱 전체' }) as HTMLInputElement;
  const sensSel = sel([['', '가리지 않음'], ['cooking', '아직 무르익는 중'], ['planning', '기획 단계'], ['unfinished', '끝나지 않은 이야기']], (pol && pol.match_sensitive) || '');
  const prioInp = el('input', { type: 'number', class: 'rvp-sel', value: String((pol && pol.priority) || 0) }) as HTMLInputElement;
  const excChk = el('input', { type: 'checkbox', ...((pol && pol.is_exception) ? { checked: true } : {}) }) as HTMLInputElement;
  const enChk = el('input', { type: 'checkbox', ...((pol ? pol.enabled : true) ? { checked: true } : {}) }) as HTMLInputElement;

  const saveBtn = el('button', { class: 'btn btn-primary btn-sm', text: isNew ? '규칙 더하기' : '저장' }) as HTMLButtonElement;
  const form = el('div', { class: 'proj-settings' },
    block('AI가 새 지식을 쓸 때', '이 규칙에 걸리는 새 지식을 어떻게 다룰지 고릅니다.', actSel),
    block('AI가 기존 지식을 고칠 때', '이미 있는 지식을 고칠 때입니다. AI가 쓰는 것의 상당수가 「고치기」입니다.', updSel),
    block('누가 썼나', '접속한 방법으로 서버가 구분합니다. AI 도구로 연결해 쓴 것은 AI, 웹에서 쓴 것은 사람입니다.', whoSel),
    block('어느 AI 도구 (선택)', '특정 AI 도구(claude-code·codex 등)로 쓴 것만. 비우면 모든 도구.', agentSel),
    block('어느 카테고리 (선택)', '이 카테고리의 지식에만 적용합니다. 비우면 모든 카테고리.', catSel),
    block('지식 종류 (선택)', '예: 방법·절차 문서만 사람이 확인. 비우면 모든 종류.', typeSel),
    block('어디서 온 지식 (선택)', '직접 쓴 것과 외부 앱에서 가져온 자료를 가를 때 씁니다.', provSel),
    block('어느 외부 앱 (선택)', '외부 앱에서 가져온 자료의 출처. 비우면 모든 앱.', sysSel),
    block('채널·폴더 (선택)', '특정 슬랙 채널·노션 폴더 등의 id.', chanInp),
    block('민감도 (선택)', 'AI가 내용을 읽고 붙인 표시입니다.', sensSel),
    block('예외 규칙', '켜면 다른 규칙과 겹쳐도 이 규칙대로 정합니다. 「전부 확인하되 여기만 바로 쓰기」 같은 때에 씁니다.',
      el('label', { class: 'inline' }, excChk, el('span', { text: ' 이 규칙을 예외로' }))),
    block('우선순위', '예외 규칙이 여럿 걸릴 때 숫자가 큰 쪽이 이깁니다.', prioInp),
    block('켜기', '', el('label', { class: 'inline' }, enChk, el('span', { text: ' 이 규칙 켜기' }))),
    el('div', { class: 'ps-rules-actions' }, saveBtn));
  const back = overlayBox(isNew ? '확인 규칙 더하기' : '확인 규칙 고치기', form);
  const boxw = back.querySelector('.ov-box'); if (boxw) boxw.classList.add('ov-box-wide');
  saveBtn.onclick = async () => {
    const body: any = {
      action: actSel.value, action_update: updSel.value,
      match_actor_kind: whoSel.value || null, match_agent: agentSel.value || null,
      match_category: catSel.value || null, match_type: typeSel.value || null,
      match_provenance: provSel.value || null, match_system: sysSel.value || null,
      match_channel: chanInp.value.trim() || null, match_sensitive: sensSel.value || null,
      is_exception: excChk.checked, priority: Number(prioInp.value) || 0, enabled: enChk.checked,
    };
    if (pol) body.id = pol.id;
    saveBtn.disabled = true;
    try { await api('/api/ui/org/ingest-policy', { method: 'POST', body: JSON.stringify(body) }); toast(isNew ? '규칙을 추가했습니다' : '저장했습니다'); back.remove(); reload(); }
    catch (e: any) { toast('저장하지 못했습니다. ' + e.message, true); saveBtn.disabled = false; }
  };
}
