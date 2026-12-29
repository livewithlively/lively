// 실제 파일 도우미 코드를 별도 프로세스에서 실행한다. 관리 프로그램과 구성원의 목록이 다르다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const top = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-guest-models-"));
test.after(() => fs.rmSync(top, { recursive: true, force: true }));
process.env.LIVELY_MEMBER_HOME_BASE = top;
process.env.LIVELY_GUEST_MEMBER = "kim";
process.env.CODEX_HOME = path.join(top, "manager");
const { guestModelPoll } = await import("./guest-ai.js");
const { readModelMenus } = await import("../terminal/harness-models.js");
const file = path.join(top, "box_kim", ".codex", "models_cache.json");
const local = path.join(top, "manager", "models_cache.json");
for (const f of [file, local]) fs.mkdirSync(path.dirname(f), { recursive: true });
const cache = (slug: string) => JSON.stringify({ identity: "private", models: [
  { visibility: "hide", slug: "internal" },
  { visibility: "list", slug, base_instructions: "private", supported_reasoning_levels: [{ effort: "high", description: "private" }] },
] });
fs.writeFileSync(local, cache("manager-model"));

const replies: string[] = [];
async function run<T>(who: string, js: string, input: unknown): Promise<T> {
  assert.equal(who, "box_kim");
  const out = execFileSync(process.execPath, ["-e", js], { input: JSON.stringify(input), encoding: "utf8" });
  replies.push(out);
  return JSON.parse(out);
}

test("분리된 공간은 관리 프로그램의 CODEX_HOME을 쓰지 않고 공개 모델과 강도만 보고한다", async () => {
  fs.writeFileSync(file, cache("gpt-6.3-astra"));
  const poll = guestModelPoll(run);
  assert.deepEqual(await poll(), { codex: { models: ["gpt-6.3-astra"], efforts: { "gpt-6.3-astra": ["high"] } } });
  assert.doesNotMatch(replies.at(-1)!, /private|internal/);
  assert.equal(await poll(), undefined);
  assert.deepEqual((await guestModelPoll(run)())?.codex?.models, ["gpt-6.3-astra"], "재연결하면 다시 보고한다");
});

test("아직 없는 목록의 생성, 변경, 삭제를 차례로 반영한다", async () => {
  fs.rmSync(file, { force: true });
  const poll = guestModelPoll(run);
  assert.equal(await poll(), undefined);
  fs.writeFileSync(file, cache("first"));
  assert.deepEqual((await poll())?.codex?.models, ["first"]);
  fs.writeFileSync(file, cache("second"));
  assert.deepEqual((await poll())?.codex?.models, ["second"]);
  fs.unlinkSync(file);
  assert.deepEqual(await poll(), {});
  assert.equal(await poll(), undefined);
});

test("쓰는 중이거나 도우미가 응답하지 않으면 지난 목록을 유지하고 다음에 다시 본다", async () => {
  let offline = false;
  const poll = guestModelPoll((who, js, input) => offline ? Promise.reject(new Error("unavailable")) : run(who, js, input));
  fs.writeFileSync(file, cache("before"));
  assert.deepEqual((await poll())?.codex?.models, ["before"]);
  fs.writeFileSync(file, "{");
  assert.equal(await poll(), undefined);
  fs.writeFileSync(file, cache("after"));
  offline = true;
  assert.equal(await poll(), undefined);
  offline = false;
  assert.deepEqual((await poll())?.codex?.models, ["after"]);
  fs.writeFileSync(file, JSON.stringify({ models: [{ visibility: "hide", slug: "after" }] }));
  assert.deepEqual(await poll(), {});
});

test("직접 실행에서는 기존 CODEX_HOME을 읽는다", async () => {
  const menus = await readModelMenus(f => fs.promises.readFile(f, "utf8"));
  assert.deepEqual(menus?.codex?.models, ["manager-model"]);
});
