// lib/model-menu.ts — 그 컴퓨터의 AI 가 실제로 고를 수 있는 모델을 카탈로그 하네스에 입힌다(#5962).
//
//  원준 2026-12-06 «맥미니 기준 또 안뜬다 6.2sol». 모델 칸은 서버 카탈로그(손으로 적는 표)를 그대로 그렸는데, 새 모델은 codex 를
//   올리지 않아도 OpenAI 서버가 내려준다. 서버가 config 에 그 컴퓨터의 목록을 함께 준다 — 노드는 nodes[].models(노드가 보고),
//   중앙은 central.models(내 홈의 codex 캐시). 없으면(구 게이트웨이 · 구 노드 · codex 를 안 켠 홈) 카탈로그 그대로다.
//   카탈로그에는 버전을 뺀 이름(gpt-sol)이 적혀 있고, 목록이 있으면 거기서 같은 계열의 가장 새 버전이 기본값이 된다(#6830).
//  ⚠ 서버 src/terminal/harness-models.ts withModelMenu · src/node/model-line.ts newestModel 과 **같은 규칙**이다 — scripts/model-menu.test.mjs 가
//   두 쪽을 같은 표로 돌린다.

export interface ModelMenu { models: string[]; efforts: Record<string, string[]> }
export type ModelMenus = Record<string, ModelMenu>;

/** 이름을 계열과 버전으로 가른다 — gpt-6.2-sol 은 gpt-sol 과 [6, 2]. */
function splitModel(name: string): { line: string; version: number[] } {
  const line: string[] = [], version: number[] = [];
  for (const part of name.split('-')) {
    if (/^v?\d{1,3}(\.\d+)*$/.test(part)) version.push(...part.replace('v', '').split('.').map(Number));
    else line.push(part);
  }
  return { line: line.join('-'), version };
}
/** 쓸 모델 — 목록에 있으면 그대로, 없으면 같은 계열에서 버전이 가장 높은 것. 같은 계열이 없으면 버전이 든 이름은 그대로, 계열 이름은 빈 글이다. */
export function newestModel(want: string, names: readonly string[]): string {
  if (names.includes(want)) return want;
  const { line, version } = splitModel(want);
  let best = version.length ? want : '', top: number[] | null = null;
  for (const name of names) {
    const m = splitModel(name);
    if (m.line !== line) continue;
    let d = top ? 0 : 1;
    for (let i = 0; top && !d && i < Math.max(top.length, m.version.length); i++) d = (m.version[i] ?? 0) - (top[i] ?? 0);
    if (d > 0) { best = name; top = m.version; }
  }
  return best;
}

/** 그 모델이 받는 강도. 그 버전을 표가 모르면 같은 계열의 것이다. 둘 다 모르면 undefined(거르지 않는다). */
export function modelEfforts(table: Record<string, string[]> | undefined, model: string): string[] | undefined {
  return table?.[model] ?? table?.[splitModel(model).line];
}

/** `--model` 선택지를 그 컴퓨터의 목록으로 바꾸고(빈 값 '' 은 맨 앞에), 기본값은 거기서 고른다. 강도 표는 그 목록이 아는 모델만 덮는다. 메뉴가 없으면 그대로. */
export function withModelMenu<F extends { name: string; choices?: string[]; default?: string }, H extends { flags: F[]; effortsByModel?: Record<string, string[]> }>(
  h: H, menu: ModelMenu | null | undefined,
): H {
  if (!menu || !Array.isArray(menu.models) || !menu.models.length || !h.flags.some((f) => f.name === '--model' && Array.isArray(f.choices))) return h;
  return {
    ...h,
    flags: h.flags.map((f) => (f.name === '--model' && Array.isArray(f.choices) ? { ...f, choices: ['', ...menu.models], ...(f.default ? { default: newestModel(f.default, menu.models) } : {}) } : f)),
    effortsByModel: { ...(h.effortsByModel || {}), ...(menu.efforts || {}) },
  };
}

/** 그 컴퓨터(노드 id · '' = 중앙)의 그 하네스 메뉴 — 없으면 null. */
export function menuAt(
  nodes: ReadonlyArray<{ id: string; models?: ModelMenus | null }>, central: ModelMenus | null | undefined, nodeId: string, harness: string,
): ModelMenu | null {
  const menus = nodeId ? nodes.find((n) => n.id === nodeId)?.models : central;
  return (menus && menus[harness]) || null;
}
