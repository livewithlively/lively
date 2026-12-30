// #3678 서버측 provision 이 공유 base 위 **남의 워크트리 등록을 지우지 않는다** — 실행: npm run build && node dist/project/project-provision-worktree-regs.test.js
//   DB·네트워크 불요 — 로컬 bare 레포(file://)를 inject 로 주입해 provisionProjectRepos 를 실제 git 으로 돌린다.
//   ⚠ 구현 재진술 금지 — 관찰 가능한 결과만 단언한다: 등록(admin) 디렉터리 존재 · 그 역참조 · HEAD 브랜치 · base config.
//
// 사고(2026-09-08): 세션 컨테이너들이 base 하나를 공유하는데 각자 자기 프로젝트 폴더만 본다. `git worktree prune` 이 «안 보이는»
//  남의 워크트리 admin 을 지웠고, 같은 basename 으로 다시 뜬 admin 을 둘이 가리켜 HEAD·index 를 공유했다(커밋이 남의 브랜치에).
//  provision 도 add 앞에 prune 을 돌리던 자리 — 툴(kit/cli/repo-worktree-core.mjs)만 고치면 이 경로가 여전히 지운다.
//  «컨테이너가 서로의 경로를 못 본다» 는 프로젝트 폴더 rename 으로 흉내 낸다(부모까지 사라진다).
//
// 사양 엣지:
//   S1 다른 프로젝트의 워크트리가 안 보이는 사이 provision 해도 그 등록·HEAD 브랜치가 그대로다
//   S4 있는 워크트리가 다른 워크트리의 admin 을 잇고 있으면(사고 상태) 재사용하지 않고 거절한다 — 아무것도 고치지 않는다
//   S2 목표 경로의 스테일 등록(디렉터리 삭제·부모 있음)은 치우고 다시 만든다(#932 유지 — 브랜치 영구잠금 없음)
//   S3 base 에 gc.worktreePruneExpire=never
//   S5 만든 등록을 잠근다(#6973) — 안 보이는 곳에서 친 prune 에도 남고, 폴더가 지워지면 다시 만든다. 사람이 잠근 것은 두고 까닭을 말한다
//   S6 빈 폴더로 보이는 남의 자리는 지워진 것으로 보지 않는다
//   S7 등록이 지워진 폴더는 되살리는 방법을 말한다
//   S8 위탁과 미리보기가 만든 등록도 잠근다
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

delete process.env.ITEMS_DATABASE_URL;   // DB 미설정 = 노드 조건(inject 로만 레포를 안다)
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "prov-wt-regs-"));
process.env.TERMINAL_ROOT_SHARED = ROOT;

const { provisionProjectRepos, provisionTaskRepo, clearStaleRegistrations } = await import("./project-provision.js");
const { ensureStageWorktree } = await import("../preview/preview-stage.js");
const { LOCK } = await import(pathToFileURL(path.resolve(import.meta.dirname, "../../kit/cli/repo-worktree-core.mjs")).href) as { LOCK: string };

let pass = 0;
const ok = (n: string): void => { pass++; console.log(`ok  ${n}`); };
const git = (args: string[], cwd?: string): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
const gitfileAdmin = (wt: string): string => {
  const m = fs.readFileSync(path.join(wt, ".git"), "utf8").match(/^gitdir:\s*(.+?)\s*$/m);
  return m ? m[1] : "";
};
const adminBack = (admin: string): string => { try { return fs.readFileSync(path.join(admin, "gitdir"), "utf8").split("\n")[0].trim(); } catch { return ""; } };
const real = (p: string): string => { try { return fs.realpathSync.native(p); } catch { return p; } };
const norm = (p: string): string => (process.platform === "win32" ? real(p).replace(/\\/g, "/").toLowerCase() : real(p));

