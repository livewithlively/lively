// 자동 소환 v2 읽는 모델(#6183) — 후보 15건을 읽고 0~100 점을 매기는 작은 LLM. 게이트웨이가 직접 부른다(컨테이너 없음).
//
//  두 갈래 — 같은 자리(게이트웨이)에서 자격만 다르다.
//   · api_key      — 워크스페이스 API 키(자격 금고 anthropic_api_key)로 Messages API 한 번(ai-runs/anthropic singleShot).
//   · subscription — 요청한 구성원 **본인의** Claude 구독. 본인이 등록한 헤드리스 토큰(claude_setup_token)으로 손대지 않은 Claude Code
//                    실행 파일을 `claude -p` 로 한 번 띄운다. 도구 없음 · MCP 없음 · 설정 파일 안 읽음 · 세션 안 남김 — 할 수 있는 일은 글 한 번 쓰기뿐이다.
//     ⚠ 약관(#4423) — 구독 토큰으로 Messages API 를 직접 부르지 않는다(«collect, store, or intermediate» · OAuth 는 Claude Code 같은 Anthropic 앱 전용).
//       그래서 실행 파일을 거친다. 남의 구독으로 다른 사람의 요청을 읽지 않는다 — 토큰 주인 = 요청한 사람일 때만 쓴다(앱 AI 구독 선 결정과 같은 선).
//       본인 토큰을 금고에 두고 본인 일에 쓰는 것은 기존 헤드리스 위탁과 같은 자리(#4423 1a)다.
//  모델은 실험(#6183 E5)과 같은 Claude Haiku 5.5 — 기준선 65점은 그 모델의 점수 분포에서 잰 값이라 모델을 바꾸면 다시 잰다.
import { spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RecallV2Reader } from "./recall-v2-config.js";

export const READER_MODEL = "claude-haiku-5-5";
export const READER_TIMEOUT_MS = 30_000;
export const READER_MAX_TOKENS = 4_000;
/** 한 프로세스에서 동시에 띄우는 `claude -p` 상한 — 넘치면 그 요청은 읽는 모델 없이 간다(첫 단계 상위 2건). */
export const SUBSCRIPTION_CONCURRENCY = 4;
export const API_CONCURRENCY = 8;
/** 헤드리스 토큰의 자격 금고 kind — 위탁 리스(node/task-scheduler LEASE_SECRET)와 같은 칸이다. */
export const CLAUDE_TOKEN_KIND = "claude_setup_token";

export type ReaderPlan =
  | { kind: "api_key"; apiKey: string; workspaceId: string | null }
  | { kind: "subscription"; token: string; bin: string }
  | { kind: "none"; why: string };

export interface ReaderDeps {
  apiKey: () => Promise<string | null>;
  apiWorkspaceId: () => Promise<string | null>;
  /** 그 구성원 본인의 헤드리스 토큰 — 활성 구성원이 아니면 null. */
  memberToken: (member: string) => Promise<string | null>;
  claudeBin: () => string | null;
}

/**
 * 이번 요청을 무엇으로 읽나. member = 요청한 사람(구독은 그 사람 것만 쓴다).
 *  auto 는 API 키를 먼저 본다 — 워크스페이스가 비용을 지기로 한 자격이 있으면 구성원 구독 한도를 쓰지 않는다.
 */
export async function planReader(pref: RecallV2Reader, member: string | null, deps: ReaderDeps): Promise<ReaderPlan> {
  if (pref === "none") return { kind: "none", why: "읽는 모델 꺼짐(reader=none)" };
  const api = async (): Promise<ReaderPlan | null> => {
    const k = await deps.apiKey().catch(() => null);
    return k ? { kind: "api_key", apiKey: k, workspaceId: await deps.apiWorkspaceId().catch(() => null) } : null;
  };
  let subWhy = "요청한 구성원을 모른다";
  const sub = async (): Promise<ReaderPlan | null> => {
    if (!member) return null;
    const bin = deps.claudeBin();
    if (!bin) { subWhy = "게이트웨이에서 claude 실행 파일을 찾지 못했다"; return null; }
    const tok = await deps.memberToken(member).catch(() => null);
    if (!tok) { subWhy = "본인 Claude 헤드리스 토큰(claude_setup_token)이 등록돼 있지 않다"; return null; }
    return { kind: "subscription", token: tok, bin };
  };
  if (pref === "api_key") return (await api()) ?? { kind: "none", why: "워크스페이스 API 키가 없다" };
  if (pref === "subscription") return (await sub()) ?? { kind: "none", why: subWhy };
  return (await api()) ?? (await sub()) ?? { kind: "none", why: `API 키가 없고 ${subWhy}` };
}

