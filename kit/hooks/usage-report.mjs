#!/usr/bin/env node
// 구독 사용량(rate-limit 소진율 — 5시간·7일 창) 보고. 입구가 둘이고 통로(POST /api/ui/terminal/usage · 자격 · 스로틀 · fail-open)는 하나다.
//  ① Claude — statusLine 훅(이 파일의 main). 상시(managed) 세션에만 스폰타임 --settings 로 배선된다(src/terminal/catalog.ts managedStatusLineSpec).
//  ② Codex(#6302) — work-flag.mjs 가 코덱스 Stop(턴 끝)에서 reportCodexUsage 를 부른다(아래 «코덱스» 머리말).
//
// ── Claude(statusLine) ──
//  목적: Claude 구독 rate-limit 소진율(5시간·7일 창)을 게이트웨이로 보고해 관리탭 상시세션 목록에 보이게 한다.
//  왜 statusLine 인가: rate_limits 는 **statusLine stdin JSON 에만** 실린다 — hook stdin·REST 어디에도 없다(CC 문서 확인).
//   그래서 세션 안에서 도는 이 스크립트만이 그 값을 볼 수 있고, 그걸 POST 로 밖(게이트웨이)에 내보낸다.
//  값 존재 조건(CC 문서): rate_limits 는 **구독 계정(Pro/Max/Team)·그 세션 첫 API 응답 이후**에만 나타나고,
//   각 창(five_hour·seven_day)은 독립적으로 부재할 수 있다 → 없으면 조용히 아무것도 안 보낸다(가짜 0 금지).
//  rate limit 은 계정 단위 quota 라 게이트웨이가 **토큰의 계정**으로 키잉한다(이 스크립트는 boxId·account 를 모른다 —
//   토큰만 실으면 서버가 계정을 안다). 여기선 그저 rate_limits 를 그대로 전달한다.
//   #6302 — 서버는 (계정, 하네스)로 키잉한다(src/terminal/usage-store.ts). 이 입구의 본문은 종전 그대로 하네스를 싣지 않고, 서버가 claude 로 읽는다.
//
// ⚠ statusLine 은 여기선 **수집 통로로만** 쓴다 — 상태줄에 소진율을 표시하지 않는다(stdout 무출력).
//   rate_limits 를 볼 수 있는 유일한 자리가 statusLine stdin 이라 이 메커니즘을 쓸 뿐, **표시 면은 웹 UI**
//   (관리탭 상시세션 목록의 usage pill)다. 상태줄엔 아무것도 안 찍어 그 세션 화면을 바꾸지 않는다.
//  동작: 스로틀 통과 시에만 게이트웨이로 POST 하고 exit. statusLine 은 렌더마다 실행되는 핫패스라
//   POST 는 30초 스로틀 + 1.2초 타임박스 + fail-open(어떤 실패든 무해). 대부분의 렌더는 스로틀에 걸려
//   네트워크 I/O 없이 즉시 종료. 비활성화: LIVELY_OFF=1.
//
// ── 코덱스(#6302) ──
//  코덱스엔 상태줄 stdin 같은 통로가 없다. 대신 대화 기록(rollout — ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl)의
//   `event_msg/token_count` 줄에 그 순간의 rate_limits 가 실린다(codex-cli 0.172.0 실측 2026-12-15):
//     {"timestamp":"2026-12-15T08:56:17.844Z","type":"event_msg","payload":{"type":"token_count","info":{…},
//      "rate_limits":{"limit_id":"codex","primary":{"used_percent":12.0,"window_minutes":300,"resets_at":1797341512},
//                     "secondary":{"used_percent":20.0,"window_minutes":10080,"resets_at":1797354528},"credits":{…},"plan_type":"unknown",…}}}
//   resets_at 은 epoch **초**다 — Claude 상태줄과 같은 단위라 서버·화면이 그대로 쓴다.
//  보고 시점 = Stop(턴 끝). **새 훅 엔트리를 만들지 않는다** — 코덱스는 훅을 (이벤트·matcher·명령·그룹 순번)으로 신뢰해서
//   새 엔트리는 멤버마다 다시 신뢰해야 켜진다. 이미 신뢰된 work-flag Stop 엔트리가 이 함수를 부른다.
//  읽기 판정(전부 이 맥의 대화 기록 실측 — 6~12월 253개 파일):
//   · 창은 **길이(window_minutes)로** 칸에 맞춘다 — primary/secondary 순서가 아니다. 무료 판은 primary 가 30일(43200)이고 secondary 가
//     없었다(2026-06 21건). 모르는 길이는 버린다 — 5시간·7일 칸에 30일 값을 넣지 않는다.
//   · limit_id 가 "codex" 가 아닌 스냅샷(실측 "premium" — 창이 둘 다 null)은 다른 한도 칸이다. 건너뛰고 그 앞의 codex 스냅샷을 쓴다.
//   · 마지막 token_count 에 rate_limits 가 없으면(API 키 로그인) 모름이다 — 아무것도 안 보낸다(가짜 0 금지, 위와 같은 원칙).
//   · 꼬리 256KB 만 읽는다(대화 기록은 수십 MB). 턴 끝의 마지막 token_count 는 끝에서 3KB 안이었다(최근 78개 실측 최대 2,934바이트).
//   · 서버 TTL(15분)보다 오래된 스냅샷과 리셋 시각이 이미 지난 창은 버린다. 서버는 **받은 시각**을 값의 시각으로 적으므로, 옛 스냅샷을
//     보내면 «모름» 이어야 할 값이 새 값처럼 15분 더 산다(모델 호출 없이 끝난 턴 · 이어 연 옛 대화).
import { readFileSync, writeFileSync, statSync, mkdirSync, openSync, readSync, closeSync, fstatSync } from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { sessionTokenFromFile } from "./harness-registry.mjs";   // #4135 — 세션 토큰 파일(같은 디렉터리 — 설치 시 평평하게 복사된다)
import { join } from "node:path";
import { pathToFileURL } from "node:url";
// 네트워크는 HostEffects 경계를 통과한다(kit R5 격리 계약 — work-flag.mjs 와 동형). 직접 fetch 는 테스트 격리 린트가 막는다.
import { hostEffects } from "./host-effects-port.mjs";

