import { strict as assert } from "node:assert";
import test from "node:test";
import { cp, mkdtemp, mkdir, readdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { hashAppPackage } from "./package-hash.js";

async function stage(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "app-pkg-"));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, body);
  }
  return dir;
}

test("동일 내용 = 동일 해시(결정론)", async () => {
  const a = await stage({ "lively-app.json": "{}", "ui/i.html": "<p>x</p>" });
  const b = await stage({ "lively-app.json": "{}", "ui/i.html": "<p>x</p>" });
  const ha = await hashAppPackage(a);
  const hb = await hashAppPackage(b);
  assert.equal(ha.hash, hb.hash);
  assert.equal(ha.files, 2);
  await rm(a, { recursive: true }); await rm(b, { recursive: true });
});

test("내용 1바이트 차 = 다른 해시", async () => {
  const a = await stage({ "f.txt": "hello" });
  const b = await stage({ "f.txt": "hellO" });
  assert.notEqual((await hashAppPackage(a)).hash, (await hashAppPackage(b)).hash);
  await rm(a, { recursive: true }); await rm(b, { recursive: true });
});

test("파일 이름만 다르면 다른 해시(경로가 해시에 반영)", async () => {
  // 내용 이어붙이기만 하면 {a:'x',b:'y'} 와 {a:'xy',b:''} 가 충돌 — 경로+길이 경계로 방지.
  const a = await stage({ "a": "xy", "b": "" });
  const b = await stage({ "a": "x", "b": "y" });
  assert.notEqual((await hashAppPackage(a)).hash, (await hashAppPackage(b)).hash);
  await rm(a, { recursive: true }); await rm(b, { recursive: true });
});

test("전체 길이 sha256(48비트 절단 아님) — 64 hex", async () => {
  const a = await stage({ "f": "x" });
  assert.match((await hashAppPackage(a)).hash, /^[0-9a-f]{64}$/);
  await rm(a, { recursive: true });
});

test("심링크(파일) 거부 — 심링크 공격/타깃 바꿔치기 차단 (R2-3)", async () => {
  const dir = await stage({ "real.txt": "hi" });
  await symlink(path.join(dir, "real.txt"), path.join(dir, "link.txt"));
  await assert.rejects(() => hashAppPackage(dir), /심링크/);
  await rm(dir, { recursive: true });
});

test("심링크(디렉터리) 거부", async () => {
  const dir = await stage({ "sub/f.txt": "hi" });
  await symlink(path.join(dir, "sub"), path.join(dir, "linkdir"));
  await assert.rejects(() => hashAppPackage(dir), /심링크/);
  await rm(dir, { recursive: true });
});

test("중첩 디렉터리 순회", async () => {
  const dir = await stage({ "a/b/c/deep.txt": "z", "top.txt": "t" });
  assert.equal((await hashAppPackage(dir)).files, 2);
  await rm(dir, { recursive: true });
});

//  #6759 — 기본 앱의 코드는 게이트웨이와 셸이 빌드 산출물로 돌린다. 해시에 들면 코드를 고칠 때마다 모든 워크스페이스가 앱을 다시 깐다.
test("기본 앱의 코드는 해시에 들지 않고, 커스텀 앱의 코드는 든다", async () => {
  const manifest = { "lively-app.json": "{}", "skills/a/SKILL.md": "s" };
  const code = { "ui/main.ts": "1", "ui/index.html": "<p>", "server/index.ts": "2", "shared/x.ts": "3", "package.json": "{}", "README.md": "r" };
  const bare = await stage(manifest), full = await stage({ ...manifest, ...code });
  assert.equal((await hashAppPackage(full, { builtin: true })).hash, (await hashAppPackage(bare)).hash);
  assert.equal((await hashAppPackage(full)).files, 8);
  await rm(bare, { recursive: true }); await rm(full, { recursive: true });
});

test("코드 입구가 없는 기본 앱은 화면 파일과 README 까지 해시에 든다(장표 수정 · 웹 브라우저)", async () => {
  const dir = await stage({ "lively-app.json": "{}", "ui/index.html": "<p>", "README.md": "r" });
  assert.equal((await hashAppPackage(dir, { builtin: true })).files, 3);
  await rm(dir, { recursive: true });
});

test("실제 기본 앱: 설치할 것만 남긴 사본과 해시가 같다", async () => {
  const names = await readdir("apps/builtin");
  assert.ok(names.length >= 13, String(names.length));
  for (const name of names) {
    const src = path.join("apps/builtin", name), copy = await mkdtemp(path.join(tmpdir(), "app-bare-"));
    const has = async (p: string): Promise<boolean> => (await readdir(path.join(src, path.dirname(p))).catch(() => [] as string[])).includes(path.basename(p));
    const coded = (await has("ui/main.ts")) || (await has("server/index.ts"));
    await cp(src, copy, { recursive: true });
    if (coded) for (const p of ["ui", "server", "shared", "package.json", "README.md"]) await rm(path.join(copy, p), { recursive: true, force: true });
    assert.equal((await hashAppPackage(src, { builtin: true })).hash, (await hashAppPackage(copy)).hash, name);
    await rm(copy, { recursive: true });
  }
});
