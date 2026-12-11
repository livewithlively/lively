// 세션 도구가 «세션 안에서 띄운 다른 AI» 의 호출을 바깥 세션에 적용하지 않게 하는 한 자리 (#6123).
//
//  session_rename · session_task · session_set_project 는 세션 id 를 생략하면 **요청 머리글의 세션**(x-lively-session)을 대상으로 한다.
//  그 머리글은 env(LIVELY_SESSION_ID)에서 오는데, 박스 안에서 띄운 다른 하네스(Claude 박스 안의 `codex exec` 등)도 그 env 를 물려받는다.
//  실측(2026-12-12): Claude 박스 안의 Codex 가 주입된 «세션 이름 짓기» 안내를 따라 바깥 세션 이름을 «명령·신원 확인» 으로 바꿨다 —
//   그 세션 주인은 사이드바의 그 줄이 자기가 «모든 태스크 진행» 을 시킨 세션인 줄 알아보지 못했다. 같은 길로 session_task done 을
//   부르면 바깥 세션의 태스크가 끝나고, session_set_project 를 부르면 바깥 세션이 다른 프로젝트로 옮겨진다.
//  ⇒ 대상이 머리글의 그 세션이고 · 호출한 AI(접속 신원 ctx.agent — MCP 경로만 채운다)가 그 세션의 하네스와 다르면 적용하지 않는다.
//   에러로 막지 않고 이유를 돌려준다 — 이 도구들은 «실패를 만들지 않는다» 가 규약이다(session-rename.ts 머리말).
//  ⚠ 다른 세션을 **명시로** 가리킨 호출 · 하네스를 모르는 호출 · 웹(REST — ctx.agent 없음)은 종전 그대로다.
import type { CapabilityCtx } from "./types.js";
import { getSessionState } from "../sessions/session-state.js";
import { foreignCallerNote, isForeignHarness } from "../sessions/nested-harness.js";

export interface ForeignCaller {
  /** 그 AI 에게 돌려줄 말(다시 부르지 않게). */
  note: string;
}

type LoadState = (id: string) => Promise<{ harness?: string | null } | null | undefined>;

/** 이 호출이 «대상 세션 안에서 띄운 다른 하네스» 에서 왔으면 그 사실을, 아니면 null. 세션 행을 못 읽으면 null(종전대로). */
export async function foreignSessionCaller(sid: string, ctx: CapabilityCtx | undefined, load: LoadState = getSessionState): Promise<ForeignCaller | null> {
  const agent = String(ctx?.agent ?? "").trim();
  const self = String(ctx?.session ?? "").trim();
  if (!agent || !self || self !== sid) return null;
  const st = await load(sid).catch(() => undefined);
  if (!st || !isForeignHarness(st.harness, agent)) return null;
  return { note: foreignCallerNote(st.harness, agent) };
}
