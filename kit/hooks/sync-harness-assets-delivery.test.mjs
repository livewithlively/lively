#!/usr/bin/env node
// 받은 판 보고(harness-report 의 assets[].hash)와 받은 목록의 version 기록 사양테스트(A1~A7).
//  로컬 스텁 게이트웨이 + 샌드박스 HOME(LIVELY_HOME), 러너를 실제로 돌려 올라온 보고 본문을 본다(네트워크·실 홈 미접촉).
//  실행: node scripts/run-tests.mjs sync-harness-assets-delivery
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "sync-harness-assets.mjs");
const SANDBOX = mkdtempSync(join(tmpdir(), "sync-delivery-test-"));
const HOME = join(SANDBOX, "home");
const LV = join(HOME, ".lively");

const REAL = homedir();
const fingerprint = () => {
  const out = [];
  const walk = (d) => {
    let ents = [];
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { try { const st = statSync(p); out.push(`${p}:${st.size}:${st.mtimeMs}`); } catch { out.push(`${p}:?`); } }
    }
  };
  walk(join(REAL, ".cursor", "skills"));
  for (const f of ["managed-harness-assets.json", "managed-harness-assets.json.lock"]) {
    try { const st = statSync(join(REAL, ".lively", f)); out.push(`${f}:${st.size}:${st.mtimeMs}`); } catch { out.push(`${f}:-`); }
  }
  return createHash("sha256").update(out.sort().join("\n")).digest("hex") + `/${out.length}`;
};
const REAL_BEFORE = fingerprint();

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const eq = (n, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(n) : bad(n, `got ${JSON.stringify(got)} want ${JSON.stringify(want)}`));

const ID = "liv-delivery";
const skill = (body, content_hash) => ({ id: ID, kind: "skill", description: `${ID} 설명`, body, content_hash, frontmatter: {} });
let ASSETS = [];
const reports = [];
const server = createServer((req, res) => {
  if (req.url.startsWith("/api/ui/org/runner/assets")) {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ assets: ASSETS }));
    return;
  }
  if (req.method === "POST") {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      if (req.url.startsWith("/api/ui/me/harness-report")) { try { reports.push(JSON.parse(raw)); } catch { reports.push({ unparsable: raw }); } }
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(req.url.includes("harness-local-pref") ? JSON.stringify({ disabled: [] }) : "{}");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const GW = `http://127.0.0.1:${server.address().port}`;

function freshHome() {
  rmSync(HOME, { recursive: true, force: true });
  mkdirSync(LV, { recursive: true });
  writeFileSync(join(LV, "token"), "test-token\n");
  writeFileSync(join(LV, "gateway-url"), GW + "\n");
  reports.length = 0;
  ASSETS = [];
}
function sync(extra = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [RUNNER, "--harness", "cursor"], {
      env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_HOME: HOME, CLAUDECODE: "", ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let err = "";
    p.stderr.on("data", (d) => { err += d; });
    p.on("close", (status) => resolve({ status, stderr: err }));
  });
}
// 마지막 보고에서 이 자산 항목. 보고가 없거나 항목이 없으면 그 사실을 값으로 돌려 eq 가 보여 주게 한다.
const reported = () => {
  const last = reports.at(-1);
  if (!last) return "보고 없음";
  return (last.assets || []).find((a) => a.id === ID && a.kind !== "hook") ?? "항목 없음";
};
const cursorSkill = join(HOME, ".cursor", "skills", ID, "SKILL.md");

