// harness-rule-text.ts — 자산 하나를 누구에게 어떻게 배정하나의 글(#6666). 관리의 배정 칸(admin-harness-rules.ts)이 쓴다. 에이전트 앱이 보이는 말은 그 앱에 있다.
export const SUBJECT_LABEL: Readonly<Record<string, string>> = { all: '모두', people: '사람 전체', agents: '에이전트 전체', team: '팀', member: '구성원', agent: '에이전트' };
export const RULE_LABEL: Readonly<Record<string, string>> = { forbid: '금지', require: '필수', on: '기본 켬', off: '기본 끔' };
export const RULE_HINT: Readonly<Record<string, string>> = {
  forbid: '받지 않습니다. 본인도 켤 수 없고, 다른 배정보다 앞섭니다.', require: '항상 받습니다. 본인이 끌 수 없습니다.',
  on: '기본으로 받습니다. 본인이 끌 수 있습니다.', off: '기본으로 받지 않습니다. 본인이 켤 수 있습니다.',
};
/** 도구는 뜻이 다르다 — 사람에게는 막는 것만, 에이전트에게는 손발에 더하는 것도 된다. */
const TOOL_RULE_HINT: Readonly<Record<string, string>> = {
  forbid: 'AI가 이 도구를 쓰지 못합니다. 사람이 화면에서 직접 하는 일은 그대로 됩니다.', on: '에이전트의 기본 도구 설정과 별개로 이 도구를 씁니다. 에이전트에게만 배정합니다.',
};
/** 시작 문구는 본인이 켜고 끄는 자리가 없다 — 기본 켬 · 끔은 더 좁은 배정이 있을 때만 달라진다. */
const OPENING_RULE_HINT: Readonly<Record<string, string>> = {
  forbid: '싣지 않습니다. 다른 배정보다 앞섭니다.', require: '항상 싣습니다. 금지만 이보다 앞섭니다.',
  on: '싣습니다. 더 좁게 적은 배정이 있으면 그쪽을 따릅니다.', off: '싣지 않습니다. 더 좁게 적은 배정이 있으면 그쪽을 따릅니다.',
};
/** 컴퓨터를 쓰는 실행에서만 도는 종류 — 가입하지 않은 사람의 부탁 · 다른 조직 사람이 보는 자리에는 컴퓨터가 없다(서버 v6/record/run-setup). 막는 배정(금지)에는 해당이 없다. */
const WITH_COMPUTER = new Set(['hook', 'subagent', 'command']);
/** 고른 배정의 뜻. 에이전트에게 가는 훅 · 서브에이전트 · 커맨드면 어느 실행에서 도는지 덧붙인다. */
export function ruleHint(kind: string, rule: string, subject = ''): string {
  const hint = (kind === 'tool' ? TOOL_RULE_HINT : kind === 'opening' ? OPENING_RULE_HINT : RULE_HINT)[rule] ?? '';
  const toAgents = /^(all|agents|agent)(:|$)/.test(subject);
  if (/^people(:|$)/.test(subject) && hint) return `${hint} ${kind === 'tool' ? '에이전트도 이 도구를 기본으로는 쓰지 않습니다.' : '에이전트도 이 배정을 기본값으로 따릅니다. 다르게 하려면 그 에이전트에 따로 배정합니다.'}`;
  return toAgents && WITH_COMPUTER.has(kind) && rule !== 'forbid' && rule !== 'off' ? `${hint} 에이전트는 구성원이 부탁한 일과 정해 둔 업무에서만 이것을 싣습니다. 하면 안 되는 일은 도구를 금지해서 막습니다.` : hint;
}
