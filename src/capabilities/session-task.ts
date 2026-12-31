// 세션이 **자기 태스크**를 다루는 표면 — `session_task` (#4084).
//
//  세션 = 태스크(v6/session-task.ts): 프로젝트 안의 세션은 태스크 하나를 맡는다. 그 태스크의 관리(완료 처리·되열기)는
//  세션 안에서 자연스럽게 일어나야 하는데, 모델에게 태스크 번호를 기억하라고 하면 긴 세션·컨텍스트 압축에서 잃는다.
//  그래서 session_rename·session_set_project 와 **같은 규약**으로 id 없이 부른다 — 기본값 = 이 요청을 보낸 세션 자신
//  (게이트웨이가 접속 헤더 x-lively-session 으로 식별). 번호를 몰라도 «이 세션의 태스크»가 곧 대상이다.
//
//  맡은 태스크가 아직 없으면(이 기능 전에 이름을 지은 세션 · 다른 프로젝트로 옮겨진 세션) **이 세션 이름으로 만든다** —
//   이름짓기와 같은 규칙(ensureSessionTask)이라 두 입구가 같은 태스크를 낸다. 이름이 아직 없으면(세션 id 그대로) 만들지
//   않고 task:null 로 돌려준다 — 태스크 이름이 될 재료가 없다.
//
//  ⚠ session_rename 과 마찬가지로 실패를 만들지 않는다 — 소속 없음·태스크 없음은 에러가 아니라 task:null 이다.
//   막는 건 신원 문제뿐이다(세션을 특정 못 함 400).
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http/rest-util.js";
import { requireTaskWrite, sessionTaskAccess } from "../v6/session-task-access.js";
import { foreignSessionCaller } from "./nested-caller.js";   // #6123
import { ensureSessionTask, sessionTaskList, sessionTaskOf, setSessionTaskStatus, type SessionTask } from "../v6/session-task.js";

const idOf = (u: LivelyUser): string => u.userId || u.email || "";

const sessionTaskInput = {
  status: z.enum(["in_progress", "done"]).optional().describe(
    "바꿀 상태. 생략하면 조회만 한다. done = 이 세션이 요청받은 일을 끝냈다(검증까지) · in_progress = 같은 세션에서 후속 작업을 시작했다"),
  reason: z.string().max(1000).optional().describe(
    "done 으로 닫을 때 무엇을 끝냈는지 한두 문장(예: 'MR !123 머지, CI 그린 확인'). ClickUp 에 미러된 태스크면 코멘트로 남는다. 생략하면 어느 세션이 끝냈다고 보고했는지만 남는다"),
  session_id: z.string().max(128).optional().describe("대상 세션 id — 보통 생략한다(기본 = 이 요청을 보낸 세션 자신). 남의 세션의 태스크는 다룰 수 없다"),
  only_existing: z.boolean().optional().describe("true 면 맡은 태스크가 없을 때 새로 만들지 않는다(task:null · reason:'no-task'). 화면의 «완료» 단추가 쓴다 — 보통 생략한다"),
};
type SessionTaskInput = z.infer<z.ZodObject<typeof sessionTaskInput>>;

export interface SessionTaskResult {
  ok: true;
  /** 이 세션이 맡은 태스크. 프로젝트 밖 세션이거나 이름이 아직 없으면 null. */
  task: (SessionTask & { created?: boolean }) | null;
  /** task 가 null 인 이유(모델이 헛돌지 않게 한 줄로). */
  reason?: "no-project" | "no-name" | "no-task" | "foreign-harness";
  /** #6123 — reason=foreign-harness 일 때 그 AI 에게 돌려주는 말(세션 안에서 띄운 다른 AI 는 바깥 세션의 태스크를 다루지 않는다). */
  note?: string;
  /** #4135 — 끝냈더니(done) 이 세션의 순서 목록에서 넘어간 다음 태스크. 없으면 null(다 끝났다) · 목록이 하나면 생략. */
  next?: SessionTask | null;
  /** #4135 — 이 세션이 순서대로 맡은 태스크(둘 이상일 때만). */
  order?: Array<{ id: number; name: string; status: string; current: boolean }>;
}

