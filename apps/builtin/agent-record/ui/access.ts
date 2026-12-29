// access.ts — 「에이전트」 앱의 권한 · 실행 계정 · 받는 자산 칸(#6666). 글과 셈은 access-model.ts 에 있다.
//   · 권한 요청 카드     판정함에 선다. 에이전트가 모자란 권한을 청하면 정할 수 있는 사람에게만 보인다 — 서버가 누른 순간의 자격을 다시 본다.
//   · 열려 있는 허용     빌려준 본인 · 허용한 사람 · 책임자 · 관리자가 보고 거둔다. 거두면 다음 도구 호출부터 막힌다.
//   · 실행 계정        에이전트를 돌리는 모델 계정을 쓰는 차례(#6745). 계정 주인은 비용을 낼 뿐이고 책임자 · 권한과는 상관없다. 할당은 계정 주인만, API 키는 관리자만 켠다.
//   · 내 권한으로 읽기   본인이 켜고 끈다. 1:1 대화에서만 쓰인다.
//   · 받는 것          시작 문구 · 스킬 · 훅 … 의 배정(org_harness_rule). 자산은 한 벌이고 배정만 바꾼다.
import { ACCOUNTS, type AccountsView, api, assignNote, BRAND, hasScope, type Provider } from '@lively/shell';
import { confirmDialog, el, replaceKids, toast } from '@lively/ui';
import {
  AGENT_RULE_CHOICES, WITH_COMPUTER_NOTE,
  accountSteps, askFrom, askHead, assetGroups, assetWhy, availabilityLine, carried, choiceDone, choiceLabel, choicesOf, deadlineText, forSponsor, grantLine,
} from './access-model.js';
import { cardHead, chip, dot, empty, errText, head, sel, send, tile } from './atoms.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;
const agentPath = (key: string, rest: string): string => `/api/ui/record/agents/${encodeURIComponent(key)}/${rest}`;
const post = (path: string, body: Record<string, unknown>): Promise<J> => api(path, { method: 'POST', body: JSON.stringify(body) });

// ── 권한 요청 ───────────────────────────────────────────────────────────────────────────────────
/** 내가 정할 권한 요청 — 판정함이 변경안과 함께 읽는다. 못 읽으면 빈 목록(다른 카드는 그대로 보인다). */
export const loadAccess = (agent?: string): Promise<{ pending: J[]; grants: J[] }> =>
  api('/api/ui/record/access' + (agent ? `?agent=${encodeURIComponent(agent)}` : '')).then((r: J) => ({ pending: r?.pending ?? [], grants: r?.grants ?? [] })).catch(() => ({ pending: [], grants: [] }));

/** 권한 요청 하나 — 무엇을 · 왜 · 답을 누가 보나. 가장 좁은 답이 앞에 선다. */
export function accessCard(x: J, redraw: () => void): HTMLElement {
  const buttons = choicesOf(x).map((c, i) => {
    const b = el('button', { class: `ag-btn${i === 0 && c !== 'deny' ? ' primary' : ''}`, type: 'button' }, choiceLabel(x, c)) as HTMLButtonElement;
    b.addEventListener('click', async () => {
      if (b.disabled) return;
      for (const other of buttons) other.disabled = true;
      try {
        await post('/api/ui/record/access/decide', { approval_id: x.approvalId, choice: c });
        toast(choiceDone(x, c));
        redraw();
      } catch (e) {
        //  그사이 다른 화면이나 메신저에서 정했거나 기한이 지났으면 다시 읽어 맞춘다.
        toast('처리하지 못했어요. ' + errText(e), true);
        if (['already', 'expired'].includes((e as { body?: { code?: string } })?.body?.code ?? '')) redraw();
        else for (const other of buttons) other.disabled = false;
      }
    });
    return b;
  });
  return el('article', { class: 'ag-judge ag-access' },
    cardHead(askHead(x), askFrom(x), x.askedAt),
    el('h3', {}, x.title),
    x.detail ? el('p', {}, x.detail) : x.reason ? el('p', {}, `이유: ${x.reason}`) : null,
    el('p', { class: 'ag-mute' }, [x.audienceText, deadlineText(x.expiresAt, Date.now())].filter(Boolean).join('. ')),
    forSponsor(x) ? el('p', { class: 'ag-mute' }, '허용하면 에이전트의 이름으로 바로 해요.') : null,
    x.choices?.includes('always') ? el('p', { class: 'ag-mute' }, '계속 허용을 고르면 이 에이전트의 손발 설정에 더해져요.') : null,
    el('div', { class: 'ag-judge-f' }, buttons));
}

