// 러너의 일감과 출력(#5999) — 띄우는 쪽(게이트웨이)과 러너가 함께 쓰는 약속. **순수**.
//   일감: 러너 파일 옆의 job.json — directJob 으로 만들고 readDirectJob 으로 읽는다.
//   출력: 표준출력에 한 줄짜리 JSON. 우리 줄은 type 이 lively_collect 다 — 다른 프로그램이 같은 출력에 제 줄을 덧붙여도 된다.
import type { CaptureFile } from "../connector-parse.js";
import { planAppsOk, validUnitRef, type CollectPlan } from "../collect-plan.js";
import { MAIL_APPS } from "../connector-names.js";
import { planProviderOf, type CollectProvider } from "../run-provider.js";
import type { StopCode } from "./access.js";

export interface DirectJob {
  v: 1;
  /** 실행 기록(collect_run.plan)에 남는 계획 그대로 — 제공자도 이 안에 있다(없으면 claude). 저장 단계가 같은 계획으로 푼다. */
  plan: CollectPlan;
  /** 그 사람의 라이블리 계정 이메일(소문자) — 메일 앱은 이 메일함만 읽는다. 메일을 안 읽는 판이면 null. */
  mailbox: string | null;
  /** 러너가 스스로 멈추는 시간(초) — 자리의 상한보다 짧게 준다(요약을 쓸 몫). */
  timeoutSec: number;
}

const MAIL = /^[^@\s]+@[^@\s]+$/;
const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 일감을 만든다 — 그 제공자가 읽을 줄 모르는 앱 · 읽을 것이 없는 계획 · 메일함을 모르는 메일 판이면 던진다(띄우기 전에 안다). */
export function directJob(o: { plan: CollectPlan; mailbox?: string | null; timeoutSec?: number | null }): DirectJob {
  const { plan } = o;
  const provider = planProviderOf(plan);
  if (!provider || (plan.mode !== "listing" && plan.mode !== "collect")) throw new Error("일감: 계획의 종류나 제공자를 모른다");
  if (plan.mode === "collect" && !plan.units?.length) throw new Error("일감: 읽을 단위가 없다");
  if (!planAppsOk(provider, plan) || (plan.units ?? []).some((u) => !validUnitRef(u.app, u.ref))) throw new Error(`일감: ${provider} 로 읽을 줄 모르는 앱이나 단위가 있다`);
  const mailbox = String(o.mailbox ?? "").trim().toLowerCase() || null;
  if (jobApps(plan).some((a) => MAIL_APPS.has(a)) && !(mailbox && MAIL.test(mailbox))) throw new Error("일감: 메일함 주소를 모른다");
  const t = Number(o.timeoutSec);
  return { v: 1, plan, mailbox, timeoutSec: Number.isFinite(t) && t > 0 ? Math.min(3600, Math.max(30, Math.floor(t))) : 600 };
}

/** job.json 의 글 → 일감. 만드는 쪽과 같은 검사를 다시 지난다(모양이 다르면 던진다). */
export function readDirectJob(text: string): DirectJob {
  const j: unknown = JSON.parse(text);
  if (!isRec(j) || j.v !== 1 || !isRec(j.plan)) throw new Error("일감: 모양이 다르다");
  return directJob({ plan: j.plan as unknown as CollectPlan, mailbox: j.mailbox as string | null, timeoutSec: j.timeoutSec as number });
}

/** 계획이 쓰는 앱(차례대로 한 번씩). */
export const jobApps = (plan: CollectPlan): string[] =>
  plan.mode === "listing" ? [String(plan.app)] : [...new Set((plan.units ?? []).map((u) => u.app))];

// ── 출력 ─────────────────────────────────────────────────────────────────────

const TYPE = "lively_collect";

export interface CaptureLine { type: typeof TYPE; v: 1; kind: "capture"; file: CaptureFile }

export interface SummaryLine {
  type: typeof TYPE; v: 1; kind: "summary";
  provider: CollectProvider | null;
  /** 수집 계획을 끝까지 훑고 주 읽기를 한 번 이상 성공했나. 목록은 필수 목록을 한 번 이상 읽어야 한다. */
  done: boolean;
  /** 멈춘 사유 · 끝까지 갔어도 못 읽은 앱이 있으면 그 첫 사유 · 없으면 null. */
  code: StopCode | null;
  apps: Array<{ app: string; status: string; code: StopCode | null }>;
  /** 통로에 닿은 호출 수(다시 한 것 포함) · 다시 한 수 · 실패로 끝난 부르기 수와 사유별 수. */
  calls: number; retried: number; failed: number; failures: Record<string, number>;
  /** 낸 원문 줄 수 — 받은 수와 다르면 출력이 잘린 것이다. */
  captures: number;
  ms: number;
}

export const captureLine = (file: CaptureFile): string => JSON.stringify({ type: TYPE, v: 1, kind: "capture", file } satisfies CaptureLine);
export const summaryLine = (s: Omit<SummaryLine, "type" | "v" | "kind">): string => JSON.stringify({ type: TYPE, v: 1, kind: "summary", ...s } satisfies SummaryLine);

export interface DirectOutput {
  files: CaptureFile[];
  /** 없으면 러너가 끝까지 못 갔다(죽음 · 강제 종료 · 잘림). */
  summary: SummaryLine | null;
  /** 원문을 다 받지 못했을 수 있다(요약이 없거나 수가 다르다) — 저장 단계(ingestRun)의 truncated 로 그대로 넘긴다. */
  truncated: boolean;
}

/** 러너의 표준출력 → 원문들과 요약. 남의 줄 · 깨진 줄 · 잘린 마지막 줄은 건너뛴다. `ingestRun({ member, plan, ...여기의 files · truncated })` 로 잇는다. */
export function readDirectOutput(stdout: string): DirectOutput {
  const files: CaptureFile[] = [];
  let summary: SummaryLine | null = null;
  for (const line of String(stdout ?? "").split("\n")) {
    if (!line.includes(`"${TYPE}"`)) continue;
    let j: unknown;
    try { j = JSON.parse(line); } catch { continue; }
    if (!isRec(j) || j.type !== TYPE || j.v !== 1) continue;
    if (j.kind === "capture" && isRec(j.file)) files.push(j.file as CaptureFile);
    else if (j.kind === "summary") summary = j as unknown as SummaryLine;
  }
  return { files, summary, truncated: !summary || summary.captures !== files.length };
}
