// 줄마다 JSON 하나인 하네스 프로세스(#5999) — 띄우기 · 보내기 · 답 짝짓기 · 남기지 않고 끝내기. 두 통로가 함께 쓴다.
import { spawn, type ChildProcess } from "node:child_process";
import { ChannelError } from "./channel.js";

/** 하네스에 물려줄 환경 — 로그인은 파일로만 준다. 토큰 · 다른 로그인 · 다른 홈을 가리키는 값은 뺀다(CLAUDE_* 하나로도 커넥터가 안 뜰 수 있다). */
export function harnessEnv(home: string, from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(from)) {
    if (/^(CLAUDE|CODEX_|ANTHROPIC_|OPENAI_|LIVELY_|ENABLE_CLAUDEAI)|TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIALS/i.test(k)) continue;
    env[k] = v;
  }
  return { ...env, HOME: home, LIVELY_OFF: "1", LIVELY_HOOKS_OFF: "1" };
}

export type Reply = { kind: "reply"; msg: Record<string, unknown> } | { kind: "timeout" } | { kind: "gone" };

export class JsonLineProc {
  private child: ChildProcess | null = null;
  private readonly waits = new Map<string, (r: Reply) => void>();
  private chunks: string[] = [];
  private gone: Promise<void> = Promise.resolve();
  private dead = false;
  /** 죽은 까닭을 가리는 데만 쓴다 — 밖으로 내지 않는다. */
  stderrTail = "";

  /** onMessage — 온 줄에서 답의 id 를 뽑는다. 답이 아니면(알림 · 하네스가 묻는 요청) null 을 돌려주고 스스로 처리한다. */
  constructor(private readonly onMessage: (msg: Record<string, unknown>) => string | null) {}

  async start(bin: string, args: readonly string[], o: { cwd: string; env: NodeJS.ProcessEnv }): Promise<void> {
    //  제 무리(process group)로 띄운다 — 하네스가 낳은 자식까지 한 번에 끝낸다.
    const c = spawn(bin, [...args], { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    this.child = c;
    this.gone = new Promise((ok) => {
      const end = (): void => { this.dead = true; for (const w of [...this.waits.values()]) w({ kind: "gone" }); ok(); };
      c.once("close", end);
      c.once("error", end);
    });
    //  글자 단위로 푼다 — 조각이 한글 한 글자의 가운데에서 잘려 와도 깨지지 않게.
    c.stdout!.setEncoding("utf8");
    c.stdout!.on("data", (d: string) => this.feed(d));
    c.stderr!.setEncoding("utf8");
    c.stderr!.on("data", (d: string) => { this.stderrTail = (this.stderrTail + d).slice(-4000); });
    c.stdin!.on("error", () => { /* 먼저 죽은 하네스에 쓴 것 — 답이 gone 으로 온다 */ });
    await new Promise<void>((ok, no) => {
      c.once("spawn", ok);
      c.once("error", (e: NodeJS.ErrnoException) => no(new ChannelError(e.code === "ENOENT" ? "harness-missing" : "harness-gone", e.code ?? "")));
    });
  }

  private feed(d: string): void {
    //  큰 답은 수백 조각으로 온다 — 줄이 끝날 때만 이어 붙인다.
    let from = 0;
    for (let i = d.indexOf("\n"); i >= 0; i = d.indexOf("\n", from)) {
      this.chunks.push(d.slice(from, i));
      const line = this.chunks.join("");
      this.chunks = [];
      from = i + 1;
      let m: unknown;
      try { m = JSON.parse(line); } catch { continue; }
      if (!m || typeof m !== "object" || Array.isArray(m)) continue;
      const id = this.onMessage(m as Record<string, unknown>);
      if (id != null) this.waits.get(id)?.({ kind: "reply", msg: m as Record<string, unknown> });
    }
    if (from < d.length) this.chunks.push(d.slice(from));
  }

  send(msg: unknown): void { if (!this.dead) this.child?.stdin?.write(`${JSON.stringify(msg)}\n`); }

  /** 보내고 그 id 의 답을 기다린다. 늦게 온 답은 버린다. */
  ask(id: string, msg: unknown, ms: number): Promise<Reply> {
    if (this.dead || !this.child) return Promise.resolve({ kind: "gone" });
    return new Promise((ok) => {
      const done = (r: Reply): void => { clearTimeout(t); this.waits.delete(id); ok(r); };
      const t = setTimeout(() => done({ kind: "timeout" }), ms);
      this.waits.set(id, done);
      this.send(msg);
    });
  }

  async close(graceMs = 1500): Promise<void> {
    const c = this.child;
    if (!c?.pid) return;
    const kill = (sig: NodeJS.Signals): void => { try { process.kill(-c.pid!, sig); } catch { /* 이미 없다 */ } };
    if (!this.dead) {
      c.stdin?.end();
      kill("SIGTERM");
      let t: NodeJS.Timeout | undefined;
      await Promise.race([this.gone, new Promise<void>((ok) => { t = setTimeout(ok, graceMs); })]);
      clearTimeout(t);
    }
    //  하네스가 먼저 끝났어도 그 자식이 남았을 수 있다 — 무리 전체를 한 번 더.
    kill("SIGKILL");
    //  무리를 벗어난 손자가 출력 관을 쥐고 있으면 close 가 안 온다 — 그때는 관을 우리 쪽에서 끊는다.
    let t: NodeJS.Timeout | undefined;
    await Promise.race([this.gone, new Promise<void>((ok) => { t = setTimeout(ok, 1000); })]);
    clearTimeout(t);
    c.stdout?.destroy();
    c.stderr?.destroy();
  }
}
