// AGENTS.md 생성기의 «바뀐 것이 없으면 저장소를 건드리지 않는다» (#6793) — 사양 엣지 표 R1~R18 를 행마다 잠근다.
//
// 왜: 매니페스트(동기화 훅이 이벤트마다 부른다)·주입 문맥이 매번 ensureAgentsMd 를 부른다. 매니지드에선 저장소 op 하나가
//  구성원 경계 중계로 node 를 새로 띄워(0.1~0.25초), 바뀐 것이 없어도 다섯 번을 차례로 띄우던 것이 매니페스트 한 번을 1초로 만들었다
//  (2026-12-23 격리 실행 세션 실측 0.91~1.24초 · 13회). 여기서는 DB 없이 가짜 저장소로 op 수 · 동시성 · 결과 파일을 잰다.
// 실행: npm run build && node --test dist/v6/agents-md.test.js
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { ensureAgentsMd, forgetAgentsMd, resetAgentsMdMemo, setAgentsMdDeps } from "./agents-md.js";
import { RULES_MARK, CLAUDE_IMPORT } from "./agents-md-rules.js";
import { installTenantSlugResolver } from "../terminal/catalog.js";
import { registerProjectV6Routes } from "../project/project-routes.js";
import type { ProjectStorage } from "../project/project-storage.js";

type Op = { op: string; path?: string };

/** 메모리 저장소 — 멤버 모드처럼 op 마다 기록하고, op 를 늦출 수 있다(함께 띄우는지 재려고). */
function fakeStore(base: string, localBase: string, files: Map<string, string>, delayMs = 0): { st: ProjectStorage; ops: Op[]; peak: () => number } {
  const ops: Op[] = [];
  let inFlight = 0, peak = 0;
  const slow = async <T>(op: string, p: string, fn: () => T): Promise<T> => {
    ops.push({ op, path: path.basename(p) });
    inFlight++; peak = Math.max(peak, inFlight);
    try { if (delayMs) await new Promise((r) => setTimeout(r, delayMs)); return fn(); }
    finally { inFlight--; }
  };
  const st = {
    base, osUser: "member-x", localBase, project: { id: 7, name: "시험" },
    readText: (abs: string) => slow("read", abs, () => files.get(abs) ?? null),
    writeText: (abs: string, data: string) => slow("write", abs, () => { files.set(abs, data); }),
    mkdirp: (abs: string) => slow("mkdir", abs, () => undefined),
    grantGroup: async () => { /* 멤버 모드는 권한 비트를 건드리지 않는다 */ },
  } as unknown as ProjectStorage;
  return { st, ops, peak: () => peak };
}

function setup(opts: { delayMs?: number } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agents-md-"));
  const base = path.join(tmp, "member", "project", "7");
  const localBase = path.join(tmp, "gw", "project", "7");
  fs.mkdirSync(localBase, { recursive: true });
  const files = new Map<string, string>();
  const project = { id: 7, name: "시험", status: "active", tasks: [] as Array<{ id: number; name: string; status: string }>, repos: [] };
  let loads = 0, bindings = 0;
  resetAgentsMdMemo();
  setAgentsMdDeps({
    getProject: async (id: number) => { loads++; return id === 7 ? (JSON.parse(JSON.stringify(project)) as never) : undefined; },
    upsertBinding: (async () => { bindings++; }) as never,
  });
  const store = fakeStore(base, localBase, files, opts.delayMs);
  return {
    ...store, files, project, tmp,
    agents: path.join(base, "AGENTS.md"), claude: path.join(base, "CLAUDE.md"),
    loads: () => loads, bindings: () => bindings,
    done: () => { setAgentsMdDeps(null); resetAgentsMdMemo(); installTenantSlugResolver(() => null); fs.rmSync(tmp, { recursive: true, force: true }); },
  };
}

test("R1 처음 부르면 AGENTS.md · CLAUDE.md 를 만든다 — 두 파일을 한 번씩만 읽는다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(7, s.st);
    assert.match(s.files.get(s.agents) ?? "", /^# 시험   \(프로젝트 #7\)/);
    assert.ok((s.files.get(s.agents) ?? "").includes(RULES_MARK));
    assert.equal(s.files.get(s.claude), `${CLAUDE_IMPORT}\n`);
    const reads = s.ops.filter((o) => o.op === "read").map((o) => o.path).sort();
    assert.deepEqual(reads, ["AGENTS.md", "CLAUDE.md"], `같은 파일을 두 번 읽었다: ${JSON.stringify(s.ops)}`);
    assert.equal(s.bindings(), 1);
    assert.ok(fs.existsSync(path.join(s.tmp, "gw", "project", "7", ".lively", "project.json")), "호스트 마커는 게이트웨이 쪽에 쓴다");
  } finally { s.done(); }
});