/** 허용 목록 — 하나씩 거둔다. */
export function grantList(grants: J[], redraw: () => void, showAgent: boolean): HTMLElement {
  return el('div', { class: 'ag-list' }, grants.map((g) => {
    const b = el('button', { class: 'ag-btn', type: 'button' }, '거두기') as HTMLButtonElement;
    b.addEventListener('click', () => void send(b, '/api/ui/record/access/revoke', { grant_id: g.id }, '허용을 취소했어요. 다음 도구 호출부터 쓸 수 없어요', redraw));
    return el('div', { class: 'ag-li ag-grant' }, dot('live'),
      el('span', {}, el('strong', {}, g.title), el('small', {}, [showAgent ? g.agent?.name : null, grantLine(g, Date.now())].filter(Boolean).join(' · ')), el('small', {}, g.audienceText)), b);
  }));
}
export function grantsTile(o: J): HTMLElement {
  const slot = el('div', {}, el('p', { class: 'ag-mute' }, '읽는 중이에요.')) as HTMLElement;
  //  이 칸만 다시 그린다 — 화면을 통째로 그리면 같은 탭에서 고치던 설정이 저장 전에 사라진다(아래 실행 계정도 같다).
  const draw = async (): Promise<void> => {
    const { grants } = await loadAccess(String(o.agent.key));
    replaceKids(slot, grants.length ? grantList(grants, () => void draw(), false) : empty('지금 열려 있는 허용이 없어요. 권한이 모자라면 에이전트가 정할 수 있는 사람에게 물어요.'));
  };
  void draw();
  return tile('', head('잠시 열어 준 권한', 'lock', ''),
    el('p', { class: 'ag-mute' }, '이번 일이나 한 대화에만 허용한 것이에요. 기한이 지나면 자동으로 끝나고, 취소하면 다음 도구 호출부터 쓸 수 없어요.'), slot);
}

