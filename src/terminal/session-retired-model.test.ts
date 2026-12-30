// #6830 — 없어진 모델(gpt-5.6-sol)이 남은 세션과 대화를 여는 **실제 명령**. 가짜 tmux 가 받은 인자와 저장하는 설정을 본다(노드의 길이라 DB 가 없다).
//  codex 는 모델을 주지 않고 이으면 그 대화가 마지막에 쓴 모델로 뜬다. 그 모델이 없어졌으면 매 턴 실패한다(실측 2026-12-29 · 0.180.0).
//  지키는 것: 없어진 모델은 그 컴퓨터가 아는 같은 계열의 가장 새 것으로 열고 쓰던 강도를 지킨다. 지금도 쓰는 모델이면 명령을 바꾸지 않는다. 기록이나
//   목록을 못 읽어도 연다. 버전 없는 이름을 codex 에 넘기지 않는다. 컨테이너 안에서 뜨는 세션은 session-launch-model.test.ts 가 본다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { CreateInput } from "./catalog.js";
import type { LivelyUser } from "../context.js";

// 실제 사용자 홈과 tmux 를 건드리지 않는다. 환경을 읽는 모듈은 설정 후 가져온다. 구성원 홈의 경로에는 작은따옴표와 빈칸을 넣어 둔다(셸 한 줄에 들어간다).
const root = fs.mkdtempSync(path.join(os.tmpdir(), "retired-model-")), log = path.join(root, "argv"), members = path.join(root, "it's homes");
Object.assign(process.env, { HOME: root, TERMINAL_ROOT_SHARED: path.join(root, "shared"), TMUX_BIN: path.join(root, "tmux"), LIVELY_MULTIPROFILE: "0",
  LIVELY_MEMBER_HOME_BASE: members, LIVELY_PROFILES_ROOT: path.join(root, "profiles"), PATH: `${path.join(root, "tools")}:/usr/bin:/bin` });   // 깔려 있는 codex 를 부르지 않는다(새 홈의 첫 실행이 20초 넘게 걸린다)
for (const k of ["ITEMS_DATABASE_URL", "CODEX_HOME", "LIVELY_MEMBER_EXEC", "LIVELY_NODE_TOKEN"]) delete process.env[k];
fs.mkdirSync(process.env.TERMINAL_ROOT_SHARED!);
fs.writeFileSync(process.env.TMUX_BIN!, `#!/bin/sh\nfor a in "$@"; do if [ "$a" = new-session ]; then printf '%s\\0' "$@" > "${log}"; fi; done\n`, { mode: 0o755 });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { createSession } = await import("./sessions.js");
const { LAST_USE_TAIL, codexLastUse } = await import("./session-fork-copy.js");
const { memberHomes } = await import("../node/member-ai.js");
const { memberModelMenus } = await import("./member-model-menus.js");
const skip = process.platform === "win32", user = { userId: "test" } as LivelyUser;

