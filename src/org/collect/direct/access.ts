// 무엇을 불러도 되나(#5999) — 두 겹의 관문과 부르기 하나의 뒷수습(다시 하기 · 원문 기록 · 멈춤).
//
//  ★ 통로에는 권한 확인이 없다(channel.ts 머리말). 그래서 **둘 다** 맞을 때만 부른다:
//   ① 아래 표에 있는 (제공자, 앱, 도구) — 쓰기 도구 이름은 표에 없다   ② 그 도구가 통로에서 «읽기» 로 표시돼 있다.
//  둘 중 하나라도 아니면 통로에 닿지 않고 실패(blocked · tool-missing)로 적는다.
import type { Capture, CaptureFile } from "../connector-parse.js";
import { readCapture, SLACK_READ_TOOLS } from "../connector-parse.js";
import { readChatgptCapture } from "../chatgpt-parse.js";
import type { CollectProvider } from "../run-provider.js";
import { captureToolName, STOPS_APP, STOPS_RUN, type CallResult, type ChannelApp, type FailCode, type HarnessChannel } from "./channel.js";

/** 부를 수 있는 도구 — 앱을 더할 때 읽기 도구만 적는다. 이름은 정확히 같아야 한다. */
export const DIRECT_TOOLS: Readonly<Record<CollectProvider, Readonly<Record<string, readonly string[]>>>> = {
  claude: {
    slack: SLACK_READ_TOOLS,
    gmail: ["search_threads", "get_thread"],
    //  Microsoft 365 커넥터에는 달력 · 팀즈 · 셰어포인트 도구도 있다 — 메일을 읽는 셋만 적는다(#6921).
    outlook: ["get_me", "outlook_email_search", "read_resource"],
    notion: ["notion-list-pages", "notion-list-shared-pages", "notion-list-private-pages", "notion-list-recent-pages", "notion-fetch"],
  },
  chatgpt: {
    gmail: ["get_profile", "search_emails", "read_email"],
    slack: SLACK_READ_TOOLS,
  },
};

/** 호출 하나의 상한 · 한도에 걸렸을 때 다시 하기 전에 쉬는 시간(이 수만큼만 다시 한다). */
export const CALL_TIMEOUT_MS = 60_000;
export const QUOTA_WAITS_MS: readonly number[] = [5_000, 20_000];

/** 멈춤의 사유 — 부르기 실패에 판이 스스로 정하는 사유를 더한 것. */
export type StopCode = FailCode
  /** 메일함 주소가 그 사람의 라이블리 이메일과 다르다 · 확인하지 못했다. */
  | "mailbox" | "mailbox-unknown"
  /** 밖에서 멈췄다(SIGTERM). */
  | "canceled"
  /** 일감 · 로그인 파일을 못 읽었다. */
  | "bad-job" | "bad-login"
  /** 커넥터나 실행 자리의 출력 상한에 닿았다. */
  | "output-limit";

export class RunStop extends Error { constructor(readonly code: StopCode) { super(code); } }
export class AppStop extends Error { constructor(readonly code: StopCode) { super(code); } }

export interface ReadResult { ok: boolean; code: FailCode | null; file: CaptureFile; capture: Capture | null }

/** 읽는 순서가 쓰는 것 — 부르기 하나와 «그 도구가 있나». 하네스도 제공자도 모른다. */
export interface ReadIo {
  /** 부르고 원문을 낸다. hold 면 내지 않고 돌려준다(메일함을 확인하기 전 — 확인되면 keep). 판 · 앱을 멈출 사유면 던진다. */
  call(app: string, tool: string, args: Record<string, unknown>, o?: { hold?: boolean }): Promise<ReadResult>;
  keep(r: ReadResult): void;
  /** 실패한 호출의 좌표만 남기고 판을 멈춘다. */
  stopAtOutputLimit(file: Pick<CaptureFile, "tool_name" | "tool_input" | "failed">): never;
  has(app: string, tool: string): boolean;
}

export interface GateStats { calls: number; retried: number; failed: number; failures: Record<string, number> }

/** harvestUnits가 판정에 쓰는 고정 낱말과 실패 코드만 원문 파일에 넣는다. */
function captureError(tool: string, failure: Extract<CallResult, { ok: false }>): string {
  if (tool === "slack_read_thread" && /\bthread_not_found\b/.test(failure.error)) return "thread_not_found";
  //  아웃룩 — 잠깐의 고장을 «그런 폴더가 없다» 는 답으로 읽지 않게(outlook-parse 의 폴더 이름 확인).
  if ((tool === "slack_search_public" || tool === "slack_search_public_and_private" || tool === "outlook_email_search")
    && /rate.?limit|time[ds]?.?out|internal_error|fatal_error|unavailable|temporar|\b5\d\d\b/i.test(failure.error)) return "unavailable";
  return failure.code;
}

