// #6830 — 세션 컨테이너 안에서 뜨는 세션의 모델. AI 도구가 그 안에만 있어, 모르는 것은 컨테이너가 선 뒤에 그 안에서 묻는다.
//  진짜 createSession 을 가짜 tmux · 가짜 중계 · 가짜 codex 로 돌려 순서와 판에 뜨는 명령, 저장하는 설정을 본다. 판의 명령은 끝까지 실제로 돌려 codex 가 받은 인자도 본다.
//  표의 행 = 아래 시험(H1~H7 · H9 · H10). 컨테이너가 아닌 자리는 session-retired-model.test.ts 가 본다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { CreateInput } from "./catalog.js";
import type { LivelyUser } from "../context.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "launch-model-")), at = (...p: string[]): string => path.join(root, ...p), steps = at("steps"), argv = at("argv"), got = at("got");
const program = (file: string, body: string): string => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); fs.writeFileSync(at(file), `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return at(file); };
const own = at("members", "box_test", ".codex"), list = path.join(own, "models_cache.json");
fs.mkdirSync(at("gateway")); fs.mkdirSync(at("shared")); fs.mkdirSync(own, { recursive: true });
Object.assign(process.env, {
  HOME: at("gateway"), TERMINAL_ROOT_SHARED: at("shared"), LIVELY_MULTIPROFILE: "0", LIVELY_MEMBER_HOME_BASE: at("members"), PATH: `${at("tools")}:/usr/bin:/bin`,
  TMUX_BIN: program("tmux", `for a in "$@"; do if [ "$a" = new-session ]; then echo 판 >> "${steps}"; printf '%s\\0' "$@" > "${argv}"; fi; done`),
  LIVELY_SESSION_ENSURE: program("ensure", `cat > /dev/null; [ ! -e "${at("full")}" ] || { echo "자리 없음" >> "${steps}"; exit 1; }; echo 컨테이너 >> "${steps}"; echo '{"container":"c","created":true}'`),
  // 그 사람의 파일 자리와 세션 안. 모델과 상관없는 일(홈 준비)은 하지 않는다.
  LIVELY_MEMBER_EXEC: program("member", `shift 2; case "$*" in *models_cache.json*|*rollout-*) exec "$@";; esac; cat > /dev/null`),
  LIVELY_SESSION_EXEC: program("session", `who=$1; shift 2; case "$*" in *" models "*) echo "물음 $who" >> "${steps}"; exec "$@";; esac`),
});
for (const k of ["ITEMS_DATABASE_URL", "CODEX_HOME", "LIVELY_NODE_TOKEN", "LIVELY_GUEST_MEMBER"]) delete process.env[k];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { createSession } = await import("./sessions.js"), { sessionPrefix } = await import("./session-id.js"), { installTenantSlugResolver } = await import("./catalog.js"), { registerGatewayCapabilities } = await import("../sessions/gateway-capabilities.js");
const { itemsPool } = await import("../db/client.js"), { memberModelMenus } = await import("./member-model-menus.js");
installTenantSlugResolver(() => "acme");
// 행을 쓰는 두 문장만 받아 적는다. 다른 것은 DB 가 없는 것과 같다.
(itemsPool as unknown as { query: unknown }).query = async (sql: string, vals: unknown[]) => {
  const flags = /INSERT INTO org_session_state/.test(sql) ? vals[7] : /^UPDATE org_session_state SET flags=/.test(sql) ? vals[1] : null;
  if (typeof flags !== "string") throw new Error("DB 가 없다");
  fs.appendFileSync(steps, `행 ${flags}\n`); return { rows: [], rowCount: 1 };
};
const menu = (...slugs: string[]) => ({ models: slugs.map((slug) => ({ slug, visibility: "list", supported_reasoning_levels: [{ effort: "medium" }, { effort: "high" }] })) });
/** 가짜 codex — 모델을 물으면 answer 를 돌리고, 그냥 띄우면 받은 인자를 적는다. */
const codex = (answer: string): void => { program("tools/codex", `if [ "$*" = "debug models" ]; then ${answer}\nexit $?; fi\n[ "$1" = --help ] || printf '%s\\0' "$@" > "${got}"`); };
/** 서버에 닿은 codex — 목록 파일을 새로 쓰고 답한다. */
const says = (...slugs: string[]): string => `cat > "${list}" <<'END'\n${JSON.stringify({ fetched_at: new Date().toISOString(), ...menu(...slugs) })}\nEND\ncat "${list}"`;
/** 그 사람의 codex 가 day 일 전에 받아 둔 목록. */
const cached = (day: number, ...slugs: string[]): void => { fs.writeFileSync(list, JSON.stringify({ fetched_at: new Date(Date.now() - day * 86_400_000).toISOString(), ...menu(...slugs) })); };
const user = { userId: "test" } as LivelyUser, skip = process.platform !== "linux" && "세션 컨테이너는 리눅스에만 있다";
async function opened(input: Partial<CreateInput>) {
  for (const f of [steps, argv, got]) fs.rmSync(f, { force: true });
  await memberModelMenus("box_test", { fresh: true });   // 앞 시험이 남긴 기억을 쓰지 않는다
  const made = await createSession(user, { kind: "human", label: "시험", rootKey: "shared", subpath: "", harness: "codex", autoApprove: false, flags: {}, ...input } as CreateInput);
  const args = fs.readFileSync(argv, "utf8").split("\0").slice(0, -1), pane = args.slice(args.findIndex((a) => a.endsWith("/box-spawn")) + 3);
  const run = spawnSync(pane[0]!, pane.slice(1), { env: { ...process.env, SHELL: "/bin/true" }, stdio: "ignore", timeout: 20_000 });
  const seen = fs.existsSync(got) ? fs.readFileSync(got, "utf8").split("\0").slice(0, -1) : null, of = (k: string): string[] => (seen ?? []).flatMap((a, i) => (a === k ? [seen![i + 1]!] : []));
  return { steps: fs.readFileSync(steps, "utf8").trim().split("\n").map((l) => l.replace(made.id, "이 세션")), flags: made.flags, pane, seen, status: run.status, model: of("--model"), effort: (seen ?? []).filter((a) => a.startsWith("model_reasoning_effort=")) };
}
const row = (flags: object): string => `행 ${JSON.stringify(flags)}`, sol = { "--model": "gpt-sol", "--effort": "medium" };

test("H1 ★ 아는 목록이 묵었거나 없으면 컨테이너를 세운 뒤 그 안에서 묻고, 정한 모델로 띄우고, 먼저 쓴 행을 맞춘다", { skip }, async () => {
  codex(says("gpt-6.3-sol")); const now = { "--model": "gpt-6.3-sol", "--effort": "medium" };
  for (const before of ["묵음", "없음"]) {
    if (before === "묵음") cached(2, "gpt-5.6-sol"); else fs.rmSync(list);
    const o = await opened({ flags: sol });
    assert.deepEqual(o.steps, [row(sol), "컨테이너", "물음 이 세션", row(now), "판"], before);
    assert.deepEqual([o.flags, o.model, o.effort], [now, ["gpt-6.3-sol"], ["model_reasoning_effort=medium"]], before);
  }
});
test("H1-1 ★ 비밀값을 씌운 명령과 이어 열기에서도 codex 가 그 모델을 받는다", { skip }, async () => {
  codex(says("gpt-6.3-sol")); cached(2, "gpt-5.6-sol"); registerGatewayCapabilities({ memberHasSessionSecrets: async () => true });
  try {
    const id = "01a2c094-1b4a-7360-970a-000000000001", dir = path.join(own, "sessions", "2026", "12", "01"); fs.mkdirSync(dir, { recursive: true });
    const line = (type: string, payload: object): string => JSON.stringify({ timestamp: "2026-12-29T06:54:22.000Z", type, payload });
    fs.writeFileSync(path.join(dir, `rollout-2026-12-01T09-00-00-${id}.jsonl`), [line("session_meta", { id, model_provider: "openai" }), line("turn_context", { model: "gpt-5.4-sol", effort: "high" })].join("\n"));
    const o = await opened({ resume: id });
    assert.ok(o.pane.includes("lively-env"), "비밀값을 씌우지 않았다 — 시험이 헛돈다");
    assert.deepEqual([o.seen?.slice(0, 2), o.model, o.effort], [["resume", id], ["gpt-6.3-sol"], ["model_reasoning_effort=high"]]);
  } finally { registerGatewayCapabilities({ memberHasSessionSecrets: async () => false }); }
});
test("H2 ★ 아는 목록이 새것이면 묻지 않고, 처음부터 그 모델로 적는다", { skip }, async () => {
  codex(says("gpt-9-sol")); cached(0, "gpt-6.2-sol"); const now = { "--model": "gpt-6.2-sol", "--effort": "medium" }, o = await opened({ flags: sol });
  assert.deepEqual(o.steps, [row(now), "컨테이너", "판"]); assert.deepEqual([o.flags, o.model], [now, ["gpt-6.2-sol"]]);
});
test("H2-1 고른 모델이 없으면 묻지 않는다", { skip }, async () => {
  codex(says("gpt-9-sol")); fs.rmSync(list, { force: true }); const o = await opened({ flags: { "--effort": "high" } });
  assert.deepEqual(o.steps, [row({ "--effort": "high" }), "컨테이너", "판"]); assert.deepEqual([o.model, o.effort], [[], ["model_reasoning_effort=high"]]);
});
test("H3 ★ 물어도 답이 없으면 아는 것으로, 아는 것도 없으면 모델을 정하지 않고 연다 — 버전 없는 이름을 넘기지 않는다", { skip }, async () => {
  codex("false"); cached(2, "gpt-6.1-sol"); assert.deepEqual((await opened({ flags: sol })).model, ["gpt-6.1-sol"]);
  fs.rmSync(list); const o = await opened({ flags: sol }), only = { "--effort": "medium" };
  assert.deepEqual(o.steps, [row(sol), "컨테이너", "물음 이 세션", row(only), "판"], "정한 값이 비면 행에서도 빠진다");
  assert.deepEqual([o.flags, o.model, o.effort], [only, [], ["model_reasoning_effort=medium"]]);
});
test("H4 ★ 로그인하려고 연 세션의 명령에는 모델이 붙지 않는다", { skip }, async () => {
  codex(says("gpt-6.3-sol")); fs.rmSync(list, { force: true }); const o = await opened({ loginFor: "codex", flags: sol });
  assert.deepEqual(o.steps.filter((s) => !s.startsWith("행")), ["컨테이너", "판"]); assert.ok(!o.pane.some((a) => a.startsWith("gpt-") || a === "--model"), o.pane.join(" "));
});
test("H5 이름을 스스로 푸는 하네스와 이름을 직접 적는 하네스는 종전 그대로다", { skip }, async () => {
  const claude = await opened({ harness: "claude", flags: { "--model": "opus", "--effort": "high" } });
  assert.deepEqual(claude.steps, [row({ "--model": "opus", "--effort": "high" }), "컨테이너", "판"]); assert.equal(claude.pane[claude.pane.indexOf("--model") + 1], "opus");
  const cursor = await opened({ harness: "cursor", flags: { "--model": "my-model.1" } });
  assert.deepEqual(cursor.steps, [row({ "--model": "my-model.1" }), "컨테이너", "판"]); assert.equal(cursor.pane[cursor.pane.indexOf("--model") + 1], "my-model.1");
});
test("H6 ★ 같은 id 되살리기에서 컨테이너가 서지 못해도 저장해 둔 모델은 행에 남는다", { skip }, async () => {
  codex(says("gpt-6.3-sol")); cached(2, "gpt-6.2-sol"); const saved = { "--model": "gpt-6.2-sol", "--effort": "high" };
  fs.writeFileSync(at("full"), "");
  try {
    await assert.rejects(opened({ flags: saved, savedFlags: true, reuseId: `${sessionPrefix(user)}68300001` }));
    assert.deepEqual(fs.readFileSync(steps, "utf8").trim().split("\n"), [row(saved), "자리 없음"], "🔴 저장해 둔 모델을 지웠다");
  } finally { fs.rmSync(at("full")); }
});
test("H7 ★ 저장해 둔 모델이 없어졌으면 모델 없이 다시 연다. 새로 고른 값이면 거절한다", { skip }, async () => {
  program("tools/agy", `[ "$*" = models ] && { echo gemini-helium-high; echo gemini-4-hydrogen-high; }`);
  const gone = { "--model": "gemini-3.8-flash-high" }, o = await opened({ harness: "antigravity", flags: gone, savedFlags: true });
  assert.deepEqual([o.steps, o.flags], [[row(gone), "컨테이너", "물음 이 세션", row({}), "판"], {}]); assert.ok(!o.pane.some((a) => a === "--model" || a.startsWith("gemini-")), o.pane.join(" "));
  await assert.rejects(opened({ harness: "antigravity", flags: gone }), (e: { status?: number }) => e.status === 400);
});
test("H9 ★ 물어도 답이 없고 묵은 목록뿐이면, 그 뒤에 나온 저장값을 옛 버전으로 바꾸지 않는다", { skip }, async () => {
  const saved = { "--model": "gpt-6.2-sol", "--effort": "high" };
  codex("false"); cached(2, "gpt-6-sol"); const o = await opened({ flags: saved, savedFlags: true });
  assert.deepEqual([o.steps, o.flags, o.model], [[row(saved), "컨테이너", "물음 이 세션", row(saved), "판"], saved, ["gpt-6.2-sol"]]);
  codex(says("gpt-6-sol")); cached(2, "gpt-6-sol"); assert.deepEqual((await opened({ flags: saved, savedFlags: true })).model, ["gpt-6-sol"], "도구가 지금 답한 목록에 없으면 바꾼다");
});
test("H10 ★ 목록을 모르면 버전 없는 저장값은 넘기지 않고 행에는 남긴다. 새로 고른 값은 쓰지 않은 모델로 적지 않는다", { skip }, async () => {
  const saved = { "--model": "gemini-helium-low" }, bare = (o: { pane: string[] }): void => assert.ok(!o.pane.some((a) => a === "--model" || a.startsWith("gemini-")), o.pane.join(" "));
  const { withTenant } = await import("../org/tenant-context.js");   // 앞 시험이 들은 목록이 없는 자리
  await withTenant({ id: "00000000-0000-0000-0000-000000006830", slug: "acme" }, async () => {
    program("tools/agy", "exit 1");
    const o = await opened({ harness: "antigravity", flags: saved, savedFlags: true });
    assert.deepEqual([o.steps, o.flags], [[row(saved), "컨테이너", "물음 이 세션", row(saved), "판"], saved], "🔴 답을 못 들은 한 번에 저장해 둔 모델을 지웠다"); bare(o);
    const fresh = await opened({ harness: "antigravity", flags: { "--model": "gemini-helium-high" } });
    assert.deepEqual(fresh.flags, {}); bare(fresh);
    program("tools/agy", `[ "$*" = models ] && echo gemini-helium-low`); assert.ok((await opened({ harness: "antigravity", flags: saved, savedFlags: true })).pane.includes("gemini-helium-low"), "다음에 열 때는 그 모델로 뜬다");
  });
});
