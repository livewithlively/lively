// 에이전트 기록(#5827)의 능력 — 목적 · 지표 · 결정 · 믿음 · 원칙 · 검토를 읽고 쓰는 도구(MCP)와 REST.
//  정의(이름 · 설명 · 입력 · 경로)는 record-spec.ts, 구현은 v6/record(행위 하나 = 호출 하나 = 트랜잭션 하나), 신원 판정은 record-identity.ts.
//  이 파일은 그 셋을 능력 꼴로 잇기만 한다.
//   · MCP — 사람이 화면에서만 쓰는 것(face 'human')은 싣지 않는다. 정의에 없는 입력은 거절한다(strictInput).
//   · REST — 같은 구현을 탄다. 사람의 화면에서 온 요청이 아니면 세션의 AI 가 부른 것과 같게 다룬다(판정 · 확정이 막힌다 — record-identity.ts).
import type express from "express";
import type { ZodTypeAny } from "zod";
import type { Capability, CapabilityCtx, RestMount } from "./types.js";
import type { LivelyUser } from "../context.js";
import { permits } from "../auth/permissions.js";
import { HttpError } from "./rest-util.js";
import { addRecordSpecs, RECORD_MCP_TOOL_NAMES, RECORD_TOOL_SPECS, type RecordToolSpec } from "./record-spec.js";
import { addToolGate } from "../mcp/mcp-surface.js";
import { recordCtxOf } from "./record-identity.js";
import { memoryScopeOf, opinionsToAnswer } from "./knowledge/memory.js";
import { call, allowInputs } from "../v6/record/index.js";
import { addRecordTables, recordDefinition, type Def } from "../v6/record/service.js";
import { dataPolicy } from "../db/app-data.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";
import { ANSWER_OPINION } from "../v6/record/run-instructions.js";

type Kind = "number" | "boolean" | "string" | "array" | "object";
/** zod 타입 → REST 가 글자로 받은 값을 무엇으로 읽을지(선택 · 설명 래핑은 벗긴다). */
function kindOf(zt: ZodTypeAny): Kind {
  let def = (zt as { _def?: { typeName?: string; innerType?: ZodTypeAny } })._def;
  while (def && (def.typeName === "ZodOptional" || def.typeName === "ZodNullable" || def.typeName === "ZodDefault") && def.innerType) {
    def = (def.innerType as { _def?: { typeName?: string; innerType?: ZodTypeAny } })._def;
  }
  switch (def?.typeName) {
    case "ZodNumber": return "number";
    case "ZodBoolean": return "boolean";
    case "ZodArray": return "array";
    case "ZodObject": return "object";
    default: return "string";
  }
}

function coerce(kind: Kind, v: unknown, name: string): unknown {
  if (kind === "number") {
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n)) throw new HttpError(400, `${name} 은(는) 수 형식이어야 합니다`);
    return n;
  }
  if (kind === "boolean") {
    if (v === true || v === "true" || v === "1") return true;
    if (v === false || v === "false" || v === "0") return false;
    throw new HttpError(400, `${name} 은(는) true · false 형식이어야 합니다`);
  }
  if (kind === "array" && !Array.isArray(v)) throw new HttpError(400, `${name} 은(는) 목록 형식이어야 합니다`);
  if (kind === "object" && (typeof v !== "object" || Array.isArray(v))) throw new HttpError(400, `${name} 은(는) 객체 형식이어야 합니다`);
  if (kind === "string" && typeof v !== "string") return String(v);
  return v;
}

