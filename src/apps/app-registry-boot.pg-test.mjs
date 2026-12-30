// 준비 응답만으로는 기본 앱을 실제로 등록했는지 알 수 없다. 시딩은 부팅을 막지 않는 단계다.
// 공유 시험 서버에 역할을 만들지 않도록 단일 웍스로 첫 기동한다. 예약·외부 계정은 쓰지 않는다.
import "../../scripts/test-apps-root.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { withProductGateway } from "./product-test-gateway.mjs";

test("빈 DB에 게이트웨이를 직접 띄우면 필수·기본·선택 앱의 설치 상태가 맞는다", async () => {
  await withProductGateway(async ({ client }) => {
    const { rows } = await client.query("SELECT id,source,status,enabled FROM org_app");
    const on = ["learn", "sources", "agent-record", "agile", "connect", "browser", "projects", "company-brain", "dashboard"];
    const off = ["builder", "passwords", "previews"];
    assert.deepEqual(rows.filter(row => row.id !== "previews" && !row.source.product).map(row => row.id).sort(),
      ["agent-record","browser","builder","company-brain","connect","dashboard","learn","projects"]);
    assert.equal(rows.filter(row => row.id !== "previews" && !row.source.product && row.enabled).length, 7);
    for (const id of [...on, ...off]) {
      const app = rows.find(row => row.id === id);
      assert.equal(app?.source.kind, "builtin", id);
      assert.equal(app.status, "active", id);
      assert.equal(app.enabled, on.includes(id), id);
    }
    assert.ok(!rows.some(row => row.id === "deck-edit"));
  });
});
