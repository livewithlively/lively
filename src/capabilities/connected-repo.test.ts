import { test } from "node:test";
import assert from "node:assert/strict";
import { domainmapCrudCapabilities } from "./domainmap-crud.js";
import { z } from "zod";

test("저장소 생성의 웹 입력이 스키마를 통과해도 도구에서 소스를 지정할 수 없다", async () => {
  const create = domainmapCrudCapabilities.find(c => c.name === "repo_create")!;
  for (const field of [{ git_url: "https://github.com/person/test.git" }, { default_branch: "main" }]) {
    const input = z.object(create.input).parse({ name: "test", ...field });
    assert.deepEqual(input, { name: "test", ...field });
    await assert.rejects(async () => create.handler(input, { userId: "test" } as never, { source: "mcp" } as never), /사람.*웹/);
  }
});
