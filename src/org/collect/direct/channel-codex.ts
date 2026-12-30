// Codex 통로(#5999) — `codex app-server` 로 ChatGPT 계정에 연결된 앱의 도구를 부른다(실측 2026-12-15, codex 0.172.0). 모델을 부르지 않는다:
//  스레드는 도구를 부르는 자리로만 열고 턴을 시작하지 않는다.
import { CHATGPT_WORK_APPS } from "../chatgpt-apps.js";
import { callResultOf, ChannelError, classifyError, failed, markedReadOnly, openWait, type CallResult, type ChannelApp, type ChannelOpts, type HarnessChannel } from "./channel.js";
import { harnessEnv, JsonLineProc, type Reply } from "./channel-proc.js";

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
//  사용자 설정이 앱을 꺼 두었어도 켠다(확인 스크립트 APPS_ON_FLAGS 와 같다).
const ARGS = ["-c", "features.apps=true", "-c", "apps._default.enabled=true", "app-server"];

/** codex 가 요청을 알아듣지 못했다는 오류인가 — 메서드가 없거나 인자의 모양이 다르다. 0.180.0 은 둘 다 -32601 이 아니라 -32600 «Invalid request: …»
 *  로 답한다. 스레드가 없다는 답도 -32600 이고, 도구 서버가 낸 오류는 번호와 글이 그대로 지나온다. 판을 멈추는 판정이라 codex 가 요청을
 *  해석하다 내는 글(serde)만 받는다. */
export const notUnderstood = (e: Record<string, unknown>): boolean => e.code === -32601 || (e.code === -32600
  && /^Invalid request: (?:unknown (?:variant|field)|missing field|invalid (?:type|value|length)|data did not match)/.test(String(e.message ?? "")));

export class CodexChannel implements HarnessChannel {
  private n = 0;
  private threadId = "";
  /** 앱 키 → 짧은 이름 → 통로의 도구 이름. apps() 가 채운다. */
  private readonly names = new Map<string, Map<string, string>>();
  private readonly proc: JsonLineProc;