export interface ReaderRun { ok: boolean; text: string; ms: number; error: string | null; usage: { input_tokens: number; output_tokens: number } | null }

const busy = { api_key: 0, subscription: 0 };

/** 읽는 모델 한 번. 실패는 던지지 않고 ok:false 로 — 부르는 쪽이 첫 단계 상위 2건으로 간다. */
export async function runReader(
  plan: Exclude<ReaderPlan, { kind: "none" }>, prompt: string,
  o: { timeoutMs?: number; fetchImpl?: typeof fetch; spawnImpl?: typeof nodeSpawn } = {},
): Promise<ReaderRun> {
  const timeoutMs = o.timeoutMs ?? READER_TIMEOUT_MS;
  const cap = plan.kind === "api_key" ? API_CONCURRENCY : SUBSCRIPTION_CONCURRENCY;
  if (busy[plan.kind] >= cap) return { ok: false, text: "", ms: 0, error: "동시 실행 상한", usage: null };
  busy[plan.kind]++;
  try {
    return plan.kind === "api_key"
      ? await runApi(plan.apiKey, plan.workspaceId, prompt, timeoutMs, o.fetchImpl)
      : await runClaudeCli(plan.bin, plan.token, prompt, timeoutMs, o.spawnImpl);
  } finally { busy[plan.kind]--; }
}

async function runApi(apiKey: string, workspaceId: string | null, prompt: string, timeoutMs: number, f?: typeof fetch): Promise<ReaderRun> {
  const t0 = Date.now();
  try {
    const { singleShot } = await import("../ai-runs/anthropic.js");
    const r = await singleShot(apiKey, { model: READER_MODEL, prompt, system: null, maxTokens: READER_MAX_TOKENS, workspaceId }, AbortSignal.timeout(timeoutMs), f);
    const usage = { input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens };
    return r.ok ? { ok: true, text: r.text, ms: Date.now() - t0, error: null, usage } : { ok: false, text: "", ms: Date.now() - t0, error: r.error ?? `HTTP ${r.status}`, usage };
  } catch (e) {
    return { ok: false, text: "", ms: Date.now() - t0, error: (e as Error)?.name === "TimeoutError" ? "시간 초과" : String((e as Error)?.message ?? e).slice(0, 200), usage: null };
  }
}

/** `claude -p` 에 넘기는 인자 — 실험(#6183 llm.py)과 같은 깃발. 도구 · MCP · 설정 파일 · 세션 저장을 모두 끈다. */
export const CLAUDE_ARGS: readonly string[] = Object.freeze([
  "-p", "--model", READER_MODEL, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--output-format", "json",
]);

/**
 * 손대지 않은 Claude Code 를 한 번 띄운다. 프롬프트는 표준입력으로(인자 · 프로세스 목록에 안 남게).
 *  환경은 허용목록만 — 게이트웨이의 DB 주소 · 비밀 값이 자식에 안 넘어간다. 홈 · 설정 폴더는 매번 새 임시 폴더이고 끝나면 지운다
 *  (다른 구성원의 실행과 설정 · 기록을 나누지 않는다). ANTHROPIC_API_KEY 는 싣지 않는다 — 실리면 구독이 아니라 그 키로 나간다.
 */
