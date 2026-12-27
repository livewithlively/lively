// access-model.ts — 「에이전트」 앱의 권한 요청 · 허용 · 실행 계정 · 받는 자산 칸이 보이는 글과 셈(#6666). 화면 · 서버를 부르지 않는 잎이라 값으로 잰다
//  (scripts/agents-access-ui.test.mjs). 그리는 곳은 access.ts 다.
import { accountName, BRAND, countText, troubleText, type Provider } from '@lively/shell';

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
/** 앞에 사람이 없던 일(정해 둔 업무)에서 에이전트가 남긴 것 — 책임자가 허용하면 서버가 그 자리에서 한다. */
export const forSponsor = (x: J): boolean => x?.kind === 'sponsor';
/** 누른 뒤의 말 — 본인 확인은 아직 한 것이 아니다. 에이전트가 이어서 한다. 책임자의 승인은 답이 왔을 때 이미 했다. */
export const choiceDone = (x: J, c: Choice): string => (forSponsor(x) ? (c === 'deny' ? '거절했어요. 아무것도 바뀌지 않았어요' : '허용했어요. 에이전트의 이름으로 했어요')
  : x?.confirm ? (c === 'deny' ? '취소했어요. 아무것도 바뀌지 않았어요' : '확인했어요. 에이전트가 이어서 해요') : CHOICE_DONE[c]);
/** 카드 머리글 — 무엇을 정하는 것인가. */
export const askHead = (x: J): string => (forSponsor(x) ? ACCESS_KIND_LABEL.sponsor : x?.confirm ? '본인 확인' : ACCESS_KIND_LABEL[x?.kind] ?? '권한 요청');
const FROM_WORK: Readonly<Record<string, string>> = { schedule: '정해 둔 업무', event: '바깥에서 온 신호', manual: '지금 실행', app_call: '앱의 부탁' };
/** 어느 일에서 나왔나 — 사람의 부탁이면 그 사람, 정해 둔 업무처럼 앞에 사람이 없던 일이면 무엇으로 시작했는지. */
export const askFrom = (x: J): string => {
  const what = FROM_WORK[x?.trigger] ?? '', asker = x?.requester ? `${x.requester} 님의 부탁` : '';
  return [x?.agent?.name, forSponsor(x) ? (['manual', 'app_call'].includes(x?.trigger) && x?.requester ? `${x.requester} 님 · ${what}` : what || asker) : asker].filter(Boolean).join(' · ');
};
export const ACCESS_KIND_LABEL: Readonly<Record<string, string>> = { sponsor: '책임자 승인', tool: '도구 쓰기', act: '내 이름으로 쓰기', data: '자료 읽기', personal: '내 계정 쓰기', external_write: '바깥에 글쓰기', publish: '답 공개' };
const ORDER: readonly Choice[] = ['once', 'conversation', 'always', 'deny'];
/** 누를 수 있는 답 — 서버가 준 것만, 좁은 것부터. 거절은 맨 끝이다. */
export const choicesOf = (x: J): Choice[] => ORDER.filter((c) => Array.isArray(x?.choices) && x.choices.includes(c));

