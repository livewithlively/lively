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

const { createSession } = await import("./sessions.js"), { installTenantSlugResolver } = await import("./catalog.js"), { registerGatewayCapabilities } = await import("../sessions/gateway-capabilities.js");
const skip = process.platform === "win32", ID = "box-test-abcd1234";
const asked: string[] = [];
const saved = (answer: boolean): void => registerGatewayCapabilities({ memberHasSessionSecrets: async (member) => { asked.push(member); return answer; } });

/** 세션 하나를 띄우고, 판에 뜬 명령을 껍데기와 하네스 명령으로 가른다. */
async function opened({ at = "box", ...more }: { at?: "box" | "managed" | "host" } & Partial<CreateInput> = {}) {
  if (at === "host") delete process.env.LIVELY_MEMBER_EXEC; else process.env.LIVELY_MEMBER_EXEC = relay;
  installTenantSlugResolver(() => (at === "managed" ? "acme" : null));
  fs.rmSync(log, { force: true }); asked.length = 0;
  await createSession({ userId: "test" } as Parameters<typeof createSession>[0], { kind: "human", label: "시험", rootKey: "shared", subpath: "", harness: "claude", autoApprove: false, flags: {}, ...more } as CreateInput);
  const args = fs.readFileSync(log, "utf8").split("\0").slice(0, -1), spawn = args.findIndex((a) => a.endsWith("/box-spawn")), wrap = args.indexOf("lively-env");
  assert.equal(spawn > 0, at !== "host", "샌드박스의 판은 box-spawn 이 띄운다");
  return { sudo: args.includes("sudo"), wrapped: wrap > 0, command: args.slice(wrap > 0 ? wrap + 1 : spawn > 0 ? spawn + 3 : args.lastIndexOf("-c") + 1), asked: [...asked] };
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
