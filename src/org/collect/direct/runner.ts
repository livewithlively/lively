// 한 판을 처음부터 끝까지(#5999) — 로그인 파일을 임시 홈에 쓰고 · 통로를 열고 · 읽는 순서를 돌리고 · 닫고 · 요약을 낸다. 던지지 않는다.
//  어디서 띄우나(샌드박스 · 구성원 자리)는 모른다. 원문은 나오는 대로 낸다(끝에 몰아 내지 않는다 — 도중에 죽어도 거기까지는 남는다).
import { promises as fs } from "node:fs";
import path from "node:path";
import { notionId, type CaptureFile } from "../connector-parse.js";
import { planProviderOf, type CollectProvider } from "../run-provider.js";
import { AppStop, makeGate, RunStop, type StopCode } from "./access.js";
import { ClaudeChannel } from "./channel-claude.js";
import { CodexChannel } from "./channel-codex.js";
import { ChannelError, type ChannelApp, type ChannelOpts, type HarnessChannel } from "./channel.js";
import { captureLine, jobApps, readDirectJob, summaryLine, type SummaryLine } from "./job.js";
import { loginFileOf } from "./login.js";
import { readListing, readUnits } from "./read-order.js";

/** 하네스마다 — 실행 파일의 이름과 통로. 새 하네스는 여기 한 줄을 더한다. */
const HARNESS: Readonly<Record<CollectProvider, { bin: string; open: (o: ChannelOpts) => HarnessChannel }>> = {
  claude: { bin: "claude", open: (o) => new ClaudeChannel(o) },
  chatgpt: { bin: "codex", open: (o) => new CodexChannel(o) },
};

const APP_CODE: Readonly<Record<ChannelApp["status"], StopCode | null>> = {
  connected: null, "needs-auth": "app-auth", pending: "timeout", failed: "other", missing: "app-missing",
};

/** 요약까지 내는 데 적어도 주는 시간 — 마감에 멈춘 판도 요약은 낸다. 이 안에 안 나가면 요약 없이 끝난다. */
export const FLUSH_MIN_MS = 5_000;
//  실행 자리가 읽는 앞 24 MiB 안에 러너 요약과 실행 자리의 종료 줄까지 들어가야 한다(direct-collect-seat.ts).
const OUTPUT_MAX_BYTES = 24 * 1024 * 1024;
const OUTPUT_FAILURE_MAX_BYTES = 768;
export const OUTPUT_RESERVE_BYTES = 2 * 1024;

const SECONDS = /^\d{1,11}(?:\.\d{1,6})?$/;
const GMAIL_ID = /^[0-9a-f]{10,24}$/i;
const OUTPUT_SCOPE = {
  channel_id: /^[CDG][A-Z0-9]{6,63}$/,
  oldest: SECONDS, latest: SECONDS, message_ts: SECONDS, after: SECONDS, before: SECONDS,
  filters: /^in:<#[CDG][A-Z0-9]{6,63}> is:thread$/,
  query: /^after:(?:\d{1,11}|null)(?: before:\d{1,11})?$/,
  threadId: GMAIL_ID, message_id: GMAIL_ID,
  source: /^(?:shared|private|recent)$/,
};
const lineBytes = (line: string): number => Buffer.byteLength(line, "utf8") + 1;

/** 저장 단계가 실패한 읽기를 식별하는 데 필요한 좌표만 담는다. */
function outputLimitLine(file: CaptureFile, secrets: readonly string[]): string {
  const args = file.tool_input as Record<string, unknown>; // 관문에서 만든 호출 입력
  const scope: Record<string, string> = {};
  for (const [key, pattern] of Object.entries(OUTPUT_SCOPE)) {
    const value = args[key];
    if (typeof value === "string" && value.length <= 96 && pattern.test(value) && !secrets.some((secret) => value.includes(secret))) scope[key] = value;
  }
  const id = typeof args.id === "string" && args.id.length <= 96 ? notionId(args.id) : null;
  if (id && !secrets.some((secret) => id.includes(secret))) scope.id = id;
  const failure: CaptureFile = { tool_name: file.tool_name, tool_input: scope, failed: true, error: "output-limit" };
  const line = captureLine(failure);
  return lineBytes(line) <= OUTPUT_FAILURE_MAX_BYTES ? line : captureLine({ ...failure, tool_input: {} });
}

export interface RunnerInput {
  /** job.json 의 글 · 로그인 파일의 글(못 읽었으면 null). */
  job: string | null; login: string | null;
  /** 작업 폴더 — 임시 홈을 이 안에 만들고 끝나면 지운다. */
  cwd: string;
  /** 하네스 실행 파일(없으면 이름으로 찾는다). */
  bin?: string | null;
  /** 한 줄을 낸다 — 다 나갔을 때 풀린다(받는 쪽이 안 읽으면 안 풀린다 — 판의 마감이 지나면 러너가 더 기다리지 않는다). */
  write: (line: string) => Promise<void>;
  signal?: AbortSignal;
  /** 시험이 줄여 쓰는 값. */
  tune?: { quotaWaitsMs?: readonly number[]; callTimeoutMs?: number; appsWaitMs?: number; openMs?: number; runMs?: number; flushMinMs?: number; outputMaxBytes?: number };
}