// 기록의 줄 — 0.180.0 이 실제로 적은 꼴이다.
const line = (type: string, payload: object): string => JSON.stringify({ timestamp: "2026-12-29T06:54:22.000Z", ordinal: 8, type, payload });
const metaOf = (more: object): string => line("session_meta", { id: "x", cwd: "/w", cli_version: "0.180.0", ...more, base_instructions: { text: 'say {"model_provider":"none"}' } });
const meta = metaOf({ model_provider: "openai" });
const turn = (model: string, effort: string | null = "low"): string => line("turn_context", { turn_id: "t", cwd: "/w", model, effort });
const set = (model: string, effort = "low"): string => line("event_msg", { type: "thread_settings_applied", thread_settings: { model, reasoning_effort: effort } });
const NO_USE = { model: "", effort: "" };
/** 그 codex 가 지금 받아 둔 모델 목록. 이름이 없으면 목록도 없다. */
function knows(home: string, ...slugs: string[]): void {
  const file = path.join(home, "models_cache.json"); fs.mkdirSync(home, { recursive: true }); fs.rmSync(file, { force: true });
  if (slugs.length) fs.writeFileSync(file, JSON.stringify({ fetched_at: new Date().toISOString(), models: slugs.map((slug) => ({ slug, visibility: "list", supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max", ...(slug.endsWith("luna") ? [] : ["ultra"])].map((effort) => ({ effort })) })) }));
}
const host = path.join(root, ".codex"), NOW = ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna"];
knows(host, ...NOW);
let n = 0;
/** 그 홈에 대화 기록 하나를 두고 대화 id 를 돌려준다. */
function talk(lines: string[], home = path.join(root, ".codex"), id = `01a2c094-1b4a-7360-970a-${String(++n).padStart(12, "0")}`): string {
  const dir = path.join(home, "sessions", "2026", "12", "01"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `rollout-2026-12-01T09-00-00-${id}.jsonl`), lines.join("\n"));
  return id;
}
async function opened(input: Partial<CreateInput>) {
  fs.rmSync(log, { force: true }); await memberModelMenus(null, { fresh: true });   // 앞 시험이 남긴 기록과 목록을 이번 것으로 읽지 않는다
  const made = await createSession(user, { kind: "human", label: "시험", rootKey: "shared", subpath: "", harness: "codex", autoApprove: false, flags: {}, ...input } as CreateInput);
  const args = fs.readFileSync(log, "utf8").split("\0"), of = (k: string): string[] => args.flatMap((a, i) => (a === k ? [args[i + 1]!] : []));
  assert.ok(args.includes("codex"), "codex 로 뜨지 않았다");
  return { models: of("--model"), efforts: args.filter((a) => a.startsWith("model_reasoning_effort=")).map((a) => a.split("=")[1]), flags: made.flags,
    how: ["resume", "fork"].find((v) => input[v as "resume" | "fork"] && args.includes(v) && args[args.indexOf(v) + 1] === input[v as "resume" | "fork"]) ?? "new" };
}
const plain = (how: string) => ({ models: [], efforts: [], flags: {}, how });
const as = (model: string, effort: string, how: string) => ({ models: [model], efforts: effort ? [effort] : [], flags: { "--model": model, ...(effort ? { "--effort": effort } : {}) }, how });

test("R1 ★ 없어진 모델로 끝난 대화는 같은 계열의 가장 새 것으로 잇는다 — 쓰던 강도는 그대로다", { skip }, async () => {
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-5.6-sol", "xhigh")]) }), as("gpt-6.2-sol", "xhigh", "resume"));
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-6-sol"), turn("gpt-5.6-sol")]) }), as("gpt-6.2-sol", "low", "resume"), "도중에 없어진 모델로 바꾼 대화");
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-6-sol"), set("gpt-5.6-terra", "max")]) }), as("gpt-6.1-terra", "max", "resume"), "바꾸기만 하고 닫은 대화");
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-5.6-sol", null)]) }), as("gpt-6.2-sol", "", "resume"), "강도가 적히지 않은 기록");
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-5.6-sol", "minimal")]) }), as("gpt-6.2-sol", "", "resume"), "🔴 새 모델이 모르는 강도 때문에 열리지 않았다");
});
test("R2 · R3 ★ 지금도 쓰는 모델이면 명령을 바꾸지 않는다 — 터미널에서 바꾼 모델을 되돌리지 않는다", { skip }, async () => {
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-6-sol")]) }), plain("resume"));
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-5.6-sol"), turn("gpt-6-sol")]) }), plain("resume"), "🔴 사람이 고른 모델을 되돌렸다");
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-5.6-sol"), set("gpt-6.3-astra")]) }), plain("resume"), "🔴 바꾸고 닫은 모델을 되돌렸다");
});
test("R4 기록이 없거나 모델이 적혀 있지 않으면 종전과 같다. 쓰다 만 줄은 건너뛴다", { skip }, async () => {
  assert.deepEqual(await opened({ resume: "01a2c094-1b4a-7360-970a-ffffffffffff" }), plain("resume"));
  assert.deepEqual(await opened({ resume: talk([""]) }), plain("resume"));
  assert.deepEqual(await opened({ resume: talk([meta]) }), plain("resume"));
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-5.6-sol"), turn("gpt-6-sol").slice(0, 90)]) }), as("gpt-6.2-sol", "low", "resume"));
});
test("R5 ★ 그 컴퓨터의 목록에 옛 이름이 남아 있으면 건드리지 않는다. 목록을 모를 때도 그렇다 — 없어졌는지 알 수 없다", { skip }, async () => {
  try {
    knows(host, "gpt-6.2-sol", "gpt-5.6-sol"); assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-5.6-sol")]) }), plain("resume"));
    knows(host); assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-5.6-terra")]) }), plain("resume"));
  } finally { knows(host, ...NOW); }
});
test("R6 ★ 복제도 같다", { skip }, async () => {
  assert.deepEqual(await opened({ fork: talk([meta, turn("gpt-5.6-terra", "high")]) }), as("gpt-6.1-terra", "high", "fork"));
  assert.deepEqual(await opened({ fork: talk([meta, turn("gpt-6-sol")]) }), plain("fork"));
});
test("R7 · R8 ★ 버전 없는 이름과 없어진 버전은 그 컴퓨터가 아는 가장 새 것으로 뜨고, 그 이름을 저장한다", { skip }, async () => {
  assert.deepEqual(await opened({ flags: { "--model": "gpt-sol", "--effort": "medium" } }), as("gpt-6.2-sol", "medium", "new"));
  assert.deepEqual(await opened({ flags: { "--model": "gpt-5.6-sol" } }), as("gpt-6.2-sol", "", "new"));
  assert.deepEqual(await opened({ flags: { "--model": "gpt-5.6-terra", "--effort": "ultra" } }), as("gpt-6.1-terra", "ultra", "new"));
  assert.deepEqual(await opened({ flags: { "--model": "gpt-6.1-sol" } }), as("gpt-6.1-sol", "", "new"), "🔴 사람이 고른 버전을 바꿨다");
  await assert.rejects(opened({ flags: { "--model": "gpt-4-nope" } }), /허용 목록에 없습니다/, "처음 보는 이름은 종전처럼 거절한다");
  await assert.rejects(opened({ flags: { "--model": "gpt-luna", "--effort": "ultra" } }), /gpt-6-luna 모델은 ultra/, "그 모델이 받지 않는 강도");
});
test("R8-1 ★ 목록을 모르면 버전 없는 이름을 넘기지 않는다 — codex 가 제 기본 모델로 뜬다", { skip }, async () => {
  knows(host);
  try { assert.deepEqual(await opened({ flags: { "--model": "gpt-terra", "--effort": "high" } }), { models: [], efforts: ["high"], flags: { "--effort": "high" }, how: "new" }); } finally { knows(host, ...NOW); }
});
test("R8-2 ★ 목록이 없거나 묵었으면 codex 에게 묻고, 새것이면 묻지 않는다", { skip }, async () => {
  const tools = path.join(root, "tools"), asked = path.join(root, "asked"), list = path.join(root, "list.json"); fs.mkdirSync(tools, { recursive: true });
  knows(root, "gpt-7-terra"); fs.renameSync(path.join(root, "models_cache.json"), list);
  fs.writeFileSync(path.join(tools, "codex"), `#!/bin/sh\n[ "$*" = "debug models" ] || exit 0\necho x >> "${asked}"; cat "${list}"\n`, { mode: 0o755 });
  try {
    knows(host); assert.deepEqual((await opened({ flags: { "--model": "gpt-terra" } })).models, ["gpt-7-terra"]);
    assert.equal(fs.readFileSync(asked, "utf8"), "x\n");
    knows(host, ...NOW); assert.deepEqual((await opened({ flags: { "--model": "gpt-terra" } })).models, ["gpt-6.1-terra"]);
    assert.equal(fs.readFileSync(asked, "utf8"), "x\n", "🔴 아는데도 물었다");
  } finally { fs.rmSync(tools, { recursive: true }); knows(host, ...NOW); }
});
test("R9 이어 열면서 모델을 정했으면 정한 것으로 뜬다", { skip }, async () => {
  const resume = talk([meta, turn("gpt-5.6-sol")]);
  assert.deepEqual(await opened({ resume, flags: { "--model": "gpt-6.1-sol", "--effort": "high" } }), as("gpt-6.1-sol", "high", "resume"));
});
test("R10 마지막 턴이 길어도 보는 만큼 안이면 찾는다(경계)", { skip }, async () => {
  const head = turn("gpt-5.6-sol") + "\n", fill = (size: number): string => "x".repeat(size - Buffer.byteLength(head));
  assert.deepEqual(await codexLastUse(user, null, true, talk([meta, head + fill(LAST_USE_TAIL)])), { model: "gpt-5.6-sol", effort: "low" });
  assert.deepEqual(await codexLastUse(user, null, true, talk([meta, head + fill(LAST_USE_TAIL + 1)])), NO_USE);
});
test("R11 도구 출력에 적힌 옛 모델의 줄에 속지 않는다", { skip }, async () => {
  const said = line("response_item", { type: "function_call_output", call_id: "c", output: turn("gpt-5.6-sol") }), nested = line("event_msg", { type: "x", item: JSON.parse(turn("gpt-5.6-sol")) });
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-6-sol"), said, nested]) }), plain("resume"));
});
test("R12 ★ 계정이 나뉜 곳은 그 사람 자리에서 셸 한 줄로 읽는다 — 답이 같고, 이름의 꼬리만 같은 대화는 읽지 않는다", { skip }, async () => {
  const relay = path.join(root, "relay"), seen = path.join(root, "relay-user"), hacked = path.join(root, "hacked"), box = path.join(members, "box_kim"), home = path.join(box, ".codex");
  const old = talk([meta, turn("gpt-6-sol"), turn("gpt-5.6-sol", "high"), turn("x").slice(0, 80)], home), now = talk([meta, turn("gpt-5.6-sol"), set("gpt-6-sol", "max")], home), empty = talk([meta], home);
  const tail = talk([meta, turn("gpt-5.6-sol")], home, "ff-01a2c094-1b4a-7360-970a-eeeeeeeeeeee").slice(3), mine = talk([meta, turn("gpt-5.6-sol")]);
  // 그 홈은 그 사람의 계정으로만 열린다 — 중계가 도는 동안만 열어 둔다.
  fs.writeFileSync(relay, `#!/bin/sh\nprintf %s "$1" > "${seen}"; shift 2; chmod 700 "${box}"; "$@"; r=$?; chmod 000 "${box}"; exit $r\n`, { mode: 0o755 });
  process.env.LIVELY_MEMBER_EXEC = relay; fs.chmodSync(box, 0o000);
  const read = (id: string) => codexLastUse(user, "box_kim", undefined, id);
  try {
    assert.deepEqual(await read(old), { model: "gpt-5.6-sol", effort: "high" }, "🔴 그 사람의 계정으로 읽지 않았거나 쓰다 만 줄에 막혔다");
    assert.equal(fs.readFileSync(seen, "utf8"), "box_kim");
    assert.deepEqual(await read(now), { model: "gpt-6-sol", effort: "max" });
    assert.deepEqual(await read(empty), NO_USE);
    assert.deepEqual(await read(tail), NO_USE, "🔴 꼬리만 같은 다른 대화를 읽었다");
    assert.deepEqual(await read(mine), NO_USE, "🔴 서버 자신의 자리를 그 사람의 것으로 읽었다");
    assert.deepEqual(await read(`$(touch ${hacked})`), NO_USE); assert.ok(!fs.existsSync(hacked), "🔴 대화 id 가 셸에서 실행됐다");
  } finally { delete process.env.LIVELY_MEMBER_EXEC; fs.chmodSync(box, 0o700); }
});
test("R13 ★ 여럿이 쓰는 컴퓨터는 그 사람 자리를 먼저, 거기 기록이 없을 때만 그 컴퓨터의 기본 자리를 본다 — 실제로 여는 길에서도", { skip }, async () => {
  process.env.LIVELY_NODE_TOKEN = "t"; const own = memberHomes("test").codexHome; knows(own, "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-sol"); knows(host, "gpt-9-sol", "gpt-9-terra");
  try {
    const old = talk([meta, turn("gpt-5.6-sol")]);
    assert.deepEqual(await opened({ resume: old, hostProfile: false }), as("gpt-6.2-sol", "low", "resume"), "🔴 아직 옮겨지지 않은 옛 대화를 읽지 못했다");
    const mine = talk([meta, turn("gpt-5.6-terra")], own);
    assert.deepEqual(await opened({ resume: mine, hostProfile: false }), as("gpt-6.1-terra", "low", "resume"), "🔴 그 사람 자리를 보지 않았다");
    const moved = talk([meta, turn("gpt-5.6-sol")]); talk([meta, turn("gpt-6-sol")], own, moved);
    assert.deepEqual(await opened({ resume: moved, hostProfile: false }), plain("resume"), "🔴 옮긴 뒤 기본 자리에 남은 옛 사본을 따랐다");
    const long = talk([meta, turn("gpt-5.6-sol")]); talk([meta], own, long);
    assert.deepEqual(await opened({ resume: long, hostProfile: false }), plain("resume"), "🔴 그 사람 자리의 기록에서 못 찾았다고 옛 사본을 따랐다");
  } finally { delete process.env.LIVELY_NODE_TOKEN; knows(host, ...NOW); }
});
test("R14 ★ 읽기가 실패하거나 끝나지 않아도 여는 일을 막지 않는다", { skip }, async () => {
  const relay = path.join(root, "slow"); process.env.LIVELY_MEMBER_EXEC = relay;
  try {
    fs.writeFileSync(relay, "#!/bin/sh\nexit 1\n", { mode: 0o755 }); assert.deepEqual(await codexLastUse(user, "box_kim", undefined, "01a2c094-aaaa"), NO_USE);
    fs.writeFileSync(relay, "#!/bin/sh\nexec sleep 2\n", { mode: 0o755 }); const at = Date.now();
    assert.deepEqual(await codexLastUse(user, "box_kim", undefined, "01a2c094-aaaa", 100), NO_USE); assert.ok(Date.now() - at < 1_500, "🔴 끝날 때까지 기다렸다");
  } finally { delete process.env.LIVELY_MEMBER_EXEC; }
});
test("R15 ★ Codex 를 다른 회사의 서버에 이어 쓰는 대화는 건드리지 않는다 — 그 서버의 모델이 없어졌는지 우리가 모른다", { skip }, async () => {
  assert.deepEqual(await opened({ resume: talk([metaOf({ model_provider: "azure" }), turn("gpt-5.6-sol")]) }), plain("resume"));
  const applied = line("event_msg", { type: "thread_settings_applied", thread_settings: { model: "gpt-5.6-sol", model_provider_id: "azure", reasoning_effort: "low" } });
  assert.deepEqual(await opened({ resume: talk([meta, turn("gpt-5.6-sol"), applied]) }), plain("resume"), "도중에 서버를 바꾼 대화");
  assert.deepEqual(await opened({ resume: talk([metaOf({}), turn("gpt-5.6-sol")]) }), as("gpt-6.2-sol", "low", "resume"), "적혀 있지 않은 옛 기록은 OpenAI 로 본다");
});
test("R16 ★ 계정이 나뉜 곳에서 세션을 여는 길도 그 사람 자리의 기록을 본다", { skip }, async () => {
  const relay = path.join(root, "relay2"); fs.writeFileSync(relay, '#!/bin/sh\nshift 2; "$@"; exit 0\n', { mode: 0o755 });   // 세션 폴더는 격리 공간 안의 경로라 여기서는 만들지 못한다
  process.env.LIVELY_MEMBER_EXEC = relay; const own = path.join(members, "box_test", ".codex"); knows(own, "gpt-8-terra", "gpt-8-sol");
  try {
    const mine = talk([meta, turn("gpt-5.6-terra", "high")], own), other = talk([meta, turn("gpt-5.6-sol")]);
    assert.deepEqual(await opened({ resume: mine }), as("gpt-8-terra", "high", "resume"), "🔴 서버 자신의 목록을 그 사람의 것으로 읽었다");
    assert.deepEqual(await opened({ resume: other }), plain("resume"), "🔴 서버 자신의 자리를 그 사람의 것으로 읽었다");
  } finally { delete process.env.LIVELY_MEMBER_EXEC; }
});
