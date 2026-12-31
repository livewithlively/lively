#!/usr/bin/env node
// 비밀값(#6811) — 사람이 라이블리에 저장한 이름과 값을 샌드박스의 환경변수와 파일로 만든다. 원본은 서버에만 있고 쓸 때마다 새로 받는다.
//
// 부르는 곳:
//  · 세션의 껍데기(src/terminal/session-secret-launch.ts) — `… export <pid>` 가 찍은 `export 이름='값'` 줄을 eval 하고 하네스를 띄운다.
//    못 받아도 세션은 떠야 한다. 무슨 일이 있어도 종료 코드는 0 이고, 까닭만 표준 오류로 한 줄 적는다.
//  · `lively env`(이름과 종류만) · `lively env -- 명령`(새로 받아 그 명령에만) — lively.mjs 가 envCommand 를 부른다.
//
// 값은 화면 · 명령줄 · 기록에 남기지 않는다. 파일 종류는 디스크가 아니라 메모리(/dev/shm)에 이 사용자만 읽게 두고, 쓰던 프로세스가 끝났으면 다음에 지운다.
//  앱 세션에서는 쓰지 않는다. 앱의 열쇠로는 서버도 내주지 않는다.
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { constants, homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { entrypointHostEffects } from "./host-effects.mjs";
import { ask, WHY } from "./lively-credential.mjs";

//  세션이 뜨는 길 위라 짧게 기다린다.
const START_TIMEOUT = 4000;
//  세션에 넣은 이름들. 그 뒤에 지웠거나 종류가 바뀐 것을 `lively env -- 명령` 이 걷어 낼 때 본다.
const GIVEN = "LIVELY_ENV_NAMES";
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** 셸이 글자 그대로 읽게 — 작은따옴표 안에서는 아무것도 풀리지 않는다. */
export const shellQuote = (v) => `'${v.replaceAll("'", "'\\''")}'`;
/** 서버의 답 가운데 쓸 수 있는 것. 이름은 셸 줄과 파일 이름이 되므로 여기서도 본다. */
export const usable = (list) => list.filter((s) => typeof s?.name === "string" && NAME.test(s.name) && typeof s.value === "string" && s.value && !s.value.includes("\0"));

const pidNs = () => { try { return readlinkSync("/proc/self/ns/pid"); } catch { return "?"; } };
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === "ESRCH"; } };

/** 파일을 둘 자리(이 사용자만 여는 폴더). 누구나 쓰는 자리 아래라, 남이 먼저 만들어 둔 것이면 쓰지 않는다. */
function shelf(base) {
  const dir = join(base, `lively-env-${process.getuid()}`);
  try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== "EEXIST") throw e; }
  const s = lstatSync(dir);
  if (!s.isDirectory() || s.uid !== process.getuid() || s.mode & 0o077) throw new Error("남이 손댈 수 있는 자리다");
  return dir;
}
/** 쓰던 프로세스가 끝난 폴더를 지운다. 다른 컨테이너의 번호는 여기서 알 수 없으므로 두고 간다. */
function prune(root) {
  for (const name of readdirSync(root)) {
    try {
      const [pid, ns] = readFileSync(join(root, name, ".owner"), "utf8").split(" ");
      if (ns === pidNs() && gone(Number(pid))) rmSync(join(root, name), { recursive: true, force: true });
    } catch { /* 막 만들어지는 중이거나 이미 지워졌다 */ }
  }
}
/**
 * 받은 것을 환경변수로 — 파일 종류는 적어 두고 그 경로를 값으로 한다. pid = 이 값을 쓰는 프로세스(끝나면 파일을 지워도 된다).
 *  파일을 두지 못하면(자리가 없다 · 가득 찼다) 파일 종류만 빠지고 lost 로 알린다.
 */
export function placeSecrets(list, pid, base = "/dev/shm") {
  const env = {}, files = list.filter((s) => s.type === "file"), paths = {};
  for (const s of list) if (s.type !== "file") env[s.name] = s.value;
  if (!files.length) return { env, dir: null, lost: [] };
  let dir = null;
  try {
    const root = shelf(base);
    prune(root);
    dir = mkdtempSync(join(root, "s-"));
    writeFileSync(join(dir, ".owner"), `${pid} ${pidNs()}`, { mode: 0o600 });
    for (const s of files) {
      paths[s.name] = join(dir, s.name);
      //  열쇠 파일은 줄바꿈으로 끝나야 읽는 도구가 많다. 저장할 때 앞뒤 빈칸과 빈 줄은 잘린다.
      writeFileSync(paths[s.name], s.value.endsWith("\n") ? s.value : `${s.value}\n`, { mode: 0o600 });
    }
    return { env: { ...env, ...paths }, dir, lost: [] };
  } catch {
    if (dir) rmSync(dir, { recursive: true, force: true });
    return { env, dir: null, lost: files.map((s) => s.name) };
  }
}