  constructor(private readonly o: ChannelOpts) {
    this.proc = new JsonLineProc((m) => {
      if (typeof m.method !== "string") return m.id === undefined ? null : String(m.id);
      //  서버가 묻는 요청(승인 · 입력)에는 한 번 답한다 — 거절. 답하지 않으면 그 호출이 영영 안 끝난다.
      if (m.id !== undefined) {
        this.proc.send(/elicitation/i.test(m.method) ? { jsonrpc: "2.0", id: m.id, result: { action: "decline", content: null } }
          : { jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "declined" } });
      }
      return null;
    });
  }

  private ask(method: string, params: unknown, ms: number): Promise<Reply> {
    const id = ++this.n;
    return this.proc.ask(String(id), { jsonrpc: "2.0", id, method, params }, ms);
  }

  private async must(method: string, params: unknown): Promise<Record<string, unknown>> {
    const wait = openWait(this.o, this.o.openMs ?? 60_000);
    const r = await this.ask(method, params, wait.ms);
    if (r.kind === "gone") throw new ChannelError(classifyError(this.proc.stderrTail) === "login" ? "login" : "harness-gone");
    if (r.kind === "timeout") throw new ChannelError(wait.timeout, method);
    if (r.msg.error != null || !isRec(r.msg.result)) {
      const e = isRec(r.msg.error) ? String(r.msg.error.message ?? "") : "";
      throw new ChannelError(classifyError(e) === "login" ? "login" : "channel-changed", method);
    }
    return r.msg.result;
  }

  async open(): Promise<void> {
    await this.proc.start(this.o.bin, ARGS, { cwd: this.o.cwd, env: harnessEnv(this.o.home) });
    await this.must("initialize", { clientInfo: { name: "lively", title: "Lively", version: "1" }, capabilities: { experimentalApi: true } });
    this.proc.send({ jsonrpc: "2.0", method: "initialized", params: {} });
    //  로그인이 없으면 app/installed 가 오류가 아니라 **빈 목록**을 준다(실측) — 로그인을 먼저 본다. 못 물어본 것은 끊김으로 적지 않는다.
    const wait = openWait(this.o, this.o.openMs ?? 60_000);
    const acc = await this.ask("account/read", { refreshToken: false }, wait.ms);
    if (acc.kind === "timeout" && wait.timeout === "deadline") throw new ChannelError("deadline", "account/read");
    const result = acc.kind === "reply" && isRec(acc.msg.result) ? acc.msg.result : null;
    if (result && (result.account === null || (isRec(result.account) && typeof result.account.type === "string" && result.account.type !== "chatgpt"))) {
      throw new ChannelError("login");
    }
    const th = await this.must("thread/start", { cwd: this.o.cwd, sandbox: "read-only", approvalPolicy: "never", ephemeral: true });
    this.threadId = isRec(th.thread) ? String(th.thread.id ?? "") : "";
    if (!this.threadId) throw new ChannelError("channel-changed", "thread/start");
  }

  async apps(want: readonly string[]): Promise<Map<string, ChannelApp>> {
    const inst = await this.must("app/installed", { forceRefresh: true });
    const st = await this.must("mcpServerStatus/list", { detail: "full" });
    if (!Array.isArray(inst.apps) || !Array.isArray(st.data)) throw new ChannelError("channel-changed", "app/installed");
    const server = st.data.find((s) => isRec(s) && s.name === "codex_apps");
    const tools = isRec(server) && isRec(server.tools) ? Object.entries(server.tools) : [];
    return new Map(want.map((app): [string, ChannelApp] => {
      //  이름이 아니라 id 로 맞춘다 — 사람이 만든 다른 앱이 «Gmail» 이라는 이름을 쓸 수 있다(chatgpt-apps 머리말).
      const row = (inst.apps as unknown[]).find((x) => isRec(x) && typeof x.id === "string" && Object.hasOwn(CHATGPT_WORK_APPS, x.id) && CHATGPT_WORK_APPS[x.id].key === app) as Record<string, unknown> | undefined;
      //  도구가 어느 앱의 것인지도 id 로 가린다(실측 2026-10-20: 도구마다 _meta.connector_id 가 온다) — 이름 앞머리(«gmail.»)는 다른 앱도
      //   쓸 수 있다. _meta 가 없거나 다른 id 면 모르는 도구다. 짧은 이름이 겹치면 어느 것인지 모르므로 둘 다 뺀다.
      const own = new Map<string, { full: string; read: boolean } | null>();
      for (const [full, t] of tools) {
        const id = isRec(t) && isRec(t._meta) ? t._meta.connector_id : undefined;
        if (!row || typeof id !== "string" || id !== row.id) continue;
        const short = full.slice(full.indexOf(".") + 1);
        own.set(short, own.has(short) ? null : { full, read: markedReadOnly((t as Record<string, unknown>).annotations) });
      }
      const known = [...own].filter((e): e is [string, { full: string; read: boolean }] => !!e[1]);
      this.names.set(app, new Map(known.map(([k, v]) => [k, v.full])));
      return [app, {
        //  설치돼 있는데 못 부르는 모양은 잰 적이 없다 — «다시 로그인» 으로 지어내지 않고 failed 로 둔다.
        status: !row ? "missing" : row.callable === true ? "connected" : "failed",
        tools: new Set(known.map(([k]) => k)),
        readTools: new Set(known.filter(([, v]) => v.read).map(([k]) => k)),
      }];
    }));
  }

  async call(app: string, tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<CallResult> {
    const name = this.names.get(app)?.get(tool);
    if (!name) return { ok: false, code: "tool-missing", error: "tool-missing" };
    const r = await this.ask("mcpServer/tool/call", { server: "codex_apps", tool: name, threadId: this.threadId, arguments: args }, timeoutMs);
    if (r.kind !== "reply") return r.kind === "gone" ? { ok: false, code: "harness-gone", error: "harness-gone" } : { ok: false, code: "timeout", error: "timeout" };
    if (r.msg.error != null) {
      const e = isRec(r.msg.error) ? r.msg.error : {};
      if (notUnderstood(e)) return { ok: false, code: "channel-changed", error: "mcpServer/tool/call" };
      return failed(String(e.message ?? ""), this.o.secrets);
    }
    return callResultOf(r.msg.result, this.o.secrets);
  }

  close(): Promise<void> { return this.proc.close(); }
}
