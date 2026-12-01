// 에이전트 실행(agent_key · routine — #5827)의 입력 표면 배선. 서비스 시험(service.test R1~R11)은 submitRun 을 곧장 부르므로,
//  앞단(MCP 입력 스키마 · REST 의 본문 고르기 · 앱 주소 /_lively/ai/runs 의 이름 목록)이 이 이름을 떨어뜨리면 초록인 채로
//  앱이 보낸 에이전트 실행이 «앱 실행» 으로 돈다(에이전트 설정 · 손발 · 기록 신원이 빠진다). 그 세 자리를 여기서 본다.
//  사양 엣지 표
//   K1 MCP 입력 — agent_key · routine 을 받는다(생략 가능) · 글이 아니면 거절 · 41자는 거절
//   K2 REST — /api/ui/ai-runs 본문의 agent_key · routine 이 핸들러 입력으로 간다(모르는 이름은 버린다 — 종전 그대로)
//   K3 앱 주소 — /_lively/ai/runs POST 의 agent_key · routine 이 app_ai_run 의 인자로 간다
import assert from "node:assert/strict";
import { z } from "zod";
import { aiRunCapabilities } from "../capabilities/ai-runs.js";
import { routeAppFrontApi } from "../apps/app-front-api.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };
const cap = aiRunCapabilities.find((c) => c.name === "app_ai_run");
assert.ok(cap, "app_ai_run 능력이 없다 — 시험 전제 붕괴");

t("K1 MCP 입력 — agent_key · routine 을 받는다 · 글이 아니면 · 41자면 거절", () => {
  const schema = z.object(cap!.input as z.ZodRawShape);
  const ok = schema.safeParse({ prompt: "x", agent_key: "raon", routine: "scrum" });
  assert.ok(ok.success, JSON.stringify(ok.error?.issues));
  assert.deepEqual([(ok.data as { agent_key?: string }).agent_key, (ok.data as { routine?: string }).routine], ["raon", "scrum"]);
  assert.ok(schema.safeParse({ prompt: "x" }).success, "생략은 받는다");
  for (const bad of [{ agent_key: 3 }, { routine: true }, { agent_key: "a".repeat(41) }]) assert.ok(!schema.safeParse({ prompt: "x", ...bad }).success, JSON.stringify(bad));
});

t("K2 REST — 본문의 agent_key · routine 이 핸들러 입력으로 간다(모르는 이름은 버린다)", () => {
  const mounts = cap!.expose!.rest as Array<{ parse?: (req: never) => unknown }>;
  const parse = mounts[0]!.parse!;
  const got = parse({ params: {}, query: {}, body: { prompt: "x", agent_key: "raon", routine: "scrum", unknown_field: 1 } } as never) as Record<string, unknown>;
  assert.equal(got.agent_key, "raon");
  assert.equal(got.routine, "scrum");
  assert.equal(got.unknown_field, undefined);
});

t("K3 앱 주소 — /_lively/ai/runs 의 agent_key · routine 이 app_ai_run 의 인자로 간다", () => {
  const r = routeAppFrontApi("POST", "/ai/runs", { prompt: "x", agent_key: "raon", routine: "scrum", label: "l" }) as { kind: string; name: string; args: Record<string, unknown> } | null;
  assert.ok(r && r.kind === "tool" && r.name === "app_ai_run", JSON.stringify(r));
  assert.equal(r!.args.agent_key, "raon");
  assert.equal(r!.args.routine, "scrum");
});

console.log(`agent-key-wiring: ${pass} passed`);
