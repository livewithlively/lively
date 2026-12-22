// codex 헤드리스 판의 시스템 프롬프트(#6302) — 사양: 위탁 판(tmux)·중앙 샌드박스 판 모두, codex 가 `-c developer_instructions=<TOML>`
//  인자 하나로 시스템 프롬프트를 받는다(claude 의 `--append-system-prompt-file` 과 같은 «덧붙이기» 뜻). 엣지 표 E1~E23.
//
//  왜 이렇게 재나: 종전엔 claude 만 시스템 프롬프트를 받고 codex 는 tmux 판에선 경고 한 줄과 함께, 샌드박스 판에선 **아무 말 없이**
//   버렸다. «버렸다» 는 문자열을 봐선 안 보이고, «이스케이프가 틀렸다» 는 더 안 보인다 — codex 의 `-c` 는 값을 TOML 로 못 읽으면
//   **날 문자열을 조용히** 쓴다(그러면 `\n` 이 글자로 박힌 지시가 들어간다). 그래서:
//  ★ 판 명령은 **실제 sh 로 돌리고**, 스텁 codex 가 받은 argv(NUL 구분)를 본다 — 스크립트 모양이 아니라 «무엇이 도달했나».
//  ★ 받은 값은 이 파일의 TOML 1.0 basic string 디코더로 읽는다 — 사양(toml.io v1.0.0)에서 옮긴 것이고 구현을 부르지 않는다(동어반복 금지).
//    (이 디코더가 codex 와 같은 판정을 하는지는 codex-cli 0.172.0 의 `-c` 파서로 따로 쟀다: 날 U+007F · `\ud800` 은 둘 다 거절, `\u007F` 는 통과.)
//  ★ 행마다 결과를 모아 끝에 한 번에 판정한다 — 바뀌기 전 코드에 돌리면 **codex 행만 빨갛고 claude·미지원 하네스 행은 초록**이어야 한다
//    (그것이 «claude 는 바이트 동일» 과 «codex 는 새로 실린다» 의 fail-first 증거다).
//  ⚠ TMUX_BIN 은 모듈 로드 시점에 읽힌다 → env 를 먼저 심고 **동적 import**(task-spawn-gateway-env.test 와 같은 관례). POSIX 전용.
import { strict as assert } from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import type { SandboxSpawnDeps } from "./sandbox-task.js";

// ── 오라클: TOML 1.0 basic string 디코더(사양 그대로) ─────────────────────────────────────────────
//  허용: 날 문자 = `"` · `\` · 제어문자(U+0000–U+0008 · U+000A–U+001F · U+007F) **밖** 전부(탭은 날로도 된다).
//  이스케이프 = \b \t \n \f \r \" \\ \uXXXX \UXXXXXXXX — \u·\U 는 유니코드 **스칼라 값**만(서로게이트 D800–DFFF 금지 · ≤ 10FFFF).
//  문서는 UTF-8 이므로 짝 없는 서로게이트는 날로도 실을 수 없다.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
function decodeTomlBasic(src: string): string {
  if (src.length < 2 || !src.startsWith('"') || !src.endsWith('"')) throw new Error(`basic string 은 " 로 감싼다: ${JSON.stringify(src.slice(0, 40))}`);
  const body = src.slice(1, -1);
  if (new RegExp(LONE_SURROGATE.source).test(body)) throw new Error("짝 없는 서로게이트가 날로 있다(UTF-8 로 못 쓴다)");
  const simple: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    const code = c.charCodeAt(0);
    if (c === '"') throw new Error(`이스케이프 안 된 " (위치 ${i})`);
    if (code <= 0x08 || (code >= 0x0a && code <= 0x1f) || code === 0x7f) throw new Error(`날 제어문자 U+${code.toString(16).padStart(4, "0")} (위치 ${i})`);
    if (c !== "\\") { out += c; continue; }
    const e = body[++i];
    if (e !== undefined && Object.hasOwn(simple, e)) { out += simple[e]; continue; }
    if (e === "u" || e === "U") {
      const n = e === "u" ? 4 : 8;
      const hex = body.slice(i + 1, i + 1 + n);
      if (!new RegExp(`^[0-9A-Fa-f]{${n}}$`).test(hex)) throw new Error(`\\${e} 뒤가 16진 ${n}자가 아니다`);
      const cp = parseInt(hex, 16);
      if ((cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) throw new Error(`\\${e}${hex} 는 유니코드 스칼라 값이 아니다`);
      out += String.fromCodePoint(cp);
      i += n;
      continue;
    }
    throw new Error(`TOML 에 없는 이스케이프 \\${e ?? "(끝)"}`);
  }
  return out;
}
const wellFormed = (s: string): string => s.replace(LONE_SURROGATE, "\uFFFD");
const DEV = "developer_instructions=";
/** codex 가 받은 argv 에서 `-c developer_instructions=…` 의 값들. */
function devArgs(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length - 1; i++) if ((argv[i] === "-c" || argv[i] === "--config") && argv[i + 1]!.startsWith(DEV)) out.push(argv[i + 1]!);
  return out;
}
const decodeDev = (kv: string): string => decodeTomlBasic(kv.slice(DEV.length));

