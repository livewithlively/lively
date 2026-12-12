// 구성원 ChatGPT 앱 확인의 **순수부** (#5999 · 설계 #4213 T17 #4930 §3) — 그 사람 자리에서 Codex 로 «ChatGPT 에 무엇을 연결했나» 를
//  재는 스크립트 문자열과 그 출력의 해석. Claude 쪽 확인(member-ai-connector-probe.ts)의 Codex 판이다.
//
// ── 이 파일에 없는 것 ─────────────────────────────────────────────────────────
//  이 스크립트를 실제로 띄우는 배선(자리 `ac-codex` · 겹침 막기 · 구성원 전용 홈 판정 · 출시 스위치 · 기록 쓰기)은 여기 없다 —
//  member-ai-connector-probe.ts 의 probeMemberAiConnectors({provider:"chatgpt"}) 가 한다. 여기는 문자열을 만들고 문자열을 읽기만
//  한다(그래서 DB·세션 모듈을 끌어오지 않는다).
//
// ── 어떻게 재나 ──────────────────────────────────────────────────────────────
//  한 번짜리 `codex app-server`(stdio · 줄바꿈 구분 JSON-RPC)에 요청 셋을 보낸다 — 훅 믿음 조회(codex-hook-trust-apply.ts hooksListCmd)와
//  같은 방식이다. **모델을 부르지 않고 thread 를 열지 않는다.** `mcpServerStatus/list` 는 부르지 않는다 — 사용자 MCP 를 띄워
//  컨테이너가 +599MB 까지 올랐다(실측 2026-10-20 매니지드).
//   id 2 `account/read`            로그인됐나 · ChatGPT 로그인인가(API 키면 ChatGPT 앱이 안 뜬다)
//   id 3 `configRequirements/read` 그 ChatGPT 워크스페이스가 Codex 앱을 꺼 뒀나(featureRequirements.apps=false)
//   id 4 `app/installed`           그 계정에 설치된 앱과 지금 부를 수 있는지(enabled · callable)
//  응답 모양은 codex-cli 0.172.0 실측(2026-12-13 맥 · 읽기 전용)이다. 답은 **보낸 차례대로 오지 않는다**(그날 3 → 4 → 2 순) — id 로 고른다.
//
// ── 무엇을 남기나 ────────────────────────────────────────────────────────────
//  앱 이름 · 상태뿐이다. `account/read` 는 이메일 · 워크스페이스 이름 · 사용자 id · 계정 id 를 주는데, **스크립트가 그 자리에서 sed 로
//  지운 뒤에 찍는다** — 게이트웨이로 건너오는 글자에 이미 없다(자리 출력은 중계·로그를 지난다). 해석 결과에도 codex 의 오류 문장을
//  싣지 않는다(정해진 사유 코드만 — 기록의 확인 줄은 구성원 누구나 본다).
import { chatgptAppsAllOff, chatgptConnectorsOf, type ChatgptInstalledApp } from "../org/collect/chatgpt-apps.js";
import type { ProbeParse } from "./member-ai-connector-probe.js";

/** 확인 전용 하네스 자리 이름 — Claude 확인 자리(`ac-claude`) · 대화형 로그인 자리(`codex`)와 섞지 않는다(한쪽 정리가 다른 쪽 러너를 죽인다). */
export const CODEX_PROBE_SEAT_KEY = "ac-codex";

/**
 * codex 를 **그 홈의 ChatGPT 로그인으로만** 돌리게 지우는 env.
 *  · 토큰 env 둘 — 있으면 codex 가 API 키로 돌고, 그러면 ChatGPT 앱이 안 뜬다(«연결한 앱이 없다» 로 오판한다).
 *  · CODEX_HOME — 물려받은 값이 있으면 HOME 을 바꿔도 다른 폴더의 로그인을 잰다. 라이블리 세션은 CODEX_HOME 을 주입하지 않고
 *    늘 그 홈의 `.codex` 를 쓰므로(profiles.ts 머리말), 재는 자리도 같은 폴더를 보게 한다.
 */
const CLEAN_ENV_UNSET = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME"] as const;

/**
 * 사용자 설정의 앱 끄기를 덮어쓴다 — 그 사람이 config.toml 에 `[features] apps = false` 를 넣어 뒀으면 `app/installed` 가 전부
 *  꺼진 것으로 나와(실측) «연결한 앱이 없다 · 다시 연결하세요» 로 오판한다. 재려는 것은 계정에 무엇이 연결돼 있나다.
 *  `-c` 는 `app-server` 앞에 둔다(codex 의 전역 플래그 자리).
 */
const APPS_ON_FLAGS = "-c features.apps=true -c apps._default.enabled=true";

