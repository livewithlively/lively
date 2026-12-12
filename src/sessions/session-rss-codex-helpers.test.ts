// #6174 — codex 세션의 ⑥ 판정(하네스가 띄운 작업이 살아 있나). codex 는 상주 도우미(MCP stdio 서버 · codex-code-mode-host)를 새 **그룹**으로
//  띄우고, 모델의 명령(셸 도구 · 백그라운드 터미널)은 새 **세션**으로 띄운다 — session-rss.ts SAME_SESSION_HELPER_HARNESSES 머리말.
//  종전 판정(새 그룹 = 작업)은 도우미를 작업으로 읽어, 코덱스 세션을 종료 규칙도 옛 회수기도 끄지 못했다
//  (2026-12-13 매니지드: 세션 컨테이너 30개 중 코덱스 18개가 «완료» 인 채 최장 21일 · 맥미니: 최장 11일).
//  표는 그날 잰 모양이다(매니지드 = 세션 컨테이너 안 `ps -eo pid,ppid,pgid,sid,…` · 맥미니 = `ps -axo pid,ppid,pgid,tty,tpgid,…`).
//  틀리면 티가 크다:
//   🔴 도우미를 작업으로 읽으면 — 코덱스 세션이 영영 안 꺼진다(이번 누수).
//   🔴 작업을 도우미로 읽으면 — 백그라운드 터미널에서 도는 일이 «완료 + 3분» 에 죽는다.
//   🔴 다른 하네스에 새면 — 그 하네스가 «새 그룹 · 같은 세션» 으로 돌리는 작업이 죽는다(재 보지 않은 모양이다).
import { strict as assert } from "node:assert";
import test from "node:test";
import { sessionJobDetails, parsePsTable, parseProcStat, PS_COLUMNS_WITH_SID, type ProcEntry } from "./session-rss.js";

const jobsOf = (t: Map<number, ProcEntry>, pane: number): string[] | undefined => sessionJobDetails(t, new Map([["box-x", [pane]]])).get("box-x");

/** 매니지드(gVisor — tpgid 0 · sid 있음) · npm 설치 모양: pane sh(35) → node(62, 래퍼) → codex(69, 같은 그룹) → 도우미들. */
const managedWrapper = (over: Array<[number, ProcEntry]> = []): Map<number, ProcEntry> => new Map<number, ProcEntry>([
  [34, { ppid: 1, rssKb: 7_500, name: "tmux: server", pgid: 34, tpgid: 0, sid: 34 }],
  [35, { ppid: 34, rssKb: 2_844, name: "sh", pgid: 35, tpgid: 0, sid: 35 }],
  [62, { ppid: 35, rssKb: 123_636, name: "node", pgid: 62, tpgid: 0, sid: 35 }],
  [69, { ppid: 62, rssKb: 489_688, name: "codex", pgid: 62, tpgid: 0, sid: 35 }],
  [172, { ppid: 69, rssKb: 156_788, name: "node", pgid: 172, tpgid: 0, sid: 35 }],
  [173, { ppid: 69, rssKb: 163_208, name: "node", pgid: 173, tpgid: 0, sid: 35 }],
  [349, { ppid: 69, rssKb: 77_188, name: "codex-code-mode", pgid: 349, tpgid: 0, sid: 35 }],
  ...over,
]);
/** 매니지드 · 하네스 그룹의 리더가 codex 자신인 모양(래퍼 없음). */
const managedNative = (over: Array<[number, ProcEntry]> = []): Map<number, ProcEntry> => new Map<number, ProcEntry>([
  [36, { ppid: 35, rssKb: 3_292, name: "sh", pgid: 36, tpgid: 0, sid: 36 }],
  [63, { ppid: 36, rssKb: 497_064, name: "codex", pgid: 63, tpgid: 0, sid: 36 }],
  [167, { ppid: 63, rssKb: 131_044, name: "node", pgid: 167, tpgid: 0, sid: 36 }],
  [168, { ppid: 63, rssKb: 159_324, name: "node", pgid: 168, tpgid: 0, sid: 36 }],
  [412, { ppid: 63, rssKb: 76_632, name: "codex-code-mode", pgid: 412, tpgid: 0, sid: 36 }],
  ...over,
]);
/** 맥(실커널 — sid 없음 · tpgid 있음): pane sh(77165) → codex(77176) → 도우미들. 도우미의 tpgid 는 pane 터미널의 포그라운드(= 하네스 그룹). */
const mac = (over: Array<[number, ProcEntry]> = []): Map<number, ProcEntry> => new Map<number, ProcEntry>([
  [77165, { ppid: 23803, rssKb: 900, name: "sh", pgid: 77165, tpgid: 77176 }],
  [77176, { ppid: 77165, rssKb: 300_000, name: "codex", pgid: 77176, tpgid: 77176 }],
  [77451, { ppid: 77176, rssKb: 90_000, name: "/opt/homebrew/opt/node@22/bin/node", pgid: 77451, tpgid: 77176 }],
  [77452, { ppid: 77176, rssKb: 90_000, name: "/opt/homebrew/opt/node@22/bin/node", pgid: 77452, tpgid: 77176 }],
  [78140, { ppid: 77176, rssKb: 40_000, name: "/Users/x/.codex/packages/standalone/releases/0.172.0-aarch64-apple-darwin/bin/codex-code-mode-host", pgid: 78140, tpgid: 77176 }],
  ...over,
]);

