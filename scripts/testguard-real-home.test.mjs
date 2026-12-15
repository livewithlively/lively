#!/usr/bin/env node
// testguard-real-home 단위테스트 — 러너 전역 가드의 판정·원복 규칙.
//
// ⚠ 이 가드의 어려움은 "바뀌었나"가 아니라 **"누가 바꿨나"** 다. `~/.claude.json` 은 테스트도 오염시키지만
//  **하네스 자신도 세션 중 수시로 갱신한다**(promptQueueUseCount·tipsHistory·projects·캐시…).
//  2026-08-20 실측: 파일 전체를 비교하는 첫 판(100초짜리 전체 테스트)에서 하네스의 정상 갱신이
//  "테스트 오염"으로 잡혔고, 가드가 **그 갱신을 되돌렸다**. 탐지 실패보다 나쁜 결과였다.
//  그래서 JSON 설정은 감시 키만 보고 그 키만 부분 원복한다 — 그 계약을 여기서 못박는다.
//
// 실 홈 무접촉: 모든 케이스가 mkdtemp 샌드박스 home 을 인자로 준다(가드 API 가 home 을 받는다).
// 실행: node scripts/testguard-real-home.test.mjs
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotRealHome, verifyRealHome, watchedTargets } from "./testguard-real-home.mjs";

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const eq = (n, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? ok(n) : bad(n, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`));

const ENV = {};                       // CLAUDE_CONFIG_DIR·XDG·GROK 상속 없음 — 순수 기본 배치
const box = () => mkdtempSync(join(tmpdir(), "testguard-"));
const claudeJson = (home) => join(home, ".claude.json");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const writeJson = (p, o) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, JSON.stringify(o, null, 2) + "\n"); };

// ── ① 감시 키(mcpServers)만 바뀌면 → 탐지 + 원복 ──────────────────────────────
{
  const home = box(), p = claudeJson(home);
  writeJson(p, { mcpServers: { lively: { type: "stdio", command: "REAL" } }, promptQueueUseCount: 1 });
  const snap = snapshotRealHome(ENV, home);
  writeJson(p, { mcpServers: { lively: { type: "http", url: "http://localhost:8080/mcp" } }, promptQueueUseCount: 1 });
  const ch = verifyRealHome(snap);
  const hit = ch.find((c) => c.path === p);
  hit && hit.restored && readJson(p).mcpServers.lively.command === "REAL"
    ? ok("① 감시 키 오염 — 탐지하고 원복한다")
    : bad("①", `changes=${JSON.stringify(ch)} after=${JSON.stringify(readJson(p).mcpServers)}`);
  rmSync(home, { recursive: true, force: true });
}

// ── ② 비감시 키만 바뀌면 → **탐지하지 않는다**(하네스 자기 갱신) ─────────────
//  이 케이스가 이 파일의 존재 이유다. 여기서 빨간불이 뜨면 무고한 실패 + 유해한 원복이 된다.
{
  const home = box(), p = claudeJson(home);
  writeJson(p, { mcpServers: { lively: { command: "REAL" } }, promptQueueUseCount: 15, tipsHistory: { a: 1 } });
  const snap = snapshotRealHome(ENV, home);
  writeJson(p, { mcpServers: { lively: { command: "REAL" } }, promptQueueUseCount: 18, tipsHistory: { a: 9 }, lastPlanModeUse: 123 });
  eq("② 하네스 자기 갱신(비감시 키) — 탐지하지 않는다", verifyRealHome(snap).filter((c) => c.path === p).length, 0);
  readJson(p).promptQueueUseCount === 18
    ? ok("②-b 비감시 키를 되돌리지 않는다")
    : bad("②-b", `promptQueueUseCount=${readJson(p).promptQueueUseCount} (18 이어야)`);
  rmSync(home, { recursive: true, force: true });
}

// ── ③ 둘 다 바뀌면 → 감시 키만 원복, 비감시 키는 **보존** ────────────────────
{
  const home = box(), p = claudeJson(home);
  writeJson(p, { mcpServers: { lively: { command: "REAL" } }, promptQueueUseCount: 15 });
  const snap = snapshotRealHome(ENV, home);
  writeJson(p, { mcpServers: { lively: { command: "POISON" } }, promptQueueUseCount: 18 });
  verifyRealHome(snap);
  const after = readJson(p);
  after.mcpServers.lively.command === "REAL" && after.promptQueueUseCount === 18
    ? ok("③ 동시 변경 — 감시 키만 원복하고 하네스 갱신은 보존한다")
    : bad("③", `mcpServers=${JSON.stringify(after.mcpServers)} promptQueueUseCount=${after.promptQueueUseCount}`);
  rmSync(home, { recursive: true, force: true });
}

// ── ④ 스냅샷 때 없던 감시 키를 테스트가 만들면 → 그 키를 지운다 ──────────────
{
  const home = box(), p = claudeJson(home);
  writeJson(p, { promptQueueUseCount: 1 });                       // mcpServers 없음
  const snap = snapshotRealHome(ENV, home);
  writeJson(p, { promptQueueUseCount: 1, mcpServers: { evil: {} } });
  verifyRealHome(snap);
  const after = readJson(p);
  !("mcpServers" in after) && after.promptQueueUseCount === 1
    ? ok("④ 없던 감시 키 생성 — 그 키만 제거한다")
    : bad("④", JSON.stringify(after));
  rmSync(home, { recursive: true, force: true });
}

// ── ⑤ 파일 자체가 없다가 생기면 → 탐지하되 **삭제하지 않는다** ────────────────
//  사람이 그 사이 만들었을 수도 있다. 가드가 사람 파일을 지우는 일은 하지 않는다.
{
  const home = box(), p = claudeJson(home);
  mkdirSync(home, { recursive: true });
  const snap = snapshotRealHome(ENV, home);                        // 파일 없음 상태로 스냅샷
  writeJson(p, { mcpServers: { evil: {} } });
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  hit && hit.change === "생성됨" && !hit.restored && existsSync(p)
    ? ok("⑤ 신규 생성 — 탐지하고 알리되 삭제하지 않는다")
    : bad("⑤", JSON.stringify(hit));
  rmSync(home, { recursive: true, force: true });
}

// ── ⑥ 감시 파일이 삭제되면 → 탐지 + 원복 ────────────────────────────────────
{
  const home = box(), p = join(home, ".lively", "token");
  mkdirSync(join(home, ".lively"), { recursive: true });
  writeFileSync(p, "real-token\n");
  const snap = snapshotRealHome(ENV, home);
  rmSync(p);
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  hit && hit.change === "삭제됨" && hit.restored && readFileSync(p, "utf8") === "real-token\n"
    ? ok("⑥ 감시 파일 삭제 — 탐지하고 원복한다")
    : bad("⑥", JSON.stringify(hit));
  rmSync(home, { recursive: true, force: true });
}

// ── ⑦ 보는 범위가 따로 없는 파일(전체 비교)은 어떤 변경이든 잡는다 ──────────────
//  (codex config.toml 은 #6296 부터 블록만 본다 — 아래 ⑭~. 전체 비교 몫은 라이블리 자신만 쓰는 파일이다.)
{
  const home = box(), p = join(home, ".lively", "gateway-url");
  mkdirSync(join(home, ".lively"), { recursive: true });
  writeFileSync(p, "https://real.example\n");
  const snap = snapshotRealHome(ENV, home);
  writeFileSync(p, "http://localhost:8080\n");
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  hit && hit.restored && readFileSync(p, "utf8") === "https://real.example\n"
    ? ok("⑦ 전체 비교 파일 — 잡고 원복한다")
    : bad("⑦", JSON.stringify(hit));
  rmSync(home, { recursive: true, force: true });
}

// ── ⑧ JSON 이 깨져 있으면 전체 비교로 폴백한다(가드가 죽지 않는다) ───────────
{
  const home = box(), p = claudeJson(home);
  mkdirSync(home, { recursive: true });
  writeFileSync(p, "{ this is not json");
  const snap = snapshotRealHome(ENV, home);
  writeFileSync(p, "{ this is not json, changed");
  verifyRealHome(snap).some((c) => c.path === p)
    ? ok("⑧ JSON 파싱 실패 — 전체 비교로 폴백해 계속 감시한다")
    : bad("⑧", "깨진 JSON 의 변경을 놓쳤다");
  rmSync(home, { recursive: true, force: true });
}

// ── ⑨ 무접촉이면 아무것도 보고하지 않는다(오탐 0) ────────────────────────────
{
  const home = box(), p = claudeJson(home);
  writeJson(p, { mcpServers: { lively: { command: "REAL" } } });
  const snap = snapshotRealHome(ENV, home);
  eq("⑨ 무접촉 — 보고 0건", verifyRealHome(snap).length, 0);
  rmSync(home, { recursive: true, force: true });
}

// ── ⑩ 배선 — CLAUDE_CONFIG_DIR 가 있으면 그 경로도 감시 대상에 든다(#1786 축) ──
{
  const home = box(), ccd = join(home, "profiles", "yoon", "claude");
  const paths = watchedTargets({ CLAUDE_CONFIG_DIR: ccd }, home).map((t) => t.path);
  paths.includes(join(ccd, ".claude.json")) && paths.includes(join(ccd, "settings.json"))
    ? ok("⑩ CLAUDE_CONFIG_DIR 프로필도 감시한다(#346 격리 배치)")
    : bad("⑩", `감시 목록에 프로필 경로 없음: ${JSON.stringify(paths)}`);
}

// ── ⑪ 배선 — GROK_HOME 이 있어도 기본 자리(~/.grok)를 함께 본다(#5029) ──
//  러너가 시험 자식에게 GROK_HOME 을 물려주지 않으므로, 새는 시험은 env 자리가 아니라 기본 자리에 쓴다.
{
  const home = box(), gh = join(home, "elsewhere", "grok");
  const paths = watchedTargets({ GROK_HOME: gh }, home).map((t) => t.path);
  const both = [join(gh, "config.toml"), join(home, ".grok", "config.toml")];
  both.every((p) => paths.includes(p))
    ? ok("⑪ GROK_HOME 자리와 기본 자리를 둘 다 감시한다")
    : bad("⑪", `감시 목록에 빠진 자리: ${JSON.stringify(both.filter((p) => !paths.includes(p)))}`);
  const plain = watchedTargets({}, home).map((t) => t.path);
  plain.filter((p) => p.endsWith(join(".grok", "config.toml"))).length === 1
    ? ok("⑪ GROK_HOME 이 없으면 기본 자리 하나만(같은 파일을 두 번 보지 않는다)")
    : bad("⑪ 중복", JSON.stringify(plain.filter((p) => p.includes(".grok"))));
}

// ── ⑫ ~/.lively/hooks-config.json — 같은 설정을 다른 서식으로 다시 쓰면 → **탐지하지 않는다**(라이블리 자기 갱신) ──
//  세션 시작 훅(session-preload refreshRuntimeConfig)이 세션마다 이 파일을 게이트웨이 값으로 다시 쓰는데 끝 줄바꿈이 없고,
//  설치기·자가 업데이트(user-install — 발행 묶음 사본)는 끝 줄바꿈을 붙인다. 테스트가 도는 사이 실제 세션이 하나 열리면
//  같은 설정인데 바이트가 달라져 «테스트 격리 실패» 가 났고, 가드가 **그 세션의 쓰기를 되돌렸다**(2026-11-26 실측 — ② 와 같은 부류).
{
  const home = box(), p = join(home, ".lively", "hooks-config.json");
  const cfg = { hooks: { session_preload: true, work_flag: true }, writeback_notice: "기록하세요" };
  mkdirSync(join(home, ".lively"), { recursive: true });
  writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n");             // 설치기 사본 서식(끝 줄바꿈)
  const snap = snapshotRealHome(ENV, home);
  const rewritten = JSON.stringify({ writeback_notice: cfg.writeback_notice, hooks: cfg.hooks }, null, 2);   // 세션 훅 서식(줄바꿈 없음 · 키 순서도 달라도)
  writeFileSync(p, rewritten);
  eq("⑫ 같은 설정의 서식만 바뀜 — 탐지하지 않는다", verifyRealHome(snap).filter((c) => c.path === p).length, 0);
  readFileSync(p, "utf8") === rewritten
    ? ok("⑫-b 세션 훅이 쓴 내용을 되돌리지 않는다")
    : bad("⑫-b", `되돌렸다: ${JSON.stringify(readFileSync(p, "utf8").slice(-20))}`);
  rmSync(home, { recursive: true, force: true });
}

// ── ⑬ ~/.lively/hooks-config.json — 설정 **내용**이 바뀌면 여전히 잡고 원래 바이트로 되돌린다(⑫ 가 감시를 끄지 않았다는 증거) ──
{
  const home = box(), p = join(home, ".lively", "hooks-config.json");
  const original = JSON.stringify({ hooks: { work_flag: true } }, null, 2) + "\n";
  mkdirSync(join(home, ".lively"), { recursive: true });
  writeFileSync(p, original);
  const snap = snapshotRealHome(ENV, home);
  writeFileSync(p, JSON.stringify({ hooks: { work_flag: false }, hook_grace_ms: 0 }));   // 새는 시험이 쓸 법한 값
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  hit && hit.change === "수정됨" && hit.restored && readFileSync(p, "utf8") === original
    ? ok("⑬ 설정 내용 오염 — 탐지하고 원래 바이트로 원복한다")
    : bad("⑬", `hit=${JSON.stringify(hit)} after=${JSON.stringify(readFileSync(p, "utf8"))}`);
  rmSync(home, { recursive: true, force: true });
}

// ════ #6296 — 표식 블록만 보는 파일(codex config.toml · AGENTS.md · grok config.toml)과 안티그래비티 settings.json ════
//  2026-12-15 맥미니 실측: 6초짜리 시험이 도는 사이 다른 세션이 ~/.codex/config.toml 끝에 신뢰 항목을 적었고,
//  가드가 파일 전체를 스냅샷으로 되돌려 **그 세션의 신뢰 항목을 지웠다**. 설치기는 블록 안만 쓰므로 가드도 블록만 본다.
const CDX_BEGIN = "# >>> lively-managed (auto-generated by workflow-std/adapters/codex — do not edit) >>>";
const CDX_END = "# <<< lively-managed <<<";
const cdxBlock = (url) => `${CDX_BEGIN}\n[mcp_servers.lively]\nurl = "${url}"\n${CDX_END}`;
const USER = `check_for_update_on_startup = false   # lively\nmodel = "gpt-5"\n\n[tui]\nnotifications = true\n`;
const TRUST = `[projects."/Users/lively/workspace/project/6264"]\ntrust_level = "trusted"\n`;
const codexToml = (home) => join(home, ".codex", "config.toml");
const put = (p, s) => { mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, s); };
const read = (p) => readFileSync(p, "utf8");

// ── ⑭(B1) 다른 세션이 블록 밖에 신뢰 항목을 적으면 → 보고하지 않고 그대로 둔다(그날의 사고) ──
{
  const home = box(), p = codexToml(home);
  const orig = `${USER}\n${cdxBlock("https://real.example/mcp")}\n`;
  put(p, orig);
  const snap = snapshotRealHome(ENV, home);
  put(p, orig + TRUST);                                              // harness-trust 가 끝에 붙이는 모양
  eq("⑭ 블록 밖 신뢰 항목(다른 세션) — 보고하지 않는다", verifyRealHome(snap).filter((c) => c.path === p).length, 0);
  read(p) === orig + TRUST ? ok("⑭-b 다른 세션의 신뢰 항목을 지우지 않는다") : bad("⑭-b", JSON.stringify(read(p)));
  rmSync(home, { recursive: true, force: true });
}

// ── ⑮(B2) 블록 안 오염 + 그 사이 다른 세션의 신뢰 항목 → 블록만 원복, 신뢰 항목 · 사용자 내용 보존 ──
{
  const home = box(), p = codexToml(home);
  put(p, `${USER}\n${cdxBlock("https://real.example/mcp")}\n`);
  const snap = snapshotRealHome(ENV, home);
  put(p, `${USER}\n${cdxBlock("http://127.0.0.1:9/mcp")}\n${TRUST}`);
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  eq("⑮ 블록 오염 — 수정됨 · 원복 · 블록 표시", hit && [hit.change, hit.restored, hit.blocks], ["수정됨", true, true]);
  eq("⑮-b 블록만 스냅샷으로, 바깥(신뢰 항목 · 사용자 키)은 지금 그대로", read(p), `${USER}\n${cdxBlock("https://real.example/mcp")}\n${TRUST}`);
  rmSync(home, { recursive: true, force: true });
}

// ── ⑯(B3) 블록이 없던 파일에 블록이 생기면(새는 설치 시험) → 블록만 빼고 그 사이 신뢰 항목은 둔다 ──
{
  const home = box(), p = codexToml(home);
  put(p, USER);
  const snap = snapshotRealHome(ENV, home);
  put(p, `${USER}\n${cdxBlock("http://127.0.0.1:9/mcp")}\n${TRUST}`);
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  eq("⑯ 블록 생김 — 수정됨 · 원복", hit && [hit.change, hit.restored], ["수정됨", true]);
  eq("⑯-b 블록만 빠지고 신뢰 항목은 남는다", read(p), `${USER}\n${TRUST}`);
  rmSync(home, { recursive: true, force: true });
}

// ── ⑰(B4) 블록이 사라지면(새는 제거 시험) → 블록을 되살리고 그 사이 신뢰 항목은 둔다 ──
{
  const home = box(), p = codexToml(home);
  put(p, `${USER}\n${cdxBlock("https://real.example/mcp")}\n`);
  const snap = snapshotRealHome(ENV, home);
  put(p, `${USER}${TRUST}`);
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  eq("⑰ 블록 사라짐 — 수정됨 · 원복", hit && [hit.change, hit.restored], ["수정됨", true]);
  eq("⑰-b 블록이 끝에 돌아오고 신뢰 항목은 남는다", read(p), `${USER}${TRUST}${cdxBlock("https://real.example/mcp")}\n`);
  rmSync(home, { recursive: true, force: true });
}

// ── ⑱(B5) 블록 감시 파일이 지워지면 → 원래 바이트 전체로 원복(블록 밖 사람 내용까지) ──
{
  const home = box(), p = codexToml(home);
  const orig = `${USER}\n${cdxBlock("https://real.example/mcp")}\n`;
  put(p, orig);
  const snap = snapshotRealHome(ENV, home);
  rmSync(p);
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  hit && hit.change === "삭제됨" && hit.restored && read(p) === orig
    ? ok("⑱ 파일 삭제 — 원래 바이트 전체로 원복한다")
    : bad("⑱", `hit=${JSON.stringify(hit)} exists=${existsSync(p)}`);
  rmSync(home, { recursive: true, force: true });
}

// ── ⑲(B6) 없던 파일이 블록 없이 생기면(세션이 신뢰 항목만 적어 처음 만듦) → 보고하지 않는다 ──
{
  const home = box(), p = codexToml(home);
  mkdirSync(home, { recursive: true });
  const snap = snapshotRealHome(ENV, home);
  put(p, TRUST);
  eq("⑲ 블록 없는 새 파일 — 보고하지 않는다", verifyRealHome(snap).filter((c) => c.path === p).length, 0);
  rmSync(home, { recursive: true, force: true });
}

// ── ⑳(B7) 없던 파일이 블록과 함께 생기면 → «생성됨» 으로 알리되 건드리지 않는다(종전 규칙) ──
{
  const home = box(), p = codexToml(home);
  mkdirSync(home, { recursive: true });
  const snap = snapshotRealHome(ENV, home);
  const made = `${cdxBlock("http://127.0.0.1:9/mcp")}\n`;
  put(p, made);
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  hit && hit.change === "생성됨" && !hit.restored && read(p) === made
    ? ok("⑳ 블록 든 새 파일 — 알리고 건드리지 않는다")
    : bad("⑳", `hit=${JSON.stringify(hit)} now=${existsSync(p) ? JSON.stringify(read(p)) : "없음"}`);
  rmSync(home, { recursive: true, force: true });
}

// ── ⑳-b(B18) 없던 파일이 반쯤 쓴 블록(BEGIN 만)과 함께 생기면 → «생성됨» 으로 알리고 건드리지 않는다 ──
{
  const home = box(), p = codexToml(home);
  mkdirSync(home, { recursive: true });
  const snap = snapshotRealHome(ENV, home);
  const made = `${CDX_BEGIN}\n[mcp_servers.lively]\n`;
  put(p, made);
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  hit && hit.change === "생성됨" && !hit.restored && read(p) === made
    ? ok("⑳-b 반쯤 쓴 블록 든 새 파일 — 알리고 건드리지 않는다")
    : bad("⑳-b", `hit=${JSON.stringify(hit)}`);
  rmSync(home, { recursive: true, force: true });
}

// ── ㉑(B8) 블록이 닫히지 않게 깨지면 → 전체 비교로 폴백해 잡고 원래 바이트로 원복 ──
{
  const home = box(), p = codexToml(home);
  const orig = `${USER}\n${cdxBlock("https://real.example/mcp")}\n`;
  put(p, orig);
  const snap = snapshotRealHome(ENV, home);
  put(p, `${USER}\n${CDX_BEGIN}\n[mcp_servers.lively]\nurl = "http://127.0.0.1:9/mcp"\n`);   // END 줄 없음
  const hit = verifyRealHome(snap).find((c) => c.path === p);
  hit && hit.restored && read(p) === orig
    ? ok("㉑ 닫히지 않은 블록 — 잡고 원래 바이트로 원복한다")
    : bad("㉑", `hit=${JSON.stringify(hit)} now=${JSON.stringify(read(p))}`);
  rmSync(home, { recursive: true, force: true });
}

// ── ㉒(B9 경계) 파일 끝 블록(끝 줄바꿈 없음) 뒤에 신뢰 항목이 붙어 END 줄에 줄바꿈이 생겨도 → 블록 내용은 같다 ──
{
  const home = box(), p = codexToml(home);
  const orig = `${USER}\n${cdxBlock("https://real.example/mcp")}`;   // 끝 줄바꿈 없음
  put(p, orig);
  const snap = snapshotRealHome(ENV, home);
  put(p, `${orig}\n${TRUST}`);
  eq("㉒ END 줄의 줄바꿈만 생김 — 보고하지 않는다", verifyRealHome(snap).filter((c) => c.path === p).length, 0);
  rmSync(home, { recursive: true, force: true });
}

// ── ㉓(B10) ~/.codex/AGENTS.md — 사람 지침 편집은 보지 않고, org-context 블록 오염만 원복한다 ──
{
  const home = box(), p = join(home, ".codex", "AGENTS.md");
  const AG_BEGIN = "<!-- >>> lively-managed org-context (auto-generated by workflow-std — do not edit) >>> -->";
  const AG_END = "<!-- <<< lively-managed <<< -->";
  const ag = (body) => `# 내 지침\n항상 한국어로.\n\n${AG_BEGIN}\n${body}\n${AG_END}\n`;
  put(p, ag("조직 맥락 REAL"));
  let snap = snapshotRealHome(ENV, home);
  put(p, ag("조직 맥락 REAL").replace("항상 한국어로.", "항상 한국어로. 짧게."));       // 사람이 그 사이 고침
  eq("㉓ 사람 지침 편집 — 보고하지 않는다", verifyRealHome(snap).filter((c) => c.path === p).length, 0);
  snap = snapshotRealHome(ENV, home);
  const more = (s) => s.replace("항상 한국어로. 짧게.", "항상 한국어로. 짧게.\n표는 쓰지 않는다.");
  put(p, more(ag("POISON").replace("항상 한국어로.", "항상 한국어로. 짧게.")));      // 블록 오염 + 사람이 지침 한 줄 더함(동시)
  verifyRealHome(snap);
  eq("㉓-b 블록만 원복하고 사람이 더한 줄은 보존한다", read(p), more(ag("조직 맥락 REAL").replace("항상 한국어로.", "항상 한국어로. 짧게.")));
  rmSync(home, { recursive: true, force: true });
}

// ── ㉔(B11) grok config.toml — 기본 자리와 GROK_HOME 자리 모두 블록 밖 변경은 보지 않는다 ──
{
  const home = box(), gh = join(home, "elsewhere", "grok");
  const GRK = (u) => `# >>> lively-managed (auto-generated by workflow-std/adapters/grok — do not edit) >>>\n[mcp_servers.lively]\nurl = "${u}"\n# <<< lively-managed <<<\n`;
  const paths = [join(home, ".grok", "config.toml"), join(gh, "config.toml")];
  for (const p of paths) put(p, `theme = "dark"\n\n${GRK("https://real.example/mcp")}`);
  const env = { GROK_HOME: gh };
  const snap = snapshotRealHome(env, home);
  for (const p of paths) put(p, `theme = "light"\n\n${GRK("https://real.example/mcp")}`);   // grok 자신 · 사람이 바꾼 바깥
  eq("㉔ grok 두 자리 — 블록 밖 변경은 보고하지 않는다", verifyRealHome(snap).filter((c) => paths.includes(c.path)).length, 0);
  rmSync(home, { recursive: true, force: true });
}

// ── ㉕(B12) 안티그래비티 settings.json — 세션이 더한 trustedWorkspaces 는 보지 않고, permissions 오염만 원복 ──
{
  const home = box(), p = join(home, ".gemini", "antigravity-cli", "settings.json");
  writeJson(p, { permissions: { allow: ["mcp(lively/*)"] }, trustedWorkspaces: ["/w/1"] });
  let snap = snapshotRealHome(ENV, home);
  writeJson(p, { permissions: { allow: ["mcp(lively/*)"] }, trustedWorkspaces: ["/w/1", "/w/6264"] });
  eq("㉕ trustedWorkspaces 추가(다른 세션) — 보고하지 않는다", verifyRealHome(snap).filter((c) => c.path === p).length, 0);
  snap = snapshotRealHome(ENV, home);
  writeJson(p, { permissions: { allow: ["*"] }, trustedWorkspaces: ["/w/1", "/w/6264", "/w/7"] });
  verifyRealHome(snap);
  eq("㉕-b permissions 만 원복하고 신뢰 목록은 보존한다", readJson(p), { permissions: { allow: ["mcp(lively/*)"] }, trustedWorkspaces: ["/w/1", "/w/6264", "/w/7"] });
  rmSync(home, { recursive: true, force: true });
}

// ── ㉖(B13) 블록이 둘이면 → 제자리에서 하나씩 원복(사이 글과 순서 보존) ──
{
  const home = box(), p = codexToml(home);
  const B = (tag, v) => `# >>> lively-managed (${tag}) >>>\nv = "${v}"\n# <<< lively-managed <<<`;
  put(p, `${B("a", "A")}\n[mid]\nx = 1\n${B("b", "B")}\n`);
  const snap = snapshotRealHome(ENV, home);
  put(p, `${B("a", "A")}\n[mid]\nx = 1\ny = 2\n${B("b", "POISON")}\n`);   // 둘째 블록 오염 + 사이에 한 줄 더함(동시)
  verifyRealHome(snap);
  eq("㉖ 둘째 블록만 원복 — 사이 내용 · 순서 보존", read(p), `${B("a", "A")}\n[mid]\nx = 1\ny = 2\n${B("b", "B")}\n`);
  rmSync(home, { recursive: true, force: true });
}

// ── ㉘(B16) 시험이 파일을 통째로 덮어쓰면(블록 밖 줄까지 사라짐) → 원래 바이트 전체로 원복하고 그렇게 했다고 알린다 ──
//  설치기는 바깥을 안 건드린다 — 바깥 줄이 사라졌으면 누가 지웠는지 가드는 모른다. 블록만 되돌리고 «원복함» 이라 하면 사람 설정이 조용히 사라진다.
{
  const home = box(), p = codexToml(home);
  const orig = `${USER}\n${cdxBlock("https://real.example/mcp")}\n`;
  put(p, orig);
  let snap = snapshotRealHome(ENV, home);
  put(p, `${cdxBlock("http://127.0.0.1:9/mcp")}\n`);                     // 픽스처로 덮어씀
  let hit = verifyRealHome(snap).find((c) => c.path === p);
  hit && hit.restored && read(p) === orig && /전체/.test(hit.why || "")
    ? ok("㉘ 통째로 덮어씀 — 파일 전체를 원복하고 그렇게 했다고 알린다")
    : bad("㉘", `hit=${JSON.stringify(hit)} now=${JSON.stringify(read(p))}`);
  // ㉘-b 블록 오염과 바깥 한 줄 수정이 겹치면 — 누가 고쳤는지 모르니 같은 규칙(전체 원복 + 알림). 더한 줄만 있으면 ⑮ 처럼 블록만.
  snap = snapshotRealHome(ENV, home);
  put(p, orig.replace('model = "gpt-5"', 'model = "o3"').replace("https://real.example/mcp", "http://127.0.0.1:9/mcp"));
  hit = verifyRealHome(snap).find((c) => c.path === p);
  hit && hit.restored && read(p) === orig && /전체/.test(hit.why || "")
    ? ok("㉘-b 블록 오염 + 바깥 줄 수정 — 전체 원복하고 알린다")
    : bad("㉘-b", `hit=${JSON.stringify(hit)} now=${JSON.stringify(read(p))}`);
  rmSync(home, { recursive: true, force: true });
}

// ── ㉙(B15) 표식 낱말이 설명글 속에 있어도 블록으로 읽지 않는다 → 다른 세션의 신뢰 항목을 지우지 않는다 ──
//  표식 줄은 설치기가 쓰는 모양(줄 첫머리 `#` · `<!--` 뒤 `>>> lively-managed`)만이다. 글 가운데 낱말이 닫히지 않은 블록으로 읽히면
//  전체 비교로 폴백해 그날의 사고가 그대로 난다.
{
  const home = box(), p = codexToml(home);
  const orig = `${USER}\n${cdxBlock("https://real.example/mcp")}\n# 메모: 위 >>> lively-managed 블록은 설치기 것\n`;
  put(p, orig);
  const snap = snapshotRealHome(ENV, home);
  put(p, orig + TRUST);
  eq("㉙ 설명글 속 표식 낱말 — 보고하지 않는다", verifyRealHome(snap).filter((c) => c.path === p).length, 0);
  read(p) === orig + TRUST ? ok("㉙-b 신뢰 항목을 지우지 않는다") : bad("㉙-b", JSON.stringify(read(p)));
  rmSync(home, { recursive: true, force: true });
}

// ── ㉚(B17) CRLF 파일에서 블록이 사라지면 → 되살린 블록도 CRLF 로 잇는다(줄바꿈이 섞이지 않는다) ──
{
  const home = box(), p = codexToml(home);
  const crlf = (s) => s.replace(/\r?\n/g, "\r\n");
  put(p, crlf(`${USER}\n${cdxBlock("https://real.example/mcp")}\n`));
  const snap = snapshotRealHome(ENV, home);
  put(p, crlf(`${USER}${TRUST}`));
  verifyRealHome(snap);
  eq("㉚ CRLF — 블록이 CRLF 로 돌아오고 신뢰 항목은 남는다", read(p), crlf(`${USER}${TRUST}${cdxBlock("https://real.example/mcp")}\n`));
  rmSync(home, { recursive: true, force: true });
}

// ── ㉗(B14 배선) 감시 목록의 보는 범위 — 블록 셋(+GROK_HOME) · 안티그래비티 permissions ──
{
  const home = box(), gh = join(home, "g");
  const t = Object.fromEntries(watchedTargets({ GROK_HOME: gh }, home).map((x) => [x.path, x]));
  const blocks = [join(home, ".codex", "config.toml"), join(home, ".codex", "AGENTS.md"), join(home, ".grok", "config.toml"), join(gh, "config.toml")];
  eq("㉗ 블록 감시 배선", blocks.map((p) => t[p]?.blocks === true), [true, true, true, true]);
  eq("㉗-b 안티그래비티는 permissions 키만", t[join(home, ".gemini", "antigravity-cli", "settings.json")]?.keys, ["permissions"]);
}

console.log(`testguard-real-home tests: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
if (fail) process.exit(1);
