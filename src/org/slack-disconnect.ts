// 슬랙 [연결 끊기] 가 어디까지 끊나 — **순수부**(#6709 · 윤상민 2026-12-22 «슬랙 연결끊기가 안돼»).
//
//  무엇이 고장이었나: 슬랙을 연결하면 칸이 둘 생긴다 — 내 로그인(slack_oauth)과 워크스페이스에 하나인 봇 연결(slack_bot). [연결 끊기] 는 앞의 것만 지웠다.
//   봇 연결과 봇 수집기는 남아 화면은 계속 «모으는 중» 이고, 지울 내 로그인이 없으니 단추마저 사라졌다. 끊은 사람은 되돌릴 길이 없었다.
//
//  슬랙에 토큰 폐기(auth.revoke)를 부르지 않는다 — 같은 앱 · 같은 슬랙 팀의 봇 토큰은 하나라서, 리브와의 대화(다리의 slack_bridge_bot 칸)까지 끊긴다.
//   대화의 다리와 그 칸은 여기서 건드리지 않는다. 모은 자료 · 수집기 행 · 읽은 위치도 그대로다(끄기만 한다).
//
//  DB · 로거를 끌어오지 않는다(시험이 이 파일만 불러온다).

/**
 * 끊는 범위.
 *  team — 내 로그인 · 슬랙 수집 · 워크스페이스의 봇 연결을 모두 걷는다. 나 말고 연결한 사람이 없고, 워크스페이스를 관리할 수 있을 때
 *  mine — 내 로그인만 지운다. 다른 구성원이 연결해 두었거나, 워크스페이스를 관리할 수 없을 때
 *  none — 이 사람이 끊을 것이 없다(까닭은 left)
 */
export type SlackOffScope = "team" | "mine" | "none";
export interface SlackOffFacts {
  /** 내 로그인이 있나 */ mine: boolean;
  /** 나 말고 슬랙을 연결해 둔 활성 구성원 수 */ others: number;
  /** 워크스페이스의 봇 연결이 저장돼 있거나 봇 수집기가 켜져 있나 */ bot: boolean;
  /** 워크스페이스 설정을 바꿀 수 있나 — 봇 수집을 끄는 것과 같은 자격 */ canManage: boolean;
}
export interface SlackOffPlan {
  scope: SlackOffScope;
  /** 끊은 뒤(none 이면 지금) 팀에 남는 것 — others 다른 구성원의 연결 · bot 봇 수집(관리할 수 있는 사람이 끈다) · null 남는 것이 없다 */
  left: "others" | "bot" | null;
}
export function slackOffPlan(f: SlackOffFacts): SlackOffPlan {
  if (f.others > 0) return { scope: f.mine ? "mine" : "none", left: "others" };
  if (f.canManage) return { scope: f.mine || f.bot ? "team" : "none", left: null };
  return { scope: f.mine ? "mine" : "none", left: f.bot ? "bot" : null };
}

/** 봇 연결로 도는 슬랙 수집기인가 — token_source 가 «bot» · «bot:<팀>»(slack-token-source 와 같은 꼴). 토큰을 직접 넣은 수집기는 아니다. */
export function usesSlackBot(c: { preset_key: string; config?: Record<string, string> | null }): boolean {
  const src = String(c.config?.token_source ?? "").trim();
  return c.preset_key === "slack" && (src === "bot" || src.startsWith("bot:"));
}
/** 구성원의 로그인으로 도는 슬랙 수집기인가 — token_source 가 «member:<id>». */
export function usesSlackLogin(c: { preset_key: string; config?: Record<string, string> | null }): boolean {
  return c.preset_key === "slack" && /^member:./.test(String(c.config?.token_source ?? "").trim());
}
