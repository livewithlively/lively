// 세션의 선택은 이미 승인·공개 범위 검사를 마친 목록을 더 좁힐 수만 있다.
// 하네스나 세션에서 보낸 이름으로 새 원본 또는 권한을 만들지 않는다.
export type AssetKind = "skill" | "subagent" | "command" | "hook";
export interface SessionAsset {
  kind: AssetKind;
  id: string;
  version: string;
  provider?: string; // 제품이 제공하고 웍스에서 편집한 원본도 제공자를 유지한다.
  source: "workspace" | `agent:${string}` | `app:${string}`;
  harness: string;
  event?: string;
  approved?: boolean;
  required?: boolean;
  pairedHook?: string;
}
export interface SessionBinding {
  workspaceId: string;
  sessionId: string;
  memberId: string;
  runId: string;
  revision: string;
  harness: string;
}
/** 노드에는 개인 인증 정보와 몸체를 보내지 않는다. 발급한 세션 자격과 함께 서버가 대조할 값이다. */
export interface SessionAssetScope {
  sessionId: string;
  runId: string;
  revision: string;
  requiredEvents: string[];
  requiredHooks: string[];
  /** 이 이벤트가 실제로 받아야 하는 필수 훅이다. 구판 자격에는 두 목록만 있다. */
  requiredByEvent?: Record<string, string[]>;
  /** 고른 것 없이 꼭 실행할 훅만 있는 대화다. 실행기는 설정 폴더를 따로 만들지 않고 구성원의 폴더를 그대로 쓴다. */
  sharedHome?: true;
  /** 원래 홈에서 웍스 설치본을 가려야 할 종류다. 빈 선택도 포함하고 구판에서는 생략한다. */
  fileKinds?: Exclude<AssetKind, "hook">[];
  /** 기본 설정을 쓰는 대화도 현재 유효한 웍스 짝훅 이름을 전한다. 구판에서는 생략한다. */
  activeHookIds?: string[];
  /** 설치 프로필에서 확인할 활성 웍스 훅의 이벤트다. 개별 실행의 필수 여부와 구분한다. */
  profileEvents?: string[];
  /** 실행기로 1회 전달할 묶음이다. 환경 변수와 자격 파일에 저장하지 않는다. */
  files?: import("../apps/session-assets.js").PreparedAppAsset[];
  /** 코덱스에는 지금 읽을 수 있는 스킬 이름만 안내한다. */
  skills?: string[];
}
export type AssetSelection = Partial<Record<"hooks" | "guards" | "skills" | "subagents" | "commands" | "apps" | "tools", string[]>>;
export type Exclusion = SessionAsset & { reason: "unsupported" | "unapproved" | "not_selected" | "paired_hook" | "changed" | "disconnected" };
export interface SessionAssetChoice { active: SessionAsset[]; excluded: Exclusion[] }

export function checkSessionBinding(expected: SessionBinding, actual: SessionBinding): boolean {
  return (["workspaceId", "sessionId", "memberId", "runId", "revision", "harness"] as const)
    .every(k => typeof actual[k] === "string" && actual[k].length > 0 && actual[k] === expected[k]);
}

export const sameSessionAsset = (a: SessionAsset, b: SessionAsset) =>
  a.id === b.id && a.kind === b.kind && a.source === b.source && a.version === b.version
  && a.event === b.event && a.pairedHook === b.pairedHook && a.approved === b.approved;

/** 같은 원본인가. 고른 것이 없는 대화는 지금의 훅을 따르므로 판은 비교하지 않는다. */
export const sameItem = (a: SessionAsset, b: SessionAsset) =>
  a.id === b.id && a.kind === b.kind && a.source === b.source && a.event === b.event;

const keys = { hook: "hooks", skill: "skills", command: "commands", subagent: "subagents" } as const;