test("R2 ★ 같은 상태로 다시 부르면 저장소를 한 번도 건드리지 않는다 — 프로젝트는 매번 DB 에서 다시 읽는다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(7, s.st);
    const before = s.ops.length;
    await ensureAgentsMd(7, s.st);
    await ensureAgentsMd(7, s.st);
    assert.ok(before > 0, "배선: 첫 호출이 저장소를 만졌어야 한다");
    assert.deepEqual(s.ops.slice(before), [], "건너뛰어야 할 호출이 저장소를 만졌다");
    assert.equal(s.loads(), 3, "프로젝트 상태는 매번 DB 에서 다시 읽어야 한다 — 태스크 · 상태 변화가 바로 반영되게");
    assert.equal(s.bindings(), 1, "건너뛴 호출은 바인딩도 다시 쓰지 않는다");
  } finally { s.done(); }
});

test("R3 프로젝트가 바뀌면(태스크가 생기면) 바로 다음 호출이 다시 쓴다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(7, s.st);
    s.project.tasks.push({ id: 70, name: "새 태스크", status: "in_progress" });
    await ensureAgentsMd(7, s.st);
    assert.match(s.files.get(s.agents) ?? "", /\[#70\] 새 태스크 \(in_progress\)/, "digest 변화가 반영되지 않았다");
  } finally { s.done(); }
});

test("R4 게이트웨이로 들어온 변경(forgetAgentsMd) 뒤에는 끝까지 간다 — 손으로 고친 자동 영역을 되돌린다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(7, s.st);
    const good = s.files.get(s.agents) ?? "";
    const stale = good.replace("# 시험", "# 손으로 바꾼 머리");
    s.files.set(s.agents, stale);   // 세션이 올려 보낸 파일 — 자동 영역이 낡았다
    await ensureAgentsMd(7, s.st);
    assert.equal(s.files.get(s.agents), stale, "기억이 살아 있는 동안은 건너뛴다");
    forgetAgentsMd(7);
    await ensureAgentsMd(7, s.st);
    assert.equal(s.files.get(s.agents), good, "잊은 뒤에는 자동 영역을 다시 맞춰야 한다");
  } finally { s.done(); }
});

test("R5 사람 규칙 저장(manualOverride)은 기억과 무관하게 늘 쓴다 — 그 뒤 같은 상태는 건너뛰고 규칙을 지킨다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(7, s.st);
    await ensureAgentsMd(7, s.st, "새 규칙 한 줄");
    assert.match(s.files.get(s.agents) ?? "", /## 규칙\n새 규칙 한 줄\n$/);
    const before = s.ops.length;
    await ensureAgentsMd(7, s.st);
    assert.deepEqual(s.ops.slice(before), [], "규칙을 저장한 뒤의 같은 상태는 다시 건너뛴다");
    assert.match(s.files.get(s.agents) ?? "", /## 규칙\n새 규칙 한 줄\n$/, "건너뛰기가 규칙을 지웠다");
  } finally { s.done(); }
});

test("R6 끝까지 가는 호출도 세션이 고친 사람 규칙을 보존한다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(7, s.st, "처음 규칙");
    s.files.set(s.agents, (s.files.get(s.agents) ?? "").replace("처음 규칙", "세션이 고친 규칙"));
    forgetAgentsMd(7);
    await ensureAgentsMd(7, s.st);
    assert.match(s.files.get(s.agents) ?? "", /## 규칙\n세션이 고친 규칙\n$/);
  } finally { s.done(); }
});

test("R7 폴더 만들기와 두 파일 읽기는 함께 띄운다 — 차례로 기다리지 않는다", async () => {
  const s = setup({ delayMs: 30 });
  try {
    await ensureAgentsMd(7, s.st);
    assert.ok(s.peak() >= 3, `함께 띄운 op 가 ${s.peak()} 개뿐이다(읽기 둘 · 폴더 만들기)`);
  } finally { s.done(); }
});

test("R8 같은 자리를 동시에 세 번 부르면 한 벌만 돈다", async () => {
  const s = setup({ delayMs: 20 });
  try {
    await Promise.all([ensureAgentsMd(7, s.st), ensureAgentsMd(7, s.st), ensureAgentsMd(7, s.st)]);
    const reads = s.ops.filter((o) => o.op === "read" && o.path === "AGENTS.md").length;
    assert.equal(reads, 1, `동시 호출 셋이 AGENTS.md 를 ${reads} 번 읽었다`);
  } finally { s.done(); }
});

test("R9 다른 저장소 자리는 같은 프로젝트라도 건너뛰지 않는다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(7, s.st);
    const other = fakeStore(path.join(s.tmp, "member2", "project", "7"), path.join(s.tmp, "gw", "project", "7"), s.files);
    await ensureAgentsMd(7, other.st);
    assert.ok(other.ops.some((o) => o.op === "read"), "다른 자리를 같은 자리로 보고 건너뛰었다");
  } finally { s.done(); }
});