/**
 * 요청을 보낸 뒤 답을 기다리는 창(초) — 이 창이 지나 stdin 이 닫히면 서버가 끝난다. 실측 0.172.0 맥: account/read 1.2초 ·
 *  app/installed 0.6초. 매니지드 컨테이너의 느린 기동을 넉넉히 본다(훅 믿음 조회는 3초로 잡았다가 답이 4.3초에 와서 빈손이 됐다 — #5332).
 *  창 안에 답이 안 오면 그 답이 빠진 출력이 되고, 해석기가 probe-output 으로 받는다(목록으로 적지 않는다).
 */
export const CODEX_PROBE_WAIT_S = 8;

/**
 * `initialize` 를 보낸 뒤 나머지 요청을 보내기까지의 틈(초). 훅 믿음 조회(hooksListCmd)와 같은 1초다.
 *  이 틈이 서버 기동보다 짧아도 요청은 통로(파이프)에 쌓였다가 **보낸 차례대로** 읽힌다 — 0.172.0 에서 틈 없이 한 번에 보내도
 *  `configRequirements/read` 가 정상 답을 줬다(실측 2026-12-13 맥 · 계정은 읽지 않고 쟀다). 옛 codex(구성원 홈은 설치 때 판에 머문다)가
 *  초기화 전 요청을 거절하는지는 재지 못했다 — 그런 판이 보이면(`account-read-failed` 가 기동이 느린 자리에서만 난다) 부르는 쪽이 늘린다.
 */
export const CODEX_PROBE_INIT_WAIT_S = 1;

/**
 * 계정 식별 값을 지우는 sed 식 둘.
 *  ① 알려진 칸(email · workspaceName · userId · chatgptAccountId)의 문자열 값을 null 로 — JSON 모양은 그대로 둔다(해석기가 읽는다).
 *  ② 그 밖 어디든 이메일 모양이면 가린다 — 칸 이름이 바뀌거나 오류 문장에 메일이 섞여도 건너오지 않게(두 겹).
 */
const SCRUB_KEYS = String.raw`s/"(email|workspaceName|userId|chatgptAccountId)":[[:space:]]*"([^"\\]|\\.)*"/"\1":null/g`;
const SCRUB_EMAIL = String.raw`s/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/<email>/g`;

const q = (s: string): string => `'${String(s).replace(/'/g, "'\\''")}'`;

/**
 * (순수) 확인 스크립트 — 그 사람 자리에서 돈다. 셸 문자열에 사용자 입력이 없다(홈 경로는 우리가 만든 값 · 따옴표로 감싼다).
 *  ⚠ `initialize` 뒤에 `initialized` 알림을 보내야 다른 메서드가 열린다 — 그래서 한 번에 쏟지 않고 사이를 띄운다(hooksListCmd 와 같다).
 *  ⚠ 마지막 sleep 뒤 stdin 이 닫히면 서버가 스스로 끝난다(실측 — 종료 코드 0). 따로 죽이지 않는다.
 *  ⚠ codex 출력을 변수에 받았다가 sed 를 지나서만 찍는다. 파이프로 바로 sed 에 물리면 `$?` 가 sed 의 것이 돼 codex 가 시간 초과(124)로
 *    끝났는지 알 수 없다(sh 에는 pipefail 이 없다).
 *  waitS — 답을 기다리는 창(시험이 줄여 쓴다 · 매니지드에서 재 보고 모자라면 부르는 쪽이 늘린다).
 *  initWaitS — `initialize` 뒤의 틈(CODEX_PROBE_INIT_WAIT_S 머리말). 한 번의 확인은 이 둘을 더한 만큼 걸린다(고정 대기 — 기본 9초).
 */
