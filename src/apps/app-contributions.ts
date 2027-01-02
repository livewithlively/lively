// 설치와 속성 조회가 같은 선언을 읽는다. 이 선언은 코드를 실행하거나 권한을 부여하지 않는다.
// 스킬, 설치 도구, 하위 에이전트, 안내문 등 기존 필드는 계속 각 필드가 원본이다.
import { createHash } from "node:crypto";
import { z } from "zod";
import { HttpError } from "../http-error.js";
import { meetsVersion } from "./package-version.js";
import { isValidCron } from "../scheduler/cron-expr.js";
import { DUTY_KEY, ROUTINES_MAX, ROUTINE_TASK_MAX, ROUTINE_TITLE_MAX, DUTY_TRIGGERS_MAX } from "../agent-runtime/duty-format.js";
export { meetsVersion } from "./package-version.js";

const entry = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  title: z.string().trim().min(1).max(160),
}).strict();
// 점은 사건 이름 안의 구분자다. 호출할 앱은 발행자의 검증된 신원으로 따로 결정한다.
const signalKey = z.string().max(64).regex(/^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*$/);
const entries = z.array(entry.extend({ key: signalKey })).max(128)
  .refine(xs => new Set(xs.map(x => x.key)).size === xs.length, "제공 이름이 중복되었습니다.");
const duties = z.array(entry.extend({
  key:z.string().regex(DUTY_KEY), title:z.string().trim().min(1).max(ROUTINE_TITLE_MAX),
  task: z.string().trim().min(1).max(ROUTINE_TASK_MAX), cron: z.string().trim().min(1).max(128).refine(isValidCron).optional(),
})).max(ROUTINES_MAX).refine(xs => new Set(xs.map(x => x.key)).size === xs.length, "추천한 업무가 중복되었습니다.");
const subscriptions = z.array(z.object({
  kind: z.enum(["event", "request"]), name: signalKey, duty: entry.shape.key,
}).strict()).max(64).refine(xs => new Set(xs.map(x => [x.kind, x.name, x.duty].join("/"))).size === xs.length,
  "추천한 구독이 중복되었습니다.");
// permissions는 추천을 검토하는 사람에게 보일 사용 도구 이름이다. 앱의 승인이나 실행 권한에 합치지 않는다.
const recommendations = z.array(entry.extend({
  role: z.string().trim().min(1).max(4000),
  duties: duties.optional(), subscriptions: subscriptions.optional(),
  permissions: z.array(z.string().regex(/^[a-z][a-z0-9_:-]{0,127}$/)).max(128)
    .refine(xs => new Set(xs).size === xs.length, "추천한 사용 권한이 중복되었습니다.").optional(),
})).max(16).refine(a => new Set(a.map(r => r.key)).size === a.length, "추천한 담당 이름이 중복되었습니다.");
// 코드를 전달하지 않는다. 관리자가 앱 전용으로 등록한 한 판만 가리킬 수 있다.
const hookReferences = z.array(entry.extend({
  key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  version: z.number().int().min(1).max(2147483647),
  content_hash: z.string().regex(/^[0-9a-f]{64}$/),
}).strict()).max(64).refine(xs => new Set(xs.map(x => x.key)).size === xs.length, "같은 훅을 두 번 지정했습니다.");
export const providesSchema = z.object({
  agents: recommendations.optional(),
  hooks: hookReferences.optional(),
  events: entries.optional(),
  requests: entries.optional(),
}).strict().superRefine((provided, ctx) => {
  for (const [i, agent] of (provided.agents ?? []).entries()) {
    const byDuty=new Map<string,number>();
    for (const [j, sub] of (agent.subscriptions ?? []).entries()) {
      const count=(byDuty.get(sub.duty) ?? 0)+1;
      byDuty.set(sub.duty,count);
      if (count>DUTY_TRIGGERS_MAX) ctx.addIssue({code:z.ZodIssueCode.custom,path:["agents",i,"subscriptions",j],
        message:`한 업무에 추천할 호출은 ${DUTY_TRIGGERS_MAX}개까지입니다.`});
      const names = sub.kind === "event" ? provided.events : provided.requests;
      if (!names?.some(s => s.key === sub.name) || !agent.duties?.some(d => d.key === sub.duty)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["agents", i, "subscriptions", j],
          message: "담당의 업무와 이 앱이 제공하는 사건 또는 요청을 지정해 주세요." });
      }
    }
  }
});
// 호환 판은 배포판 숫자 3개로만 정한다. 이미 설치한 시험판은 같은 번호의 배포판보다 낮다.
const dependency = z.object({
  app: z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}$/),
  min_version: z.string().regex(/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/).optional(),
}).strict();
export const dependenciesSchema = z.array(dependency).max(64)
  .refine(xs => new Set(xs.map(x => x.app)).size === xs.length, "같은 앱이 여러 번 지정되었습니다.");

