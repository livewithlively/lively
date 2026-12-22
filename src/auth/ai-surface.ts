// AI 웹 칸에서 온 요청인가(#6238 · 상민 2026-12-14 «이번 작업에 넣기»).
//
//  데스크톱 앱의 웹 칸(파티션 persist:lively-browser)은 사람과 AI 가 같이 쓴다. 사람이 그 칸에서 라이블리에 로그인하면
//   그 칸에 사람의 웹 세션(lively_sess)이 남고(실측: 상민 맥미니 · 2026-12-02 생김), AI 는 그 칸을 browser_* 로 움직인다.
//   그러면 «웹 로그인 세션 = 사람» 이라는 판정(apps/builtin/passwords/server/gate.ts · channel-policy requireHumanSession · record-identity · OAuth 동의 …)이
//   AI 손에서도 참이 된다. 그래서 앱(desktop/main/main.mjs browserSurfaceSession)이 그 칸에서 라이블리 주소로 가는 요청에
//   표시 머리줄을 붙이고, 서버는 그 표시가 붙은 세션을 사람으로 보지 않는다(tokenSource "surface").
//  ⚠ 표시가 **있으면** 사람이 아니다(값은 보지 않는다 — 닫힌 쪽). 페이지 스크립트가 이 머리줄을 스스로 붙여도 제 권한만 줄어든다.
//  ⚠ 웹 칸에 라이블리 화면을 띄워 보는 것은 그대로 된다 — «사람만» 하는 일만 막힌다.
//  ⚠ 새 앱(이 머리줄을 붙이는 판)부터 막힌다. 옛 앱의 웹 칸은 앱이 업데이트될 때까지 종전대로다.
import type { IncomingHttpHeaders } from "node:http";

export const AI_SURFACE_HEADER = "x-lively-surface";
export const AI_SURFACE_REFUSAL = "AI 웹 칸에서는 이 일을 할 수 없습니다 — 사람이 쓰는 브라우저나 라이블리 앱 화면에서 하세요.";

/** **순수** — 이 요청이 AI 웹 칸에서 왔나(머리줄이 있으면 참). */
export function fromAiSurface(headers: IncomingHttpHeaders | undefined): boolean {
  if (!headers) return false;
  const v = headers[AI_SURFACE_HEADER];
  return v !== undefined && v !== null;
}