export function codexProbeScript(home: string, waitS: number = CODEX_PROBE_WAIT_S, initWaitS: number = CODEX_PROBE_INIT_WAIT_S): string {
  const secs = (v: number): number => Math.max(0, Math.floor(Number(v) || 0));
  const rpc = (id: number | null, method: string, params?: unknown): string =>
    JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, ...(params === undefined ? {} : { params }) });
  const init = rpc(1, "initialize", { clientInfo: { name: "lively", title: "Lively", version: "1" } });
  const ready = rpc(null, "initialized", {});
  //  refreshToken:false — 로그인 파일을 읽기만 한다. 토큰 갱신을 시키면 같은 홈에서 도는 다른 codex 와 auth 를 동시에 고쳐 쓸 수 있다.
  const account = rpc(2, "account/read", { refreshToken: false });
  const requirements = rpc(3, "configRequirements/read");
  //  forceRefresh:true — 캐시가 아니라 지금 계정의 목록을 본다(방금 ChatGPT 에서 연결한 앱이 바로 보이게).
  const installed = rpc(4, "app/installed", { forceRefresh: true });
  const clean = `env ${CLEAN_ENV_UNSET.map((k) => `-u ${k}`).join(" ")} LIVELY_OFF=1 LIVELY_HOOKS_OFF=1`;
  const feed = `(printf '%s\\n' ${q(init)}; sleep ${secs(initWaitS)}; printf '%s\\n%s\\n%s\\n%s\\n' ${q(ready)} ${q(account)} ${q(requirements)} ${q(installed)}; sleep ${secs(waitS)})`;
  return [
    `export HOME=${q(home)}`,
    `command -v codex >/dev/null 2>&1 || { echo '@@nocli'; exit 0; }`,
    //  timeout 이 없는 자리(맥)면 그냥 돈다 — 게이트웨이 쪽 상한이 한 겹 더 있다(Claude 확인과 같다).
    `T=""; command -v timeout >/dev/null 2>&1 && T="timeout 60"`,
    `echo '@@codex'`,
    //  ⚠ `$(` 와 `(` 사이의 공백을 지우지 않는다 — 붙이면 `$((` 가 돼 dash(우분투의 /bin/sh · 매니지드)가 산술 확장으로 읽고
    //   «Syntax error: Missing '))'» 로 죽는다. 맥의 sh 는 bash 라 붙여도 돌아서, 맥에서만 도는 시험으로는 안 보인다(격리 리뷰 실측).
    `OUT=$( ${feed} | $T ${clean} codex ${APPS_ON_FLAGS} app-server 2>/dev/null); RC=$?`,
    `printf '%s\\n' "$OUT" | sed -E -e ${q(SCRUB_KEYS)} -e ${q(SCRUB_EMAIL)}`,
    `echo "@@exit $RC"`,
  ].join("\n");
}

/**
 * codex 가 «다시 로그인해야 한다» 고 말하는 문장(실행 파일 문자열 0.157.1 · 0.163.0 — 지식 chatgpt-apps-codex-measured-4930 §9):
 *  «refresh token has expired» · «refresh token was already used» · «signed in to another account … Please sign in again» · «Not logged in».
 *  `codex login status` 는 만료된 토큰도 «로그인됨» 이라 하므로(catalog.ts), 로그인이 실제로 살아 있는지는 서버에 물은 이 답으로만 안다.
 */
const LOGIN_EXPIRED_RE = /refresh token|could not be refreshed|sign in again|signed in to another account|not logged in/i;

type Rpc = { id?: unknown; result?: unknown; error?: unknown };
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
/** 오류 답이면 그 문장(사유 판정에만 쓰고 밖으로 싣지 않는다) · 아니면 null. */
const errorText = (m: Rpc): string | null => (m.error === undefined || m.error === null ? null : String(obj(m.error)?.message ?? m.error));

/**
 * (순수) 확인 스크립트 출력 → 목록 또는 사유. 목록의 이름은 업무 앱 표의 이름이고(표 밖 앱은 없다), 그대로
 *  recordMemberAiConnectors({provider:"chatgpt", servers}) 에 넘긴다.
 *
 *  사유(servers=null — 그 사람의 앱 줄은 **지난 값 그대로** 남는다):
 *   · no-cli             이 자리에 codex 가 없다.
 *   · probe-output       끝 표식(`@@exit`)이 없거나 · 세 답 가운데 하나라도 안 왔거나 · 모양이 다르다. 덜 온 목록을 «전부» 로 적으면
 *                        안 온 앱이 removed 가 된다 — 믿지 않는다.
 *   · timeout            codex 가 시간 초과(124)로 끝났다.
 *   · app-server-exit-N  codex 가 0 이 아닌 값으로 끝났다.
 *   · not-logged-in      로그인이 없다. ⚠ 이때 `app/installed` 는 오류가 아니라 **빈 목록**을 준다(실측) — 로그인을 먼저 보지 않으면
 *                        «연결한 앱이 하나도 없다» 로 읽혀 앱 줄이 전부 removed 가 된다.
 *   · api-key-login · not-chatgpt-login   ChatGPT 로그인이 아니다(ChatGPT 앱이 안 뜬다).
 *   · login-expired      로그인 파일은 있는데 서버가 거절했다(토큰 만료 · 이미 쓰인 토큰 · 다른 계정으로 바뀜).
 *   · external-policy    그 ChatGPT 워크스페이스가 Codex 앱을 꺼 뒀다 — 요구사항에 `apps=false` 가 있거나, 사용자 끄기를 덮어쓰고 쟀는데도
 *                        설치된 앱이 기본 앱까지 전부 꺼져 있다. 구성원이 «다시 연결» 로 풀 수 있는 일이 아니라서 목록으로 적지 않는다.
 *   · account-read-failed · apps-check-failed   그 밖의 오류 답.
 */
