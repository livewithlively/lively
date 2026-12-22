// 세션 op — **세션 호스트가 실행하는 타입드 명령의 한 벌** (#2600 T1).
//
// ── 무엇인가 ────────────────────────────────────────────────────────────────
// 게이트웨이가 정책(소유·초대·가시성)을 **다 끝낸 뒤** 세션 호스트에 시키는 기계적 실행이다.
//  임의 셸이 아니라 닫힌 목록이고(`SESSION_OPS`), 그 목록과 구현이 여기 한 곳에 있다.
//
// ── 왜 갈랐나 ───────────────────────────────────────────────────────────────
//  종전엔 이 표가 `node/agent.ts` 의 `runOp` 안에 노드 전용 op(파일·위탁 태스크·앱 워커·provision)와
//  **섞여** 있었다. 그래서 «세션 op» 이 어디까지인지 목록으로 말할 수 없었고, 세션을 소유하는 다른
//  프로세스(#2600 T2 의 매니지드 세션 호스트)가 그 표를 쓰려면 노드 전용 짐까지 함께 들어야 했다.
//  여기로 옮기면 노드 에이전트는 **전송 어댑터**가 되고(받아서 이 표로 넘긴다), 다음 호스트는 같은
//  표를 그대로 부른다.
//
// ── 인가는 여기 없다(F7) ────────────────────────────────────────────────────
//  `user` 는 게이트웨이가 넘긴 신원 그대로 tmux 메타(`@box_owner`)·소유자 확인에 쓰인다.
//  **이 표는 판정하지 않는다** — 판정하는 자리를 둘로 만들면 두 답이 나온다.
//
// ⚠ 이 층은 세션 표면(DB·초대 검증)을 끌어오므로 **attach 워커는 이 파일을 import 하지 않는다.**
//  워커의 존재 이유가 «이벤트루프에 attach 말고 아무 일도 없게» 이고(#2228), 그 규율이 곧 import
//  최소 규율이다. attach 만 공유하는 층은 `session-host.ts` 다 — 그래서 층이 둘이다.
import {
  listSessionsRaw, createSession, killSession, editSession, applyValidatedInvites,
  sessionGone, getSessionLabel, markSessionActive, markSessionSeen, isReportedPhase, isBgCount, isReportedSched,
  type CreateInput,
} from "./terminal-sessions.js";
import { sessionPastes } from "./send-keys.js";
import { injectFirstPrompt, sendWhenInputReady } from "./session-first-prompt.js";
import { runOutboxStep } from "./outbox-host-step.js";
import { applySessionProject } from "./session-project.js";
import { writeSessionTokens, removeSessionTokens } from "./session-token-file.js";   // #4135 — 살아 있는 세션에 자격을 나중에 심는 길
import { sessionGoneOnNode } from "./tmux-exec.js";   // #4917 — 노드의 gone 답
import { onNode } from "../exec-topology.js";
import type { LivelyUser } from "../context.js";
import type { ResourceRequest } from "./local-resources.js";

/**
 * 세션 호스트가 실행하는 op 의 **닫힌 목록**. 노드 프로토콜의 `NODE_OPS` 는 이 집합에 노드 전용
 *  op(파일·위탁 태스크·앱 워커·provision·대화)를 더한 것이다 — 그 관계를 `session-ops.test.ts` 가 지킨다.
 */
export const SESSION_OPS = [
  "list", "create", "createAppSession", "kill", "edit", "gone", "label",
  "sendKeys", "setProject", "injectFirstPrompt", "markActive", "markSeen", "outboxStep", "sessionTokens", "forkSession", "forkStage", "resources",
] as const;

export type SessionOp = (typeof SESSION_OPS)[number];

const SESSION_OP_SET: ReadonlySet<string> = new Set(SESSION_OPS);

/** 이 op 를 세션 호스트가 실행하나 — 어댑터의 디스패치가 이걸로 갈린다. */
export function isSessionOp(op: string): op is SessionOp {
  return SESSION_OP_SET.has(op);
}

/**
 * 세션 op 하나를 실행한다. 인자 형태는 노드 프로토콜(`node/protocol.ts` 의 `ReqMsg.args`)과 같다 —
 *  게이트웨이가 만든 그 봉투를 어댑터가 **그대로** 넘긴다(형태를 어댑터마다 다시 빚으면 또 두 벌이다).
 */
