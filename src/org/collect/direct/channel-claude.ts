// Claude Code 통로(#5999) — `claude -p` 의 stream-json 제어 요청으로 claude.ai 커넥터 도구를 부른다. 사용자 말을 한 번도 보내지 않으므로
//  모델이 돌지 않는다(실측 2026-12-15, 2.1.347 — 같은 계정의 구독이 주간 한도에 걸려 있는데도 됐다).
//
//  · 커넥터는 뜬 뒤 2초쯤에 붙는다 — mcp_status 에 pending 이 없어질 때까지 기다린다.
//  · result_not_for_model — 결과를 모델에게 주는 꼴로 줄이지 말라는 표시다. 없으면 큰 결과가 «파일에 저장했다» 는 안내문으로 바뀐다(실행
//    파일의 설명문 · 2.1.341 에서도 있다). 모르는 옛 판은 이 칸을 무시한다 — 그때 큰 결과는 «풀지 못한 결과» 가 되어 다음 판이 구간을 줄인다.
import { COLLECT_APPS } from "../collect-plan.js";
import { callResultOf, captureToolName, ChannelError, classifyError, failed, markedReadOnly, openWait, type CallResult, type ChannelApp, type ChannelOpts, type HarnessChannel } from "./channel.js";
import { harnessEnv, JsonLineProc, type Reply } from "./channel-proc.js";

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
/** 도구 이름에 쓰이는 서버 이름 — Claude Code 가 줄이는 꼴(실측: «claude.ai Google Drive» → claude_ai_Google_Drive). */
const callName = (server: unknown): string => String(server).replace(/[^A-Za-z0-9_-]/g, "_");

export class ClaudeChannel implements HarnessChannel {
  private n = 0;
  private readonly proc: JsonLineProc;

  constructor(private readonly o: ChannelOpts) {
    this.proc = new JsonLineProc((m) => {
      if (m.type === "control_response" && isRec(m.response)) return String(m.response.request_id ?? "");
      //  하네스가 묻는 요청(도구 허락 · 입력 · 훅)에는 한 번 답한다 — 거절. 답하지 않으면 그 호출이 영영 안 끝난다.
      if (m.type === "control_request") {
        const request_id = String(m.request_id ?? "");
        const elicit = isRec(m.request) && m.request.subtype === "elicitation";
        this.proc.send({ type: "control_response", response: elicit
          ? { subtype: "success", request_id, response: { action: "decline" } } : { subtype: "error", request_id, error: "declined" } });
      }
      return null;
    });
  }

  private ask(request: Record<string, unknown>, ms: number): Promise<Reply> {
    const id = `lively-${++this.n}`;
    return this.proc.ask(id, { type: "control_request", request_id: id, request }, ms);
  }

  /** 여는 단계의 답 — 성공이 아니면 던진다. */
  private async must(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    const wait = openWait(this.o, this.o.openMs ?? 60_000);
    const r = await this.ask(request, wait.ms);
    if (r.kind === "gone") throw new ChannelError(classifyError(this.proc.stderrTail) === "login" ? "login" : "harness-gone");
    if (r.kind === "timeout") throw new ChannelError(wait.timeout, String(request.subtype));
    const res = r.msg.response as Record<string, unknown>;
    if (res.subtype !== "success") throw new ChannelError(classifyError(String(res.error ?? "")) === "login" ? "login" : "channel-changed", String(request.subtype));
    return isRec(res.response) ? res.response : {};
  }

  async open(): Promise<void> {
    await this.proc.start(this.o.bin, ARGS, { cwd: this.o.cwd, env: harnessEnv(this.o.home) });
    await this.must({ subtype: "initialize" });
  }

  async apps(want: readonly string[]): Promise<Map<string, ChannelApp>> {
    const until = Date.now() + openWait(this.o, this.o.appsWaitMs ?? 30_000).ms;
    const serverOf = (app: string): string => `claude.ai ${COLLECT_APPS.claude[app]}`;
    let list: Record<string, unknown>[] = [];
    let calm = 0;
    for (;;) {
      const st = await this.must({ subtype: "mcp_status" });
      if (!Array.isArray(st.mcpServers)) throw new ChannelError("channel-changed", "mcp_status");
      list = st.mcpServers.filter(isRec);
      const settled = (app: string): boolean => list.some((s) => s.name === serverOf(app) && s.status !== "pending");
      if (want.every(settled)) break;
      //  바라는 앱이 목록에 아예 없는 것은 «연결 안 함» 일 수도 «아직» 일 수도 있다 — 목록이 차고 붙는 중인 것 없이 세 번 이어지면 없는 것이다.
      calm = list.length && !list.some((s) => s.status === "pending") ? calm + 1 : 0;
      if (calm >= 3 || Date.now() >= until) break;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    return new Map(want.map((app): [string, ChannelApp] => {
      //  부르는 이름(mcp__<서버>__<도구>)은 서버 이름을 줄여 만든다 — 다른 서버(구성원이 손으로 붙인 «claude_ai_Slack» 등)가 같은 이름으로
      //   줄면 어느 쪽에 닿는지 모른다. 둘 이상이면 그 앱은 닫는다.
      const s = list.find((x) => x.name === serverOf(app));
      const clash = list.filter((x) => callName(x.name) === callName(serverOf(app))).length > 1;
      const st = clash ? "" : String(s?.status ?? "");
      const tools = (!clash && Array.isArray(s?.tools) ? s.tools : []).filter(isRec);
      return [app, {
        status: !s ? "missing" : st === "connected" || st === "needs-auth" || st === "pending" ? st : "failed",
        tools: new Set(tools.map((t) => String(t.name))),
        readTools: new Set(tools.filter((t) => markedReadOnly(t.annotations)).map((t) => String(t.name))),
      }];
    }));
  }

  async call(app: string, tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<CallResult> {
    const r = await this.ask({ subtype: "mcp_call", tool: captureToolName("claude", app, tool), arguments: args, result_not_for_model: true }, timeoutMs);
    if (r.kind !== "reply") return r.kind === "gone" ? { ok: false, code: "harness-gone", error: "harness-gone" } : { ok: false, code: "timeout", error: "timeout" };
    const res = r.msg.response as Record<string, unknown>;
    if (res.subtype === "error") return failed(String(res.error ?? ""), this.o.secrets);
    return callResultOf(res.response, this.o.secrets);
  }

  close(): Promise<void> { return this.proc.close(); }
}
