#!/usr/bin/env node
// repo-worktree-core(#900) 유닛 — 워크트리 **경로·브랜치 결정**을 실제 git 으로 검증한다(#932).
//  실행: node kit/cli/repo-worktree-core.test.mjs   (npm test 체인에 포함)
//  네트워크·~/.lively 무접촉 — tmp 에 origin/base 를 만들고 LIVELY_REPOS_DIR 로 reposDir() 를 갈아끼운다.
//
//  왜 이 파일이 있나: `project/<id>` 는 **프로젝트당 1개인 싱글턴 이름**인데 워크트리는 프로젝트당 여러 개
//   생길 수 있는 다중 인스턴스 자원이고, git 은 "브랜치 1개 = 워크트리 최대 1개"를 강제한다. 예전엔 브랜치를
//   마커까지 올라가 정하면서 경로는 cwd 에서 뽑아, 같은 project/<id> 를 노리는 워크트리가 여러 자리에 생겼다
//   → 나중에 온 쪽이 죽었다(서버 provision 이면 502). 아래는 그 불변식들이다.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, renameSync, rmSync, existsSync, mkdtempSync, utimesSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";  // ⚠ 절대경로 동적 import 는 반드시 file:// URL 로 — 윈도우는 "d:" 를 프로토콜로 읽는다(#1510)
import { join, dirname, basename } from "node:path";
import { tmpdir } from "node:os";

const HERE = join(fileURLToPath(import.meta.url), "..");

let pass = 0, fail = 0;
const ok = (n) => { pass++; console.error(`ok  ${n}`); };
const bad = (n, why) => { fail++; console.error(`FAIL ${n} — ${why}`); };
const check = (n, cond, why) => (cond ? ok(n) : bad(n, why || "조건 불만족"));

const SB = mkdtempSync(join(tmpdir(), "wt-core-test-"));
// hermetic — git 신원이 없는 머신(CI 러너·새 개발기)에서도 픽스처 커밋이 돌게 env 로 고정(#1313 R4 CI 승격에서 실측).
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "wt-core-test";
// 세션 신원도 고정한다 — 소유 판정(#3678 후속)이 env 에서 «이 세션» 을 읽으므로, 안 고정하면 개발기(하네스 env 有)와
//  CI(無)가 다른 경로를 탄다. 아래 asSession() 이 «다른 세션» 을 흉내낼 때 이 값만 갈아끼운다.
process.env.CODEX_THREAD_ID = process.env.CODEX_SESSION_ID = process.env.CLAUDE_SESSION_ID = process.env.CLAUDE_CODE_SESSION_ID = "";
process.env.LIVELY_SESSION_ID = "wt-core-test-A";
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "wt-core-test@test.local";
const sh = (cmd, args = [], { cwd = SB, allowFail = false } = {}) => {
  try { return { stdout: execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), stderr: "", code: 0 }; }
  catch (e) { if (!allowFail) throw e; return { stdout: e.stdout || "", stderr: e.stderr || "", code: e.status ?? 1 }; }
};