try {
  const srcWork = path.join(ROOT, "src-work");
  fs.mkdirSync(srcWork, { recursive: true });
  git(["init", "-q", "-b", "main", srcWork]);
  fs.writeFileSync(path.join(srcWork, "README.md"), "hello\n");
  git(["add", "-A"], srcWork);
  git(["commit", "-q", "-m", "init"], srcWork);
  const bare = path.join(ROOT, "origin.git");
  git(["clone", "-q", "--bare", srcWork, bare]);
  const REPO = { name: "good-repo", worktree: true, inject: { gitUrl: "file://" + bare, secret: null } };
  const base = path.join(ROOT, "repos", "good-repo");
  const provision = (pid: number) => provisionProjectRepos(pid, `project/${pid}`, [REPO], { clone: true, memberId: null });
  const wtOf = (pid: number) => path.join(ROOT, "project", String(pid), "good-repo");

  // ── S1 — A(2600) 가 안 보이는 사이 B(3646) 를 provision 해도 A 의 등록은 그대로 ──
  {
    await provision(2600);
    const wtA = wtOf(2600);
    const adminA = gitfileAdmin(wtA);
    assert.ok(adminA && fs.existsSync(adminA), "전제: A 의 admin 이 있어야 한다");
    fs.renameSync(path.join(ROOT, "project", "2600"), path.join(ROOT, "hidden-2600"));   // = 다른 컨테이너에서 안 보임
    await provision(3646);
    fs.renameSync(path.join(ROOT, "hidden-2600"), path.join(ROOT, "project", "2600"));
    assert.ok(fs.existsSync(adminA), "B 의 provision 이 A 의 등록(admin)을 지웠다 — 사고의 첫 단계");
    assert.equal(norm(adminBack(adminA)), norm(path.join(wtA, ".git")), "A 의 admin 이 A 자신을 가리켜야 한다(남의 것과 섞이지 않음)");
    assert.equal(git(["rev-parse", "--abbrev-ref", "HEAD"], wtA), "project/2600", "A 의 HEAD 브랜치가 바뀌었다(admin 공유 = 사고)");
    assert.notEqual(gitfileAdmin(wtOf(3646)), adminA, "B 가 A 와 같은 admin 을 가리킨다(사고 상태)");
    ok("S1 안 보이는 남의 워크트리 등록을 provision 이 지우지 않는다");
  }

  // ── S4 — 재사용 전 소유 검증: B 의 gitfile 이 A 의 admin 을 가리키는 사고 상태 → 거절, 아무것도 안 고침 ──
  {
    const wtA = wtOf(2600), wtB = wtOf(3646);
    const adminA = gitfileAdmin(wtA);
    const gitfileB = path.join(wtB, ".git");
    const before = fs.readFileSync(gitfileB, "utf8");
    fs.rmSync(gitfileB, { force: true });                                   // ⚠ 윈도우: git 이 만든 .git 은 hidden 이라 덮어쓰기 EPERM — 지우고 쓴다
    fs.writeFileSync(gitfileB, `gitdir: ${adminA}\n`);
    await assert.rejects(() => provision(3646), /git 정보가 다른 작업 폴더/, "남의 admin 을 잇고 있는 워크트리를 조용히 재사용했다(사고 상태에 세션을 앉힘)");
    assert.equal(fs.readFileSync(gitfileB, "utf8"), `gitdir: ${adminA}\n`, "거절하면서 gitfile 을 고쳤다 — 아무것도 고치지 않아야 한다");
    assert.ok(fs.existsSync(adminA) && norm(adminBack(adminA)) === norm(path.join(wtA, ".git")), "거절하면서 A 의 admin 을 건드렸다");
    fs.rmSync(gitfileB, { force: true });
    fs.writeFileSync(gitfileB, before);
    ok("S4 남의 admin 을 잇고 있는 워크트리는 재사용하지 않는다(거절·무변경)");
  }

  // ── S2 — 목표 경로의 스테일 등록(디렉터리 삭제·부모 있음)은 치우고 다시 만든다 ──
  {
    const wtB = wtOf(3646);
    const adminB = gitfileAdmin(wtB);
    fs.rmSync(wtB, { recursive: true, force: true });                     // 워크트리 디렉터리만 사라짐(등록은 남아 project/3646 을 쥔다)
    await provision(3646);
    assert.ok(fs.existsSync(path.join(wtB, "README.md")), "스테일 등록이 남아 있으면 같은 자리에 다시 못 만든다(#932)");
    assert.equal(git(["rev-parse", "--abbrev-ref", "HEAD"], wtB), "project/3646", "같은 브랜치를 다시 써야 한다(영구잠금 없음)");
    assert.ok(!fs.existsSync(adminB) || norm(adminBack(adminB)) === norm(path.join(wtB, ".git")), "옛 등록이 남의 자리로 남아 있다");
    ok("S2 목표 경로의 스테일 등록은 치우고 재생성(#932 유지)");
  }

  // ── S3 — base 에 gc.worktreePruneExpire=never ──
  {
    assert.equal(git(["config", "--get", "gc.worktreePruneExpire"], base), "never", "gc 의 자동 prune 이 켜져 있다(3개월 넘게 index 를 안 건드린 남의 워크트리를 지운다)");
    ok("S3 base 에 gc.worktreePruneExpire=never");
  }

  // ── S5 — 만든 등록은 잠겨 있다. 글은 키트의 도구와 같다(둘 다 서로의 잠금을 알아봐야 한다) ──
  const lockOf = (wt: string): string | null => { try { return fs.readFileSync(path.join(gitfileAdmin(wt), "locked"), "utf8").trim(); } catch { return null; } };
  const wt5 = wtOf(5000);
  {
    await provision(5000);
    assert.equal(lockOf(wt5), LOCK, "만든 등록이 잠겨 있지 않다");
    const project = path.join(ROOT, "project", "5000"), hidden = path.join(ROOT, "hidden-5000");
    fs.renameSync(project, hidden); git(["worktree", "prune"], base); fs.renameSync(hidden, project);
    assert.equal(git(["rev-parse", "--abbrev-ref", "HEAD"], wt5), "project/5000", "안 보이는 곳에서 친 prune 이 등록을 지웠다");
    git(["worktree", "unlock", wt5], base);
    await provision(5000);
    assert.equal(lockOf(wt5), LOCK, "잠그기 전에 만든 것을 다시 쓸 때 잠그지 않았다");
    fs.rmSync(wt5, { recursive: true, force: true });
    await provision(5000);
    assert.equal(git(["rev-parse", "--abbrev-ref", "HEAD"], wt5), "project/5000", "우리가 건 잠금 때문에 지워진 폴더를 다시 만들지 못한다(#932)");
    git(["worktree", "unlock", wt5], base); git(["worktree", "lock", "--reason", "usb disk", wt5], base);
    fs.renameSync(wt5, wt5 + ".away");
    await assert.rejects(() => provision(5000), /usb disk|locked/, "사람이 잠근 등록을 지우고 새로 만들었다");
    fs.renameSync(wt5 + ".away", wt5);
    await provision(5000);
    assert.equal(lockOf(wt5), "usb disk", "사람이 적은 까닭을 덮었다");
    ok("S5 만든 등록을 잠근다(#6973)");
  }

  // ── S6 — 컨테이너는 이미지의 바닥(/)을 함께 써서 다른 세션의 프로젝트 폴더가 빈 폴더로 보인다. 원본은 붙여 준 디스크에 있다 ──
  const dev = (p: string): number | null => { try { return fs.statSync(p).dev; } catch { return null; } };
  if (process.platform === "linux" && dev("/dev/shm") !== null && dev("/dev/shm") !== dev("/") && dev(ROOT) === dev("/")) {
    const disk = fs.mkdtempSync("/dev/shm/prov-wt-regs-"), far = path.join(disk, "good-repo"), theirs = path.join(ROOT, "far", "7", "good-repo");
    try {
      git(["clone", "-q", bare, far]);
      fs.mkdirSync(path.dirname(theirs), { recursive: true });
      git(["worktree", "add", "-q", "-b", "project/7", theirs], far); fs.rmSync(theirs, { recursive: true, force: true });
      assert.deepEqual(await clearStaleRegistrations(far, { paths: [path.join(ROOT, "elsewhere")], branch: "project/7" }), [], "빈 폴더로 보이는 남의 등록을 지웠다");
      assert.ok(git(["worktree", "list", "--porcelain"], far).includes(theirs), "빈 폴더로 보이는 남의 등록이 사라졌다");
      assert.equal((await clearStaleRegistrations(far, { paths: [theirs] })).length, 1, "지금 만들 자리의 등록까지 남기면 다시 만들지 못한다");
      ok("S6 빈 폴더로 보이는 남의 자리는 지워진 것으로 보지 않는다");
    } finally { fs.rmSync(disk, { recursive: true, force: true }); }
  } else console.log("-- S6 건너뜀: 디스크가 둘인 리눅스가 아닙니다");

  // ── S7 — 등록이 지워진 폴더에서 세션을 열면, 브랜치 점유가 아니라 되살리는 방법을 말한다 ──
  {
    git(["worktree", "unlock", wt5], base); fs.rmSync(gitfileAdmin(wt5), { recursive: true, force: true });
    const [f] = (await provisionProjectRepos(5000, "project/5000", [REPO], { clone: true, memberId: null, failOpen: true })).failed;
    assert.match(f?.reason ?? "", /등록.*지워졌습니다/, JSON.stringify(f));
    assert.ok(f.hint?.includes("--branch") && f.hint.includes(wt5) && !f.hint.includes("점유"), "되살리는 방법이 아니라 다른 안내를 했다: " + f.hint);
    ok("S7 등록이 지워진 폴더는 되살리는 방법을 말한다");
  }

  // ── S8 — 위탁과 미리보기가 만든 것도 잠근다 ──
  {
    assert.equal(lockOf(await provisionTaskRepo(path.join(ROOT, "delegated", "task-9"), 9, REPO.name, null, null, REPO.inject)), LOCK, "위탁이 만든 등록이 잠겨 있지 않다");
    await ensureStageWorktree("env-1", REPO.name, "origin/main", []);
    assert.equal(lockOf(path.join(ROOT, "stage", "env-1")), LOCK, "미리보기가 만든 등록이 잠겨 있지 않다");
    ok("S8 위탁과 미리보기가 만든 등록도 잠근다");
  }

  console.log(`\n${pass} passed`);
} finally {
  fs.rmSync(ROOT, { recursive: true, force: true });
}
