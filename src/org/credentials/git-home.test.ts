// 샌드박스 홈의 git 설정(#6807) — 진짜 sh 와 git 으로 버리는 홈에서 돌려 본다.
//  실행: npm run build && node dist/org/credentials/git-home.test.js
//
//  사양(«홈의 상태 × 기대»):
//   새 홈                                  → safe.directory=* 한 줄 · 우리 도우미 한 줄
//   여러 번                                 → 줄이 늘지 않는다
//   사람이 걸어 둔 도우미 · gh 로그인 · 이름         → 그대로 있고 우리보다 앞이다
//   우리 도우미의 옛 글                         → 새 글 하나로 바뀐다
//   키트가 새것 + 종전 도우미 + 토큰 파일이 있다       → 파일은 그대로 있고 그 토큰이 먼저 쓰인다. 도우미는 같은 자리에서 읽기만 하게 바뀐다
//                                          서버에서 받은 토큰은 그 파일에 적히지 않는다 · 거절당한 토큰만 그 파일에서 빠진다
//   키트가 새것 + 종전 도우미 + 파일이 없거나 비었다     → 그 도우미 줄을 지운다(읽기만 하게 바꾼 뒤에 없어져도)
//   키트가 새것 + 파일만 있고 종전 도우미가 없다        → 도우미를 새로 걸지 않는다
//   키트가 옛것 + 종전에 적어 둔 토큰 파일과 그 도우미   → 종전처럼 그 파일로 받고 적는다. 그 세션 안에서 키트가 새로워지면 그때부터 적지 않는다
//   홈에 있는 SSH 키                         → 누가 만들었든 그대로다
//   등록이 있는 사람의 홈(토큰을 적는 길)            → 키트가 옛것이면 적고, 새것이면 적지 않고 남은 파일과 그 도우미를 거둔다. 사람이 건 저장 도우미는 둔다
//   도우미                                  → 키트에 파일이 없으면 조용히 빈손 · 받을 때와 거절당했을 때만 부른다
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GIT_FILE_HELPER, GIT_HELPER, GIT_HOME_SH, GIT_STORE_CONFIG_SH, GIT_STORE_WRITE_SH } from "./git-credential-materialize.js";

let pass = 0;
const ok = (name: string): void => { pass++; console.log(`ok  ${name}`); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "git-home-"));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));

interface Home { dir: string; sh(script: string, input?: string): string; git(...a: string[]): string[]; write(rel: string, text: string): void; read(rel: string): string | null; has(rel: string): boolean }
function home(): Home {
  const dir = fs.mkdtempSync(path.join(root, "h-"));
  //  시스템 설정과 이 컴퓨터의 전역 설정을 보지 않는다. HOME 만 있는 환경이라 진짜 홈에는 닿지 않는다.
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" };
  return {
    dir,
    sh: (script, input = "") => {
      const r = spawnSync("sh", ["-c", script], { env, input, encoding: "utf8" });
      assert.equal(r.status, 0, `sh 종료 ${r.status}: ${r.stderr}`);
      assert.equal(r.stderr, "", "표준 오류에 글이 있다");
      return r.stdout;
    },
    git: (...a) => spawnSync("git", ["config", "--global", "--get-all", ...a], { env, encoding: "utf8" }).stdout.split("\n").filter(Boolean),
    write: (rel, text) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); },
    read: (rel) => { try { return fs.readFileSync(path.join(dir, rel), "utf8"); } catch { return null; } },
    has: (rel) => fs.existsSync(path.join(dir, rel)),
  };
}
const KIT = ".lively/lib/lively-credential.mjs";
const STORE = ".lively/git-credentials";
const storeLine = (h: Home): string => `store --file=${h.dir}/${STORE}`;