/** REST 요청 → 입력. 경로의 이름은 입력 이름과 같다(record-spec.ts). 정의에 없는 이름은 거절한다 — MCP 의 strictInput 과 같은 판정. */
function restParse(spec: RecordToolSpec): RestMount["parse"] {
  const keys = Object.keys(spec.input);
  const kinds = new Map(keys.map((k) => [k, kindOf(spec.input[k])]));
  const fromBody = spec.rest?.method === "POST";
  return (req: express.Request) => {
    const bag: Record<string, unknown> = { ...((fromBody ? req.body : req.query) ?? {}), ...(req.params ?? {}) };
    const unknown = Object.keys(bag).filter((k) => !kinds.has(k));
    if (unknown.length) throw new HttpError(400, `모르는 입력: ${unknown.join(", ")} — ${spec.name} 이(가) 받는 입력 형식: ${keys.join(", ")}`);
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      const v = bag[k];
      if (v === undefined || v === null || v === "") continue;
      out[k] = coerce(kinds.get(k) as Kind, v, k);
    }
    return out;
  };
}

/**
 * 기록의 길에 들어서기 전에 본다 — 스위치가 꺼진 워크스페이스에서 기록은 없는 주소다(404). 세션의 도구 목록에서 빼는 것(boot/mcp-transport)은 보이는 것이고, 경계는 여기다:
 *  켜져 있을 때 붙은 세션이 꺼진 뒤에 부르거나, REST 로 곧장 부르거나, 앱이 능력을 부르는 길이 모두 이 핸들러를 지난다. 스위치를 읽지 못하면 던진다(500).
 */
async function requireAgentRecord(): Promise<void> {
  if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } });
}

function capOf(spec: RecordToolSpec): Capability {
  //  구현이 받는 입력의 이름을 정의에서 채운다 — 서버 안에서 직접 부르는 길(정기 작업 · 시험)도 같은 거절을 탄다.
  allowInputs(spec.tool, Object.keys(spec.input));
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    scope: spec.admin ? "admin" : "memory",
    mutates: spec.kind === "write",
    input: spec.input,
    strictInput: true,
    gate: requireAgentRecord,   // REST 는 입력을 읽기 전에 — 꺼진 워크스페이스에서는 입력이 무엇이든 404. 핸들러의 같은 판정이 경계다(MCP · 앱이 부르는 길).
    expose: {
      mcp: spec.face === "mcp",
      rest: spec.rest ? [{ method: spec.rest.method, paths: [spec.rest.path], parse: restParse(spec) }] : false,
    },
    handler: Object.keys(spec.input).length
      ? async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
        await requireAgentRecord();
        const actor = await recordCtxOf(user, ctx, {
          askedAgent: input?.agent, withSessionReads: spec.tool === "decision_record" && input?.state === "final",
          withStartText: spec.tool === "agent_brief",
        });
        if (["plan_cycle_set", "plan_item_set", "plan_item_link"].includes(spec.tool)) {
          if (!permits(user, "memory", { perm: "content", level: "write" }))
            throw new HttpError(403, "계획을 고치려면 내용 편집 권한이 필요합니다.");
          // 담당 없는 앱에는 제안을 쓸 주체도 없다. 구성원 번호만 넘기면 계획 서비스가
          // 사람의 직접 편집으로 기록하므로 이 경계에서 막는다. 앱의 담당에게 구성원의 계획 관리 권한을 주지 않는다.
          if (user.appId || user.appServer) {
            if (!actor.agent) throw new HttpError(403, "앱에서 계획을 편집하려면 담당 에이전트로 요청해 주세요.");
          } else if (actor.member) actor.can_manage_plan = true;
        }
        if (["agent_handover","agent_retirement","agent_connection_set"].includes(spec.tool)) {
          if (user.appId || user.appServer || user.appAddress || user.toolCeiling != null || actor.surface !== "web")
            throw new HttpError(403, "사람이 화면에서 연결을 확인해 주세요.");
          if (!permits(user, "memory", { perm: "pipeline", level: spec.tool === "agent_retirement" ? "read" : "write" }))
            throw new HttpError(403, "이 연결을 확인하거나 바꿀 권한이 없습니다.");
        }
        if (!actor.agent && ["agent_trigger_preview","agent_trigger_set"].includes(spec.tool) && String(input?.trigger).startsWith("slack:")
          && !permits(user, "memory", { perm: "pipeline", level: spec.kind }))
          throw new HttpError(403, "이 연결을 확인하거나 바꿀 권한이 없습니다.");
        //  고정 기억은 본인의 독립 실행에만 싣는다(대화 상대의 개인 기억은 시작 글이 따로 싣는다).
        if (user.run && (spec.tool === "agent_brief" || (spec.tool === "decision_record" && input?.state === "final"))) {
          const memory = await memoryScopeOf(user, ctx);
          if (memory && !memory.personal) actor.memory = memory;
        }
        const out = await call(spec.tool, actor, input ?? {});
        //  답하는 법은 시작 글에 이미 있으면 건수만 준다.
        const opinions = spec.tool === "agent_brief" ? await opinionsToAnswer(user, ctx) : 0;
        if (opinions) return { ...(out as object), memory_feedback: { unanswered: opinions, ...(actor.start_text?.includes(ANSWER_OPINION) ? {} : { next: ANSWER_OPINION }) } };
        if (spec.tool === "agent_triggers" && !permits(user, "memory", { perm: "pipeline", level: "read" }))
          //  에이전트는 자기에게 배정된 슬랙 호출만 받는다. 사람에게는 다리를 볼 권한이 있을 때 보인다.
          return { ...(out as object), ...(actor.agent ? {} : { slack: [] }), connections: [],connection_revision:undefined };
        //  맡은 업무의 이름에는 채널 이름이 들어 있다 — 그 업무의 목록을 볼 수 없는 사람(게스트)에게는 싣지 않는다(#6744).
        return spec.tool === "agent_overview" && !permits(user, "memory", { perm: "pipeline", level: "read" }) ? { ...(out as object), duties: [] } : out;
      }
      //  입력이 없는 도구(agent_list) — 입력을 읽지 않는 핸들러를 따로 둔다(빈 스키마의 도구가 입력을 쓰면 mcp-input-schema.test 의 R1 이 «전 필드가 버려진다» 로 읽는다).
      : async (_input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => { await requireAgentRecord(); return call(spec.tool, await recordCtxOf(user, ctx), {}); },
  };
}