export async function runSessionOp(op: SessionOp, args: Record<string, unknown>): Promise<unknown> {
  const user = (args.user ?? {}) as LivelyUser;
  switch (op) {
    case "list": return listSessionsRaw();

    // #1221 — 게이트웨이가 릴레이한 하네스 보고(활동 시각 + 실행단계)를 이 호스트의 tmux 에 새긴다.
    //  모르는 state 는 무시하고 활동 시각만 갱신.
    case "markActive": {
      const st = args.state;
      // #1842 — 전이(prev→phase)를 게이트웨이에 **돌려준다**. 이 호스트의 tmux 는 게이트웨이가 직접 볼 수
      //  없으므로, 이 응답이 없으면 다른 곳에서 도는 세션만 실시간 알림에서 빠져 30초 폴링에 묶인다.
      //  구 게이트웨이는 이 필드를 모르고 무시한다(무회귀).
      //  #4588 — 턴 끝의 열린 백그라운드 작업 수(bg)도 함께 새긴다. 구 게이트웨이는 안 보내므로 undefined(=모른다).
      //  #4695 T5 — 턴 끝의 예약(다음 깨움 시각·반복 예약 수)도 함께 새긴다. 구 게이트웨이는 안 보내므로 null(=모른다 — 그 세션은 안 끈다).
      const sched = isReportedSched(args.sched) ? args.sched : null;
      const change = await markSessionActive(String(args.id), isReportedPhase(st) ? st : undefined, undefined, isBgCount(args.bg) ? args.bg : null, sched);
      return { ok: true, change: change ?? null };
    }

    // #1954 3차 — 게이트웨이가 릴레이한 '이 화면을 보고 있다' 도장. markActive 와 같은 구조·같은 전제.
    case "markSeen": {
      await markSessionSeen(String(args.id));
      return { ok: true };
    }

    // #1664 — 세션 PTY 에 프롬프트를 넣는다(크론 주입·리브). mux 표면 분기(tmux `-l` vs psmux 코드포인트)와
    //  flush 지연 규약은 terminal/send-keys 안에 갇혀 있어 게이트웨이 로컬 주입과 **같은 코드**로 돈다.
    //  #4818 — Claude Code 세션이면 붙여넣기로 싣는다(send-keys 규약 ⑤). 게이트웨이가 하네스를 실어 보내면 그것을, 옛 게이트웨이면
    //   이 노드 tmux 의 @box_harness 를 본다(못 읽으면 종전대로 친다).
    case "sendKeys": {
      const id = String(args.id);
      const text = String(args.text ?? "");
      const paste = await sessionPastes(id, typeof args.harness === "string" ? args.harness : null);
      //  #6591 — 입력창이 보일 때만 친다(뜨는 중·확인 창이면 들고 있다가). 넣은 뒤 지킴이(#4852)도 그 안에서 띄운다.
      const how = await sendWhenInputReady(id, text, paste);
      return how === "held" ? { ok: true, held: true } : { ok: true };
    }

    // 세션 프로젝트 소속(붙이기·떼기). 게이트웨이가 소유권·공개범위를 검증하고 DB desired 를 먼저 기록한다.
    //  호스트는 tmux 실행 캐시만 갱신하며 cwd 나 프로젝트 표현 파일을 만들지 않는다.
    case "setProject": {
      const b = args.bind as { projectId: number; folder: string; name?: string | null; src?: "v6" | "org" } | null | undefined;
      return applySessionProject(user, String(args.id), b && Number(b.projectId) > 0 ? b : null);
    }

    case "injectFirstPrompt": {
      const id = String(args.id);
      const harness = String(args.harness || "claude");
      const prompt = String(args.text || "");
      // 신뢰 대화상자 자동 수락 여부는 **게이트웨이가 판정해 실어 보낸다**(#1867 autoTrustWorkspace) —
      //  세션 호스트엔 프로젝트 폴더 규약이 없다.
      if (prompt.trim()) void injectFirstPrompt(id, harness, prompt, { trustOk: args.trustOk === true })
        .catch((e) => console.warn(`[session-host] 첫 지시 주입 실패(${id}):`, (e as Error)?.message ?? e));
      return { ok: true };
    }

    // #2600 T2 d6(#3773) — 아웃박스의 한 걸음(보기·누르기·치기). 준비 판정은 게이트웨이가 하고 여기는 실행만 한다.
    //  ⚠ 거절·실패도 **값으로** 돌려준다 — 위 `sendKeys` 처럼 던지면 «한 글자도 안 쳤다» 가 오류 문자열로 뭉개진다.
    case "outboxStep": return runOutboxStep(args);

    // #4135 세션 복제 — 하는 일은 create 와 같다(createSession 이 input.fork 를 보고 하네스의 복제 argv 로 띄운다).
    //  op 가 따로인 이유는 node/protocol.ts 머리말. 여기서는 **fork 가 빠진 봉투를 거절**한다 — 빠진 채 create 로 흘러가면
    //  «복제» 라는 이름으로 빈 새 대화가 뜬다(그게 이 op 를 따로 둔 이유 그 자체다).
    // #5925 후속 — 복제본을 이 호스트에서 띄우기 전, 게이트웨이가 보낸 대화 기록을 그 사람 자리에 둔다(session-fork-copy runForkStage).
    case "forkStage": {
      const { runForkStage } = await import("./session-fork-copy.js");
      return runForkStage(user, args);
    }

    case "forkSession":
    case "create":
    case "createAppSession": {
      if (op === "forkSession" && !String((args.input as CreateInput | undefined)?.fork ?? "").trim()) {
        throw new Error("세션 복제: 복제할 대화 id 가 없습니다");
      }
      const session = await createSession(user, args.input as CreateInput);
      // 초대는 게이트웨이가 구성원 디렉터리로 검증해 넘긴다 — 세션 호스트엔 DB 가 없어
      //  createSession 내부 검증이 빈 배열이 된다.
      const invites = Array.isArray(args.invites) ? (args.invites as string[]) : [];
      if (invites.length) { await applyValidatedInvites(user, session.id, invites); session.invites = invites; }
      return session;
    }

    case "kill": {
      await killSession(user, String(args.id));
      await removeSessionTokens(String(args.id));   // #4135 — 나중에 심은 세션 토큰 파일도 함께(회수는 게이트웨이가)
      return { ok: true };
    }

    // #4135 — 이미 떠 있는 세션에 게이트웨이가 **나중에** 구운 세션 스코프 자격(훅·MCP)을 파일로 심는다. env 는 판을 띄울 때만
    //  실리므로 살아 있는 세션은 이 길뿐이다. 훅·MCP 프록시가 매 호출 이 파일을 먼저 본다(session-token-file 머리말).
    //  게이트웨이가 주인·소유를 다 판정한 뒤 보낸다 — 여기는 형식만 보고 쓴다(F7). 둘 다 비면 파일을 지운다.
    case "sessionTokens": {
      const wrote = await writeSessionTokens(String(args.id), {
        hook: typeof args.hookToken === "string" ? args.hookToken : null,
        mcp: typeof args.mcpToken === "string" ? args.mcpToken : null,
      });
      return { ok: true, wrote };
    }

    case "edit": {
      const patch = (args.patch ?? {}) as { label?: string };
      if (patch.label !== undefined) await editSession(user, String(args.id), { label: patch.label });
      if (args.invites !== undefined) await applyValidatedInvites(user, String(args.id), args.invites);
      return { ok: true };
    }

    //  #4917 — 노드는 «tmux 서버가 없다» 를 끝남 확답으로 낸다(sessionGoneOnNode 머리말). 게이트웨이·세션 호스트는 종전 그대로.
    //  #6705 — 그 세션의 자원. 누가 바꿀 수 있는지는 게이트웨이가 판정했다. 여기는 이 컴퓨터의 실행기에 전하거나 직접 잰다.
    case "resources": {
      const { localSessionResources } = await import("./local-resources.js");
      return localSessionResources(String(args.id ?? ""), args.request as ResourceRequest);
    }
    case "gone": return onNode() ? sessionGoneOnNode(String(args.id)) : sessionGone(String(args.id));
    case "label": return getSessionLabel(String(args.id));

    // ⚠ 소진 검사 — 종전엔 이 switch 가 `node/agent.ts` 안에 있었고 끝에 `default: throw unknown op` 가
    //  있어서 «모르는 op» 가 시끄러웠다. 표를 여기로 옮기며 그 자리를 잃으면, **목록(`SESSION_OPS`)과
    //  이 case 들이 어긋났을 때 선언된 op 가 조용히 `undefined` 를 돌려준다**(게이트웨이는 성공으로 읽는다).
    //  `never` 대입이 그 어긋남을 **컴파일 오류**로 만든다 — 두 목록이 «알아서 맞겠지» 에 기대지 않는다.
    default: {
      const unreachable: never = op;
      throw new Error(`세션 op 표에 구현이 없습니다: ${String(unreachable)}`);
    }
  }
}
