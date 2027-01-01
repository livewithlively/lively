// 판의 본체와 그것을 띄우는 쪽이 함께 쓰는 값 — 판에 실려 가므로 다른 모듈을 끌어오지 않는다.
/** 위탁의 판이 본체에 자리를 알리는 환경(JSON — work-runner.WorkAt). */
export const WORK_AT_ENV = "LVLY_WORK_AT";
// 빌린 Claude 토큰을 도는 중에 바꿔 넣을 때의 약속(#6745) — 에이전트 실행의 본체(runner.ts)와 위탁의 본체(work-runner.ts)가 같은 값을 쓴다.
/** 이만큼 남으면 새 토큰을 청한다. Claude Code 는 5분쯤 아래로 남아야 갱신하므로(ai-accounts/logins.CLAUDE_NEED_MS 와 같은 값) 그보다 일찍 청해도 새 토큰이 없다. */
export const RENEW_BEFORE_MS = 4 * 60_000;
/** 토큰이 끊겨 턴이 실패했을 때 새 토큰을 기다리는 시간 — 중앙이 갱신하는 데 20초쯤 걸린다. 넘으면 인증 실패로 끝내 다음 계정으로 잇는다. */
export const REVIVE_MS = 45_000;
/** 끊긴 대화를 이어 갈 때의 말 — 앞 대화에 부탁이 이미 있다. */
export const CARRY_ON = "이어서 한다.";