export function makeGate(o: {
  provider: CollectProvider; channel: Pick<HarnessChannel, "call">; apps: ReadonlyMap<string, ChannelApp>;
  emit: (file: CaptureFile) => void;
  /** 상한으로 멈춘 호출의 실패 표식을 예약 공간에 낸다. */
  emitOutputLimit?: (file: CaptureFile) => void;
  /** 확인을 기다리는 원문도 단독 출력 상한을 먼저 확인한다. */
  checkHeld?: (file: CaptureFile) => void;
  /** 앞서 낸 원문이 다 나갔나 — 받는 쪽이 밀리면 다음 호출을 미룬다(원문을 메모리에 쌓지 않는다). */
  ready?: () => Promise<void>;
  /** 판의 마감(ms, epoch). */
  deadline: number; signal?: AbortSignal;
  now?: () => number; sleep?: (ms: number) => Promise<void>; quotaWaitsMs?: readonly number[]; callTimeoutMs?: number;
}): ReadIo & { stats: GateStats } {
  const now = o.now ?? Date.now;
  const waits = o.quotaWaitsMs ?? QUOTA_WAITS_MS;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((ok) => {
    const t = setTimeout(done, ms);
    function done(): void { clearTimeout(t); o.signal?.removeEventListener("abort", done); ok(); }
    o.signal?.addEventListener("abort", done);
  }));
  const stats: GateStats = { calls: 0, retried: 0, failed: 0, failures: {} };
  const table = Object.hasOwn(DIRECT_TOOLS, o.provider) ? DIRECT_TOOLS[o.provider] : {};
  const listed = (app: string, tool: string): boolean => Object.hasOwn(table, app) && table[app].includes(tool);
  const has = (app: string, tool: string): boolean => listed(app, tool) && o.apps.get(app)?.status === "connected" && o.apps.get(app)!.readTools.has(tool);

  const checkTime = (): void => {
    if (o.signal?.aborted) throw new RunStop("canceled");
    if (now() >= o.deadline) throw new RunStop("deadline");
  };
  const invoke = async (app: string, tool: string, args: Record<string, unknown>): Promise<{ ok: true; response: unknown } | { ok: false; code: FailCode; error: string }> => {
    if (!listed(app, tool)) return { ok: false, code: "blocked", error: "blocked: 표에 없는 도구" };
    if (!has(app, tool)) return o.apps.get(app)?.tools.has(tool) ? { ok: false, code: "blocked", error: "blocked: 읽기 표시가 없는 도구" } : { ok: false, code: "tool-missing", error: "tool-missing: 통로에 없는 도구" };
    for (let i = 0; ; i++) {
      checkTime();
      if (o.ready) { await o.ready(); checkTime(); }
      stats.calls++;
      const r = await o.channel.call(app, tool, args, Math.min(o.callTimeoutMs ?? CALL_TIMEOUT_MS, Math.max(1, o.deadline - now())));
      checkTimeAfter(r.ok);
      if (r.ok || r.code !== "quota" || i >= waits.length || now() + waits[i] >= o.deadline) return r;
      stats.retried++;
      await sleep(waits[i]);
    }
  };
  //  도중에 멈추라는 신호가 왔거나 마감 때문에 끊긴 호출은 그 앱의 실패가 아니다 — 받은 결과는 버리지 않는다.
  const checkTimeAfter = (ok: boolean): void => { if (!ok) checkTime(); };

  return {
    stats, has,
    keep: (r) => o.emit(r.file),
    stopAtOutputLimit: ({ tool_name, tool_input, failed }) => {
      if (failed !== true) {
        stats.failed++;
        stats.failures["output-limit"] = (stats.failures["output-limit"] ?? 0) + 1;
      }
      (o.emitOutputLimit ?? o.emit)({ tool_name, tool_input, failed: true, error: "output-limit" });
      throw new RunStop("output-limit");
    },
    async call(app, tool, args, opt = {}) {
      const r = await invoke(app, tool, args);
      const base = { tool_name: captureToolName(o.provider, app, tool), tool_input: args };
      const file: CaptureFile = r.ok ? { ...base, tool_response: r.response } : { ...base, failed: true, error: captureError(tool, r) };
      if (!r.ok) {
        stats.failed++;
        stats.failures[r.code] = (stats.failures[r.code] ?? 0) + 1;
      }
      //  실패한 호출의 표식도 낸다 — 저장 단계가 «없는 스레드» · «검색을 못 씀» 을 가린다(collect-plan HarvestOpts.failed).
      if (!opt.hold || !r.ok) o.emit(file);
      else o.checkHeld?.(file);
      if (!r.ok && STOPS_RUN.has(r.code)) throw new RunStop(r.code);
      if (!r.ok && STOPS_APP.has(r.code)) throw new AppStop(r.code);
      return { ok: r.ok, code: r.ok ? null : r.code, file, capture: r.ok ? (o.provider === "chatgpt" ? readChatgptCapture(file) : readCapture(file)) : null };
    },
  };
}