export async function runDirect(input: RunnerInput): Promise<SummaryLine> {
  const t0 = Date.now();
  let provider: CollectProvider | null = null;
  let channel: HarnessChannel | null = null;
  let home = "";
  let gate: ReturnType<typeof makeGate> | null = null;
  let secrets: string[] = [];
  const apps = new Map<string, { app: string; status: string; code: StopCode | null }>();
  let captures = 0;
  let captureBytes = 0;
  const captureMaxBytes = Math.min(input.tune?.outputMaxBytes ?? OUTPUT_MAX_BYTES, OUTPUT_MAX_BYTES) - OUTPUT_RESERVE_BYTES;
  let out: Promise<void> = Promise.resolve();
  const flushMin = input.tune?.flushMinMs ?? FLUSH_MIN_MS;
  let deadline = t0 + flushMin;
  /** 낸 줄이 다 나갈 때까지 — 마감이나 멈춤 신호가 먼저면 그만 기다린다. */
  const flushed = (untilMs: number): Promise<void> => new Promise((ok) => {
    const t = setTimeout(done, Math.max(0, untilMs - Date.now()));
    function done(): void { clearTimeout(t); input.signal?.removeEventListener("abort", done); ok(); }
    if (!input.signal?.aborted) input.signal?.addEventListener("abort", done);
    void out.then(done);
  });
  const write = (line: string): void => {
    //  받는 쪽이 끊겼으면 더 읽을 까닭이 없다 — 하네스를 닫아 판을 끝낸다.
    out = out.then(() => input.write(line)).catch(() => { void channel?.close(); });
  };
  const onAbort = (): void => { void channel?.close(); };
  input.signal?.addEventListener("abort", onAbort);

  let stop: StopCode | null = null;
  try {
    let job: ReturnType<typeof readDirectJob>;
    try { job = readDirectJob(input.job ?? ""); } catch { throw new RunStop("bad-job"); }
    const { plan, mailbox } = job;
    provider = planProviderOf(plan)!;
    for (const app of jobApps(plan)) apps.set(app, { app, status: "unknown", code: null });
    let raw: unknown = null;
    try { raw = JSON.parse(input.login ?? ""); } catch { /* 아래에서 멈춘다 */ }
    const login = loginFileOf(provider, raw, t0);
    if (!login) throw new RunStop("bad-login");
    secrets = login.secrets;
    if (login.expired) throw new RunStop("login");
    deadline = t0 + (input.tune?.runMs ?? job.timeoutSec * 1000);

    home = await fs.mkdtemp(path.join(input.cwd, "home-"));
    const file = path.join(home, login.path);
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.writeFile(file, login.text, { mode: 0o600 });
    const cwd = path.join(home, "work");
    await fs.mkdir(cwd);

    if (input.signal?.aborted) throw new RunStop("canceled");
    const h = HARNESS[provider];
    channel = h.open({ bin: input.bin || h.bin, home, cwd, secrets, deadline, appsWaitMs: input.tune?.appsWaitMs, openMs: input.tune?.openMs });
    await channel.open();
    const found = await channel.apps([...apps.keys()]);
    for (const a of apps.values()) {
      a.status = found.get(a.app)?.status ?? "missing";
      a.code = APP_CODE[a.status as ChannelApp["status"]];
    }
    const prepareCapture = (file: CaptureFile): { line: string; bytes: number } => {
      let line = captureLine(file);
      for (const v of secrets) line = line.split(v).join("<token>");
      const bytes = lineBytes(line);
      if (bytes <= captureMaxBytes) return { line, bytes };
      //  빈 출력에서도 담지 못할 한 건은 예약한 자리로 실패 좌표를 보낸다.
      captures++;
      write(outputLimitLine(file, secrets));
      if (file.failed !== true) {
        gate!.stats.failed++;
        gate!.stats.failures["output-limit"] = 1;
      }
      throw new RunStop("output-limit");
    };
    gate = makeGate({
      provider, channel, apps: found, deadline, signal: input.signal, quotaWaitsMs: input.tune?.quotaWaitsMs, callTimeoutMs: input.tune?.callTimeoutMs,
      emit: (f) => {
        const { line, bytes } = prepareCapture(f);
        if (captureBytes + bytes > captureMaxBytes) throw new RunStop("output-limit");
        captureBytes += bytes;
        captures++;
        write(line);
      },
      checkHeld: prepareCapture,
      ready: () => flushed(deadline),
    });
    const onAppStop = (app: string, e: AppStop): void => { apps.get(app)!.code = e.code; };
    if (plan.mode === "listing") {
      const app = String(plan.app);
      const listing = apps.get(app)!;
      if (!listing.code) {
        try {
          await readListing(gate, provider, app, mailbox);
        } catch (e) {
          if (!(e instanceof AppStop)) throw e;
          onAppStop(app, e);
        }
      }
      stop = listing.code;
    } else {
      const failure = await readUnits(gate, provider, plan, { mailbox, skip: (app) => !!apps.get(app)?.code, onAppStop });
      if (failure) stop = [...apps.values()].find((a) => a.code)?.code ?? failure;
    }
  } catch (e) {
    stop = input.signal?.aborted ? "canceled" : e instanceof RunStop || e instanceof ChannelError ? e.code : "other";
  }
  input.signal?.removeEventListener("abort", onAbort);
  await channel?.close().catch(() => undefined);
  if (home) await fs.rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);

  const s = gate?.stats;
  const line = summaryLine({
    provider, done: stop == null, code: stop ?? [...apps.values()].find((a) => a.code)?.code ?? null, apps: [...apps.values()],
    calls: s?.calls ?? 0, retried: s?.retried ?? 0, failed: s?.failed ?? 0, failures: s?.failures ?? {}, captures, ms: Date.now() - t0,
  });
  write(line);
  //  밖에서 멈춘 판은 마감까지 기다리지 않는다 — 요약을 낼 만큼만.
  await flushed(Math.max(input.signal?.aborted || stop === "output-limit" ? 0 : deadline, Date.now() + flushMin));
  return JSON.parse(line) as SummaryLine;
}
