// agents-access.ts — 「에이전트」 앱의 권한 요청 · 허용 · 실행 계정 · 받는 자산 칸이 보이는 글과 셈(#6666). 화면 · 서버를 부르지 않는 잎이라 값으로 잰다
//  (scripts/agents-access-ui.test.mjs). 그리는 곳은 v2/agents-access.ts 와 admin-harness-rules.ts 다.
/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

/** 받침에 맞는 조사 — 한글로 끝나지 않으면 어느 쪽인지 알 수 없어 둘 다 적는다. ㄹ 받침 뒤의 «으로» 는 «로» 다. */
export function josa(word: string, withFinal: string, without: string): string {
  const code = (String(word).trim().slice(-1).charCodeAt(0) || 0) - 0xac00;
  if (code < 0 || code > 11171) return `${withFinal}(${without})`;
  return code % 28 && !(withFinal === '으로' && code % 28 === 8) ? withFinal : without;
}

// ── 권한 요청 ───────────────────────────────────────────────────────────────────────────────────
export type Choice = 'once' | 'conversation' | 'always' | 'deny';
export const CHOICE_LABEL: Readonly<Record<Choice, string>> = { once: '이번만 허용', conversation: '이 대화에서 허용', always: '계속 허용', deny: '거절' };
export const CHOICE_DONE: Readonly<Record<Choice, string>> = {
  once: '이번 일에만 허용했어요', conversation: '이 대화에서 허용했어요', always: '계속 허용했어요. 에이전트의 설정이 바뀌었어요', deny: '거절했어요',
};
/** 단추 글자 — 서버가 그 일의 말로 준 것이 있으면 그것(«지우기» · «취소»), 없으면 늘 쓰는 말이다. */
export const choiceLabel = (x: J, c: Choice): string => String(x?.labels?.[c] || CHOICE_LABEL[c]);
/** 누른 뒤의 말 — 본인 확인은 아직 한 것이 아니다. 에이전트가 이어서 한다. */
export const choiceDone = (x: J, c: Choice): string => (x?.confirm ? (c === 'deny' ? '취소했어요. 아무것도 바뀌지 않았어요' : '확인했어요. 에이전트가 이어서 해요') : CHOICE_DONE[c]);
export const ACCESS_KIND_LABEL: Readonly<Record<string, string>> = { tool: '도구 쓰기', act: '내 이름으로 쓰기', data: '자료 읽기', personal: '내 계정 쓰기', external_write: '바깥에 글쓰기', publish: '답 공개' };
const ORDER: readonly Choice[] = ['once', 'conversation', 'always', 'deny'];
/** 누를 수 있는 답 — 서버가 준 것만, 좁은 것부터. 거절은 맨 끝이다. */
export const choicesOf = (x: J): Choice[] => ORDER.filter((c) => Array.isArray(x?.choices) && x.choices.includes(c));

/** 남은 시간 — «23시간 남음» · «12분 남음». 지났거나 읽지 못하면 «곧 끝나요». */
export function leftText(until: string | null | undefined, now: number): string {
  const ms = Date.parse(String(until ?? '')) - now;
  if (!(ms > 60_000)) return '곧 끝나요';
  const min = Math.floor(ms / 60_000);
  return min >= 60 ? `${Math.floor(min / 60)}시간 남음` : `${min}분 남음`;
}
/** 정할 수 있는 기한 — 지나면 요청이 저절로 끝난다. */
export function deadlineText(until: string | null | undefined, now: number): string {
  const left = leftText(until, now);
  return left.endsWith('남음') ? `${left.replace(/ 남음$/, '')} 안에 정하지 않으면 요청이 끝나요.` : '곧 요청이 끝나요.';
}
/** 허용 한 줄의 작은 글 — 어디까지 · 언제까지 · 몇 번 썼나 · 누구의 부탁인가. */
export function grantLine(g: J, now: number): string {
  return [g?.lifetime === 'once' ? '이번 일에만' : '이 대화에서', leftText(g?.expiresAt, now), Number(g?.used) > 0 ? `${Number(g.used)}번 씀` : '아직 쓰지 않음', g?.requester ? `${g.requester} 님의 부탁` : null].filter(Boolean).join(' · ');
}