const fetch = (...args) => hostEffects.fetch(...args);

const THROTTLE_MS = 30_000;
const CODEX_TAIL_BYTES = 256 * 1024;
//  서버 usage-store 의 TTL 과 같은 값 — 그보다 오래된 스냅샷은 서버에서도 «모름» 이어야 한다.
const CODEX_SNAPSHOT_MAX_AGE_MS = 15 * 60 * 1000;
//  코덱스 창 길이(분) → 우리 칸. 이 둘 말고는 칸이 없다(관리탭 배지가 5시간·7일 두 칸이다).
const CODEX_WINDOW_SLOTS = new Map([[300, "five_hour"], [10080, "seven_day"]]);

// ── 순수 로직(테스트 대상) ────────────────────────────────────────────────

/** stdin JSON 에서 rate_limits 를 정규화. 유효 창이 하나도 없으면 null(보낼 것 없음). */
export function extractRateLimits(input) {
  const rl = input && typeof input === "object" ? input.rate_limits : null;
  if (!rl || typeof rl !== "object") return null;
  const win = (w) => {
    if (!w || typeof w !== "object" || typeof w.used_percentage !== "number" || !Number.isFinite(w.used_percentage)) return undefined;
    return { used_percentage: w.used_percentage, resets_at: typeof w.resets_at === "number" ? w.resets_at : null };
  };
  const five_hour = win(rl.five_hour);
  const seven_day = win(rl.seven_day);
  if (!five_hour && !seven_day) return null;
  return { ...(five_hour ? { five_hour } : {}), ...(seven_day ? { seven_day } : {}) };
}

/** 값 시그니처(정수 % 만) — 이게 바뀌면 스로틀을 뚫고 즉시 보고한다(급변 반영). */
export function usageSignature(rl) {
  if (!rl) return "";
  const p = (w) => (w ? Math.round(w.used_percentage) : "-");
  return `${p(rl.five_hour)}/${p(rl.seven_day)}`;
}