test("R10 함께 기다리던 앞 호출이 실패하면 기다린 호출이 스스로 한 번 더 간다", async () => {
  const s = setup({ delayMs: 10 });
  try {
    let fail = true;
    const orig = s.st.writeText;
    (s.st as unknown as { writeText: ProjectStorage["writeText"] }).writeText = async (abs, data) => {
      if (fail) { fail = false; throw new Error("잠깐 실패"); }
      return orig(abs, data);
    };
    const [a, b] = await Promise.allSettled([ensureAgentsMd(7, s.st), ensureAgentsMd(7, s.st)]);
    assert.equal(a.status, "rejected", "배선: 첫 호출은 실패해야 한다");
    assert.equal(b.status, "fulfilled");
    assert.match(s.files.get(s.agents) ?? "", /^# 시험/, "기다리던 요청이 다시 쓰지 않았다");
  } finally { s.done(); }
});

test("R11 경계 — 맞춘 지 60초 - 1ms 이면 건너뛰고, 정확히 60초면 끝까지 간다", async () => {
  const s = setup();
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    await ensureAgentsMd(7, s.st);
    const a = s.ops.length;
    now += 59_999;
    await ensureAgentsMd(7, s.st);
    assert.deepEqual(s.ops.slice(a), [], "60초가 안 됐는데 저장소를 만졌다");
    now += 1;
    await ensureAgentsMd(7, s.st);
    assert.ok(s.ops.slice(a).some((o) => o.op === "read"), "60초가 지났는데 건너뛰었다");
  } finally { Date.now = realNow; s.done(); }
});

test("R12 워크스페이스마다 기억이 따로다 — 워크스페이스가 없을 때(단일)와 있을 때, 서로 다른 워크스페이스", async () => {
  const s = setup();
  try {
    let slug: string | null = null;
    installTenantSlugResolver(() => slug);
    await ensureAgentsMd(7, s.st);                       // 단일(워크스페이스 없음)
    const a = s.ops.length;
    slug = "ws-a";
    await ensureAgentsMd(7, s.st);
    assert.ok(s.ops.slice(a).some((o) => o.op === "read"), "단일 테넌트의 기억으로 ws-a 를 건너뛰었다");
    const b = s.ops.length;
    slug = "ws-b";
    await ensureAgentsMd(7, s.st);
    assert.ok(s.ops.slice(b).some((o) => o.op === "read"), "ws-a 의 기억으로 ws-b 를 건너뛰었다");
    const c = s.ops.length;
    slug = "ws-a";
    await ensureAgentsMd(7, s.st);
    assert.deepEqual(s.ops.slice(c), [], "같은 워크스페이스로 돌아오면 다시 건너뛴다");
  } finally { s.done(); }
});

test("R13 프로젝트가 없으면 저장소를 건드리지 않는다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(999, s.st);
    assert.deepEqual(s.ops, []);
    assert.equal(s.bindings(), 0);
  } finally { s.done(); }
});

test("R14 forgetAgentsMd 에 잘못된 id 를 주면 아무것도 지우지 않고 던지지도 않는다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(7, s.st);
    const a = s.ops.length;
    for (const bad of [0, -1, Number.NaN, 1.5]) forgetAgentsMd(bad);
    forgetAgentsMd(8);                                    // 다른 프로젝트
    await ensureAgentsMd(7, s.st);
    assert.deepEqual(s.ops.slice(a), [], "엉뚱한 id 가 이 프로젝트의 기억을 지웠다");
  } finally { s.done(); }
});

test("R15 ★ 재생성이 도는 사이에 파일이 바뀌면(forgetAgentsMd) «맞춰 뒀다» 고 적지 않는다 — 다음 호출이 낡은 자동 영역을 고친다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(7, s.st);
    const good = s.files.get(s.agents) ?? "";
    //  재생성을 «파일을 읽은 뒤 · 끝나기 전» 에 세운다 — 마지막 걸음(폴더 바인딩 기록)이 문을 기다린다.
    let reached = (): void => { /* 아래에서 채운다 */ }, open = (): void => { /* 아래에서 채운다 */ };
    const atGate = new Promise<void>((r) => { reached = r; });
    const gate = new Promise<void>((r) => { open = r; });
    setAgentsMdDeps({
      getProject: async () => JSON.parse(JSON.stringify(s.project)) as never,
      upsertBinding: (async () => { reached(); await gate; }) as never,
    });
    forgetAgentsMd(7);                                              // 올리기 요청이 들어왔다
    const running = ensureAgentsMd(7, s.st);                        // 본문을 받는 동안 다른 요청이 옛 파일을 읽었다
    await atGate;
    s.files.set(s.agents, good.replace("# 시험", "# 낡은 머리"));    // 올리기가 파일을 바꾸고
    forgetAgentsMd(7);                                              // 끝났다
    open();
    await running;
    await ensureAgentsMd(7, s.st);
    assert.equal(s.files.get(s.agents), good, "바뀌기 전에 읽은 결과를 «맞춰 뒀다» 고 적어 낡은 자동 영역이 남았다");
  } finally { s.done(); }
});

