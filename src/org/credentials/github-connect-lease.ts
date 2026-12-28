// [가져오기]에서 연결한 깃허브 계정의 짧은 토큰(#6807) — 그 사람의 샌드박스 안 git · gh 가 쓴다.
//  · 앱 연결이 발급한 토큰만 내준다. 8시간이면 끝나고 갱신은 서버만 한다. 같은 칸에 사람이 붙여 넣은 개인 토큰(PAT)은 내주지 않는다 —
//    그것은 라이블리 도구가 대신 부르라고 맡긴 오래가는 토큰이라, 밖으로 보내려면 «git 인증»에 따로 등록해야 한다.
//  · 본인이 «AI 가 내 계정으로 직접 사용» 을 껐으면 내주지 않는다. 도구 호출을 막는 것과 같은 스위치다(connect-pref.ts).
//  · 토큰으로 되는 일은 앱의 권한과 그 사람의 권한이 겹치는 만큼이다. 앱에 코드 쓰기 권한이 없으면 받기만 된다.
import type { GithubConnect } from "./git-credential-lease.js";
import { githubVaultDeps, isGithubAppToken, pickGithubSlot, resolveGithubTokenSource, type GithubVaultDeps } from "./github-token-source.js";

export interface GithubConnectDeps extends GithubVaultDeps { allowed(memberId: string): Promise<boolean> }
const live: GithubConnectDeps = {
  ...githubVaultDeps,
  allowed: async (memberId) => (await import("../store/connect-pref.js")).memberToolsAllowed(memberId, "github"),
};

export async function githubConnectToken(memberId: string, d: GithubConnectDeps = live): Promise<GithubConnect> {
  const slot = pickGithubSlot(await d.list(`member:${memberId}`), "github.com");
  if (!slot || !isGithubAppToken(slot)) return { state: "none" };
  if (!(await d.allowed(memberId))) return { state: "off" };
  const r = await resolveGithubTokenSource(`member:${memberId}`, "github.com", d);
  return r?.token ? { state: "ok", token: r.token } : { state: "reconnect" };
}