/** 보고할까 — 이전 시그니처와 다르거나(값 변화), 마지막 시도 후 throttleMs 지났으면. */
export function shouldReport(prevSig, curSig, lastAtMs, nowMs, throttleMs = THROTTLE_MS) {
  if (prevSig !== curSig) return true;
  return (nowMs - lastAtMs) >= throttleMs;
}

/**
 * 코덱스 rate_limits 스냅샷 → 상태줄과 같은 꼴({ five_hour?, seven_day? }) | null.
 *  창은 window_minutes 로 칸을 정한다(순서 무관 · 모르는 길이는 버림). nowMs 를 주면 리셋 시각이 이미 지난 창도 버린다.
 */
export function codexWindows(rl, nowMs = null) {
  if (!rl || typeof rl !== "object") return null;
  const slots = {};
  for (const w of [rl.primary, rl.secondary]) {
    if (!w || typeof w !== "object") continue;
    const slot = CODEX_WINDOW_SLOTS.get(w.window_minutes);
    if (!slot || slots[slot]) continue;
    if (typeof w.used_percent !== "number" || !Number.isFinite(w.used_percent)) continue;
    const resets = typeof w.resets_at === "number" && Number.isFinite(w.resets_at) ? w.resets_at : null;
    if (nowMs !== null && resets !== null && resets * 1000 <= nowMs) continue;   // 이미 리셋된 창 — 그 소진율은 지난 창의 것이다
    slots[slot] = { used_percentage: w.used_percent, resets_at: resets };
  }
  const { five_hour, seven_day } = slots;
  if (!five_hour && !seven_day) return null;
  return { ...(five_hour ? { five_hour } : {}), ...(seven_day ? { seven_day } : {}) };
}

/**
 * 코덱스 대화 기록 꼬리(줄 경계에서 시작하는 텍스트)에서 **가장 최근의 codex 한도 스냅샷** → { five_hour?, seven_day? } | null.
 *  뒤에서부터 token_count 줄을 찾는다. 마지막 token_count 에 rate_limits 가 없으면 null(API 키 — 모름).
 *  limit_id 가 "codex" 가 아닌 스냅샷은 건너뛴다(다른 한도 칸). nowMs 를 주면 maxAgeMs 보다 오래된 스냅샷도 null 이다.
 */
export function codexRateLimitsFromTail(text, { nowMs = null, maxAgeMs = CODEX_SNAPSHOT_MAX_AGE_MS } = {}) {
  const lines = String(text || "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"token_count"')) continue;
    let o;
    try { o = JSON.parse(lines[i]); } catch { continue; }   // 쓰는 중인 반쪽 줄
    if (!o || o.type !== "event_msg" || o.payload?.type !== "token_count") continue;
    const rl = o.payload.rate_limits;
    if (!rl || typeof rl !== "object") return null;
    if (rl.limit_id != null && rl.limit_id !== "codex") continue;
    if (nowMs !== null) {
      const at = Date.parse(String(o.timestamp ?? ""));
      if (Number.isFinite(at) && nowMs - at > maxAgeMs) return null;
    }
    return codexWindows(rl, nowMs);
  }
  return null;
}

// ── IO ────────────────────────────────────────────────────────────────────

/**
 * 파일 끝 n 바이트를 **줄 경계에서 시작하는** 텍스트로. 한 바이트 더 읽어 그 바이트까지의 첫 조각을 버린다 —
 *  그 바이트가 줄바꿈이면 첫 줄은 온전한 줄이라 남고, 아니면 잘린 첫 줄이 통째로 빠진다. 못 읽으면 던진다.
 */
export function readRolloutTail(path, n = CODEX_TAIL_BYTES) {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - n - 1);
    const buf = Buffer.alloc(size - start);
    let b = buf.subarray(0, readSync(fd, buf, 0, buf.length, start));
    if (start > 0) { const nl = b.indexOf(10); b = nl < 0 ? Buffer.alloc(0) : b.subarray(nl + 1); }
    return b.toString("utf8");
  } finally { closeSync(fd); }
}

