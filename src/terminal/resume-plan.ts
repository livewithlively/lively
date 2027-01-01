// 복원이 하네스를 **어떻게 이어 여나** — `--resume <id>` · 후보 피커 · 새 대화 셋 중 하나 (#3870). **순수**.
//
//  ── 왜 셋인가 (종전엔 둘이었다) ─────────────────────────────────────────────────────
//  종전 규칙은 «이어받을 대화 id 를 확인했으면 그 id 로, 아니면 인자 없는 `--resume`(피커)» 둘뿐이었다.
//  그 피커 폴백은 «사람이 눈으로 고른다» 는 전제 위에 서 있는데, **그 폴더의 대화가 그 기계에 한 건도 없으면
//  피커는 고를 것이 없는 빈 화면**이고, 거기서는 아무도 빠져나오지 못한다:
//   · 하네스는 살아 있어 목록엔 «확인 대기» 로 선다(phase.detectAwaiting 이 `Enter to select` 를 본다).
//   · 사람이 치는 글자는 전부 피커의 **검색창**으로 들어간다 — 무엇을 해도 안 먹는 것처럼 보인다.
//   · 대화 파일이 없으니 대화창도 404 라, 어느 화면으로도 사실을 알 수 없다.
//  실측(2026-09-11 → 09-12): box-wonjoon-jang-940a8f0d «온보딩 과정 설계» 가 맥북에서 리눅스 세션호스트로
//  복원되며 대화 파일이 안 따라왔고, 빈 피커에 **하루** 갇혔다(검색창에 사람이 친 «온보딩» 이 박혀 있었다).
//  같은 모양으로 죽은 세션이 하나 더 있었다(box-wonjoon-jang-7a108f1a).
//
//  ⚠ 옛 설계의 안전망은 «없는 id 로 열면 claude 가 즉시 죽고 #1516 런처가 그 에러를 화면에 남긴다» 였다.
//   그 전제가 깨졌다 — 지금 Claude Code 는 죽지 않고 **피커를 연다**. 시끄럽던 실패가 조용한 함정이 됐다.
//   그래서 «없다» 를 확인한 자리에서는 피커를 아예 열지 않는다.
//
//  ⚠ 바뀌는 것은 **«없다» 확답일 때뿐**이다. «모른다» 는 모든 갈래에서 종전 동작 그대로다 — 못 본 것을
//   «없다» 로 접으면 멀쩡한 대화를 두고 새 대화를 열어 맥락을 잃는다(그게 더 나쁜 실패다).

import { normalizeSessionKind } from "../sessions/session-kind.js";

/** 이어받을 대화가 **그 기계에 있나**. `unknown` = 못 봤다(≠ 없다) — 호출부가 «없다» 로 접지 않는다. */
export type ResumeCheck = "present" | "absent" | "unknown";

/** 복원이 도는 자리. `box` = 게이트웨이가 직접 띄운다 · `node` = 그 좌표의 노드에 릴레이한다. */
export type ResumeBranch = "box" | "node";

/** createSession 에 실을 이어받기 인자 — 셋 중 하나(빈 객체 = 새 대화). */
export interface ResumePlan { resume?: string; resumePick?: true }

export interface ResumePlanInput {
  /** 훅 보고·내구 맵·저장 경로에서 얻은 대화 id. 없으면 이어받을 좌표 자체가 없다. */
  mappedId: string | null;
  /** 그 세션의 하네스 — 존재를 잴 수 있는 것은 claude(규약 경로)와 codex(훅 보고 경로, #6302 resume-check.ts)뿐이다. */
  harness: string;
  check: ResumeCheck;
  branch: ResumeBranch;
  /** 이전 담당의 원본을 고를 수 있는 하네스 목록을 열지 않는다. */
  protectedHistory?: boolean;
}

/**
 * 이어받기 인자를 정한다.
 *
 *  ① 대화 id 가 없다 → 피커. 이어받을 좌표를 모르니 사람이 눈으로 고르는 것이 남은 최선이다(#2122 자가치유 경로).
 *  ② «있다» 확답 → 그 id 로 정밀 복원(종전과 같다).
 *  ③ «없다» 확답 → **새 대화.** 그 대화가 이 기계에 없으면 피커에 걸릴 것도 없다(위 머리말).
 *  ④ «모른다» → 종전 동작 그대로.
 *     · claude 가 아닌 하네스: 잴 근거가 없으면(규약 미실측 · codex 는 보고 경로가 없거나 못 믿을 때) → 종전대로 그 id 로 시도한다.
 *     · claude + 노드 갈래: 종전에도 확인 없이 그 id 로 시도했다(그 파일이 노드에 있어 못 물었다) → 그대로.
 *     · claude + 박스 갈래: 종전에 확인 실패를 «없다» 로 접어 피커로 갔다 → 그대로 피커.
 */
