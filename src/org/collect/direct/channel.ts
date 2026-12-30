// 모델 없이 커넥터 도구를 직접 부르는 수집 러너(#5999) — **통로**의 약속. 새 하네스를 붙일 때 채울 것은 여기 HarnessChannel 하나와
//  로그인 꼴(login.ts) · 부를 수 있는 도구 표(access.ts)뿐이다. 읽는 순서(read-order.ts)는 하네스를 모른다.
//
//  ⚠ 두 통로(Claude Code 제어 요청 · Codex app-server) 모두 CLI 도움말에 없는 내부 길이고 **권한 확인이 없다**. 무엇을 불러도 되는지는 이
//   층이 정하지 않는다 — access.ts 의 관문만이 벽이다. 관문을 거치지 않고 call 을 부르지 않는다.
import type { CollectProvider } from "../run-provider.js";
import { COLLECT_APPS } from "../collect-plan.js";

/** 부르기가 실패한 사유 — 하네스마다 다른 오류를 이 낱말로 접는다. 앞의 여섯은 판 전체가 더 갈 수 없는 사유다(STOPS_RUN). */
export type FailCode =
  /** AI 계정 로그인이 끊겼다(만료 · 폐기 · 로그인 없음). */
  | "login"
  /** 호출 한도 — 물러섰다 다시 해도 풀리지 않았다. */
  | "quota"
  /** 응답의 모양이 우리가 아는 것이 아니다 — 하네스 판이 올라 내부 통로가 바뀌었을 수 있다. */
  | "channel-changed"
  /** 하네스 실행 파일이 없다. */
  | "harness-missing"
  /** 하네스가 도중에 죽었다. */
  | "harness-gone"
  /** 판의 시간 상한. */
  | "deadline"
  /** 그 앱만 다시 로그인해야 한다. */
  | "app-auth"
  /** 그 앱이 그 계정에 연결돼 있지 않다. */
  | "app-missing"
  | "tool-missing" | "bad-args"
  /** 호출 하나가 제때 안 끝났다(앱이 제때 안 붙었다). */
  | "timeout"
  /** 관문이 막았다 — 표에 없거나 «읽기» 표시가 없는 도구. 통로에 닿지 않았다. */
  | "blocked"
  | "other";

/** 판 전체를 멈추는 사유 — 다음 단위를 불러도 같은 결과다. */
export const STOPS_RUN: ReadonlySet<FailCode> = new Set<FailCode>(["login", "quota", "channel-changed", "harness-missing", "harness-gone", "deadline"]);
/** 그 앱만 멈추는 사유. */
export const STOPS_APP: ReadonlySet<FailCode> = new Set<FailCode>(["app-auth", "app-missing"]);

export class ChannelError extends Error {
  constructor(readonly code: FailCode, detail = "") { super(detail ? `${code}: ${detail}` : code); }
}

export interface ChannelApp {
  status: "connected" | "needs-auth" | "pending" | "failed" | "missing";
  /** 그 앱의 도구 전부 · 그 가운데 통로가 «읽기» 로 표시한 것(짧은 이름). */
  tools: ReadonlySet<string>;
  readTools: ReadonlySet<string>;
}

/** 부른 결과 — response 는 종전 훅이 받던 tool_response 와 같은 꼴(hookResponse). error 는 오류 글(메일 주소 · 토큰을 가린 뒤). */
export type CallResult = { ok: true; response: unknown } | { ok: false; code: FailCode; error: string };