(async () => {
  // ── 픽스처: origin ← base(공유 원본) · 프로젝트 폴더(마커 포함) ──
  sh("git", ["init", "-q", "--initial-branch=main", "origin-repo"]);
  sh("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: join(SB, "origin-repo") });
  sh("git", ["clone", "-q", join(SB, "origin-repo"), "base"]);
  process.env.LIVELY_REPOS_DIR = SB;                     // reposDir() → SB ⇒ base = SB/base
  process.env.TMPDIR = join(SB, "ostmp");                // os.tmpdir() → SB/ostmp (핀 기본경로를 샌드박스 안으로 — 실제 tmp 오염 방지)
  mkdirSync(join(SB, "ostmp"), { recursive: true });
  const { repoWorktree, repoWorktreeRemove, repoPin, repoPinRemove, REPO_NAME_RE, authNote, gitHostOf, sessionKey, sshTargetOf, gitAuthPlace, classifySshProbe, sshProbeTargets } = await import(pathToFileURL(join(HERE, "repo-worktree-core.mjs")));

  // ── 0) REPO_NAME_RE — 레포명은 경로 컴포넌트라 점세그먼트(traversal) 거부, 이름 속 점은 허용(#932 후속) ──
  check("REPO_NAME_RE: '..' 거부(traversal)", REPO_NAME_RE.test("..") === false, "'..' 통과");
  check("REPO_NAME_RE: '.' 거부", REPO_NAME_RE.test(".") === false, "'.' 통과");
  check("REPO_NAME_RE: '...' 거부", REPO_NAME_RE.test("...") === false, "'...' 통과");
  check("REPO_NAME_RE: 슬래시 거부", REPO_NAME_RE.test("a/b") === false, "'a/b' 통과");
  check("REPO_NAME_RE: 정상 이름 허용", REPO_NAME_RE.test("context-ontology") === true, "정상명 거부");
  check("REPO_NAME_RE: 이름 속 점 허용(my.repo)", REPO_NAME_RE.test("my.repo") === true, "점 포함명 거부");

  const proj = join(SB, "workspace", "project", "999");
  mkdirSync(join(proj, ".lively"), { recursive: true });
  writeFileSync(join(proj, ".lively", "project.json"), JSON.stringify({ project_id: 999 }));
  mkdirSync(join(proj, "deep", "nested"), { recursive: true });
  // 코어 ctx — sh 는 호출자 cwd 기본, api 는 안 쓰이게 base 를 미리 깔아둠(clone 경로 미진입).
  const ctx = (cwd) => ({ cwd, sh: (c, a, o) => sh(c, a, { ...o, cwd: o?.cwd ?? cwd }), api: async () => ({ domainmapRepos: [], repos: [] }) });
  const branchAt = (p) => sh("git", ["-C", p, "rev-parse", "--abbrev-ref", "HEAD"], { allowFail: true }).stdout.trim();

  // ── 1) 프로젝트 세션: 기본 경로 = canonical 슬롯(<프로젝트 폴더>/<repo>), 브랜치 = project/<id> ──
  //  서버 provisionProjectRepos 가 워크트리를 두는 자리·이름과 **같아야** 둘이 서로 멱등이다.
  let r = await repoWorktree(ctx(proj), { repo: "base" });
  check("프로젝트 루트 · path 없음 → canonical 슬롯", r.worktree === join(proj, "base"), r.worktree);
  check("프로젝트 루트 · path 없음 → project/<id>", r.branch === "project/999", r.branch);

  // ── 2) cwd 가 프로젝트 **하위 깊은 곳**이어도 같은 슬롯으로 수렴 ──
  //  회귀 방어: 경로를 cwd 에서 뽑던 시절엔 deep/nested/base 에 또 하나가 생기며 project/999 를 두고 충돌했다.
  r = await repoWorktree(ctx(join(proj, "deep", "nested")), { repo: "base" });
  check("프로젝트 하위 cwd · path 없음 → 같은 canonical 슬롯(멱등 재사용)", r.worktree === join(proj, "base"), r.worktree);

  // ── 3) 슬롯 **밖**(path 명시)엔 project/<id> 를 걸지 않는다 ──
  //  걸면 그 프로젝트의 provision 이 502 로 죽는다 — 싱글턴 이름은 싱글턴 자리에만.
  r = await repoWorktree(ctx(proj), { repo: "base", path: join(SB, "scratch", "co-work") });
  check("슬롯 밖(path 명시) → project/<id> 를 뺏지 않음", r.branch !== "project/999", r.branch);
  check("슬롯 밖(path 명시) → wt/<repo>", r.branch === "wt/base", r.branch);

  // ── 4) 슬롯 밖끼리도 안 겹친다(점유되지 않은 첫 이름) ──
  r = await repoWorktree(ctx(proj), { repo: "base", path: join(SB, "scratch", "co-src") });
  check("슬롯 밖 두 번째 → wt/<repo>-2", r.branch === "wt/base-2", r.branch);

  // ── 5) canonical 슬롯은 계속 project/<id> 를 쥔다(= provision 이 재사용할 자리가 살아있다) ──
  check("canonical 슬롯 브랜치 보존", branchAt(join(proj, "base")) === "project/999", branchAt(join(proj, "base")));

  // ── 6) prune: 워크트리 디렉터리가 청소돼도 그 브랜치가 영구히 막히지 않는다 ──
  //  git 은 디렉터리가 사라진 등록(prunable)도 **점유로 세서** -b 도 attach 도 막는다. add 전에 털어야 풀린다.
  rmSync(join(SB, "scratch", "co-work"), { recursive: true, force: true });   // = /tmp 청소
  r = await repoWorktree(ctx(proj), { repo: "base", path: join(SB, "scratch", "again") });
  check("스테일 워크트리 청소 후 wt/<repo> 재사용(영구잠금 없음)", r.branch === "wt/base", r.branch);

  // ── 7) 점유된 브랜치를 명시하면 — 점유자 경로 + 빠져나갈 방법이 담긴 실패 ──
  //  git 의 fatal 만 흘리면 '왜/어떻게'가 없고, 3단 폴백의 마지막이 -b 라 fatal 이 'already exists' 로 끝나
  //  점유 사실 자체가 안 보인다.
  try {
    await repoWorktree(ctx(proj), { repo: "base", path: join(SB, "scratch", "boom"), branch: "project/999" });
    bad("점유 브랜치 명시 → 실패해야 함", "성공해버림");
  } catch (e) {
    // ⚠ 윈도우에서 두 가지가 어긋난다(#1510): ① git 은 경로를 `/` 로 뱉는다 ② tmpdir() 은 8.3 단축형
    //  (`C:\\Users\\RUNNER~1\\…`)인데 git 은 롱패스(`C:\\Users\\runneradmin\\…`)로 되돌려준다.
    //  그래서 구분자 정규화 + realpath 정규화를 둘 다 건다.
    const slash = (p) => String(p).replace(/\\/g, "/");
    let expect = join(proj, "base");
    try { expect = realpathSync.native(expect); } catch { /* 아직 없거나 realpath 불가 — 원형 그대로 */ }
    check("점유 브랜치 명시 → 점유자 경로를 알려준다", slash(e.message).includes(slash(expect)), e.message);
    check("점유 브랜치 명시 → 빠져나갈 방법을 알려준다", /branch 인자/.test(e.message), e.message);
  }

  // ── 8) canonical 슬롯을 **다른 표기로** 가리켜도 슬롯으로 알아본다(끝 슬래시·`..`) ──
  //  판정이 문자열 === 라 정규화가 빠지면 '슬롯 밖'으로 오판 → canonical 자리에 wt/<repo> 가 박힌다.
  r = await repoWorktree(ctx(proj), { repo: "base", path: join(proj, "base") + "/" });
  check("canonical 을 끝 슬래시로 가리켜도 같은 워크트리(멱등)", r.worktree === join(proj, "base"), r.worktree);
  r = await repoWorktree(ctx(proj), { repo: "base", path: join(proj, "deep", "..", "base") });
  check("canonical 을 `..` 경유로 가리켜도 같은 워크트리(멱등)", r.worktree === join(proj, "base"), r.worktree);

  // ── 9) 프로젝트 **밖** 세션은 종전대로 cwd/<repo> · wt/<repo> ──
  const outside = join(SB, "elsewhere");
  mkdirSync(outside, { recursive: true });
  r = await repoWorktree(ctx(outside), { repo: "base" });
  check("프로젝트 밖 → cwd/<repo>", r.worktree === join(outside, "base"), r.worktree);
  check("프로젝트 밖 → wt/<repo> 계열", /^wt\/base/.test(r.branch), r.branch);

  // ── 9b) 세션 전용 폴더의 마커(#1719, kind:"session") — 그 폴더는 프로젝트 폴더가 **아니다** ──
  //  session-project.ts 가 세션이 프로젝트에 붙을 때 sessions/<sid>/.lively/project.json 에 { kind:"session", project_id,
  //  project_dir } 를 쓴다. 슬롯은 project_dir(=프로젝트 폴더)이어야 한다 — marker.dir(세션 폴더)로 잡으면
  //  sessions/<sid>/<repo> 에 project/<id> 가 걸려 서버 provision 이 막힌다(#932 의 그 사고가 다른 자리에서 재현).
  const sess = join(SB, "box", "sessions", "box-yoon-1");
  mkdirSync(join(sess, ".lively"), { recursive: true });
  writeFileSync(join(sess, ".lively", "project.json"), JSON.stringify({ kind: "session", session_id: "box-yoon-1", project_id: 999, project_dir: proj, sync: "none" }));
  r = await repoWorktree(ctx(sess), { repo: "base" });
  check("세션 폴더 마커 + project_dir → 슬롯은 프로젝트 폴더(멱등 재사용)", r.worktree === join(proj, "base"), r.worktree);
  check("세션 폴더 마커 + project_dir → 브랜치 project/<id>", r.branch === "project/999", r.branch);
  //  project_dir 없음(그 컴퓨터에 프로젝트 폴더가 없다) → 슬롯 없음 → cwd/<repo> + wt/<repo>(project/<id> 를 세션 폴더에 걸지 않는다)
  const sess2 = join(SB, "box", "sessions", "box-yoon-2");
  mkdirSync(join(sess2, ".lively"), { recursive: true });
  writeFileSync(join(sess2, ".lively", "project.json"), JSON.stringify({ kind: "session", session_id: "box-yoon-2", project_id: 999, project_dir: null, sync: "none" }));
  r = await repoWorktree(ctx(sess2), { repo: "base" });
  check("세션 폴더 마커 · project_dir 없음 → cwd/<repo>", r.worktree === join(sess2, "base"), r.worktree);
  check("세션 폴더 마커 · project_dir 없음 → wt/<repo> 계열(project/<id> 아님)", /^wt\/base/.test(r.branch), r.branch);

  // ── 10) 핀 경로 스톰프 회귀(#932) — content-addressed 라 다른 SHA 핀이 공존, repoPin 이 남의 핀을 안 덮는다 ──
  //  tmpdir 은 macOS 에서 유저당 하나(세션당 아님)라, sha 없이 repo 만으로 자리를 잡으면 다른 세션이 다른 SHA 를
  //  핀할 때 내 핀을 force-remove 로 덮어 발밑 코드가 바뀐다 — 핀이 막으려던 바로 그 HEAD 드리프트.
  const pinCtx = ctx(proj);                              // cwd 무관 — 기본 핀 경로는 tmpdir(=SB/ostmp) 기반
  const p1 = await repoPin(pinCtx, { repo: "base" });
  check("핀 경로가 SHA 로 content-addressed", p1.pin.includes(p1.sha) && p1.pin.includes(join("lively-pin", "base")), p1.pin);
  const p1b = await repoPin(pinCtx, { repo: "base" });
  check("같은 SHA 재핀 → 같은 경로 재사용(멱등)", p1b.reused === true && p1b.pin === p1.pin, JSON.stringify(p1b));

  // '다른 세션이 main 전진 후 핀' 시뮬 — origin 에 새 커밋 → 재핀하면 새 SHA·새 경로
  sh("git", ["commit", "-q", "--allow-empty", "-m", "advance"], { cwd: join(SB, "origin-repo") });
  const p2 = await repoPin(pinCtx, { repo: "base" });
  check("main 전진 후 핀 → 다른 SHA·다른 경로", p2.sha !== p1.sha && p2.pin !== p1.pin, `${p1.sha}@${p1.pin} → ${p2.sha}@${p2.pin}`);
  // 핵심 스톰프 단언: 예전 SHA 핀의 HEAD 가 그대로 sha1 이어야 한다(수정 전이면 같은 경로가 sha2 로 덮여 있다).
  const headAtP1 = sh("git", ["-C", p1.pin, "rev-parse", "--short", "HEAD"], { allowFail: true }).stdout.trim();
  check("이전 SHA 핀이 스톰프 안 됨 (p1 HEAD 여전히 sha1)", headAtP1 === p1.sha, `p1.pin HEAD=${headAtP1}, 기대=${p1.sha}`);

  // 제거는 현재 ref(→p2 SHA)의 핀만 — 다른 SHA 핀(p1)은 안 건드린다
  const rm = await repoPinRemove(pinCtx, { repo: "base" });
  check("pin_remove → 현재 SHA 핀만 제거", rm.removed === p2.pin && !existsSync(p2.pin), JSON.stringify(rm));
  check("pin_remove 후에도 다른 SHA 핀(p1)은 남음", existsSync(p1.pin), "p1 이 사라짐");
  const rm2 = await repoPinRemove(pinCtx, { repo: "base" });   // best-effort: 이미 없는 걸 또 지워도 에러 아님
  check("pin_remove 재호출 → 에러 없이 removed:null", rm2.removed === null, JSON.stringify(rm2));

  // ── 11) 오래된 핀 TTL 스윕(#932) — repo_pin_remove 가 안 불려 누적된 핀을 다음 핀 호출이 걷는다 ──
  //  content-addressed 라 SHA 마다 ~20MB 가 쌓이므로, 호출 시점 GC 로 TTL(기본 14일) 넘긴 것만 청소한다.
  //  진행 중 분석(TTL 미만)과 지금 뜰 SHA 는 절대 안 건드린다. (p1 은 이 런 안에서 갓 만든 fresh 핀 = 보존돼야 함)
  sh("git", ["commit", "-q", "--allow-empty", "-m", "adv2"], { cwd: join(SB, "origin-repo") });
  const pOld = await repoPin(pinCtx, { repo: "base" });          // 새 SHA 핀
  const old = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);   // 20일 전으로 mtime 위조(TTL 14일 초과)
  utimesSync(pOld.pin, old, old);
  sh("git", ["commit", "-q", "--allow-empty", "-m", "adv3"], { cwd: join(SB, "origin-repo") });
  const pNew = await repoPin(pinCtx, { repo: "base" });          // 또 다른 SHA → 스윕 트리거
  check("TTL 넘긴 오래된 핀은 다음 핀 때 청소됨", !existsSync(pOld.pin), `pOld 아직 남음: ${pOld.pin}`);
  check("갓 만든 핀은 스윕 안 됨(keepSha 보호)", existsSync(pNew.pin), `pNew 없음: ${pNew.pin}`);
  check("TTL 미만 핀(p1, fresh)은 스윕 대상 아님", existsSync(p1.pin), "p1 이 과잉삭제됨");

  // ── 12) 클론 인증 실패 안내(#1077) ──
  //  사양: 클론이 **자격 부재/거부**로 막히면 실패 메시지에 정규 등록 경로(me_git_credential_set)와 대상 호스트를
  //   덧붙인다. 자격과 무관한 실패엔 아무것도 안 붙인다(모든 실패에 붙는 안내는 노이즈가 되어 안 읽힌다).
  //   셸 ssh-keygen 우회는 명시적으로 말린다 — 되긴 하지만 그 자격은 라이블리 밖이라 관리탭 가시성·오프보딩
  //   회수·재프로비저닝 복원에서 전부 빠지고, 안내가 '되는 방법'만 주면 사람은 더 쉬운 우회를 계속 고른다.
  //  판정은 stderr 문자열이라 느슨하다(호스트마다 문구가 다르다) — 오탐의 대가가 안내 한 줄이라 넓게 잡되,
  //   무관 실패까지 걸리면 안 되므로 그 경계를 아래 표로 고정한다.
  check("① 공개키 거부 + scp형 → 안내와 호스트",
    /me_git_credential_set/.test(authNote("git@git.example.com: Permission denied (publickey).", "git@git.example.com:acme-dev/example-one.git", "box"))
    && authNote("Permission denied (publickey).", "git@git.example.com:acme-dev/example-one.git", "box").includes("git.example.com"), "미탐");
  check("① 박스의 안내는 셸 ssh-keygen 우회를 말린다",
    /셸에서 ssh-keygen 으로 직접 만들지 마세요/.test(authNote("Permission denied (publickey).", "git@h.kr:o/r.git", "box")), "우회 경고 없음");
  check("② Username 못 읽음(HTTPS) → 안내와 호스트",
    /me_git_credential_set/.test(authNote("fatal: could not read Username for 'https://git.x.kr': terminal prompts disabled", "https://git.x.kr/o/r.git", "box"))
    && gitHostOf("https://git.x.kr/o/r.git") === "git.x.kr", "미탐");
  check("③ 자격·포트 포함 https 에서 호스트만 추출",
    gitHostOf("https://user@git.example.com:443/o/r.git") === "git.example.com", gitHostOf("https://user@git.example.com:443/o/r.git"));
  check("④ 자격과 무관한 실패엔 안 붙는다",
    authNote("fatal: destination path 'x' already exists and is not an empty directory.", "https://github.com/o/r.git") === "", "오탐");
  {
    const n = authNote("Permission denied (publickey).", "", "box");   // 주소 파싱 불가
    check("⑤ 호스트 미상이어도 안내는 나온다", /me_git_credential_set/.test(n) && n.includes("그 호스트"), n);
    check("⑤ 빈 호스트가 안내에 새지 않는다", !/host:\s*""/.test(n), n);
  }
  check("⑥ 실패 원문이 비었거나 부재면 안 붙고 깨지지도 않는다",
    authNote("", "https://github.com/o/r.git") === "" && authNote(undefined, undefined) === "" && gitHostOf(undefined) === "", "빈/부재 처리 실패");
  check("⑦ 토큰 만료 계열도 자격 문제로 본다(공개키 거부만 잡으면 안 됨)",
    /me_git_credential_set/.test(authNote("fatal: Authentication failed for 'https://git.x.kr/o/r.git'", "https://git.x.kr/o/r.git", "box")), "미탐");
  // ⑨ 자리마다 길이 다르다 — ssh 주소는 내 PC 에서 라이블리에 등록한 SSH 키를 쓸 수 없으므로(개인키는 박스 밖으로 나오지 않는다)
  //  me_git_credential_set {kind:"ssh"} 를 길로 주면 막다른 길이다(신규 입사 온보딩에서 그 안내대로 등록했는데 노트북 클론이 계속 막혔다).
  //  처음 붙는 호스트의 호스트키 실패는 따로 안내한다. https 주소는 다르다 — 등록한 HTTPS 토큰을 이 도구가 받아 온다
  //  (repo-worktree-git-credential.test.mjs 가 그 길을 본다).
  {
    const DENIED = "git@git.example.com: Permission denied (publickey).";
    const URL_SSH = "git@git.example.com:acme-dev/example-one.git";
    const pc = authNote(DENIED, URL_SSH, "pc");
    check("⑨ 내 PC: 이 컴퓨터의 ssh 키 등록과 확인 명령을 준다",
      /ssh-keygen -t ed25519/.test(pc) && pc.includes("ssh -T git@git.example.com") && pc.includes("박스 세션 전용"), pc);
    check("⑨ 내 PC: me_git_credential_set 을 해결 경로로 주지 않는다", !/로 등록하면/.test(pc), pc);
    const pcHttps = authNote("fatal: Authentication failed for 'https://git.x.kr/o/r.git'", "https://git.x.kr/o/r.git", "pc");
    check("⑨ 내 PC + https 주소: 토큰을 credential helper 에", /credential helper/.test(pcHttps) && !/ssh-keygen/.test(pcHttps), pcHttps);
    const unk = authNote(DENIED, URL_SSH, "unknown");
    check("⑨ 가를 수 없으면 두 길을 다 적는다", /me_git_credential_set \{/.test(unk) && /ssh-keygen -t ed25519/.test(unk), unk);
    const HOSTKEY = [
      ["Host key verification failed.\nfatal: Could not read from remote repository.", "OpenSSH 기본 문구"],
      ["No ED25519 host key is known for git.example.com and you have requested strict checking.", "strict 문구"],
    ];
    for (const [err, n] of HOSTKEY) {
      const note = authNote(err, URL_SSH, "pc");
      check(`⑨ 호스트키 미등록(${n}) → known_hosts 안내 · 자격 안내가 아니다`,
        /known_hosts/.test(note) && note.includes("ssh -T git@git.example.com") && !/ssh-keygen/.test(note), note);
    }
    const changed = authNote("WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.", URL_SSH, "pc");
    check("⑨ 바뀐 호스트키는 «처음 붙는 호스트» 로 안내하지 않는다(관리자 확인 후 ssh-keygen -R)",
      /관리자에게/.test(changed) && changed.includes("ssh-keygen -R git.example.com") && !/yes 로 받아/.test(changed), changed);
    check("⑨ 사용자 없는 scp 주소도 호스트를 안내에 쓴다", authNote(DENIED, "h.kr:o/r.git", "pc").includes("h.kr 계정"), "호스트 누락");
    check("⑨ ssh 포트가 있으면 확인 명령에 -p",
      authNote("Host key verification failed.", "ssh://git@h.kr:2222/o/r.git", "pc").includes("ssh -T -p 2222 git@h.kr"), "포트 누락");
    // ⑪ 바뀐 호스트키를 지우는 이름 — OpenSSH 는 22 가 아닌 포트를 known_hosts 에 `[host]:port` 로 적는다. `ssh-keygen -R h.kr` 로는
    //  그 줄이 안 지워져 안내대로 해도 계속 막힌다. 대괄호는 셸 글롭 문자라 따옴표로 감싼다.
    const CHANGED = "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nHost key verification failed.";
    const p2222 = authNote(CHANGED, "ssh://git@h.kr:2222/o/r.git", "pc");
    check("⑪ 22 가 아닌 포트의 바뀐 호스트키는 [host]:port 로 지운다",
      p2222.includes('ssh-keygen -R "[h.kr]:2222"') && !p2222.includes("ssh-keygen -R h.kr"), p2222);
    const p22 = authNote(CHANGED, "ssh://git@h.kr:22/o/r.git", "pc");
    check("⑪ 22 번은 known_hosts 에 이름만 적힌다 — 대괄호를 붙이지 않는다",
      p22.includes("ssh-keygen -R h.kr") && !p22.includes("[h.kr]"), p22);
    // ⑫ 안내에 넣는 호스트는 sshTargetOf 와 같은 이름 규칙을 통과한 값만 — '-' 로 시작하면 ssh 가 옵션으로 읽는다.
    //  sshTargetOf 가 걸러도 원문 호스트로 되돌아가 `ssh -T git@-oProxyCommand=x` 를 복붙 명령으로 안내했다(PR #1734 리뷰 실측).
    const EVIL = "ssh://git@-oProxyCommand=x/o/r";
    const evil = [
      ["호스트키 미등록", authNote("Host key verification failed.", EVIL, "pc")],
      ["바뀐 호스트키", authNote(CHANGED, EVIL, "pc")],
      ["키 거부 · 박스", authNote(DENIED, EVIL, "box")],
      ["키 거부 · 자리 모름", authNote(DENIED, EVIL, "unknown")],
      ["https 주소", authNote("fatal: Authentication failed for 'https://$(id)/o/r.git'", "https://$(id)/o/r.git", "box")],
    ];
    for (const [n, note] of evil) {
      check(`⑫ 이름 규칙 밖 호스트는 안내에 안 싣고 «그 호스트» 로 말한다(${n})`,
        !!note && !/ProxyCommand|\$\(id\)/.test(note) && note.includes("그 호스트"), note);
      check(`⑫ 이름 규칙 밖 호스트면 명령 예시를 주지 않는다(${n})`, !/`ssh -T|ssh-keygen -R|host:"/.test(note), note);
    }
  }
  {
    // sshTargetOf — [주소, 기대]
    const T = [
      ["git@git.example.com:acme/r.git", { user: "git", host: "git.example.com", port: null }],
      ["deploy@h.kr:o/r.git", { user: "deploy", host: "h.kr", port: null }],
      ["h.kr:o/r.git", { user: "git", host: "h.kr", port: null }],
      ["ssh://git@h.kr:2222/o/r.git", { user: "git", host: "h.kr", port: "2222" }],
      ["ssh://h.kr/o/r.git", { user: "git", host: "h.kr", port: null }],
      ["https://u@h.kr:443/o/r.git", null],
      ["file:///srv/r.git", null],
      ["C:/repos/r", null],
      ["/srv/r.git", null],
      ["git+ssh://git@h.kr/o/r.git", { user: "git", host: "h.kr", port: null }],
      ["-oProxyCommand=x@h.kr:o/r", null],
      ["$(id)@h.kr:o/r", null],
      ["git@h.kr;rm:o", null],
      ["", null],
    ];
    for (const [u, want] of T) check(`⑩ sshTargetOf ${JSON.stringify(u)}`, JSON.stringify(sshTargetOf(u)) === JSON.stringify(want), JSON.stringify(sshTargetOf(u)));
    // gitAuthPlace — 내려 준 자격 파일이 있으면 박스, 없으면 OS 로
    const at = (files, platform) => gitAuthPlace("git.example.com", { platform, home: "/h", exists: (p) => files.includes(p) });
    check("⑩ gitAuthPlace: 내려 준 ssh 키(id_lively_<호스트>)가 있으면 박스",
      at([join("/h", ".ssh", "id_lively_git_example_com")], "linux") === "box" && at([join("/h", ".ssh", "id_lively_git_example_com")], "darwin") === "box", "판정 오류");
    check("⑩ gitAuthPlace: 없으면 macOS·Windows 는 내 PC, Linux 는 모름",
      at([], "darwin") === "pc" && at([], "win32") === "pc" && at([], "linux") === "unknown", [at([], "darwin"), at([], "win32"), at([], "linux")].join(","));
    // classifySshProbe — [종료코드, 출력, 기대]
    const P = [
      [0, "Welcome to GitLab, @newbie!", "ok"],
      [1, "Hi newbie! You've successfully authenticated, but GitHub does not provide shell access.", "ok"],
      [255, "Host key verification failed.", "hostkey"],
      [255, "git@h.kr: Permission denied (publickey).", "denied"],
      [255, "@@@@\nWARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!\nOffending ED25519 key in /u/.ssh/known_hosts:3\nHost key verification failed.", "hostkey-changed"],
      [255, "ssh: connect to host h.kr port 22: Operation timed out", null],
      [255, "ssh: Could not resolve hostname h.kr", null],
    ];
    for (const [code, out, want] of P) check(`⑩ classifySshProbe ${JSON.stringify(out.slice(0, 30))}`, classifySshProbe(code, out) === want, String(classifySshProbe(code, out)));
    const targets = sshProbeTargets([{ clone_url: "git@h.kr:a/x.git" }, { clone_url: "git@h.kr:b/y.git" }, { clone_url: "https://h.kr/c.git" }, { clone_url: null }, { clone_url: "ssh://git@h.kr:2222/d.git" }]);
    check("⑩ sshProbeTargets: ssh 주소만 · user@host:port 당 한 번 · 확인 명령 동봉",
      JSON.stringify(targets.map((t) => t.cmd)) === JSON.stringify(["ssh -T git@h.kr", "ssh -T -p 2222 git@h.kr"]), JSON.stringify(targets));
    //  호스트 이름은 대소문자를 가리지 않는다 — 대소문자만 다른 주소를 따로 세면 같은 서버를 두 번 시험하고 두 줄로 보인다.
    const cased = sshProbeTargets([{ clone_url: "git@GitHub.com:a/x.git" }, { clone_url: "git@github.com:b/y.git" }]);
    check("⑩ sshProbeTargets: 호스트 대소문자만 다르면 한 번 · 소문자로",
      cased.length === 1 && cased[0].host === "github.com" && cased[0].cmd === "ssh -T git@github.com", JSON.stringify(cased));
  }
  {
    // ⑧ 배선 — 안내를 만드는 능력이 있어도 **실패 지점에서 안 불리면 없는 것과 같다**. 실제 클론 경로로 태운다.
    const calls = [];
    const authCtx = {
      cwd: SB,
      sh: (cmd, args = []) => {
        calls.push([cmd, ...args].join(" "));
        return args[0] === "clone"
          ? { stdout: "", stderr: "Cloning into '/x'...\ngit@git.example.com: Permission denied (publickey).\nfatal: Could not read from remote repository.", code: 128 }
          : { stdout: "", stderr: "", code: 0 };
      },
      api: async () => ({ domainmapRepos: [{ name: "privaterepo", clone_url: "git@git.example.com:acme-dev/example-one.git" }] }),
    };
    let msg = "";
    try { await repoWorktree(authCtx, { repo: "privaterepo" }); } catch (e) { msg = String(e?.message ?? e); }
    check("⑧ 배선: 실제 클론 인증 실패가 안내를 달고 나온다",
      /me_git_credential_set/.test(msg) && msg.includes("git.example.com"), msg || "throw 하지 않음");
    check("⑧ 배선: 클론이 실제로 시도됐다(관측 장치 생존)",
      calls.some((c) => c.startsWith("git clone")), calls.join(" | ") || "sh 호출 0건");
  }

  // ══ 13) 공유 base 위 admin 격리(#3678) ══════════════════════════════════════════════════════════════════
  //  사고(2026-09-08): 세션 컨테이너들이 base 하나를 공유하는데 각자 자기 프로젝트 폴더만 본다. 툴의 `git worktree prune` 이
  //  «안 보이는» 남의 워크트리 admin 을 지웠고, 같은 basename(<repo>)으로 다시 뜬 admin 을 둘이 가리켜 HEAD·index 를 공유했다
  //  (내 커밋이 남의 브랜치에). 여기선 «컨테이너가 서로의 경로를 못 본다» 를 **폴더 rename 으로 흉내** 낸다(부모까지 사라진다).
  //  사양(엣지 표 A~K): 남의 등록을 지우지 않는다 · admin id 는 경로에서 정해지는 고유 이름 · 남의 admin 을 잇고 있으면 중단 ·
  //  비고유 id 는 옮긴다 · 핀도 남의 등록을 안 지운다 · base 에 gc.worktreePruneExpire=never · «경로 없음+부모 있음» 만 스테일 ·
  //  부모까지 없으면 안 지운다(그 이름을 뺏지도 않는다).
  const mod = await import(pathToFileURL(join(HERE, "repo-worktree-core.mjs")));
  const { adminIdFor, provablyGone } = mod;
  //  normPath 부재(수정 전 코드로 red 를 볼 때)면 realpath 폴백 — 순수 함수 검사는 아래 check 가 부재를 그대로 빨간불로 센다.
  const normPath = mod.normPath || ((p) => { try { return realpathSync.native(p); } catch { return p; } });
  const gitfileAdmin = (wt) => { const m = readFileSync(join(wt, ".git"), "utf8").match(/^gitdir:\s*(.+?)\s*$/m); return m ? m[1] : null; };
  //  ⚠ 윈도우: git 이 만든 `.git` 파일은 hidden 속성이라 writeFileSync 로 덮어쓰면 EPERM(CI 실측) — 지우고 새로 쓴다.
  const writeGitfile = (wt, txt) => { rmSync(join(wt, ".git"), { force: true }); writeFileSync(join(wt, ".git"), txt); };
  const adminBack = (admin) => { try { return readFileSync(join(admin, "gitdir"), "utf8").split("\n")[0].trim(); } catch { return ""; } };
  const lc = (s) => (process.platform === "win32" ? String(s).replace(/\\/g, "/").toLowerCase() : String(s)); // 윈도우: 구분자·대소문자 정규화
  const same = (a, b) => lc(normPath(a)) === lc(normPath(b));
  const box = (name, pid) => { const d = join(SB, name, "project", String(pid)); mkdirSync(join(d, ".lively"), { recursive: true }); writeFileSync(join(d, ".lively", "project.json"), JSON.stringify({ project_id: pid })); return d; };
  const hide = (name) => renameSync(join(SB, name), join(SB, name + ".hidden"));   // = 다른 컨테이너에서 안 보임(부모까지)
  const show = (name) => renameSync(join(SB, name + ".hidden"), join(SB, name));
  const BASE = join(SB, "base");
  const tipOf = (br) => sh("git", ["-C", BASE, "log", "-1", "--format=%s", br], { allowFail: true }).stdout.trim();

  // ── B·K: 새 워크트리의 admin id = <repo>-p<pid>(슬롯) · 순수 경계 ──
  const contA = box("boxA", 1001);
  const rA = await repoWorktree(ctx(contA), { repo: "base" });
  const wtA = join(contA, "base");
  check("B: 새 워크트리 admin id = <repo>-p<pid>", rA.admin === "base-p1001" && basename(gitfileAdmin(wtA)) === "base-p1001", `${rA.admin} / ${gitfileAdmin(wtA)}`);
  check("K: adminIdFor — pid 0 도 p0 · 슬롯 밖은 <basename>-8hex", typeof adminIdFor === "function" && adminIdFor("/x/y/repo", 0, "/x/y/repo") === "repo-p0" && /^repo-[0-9a-f]{8}$/.test(adminIdFor("/x/y/repo", 0, "/other")), typeof adminIdFor === "function" ? `${adminIdFor("/x/y/repo", 0, "/x/y/repo")} ${adminIdFor("/x/y/repo", 0, "/other")}` : "adminIdFor 없음");
  check("K: 같은 경로(표기 달라도) ⇒ 같은 id", typeof adminIdFor === "function" && adminIdFor("/x/y/repo", null, null) === adminIdFor("/x/y/./repo", null, null), "정규화 전후 다름/부재");
  check("provablyGone: 부모 있음·경로 없음 → true / 부모도 없음 → false / 있음 → false",
    typeof provablyGone === "function" && provablyGone(join(SB, "nope")) === true && provablyGone(join(SB, "nope", "child")) === false && provablyGone(SB) === false, "경계 오판/부재");
  const adminA = gitfileAdmin(wtA);

  // ── A·E: A 가 안 보이는 사이 B 가 워크트리를 뜨고, 핀을 뜨고 지운다 → A 의 등록은 그대로 ──
  const contB = box("boxB", 1002);
  hide("boxA");
  const rB = await repoWorktree(ctx(contB), { repo: "base" });
  await repoPin(ctx(contB), { repo: "base" });
  await repoPinRemove(ctx(contB), { repo: "base" });
  show("boxA");
  check("A: B 가 뜬 뒤에도 A 의 admin 이 그대로(등록 미삭제·역참조 일치)", existsSync(adminA) && same(adminBack(adminA), join(wtA, ".git")), `admin=${adminA} back=${adminBack(adminA)}`);
  check("A: A 의 HEAD 브랜치 불변(project/1001)", branchAt(wtA) === "project/1001", branchAt(wtA));
  check("B: B 의 admin 도 고유(base-p1002) — A 와 다른 admin", rB.admin === "base-p1002" && gitfileAdmin(join(contB, "base")) !== adminA, `${rB.admin}`);
  check("E: 핀 생성·제거가 A 의 등록을 안 지웠다", existsSync(adminA), "A admin 사라짐");
  writeFileSync(join(wtA, "mine.txt"), "mine\n");
  sh("git", ["add", "mine.txt"], { cwd: wtA }); sh("git", ["commit", "-q", "-m", "A-commit"], { cwd: wtA });
  check("A: A 의 커밋이 project/1001 에 얹힌다(사고 땐 남의 브랜치였다)", tipOf("project/1001") === "A-commit" && tipOf("project/1002") !== "A-commit", `1001=${tipOf("project/1001")} 1002=${tipOf("project/1002")}`);

  // ── F: base 에 gc.worktreePruneExpire=never ──
  check("F: base 에 gc.worktreePruneExpire=never", sh("git", ["-C", BASE, "config", "--get", "gc.worktreePruneExpire"], { allowFail: true }).stdout.trim() === "never", "미설정");

  // ── I: 슬롯인데 브랜치가 갈아타져 있으면 warning(중단 아님·admin 그대로) ──
  sh("git", ["-C", wtA, "checkout", "-q", "-b", "someone-else"]);
  const rI = await repoWorktree(ctx(contA), { repo: "base" });
  check("I: 슬롯 브랜치 ≠ project/<pid> → warning + 재사용", rI.branch === "someone-else" && typeof rI.warning === "string" && rI.warning.includes("project/1001"), JSON.stringify(rI));
  check("I: 재사용은 admin 을 그대로 둔다(멱등)", rI.admin === "base-p1001" && existsSync(adminA), `${rI.admin}`);
  sh("git", ["-C", wtA, "checkout", "-q", "project/1001"]);

  // ── C: 남의 admin 을 잇고 있는 워크트리(= prune 뒤 같은 이름 재생성 상태) → 중단, 아무것도 안 고침 ──
  const contC = box("boxC", 1003);
  await repoWorktree(ctx(contC), { repo: "base" });
  const wtC = join(contC, "base");
  const adminB = gitfileAdmin(join(contB, "base"));
  const gitfileC = readFileSync(join(wtC, ".git"), "utf8");
  writeGitfile(wtC, `gitdir: ${adminB}\n`);
  let msgC = ""; try { await repoWorktree(ctx(contC), { repo: "base" }); } catch (e) { msgC = String(e.message); }
  check("C: 남의 admin 을 잇고 있으면 중단", msgC.length > 0, "throw 하지 않음");
  check("C: 메시지에 내 경로와 그 admin 의 주인 경로 둘 다", lc(msgC).includes(lc(wtC)) && lc(msgC).includes(lc(normPath(join(contB, "base")))), msgC);
  check("C: 아무것도 고치지 않았다(내 gitfile·남의 admin 그대로)", readFileSync(join(wtC, ".git"), "utf8") === `gitdir: ${adminB}\n` && existsSync(adminB) && same(adminBack(adminB), join(contB, "base", ".git")), "상태가 바뀜");
  writeGitfile(wtC, gitfileC);

  // ── C2·J: admin 이 사라졌거나 gitfile 이 파손됐으면 중단 + 파일 보존(새로 만들지 않는다) ──
  const contD = box("boxD", 1004);
  await repoWorktree(ctx(contD), { repo: "base" });
  const wtD = join(contD, "base"); const adminD = gitfileAdmin(wtD);
  writeFileSync(join(wtD, "wip.txt"), "wip\n");
  rmSync(adminD, { recursive: true, force: true });                            // = 다른 세션의 prune
  let msgD = ""; try { await repoWorktree(ctx(contD), { repo: "base" }); } catch (e) { msgD = String(e.message); }
  check("C2: admin 이 사라진 워크트리 재사용 → 중단(prune 안내)", /prune/.test(msgD), msgD || "throw 하지 않음");
  check("C2: 파일·gitfile 그대로(지우거나 새로 만들지 않음)", existsSync(join(wtD, "wip.txt")) && readFileSync(join(wtD, ".git"), "utf8").includes(basename(adminD)), "상태가 바뀜");
  writeGitfile(wtD, "garbage\n");
  let msgJ = ""; try { await repoWorktree(ctx(contD), { repo: "base" }); } catch (e) { msgJ = String(e.message); }
  check("J: gitfile 파손(gitdir 줄 없음) → 중단(파손 안내)", /파손/.test(msgJ), msgJ || "throw 하지 않음");
  check("J: 파손 자리에 새로 만들지 않는다", existsSync(join(wtD, "wip.txt")) && readFileSync(join(wtD, ".git"), "utf8") === "garbage\n", "상태가 바뀜");

  // ── C3: 그 자리에 직접 clone(.git 디렉터리) → 검증 없이 재사용, admin null ──
  const contE = box("boxE", 1005);
  sh("git", ["clone", "-q", join(SB, "origin-repo"), join(contE, "base")]);
  const rE = await repoWorktree(ctx(contE), { repo: "base" });
  check("C3: .git 디렉터리(직접 clone)는 그대로 재사용, admin null", rE.worktree === join(contE, "base") && rE.admin === null, JSON.stringify(rE));

  // ── D: 서버 provision 처럼 basename id 로 만들어진 슬롯 → 재사용 때 고유 id 로 옮긴다(HEAD·브랜치·미커밋 변경 보존) ──
  const contF = box("boxF", 1006);
  sh("git", ["-C", BASE, "worktree", "add", "-q", join(contF, "base"), "-b", "project/1006", "origin/main"]);
  const wtF = join(contF, "base");
  const oldAdminF = gitfileAdmin(wtF);
  check("D: (전제) git 이 지은 id 는 basename 계열", /^base\d*$/.test(basename(oldAdminF)), basename(oldAdminF));
  writeFileSync(join(wtF, "wip.txt"), "wip\n");
  const headF = sh("git", ["-C", wtF, "rev-parse", "HEAD"]).stdout.trim();
  const rF = await repoWorktree(ctx(contF), { repo: "base" });
  check("D: 재사용 시 admin 을 고유 id 로 옮긴다", rF.admin === "base-p1006" && basename(gitfileAdmin(wtF)) === "base-p1006" && !existsSync(oldAdminF), `${rF.admin} / ${gitfileAdmin(wtF)}`);
  check("D: 옮긴 뒤 git 정상(HEAD·브랜치·미커밋 파일 그대로)",
    sh("git", ["-C", wtF, "rev-parse", "HEAD"], { allowFail: true }).stdout.trim() === headF && branchAt(wtF) === "project/1006"
      && existsSync(join(wtF, "wip.txt")) && sh("git", ["-C", wtF, "status", "--porcelain"], { allowFail: true }).stdout.includes("wip.txt"), "옮긴 뒤 상태 어긋남");

  // ── D2: 옮길 자리가 스테일 등록(경로 없음·부모 있음)이면 치우고 옮긴다 ──
  const contG = box("boxG", 1007);
  const staleDst = join(BASE, ".git", "worktrees", "base-p1007");
  mkdirSync(staleDst, { recursive: true });
  mkdirSync(join(SB, "gone", "1007"), { recursive: true });                   // 부모는 있고 워크트리는 없음 = 정말 지워진 것
  writeFileSync(join(staleDst, "gitdir"), join(SB, "gone", "1007", "base", ".git") + "\n");
  writeFileSync(join(staleDst, "HEAD"), "ref: refs/heads/main\n"); writeFileSync(join(staleDst, "commondir"), "../..\n");
  sh("git", ["-C", BASE, "worktree", "add", "-q", join(contG, "base"), "-b", "project/1007", "origin/main"]);
  const rG = await repoWorktree(ctx(contG), { repo: "base" });
  check("D2: 스테일 자리는 치우고 옮긴다", rG.admin === "base-p1007" && same(adminBack(staleDst), join(contG, "base", ".git")), `${rG.admin} back=${adminBack(staleDst)}`);

  // ── D3: 옮길 자리를 살아 있는 워크트리가 쓰고 있으면 옮기지 않고 중단(남의 것을 덮지 않는다) ──
  //  같은 pid 를 두 루트가 쓰는 비정상(같은 base 에 project/1008 슬롯이 둘) — id 가 같아진다.
  const contH1 = box("boxH1", 1008);
  await repoWorktree(ctx(contH1), { repo: "base" });                          // base-p1008 (살아 있음)
  const contH2 = box("boxH2", 1008);
  sh("git", ["-C", BASE, "worktree", "add", "-q", join(contH2, "base"), "-b", "project/1008-dup", "origin/main"]);
  let msgD3 = ""; try { await repoWorktree(ctx(contH2), { repo: "base" }); } catch (e) { msgD3 = String(e.message); }
  check("D3: 살아 있는 자리로는 옮기지 않는다(중단)", /살아 있는/.test(msgD3), msgD3 || "throw 하지 않음");
  check("D3: 원래 주인의 admin 은 그대로", basename(gitfileAdmin(join(contH1, "base"))) === "base-p1008" && same(adminBack(join(BASE, ".git", "worktrees", "base-p1008")), join(contH1, "base", ".git")), "주인 admin 이 바뀜");

  // ── G: 목표 경로의 스테일 등록(디렉터리 삭제·부모 있음) → 치우고 재생성(같은 브랜치 이름 재사용) ──
  const gPath = join(SB, "scratch", "g1");
  const rG1 = await repoWorktree(ctx(proj), { repo: "base", path: gPath });
  rmSync(gPath, { recursive: true, force: true });
  const rG2 = await repoWorktree(ctx(proj), { repo: "base", path: gPath });
  check("G: 목표 경로 스테일 등록 → 치우고 재생성 · 브랜치 이름 재사용(-n 으로 안 밀림)", existsSync(join(gPath, ".git")) && rG2.branch === rG1.branch, `${rG1.branch} → ${rG2.branch}`);

  // ── H: 목표 브랜치를 쥔 등록의 경로가 없고 **부모도 없으면**(안 보이는 컨테이너일 수 있음) 지우지 않는다 → 실패 + 점유자 안내 ──
  const contI = box("boxI", 1009);
  await repoWorktree(ctx(contI), { repo: "base" });                           // project/1009
  const adminI = gitfileAdmin(join(contI, "base"));
  hide("boxI");
  let msgH = ""; try { await repoWorktree(ctx(proj), { repo: "base", path: join(SB, "scratch", "h"), branch: "project/1009" }); } catch (e) { msgH = String(e.message); }
  show("boxI");
  check("H: 부모까지 없는 점유 등록은 안 지운다 → 실패 + 빠져나갈 방법", msgH.length > 0 && /branch 인자/.test(msgH), msgH || "성공해버림(남의 등록을 지웠다)");
  check("H: 그 등록·admin·브랜치가 그대로", existsSync(adminI) && branchAt(join(contI, "base")) === "project/1009", "지워짐");

  // ── H2: 기본 이름(wt/<repo>)을 안 보이는 등록이 쥐고 있으면 그 이름을 뺏지 않고 다음 이름으로 ──
  const outA = join(SB, "boxJ", "one"); mkdirSync(outA, { recursive: true });
  const rJ1 = await repoWorktree(ctx(outA), { repo: "base" });
  hide("boxJ");
  const outB = join(SB, "elsewhere3"); mkdirSync(outB, { recursive: true });
  const rJ2 = await repoWorktree(ctx(outB), { repo: "base" });
  show("boxJ");
  check("H2: 안 보이는 등록의 브랜치를 뺏지 않는다(다른 이름)", rJ2.branch !== rJ1.branch && /^wt\/base/.test(rJ2.branch), `${rJ1.branch} vs ${rJ2.branch}`);
  check("H2: 그 등록은 살아 있다", branchAt(join(outA, "base")) === rJ1.branch, branchAt(join(outA, "base")));

  // ── L: locked 등록(사람이 `worktree lock` 으로 지킨 것 — 이동식 디스크 등)은 경로가 없어도 지우지 않고, 그 이름도 뺏지 않는다 ──
  //  git 도 locked 는 remove 에 -f 를 두 번 요구한다. 지우지 않으면서 이름만 «비었다» 고 세면 add -b 가 git 의 브랜치 충돌로 죽는다.
  const lockedPath = join(SB, "scratch", "locked-one");
  const rL = await repoWorktree(ctx(proj), { repo: "base", path: lockedPath });
  sh("git", ["-C", BASE, "worktree", "unlock", lockedPath]);                         // 도구가 건 잠금을 풀고 사람이 잠근다
  sh("git", ["-C", BASE, "worktree", "lock", lockedPath]);
  rmSync(lockedPath, { recursive: true, force: true });                              // 경로 없음·부모 있음 = locked 만 아니면 스테일
  let msgL = ""; try { await repoWorktree(ctx(proj), { repo: "base", path: join(SB, "scratch", "locked-two"), branch: rL.branch }); } catch (e) { msgL = String(e.message); }
  const listL = lc(sh("git", ["-C", BASE, "worktree", "list", "--porcelain"], { allowFail: true }).stdout);
  check("L: locked 등록은 스테일이어도 안 지운다 → 그 브랜치를 달라면 실패(등록 보존)", msgL.length > 0 && listL.includes(lc(normPath(lockedPath))), msgL ? "등록이 사라짐" : "성공해버림(locked 등록을 지웠다)");
  sh("git", ["-C", BASE, "worktree", "unlock", lockedPath]); sh("git", ["-C", BASE, "worktree", "lock", "--reason", "외장 디스크", lockedPath]);
  msgL = ""; try { await repoWorktree(ctx(proj), { repo: "base", path: lockedPath }); } catch (e) { msgL = String(e.message); }
  check("L: 그 자리를 지목하면 사람이 적은 까닭을 보여 준다", /사람이 잠가/.test(msgL) && msgL.includes("외장 디스크"), msgL || "만들어 버림");
  const rL3 = await repoWorktree(ctx(proj), { repo: "base", path: join(SB, "scratch", "locked-three") });
  check("L: 기본 이름 고를 때 locked 등록의 브랜치는 점유로 센다(다른 이름)", rL3.branch !== rL.branch && /^wt\/base/.test(rL3.branch), `${rL.branch} vs ${rL3.branch}`);

  // ══ 14) 등록을 잠근다(#6973) ═════════════════════════════════════════════════════════════════════════════
  //  2026-12-28 사고: 한 세션이 공유 원본에서 `git worktree prune`을 쳐 다른 프로젝트의 등록 여섯이 지워졌다.
  const adminDir = (id) => join(BASE, ".git", "worktrees", id);
  const lockAt = (admin) => { try { return readFileSync(join(admin, "locked"), "utf8"); } catch { return null; } };
  const unlockAt = (admin) => rmSync(join(admin, "locked"), { force: true });          // 잠그기 전에 만든 작업 폴더의 상태
  const g = (cwd, ...args) => sh("git", ["-C", cwd, ...args], { allowFail: true });
  const head = (at, ref = "HEAD") => g(at, "rev-parse", ref).stdout.trim();

  // ── M1: 만든 작업 폴더는 잠겨 있다. 보이지 않는 곳에서 친 prune도 지우지 못한다 ──
  const contM = box("boxM", 1010);
  const rM = await repoWorktree(ctx(contM), { repo: "base" });
  const wtM = join(contM, "base"), adminM = adminDir(rM.admin);
  check("M1: 새 작업 폴더의 등록을 잠근다", /^lively:/.test(lockAt(adminM) || ""), String(lockAt(adminM)));
  check("M1: 잠근 까닭에 지우는 방법이 있다", /git worktree unlock/.test(lockAt(adminM) || ""), String(lockAt(adminM)));
  hide("boxM"); g(BASE, "worktree", "prune"); show("boxM");
  check("M1: 보이지 않는 곳에서 git worktree prune을 쳐도 등록이 남는다", branchAt(wtM) === "project/1010", branchAt(wtM) || "등록이 지워짐");

  // ── M2: 잠그기 전에 만든 것은 다시 쓸 때 잠근다. 다른 세션의 것도 이 도구가 만든 것이면 잠근다 ──
  if (!existsSync(adminM)) { rmSync(wtM, { recursive: true, force: true }); await repoWorktree(ctx(contM), { repo: "base" }); }
  unlockAt(adminM);
  await repoWorktree(ctx(contM), { repo: "base" });
  check("M2: 다시 쓸 때 잠근다", /^lively:/.test(lockAt(adminM) || ""), String(lockAt(adminM)));
  unlockAt(adminM);
  const hand = join(SB, "scratch", "hand");
  g(BASE, "worktree", "add", "-q", hand, "-b", "hand", "origin/main");
  await repoWorktree(ctx(contB), { repo: "base" });
  check("M2: 다른 세션이 불러도 이 도구가 만든 등록을 잠근다", /^lively:/.test(lockAt(adminM) || ""), String(lockAt(adminM)));
  check("M2: 다른 프로그램이 다른 자리에 만든 작업 폴더는 잠그지 않는다", existsSync(gitfileAdmin(hand)) && lockAt(gitfileAdmin(hand)) === null, String(lockAt(gitfileAdmin(hand))));
  const byHand = join(contM, "byhand");
  g(BASE, "worktree", "add", "-q", byHand, "-b", "byhand", "origin/main");
  await repoWorktree(ctx(contB), { repo: "base" });
  check("M2: 프로젝트 폴더에 손으로 만든 작업 폴더는 잠근다", /^lively:/.test(lockAt(gitfileAdmin(byHand)) || ""), String(lockAt(gitfileAdmin(byHand))));
  g(byHand, "commit", "-q", "--allow-empty", "-m", "wip"); g(byHand, "rebase", "-q", "--exec", "false", "HEAD~1"); unlockAt(gitfileAdmin(byHand));
  await repoWorktree(ctx(contB), { repo: "base" });
  check("M2: 그 폴더가 rebase 하는 중이어도 잠근다", branchAt(byHand) === "HEAD" && /^lively:/.test(lockAt(gitfileAdmin(byHand)) || ""), `${branchAt(byHand)} ${lockAt(gitfileAdmin(byHand))}`);
  g(byHand, "rebase", "--abort");

  // ── M3: 이 도구로는 그대로 지워진다. 지우지 못했으면 잠긴 채로 둔다 ──
  const remove = (cwd, args) => { try { return { ok: repoWorktreeRemove(ctx(cwd), { repo: "base", ...args }).removed }; } catch (e) { return { err: String(e.message) }; } };
  writeFileSync(join(wtM, "draft.txt"), "draft\n");
  let gone = remove(contM, {});
  check("M3: 커밋하지 않은 파일이 있으면 지우지 않고 그 까닭을 말한다", /modified or untracked|--force/.test(gone.err || "") && !/locked/.test(gone.err || ""), JSON.stringify(gone));
  check("M3: 지우지 못한 작업 폴더는 잠긴 채로 남는다", existsSync(join(wtM, "draft.txt")) && /^lively:/.test(lockAt(adminM) || ""), String(lockAt(adminM)));
  rmSync(join(wtM, "draft.txt"));
  gone = remove(contM, {});
  check("M3: 남은 것이 없으면 지워진다", gone.ok === wtM && !existsSync(wtM) && !existsSync(adminM), JSON.stringify(gone));

  // ── M4: 사람이 잠근 것은 까닭을 바꾸지 않고, 강제로도 지우지 않는다 ──
  const wtP = join(SB, "scratch", "person");
  const rP = await repoWorktree(ctx(proj), { repo: "base", path: wtP }), adminP = adminDir(rP.admin);
  unlockAt(adminP); g(BASE, "worktree", "lock", "--reason", "usb disk", wtP);
  await repoWorktree(ctx(proj), { repo: "base", path: wtP });
  check("M4: 사람이 적은 까닭을 덮지 않는다", (lockAt(adminP) || "").trim() === "usb disk", String(lockAt(adminP)));
  gone = remove(proj, { path: wtP, force: true });
  unlockAt(gitfileAdmin(byHand)); g(BASE, "worktree", "lock", "--reason", "usb disk", byHand);
  hide("boxM"); const unseen = remove(proj, { path: byHand }); show("boxM");
  check("M4: 보이지 않는 자리여도 사람이 적은 까닭을 말하고, 잠금을 풀라고 하지 않는다", /usb disk/.test(unseen.err || "") && !/unlock/.test(unseen.err || ""), JSON.stringify(unseen));
  check("M4: 사람이 잠근 것은 강제로도 지우지 않는다", /usb disk|locked/.test(gone.err || "") && existsSync(join(wtP, ".git")) && (lockAt(adminP) || "").trim() === "usb disk", JSON.stringify(gone));

  // ── M5: 기본 이름의 가지가 남아 있어도 묵은 코드나 남의 커밋에서 시작하지 않는다 ──
  //  등록을 뺏지 않으면 다음 이름을 쓰게 된다. 그 이름의 가지가 몇 달 전에 만든 것이면 그 코드로 작업 폴더가 떴다.
  const names = () => g(BASE, "for-each-ref", "--format=%(refname:short)", "refs/heads/wt").stdout.split("\n").filter(Boolean);
  const used = new Set(g(BASE, "worktree", "list", "--porcelain").stdout.split("\n").filter((l) => l.startsWith("branch refs/heads/")).map((l) => l.slice(18)));
  let nth = 1; while (used.has(nth === 1 ? "wt/base" : `wt/base-${nth}`) || names().includes(nth === 1 ? "wt/base" : `wt/base-${nth}`)) nth++;
  const old1 = `wt/base-${nth}`, old2 = `wt/base-${nth + 1}`, first = head(BASE, "origin/main");
  g(BASE, "branch", old1, "origin/main");
  sh("git", ["commit", "-q", "--allow-empty", "-m", "newer"], { cwd: join(SB, "origin-repo") });
  const own = join(SB, "scratch", "own-commit");
  g(BASE, "worktree", "add", "-q", own, "-b", old2, "origin/main"); g(own, "commit", "-q", "--allow-empty", "-m", "someone's work");
  const theirs = head(own); g(BASE, "worktree", "remove", "--force", own);
  for (const n of names()) if (!used.has(n) && n !== old1 && n !== old2) g(BASE, "branch", "-D", n);
  const taken = []; for (let i = 1; i < nth; i++) { const n = i === 1 ? "wt/base" : `wt/base-${i}`; if (!used.has(n)) { const at = join(SB, "scratch", `take-${i}`); g(BASE, "worktree", "add", "-q", at, "-b", n, "origin/main"); taken.push(at); } }
  const fresh1 = await repoWorktree(ctx(proj), { repo: "base", path: join(SB, "scratch", "fresh1") });
  check("M5: 남은 가지에 새 커밋이 없으면 그 이름을 쓰되 최신에서 시작한다", fresh1.branch === old1 && head(fresh1.worktree) === head(BASE, "origin/main") && head(fresh1.worktree) !== first, `${fresh1.branch} ${g(fresh1.worktree, "log", "-1", "--format=%s").stdout.trim()}`);
  const fresh2 = await repoWorktree(ctx(proj), { repo: "base", path: join(SB, "scratch", "fresh2") });
  check("M5: 다른 커밋이 든 가지에는 붙지 않고 다음 이름을 쓴다", fresh2.branch !== old2 && /^wt\/base-\d+$/.test(fresh2.branch) && head(fresh2.worktree) === head(BASE, "origin/main"), `${fresh2.branch} ${g(fresh2.worktree, "log", "-1", "--format=%s").stdout.trim()}`);
  check("M5: 그 가지의 커밋은 그대로 있다", head(BASE, old2) === theirs, head(BASE, old2));
  //  내 자리의 폴더만 지워졌으면 거기서 커밋한 가지를 그대로 잇는다.
  g(fresh2.worktree, "commit", "-q", "--allow-empty", "-m", "my work"); const mineAt = head(fresh2.worktree);
  repoWorktreeRemove(ctx(proj), { repo: "base", path: fresh1.worktree });                                          // 앞 이름이 비어 있어도 쓰던 이름을 쓴다
  rmSync(fresh2.worktree, { recursive: true, force: true });
  const again = await repoWorktree(ctx(proj), { repo: "base", path: fresh2.worktree });
  check("M5: 지워진 내 자리를 다시 만들면 거기서 커밋한 것을 잇는다", again.branch === fresh2.branch && head(again.worktree) === mineAt, `${again.branch} ${head(again.worktree)}`);

  // ── R: 등록이 이미 지워진 폴더는, 거기서 쓰던 가지를 알려 주면 되살린다 ──
  //  어느 가지였는지는 등록과 함께 사라졌다. 도구가 짐작하면 남의 가지에 커밋이 얹힐 수 있으므로 알려 줄 때만 한다.
  const wtR = join(SB, "scratch", "broken"), rR = await repoWorktree(ctx(proj), { repo: "base", path: wtR }), adminR = gitfileAdmin(wtR);
  g(wtR, "switch", "-q", "-c", "fix/mine"); writeFileSync(join(wtR, "kept.txt"), "kept\n"); g(wtR, "add", "kept.txt"); g(wtR, "commit", "-q", "-m", "kept");
  writeFileSync(join(wtR, "kept.txt"), "edited\n"); writeFileSync(join(wtR, "new.txt"), "new\n");
  const brokenR = () => { rmSync(adminR, { recursive: true, force: true }); };
  const revive = async (args, at = wtR) => { try { return await repoWorktree(ctx(proj), { repo: "base", path: at, ...args }); } catch (e) { return { err: String(e.message) }; } };
  const same0 = () => readFileSync(join(wtR, "kept.txt"), "utf8") === "edited\n" && existsSync(join(wtR, "new.txt"));
  brokenR();
  let v = await revive({});
  check("R1: 가지를 주지 않으면 되살리지 않고 방법을 말한다", /branch 인자/.test(v.err || "") && !existsSync(adminR), JSON.stringify(v));
  v = await revive({ branch: "no/such" });
  check("R2: 없는 가지로는 되살리지 않는다", /no\/such/.test(v.err || "") && !existsSync(adminR), JSON.stringify(v));
  v = await revive({ branch: "project/999" });
  check("R3: 다른 작업 폴더가 쓰는 가지로는 되살리지 않는다", lc(v.err || "").includes(lc(normPath(join(proj, "base")))) && !existsSync(adminR), JSON.stringify(v));
  //  원본이 체크아웃한 가지와, 다른 폴더가 rebase 하는 중인 가지도 쓰는 중이다. 등록 목록에는 그렇게 나오지 않는다.
  v = await revive({ branch: "main" });
  check("R3: 원본이 쓰는 가지로는 되살리지 않는다", branchAt(BASE) === "main" && !!v.err && !existsSync(adminR), JSON.stringify(v)); brokenR();
  const busy = await repoWorktree(ctx(proj), { repo: "base", path: join(SB, "scratch", "busy"), branch: "fix/busy" });
  g(busy.worktree, "commit", "-q", "--allow-empty", "-m", "busy"); g(busy.worktree, "rebase", "-q", "--exec", "false", "HEAD~1");
  v = await revive({ branch: "fix/busy" });
  check("R3: 다른 폴더가 rebase 하는 가지로는 되살리지 않는다", branchAt(busy.worktree) === "HEAD" && !!v.err && !existsSync(adminR), `${branchAt(busy.worktree)} ${JSON.stringify(v)}`); brokenR();
  g(busy.worktree, "rebase", "--abort");
  check("R3: 거절해도 남기는 등록이 없다", !g(BASE, "worktree", "list").stdout.includes("lively-revive"), g(BASE, "worktree", "list").stdout);
  v = await revive({ branch: "fix/mine" });
  check("R4: 쓰던 가지를 주면 그 자리에서 되살린다", v.worktree === wtR && v.branch === "fix/mine" && branchAt(wtR) === "fix/mine" && /되살렸습니다/.test(v.note || ""), JSON.stringify(v));
  check("R4: 파일은 그대로이고 고친 것만 수정으로 보인다", same0() && g(wtR, "status", "--porcelain").stdout.trim().split("\n").sort().join("|") === "?? new.txt|M kept.txt", JSON.stringify(g(wtR, "status", "--porcelain").stdout));
  check("R4: 되살린 등록도 잠근다", /^lively:/.test(lockAt(gitfileAdmin(wtR)) || "") && basename(gitfileAdmin(wtR)) === rR.admin, String(lockAt(gitfileAdmin(wtR))));
  //  .git 은 작업 폴더 안의 파일이라 무엇이든 적혀 있을 수 있다. 이 원본의 등록 자리가 아니면 아무것도 만들지 않는다.
  const outsideAdmin = join(SB, "scratch", "not-ours", "worktrees", "x"), before = readFileSync(join(wtR, ".git"), "utf8");
  writeGitfile(wtR, `gitdir: ${outsideAdmin}\n`);
  v = await revive({ branch: "fix/mine" });
  check("R5: .git이 다른 곳을 가리키면 거기에 등록을 만들지 않는다", !!v.err && !existsSync(outsideAdmin), JSON.stringify(v));
  //  작업 폴더가 하나도 없는 원본에서는 worktrees 폴더도 없다. 거기서 .. 로 원본의 .git 을 가리켜도 만지지 않는다.
  //  윈도우는 없는 폴더를 지나는 .. 도 풀어 주어서, 되살리기 전에 «다른 워크트리의 등록»이라고 거절한다.
  const bare1 = join(SB, "scratch", "alone"), head1 = () => readFileSync(join(bare1, ".git", "HEAD"), "utf8"), prevDir = process.env.LIVELY_REPOS_DIR;
  sh("git", ["clone", "-q", join(SB, "origin-repo"), bare1]); sh("git", ["-C", bare1, "branch", "spare"]); const was1 = head1();
  const lone = join(SB, "scratch", "lone"); mkdirSync(lone); writeFileSync(join(lone, ".git"), `gitdir: ${join(bare1, ".git")}/worktrees/..\n`);
  process.env.LIVELY_REPOS_DIR = dirname(bare1);
  try { v = await repoWorktree(ctx(proj), { repo: "alone", path: lone, branch: "spare" }); } catch (e) { v = { err: String(e.message) }; }
  process.env.LIVELY_REPOS_DIR = prevDir;
  check("R5: .git이 ..로 원본을 가리켜도 원본을 건드리지 않는다", /등록 자리가 아닌|다른 워크트리의/.test(v.err || "") && existsSync(join(bare1, ".git", "HEAD")) && head1() === was1 && !existsSync(join(bare1, ".git", "gitdir")), JSON.stringify(v));
  writeGitfile(wtR, before);
  //  기본 자리가 깨져 있으면 옆자리로 비켜서면서 되살리는 방법을 알린다.
  const cwdR = join(SB, "elsewhere-broken"); mkdirSync(cwdR, { recursive: true });
  const r1 = await repoWorktree(ctx(cwdR), { repo: "base" }); rmSync(gitfileAdmin(r1.worktree), { recursive: true, force: true });
  const r2 = await repoWorktree(ctx(cwdR), { repo: "base" });
  check("R6: 깨진 기본 자리는 그대로 두고, 비켜선 까닭과 되살리는 방법을 말한다", r2.worktree === `${r1.worktree}-2` && existsSync(join(r1.worktree, ".git")) && /등록이 지워/.test(r2.note || "") && /branch/.test(r2.note || ""), r2.note);

  // ── 프로젝트 폴더 안에 뜬 핀은 잠그지 않으므로 전처럼 걷힌다 ──
  const pinAt = join(SB, "project", "4", "pin"); mkdirSync(dirname(pinAt), { recursive: true });
  const pinned = await repoPin(ctx(proj), { repo: "base", path: pinAt }); await repoPin(ctx(proj), { repo: "base" });
  check("P1: 프로젝트 폴더 안의 핀도 잠그지 않는다", existsSync(gitfileAdmin(pinAt)) && lockAt(gitfileAdmin(pinAt)) === null, String(lockAt(gitfileAdmin(pinAt))));
  const gonePin = await repoPinRemove(ctx(proj), { repo: "base", path: pinAt });
  check("P1: 그 핀은 도구로 지워진다", gonePin.removed === pinned.pin && !existsSync(pinAt), JSON.stringify(gonePin));

  // ── N: 남의 프로젝트 폴더가 빈 폴더로 보이는 자리 ──
  //  세션 컨테이너는 이미지의 바닥(/)을 함께 쓰므로, 다른 세션의 프로젝트 폴더가 빈 폴더로 보인다. 원본은 붙여 준 디스크에 있다. 리눅스의 /dev/shm으로 같은 모양을 만든다.
  const dev = (p) => { try { return statSync(p).dev; } catch { return null; } };
  if (process.platform === "linux" && dev("/dev/shm") !== null && dev("/dev/shm") !== dev("/") && dev(SB) === dev("/")) {
    const DISK = mkdtempSync("/dev/shm/wt-core-test-"), prev = process.env.LIVELY_REPOS_DIR;
    try {
      sh("git", ["clone", "-q", join(SB, "origin-repo"), join(DISK, "base")]);
      process.env.LIVELY_REPOS_DIR = DISK;
      const theirsAt = join(SB, "far", "7", "base"), regOf = () => g(join(DISK, "base"), "worktree", "list", "--porcelain").stdout.includes(theirsAt);
      const far = () => { g(join(DISK, "base"), "worktree", "add", "-q", theirsAt, "-B", "wt/base", "origin/main"); rmSync(theirsAt, { recursive: true, force: true }); };
      mkdirSync(join(SB, "far", "7"), { recursive: true }); far();
      const mine = join(DISK, "mine"); mkdirSync(mine);
      const n1 = await repoWorktree(ctx(mine), { repo: "base" });
      check("N1: 빈 폴더로 보이는 남의 작업 폴더의 등록을 지우지 않는다", regOf(), "지워짐");
      check("N1: 그 가지 이름도 뺏지 않는다", n1.branch === "wt/base-2", n1.branch);
      if (!regOf()) { g(join(DISK, "base"), "worktree", "remove", "--force", n1.worktree); far(); }
      let said = ""; try { await repoWorktree(ctx(mine), { repo: "base", path: theirsAt }); } catch (e) { said = String(e.message); }
      check("N2: 그 자리를 지목해도 등록을 지우지 않고 까닭을 말한다", regOf() && !existsSync(theirsAt) && said.includes(theirsAt) && /보이지 않/.test(said) && !/add -f|unlock/.test(said), said || "만들어 버림");
      rmSync(n1.worktree, { recursive: true, force: true });
      const n3 = await repoWorktree(ctx(mine), { repo: "base" });
      check("N3: 내 자리의 폴더가 지워졌으면 다시 만든다", n3.worktree === n1.worktree && branchAt(n3.worktree) === n1.branch, `${n3.worktree} ${n3.branch}`);
      //  이 세션이 만든 임시 폴더는 보이지 않으면 지워진 것이다. 다른 세션에게는 알 수 없는 것이다.
      const temp = join(SB, "far", "temp"), session = process.env.LIVELY_SESSION_ID, n5 = await repoWorktree(ctx(mine), { repo: "base", path: temp, branch: "fix/temp" });
      rmSync(temp, { recursive: true, force: true });
      process.env.LIVELY_SESSION_ID = "someone-else";
      const attempt = async (f) => { try { return await f(); } catch (e) { return { err: String(e.message) }; } };
      const others = [await attempt(() => repoWorktree(ctx(mine), { repo: "base", path: join(SB, "far", "temp2"), branch: "fix/temp" })), await attempt(() => repoWorktreeRemove(ctx(mine), { repo: "base", path: temp }))];
      process.env.LIVELY_SESSION_ID = session;
      check("N5: 다른 세션은 보이지 않는 남의 임시 폴더의 가지도 등록도 가져가지 못한다", others[0].err?.includes(temp) && /보이지 않습니다/.test(others[1].err || "") && existsSync(join(DISK, "base", ".git", "worktrees", n5.admin)), JSON.stringify(others));
      const back5 = await attempt(() => repoWorktree(ctx(mine), { repo: "base", path: temp, branch: "fix/temp" }));
      check("N5: 만든 세션은 지워진 임시 폴더를 같은 자리에 다시 만든다", back5.worktree === temp && branchAt(temp) === "fix/temp", JSON.stringify(back5));
      const pin = await repoPin(ctx(mine), { repo: "base" });
      await repoWorktree(ctx(mine), { repo: "base" });
      check("N4: 핀은 잠그지 않는다", existsSync(gitfileAdmin(pin.pin)) && lockAt(gitfileAdmin(pin.pin)) === null, String(lockAt(gitfileAdmin(pin.pin))));
      rmSync(pin.pin, { recursive: true, force: true });
      check("N4: 다른 컨테이너가 같은 자리에 만든 핀이 등록돼 있어도 핀이 만들어진다", existsSync(join((await repoPin(ctx(mine), { repo: "base" })).pin, ".git")), "실패");
    } finally { process.env.LIVELY_REPOS_DIR = prev; rmSync(DISK, { recursive: true, force: true }); }
  } else {
    console.error("-- N 건너뜀: 디스크가 둘인 리눅스가 아닙니다");
    if (process.platform === "linux") check("N: CI의 리눅스에서는 건너뛰지 않는다", !process.env.CI, "/dev/shm 과 임시 폴더의 디스크를 확인하세요");
  }

  // ── S) 세션간 자리 점유(#3678 후속) — 이름(브랜치)에만 있던 규율을 자리(경로)에도 ────────────────────
  //  회귀 방어: 같은 cwd 에서 뜬 두 세션이 기본 자리 <cwd>/<repo> 하나로 수렴했고, 재사용 판정에 소유자가 없어
  //  뒤에 온 세션이 앞 세션의 **워킹트리와 브랜치를 그대로** 받았다(그 자리에서 커밋하면 남의 브랜치에 얹힌다).
  const asSession = (sid) => { process.env.LIVELY_SESSION_ID = sid; };

  // S0) 신원 해석은 훅(run-custom.executionSessionId)과 같은 규약 — 순수 함수라 env 주입으로 본다.
  check("S0: LIVELY_SESSION_ID 우선", sessionKey({ LIVELY_SESSION_ID: "box-1", CLAUDE_CODE_SESSION_ID: "c" }) === "box-1", "우선순위 어긋남");
  check("S0: codex 스레드 → codex- 접두", sessionKey({ CODEX_THREAD_ID: "t1" }) === "codex-t1", "codex 해석 어긋남");
  check("S0: Claude Code 자식 env 폴백", sessionKey({ CLAUDE_CODE_SESSION_ID: "u1" }) === "claude-u1", "claude 폴백 없음");
  check("S0: 신원 없으면 null(소유 판정 안 함)", sessionKey({}) === null, "null 이 아님");
  check("S0: CLAUDE_CODE_SESSION_ID 가 셸에 남은 CLAUDE_SESSION_ID 를 이긴다", sessionKey({ CLAUDE_SESSION_ID: "stale", CLAUDE_CODE_SESSION_ID: "u2" }) === "claude-u2", "옛 값이 이김");
  check("S0: 코덱스 셸에서 띄운 claude(부모 CODEX_THREAD_ID 상속)는 자기 id", sessionKey({ CODEX_THREAD_ID: "parent", CLAUDE_CODE_SESSION_ID: "child" }) === "claude-child", "부모 코덱스 신원으로 뭉침");
  check("S0: stamp=codex 면 codex id 가 먼저", sessionKey({ LIVELY_HARNESS: "codex", CODEX_THREAD_ID: "t1", CLAUDE_CODE_SESSION_ID: "u" }) === "codex-t1", "codex 우선 안 됨");

  const shared = join(SB, "shared-cwd");
  mkdirSync(shared, { recursive: true });
  asSession("sess-A");
  const sA = await repoWorktree(ctx(shared), { repo: "base" });
  check("S1: 첫 세션은 기본 자리", sA.worktree === join(shared, "base"), sA.worktree);
  const sA2 = await repoWorktree(ctx(shared), { repo: "base" });
  check("S1: 같은 세션 재호출은 같은 자리(멱등)", sA2.worktree === sA.worktree && sA2.branch === sA.branch, `${sA2.worktree} ${sA2.branch}`);

  asSession("sess-B");
  const sB = await repoWorktree(ctx(shared), { repo: "base" });
  check("S2: 다른 세션은 남의 자리를 물지 않는다", sB.worktree !== sA.worktree, `둘 다 ${sB.worktree}`);
  check("S2: 옆자리는 -2", sB.worktree === join(shared, "base-2"), sB.worktree);
  check("S2: 브랜치도 다르다", sB.branch !== sA.branch, `${sA.branch} vs ${sB.branch}`);
  check("S2: 비켜섰다는 사실을 알려준다", /비켜섰습니다/.test(sB.note || ""), sB.note);
  check("S2: 앞 세션의 자리·브랜치는 그대로", branchAt(join(shared, "base")) === sA.branch, branchAt(join(shared, "base")));

  asSession("sess-C");
  const sC = await repoWorktree(ctx(shared), { repo: "base" });
  check("S3: 세 번째 세션은 -3", sC.worktree === join(shared, "base-3"), sC.worktree);

  // S4) canonical 슬롯은 **프로젝트 공용** — 세션이 달라도 같은 자리·같은 브랜치여야 서버 provision 과 멱등이다.
  asSession("sess-D");
  const sD = await repoWorktree(ctx(proj), { repo: "base" });
  check("S4: 프로젝트 슬롯은 세션이 달라도 그대로 재사용", sD.worktree === join(proj, "base") && sD.branch === "project/999", `${sD.worktree} ${sD.branch}`);

  // S5) path 로 남의 자리를 **지목**하면 지목은 존중하되(멱등 계약) 조용히 넘기지 않는다.
  const sE = await repoWorktree(ctx(shared), { repo: "base", path: join(shared, "base") });
  check("S5: 지목한 자리는 그대로 준다", sE.worktree === join(shared, "base"), sE.worktree);
  check("S5: 남의 자리임을 경고한다", /이 세션이 만든 자리가 아닙니다/.test(sE.warning || ""), sE.warning || "(경고 없음)");

  // S6) 소유 표시는 워킹트리를 더럽히지 않는다 — admin 에 두는 이유. 여기서 실패하면 `git add -A` 가 그 파일을 커밋한다.
  const dirtyA = sh("git", ["-C", sA.worktree, "status", "--porcelain"], { allowFail: true }).stdout.trim();
  check("S6: 소유 표시가 워킹트리에 안 보인다(add -A 오염 0)", dirtyA === "", dirtyA);
  check("S6: 소유 표시는 admin 안에 있다", existsSync(join(BASE, ".git", "worktrees", sA.admin, "lively-owner.json")), `${sA.admin} 에 없음`);

  // S5-b) 지목해도 **남의 스탬프는 덮지 않는다** — 재사용은 되지만 소유는 넘어가지 않는다.
  const stampOf = (adminId) => JSON.parse(readFileSync(join(BASE, ".git", "worktrees", adminId, "lively-owner.json"), "utf8"));
  check("S5-b: 남의 자리를 지목해도 스탬프 주인은 그대로", stampOf(sA.admin).session === "sess-A", stampOf(sA.admin).session);

  // S8) 주인 표시가 없는 자리(이 변경 이전에 뜬 워크트리) — 기본 호출은 비켜서되 사유를 바르게 말하고,
  //  path 로 지목하면 입양한다(표시를 안 하면 아무도 못 쓰는 사석으로 남는다).
  rmSync(join(BASE, ".git", "worktrees", sA.admin, "lively-owner.json"), { force: true });   // = 이 변경 이전에 뜬 워크트리
  asSession("sess-E");
  const sLegacy = await repoWorktree(ctx(shared), { repo: "base" });
  check("S8: 주인 불명 자리는 비켜선다", sLegacy.worktree !== join(shared, "base"), sLegacy.worktree);
  check("S8: 사유를 '다른 세션' 이라 거짓말하지 않는다", /주인 표시가 없어|만든 자리가 아니거나/.test(sLegacy.note || ""), sLegacy.note);
  const sAdopt = await repoWorktree(ctx(shared), { repo: "base", path: join(shared, "base") });
  check("S8: 지목하면 입양한다(사석 방지)", stampOf(sAdopt.admin).session === "sess-E", JSON.stringify(stampOf(sAdopt.admin)));
  check("S8: 입양은 경고가 아니라 안내", !sAdopt.warning && /이 세션 것으로 표시/.test(sAdopt.note || ""), sAdopt.warning || sAdopt.note);

  // S8-b) **읽을 수 없는** 스탬프(손상·쓰는 중)는 «표시가 없다» 와 다르다 — 입양하면 소유 탈취가 된다.
  asSession("sess-F");
  writeFileSync(join(BASE, ".git", "worktrees", sAdopt.admin, "lively-owner.json"), "{ 부분적으로 쓰다 만");
  const sCorrupt = await repoWorktree(ctx(shared), { repo: "base", path: join(shared, "base") });
  const stampRaw = readFileSync(join(BASE, ".git", "worktrees", sAdopt.admin, "lively-owner.json"), "utf8");
  check("S8-b: 손상된 스탬프는 입양하지 않는다(덮어쓰기 0)", stampRaw === "{ 부분적으로 쓰다 만", stampRaw);
  check("S8-b: 대신 경고한다", /읽을 수 없습니다/.test(sCorrupt.warning || ""), sCorrupt.warning || "(경고 없음)");

  // S8-c) `.git` 이 디렉터리인 자리(사람이 손으로 clone 한 폴더)는 소유를 말할 수 없다 — 조용히 재사용하지 않는다.
  const handClone = join(SB, "hand-clone");
  sh("git", ["clone", "-q", join(SB, "origin-repo"), handClone]);
  const sHand = await repoWorktree(ctx(shared), { repo: "base", path: handClone });
  check("S8-c: 이 툴이 만들지 않은 자리는 경고한다", /소유를 확인할 수 없습니다/.test(sHand.warning || ""), sHand.warning || "(경고 없음)");

  // S9) 자리가 다 차면 막다른 길에 두지 않는다 — 누가 쥐고 있는지 + 출구를 메시지에 담는다.
  const full = join(SB, "full-cwd"); mkdirSync(full, { recursive: true });
  for (let i = 1; i <= 9; i++) { asSession(`sess-full-${i}`); await repoWorktree(ctx(full), { repo: "base" }); }
  asSession("sess-full-10");
  let msgFull = ""; try { await repoWorktree(ctx(full), { repo: "base" }); } catch (e) { msgFull = String(e.message); }
  check("S9: 자리 상한에 걸리면 실패한다", msgFull.length > 0, "성공해버림(10번째 자리를 팠다)");
  check("S9: 누가 쥐고 있는지 알려준다", /sess-full-1\b/.test(msgFull), msgFull);
  check("S9: 출구를 알려준다(정리 툴·path)", /lively_local_repo_worktree_remove/.test(msgFull) && /path/.test(msgFull), msgFull);

  // S7) 신원이 없는 호출(맨 터미널 CLI — 세션 id 도 프로젝트도 없다)은 종전대로 재사용한다.
  //  여기서 비켜서면 같은 명령을 두 번 친 사람이 매번 새 자리를 파게 된다(멱등 상실).
  const anon = join(SB, "anon-cwd"); mkdirSync(anon, { recursive: true });
  delete process.env.LIVELY_SESSION_ID;
  const n1 = await repoWorktree(ctx(anon), { repo: "base" });
  const n2 = await repoWorktree(ctx(anon), { repo: "base" });
  check("S7: 신원 없는 호출은 같은 자리를 재사용(멱등 유지)", n1.worktree === n2.worktree && n2.worktree === join(anon, "base"), `${n1.worktree} vs ${n2.worktree}`);
  // S7-b) 신원 없이 만든 자리엔 **주인 없는 표시를 남기지 않는다** — 남기면 «다른 세션 것» 으로 읽혀 입양도 안 되는 사석이 된다.
  check("S7-b: 신원 없이 만든 자리엔 소유 표시가 없다", !existsSync(join(BASE, ".git", "worktrees", n1.admin, "lively-owner.json")), "주인 없는 스탬프가 생김");
  asSession("sess-G");
  const gAside = await repoWorktree(ctx(anon), { repo: "base" });
  check("S7-b: 세션이 보면 '다른 세션' 이 아니라 '주인 표시 없음' 으로 비켜선다", gAside.worktree !== n1.worktree && /주인 표시가 없어|만든 자리가 아니거나/.test(gAside.note || ""), gAside.note);
  const gAdopt = await repoWorktree(ctx(anon), { repo: "base", path: n1.worktree });
  check("S7-b: 지목하면 입양된다", !gAdopt.warning && stampOf(gAdopt.admin).session === "sess-G", gAdopt.warning || JSON.stringify(stampOf(gAdopt.admin)));
  // S7-c) 신원 없는 재사용이 **남의 스탬프를 덮지 않는다** — 덮으면 원래 세션이 제 자리에서 밀려난다.
  delete process.env.LIVELY_SESSION_ID;
  const nReuse = await repoWorktree(ctx(anon), { repo: "base" });
  check("S7-c: 신원 없는 재사용은 경고를 단다", nReuse.worktree === n1.worktree && /sess-G/.test(nReuse.warning || ""), nReuse.warning || "(경고 없음)");
  check("S7-c: 스탬프 주인은 그대로", stampOf(gAdopt.admin).session === "sess-G", JSON.stringify(stampOf(gAdopt.admin)));
  asSession("sess-G");
  const gBack = await repoWorktree(ctx(anon), { repo: "base" });
  check("S7-c: 원래 세션은 제 자리를 그대로 쓴다", gBack.worktree === n1.worktree, gBack.worktree);

  asSession("wt-core-test-A");

  rmSync(SB, { recursive: true, force: true });
  console.error(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { rmSync(SB, { recursive: true, force: true }); console.error("테스트 하네스 오류:", e); process.exit(1); });
