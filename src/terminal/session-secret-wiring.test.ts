// 비밀값(#6811)이 세션에 들어가는 자리 — 진짜 createSession 을 가짜 tmux · 가짜 중계로 돌려, 판에 뜨는 명령을 본다(DB 는 없다).
//  껍데기 자체는 session-secret-launch.test.ts, 노드로 실어 보내는 답은 node-session-preissue.test.ts 가 본다.
//
//  사양(«자리 × 상태 × 기대»):
//   샌드박스(셀프호스트 격리 · 매니지드 컨테이너)  저장한 것이 있다               → 껍데기를 씌운 명령. 그 안의 하네스 명령은 종전과 같다
//                                        저장한 것이 없다 · 물을 능력이 없다    → 종전 명령 그대로
//   노드의 샌드박스                        게이트웨이가 실어 보낸 답(예 · 아니오 · 옛 게이트웨이라 없음)  → 그 답대로. 스스로 묻지 않는다
//   사람이 직접 연 것이 아닌 세션                                       → 종전 명령 그대로
//   샌드박스가 아닌 자리                                              → 종전 명령 그대로. 묻지도 않는다
//   끝난 까닭의 판정                                                 → 씌우지 않은 원래 명령으로 한다
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { CreateInput } from "./catalog.js";

// 실제 사용자 홈과 tmux 를 건드리지 않는다. 환경을 읽는 모듈은 설정 후 가져온다.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "secret-wiring-")), log = path.join(root, "argv");
const program = (name: string, body: string): string => { fs.writeFileSync(path.join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return path.join(root, name); };
const relay = program("relay", "cat > /dev/null");
Object.assign(process.env, {
  HOME: root, TERMINAL_ROOT_SHARED: path.join(root, "shared"), LIVELY_MULTIPROFILE: "0",
  TMUX_BIN: program("tmux", `for a in "$@"; do if [ "$a" = new-session ]; then printf '%s\\0' "$@" > "${log}"; fi; done`),
  LIVELY_SESSION_ENSURE: program("ensure", `cat > /dev/null; echo '{"container":"c","created":true}'`),
});
delete process.env.ITEMS_DATABASE_URL;
fs.mkdirSync(process.env.TERMINAL_ROOT_SHARED!);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { createSession } = await import("./sessions.js"), { installTenantSlugResolver } = await import("./catalog.js"), { registerGatewayCapabilities, stageSessionCarry } = await import("../sessions/gateway-capabilities.js");
const skip = process.platform === "win32", ID = "box-test-abcd1234";
const asked: string[] = [];
const reportIds = new Set<string>();
const saved = (answer: boolean): void => registerGatewayCapabilities({ memberHasSessionSecrets: async (member) => { asked.push(member); return answer; } });

/** 세션 하나를 띄우고, 판에 뜬 명령을 껍데기와 하네스 명령으로 가른다. */
async function opened({ at = "box", ...more }: { at?: "box" | "managed" | "host" } & Partial<CreateInput> = {}) {
  if (at === "host") delete process.env.LIVELY_MEMBER_EXEC; else process.env.LIVELY_MEMBER_EXEC = relay;
  installTenantSlugResolver(() => (at === "managed" ? "acme" : null));
  fs.rmSync(log, { force: true }); asked.length = 0;
  await createSession({ userId: "test" } as Parameters<typeof createSession>[0], { kind: "human", label: "시험", rootKey: "shared", subpath: "", harness: "claude", autoApprove: false, flags: {}, ...more } as CreateInput);
  const args = fs.readFileSync(log, "utf8").split("\0").slice(0, -1), spawn = args.findIndex((a) => a.endsWith("/box-spawn")), wrap = args.indexOf("lively-env");
  assert.equal(spawn > 0, at !== "host", "샌드박스의 판은 box-spawn 이 띄운다");
  let start = spawn > 0 ? spawn + 3 : args.lastIndexOf("-c") + 1;
  if (spawn > 0 && more.harness !== "shell") {
    // 전환한 사용자에게만 공개 종료 번호를 준다. 이 두 인자만 확인한 뒤 나머지 명령은 통째로 비교한다.
    assert.equal(args[start], "env");
    const report = args[start + 1];
    assert.match(report, /^LIVELY_SESSION_REPORT_ID=[0-9a-f]{32}$/);
    assert.deepEqual(args.filter(a => a.startsWith("LIVELY_SESSION_REPORT_ID=")), [report]);
    assert.ok(!reportIds.has(report), "같은 실행 번호를 다시 쓰면 이전 대화의 종료 보고를 구분할 수 없다");
    reportIds.add(report);
    start += 2;
  }
  if (wrap > 0) {
    assert.deepEqual(args.slice(start, start + 2), ["sh", "-c"]);
    assert.equal(wrap, start + 3, "시크릿을 읽는 셸은 하네스 명령 바로 앞에서만 실행한다");
    start = wrap + 1;
  }
  return { sudo: args.includes("sudo"), wrapped: wrap > 0, command: args.slice(start), asked: [...asked] };
}

test("샌드박스 — 저장한 것이 있을 때만 씌우고, 그 안의 하네스 명령은 종전과 같다", { skip }, async () => {
  const before = { box: await opened(), managed: await opened({ at: "managed" }) };   // 아직 물을 능력이 없다
  for (const at of ["box", "managed"] as const) {
    assert.deepEqual([before[at].wrapped, before[at].command.includes("claude"), before[at].sudo], [false, true, at === "box"], at);
    saved(false); assert.deepEqual(await opened({ at }), { ...before[at], asked: ["test"] }, at);
    saved(true); assert.deepEqual(await opened({ at }), { ...before[at], wrapped: true, asked: ["test"] }, at);
  }
});

test("노드의 샌드박스 — 게이트웨이가 실어 보낸 답대로 하고, 스스로 묻지 않는다", { skip }, async () => {
  const sent = async (secrets?: boolean, answer = false) => { saved(answer); const o = await opened({ harness: "shell", preissued: { id: ID, hookToken: null, mcpToken: null, ...(secrets === undefined ? {} : { secrets }) } }); return [o.wrapped, o.asked]; };
  assert.deepEqual([await sent(true), await sent(false, true), await sent(undefined, true)], [[true, []], [false, []], [false, []]]);
});

test("사람이 직접 연 것이 아닌 세션과 샌드박스가 아닌 자리는 종전 명령 그대로다", { skip }, async () => {
  saved(true);
  for (const o of [await opened({ kind: "task", harness: "shell" }), await opened({ at: "host", harness: "shell" })]) assert.deepEqual([o.wrapped, o.asked], [false, []]);
});

test("끝난 까닭은 씌우지 않은 원래 명령으로 가린다", () => {
  //  DB 행에 적는 값이라 여기서는 소스를 본다. 씌운 명령을 넣으면 «스스로 끝났다» 는 표식을 못 읽어 멀쩡히 끝난 세션이 비정상 종료로 보인다.
  assert.match(fs.readFileSync(new URL("../../src/terminal/sessions.ts", import.meta.url), "utf8"), /end_mark: launchReportsEnd\(launch\)/);
});

test("네이티브 복원 중 필수 자격이 없으면 앱과 담당을 넘기거나 지우지 않는다", { skip }, async t => {
  // 실제 설치 검사까지 통과해야 자격 발급 실패를 시험할 수 있다.
  const kit = path.join(root, ".lively"), profile = path.join(root, ".claude");
  for (const dir of [profile, path.join(kit, "lib"), path.join(kit, "hooks")]) fs.mkdirSync(dir, { recursive:true });
  const files: Record<string,string> = {};
  for (const name of ["hooks/run-custom.mjs", "hooks/work-flag.mjs", "hooks/sync-harness-assets.mjs", "lib/session-mcp.mjs",
    "lib/lively-mcp-gateway.mjs", "lib/lively-mcp-local.mjs"]) {
    fs.writeFileSync(path.join(kit, name), name);
    files[name] = createHash("sha256").update(name).digest("hex");
  }
  const hooks = Object.fromEntries(["SessionStart", "SessionEnd"].map(event =>
    [event, [{ hooks: [{ type:"command", command:"test-runner " + event }] }]]));
  fs.writeFileSync(path.join(kit, "lib/session-kit.json"), JSON.stringify({ version:2, files, runners:{ claude:hooks } }));
  fs.writeFileSync(path.join(profile, "settings.json"), JSON.stringify({ hooks }));

  const from = "box-test-aaaabbbb", records = new Map<string, string[]>();
  const calls: string[] = [];
  registerGatewayCapabilities({ sessionAppFolders: {
    listFor: async () => [], afterCreate: () => assert.fail("판을 열면 안 된다"), carryHeld: async () => assert.fail("판을 열면 안 된다"),
    carry: async (source, target) => {
      calls.push("carry " + source + " " + target);
      const copy = (kind: string) => async (fromId: string, toId: string, undo: (() => Promise<void>)[]) => {
        if (!records.get(fromId)?.includes(kind) || records.get(toId)?.includes(kind)) return 0;
        records.set(toId, [...(records.get(toId) ?? []), kind]);
        undo.push(async () => {
          calls.push("drop " + kind + " " + toId);
          const left = records.get(toId)!.filter(x => x !== kind);
          if (left.length) records.set(toId, left);
          else records.delete(toId);
        });
        return 1;
      };
      return stageSessionCarry(source, target, copy("app"), copy("agent"));
    },
  } });
  for (const missing of ["hook", "mcp"] as const) await t.test(missing, async () => {
    const input = {
      at: "host" as const, carryAppsFrom: from,
      preissued: { id: ID, hookToken: missing === "hook" ? null : "fixture", mcpToken: missing === "mcp" ? null : "fixture" },
      assetScope: { sessionId: ID, runId: "fixture", revision: "1", requiredEvents: [], requiredHooks: [] },
    };
    const error = missing === "hook" ? /훅 실행 자격이 없습니다/ : /도구 실행 자격이 없습니다/;
    for (const attached of [["agent"], ["app", "agent"]]) {
      records.clear();
      records.set(from, attached);
      calls.length = 0;
      await assert.rejects(opened(input), error);
      assert.deepEqual(calls, [], "새 번호로도 자격 검사 전에 승계를 시작하지 않는다");
      assert.deepEqual([...records], [[from, attached]]);
      assert.equal(fs.existsSync(log), false, "자격 누락 상태에서 판을 열었다");
      records.set(ID, ["existing-app", "existing-agent"]);
      await assert.rejects(opened({ ...input, reuseId: ID, carryAppsFrom: ID }), error);
      assert.deepEqual(calls, [], "같은 번호로 복원하면 승계도 삭제도 하지 않는다");
      assert.deepEqual(records.get(ID), ["existing-app", "existing-agent"]);
      assert.equal(fs.existsSync(log), false);
    }
  });
  await t.test("두 자격이 있으면 판을 열기 전에 승계하고, 판을 못 열면 새로 넘긴 기록만 걷는다", async () => {
    // 판을 실제로 열려고 했다는 표시만 쓴다. 오류 로그에 명령이나 환경값을 남기지 않는다.
    program("tmux", 'for a in "$@"; do if [ "$a" = new-session ]; then echo attempted > "' + log + '"; exit 1; fi; done');
    const input = {
      at: "host" as const, carryAppsFrom: from,
      preissued: { id: ID, hookToken: "fixture", mcpToken: "fixture" },
      assetScope: { sessionId: ID, runId: "fixture", revision: "1", requiredEvents: [], requiredHooks: [] },
    };
    for (const attached of [["app", "agent"], ["agent"], ["app"]]) {
      records.clear();
      records.set(from, attached);
      calls.length = 0;
      await assert.rejects(opened(input));
      assert.equal(fs.readFileSync(log, "utf8").trim(), "attempted");
      assert.deepEqual(calls, ["carry " + from + " " + ID, ...attached.map(kind => "drop " + kind + " " + ID)]);
      assert.deepEqual([...records], [[from, attached]]);
    }
    records.set(from, ["app", "agent"]);
    records.set(ID, ["app", "other-agent"]);
    calls.length = 0;
    await assert.rejects(opened(input));
    assert.deepEqual(calls, ["carry " + from + " " + ID, "drop agent " + ID]);
    assert.deepEqual(records.get(ID), ["app", "other-agent"]);
    records.set(ID, ["existing-app", "existing-agent"]);
    calls.length = 0;
    await assert.rejects(opened({ ...input, reuseId: ID, carryAppsFrom: ID }));
    assert.equal(fs.readFileSync(log, "utf8").trim(), "attempted");
    assert.deepEqual(calls, []);
    assert.deepEqual(records.get(ID), ["existing-app", "existing-agent"]);
  });
  await t.test("프로젝트 소속 기록 실패 뒤 판 종료가 확인된 때만 이번 승계를 걷는다", async () => {
    // 이 시험 자리는 DB가 없어 실제 setExecutionSessionProject가 실패한다.
    const input = {
      at: "host" as const, carryAppsFrom: from, projectId: 6933,
      preissued: { id: ID, hookToken: "fixture", mcpToken: "fixture" },
      assetScope: { sessionId: ID, runId: "fixture", revision: "1", requiredEvents: [], requiredHooks: [] },
    };
    for (const [result, kill] of [
      ["ok", "exit 0"], ["gone", `echo "can't find session: fixture" >&2; exit 1`],
      ["unknown", `echo "response lost" >&2; exit 1`],
    ]) {
      program("tmux", `for a in "$@"; do case "$a" in
        new-session) echo opened > "${log}";;
        kill-session) echo kill >> "${log}"; ${kill};;
      esac; done`);
      records.clear();
      records.set(from, ["app", "agent"]);
      records.set(ID, ["app", "other-agent"]);
      calls.length = 0;
      await assert.rejects(opened(input), { status: 503, message: /프로젝트 소속을 기록하지 못해/ });
      assert.equal(fs.readFileSync(log, "utf8").trim(), "opened\nkill");
      const confirmed = result !== "unknown";
      assert.deepEqual(calls, ["carry " + from + " " + ID, ...(confirmed ? ["drop agent " + ID] : [])]);
      assert.deepEqual(records.get(ID), confirmed ? ["app", "other-agent"] : ["app", "other-agent", "agent"]);
      assert.deepEqual(records.get(from), ["app", "agent"]);
    }
  });
});