/** 남은 시간 — «13일 남음» · «23시간 남음» · «12분 남음». 이틀까지는 시간으로 센다. 지났거나 읽지 못하면 «곧 끝나요». */
export function leftText(until: string | null | undefined, now: number): string {
  const ms = Date.parse(String(until ?? '')) - now;
  if (!(ms > 60_000)) return '곧 끝나요';
  const min = Math.floor(ms / 60_000);
  if (min >= 2 * 1440) return `${Math.floor(min / 1440)}일 남음`;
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
/** 지금 쓸 수 있나 — 색과 글. 확인하지 못한 것을 «쓸 수 없음» 이라 말하지 않는다. */
export function availabilityLine(av: J): { tone: 'live' | 'watch' | 'bad'; head: string; lines: string[] } {
  if (av?.available === true) return { tone: 'live', head: '지금 쓸 수 있어요', lines: [] };
  const lines = [av?.message, av?.fix?.text].filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  if (!av || av.code === 'unknown') return { tone: 'watch', head: '지금 쓸 수 있는지 확인하지 못했어요', lines };
  return { tone: 'bad', head: '지금은 쓸 수 없어요', lines };
}
export interface AccountLine { /** 해제할 때 돌려보내는 값 — 해제할 수 있는 줄에만 있다. */ id?: string; text: string; bad: boolean }
export interface AccountStep { key: 'requester' | 'assigned' | 'workspace' | 'keys'; title: string; lines: AccountLine[] }
/**
 * 계정을 쓰는 차례(#6745) — 위에서부터. 이 에이전트의 모델에 맞는 계정만 보인다(다른 회사의 계정은 쓰이지 않는다).
 *  책임자 · 관리자가 아니면 서버가 내가 할당한 것만 준다 — 나머지는 누가 볼 수 있는지만 말한다.
 */
export function accountSteps(d: J): AccountStep[] {
  const fits = (x: J): boolean => x?.account?.provider === d?.provider, plain = (text: string): AccountLine[] => [{ text, bad: false }];
  const line = (x: J, mayDrop = false): AccountLine => {
    const why = troubleText(x.state?.code, x.state?.until), name = x.mine ? `내 ${BRAND[x.account.provider as Provider]}` : accountName({ kind: x.account.kind, provider: x.account.provider, owner_name: x.owner_name ?? null, name: x.name ?? null }, ' 님의 ');
    return { ...(mayDrop && x.id ? { id: String(x.id) } : {}), text: [name, x.schedulesOnly ? '주인이 만든 정기 업무에만' : null, x.state?.code === 'changed' ? '계정이 바뀌어 다시 할당해야 해요' : why].filter(Boolean).join(' · '), bad: !!why };
  };
  const assigned = ((d?.assigned ?? []) as J[]).filter(fits).map((x) => line(x, true)), team = ((d?.workspace ?? []) as J[]).filter(fits), key = team.find((x) => x.account.kind === 'key'), daily = Number(d?.daily_tokens) || 0;
  const steps: AccountStep[] = [{ key: 'requester', title: '요청한 사람의 계정', lines: plain('사람이 시킨 일에만') },
    { key: 'assigned', title: '할당된 계정', lines: assigned.length ? assigned : plain(d?.manages ? '없음' : '책임자와 관리자가 봐요') },
    { key: 'workspace', title: '워크스페이스 계정', lines: !d?.manages ? plain('모든 에이전트가 함께 써요') : team.some((x) => x.account.kind !== 'key') ? team.filter((x) => x.account.kind !== 'key').map((x) => line(x)) : plain('없음') }];
  //  API 키는 Claude 의 것만 있다.
  if (d?.provider === 'anthropic' && d?.manages) steps.push({ key: 'keys', title: 'API 키', lines: key ? [{ text: [daily ? `에이전트를 모두 합쳐 하루 ${countText(daily)} 토큰까지` : '하루 한도 없음', troubleText(key.state?.code, key.state?.until)].filter(Boolean).join(' · '), bad: !!troubleText(key.state?.code, key.state?.until) }] : plain('등록된 키 없음') });
  return steps;
}

// ── 손발 — 구성원과 같은 기본 도구 ──────────────────────────────────────────────────────────────────
export const MEMBER_TOOLS_TEXT = {
  what: '새로 들어온 구성원의 AI 세션이 기본으로 쓰는 도구를 똑같이 써요. 워크스페이스에 새 도구가 켜지거나 바깥 앱이 연결되면 함께 따라와요.',
  who: '구성원이 맡긴 일과 정해 둔 업무에서 써요. 맡긴 사람의 권한이 더 좁으면 그만큼만 써요. 가입하지 않은 사람이 맡긴 일이나 다른 조직 사람이 보는 대화에서는 더 적게 써요.',
  ask: '지우기, 누가 보는지 바꾸기처럼 되돌리기 어려운 일이에요. 1:1 대화에서는 부탁한 사람이 확인 단추를 누르면 해요. 정해 둔 업무에서는 책임자의 승인 요청에 14일 동안 남기고, 허용하면 그때 해요. 채널에서는 하지 않아요.',
  not: '계정을 잇고 끊기, 워크스페이스를 만들거나 지우기, 관리자만 하는 일, 열어 둔 브라우저나 작업 세션이 필요한 일은 하지 않아요. 기록하는 도구와 사람에게 묻는 도구는 늘 켜져 있어서 목록에 없어요.',
  apps: '워크스페이스 공용 계정이나 이 에이전트의 계정이 있는 앱의 도구예요. 계정은 아래 [바깥 앱 계정]에서 연결해요.',
  more: '구성원의 AI 세션이 기본으로 쓰지 않는 도구예요. 고르면 더해져요. 워크스페이스가 꺼 둔 도구는 골라도 쓰지 못해요.',
  gone: '예전에 골랐지만 지금은 고를 수 없어 쓰지 않는 도구예요. 체크를 풀면 목록에서 사라져요.',
  picked: '고른 도구와 기록 도구(목적 · 결정 · 결과 · 질문을 적는 도구)만 써요. 지우기처럼 확인을 받고 하는 일과 바깥 앱의 도구는 위의 스위치를 켜야 써요.',
} as const;
/** 도구의 이름 — 판 번호를 뗀다. */
export const toolLabel = (c: { title?: string | null; name: string }): string => String(c.title || c.name).replace(/\s*\(v\d+\)$/, '');
/** 손발의 체크보다 앞서는 것 — 관리자의 배정과 결정 권한(서버 ceiling.toolRulesView). */
interface ToolRules { on?: string[]; off?: string[]; forbid?: string[]; denied?: string[] }
const RULED = { on: '배정으로 늘 써요', off: '배정이 기본에서 뺐어요. 고르면 써요', shut: '배정으로 꺼 두었어요', forbid: '배정으로 금지했어요', denied: '금지한 결정에 묶여 쓰지 못해요' } as const;
/**
 * 손발 목록의 한 줄 — base 는 구성원의 기본에 드는 것인가(스위치를 켜 두면 저절로 쓰고, 빼려면 tools_off 에 적는다).
 *  배정이 정한 것은 why 가 까닭이다. fixed 면 여기서 바꾸지 못하고, pick 이면 기본에서 빠져 있어 따로 골라야 쓴다. gone 은 골라 둔 채로 남았지만 서버가 주지 않는 것이다.
 */
export interface HandRow { name: string; title: string; about: string; base: boolean; fixed?: 'on' | 'off'; pick?: true; gone?: true; why?: string }
export interface HandGroup { key: string; label: string; /** 묶음 안의 첫 줄 — 다루는 법이 다른 묶음에만 있다 */ note: string | null; rows: HandRow[] }
type Picked = { tools?: string[] | null; tools_off?: string[]; like_member?: boolean };
/**
 * 손발 목록 — 스위치가 켜져 있으면 지금 저절로 쓰는 것이 분야별로 앞에 서고, 확인을 받고 하는 일 · 바깥 앱 · 저절로 켜지지 않는 것이 뒤에 따로 선다. 꺼져 있으면 고를 수 있는 것 전부다.
 *  예전에 골랐는데 지금은 고를 수 없는 것도 보인다 — 숨기면 저장할 때 까닭 모르게 거절된다.
 */
export function handGroups(spec: J, like: boolean): HandGroup[] {
  const choices: J[] = spec?.tool_choices ?? [], mine = like ? spec?.member_tools ?? null : null, own = new Set<string>(mine?.own ?? []), rules: ToolRules = spec?.tool_rules ?? {}, out: HandGroup[] = [];
  const plain = (c: J, base: boolean): HandRow => ({ name: String(c.name), title: toolLabel(c), about: String(c.description ?? '').replace(/\*\*/g, ''), base });
  //  고를 수 있는 도구와 저절로만 오는 도구(확인을 받고 하는 일 · 바깥 앱)는 배정의 뜻이 다르다 — 뒤의 것은 골라 넣을 수 없어 «켬» 이 없고, «끔» 이면 쓸 길이 없다.
  const ruled = (name: string, base: boolean, choosable: boolean): Partial<HandRow> => {
    const has = (k: keyof ToolRules): boolean => (rules[k] ?? []).includes(name);
    if (has('denied')) return { fixed: 'off', why: RULED.denied };
    if (has('forbid')) return { fixed: 'off', why: RULED.forbid };
    if (choosable && has('on')) return { fixed: 'on', why: RULED.on };
    return !base || !has('off') ? {} : choosable ? { pick: true, why: RULED.off } : { fixed: 'off', why: RULED.shut };
  };
  const row = (c: J, base: boolean, choosable = true): HandRow => ({ ...plain(c, base), ...ruled(String(c.name), base, choosable) });
  const add = (key: string, label: string, note: string | null, rows: HandRow[]): void => { if (rows.length) out.push({ key, label, note, rows }); };
  const areas = (xs: J[], base: boolean): void => { for (const g of [...new Set(xs.map((c) => String(c.group ?? '그 밖')))]) add(g, g, null, xs.filter((c) => String(c.group ?? '그 밖') === g).map((c) => row(c, base))); };
  if (mine) {
    const known = new Set(choices.map((c) => String(c.name)));
    areas([...choices.filter((c) => own.has(c.name)), ...[...own].filter((n) => !known.has(n)).map((name) => ({ name }))], true);
    add('confirm', '확인을 받고 하는 일', MEMBER_TOOLS_TEXT.ask, (mine.confirm ?? []).map((c: J) => row(c, true, false)));
    add('apps', '바깥 앱', MEMBER_TOOLS_TEXT.apps, (mine.shared ?? []).map((c: J) => row(c, true, false)));
    add('more', '저절로 켜지지 않는 것', MEMBER_TOOLS_TEXT.more, choices.filter((c) => !own.has(c.name)).map((c) => row(c, false)));
  } else areas(choices, false);
  const shown = new Set(out.flatMap((g) => g.rows.map((r) => r.name)));
  add('gone', '지금은 고를 수 없는 것', MEMBER_TOOLS_TEXT.gone, (spec?.tools ?? []).filter((n: string) => !shown.has(n)).map((name: string) => ({ ...plain({ name }, false), gone: true as const })));
  return out;
}
/** 체크되어 있나 — 배정이 정한 것이면 그대로. 아니면 따로 골랐거나, 기본에 드는데 빼지 않은 것이다(따로 골라 둔 것은 빼도 남는다). */
export const handOn = (r: HandRow, now: Picked): boolean => (r.fixed ? r.fixed === 'on' : (now.tools ?? []).includes(r.name) || (r.base && !r.pick && !(now.tools_off ?? []).includes(r.name)));
/** 정말 쓰나 — 서버의 상한(ceiling)과 같은 셈이다. 지금은 고를 수 없는 것은 체크되어 있어도 쓰지 않는다. */
export const handUsed = (r: HandRow, now: Picked): boolean => !r.gone && handOn(r, now);
/** 체크를 켜거나 푼다 — 기본에 드는 것은 뺀 목록을, 그 밖은 고른 목록을 고친다. 한 번에 여러 줄을 바꿀 수 있다. 배정이 정한 것은 건드리지 않는다. */
export function setHands(picked: readonly HandRow[], on: boolean, now: Picked): void {
  const rows = picked.filter((r) => !r.fixed), own = (r: HandRow): boolean => r.base && !r.pick;
  const base = new Set(rows.filter(own).map((r) => r.name)), rest = rows.filter((r) => !own(r)).map((r) => r.name), all = new Set(rows.map((r) => r.name));
  if (base.size) { const off = (now.tools_off ?? []).filter((n) => !base.has(n)); now.tools_off = on ? off : [...off, ...base]; }
  if (!on) { if ((now.tools ?? []).some((n) => all.has(n))) now.tools = (now.tools ?? []).filter((n) => !all.has(n)); }
  else if (rest.length) now.tools = [...new Set([...(now.tools ?? []), ...rest])];
}
/** 따로 고를 수 있는 도구의 수 — 서버 agent-spec 의 AGENT_TOOLS_MAX 와 같다. */
export const HANDS_MAX = 60;
/** 너무 많이 골랐을 때의 말 — 아니면 null. 이대로는 저장이 거절된다. */
export const handsOver = (now: Picked): string | null => ((now.tools?.length ?? 0) > HANDS_MAX ? `따로 고르는 도구는 ${HANDS_MAX}개까지예요. 지금 ${now.tools!.length}개를 골라 저장할 수 없어요.${now.like_member === true ? '' : ' 여러 도구를 쓰게 하려면 [구성원과 같은 기본 도구 쓰기]를 켜고, 쓰지 않을 도구를 끄세요.'}` : null);
/** 칸 머리의 수 — 스위치가 켜져 있으면 구성원과 무엇이 다른지, 꺼져 있으면 쓰는 수. */
export function handsCount(groups: readonly HandGroup[], now: Picked): string {
  const rows = groups.flatMap((g) => g.rows), used = rows.filter((r) => handUsed(r, now)).length;
  if (now.like_member !== true) return now.tools == null && !used ? '아직 고르지 않음' : `${used}개`;
  const off = rows.filter((r) => r.base && !handUsed(r, now)).length, more = rows.filter((r) => !r.base && handUsed(r, now)).length;
  return ['구성원과 같음', off ? `${off}개 뺌` : null, more ? `${more}개 더함` : null].filter(Boolean).join(' · ');
}

// ── 배정 규칙 ───────────────────────────────────────────────────────────────────────────────────
export const ASSET_KIND_LABEL: Readonly<Record<string, string>> = { opening: '시작 문구', skill: '스킬', subagent: '서브에이전트', command: '커맨드', hook: '훅', tool: '도구' };
export const WITH_COMPUTER_NOTE = '훅 · 서브에이전트 · 커맨드는 구성원이 부탁한 일과 정해 둔 업무에서 실행돼요. 다른 조직 사람이 보는 대화나 가입하지 않은 사람의 부탁에서는 실행되지 않아요. ChatGPT 계정으로 실행하면 모두가 받는 훅은 적용되지 않아요. 하면 안 되는 일은 도구를 금지해서 막아요.';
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
  if (r?.on) return '모두가 받는 것이라 이 에이전트도 받아요';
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
