// 연결한 앱 → 그때 준비할 AI 도구 묶음(#6921).
//  매니지드 계정 서버는 MCP 서버 행이 있는 묶음만 심는다. 직접 연결하는 앱은 그 행이 없어서, 연결할 때 심지 않으면
//  «연결은 됐는데 AI 가 그 앱을 못 읽는다» 가 된다(구글 — 2026-12-30 QA 실측). 목록을 손으로 적지 않고 묶음의 자격 종류로 고른다.
import { HTTP_TOOL_PRESETS } from "../org/delivery/http-tool-presets.js";
import { GOOGLE_SERVICE_BY_KIND } from "../org/credentials/google-oauth.js";
import type { ConnectedApp } from "../org/credentials/oauth-broker.js";

/** 구글은 연결 하나로 드라이브 · 지메일 · 캘린더 세 묶음을 쓴다. 아웃룩과 파일 앱은 전용 설치 절차에서 준비하며 슬랙은 기존 관리자 설정을 유지한다. */
export function toolGroupsFor(app: ConnectedApp): string[] {
  if (app === "github") return ["github"];
  if (app !== "google") return [];
  return HTTP_TOOL_PRESETS.filter((g) => Object.hasOwn(GOOGLE_SERVICE_BY_KIND, g.auth_kind)).map((g) => g.key);
}

/** 호스트 목록을 읽고 합쳐 쓰는 설치 과정은 직렬로 실행한다. 한 묶음이 실패해도 나머지는 진행한다. */
export async function prepareTools(
  app: ConnectedApp,
  install: (key: string) => Promise<unknown>,
  onFailure: (key: string, error: unknown) => void,
): Promise<void> {
  for (const key of toolGroupsFor(app)) {
    try { await install(key); }
    catch (error) { onFailure(key, error); }
  }
}
