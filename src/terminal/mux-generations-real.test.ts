// 노드 tmux 세대 — **진짜 tmux** 로 잰다 (#4931, 사양 I 절).
//
//  레거시(기본 소켓)에 있던 세션은 그대로 보이고 다뤄지고, 새 세션은 `lively-mux-<판>` 소켓에 서며, 목록은 둘을 합치고, 지목 명령은
//  각자 서버로 간다 — 그걸 **tmux 자신에게** 물어 확인한다(`#{socket_path}`). 가짜 실행기로는 «그 tmux 가 정말 그 소켓에 붙나» 를 못 잰다.
//
// ⚠ 격리(지식 tmux-experiment-isolation-tmux-env-beats-tmpdir-3545 — 이 맥미니에서 47개 세션이 날아간 사고의 규칙):
//  ① `$TMUX` 를 지운다(TMUX_TMPDIR 만으로는 격리가 안 된다 — `$TMUX` 가 이긴다) ② 소켓 폴더는 빈 임시 폴더 ③ 쓰기 전에 «내 것만
//  보이나» 를 역검증한다 ④ kill-server 를 쓰지 않는다(지울 세션만 이름으로 지운다 — 서버는 빈 채로 스스로 끝난다).
//  HOME 도 임시로 둔다 — 사람의 ~/.tmux.conf(exit-empty off 등)가 시험 서버에 안 읽히게.
import { strict as assert } from "node:assert";
import test, { after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import net from "node:net";
import { setTimeout as wait } from "node:timers/promises";

const SOCKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "mux-real-"));
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "mux-real-home-"));
const TMUX = process.platform === "win32" ? "" : spawnSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).stdout.trim();
delete process.env.TMUX;
delete process.env.TMUX_PANE;
delete process.env.LIVELY_TMUX_EXEC;
process.env.TMUX_TMPDIR = SOCKDIR;
process.env.HOME = HOME;
process.env.LIVELY_NODE_TOKEN = "test-node-token";
if (TMUX) process.env.TMUX_BIN = TMUX;
const { codexPaneScrollbackOption, tmux, sessionGoneOnNode } = await import("./tmux-exec.js");
const { configureMuxGenerations, resetMuxGenerationsForTest, muxAttachPrefix } = await import("./mux-generations.js");
const { killEmptyTmuxServer } = await import("./sessions.js");
const { muxSocketDir, binVersion } = await import("../node/mux-install.js");
const { tmuxKnowsNoStartFlag, muxSocketFor } = await import("./mux-pin.js");

const VER = TMUX ? binVersion(TMUX) : null;
const skip = !TMUX ? "tmux 없음" : !VER ? "tmux 판을 못 읽음" : false;
const SOCK = muxSocketFor(VER ?? "x");
const env = { ...process.env };
const raw = (...a: string[]) => spawnSync(TMUX || "tmux", a, { encoding: "utf8", env });
const LEGACY_ID = "box-legacy-0000aaaa";
const NEW_ID = "box-node-0000bbbb";
const PERSONAL = `sm-mux-test-${process.pid}`;   // 사람의 개인 세션 자리 — 시험 전용 이름(사람의 실제 세션 이름과 겹치지 않게)
let isolated = false;                              // 아래 역검증을 통과했을 때만 참 — 정리는 그때만 tmux 에 말한다
const SPLIT_ID = "box-node-0000cccc";             // J — 거부 중에 세우려던 세션
const CODEX_ID = "box-node-0000dddd";
const testServerPids = new Set<number>();         // J 가 멈춰 본 시험 서버(소켓이 시험 폴더 안임을 확인한 것만) — 정리 때 끝낸다

after(() => {
  //  ⚠ 격리를 확인하지 못했으면 tmux 에 아무것도 보내지 않는다 — 격리가 깨진 날 정리가 사람의 서버에 대고 돌면 안 된다(리뷰 지적).
  //  지울 세션만 **정확한 이름**(`=이름`)으로(kill-server 금지 · 앞부분 일치로 남의 세션을 잡지 않게). 서버는 세션이 0 이 되면 스스로 끝난다.
  if (isolated) for (const [flags, id] of [[[], LEGACY_ID], [[], PERSONAL], [["-L", SOCK], NEW_ID], [["-L", SOCK], SPLIT_ID], [["-L", SOCK], CODEX_ID]] as const) raw(...flags, "kill-session", "-t", `=${id}`);
  //  J 의 시험 서버 — 갈림이 재현된 판(종전 코드로 돌린 fail-first)이면 고아가 되어 이름으로 못 지운다. 멈춰 있을 수도 있으니 깨워서 끝낸다.
  for (const pid of testServerPids) { try { process.kill(pid, "SIGCONT"); process.kill(pid, "SIGTERM"); } catch { /* 이미 끝났다 */ } }
  resetMuxGenerationsForTest();
  fs.rmSync(SOCKDIR, { recursive: true, force: true });
  fs.rmSync(HOME, { recursive: true, force: true });
});

