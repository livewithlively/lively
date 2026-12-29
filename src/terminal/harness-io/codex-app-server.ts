// Codex App Server 클라이언트 — 이 컴퓨터의 codex 에 **계정 정보**를 묻는 데 쓴다(node/ai-account-identity.ts).
//  대화를 이 프로토콜로 주고받던 방식(#2055)은 2026-12-24 에 없앴다(#6862 · terminal/legacy-chat-session.ts).
//
//  실측 계약(codex-cli 0.149.1, 2026-08-26 · 지식 codex-app-server-spike-2055):
//  · 전송: `codex app-server`(stdio). **줄바꿈 구분 JSON**(LSP 식 Content-Length 는 거부됨).
//  · 핸드셰이크: 연결마다 `initialize` 1회 → `initialized` 알림 → 그 뒤 다른 메서드.
import { spawn } from "node:child_process";

/** 전송 한 겹 — 줄 단위다(프레이밍은 전송이 책임진다). 시험이 갈아 끼운다. */
export interface AppServerTransport {
  send(line: string): void;
  onLine(cb: (line: string) => void): void;
  onClose(cb: (reason: string) => void): void;
  close(): void;
}

export interface CodexAppServerOptions {
  transport: AppServerTransport;
  clientInfo?: { name: string; title: string; version: string };
  /** 요청 타임아웃(ms). */
  requestTimeoutMs?: number;
}

interface Pending { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
interface AccountRead {
  account?: { type?: string; email?: unknown } | null;
  workspaceRouting?: { chatgptAccountId?: unknown };
}

const DEFAULT_TIMEOUT_MS = 60_000;

export class CodexAppServer {
  private readonly t: AppServerTransport;
  private readonly opts: CodexAppServerOptions;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;
  private closeReason = "";

  constructor(opts: CodexAppServerOptions) {
    this.opts = opts;
    this.t = opts.transport;
    this.t.onLine((line) => this.onLine(line));
    this.t.onClose((reason) => {
      this.closed = true;
      this.closeReason = reason || "app-server 연결이 끊겼습니다";
      // 답을 기다리던 요청은 **에러로 깨운다** — 안 그러면 호출자가 영원히 멈춘다.
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error(this.closeReason)); }
      this.pending.clear();
    });
  }

  /** 연결마다 1회. initialize 응답 뒤 initialized 알림까지가 계약이다. */
  async initialize(): Promise<Record<string, unknown>> {
    const clientInfo = this.opts.clientInfo ?? { name: "lively", title: "Lively", version: "1" };
    const res = await this.request("initialize", { clientInfo });
    this.notify("initialized", {});
    return res as Record<string, unknown>;
  }

  async readAccount(): Promise<AccountRead> {
    return await this.request("account/read", { refreshToken: false }) as AccountRead ?? {};
  }

  async accountStorage(): Promise<unknown> {
    const result = await this.request("config/read", { includeLayers: false }) as { config?: { cli_auth_credentials_store?: unknown } };
    return result?.config?.cli_auth_credentials_store;
  }

  close(): void { this.closed = true; this.t.close(); }
  get isClosed(): boolean { return this.closed; }

  // ── 아래는 배선 ──────────────────────────────────────────────────────────────
  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error(this.closeReason || "app-server 가 이미 닫혔습니다"));
    const id = this.nextId++;
    const ms = this.opts.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`app-server ${method} 응답 없음(${ms}ms)`));
      }, ms);
      this.pending.set(id, { resolve, reject, timer });
      this.t.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  private notify(method: string, params: Record<string, unknown>): void {
    this.t.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  }

  private onLine(line: string): void {
    if (!line.trim()) return;
    let m: Record<string, any>;
    try { m = JSON.parse(line); } catch { return; }   // 잡음 한 줄이 세션을 죽이지 않는다

    // 서버가 먼저 보내는 것(요청 · 알림)은 쓰지 않는다 — 계정 조회는 우리가 묻고 답만 받는다.
    if (m.method) return;

    // 우리 요청의 응답
    if (m.id === undefined) return;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(new Error(String(m.error?.message ?? "app-server 오류")));
    else p.resolve(m.result);
  }
}

function appServerArgv(bin = "codex", extra: string[] = []): string[] {
  return [bin, "app-server", ...extra];
}

/**
 * stdio 전송 — 주어진 argv 를 자식 프로세스로 띄운다.
 */
export function stdioTransport(o: { argv?: string[]; bin?: string; cwd?: string; env?: NodeJS.ProcessEnv; args?: string[]; shell?: boolean } = {}): AppServerTransport {
  const argv = o.argv?.length ? o.argv : appServerArgv(o.bin ?? "codex", o.args ?? []);
  const p = spawn(argv[0], argv.slice(1), {
    cwd: o.cwd, env: o.env ?? process.env, shell: o.shell, stdio: ["pipe", "pipe", "pipe"],
  });
  let buf = "";
  let onLineCb: ((l: string) => void) | null = null;
  let onCloseCb: ((r: string) => void) | null = null;
  p.stdout?.on("data", (c: Buffer) => {
    buf += c.toString("utf8");
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (line.trim()) onLineCb?.(line);
    }
  });
  // stderr 는 진단 로그다(정상 동작에도 흐른다) — 삼키되 마지막 꼬리는 종료 사유로 쓴다.
  let errTail = "";
  p.stderr?.on("data", (c: Buffer) => { errTail = (errTail + c.toString("utf8")).slice(-2000); });
  p.on("exit", (code, sig) => onCloseCb?.(`app-server 종료(code=${code ?? "-"} sig=${sig ?? "-"})${errTail ? ` — ${errTail.trim().slice(-300)}` : ""}`));
  p.on("error", (e) => onCloseCb?.(`app-server 실행 실패 — ${e.message}`));
  p.stdin?.on("error", () => onCloseCb?.("app-server 입력 연결이 끊겼습니다"));
  return {
    send: (line) => { if (!p.killed) p.stdin?.write(line + "\n"); },
    onLine: (cb) => { onLineCb = cb; },
    onClose: (cb) => { onCloseCb = cb; },
    close: () => {
      p.stdin?.end();
      try { p.kill(); } catch { /* 이미 죽었다 */ }
    },
  };
}