test("R17 ★ 재생성이 도는 사이에 저장한 사람 규칙은 사라지지 않는다 — 같은 자리의 쓰기는 한 줄로 선다", async () => {
  const s = setup();
  try {
    await ensureAgentsMd(7, s.st, "옛 규칙");
    //  재생성을 «옛 규칙을 읽은 뒤 · 쓰기 전» 에 세운다.
    const orig = s.st.writeText;
    let reached = (): void => { /* 아래에서 채운다 */ }, open = (): void => { /* 아래에서 채운다 */ };
    const atGate = new Promise<void>((r) => { reached = r; });
    const gate = new Promise<void>((r) => { open = r; });
    let first = true;
    (s.st as unknown as { writeText: ProjectStorage["writeText"] }).writeText = async (abs, data) => {
      if (first) { first = false; reached(); await gate; }
      return orig(abs, data);
    };
    s.project.tasks.push({ id: 71, name: "새 태스크", status: "active" });   // digest 가 바뀌어 재생성이 쓴다
    const running = ensureAgentsMd(7, s.st);
    await atGate;
    const saving = ensureAgentsMd(7, s.st, "방금 저장한 규칙");
    await new Promise((r) => setTimeout(r, 20));                              // 줄을 안 섰다면 이 사이에 먼저 쓴다
    open();
    await Promise.all([running, saving]);
    const out = s.files.get(s.agents) ?? "";
    assert.match(out, /## 규칙\n방금 저장한 규칙\n$/, "옛 규칙을 읽은 재생성이 방금 저장한 규칙을 덮었다");
    assert.match(out, /새 태스크/);
  } finally { s.done(); }
});

test("R18 줄에서 기다린 호출은 프로젝트를 다시 읽는다 — 기다리는 사이의 변화가 마지막에 남는다", async () => {
  const s = setup({ delayMs: 15 });
  try {
    const a = ensureAgentsMd(7, s.st);
    const b = ensureAgentsMd(7, s.st);
    await new Promise((r) => setTimeout(r, 5));
    s.project.tasks.push({ id: 72, name: "기다리는 사이 생긴 태스크", status: "active" });
    await Promise.all([a, b]);
    assert.match(s.files.get(s.agents) ?? "", /기다리는 사이 생긴 태스크/);
  } finally { s.done(); }
});

test("R16 라우트 배선 — 그 프로젝트를 바꾸는 요청은 들어올 때와 끝났을 때 기억을 지우고, 읽기는 지우지 않는다", async () => {
  const s = setup();
  const app = express();
  //  인증 자리에서 끝낸다(401 — 권한 판정은 이 시험의 대상이 아니다). 그 자리에서 한 번 불러, 요청이 도는 동안 다른 요청이 기억을 새로 만든 것을 흉내 낸다.
  let during = 0;
  const verifier = { verifyAccessToken: async () => {
    const before = s.ops.length;
    await ensureAgentsMd(7, s.st);
    during = s.ops.length - before;
    throw new InvalidTokenError("test");   // 응답 머리에 실린다 — 한글이면 머리 값이 못 된다
  } };
  const never = async (): Promise<never> => { throw new Error("인증을 지나면 안 된다"); };
  registerProjectV6Routes(app, verifier as never, { getProject: never, isProjectMember: never, listProjectActivities: never, ensureFolder: never } as never);
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((r) => server.once("listening", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/ui/v6/projects/7/file?path=AGENTS.md`;
    const headers = { authorization: "Bearer x" };
    await ensureAgentsMd(7, s.st);
    during = -1;
    assert.equal((await fetch(url, { headers })).status, 401);
    assert.notEqual(during, -1, "배선: 요청이 인증 자리까지 닿아야 한다");
    assert.equal(during, 0, "읽기 요청이 기억을 지웠다");
    assert.equal((await fetch(url, { method: "PUT", body: "x", headers })).status, 401);
    assert.ok(during > 0, "바꾸는 요청이 들어올 때 기억을 지우지 않았다");
    const after = s.ops.length;
    await ensureAgentsMd(7, s.st);
    assert.ok(s.ops.length > after, "바꾸는 요청이 끝난 뒤에도 그사이 생긴 기억이 남았다");
  } finally { server.closeAllConnections(); server.close(); s.done(); }
});
