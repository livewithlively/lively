// v2/agents-access.ts — 「에이전트」 앱의 권한 · 실행 계정 · 받는 자산 칸(#6666). 글과 셈은 lib/agents-access.ts 에 있다.
//   · 권한 요청 카드     판정함에 선다. 에이전트가 모자란 권한을 청하면 정할 수 있는 사람에게만 보인다 — 서버가 누른 순간의 자격을 다시 본다.
//   · 열려 있는 허용     빌려준 본인 · 허용한 사람 · 책임자 · 관리자가 보고 거둔다. 거두면 다음 도구 호출부터 막힌다.
//   · 실행 계정        에이전트를 돌리는 모델 계정. 계정 주인은 비용을 낼 뿐이고 책임자 · 권한과는 상관없다. 남의 개인 계정은 주인이 직접 허락해야 돈다.
//   · 내 권한으로 읽기   본인이 켜고 끈다. 1:1 대화에서만 쓰인다.
//   · 받는 것          시작 문구 · 스킬 · 훅 … 의 배정(org_harness_rule). 자산은 한 벌이고 배정만 바꾼다.
import { api, el, hasScope, replaceKids, toast } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import {
  ACCESS_KIND_LABEL, AGENT_RULE_CHOICES, WITH_COMPUTER_NOTE, USE_LABEL,
  accountKey, accountLabel, accountOptions, assetGroups, assetWhy, availabilityLine, carried, choiceDone, choiceLabel, choicesOf, consentLine, deadlineText, grantLine, optionNote,
} from '../lib/agents-access.js';
import { cardHead, chip, dot, empty, errText, head, lab, meId, sel, send, tile, who } from './agents-atoms.js';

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
        toast(errText(e), true);
        if (['already', 'expired'].includes((e as { body?: { code?: string } })?.body?.code ?? '')) redraw();
        else for (const other of buttons) other.disabled = false;
      }
    });
    return b;
  });
  return el('article', { class: 'ag-judge ag-access' },
    cardHead(x.confirm ? '본인 확인' : ACCESS_KIND_LABEL[x.kind] ?? '권한 요청', `${x.agent?.name ?? ''} · ${x.requester ?? ''} 님의 부탁`, x.askedAt),
    el('h3', {}, x.title),
    x.detail ? el('p', {}, x.detail) : x.reason ? el('p', {}, `이유 — ${x.reason}`) : null,
    el('p', { class: 'ag-mute' }, [x.audienceText, deadlineText(x.expiresAt, Date.now())].filter(Boolean).join('. ')),
    x.choices?.includes('always') ? el('p', { class: 'ag-mute' }, '계속 허용을 고르면 이 에이전트의 손발 설정에 더해져요.') : null,
    el('div', { class: 'ag-judge-f' }, buttons));
}