export function runClaudeCli(bin: string, token: string, prompt: string, timeoutMs: number, spawnImpl: typeof nodeSpawn = nodeSpawn): Promise<ReaderRun> {
  const t0 = Date.now();
  let dir: string;
  try { dir = fs.mkdtempSync(path.join(os.tmpdir(), "lively-recall-")); }
  catch (e) { return Promise.resolve({ ok: false, text: "", ms: 0, error: `임시 폴더: ${(e as Error)?.message}`, usage: null }); }
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: dir, CLAUDE_CONFIG_DIR: dir, TMPDIR: dir,
    LANG: process.env.LANG ?? "C.UTF-8",
    CLAUDE_CODE_OAUTH_TOKEN: token,
    // 이 실행에는 라이블리 훅 · 자동 갱신 · 부가 통신이 없다.
    LIVELY_HOOKS_OFF: "1", LIVELY_OFF: "1", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  return new Promise<ReaderRun>((resolve) => {
    let out = "", err = "", done = false;
    //  타이머는 finish 보다 먼저 선언한다 — 띄우기가 곧바로 던지면 타이머 없이 finish 가 불린다(그때도 임시 홈을 지우고 ok:false 로 답해야 한다).
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: Omit<ReaderRun, "ms">) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 임시 폴더 — OS 가 치운다 */ }
      resolve({ ...r, ms: Date.now() - t0 });
    };
    //  자기 프로세스 묶음으로 띄운다(윈도우 밖) — 시간 초과 때 claude 가 띄운 자식까지 함께 끈다.
    const group = process.platform !== "win32";
    let child: ReturnType<typeof nodeSpawn>;
    try { child = spawnImpl(bin, [...CLAUDE_ARGS], { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"], detached: group }); }
    catch (e) { finish({ ok: false, text: "", error: `실행 실패: ${(e as Error)?.message}`, usage: null }); return; }
    timer = setTimeout(() => {
      try { if (group && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); }
      catch { try { child.kill("SIGKILL"); } catch { /* 이미 끝남 */ } }
      finish({ ok: false, text: "", error: "시간 초과", usage: null });
    }, timeoutMs);
    child.stdout?.on("data", (c: Buffer) => { if (out.length < 2_000_000) out += c.toString("utf8"); });
    child.stderr?.on("data", (c: Buffer) => { if (err.length < 20_000) err += c.toString("utf8"); });
    child.on("error", (e) => finish({ ok: false, text: "", error: `실행 실패: ${e.message}`, usage: null }));
    child.on("close", (code) => {
      const parsed = parseCliResult(out);
      if (code === 0 && parsed && !parsed.isError) finish({ ok: true, text: parsed.text, error: null, usage: parsed.usage });
      else finish({ ok: false, text: "", usage: parsed?.usage ?? null,
        error: (parsed?.isError ? parsed.text : "") || `종료 코드 ${code}${err.trim() ? ` · ${err.trim().split("\n").pop()}` : ""}`.slice(0, 200) });
    });
    child.stdin?.on("error", () => { /* 자식이 먼저 닫힘 — close 가 사유를 말한다 */ });
    child.stdin?.end(prompt);
  });
}

/** `--output-format json` 의 결과 한 덩어리 → 글 · 사용량. 못 읽으면 null. */
export function parseCliResult(stdout: string): { text: string; isError: boolean; usage: { input_tokens: number; output_tokens: number } | null } | null {
  const s = String(stdout ?? "").trim();
  if (!s) return null;
  let j: Record<string, unknown>;
  try { j = JSON.parse(s.slice(s.indexOf("{"))); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const u = (j.usage && typeof j.usage === "object" ? j.usage : null) as Record<string, unknown> | null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const input = u ? n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens) : 0;
  return {
    text: typeof j.result === "string" ? j.result : "",
    isError: j.is_error === true || (typeof j.subtype === "string" && j.subtype !== "success"),
    usage: u ? { input_tokens: input, output_tokens: n(u.output_tokens) } : null,
  };
}

let binCache: { v: string | null; at: number } | null = null;
/**
 * 게이트웨이에서 claude 실행 파일 — LIVELY_RECALL_CLAUDE_BIN 이 있으면 그것, 없으면 PATH 를 훑는다(5분 기억).
 *  셀프호스트 게이트웨이의 PATH 에는 부팅 때 사용자 몫 폴더(~/.local/bin 등)가 붙는다(boot/user-bin-path).
 */
export function claudeBin(nowMs = Date.now()): string | null {
  const pinned = String(process.env.LIVELY_RECALL_CLAUDE_BIN ?? "").trim();
  if (pinned) return pinned;
  if (binCache && nowMs - binCache.at < 300_000) return binCache.v;
  let found: string | null = null;
  for (const d of String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    const p = path.join(d, "claude");
    try { fs.accessSync(p, fs.constants.X_OK); found = p; break; } catch { /* 다음 폴더 */ }
  }
  binCache = { v: found, at: nowMs };
  return found;
}

/** 살아 있는 의존 — 자격 금고 · 구성원 표. 시험은 ReaderDeps 를 직접 준다. */
export async function liveReaderDeps(): Promise<ReaderDeps> {
  return {
    apiKey: async () => (await import("../ai-runs/live.js")).workspaceApiKey(),
    apiWorkspaceId: async () => (await import("../ai-runs/live.js")).workspaceAnthropicWorkspaceId(),
    memberToken: async (member) => {
      const { getMember } = await import("../org/store/members.js");
      if ((await getMember(member).catch(() => null))?.state !== "active") return null;
      const { getMemberSecret, memberOwner } = await import("../org/credentials/member-secret-store.js");
      const s = await getMemberSecret(memberOwner(member), CLAUDE_TOKEN_KIND, "").catch(() => null);
      const v = s?.secret?.trim();
      return v ? v : null;
    },
    claudeBin: () => claudeBin(),
  };
}