test("I 레거시 세션은 그대로 · 새 세션은 lively-mux-<판> · 목록은 합치고 · 지목은 각자 서버로 · 빈 서버 정리는 레거시를 안 끈다", { skip }, async () => {
  //  ③ 역검증 — 시험 소켓 폴더의 두 소켓 모두 서버가 없어야 한다. 남의 세션이 보이면 즉시 멈춘다.
  for (const flags of [[], ["-L", SOCK]]) {
    const r = raw(...flags, "list-sessions");
    assert.notEqual(r.status, 0, `격리 실패 — 시험 소켓에 서버가 있다: ${r.stdout}`);
    assert.match(r.stderr, /no server running|error connecting/, r.stderr);
  }
  isolated = true;
  //  종전 노드가 만들어 둔 세션 둘(노드 세션 + 사람의 개인 세션) — 기본 소켓.
  assert.equal(raw("new-session", "-d", "-s", LEGACY_ID, "sleep 600").status, 0);
  assert.equal(raw("new-session", "-d", "-s", PERSONAL, "sleep 600").status, 0);
  const defaultSock = raw("display-message", "-p", "-t", LEGACY_ID, "#{socket_path}").stdout.trim();
  assert.ok(defaultSock.startsWith(fs.realpathSync(SOCKDIR)), `시험 소켓 폴더 안이다: ${defaultSock}`);

  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const cur = { key: SOCK, socket: SOCK, bin: TMUX, noStart: tmuxKnowsNoStartFlag(VER) };
  configureMuxGenerations({ current: cur, legacy: { key: "default", socket: null, bin: TMUX, noStart: cur.noStart }, socketDir: muxSocketDir(process.env, uid), binFor: () => null });

  //  새 세션 — 제품 경로(tmux-exec)로 세운다.
  await tmux(["new-session", "-d", "-s", NEW_ID, "sleep 600"]);
  assert.equal(raw("-L", SOCK, "has-session", "-t", NEW_ID).status, 0, "새 세션은 lively-mux-<판> 서버에 섰다");
  assert.notEqual(raw("has-session", "-t", NEW_ID).status, 0, "기본 소켓엔 안 섰다");

  //  목록은 둘을 합친다.
  const names = (await tmux(["list-sessions", "-F", "#{session_name}"])).trim().split("\n").sort();
  assert.deepEqual(names, [PERSONAL, LEGACY_ID, NEW_ID].sort());

  //  지목 명령은 각자 서버로 — tmux 자신이 어느 소켓인지 답한다.
  assert.equal((await tmux(["display-message", "-p", "-t", LEGACY_ID, "#{socket_path}"])).trim(), defaultSock);
  assert.match((await tmux(["display-message", "-p", "-t", NEW_ID, "#{socket_path}"])).trim(), new RegExp(`/${SOCK.replace(/\./g, "\\.")}$`));
  await tmux(["set-option", "-t", LEGACY_ID, "@box_label", "옛 세션"]);
  assert.equal(raw("show-options", "-t", LEGACY_ID, "-v", "@box_label").stdout.trim(), "옛 세션", "레거시 세션의 옵션이 레거시 서버에 박혔다");

  //  attach 접두 — 레거시는 플래그 없이, 새 세션은 -L. 둘 다 -N(서버를 새로 띄우지 않는다 — #4605)이면 판이 3.2 이상일 때.
  const n = cur.noStart ? ["-N"] : [];
  assert.deepEqual((await muxAttachPrefix(LEGACY_ID, { timeoutMs: 5_000, env: process.env }))?.argv, [TMUX, ...n]);
  assert.deepEqual((await muxAttachPrefix(NEW_ID, { timeoutMs: 5_000, env: process.env }))?.argv, [TMUX, "-L", SOCK, ...n]);

  //  gone — 살아 있음 → 지운 뒤 끝남(그 세션의 세대로 판정).
  assert.equal(await sessionGoneOnNode(LEGACY_ID), false);
  await tmux(["kill-session", "-t", LEGACY_ID]);
  assert.equal(await sessionGoneOnNode(LEGACY_ID), true);
  assert.equal(await sessionGoneOnNode(NEW_ID), false);

  //  빈 서버 정리 — 레거시(사람의 개인 세션이 남은 기본 소켓)는 그대로. 새 세대는 세션이 있어 그대로.
  await killEmptyTmuxServer();
  assert.equal(raw("has-session", "-t", `=${PERSONAL}`).status, 0, "사람의 개인 세션이 산다");
  assert.equal(raw("-L", SOCK, "has-session", "-t", NEW_ID).status, 0);
});