// ── H. 도우미는 작업이 아니다 ─────────────────────────────────────────────────────────────────────
test("H1 매니지드(래퍼 모양) — 도우미만 있는 코덱스 세션엔 작업이 없다", () => {
  assert.equal(jobsOf(managedWrapper(), 35), undefined);
});
test("H2 매니지드(리더가 codex) — 같은 답", () => {
  assert.equal(jobsOf(managedNative(), 36), undefined);
});
test("H3 맥(sid 없음) — 도우미가 pane 터미널에 남아 있으면 작업이 없다", () => {
  assert.equal(jobsOf(mac(), 77165), undefined);
});
test("H4 도우미가 띄운 자식(도우미 그룹을 물려받음)도 작업이 아니다", () => {
  assert.equal(jobsOf(managedNative([[500, { ppid: 167, rssKb: 9_000, name: "git", pgid: 167, tpgid: 0, sid: 36 }]]), 36), undefined);
});
test("H5 pane 이 codex 자신(래퍼 셸 없음 · 실커널) — 도우미만 있으면 작업이 없다", () => {
  const t = new Map<number, ProcEntry>([
    [11, { ppid: 1, rssKb: 300_000, name: "codex", pgid: 11, tpgid: 11, sid: 11 }],
    [12, { ppid: 11, rssKb: 30_000, name: "node", pgid: 12, tpgid: 11, sid: 11 }],
    [13, { ppid: 11, rssKb: 30_000, name: "codex-code-mode", pgid: 13, tpgid: 11, sid: 11 }],
  ]);
  assert.equal(jobsOf(t, 11), undefined);
});

// ── J. 작업은 여전히 작업이다 ─────────────────────────────────────────────────────────────────────
test("J1 매니지드 — codex 가 새 세션으로 띄운 명령은 작업이다(두 모양 모두)", () => {
  const job: Array<[number, ProcEntry]> = [
    [900, { ppid: 63, rssKb: 3_000, name: "bash", pgid: 900, tpgid: 0, sid: 900 }],
    [901, { ppid: 900, rssKb: 50_000, name: "python3", pgid: 900, tpgid: 0, sid: 900 }],
  ];
  assert.deepEqual(jobsOf(managedNative(job), 36), ["bash(pgid 900)", "python3(pgid 900)"]);
  assert.deepEqual(jobsOf(managedWrapper([[900, { ppid: 69, rssKb: 3_000, name: "bash", pgid: 900, tpgid: 0, sid: 900 }]]), 35), ["bash(pgid 900)"]);
});
test("J2 맥 — setsid 한 명령(제어 터미널 없음 · tpgid 0)과 다른 PTY 의 명령(tpgid 가 다름) 둘 다 작업이다", () => {
  assert.deepEqual(jobsOf(mac([[90001, { ppid: 77176, rssKb: 3_000, name: "/bin/zsh", pgid: 90001, tpgid: 0 }]]), 77165), ["/bin/zsh(pgid 90001)"]);
  assert.deepEqual(jobsOf(mac([[90002, { ppid: 77176, rssKb: 3_000, name: "/bin/zsh", pgid: 90002, tpgid: 90002 }]]), 77165), ["/bin/zsh(pgid 90002)"]);
});
test("J3 도우미 밑에서 새 세션으로 뜬 것은 작업이다", () => {
  assert.deepEqual(jobsOf(managedNative([[600, { ppid: 167, rssKb: 9_000, name: "sleep", pgid: 600, tpgid: 0, sid: 600 }]]), 36), ["sleep(pgid 600)"]);
});
test("J4 같은 세션 · 새 그룹이라도 codex 가 직접 띄운 것이 아니면(도우미의 자식) 작업이다", () => {
  assert.deepEqual(jobsOf(managedNative([[700, { ppid: 167, rssKb: 9_000, name: "worker", pgid: 700, tpgid: 0, sid: 36 }]]), 36), ["worker(pgid 700)"]);
});
test("J5 도우미와 작업이 함께 있으면 증거에는 작업만 남는다", () => {
  const got = jobsOf(managedNative([[900, { ppid: 63, rssKb: 3_000, name: "bash", pgid: 900, tpgid: 0, sid: 900 }]]), 36);
  assert.deepEqual(got, ["bash(pgid 900)"]);
});
test("J6 codex 의 직계 자식이라도 제 그룹의 리더가 아니면(남의 그룹에 든 프로세스) 도우미로 치지 않는다", () => {
  assert.deepEqual(jobsOf(managedNative([[800, { ppid: 63, rssKb: 9_000, name: "tail", pgid: 900, tpgid: 0, sid: 36 }]]), 36), ["tail(pgid 900)"]);
});