try {
  // A1 — 라이블리가 깐 자산은 받은 content_hash 를 hash 로 싣는다. hash 값은 본문에서 계산할 수 없는 임의값이다.
  {
    freshHome();
    ASSETS = [skill("# 판 1\n", "srv-hash-v1")];
    await sync();
    const e = reported();
    eq("A1 managed 자산의 hash = 받은 content_hash", typeof e === "string" ? e : { managed: e.managed, hash: e.hash }, { managed: true, hash: "srv-hash-v1" });
  }
  // A2 — 내용이 같아 다시 쓰지 않은 두 번째 실행에서도 같은 hash.
  {
    freshHome();
    ASSETS = [skill("# 판 1\n", "srv-hash-v1")];
    await sync();
    reports.length = 0;
    await sync();
    const e = reported();
    eq("A2 다시 쓰지 않은 실행도 같은 hash", typeof e === "string" ? e : e.hash, "srv-hash-v1");
  }
  // A3 — 같은 id 의 새 판을 받으면 다음 보고의 hash 는 새 값.
  {
    freshHome();
    ASSETS = [skill("# 판 1\n", "srv-hash-v1")];
    await sync();
    ASSETS = [skill("# 판 2\n", "srv-hash-v2")];
    reports.length = 0;
    await sync();
    const e = reported();
    eq("A3 새 판 뒤 보고 hash 는 새 값", typeof e === "string" ? e : e.hash, "srv-hash-v2");
  }
  // A4 — 표식 없는 구성원 파일이 자리를 차지하면 라이블리 판은 안 깔리고, 항목은 managed:false · hash 키 없음.
  {
    freshHome();
    mkdirSync(dirname(cursorSkill), { recursive: true });
    writeFileSync(cursorSkill, `---\nname: ${ID}\n---\n\n# 내가 만든 스킬\n`);
    ASSETS = [skill("# 판 1\n", "srv-hash-v1")];
    await sync();
    const e = reported();
    eq("A4 구성원 파일은 managed:false · hash 키 없음", typeof e === "string" ? e : { managed: e.managed, hasHash: "hash" in e }, { managed: false, hasHash: false });
  }
  // A5 — 받은 목록(managed-harness-assets.json)의 cursor 몫 항목에 게이트웨이가 준 version 을 적는다. 실행마다 그 회차의 version 을 준다(content_hash 는 같다).
  {
    const NO = Symbol("version 키 없음");
    const cases = [
      ["version 있음", [3], 3],
      ["version 없음", [NO], "키 없음"],
      ["version null", [null], "키 없음"],
      ["같은 content_hash 에 version 만 오른 재실행", [3, 4], 4],
    ];
    for (const [label, versions, want] of cases) {
      freshHome();
      for (const v of versions) {
        ASSETS = [v === NO ? skill("# 판 1\n", "srv-hash-v1") : { ...skill("# 판 1\n", "srv-hash-v1"), version: v }];
        await sync();
      }
      let item;
      try { item = JSON.parse(readFileSync(join(LV, "managed-harness-assets.json"), "utf8"))?.cursor?.[ID]; } catch { item = undefined; }
      const got = item === undefined ? "항목 없음" : "version" in item ? item.version : "키 없음";
      eq(`A5 ${label}`, got, want);
    }
  }
  const clean = { LIVELY_ASSET_SCOPE: "parent", LIVELY_SESSION_ASSET_FILE: "1", ...offlineLivelyEnv() };
  eq("시험에 부모 세션의 자산 범위를 물려주지 않는다", [clean.LIVELY_ASSET_SCOPE, clean.LIVELY_SESSION_ASSET_FILE], ["", ""]);
  // A6·A7 — 자격 파일이 사라진 격리 세션에서는 공용 자산을 받지 않는다. 구판의 일반 세션은 계속 받는다.
  {
    freshHome();
    ASSETS = [skill("# 격리 세션\n", "isolated")];
    const session = { LIVELY_SESSION_ID: "box-test-01234567" };
    const skipped = await sync({ ...session, LIVELY_SESSION_ASSET_FILE: "1" });
    eq("A6 격리 세션의 파일 누락 시 공용 자산 갱신 금지", [skipped.status, reports.length, existsSync(cursorSkill)], [0, 0, false]);
    const normal = await sync(session);
    eq("A7 구판의 일반 세션은 공용 자산 갱신", [normal.status, reported().hash, existsSync(cursorSkill)], [0, "isolated", true]);
    // K1·K2 — 구성원의 설정 폴더를 그대로 쓰는 대화는 웍스 스킬을 받고, 폴더를 따로 쓰거나 범위를 읽을 수 없는 대화는 그 폴더를 건드리지 않는다.
    //  범위는 환경값(직접 실행)과 자격 파일(격리·관리형) 두 길로 온다.
    const RAW = Symbol("글자 그대로");
    for (const [label, scope, receives] of [
      ["범위 없음", undefined, true],
      ["꼭 실행할 훅만 확인", { sharedHome: true, requiredHooks: ["must"] }, true],
      ["폴더를 따로 씀", { fileKinds: ["skill"], files: [] }, false],
      ["참이 아닌 표시", { sharedHome: "true" }, false],
      ["읽을 수 없는 범위", RAW, false],
    ]) {
      for (const way of ["환경값", "자격 파일"]) {
        freshHome();
        ASSETS = [skill("# 받을 스킬\n", "delivered")];
        const env = { ...session };
        if (way === "환경값") { if (scope !== undefined) env.LIVELY_ASSET_SCOPE = scope === RAW ? "{" : JSON.stringify(scope); }
        else {
          mkdirSync(join(LV, "session-tokens"), { recursive: true });
          writeFileSync(join(LV, "session-tokens", session.LIVELY_SESSION_ID + ".json"),
            scope === RAW ? "{" : JSON.stringify({ hook: "test-token", mcp: "test-token", at: 1, ...(scope && { assetScope: scope }) }), { mode: 0o600 });
        }
        const run = await sync(env);
        eq(`${receives ? "K1" : "K2"} ${label} · ${way}`, [run.status, reports.length > 0, existsSync(cursorSkill)], [0, receives, receives]);
      }
    }
  }
  REAL_BEFORE === fingerprint() ? ok("⓪ 실 홈(스킬 폴더·받은 목록) 무접촉") : bad("⓪ 실 홈", "러너가 실 홈의 자산 자리를 건드렸다");
} finally {
  server.close();
  rmSync(SANDBOX, { recursive: true, force: true });
}

console.log(`\n${fail ? "✗" : "✓"} sync-harness-assets-delivery: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
