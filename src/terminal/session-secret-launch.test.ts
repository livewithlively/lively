// 비밀값(#6811)을 넣고 하네스를 띄우는 껍데기 — 진짜 sh 와 가짜 도우미로 돌린다.
//  사양(«상태 × 기대»):
//   씌우나   사람이 연 샌드박스 세션 · 저장한 것 있음        → 씌운다
//          저장한 것 없음 · 물어보다 실패 · 물을 데가 없음    → 띄울 명령이 그대로다
//          사람이 직접 연 것이 아닌 세션 · 샌드박스 아님      → 그대로다. 묻지도 않는다
//   껍데기   도우미가 준 값                           → 하네스의 환경에 글자 그대로. 하네스의 인자도 그대로
//          하네스                                → 껍데기와 같은 프로세스 번호다(도우미가 받은 번호이기도 하다) · 종료 코드 그대로
//          도우미 없음 · 죽음 · 빈 답                → 하네스가 뜬다
//          하네스 없음(셸 세션)                      → 로그인 셸이 뜨고 값이 있다
//          명령줄                                → 값이 없다
//   이름    셸이 제 것으로 두는 이름(OPTIND · UID …)      → 저장할 수 없거나, 하네스까지 값이 그대로 간다
//          셸이 받지 않는 이름이 섞였다                 → 그래도 하네스가 뜬다. 한 줄로 쓰는 길을 말하고, 그 줄에 값이 없다
//   껍데기가 쓴 이름                                → 하네스의 환경에 없다
//   세션을 띄우는 자리마다 씌우는지는 session-secret-wiring.test.ts 가 본다.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sessionSecretNameProblem } from "../org/credentials/session-secret-rules.js";
import { launchWithSecrets } from "./session-secret-launch.js";

const LAUNCH = ["claude", "--flag", "a b"];

test("사람이 연 샌드박스 세션이고 저장한 것이 있을 때만 씌운다. 그 밖에는 띄울 명령이 그대로다", async () => {
  let asked = 0;
  const on = (over: Partial<Parameters<typeof launchWithSecrets>[1]> = {}) => launchWithSecrets(LAUNCH, { sandbox: true, kind: "human", saved: async () => { asked++; return true; }, ...over });
  const boxed = await on();
  assert.deepEqual([boxed.slice(0, 2), boxed.slice(3)], [["sh", "-c"], ["lively-env", ...LAUNCH]]);
  assert.equal(asked, 1);
  const kinds = (["task", "auxiliary", "managed", "app", "login", "collect"] as const).map((kind) => ({ kind }));
  for (const off of [{ sandbox: false }, ...kinds]) assert.equal(await on(off), LAUNCH, JSON.stringify(off));
  assert.equal(asked, 1, "씌울 자리가 아니면 묻지 않는다");
  for (const saved of [() => false, async () => false, () => undefined, async () => { throw new Error("DB"); }, () => { throw new Error("DB"); }]) assert.equal(await on({ saved }), LAUNCH);
});