// ── K. 모르면 종전대로 · 다른 하네스엔 새지 않는다 ─────────────────────────────────────────────────
test("K1 세션을 못 가리는 표(gVisor 인데 sid 칸이 없다)는 종전대로 작업으로 남긴다", () => {
  const t = new Map([...managedNative()].map(([pid, e]): [number, ProcEntry] => [pid, { ppid: e.ppid, rssKb: e.rssKb, name: e.name, pgid: e.pgid, tpgid: e.tpgid }]));
  assert.deepEqual([...(jobsOf(t, 36) ?? [])].sort(), ["codex-code-mode(pgid 412)", "node(pgid 167)", "node(pgid 168)"], "도우미 셋이 전부 작업으로 남는다(종전 동작)");
});
test("K2 sid 를 아는 표에서는 tpgid 로 접지 않는다 — sid 가 다르면 작업이다", () => {
  const t = new Map<number, ProcEntry>([
    [10, { ppid: 1, rssKb: 900, name: "sh", pgid: 10, tpgid: 11, sid: 10 }],
    [11, { ppid: 10, rssKb: 300_000, name: "codex", pgid: 11, tpgid: 11, sid: 10 }],
    [20, { ppid: 11, rssKb: 9_000, name: "bash", pgid: 20, tpgid: 11, sid: 20 }],
  ]);
  assert.deepEqual(jobsOf(t, 10), ["bash(pgid 20)"]);
});
test("K3 claude 세션에는 이 규칙이 없다 — 같은 세션의 새 그룹은 종전대로 작업이다", () => {
  const t = new Map<number, ProcEntry>([
    [28, { ppid: 27, rssKb: 2_420, name: "sh", pgid: 28, tpgid: 0, sid: 28 }],
    [36, { ppid: 28, rssKb: 750_848, name: "claude", pgid: 36, tpgid: 0, sid: 28 }],
    [188, { ppid: 36, rssKb: 146_564, name: "node", pgid: 36, tpgid: 0, sid: 28 }],
    [900, { ppid: 36, rssKb: 1_200, name: "zsh", pgid: 900, tpgid: 0, sid: 28 }],
  ]);
  assert.deepEqual(jobsOf(t, 28), ["zsh(pgid 900)"]);
});
test("K4 pane 이 사람 셸이고 codex 가 포그라운드일 때, 셸이 `&` 로 띄운 새 그룹(같은 세션)은 작업이다", () => {
  const t = new Map<number, ProcEntry>([
    [10, { ppid: 1, rssKb: 900, name: "bash", pgid: 10, tpgid: 11, sid: 10 }],
    [11, { ppid: 10, rssKb: 300_000, name: "codex", pgid: 11, tpgid: 11, sid: 10 }],
    [12, { ppid: 10, rssKb: 1_000, name: "sleep", pgid: 12, tpgid: 11, sid: 10 }],
  ]);
  assert.deepEqual(jobsOf(t, 10), ["sleep(pgid 12)"]);
});
test("K5 claude 세션에서 작업으로 띄운 codex(새 세션)와 그 도우미는 작업이다", () => {
  const t = new Map<number, ProcEntry>([
    [28, { ppid: 27, rssKb: 2_420, name: "sh", pgid: 28, tpgid: 0, sid: 28 }],
    [36, { ppid: 28, rssKb: 750_848, name: "claude", pgid: 36, tpgid: 0, sid: 28 }],
    [900, { ppid: 36, rssKb: 300_000, name: "codex", pgid: 900, tpgid: 0, sid: 900 }],
    [910, { ppid: 900, rssKb: 30_000, name: "codex-code-mode", pgid: 910, tpgid: 0, sid: 900 }],
  ]);
  assert.deepEqual(jobsOf(t, 28), ["codex(pgid 900)", "codex-code-mode(pgid 910)"]);
});
test("K6 pane 의 sid 는 모르고 자식만 sid 가 있으면 같은 세션이라 말할 수 없다 — 작업으로 남긴다", () => {
  const t = managedNative();
  t.set(36, { ppid: 35, rssKb: 3_292, name: "sh", pgid: 36, tpgid: 0 });
  assert.equal(jobsOf(t, 36)?.length, 3);
});
test("K7 pane 의 sid 는 아는데 그 프로세스의 sid 만 없으면(섞인 표) 터미널 값으로 접지 않는다 — 작업으로 남긴다", () => {
  const t = new Map<number, ProcEntry>([
    [10, { ppid: 1, rssKb: 900, name: "sh", pgid: 10, tpgid: 11, sid: 10 }],
    [11, { ppid: 10, rssKb: 300_000, name: "codex", pgid: 11, tpgid: 11, sid: 10 }],
    [20, { ppid: 11, rssKb: 9_000, name: "node", pgid: 20, tpgid: 11 }],
  ]);
  assert.deepEqual(jobsOf(t, 10), ["node(pgid 20)"]);
});
test("K8 부모의 실행파일 이름이 정확히 codex 가 아니면(15자로 잘린 다른 이름 등) 규칙이 서지 않는다 — 종전대로 작업", () => {
  const t = managedNative();
  t.set(63, { ppid: 36, rssKb: 497_064, name: "codex-x86_64-un", pgid: 63, tpgid: 0, sid: 36 });
  assert.equal(jobsOf(t, 36)?.length, 3);
});
test("K9 pane 이 둘인 세션 — codex pane 의 도우미는 빠지고, 다른 pane(claude)의 작업은 그대로 잡힌다", () => {
  const t = managedNative([
    [50, { ppid: 35, rssKb: 2_000, name: "sh", pgid: 50, tpgid: 0, sid: 50 }],
    [51, { ppid: 50, rssKb: 700_000, name: "claude", pgid: 51, tpgid: 0, sid: 50 }],
    [52, { ppid: 51, rssKb: 1_200, name: "zsh", pgid: 52, tpgid: 0, sid: 52 }],
  ]);
  assert.deepEqual(sessionJobDetails(t, new Map([["box-x", [36, 50]]])).get("box-x"), ["zsh(pgid 52)"]);
  t.delete(52);
  assert.equal(sessionJobDetails(t, new Map([["box-x", [36, 50]]])).get("box-x"), undefined);
});

