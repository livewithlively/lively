#!/usr/bin/env node
// @lively-test exclusive — SIGKILL 시각(3초) 전에 스스로 멈추고 기록을 남기는지 벽시계로 잰다(혼자 돈다, scripts/test-runner-schedule.mjs).
// project-push up-sync 훅 (#905 C3) — 가짜 게이트웨이 + 진짜 훅 프로세스 e2e.
//  실행: node kit/hooks/project-push.test.mjs   (npm test 체인)
//
//  이 훅은 **팀 공유문서를 지우고 덮을 수 있다.** 그래서 여기 계약은 대부분 "무엇을 안 하는가"다:
//   🔴 sync="both" 아니면 아무것도 안 한다(기존 설치 전원 무영향 — 옵트인).
//   🔴 서버가 우리 기준선(last_pull) 이후 바뀐 파일은 **절대 안 올린다** — 올리면 남의 작업이 사라진다.
//   🔴 삭제는 **원장에 있는 것만** 전파한다 — '로컬에 없음'은 '지웠음'과 '애초에 안 받았음'을 구분 못 한다.
//   🔴 판정 근거(서버 매니페스트·로컬 walk)가 불완전하면 삭제도 신규 판정도 통째로 포기한다.
//   🔴 코드(git 서브트리)·숨김·서버 생성물(AGENTS.md)은 절대 안 올리고 안 지운다.
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";

const HOOK = path.join(fileURLToPath(import.meta.url), "..", "examples", "project-push.org-hook.mjs");
const PROJECT_ID = 905;
let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };

// ── 가짜 게이트웨이 — 서버 상태 + 받은 PUT/DELETE 기록 ──
let SERVER = {};          // path → { body, mtime }
let TRUNCATED = false;    // 서버 매니페스트가 상한(5000)에 잘렸는가
let HIDDEN = {};          // 서버에 **있지만** 잘린 매니페스트에는 안 보이는 문서(path → { body, mtime })
let heads = [];           // 받은 파일 HEAD(경로) — «그 경로 하나를 직접 물었나»
let HEAD_FAIL = 0;        // 0 이 아니면 파일 HEAD 에 이 상태 코드로 답한다(서버 오류 · 권한 — «모른다»)
let HEAD_BARE = false;    // true 면 200 에 크기 · 시각 머리를 싣지 않는다(옛 게이트웨이 — «있다» 만 안다)
let SLOW_MS = 0;          // 모든 응답을 이만큼 지연 — 느린 게이트웨이(데드라인 계약 검증용)
let puts = [], deletes = [];
let manifests = 0;        // 받은 목록 요청 수 — «네트워크를 타지 않았나»
let COND_PUT = true;      // 서버가 조건부 올리기(X-Lively-If-State)를 지키나 — false 면 옛 게이트웨이(목록에 cond_put 없음, 머리 무시)
let PUT_RACE = null;      // 함수면 PUT 본문을 다 받은 뒤 조건을 보기 직전에 부른다 — «올리는 사이 남이 고침» 을 만든다
let PUT_FAIL = 0;         // 0 이 아니면 PUT 에 이 상태 코드로 답한다(서버가 받지 않음)
// 케이스 경계 — reset() 마다 증가한다. **데드라인 케이스(SLOW_MS=1500)는 훅이 스스로 끝나면서 in-flight 요청을
//  남긴다.** 그 요청은 최대 1.5초 뒤에 이 핸들러에서 깨어나는데, 그 사이 다음 케이스가 시작돼 있으면
//  남의 puts/SERVER 를 오염시켜 **엉뚱한 케이스가 깨진다**(윈도우 러너에서 실측: NFD 케이스가 `a.md` 를
//  올린 것으로 보였다 — 그건 두 케이스 앞 데드라인 케이스의 늦은 PUT 이었다). 요청이 **도착한** 케이스를
//  기억해 두고, 깨어났을 때 케이스가 바뀌었으면 아무것도 건드리지 않는다.
let epoch = 0;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const chunks = [];
  const at = epoch;
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => setTimeout(() => {
    if (at !== epoch) {   // 앞 케이스가 남긴 늦은 요청 — 그 훅은 이미 죽었다(응답도 받을 데가 없다)
      try { res.writeHead(503); res.end("{}"); } catch { /* 소켓이 이미 닫혔다 */ }
      return;
    }
    if (u.pathname === `/api/ui/v6/projects/${PROJECT_ID}/shared/manifest`) {
      manifests++;
      const files = Object.entries(SERVER).map(([p, v]) => ({ path: p, mtime: v.mtime, size: Buffer.byteLength(v.body) }));
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ files, newest: Math.max(0, ...files.map((f) => f.mtime)), count: files.length, truncated: TRUNCATED, ...(COND_PUT ? { cond_put: true } : {}) }));
    }
    if (u.pathname === `/api/ui/v6/projects/${PROJECT_ID}/file` && (req.method === "HEAD" || req.method === "GET")) {
      const p = u.searchParams.get("path");
      heads.push(p);
      if (HEAD_FAIL) { res.writeHead(HEAD_FAIL); return res.end(); }
      const f = SERVER[p] || HIDDEN[p];   // 진짜 라우트와 동형 — 있으면 200(X-File-Mtime · X-File-Size), 없으면 404(익스프레스는 HEAD 를 GET 핸들러로 보낸다)
      res.writeHead(f ? 200 : 404, f && !HEAD_BARE ? { "x-file-mtime": String(f.mtime), "x-file-size": String(Buffer.byteLength(f.body)) } : {});
      return res.end();
    }
    if (u.pathname === `/api/ui/v6/projects/${PROJECT_ID}/file` && req.method === "PUT") {
      const p = u.searchParams.get("path");
      if (PUT_FAIL) { puts.push({ path: p, refused: PUT_FAIL }); res.writeHead(PUT_FAIL); return res.end("{}"); }
      // 진짜 라우트와 동형 — 본문을 다 받은 뒤 바꾸기 직전에 조건을 본다. 다르면 412, 목적지 무손상.
      if (PUT_RACE) PUT_RACE(p);
      const cond = COND_PUT ? req.headers["x-lively-if-state"] : undefined;
      if (cond) {
        const cur = SERVER[p] || HIDDEN[p];
        const now = cur ? `${Buffer.byteLength(cur.body)}:${cur.mtime}` : "absent";
        if (now !== cond) { puts.push({ path: p, refused: 412 }); res.writeHead(412); return res.end("{}"); }
      }
      puts.push({ path: p, body: Buffer.concat(chunks).toString() });
      SERVER[p] = { body: Buffer.concat(chunks).toString(), mtime: Date.now() };
      res.writeHead(200, { "content-type": "application/json" });   // 진짜 라우트와 동형 — 결과 mtime/size 반환
      return res.end(JSON.stringify({ ok: true, mtime: SERVER[p].mtime, size: Buffer.byteLength(SERVER[p].body) }));
    }
    if (u.pathname === `/api/ui/v6/projects/${PROJECT_ID}/file` && req.method === "DELETE") {
      const p = u.searchParams.get("path");
      deletes.push(p); delete SERVER[p];
      res.writeHead(200); return res.end("{}");
    }
    res.writeHead(404); res.end();
  }, SLOW_MS));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const root = await fsp.mkdtemp(path.join(os.tmpdir(), "lively-push-"));
const HOOK_TMP = path.join(root, ".hook-tmp");
async function mkProj(name, marker, files = {}, ledger = null) {
  const dir = path.join(root, name);
  await fsp.mkdir(path.join(dir, ".lively"), { recursive: true });
  await fsp.writeFile(path.join(dir, ".lively", "project.json"), JSON.stringify(marker, null, 2) + "\n");
  const led = ledger ? JSON.parse(JSON.stringify(ledger)) : null;
  for (const [p, body] of Object.entries(files)) {
    await fsp.mkdir(path.dirname(path.join(dir, p)), { recursive: true });
    await fsp.writeFile(path.join(dir, p), body);
    // 🔴 원장에 기준선이 있는 파일은 **«받은 그대로»** 를 표현해야 한다 — 그 상태의 정의가
    //  «로컬 mtime == 기준선 mtime» 이기 때문이다(pull 이 다운로드 후 utimes 로 만드는 상태).
    //  종전 픽스처는 파일을 «지금 시각» 으로 써서 기준선과 달랐고, 그러면 «받은 그대로» 와 «로컬에서 고쳤다» 가
    //  구분되지 않는 **현실에 없는 상태**가 된다.
    //  ⚠ utimes 로 찍은 값을 그대로 믿으면 안 된다 — 파일시스템 시각 정밀도가 낮으면(일부 CI 오버레이 fs)
    //   ms 가 잘려 되읽은 값이 달라진다(실측: macOS 통과 · 리눅스 CI 실패). 그래서 **찍고 되읽어** 그 값을
    //   기준선으로 삼는다. 테스트가 재려는 건 시각의 정확도가 아니라 «둘이 같다» 는 사실이다.
    const b = led && led[p];
    if (b && typeof b.mtime === "number") {
      const t = new Date(b.mtime);
      await fsp.utimes(path.join(dir, p), t, t);
      b.mtime = Math.floor((await fsp.stat(path.join(dir, p))).mtimeMs);
    }
  }
  if (led) await fsp.writeFile(path.join(dir, ".lively", "sync-ledger.json"), JSON.stringify({ v: 2, files: led, tombs: {} }, null, 2) + "\n");
  return dir;
}
// hookTimeoutMs = run-custom 이 넘겨주는 '내가 SIGKILL 되는 시각'(LIVELY_HOOK_TIMEOUT_MS). 훅은 그 70% 에서 자력 종료한다.
//  extra = 훅 입력(stdin JSON)에 더 실을 것 — Stop 판의 마지막 답(last_assistant_message) 등. 돌려주는 값은 훅의 stdout 이다.
//  env = 훅 프로세스에 더 실을 환경 변수(서버 상한을 낮춰 «상한 초과» 를 작은 파일로 재는 등).
async function runHook(dir, hookTimeoutMs = null, extra = null, env = null) {
  const c = spawn(process.execPath, [HOOK], {
    cwd: dir,
    env: {
      ...process.env, ...sandboxEnv({ tmp: HOOK_TMP }), LIVELY_TOKEN: "t", LIVELY_GATEWAY_URL: BASE, LIVELY_HOME: dir,
      ...(hookTimeoutMs ? { LIVELY_HOOK_TIMEOUT_MS: String(hookTimeoutMs) } : {}),
      ...(env || {}),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  c.stdout.on("data", (b) => { out += b; });
  c.stdin.end(JSON.stringify({ cwd: dir, ...(extra || {}) }));
  const code = await new Promise((r) => c.on("close", r));   // close — stdout 을 끝까지 읽은 뒤
  assert.equal(code, 0, "훅은 절대 세션을 막지 않는다(exit 0)");
  return out;
}
// Stop 판 입력 — 마지막 답을 싣는다(하네스가 Stop 훅에 주는 모양).
const stopWith = (reply, more = {}) => ({ hook_event_name: "Stop", last_assistant_message: reply, ...more });
const blockOf = (out) => { try { const j = JSON.parse(String(out || "").trim()); return j && j.decision === "block" ? j : null; } catch { return null; } };
const upOf = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, ".lively", "sync-up.json"), "utf8")); } catch { return null; } };
// 새 판의 결과 기록(ended)과 프로세스 종료 때 걷히는 잠금이 모두 끝나야 다음 시도를 넘길 수 있다.
// CI 51129085136: ended 직후 다음 턴을 띄우면 아직 살아 있는 앞 판에 얹혀 새 판이 시작되지 않았다.
const waitBg = (dir, ms = 20000) => waitBgId(dir, undefined, ms);
async function waitBgId(dir, prevId, ms = 20000) {
  const record = path.join(dir, ".lively", "push-bg.json");
  const lock = path.join(dir, ".lively", "push-bg.lock");
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    let o = null;
    try { o = JSON.parse(fs.readFileSync(record, "utf8")); } catch { /* 아직 없음 · 쓰는 중 */ }
    if (o?.ended && typeof o.id === "string" && o.id && o.id !== prevId) {
      // 잠금이 정말 사라진 경우만 통과시킨다. 접근 오류도 false로 돌리는 existsSync를 쓰지 않는다.
      try { fs.lstatSync(lock); }
      catch (e) { if (e?.code === "ENOENT") return o; throw e; }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}
const MIB = 1024 * 1024;
const INLINE = 25 * MIB;   // 이 크기까지는 훅 안에서, 넘으면 뒤에서 올린다(훅의 INLINE_MAX_BYTES)
async function mkBig(file, bytes) { await fsp.writeFile(file, ""); await fsp.truncate(file, bytes); }   // 내용 없이 크기만
const ledgerOf = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, ".lively", "sync-ledger.json"), "utf8")).files; } catch { return null; } };
// 훅 상태도 비운다 — 안 비우면 앞 시험의 훑기가 느렸던 러너에서 PostToolUse 판이 자기제한에 걸려 아무것도 올리지 않는다.
const clearHookState = () => fs.rmSync(path.join(HOOK_TMP, "lively-hooks"), { recursive: true, force: true });
const reset = () => { epoch++; clearHookState(); puts = []; deletes = []; heads = []; manifests = 0; COND_PUT = true; PUT_RACE = null; PUT_FAIL = 0; SERVER = {}; HIDDEN = {}; TRUNCATED = false; SLOW_MS = 0; HEAD_FAIL = 0; HEAD_BARE = false; };
// 원장 항목 = '우리가 받은 서버 버전의 신원'. 서버 상태에서 그대로 떠서 만든다.
const heldFrom = (paths) => Object.fromEntries(paths.map((p) => [p, { mtime: SERVER[p].mtime, size: Buffer.byteLength(SERVER[p].body) }]));

