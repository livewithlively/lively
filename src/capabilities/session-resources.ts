// #6685. 자원 변경은 자기 실행만, 조회한 시도에서 한 번만 허용한다.
// x-lively-session은 세션을 찾는 힌트다. 권한과 노드 위치는 게이트웨이의 행으로 판정한다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http/rest-util.js";
import { getSessionState } from "../sessions/session-state.js";
import { foreignSessionCaller } from "./nested-caller.js";
import { tenantSlug } from "../terminal/catalog.js";
import { ensureSessionContainerViaRelay, sessionEnsureArgv, tmuxInSessionContainer } from "../terminal/session-tmux.js";
import { effectiveSessionMemoryPolicy } from "../sessions/session-memory-policy.js";
import { getRuntimeConfig } from "../org/store/runtime-config.js";
import { inId } from "../agent-runtime/plan.js";
import { itemsPool, one } from "../db/client.js";

const input = {
  action: z.enum(["inspect","resize","release"]),
  version: z.string().regex(/^[a-f0-9]{32}$/).optional().describe("변경·반환할 때 직전 조회의 version을 넣는다."),
  cpus: z.number().finite().min(0.01).max(1024).optional().describe("목표 CPU 코어 수"),
  memMb: z.number().int().min(1).max(1048576).optional().describe("목표 메모리 상한(MiB)"),
};
type Request = z.infer<z.ZodObject<typeof input>>;

async function activeJob(runId: number, prefix: string): Promise<string | null> {
  const row = await one(itemsPool, `SELECT j.session_id FROM org_agent_run r
    JOIN org_agent_run_segment s ON s.run_id=r.id JOIN org_agent_job j ON j.run_segment=s.id
    WHERE r.id=$1 AND r.ended_at IS NULL AND s.state<>'ended' AND j.status='running'
      AND NOT j.cancel_requested AND left(j.mcp_token_hash,12)=$2`, [runId,prefix]);
  return typeof row?.session_id === "string" ? row.session_id : null;
}

type Owner = { owner:string; kind?:string|null; node_id?:string|null; exited_at?:string|null; superseded_by?:string|null };
export async function resourceOwner(user: LivelyUser, ctx: CapabilityCtx | undefined,
  get: (id:string)=>Promise<Owner|null|undefined> = getSessionState, job = activeJob, foreign = foreignSessionCaller) {
  const denied = () => new HttpError(403, "자신이 실행 중인 세션에서만 자원을 조정할 수 있습니다.");
  if (ctx?.nested || user.run?.grant || user.appId || user.appServer) throw denied();
  if (user.run) {
    const id = inId("r", user.run.run);
    const prefix = user.tokenHashPrefix ?? "";
    if (!id || !/^[a-f0-9]{12}$/.test(prefix)) throw denied();
    const sid = await job(id, prefix);
    if (!sid || !/^job-[0-9]+-[0-9a-f]{8}$/.test(sid)) throw denied();
    return sid;
  }
  const sid = ctx?.session ?? "";
  const me = user.userId || user.email;
  if (!me || !/^box-[a-zA-Z0-9_-]{1,60}$/.test(sid)) throw denied();
  const row = await get(sid);
  if (!row || row.owner !== me || row.exited_at || row.superseded_by ||
      (row.kind && row.kind !== "human") || await foreign(sid, ctx)) throw denied();
  return row.node_id ? null : sid;
}

export async function relayResources(argv: string[], sessionId: string, request: Request, limit: number,
  relay = ensureSessionContainerViaRelay) {
  if (request.action !== "inspect" && !request.version) throw new HttpError(400, "먼저 inspect로 자원을 조회하세요.");
  if ((request.action === "resize") !== (request.memMb != null || request.cpus != null)) {
    throw new HttpError(400, "resize에만 CPU나 메모리 목표치를 하나 이상 지정하세요.");
  }
  if (request.memMb && (!(limit > 0) || request.memMb > limit)) return { status:"limit", maxMemMb:limit };
  const reply = await relay(argv, {
    sessionId, osUser:"", cwd:"", memMb:0, memRequestMb:0, tmux:"inside", noCreate:true,
    resources: { action:request.action, version:request.version, cpus:request.cpus, memMb:request.memMb },
  }, { timeoutMs: 30_000 });
  if (reply.created || !reply.resources || typeof reply.resources !== "object") return { status:"unsupported" };
  const report = reply.resources as Record<string,unknown>;
  const ceiling = report.ceiling as {memMb?:number} | undefined;
  if (!ceiling || !Number.isSafeInteger(ceiling.memMb)) return {status:"unsupported"};
  return { ...report, ceiling:{ ...ceiling, memMb: Math.min(limit, ceiling.memMb!) } };
}

export const sessionResourceCapabilities: Capability[] = [{
  name: "session_resources", title: "현재 실행의 자원 조회와 조절",
  description: "현재 실행의 CPU 상한·누적 사용 시간과 메모리 사용량·예약량·상한을 inspect로 조회한다. 필요한 경우에만 version과 목표값으로 resize하고 마치면 release한다. stale이면 다시 조회한다. restart-required는 현재 메모리 상한을 유지했다는 뜻이다. 다음 기동 시 기본 정책을 적용하며 축소 요청은 저장하지 않는다. reconcile-required나 통신 오류가 나면 변경을 반복하지 말고 먼저 조회한다.",
  scope:"memory", mutates:true, input, expose:{mcp:true, rest:false},
  handler: async (request: Request, user: LivelyUser, ctx?: CapabilityCtx) => {
    const id = await resourceOwner(user,ctx);
    const slug = tenantSlug();
    if (!id || !tmuxInSessionContainer(slug)) return {status:"unsupported"};
    const mp = await effectiveSessionMemoryPolicy(() => getRuntimeConfig().then(c => c.session_memory_policy));
    const limit = mp.per_session_max_mb > 0 ? mp.per_session_max_mb : mp.per_session_high_mb;
    try { return await relayResources(sessionEnsureArgv(slug), id, request, limit); }
    catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(503,"실행기의 적용 결과를 확인할 수 없습니다. inspect로 다시 조회하세요.");
    }
  },
}];
