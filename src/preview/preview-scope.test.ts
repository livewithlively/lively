// 미리보기를 쓸 수 있는 워크스페이스(#4038) — 매니지드에서는 운영하는 워크스페이스만. 데이터베이스의 답만 가짜이고 명령은 실제로 돌려 본다.
//  실행: npm run build && node --test dist/preview/preview-scope.test.js  (데이터베이스 불요)
process.env.ITEMS_DATABASE_URL ??= "postgres://unused:unused@127.0.0.1:1/unused";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, beforeEach } from "node:test";
import express from "express";
import { TENANT_AUTH_HEADER, TENANT_HEADER, TENANT_ID_HEADER, withTenant, type TenantContext } from "../org/tenant-context.js";
import { tenantContextMiddleware } from "../org/tenant-middleware.js";

const root = mkdtempSync(path.join(tmpdir(), "preview-scope-"));
process.env.TERMINAL_ROOT_SHARED = root;
const { itemsPool } = await import("../db/client.js");
const envs = await import("./preview-envs.js"), prepare = await import("./preview-prepare.js"), proc = await import("./preview-proc.js");
const { registerPreviewRoutes } = await import("./routes.js");

const dir = path.join(root, "project", "42", "r"), row = { id: "p", project_id: 42, repo: "r", kind: "work", backing_mode: "shared-proxy", enabled: true, status: "running", worktree_path: dir };
mkdirSync(path.join(dir, "public"), { recursive: true }); writeFileSync(path.join(dir, "public", "index.html"), "<p>화면</p>");
let written: string[] = [];
(itemsPool as unknown as { query: unknown }).query = async (sql: unknown) => { const s = String(sql); if (/^\s*(INSERT|UPDATE)/.test(s)) written.push(s); return { rows: [row], rowCount: 1 }; };

const HOME: TenantContext = { id: "00000000-0000-4000-8000-00000000000a", slug: "home" }, OTHER: TenantContext = { id: "00000000-0000-4000-8000-00000000000b", slug: "other" };
beforeEach(() => { written = []; delete process.env.LIVELY_TENANT_HEADER_SECRET; process.env.LIVELY_PLATFORM_KEY_WORKSPACE = "home"; });
after(() => rmSync(root, { recursive: true, force: true }));

const app = express(); let caller: TenantContext | null = null;
app.use(tenantContextMiddleware());   // 매니지드의 요청은 실제처럼 관리 평면의 머리로 워크스페이스가 정해진다
app.use((_req, _res, next) => (caller && !process.env.LIVELY_TENANT_HEADER_SECRET ? withTenant(caller, next) : next()));
registerPreviewRoutes(app, (async () => { throw new Error("쓰지 않는다"); }) as unknown as Parameters<typeof registerPreviewRoutes>[1]);
const server = app.listen(0, "127.0.0.1"); after(() => server.close());

