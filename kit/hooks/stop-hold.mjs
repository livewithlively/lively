// 턴 끝을 막은 훅이 «AI 가 이어 간다» 를 게이트웨이에 알린다 (#5964) — stop-writeback-gate · run-custom 이 import 하는 모듈(실행 훅 아님).
//
//  왜: work-flag 는 Stop 마다 idle 을 보낸다. 그런데 같은 Stop 에서 다른 훅이 {"decision":"block"} 을 내면 하네스는 턴을 끝내지 않고
//   AI 를 이어 가게 한다 — 그 idle 은 끝이 아니다. 데스크톱 앱은 busy→idle 을 «작업을 마쳤어요» 로 띄우므로, 사람은 알림을 받고
//   들어가 아직 돌고 있는 AI 를 본다(원준 2026-12-06 «아직 안끝났는데도 중간중간에 알림떠서 들어가보면 아직 계속 AI 세션 돌고있고»).
//   Stop 훅들은 나란히 돌아 누가 먼저 보고할지 모른다 — 게이트웨이(src/terminal/turn-done-notify.ts)가 끝 사건을 몇 초 가라앉히고,
//   이 «이어 간다» 가 그 앞이든 뒤든 그 idle 을 버린다.
//  보내는 것: POST /api/ui/terminal/sessions/<box>/active {state:"busy", hold:true}. 구 게이트웨이는 hold 를 모르고 busy 로만 읽는다(무해 —
//   AI 는 실제로 이어 간다).
//  자격·주소·세션은 work-flag 의 보고와 같은 규칙이다(라이블리가 띄운 box 세션에서만 · 토큰은 세션 파일 → env → ~/.lively/token).
//  ⚠ 토큰은 argv·로그·출력에 싣지 않는다. 실패는 조용히 false(fail-open — 알림이 한 번 일찍 뜰 뿐 턴은 막히지 않는다). 1.2초에 끊는다.
//  #6123 — 사람 세션 안에서 AI 가 띄운 **안쪽 실행**(`claude -p` · `codex exec`)의 턴은 박스의 턴이 아니다. 그 턴을 막았다고 박스를
//   «이어 간다(busy)» 로 묶으면, 바깥 AI 가 이미 턴을 마쳤어도 화면엔 돌고 있다고 뜨고 그 끝 알림이 버려진다 — 그래서 보내지 않는다
//   (판정은 nested-run.mjs 한 자리 · 부르는 쪽이 이미 쟀으면 nested 로 넘기고, 아니면 여기서 input·env 로 잰다).
import { workspaceRoute, workspaceCreds } from "./record-scope.mjs";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sessionTokenFromFile, resolveHarness } from "./harness-registry.mjs";
import { nestedRun } from "./nested-run.mjs";
import { hostEffects } from "./host-effects-port.mjs";

const BOX_RE = /^box-[A-Za-z0-9._-]{1,120}$/;

/**
 * 이 Stop 을 막았으니 AI 가 이어 간다고 알린다. 보냈으면 true.
 *  nested — 부르는 쪽이 이미 잰 «안쪽 실행인가»(run-custom). 없으면 input(훅 페이로드 — codex 대화 파일)·env 로 여기서 잰다.
 */
export async function reportStopHold({ env = process.env, home = homedir(), fetchImpl = null, timeoutMs = 1200, nested, input = null, harnessId } = {}) {
  try {
    const boxId = String(env.LIVELY_SESSION_ID || "").trim();
    if (!BOX_RE.test(boxId)) return false;
    if (nested ?? nestedRun({ harnessId: harnessId || resolveHarness([], env), payload: input, env })) return false;   // #6123 머리말
    const readCfg = (rel) => { try { return readFileSync(join(home, ".lively", rel), "utf8").trim(); } catch { return ""; } };
    const route = workspaceRoute({ env, input });
    const creds = route && workspaceCreds(route, "hook", env);
    const token = creds ? creds.token : sessionTokenFromFile("hook", home, (p) => readFileSync(p, "utf8"), env) || String(env.LIVELY_TOKEN || "").trim() || readCfg("token");
    if (!token) return false;
    const gw = creds ? creds.gw : (String(env.LIVELY_GATEWAY_URL || "").trim() || readCfg("gateway-url") || "http://localhost:8080").replace(/\/$/, "");
    const scope = {
      ...(boxId ? { "x-lively-session": boxId } : {}),
      ...(String(env.LVLY_TENANT_SLUG || "").trim() ? { "x-lively-workspace": String(env.LVLY_TENANT_SLUG).trim() } : {}),
    };
    const go = fetchImpl || ((...a) => hostEffects.fetch(...a));
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await go(`${gw}/api/ui/terminal/sessions/${encodeURIComponent(boxId)}/active`, {
        method: "POST", signal: ctl.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...scope },
        body: JSON.stringify({ state: "busy", hold: true }),
      });
      return !!r?.ok;
    } finally { clearTimeout(to); }
  } catch { return false; }
}

//  직접 실행(`node stop-hold.mjs`) — 진단용이자, 자격 우선순위 시험(hook-credential-precedence)이 이 모듈의 자격·주소 고르기를
//   실제 프로세스로 잰다. 훅이 import 할 때는 argv[1] 이 그 훅이라 돌지 않는다.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await reportStopHold();