export interface HarnessChannel {
  /** 프로세스를 띄우고 인사를 마친다. 못 열면 ChannelError. */
  open(): Promise<void>;
  /** 앱마다 연결 상태와 읽기 도구 — 붙는 중이면 정한 시간까지 기다린다. */
  apps(want: readonly string[]): Promise<Map<string, ChannelApp>>;
  /** 도구 하나를 부른다(앱 키 · 짧은 이름). 던지지 않는다. */
  call(app: string, tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<CallResult>;
  /** 프로세스를 남기지 않고 닫는다. 여러 번 불러도 된다. */
  close(): Promise<void>;
}

/** 통로를 여는 데 드는 것 — 하네스 실행 파일 · 판 안의 임시 홈(로그인 파일이 이미 놓였다) · 작업 폴더. */
export interface ChannelOpts {
  bin: string; home: string; cwd: string;
  /** 오류 글에서 지울 값(빌린 토큰). */
  secrets: readonly string[];
  /** 판의 마감(ms, epoch) — 여는 단계의 기다림도 이 안에서만 한다. */
  deadline: number;
  /** 앱이 붙기를 기다리는 상한(ms) · 여는 단계의 요청 하나의 상한(ms). 시험이 줄여 쓴다. */
  appsWaitMs?: number; openMs?: number;
}

/** 여는 단계의 기다림 하나 — 정한 상한과 판의 남은 시간 가운데 짧은 쪽. 남은 시간이 없으면 던진다. */
export function openWait(o: Pick<ChannelOpts, "deadline">, ms: number): { ms: number; timeout: "deadline" | "timeout" } {
  const left = o.deadline - Date.now();
  if (left <= 0) throw new ChannelError("deadline");
  return { ms: Math.min(left, ms), timeout: left <= ms ? "deadline" : "timeout" };
}

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 원문 기록의 도구 이름 — Claude 는 종전 훅이 적던 이름 그대로(저장 단계가 이 이름으로 푼다). ChatGPT 는 Codex 의 서버 · 도구 이름. */
export function captureToolName(provider: CollectProvider, app: string, tool: string): string {
  return provider === "claude" ? `mcp__claude_ai_${String(COLLECT_APPS.claude[app]).replace(/ /g, "_")}__${tool}` : `mcp__codex_apps__${app}.${tool}`;
}

/** 도구 설명의 «읽기» 표시 — MCP 표준 이름(readOnlyHint)과 Claude 가 줄여 주는 이름(readOnly). 정확히 true 일 때만이다. */
export const markedReadOnly = (annotations: unknown): boolean =>
  isRec(annotations) && (annotations.readOnlyHint === true || annotations.readOnly === true);

/** 오류 글에서 남기면 안 되는 것 — 빌린 토큰 · 토큰 모양 · 메일 주소. */
export function maskError(text: unknown, secrets: readonly string[] = []): string {
  let s = String(text ?? "");
  for (const v of secrets) if (v) s = s.split(v).join("<token>");
  return s.replace(/[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g, "<email>")
    .replace(/\b(?:sk-|eyJ|xox[a-z]-|ya29\.|gh[a-z]_)[\w.-]{6,}/g, "<token>").replace(/[A-Za-z0-9_-]{40,}/g, "<token>").slice(0, 500);
}

/** 글의 첫머리가 오류 문구의 꼴인가 — 결과로 온 글(메일 · 대화에 남이 쓴 «429»)을 오류로 읽지 않게, 첫머리만 본다. */
const ERROR_HEAD = /^\s*(?:error\b|execution_failed\b|(?:mcp|api|http|tool)\b.{0,20}\berror\b|http status\b|\w{0,20}error:)/i;
const OVERSIZE_NOTICE = /^\s*Error: result\s+\([^)]+\)\s+exceeds maximum allowed tokens\b/i;
export const OVERSIZE_RESULT = "result-too-large";
/** 짧은 글이 한도에 걸렸다는 말인가. */
export const saysQuota = (s: string): boolean => /rate.?limit|too many requests|\b429\b|quota.{0,20}exceeded|usage limit|resource_exhausted/i.test(s);

/**
 * 오류 글 → 사유. 앱의 로그인과 AI 계정의 로그인을 가른다: 판을 멈추는 «login» 은 문구가 AI 계정을 가리킬 때만이고, 그 밖의 인증 실패는
 *  그 앱의 일이다(다른 앱은 계속 읽는다).
 */
export function classifyError(text: string): FailCode {
  if (/please run \/login|not logged in|oauth (?:access )?token (?:has )?(?:been )?(?:revoked|expired)|refresh token|sign in again|signed in to another account|authentication_error/i.test(text)) return "login";
  if (saysQuota(text)) return "quota";
  if (/requires? (?:re-?)?authenti|needs.auth|re-?authenticate|reconnect|invalid_auth|not_authed|token_(?:revoked|expired)|account_inactive|unauthorized|\b401\b/i.test(text)) return "app-auth";
  if (/(?:unknown|no such|unrecognized) tool|tool\b.{0,80}\bnot found|no tool (?:named|called)/i.test(text)) return "tool-missing";
  if (/invalid.{0,3}(?:arguments?|params?|input|request parameters)|validation error|-32602|unrecognized key|missing required/i.test(text)) return "bad-args";
  if (/time[ds]?.?out/i.test(text)) return "timeout";
  return "other";
}

const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.flatMap((b) => (isRec(b) && typeof b.text === "string" ? [b.text] : [])).join("\n") : "";

/**
 * MCP 결과({content, structuredContent}) → 종전 훅이 받던 tool_response 의 꼴. 저장 단계(connector-parse)는 «글 하나 = JSON» 을 읽는다.
 *  · content 의 글이 JSON 객체면 그대로(슬랙 · 노션 · Claude 지메일) · 아니고 structuredContent 가 있으면 그 JSON 글(ChatGPT — content 에는
 *    짧은 안내 한 줄뿐이다) · 둘 다 아니면 글 그대로.
 */
function decodeContent(r: { structuredContent?: unknown }, text: string): { json: Record<string, unknown> | null; response: unknown } {
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { /* 글이다 */ }
  if (!isRec(json) && isRec(r.structuredContent)) return { json: r.structuredContent, response: JSON.stringify(r.structuredContent) };
  return { json: isRec(json) ? json : null, response: [{ type: "text", text }] };
}

export const hookResponse = (r: { content?: unknown; structuredContent?: unknown }): unknown => decodeContent(r, textOf(r.content)).response;

/** MCP 결과 하나 → CallResult. 두 통로가 같은 꼴을 준다. 글도 구조도 없으면 우리가 아는 모양이 아니다. */
export function callResultOf(r: unknown, secrets: readonly string[]): CallResult {
  if (!isRec(r) || !(typeof r.content === "string" || Array.isArray(r.content) || isRec(r.structuredContent))) {
    return { ok: false, code: "channel-changed", error: "도구 결과의 모양이 다르다" };
  }
  const text = textOf(r.content);
  if (r.isError === true) return failed(text || JSON.stringify(r.structuredContent ?? ""), secrets);
  const { json, response } = decodeContent(r, text);
  if (json?.error) return failed(typeof json.error === "string" ? json.error : JSON.stringify(json.error), secrets);
  if (!json && ERROR_HEAD.test(text)) {
    //  저장 단계가 구간을 줄일 수 있도록 형식 오류 표식만 보낸다. 안내에 딸린 경로와 글은 통로에 둔다.
    if (OVERSIZE_NOTICE.test(text)) return { ok: true, response: OVERSIZE_RESULT };
    return failed(text, secrets);
  }
  return { ok: true, response };
}

export function failed(text: string, secrets: readonly string[]): CallResult {
  const error = maskError(text, secrets);
  return { ok: false, code: classifyError(error), error };
}
