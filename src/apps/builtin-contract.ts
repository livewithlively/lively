// 기본 앱 서버의 규약(#6759) — 타입만. 모든 앱이 쓰는 모양은 public/sdk/lively-server.d.mts 에 있고, 여기에는 게이트웨이 안에서 도는 기본 앱만 쓰는 것을 더한다.
//  앱(apps/builtin/<앱>/server)은 이 파일에서 타입만 가져간다. 실행할 때 쓰는 코어 기능은 lively 손잡이(core-features.ts)로 받는다.
import type { IncomingHttpHeaders } from "node:http";
import type { AppRequest, AppRoute, ServerLively } from "../../public/sdk/lively-server.mjs";
import type { Scope } from "../capabilities/scopes.js";
import type { Capability } from "../capabilities/types.js";
import type { LivelyUser } from "../context.js";
import type { TaskRules } from "../node/task-rules.js";
import type { CronActionRun } from "../scheduler/registry.js";
import type { CoreFeatures } from "./core-features.js";

/**
 * 코어가 앱에 알리고 답을 받는 사건: 이름 → { payload, answer }. 코어는 앱의 이름을 모르고 사건의 이름만 안다.
 *  새 사건은 여기에 적는다 — 코어가 앱에 무엇을 알리는지 한눈에 보이게.
 */
export interface AppEvents {
  /** 외부 앱에서 자료를 모으기 시작했다. via = 수집기로 모으나, 구성원의 AI 로 모으나. 답은 그 자료를 받을 준비를 한 결과이고 수집을 켠 응답에 실린다. */
  "collect.enabled": {
    payload: { app: string; actor: string; source: string; via: "collector" | "member_ai" };
    answer: { key: string | undefined; enabled: boolean; job_plan: object | null } | { key: string | undefined; error: "setup_failed" } | null;
  };
  /** 관리 화면이나 도구로 수집기를 저장했다. */
  "collector.saved": { payload: { preset: string; actor: string }; answer: void };
  /** 올린 파일이 자료가 되었다. */
  "file.ingested": { payload: { uploader: string | null }; answer: void };
  /** 처음 설정에서 카테고리를 정했다. created = 이번에 새로 만든 카테고리가 있다. */
  "welcome.categories": { payload: { actor: string; created: boolean; drawers: Array<{ key: string; name: string }>; cadence: string | null }; answer: void };
  /** 10분마다 워크스페이스를 정비한다. 할 일이 없으면 조회 한두 번으로 끝내야 한다. */
  "workspace.upkeep": { payload: null; answer: void };
  /** 에이전트의 단계가 바뀌었다(일하는 중 · 멈춤 · 물러남 …). */
  "agent.stage": { payload: { agent: string; stage: string }; answer: void };
  /** 이 에이전트가 앱에서 맡은 일. 켜진 일(on)이 있으면 물러나지 못한다. */
  "agent.duties": { payload: { agent: string }; answer: AgentDuty[] };
}
/** 에이전트가 앱에서 맡은 일 하나. on = 지금 돌거나 에이전트가 다시 일하면 돌 일. href = 고치는 화면. */
export interface AgentDuty { key: string; label: string; on: boolean; note?: string; /** 켜져 있지만 멈춰 선 까닭 */ stopped?: string; href?: string }

/**
 * 코어가 앱에 묻는 조회: 이름 → { input, output }. 한 이름에 답하는 앱은 하나다.
 *  앱이 다른 앱을 부르는 기능(app_call)과는 다르다. 그쪽은 동의와 기록을 거치고 agent-runtime/ports.ts 에 등록한다.
 */
export interface AppFunctions {
  /** 파이프라인 현황(org/store/pipeline.ts)에서 증류가 세는 몫. */
  "distill.numbers": { input: null; output: DistillNumbers };
  /** 올린 파일을 받는 켜진 정리에 남은 자료 수(left). 그런 정리가 없으면 left 가 null. */
  "distill.filesBacklog": { input: null; output: { left: number | null } };
  /** 증류 잡을 지금 돌리면 무엇이 나가나. 실행하지 않는다. */
  "distill.runPlan": { input: { action: string; params: Record<string, unknown>; createdBy: string | null }; output: object };
  /** 규칙 칸(org_task.run_rules)이 생기기 전에 접수된 위탁의 규칙 — 표식으로 알아본다. */
  "distill.legacyTaskRules": { input: { marker: string }; output: TaskRules | null };
  /** 대기 중인 자료 처리 업무를 지금도 처음 맡긴 에이전트가 맡는지 확인한다. */
  "distill.stillAssigned": { input: { key: string }; output: boolean };
  /** 이 지식을 다시 읽어 보라는 열린 발견. */
  "knowledge.reviewHints": { input: { name: string }; output: Array<{ kind: string; finding_id: number; detected_at: string }> };
  /** 이 구성원이 암호 관리에서 쓸 수 있는 로그인 가운데 이 https 주소의 것이 있나. 암호 관리를 쓰지 않는 워크스페이스면 null. */
  loginSavedFor: { input: { member: string; url: string }; output: boolean | null };
}
export interface DistillNumbers {
  /** 증류를 맡은 에이전트가 멈춰 있어 자료가 기다린다. */
  held?: true;
  lanes: { configured: number; draft: number; total: number; enabled: number };
  fill: { configured: number; enabled: number; backlog: number; uncovered: number };
  manage: {
    configured: number; enabled: number; open: { total: number; high: number; warn: number; note: number };
    by_kind: Array<{ kind: string; label: string; enabled: boolean; open: number }>;
  };
}

