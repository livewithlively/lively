import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CODEX_CACHE_JS } from "./codex-resume-cache.js";

const id = "01a23b42-392e-760b-b779-7d39a919cc99";
const other = "01a23b42-392e-760b-b779-7d39a919dd00";

test("중계가 표준 입력을 닫지 않아도 한 줄을 읽고 응답한 뒤 끝난다", { skip: process.platform !== "linux" }, async () => {
  const child = spawn(process.execPath, ["-e", CODEX_CACHE_JS], { timeout: 2500 });
  const result = once(child, "close");
  let stdout = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stdin.write(JSON.stringify({ op: "restore", id, local: tmpdir() }) + "\n");
  const [code, signal] = await result;
  assert.equal(signal, null);
  assert.equal(code, 0);
  assert.equal(stdout, "false");
});

// 실행 중인 DB의 마지막 행은 WAL에만 있다. 운영과 같은 표 이름으로 실제 SQLite 복사본을 다시 연다.
test("코덱스 회수 후 복원", { skip: process.platform !== "linux" }, async t => {
  const home = mkdtempSync(join(tmpdir(), "codex-restore-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const db = join(home, "local");
  const root = join(home, ".codex", "sessions", "2026", "12", "30");
  mkdirSync(root, { recursive: true });
  mkdirSync(db);
  const rollout = join(root, "rollout-2026-12-30T10-11-12-" + id + ".jsonl");
  const data = '{"type":"session_meta","payload":{"id":"' + id + '"}}\n';
  writeFileSync(rollout, data);
  const state = new DatabaseSync(join(db, "state_5.sqlite"));
  state.exec("PRAGMA journal_mode=WAL; CREATE TABLE remote_control_enrollments(id TEXT); CREATE TABLE threads(id TEXT, rollout_path TEXT, history_mode TEXT DEFAULT 'paginated'); CREATE TABLE backfill_state(id, status, last_watermark); INSERT INTO backfill_state VALUES(1,'complete','last');");
  state.prepare("INSERT INTO threads(id,rollout_path) VALUES(?,?)").run(id, rollout);
  const history = new DatabaseSync(join(db, "thread_history_1.sqlite"));
  history.exec("PRAGMA journal_mode=WAL; CREATE TABLE thread_history_projection_state(thread_id TEXT, next_rollout_byte_offset INTEGER)");
  history.prepare("INSERT INTO thread_history_projection_state VALUES(?,?)").run(id, data.length);
  writeFileSync(join(db, "logs_2.sqlite"), "로그");
  const run = (op: string, local: string, thread = id, version = "0.180.0") => {
    const p = spawnSync(process.execPath, ["-e", CODEX_CACHE_JS], {
      input: JSON.stringify({ op, local, id: thread, version }) + "\n",
      env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 5000,
    });
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout);
  };
  const out = join(home, "new");
  try {
    assert.equal(run("restore", out), false);
    assert.equal(run("save", db), true);
    await t.test("실행 중인 색인에 덮어쓰지 않는다", () => {
      assert.equal(run("restore", db), false);
      assert.equal(readFileSync(join(db, "logs_2.sqlite"), "utf8"), "로그");
    });
  } finally {
    state.close();
    history.close();
  }
  await t.test("다른 버전과 다른 대화, 번호 누락은 원래 복원에 맡긴다", () => {
    assert.equal(run("restore", out, id, "0.181.0"), false);
    assert.equal(run("restore", out, other), false);
    assert.equal(run("restore", out, ""), false);
    assert.equal(existsSync(out), false);
  });
  await t.test("기록 끝에 정확히 도달한 색인의 마지막 항목을 복원하고 로그는 복사하지 않는다", () => {
    assert.equal(run("restore", out), true);
    assert.equal(existsSync(join(out, "logs_2.sqlite")), false);
    const restored = new DatabaseSync(join(out, "thread_history_1.sqlite"));
    assert.equal(restored.prepare("SELECT thread_id FROM thread_history_projection_state").get()?.thread_id, id);
    restored.close();
    assert.equal(readFileSync(rollout, "utf8"), data);
  });
  await t.test("다른 대화가 생기면 그 대화부터 코덱스가 색인한다", () => {
    writeFileSync(join(root, "rollout-2026-12-30T11-15-12-" + other + ".jsonl"), "{}\n");
    const extra = join(home, "after-new");
    assert.equal(run("restore", extra), true);
    const changed = new DatabaseSync(join(extra, "state_5.sqlite"));
    const progress = changed.prepare("SELECT * FROM backfill_state").get();
    assert.equal(progress?.status, "pending");
    assert.equal(progress?.last_watermark, "sessions/2026/12/30/rollout-2026-12-30T10-11-12-" + id + ".jsonl");
    changed.close();
  });
  await t.test("같은 길이로 원본이 바뀌어도 낡은 내용을 표시하지 않는다", () => {
    writeFileSync(rollout, data.replace(id, other));
    assert.equal(run("restore", join(home, "stale")), false);
    assert.equal(existsSync(join(home, "stale")), false);
    writeFileSync(rollout, data);
  });
  await t.test("표시용 사본 손상 시 일부만 복원하지 않는다", () => {
    const cache = join(home, ".codex", ".lively-resume-v1");
    const entry = readdirSync(cache)[0];
    writeFileSync(join(cache, entry, "thread_history_1.sqlite"), "bad");
    assert.equal(run("restore", join(home, "bad")), false);
    assert.equal(existsSync(join(home, "bad")), false);
  });

  await t.test("화면 기록이 다른 대화에만 있으면 기존 형식의 대화에서만 목록을 재사용한다", () => {
    const index = new DatabaseSync(join(db, "state_5.sqlite"));
    const screens = new DatabaseSync(join(db, "thread_history_1.sqlite"));
    const path = join(root, "rollout-2026-12-30T11-15-12-" + other + ".jsonl");
    // 변환해 온 대화에는 표시용 행이 없고 코덱스가 따로 연 대화의 행만 있다.
    index.prepare("INSERT INTO threads(id,rollout_path) VALUES(?,?)").run(other, path);
    screens.prepare("UPDATE thread_history_projection_state SET thread_id=?, next_rollout_byte_offset=0").run(other);
    screens.close();
    try {
      assert.equal(run("save", db), false, "페이지 형식이면 해당 대화의 화면 기록이 필요하다");
      index.prepare("UPDATE threads SET history_mode='legacy' WHERE id=?").run(id);
      assert.equal(run("save", db), true);
    } finally { index.close(); }
    const local = join(home, "legacy");
    assert.equal(run("restore", local), true);
    assert.equal(existsSync(join(local, "thread_history_1.sqlite")), false, "다른 대화의 화면은 가져오지 않는다");
    const restored = new DatabaseSync(join(local, "state_5.sqlite"));
    try {
      assert.equal(restored.prepare("SELECT rollout_path FROM threads WHERE id=?").get(id)?.rollout_path, rollout);
      assert.equal(restored.prepare("SELECT status FROM backfill_state").get()?.status, "complete");
    } finally { restored.close(); }
    writeFileSync(rollout, data.replace(id, other));
    assert.equal(run("restore", join(home, "stale-legacy")), false, "표시용 행이 없어도 원문 전체를 대조한다");
    assert.equal(existsSync(join(home, "stale-legacy")), false);
    writeFileSync(rollout, data);
  });
  await t.test("기존 형식만 열어 화면 데이터베이스 자체가 없는 경우에도 목록을 복원한다", () => {
    rmSync(join(db, "thread_history_1.sqlite"));
    assert.equal(run("save", db, other), false, "페이지 형식은 여전히 화면 기록이 필요하다");
    assert.equal(run("save", db), true);
    const local = join(home, "legacy-only");
    assert.equal(run("restore", local), true);
    assert.equal(existsSync(join(local, "state_5.sqlite")), true);
    assert.equal(existsSync(join(local, "thread_history_1.sqlite")), false);
  });
});