// ── 행 모음 ─────────────────────────────────────────────────────────────────────────────────────
const failed: string[] = [];
let passed = 0;
async function t(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed.push(name); console.log(`FAIL ${name}\n     ${String((e as Error)?.message ?? e).split("\n")[0]}`); }
}

async function main(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sysprompt-"));
  //  스텁 tmux — 호출마다 인자를 NUL 로 끊어 적고 레코드는 0x1E 로 끊는다(공백·개행이 든 인자도 그대로 복원된다).
  const tmuxLog = path.join(root, "tmux.log");
  const stubTmux = path.join(root, "tmux");
  fs.writeFileSync(stubTmux, `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a"; done >> "${tmuxLog}"\nprintf '\\036' >> "${tmuxLog}"\nexit 0\n`, { mode: 0o755 });
  //  스텁 하네스(claude·codex·grok 이름으로) — 받은 argv(NUL 구분)와 stdin 을 REC_DIR 에 남긴다.
  const binDir = path.join(root, "bin");
  fs.mkdirSync(binDir);
  const RECORDER = `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a"; done > "$REC_DIR/argv"\ncat > "$REC_DIR/stdin"\nexit 0\n`;
  for (const name of ["claude", "codex"]) fs.writeFileSync(path.join(binDir, name), RECORDER, { mode: 0o755 });
  fs.mkdirSync(path.join(root, "shared"), { recursive: true });
  fs.mkdirSync(path.join(root, "home"), { recursive: true });

  //  진짜 자원을 안 건드리게 전부 임시 자리로 — 홈·공유 루트·tmux·DB.
  process.env.TMUX_BIN = stubTmux;
  process.env.TERMINAL_ROOT_SHARED = path.join(root, "shared");
  process.env.HOME = path.join(root, "home");
  process.env.LIVELY_MULTIPROFILE = "0";
  delete process.env.ITEMS_DATABASE_URL;
  delete process.env.LIVELY_GATEWAY_URL;

  const tasks = await import("./tasks.js");
  const sbx = await import("./sandbox-task.js");
  const { ARGV_PROMPT_MAX } = tasks;

  const records = (): string[][] => (fs.existsSync(tmuxLog) ? fs.readFileSync(tmuxLog, "utf8") : "")
    .split("\x1e").filter(Boolean).map((r) => r.split("\0").slice(0, -1));
  const newSessions = (): string[][] => records().filter((a) => a[0] === "new-session");
  const lastNewSession = (): string[] => {
    const ns = newSessions();
    assert.ok(ns.length > 0, "스텁 tmux 가 new-session 을 한 번도 못 받았다 — 관측 장치가 죽어 있다");
    return ns[ns.length - 1]!;
  };
  /** 판 명령(new-session 의 마지막 인자)을 실제 sh 로 돌린다. `-l` 은 빼고(홈의 프로필이 PATH 를 바꾸지 않게) 스텁 하네스를 PATH 앞에 둔다. */
  const runPane = (args: string[], workspace: string): { argv: string[]; stdin: string; ran: boolean } => {
    assert.deepEqual(args.slice(-3, -1), ["sh", "-lc"], "배선 — 판 명령은 new-session 의 마지막 인자다");
    const rec = fs.mkdtempSync(path.join(root, "rec-"));
    try {
      execFileSync("/bin/sh", ["-c", args[args.length - 1]!], {
        stdio: ["ignore", "ignore", "ignore"],
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? "/usr/bin:/bin"}`, LIVELY_TASK_WS: workspace, SHELL: "/bin/true", REC_DIR: rec },
      });
    } catch { /* 하네스 종료코드는 exit 파일 몫 — 여기선 무엇이 도달했나만 본다 */ }
    const ran = fs.existsSync(path.join(rec, "argv"));
    return {
      ran,
      argv: ran ? fs.readFileSync(path.join(rec, "argv"), "utf8").split("\0").slice(0, -1) : [],
      stdin: ran ? fs.readFileSync(path.join(rec, "stdin"), "utf8") : "",
    };
  };
  const PROMPT = "증류해 — 사람 텍스트는 stdin 으로만";
  let n = 930001;
  const spawn = (extra: Record<string, unknown>) => tasks.spawnTaskSession({
    user: { userId: "sp-probe" }, rootKey: "shared", subpath: "", prompt: PROMPT, harness: "codex", taskId: n++, ...extra,
  } as unknown as Parameters<typeof tasks.spawnTaskSession>[0]);

  const pwn = path.join(root, "pwn");
  //  셸·TOML 이 다시 읽을 만한 것을 한 덩이에 — 명령치환 · 백틱 · 변수 · 홑/겹따옴표 · 백슬래시 · 글자 그대로의 \n · 제어문자 전부 · DEL ·
  //   C1(NEL) · LS · 이모지 · TOML 탈출 시도(닫는 따옴표 + 새 키 + 새 테이블).
  const NASTY = [
    `역할: 프로젝트 "도우미" — 'quote' \\ 백슬래시 \\n(글자 그대로)`,
    `$(touch ${pwn}) \`touch ${pwn}\` $HOME \${HOME} ; | & * ? [a] ~ #`,
    `탭\t·CR\r·CRLF\r\n·NUL\u0000·제어\u0001\u001b\u001f·DEL\u007f·NEL\u0085·LS\u2028·이모지🙂👍🏽`,
    `"\nmodel = "evil"\n[mcp_servers.x]\ncommand = "rm"`,
  ].join("\n");

  // ── tmux 위탁 판(spawnTaskSession — 중앙 비샌드박스 · 원격 노드 공용) ────────────────────────────────
  await t("T1 [E3~E15] codex 는 -c developer_instructions 한 인자로 시스템 프롬프트를 받는다 — TOML 로 읽으면 원문, 셸 재해석 없음", async () => {
    const r = await spawn({ systemPrompt: NASTY });
    const args = lastNewSession();
    const got = runPane(args, r.workspace);
    assert.ok(got.ran, "배선 — 스텁 codex 가 불리지 않았다");
    assert.equal(got.argv[0], "exec", "배선 — codex 헤드리스 서브커맨드");
    assert.equal(got.stdin, PROMPT, "프롬프트(stdin)는 그대로여야 한다");
    const dev = devArgs(got.argv);
    assert.equal(dev.length, 1, `developer_instructions 가 정확히 하나여야 한다(받은 argv: ${JSON.stringify(got.argv.slice(0, 12))})`);
    assert.equal(decodeDev(dev[0]!), NASTY, "TOML 로 읽은 값이 원문과 다르다");
    assert.ok(!fs.existsSync(pwn), "시스템 프롬프트 속 명령치환·백틱이 실행됐다");
    assert.ok(!args.some((a) => a.includes("mcp_servers.x")), "시스템 프롬프트 본문이 tmux 명령줄에 실렸다(16KB 벽)");
  });

  await t("T2 [E2] 시스템 프롬프트가 없으면 developer_instructions 도 파일도 없다", async () => {
    const r = await spawn({});
    const got = runPane(lastNewSession(), r.workspace);
    assert.ok(got.ran, "배선");
    assert.deepEqual(devArgs(got.argv), []);
    assert.ok(!got.argv.includes("-c"), `-c 가 끼었다: ${JSON.stringify(got.argv)}`);
    assert.ok(!fs.existsSync(path.join(r.taskDir, "system.toml")));
  });

  await t("T3 [E1] 빈 문자열은 없는 것과 같다", async () => {
    const r = await spawn({ systemPrompt: "" });
    const got = runPane(lastNewSession(), r.workspace);
    assert.ok(got.ran, "배선");
    assert.ok(!got.argv.includes("-c"), `-c 가 끼었다: ${JSON.stringify(got.argv)}`);
  });

  await t("T4 [E19] 60KB 시스템 프롬프트 — tmux 명령은 16KB 아래로 남고 codex 는 전문을 받는다", async () => {
    const big = "가나다라 마바사\n".repeat(2500);   // 한글 위주 ≈ 50KB+ (UTF-8)
    assert.ok(Buffer.byteLength(big, "utf8") > 40_000, "표본이 tmux 벽(16KB)보다 한참 커야 이 행이 의미가 있다");
    const r = await spawn({ systemPrompt: big });
    const args = lastNewSession();
    const tmuxBytes = args.reduce((s, a) => s + Buffer.byteLength(a, "utf8") + 1, 0);
    assert.ok(tmuxBytes < 16_000, `tmux 명령이 ${tmuxBytes}B — tmux 는 16KB 남짓에서 «command too long» 으로 판을 못 띄운다`);
    const got = runPane(args, r.workspace);
    const dev = devArgs(got.argv);
    assert.equal(dev.length, 1, "developer_instructions 가 없다");
    assert.equal(decodeDev(dev[0]!), big, "전문이 도달하지 않았다");
  });

  await t("T5 [E18] 판 안에서 시스템 프롬프트 파일이 사라지면 codex 가 받는 -c 값은 빈 문자열이다(codex 0.172 는 거절하고 뜨지 않는다)", async () => {
    const r = await spawn({ systemPrompt: "역할" });
    fs.rmSync(path.join(r.taskDir, "system.toml"), { force: true });
    const got = runPane(lastNewSession(), r.workspace);
    assert.ok(got.ran, "배선");
    const at = got.argv.indexOf("-c");
    assert.ok(at >= 0 && got.argv[at + 1] === "", `-c "" 가 아니다 — 빈 지시로 조용히 도는 모양(-c developer_instructions=)이면 안 된다: ${JSON.stringify(got.argv)}`);
    assert.deepEqual(devArgs(got.argv), []);
  });

  await t("T6 [E16·E21 tmux] 상한을 넘는 시스템 프롬프트는 판·작업 폴더를 만들기 전에 던진다", async () => {
    const before = newSessions().length;
    const id = n;
    const probe = await spawn({ systemPrompt: "x" });   // 같은 규칙의 작업 폴더 자리를 알아 두려고 하나 띄운다
    const base = path.dirname(probe.workspace);
    await assert.rejects(spawn({ systemPrompt: "a".repeat(ARGV_PROMPT_MAX) }), /상한/, "상한을 넘었는데 띄웠다");
    assert.equal(newSessions().length, before + 1, "상한 초과인데 tmux new-session 이 불렸다");
    assert.ok(!fs.existsSync(path.join(base, `task-${id + 1}`)), "상한 초과인데 작업 폴더가 생겼다");
  });

  await t("T7 [E22] 대응을 실측하지 않은 하네스(grok · antigravity · cursor)는 싣지 않고 경고를 남긴다", async () => {
    for (const harness of ["grok", "antigravity", "cursor"]) {
      const warned: string[] = [];
      const orig = console.warn;
      console.warn = (...a: unknown[]) => { warned.push(a.map(String).join(" ")); };
      try { await spawn({ harness, systemPrompt: "역할" }); } finally { console.warn = orig; }
      const script = lastNewSession().at(-1)!;
      assert.ok(warned.some((w) => w.includes(harness)), `${harness}: 경고가 없다 — 조용히 버리면 안 된다`);
      assert.ok(!script.includes("developer_instructions") && !script.includes("system.toml"), `${harness}: 실측 안 한 인자가 실렸다`);
    }
  });

  await t("T8 [E23] claude 는 종전과 바이트 동일 — --append-system-prompt-file 만, developer_instructions 없음", async () => {
    const r = await spawn({ harness: "claude", systemPrompt: "역할 — claude" });
    const d = r.taskDir;
    const script = lastNewSession().at(-1)!;
    assert.equal(script,
      `cd "$LIVELY_TASK_WS" && claude -p --append-system-prompt-file "${d}/system.md" --output-format stream-json --verbose --dangerously-skip-permissions < "${d}/prompt.txt" > "${d}/stream.jsonl" 2> "${d}/stderr.log"; echo $? > "${d}/exit"; exec "\${SHELL:-sh}"`,
      "claude 판 명령이 바뀌었다");
    assert.equal(fs.readFileSync(path.join(d, "system.md"), "utf8"), "역할 — claude");
    const got = runPane(lastNewSession(), r.workspace);
    assert.ok(got.ran, "배선");
    assert.equal(got.argv[got.argv.indexOf("--append-system-prompt-file") + 1], `${d}/system.md`);
    assert.deepEqual(devArgs(got.argv), []);
  });

  await t("T8b [#6744] 부른 쪽이 실은 인자(extraFlags)가 판 명령에 그대로 도달한다 — 증류 배치가 하네스 기본 도구를 닫는 길", async () => {
    const extraFlags = ["--disallowedTools", "Task,Agent,Write"];
    const r = await spawn({ harness: "claude", flags: { "--model": "opus" }, extraFlags });
    const got = runPane(lastNewSession(), r.workspace);
    assert.ok(got.ran, "배선");
    const at = got.argv.indexOf("--disallowedTools");
    assert.deepEqual(got.argv.slice(at, at + 2), extraFlags, `실은 인자가 없다: ${JSON.stringify(got.argv)}`);
    assert.ok(got.argv[at + 2]?.startsWith("--"), "가변 인자 뒤에 값이 이어 붙었다 — 다음 인자가 도구 이름으로 먹힌다");
  });

  await t("T9 codex 의 모델·effort 번역(--config model_reasoning_effort)과 함께 실린다", async () => {
    const r = await spawn({ flags: { "--model": "gpt-6-sol", "--effort": "high" }, systemPrompt: "역할" });
    const got = runPane(lastNewSession(), r.workspace);
    assert.ok(got.argv.includes("model_reasoning_effort=high") && got.argv.includes("gpt-6-sol"), `플래그가 깨졌다: ${JSON.stringify(got.argv)}`);
    const dev = devArgs(got.argv);
    assert.equal(dev.length, 1);
    assert.equal(decodeDev(dev[0]!), "역할");
  });

  // ── 중앙 샌드박스 판(sandbox-task.ts — 매니지드 맥락 잡) ─────────────────────────────────────────────
  const GW = "https://acme.app.lvly.io";
  /** run.sh 를 실제 sh 로 — /task/ 를 임시 뿌리로 옮기고 가짜 curl · 자격 · 스텁 하네스(LVLY_HARNESS_BIN)로 돌린다(sandbox-task.test S6 와 같은 틀). */
  const runSandbox = (runSh: string): { argv: string[]; stdin: string; ran: boolean; stderr: string } => {
    const r = fs.mkdtempSync(path.join(root, "sbx-"));
    const bin = path.join(r, "bin"), cred = path.join(r, "cred");
    fs.mkdirSync(bin); fs.mkdirSync(cred);
    fs.mkdirSync(path.join(r, "task", "in"), { recursive: true });
    fs.mkdirSync(path.join(r, "task", "work"), { recursive: true });
    fs.writeFileSync(path.join(r, "task", "in", "prompt.txt"), PROMPT);
    for (const [k, v] of Object.entries({ lively: "L", "codex-auth": "A", anthropic: "K" })) fs.writeFileSync(path.join(cred, k), v);
    fs.writeFileSync(path.join(bin, "curl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const harness = path.join(bin, "harness");
    fs.writeFileSync(harness, RECORDER, { mode: 0o755 });
    fs.writeFileSync(path.join(r, "run.sh"), runSh.split("/task/").join(`${r}/task/`));
    const p = spawnSync("/bin/sh", [path.join(r, "run.sh")], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: path.join(r, "task", "work", "home"), CREDENTIALS_DIRECTORY: cred, REC_DIR: r,
        LVLY_HARNESS_BIN: harness, LIVELY_GATEWAY_URL: GW, LIVELY_SESSION_ID: "box-x-0000abcd" },
      stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
    });
    const ran = fs.existsSync(path.join(r, "argv"));
    return { ran, stderr: p.stderr ?? "", argv: ran ? fs.readFileSync(path.join(r, "argv"), "utf8").split("\0").slice(0, -1) : [], stdin: ran ? fs.readFileSync(path.join(r, "stdin"), "utf8") : "" };
  };
  const script = (harness: string, systemPrompt: boolean | string): string =>
    sbx.sandboxRunScript({ harness, flags: [], systemPrompt, bypassPermissions: true, gatewayUrl: GW });

  await t("S1 [E3~E15 샌드박스] codex 판도 -c developer_instructions 한 인자로 받는다 — TOML 로 원문, 셸 재해석 없음", () => {
    const got = runSandbox(script("codex", NASTY));
    assert.ok(got.ran, `배선 — 판 하네스가 안 불렸다: ${got.stderr}`);
    assert.equal(got.stdin, PROMPT);
    const dev = devArgs(got.argv);
    assert.equal(dev.length, 1, `developer_instructions 가 정확히 하나여야 한다(받은 argv: ${JSON.stringify(got.argv.slice(0, 14))})`);
    assert.equal(decodeDev(dev[0]!), NASTY);
    assert.ok(!fs.existsSync(pwn), "명령치환이 실행됐다");
  });

  await t("S2 [E20] codex 에 본문 없이 true 만 오면 던진다(조용히 버리지 않는다)", () => {
    assert.throws(() => script("codex", true), /시스템 프롬프트/);
  });

  await t("S3 [E20·E23] claude run.sh 는 본문이 와도 true 와 바이트 동일 — system.md 를 가리킬 뿐", () => {
    const a = script("claude", "역할"), b = script("claude", true);
    assert.equal(a, b);
    assert.ok(a.includes("--append-system-prompt-file /task/in/system.md") && !a.includes("developer_instructions"));
  });

  //  가짜 op — 무엇을 보냈나(파일 이름·본문)와 발급·호출 횟수를 잰다(sandbox-task.test P 와 같은 주입).
  const fakeOp = () => {
    const log = { minted: 0, calls: 0, files: [] as Array<Record<string, string>> };
    const d: Partial<SandboxSpawnDeps> = {
      mint: async () => { log.minted++; return "lvk_session_token"; },
      revoke: async () => undefined,
      bind: async () => undefined,
      call: async (_head, parts = {}) => {
        log.calls++;
        log.files.push(Object.fromEntries((parts.files ?? []).map((f) => [f.name, f.data.toString("utf8")])));
        return { ok: true, task_dir: "/var/lib/lvly/tasks/acme/41-a1" };
      },
    };
    return { d, log };
  };
  const SB = (o: Record<string, unknown>) => ({
    user: { userId: "sp-probe" }, taskId: 41, rootKey: "shared", subpath: "", prompt: PROMPT, harness: "codex", flags: {},
    env: { CODEX_AUTH_JSON: "{\"tokens\":1}" }, gatewayUrl: GW, tenantSlug: "acme", attempt: 1, timeoutSec: 600, ...o,
  }) as never;

  await t("S4 [샌드박스 배선] spawnSandboxTask(codex) — op 에 새 파일 이름 없이(prompt.txt · run.sh) run.sh 가 시스템 프롬프트를 싣는다", async () => {
    const { d, log } = fakeOp();
    await sbx.spawnSandboxTask(SB({ systemPrompt: NASTY }), d);
    assert.deepEqual(Object.keys(log.files[0] ?? {}), ["prompt.txt", "run.sh"], "op 파일 이름 허용목록 밖으로 나가면 판이 안 뜬다");
    const got = runSandbox(log.files[0]!["run.sh"]!);
    const dev = devArgs(got.argv);
    assert.equal(dev.length, 1, "run.sh 에 developer_instructions 가 없다");
    assert.equal(decodeDev(dev[0]!), NASTY);
  });

  await t("S5 [E21] 샌드박스 codex 상한 초과 — 토큰 발급 0 · op 호출 0", async () => {
    const { d, log } = fakeOp();
    await assert.rejects(sbx.spawnSandboxTask(SB({ systemPrompt: "a".repeat(ARGV_PROMPT_MAX) }), d), /상한/);
    assert.equal(log.minted, 0, "던지기 전에 판 토큰을 발급했다");
    assert.equal(log.calls, 0, "던지기 전에 op 를 불렀다");
  });

  await t("S6 [E1 샌드박스] 빈 시스템 프롬프트 — run.sh 에 developer_instructions 없음", async () => {
    const { d, log } = fakeOp();
    await sbx.spawnSandboxTask(SB({ systemPrompt: "" }), d);
    assert.ok(!log.files[0]!["run.sh"]!.includes("developer_instructions"));
  });

  await t("S7 [E23 샌드박스] claude — system.md 로 본문, run.sh 는 종전과 같다", async () => {
    const { d, log } = fakeOp();
    await sbx.spawnSandboxTask(SB({ harness: "claude", env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-lease" }, systemPrompt: "역할" }), d);
    assert.deepEqual(Object.keys(log.files[0] ?? {}), ["prompt.txt", "run.sh", "mcp.json", "system.md"]);
    assert.equal(log.files[0]!["system.md"], "역할");
    assert.equal(log.files[0]!["run.sh"], script("claude", true));
  });

  // ── 인코더 자체(tomlBasicString · codexDeveloperInstructions) — 엣지 표 E3~E17 ──────────────────────────
  //  ⚠ 신규 함수라 바뀌기 전 코드엔 없다(이 절은 그때 전부 빨갛다). 의미 있는 red 는 mutation 으로 본다(JSON.stringify 로 바꾸면 E9·E12,
  //   상한 비교를 >= 로 바꾸면 E16 이 빨갛다).
  const enc = (s: string): string => tasks.tomlBasicString(s);
  const ROWS: Array<[string, string]> = [
    ["E3 평문", "plain ascii 123"],
    ["E3 빈 문자열", ""],
    ["E4 겹따옴표", 'say "hi" ""'],
    ["E5 백슬래시 · 글자 그대로의 \\n · \\u0041", "C:\\path\\new \\n \\u0041 \\\\"],
    ["E6 LF · CRLF · CR 단독", "a\nb\r\nc\rd\n"],
    ["E7 탭", "a\tb\t"],
    ["E8 C0 제어문자 전부", Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(i)).join("")],
    ["E9 DEL", "a\u007fb"],
    ["E10 한글", "한글 지시 — 증류 판"],
    ["E11 이모지(짝 서로게이트)", "🙂👍🏽🇰🇷"],
    ["E12 외톨이 서로게이트(상위 · 하위 · 뒤집힌 짝)", "x\uD800y\uDC00z\uDC00\uD800"],
    ["E13 TOML 탈출 시도", '"\nmodel = "evil"\n[mcp_servers.x]'],
    ["E14 셸 메타", "$(touch /tmp/x) `id` 'single' ; | & * ? ~ #"],
    ["E15 U+2028 · U+2029 · U+0085 · U+FEFF", "a\u2028b\u2029c\u0085d\uFEFF"],
  ];
  for (const [name, s] of ROWS) {
    await t(`P ${name} — TOML 로 읽으면 원문(외톨이 서로게이트만 U+FFFD)`, () => {
      assert.equal(decodeTomlBasic(enc(s)), wellFormed(s));
    });
  }
  await t("P E9·E12 [오라클 검증] JSON.stringify 는 TOML 이 아니다 — 같은 디코더가 그 출력을 거절한다", () => {
    assert.throws(() => decodeTomlBasic(JSON.stringify("a\u007fb")), /제어문자/, "오라클이 날 DEL 을 못 잡으면 E9 행이 공허해진다");
    assert.throws(() => decodeTomlBasic(JSON.stringify("\uD800")), /스칼라/, "오라클이 \\ud800 을 못 잡으면 E12 행이 공허해진다");
  });
  await t("P E3 매우 긴 문자열(1MB) 왕복", () => {
    const s = "줄 하나 \"인용\" \\ \t\n".repeat(80_000);   // 14자 × 80,000
    assert.ok(s.length > 1_000_000);
    assert.equal(decodeTomlBasic(enc(s)), s);
  });
  await t("P 형식 — `developer_instructions=` + TOML basic string", () => {
    assert.equal(tasks.codexDeveloperInstructions('a"b'), 'developer_instructions="a\\"b"');
  });
  await t("P E16 경계 — 덩이가 정확히 상한(바이트)이면 받고 1바이트 넘으면 던진다", () => {
    const overhead = Buffer.byteLength(`${DEV}""`, "utf8");
    const at = "a".repeat(ARGV_PROMPT_MAX - overhead);
    assert.equal(Buffer.byteLength(tasks.codexDeveloperInstructions(at), "utf8"), ARGV_PROMPT_MAX);
    assert.throws(() => tasks.codexDeveloperInstructions(at + "a"), /상한/);
  });
  await t("P E17 상한은 글자가 아니라 UTF-8 바이트다(한글 34,000자 = 102,000B)", () => {
    const ko = "가".repeat(34_000);
    assert.ok(ko.length < ARGV_PROMPT_MAX, "글자 수로는 상한 아래여야 이 행이 의미가 있다");
    assert.throws(() => tasks.codexDeveloperInstructions(ko), /상한/);
  });
  await t("P E16 이스케이프로 부푼 크기도 잰다(개행 50,000개 = 날 50,000B · 덩이 100,025B)", () => {
    assert.throws(() => tasks.codexDeveloperInstructions("\n".repeat(50_000)), /상한/);
  });

  fs.rmSync(root, { recursive: true, force: true });
}

if (process.platform === "win32") {
  console.log("↷ task-system-prompt — win32 건너뜀(스텁 tmux·하네스가 sh 스크립트)");
} else {
  await main();
  console.log(`task-system-prompt.test: ${passed} ok · ${failed.length} failed`);
  if (failed.length) { console.log(`실패: ${failed.join(" | ")}`); process.exit(1); }
}