// ── 실행 계정 ───────────────────────────────────────────────────────────────────────────────────
export const USE_LABEL: Readonly<Record<string, string>> = { own_requests: '내가 직접 부탁한 일', own_schedules: '내가 만든 정기 업무' };
export const accountKey = (a: J): string => (a?.kind === 'workspace_key' || a?.kind === 'shared' ? `${a.kind}:${a.provider}` : a?.kind ? `${a.kind}:${a.provider}:${a.memberId}` : '');
/** 계정의 이름 — 서버가 준 이름(choices 의 label)이 있으면 그것, 없으면 종류로 짓는다. */
export function accountLabel(a: J, nameOf: (id: string) => string, me = ''): string {
  if (a?.kind === 'member' && a.provider === 'openai') return me && String(a.memberId) === me ? '내 ChatGPT 계정' : nameOf(String(a.memberId)) + ' 님의 ChatGPT 계정';
  if (a?.kind === 'member') return me && String(a.memberId) === me ? '내 개인 계정' : `${nameOf(String(a.memberId))} 님의 개인 계정`;
  if (a?.kind === 'shared') return '공용 구독';
  if (a?.kind === 'service_seat') return `${nameOf(String(a.memberId))} 님의 구독(공용으로 지정)`;
  return a?.provider === 'openai' ? '워크스페이스 API 키(OpenAI)' : '워크스페이스 API 키';
}
/** 지금 쓸 수 있나 — 색과 글. 확인하지 못한 것을 «쓸 수 없음» 이라 말하지 않는다. */
export function availabilityLine(av: J): { tone: 'live' | 'watch' | 'bad'; head: string; lines: string[] } {
  if (av?.available === true) return { tone: 'live', head: '지금 쓸 수 있어요', lines: [] };
  const lines = [av?.message, av?.fix?.text].filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  if (!av || av.code === 'unknown') return { tone: 'watch', head: '지금 쓸 수 있는지 확인하지 못했어요', lines };
  return { tone: 'bad', head: '지금은 쓸 수 없어요', lines };
}
/** 개인 계정 주인의 허락 상태. 허락이 필요 없는 계정이면 null. */
export function consentLine(view: J, me: string, nameOf: (id: string) => string): { ok: boolean; mine: boolean; text: string } | null {
  if (!view?.consent?.required) return null;
  const owner = String(view.account?.memberId ?? ''), mine = !!owner && owner === me;
  const uses = ((view.consent.uses ?? []) as string[]).map((u) => USE_LABEL[u]).filter(Boolean);
  if (view.consent.granted) return { ok: true, mine, text: mine ? `내 계정을 쓰게 허락했어요 · ${uses.join(' · ')}` : `${nameOf(owner)} 님이 허락했어요. ${nameOf(owner)} 님이 직접 부탁한 일에 쓰여요` };
  return { ok: false, mine, text: mine ? '내 계정을 쓰겠다고 해요. 허락하기 전에는 돌지 않아요' : `${nameOf(owner)} 님의 허락을 기다려요. 허락하기 전에는 돌지 않아요` };
}
/** 고르는 목록에서 이름 뒤에 붙는 말. 내 계정이 허락만 남은 것은 고르면서 허락하므로 «쓸 수 없다» 고 하지 않는다. */
export const optionNote = (x: { key: string; available: boolean; needsConsent: boolean; code?: string }, cur: string): string => {
  const now = x.key === cur ? ' · 지금' : '';
  if (x.available || x.needsConsent) return now;
  if (x.key.startsWith('shared:')) {
    if (x.code === 'no_account') return now + ' · 연결된 구독 없음';
    if (x.code === 'login_required') return now + ' · 다시 연결 필요';
    if (x.code === 'limit_reached') return now + ' · 한도 초과';
  }
  return now || ' · 지금은 쓸 수 없음';
};
/** 고를 수 있는 계정 — 서버가 준 것에 «지금 지정된 것» 이 빠져 있으면 맨 앞에 더한다(화면이 지금 값을 다른 것으로 보이지 않게). */
export function accountOptions(view: J, choices: J[], nameOf: (id: string) => string): Array<{ key: string; label: string; account: J; needsConsent: boolean; available: boolean; code?: string }> {
  const rows = (choices ?? []).map((c) => ({ key: accountKey(c.account), label: String(c.label || accountLabel(c.account, nameOf)), account: c.account, needsConsent: c.needsConsent === true, code: c.availability?.code, available: c.availability?.available === true }));
  const cur = accountKey(view?.account);
  if (cur && !rows.some((r) => r.key === cur)) rows.unshift({ key: cur, label: accountLabel(view.account, nameOf), account: view.account, needsConsent: view.consent?.required === true, available: false, code: view.availability?.code });
  return rows;
}