if (process.platform !== "win32") {
  const root = mkdtempSync(path.join(tmpdir(), "lively-env-launch-"));
  process.on("exit", () => rmSync(root, { recursive: true, force: true }));
  /** 껍데기를 진짜로 돌린다. loader = 홈에 둘 도우미의 본문(없으면 두지 않는다). */
  const run = async (loader: string | null, launch: string[], env: Record<string, string> = {}) => {
    const home = mkdtempSync(path.join(root, "home-"));
    mkdirSync(path.join(home, ".lively/lib"), { recursive: true });
    if (loader !== null) writeFileSync(path.join(home, ".lively/lib/lively-env.mjs"), loader);
    const [cmd, ...args] = await launchWithSecrets(launch, { sandbox: true, kind: "human", saved: () => true });
    const r = spawnSync(cmd!, args, { env: { PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`, HOME: home, SHELL: "/bin/sh", ...env }, encoding: "utf8" });
    return { code: r.status, out: r.stdout, err: r.stderr, pid: r.pid, argv: [cmd, ...args].join("\0") };
  };
  const GIVES = `process.stdout.write("export A_KEY='$(id) it'\\\\''s'\\nexport OWNER=" + process.argv[3] + "\\n")`;
  const SHOW = ["sh", "-c", 'printf "%s|%s|%s|%s" "$A_KEY" "$OWNER" "$$" "$1"; exit 7', "x", "a  b"];

  test("하네스의 환경에 값이 글자 그대로 들어가고, 인자와 종료 코드가 그대로다. 하네스는 도우미가 받은 번호로 돈다", async () => {
    const r = await run(GIVES, SHOW);
    assert.deepEqual([r.code, r.out, r.err], [7, `$(id) it's|${r.pid}|${r.pid}|a  b`, ""]);
    assert.ok(!r.argv.includes("it's"));
  });

  test("도우미가 없거나 죽거나 아무것도 주지 않아도 하네스가 뜬다", async () => {
    for (const loader of [null, "process.exit(3)", "", "throw new Error('x')"]) {
      const r = await run(loader, SHOW);
      assert.deepEqual([r.code, r.out], [7, `||${r.pid}|a  b`], String(loader));
      if (loader === null) assert.equal(r.err, "", "옛 키트에서는 말도 없다");
    }
  });

  test("하네스가 없는 셸 세션은 값이 든 로그인 셸이 뜬다", async () => {
    const sh = path.join(root, "myshell");
    writeFileSync(sh, '#!/bin/sh\nprintf "%s|%s" "$A_KEY" "$*"\n'); chmodSync(sh, 0o755);
    const r = await run(GIVES, [], { SHELL: sh });
    assert.deepEqual([r.code, r.out], [0, "$(id) it's|-il"]);
  });

  test("셸이 제 것으로 두는 이름은 저장할 수 없거나 값이 그대로 간다. 셸이 받지 않는 이름이 섞여도 하네스는 뜬다", async () => {
    const PATH = process.env.PATH!, ask = (cmd: string, ...args: string[]) => spawnSync(cmd, args, { env: { PATH }, encoding: "utf8" }).stdout ?? "";
    //  /bin/sh 는 이미지마다 다르다(dash · bash). bash 도 sh 라는 이름으로 부르면 규칙이 달라지므로 그 이름으로도 돌린다.
    const bash = ask("sh", "-c", "command -v bash").trim(), asSh = path.join(root, "bash-as-sh");
    if (bash) { mkdirSync(asSh); symlinkSync(bash, path.join(asSh, "sh")); }
    //  이름은 손으로 적지 않고 셸에게 묻는다.
    const own = new Set([ask("sh", "-c", "set"), ...(bash ? [ask(bash, "-c", "compgen -v"), ask(bash, "--posix", "-c", "compgen -v")] : [])]
      .flatMap((out) => out.split("\n").map((l) => /^([A-Za-z_]\w*)(?:=|$)/.exec(l)?.[1] ?? "").filter(Boolean)));
    assert.ok(own.has("OPTIND") && own.size > 6, `셸의 이름을 읽었다: ${[...own]}`);
    const { shellLines } = await import(new URL("../../kit/cli/lively-env.mjs", import.meta.url).href) as { shellLines: (env: Record<string, string>) => string };
    const given = async (names: string[], shell: string) => {
      const env = Object.fromEntries(names.map((n) => [n, `값 ${n}`]));
      const r = await run(`process.stdout.write(${JSON.stringify(shellLines(env))})`, [process.execPath, "-p", "JSON.stringify(process.env)"], { PATH: `${shell}:${path.dirname(process.execPath)}:${PATH}` });
      assert.equal(r.code, 0, `하네스가 뜨지 않았다: ${r.err}`);
      const got = JSON.parse(r.out) as Record<string, string>;
      return { lost: names.filter((n) => got[n] !== env[n]), err: r.err, ours: Object.keys(got).filter((n) => n.startsWith("LIVELY_")) };
    };
    for (const shell of bash ? ["", asSh] : [""]) {
      assert.deepEqual(await given([...own].filter((n) => !sessionSecretNameProblem(n)), shell), { lost: [], err: "", ours: ["LIVELY_ENV_NAMES"] }, `저장은 되는데 값이 가지 않는 이름(${shell || "sh"})`);
      const { err } = await given([...own], shell);
      assert.deepEqual([err.split("\n").filter(Boolean).length, err.includes("값 "), err.includes("lively env -- ")], [1, false, true], err);
    }
  });
}