{
  const h = home();
  assert.equal(h.has(".gitconfig"), false);
  h.sh(GIT_HOME_SH);
  assert.equal(h.has(".gitconfig"), true, "★ 배선 — 이 홈의 설정에 쓰지 않았다");
  assert.deepEqual([h.git("safe.directory"), h.git("credential.helper")], [["*"], [GIT_HELPER]]);
  ok("새 홈: safe.directory 와 우리 도우미가 한 줄씩 생긴다");
  h.sh(GIT_HOME_SH); h.sh(GIT_HOME_SH);
  assert.deepEqual([h.git("safe.directory"), h.git("credential.helper")], [["*"], [GIT_HELPER]]);
  ok("여러 번 돌려도 줄이 늘지 않는다");
}
{
  const h = home();
  h.write(".gitconfig", "[user]\n\tname = 사람\n[credential]\n\thelper = cache --timeout=60\n[credential \"https://github.com\"]\n\thelper = !gh auth git-credential\n");
  h.sh(GIT_HOME_SH);
  assert.deepEqual(h.git("credential.helper"), ["cache --timeout=60", GIT_HELPER]);
  assert.deepEqual([h.git("credential.https://github.com.helper"), h.git("user.name")], [["!gh auth git-credential"], ["사람"]]);
  ok("사람이 걸어 둔 도우미 · gh 로그인 · 이름은 그대로 있고 우리보다 앞이다");
}
{
  const h = home();
  h.write(STORE, "https://me:MINE@github.com\n");
  h.sh(`for l in '${GIT_HELPER.replace("git \"$1\"", "old")}' '${GIT_FILE_HELPER}'; do git config --global --add credential.helper "$l"; done`);
  assert.equal(new Set([GIT_HELPER, ...h.git("credential.helper")]).size, 3, "★ 배선 — 옛 글이 심어지지 않았다");
  h.sh(GIT_HOME_SH);
  assert.deepEqual(h.git("credential.helper"), [GIT_HELPER, GIT_FILE_HELPER]);
  ok("우리 도우미의 옛 글은 새 글로 바뀐다. 종전 파일을 읽는 도우미는 그대로 둔다");
}
{
  const h = home();
  //  서버에서 받는 토큰 흉내. 부른 사실을 적어 두어 «먼저 쓴다» 를 볼 수 있게 한다.
  h.write(KIT, `import fs from "node:fs"; process.stdin.resume(); process.stdin.on("end", () => { fs.appendFileSync(process.env.HOME + "/asked", process.argv[3] + " "); if (process.argv[3] === "get") console.log("username=x-access-token\\npassword=LEASED"); });`);
  h.write(STORE, "https://me:MINE@github.com\nhttps://me:OTHER@gitlab.com\n");
  h.write(".gitconfig", `[credential]\n\thelper = ${storeLine(h)}\n\thelper = cache --timeout=60\n`);
  h.sh(GIT_HOME_SH); h.sh(GIT_HOME_SH);
  assert.equal(h.read(STORE), "https://me:MINE@github.com\nhttps://me:OTHER@gitlab.com\n");
  assert.deepEqual(h.git("credential.helper"), [GIT_FILE_HELPER, "cache --timeout=60", GIT_HELPER]);
  ok("키트가 새것: 홈에 남아 있던 토큰은 그대로 두고, 그 도우미를 같은 자리에서 읽기만 하게 바꾼다");

  h.write(".gitconfig", h.read(".gitconfig")!.replace(/^.*cache --timeout.*\n/m, ""));   // 이 시험에 남는 프로세스(cache 데몬)를 띄우지 않는다
  const Q = "protocol=https\nhost=github.com\n";
  assert.match(h.sh("git credential fill", `${Q}\n`), /password=MINE\n/);
  assert.equal(h.has("asked"), false);
  ok("홈에 남아 있던 토큰이 먼저 쓰인다. 그동안은 서버에 묻지 않는다");
  h.sh("git credential approve", `${Q}username=x-access-token\npassword=LEASED\n\n`);
  assert.ok(!h.read(STORE)!.includes("LEASED"));
  h.sh("git credential reject", `${Q}username=me\npassword=MINE\n\n`);
  assert.equal(h.read(STORE), "https://me:OTHER@gitlab.com\n");
  assert.match(h.sh("git credential fill", `${Q}\n`), /password=LEASED\n/);
  ok("받은 토큰은 그 파일에 적히지 않는다. 남아 있던 토큰이 거절되면 그것만 빠지고 서버에 묻는다");
}
for (const [name, line, text] of [["종전 도우미 · 파일이 없다", "store", null], ["종전 도우미 · 파일이 비었다", "store", ""], ["읽기만 하게 바꾼 도우미 · 파일이 없다", "kept", null]] as const) {
  const h = home();
  h.write(KIT, "");
  if (text !== null) h.write(STORE, text);
  h.sh(`git config --global --add credential.helper '${line === "store" ? storeLine(h) : GIT_FILE_HELPER}'; git config --global --add credential.helper 'store --file=/home/me/own'`);
  assert.equal(h.git("credential.helper").length, 2, "★ 배선 — 줄이 심어지지 않았다");
  h.sh(GIT_HOME_SH);
  assert.deepEqual(h.git("credential.helper"), ["store --file=/home/me/own", GIT_HELPER]);
  ok(`키트가 새것(${name}): 그 도우미 줄을 지우고, 사람이 건 저장 도우미는 둔다`);
}
{
  const h = home();
  h.write(KIT, ""); h.write(STORE, "https://me:MINE@github.com\n");
  h.sh(GIT_HOME_SH);
  assert.deepEqual([h.git("credential.helper"), h.read(STORE)], [[GIT_HELPER], "https://me:MINE@github.com\n"]);
  ok("키트가 새것이고 파일만 있으면 도우미를 새로 걸지 않는다");
}
{
  const h = home();
  h.write(STORE, "https://me:MINE@github.com\n");
  h.write(".gitconfig", `[credential]\n\thelper = ${storeLine(h)}\n`);
  h.sh(GIT_HOME_SH); h.sh(GIT_HOME_SH);
  assert.deepEqual(h.git("credential.helper"), [GIT_FILE_HELPER, GIT_HELPER]);
  const approve = (host: string, token: string): string => h.sh("git credential approve", `protocol=https\nhost=${host}\nusername=me\npassword=${token}\n\n`);
  assert.match(h.sh("git credential fill", "protocol=https\nhost=github.com\n\n"), /password=MINE\n/);
  approve("gitlab.com", "TYPED");
  assert.equal(h.read(STORE), "https://me:TYPED@gitlab.com\nhttps://me:MINE@github.com\n");
  ok("키트가 옛것: 종전 토큰 파일로 받고, 사람이 친 로그인도 종전처럼 거기에 적는다");
  h.write(KIT, "process.stdin.resume();");
  approve("git.example.com", "LEASED");
  assert.equal(h.read(STORE), "https://me:TYPED@gitlab.com\nhttps://me:MINE@github.com\n");
  ok("그 세션 안에서 키트가 새로워지면 그때부터 받은 토큰을 파일에 적지 않는다");
}
{
  const h = home();
  h.write(KIT, ""); h.write(".ssh/id_ed25519", "사람"); h.write(".ssh/id_lively_github_com", "전에 받은 것"); h.write(".ssh/config", "Host github.com\n");
  h.sh(GIT_HOME_SH);
  assert.deepEqual([".ssh/id_ed25519", ".ssh/id_lively_github_com", ".ssh/config"].map(h.read), ["사람", "전에 받은 것", "Host github.com\n"]);
  ok("홈에 있는 SSH 키와 그 설정은 누가 만들었든 그대로다");
}
{
  const old = home();
  old.sh(GIT_STORE_WRITE_SH, "https://u:TOKEN@github.com"); old.sh(GIT_STORE_CONFIG_SH); old.sh(GIT_STORE_CONFIG_SH);
  assert.equal(fs.readFileSync(path.join(old.dir, STORE), "utf8"), "https://u:TOKEN@github.com");
  assert.equal(fs.statSync(path.join(old.dir, STORE)).mode & 0o777, 0o600);
  assert.deepEqual(old.git("credential.helper"), [GIT_FILE_HELPER]);
  const was = home();
  was.write(".gitconfig", `[credential]\n\thelper = ${storeLine(was)}\n`); was.sh(GIT_STORE_CONFIG_SH);
  assert.deepEqual(was.git("credential.helper"), [GIT_FILE_HELPER]);
  ok("키트가 옛것인 홈에는 종전처럼 토큰을 파일(600)로 적고 도우미를 한 줄 건다. 종전 줄이 있으면 그 줄을 바꾼다");

  const fresh = home();
  fresh.write(KIT, ""); fresh.write(STORE, "https://u:OLD@github.com");
  fresh.write(".gitconfig", `[credential]\n\thelper = ${storeLine(fresh)}\n\thelper = store --file=/home/me/own\n`);
  fresh.sh(GIT_HOME_SH);
  fresh.sh(GIT_STORE_WRITE_SH, "https://u:TOKEN@github.com"); fresh.sh(GIT_STORE_CONFIG_SH); fresh.sh(GIT_STORE_CONFIG_SH);
  assert.equal(fresh.has(STORE), false);
  assert.deepEqual(fresh.git("credential.helper"), ["store --file=/home/me/own", GIT_HELPER]);
  ok("키트가 새것인 홈에는 토큰을 적지 않는다. 남은 파일과 그 도우미를 거두고, 사람이 건 저장 도우미는 둔다");
}
{
  const h = home();
  const call = (op: string): string => h.sh(`${GIT_HELPER.slice(1)} ${op}`, "protocol=https\nhost=github.com\n\n");
  assert.deepEqual([call("get"), call("store"), call("erase")], ["", "", ""]);
  ok("키트에 파일이 없으면 도우미는 조용히 빈손이다");
  h.write(KIT, "process.stdin.resume(); process.stdin.on('end', () => console.log('불림 ' + process.argv.slice(2).join(' ')));");
  assert.deepEqual([call("get"), call("store"), call("erase")], ["불림 git get\n", "", "불림 git erase\n"]);
  ok("받을 때와 거절당했을 때만 부른다. 성공할 때마다 오는 store 에는 node 를 띄우지 않는다");
}

console.log(`\ngit-home: ${pass} passed`);
