// AI 가 읽을 자료(#5244) — DB 를 못 읽을 때. 시각 · 멘션이 실제로 실리는 자리는 src/org/distill/distill-reading.pg-test.mjs 가 잰다.
import test from "node:test";
import assert from "node:assert/strict";
import { itemsPool } from "../db/client.js";
import { namedSources, readableSources, withReading } from "./source-reading.js";

const pool = itemsPool as unknown as { query: unknown };
const slack = (title: string | null, body_md: string): Record<string, unknown> => ({ kind: "slack", title, body_md, occurred_at: new Date("2026-12-22T15:30:00Z") });

test("이름과 시간대를 못 읽어도 자료는 나간다 — 글에 적힌 이름은 그대로 쓰고, 모르는 사람은 모른다고 적고, 다음에 다시 읽는다", async () => {
  let asked = 0, down = true;
  pool.query = async (sql: string) => {
    if (!/author_name/.test(sql)) throw new Error("DB 멈춤");
    asked++;
    if (down) throw new Error("조회 시간 초과");
    return { rows: [{ id: "U8", name: "팔팔이" }] };
  };
  const rows = [slack("<@U9> 확인", "<@U8> 님"), slack(null, "<@U9|구구> 님")];
  const [issue] = await readableSources([{ ...rows[0], kind: "linear_issue" }, slack("부른 사람 없음", "글")]);
  assert.deepEqual([asked, issue!.title], [0, "<@U9> 확인"], "슬랙 글이 아니면 바꾸지 않고, 부른 사람이 없으면 이름표를 읽지 않는다");
  assert.deepEqual((await readableSources(rows)).map((r) => [r.when, r.title, r.body_md]), [
    ["2026-12-23 00:30 (Asia/Seoul)", "@구구 확인", "@멘션된 사람(이름 모름 · U8) 님"],
    ["2026-12-23 00:30 (Asia/Seoul)", null, "@구구 님"],
  ]);
  assert.deepEqual((await withReading({ ...rows[0], parent: null, replies: [rows[1]] })).mentions, { U9: "구구", U8: null });
  down = false;
  assert.equal((await readableSources(rows))[0]!.body_md, "@팔팔이 님");
  assert.equal(asked, 3, "실패는 기억하지 않는다");
  await readableSources(rows);
  assert.deepEqual(await namedSources([{ kind: "slack", title: null, body: "<@U8> 님" }], "body"), [{ kind: "slack", title: null, body: "@팔팔이 님" }]);
  assert.equal(asked, 3, "읽은 이름표는 다시 쓴다");
});