// ── 구성원과 같은 기본 도구(기본 에이전트) ──────────────────────────────────────────────────────────
export const MEMBER_TOOLS_TEXT = {
  what: '새로 들어온 구성원의 AI가 기본으로 쓰는 도구를 똑같이 써요. 워크스페이스에 새 도구가 켜지거나 바깥 앱이 연결되면 함께 따라와요.',
  who: '구성원이 맡긴 일에만 쓰고, 맡긴 사람의 권한이 더 좁으면 그만큼만 써요.',
  ask: '지우기, 되살리기, 누가 보는지 바꾸기는 부탁한 사람과의 1:1 대화에서만 해요. 그때마다 본인이 확인 단추를 눌러야 하고, 채널에서는 하지 않아요.',
  not: '완전히 지우기, 구성원 바꾸기, 수집과 정기 작업 같은 워크스페이스 설정 바꾸기, 바깥 앱에 쓰기, 본인 계정이나 브라우저가 필요한 일은 하지 않아요.',
  one: '하나만 빼려면 관리의 «AI 도구»에서 그 도구를 이 에이전트에게 금지로 배정해요.',
} as const;
/** 도구의 이름 — 판 번호를 뗀다. */
export const toolLabel = (c: { title?: string | null; name: string }): string => String(c.title || c.name).replace(/\s*\(v\d+\)$/, '');
/** 지금 함께 쓰는 도구를 묶음마다 이름으로 — 바깥 앱의 것은 따로 묶는다. */
export function memberToolGroups(t: { own: string[]; shared: J[] }, choices: J[]): Array<{ group: string; names: string[] }> {
  const by = new Map((choices ?? []).map((c) => [c.name, c])), out = new Map<string, string[]>();
  for (const n of t.own ?? []) { const c = by.get(n), g = String(c?.group ?? '그 밖'); out.set(g, [...(out.get(g) ?? []), toolLabel(c ?? { name: n })]); }
  if (t.shared?.length) out.set('연결된 바깥 앱', t.shared.map((x) => toolLabel(x)));
  return [...out].map(([group, names]) => ({ group, names }));
}

