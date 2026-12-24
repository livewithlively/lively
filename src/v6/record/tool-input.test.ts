// 규칙이 걸린 도구의 입력이 그 도구의 꼴인가(#6818) — 셸에서 부르는 REST 는 본문이 그대로 처리기까지 간다. 규칙은 true 를 보는데 처리기는 1 도 참으로 읽는다.
//  이게 틀리면: 에이전트가 enabled: 1 로 확인 없이 외부 도구 서버를 켜거나, apply: "true" 로 사람들의 작업 폴더를 지운다. 반대로 넓게 막으면 화면이 보내는 보통의 요청이 막힌다.
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { shapeRefusal } from "./tool-input.js";

const SHAPE = {
  name: z.string(), enabled: z.boolean().optional(), id: z.number().int().positive().optional(), config: z.record(z.any()).optional(), members: z.array(z.string()).optional(),
  kind: z.enum(["a", "b"]).optional(), note: z.string().nullable().optional(),
};
const no = (args: unknown, want: RegExp): void => { const r = shapeRefusal(SHAPE, args); assert.equal(typeof r, "string", `${JSON.stringify(args)} 을(를) 받았다`); assert.match(String(r), want); };
const yes = (args: unknown): void => assert.equal(shapeRefusal(SHAPE, args), null, JSON.stringify(args));

test("★ 참 · 거짓 칸에 참으로 읽힐 다른 값을 넣으면 받지 않는다", () => {
  for (const v of [1, "true", "1", {}, [], [true]]) no({ name: "x", enabled: v }, /enabled/);
  yes({ name: "x", enabled: true }); yes({ name: "x", enabled: false });
});
test("★ 번호 · 묶음 · 목록 · 고르는 값도 그 종류일 때만 받는다", () => {
  for (const [k, v] of [["id", "3"], ["id", 0], ["id", 1.5], ["id", [3]], ["config", "{\"token_source\":\"member:u2\"}"], ["config", 3], ["members", "u1"], ["members", [1]], ["kind", "c"], ["name", ["x"]]] as const) no({ name: "x", [k]: v }, new RegExp(k));
  yes({ name: "x", id: 3, config: { a: 1 }, members: ["u1"], kind: "a" });
});
test("★ 도구에 없는 칸이 섞이면 받지 않는다 — 규칙이 모르는 칸을 처리기가 읽을 수 있다", () => {
  no({ name: "x", Enabled: true }, /Enabled/); no({ name: "x", constructor: 1 }, /constructor/); no(JSON.parse('{"name":"x","__proto__":{"enabled":true}}'), /__proto__/);
});
test("빈 칸(null)은 없어도 되는 칸이면 받는다 — REST 의 해석기가 적지 않은 칸을 null 로 싣는다", () => {
  yes({ name: "x", enabled: null, id: null, note: null }); no({ name: null }, /name/);
});
test("빠진 칸은 그 도구가 제 말로 거절한다 · 읽지 못한 호출은 규칙이 거절한다 · 묶음이 아닌 입력은 받지 않는다", () => {
  yes({}); yes({ enabled: undefined }); assert.equal(shapeRefusal(SHAPE, undefined), null); assert.equal(shapeRefusal(SHAPE, null), null);
  for (const v of [[], ["name"], "name", 3, true]) no(v, /입력을 읽지 못했습니다/);
});