const sessionTask: Capability = {
  name: "session_task",
  title: "이 세션의 태스크",
  description:
    "이 세션이 맡은 태스크를 조회하거나 상태를 바꾼다 — 프로젝트 안의 세션은 태스크 하나를 맡는다(세션이 이름을 지을 때 서버가 " +
    "만들거나, 사람이 태스크에서 세션을 열면 그 태스크). session_id 생략 시 **이 요청을 보낸 세션 자신**이라 태스크 번호를 " +
    "몰라도 된다. 요청받은 일을 끝내면(검증까지) `{status:\"done\"}`, 같은 세션에서 후속 작업을 시작하면 `{status:\"in_progress\"}`. " +
    "done 으로 닫을 땐 reason 에 무엇을 끝냈는지 적는다(ClickUp 미러 태스크엔 코멘트로 남는다). " +
    "사람이 이 세션에 태스크를 **여러 개 순서대로** 맡겼으면 done 이 다음 태스크로 넘기고 응답의 next 로 알려 준다 — 그 본문을 task_detail_v6 로 읽고 이어서 진행한다. " +
    "맡은 태스크가 없으면 이 세션 이름으로 만든다. REST 등가: POST /api/ui/terminal/sessions/:id/task {status?, reason?}.",
  scope: "memory",
  input: sessionTaskInput,
  mutates: true,
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/terminal/sessions/:id/task"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        return { session_id: String(req.params?.id ?? ""), status: b.status == null || b.status === "" ? undefined : String(b.status),
          ...(b.only_existing === true ? { only_existing: true } : {}),
          reason: b.reason == null || b.reason === "" ? undefined : String(b.reason).slice(0, 1000) };
      } }],
  },
  handler: async (input: SessionTaskInput, user: LivelyUser, ctx?: CapabilityCtx): Promise<SessionTaskResult> => {
    const sid = (input.session_id ?? "").trim() || (ctx?.session ?? "").trim();
    if (!sid) throw new HttpError(400, "세션을 특정할 수 없습니다 — 라이블리 세션 안에서 호출하거나 session_id 를 넘기세요");
    const me = idOf(user);
    if (!me) throw new HttpError(403, "사용자 신원이 없습니다");
    //  #6123 — 세션 안에서 띄운 다른 AI 의 호출은 바깥 세션의 태스크를 만들지도 끝내지도 않는다(nested-caller.ts 머리말).
    const foreign = await foreignSessionCaller(sid, ctx);
    if (foreign) return { ok: true, task: null, reason: "foreign-harness", note: foreign.note };

    const { projectId, state: st, writable } = await sessionTaskAccess(user, sid, ctx?.readOnly);
    if (!projectId) return { ok: true, task: null, reason: "no-project" };
    if (input.status) requireTaskWrite(writable);
    let task: (SessionTask & { created?: boolean }) | null = await sessionTaskOf(sid, me);
    //  #3870 — 사이드바 ✓(완료)는 **있는 태스크만** 끝낸다. 없다고 만들어서 끝내면, 예전 세션에 ✓ 를 누를 때마다 프로젝트 보드에
    //   완료된 태스크가 하나씩 새로 생긴다(격리 리뷰 지적). 세션이 스스로 부를 때(only_existing 없음)는 종전대로 만든다.
    if (task && task.project_id !== projectId) throw new HttpError(409, "세션의 프로젝트가 변경되었습니다. 다시 확인해 주세요.");
    if (!task && (!writable || input.only_existing)) return { ok: true, task: null, reason: "no-task" };
    if (!task) {
      // 아직 없다 — 이름짓기와 같은 규칙으로 이 세션 이름을 태스크로. 이름이 세션 id 그대로면(아직 안 지었다) 재료가 없다.
      const label = String(st?.label ?? "").trim();
      if (!label || label === sid || st?.label_source === "id") return { ok: true, task: null, reason: "no-name" };
      task = await ensureSessionTask({ sessionId: sid, owner: me, name: label, user, projectId });
      if (!task) return { ok: true, task: null, reason: "no-project" };
    }
    let next: SessionTask | null | undefined;
    if (input.status) {
      if (input.status === "done") await (await import("../apps/task-results.js")).guardLinkedTaskCompletion(user,task.id);
      const after = await setSessionTaskStatus({ sessionId: sid, owner: me, status: input.status, reason: input.reason, user, projectId, expectedTaskId: task.id });
      if (!after) throw new HttpError(409, "과업을 변경할 수 없습니다. 현재 과업을 다시 확인해 주세요.");
      task = { ...task, status: after.status };
      next = after.next;
    }
    const order = await sessionTaskList(sid, me, projectId).catch(() => []);
    return { ok: true, task, ...(order.length > 1 ? { order, ...(next !== undefined ? { next } : {}) } : {}) };
  },
};

export const sessionTaskCapabilities: Capability[] = [sessionTask];