// 기본 앱과 사용자가 설치한 앱이 동일한 형식으로 담당을 제안한다. 설치 시에는 제안만 읽는다.
export function agentRecommendations(app: { id: string; version: string; installed_at: string; manifest: unknown }) {
  const p = providesSchema.safeParse((app.manifest as {provides?: unknown} | null)?.provides);
  if (!p.success || !p.data.agents?.length) return [];
  const revision = createHash("sha256").update(JSON.stringify([app.id, app.installed_at, app.version, p.data.agents])).digest("hex").slice(0, 32);
  const title = (s: { kind: string; name: string }) => (s.kind === "event" ? p.data.events : p.data.requests)?.find(x => x.key === s.name)?.title;
  return p.data.agents.map(({ subscriptions: subs, ...offer }) => ({ ...offer, app: app.id, revision,
    // 검토하는 사람에게는 사건의 내부 이름 대신 앱이 선언한 이름을 보인다.
    ...(subs ? { subscriptions: subs.map((s): typeof s & { title?: string } => ({ ...s, title: title(s) })) } : {}) }));
}

export function resolveDeclarations(manifest: unknown) {
  const m = (manifest ?? {}) as { provides?: unknown; dependencies?: unknown };
  const p = providesSchema.safeParse(m.provides), d = dependenciesSchema.safeParse(m.dependencies);
  return {
    hooks: p.success ? p.data.hooks ?? [] : [],
    events: p.success ? p.data.events ?? [] : [],
    requests: p.success ? p.data.requests ?? [] : [],
    dependencies: d.success ? d.data : [],
  };
}

/** 조회는 과거의 잘못된 선언을 숨기지만 설치·활성화는 의존 조건을 무시하지 않는다. */
export function requiredApps(manifest: unknown) {
  const raw = (manifest as { dependencies?: unknown } | null)?.dependencies;
  if (raw === undefined) return [];
  const dependencies = dependenciesSchema.safeParse(raw);
  if (!dependencies.success) throw new HttpError(409, "필요한 앱의 의존 관계 선언을 확인해 주세요.");
  return dependencies.data;
}

type Dependencies = z.infer<typeof dependenciesSchema>;
type Installed = { id: string; version: string; status: string; enabled: boolean; manifest: unknown };

export function validateDependencies(next: { id: string; dependencies?: Dependencies }, available: readonly Installed[]): void {
  const rows = new Map(available.map(row => [row.id, row]));
  const path = new Set<string>(), checked = new Set<string>();
  function visit(id: string, deps: Dependencies) {
    path.add(id);
    for (const d of deps) {
      if (path.has(d.app)) throw new HttpError(409, "필요한 앱을 따라가면 같은 앱으로 돌아옵니다. 순환 관계를 풀어 주세요.");
      const current = rows.get(d.app);
      if (!current || !current.enabled || current.status !== "active" || !meetsVersion(current.version, d.min_version)) {
        // 볼 수 없는 앱의 설치 상태나 간접 의존성의 이름을 공개하지 않는다.
        const hint = id === next.id ? " (" + d.app + (d.min_version ? " " + d.min_version + " 이상" : "") + ")" : "";
        throw new HttpError(409, "필요한 앱을 사용할 수 없습니다" + hint + ". 설치 여부, 버전과 사용 설정을 확인해 주세요.");
      }
      if (!checked.has(current.id)) visit(current.id, requiredApps(current.manifest));
    }
    path.delete(id);
    checked.add(id);
  }
  visit(next.id, requiredApps(next));
}

// ① 사용자에게 같은 판으로 공개한 앱 안에서만 역방향 의존 경로를 찾는다.
// ② 두 경로로 연결돼 있거나 이전 데이터에 순환이 있어도 앱 하나를 한 번만 센다.
export function dependingApps<T extends {id:string;version:string;enabled:boolean;status:string;manifest:unknown}>(root:string,rows:readonly T[]):T[] {
  const open=new Map(rows.filter(row=>row.enabled && row.status==="active").map(row=>[row.id,row]));
  if(!open.has(root)) return [];
  const reverse=new Map<string,T[]>();
  for (const row of open.values()) {
    for(const dep of resolveDeclarations(row.manifest).dependencies) {
      const installed=open.get(dep.app);
      if(!installed || !meetsVersion(installed.version,dep.min_version)) continue;
      const children=reverse.get(dep.app)??[];
      children.push(row);
      reverse.set(dep.app,children);
    }
  }
  const visited=new Set([root]),result:T[]=[];
  for (const id of visited) {
    for (const row of reverse.get(id)??[]) {
      if(visited.has(row.id)) continue;
      visited.add(row.id);
      result.push(row);
    }
  }
  return result;
}