// ── 실행 계정 ───────────────────────────────────────────────────────────────────────────────────
export function accountTile(o: J): HTMLElement {
  const key = String(o.agent.key), name = String(o.agent.name);
  const slot = el('div', { class: 'ag-acct' }, el('p', { class: 'ag-mute' }, '읽는 중이에요.')) as HTMLElement;
  const button = (text: string, run: (b: HTMLButtonElement) => void, cls = ''): HTMLButtonElement => { const b = el('button', { class: `ag-btn ${cls}`, type: 'button' }, text) as HTMLButtonElement; b.addEventListener('click', () => run(b)); return b; };
  const draw = async (): Promise<void> => {
    let d: J;
    try { d = await api(agentPath(key, 'account')); }
    catch (e) { replaceKids(slot, el('p', { class: 'ag-mute' }, errText(e))); return; }
    const av = availabilityLine(d.availability), box = el('div', {}) as HTMLElement;
    const status = av.tone === 'live' ? null : el('div', { class: 'ag-li' }, dot(av.tone), el('span', {}, el('strong', {}, av.head), av.lines.map((l) => el('small', {}, l))));
    if (d.connected === false) { replaceKids(slot, status, el('p', { class: 'ag-mute' }, '지금은 워크스페이스 API 키로만 돌아요.')); return; }
    const drop = (id: string, text: string) => button('해제', async (b) => {
      if (await confirmDialog({ title: `${text} 할당을 해제할까요?`, danger: true, confirmText: '해제', cancelText: '취소', message: `이 계정으로 하던 ${name}의 일이 멈춰요.` })) void send(b, `${ACCOUNTS}/unassign`, { id, agent: key }, '할당을 해제했어요', () => void draw());
    });
    const act = (k: string): HTMLElement | null => {
      if (k === 'assigned') return button('내 계정 할당', (b) => void pick(d, box, b));
      if (k !== 'keys' || !d.is_admin) return k === 'keys' ? el('small', { class: 'ag-mute' }, d.keys ? '켜짐' : '꺼짐') : null;
      const sw = el('input', { type: 'checkbox', class: 'ag-sw', 'aria-label': `${name}에게 API 키를 쓰게 하기` }) as HTMLInputElement;
      sw.checked = d.keys === true;
      sw.addEventListener('change', async () => {
        sw.disabled = true;
        try { await post(agentPath(key, 'account/keys'), { on: sw.checked }); toast(sw.checked ? '켰어요. 구독을 쓸 수 없을 때 API 키로 돌아요' : '껐어요. 구독을 쓸 수 없으면 멈추고 알려요'); }
        catch (e) { toast('설정을 바꾸지 못했어요. ' + errText(e), true); }
        void draw();
      });
      return sw;
    };
    replaceKids(slot, status, el('div', { class: 'ag-list' }, accountSteps(d).map((x, i) => el('div', { class: 'ag-li ag-ord' }, el('em', {}, String(i + 1)),
      el('span', {}, el('strong', {}, x.title), x.lines.map((l) => el('small', { class: l.bad ? 'bad' : '' }, l.text, l.id ? drop(l.id, l.text.split(' · ')[0]!) : null))), act(x.key)))), box);
  };
  /** 내 계정 할당 — 고르고(하나면 고를 것이 없다), 약관을 한 번 말한 뒤에 부른다. 누르는 순간이 동의다. */
  const pick = async (d: J, box: HTMLElement, opener: HTMLButtonElement): Promise<void> => {
    let v: AccountsView;
    opener.disabled = true;
    try { v = await api(ACCOUNTS) as AccountsView; } catch (e) { toast('계정 목록을 불러오지 못했어요. ' + errText(e), true); return; } finally { opener.disabled = false; }
    const p = d.provider as Provider, has = new Set(((d.assigned ?? []) as J[]).filter((x) => x.state?.code !== 'changed').map((x) => x.id)), list = v.mine.filter((x) => x.provider === p && !has.has(x.id) && x.state !== 'none' && x.state !== 'login');
    if (!list.length) { toast(v.mine.some((x) => has.has(x.id)) ? '내 계정은 이미 할당했어요' : `먼저 환경설정의 [AI 계정]에서 ${BRAND[p]}에 로그인해 주세요`, true); return; }
    const which = list.length > 1 ? sel(list.map((x) => ({ value: x.id, label: `내 ${x.name || BRAND[p]}` })), list[0]!.id, '할당할 내 계정') : null;
    const close = (): void => { replaceKids(box); opener.focus(); };
    const go = button('할당', (b) => void send(b, `${ACCOUNTS}/assign`, { id: which?.value ?? list[0]!.id, agent: key }, `내 ${BRAND[p]}를 할당했어요`, () => void draw()), 'primary');
    replaceKids(box, el('div', { class: 'ag-acct-o' }, el('strong', {}, `내 ${BRAND[p]}를 ${name}에 할당할까요?`), which, el('p', { class: 'ag-mute' }, assignNote(p)), el('div', { class: 'ag-judge-f' }, button('취소', close), go)));
    go.focus();
  };
  void draw();
  return tile('', head('실행 계정', 'cn-key', ''), slot);
}

// ── 내 권한으로 읽기 ─────────────────────────────────────────────────────────────────────────────
export function personalUseTile(o: J): HTMLElement {
  const key = String(o.agent.key), name = String(o.agent.name);
  const box = el('input', { type: 'checkbox', class: 'ag-sw', 'aria-label': `${name}에게 내 권한으로 읽게 하기`, disabled: 'true' }) as HTMLInputElement;
  void api(agentPath(key, 'personal-use')).then((r: J) => { box.checked = r?.on === true; box.disabled = false; }).catch(() => { /* 못 읽으면 잠근 채 둔다 */ });
  box.addEventListener('change', async () => {
    const on = box.checked;
    box.disabled = true;
    try { await post(agentPath(key, 'personal-use'), { on }); toast(on ? '켰어요. 1:1 대화에서 내가 볼 수 있는 자료를 읽어요' : '껐어요. 하던 일도 다음 도구 호출부터 쓸 수 없어요'); }
    catch (e) { box.checked = !on; toast('설정을 바꾸지 못했어요. ' + errText(e), true); }
    finally { box.disabled = false; }
  });
  return tile('', head('내 권한으로 읽기', 'eye', ''),
    el('label', { class: 'ag-tool' }, box, el('span', {}, el('strong', {}, '나와의 1:1 대화에서 내가 볼 수 있는 자료를 읽게 해요'),
      el('small', {}, '읽는 것만 맡기는 설정이에요. 내 이름으로 적거나 바꾸는 일은 그때마다 나에게 물어요. 채널에서는 켜 두어도 쓰이지 않아요.'))));
}

