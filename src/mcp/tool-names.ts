// 도구의 옛 이름(#6744) — 이름을 바꾼 도구는 옛 이름을 capability 의 formerly 에 적는다. 등록부가 여기 걸고(capabilities/index), 이름이 들어오거나 저장된 이름을 읽는 자리가 여기 묻는다.
//  도구 목록에는 새 이름만 나온다. 옛 이름으로 부르거나, 옛 이름으로 적어 둔 설정(켜고 끔 · 금지 · 에이전트의 손발 · 앱의 동의)도 그대로 듣는다.
//  저장된 이름은 고치지 않는다 — 옛 버전으로 되돌려도 그 설정이 그대로 듣게.
const current = new Map<string, string>();
const former = new Map<string, readonly string[]>();

export function addFormerNames(name: string, formerly: readonly string[]): void {
  former.set(name, formerly);
  for (const old of formerly) current.set(old, name);
}

/** 없앤 도구(#6933) — 믿음과 원칙은 에이전트의 기억으로 모았다. 저장된 설정에 남은 이름은 읽을 때 건너뛰고, 다시 저장할 때 뺀다. */
const REMOVED: ReadonlySet<string> = new Set(["belief_propose", "belief_evidence_add", "belief_evidence_mark", "principle_propose"]);
export const isRemovedTool = (name: unknown): boolean => typeof name === "string" && REMOVED.has(name.trim());

/** 지금 이름. 바뀐 적 없는 이름은 그대로다. */
export const currentToolName = (name: string): string => current.get(name) ?? name;
/** 그 도구의 지금 이름과 옛 이름 전부. */
export const allNamesOf = (name: string): readonly string[] => { const now = currentToolName(name); return [now, ...(former.get(now) ?? [])]; };
/** 이름 목록에 그 도구가 있나 — 어느 이름으로 적혔든. */
export const namesTool = (list: readonly string[], name: string): boolean => allNamesOf(name).some((n) => list.includes(n));

/** 이름으로 적힌 설정 행 — 지금 이름으로 읽는다. 옛 이름과 새 이름의 행이 함께 있으면 새 이름의 것이다(이름이 바뀐 뒤에 정한 값). */
export function byCurrentName<R>(rows: readonly R[], nameOf: (r: R) => string, rename: (r: R, name: string) => R): R[] {
  const has = new Set(rows.map(nameOf));
  return rows.flatMap((r) => { const was = nameOf(r), now = currentToolName(was); return was === now ? [r] : has.has(now) ? [] : [rename(r, now)]; });
}

/** MCP 요청 본문(하나 또는 묶음)에서 옛 이름으로 부른 도구를 지금 이름으로 바꾼다. */
export function useCurrentNames(body: unknown): void {
  for (const m of Array.isArray(body) ? body : [body]) {
    const p = (m as { method?: unknown; params?: { name?: unknown } } | null)?.method === "tools/call" ? (m as { params?: { name?: unknown } }).params : null;
    if (p && typeof p.name === "string") p.name = currentToolName(p.name);
  }
}