try {
  // ── 🔴 옵트인 — sync 가 both 가 아니면 **아무것도 안 한다**(기존 설치 전원 무영향) ──
  for (const mode of [{ sync: "none" }, { sync: "pull" }, {}]) {
    reset();
    const dir = await mkProj(`optin-${mode.sync || "unset"}`, { project_id: PROJECT_ID, ...mode }, { "doc.md": "로컬 변경" });
    await runHook(dir);
    assert.equal(puts.length, 0, `sync=${mode.sync || "(미명시)"} 인데 올렸다 — 옵트인 위반`);
    assert.equal(upOf(dir), null, "동작 안 했으면 기록도 남기지 않는다");
  }
  ok("🔴 sync 가 both 가 아니면(none·pull·미명시) 아무것도 안 올림 — 옵트인");

  // ── 새 문서 → 올린다 ──
  {
    reset();
    const dir = await mkProj("new-doc", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "새문서.md": "내용", "sub/깊은문서.md": "안쪽" });
    await runHook(dir);
    assert.deepEqual(puts.map((p) => p.path).sort(), ["sub/깊은문서.md", "새문서.md"]);
    assert.equal(puts.find((p) => p.path === "새문서.md").body, "내용");
    assert.equal(upOf(dir).pushed, 2);
    ok("서버에 없는 새 문서(하위 폴더 포함) → 올림");
  }

  // ── 🔴 서버가 기준선 이후 바뀌었으면 **안 올린다**(남의 작업 보호) ──
  {
    reset();
    const lastPull = 1_000_000;
    SERVER = { "doc.md": { body: "남이 고친 서버본", mtime: lastPull + 5000 } };  // 우리가 받아간 뒤에 바뀜
    const dir = await mkProj("conflict", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, { "doc.md": "내 로컬 변경" });
    await runHook(dir);
    assert.equal(puts.length, 0, "🔴 서버가 그 사이 바뀌었는데 올렸다 — 남의 작업이 사라진다");
    assert.equal(SERVER["doc.md"].body, "남이 고친 서버본", "서버 본문이 보존돼야 함");
    const up = upOf(dir);
    assert.equal(up.conflicts.length, 1);
    assert.equal(up.conflicts[0].path, "doc.md");
    ok("🔴 서버가 기준선(last_pull) 이후 바뀐 파일 → 안 올리고 충돌로 기록(남의 작업 보호)");
  }

  // ── 서버가 기준선 이후 안 바뀌었으면 → 올린다(로컬만 변경) ──
  {
    reset();
    const lastPull = 1_000_000;
    SERVER = { "doc.md": { body: "옛 서버본", mtime: lastPull - 5000 } };
    const dir = await mkProj("safe-push", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, { "doc.md": "내 로컬 변경(더 김)" });
    await runHook(dir);
    assert.equal(puts.length, 1, "로컬만 바뀐 건 올려야 함");
    assert.equal(puts[0].body, "내 로컬 변경(더 김)");
    assert.equal(upOf(dir).conflicts.length, 0);
    ok("서버는 그대로 · 로컬만 변경 → 안전하게 올림");
  }

  // ── 우리가 올린 파일을 한 번 더 고쳤다 → 올린다 (#4135) ──
  //  서버 사본이 원장 기준선 그대로다(= 우리가 마지막으로 맞춘 판 · 그 뒤로 아무도 안 고쳤다). 서버 mtime 은 우리가 올린
  //  시각이라 last_pull 보다 뒤지만, 그건 남의 변경이 아니다. 종전엔 이 파일이 영영 충돌로 남았다(마커에 last_pull 이 없어도).
  for (const marker of [{}, { last_pull: 1_000_000 }]) {
    reset();
    SERVER = { "시안.html": { body: "첫 판", mtime: 2_000_000 } };          // last_pull(없음·1_000_000)보다 뒤에 올라간 첫 판
    const held = heldFrom(["시안.html"]);
    const dir = await mkProj(`own-upload-edited-${marker.last_pull ? "lp" : "nolp"}`, { project_id: PROJECT_ID, sync: "both", ...marker }, { "시안.html": "첫 판" }, held);
    await fsp.writeFile(path.join(dir, "시안.html"), "고친 둘째 판(더 김)");    // 그 뒤 로컬에서 고쳤다(mtime = 지금)
    await runHook(dir);
    assert.deepEqual(puts.map((p) => p.path), ["시안.html"], "우리가 올린 파일의 수정분이 안 올라갔다");
    assert.equal(puts[0].body, "고친 둘째 판(더 김)");
    assert.deepEqual(upOf(dir).conflicts, []);
    //  올린 뒤 원장 기준선은 서버가 돌려준 새 값이고, 로컬 mtime 도 그 값이다 → 같은 파일을 또 고쳐도 다시 올라간다.
    const led2 = JSON.parse(fs.readFileSync(path.join(dir, ".lively", "sync-ledger.json"), "utf8")).files["시안.html"];
    assert.equal(led2.mtime, SERVER["시안.html"].mtime);
    await fsp.writeFile(path.join(dir, "시안.html"), "고친 셋째 판(더더 김)");
    puts = [];
    await runHook(dir);
    assert.deepEqual(puts.map((p) => p.body), ["고친 셋째 판(더더 김)"], "두 번째 수정분이 안 올라갔다");
  }
  ok("우리가 올린 파일을 다시 고침(서버 사본 = 원장 기준선) → last_pull 이 없어도 · 낮아도 올림 · 거듭 고쳐도 올림");

  // ── 🔴 기준선이 있어도 서버 사본이 그 기준선과 다르면 **안 올린다**(그 사이 남이 고쳤다) ──
  for (const changed of [{ body: "남이 고친 판", mtime: 3_000_000 }, { body: "같은 시각 · 다른 크기의 판", mtime: 2_000_000 }]) {
    reset();
    SERVER = { "시안.html": { body: "첫 판", mtime: 2_000_000 } };
    const held = heldFrom(["시안.html"]);
    const dir = await mkProj(`baseline-but-server-moved-${changed.mtime}`, { project_id: PROJECT_ID, sync: "both" }, { "시안.html": "첫 판" }, held);
    SERVER["시안.html"] = changed;                                             // 우리가 맞춘 뒤 서버가 바뀌었다
    await fsp.writeFile(path.join(dir, "시안.html"), "내가 고친 판(더 김)");
    await runHook(dir);
    assert.equal(puts.length, 0, "🔴 서버 사본이 기준선과 다른데 올렸다 — 남의 작업이 사라진다");
    assert.equal(SERVER["시안.html"].body, changed.body);
    assert.equal(upOf(dir).conflicts.length, 1);
    assert.equal(upOf(dir).conflicts[0].path, "시안.html");
  }
  ok("🔴 기준선이 있어도 서버 사본이 기준선과 다르면(시각 또는 크기) → 안 올리고 충돌로 기록");

  // ── 🔴 원장에 없는 파일은 **안 지운다** — '로컬에 없음' ≠ '지웠음'(애초에 안 받았을 수 있다) ──
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "안받은문서.md": { body: "서버 문서", mtime: lastPull - 1000 } };
    const dir = await mkProj("no-ledger-no-delete", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, {});
    await runHook(dir);   // 원장 없음
    assert.equal(deletes.length, 0, "🔴 받은 적 없는 파일을 지웠다 — 예산초과·실패로 못 받은 남의 문서가 이렇게 사라진다");
    assert.ok(SERVER["안받은문서.md"], "서버 문서 보존");
    ok("🔴 원장에 없는(=받은 적 없는) 서버 문서는 로컬에 없어도 안 지움");
  }

  // ── ✅ 원장에 있고(받았었다) 서버가 그때 그대로 → **지운다**(C3 삭제 전파의 본체) ──
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "지운문서.md": { body: "받았던 문서", mtime: lastPull - 1000 }, "남길문서.md": { body: "그대로", mtime: lastPull - 1000 } };
    const dir = await mkProj(
      "delete-propagates", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull },
      { "남길문서.md": "그대로" },                       // 지운문서.md 만 로컬에서 사라짐
      heldFrom(["지운문서.md", "남길문서.md"]),
    );
    await runHook(dir);
    assert.deepEqual(deletes, ["지운문서.md"], "받아뒀다가 로컬에서 지운 문서는 서버에서도 지워야 함");
    assert.equal(SERVER["지운문서.md"], undefined);
    assert.ok(SERVER["남길문서.md"], "로컬에 있는 문서를 지우면 안 된다");
    assert.equal(upOf(dir).deleted, 1);
    assert.deepEqual(Object.keys(ledgerOf(dir)), ["남길문서.md"], "지운 항목은 원장에서도 빠져야 함");
    ok("✅ 원장에 있고 서버가 기준선 그대로 → 삭제 전파 + 원장 정리");
  }

  // ── 🔴 원장에 있어도 서버가 그 뒤 바뀌었으면 **안 지운다**(남이 고친 걸 지우게 된다) ──
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "doc.md": { body: "원래본", mtime: lastPull - 5000 } };
    const held = heldFrom(["doc.md"]);
    SERVER["doc.md"] = { body: "남이 고친 새 본문", mtime: lastPull + 5000 };  // 우리가 받은 뒤 남이 고침
    const dir = await mkProj("delete-conflict", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, {}, held);
    await runHook(dir);
    assert.equal(deletes.length, 0, "🔴 우리가 받은 뒤 남이 고친 문서를 지웠다");
    assert.equal(SERVER["doc.md"].body, "남이 고친 새 본문");
    assert.equal(upOf(dir).conflicts.length, 1);
    assert.match(upOf(dir).conflicts[0].why, /지우지 않음/);
    ok("🔴 원장에 있어도 서버본이 기준선 이후 바뀌었으면 → 안 지우고 충돌로 기록");
  }

  // ── 🔴 서버에서 지운 문서를 **되살리지 않는다**(원장이 '받았었다'를 증언 → 신규 아님) ──
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "삭제된문서.md": { body: "받았던 문서", mtime: lastPull - 1000 } };
    const held = heldFrom(["삭제된문서.md"]);
    delete SERVER["삭제된문서.md"];                       // 남이 중앙에서 지움
    const dir = await mkProj("no-resurrect", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull },
      { "삭제된문서.md": "받았던 문서" }, held);           // 로컬엔 아직 남아 있다(pull 은 삭제를 안 내린다)
    await runHook(dir);
    assert.equal(puts.length, 0, "🔴 남이 중앙에서 지운 문서를 되살려 올렸다");
    assert.equal(SERVER["삭제된문서.md"], undefined, "서버에 되살아나면 안 된다");
    assert.equal(upOf(dir).conflicts.length, 1);
    assert.match(upOf(dir).conflicts[0].why, /서버에서 사라짐/);
    ok("🔴 중앙에서 삭제된 문서를 로컬본으로 되살리지 않음(원장이 '신규'와 구분)");
  }

  // ── 🔴 서버 매니페스트가 잘렸으면(truncated) 삭제·신규 판정을 **통째로 포기**한다 ──
  //  안 보이는 서버 파일을 '없음'으로 읽으면 → 신규로 오인해 **덮고**, 원장 항목을 지운다.
  {
    reset();
    TRUNCATED = true;
    const lastPull = Date.now();
    SERVER = { "보이는문서.md": { body: "옛 서버본", mtime: lastPull - 5000 } };
    const dir = await mkProj("truncated", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull },
      { "안보이는문서.md": "상한에 잘려 매니페스트에 없는 서버 문서의 로컬본", "보이는문서.md": "내 로컬 변경(더 김)" },
      { "지운문서.md": { mtime: lastPull - 9000, size: 3 } });
    await runHook(dir);
    assert.deepEqual(puts.map((p) => p.path), ["보이는문서.md"],
      "🔴 매니페스트에 안 보이는 파일을 '새 문서'로 오인해 올렸다 — 서버 최신본을 옛 로컬본으로 덮는다");
    assert.equal(deletes.length, 0, "🔴 서버 전체를 못 봤는데 삭제 전파를 했다");
    ok("🔴 매니페스트 truncated → 신규 판정·삭제 전파 중단(수정분 올리기는 유지)");
  }

  // 파일 n 개를 한 폴더에 쓴다 — 묶음으로 나눠서. 수천 개를 한꺼번에 열면 열린 파일 수 상한에 걸린다(중앙 박스 gVisor 는
  //  ulimit -n 이 hard 1024 라 EMFILE 로 빨갰다, #5029. node 가 soft 를 hard 까지 올려도 그 위로는 못 간다).
  const fill = async (dirAbs, n, name = (i) => `f${i}.md`) => {
    await fsp.mkdir(dirAbs, { recursive: true });
    for (let i = 0; i < n; i += 200) {
      await Promise.all(Array.from({ length: Math.min(200, n - i) }, (_, k) => fsp.writeFile(path.join(dirAbs, name(i + k)), "x")));
    }
  };

  // ── 🔴 로컬 walk 가 상한에 잘리면 삭제 전파를 안 한다 — 실재하는 파일이 '없음'으로 보이기 때문 ──
  //  walk 상한을 업로드 상한(200)과 묶었다면 문서 201번째부터 전부 '지워진 것'이 된다.
  //  ⚠ 한 폴더에 몰아 넣으면 «더미 폴더» 로 빠져 잘리지 않는다(아래 케이스) — 잘리는 상황은 어느 폴더도 1,000개가 안 되게
  //   흩어진 5,000개 초과다(뺄 폴더를 고를 근거가 없다).
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "원장문서.md": { body: "받았던 문서", mtime: lastPull - 1000 } };
    const held = heldFrom(["원장문서.md"]);
    const dir = await mkProj("walk-cap", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, {}, held);
    // 로컬 walk 상한(MAX_WALK=5000) 을 넘겨 truncated 를 만든다 — 서버엔 없는 파일들이라 업로드 후보이기도 하다.
    for (let d = 0; d < 6; d++) await fill(path.join(dir, `part${d}`), 834);   // 6 × 834 = 5,004개, 폴더마다 1,000개 미만
    await runHook(dir);
    assert.equal(deletes.length, 0, "🔴 로컬 walk 가 잘렸는데 삭제 전파를 했다 — 실재 파일이 '없음'으로 보인 것뿐이다");
    assert.ok(SERVER["원장문서.md"], "서버 문서 보존");
    assert.equal(puts.length, 0, "전체를 못 봤는데 새 문서를 올렸다");
    // 🔴 보류는 **보여야 한다**(#5952) — 종전 기록은 «올림 0 · 실패 0 · 남음 0» 이라 «올릴 것이 없다» 와 구분되지 않았다.
    const up = upOf(dir);
    assert.deepEqual(up.truncated, { local: true, server: false }, `무엇이 잘렸는지 기록에 없다: ${JSON.stringify(up.truncated)}`);
    assert.ok(up.held >= 4000, `올리지 않고 둔 새 파일 수가 기록에 없다(held=${up.held})`);
    assert.deepEqual(up.bulk, [], "뺄 더미 폴더가 없는 상황이다");
    ok("🔴 로컬 walk 상한 도달(흩어진 5,004개) → 삭제 전파 중단 + 보류가 기록에 보인다(held · truncated)");

    // ── 🔴 그 상태에서도 **답에 적어 준 파일은 올라간다**(#5952) ──
    //  사람은 AI 가 답에 적은 경로를 곧 누른다. 그 파일이 서버에 없으면 열리지 않는다(실측: 고정판 HTML 둘이 404).
    //  훑기가 잘려 새 문서를 통째로 보류한 폴더여도, 답에 적힌 파일은 그 경로 하나를 서버에 직접 물어(HEAD 404) 올린다.
    puts = []; heads = [];
    await fsp.writeFile(path.join(dir, "결과물 최종.html"), "<p>보고</p>");   // 이름에 공백 — 경로가 어디서 끝나는지는 로컬 존재로 정한다
    const out = await runHook(dir, null, stopWith(`다 만들었습니다.\n- ${path.join(dir, "결과물 최종.html")} 입니다. 확인해 주세요.`));
    assert.deepEqual(puts.map((x) => x.path), ["결과물 최종.html"], `답에 적힌 파일 하나만 올라가야 한다 — 실제: ${JSON.stringify(puts.map((x) => x.path).slice(0, 5))}`);
    assert.deepEqual(heads, ["결과물 최종.html"], "올리기 전에 그 경로 하나를 서버에 직접 물어야 한다");
    assert.equal(blockOf(out), null, "올라갔으면 턴을 붙잡지 않는다");
    assert.equal(ledgerOf(dir)?.["결과물 최종.html"]?.mtime, SERVER["결과물 최종.html"]?.mtime ?? -1, "올린 파일의 기준선이 원장에 적혀야 한다(정상 올리기와 같은 길)");
    assert.deepEqual(upOf(dir).unopenable, [], "서버에 올라갔다");
    ok("🔴 훑기가 잘린 폴더 + 답에 적힌 새 파일(이름에 공백) → 그 파일만 직접 확인 후 올림 · 원장 기준선 기록");
  }

  // ── 🔴 더미 폴더(프레임 · 캡처) 하나가 상한을 넘겨도 **나머지 문서는 올라간다**(#5952) ──
  //  실측: 영상 프레임 4,986장짜리 폴더 둘이 생긴 프로젝트에서 그 뒤로 만든 결과물이 하나도 안 올라갔다(훑기가 잘려 통째 보류).
  //  상한을 넘으면 바로 아래 파일이 1,000개 이상인 폴더를 큰 것부터 통째로 빼고 나머지를 끝까지 본다.
  //  뺀 폴더는 git 서브트리와 같은 '안 봄' — 그 밑의 원장 문서를 «지워졌다» 고 판정하면 안 된다.
  {
    reset();
    const lastPull = Date.now();
    SERVER = {
      "frames/받은문서.md": { body: "더미 폴더 밑에 있던 문서", mtime: lastPull - 1000 },
      "지운문서.md": { body: "로컬에서 지운 문서", mtime: lastPull - 1000 },
    };
    const held = heldFrom(["frames/받은문서.md", "지운문서.md"]);   // 둘 다 로컬에는 없다
    const dir = await mkProj("bulk-dir", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, { "새문서.md": "새 결과물" }, held);
    await fill(path.join(dir, "frames"), 5001, (i) => `f${i}.png`);
    await fsp.mkdir(path.join(dir, "frames", "notes"), { recursive: true });
    await fsp.writeFile(path.join(dir, "frames", "notes", "메모.md"), "더미 폴더의 하위 폴더");
    await runHook(dir);
    assert.deepEqual(puts.map((x) => x.path), ["새문서.md"], `새 문서만 올라가야 한다 — 실제: ${JSON.stringify(puts.map((x) => x.path).slice(0, 5))}(${puts.length}건)`);
    assert.deepEqual(deletes, ["지운문서.md"], "전체를 본 것이므로 더미 폴더 밖의 로컬 삭제는 전파한다 · 더미 폴더 밑 문서는 '안 봄' 이라 지우지 않는다");
    assert.ok(SERVER["frames/받은문서.md"], "🔴 더미 폴더 밑의 서버 문서를 지웠다");
    const up = upOf(dir);
    assert.deepEqual(up.bulk, [{ path: "frames", files: 5002 }], `뺀 폴더가 기록에 없다: ${JSON.stringify(up.bulk)}`);
    assert.equal(up.held, 0, "보류한 새 파일이 없어야 한다");
    assert.equal(up.truncated, null, "더미를 빼고 끝까지 봤다 — 잘린 것이 아니다");
    ok("🔴 한 폴더에 프레임 5,001개 → 그 폴더만 빼고 새 문서 올림 · 그 밑 원장 문서는 안 지움 · 기록에 뺀 폴더");

    // 더미 폴더 **밑의** 파일도 답에 적어 줬으면 올라간다(사람이 누를 경로다).
    puts = []; heads = [];
    const out = await runHook(dir, null, stopWith(`프레임 한 장: \`${path.join(dir, "frames", "f7.png")}\``));
    assert.deepEqual(puts.map((x) => x.path), ["frames/f7.png"], `답에 적힌 프레임 한 장만 올라가야 한다 — 실제 ${puts.length}건`);
    assert.equal(blockOf(out), null);
    ok("더미 폴더 밑 파일도 답에 적혔으면(백틱 안) 그 한 장만 올림");
  }

  // ── 상한 경계 — 정확히 5,000개는 다 본다 · 5,001개부터 잘린다(뺄 더미 폴더가 없을 때) ──
  {
    reset();
    const dir = await mkProj("walk-boundary", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, {});
    for (let d = 0; d < 8; d++) await fill(path.join(dir, `d${d}`), 625);   // 8 × 625 = 5,000 (어느 폴더도 1,000개 미만)
    await runHook(dir);
    assert.equal(upOf(dir).truncated, null, "정확히 5,000개인데 잘린 것으로 봤다");
    assert.equal(puts.length, 200, "다 봤으면 새 문서를 올린다(한 턴 상한 200)");
    assert.equal(upOf(dir).remaining, 4800);
    puts = [];
    await fsp.writeFile(path.join(dir, "d0", "하나더.md"), "5,001번째");
    await runHook(dir);
    assert.deepEqual(upOf(dir).truncated, { local: true, server: false }, "5,001개인데 잘리지 않았다");
    assert.deepEqual(upOf(dir).bulk, [], "1,000개가 안 되는 폴더를 더미로 뺐다");
    assert.equal(puts.length, 0, "잘렸으면 새 문서 판정을 보류한다");
    assert.equal(upOf(dir).held, 4800, "보류한 수 — 본 5,000개 가운데 이미 올라간 200개를 뺀 것(상한 밖 1개는 보지 못해 세지 못한다)");
    ok("상한 경계: 5,000개는 완주(올림) · 5,001개는 truncated(본 것 중 보류 4,800)");
  }

  // ── 더미 폴더가 겹쳐 있어도(부모 · 자식 모두 더미) 수를 두 번 세지 않고, 둘 다 '안 봄' 으로 둔다 ──
  {
    reset();
    const lastPull = Date.now();
    const BODY = "받아둔 문서";
    const held = { "a/받은문서.md": { mtime: lastPull - 9000, size: Buffer.byteLength(BODY) }, "a/b/받은문서.md": { mtime: lastPull - 9000, size: Buffer.byteLength(BODY) } };
    SERVER = { "a/받은문서.md": { body: BODY, mtime: lastPull - 9000 }, "a/b/받은문서.md": { body: BODY, mtime: lastPull - 9000 } };
    const dir = await mkProj("bulk-nested", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, { "새문서.md": "새 결과물" }, held);
    await fill(path.join(dir, "a"), 2000, (i) => `p${i}.png`);        // 부모 바로 아래 2,000
    await fill(path.join(dir, "a", "b"), 2100, (i) => `c${i}.png`);   // 자식 바로 아래 2,100(더 크다 → 먼저 빠진다)
    for (let d = 0; d < 4; d++) await fill(path.join(dir, `docs${d}`), 800);   // 나머지 3,200 — 자식만 빼면 5,201 이라 부모도 빠진다
    await runHook(dir);
    const up = upOf(dir);
    assert.deepEqual(up.bulk, [{ path: "a/b", files: 2100 }, { path: "a", files: 2000 }], `겹친 더미의 수가 어긋났다: ${JSON.stringify(up.bulk)}`);
    assert.equal(up.truncated, null, "더미 둘을 빼면 3,201개 — 잘리면 안 된다");
    assert.equal(deletes.length, 0, "🔴 더미 폴더 밑의 받아둔 문서(로컬에 없음)를 서버에서 지웠다");
    assert.equal(puts.length, 200);
    assert.ok(puts.every((x) => !x.path.startsWith("a/")), "더미 폴더 밑의 파일을 올렸다");
    assert.equal(up.remaining, 3001, "남은 수는 더미를 뺀 새 문서 3,201 − 200");
    ok("겹친 더미 폴더(부모 2,000 · 자식 2,100) → 둘 다 빼고 수를 한 번씩만 셈 · 그 밑 원장 문서는 안 지움");
  }

  // ── 상한 안쪽이면 파일이 1,000개가 넘는 폴더도 빼지 않는다(종전과 같다) ──
  {
    reset();
    const dir = await mkProj("big-but-under-cap", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "문서.md": "x" });
    await fill(path.join(dir, "shots"), 1200, (i) => `s${i}.png`);
    await runHook(dir);
    assert.equal(puts.length, 200, "한 턴 상한(200)만큼 올린다");
    const up = upOf(dir);
    assert.deepEqual(up.bulk, [], "상한(5,000) 안쪽인데 폴더를 뺐다");
    assert.equal(up.remaining, 1001, "나머지는 다음 턴으로");
    ok("전체가 상한 안쪽이면 1,200개짜리 폴더도 그대로 올림(더미로 보지 않는다)");
  }

  // ════ 답에 적어 준 파일(#5952) — Stop 판에서, 마지막 답에 적힌 이 프로젝트 폴더의 파일은 서버에 올라가 있어야 한다 ════
  //  원칙: ① 그 경로 하나를 서버에 직접 물어(HEAD) **없을 때만** 올린다 — 잘린 목록에 안 보이는 남의 최신본을 덮지 않는다.
  //        ② 끝내 못 올린 것은 턴을 한 번 붙잡아(decision:block) AI 가 사람에게 사실대로 말하게 한다.
  //        ③ 답이 없거나 Stop 판이 아니면 종전과 한 글자도 다르지 않다.

  // ── 🔴 서버 목록이 잘렸을 때: 진짜 새 파일은 올리고, 목록에 안 보이는 서버 문서는 **덮지 않는다** ──
  //  «서버에 있다» 로 끝내면 안 된다 — 서버의 판이 지금 내용과 다르면 사람은 그 경로에서 옛 판(남의 판)을 연다. 그래서 알린다.
  {
    reset();
    TRUNCATED = true;
    const lastPull = Date.now();
    HIDDEN = { "남의최신본.md": { body: "남이 올린 최신본", mtime: lastPull + 5000 } };
    const dir = await mkProj("answer-truncated-manifest", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull },
      { "새결과물.html": "<p>새</p>", "남의최신본.md": "내 옛 로컬본", "안적은문서.md": "답에 없는 새 문서" });
    // 경로 뒤에 조사가 붙어 오고(`.html이고`) 줄번호가 붙어 온다(`.md:12`) — 어디서 끝나는지는 로컬에 있는 파일로 정한다.
    const out = await runHook(dir, null, stopWith(`결과물은 ${dir}/새결과물.html이고, 참고한 곳은 **${dir}/남의최신본.md:12** 입니다.`));
    assert.deepEqual(puts.map((x) => x.path), ["새결과물.html"], `답에 적힌 진짜 새 파일만 올라가야 한다 — 실제: ${JSON.stringify(puts.map((x) => x.path))}`);
    assert.deepEqual([...heads].sort(), ["남의최신본.md", "새결과물.html"].sort(), "답에 적힌 두 경로만 직접 물어야 한다(답에 없는 문서는 묻지 않는다)");
    assert.equal(HIDDEN["남의최신본.md"].body, "남이 올린 최신본", "🔴 목록에 안 보이던 남의 최신본을 옛 로컬본으로 덮었다");
    const b = blockOf(out);
    assert.ok(String(b?.reason).includes(path.join(dir, "남의최신본.md")), `🔴 서버에 다른 판이 있는데 알리지 않았다 — stdout: ${JSON.stringify(out)}`);
    assert.ok(!String(b?.reason).includes("새결과물.html"), "방금 올라간 파일까지 붙잡았다");
    assert.match(String(b?.reason), /남의 작업일 수 있음/, "목록이 온전했을 때와 같은 까닭(남도 고침)을 말해야 한다");
    assert.deepEqual((upOf(dir).unopenable || []).map((x) => x.path), ["남의최신본.md"]);
    assert.equal(upOf(dir).held, 1, "보류로 남는 것은 답에 없는 새 문서 하나다(직접 물어 상태를 안 것은 보류가 아니다)");
    ok("🔴 서버 목록 truncated + 답에 적힌 파일 → HEAD 404 는 올림 · HEAD 200 에 다른 판(남도 고침)이면 안 덮고 붙잡아 알림");
  }

  // ── 목록이 잘렸어도 그 경로의 서버 상태를 직접 물으면 목록이 온전했을 때와 **같은 결론**이 난다 ──
  {
    reset();
    TRUNCATED = true;
    const lastPull = Date.now();
    const OLD = "받은 그대로의 옛 본문";
    const dir = await mkProj("answer-truncated-same-judgement", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull },
      { "같은판.md": "서버와 같은 본문", "받은문서.md": OLD }, { "받은문서.md": { mtime: lastPull - 9000, size: Buffer.byteLength(OLD) } });
    const base = ledgerOf(dir)["받은문서.md"];
    HIDDEN = {
      "같은판.md": { body: "서버와 같은 본문", mtime: Date.now() + 5000 },   // 같은 크기 · 서버가 더 새것 → 할 일 없음
      "받은문서.md": { body: OLD, mtime: base.mtime },                       // 서버는 우리가 받은 그대로(원장 기준선)
    };
    await fsp.writeFile(path.join(dir, "받은문서.md"), "받은 뒤 로컬에서 고친 본문(더 김)");   // 로컬만 바뀜
    const out = await runHook(dir, null, stopWith(`같은 판: ${dir}/같은판.md\n고친 문서: ${dir}/받은문서.md`));
    assert.deepEqual(puts.map((x) => x.path), ["받은문서.md"], `로컬만 바뀐 문서 하나만 올라가야 한다 — 실제: ${JSON.stringify(puts.map((x) => x.path))}`);
    assert.deepEqual([...heads].sort(), ["같은판.md", "받은문서.md"].sort());
    assert.equal(blockOf(out), null, `같은 판 · 방금 올린 수정분 — 붙잡을 일이 없다: ${out}`);
    assert.equal(upOf(dir).held, 0);
    ok("목록 truncated + 답에 적힌 파일 → HEAD 로 얻은 상태로 판정: 같은 판은 그대로 · 로컬만 바뀐 것은 올림");
  }

  // ── 🔴 직접 물어도 모르면(서버 오류 · 옛 게이트웨이) 조용히 넘어가지 않는다 — 올리지 않고 «확인하지 못했다» 고 알린다 ──
  {
    reset();
    TRUNCATED = true; HEAD_FAIL = 500;
    const dir = await mkProj("answer-head-unknown", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "새결과물.html": "<p>새</p>" });
    const say = stopWith(`결과물: ${dir}/새결과물.html`);
    const out = await runHook(dir, null, say);
    assert.equal(puts.length, 0, "🔴 서버에 있는지 모르는데 올렸다(목록이 잘린 상태 — 남의 최신본일 수 있다)");
    assert.match(blockOf(out)?.reason || "", /확인하지 못함/, `모른다는 사실을 알려야 한다 — stdout: ${JSON.stringify(out)}`);
    // 옛 게이트웨이 — 200 인데 크기 · 시각이 없다. 어느 판인지 모른다.
    puts = []; heads = []; HEAD_FAIL = 0; HEAD_BARE = true;
    HIDDEN = { "새결과물.html": { body: "서버의 어느 판", mtime: Date.now() } };
    const out2 = await runHook(dir, null, say);
    assert.equal(puts.length, 0, "🔴 서버의 판을 모르는데 덮었다");
    assert.match(blockOf(out2)?.reason || "", /같은지 확인하지 못함/);
    ok("🔴 목록 truncated + HEAD 가 5xx 이거나 크기 · 시각 없는 200 → 올리지 않고 붙잡아 «확인하지 못함» 을 알림");
  }

  // ── 🔴 마지막 답이 없거나 Stop 판이 아니면 종전과 같다 ──
  {
    reset();
    TRUNCATED = true;
    const dir = await mkProj("answer-absent", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "새결과물.html": "<p>새</p>" });
    const mention = `${dir}/새결과물.html`;
    const outs = [
      await runHook(dir),                                                                    // 답을 모르는 하네스(구판)
      await runHook(dir, null, { hook_event_name: "Stop" }),                                 // Stop 인데 답 없음
      await runHook(dir, null, { hook_event_name: "Stop", last_assistant_message: "   " }),  // 빈 답
      await runHook(dir, null, { hook_event_name: "UserPromptSubmit", last_assistant_message: mention }),   // 다른 판 — stdout 이 맥락으로 실린다
      await runHook(dir, null, { hook_event_name: "PostToolUse", last_assistant_message: mention }),
      await runHook(dir, null, { hook_event_name: "SessionStart", last_assistant_message: mention }),
    ];
    assert.equal(puts.length, 0, "답이 없거나 Stop 판이 아닌데 보류한 새 파일을 올렸다");
    assert.equal(heads.length, 0, "답이 없거나 Stop 판이 아닌데 파일을 직접 물었다");
    assert.deepEqual(outs.map((o) => o.trim()), ["", "", "", "", "", ""], "🔴 stdout 에 무언가를 썼다 — Stop 이 아닌 판의 stdout 은 맥락으로 실린다");
    ok("🔴 마지막 답 없음 · Stop 이 아닌 판 → 종전과 같음(올리지 않고 묻지 않고 출력 없음)");
  }

  // ── 25MiB 를 넘는 파일도 올라간다 — 훅 안에서가 아니라 뒤에서(2026-12-22) ──
  //  종전엔 25MiB 를 넘으면 올리지 않고 턴을 붙잡아 «눌러도 안 열린다» 고 알렸다. 서버는 1GB 까지 받는다.
  {
    reset();
    const dir = await mkProj("answer-big", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "작은문서.md": "x" });
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, INLINE + 1);
    const out = await runHook(dir, null, stopWith(`영상은 ${big} 에 있습니다.`));
    assert.deepEqual(puts.map((x) => x.path).sort(), ["소개 영상.mp4", "작은문서.md"].sort(), "큰 파일이 올라가지 않았다");
    assert.equal(Buffer.byteLength(puts.find((x) => x.path === "소개 영상.mp4").body), INLINE + 1, "큰 파일이 끝까지 올라가지 않았다(크기)");
    assert.equal(out.trim(), "", `남은 시간 안에 올라갔는데 턴을 붙잡았다 — stdout: ${JSON.stringify(out)}`);
    assert.deepEqual(upOf(dir).unopenable, [], "올라간 파일이 «서버에 없는 파일» 기록에 남았다");
    assert.equal(upOf(dir).background?.files, 1, "뒤에서 올리도록 넘긴 수가 기록에 없다");
    // 불변식 — 올라간 파일은 로컬 mtime == 서버 mtime == 기준선 mtime(훅 안에서 올린 것과 같다).
    const sv = SERVER["소개 영상.mp4"];
    assert.deepEqual(ledgerOf(dir)["소개 영상.mp4"], { mtime: sv.mtime, size: INLINE + 1 }, "🔴 뒤에서 올린 파일의 기준선이 원장에 없다 — 다음 수정분이 «남의 작업» 으로 읽힌다");
    assert.equal(Math.floor(fs.statSync(big).mtimeMs), sv.mtime, "🔴 올린 뒤 로컬 mtime 을 서버 결과값에 맞추지 않았다");
    assert.ok(ledgerOf(dir)["작은문서.md"], "🔴 훅 안에서 올린 파일의 기준선이 지워졌다(원장을 서로 덮어씀)");
    const firstRun = await waitBg(dir);
    assert.deepEqual(firstRun?.done, ["소개 영상.mp4"], "첫 번째 큰 파일 올리기 판이 끝나지 않았다");
    // 다음 턴 — 이미 같은 판이다. 다시 올리지 않는다.
    puts = [];
    const out2 = await runHook(dir, null, stopWith(`영상은 ${big} 에 있습니다.`));
    assert.deepEqual(puts, [], "🔴 올라간 큰 파일을 다음 턴에 또 올렸다");
    assert.equal(out2.trim(), "");
    // 그 파일을 고치면 수정분이 올라간다(기준선이 있어 «남의 작업» 으로 읽히지 않는다).
    await mkBig(big, INLINE + 2);
    const out3 = await runHook(dir, null, stopWith(`영상은 ${big} 에 있습니다.`));
    assert.equal(Buffer.byteLength(SERVER["소개 영상.mp4"].body), INLINE + 2, `🔴 고친 큰 파일이 올라가지 않았다 — 충돌: ${JSON.stringify(upOf(dir).conflicts)}`);
    assert.equal(out3.trim(), "");
    assert.deepEqual((await waitBgId(dir, firstRun.id))?.done, ["소개 영상.mp4"], "수정분을 올린 판이 끝나지 않았다");
    ok("25MiB 초과 파일 → 뒤에서 올림(턴을 붙잡지 않음) · 기준선 · mtime 맞춤 · 다음 턴 재전송 없음 · 수정분도 올라감");
  }

  // ── 25MiB 를 넘는 파일의 옛 판이 서버에 있으면 지금 내용으로 바꾼다 ──
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "소개 영상.mp4": { body: "옛 영상", mtime: lastPull - 9000 } };
    const dir = await mkProj("answer-big-stale", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, {});
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, INLINE + 1);
    const out = await runHook(dir, null, stopWith(`다시 만든 영상: ${big}`));
    assert.equal(Buffer.byteLength(SERVER["소개 영상.mp4"].body), INLINE + 1, "서버의 옛 판이 지금 내용으로 바뀌지 않았다");
    assert.equal(out.trim(), "", `올라갔는데 턴을 붙잡았다 — stdout: ${JSON.stringify(out)}`);
    ok("25MiB 초과 파일의 옛 판이 서버에 있음(받은 뒤 안 바뀜) → 지금 내용으로 올림");
  }

  // ── 🔴 큰 파일도 «서버가 우리 기준선 이후로 바뀐 파일은 안 건드린다» — 남이 고친 판을 덮지 않는다 ──
  {
    reset();
    const lastPull = Date.now() - 60_000;
    SERVER = { "소개 영상.mp4": { body: "남이 방금 올린 영상", mtime: lastPull + 30_000 } };
    const dir = await mkProj("answer-big-conflict", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, {});
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, INLINE + 1);
    const out = await runHook(dir, null, stopWith(`영상: ${big}`));
    assert.deepEqual(puts, [], "🔴 남이 고친 큰 파일을 덮었다");
    assert.equal(SERVER["소개 영상.mp4"].body, "남이 방금 올린 영상");
    assert.match(blockOf(out)?.reason || "", /남의 작업/, "충돌을 알리지 않았다");
    assert.equal(fs.existsSync(path.join(dir, ".lively", "push-bg.json")), false, "올릴 것이 없는데 뒤에서 올리는 판을 띄웠다");
    ok("🔴 큰 파일 · 서버가 받은 뒤 바뀜 → 올리지 않고 충돌로 알림");
  }

  // ── 🔴 판정과 올리기 사이에 서버가 바뀌었으면 올리지 않는다(뒤에서 올리는 판이 직전에 다시 묻는다) ──
  {
    reset();
    HIDDEN = { "소개 영상.mp4": { body: "판정 뒤에 남이 올린 영상", mtime: Date.now() } };   // 목록(판정)에는 없고, 직접 물으면 있다
    const dir = await mkProj("answer-big-raced", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, {});
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, INLINE + 1);
    const out = await runHook(dir, null, stopWith(`영상: ${big}`));
    assert.deepEqual(puts, [], "🔴 판정 뒤에 서버에 생긴 남의 파일을 덮었다");
    assert.match(blockOf(out)?.reason || "", /서버 쪽이 바뀜/, `올리지 못한 까닭을 알리지 않았다 — stdout: ${JSON.stringify(out)}`);
    assert.equal(ledgerOf(dir)?.["소개 영상.mp4"], undefined, "올리지 않은 파일에 기준선을 적었다");
    ok("🔴 큰 파일 · 판정 뒤 서버에 같은 이름이 생김 → 올리지 않고 알림");
  }

  // ── 🔴 살아 있는 판이 같은 이름의 **옛 판**을 올린 기록을 «지금 내용이 올라갔다» 로 읽지 않는다 ──
  {
    reset();
    const dir = await mkProj("answer-big-stale-run", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, {});
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, INLINE + 1);
    // 이 시험 프로세스의 pid 로 «살아 있는 판» 을 흉내 낸다 — 그 판은 크기가 다른 옛 판을 넘겨받아 이미 올렸다.
    const lock = path.join(dir, ".lively", "push-bg.lock");
    const record = path.join(dir, ".lively", "push-bg.json");
    const oldRun = { id: "old", pid: process.pid, at: Date.now(), files: ["소개 영상.mp4"], sigs: { "소개 영상.mp4": "5:1" }, done: ["소개 영상.mp4"], failed: [], ended: false };
    await fsp.writeFile(lock, JSON.stringify({ pid: process.pid, at: Date.now() }));
    await fsp.writeFile(record, JSON.stringify(oldRun));
    const out = await runHook(dir, null, stopWith(`영상: ${big}`));
    assert.deepEqual(puts, [], "살아 있는 판이 있는데 새 판을 띄웠다");
    assert.match(blockOf(out)?.reason || "", /다음 턴에 올림/, `🔴 옛 판을 올린 기록을 지금 내용으로 읽었다 — stdout: ${JSON.stringify(out)}`);
    assert.ok((upOf(dir).remaining || 0) >= 1, "아직 안 올라간 큰 파일이 «남음» 에 없다");
    ok("🔴 살아 있는 판의 옛 판 기록 → 지금 내용이 올라갔다고 보지 않음(다음 턴으로)");
    // 프로세스가 결과를 남긴 직후와 자물쇠를 걷은 뒤는 서로 다른 상태다.
    await fsp.writeFile(record, JSON.stringify({ ...oldRun, ended: true }));
    assert.equal(await waitBg(dir, 100), null, "잠금이 남았는데 뒤 작업이 끝났다고 읽었다");
    await fsp.unlink(lock);
    assert.equal((await waitBg(dir))?.id, oldRun.id, "잠금을 걷은 결과를 관측하지 못했다");
    assert.equal(await waitBgId(dir, oldRun.id, 100), null, "앞 판의 기록을 새 판으로 읽었다");
    const lstat = fs.lstatSync;
    try {
      fs.lstatSync = function (file, ...args) {
        if (file === lock) throw Object.assign(new Error("시험용 잠금 조회 실패"), { code: "EACCES" });
        return lstat.call(this, file, ...args);
      };
      await assert.rejects(waitBg(dir, 100), { code: "EACCES" }, "잠금 조회 실패를 잠금 해제로 읽었다");
    } finally { fs.lstatSync = lstat; }
    ok("큰 파일 시험의 완료 판정 — 결과와 잠금 해제 · 새 실행 번호까지 확인");
  }

  // ── 🔴 올리는 **사이에** 남이 그 파일을 올렸으면 덮지 않는다(서버가 바꾸기 직전에 조건을 본다 — 412) ──
  //  큰 파일은 올리는 데 몇 분이 걸린다. 올리기 전에 한 번 묻는 것으로는 그사이를 못 지킨다.
  {
    reset();
    const dir = await mkProj("answer-big-raced-during", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, {});
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, INLINE + 1);
    PUT_RACE = (p) => { SERVER[p] = { body: "올리는 사이 남이 올린 영상", mtime: Date.now() }; };
    const out = await runHook(dir, null, stopWith(`영상: ${big}`));
    assert.equal(SERVER["소개 영상.mp4"].body, "올리는 사이 남이 올린 영상", "🔴 올리는 사이 남이 올린 판을 덮었다");
    assert.match(blockOf(out)?.reason || "", /올리는 사이 서버 쪽이 바뀜/, `까닭을 알리지 않았다 — stdout: ${JSON.stringify(out)}`);
    assert.equal(ledgerOf(dir)?.["소개 영상.mp4"], undefined, "올라가지 않은 파일에 기준선을 적었다");
    // 올리는 사이 남이 **지운** 것도 되살리지 않는다(있다고 판정한 파일이 바꾸기 직전에 없다).
    reset();
    const lastPull = Date.now();
    SERVER = { "소개 영상.mp4": { body: "옛 영상", mtime: lastPull - 9000 } };
    const dir2 = await mkProj("answer-big-deleted-during", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, {});
    const big2 = path.join(dir2, "소개 영상.mp4");
    await mkBig(big2, INLINE + 1);
    PUT_RACE = (p) => { delete SERVER[p]; };
    const out2 = await runHook(dir2, null, stopWith(`영상: ${big2}`));
    assert.equal(SERVER["소개 영상.mp4"], undefined, "🔴 올리는 사이 남이 지운 파일을 되살렸다");
    assert.match(blockOf(out2)?.reason || "", /올리는 사이 서버 쪽이 바뀜/);
    ok("🔴 큰 파일 · 올리는 사이 남이 올리거나 지움 → 서버가 거절(412), 덮지도 되살리지도 않음");
  }

  // ── 🔴 서버가 조건부 올리기를 지키지 않으면(옛 게이트웨이) 큰 파일을 넘기지 않는다 ──
  {
    reset();
    COND_PUT = false;
    const dir = await mkProj("answer-big-old-gateway", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "작은문서.md": "x" });
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, INLINE + 1);
    const out = await runHook(dir, null, stopWith(`영상: ${big}`));
    assert.deepEqual(puts.map((x) => x.path), ["작은문서.md"], "🔴 조건을 지키지 않는 서버에 큰 파일을 올렸다");
    assert.match(blockOf(out)?.reason || "", /아직 받지 않음/, `까닭을 알리지 않았다 — stdout: ${JSON.stringify(out)}`);
    assert.equal(fs.existsSync(path.join(dir, ".lively", "push-bg.json")), false);
    ok("🔴 큰 파일 · 서버가 조건부 올리기를 지키지 않음 → 넘기지 않고 알림(작은 파일은 그대로)");
  }

  // ── 🔴 올리는 사이 로컬 파일이 **같은 크기로** 또 바뀌면 그 수정분이 다음 턴에 올라간다 ──
  //  수정 시각이 서버가 받은 시각보다 앞이라, 그대로 두면 «로컬이 서버보다 옛것 — 할 일 없음» 으로 읽혀 영영 안 올라간다.
  {
    reset();
    const dir = await mkProj("big-changed-during", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, {});
    const big = path.join(dir, "원본.raw");
    await mkBig(big, INLINE + 1);
    // 서버가 본문을 다 받은 순간(답하기 전)에 로컬 파일을 고친다 — 같은 크기, 다른 내용 · 다른 시각.
    PUT_RACE = () => { const fd = fs.openSync(big, "r+"); fs.writeSync(fd, "고침", 0); fs.closeSync(fd); };
    await runHook(dir, null, { hook_event_name: "Stop" });
    const run = await waitBg(dir);
    assert.match(run?.failed?.[0]?.why || "", /올리는 사이 파일이 다시 바뀜/, `🔴 올리는 사이 바뀐 것을 «올라갔다» 로 적었다: ${JSON.stringify(run)}`);
    PUT_RACE = null; puts = [];
    await runHook(dir, null, { hook_event_name: "Stop" });
    assert.deepEqual((await waitBgId(dir, run.id))?.done, ["원본.raw"], "수정분을 올린 새 판이 끝나지 않았다");
    assert.equal(puts.filter((x) => x.path === "원본.raw" && !x.refused).length, 1, `🔴 올리는 사이 고친 내용이 다음 턴에 올라가지 않았다 — 충돌: ${JSON.stringify(upOf(dir).conflicts)}`);
    assert.ok(String(SERVER["원본.raw"].body).startsWith("고침"), "서버에 고친 내용이 없다");
    ok("🔴 큰 파일 · 올리는 사이 같은 크기로 고침 → 실패로 적고, 다음 턴에 수정분을 올림");
  }

  // ── 같은 판을 세 번 못 올리면 더 넘기지 않는다 — 안 될 일을 턴마다 처음부터 다시 보내지 않는다 ──
  {
    reset();
    PUT_FAIL = 500;
    const dir = await mkProj("big-gave-up", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, {});
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, INLINE + 1);
    let last = null;
    for (let i = 0; i < 3; i++) {
      await runHook(dir, null, { hook_event_name: "Stop" });
      last = await waitBgId(dir, last?.id);
      assert.ok(last, `${i + 1}번째 큰 파일 올리기 판이 끝나지 않았다`);
    }
    assert.equal(puts.length, 3, "세 번은 시도해야 한다");
    const out = await runHook(dir, null, stopWith(`영상: ${big}`));
    assert.equal(puts.length, 3, "🔴 세 번 못 올린 판을 또 보냈다");
    assert.match(blockOf(out)?.reason || "", /3번 올리지 못해 멈춤/, `멈춘 것을 알리지 않았다 — stdout: ${JSON.stringify(out)}`);
    assert.deepEqual((upOf(dir).background_gave_up || []).map((x) => x.path), ["소개 영상.mp4"], "기록에 없다");
    // 파일을 다시 저장하면(다른 판) 다시 올린다.
    PUT_FAIL = 0;
    await mkBig(big, INLINE + 2);
    const out2 = await runHook(dir, null, stopWith(`영상: ${big}`));
    assert.equal(out2.trim(), "", `다시 저장한 판을 올리지 않았다 — stdout: ${JSON.stringify(out2)}`);
    assert.equal(Buffer.byteLength(SERVER["소개 영상.mp4"]?.body || ""), INLINE + 2);
    assert.deepEqual((await waitBgId(dir, last.id))?.done, ["소개 영상.mp4"], "다시 저장한 판의 올리기가 끝나지 않았다");
    ok("큰 파일 · 같은 판을 세 번 못 올림 → 더 넘기지 않고 알림 · 다시 저장하면 다시 올림");
  }

  // ── PostToolUse 판은 큰 파일을 넘기지 않는다 — 턴 중에 여러 번 고쳐 쓰는 파일을 도구마다 다시 올리지 않게 ──
  {
    reset();
    const dir = await mkProj("big-per-tool", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "작은문서.md": "x" });
    const big = path.join(dir, "묶음.zip");
    await mkBig(big, INLINE + 1);
    await runHook(dir, null, { hook_event_name: "PostToolUse" });
    assert.deepEqual(puts.map((x) => x.path), ["작은문서.md"], "PostToolUse 판이 큰 파일을 올렸다");
    assert.equal(fs.existsSync(path.join(dir, ".lively", "push-bg.json")), false, "PostToolUse 판이 뒤에서 올리는 판을 띄웠다");
    assert.ok(upOf(dir).remaining >= 1, "🔴 안 올린 큰 파일이 «남음» 에 없다 — 다 올라간 것으로 읽힌다");
    // 그 큰 파일 때문에 다음 PostToolUse 가 매번 게이트웨이를 왕복하면 안 된다(로컬이 그대로면 네트워크 앞에서 끝낸다).
    //  (올린 직후 한 번은 다시 묻는다 — 올리면서 로컬 mtime 을 서버 값에 맞춰 로컬 도장이 바뀌었기 때문이다. 그 뒤를 잰다.)
    await runHook(dir, null, { hook_event_name: "PostToolUse" });
    const before = manifests;
    await runHook(dir, null, { hook_event_name: "PostToolUse" });
    assert.equal(manifests, before, "🔴 넘기지 않은 큰 파일 때문에 PostToolUse 판이 도구마다 서버에 물었다");
    // 턴 끝(Stop) — 답에 적지 않았어도 넘긴다. 턴은 기다리지 않는다.
    await fsp.rm(path.join(HOOK_TMP, "lively-hooks"), { recursive: true, force: true });
    const out = await runHook(dir, null, { hook_event_name: "Stop" });
    assert.equal(out.trim(), "");
    const run = await waitBg(dir);
    assert.deepEqual(run?.done, ["묶음.zip"], `뒤에서 올리는 판이 끝내지 못했다: ${JSON.stringify(run)}`);
    assert.equal(Buffer.byteLength(SERVER["묶음.zip"]?.body || ""), INLINE + 1);
    ok("PostToolUse 판은 큰 파일을 넘기지 않음(남음으로 기록) · Stop 판이 넘겨 뒤에서 올림");
  }

  // ── 남은 시간 안에 못 끝내면 «뒤에서 올리는 중» 으로 알리고, 그 뒤에 끝까지 올린다 ──
  {
    reset();
    SLOW_MS = 700;   // 훅 수명 3초의 70%(2.1초) 안에 목록은 받지만, 뒤에서 올리는 판(HEAD 0.7 + PUT 0.7초)은 그 안에 못 끝낸다
    const dir = await mkProj("answer-big-slow", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, {});
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, INLINE + 1);
    const out = await runHook(dir, 3000, stopWith(`영상: ${big}`));
    assert.match(blockOf(out)?.reason || "", /뒤에서 올리는 중/, `아직 안 올라갔는데 알리지 않았다 — stdout: ${JSON.stringify(out)}`);
    assert.deepEqual((upOf(dir).unopenable || []).map((x) => x.path), ["소개 영상.mp4"]);
    const run = await waitBg(dir);
    assert.deepEqual(run?.done, ["소개 영상.mp4"], `🔴 훅이 끝난 뒤 올리기가 이어지지 않았다: ${JSON.stringify(run)}`);
    assert.equal(Buffer.byteLength(SERVER["소개 영상.mp4"]?.body || ""), INLINE + 1);
    ok("큰 파일을 남은 시간 안에 못 올림 → «뒤에서 올리는 중» 으로 알림 · 훅이 끝난 뒤에도 끝까지 올림");
  }

  // ── 🔴 서버 상한(1GB)을 넘는 파일은 보내지 않고, 답에 적었으면 턴을 한 번 붙잡는다 ──
  //  상한을 환경 변수로 26MiB 로 낮춰 잰다(1GB 짜리 파일을 만들지 않는다).
  {
    reset();
    const CAP = { LIVELY_PUSH_BIG_MAX_BYTES: String(26 * MIB) };
    const dir = await mkProj("answer-too-big", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "작은문서.md": "x" });
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, 26 * MIB + 1);
    const out = await runHook(dir, null, stopWith(`영상은 ${big} 에 있습니다.`), CAP);
    const b = blockOf(out);
    assert.ok(b, `서버에 없는 파일을 답에 적었는데 붙잡지 않았다 — stdout: ${JSON.stringify(out)}`);
    assert.ok(String(b?.reason).includes(big), `이유 글에 그 경로가 없다: ${b?.reason}`);
    assert.match(String(b?.reason), /26MiB 를 넘는/, "왜 서버에 없는지(서버 상한)를 말해야 한다");
    assert.match(String(b?.reason), /누르면 열리지 않/, "사람이 눌러도 안 열린다는 사실을 말해야 한다");
    assert.deepEqual(puts.map((x) => x.path), ["작은문서.md"], "상한을 넘는 파일은 올리지 않는다(다른 문서는 그대로 올린다)");
    assert.deepEqual((upOf(dir).unopenable || []).map((x) => x.path), ["소개 영상.mp4"], "기록(sync-up.json)에도 남아야 한다");
    // 이미 한 번 이어 간 턴이면 다시 붙잡지 않는다(끝없이 붙잡아 토큰을 태우지 않는다). 기록은 그대로 남긴다.
    const out2 = await runHook(dir, null, stopWith(`영상은 ${big} 에 있습니다.`, { stop_hook_active: true }), CAP);
    assert.equal(out2.trim(), "", "🔴 stop_hook_active 인데 또 붙잡았다");
    assert.equal(upOf(dir).unopenable?.length, 1, "붙잡지 않아도 기록은 남는다");
    // 답을 판정하지 않는 판(PostToolUse)이 기록을 덮어도 **아직 서버에 없는 것은 이어 적는다** — 지우면 `lively status` 가 깨끗해 보인다.
    await fsp.writeFile(path.join(dir, "다음문서.md"), "다음 턴에 만든 문서");
    // 느린 러너에서 직전 판의 훑기가 길면 자기제한이 걸려 PostToolUse 판이 기록을 다시 쓰지 않는다 — 상태 파일을 지워 자기제한 밖에서 돌린다.
    const clearPushState = () => fsp.rm(path.join(HOOK_TMP, "lively-hooks"), { recursive: true, force: true });
    await clearPushState();
    const out3 = await runHook(dir, null, { hook_event_name: "PostToolUse" }, CAP);
    assert.ok(puts.some((x) => x.path === "다음문서.md"), "PostToolUse 판이 새 문서를 올리지 않았다(이 단언의 전제)");
    assert.deepEqual((upOf(dir).unopenable || []).map((x) => x.path), ["소개 영상.mp4"], "🔴 PostToolUse 판이 «서버에 없는 파일» 기록을 지웠다");
    assert.equal(out3.trim(), "", "PostToolUse 판은 stdout 에 쓰지 않는다");
    // 풀리면(파일이 없어지면) 기록에서도 빠진다.
    await fsp.rm(big);
    await fsp.writeFile(path.join(dir, "그다음문서.md"), "또 만든 문서");
    await clearPushState();
    await runHook(dir, null, { hook_event_name: "PostToolUse" }, CAP);
    assert.deepEqual(upOf(dir).unopenable, [], "로컬에서 없어진 파일이 기록에 남았다");
    ok("🔴 답에 적힌 파일이 서버 상한 초과 → decision:block(경로 · 까닭) + 기록 · stop_hook_active 면 안 붙잡음 · 다른 판이 기록을 지우지 않음");
  }

  // ── 🔴 서버 상한을 넘는 파일의 **옛 판**이 서버에 있어도 알린다 — 사람은 그 경로에서 옛 판을 연다 ──
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "소개 영상.mp4": { body: "옛 영상", mtime: lastPull - 9000 } };
    const dir = await mkProj("answer-too-big-stale", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, {});
    const big = path.join(dir, "소개 영상.mp4");
    await mkBig(big, 26 * MIB + 1);
    const out = await runHook(dir, null, stopWith(`다시 만든 영상: ${big}`), { LIVELY_PUSH_BIG_MAX_BYTES: String(26 * MIB) });
    assert.equal(puts.length, 0);
    assert.match(blockOf(out)?.reason || "", /26MiB 를 넘는/, `서버에 옛 판이 있는데 알리지 않았다 — stdout: ${JSON.stringify(out)}`);
    assert.match(blockOf(out)?.reason || "", /서버에는 다른 판/);
    ok("🔴 답에 적힌 서버 상한 초과 파일의 옛 판이 서버에 있음 → 붙잡아 알림(다른 판이 열린다)");
  }

  // ── 🔴 답에 적혔어도 «중앙에서 지운 문서» 는 되살리지 않는다 ──
  //  받아둔 그대로(기준선과 같은) 로컬 파일이 서버에 없다 = 남이 중앙에서 지웠다. 답에 적혔다고 올리면 남의 삭제를 되돌린다.
  {
    reset();
    const lastPull = Date.now();
    const BODY = "받아둔 그대로";
    const held = { "지워진문서.md": { mtime: lastPull - 9000, size: Buffer.byteLength(BODY) } };
    const dir = await mkProj("answer-central-deleted", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, { "지워진문서.md": BODY }, held);
    const say = stopWith(`참고: ${dir}/지워진문서.md`);
    const out = await runHook(dir, null, say);
    assert.equal(puts.length, 0, "🔴 중앙에서 지운 문서를 답에 적혔다는 이유로 되살렸다");
    assert.match(blockOf(out)?.reason || "", /서버에서 사라짐/, "서버에 없는 까닭을 말해야 한다");
    // 서버 목록이 잘린 상태(판정 보류)에서도 같다 — 직접 물어 없음을 확인한 뒤에도 올리지 않는다.
    puts = []; heads = []; TRUNCATED = true;
    const out2 = await runHook(dir, null, say);
    assert.equal(puts.length, 0, "🔴 (목록 truncated) 중앙에서 지운 문서를 되살렸다");
    assert.deepEqual(heads, ["지워진문서.md"], "목록이 잘렸으면 정말 없는지 직접 물어야 한다");
    assert.match(blockOf(out2)?.reason || "", /서버에서 사라짐/);
    ok("🔴 답에 적힌 «중앙에서 지운 문서»(기준선 그대로) → 되살리지 않고 붙잡아 알림(목록 truncated 여도 같음)");
  }

  // ── 🔴 답에 적힌 파일이 «남이 고친 문서» 와 충돌이면 덮지 않고 알린다 — 사람은 그 경로에서 **다른 판**을 열게 된다 ──
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "시안.html": { body: "남이 고친 서버본", mtime: lastPull + 5000 } };
    const dir = await mkProj("answer-conflict", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, { "시안.html": "내가 방금 고친 로컬본(길이 다름)" });
    const out = await runHook(dir, null, stopWith(`고친 시안: ${dir}/시안.html`));
    assert.equal(puts.length, 0, "🔴 답에 적혔다는 이유로 남이 고친 서버본을 덮었다");
    assert.equal(SERVER["시안.html"].body, "남이 고친 서버본");
    assert.match(blockOf(out)?.reason || "", /남의 작업일 수 있음/, "충돌이라 올리지 못했다는 까닭을 말해야 한다");
    assert.match(blockOf(out)?.reason || "", /다른 판이 열립니다/, "사람이 다른 판을 보게 된다는 사실을 말해야 한다");
    ok("🔴 답에 적힌 파일이 충돌(서버도 바뀜) → 덮지 않고 붙잡아 알림");
  }

  // ── 더미 폴더 밑이라 훑지 않는 파일도, 답에 적혔고 로컬에서 고쳤으면 그 수정분을 올린다(서버본이 받은 그대로일 때) ──
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "frames/표지.png": { body: "옛 그림", mtime: lastPull - 9000 } };
    const dir = await mkProj("answer-bulk-modified", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, { "frames/표지.png": "다시 그린 그림(더 김)" });
    await fill(path.join(dir, "frames"), 5001, (i) => `f${i}.png`);
    await runHook(dir, null, stopWith(`표지를 다시 그렸습니다: ${dir}/frames/표지.png`));
    assert.deepEqual(puts.map((x) => x.path), ["frames/표지.png"], `답에 적힌 수정분 하나만 올라가야 한다 — 실제 ${puts.length}건`);
    assert.equal(SERVER["frames/표지.png"].body, "다시 그린 그림(더 김)");
    ok("더미 폴더 밑 + 답에 적힌 로컬 수정분 → 같은 판정(서버본이 기준선 이전)으로 올림");
  }

  // ── 🔴 코드(git 서브트리) · 숨김 · 서버 생성물 · 없는 파일은 답에 적혀도 건드리지 않는다 ──
  {
    reset();
    TRUNCATED = true;
    const dir = await mkProj("answer-not-docs", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "AGENTS.md": "내 로컬 digest" });
    await fsp.mkdir(path.join(dir, "repoA", ".git"), { recursive: true });
    await fsp.mkdir(path.join(dir, "repoA", "src"), { recursive: true });
    await fsp.writeFile(path.join(dir, "repoA", "src", "code.ts"), "코드");
    await fsp.writeFile(path.join(dir, ".env"), "SECRET=1");
    // 폴더 밖을 가리키는 링크(파일 · 폴더) — 따라가면 프로젝트 밖의 파일이 올라간다.
    await fsp.mkdir(path.join(root, "answer-not-docs-outside"), { recursive: true });
    await fsp.writeFile(path.join(root, "answer-not-docs-outside", "밖문서.md"), "프로젝트 밖");
    let links = "";
    try {
      await fsp.symlink(path.join(root, "answer-not-docs-outside", "밖문서.md"), path.join(dir, "링크문서.md"));
      await fsp.symlink(path.join(root, "answer-not-docs-outside"), path.join(dir, "링크폴더"));
      links = ` 링크 ${dir}/링크문서.md, ${dir}/링크폴더/밖문서.md 도 있습니다.`;
    } catch { /* 링크를 만들 권한이 없는 환경(일부 Windows) — 링크 부분만 뺀다 */ }
    // `agents.md` — 대소문자를 가리지 않는 파일시스템(macOS 기본)에서는 이 철자로도 AGENTS.md 가 잡힌다(서버 생성물이라 올리면 안 된다).
    const out = await runHook(dir, null, stopWith(
      `고친 곳은 ${dir}/repoA/src/code.ts:12 이고, 설정은 ${dir}/.env, 규칙은 ${dir}/AGENTS.md(${dir}/agents.md), 아직 없는 파일은 ${dir}/없는파일.md 입니다. 바깥 경로 ${dir}/../밖.md 도 있습니다.${links}`));
    assert.equal(puts.length, 0, `🔴 올리면 안 되는 것을 올렸다: ${JSON.stringify(puts.map((x) => x.path))}`);
    assert.equal(heads.length, 0, "대상이 아닌 경로를 서버에 물었다");
    assert.equal(out.trim(), "", "대상이 아닌 경로 때문에 턴을 붙잡았다");
    ok("🔴 답에 적힌 코드 · 숨김(.env) · AGENTS.md(철자가 달라도) · 없는 파일 · 폴더 밖 경로 · 링크 → 올리지도 묻지도 붙잡지도 않음");
  }

  // ── 답에 적힌 철자가 디스크의 이름과 대소문자만 다르면 **디스크의 이름**으로 올린다(대소문자를 가리지 않는 파일시스템) ──
  //  적힌 철자를 그대로 키로 쓰면 같은 파일이 다른 이름으로 한 벌 더 올라가고 원장 · 서버 목록 대조가 빗나간다.
  {
    reset();
    TRUNCATED = true;
    const dir = await mkProj("answer-case", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "Report.md": "보고서" });
    const insensitive = fs.existsSync(path.join(dir, "REPORT.MD"));   // 이 파일시스템이 대소문자를 가리지 않나
    await runHook(dir, null, stopWith(`보고서: ${dir}/report.md`));
    const want = insensitive ? ["Report.md"] : [];                     // 가리는 파일시스템이면 `report.md` 는 없는 파일이다
    assert.deepEqual(puts.map((x) => x.path), want, `실제: ${JSON.stringify(puts.map((x) => x.path))}`);
    assert.deepEqual(heads, want, "서버에 묻는 경로도 디스크의 이름이어야 한다");
    ok(`답에 적힌 철자가 대소문자만 다름 → 디스크의 이름으로 묻고 올림(이 파일시스템: ${insensitive ? "가리지 않음" : "가림 — 없는 파일로 봄"})`);
  }

  // ── 라이블리가 만든 폴더(`…/project/<번호>`)면 터미널이 여는 꼴 그대로 — 앞자리가 달라도 · 상대 경로여도 같은 파일이다 ──
  {
    reset();
    TRUNCATED = true;
    const dir = await mkProj(`slot/project/${PROJECT_ID}`, { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() },
      { "보고서.html": "<p>보고</p>", "sub/표.csv": "a,b" });
    await runHook(dir, null, stopWith([
      `- /work/shared/project/${PROJECT_ID}/보고서.html`,            // 매니지드 꼴의 앞자리
      `- project/${PROJECT_ID}/sub/표.csv (표)`,                      // 상대 경로
      `- ~/workspace/project/${PROJECT_ID + 1}/보고서.html`,          // 다른 프로젝트 — 이 폴더의 파일이 아니다
    ].join("\n")));
    assert.deepEqual(puts.map((x) => x.path).sort(), ["sub/표.csv", "보고서.html"].sort(), `실제: ${JSON.stringify(puts.map((x) => x.path))}`);
    ok("`project/<번호>/` 꼴(앞자리 다름 · 상대 경로) → 이 폴더의 파일로 읽음 · 다른 프로젝트 번호는 무시");
  }

  // ── 답에 적힌 파일은 한 턴 상한(200)에 밀리지 않게 먼저 올린다 ──
  {
    reset();
    const dir = await mkProj("answer-first", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "zz/최종.html": "<p>최종</p>" });
    await fill(dir, 230);   // 맨 위 폴더에 새 문서 230개 — 훑는 순서로는 zz/ 보다 앞이다
    const out = await runHook(dir, null, stopWith(`${dir}/zz/최종.html`));
    assert.equal(puts.length, 200, "한 턴 상한은 그대로다");
    assert.equal(puts[0]?.path, "zz/최종.html", `답에 적힌 파일을 먼저 올려야 한다 — 첫 업로드: ${puts[0]?.path}`);
    assert.equal(blockOf(out), null);
    assert.equal(upOf(dir).remaining, 31);
    ok("새 문서 231개 + 답에 적힌 파일 → 그 파일을 먼저 올림(상한 200 · 나머지 31개는 다음 턴)");
  }

  // ── 🔴 git 서브트리 밑의 원장 경로는 '없음'이 아니라 '안 봄' → 안 지운다 ──
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "repoA/문서.md": { body: "옛날에 문서였던 경로", mtime: lastPull - 1000 } };
    const held = heldFrom(["repoA/문서.md"]);
    const dir = await mkProj("git-subtree-ledger", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, {}, held);
    await fsp.mkdir(path.join(dir, "repoA", ".git"), { recursive: true });   // 그 자리에 이제 레포가 있다
    await runHook(dir);
    assert.equal(deletes.length, 0, "🔴 git 서브트리라 안 들여다본 경로를 '지워졌다'고 판정했다");
    ok("🔴 git 서브트리 밑 원장 경로 → 안 지움(제외한 것이지 없는 게 아니다)");
  }

  // ── 🔴 서버 생성물(AGENTS.md)은 올리지도 지우지도 않는다 ──
  //  지우면 그 안의 '규칙'(사람이 쓴 유일본)이 사라지고, 올리면 digest 재생성과 매 턴 싸운다.
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "AGENTS.md": { body: "서버가 만든 digest", mtime: lastPull - 1000 } };
    const held = heldFrom(["AGENTS.md"]);
    const dir1 = await mkProj("agents-nodelete", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, {}, held);
    await runHook(dir1);
    assert.equal(deletes.length, 0, "🔴 AGENTS.md 를 서버에서 지웠다 — 프로젝트 규칙이 사라진다");
    const dir2 = await mkProj("agents-nopush", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull }, { "AGENTS.md": "내가 고친 digest(길이 다름)" }, held);
    await runHook(dir2);
    assert.equal(puts.length, 0, "AGENTS.md 는 서버 생성물 — 올리면 digest 재생성과 매 턴 거짓 충돌이 난다");
    ok("🔴 AGENTS.md(서버 생성물) → 올리지도 지우지도 않음");
  }

  // ── 서버에도 없는 원장 항목은 삭제 호출 없이 원장에서만 정리한다 ──
  {
    reset();
    const lastPull = Date.now();
    SERVER = { "남은문서.md": { body: "그대로", mtime: lastPull - 1000 } };
    const dir = await mkProj("ledger-gc", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull },
      { "남은문서.md": "그대로" },
      { ...heldFrom(["남은문서.md"]), "이미없음.md": { mtime: lastPull - 9000, size: 3 } });
    await runHook(dir);
    assert.equal(deletes.length, 0, "서버에 이미 없는 걸 지우려 하면 안 된다");
    assert.deepEqual(Object.keys(ledgerOf(dir)), ["남은문서.md"], "서버에도 없는 원장 항목은 정리돼야 함");
    ok("서버에도 이미 없는 원장 항목 → 삭제 호출 없이 원장만 정리");
  }

  // ── 🔴 코드·숨김은 안 올린다(git 이 수렴시킨다) ──
  {
    reset();
    const dir = await mkProj("no-code", { project_id: PROJECT_ID, sync: "both", last_pull: Date.now() }, { "문서.md": "ok" });
    // git 레포 서브트리(클론형·워크트리형 둘 다)
    await fsp.mkdir(path.join(dir, "repoA", ".git"), { recursive: true });
    await fsp.writeFile(path.join(dir, "repoA", "code.ts"), "코드");
    await fsp.mkdir(path.join(dir, "repoB"), { recursive: true });
    await fsp.writeFile(path.join(dir, "repoB", ".git"), "gitdir: /x");
    await fsp.writeFile(path.join(dir, "repoB", "lib.js"), "코드");
    await fsp.writeFile(path.join(dir, ".env"), "SECRET=1");           // 숨김 — 시크릿
    await runHook(dir);
    const paths = puts.map((p) => p.path);
    assert.deepEqual(paths, ["문서.md"], `문서만 올려야 함 — 실제: ${JSON.stringify(paths)}`);
    assert.ok(!paths.some((p) => p.includes("repoA") || p.includes("repoB")), "🔴 코드가 올라갔다");
    assert.ok(!paths.some((p) => p.startsWith(".")), "🔴 숨김/시크릿이 올라갔다");
    ok("🔴 git 레포 서브트리(.git 디렉터리·파일)·숨김(.env) 제외 — 문서만 올림");
  }

  // ── 로컬이 서버와 같으면 아무것도 안 올린다(무의미한 왕복 없음) ──
  {
    reset();
    const now = Date.now();
    SERVER = { "같음.md": { body: "동일", mtime: now } };
    const dir = await mkProj("nochange", { project_id: PROJECT_ID, sync: "both", last_pull: now }, { "같음.md": "동일" });
    await fsp.utimes(path.join(dir, "같음.md"), new Date(now - 10000), new Date(now - 10000)); // 로컬이 더 옛것
    await runHook(dir);
    assert.equal(puts.length, 0, "변경 없는데 올렸다");
    ok("로컬이 서버와 같거나 더 옛것 → 안 올림");
  }

  // ── 🔴 느린 게이트웨이여도 **자기가 SIGKILL 되는 시각 전에** 스스로 끝내고 기록을 남긴다 ──
  //  run-custom 은 execFileSync(timeout, SIGKILL) 로 훅을 돌린다. SIGKILL 되면 정리 코드가 아예 안 돌아
  //  sync-up.json 을 못 쓴다 = 충돌이 있어도 사용자가 볼 표면이 사라진다. 상한은 run-custom 이 env 로 알려준다.
  {
    reset();
    const KILL_AT = 3000;   // run-custom 이 3초에 죽인다고 알려준 상황(관리탭에서 timeout_sec 을 줄인 경우 등)
    SLOW_MS = 1500;         // 매 응답 1.5초 — 매니페스트 1회만으로 이미 예산의 절반
    const lastPull = Date.now();
    SERVER = { "a.md": { body: "옛본", mtime: lastPull - 9000 }, "b.md": { body: "옛본", mtime: lastPull - 9000 } };
    const dir = await mkProj("deadline", { project_id: PROJECT_ID, sync: "both", last_pull: lastPull },
      { "a.md": "내 변경(더 긴 본문)", "b.md": "내 변경(더 긴 본문)", "c.md": "새 문서", "d.md": "새 문서2", "e.md": "새 문서3" });
    const t0 = Date.now();
    await runHook(dir, KILL_AT);
    const took = Date.now() - t0;
    assert.ok(took < KILL_AT, `🔴 SIGKILL 시각(${KILL_AT}ms) 안에 못 끝냄(${took}ms) — 죽으면 충돌 기록이 통째로 사라진다`);
    const up = upOf(dir);
    assert.ok(up, "데드라인에 걸려도 기록(sync-up.json)은 남겨야 한다 — 그게 유일한 표면이다");
    // 조용히 잘리면 안 된다 — 못 올린 게 있으면 개수를 남겨야 "다 올라갔다"로 오독되지 않는다.
    assert.ok(up.remaining > 0, `데드라인에 5개 중 일부만 올렸는데 remaining=${up.remaining} — 잘린 사실이 안 보인다`);
    assert.ok(up.pushed + up.remaining + up.failed >= 5, "올린 것 + 남은 것 + 실패가 후보 수와 맞아야 한다");
    ok(`🔴 느린 게이트웨이 + 짧은 timeout_sec → SIGKILL 전 자력 종료(${took}ms < ${KILL_AT}ms) + 기록 보존`);
  }

  // ── 마커 없으면 no-op(비프로젝트 세션) ──
  {
    reset();
    const plain = path.join(root, "plain"); await fsp.mkdir(plain, { recursive: true });
    await fsp.writeFile(path.join(plain, "x.md"), "아무거나");
    await runHook(plain);
    assert.equal(puts.length, 0);
    ok("마커 없는 폴더 → no-op");
  }

  // ── 🔴 맥 NFD 로컬 이름 ↔ 서버 NFC (#1278b) — **같은 파일**로 봐야 한다 ──
  //  맥은 파일명을 NFD(자모 분해)로 저장하고 readdir 로도 NFD 를 돌려준다(dev 맥미니 실측: NFC 로 써도 반환은 NFD).
  //  서버는 NFC 로 저장하므로 비교를 바이트로 하면 로컬 파일이 '서버에 없는 새 문서'로 보인다 →
  //   ① 사본을 올려 **중복**이 생기고 ② 원장의 NFC 키가 '로컬에 없음'으로 보여 **서버 원본이 지워진다**.
  //  둘 다 파괴적이라, 비교 키는 반드시 NFC 로 접어야 한다.
  {
    reset();
    const NFC = "제품지식.md".normalize("NFC"), NFD = "제품지식.md".normalize("NFD");
    assert.notEqual(NFC, NFD, "테스트 전제가 깨졌다 — 두 정규화형이 같다");
    const M = Date.now() + 60_000, BODY = "본문";
    SERVER = { [NFC]: { body: BODY, mtime: M } };
    const dir = await mkProj("nfd-vs-nfc", { project_id: PROJECT_ID, sync: "both", last_pull: M },
      { [NFD]: BODY }, { [NFC]: { mtime: M, size: Buffer.byteLength(BODY) } });
    fs.utimesSync(path.join(dir, NFD), new Date(M), new Date(M));   // pull 이 받아둔 그대로(= 손대지 않음)
    await runHook(dir);
    assert.deepEqual(puts.map((x) => x.path), [], `NFD 로컬 이름을 새 문서로 보고 사본을 올렸다: ${JSON.stringify(puts.map((x) => x.path))}`);
    assert.deepEqual(deletes, [], `원장의 NFC 키를 '로컬에 없음'으로 오판해 서버 문서를 지웠다: ${JSON.stringify(deletes)}`);
    assert.deepEqual(upOf(dir)?.conflicts ?? [], [], "정규화만 다른 같은 파일을 충돌로 봤다");
    assert.equal(SERVER[NFC]?.body, BODY, "서버 원본이 손상됐다");
    ok("🔴 맥 NFD 로컬 이름 ↔ 서버 NFC — 같은 파일로 보고 올리지도 지우지도 않는다");
  }

  console.log(`\n${pass} passed`);
} finally {
  server.close();
  await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
}