/** 새 대화로 넘길 때 이전 원본·판 중 지금도 보이는 것만 다시 선택한다. 같은 이름의 다른 원본은 대신 쓰지 않는다. */
export function inheritedSessionAssets(input: {
  previous: { selection: AssetSelection; active: readonly SessionAsset[] };
  visible: readonly SessionAsset[];
  catalog: readonly SessionAsset[];
  requested: AssetSelection;
  harness: string;
}): { selection: AssetSelection; applied: SessionAssetChoice } {
  const { previous, visible, requested, catalog, harness } = input;
  const selection = { ...requested };
  const eligible = previous.active.filter(item => visible.some(a => sameSessionAsset(a, item))
    && catalog.some(a => sameSessionAsset(a, item)));
  const required = previous.active.filter(a => a.required);
  const fullName = (a: SessionAsset) => a.source + "/" + a.id;
  for (const kind of Object.keys(keys) as AssetKind[]) {
    const key = keys[kind];
    if (kind !== "hook" && previous.selection[key] === undefined) continue;
    const candidates = eligible.filter(a => a.kind === kind);
    const asked = requested[key];
    selection[key] = asked ? asked.map(name => {
      const match = candidates.filter(a => a.id === name || fullName(a) === name);
      if (match.length !== 1) throw new Error("처음 고른 항목의 출처와 판을 확인해 주세요.");
      return fullName(match[0]);
    }) : candidates.map(fullName);
  }
  const retained = catalog.map(a => required.some(b => sameSessionAsset(a, b)) ? { ...a, required: true } : a);
  const applied = chooseSessionAssets({ catalog: retained, harness, selection });
  if (required.some(a => !applied.active.some(b => sameSessionAsset(a, b))))
    throw new Error("새 실행 도구로 필수 검사를 이어갈 수 없습니다.");
  for (const asset of visible) {
    if (supportsSessionAsset(asset, harness) || applied.excluded.some(a => sameSessionAsset(a, asset))) continue;
    applied.excluded.push({ ...asset, reason: "unsupported" });
  }
  return { selection, applied };
}
// kit/setup/user-install.mjs의 CODEX_RUNNER_EVENTS. PermissionRequest는 Notification으로 전달된다.
const codexEvents = new Set(["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse",
  "Stop", "SubagentStop", "PreCompact", "PostCompact", "Notification"]);
// 대화별로 나눌 수 없는 하네스에서는 컴퓨터에 설치한 키트가 훅을 실행한다. kit/hooks/harness-registry.mjs의 events와 같아야 한다.
const installedEvents: Readonly<Record<string, readonly string[]>> = {
  opencode: ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "PreCompact", "PostCompact"],
  antigravity: ["SessionStart", "PreToolUse", "PostToolUse", "Stop"],
  grok: ["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop", "Notification", "PreCompact", "PostCompact"],
  cursor: ["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop", "PreCompact"],
};
/** 세션별 자격·훅·파일을 모두 격리하는 실행기만 명시적 선택을 받는다. */
export function supportsSessionIsolation(harness:string):harness is "claude"|"codex" {
  return harness==="claude" || harness==="codex";
}
/** 대화의 안내문과 담당 에이전트의 글을 첫 요청에 싣는 훅. */
export const AGENT_TEXT_HOOK = "project-agents-inject";
/** 훅이 준 글을 대화에 싣는 하네스인가. 나머지는 설치할 때 쓴 파일만 읽고 훅의 글은 버린다. */
export const readsHookText = (harness:string):boolean => ["claude","codex","cursor"].includes(harness);
/** 그 훅이 한 번에 싣는 글자 수. kit/hooks/examples/project-agents-inject.org-hook.mjs 의 MAX_INJECT 와 같다. */
export const hookTextRoom = (harness:string):number => ["claude","cursor"].includes(harness) ? 8300 : 24*1024;
export const sessionIsolationReason = "이 실행 도구에서는 대화별 스킬과 짝훅을 구분할 수 없습니다. 클로드나 코덱스로 열어 주세요.";
export function sessionAssetSupport(harness:string) {
  return supportsSessionIsolation(harness) ? {assets_editable:true} : {assets_editable:false,assets_reason:sessionIsolationReason};
}
export function supportsSessionAsset(a: SessionAsset, harness: string): boolean {
  if (a.harness !== "all" && a.harness !== harness) return false;
  if (a.kind === "hook" && !a.event) return false;
  if (harness === "claude") return true;
  if (harness === "codex") return a.kind === "skill" || (a.kind === "hook" && codexEvents.has(a.event!));
  return a.kind === "hook" && !!installedEvents[harness]?.includes(a.event!);
}