export function resumePlan(i: ResumePlanInput): ResumePlan {
  if (i.protectedHistory) return i.mappedId && i.check !== "absent" ? { resume:i.mappedId } : {};
  if (!i.mappedId) return { resumePick: true };                        // ①
  if (i.check === "present") return { resume: i.mappedId };            // ②
  if (i.check === "absent") return {};                                 // ③ — 피커를 열지 않는다
  if (i.harness !== "claude") return { resume: i.mappedId };           // ④ 검사할 수 없는 하네스
  return i.branch === "node" ? { resume: i.mappedId } : { resumePick: true };   // ④
}

/** 화면에 사실대로 말해 줄 한 낱말 — 「이어받았나」. 토스트 문구가 이 값으로 갈린다. */
export type ResumedKind = "precise" | "picker" | "fresh";
export function resumedKind(plan: ResumePlan): ResumedKind {
  return plan.resume ? "precise" : plan.resumePick ? "picker" : "fresh";
}

/**
 * #5332 — 화면이 «피커 대신 새 대화» 를 청했으면(복원 body `{fresh:true}`) 피커 갈래를 새 대화로 접는다(순수).
 *  상단 드롭다운의 «새 설정으로 이어 열기»(codex 0.166 미만)가 쓴다: 이어 열 대화를 정확히 모르면 **목록(피커)을 띄우는 것보다**
 *  새 대화가 낫다 — 설정 하나 바꾸려던 사람 앞에 지난 대화 목록이 뜨면 거기서 무엇을 골라야 하는지 알 수 없다. 대화를 아는 갈래
 *  (resume)는 건드리지 않는다. body 가 없거나 fresh 가 참이 아니면 그대로다(종전 복원 무변경).
 *  #6520 — 대화 id 를 **아는데** 그 파일을 못 쟀을 뿐(④ claude 박스 «모른다»)이면 그 id 로 연다: AI 를 막 바꾼 세션이 잠깐의 확인 실패로
 *   빈 대화에서 열리면 옮긴 맥락을 잃는다. 새 대화는 id 를 모를 때뿐이다.
 */
export function freshInsteadOfPicker(plan: ResumePlan, body: unknown, mappedId?: string | null): ResumePlan {
  if (!freshRequested(body) || !plan.resumePick) return plan;
  return mappedId ? { resume: mappedId } : {};
}

/** 방금 고른 설정으로 다시 여는 요청인가. */
export function freshRequested(body: unknown): boolean {
  return !!body && typeof body === "object" && (body as { fresh?: unknown }).fresh === true;
}

/**
 * #6475 — codex resume <id> 는 그 대화에 마지막으로 적용된 모델·강도를 복원한다(0.178.0 실측).
 * 터미널에서 직접 바꾸거나 늦게 적용된 값은 세션 생성 때의 flags 와 다를 수 있다.
 * #5332 의 명시적 변경 재실행(fresh)은 이번 선택이 우선이다. 대화를 특정하지 못할 때도 기존 설정을 쓴다.
 * #6933 — copied 는 문답만 옮겨 둔 사본이고 아직 그 사본으로 일한 적이 없다는 뜻이다. 사본에는 모델 기록이 없으므로 옮길 때 저장해 둔 값을 쓴다.
 */
export function restoreModelPlan(
  session: { harness: string; kind?: string | null; flags: Record<string, string> },
  plan: ResumePlan, body: unknown, copied = false,
): { flags: Record<string, string>; remember: boolean } {
  if (session.harness !== "codex" || normalizeSessionKind(session.kind) !== "human" || !plan.resume || freshRequested(body) || copied) {
    return { flags: session.flags, remember: true };
  }
  const flags = { ...session.flags };
  delete flags["--model"];
  delete flags["--effort"];
  // 여기서 빈 값을 개인 기본값으로 저장하면 다음 새 세션의 마지막 사용 설정까지 지워진다.
  return { flags, remember: false };
}
