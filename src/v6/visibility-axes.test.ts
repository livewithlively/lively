import assert from "node:assert/strict";
import { test } from "node:test";
import { itemsPool } from "../db/client.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { axisOn, invalidateVisAxes } from "./visibility-axes.js";

test("자료 공개범위는 요청한 워크스페이스의 값으로 판정한다", async () => {
  const query = itemsPool.query;
  const a = { id: "test-axes-a", slug: "test-axes-a" };
  const b = { id: "test-axes-b", slug: "test-axes-b" };
  itemsPool.query = (async () => ({ rows: [{ visibility_axes: { source: currentTenant()?.id === b.id } }] })) as unknown as typeof itemsPool.query;
  try {
    assert.equal(await withTenant(a, () => axisOn("source")), false);
    assert.equal(await withTenant(b, () => axisOn("source")), true);
    assert.equal(await withTenant(a, () => axisOn("source")), false);
  } finally {
    itemsPool.query = query;
    withTenant(a, invalidateVisAxes);
    withTenant(b, invalidateVisAxes);
  }
});
