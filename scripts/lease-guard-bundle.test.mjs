// #6704 — 노드에 실려 나가는 감시 본문 그대로를 띄워, 임대가 끝난 프로세스를 정말 멈추는지 본다. 묶기 전 파일만 시험하면 배포본이 뜨자마자 죽어도 모른다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { leaseGuardSource } from "./lease-guard-bundle.mjs";
import { procRef } from "../dist/node/proc-control.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
test("배포본의 감시가 스스로 떠서 만료된 세션을 멈춘다", { skip: process.platform === "win32" ? "윈도우는 실기기에서 확인한다" : false }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "guard-")), id = "box-guard-" + process.pid.toString(16).padStart(8, "0"), log = join(dir, "log");
  const text = await leaseGuardSource(join(dirname(fileURLToPath(import.meta.url)), ".."));
  assert.ok(text.length < 60_000, `감시 본문이 ${text.length}바이트다`);
  await writeFile(join(dir, "guard.mjs"), text);
  const pane = spawn("/bin/sh", ["-c", '"$@"; exit $?', "lively-seat", "/bin/sh", "-c", 'while :; do echo x >> "$0"; sleep 0.05; done', log], { stdio: "ignore", detached: true, env: { ...process.env, LIVELY_SESSION_ID: id } });
  await writeFile(join(dir, id + ".json"), JSON.stringify({ v: 1, session: id, run: id, attempt: "a", procs: [await procRef(pane.pid)], leaseUntil: Date.now() + 1_000, frozen: null, frozenAt: null, retired: [] }));
  const guard = spawn(process.execPath, [join(dir, "guard.mjs"), dir, "v1"], { stdio: ["ignore", "ignore", "pipe"] });
  let err = ""; guard.stderr.on("data", (d) => { err += d; });
  t.after(async () => { guard.kill("SIGKILL"); try { process.kill(-pane.pid, "SIGKILL"); } catch { /* 이미 끝났다 */ } await rm(dir, { recursive: true, force: true }); });
  const frozen = async () => JSON.parse(await readFile(join(dir, id + ".json"), "utf8")).frozen;
  for (const end = Date.now() + 10_000; Date.now() < end && await frozen() !== "lease"; ) await wait(100);
  assert.equal(await frozen(), "lease", err.slice(0, 500));
  const size = async () => (await readFile(log, "utf8")).length, at = await size(); await wait(400);
  assert.equal(await size(), at, "멈춘 뒤에는 한 줄도 쓰지 않는다");
});