// ── 배정 규칙 ───────────────────────────────────────────────────────────────────────────────────
export const ASSET_KIND_LABEL: Readonly<Record<string, string>> = { opening: '시작 문구', skill: '스킬', subagent: '서브에이전트', command: '커맨드', hook: '훅', tool: '도구' };
export const SUBJECT_LABEL: Readonly<Record<string, string>> = { all: '모두', people: '사람 전체', agents: '에이전트 전체', team: '팀', member: '구성원', agent: '에이전트' };
export const RULE_LABEL: Readonly<Record<string, string>> = { forbid: '금지', require: '필수', on: '기본 켬', off: '기본 끔' };
export const RULE_HINT: Readonly<Record<string, string>> = {
  forbid: '받지 않습니다. 본인도 켤 수 없고, 다른 배정보다 앞섭니다.', require: '항상 받습니다. 본인이 끌 수 없습니다.',
  on: '기본으로 받습니다. 본인이 끌 수 있습니다.', off: '기본으로 받지 않습니다. 본인이 켤 수 있습니다.',
};
/** 도구는 뜻이 다르다 — 사람에게는 막는 것만, 에이전트에게는 손발에 더하는 것도 된다. */
const TOOL_RULE_HINT: Readonly<Record<string, string>> = {
  forbid: 'AI가 이 도구를 쓰지 못합니다. 사람이 화면에서 직접 하는 일은 그대로 됩니다.', on: '손발 설정과 별개로 이 도구를 씁니다. 에이전트에게만 배정합니다.',
};
/** 시작 문구는 본인이 켜고 끄는 자리가 없다 — 기본 켬 · 끔은 더 좁은 배정이 있을 때만 달라진다. */
const OPENING_RULE_HINT: Readonly<Record<string, string>> = {
  forbid: '싣지 않습니다. 다른 배정보다 앞섭니다.', require: '항상 싣습니다. 금지만 이보다 앞섭니다.',
  on: '싣습니다. 더 좁게 적은 배정이 있으면 그쪽을 따릅니다.', off: '싣지 않습니다. 더 좁게 적은 배정이 있으면 그쪽을 따릅니다.',
};
/** 컴퓨터를 쓰는 실행에서만 도는 종류 — 가입하지 않은 사람의 부탁 · 다른 조직 사람이 보는 자리에는 컴퓨터가 없다(서버 v6/record/run-setup). 막는 배정(금지)에는 해당이 없다. */
const WITH_COMPUTER = new Set(['hook', 'subagent', 'command']);
export const WITH_COMPUTER_NOTE = '훅 · 서브에이전트 · 커맨드는 구성원이 부탁한 일과 정해 둔 업무에서 돌아요. 다른 조직 사람이 보는 자리나 가입하지 않은 사람의 부탁에서는 돌지 않아요. 하면 안 되는 일은 도구를 금지해서 막아요.';
/** 고른 배정의 뜻. 에이전트에게 가는 훅 · 서브에이전트 · 커맨드면 어느 실행에서 도는지 덧붙인다. */
export function ruleHint(kind: string, rule: string, subject = ''): string {
  const hint = (kind === 'tool' ? TOOL_RULE_HINT : kind === 'opening' ? OPENING_RULE_HINT : RULE_HINT)[rule] ?? '';
  const toAgents = /^(all|agents|agent)(:|$)/.test(subject);
  if (/^people(:|$)/.test(subject) && hint) return `${hint} ${kind === 'tool' ? '기본 에이전트도 이 도구를 기본으로는 쓰지 않습니다.' : '기본 에이전트도 이 배정을 기본값으로 따릅니다. 다르게 하려면 그 에이전트에 따로 배정합니다.'}`;
  return toAgents && WITH_COMPUTER.has(kind) && rule !== 'forbid' && rule !== 'off' ? `${hint} 에이전트는 구성원이 부탁한 일과 정해 둔 업무에서만 이것을 싣습니다. 하면 안 되는 일은 도구를 금지해서 막습니다.` : hint;
}
const NOT_CARRIED: Readonly<Record<string, string>> = {
  paired_hook: '함께 돌아야 하는 훅이 실행에서 돌지 않아 싣지 않아요', person_only: '사람만 부르는 것이라 싣지 않아요', session_hook: '사람의 작업 세션에 붙는 훅이라 싣지 않아요. 이 에이전트에게 따로 배정하면 돌아요',
  other_harness: '다른 AI 도구 전용이라 싣지 않아요', empty: '본문이 비어 있어 싣지 않아요', unread_tools: '적어 둔 도구를 읽지 못해 싣지 않아요. 도구 이름만 적으면 실려요',
};
/** 실행에 정말 실리나 — 배정(on)만으로는 모른다. */
export const carried = (r: J): boolean => r?.on === true && !r.not_carried;
/** 이 에이전트가 받는 자산 한 줄의 상태 글 — 왜 켜졌나 · 왜 꺼졌나 · 배정했는데 왜 실리지 않나. */
export function assetWhy(r: J): string {
  if (r?.on && r.not_carried) return NOT_CARRIED[r.not_carried] ?? '실행에 싣지 않아요';
  if (r?.rule === 'forbid') return r.own_rule === 'forbid' ? '이 에이전트에게 금지했어요' : '워크스페이스가 금지했어요';
  if (r?.rule) return r.own_rule ? (r.on ? '이 에이전트에게 배정했어요' : '이 에이전트에게 껐어요') : (r.on ? '워크스페이스 배정으로 받아요' : '워크스페이스 배정으로 꺼져 있어요');
  if (r?.own) return '이 에이전트의 것이에요';
  if (r?.on) return '모두가 받는 것이라 기본 에이전트도 받아요';
  return r?.some_members ? '몇 사람만 받는 것이라 싣지 않아요' : '배정하지 않아 받지 않아요';
}
/** 에이전트의 설정에서 고르는 값 — 규칙을 지우는 것이 «기본값» 이다. */
export const AGENT_RULE_CHOICES: ReadonlyArray<{ value: string; label: string }> = [{ value: '', label: '기본값' }, { value: 'on', label: '받기' }, { value: 'off', label: '받지 않기' }, { value: 'forbid', label: '금지' }];
/** 종류마다 묶는다 — 실리는 것이 먼저, 배정만 한 것, 그다음 이름 차례. on 은 실행에 정말 실리는 수, idle 은 배정했지만 실리지 않는 수다. */
export function assetGroups(rows: J[]): Array<{ kind: string; label: string; on: number; idle: number; rows: J[] }> {
  const rank = (r: J): number => (carried(r) ? 2 : r.on ? 1 : 0);
  return ['opening', 'skill', 'subagent', 'command', 'hook'].map((kind) => {
    const mine = (rows ?? []).filter((r) => r.kind === kind).sort((a, b) => rank(b) - rank(a) || String(a.label).localeCompare(String(b.label)));
    return { kind, label: ASSET_KIND_LABEL[kind], on: mine.filter(carried).length, idle: mine.filter((r) => r.on && !carried(r)).length, rows: mine };
  }).filter((g) => g.rows.length);
}
