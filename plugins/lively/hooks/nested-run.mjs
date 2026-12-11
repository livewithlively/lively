// 이 훅(또는 MCP 프록시)이 **사람 세션의 본 AI** 것인가, 그 세션 안에서 띄운 **안쪽 실행** 것인가 (#6123).
//
// ── 왜 ──
//  라이블리 세션(박스)은 런처가 하네스를 띄우고 env(LIVELY_SESSION_ID · LIVELY_SESSION_KIND · 토큰)를 준다. 그 AI 가 셸 도구로
//   다른 실행(`codex exec` · `claude -p`)을 띄우면 그 실행도 같은 env 를 물려받아, 우리 훅·MCP·조직 훅이 그것을 박스의 본 AI 로 착각했다
//   (2026-12-12 상민님 신고): 박스의 대화 id·단계·마지막 말을 덮고, 박스 이름을 짓고(«명령·신원 확인»), 박스의 태스크를 끝낼 수 있었다.
//  게이트웨이는 «박스 하네스와 다른 하네스» 를 가린다(src/sessions/nested-harness.ts) — 같은 하네스의 중첩(Claude 안의 `claude -p`)은 못 가린다.
//
// ── 판정 ──
//  **사람 세션(LIVELY_SESSION_KIND=human) 안에서 도는 비대화 실행은 그 세션의 본 AI 가 아니다.** 사람 세션의 본 AI 는 사람이 말을 거는
//   대화형 화면(TUI)이다 — 셸 도구가 띄운 실행은 사람과 대화하지 않는다. 비대화는 **긍정 신호가 있을 때만** 참이다:
//   · claude — CLAUDE_CODE_ENTRYPOINT 가 비대화 진입점(sdk-cli · sdk-ts · sdk-py · github-action · mcp)이거나 SESSION_ATTENDED=0
//              (harness-registry 의 claude.headless 와 같은 표 — 2.1.285 실측: 대화형 = cli·1, `claude -p` = sdk-cli·0).
//   · codex  — 대화 파일 첫 줄 session_meta 가 exec 라고 말할 때만(originator codex_exec · source exec, 0.154.0 실측).
//              ⚠ harness-registry 의 codex.headless 는 «못 읽으면 헤드리스» 다(기록 fork 를 권하지 않으려는 쪽). 여기서 그 기본값을 쓰면
//              대화 파일이 아직 없는 본 Codex 의 보고까지 끊긴다 — 이 판정은 반대로 «못 읽으면 본 AI» 로 둔다.
//   · 그 밖의 하네스 — 판별 수단이 없다 → 본 AI 로 본다(종전 그대로).
//  사람 세션이 아니면(위탁·앱·상시 세션은 본 AI 자체가 비대화로 돈다) · 박스 밖이면 판정하지 않는다(종전 그대로).
//  ⚠ 이 모듈은 env·대화 파일 머리만 본다 — 프로세스 계보는 안 본다(Claude 의 프로세스 이름은 버전 번호라 이름으로 하네스를 못 가린다).
//
// ── 알려진 한계(격리 리뷰) ──
//  · `codex exec` 의 첫 훅에서 대화 파일이 아직 없으면 «본 AI» 로 본다 — 그 한 번의 대화 id 보고가 나간다. Claude 박스 안이면 게이트웨이가
//    하네스로 버리지만(nested-harness.ts), Codex 박스 안의 `codex exec`(같은 하네스)는 그 한 번이 박스 매핑을 덮을 수 있다.
//  · 이 판정을 쓰는 곳은 work-flag(대화 id · 단계 · 마지막 말) · run-custom(조직 훅 env) · MCP 프록시(x-lively-nested)다. stop-hold(턴 끝을
//    막았을 때의 «이어 간다» 알림)와 usage-report(계정 사용량 — 세션이 아니라 계정 단위)는 쓰지 않는다.

export const HEADLESS_CLAUDE_ENTRYPOINTS = new Set(["sdk-cli", "sdk-ts", "sdk-py", "claude-code-github-action", "mcp"]);

const isBox = (env) => /^box-[a-z0-9-]+-[a-f0-9]{8}$/.test(String(env?.LIVELY_SESSION_ID ?? "").trim());
const humanSession = (env) => String(env?.LIVELY_SESSION_KIND ?? "").trim().toLowerCase() === "human";

/** 비대화 실행이라는 **긍정 신호**가 있나(머리말). readHead(path) 는 대화 파일 앞부분을 돌려준다 — 못 읽으면 던지거나 빈 값. */
export function positivelyHeadless(harnessId, payload, env, readHead) {
  const id = String(harnessId || "").trim().toLowerCase();
  if (id === "claude") {
    return HEADLESS_CLAUDE_ENTRYPOINTS.has(String(env?.CLAUDE_CODE_ENTRYPOINT ?? "").trim()) || String(env?.CLAUDE_CODE_SESSION_ATTENDED ?? "") === "0";
  }
  if (id === "codex") {
    const t = typeof payload?.transcript_path === "string" ? payload.transcript_path : "";
    if (!t || typeof readHead !== "function") return false;
    let head = "";
    try { head = String(readHead(t) || ""); } catch { return false; }
    if (!/"type"\s*:\s*"session_meta"/.test(head)) return false;
    return /"originator"\s*:\s*"codex_exec"/.test(head) || /"source"\s*:\s*"exec"/.test(head);
  }
  return false;
}

/** 사람 세션 안에서 띄운 안쪽 실행인가 — 그러면 박스 이름으로 보고·이름 짓기·태스크 처리를 하지 않는다(머리말). */
export function nestedRun({ harnessId, payload = null, env = process.env, readHead } = {}) {
  if (!isBox(env) || !humanSession(env)) return false;
  return positivelyHeadless(harnessId, payload, env, readHead);
}

/** 조직 훅에 넘길 env — 안쪽 실행이면 세션 종류를 `nested` 로 바꿔 «사람의 작업 세션» 판정(isWorkSessionEnv)이 비켜서게 한다. */
export function orgHookEnv(env, nested) {
  return nested ? { ...env, LIVELY_SESSION_KIND: "nested", LIVELY_RUN_NESTED: "1" } : env;
}