/** 코덱스 대화 기록 → 보낼 rate_limits | null(못 읽음 · 한도 없음 · 오래됨). */
export function readCodexRateLimits(path, { nowMs = Date.now(), tailBytes = CODEX_TAIL_BYTES } = {}) {
  try { return codexRateLimitsFromTail(readRolloutTail(path, tailBytes), { nowMs }); } catch { return null; }
}

/**
 * 토큰·게이트웨이 — 사람이 연 셸이면 ~/.lively/{token,gateway-url} 이, 라이블리가 띄운 pane(LIVELY_SESSION_ID)이면
 *  env 가 이긴다(#959 — 근거 전문은 hooks/session-preload.mjs 의 «훅의 자격·주소 우선순위» 주석).
 *  #4135 — 세션 토큰 파일이 있으면 그것이 먼저다(게이트웨이가 이 세션 앞으로 나중에 실어 준 정본 — harness-registry sessionTokenFile 머리말).
 */
import { workspaceRoute, workspaceCreds } from "./record-scope.mjs";
export function usageCreds({ env = process.env, home = homedir(), readFile = (p) => readFileSync(p, "utf8") } = {}) {
  const route = workspaceRoute({ env });
  if (route) return { ...workspaceCreds(route, "hook", env), boxId: String(env.LIVELY_SESSION_ID || "").trim() };
  const readCfg = (rel) => { try { return String(readFile(join(home, ".lively", rel))).trim(); } catch { return ""; } };
  const spawned = !!String(env.LIVELY_SESSION_ID || "").trim();
  const pickCred = (envName, fileVal) => {
    const v = String(env[envName] || "").trim();
    return (spawned ? (v || fileVal) : (fileVal || v)) || "";
  };
  const token = sessionTokenFromFile("hook", home, readFile, env) || pickCred("LIVELY_TOKEN", readCfg("token"));
  const gw = (pickCred("LIVELY_GATEWAY_URL", readCfg("gateway-url")) || "http://localhost:8080").replace(/\/$/, "");
  return { token, gw, boxId: String(env.LIVELY_SESSION_ID || "").trim() };
}

/**
 * 사용량 한 번 보내기(두 입구 공용) — 스로틀(값이 바뀌었거나 30초 지났을 때만) · 자격 · 1.2초 타임박스 · fail-open.
 *  stateName = 스로틀 상태 파일 이름(~/.lively/usage-state/ 안). harness 를 주면 본문에 싣는다(안 주면 종전 본문 — 서버가 claude 로 읽는다).
 *  creds 를 안 주면 스로틀을 통과한 뒤에만 읽는다(상태줄 핫패스 — 대부분의 렌더가 파일 읽기 없이 끝난다).
 * @returns {"sent"|"throttled"|"no-token"|"failed"}
 */
export async function sendUsage(rl, { stateName, harness = null, env = process.env, home = homedir(), nowMs = Date.now(), creds = null, fetchImpl = fetch } = {}) {
  // 스로틀 판정 — 상태 파일(시그니처 + mtime).
  //  ⚠ 상태파일은 **홈(~/.lively/)** 에 둔다(공유 /tmp 아님). 이 훅은 스로틀이 무력화되면 "보고 안 함"이 아니라
  //   **렌더마다 POST**(1.2s 타임박스)로 기운다 — 공유 /tmp 를 다른 OS 유저가 0700 로 선점하면 EACCES 로
  //   매번 prevSig="" → 게이트웨이 연타. 홈은 이 유저 소유·격리라 그 표면이 없다(work-flag 는 실패해도 플래그만
  //   놓쳐 무해해서 /tmp 를 쓰지만, 이 훅은 네트워크 핫패스라 격리가 필요하다).
  const dir = join(home, ".lively", "usage-state");
  const stateFile = join(dir, stateName);
  const curSig = usageSignature(rl);
  let prevSig = ""; let lastAt = 0;
  try { prevSig = readFileSync(stateFile, "utf8").trim(); lastAt = statSync(stateFile).mtimeMs; } catch { /* 첫 보고 */ }
  if (!shouldReport(prevSig, curSig, lastAt, nowMs)) return "throttled";

  const { token, gw, boxId } = creds || usageCreds({ env, home });
  if (!token) return "no-token";   // 토큰 없으면 조용히 끝

  // 시도했음을 먼저 기록(성공·실패 무관 — 스로틀은 '시도' 기준이라 게이트웨이가 잠깐 죽어도 핫패스를 안 때린다).
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(stateFile, curSig); } catch { /* fail-open */ }

  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), 1200);
  try {
    const hdrs = { "content-type": "application/json", authorization: `Bearer ${token}` };
    if (boxId) hdrs["x-lively-session"] = boxId;
    await fetchImpl(`${gw}/api/ui/terminal/usage`, { method: "POST", signal: ctl.signal, headers: hdrs,
      body: JSON.stringify({ rate_limits: rl, ...(harness ? { harness } : {}) }) });
    return "sent";
  } catch { return "failed"; }   // fail-open — 게이트웨이 다운/타임아웃이 상태줄·턴 끝을 막지 않는다
  finally { clearTimeout(to); }
}