export type EventPayload<K extends keyof AppEvents> = AppEvents[K] extends { payload: infer P } ? P : never;
export type EventAnswer<K extends keyof AppEvents> = AppEvents[K] extends { answer: infer A } ? A : never;
export type FunctionInput<K extends keyof AppFunctions> = AppFunctions[K] extends { input: infer I } ? I : never;
export type FunctionOutput<K extends keyof AppFunctions> = AppFunctions[K] extends { output: infer O } ? O : never;

export type BuiltinLively = ServerLively & CoreFeatures & {
  /** 지금 워크스페이스에서 이 앱이 켜져 있나. */
  isOn(): Promise<boolean>;
};
export interface BuiltinRequest extends AppRequest { readonly user: LivelyUser }

/**
 * 앱을 끄면(org_app.enabled = false) 사건 · 조회 · 정기 작업이 멈춘다. 라우트와 도구는 막지 않는다 — 앱을 끄는 것은 화면과 자동으로 도는 일을 끄는 것이고,
 *  코어에 있던 때도 REST 와 도구는 앱의 켜짐을 보지 않았다. 꺼졌을 때 거절해야 하는 앱은 처리기에서 스스로 본다.
 */
export interface BuiltinAppServer {
  /** 상태를 정하지 않고 던진 오류는 모두 500 이다. 코어 라우터(rest-util wrap)처럼 글을 보고 404 · 400 으로 바꾸지 않는다 — lively.error 로 정한다. */
  readonly routes?: readonly AppRoute<BuiltinRequest>[];
  /** 라우트가 서는 자리. 없으면 /api/ui/app/<앱 id>. 이미 쓰는 주소를 지켜야 하는 앱만 적는다. */
  readonly base?: string;
  /** 라우트를 부를 때 필요한 권한. 없으면 로그인만 본다. */
  readonly scope?: Scope | null;
  /**
   * 게이트웨이가 앱에 주지 않는 x-lively-* 머리글 가운데 이 앱이 받을 것(소문자). 앞단이 확인한 값이 아니다 —
   *  앱이 서명처럼 지어낼 수 없는 것을 스스로 확인할 때만 적는다.
   */
  readonly headers?: readonly `x-lively-${string}`[];
  /** 1MB 를 넘는 JSON 본문을 받는 자리. */
  readonly bodies?: readonly BigBody[];
  /** 도구와 REST. 종전 능력(Capability) 그대로다. 이름이 이미 있으면 부팅이 멈춘다. */
  readonly tools?: readonly Capability[];
  /** 이것이 참인 워크스페이스의 세션에만 이 앱의 MCP 도구를 보인다. 부르지 못하게 하는 것은 도구의 처리기다. */
  readonly toolsOn?: () => Promise<boolean>;
  /** 정기 작업의 종류(org_cron.action) → 처리기. 종류 이름과 화면 글은 scheduler/registry.ts 에 남는다. */
  readonly jobs?: Readonly<Record<string, CronActionRun>>;
  readonly events?: { readonly [K in keyof AppEvents]?: (payload: EventPayload<K>) => Promise<EventAnswer<K>> };
  readonly functions?: { readonly [K in keyof AppFunctions]?: (input: FunctionInput<K>) => Promise<FunctionOutput<K>> };
  /**
   * 꺼져 있어도 받을 사건과 조회의 이름. 다시 켰을 때 이어 가는 데 필요한 준비(설정 행 만들기)와, 앱이 이미 맡긴 일의 안전에 관한 답만 적는다.
   *  AI 를 부르거나 자료를 읽는 일은 적지 않는다.
   */
  readonly whileOff?: ReadonlyArray<keyof AppEvents | keyof AppFunctions>;
  readonly boot?: {
    /** 표 만들기. 워크스페이스 칸(tenant_id)을 붙이기 전에 돈다 — 여기서 만든 표에 그 칸과 격리가 저절로 붙는다. */
    schema?(): Promise<void>;
    /** 데이터 옮기기. 스키마가 모두 선 뒤에 돈다. 여러 번 돌아도 같아야 한다. */
    migrate?(): Promise<void>;
  };
}

export interface BigBody {
  /** base 뒤의 경로. 그 아래 주소까지 덮는다. */
  readonly path: string;
  /** express.json 의 limit 꼴("3mb"). */
  readonly limit: string;
  /** 본문을 읽기 전에 거른다 — 로그인을 보기 전이므로, 거르지 않으면 누구나 큰 본문을 읽힐 수 있다. 거절할 까닭을 주면 401 이다. */
  refuse(req: { method: string; headers: IncomingHttpHeaders }): string | null;
}

export type CreateBuiltinServer = (lively: BuiltinLively) => BuiltinAppServer | Promise<BuiltinAppServer>;
