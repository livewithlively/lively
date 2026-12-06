// lib/model-menu.ts — 그 컴퓨터의 AI 가 실제로 고를 수 있는 모델을 카탈로그 하네스에 입힌다(#5962).
//
//  원준 2026-12-06 «맥미니 기준 또 안뜬다 6.2sol». 모델 칸은 서버 카탈로그(손으로 적는 표)를 그대로 그렸는데, 새 모델은 codex 를
//   올리지 않아도 OpenAI 서버가 내려준다. 서버가 config 에 그 컴퓨터의 목록을 함께 준다 — 노드는 nodes[].models(노드가 보고),
//   중앙은 central.models(내 홈의 codex 캐시). 없으면(구 게이트웨이 · 구 노드 · codex 를 안 켠 홈) 카탈로그 그대로다.
//  ⚠ 서버 src/terminal/harness-models.ts withModelMenu 와 **같은 규칙**이다 — scripts/model-menu.test.mjs 가 두 쪽을 같은 표로 돌린다.

export interface ModelMenu { models: string[]; efforts: Record<string, string[]> }
export type ModelMenus = Record<string, ModelMenu>;

/** `--model` 선택지를 그 컴퓨터의 목록으로 바꾸고(빈 값 '' 은 맨 앞에), 강도 표는 그 목록이 아는 모델만 덮는다. 메뉴가 없으면 그대로. */
export function withModelMenu<F extends { name: string; choices?: string[] }, H extends { flags: F[]; effortsByModel?: Record<string, string[]> }>(
  h: H, menu: ModelMenu | null | undefined,
): H {
  if (!menu || !Array.isArray(menu.models) || !menu.models.length || !h.flags.some((f) => f.name === '--model' && Array.isArray(f.choices))) return h;
  return {
    ...h,
    flags: h.flags.map((f) => (f.name === '--model' && Array.isArray(f.choices) ? { ...f, choices: ['', ...menu.models] } : f)),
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