//  J(#6163) — ★진짜 tmux: 살아 있는 서버가 연결을 거부하는 순간(과부하로 listen 대기열이 찬 상태)에 새 세션을 만들어도 서버가 둘로 갈리지 않는다.
//   만드는 법(#4605 재현): 시험 서버를 SIGSTOP 하고 그 소켓에 연결을 200개 쌓는다 — 맥은 대기열(128)이 차면 다음 연결을 곧바로 거부한다.
//   종전 코드는 이때 `new-session` 이 소켓을 지우고 서버를 새로 띄웠다(소켓 inode 가 바뀐다 · 옛 서버는 세션을 쥔 채 고아 — 2026-12-12 맥미니).
//   관측: 소켓 inode · 그 경로에 답하는 서버 pid · 옛 세션이 그대로 보이나 · 풀린 뒤 같은 서버에 서나.
//   ⚠ 맥 전용 — 리눅스는 대기열이 차면 거부하지 않고 기다린다(이 갈림은 맥 노드에서 난다). I 의 역검증을 지난 뒤에만 돈다.
test("J ★살아 있는 서버가 연결을 거부하는 순간 새 세션을 만들어도 서버가 둘로 갈리지 않는다(#6163)", { skip: skip || (process.platform !== "darwin" ? "맥 전용" : false) }, async () => {
  assert.ok(isolated, "I 의 역검증을 지난 뒤에만 돈다");
  const sockPath = raw("-L", SOCK, "display-message", "-p", "#{socket_path}").stdout.trim();
  assert.ok(sockPath.startsWith(fs.realpathSync(SOCKDIR)), `시험 소켓 폴더 안이다: ${sockPath}`);
  const pid = Number(raw("-L", SOCK, "display-message", "-p", "#{pid}").stdout.trim());
  assert.ok(pid > 1, "시험 서버 pid");
  testServerPids.add(pid);
  const ino0 = fs.statSync(sockPath).ino;
  const conns: net.Socket[] = [];
  process.kill(pid, "SIGSTOP");
  try {
    for (let i = 0; i < 200; i++) { const c = net.connect(sockPath); c.on("error", () => { /* 거부된 연결 */ }); conns.push(c); }
    await new Promise((r) => setTimeout(r, 300));
    //  배선 — 거부가 실제로 일어난다(`-N` 이라 이 확인 자체는 서버를 띄우지 않는다)
    const probe = raw("-L", SOCK, "-N", "has-session", "-t", NEW_ID);
    assert.notEqual(probe.status, 0, "멈춘 서버에 대기열이 차 연결이 거부된다");
    assert.match(probe.stderr, /no server running|error connecting/, probe.stderr);
    await assert.rejects(tmux(["new-session", "-d", "-s", SPLIT_ID, "sleep 600"]), (e: unknown) => /살아 있는데 연결을 받지 못해/.test(String((e as { stderr?: unknown })?.stderr ?? e)));
    assert.equal(fs.statSync(sockPath).ino, ino0, "소켓이 바뀌지 않았다 — 서버를 하나 더 띄우지 않았다");
  } finally {
    for (const c of conns) c.destroy();
    process.kill(pid, "SIGCONT");
  }
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(Number(raw("-L", SOCK, "display-message", "-p", "#{pid}").stdout.trim()), pid, "그 경로엔 여전히 원래 서버가 답한다");
  assert.equal(raw("-L", SOCK, "has-session", "-t", NEW_ID).status, 0, "옛 세션이 그대로 보인다");
  await tmux(["new-session", "-d", "-s", SPLIT_ID, "sleep 600"]);
  assert.equal(raw("-L", SOCK, "has-session", "-t", SPLIT_ID).status, 0, "풀린 뒤엔 같은 서버에 선다");
  assert.equal(Number(raw("-L", SOCK, "display-message", "-p", "#{pid}").stdout.trim()), pid);
});

test("코덱스의 화면 지우기는 이전 화면을 pane 스크롤백에 넣지 않는다", { skip }, async (t) => {
  assert.ok(isolated, "시험 소켓을 확인한 후에만 실행한다");
  const opt = raw("-L", SOCK, "show-options", "-Apv", "-t", NEW_ID, "scroll-on-clear");
  if (opt.status !== 0) { t.skip("이 tmux 버전은 scroll-on-clear를 지원하지 않는다"); return; }
  assert.equal(opt.stdout.trim(), "on", "다른 pane은 기본 스크롤 설정을 쓴다");

  const render = "printf 'session banner\\033[H\\033[Jsession banner\\r\\nrender complete'; sleep 600";
  await tmux(["new-session", "-d", "-s", CODEX_ID, render, ";", ...codexPaneScrollbackOption(CODEX_ID)]);
  let screen = "";
  for (let i = 0; i < 40; i++) {
    screen = await tmux(["capture-pane", "-p", "-t", CODEX_ID, "-S", "-100"]);
    if (screen.includes("render complete")) break;
    await wait(25);
  }
  assert.match(screen, /render complete/);
  assert.equal(screen.match(/session banner/g)?.length, 1);
});