/**
 * 코덱스 Stop 한 번의 보고(work-flag 가 부른다 — «코덱스» 머리말). 대화 기록이 없거나 · 한도가 없거나 · 못 읽으면 아무것도 안 보낸다.
 *  스로틀 상태는 세션이 아니라 **(게이트웨이, 토큰)** 마다 하나다. 이 Stop 은 모든 코덱스 세션에서 돌아(상시 세션에만 얹히는 상태줄과 다르다)
 *   세션마다 파일을 두면 홈에 끝없이 쌓이고, 한도는 그 홈의 코덱스 로그인 하나의 것이라 세션을 갈라 셀 이유도 없다. 토큰을 넣는 이유 —
 *   공유 홈 박스에선 여러 사람의 세션이 한 홈에서 도는데, 토큰을 안 가르면 한 사람의 보고가 30초마다 다른 사람의 같은 값 보고를 삼킨다.
 * @returns {"sent"|"throttled"|"no-token"|"failed"|"none"}
 */
export async function reportCodexUsage({ payload, env = process.env, home = homedir(), nowMs = Date.now(), fetchImpl = fetch, tailBytes = CODEX_TAIL_BYTES } = {}) {
  const path = typeof payload?.transcript_path === "string" ? payload.transcript_path.trim() : "";
  if (!path) return "none";
  const rl = readCodexRateLimits(path, { nowMs, tailBytes });
  if (!rl) return "none";
  const creds = usageCreds({ env, home });
  if (!creds.token) return "no-token";
  const id = createHash("sha256").update(`${creds.gw}\n${creds.token}`).digest("hex").slice(0, 16);
  return sendUsage(rl, { stateName: `codex-${id}.usage`, harness: "codex", env, home, nowMs, creds, fetchImpl });
}

function readStdin(ms = 1500) {
  return new Promise((resolve) => {
    let buf = "";
    const t = setTimeout(() => resolve(buf), ms);
    try { process.stdin.setEncoding("utf8"); } catch { /* no tty */ }
    process.stdin.on("data", (c) => { buf += c; });
    process.stdin.on("end", () => { clearTimeout(t); resolve(buf); });
    process.stdin.on("error", () => { clearTimeout(t); resolve(buf); });
  });
}

async function main() {
  if (process.env.LIVELY_OFF === "1" || process.env.LIVELY_HOOKS_OFF === "1") process.exit(0);
  const raw = await readStdin();
  let input; try { input = JSON.parse(raw); } catch { process.exit(0); }
  const rl = extractRateLimits(input);
  // 상태줄엔 아무것도 출력하지 않는다 — 표시 면은 웹 UI(usage pill). 여기선 수집만.
  if (!rl) process.exit(0); // 보낼 값 없음(구독 아님·첫 응답 전·둘 다 부재)
  const sid = String(input?.session_id ?? "nosid").replace(/[^A-Za-z0-9._-]/g, "_");
  await sendUsage(rl, { stateName: `${sid}.usage` });   // 스로틀 상태는 세션별(상시 세션의 상태줄 — 세션 수가 작다)
  process.exit(0);
}

// import 로 불릴 땐(테스트 · work-flag) main 을 돌리지 않는다 — 순수 함수만 노출.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
