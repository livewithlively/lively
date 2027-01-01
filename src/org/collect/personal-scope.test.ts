import test from "node:test";
import assert from "node:assert/strict";
import type { UnitRow } from "./unit-store.js";
import { personalCandidates, roomChoices, validSelection } from "./personal-scope.js";

const since = new Date("2026-12-01T00:00:00Z");
const me = { member_id:"ME", active:true, verified:true, ai:true, seen_via:["chatgpt"], seen_at:since.toISOString() };
function row(overrides: Record<string, unknown> = {}): UnitRow {
  return { app:"slack", id:1, ref:"C000001", instance:"T00001", route:"member_ai", state:"candidate", name:"기획",
    kind:"channel", visibility:"all", members:[me], ...overrides } as unknown as UnitRow;
}
const choices = (rows: UnitRow[]) => roomChoices(rows, "ME", "chatgpt", since);
const ok = [row(), row({ id:2, ref:"G000002", name:"지원", kind:"private_channel" })];

test("본인 계정으로 읽은 채널만 공개 범위와 함께 표시한다", () => {
  assert.deepEqual(choices(ok).map(r => [r.id,r.name,r.private]), [[1,"기획",false],[2,"지원",true]]);
  for (const override of [{ app:"notion" }, { route:"collector" }, { state:"excluded" }, { kind:"dm" },
    { kind:"group_dm" }, { ref:"D000001" }, { name:"" }, { name:" #liv-2C5F19bd " },
    { visibility:"me",owner_member:"ANOTHER" }, { members:[] }])
    assert.deepEqual(choices([row(override)]), []);
  for (const m of [{member_id:"ANOTHER"},{active:false},{verified:false},{ai:false},{seen_via:["claude"]},
    {seen_at:new Date(+since - 1).toISOString()},{seen_at:""}])
    assert.deepEqual(choices([row({members:[{...me,...m}]})]), []);
});
test("확인하지 않은 번호와 중복, 채널이나 회사, 공개 여부, 이름이 바뀐 선택을 거절한다", () => {
  const shown=choices(ok);
  for (const ids of [null,[],[0],["1"],[true],[2,2],[1,3],[2,1,3]])
    assert.equal(validSelection(ids,shown,shown),false);
  for (const ids of [[1],[2],[2,1]]) assert.equal(validSelection(ids,shown,shown),true);
  for (const change of [{name:"영업"},{kind:"private_channel"},{ref:"C000009"},{instance:"T00002"},{members:[]}])
    assert.equal(validSelection([1],shown,choices([row(change)])),false);
});
test("두 AI의 같은 채널도 선택한 계정만 읽는다", () => {
  const u=row({owner_member:"ME",visibility:"me",members:[{...me,seen_via:["claude","chatgpt"]},{...me,member_id:"OTHER"}]});
  const scoped=personalCandidates(u,"chatgpt");
  assert.deepEqual(scoped.members[0].seen_via,["chatgpt"]);
  assert.equal(scoped.members[0].ai,true);
  assert.equal(scoped.members[1].ai,false);
  assert.equal(personalCandidates({...u,visibility:"all"},"chatgpt").members[0].ai,false);
  assert.equal(personalCandidates(row(),"claude").members[0].ai,false);
  assert.equal(u.members[0].seen_via.length,2);
});