// ── P. 재료 — 세션 id 칸 ─────────────────────────────────────────────────────────────────────────
test("P1 세션 컨테이너 프로브 칸의 출력을 sid 까지 읽는다 · comm 의 공백은 그대로 · 쓰레기 줄은 버린다", () => {
  assert.deepEqual(PS_COLUMNS_WITH_SID.split(","), ["pid=", "ppid=", "pgid=", "tpgid=", "rss=", "sid=", "comm="]);
  const t = parsePsTable([
    "   35    34    35     0   2844    35 sh",
    "   69    62    62     0 489688    35 codex",
    "  349    69   349     0  77188    35 codex-code-mode",
    "   34     1    34     0   7500    34 tmux: server",
    "  쓰레기 줄",
  ].join("\n"), { sid: true });
  assert.equal(t.size, 4);
  assert.deepEqual(t.get(349), { ppid: 69, rssKb: 77188, name: "codex-code-mode", pgid: 349, tpgid: 0, sid: 35 });
  assert.equal(t.get(34)?.name, "tmux: server");
  assert.equal(jobsOf(parsePsTable([
    "   36    35    36     0   3292    36 sh",
    "   63    36    63     0 497064    36 codex",
    "  167    63   167     0 131044    36 node",
    "  412    63   412     0  76632    36 codex-code-mode",
  ].join("\n"), { sid: true }), 36), undefined, "프로브 출력에서 판정까지 한 줄로 이어진다");
});
test("P2 sid 칸 없는 종전 출력은 종전대로 읽는다 — sid 는 없다", () => {
  const t = parsePsTable("  62418   62416   62418   62418   346544 claude\n");
  assert.deepEqual(t.get(62418), { ppid: 62416, rssKb: 346544, name: "claude", pgid: 62418, tpgid: 62418 });
});
test("P3 /proc stat 의 session 칸을 읽는다 · 없거나 0 이면 sid 를 안 싣는다", () => {
  assert.deepEqual(parseProcStat("69 (codex) S 62 62 35 0 -1 4194304"), { pgid: 62, tpgid: -1, sid: 35 });
  assert.deepEqual(parseProcStat("9 (x) S 1 42"), { pgid: 42, tpgid: -1 });
  assert.deepEqual(parseProcStat("9 (x) S 1 42 0 0 -1"), { pgid: 42, tpgid: -1 });
});