// 관리 도구에서 짝훅으로 지정할 수 있는 것은 웍스 훅이다. 허용받은 앱 훅도 이를 대신하지 못한다.
// 이번 대화에서 실제로 불러올 파일의 짝훅만 필수로 둔다. 다른 대화와 공유하는 원본은 변경하지 않는다.
export function protectPairedAssets(assets: readonly SessionAsset[]): SessionAsset[] {
  const pairs = new Set(assets.flatMap(a => a.kind !== "hook" && a.pairedHook ? [a.pairedHook] : []));
  return assets.map(a => !a.required && a.kind === "hook" && a.source === "workspace" && pairs.has(a.id)
    ? { ...a, required: true } : a);
}

export const pairedHookIds = (assets: readonly SessionAsset[]) =>
  new Set(assets.filter(a => a.kind === "hook" && a.source === "workspace").map(a => a.id));

/** 새 대화와 열린 대화에서 명시한 선택이 빠지면 시작 전에 알린다.
 * 기존 대화 복귀는 inheritedSessionAssets가 이전 배정과 변경 사유를 보존한다. */
export function chosenForLaunch(input:Parameters<typeof chooseSessionAssets>[0]):SessionAssetChoice {
  if (!supportsSessionIsolation(input.harness) && Object.keys(input.selection).length) throw new Error(sessionIsolationReason);
  const chosen=chooseSessionAssets(input);
  for(const item of chosen.excluded) {
    if(item.reason==="not_selected") continue;
    const asked=input.selection[keys[item.kind]];
    if(asked?.some(name=>name===item.id || name===item.source+"/"+item.id)) {
      throw new Error("이 실행 도구에서는 선택한 항목을 적용할 수 없습니다. 지원되는 항목을 선택해 주세요.");
    }
  }
  return chosen;
}

export function chooseSessionAssets(input: {
  harness: string;
  catalog: readonly SessionAsset[];
  selection: AssetSelection;
}): SessionAssetChoice {
  const { harness, catalog, selection } = input;
  const chosen = (kind: AssetKind, names: string[] | undefined) => {
    if (!names) return null;
    const found = new Set<SessionAsset>();
    for (const name of names) {
      const matches = catalog.filter(a => a.kind === kind && (a.id === name || a.source + "/" + a.id === name));
      if (matches.length !== 1) throw new Error("선택한 항목이 없거나 출처가 여럿입니다. 공개 범위와 이름을 확인해 주세요.");
      found.add(matches[0]);
    }
    return found;
  };
  const byKind = new Map((Object.keys(keys) as AssetKind[]).map(kind => [kind, chosen(kind, selection[keys[kind]])]));
  const guards = chosen("hook", selection.guards);
  const active: SessionAsset[] = [], excluded: Exclusion[] = [];
  for (const a of catalog) {
    const mandatory = !!a.required || !!guards?.has(a);
    const selected = byKind.get(a.kind);
    const appHook = a.kind === "hook" && a.source.startsWith("app:");
    const reason = selected && !selected.has(a) ? "not_selected"
      : appHook && (!a.approved || mandatory) ? "unapproved"
      : appHook && (!selected || !selection.apps?.includes(a.source.slice(4))) ? "not_selected"
      : !supportsSessionAsset(a, harness) ? "unsupported" : null;
    if (reason && mandatory) throw new Error("필수 검사를 실행할 수 없습니다. 담당과 실행 도구의 설정을 확인해 주세요.");
    if (reason) excluded.push({ ...a, reason });
    else active.push(mandatory ? { ...a, required: true } : a);
  }
  const hooks = pairedHookIds(active);
  return { active: protectPairedAssets(active.filter(a => {
    if (!a.pairedHook || hooks.has(a.pairedHook)) return true;
    if (a.required) throw new Error("필수 절차에 필요한 검사를 실행할 수 없습니다.");
    excluded.push({ ...a, reason: "paired_hook" });
    return false;
  })), excluded };
}