const note = (line) => process.stderr.write(`라이블리: ${line}\n`);
const partly = (r, lost) => {
  if (r.unreadable?.length) note(`서버가 값을 풀지 못해 넣지 못했습니다. 다시 저장해 주세요: ${r.unreadable.join(", ")}`);
  if (lost.length) note(`파일을 둘 자리(/dev/shm)에 쓰지 못해 넣지 못했습니다: ${lost.join(", ")}`);
};
const lease = (fx, timeoutMs) => ask("/api/ui/me/session-secret/lease", {}, { fetch: fx.fetch, timeoutMs });

/** 껍데기가 eval 할 줄들. 넣은 이름도 함께 적는다. */
export function shellLines(env) {
  const names = Object.keys(env);
  return names.length ? [...names.map((n) => `export ${n}=${shellQuote(env[n])}`), `export ${GIVEN}=${names.join(",")}`].join("\n") + "\n" : "";
}
export async function exportLines(pid, fx = entrypointHostEffects()) {
  const r = await lease(fx, START_TIMEOUT);
  if (!Array.isArray(r.secrets)) { note(`비밀값을 넣지 못했습니다. ${WHY[r.reason] ?? WHY.unavailable}`); return ""; }
  const { env, lost } = placeSecrets(usable(r.secrets).filter((s) => s.auto !== false), pid);
  partly(r, lost);
  //  회사 AWS 역할이 등록돼 있으면 그것을 쓰는 프로필도 이때 적는다(#6813). 거기서 무엇이 틀어져도 비밀값은 넣는다.
  if (r.aws?.length) {
    try { (await import("./aws-credential-process.mjs")).addProfiles(r.aws); }
    catch (e) { note(`AWS 프로필을 적지 못했습니다. ${e.message}`); }
  }
  return shellLines(env);
}

const USAGE = "사용법: lively env · lively env -- <명령> [인자…]";
export async function envCommand({ say, die, dim, api, hostEffects, platform = process.platform, home = homedir() }, args) {
  //  샌드박스의 홈은 언제나 box_<이름> 이다(src/terminal/terminal-isolation.ts). 그 밖의 컴퓨터에서는 그 컴퓨터의 설정을 그대로 쓴다.
  if (platform !== "linux" || !basename(home).startsWith("box_")) die("이 명령은 라이블리의 샌드박스 세션에서 씁니다. 여기서는 이 컴퓨터의 설정을 그대로 씁니다.");
  if (process.env.LIVELY_APP_ID) die("이 앱의 도구만 쓰는 대화에서는 비밀값을 쓸 수 없습니다. 일반 세션에서 실행해 주세요.");
  if (!args.length) {
    const { secrets } = await api("/api/ui/me/session-secrets", { inWorkspace: true });
    if (!secrets.length) return say("저장해 둔 비밀값이 없습니다. 라이블리의 [나 ▸ 비밀값]에서 저장합니다.");
    for (const s of secrets) process.stdout.write(`${s.name}\t${s.type === "file" ? "파일" : "환경변수"}${s.auto ? "" : dim("\tAI 계정과 겹쳐 자동으로 넣지 않음")}\n`);
    return;
  }
  const [cmd, ...rest] = args.slice(1);
  if (args[0] !== "--" || !cmd) die(USAGE, 2);
  const r = await lease(hostEffects, 8000);
  //  값 없이 돌리면 엉뚱한 까닭으로 실패하므로, 못 받았으면 돌리지 않는다.
  if (!Array.isArray(r.secrets)) die(`비밀값을 받지 못해 명령을 실행하지 않았습니다. ${WHY[r.reason] ?? WHY.unavailable}`);
  const { env, dir, lost } = placeSecrets(usable(r.secrets), process.pid);
  partly(r, lost);
  const base = { ...process.env };
  for (const n of [GIVEN, ...(base[GIVEN] || "").split(",")]) delete base[n];
  const child = hostEffects.spawn(cmd, rest, { stdio: "inherit", env: { ...base, ...env, [GIVEN]: Object.keys(env).join(",") } });
  //  Ctrl+C 는 터미널이 명령에도 직접 보낸다. 여기서는 명령이 끝나기를 기다렸다가 파일을 지운다.
  process.on("SIGINT", () => {});
  for (const s of ["SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s));
  const end = await new Promise((done) => {
    child.on("error", (e) => { note(e.code === "ENOENT" ? `${cmd} 명령을 찾지 못했습니다.` : e.message); done({ code: e.code === "ENOENT" ? 127 : 126 }); });
    child.on("close", (code, signal) => done({ code: code ?? 128 + (constants.signals[signal] ?? 0) }));
  });
  if (dir) rmSync(dir, { recursive: true, force: true });
  process.exit(end.code);
}

const direct = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (direct) {
  const [what, pid] = process.argv.slice(2);
  if (what !== "export") { process.stderr.write("사용: lively-env.mjs export <pid>\n"); process.exitCode = 2; }
  else exportLines(Number(pid)).then((s) => process.stdout.write(s), (e) => note(`비밀값을 넣지 못했습니다. ${e.message}`));
}