export function parseCodexProbeOutput(out: string): ProbeParse {
  const fail = (error: string): ProbeParse => ({ servers: null, error });
  const text = String(out ?? "");
  if (/^@@nocli\s*$/m.test(text)) return fail("no-cli");
  const startM = /^@@codex\s*$/m.exec(text);
  if (!startM) return fail("probe-output");
  const body = text.slice(startM.index + startM[0].length);
  //  끝 표식이 없으면 답이 끝까지 왔는지 모른다(자리 출력이 잘렸다).
  const exitM = /^@@exit (\d+)\s*$/m.exec(body);
  if (!exitM) return fail("probe-output");
  if (exitM[1] !== "0") return fail(exitM[1] === "124" ? "timeout" : `app-server-exit-${exitM[1]}`);

  //  서버는 알림(account/updated · remoteControl/status/changed …)도 같은 통로로 흘린다 — id 가 맞는 **답**만 고른다. 못 읽는 줄은 버린다.
  const answers = new Map<number, Rpc>();
  for (const line of body.slice(0, exitM.index).split("\n")) {
    if (!line.trim()) continue;
    let m: Rpc | null;
    try { m = obj(JSON.parse(line)) as Rpc | null; } catch { continue; }
    if (!m || typeof m.id !== "number" || (m.result === undefined && m.error === undefined)) continue;
    if (!answers.has(m.id)) answers.set(m.id, m);
  }

  // ① 로그인 — 목록보다 먼저 본다(위 not-logged-in 절).
  const acc = answers.get(2);
  if (!acc) return fail("probe-output");
  const accErr = errorText(acc);
  if (accErr !== null) return fail(LOGIN_EXPIRED_RE.test(accErr) ? "login-expired" : "account-read-failed");
  const accResult = obj(acc.result);
  if (!accResult) return fail("probe-output");
  const account = obj(accResult.account);
  if (!account) return fail("not-logged-in");
  //  type 만 읽는다(이메일·플랜·워크스페이스는 읽지 않는다). «apiKey» 는 codex 프로토콜의 값인데 API 키 로그인으로 잰 적은 없다 —
  //   값이 달라도 아래 줄이 «ChatGPT 로그인이 아니다» 로 받는다.
  const type = String(account.type ?? "");
  if (type === "apiKey") return fail("api-key-login");
  if (type !== "chatgpt") return fail("not-chatgpt-login");

  // ② 요구사항 — 답이 안 왔으면 믿지 않는다. 오류 답이면(그 메서드를 모르는 codex 등) 요구사항 없이 간다: 같은 사정은 아래 «전부 꺼짐» 이 한 번 더 잡는다.
  const req = answers.get(3);
  if (!req) return fail("probe-output");
  const reqErr = errorText(req);
  if (reqErr !== null && LOGIN_EXPIRED_RE.test(reqErr)) return fail("login-expired");
  const features = reqErr === null ? obj(obj(obj(req.result)?.requirements)?.featureRequirements) : null;
  if (features?.apps === false) return fail("external-policy");

  // ③ 설치된 앱.
  const inst = answers.get(4);
  if (!inst) return fail("probe-output");
  const instErr = errorText(inst);
  if (instErr !== null) return fail(LOGIN_EXPIRED_RE.test(instErr) ? "login-expired" : "apps-check-failed");
  //  모양은 `{apps:[…]}`(실측 0.172.0)다. 0.157.1 · 0.163.0 의 실측 기록은 목록을 바로 준 것으로 적혀 있어(다시 재지 못했다) 그 꼴도 받는다 —
  //   구성원 홈의 codex 는 설치 때 판에 머문다. 둘 다 아니면 믿지 않는다.
  const apps = Array.isArray(inst.result) ? inst.result : obj(inst.result)?.apps;
  if (!Array.isArray(apps)) return fail("probe-output");
  const installed = apps.filter((a): a is ChatgptInstalledApp => !!obj(a));
  if (chatgptAppsAllOff(installed)) return fail("external-policy");
  //  빈 목록 · 업무 앱 0개는 «다 봤는데 없다» 다. «원래 있던 것이 전부 사라졌다» 를 한 번으로 믿지 않는 것은 부르는 쪽 몫(needsEmptyConfirmation).
  return { servers: chatgptConnectorsOf(installed).map((c) => ({ name: c.app, status: c.status })), error: null };
}
