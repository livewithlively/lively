// 사람 없이 도는 작업의 자격(«자료 정리 승인») 발급 — 화면(REST)과 AI 도구(me_headless_login)가 함께 쓰는 한 벌 (#4051 · #5965).
//
//  왜 따로 있나: 종전엔 이 일이 terminal/routes.ts 의 라우트 본문에 req 에 묶여 있었다. AI 세션이 데스크톱 앱 브라우저로
//   승인을 대신 하려면(원준 2026-12-09) 같은 일을 도구로도 불러야 하는데, 본문을 베끼면 판(login-job) · 격리 박스 자리 · 저장 판정 중
//   하나가 한쪽에서 빠진다. 그래서 «사람(LivelyUser) 하나 → 시작 · 상태 · 붙여넣기 · 취소 · 연결 여부» 로 떼어 두고 두 입구가 같이 부른다.
//  ⚠ 비밀은 응답에 싣지 않는다 — 러너가 잡은 자격(captured)은 저장에만 쓰고, 붙여넣는 코드는 받아 넘기기만 한다.
//  게이트웨이 전용(격리 박스 · 판 · 자리 회수 모듈을 쓴다) — 노드 번들에서 부르지 않는다.
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { headlessStateOf, type HeadlessLoginHarness, type HeadlessLoginState } from "./headless-login-flow.js";
import type { AiLoginStep } from "./ai-login-flow.js";
import {
  cancelHeadlessLogin, headlessSeatKey, markHeadlessStored, pasteHeadlessLogin, readHeadlessLogin, startHeadlessLogin,
} from "./headless-login-run.js";
import { dropLoginSession, touchHarnessSeat } from "./ai-login-run.js";
import { awaitMemberSeat, type SeatPrepDeps } from "./login-seat-prep.js";
import { clearProvisionFailure, ensureMemberOsUser, memberOsState, memberProvisioning, userSlug } from "./profiles.js";

export type LoginPurpose = "login" | "headless";

/** 그 사람의 서버 계정(격리 박스 box_<사람>)을 갖추는 의존 — 로그인 전에 기다린다(login-seat-prep 머리말). */
export function seatDepsOf(u: LivelyUser): SeatPrepDeps {
  return { state: () => memberOsState(u), inflight: () => memberProvisioning(u), ensure: () => ensureMemberOsUser(u), clearFailure: () => clearProvisionFailure(u) };
}

/** 로그인 명령이 도는 자리(그 사람의 OS 계정 — 격리가 아니면 null). */
export async function loginSeatOf(u: LivelyUser): Promise<string | null> {
  const { resolveMemberOsUser } = await import("./terminal-isolation.js");
  return resolveMemberOsUser(userSlug(u));
}

// ── #4067 판(CP 로그인 작업) — 판이 받으면 true, 못 받으면 false(종전 경로) ──────────────────────────────
//  사람 신원(userId)이 없는 토큰은 종전 경로다 — 작업 행의 주인이 될 수 없다.
export async function loginJobStartFor(u: LivelyUser, purpose: LoginPurpose, h: string, restart: boolean): Promise<boolean> {
  const me = u.userId || null;
  if (!me) return false;
  const { startLoginJob } = await import("./login-job.js");
  const { headlessAdminBasis } = await import("../org/credentials/headless-connect.js");
  const r = await startLoginJob({
    memberId: me, purpose, harness: h, restart,
    //  헤드리스 결과는 토큰 없이 도착한다 — 관리자 판정의 근거를 지금 적어 둔다(대화형 로그인은 쓰지 않는다).
    adminBasis: purpose === "headless" ? headlessAdminBasis(u) : "none",
  });
  return r.mode === "job";
}
export async function loginJobPasteFor(u: LivelyUser, purpose: LoginPurpose, h: string, code: string): Promise<boolean> {
  const me = u.userId || null;
  if (!me) return false;
  const { pasteLoginJob } = await import("./login-job.js");
  return pasteLoginJob({ memberId: me, purpose, harness: h, code });
}
export async function loginJobCancelFor(u: LivelyUser, purpose: LoginPurpose, h: string): Promise<boolean> {
  const me = u.userId || null;
  if (!me) return false;
  const { cancelLoginJob } = await import("./login-job.js");
  return cancelLoginJob({ memberId: me, purpose, harness: h });
}

/** 자격의 주인 — me_credential_set 과 **같은 id**(userId)여야 한다(판이 `member:<실행 멤버 id>` 로 찾는다). */
export function headlessMemberOf(u: LivelyUser): string {
  const id = u?.userId;
  if (!id) throw new HttpError(401, "인증이 필요합니다");
  return id;
}

/** 발급 시작. restart = 지난 시도를 버리고 새로(지난 주소 · 코드는 이미 죽었다, #2232). */
export async function headlessLoginStart(u: LivelyUser, h: HeadlessLoginHarness, o: { restart?: boolean } = {}): Promise<{ ok: true }> {
  headlessMemberOf(u);
  if (await loginJobStartFor(u, "headless", h, o.restart === true)) return { ok: true };
  //  저장할 수 없는 배포면 **시작하지 않는다** — 사람이 브라우저에서 승인까지 한 뒤에 «저장 못 함» 을 보면 헛수고다.
  const { secretsEnabled } = await import("../org/credentials/secret-box.js");
  if (!secretsEnabled()) throw new HttpError(400, "이 서버에는 자격을 암호화해 둘 키가 없어 연결할 수 없습니다 — 관리자에게 CONNECTOR_SECRET_KEY 설정을 요청해 주세요.");
  //  (#4970) 대화형 로그인과 같은 틈 — 격리 박스에서 계정이 아직 없거나 만드는 중이면 그 사람 자리가 아니라 공용 자리로 갔다.
  await awaitMemberSeat(seatDepsOf(u));
  const seat = await loginSeatOf(u);
  if (o.restart === true) {
    await cancelHeadlessLogin(seat, h);
    await dropLoginSession(u, headlessSeatKey(h));
  }
  await startHeadlessLogin(seat, h, u);
  await touchHarnessSeat(u, headlessSeatKey(h));
  return { ok: true };
}