/** 허용 목록 — 하나씩 거둔다. */
export function grantList(grants: J[], redraw: () => void, showAgent: boolean): HTMLElement {
  return el('div', { class: 'ag-list' }, grants.map((g) => {
    const b = el('button', { class: 'ag-btn', type: 'button' }, '거두기') as HTMLButtonElement;
    b.addEventListener('click', () => void send(b, '/api/ui/record/access/revoke', { grant_id: g.id }, '거뒀어요. 다음 도구 호출부터 막혀요', redraw));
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
    el('p', { class: 'ag-mute' }, '이번 일이나 한 대화에만 허용한 것이에요. 기한이 지나면 저절로 끝나고, 거두면 다음 도구 호출부터 막혀요.'), slot);
}

// ── 실행 계정 ───────────────────────────────────────────────────────────────────────────────────
/** 허락하는 쓰임 — 계정 주인만 고른다. */
function usesPicker(cur: string[], schedulesOnly = false): { node: HTMLElement; get: () => string[] } {
  const boxes = Object.entries(USE_LABEL).filter(([value]) => !schedulesOnly || value === "own_schedules").map(([value, label]) => {
    const b = el('input', { type: 'checkbox', 'aria-label': label }) as HTMLInputElement;
    b.checked = cur.length ? cur.includes(value) : value === 'own_requests';
    return { value, b, node: el('label', { class: 'ag-tool' }, b, el('span', {}, el('strong', {}, label))) };
  });
  return { node: el('div', { class: 'ag-tools' }, boxes.map((x) => x.node)), get: () => boxes.filter((x) => x.b.checked).map((x) => x.value) };
}
const OTHER = 'other-member';

export function accountTile(o: J, people: J[]): HTMLElement {
  const key = String(o.agent.key);
  const slot = el('div', { class: 'ag-acct' }, el('p', { class: 'ag-mute' }, '읽는 중이에요.')) as HTMLElement;
  const draw = async (): Promise<void> => {
    let d: J;
    try { d = await api(agentPath(key, 'account')); }
    catch (e) { replaceKids(slot, el('p', { class: 'ag-mute' }, errText(e))); return; }
    const av = availabilityLine(d.availability), consent = consentLine(d.view, meId(), who);
    //  주인의 허락을 기다리는 중이면 까닭은 아래 허락 줄이 말한다 — 같은 말을 두 번 하지 않는다.
    const lines = consent && !consent.ok ? [] : av.lines;
    const status = el('div', { class: 'ag-li ag-acct-s' }, dot(av.tone), el('span', {}, el('strong', {}, av.head), lines.map((l) => el('small', {}, l))));
    if (!d.view) {
      replaceKids(slot, status, el('p', { class: 'ag-mute' }, d.connected === false ? '지금은 워크스페이스 API 키로만 돌아요.' : '어떤 계정으로 도는지는 책임자와 관리자가 봐요.'));
      return;
    }
    const view = d.view;
    const current = el('p', {}, '지금 계정 — ', el('b', {}, accountLabel(view.account, who, meId())), view.chosen ? null : ' (기본값)');
    replaceKids(slot, current, status, consent ? el('div', { class: 'ag-li' }, dot(consent.ok ? 'live' : 'watch'), el('span', {}, el('strong', {}, consent.text))) : null,
      consent?.mine ? ownerBox(view, consent.ok) : null, d.can_choose ? chooser(d) : null);
  };
  /** 계정 주인의 칸 — 허락하거나 거둔다. */
  const ownerBox = (view: J, granted: boolean): HTMLElement => {
    const uses = usesPicker(view.consent?.uses ?? [], view.account?.provider === 'openai');
    const ok = el('button', { class: 'ag-btn primary', type: 'button' }, granted ? '허락 바꾸기' : '허락하기') as HTMLButtonElement;
    ok.addEventListener('click', () => {
      if (!uses.get().length) { toast('어디에 쓰게 할지 하나 이상 골라 주세요', true); return; }
      void send(ok, agentPath(key, 'account/consent'), { uses: uses.get() }, '내 계정을 쓰게 허락했어요', () => void draw());
    });
    const no = el('button', { class: 'ag-btn', type: 'button' }, granted ? '거두기' : '허락하지 않기') as HTMLButtonElement;
    no.addEventListener('click', async () => {
      if (granted && !(await confirmDialog({ title: '내 계정을 거둘까요?', danger: true, confirmText: '거두기', cancelText: '취소', message: '이 계정으로 돌던 일이 멈춰요. 다른 계정으로 넘어가지 않아서, 새 계정을 고를 때까지 에이전트가 답하지 못해요.' }))) return;
      void send(no, agentPath(key, 'account/revoke'), {}, granted ? '거뒀어요' : '허락하지 않았어요', () => void draw());
    });
    return el('div', { class: 'ag-acct-o' }, el('small', { class: 'ag-mute' }, '이 에이전트가 내 계정을 쓸 수 있는 일'), uses.node, el('div', { class: 'ag-judge-f' }, ok, no));
  };
  /** 책임자 · 관리자의 칸 — 계정을 고른다. 다른 구성원의 개인 계정은 고른 뒤 그 사람이 허락해야 돈다. */
  const chooser = (d: J): HTMLElement => {
    const opts = accountOptions(d.view, d.choices ?? [], who), cur = accountKey(d.view.account);
    const pick = sel([...opts.map((x) => ({ value: x.key, label: `${x.label}${optionNote(x, cur)}` })), { value: OTHER, label: '다른 구성원의 개인 계정…' }], cur, '실행 계정');
    const members = people.filter((m) => m?.id && m.id !== meId());
    const person = sel([{ value: '', label: '구성원 고르기' }, ...members.map((m) => ({ value: String(m.id), label: String(m.display_name || m.id) }))], '', '계정 주인');
    const uses = usesPicker([]), scheduled = usesPicker([], true);
    const usesBox = el('div', {}, el('small', { class: 'ag-mute' }, '이 에이전트가 내 계정을 쓸 수 있는 일'), uses.node, scheduled.node) as HTMLElement;
    const note = el('p', { class: 'ag-mute' }) as HTMLElement;
    const save = el('button', { class: 'ag-btn primary', type: 'button', disabled: 'true' }, '이 계정으로 바꾸기') as HTMLButtonElement;
    const chosen = (): J => (pick.value === OTHER ? (person.value ? { kind: 'member', provider: 'anthropic', memberId: person.value } : null) : opts.find((x) => x.key === pick.value)?.account ?? null);
    const paint = (): void => {
      const a = chosen(), mine = a?.kind === 'member' && a.memberId === meId();
      person.hidden = pick.value !== OTHER;
      usesBox.hidden = !(mine && accountKey(a) !== cur);
      const codex = a?.provider === 'openai';
      uses.node.hidden = codex;
      scheduled.node.hidden = !codex;
      save.disabled = !a || accountKey(a) === cur;
      note.textContent = codex ? '내가 책임자인 에이전트가 내 컴퓨터에서 실행하는 정기 업무에만 쓸 수 있어요. 연결이 끊기거나 한도가 차면 실행을 멈춰요.' : pick.value === OTHER || a?.kind === 'member'
        ? `개인 계정은 계정 주인이 직접 부탁한 일과 직접 만든 정기 업무에만 쓸 수 있어요.${mine ? '' : ' 주인이 허락하기 전에는 돌지 않아요.'} 여럿이 함께 쓰는 에이전트라면 워크스페이스 API 키나 공용 구독을 고르세요.`
        : a?.kind === 'shared' ? '관리자가 AI 계정에서 팀용으로 등록한 Claude와 ChatGPT 중 실행 환경에 맞는 구독을 순서대로 써요. 한도가 차거나 로그인이 풀리면 다음 구독으로 이어 가고, 모두 안 되면 멈추고 알려요. Pro · Max · Ultra 구독은 Claude 약관상 여러 사람의 일에 쓸 수 없어요.'
          : '고른 계정을 쓸 수 없게 되면 멈추고 알려요. 다른 계정으로 저절로 넘어가지 않아요.';
    };
    pick.addEventListener('change', paint); person.addEventListener('change', paint);
    save.addEventListener('click', () => {
      const a = chosen();
      if (!a) return;
      const mine = a.kind === 'member' && a.memberId === meId();
      const allowed = a.provider === 'openai' ? scheduled.get() : uses.get();
      if (mine && !allowed.length) { toast('어디에 쓰게 할지 하나 이상 골라 주세요', true); return; }
      void send(save, agentPath(key, 'account'), { account: a, expected_version: d.view.version, ...(mine ? { uses: allowed } : {}) },
        a.kind === 'member' && !mine ? '바꿨어요. 계정 주인이 허락하면 돌기 시작해요' : '바꿨어요', () => void draw());
    });
    paint();
    return el('div', { class: 'ag-acct-c' }, el('div', { class: 'ag-f-row' }, lab('바꿀 계정', pick), lab('', person)), usesBox, note, el('div', { class: 'ag-judge-f' }, save));
  };
  void draw();
  return tile('', head('실행 계정', 'cn-key', ''),
    el('p', { class: 'ag-mute' }, '이 에이전트를 돌리는 모델 계정이에요. 계정 주인은 비용을 낼 뿐이고, 책임자가 되거나 자기 권한을 빌려주지 않아요.'), slot);
}

// ── 내 권한으로 읽기 ─────────────────────────────────────────────────────────────────────────────
export function personalUseTile(o: J): HTMLElement {
  const key = String(o.agent.key), name = String(o.agent.name);
  const box = el('input', { type: 'checkbox', class: 'ag-sw', 'aria-label': `${name}에게 내 권한으로 읽게 하기`, disabled: 'true' }) as HTMLInputElement;
  void api(agentPath(key, 'personal-use')).then((r: J) => { box.checked = r?.on === true; box.disabled = false; }).catch(() => { /* 못 읽으면 잠근 채 둔다 */ });
  box.addEventListener('change', async () => {
    const on = box.checked;
    box.disabled = true;
    try { await post(agentPath(key, 'personal-use'), { on }); toast(on ? '켰어요. 1:1 대화에서 내가 볼 수 있는 자료를 읽어요' : '껐어요. 하던 일도 다음 도구 호출부터 막혀요'); }
    catch (e) { box.checked = !on; toast(errText(e), true); }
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
        catch (e) { pick.value = r.own_rule ?? ''; pick.disabled = false; toast(errText(e), true); }
      });
      return el('div', { class: `ag-li ag-asset${r.on ? '' : ' off'}` }, dot(carried(r) ? 'live' : r.on ? 'watch' : r.rule === 'forbid' ? 'bad' : 'off'),
        el('span', { title: String(r.description ?? '') }, el('strong', {}, r.label), el('small', {}, assetWhy(r))), pick);
    };
    const tools = d.tools ?? { on: [], forbid: [] };
    replaceKids(slot,
      groups.length ? groups.map((g) => el('details', { class: 'ag-asset-g', ...(g.on && g.rows.length <= 6 ? { open: '' } : {}) }, el('summary', {}, g.label, chip(`${g.on}개 받음`), g.idle ? el('small', { class: 'ag-mute' }, `배정했지만 실리지 않는 것 ${g.idle}개`) : null, g.rows.length > g.on + g.idle ? el('small', { class: 'ag-mute' }, `받지 않는 것 ${g.rows.length - g.on - g.idle}개`) : null),
        el('div', { class: 'ag-list' }, g.rows.map(row)))) : empty('배정할 수 있는 것이 없어요.'),
      tools.forbid?.length ? el('p', { class: 'ag-mute' }, `금지한 도구 — ${tools.forbid.join(' · ')}`) : null,
      tools.on?.length ? el('p', { class: 'ag-mute' }, `손발 설정과 별개로 배정한 도구 — ${tools.on.join(' · ')}`) : null);
  };
  void draw();
  return tile('', head('받는 것', 'layers', ''),
    el('p', { class: 'ag-mute' }, '이 에이전트의 실행에 실리는 시작 문구 · 스킬 · 훅이에요. 같은 것을 여러 에이전트에 배정해도 원본은 하나라서, 원본을 고치면 모두 바뀌어요.'), el('p', { class: 'ag-mute' }, WITH_COMPUTER_NOTE), slot);
}