// ── 받는 것 ─────────────────────────────────────────────────────────────────────────────────────
export function assetsTile(o: J): HTMLElement {
  const key = String(o.agent.key);
  const slot = el('div', {}, el('p', { class: 'ag-mute' }, '읽는 중이에요.')) as HTMLElement;
  const may = hasScope('runtime') || hasScope('admin');
  const draw = async (): Promise<void> => {
    let d: J;
    try { d = await api(agentPath(key, 'assets')); }
    catch (e) { replaceKids(slot, el('p', { class: 'ag-mute' }, errText(e))); return; }
    const groups = assetGroups(d.assets ?? []);
    const row = (r: J): HTMLElement => {
      const editable = may && (r.kind !== 'opening' || hasScope('admin'));
      const pick = editable ? sel(r.own_rule === 'require' ? [...AGENT_RULE_CHOICES, { value: 'require', label: '필수' }] : AGENT_RULE_CHOICES, r.own_rule ?? '', `${r.label} 배정`) : null;
      pick?.addEventListener('change', async () => {
        pick.disabled = true;
        try { await post('/api/ui/org/harness-rules', { asset_kind: r.kind, asset_id: r.id, subject_kind: 'agent', subject_id: key, rule: pick.value || null }); toast('바꿨어요. 다음 실행부터 적용돼요'); await draw(); }
        catch (e) { pick.value = r.own_rule ?? ''; pick.disabled = false; toast('설정을 바꾸지 못했어요. ' + errText(e), true); }
      });
      return el('div', { class: `ag-li ag-asset${r.on ? '' : ' off'}` }, dot(carried(r) ? 'live' : r.on ? 'watch' : r.rule === 'forbid' ? 'bad' : 'off'),
        el('span', { title: String(r.description ?? '') }, el('strong', {}, r.label), el('small', {}, assetWhy(r))), pick);
    };
    const tools = d.tools ?? { on: [], forbid: [] };
    replaceKids(slot,
      groups.length ? groups.map((g) => el('details', { class: 'ag-asset-g', ...(g.on && g.rows.length <= 6 ? { open: '' } : {}) }, el('summary', {}, g.label, chip(`${g.on}개 받음`), g.idle ? el('small', { class: 'ag-mute' }, `배정했지만 실리지 않는 것 ${g.idle}개`) : null, g.rows.length > g.on + g.idle ? el('small', { class: 'ag-mute' }, `받지 않는 것 ${g.rows.length - g.on - g.idle}개`) : null),
        el('div', { class: 'ag-list' }, g.rows.map(row)))) : empty('배정할 수 있는 것이 없어요.'),
      tools.forbid?.length ? el('p', { class: 'ag-mute' }, `금지한 도구: ${tools.forbid.join(' · ')}`) : null,
      tools.on?.length ? el('p', { class: 'ag-mute' }, `도구 설정과 별개로 배정한 도구: ${tools.on.join(' · ')}`) : null);
  };
  void draw();
  return tile('', head('받는 것', 'layers', ''),
    el('p', { class: 'ag-mute' }, '이 에이전트의 실행에 실리는 시작 문구 · 스킬 · 훅이에요. 같은 것을 여러 에이전트에 배정해도 원본은 하나라서, 원본을 고치면 모두 바뀌어요.'), el('p', { class: 'ag-mute' }, WITH_COMPUTER_NOTE), slot);
}