/** 그 워크스페이스로 미리보기의 모든 길을 한 번씩 가 본다. */
async function tryAll(who: TenantContext | null): Promise<Record<string, unknown>> {
  const as = <T>(fn: () => Promise<T>): Promise<T> => (who ? withTenant(who, fn) : fn()), mark = (n: string): string => path.join(dir, n), code = (e: { status?: number }): unknown => e.status ?? e;
  for (const n of ["built", "started"]) rmSync(mark(n), { force: true });
  const saved = await as(async () => envs.upsertPreviewEnv({ id: "p", repo: "r" })).then(() => "됨", code), profile = await as(async () => envs.upsertStackProfile({ id: "s", start_cmd: "true" })).then(() => "됨", code), writes = written.length;
  const built = await as(async () => prepare.runBuild(dir, "touch built")).then((r) => r.ok, code), started = await as(async () => proc.startProc("p", dir, "touch started", "PORT", {}, null)).then(() => true, code);
  for (let i = 0; i < 80 && started === true && !existsSync(mark("started")); i++) await new Promise((r) => setTimeout(r, 25));
  caller = who; const secret = process.env.LIVELY_TENANT_HEADER_SECRET, seen = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/preview/p/ui/`, { headers: secret && who ? { [TENANT_AUTH_HEADER]: secret, [TENANT_HEADER]: who.slug, [TENANT_ID_HEADER]: who.id } : {} });
  await seen.text();
  return { 목록: (await as(() => envs.listPreviewEnvs())).length, 프로필목록: (await as(() => envs.listStackProfiles())).length, 하나: !!(await as(() => envs.getPreviewEnv("p"))), 주소: seen.status, 저장: saved, 프로필: profile, 적은것: writes, 빌드: built, 시작: started, 돈명령: ["built", "started"].filter((n) => existsSync(mark(n))) };
}
const OPEN = { 목록: 1, 프로필목록: 1, 하나: true, 주소: 200, 저장: "됨", 프로필: "됨", 적은것: 2, 빌드: true, 시작: true, 돈명령: ["built", "started"] };
const SHUT = { 목록: 0, 프로필목록: 0, 하나: false, 주소: 404, 저장: 409, 프로필: 409, 적은것: 0, 빌드: 409, 시작: 409, 돈명령: [] };
const managed = (): void => { process.env.LIVELY_TENANT_HEADER_SECRET = "for-test"; };

test("직접 설치한 곳은 전과 같다 — 워크스페이스가 하나든 여럿이든", async () => {
  assert.deepEqual(await tryAll(null), OPEN);
  written = []; assert.deepEqual(await tryAll(OTHER), OPEN);
});
test("매니지드 — 운영하는 워크스페이스는 쓴다", async () => { managed(); assert.deepEqual(await tryAll(HOME), OPEN); });
test("매니지드 — 다른 워크스페이스는 쓸 수 없고 명령도 돌지 않는다", async () => { managed(); assert.deepEqual(await tryAll(OTHER), SHUT); });
test("매니지드 — 워크스페이스를 모르면 쓸 수 없다", async () => { managed(); assert.deepEqual(await tryAll(null), { ...SHUT, 주소: 401 }); });
test("매니지드 — 운영하는 워크스페이스를 끄면 아무도 쓰지 않는다", async () => {
  managed(); process.env.LIVELY_PLATFORM_KEY_WORKSPACE = "off"; assert.deepEqual(await tryAll(HOME), SHUT); assert.deepEqual(await tryAll(null), { ...SHUT, 주소: 401 });
});

test("작업 폴더는 프로젝트와 레포, 합치기는 합치기 이름에 귀속된다", async () => {
  const save = (fields: Partial<import("./preview-envs.js").PreviewEnv>) => envs.upsertPreviewEnv({ id: "p", ...fields });
  await save({ worktree_path: dir });
  await save({ kind: "stage", worktree_path: path.join(root, "stage", "p") });
  written = [];
  for (const fields of [
    { worktree_path: root }, { worktree_path: path.join(root, "project", "43", "r") },
    { project_id: 43, worktree_path: dir }, { repo: "other", worktree_path: dir },
    { repo: ".." }, { repo: "other/path" }, { repo: "other\\path" },
    { kind: "stage", worktree_path: dir }, { kind: "stage", worktree_path: path.join(root, "stage", "other") },
  ]) await assert.rejects(save(fields), { status: 403 });
  assert.equal(written.length, 0);
});

test("폴더와 상위 경로의 연결은 저장·실행·기존 화면 조회 전에 다시 확인한다", async () => {
  const link = path.join(root, "project", "42", "link");
  symlinkSync(dir, link, "dir");
  symlinkSync(path.dirname(dir), path.join(root, "project", "43"), "dir");
  await assert.rejects(envs.upsertPreviewEnv({ id: "p", repo: "link", worktree_path: link }), { status: 403 });
  await assert.rejects(envs.upsertPreviewEnv({ id: "p", project_id: 43, worktree_path: path.join(root, "project", "43", "r") }), { status: 403 });
  const original = row.worktree_path;
  try {
    row.worktree_path = root;
    await assert.rejects(envs.ensurePreviewEnv({ ...row, status: "preparing" } as never), { status: 403 });
    assert.equal(await envs.getPreviewEnvForRoute("p"), undefined);
    await envs.preparePreviewEnv("p");
    assert.equal(written.length, 1);
    assert.match(written[0], /status/);
  } finally { row.worktree_path = original; }
});
