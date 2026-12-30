// 두 도구 프록시가 같은 규칙으로 현재 대화의 주소와 자격을 읽는다.
// 표식이 있으면 공용 로그인이나 다른 대화의 목록으로 돌아가지 않는다.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const SESSION_CREDENTIAL_ERROR = "이 대화의 도구 실행 자격을 확인하지 못했습니다. 대화를 다시 열어 주세요.";
const hasText = value => typeof value === "string" && value.trim() !== "";
const validList = values => Array.isArray(values) && values.every(hasText);

function validScope(scope, id) {
  if (!scope || scope.sessionId !== id || !hasText(scope.runId) || !hasText(scope.revision)) return false;
  const { requiredEvents, requiredHooks, requiredByEvent } = scope;
  if (scope.fileKinds !== undefined && (!validList(scope.fileKinds)
    || scope.fileKinds.some(kind => !["skill", "subagent", "command"].includes(kind)))) return false;
  if (scope.activeHookIds !== undefined && !validList(scope.activeHookIds)) return false;
  if (!validList(requiredEvents) || !validList(requiredHooks) || !!requiredEvents.length !== !!requiredHooks.length) return false;
  if (requiredByEvent === undefined) return true; // 이벤트별 목록을 넣기 전의 대화
  if (!requiredByEvent || typeof requiredByEvent !== "object" || Array.isArray(requiredByEvent)
    || Object.keys(requiredByEvent).length !== requiredEvents.length) return false;
  const ids = new Set();
  for (const event of requiredEvents) {
    const group = requiredByEvent[event];
    if (!Object.hasOwn(requiredByEvent, event) || !validList(group) || !group.length) return false;
    for (const hook of group) {
      if (ids.has(hook)) return false;
      ids.add(hook);
    }
  }
  return requiredHooks.length === ids.size && requiredHooks.every(id => ids.has(id));
}

export function mcpAccess(lively, route, readLively, normGw, env = process.env) {
  const id = (env.LIVELY_SESSION_ID || "").trim();
  const byFile = env.LIVELY_SESSION_ASSET_FILE === "1";
  const byEnv = !!env.LIVELY_ASSET_SCOPE;
  const gw = route ? (route.inScope ? route.link.gateway : "") :
    normGw((id && env.LIVELY_GATEWAY_URL) || readLively("gateway-url") || env.LIVELY_GATEWAY_URL);
  const closed = { gw, token: "", scoped: true };
  if (route && !route.inScope) return { gw, token: "", scoped: false };
  const base = route?.link?.lively || lively;
  const envToken = (env.LIVELY_MCP_TOKEN || "").trim();
  const validId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id);
  const bound = (scope, token) => validId && validScope(scope, id) && hasText(token) && !/\s/.test(token)
    ? { gw, token, scoped: true } : closed;
  // 네이티브로 연 대화의 전용 자격과 범위는 한 쌍이다. 다른 시점에 적은 파일과 섞지 않는다.
  if (!byFile && byEnv) {
    try { return bound(JSON.parse(env.LIVELY_ASSET_SCOPE), envToken); }
    catch { return closed; }
  }
  let file;
  if (validId) {
    try { file = JSON.parse(readFileSync(join(base, "session-tokens", id+".json"), "utf8")); }
    catch (e) { if (byFile || e.code !== "ENOENT") return closed; }
  }
  if (byFile || (file && Object.hasOwn(file, "assetScope"))) return bound(file?.assetScope, file?.mcp);
  // 이전 일반 대화. 웍스가 여러 곳이면 주소를 고른 그 웍스의 자격만 쓴다.
  const current = typeof file?.mcp === "string" ? file.mcp.trim() : "";
  let token = current || envToken;
  if (route) {
    if (!id) {
      try { token = readFileSync(join(base, "token"), "utf8").trim(); }
      catch { token = ""; }
    } else if (!validId) token = "";
  } else if (!token) token = readLively("token") || (env.LIVELY_TOKEN || "").trim();
  return { gw, token, scoped: false };
}