/** 지금 시도의 한 장 — 주소 · 코드 · 다음 단계. 러너가 자격을 잡았으면 **여기서** 저장한다(요청 문맥 = 이 워크스페이스). */
export async function headlessLoginState(u: LivelyUser, h: HeadlessLoginHarness): Promise<HeadlessLoginState & { step: AiLoginStep; runner?: string }> {
  {
    //  판이 받은 시도면 저장은 판의 결과 콜백이 이미 했다 — 여기서는 행을 읽기만 한다.
    const { loginJobHeadlessState } = await import("./login-job.js");
    const st = await loginJobHeadlessState({ memberId: headlessMemberOf(u), harness: h });
    if (st) return st as unknown as HeadlessLoginState & { step: AiLoginStep };
  }
  const seat = await loginSeatOf(u);
  const got = await readHeadlessLogin(seat, h);
  await touchHarnessSeat(u, headlessSeatKey(h));
  let stored = got.stored;
  let storeError: string | null = null;
  let runner: string | null = null;
  if (!stored && got.captured) {
    const { storeHeadlessCredential, headlessAdminFor } = await import("../org/credentials/headless-connect.js");
    const me = headlessMemberOf(u);
    //  관리자 판정은 헤드리스 경로의 한 벌이다 — 데스크톱 앱의 기기 로그인 토큰엔 admin 이 없어도 구성원 역할이
    //   관리자면 관리자다(memberIsAdminNow 머리말). 정적·앱 토큰은 안 된다(headlessAdminFor 머리말).
    const r = await storeHeadlessCredential({
      memberId: me, harness: h, secret: got.captured, actor: me, isAdmin: await headlessAdminFor(u, me),
    });
    //  실행 멤버 판정 결과는 응답 밖에서는 안 보인다 — 조용히 빠지면 원인을 못 찾는다(실측 2026-09-17). 비밀은 없다.
    logger.info({ member: me, harness: h, stored: r.ok, runner: r.ok ? r.runner : null }, "headless: 화면 연결 저장");
    if (r.ok) {
      await markHeadlessStored(seat, h).catch(() => { /* 다음 조회가 다시 저장한다(같은 값 — 무해) */ });
      //  자리(세션 컨테이너)도 치운다 — 발급은 끝났다. 안 치우면 연결마다 컨테이너가 남는다.
      await dropLoginSession(u, headlessSeatKey(h));
      stored = true;
      runner = r.runner;
    } else {
      storeError = r.error;
    }
  }
  //  비밀 값은 넘기지 않는다 — «거둘 자격이 있었나» 만(headlessStateOf 머리말: 그러면 끝남으로 안 본다).
  const st = headlessStateOf(h, { log: got.log, ended: got.ended, hasCaptured: !!got.captured }, { stored, storeError });
  return { ...st, ...(runner ? { runner } : {}) };
}

/** 사람이 승인 화면 끝에서 받은 코드를 넣는다(claude). 값은 되돌려주지 않는다. */
export async function headlessLoginPaste(u: LivelyUser, h: HeadlessLoginHarness, code: string): Promise<{ ok: true }> {
  if (await loginJobPasteFor(u, "headless", h, code)) return { ok: true };
  await pasteHeadlessLogin(await loginSeatOf(u), h, code);
  await touchHarnessSeat(u, headlessSeatKey(h));
  return { ok: true };
}

export async function headlessLoginCancel(u: LivelyUser, h: HeadlessLoginHarness): Promise<{ ok: true }> {
  if (await loginJobCancelFor(u, "headless", h)) return { ok: true };
  await cancelHeadlessLogin(await loginSeatOf(u), h);
  await dropLoginSession(u, headlessSeatKey(h));
  return { ok: true };
}

/** [내 AI 계정] «사람 없이 도는 작업» 행 — 연결 여부 · 연결 뒤에 난 실패 · 워크스페이스 실행 멤버 · 이 서버에 필요한가. */
export async function headlessStatusOf(u: LivelyUser) {
  const me = headlessMemberOf(u);
  const { headlessStatusFor, headlessAdminFor } = await import("../org/credentials/headless-connect.js");
  //  needed(#5167) — 이 서버의 자동 정리가 **따로 받은 자격으로만** 도나(매니지드 중앙 샌드박스).
  const { sandboxAvailable } = await import("../node/sandbox-task.js");
  return { ...(await headlessStatusFor({ memberId: me, isAdmin: await headlessAdminFor(u, me) })), needed: sandboxAvailable() };
}

/** [환경설정 ▸ AI 계정] 의 자세한 한 벌(#6657) — 한도 · 지금 쓰는 AI · 자료 정리를 맡은 사람까지. */
export async function headlessAccountOf(u: LivelyUser) {
  const { headlessAccountViewFor, headlessAdminBasis, headlessAdminFor } = await import("../org/credentials/headless-connect.js");
  const me = headlessMemberOf(u);
  return headlessAccountViewFor({ memberId: me, isAdmin: await headlessAdminFor(u, me), basis: headlessAdminBasis(u) });
}
