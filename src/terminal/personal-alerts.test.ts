import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultRule, readSuggestion, ruleCommand } from "./personal-alerts.js";

test("명령 전체가 일치해야 내 알림이 바뀐다", () => {
  assert.deepEqual(ruleCommand("알림 켜기"), { rule: defaultRule });
  assert.deepEqual(ruleCommand("알림 설정   담당자가 없으면 알려줘"), { rule: "담당자가 없으면 알려줘" });
  assert.deepEqual(ruleCommand("알림 끄기"), { rule: null });
  assert.deepEqual(ruleCommand("알림 확인"), { show: true });
  assert.equal(ruleCommand("어제 민수가 알림 끄기라고 썼어"), null);
  assert.ok(ruleCommand("알림 설정")?.error);
  assert.ok(ruleCommand("알림 설정 " + "a".repeat(401))?.error);
});
test("확인한 새 대화만 근거로 붙이고 예전 일과 없는 출처는 제안하지 않는다", () => {
  const rows = [{ id: 32, room: "제품", at: "2027-01-01 12:00", body: "금요일에 공개" },
    { id: 33, room: "홍보", at: "2027-01-01 13:00", body: "목요일에 공개한다고 올렸어요" }];
  const suggestion = (sources: number[]) => JSON.stringify({ issue: "공개일이 달라요.", next: "안내를 확인하세요.", sources });
  for (const s of [suggestion([32]), suggestion([33, 40]), "null", "없음", "{}", suggestion([])])
    assert.equal(readSuggestion(s, rows, 32), null);
  const result = readSuggestion(suggestion([33, 32, 32]), rows, 32);
  assert.deepEqual(result?.ids, [32, 33]);
  assert.match(result!.text, /금요일에 공개/);
  assert.match(result!.text, /목요일에 공개/);
});