export const recordCapabilities: Capability[] = RECORD_TOOL_SPECS.map(capOf);

//  세션에 싣는 기록 도구는 에이전트 기록이 켜진 워크스페이스에만 있다 — 세션의 도구 목록과 보여 주는 목록(관리 화면의 도구 · 자동 승인)이 이 묶음을 읽는다(mcp/mcp-surface).
//   등록부가 뜨면(= 도구 후보가 생기면) 이 모듈도 떠 있으므로, 후보가 있는 곳에는 늘 이 묶음이 걸려 있다.
addToolGate([...RECORD_MCP_TOOL_NAMES], agentRecordEnabled);

/**
 * 앱이 제 도구를 기록 도구로 얹는다(#6760) — 정의 · 구현 · 표. 얹은 도구는 기록 도구와 똑같이 돈다: 호출 하나가 트랜잭션 하나, 재시도 열쇠, 멈춘 에이전트의 거절,
 *  모르는 입력의 거절. 돌려준 능력은 앱의 tools 에 싣는다. 세션에는 에이전트 기록이 켜져 있고 앱의 toolsOn 도 참일 때 보인다. 주소(REST)는 에이전트 기록의 스위치를 따른다.
 */
export function addRecordTools(owner: string, app: { specs: readonly RecordToolSpec[]; tables: readonly string[]; register(def: Def): void }): Capability[] {
  for (const table of app.tables) {
    const policy = dataPolicy(table);
    if (!owner || policy?.owner !== owner || policy.storage !== "public")
      throw new Error("앱에 등록되지 않은 기록 표입니다. " + table);
  }
  if (!owner) throw new Error("기록 도구를 등록할 앱이 없습니다.");
  addRecordSpecs(app.specs);
  addToolGate(app.specs.filter((x) => x.face === "mcp").map((x) => x.name), agentRecordEnabled);
  addRecordTables(app.tables);
  app.register(recordDefinition(owner));
  return app.specs.map(capOf);
}
