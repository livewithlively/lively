#!/usr/bin/env node
// SessionStart 훅 — 게이트웨이에서 펜딩 현황을 받아 짧은 한국어 컨텍스트 블록을 세션 컨텍스트로 주입한다.
// 하네스 무관(D5): 출력 형태만 LIVELY_HARNESS 로 분기한다(아래 emitContext). 로직은 단일.
//   - Claude Code: stdout 의 raw 텍스트 + exit 0 = 세션 컨텍스트로 주입(검증된 공식 계약).
//   - Codex(0.138+): SessionStart 출력은 JSON 봉투 필수 —
//       {"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"…"}}
//     (raw 텍스트는 Codex 가 무시한다. 확인: codex 0.138.0 임베드 스키마 session-start.command.output.)
//   어댑터가 훅 command 에 LIVELY_HARNESS=codex 를 박아 분기를 결정한다(미설정 시 raw=Claude 기본).
// 페일오픈: 토큰/게이트웨이/네트워크 어떤 실패든 조용히 exit 0 — 실제 작업 세션을 절대 막지 않는다.
// stdin 은 기록 범위 판정·세션 id 가 필요할 때만 짧게(300ms 상한 — readHookInput) 읽는다(hang 원천 차단). 토큰 값은 절대 출력/로깅하지 않는다.
// 비활성화(incognito): LIVELY_OFF=1 (구 LIVELY_HOOKS_OFF — back-compat alias). OFF 면 정적·라이브 둘 다 미주입.
// 부수효과(주입 외): 런타임설정 갱신 · auto-approve reconcile · 배선 자기치유/dedup · **키트 자가 업데이트 트리거**
//   (#858 — 게이트웨이 kit_version ≠ 로컬 스탬프면 self-update.mjs 를 detached 로 띄운다. 적용은 다음 세션.)
// 주입물: [정적 org-context (~/.lively/context.md — 어댑터가 설치 시 발행, 토큰/시크릿 없음)]
//        + [라이브 현황 (게이트웨이, 토큰 필요)]. 어느 쪽이든 있으면 주입, 둘 다 없으면 무동작(fail-open).
//   ※ Codex 는 ~/.codex/AGENTS.md 로 정적 org-context 를 네이티브 로드하므로(어댑터가 발행), 본 훅의
//     정적 블록은 Claude 와의 동작 패리티/이중 안전망용이다(중복돼도 무해 — 같은 비밀-없는 텍스트).
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, realpathSync, rmSync, chmodSync, statSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// 하네스별 규약(주입 봉투·배선 방식·자동승인 표면·자산 재로드)은 표에서 온다 — 하네스 이름으로 분기하지 않는다.
//  ⚠ HARNESS 상수 자체는 **종전 계산식을 유지**한다(빈 문자열 가능): 이 값은 self-update 인자로도 넘어가는데,
//   여기서 "claude" 로 기본값을 채우면 종전에 인자를 안 넘기던 경로가 넘기게 되어 동작이 바뀐다.
//   표 조회(harness())가 알아서 claude 로 폴백하므로 분기 결과는 종전과 같다.
import { harness, isForeignGrokInvocation, isForeignCursorInvocation, sessionTokenFromFile } from "./harness-registry.mjs";
import { hostEffects } from "./host-effects-port.mjs";
import { nestedRun } from "./nested-run.mjs";
import { workspaceRoute, workspaceCreds, workspaceNotice, noteSingleSession, prepareWorkspace, machineDir, livelyDirOf, syncScopeSettings, decideRecordScope, sessionDirOf, outsideNotice, insideNotice, markStartedOutside, clearStartedOutside, sessionOff, sessionOffNotice, isSessionId, sessionReadonly, modeHint, hookSessionId } from "./record-scope.mjs";

const execFileSync = (...args) => hostEffects.execFileSync(...args);
const spawn = (...args) => hostEffects.spawn(...args);
const fetch = (...args) => hostEffects.fetch(...args);

// #1750 — 세션 소속 신호: 게이트웨이가 x-lively-session(→ 세션 정본 gw_session_map)·x-lively-workspace 로
//  이 세션의 워크스페이스 컨텍스트를 되찾는다. 안 실으면 primary 로 간주되므로(폴백) secondary 세션의
//  훅 호출이 조용히 primary 데이터를 읽고 쓴다 — dev '다온' 실측이 정확히 그 사고다.
const SCOPE_HDRS = {
  ...(String(process.env.LIVELY_SESSION_ID || "").trim() ? { "x-lively-session": String(process.env.LIVELY_SESSION_ID).trim() } : {}),
  ...(String(process.env.LVLY_TENANT_SLUG || "").trim() ? { "x-lively-workspace": String(process.env.LVLY_TENANT_SLUG).trim() } : {}),
};


// grok compat 이중발화 가드(#1701) — grok 은 ~/.claude/settings.json 의 우리 훅을 기본값으로 그대로 실행한다.
//  그 사본이면 조용히 비켜선다(정본은 grok-adapter 가 LIVELY_HARNESS=grok 으로 스폰하는 경로).
// #4927 — Cursor 도 같은 compat 로 이 훅을 돌린다(CLI 는 끌 수 없다). 정본은 cursor-adapter 가 LIVELY_HARNESS=cursor 로 띄우는 경로.
if (isForeignGrokInvocation() || isForeignCursorInvocation()) process.exit(0);

let routedDir = null;
const OFF = process.env.LIVELY_OFF === "1" || process.env.LIVELY_HOOKS_OFF === "1";
// 읽기전용 세션(#1007+) — 세션 pane 에 -e LIVELY_MODE=readonly 로 주입된다(게이트웨이 헤더 x-lively-mode 와 같은 값).
//  주입 컨텍스트 맨 앞에 배너를 붙여 AI 가 '이 세션은 스토어에 안 쓴다'를 명확히 알게 한다(없는 writeback 툴을 찾는 혼란 방지).
//  세션 **안에서** 읽기전용으로 바꾼 세션(record-scope.mjs «세션 모드» — 표식)이 다시 시작할 때(이어 열기 · 압축 뒤)도 같은 배너를 붙인다.
//   그 세션은 쓰는 도구가 목록에는 남고 부를 때 막히므로(러너 PreToolUse) 문구만 그에 맞춘다 — markReadonly() 가 둘을 함께 바꾼다.
let READONLY = (process.env.LIVELY_MODE || "").trim().toLowerCase() === "readonly";
const READONLY_OPENED = READONLY;   // 띄울 때 정한 읽기전용 — 세션 안에서 일반으로 못 푼다(켜짐 알림이 그렇게 말한다)
const roBanner = (marked, hint = "/lively-mode") => [
  "## ⚠ 읽기전용 세션 (read-only, #1007)",
  "이 세션은 라이블리 컨텍스트 스토어에 **쓰지 않습니다**. 지식·프로젝트·작업·카테고리·자료·활동·도메인맵의 저장/수정 툴",
  marked ? "(knowledge_save·activity_log·project/task 생성·category_update·source_save 등)은 이 세션에서 **막혀 있습니다**(부르면 거절됩니다)."
    : "(knowledge_save·activity_log·project/task 생성·category_update·source_save 등)은 이 세션에서 **비활성**입니다(tools/list 에 없음, REST 는 403).",
  "그러니 세션 마무리의 컨텍스트 스토어 기록(writeback)을 **시도하지 마세요** — WIKI 인덱스·AGENTS.md 의 '기록하라' 규칙은 이 읽기전용 세션엔 적용되지 않습니다.",
  marked ? `읽기·검색·분석·코드작업(파일 편집·빌드·커밋)은 정상입니다. 사람이 이 세션 안에서 읽기전용으로 바꿔 둔 것이다 — 남길 조직 기록은 사람이 다시 켠 뒤(${hint} on)에 하세요.`
    : "읽기·검색·분석·코드작업(파일 편집·빌드·커밋)은 정상입니다. 기밀 작업이 끝난 뒤 남길 조직 기록은 읽기전용을 끈 일반 세션에서 하세요.",
].join("\n");
let RO_BANNER = roBanner(false);
function markReadonly() { READONLY = true; RO_BANNER = roBanner(true, modeHint(HARNESS)); }
const withRo = (t) => READONLY ? (RO_BANNER + "\n\n" + (t || "")).trimEnd() : t;
// ⚠ OFF 차단은 main() 안에서 한다(모듈 최상단 process.exit 금지) — main-guard(#959) 이후 이 파일은 test 가
//  reconcileExtPullWiring 을 import 한다. 최상단에서 exit 하면 토큰/OFF 상태에 따라 import 가 프로세스를 죽여
//  단언이 0개 실행되고도 exit 0(가짜 통과)이 된다(diff-reviewer #959 지적). 클린룸(OFF 시 토큰 미read)은 아래 TOKEN 가드로 유지.

// 어드민 런타임 설정 — ~/.lively/hooks-config.json 의 hooks[name]===false 면 비활성(fail-open: 못 읽으면 활성).
function hookDisabled(name) {
  try {
    const c = JSON.parse(readFileSync(join(routedDir || livelyDirOf(), "hooks-config.json"), "utf8"));
    return !!(c && c.hooks && c.hooks[name] === false);
  } catch { return false; }
}

// 하네스: --harness <name> argv(크로스플랫폼) 우선, 없으면 LIVELY_HARNESS env(back-compat).
//  Windows 는 `env VAR=val` 프리픽스를 못 쓰므로 argv 로 전달받는다.
const HARNESS = (() => {
  const i = process.argv.indexOf("--harness");
  return ((i > -1 ? process.argv[i + 1] : "") || process.env.LIVELY_HARNESS || "").toLowerCase();
})();

// 하네스별 컨텍스트 주입 출력. text 가 비면 아무것도 안 쓴다(무출력 = 무주입).
//   codex → JSON 봉투(additionalContext), 그 외(claude/미설정) → raw 텍스트.
//   opts.reloadSkills(Claude 전용, 자산 sync 자기치유가 이번 세션에 스킬을 materialize 했을 때):
//   raw 텍스트론 신호를 실을 수 없어 JSON 봉투(additionalContext+reloadSkills)로 전환 — 공식 SessionStart 계약.
//   켜짐 알림(ON_NOTICE — 아래 scopeGate 가 정한다)이 있으면 사람에게 한 줄(systemMessage)과 AI 안내(맥락 앞)를 함께 싣는다.
//   한 줄은 raw 텍스트에 실을 수 없어 클로드도 JSON 봉투로 낸다(꺼짐 알림과 같은 두 칸). 훅 출력을 버리는 하네스
//   (contextEnvelope "file" — opencode·antigravity·grok)는 실을 자리가 없어 종전 출력 그대로다.
//   opts.contextOff(세션 맥락 주입을 관리자가 끈 조직) — AI 안내는 빼고 사람에게 한 줄만 남긴다.
let ON_NOTICE = null;
function emitContext(text, opts = {}) {
  const h = harness(HARNESS);
  const reload = !!opts.reloadSkills && h.reloadAssets;
  const n = h.contextEnvelope !== "file" ? ON_NOTICE : null;
  const ai = n && !opts.contextOff ? n.ai : "";
  //  읽기전용 배너(#1007)는 맨 앞을 지킨다 — 켜짐 안내는 그 바로 뒤, 회사 맥락 앞이다.
  const body = (ai && READONLY && String(text || "").startsWith(RO_BANNER)
    ? [RO_BANNER, ai, String(text).slice(RO_BANNER.length).trim()] : [ai, text]).filter(Boolean).join("\n\n");
  const line = n ? n.user : "";
  if (!body && !reload && !line) return;
  if (h.contextEnvelope === "json" || reload || n) {
    const out = { hookEventName: "SessionStart" };
    if (body) out.additionalContext = body;
    if (reload) out.reloadSkills = true;
    process.stdout.write(JSON.stringify({ ...(line ? { systemMessage: line } : {}), hookSpecificOutput: out }) + "\n");
  } else {
    process.stdout.write(text + "\n");
  }
}

const readLocal = (rel) => {
  try { return readFileSync(join(routedDir || livelyDirOf(), rel), "utf8").trim() || null; }
  catch { return null; }
};

// 정적 org-context (토큰 무관 — cross-repo user-level 전달의 핵심). 동기·저렴, 4.5s 네트워크 타임박스 밖.
let STATIC = readLocal("context.md");

// 플러그인 설치 경로(#1473) — Claude Code 플러그인의 userConfig 값은 훅 프로세스에 CLAUDE_PLUGIN_OPTION_<KEY> 로 export 된다.
//  키트 설치(curl|sh)는 ~/.lively/{token,gateway-url} 파일을 깔지만 플러그인 설치는 그 파일이 없다 — 그래서 env 폴백을 둔다.
const pluginOpt = (key) => (process.env[`CLAUDE_PLUGIN_OPTION_${key}`] || "").trim();

// ★ 훅의 자격·주소 우선순위 — **이 pane 을 라이블리가 띄웠나**(LIVELY_SESSION_ID)로 갈린다. 다른 훅은 이 주석을 정본으로 가리킨다.
//  · 사람이 연 셸(LIVELY_SESSION_ID 없음): 플러그인 > ~/.lively 파일 > LIVELY_* env.
//    env 는 오버라이드가 아니라 '파일의 캐시'다(#916·#2617 의 훅 판) — 설치기가 rc 에 `export LIVELY_TOKEN="$(cat ~/.lively/token)"`
//    를 심으므로 재로그인·주소 변경 뒤 그 셸의 env 는 옛 값이고, env 가 이기면 훅만 옛 신원으로 조용히 붙는다(둘 다 유효한
//    토큰이면 401 도 안 난다). CLI(lively.mjs token()/gateway())·MCP 프록시와 같은 판정이다.
//  · 라이블리가 띄운 pane(LIVELY_SESSION_ID 있음): LIVELY_* env > 플러그인 > 파일 — 종전 순서 그대로다.
//    여기서 env 는 캐시가 아니라 **띄운 쪽이 그 세션 몫으로 실은 값**이다: 공유 홈 박스의 세션 훅 토큰(#1719,
//    terminal/sessions.ts mintSessionHookToken — 파일은 키트를 깐 사람 것) · 위탁 판의 게이트웨이 주소(#4012 T5,
//    node/tasks.ts taskGatewayEnvArgs — 파일은 그 머신의 로컬 로그인이라 다른 워크스페이스일 수 있다).
//    이 자리에서 파일이 이기면 세션 보고·맥락 주입이 남의 신원·남의 워크스페이스로 나간다(#959 리뷰에서 막은 회귀).
//  · 플러그인 값은 늙지 않는다(하네스가 매 훅마다 현재 설정을 export) — 그래서 어느 쪽이든 파일보다 앞이다(#1473).
//  · 어느 쪽이든 없는 칸은 다음 칸으로 폴백한다(플러그인·프로비저닝·CI). 셋 다 없으면 종전 기본값.
const SPAWNED = !!(process.env.LIVELY_SESSION_ID || "").trim();
const pickCred = (envName, pluginKey, fileVal) => {
  const env = (process.env[envName] || "").trim();
  return (SPAWNED ? (env || pluginOpt(pluginKey) || fileVal) : (pluginOpt(pluginKey) || fileVal || env)) || "";
};

// OFF 면 토큰 파일도 안 읽는다(클린룸 유지 — 종전 최상단 exit 이 하던 일). !TOKEN 시 정적만 주입하는 처리는 main() 에서.
//  #4135 — 세션 토큰 파일이 있으면 그것이 먼저다(게이트웨이가 이 세션 앞으로 나중에 실어 준 정본 — harness-registry sessionTokenFile 머리말).
let TOKEN = OFF ? "" : (sessionTokenFromFile("hook", homedir(), (p) => readFileSync(p, "utf8")) || pickCred("LIVELY_TOKEN", "TOKEN", readLocal("token")));

let GW = (pickCred("LIVELY_GATEWAY_URL", "GATEWAY_URL", readLocal("gateway-url")) || "http://localhost:8080").replace(/\/$/, "");

// 플러그인 모드 자격 미러(#1473) — 플러그인 설정값을 `~/.lively` 파일로도 굳힌다. **조직 스킬 본문과 lively CLI 가
//  그 파일을 전제로 REST 를 호출**하기 때문이다(예: curl -H "Bearer $(cat ~/.lively/token)").
//  ⚠ 실측(2026-08-04): `sensitive: true` 인 userConfig 값은 **훅 프로세스 env 로 오지 않는다**(공식 문서의
//   "All values are exported to hook processes" 와 다르다 — 비민감 값만 왔다). 그래서 실제로 이 함수가 굳히는 건
//   gateway-url 이고, **토큰은 플러그인의 scripts/login.mjs(디바이스 코드)가 직접 쓴다.** 아래 로직은 키 종류를 가리지
//   않으므로 향후 sensitive 전달이 열려도 그대로 동작한다.
//  소유권 규칙: **플러그인이 만든 파일만 플러그인이 갱신한다.** 키트가 깐 파일은 절대 덮지 않는다(설치 경로 충돌 방지).
//   → plugin-managed.json 에 이 훅이 만든 파일명을 남겨 그걸로 판정한다. 그 목록에 없는 기존 파일은 건드리지 않는다.
//  OFF(인코그니토)면 아무것도 쓰지 않는다 — 클린룸에서 토큰이 디스크에 남으면 안 된다.
export function mirrorPluginCreds() {
  if (OFF) return;
  const want = { token: pluginOpt("TOKEN"), "gateway-url": pluginOpt("GATEWAY_URL") };
  if (!want.token && !want["gateway-url"]) return; // 플러그인 설치가 아니다(키트 경로) — 무동작
  const dir = routedDir || livelyDirOf();
  const markerPath = join(dir, "plugin-managed.json");
  try {
    mkdirSync(dir, { recursive: true });
    let owned = [];
    try { const m = JSON.parse(readFileSync(markerPath, "utf8")); if (Array.isArray(m?.files)) owned = m.files; } catch { /* 없으면 빈 목록 */ }
    let changed = false;
    for (const [name, value] of Object.entries(want)) {
      if (!value) continue;
      const p = join(dir, name);
      const exists = existsSync(p);
      if (exists && !owned.includes(name)) continue; // 키트 소유 — 손대지 않는다
      let cur = null;
      try { cur = exists ? readFileSync(p, "utf8").trim() : null; } catch { /* 읽기 실패 → 다시 쓴다 */ }
      if (cur === value) { if (!owned.includes(name)) { owned.push(name); changed = true; } continue; }
      writeFileSync(p, value + "\n");
      try { chmodSync(p, name === "token" ? 0o600 : 0o644); } catch { /* 권한 설정 실패는 비치명 */ }
      if (!owned.includes(name)) owned.push(name);
      changed = true;
    }
    if (changed) writeFileSync(markerPath, JSON.stringify({ files: owned }, null, 2) + "\n");
  } catch { /* fail-soft — 자격 미러 실패가 세션을 막지 않는다 */ }
}

// fetch + 개별 타임아웃 + 실패 시 null (어떤 한 소스가 죽어도 나머지로 진행)
async function jget(path, ms = 2000, auth = true) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(`${GW}${path}`, {
      signal: ctl.signal,
      headers: auth ? { authorization: `Bearer ${TOKEN}`, ...SCOPE_HDRS } : {},
    });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
  finally { clearTimeout(t); }
}

// org-context 동적 로드 — 게이트웨이에서 현재 정적 컨텍스트(강제규칙·회사맥락·메모리 합성)를 받아
//  로컬 ~/.lively/context.md 보다 우선한다. 관리 UI 편집이 재발행/재설치 없이 다음 세션에 즉시 반영된다.
//  실패(게이트웨이 다운/네트워크/토큰)면 null → 호출부가 로컬 STATIC 으로 폴백(오프라인 안전·fail-open).
//  라이블리가 띄운 세션이면 하네스를 밝힌다 — 맡은 에이전트의 글이 첫 요청에 따로 가는 대화면 기본 에이전트의 역할을 뺀 글
//  (session_context)이 함께 온다. 그 세션 안에서 띄운 실행에는 그 글이 가지 않으므로 밝히지 않는다. 캐시에는 늘 전문을 둔다.
async function fetchOrgContext(input) {
  const id = harness(HARNESS).id || "claude";
  let own = false;
  try { own = SPAWNED && !nestedRun({ harnessId: id, payload: input }); } catch { /* 모르면 전문을 싣는다 */ }
  const r = await jget("/api/ui/org/preview" + (own ? `?harness=${id}` : ""), 3000);
  const text = (v) => (typeof v === "string" && v.trim()) || null;
  const ctx = text(r?.context);
  // write-back 캐시 — 성공 fetch 를 ~/.lively/context.md 에 굳힌다. 다음 세션이 게이트웨이 다운/오프라인이면
  //  이 '직전 성공분'을 STATIC 으로 읽어 주입한다(설치 시 베이크하던 정적 floor 를 대체 — 번들은 콘텐츠 0).
  //  멱등·fail-soft: 못 써도 이번 세션 주입엔 영향 없음. 시크릿 없음(preview 가 redact 통과한 텍스트).
  if (ctx) {
    try {
      const dir = routedDir || livelyDirOf();
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "context.md"), ctx + "\n");
    } catch { /* fail-soft */ }
  }
  return text(r?.session_context) || ctx;
}

// auto-approve reconcile(Claude, B) — 게이트웨이 자동승인 목록을 settings.json permissions.allow 에 매 세션 반영.
//  user-install.mergeAutoApprove 와 **동일 알고리즘**(단일 출처 동기화): lively 항목은 ~/.lively/managed-auto-approve.json
//  로 추적해 멤버 본인 항목은 보존하고 lively 가 더는 원치 않는 것만 회수. want 는 호출부에서 'mcp__lively__*' 로 필터됨.
//  보안: 새로 ADD 하는 건 게이트웨이(멤버 본인 토큰)가 명시한 lively-prefixed 툴뿐 — fetch 실패 시 호출 자체가 안 됨(상위 가드).
function reconcileClaudeAutoApprove(dir, want) {
  try {
    const sp = join(homedir(), ".claude", "settings.json");
    if (!existsSync(sp)) return; // claude 미설치/미배선 — 건드리지 않음
    let cur; try { cur = JSON.parse(readFileSync(sp, "utf8")); } catch { return; }
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return;
    cur.permissions = (cur.permissions && typeof cur.permissions === "object" && !Array.isArray(cur.permissions)) ? cur.permissions : {};
    const allow = Array.isArray(cur.permissions.allow) ? cur.permissions.allow : [];
    const prevPath = join(dir, "managed-auto-approve.json");
    let prev = []; try { prev = JSON.parse(readFileSync(prevPath, "utf8")); if (!Array.isArray(prev)) prev = []; } catch { /* */ }
    const wantSet = new Set(want); const prevSet = new Set(prev);
    let next = allow.filter((e) => !(prevSet.has(e) && !wantSet.has(e))); // lively 가 넣었다 뺀 것만 회수(멤버 항목 보존)
    for (const e of want) if (!next.includes(e)) next.push(e);
    if (JSON.stringify(next) === JSON.stringify(allow) && prev.join("\u0000") === want.join("\u0000")) return; // 변화 없으면 미기록
    cur.permissions.allow = next;
    writeFileSync(sp, JSON.stringify(cur, null, 2) + "\n");
    writeFileSync(prevPath, JSON.stringify(want, null, 2));
  } catch { /* fail-soft */ }
}

// auto-approve reconcile(Codex) — claude 의 permissions.allow 와 **같은 결과**를 매 세션 낸다(하네스 패리티).
//  종전엔 codex 만 설치 시점(=self-update)까지 기다려야 해서, 관리자가 자동승인 목록을 바꿔도 코덱스 사용자는
//  릴리스가 돌 때까지 승인 프롬프트를 계속 봤다. 여기서 그 지연을 없앤다.
//  방식: config.toml 의 lively-managed 센티넬 **블록 안에서만** `[mcp_servers.lively.tools.<툴>]` 그룹을 통째 교체한다.
//   ⚠ TOML 을 파싱해 재직렬화하지 않는다 — 사용자 설정을 우리 파서의 이해도만큼만 보존하게 되기 때문이다.
//    문자열 치환 + 삽입 자리 고정(첫 `[[hooks.` 앞)만 쓰고, 조립 후 sanity check 를 통과할 때만 기록한다.
//    센티넬이 없으면(미설치·구버전) 아무것도 안 한다. 어떤 실패든 조용히 무시(세션 불가침).
const CDX_BEGIN = "# >>> lively-managed (auto-generated by workflow-std/adapters/codex — do not edit) >>>";
const CDX_END = "# <<< lively-managed <<<";
const managedAutoApproveParts = (full) => {
  for (const server of ["lively", "lively-local"]) {
    const prefix = `mcp__${server}__`;
    if (!String(full || "").startsWith(prefix)) continue;
    const tool = String(full).slice(prefix.length);
    return /^[A-Za-z0-9_-]+$/.test(tool) ? { server, tool } : null;
  }
  return null;
};
export function reconcileCodexAutoApprove(want) {
  try {
    const cfgPath = join(homedir(), ".codex", "config.toml");
    if (!existsSync(cfgPath)) return false;                 // codex 미설치 — 건드리지 않음
    const raw = readFileSync(cfgPath, "utf8");
    const bi = raw.indexOf(CDX_BEGIN);
    if (bi === -1) return false;                            // 우리 블록 없음 = 미배선
    const ei = raw.indexOf(CDX_END, bi);
    if (ei === -1) return false;                            // 손상된 마커 — 설치기에 맡긴다(여기서 고치지 않는다)
    const block = raw.slice(bi, ei);
    // 기존 승인 테이블 제거(우리가 쓴 형태만 정확히 매칭 — 사용자가 손으로 넣은 다른 키는 형태가 달라 안 걸린다)
    const stripped = block.replace(/\[mcp_servers\.(?:lively|lively-local)\.tools\.[A-Za-z0-9_-]+\]\napproval_mode = "[a-z]+"\n\n?/g, "");
    const lines = [];
    const hasLocalServer = /\n\[mcp_servers\.lively-local\]\n/.test(block);
    for (const full of want) {
      const part = managedAutoApproveParts(full);
      if (!part) continue;                                  // 관리 서버 + TOML 키 안전한 이름만
      if (part.server === "lively-local" && !hasLocalServer) continue;
      lines.push(`[mcp_servers.${part.server}.tools.${part.tool}]`, 'approval_mode = "approve"', "");
    }
    // 삽입 자리 = 첫 `[[hooks.` 앞(설치기가 쓰는 자리와 동일). 훅 블록이 없으면 블록 끝에.
    const at = stripped.search(/\n\[\[hooks\./);
    const insert = lines.length ? lines.join("\n") + "\n" : "";
    const nextBlock = at === -1
      ? stripped.replace(/\s*$/, "\n\n") + insert
      : stripped.slice(0, at + 1) + insert + stripped.slice(at + 1);
    const next = raw.slice(0, bi) + nextBlock + raw.slice(ei);
    if (next === raw) return false;                          // 변화 없음 — 무기록(대부분의 세션이 여기서 끝)
    // sanity — 조립이 우리 의도대로 됐나. 하나라도 어긋나면 **쓰지 않는다**(사용자 codex 를 못 뜨게 만드느니 미반영이 낫다).
    if (!next.includes(CDX_BEGIN) || !next.includes(CDX_END)) return false;
    if (!/\n\[mcp_servers\.lively\]\n/.test(next)) return false;
    if ((next.match(/^\[mcp_servers\.lively\]$/gm) || []).length !== 1) return false;
    if ((next.match(/approval_mode = "approve"/g) || []).length !== lines.length / 3) return false;
    try { copyFileSync(cfgPath, cfgPath + ".bak-auto-approve"); } catch { /* 백업 실패해도 진행(비파괴 치환) */ }
    writeFileSync(cfgPath, next);
    return true;
  } catch { return false; }                                  // fail-soft
}

// auto-approve reconcile(Cursor CLI, #4927) — claude·codex 와 같은 결과를 매 세션 낸다. 표면은 cli-config.json 의
//  permissions.allow 이고 규칙 문법은 `Mcp(<server>:<tool>)`(번들 실측). 회수 원장은 설치기와 **같은 파일**
//  (managed-cursor-permission.json) — 둘이 다른 원장을 쓰면 한쪽이 넣은 규칙을 다른 쪽이 영영 못 걷는다.
//  ⚠ 파일이 없으면 만들지 않는다 — CLI 가 첫 실행에 스스로 만든다(만들어진 뒤의 세션이 채운다). IDE 의 승인 허용목록은
//   파일 표면이 없어 여기서 못 다룬다(정직 표기 — 지식 cursor-harness-judgment-4927).
//  ⚠ 타입이 틀리면 CLI 가 파일을 .bad 로 옮기고 기본값으로 갈아끼운다(실측) — permissions 가 객체가 아니거나 allow·deny 가
//   배열이 아니면 손대지 않는다(user-install mergeCursorPermissions 와 같은 규칙).
export function reconcileCursorAutoApprove(dir, want, file = harness("cursor").autoApprove.file(homedir())) {
  try {
    if (!existsSync(file)) return false;
    let cur; try { cur = JSON.parse(readFileSync(file, "utf8")); } catch { return false; }
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return false;
    const p0 = cur.permissions;
    if (p0 !== undefined && (!p0 || typeof p0 !== "object" || Array.isArray(p0))) return false;   // 객체가 아니면 손대지 않는다(설치기와 같은 규칙)
    const perms = p0 || {};
    if ((perms.allow !== undefined && !Array.isArray(perms.allow)) || (perms.deny !== undefined && !Array.isArray(perms.deny))) return false;
    const allow = Array.isArray(perms.allow) ? perms.allow : [];
    const rules = [];
    for (const full of want) { const p = managedAutoApproveParts(full); if (p) rules.push(`Mcp(${p.server}:${p.tool})`); }
    const prevPath = join(dir, "managed-cursor-permission.json");
    let prev = []; try { prev = JSON.parse(readFileSync(prevPath, "utf8")); if (!Array.isArray(prev)) prev = []; } catch { /* */ }
    const wantSet = new Set(rules); const prevSet = new Set(prev);
    const next = allow.filter((e) => !(prevSet.has(e) && !wantSet.has(e)));   // 우리가 넣었다 뺀 것만 회수(사용자 규칙 보존)
    for (const e of rules) if (!next.includes(e)) next.push(e);
    if (JSON.stringify(next) === JSON.stringify(allow) && prev.join("\u0000") === rules.join("\u0000")) return false;   // 변화 없음
    cur.permissions = { ...perms, allow: next, ...(Array.isArray(perms.deny) ? {} : { deny: [] }) };
    writeFileSync(file, JSON.stringify(cur, null, 2) + "\n");
    writeFileSync(prevPath, JSON.stringify(rules, null, 2));
    return true;
  } catch { return false; }                                  // fail-soft
}

// auto-approve reconcile 전략 — 표의 autoApprove.kind → 실제 반영 함수. 여기 없는 kind 는 no-op 이고,
//  그건 "그 하네스는 아직 자동승인 배선이 없다"를 뜻한다(조용히 claude 표면에 쓰는 것보다 안전하다).
const AUTO_APPROVE = {
  "settings-allow": (dir, want) => reconcileClaudeAutoApprove(dir, want),
  "toml-approval": (_dir, want) => reconcileCodexAutoApprove(want),
  "cursor-cli-allow": (dir, want) => reconcileCursorAutoApprove(dir, want),
};

// kit 훅 중복 dedup(자기치유 확장, #742) — 설치 세대 간 command 표기 드리프트(`node` vs `"node"` vs 번들 런타임
//  절대경로)로 같은 훅이 여러 벌 배선된 settings 를 세션 시작마다 한 벌로 수렴시킨다(v0.1.131 설치기 dedup 과
//  동일 정체성 규칙 = 스크립트 파일명(+인자)+matcher — 설치기는 설치 시에만 돌므로, 재설치 없는 머신은 이게 정리).
//  대상은 `.lively/hooks/*` 를 가리키는 단일-훅 lively 항목만 — 사용자 고유 훅·복합 항목은 불변. 남길 한 벌 =
//  실행 확실성 순(지금 이 훅을 실행 중인 node 와 동일 실행자 > 존재 확인된 절대경로/PATH형 > 나머지, 동점이면
//  가장 뒤 = 최근 설치분). 변화 없으면 무기록, 전 경로 fail-soft.
const kitHookId = (cmd) => {
  const m = typeof cmd === "string" ? cmd.match(/[/\\]\.lively[/\\]hooks[/\\]([^"'\s]+)['"]?\s*(.*)$/) : null;
  return m ? `${m[1]}|${m[2].trim()}` : null;
};
function dedupKitWiring() {
  // 이 dedup 은 settings.json 머지 방식 배선에만 성립한다(센티넬 블록·플러그인 파일 배선은 대상 아님).
  if (harness(HARNESS).wiring !== "settings-merge") return false;
  try {
    const sp = join(homedir(), ".claude", "settings.json");
    if (!existsSync(sp)) return false;
    let cur; try { cur = JSON.parse(readFileSync(sp, "utf8")); } catch { return false; }
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return false;
    if (!cur.hooks || typeof cur.hooks !== "object" || Array.isArray(cur.hooks)) return false;
    const tokOf = (c) => { const m = String(c).match(/^\s*(?:"([^"]+)"|(\S+))/); return m ? (m[1] || m[2] || "") : ""; };
    let myNode = process.execPath; try { myNode = realpathSync(process.execPath); } catch { /* 그대로 */ }
    const aliveScore = (t) => {
      if (!t) return 0;
      if (!t.includes("/") && !t.includes("\\")) return 1;               // PATH 형(node) — 존재 가정
      try { if (realpathSync(t) === myNode) return 2; } catch { /* 아래로 */ }
      return existsSync(t) ? 1 : 0;                                      // 절대경로 — 파일 존재로 판정
    };
    let changed = false;
    for (const [ev, arr] of Object.entries(cur.hooks)) {
      if (!Array.isArray(arr)) continue;
      const groups = new Map(); // (matcher, kit 정체성) → 항목 인덱스들
      arr.forEach((e, i) => {
        const hs = e && Array.isArray(e.hooks) ? e.hooks : null;
        if (!hs || hs.length !== 1 || typeof hs[0].command !== "string") return; // kit 항목은 단일 훅 — 그 외 불변
        const id = kitHookId(hs[0].command);
        if (!id) return;
        const key = JSON.stringify([e.matcher ?? null, id]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(i);
      });
      const drop = new Set();
      for (const idxs of groups.values()) {
        if (idxs.length < 2) continue;
        let keep = idxs[0], best = -1;
        for (const i of idxs) { const s = aliveScore(tokOf(arr[i].hooks[0].command)); if (s >= best) { best = s; keep = i; } }
        for (const i of idxs) if (i !== keep) drop.add(i);
      }
      if (drop.size) { cur.hooks[ev] = arr.filter((_, i) => !drop.has(i)); changed = true; }
    }
    if (!changed) return false;
    try { copyFileSync(sp, sp + ".bak-hook-dedup"); } catch { /* 백업 실패해도 진행 */ }
    writeFileSync(sp, JSON.stringify(cur, null, 2) + "\n");
    return true;
  } catch { return false; }
}

// 자산 sync 배선 자기치유(#742) — sync-harness-assets 의 SessionStart 배선은 user-install(#636, 2026-07-07)부터
//  설치돼, 그 전에 프로비저닝된 멤버는 kit refresh 로 러너 파일만 최신이고 배선이 없어 조직 스킬·서브에이전트가
//  영영 materialize 안 됐다(재설치 없음 · refresh-member-kits.sh 는 settings 무영향). 전원 배선된 이 훅이 수렴시킨다:
//  배선이 없으면 ① settings.json 에 배선 추가(다음 세션부턴 전용 훅의 정상 경로) ② 이번 세션 몫으로 러너를 직접
//  1회 실행(materialize) 후 true 반환 → 호출부가 reloadSkills 를 실어 스킬을 같은 세션에 동적 로드. 전 경로 fail-soft.
//  Codex 배선은 config.toml 센티넬(설치 시점 관리)이라 제외. 러너 파일이 없는 구형 로컬 kit 은 건드리지 않는다
//  (없는 파일을 배선하면 매 세션 훅 에러) — 그 경우는 kit 재설치가 경로.
function healAssetSyncWiring() {
  if (harness(HARNESS).wiring !== "settings-merge") return false;   // settings 머지 배선만 자기치유 대상
  try {
    const runner = join(homedir(), ".lively", "hooks", "sync-harness-assets.mjs");
    if (!existsSync(runner)) return false;
    const sp = join(homedir(), ".claude", "settings.json");
    if (!existsSync(sp)) return false; // claude 미설치/미배선 멤버 — 건드리지 않음
    let cur; try { cur = JSON.parse(readFileSync(sp, "utf8")); } catch { return false; }
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return false;
    cur.hooks = (cur.hooks && typeof cur.hooks === "object" && !Array.isArray(cur.hooks)) ? cur.hooks : {};
    const ss = Array.isArray(cur.hooks.SessionStart) ? cur.hooks.SessionStart : [];
    if (JSON.stringify(ss).includes("sync-harness-assets")) return false; // 이미 배선 — 정상 경로
    // node 실행자는 기존 session-preload 엔트리의 첫 토큰을 미러(번들 node·플랫폼 형태 유지), 스크립트는
    //  ~/.lively 러너 절대경로로 고정 — 프로젝트 스코프 변형 배선($CLAUDE_PROJECT_DIR)을 잘못 미러하지 않게.
    const pre = ss.find((e) => JSON.stringify(e).includes("session-preload.mjs"));
    const preCmd = pre && pre.hooks && pre.hooks[0] && typeof pre.hooks[0].command === "string" ? pre.hooks[0].command : "";
    const nodeTok = (preCmd.match(/^\s*("[^"]+"|\S+)/) || [])[1] || "node";
    ss.push({ matcher: "startup|resume|clear", hooks: [{ type: "command", command: `${nodeTok} "${runner}"` }] });
    cur.hooks.SessionStart = ss;
    try { copyFileSync(sp, sp + ".bak-asset-wiring"); } catch { /* 백업 실패해도 진행 */ }
    writeFileSync(sp, JSON.stringify(cur, null, 2) + "\n");
    // 이번 세션 몫 — 러너 직접 1회 실행(자체 타임박스·fail-open·hooks-config 자기게이팅 내장).
    try { execFileSync(process.execPath, [runner], { stdio: "ignore", timeout: 8000 }); } catch { /* fail-soft */ }
    return true;
  } catch { return false; }
}

// ── ext-pull 동적 배선(#959) — 구성원 자체설치 MCP 까지 work-flag 가 보게 한다 ──────────────────
//  배경: 게이트웨이는 자체설치 MCP(`mode='client'`·stdio — 하네스 직결)를 **구조적으로 못 본다**. 훅이 유일한
//   관측점이고, work-flag 의 판정 코드는 이미 서버 라벨 무관(pull_tools prefix startsWith)이라 **settings matcher 만**
//   넓히면 열린다. 그런데 `mcp__.*` 로 통째 넓히면 모든 MCP 호출마다 훅이 스폰된다(실측 46ms/회 — playwright 200콜 ≈ 9s).
//  설계: 메인 work-flag 엔트리(matcher `mcp__lively__.*`, user-install 소유·정적·불변)는 우리 툴·ext 프록시를 이미
//   커버(스폰 증가 0). 그 **밖**(자체설치 MCP)은 #906 pull_tools 의 **비-lively prefix** 만 골라 **별도 엔트리**로 배선한다.
//   → 관리자가 pull_tools 에 안 적은 서버(playwright·figma 등)엔 matcher 자체가 안 생겨 스폰 0. 노브는 여전히 하나.
//  회수: matcher 가 pull_tools 따라 매 세션 바뀌므로 회수가 필요하다. 이 엔트리는 명령의 `--ext-pull` **sentinel 토큰**
//   (우리 소유 규약 — 사용자·메인 훅은 안 씀)으로 식별해, **sentinel 을 가진 엔트리를 전부 걷어내고 현재 matcher 로 하나만
//   추가**한다. 이 교체가 사용자 훅(예: Bash matcher 로 직접 단 work-flag)이나 메인 엔트리(sentinel 없음)를 절대 안 건드린다.
//   (그냥 matcher 를 바꾸면 dedup 이 (matcher,정체성) 키라 구·신이 다른 키로 살아남아 2회 실행된다 — 그걸 이 방식이 피한다.)
//   ⚠ 경로 기반 정체성(kitHookId)이 아니라 sentinel 토큰으로 잡는 이유: command 표기(node·경로 형태)가 조금만 달라도
//   경로 정체성은 못 잡아 구 엔트리가 남고 회수가 샌다 — sentinel 은 표기 무관이라 create 와 detect 가 항상 일치한다.
export function reconcileExtPullWiring(hooks, { extPullCmd, pullTools }) {
  // ext 엔트리 = 명령에 `--ext-pull` sentinel 토큰을 가진 것(우리 소유 규약, 경로 표기 무관). 사용자·메인 훅은
  //  이 sentinel 을 안 쓰므로 불침. (경로 기반 정체성으로 잡으면 command 표기가 조금만 달라도 못 잡아 회수가 샌다.)
  const isExt = (e) => {
    const hs = e && Array.isArray(e.hooks) ? e.hooks : null;
    return !!hs && hs.some((h) => h && typeof h.command === "string" && /(^|\s)--ext-pull(\s|$)/.test(h.command));
  };
  const before = Array.isArray(hooks.PostToolUse) ? hooks.PostToolUse : [];
  const kept = before.filter((e) => !isExt(e));
  // 비-lively prefix 만 — mcp__lively__* 는 메인 엔트리(mcp__lively__.*)가 이미 커버한다(ext 프록시 포함).
  const prefixes = (Array.isArray(pullTools) ? pullTools : [])
    .filter((p) => typeof p === "string" && p && !p.startsWith("mcp__lively__"));
  if (prefixes.length) {
    // prefix 는 REST 검증(#906)에서 `[A-Za-z][A-Za-z0-9_-]*` 라 regex-safe. `.*` 는 메인 엔트리 스타일과 일치.
    const matcher = prefixes.map((p) => `${p}.*`).join("|");
    kept.push({ matcher, hooks: [{ type: "command", command: extPullCmd }] });
  }
  const changed = JSON.stringify(before) !== JSON.stringify(kept);
  if (changed) hooks.PostToolUse = kept;
  return changed;
}

// 위 순수 로직을 Claude settings.json 에 적용 — refreshRuntimeConfig 가 pull_tools 받은 뒤 self-heal 들과 나란히 호출.
//  codex 는 여기서 안 한다 — config.toml 센티널이라 matcher 를 매 세션 못 바꾼다(신뢰 해시). 대신 설치기가 고정 엔트리를 깐다
//   (#6302 user-install CODEX_EXT_PULL_MATCHER + work-flag `--ext-pull` 조기 종료). 전 경로 fail-soft.
//  extPullCmd 는 **메인 work-flag 엔트리의 command 를 그대로 재사용** + ' --ext-pull' — node 토큰·경로 표기를 잇는다.
export function applyExtPullWiring(pullTools) {
  if (harness(HARNESS).wiring !== "settings-merge") return false; // 동적 matcher 는 settings 머지 배선 전용
  try {
    const sp = join(homedir(), ".claude", "settings.json");
    if (!existsSync(sp)) return false;
    let cur; try { cur = JSON.parse(readFileSync(sp, "utf8")); } catch { return false; }
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return false;
    if (!cur.hooks || typeof cur.hooks !== "object" || Array.isArray(cur.hooks)) return false;
    // 메인 work-flag 엔트리(matcher mcp__lively__.* + 정체성 work-flag.mjs| , 인자 없음)의 command 를 찾아 미러한다.
    //  matcher 도 확인 — 사용자가 같은 work-flag 를 다른 matcher(예 Bash)로 직접 단 경우 그걸 미러하지 않게(정체성 명확화).
    const ptu = Array.isArray(cur.hooks.PostToolUse) ? cur.hooks.PostToolUse : [];
    let mainCmd = null;
    for (const e of ptu) {
      const hs = e && Array.isArray(e.hooks) ? e.hooks : null;
      if (e && e.matcher === "mcp__lively__.*" && hs && hs.length === 1 && typeof hs[0].command === "string" && kitHookId(hs[0].command) === "work-flag.mjs|") { mainCmd = hs[0].command; break; }
    }
    if (!mainCmd) return false; // 메인 배선이 없으면(비정상 — user-install 이 먼저 깔아야) 손대지 않음
    const changed = reconcileExtPullWiring(cur.hooks, { extPullCmd: `${mainCmd} --ext-pull`, pullTools });
    if (!changed) return false;
    try { copyFileSync(sp, sp + ".bak-ext-pull"); } catch { /* 백업 실패해도 진행 */ }
    writeFileSync(sp, JSON.stringify(cur, null, 2) + "\n");
    return true;
  } catch { return false; }
}

// 런타임 설정 동적 갱신 — 게이트웨이 org_runtime_config 를 받아 ~/.lively/hooks-config.json + work-roots 갱신.
//  어드민의 훅 on/off·너지문구·work-roots 변경이 재설치 없이 다음 세션부터 반영(④ 패턴). 전부 fail-open.
//  주의: session_preload 가 비활성이어도 이건 항상 돌려야 재활성화가 가능(자기-잠금 방지).
async function refreshRuntimeConfig() {
  const rc = await jget("/api/ui/org/runtime-config", 2500);
  if (!rc || typeof rc !== "object") return null;
  try {
    const dir = routedDir || livelyDirOf();
    mkdirSync(dir, { recursive: true });
    const hooks = (rc.hooks && typeof rc.hooks === "object" && !Array.isArray(rc.hooks)) ? rc.hooks : {};
    // write_tools(기록 인정 툴 — work-flag 가 읽음): 비었으면 생략 → work-flag 내장 v6 기본목록 사용(오버라이드 해제).
    const writeTools = Array.isArray(rc.write_tools) && rc.write_tools.length ? rc.write_tools : undefined;
    // pull_tools(외부 맥락 인입 prefix — work-flag 가 읽음, #906): 비었으면 생략 = **기능 꺼짐**(내장 폴백 없음).
    //  write_tools 와 시맨틱이 반대다 — 여기선 어드민이 비운 게 곧 '끄기'라 기본값을 되씌우면 안 된다.
    const pullTools = Array.isArray(rc.pull_tools) && rc.pull_tools.length ? rc.pull_tools : undefined;
    // hook_grace_ms(#1008) — run-custom 캐시 유효기간(ms). null/미설정 = 무제한(기본, 마지막 접속 기준 영구). run-custom 이 이 파일에서 읽는다.
    //  게이트웨이가 값을 안 주거나 null 이면 undefined 로 둬 키를 생략 → run-custom.graceMs() 가 무제한으로 처리. 0 도 유효(즉시 만료 = 가장 보수적).
    const graceMs = (typeof rc.hook_grace_ms === "number" && Number.isFinite(rc.hook_grace_ms) && rc.hook_grace_ms >= 0) ? rc.hook_grace_ms : undefined;
    writeFileSync(join(dir, "hooks-config.json"),
      JSON.stringify({ hooks, writeback_notice: rc.writeback_notice || undefined, write_tools: writeTools, pull_tools: pullTools, hook_grace_ms: graceMs }, null, 2));
    // auto-approve(B) — 게이트웨이 자동승인 목록을 캐시(~/.lively/auto-approve.json)에 굳히고, Claude 면 settings.json
    //  permissions.allow 에 reconcile(매 세션 → admin 변경이 재설치 없이 다음 세션 반영). Lively 두 서버만 통과.
    //  Codex 도 같은 주기로 반영한다(#1475 — 종전엔 설치/업데이트 시점까지 기다려야 했다). 표면만 다르다:
    //  claude=settings.json permissions.allow · codex=config.toml 센티넬 블록의 [mcp_servers.lively.tools.*].
    //  fetch 실패 시 rc 가 null 이라 이 블록 자체가 안 돈다(상위 가드 = fail-closed).
    if (Array.isArray(rc.auto_approve)) {
      const want = rc.auto_approve.filter((s) => !!managedAutoApproveParts(s));
      writeFileSync(join(dir, "auto-approve.json"), JSON.stringify({ allow: want }, null, 2));
      //  어느 표면에 반영할지는 표의 autoApprove.kind 가 정한다(하네스 이름으로 분기하지 않는다).
      //  아직 전략이 없는 하네스(opencode: config-permission)는 no-op — 캐시 파일만 남고 반영은 그 하네스 배선 작업에서.
      const reconcile = AUTO_APPROVE[harness(HARNESS).autoApprove.kind];
      if (!routedDir && reconcile) reconcile(dir, want);
    }
    // work-roots 는 동적 갱신하지 않는다 — 디렉토리 경로 노출 회피(scope-null endpoint 가 work_roots 미반환).
    //  중앙 work-roots 는 설치 번들(.lively/work-roots)/재설치로만 적용된다(자동 업데이트가 그 재설치를 돌린다).
  } catch { /* fail-open — 쓰기 실패해도 세션 안 막음 */ }
  return rc; // kit_version(#858) 을 호출부가 읽는다
}

// ── 키트 자가 업데이트 트리거(#858) ──────────────────────────────
// 게이트웨이가 서빙하는 kit_version 이 로컬 스탬프(~/.lively/kit-version)와 다르면 백그라운드 업데이터를
//  **detached** 로 띄우고 즉시 반환한다. 다운로드·설치는 이 훅(과 세션)보다 오래 살아 알아서 끝난다.
//  현재 세션엔 아무 영향이 없다 — 하네스가 훅·설정을 세션 시작에 스냅샷하므로 **다음 세션부터** 적용된다
//  (클로드 코드 오토업데이터와 같은 계약: 체크=시작 시 · 설치=백그라운드 · 적용=다음 실행).
//
// 이 트리거가 session-preload 안에 있는 이유: **전원에게 이미 배선된 훅이 이것뿐**이다. 새 훅을 추가하면
//  그걸 배선하려고 또 수동 업데이트가 필요해진다(닭-달걀). 여기 두면 앞으로의 모든 키트 변경 — 새 훅,
//  새 이벤트 배선, 설치기 수정 — 이 손 안 대고 흐른다.
// ── MCP 등록이 비었나 — 버전이 같아도 봐야 하는 단 하나 (#1079 후속) ─────────
//  self-update 안에는 «최신이어도 MCP 등록 정합은 맞춘다» 는 분기가 이미 있다(reconcileClaudeMcp).
//  그런데 아래 게이트가 **버전이 다를 때만** self-update 를 띄우므로, 버전이 그대로인 한 그 분기는
//  **도달할 수 없는 죽은 코드**다. 그 사이에 등록이 사라지면 스스로 못 돌아온다.
//
//  실측 2026-09-04(매니지드 lively-46e3): 전송 계층 결함으로 `~/.claude.json` 이 깨졌고, 클로드 코드가
//   그 파일을 손상으로 판정해 설정을 **초기화**하면서 `mcpServers` 가 통째로 날아갔다. 키트 버전은 최신
//   그대로라 self-update 가 안 떴고, 세션을 다시 열어도 lively 툴이 0개인 채였다 — 사람이 손으로 돌려야
//   복구됐다. 등록을 지우는 주체는 우리가 아니어도(하네스·사고·사람) 되살리는 자리는 여기뿐이다.
//
//  비용 — 정상 세션에선 작은 JSON 읽기 한 번이다(네트워크·토큰 무관). 있으면 즉시 false.
//  ⚠ 경로 계산은 self-update 의 claudeUserConfigPaths() 와 **같은 규칙**이다(CLAUDE_CONFIG_DIR 우선,
//   존재하는 것을 전부 본다 — 훅과 클코가 서로 다른 파일을 볼 수 있다, #1079). 그쪽이 바뀌면 여기도 바꾼다.
//  파손된 설정은 **판단 보류**다 — self-update 도 파손 파일은 안 건드린다(덮어써 날리지 않기 위해).
export function claudeMcpMissing() {
  try {
    const cands = [];
    if (process.env.CLAUDE_CONFIG_DIR) cands.push(join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"));
    cands.push(join(homedir(), ".claude.json"));
    for (const p of new Set(cands)) {
      if (!existsSync(p)) continue;                 // 설정이 없다 = 클로드를 안 쓰거나 설치 전 — 여기 몫이 아니다
      let conf;
      try { conf = JSON.parse(readFileSync(p, "utf8")); } catch { continue; }   // 파손 → 판단 보류
      if (!conf || typeof conf !== "object") continue;
      if (!(conf.mcpServers && conf.mcpServers.lively)) return true;            // 하나라도 비면 되살려야 한다
    }
    return false;
  } catch { return false; }                          // fail-soft — 판단 못 하면 종전대로 무동작
}

// ── 새 하네스 확인 주기 (#4927) ───────────────────────────────────────────────
//  버전이 같아도 업데이터를 가끔 띄운다 — «새로 깐 하네스» 배선 확인. 실측(2026-10-22 상민님 윈도우 PC): 키트가 최신인 PC 에
//   Cursor 를 나중에 깔았더니, 버전이 같으면 업데이터를 안 띄우는 탓에 다음 키트 판까지 Cursor 가 라이블리와 안 붙었다.
//  판정(배선 신호·PATH·IDE 존재·«한 번이라도 배선됐나» 기록)은 업데이터 한 곳(self-update freshHarnesses)에 두고 여기선 주기만
//   정한다 — 새 하네스가 없으면 업데이터는 파일 몇 개만 보고 끝난다(내려받기 0). 세션이 몰려도 5분에 한 번(도장 파일 시각).
const FRESH_CHECK_MS = 5 * 60 * 1000;
export function freshCheckDue(now = Date.now(), file = join(homedir(), ".lively", "fresh-harness-check")) {
  try { if (now - statSync(file).mtimeMs < FRESH_CHECK_MS) return false; } catch { /* 도장 없음 = 할 때다 */ }
  try { writeFileSync(file, ""); } catch { /* 못 찍으면 다음 세션도 띄운다 — 업데이터 자체가 가볍다 */ }
  return true;
}

function maybeSelfUpdate(remoteVersion) {
  try {
    if (!remoteVersion || typeof remoteVersion !== "string") return; // 게이트웨이가 버전을 안 줌 → 무동작
    if (process.env.LIVELY_NO_AUTO_UPDATE === "1") return;
    if (hookDisabled("self_update")) return;                          // 어드민 토글
    //  최신이면 대부분의 세션이 여기서 끝난다 — 예외 둘: **MCP 등록이 비어 있으면**(claudeMcpMissing 머리말: 그 상태는 스스로
    //   못 돌아온다) · **새 하네스 확인 때가 되면**(freshCheckDue — 5분에 한 번).
    if (readLocal("kit-version") === remoteVersion && !claudeMcpMissing() && !freshCheckDue()) return;
    const runner = join(homedir(), ".lively", "hooks", "self-update.mjs");
    if (!existsSync(runner)) return;                                  // 구형 kit — 수동 업데이트가 경로
    const argv = [runner, "--to", remoteVersion];
    if (HARNESS) argv.push("--harness", HARNESS);
    // stdio:"ignore" 가 핵심 — 자식이 파이프를 물면 하네스가 훅의 stdout EOF 를 기다리다 세션이 늘어진다.
    spawn(process.execPath, argv, { detached: true, stdio: "ignore" }).unref();
  } catch { /* fail-soft — 업데이트 실패가 세션을 막지 않는다 */ }
}

// ── 레포 준비 상태 통지(#1155 실패 · #1180 진행 중) ─────────────────────────
//  work.mjs 는 레포 준비(clone/worktree)에 실패해도 세션을 띄운다(fail-open — 자격 하나 없다고 세션 자체가 안 뜨던 걸
//  고친 것). 그 사실을 **AI 가 읽는 채널**로 옮기는 게 이 블록이다: 터미널 경고는 하네스 화면에 덮여 사라지고,
//  모르는 AI 는 레포를 '원래 없는 것'으로 오해해 엉뚱한 자리에 clone 하거나 공유 base 에서 직접 작업한다.
//  로컬 FS 만 읽는다 — 토큰·네트워크 무관(4.5s 타임박스 밖, 오프라인에서도 뜬다).
//  낡은 경고 방지: 준비됐어야 할 자리(expect)에 지금 코드가 있으면 이미 복구된 것으로 보고 조용히 뺀다
//  (마커는 work.mjs 가 성공 시 키를 지우지만, 세션 안에서 `lively repo worktree` 로 복구한 경우는 마커가 그대로다).
export function repoStatusNotice(cwd = process.cwd()) {
  try {
    // cwd 에서 위로 마커 탐색(.git 발견과 동형) — work.mjs 가 띄운 세션은 깊이 0 에서 바로 찾는다.
    let dir = resolve(cwd), marker = null;
    for (let i = 0; i < 12; i++) {
      const f = join(dir, ".lively", "project.json");
      if (existsSync(f)) { marker = f; break; }
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    if (!marker) return null;
    const m = JSON.parse(readFileSync(marker, "utf8"));
    // 이미 그 자리에 코드가 있으면(사람이 복구했거나 준비가 방금 끝났다) 말하지 않는다 — 실패·대기 공통 규칙.
    const live = (arr) => (Array.isArray(arr) ? arr : [])
      .filter((r) => r && typeof r === "object" && r.name)
      .filter((r) => !(r.expect && existsSync(r.expect)));
    const failed = live(m && m.repos_failed);
    const pending = live(m && m.repos_pending);
    if (!failed.length && !pending.length) return null;
    const lines = [];
    if (pending.length) {
      // #1180 — 세션이 코드보다 먼저 뜨는 게 정상인 모드. 이걸 안 알려주면 AI 가 빈 폴더를 보고 제멋대로 clone 한다.
      lines.push(
        "## ⏳ 코드 레포를 지금 받는 중입니다 (#1180)",
        "세션이 먼저 열렸고 레포 준비(clone/워크트리)는 **백그라운드에서 진행 중**입니다. 아래 자리에 곧 나타납니다 — 지금 비어 있는 건 정상입니다.",
        "",
      );
      for (const p of pending) lines.push(`- **${p.name}** → \`${p.expect}\`${p.at ? `  (시작: ${p.at})` : ""}`);
      lines.push(
        "",
        "코드가 필요하면: 그 경로가 생겼는지 확인하고(몇 초~몇 분), 아직이면 **기다리거나 사용자에게 물어보세요**.",
        "**직접 clone 하지 마세요** — 준비가 끝나면 위 자리에 정본이 생기고, 다른 자리에 받아두면 그때부터 두 벌이 됩니다.",
      );
    }
    if (failed.length) {
      if (lines.length) lines.push("");
      lines.push(
        "## ⚠ 코드 레포 준비 실패 (#1155)",
        "아래 레포를 자동으로 준비하지 못했습니다. **세션은 그대로 시작됐습니다** — 코드가 없는 게 정상 상태가 아닙니다.",
        "",
      );
      for (const f of failed) {
        lines.push(`- **${f.name}** — ${f.reason || "준비 실패"}`);
        if (f.expect) lines.push(`  - 있어야 할 자리: \`${f.expect}\` (지금 없음)`);
        if (f.hint) lines.push(`  - 복구: ${f.hint}`);
      }
      lines.push(
        "",
        "이 레포의 코드가 필요해지면:",
        "1. 위 복구 안내대로 다시 준비하세요(레지스트리 레포면 `lively repo worktree <레포>` 한 줄).",
        "2. **임의로 다른 자리에 clone 하지 마세요** — 위 '있어야 할 자리'가 정본입니다. 공유 base 레포에서 직접 작업하는 것도 금지입니다.",
        "3. 그래도 준비가 안 되면 추측으로 진행하지 말고 사용자에게 상황을 알린 뒤, 레포 없이 가능한 일만 하세요.",
      );
    }
    return lines.join("\n");
  } catch { return null; }   // 마커 파손·권한 등 — 통지 실패가 세션을 막지 않는다
}

// ── 사람이 연결한 폴더(#6707) ───────────────────────────────────────────────
//  고객의 맥·윈도우 안 격리 환경에서 도는 세션에만 이 자리가 있다(lvly-cloud sessionbroker LINKED_MOUNT). 없는 세션에는 아무 말도 하지 않는다.
//  이걸 모르는 AI 는 사람의 컴퓨터에 있는 파일을 «없다» 고 하거나, 사람이 쓰는 원본에 결과물을 흩어 놓는다.
export function linkedFoldersNotice(dir = "/work/linked") {
  try {
    if (!existsSync(dir)) return null;
    const names = readdirSync(dir).filter((n) => !n.startsWith(".")).slice(0, 20);
    return [
      "## 연결한 폴더",
      `이 세션은 사람의 컴퓨터 안 격리 환경에서 돌아 연결된 폴더(\`${dir}/\`)만 보인다. `
        + (names.length ? `지금 연결된 폴더: ${names.map((n) => `\`${dir}/${n}\``).join(", ")}. 더 필요하면 ` : "지금은 없다. 필요하면 ")
        + "앱 설정 «내 컴퓨터»에서 연결해 달라고 한다. 원본이니 부탁받았을 때만 고친다.",
    ].join("\n");
  } catch { return null; }   // 막 끊긴 폴더 등 — 안내 실패가 세션을 막지 않는다
}

// 업데이터가 남긴 1회성 안내를 읽고 지운다(다음 세션엔 안 뜬다).
function takeUpdateNotice() {
  try {
    const p = join(homedir(), ".lively", "update-notice");
    if (!existsSync(p)) return null;
    const t = readFileSync(p, "utf8").trim();
    rmSync(p, { force: true });
    return t || null;
  } catch { return null; }
}

// fetch 이후의 종료는 process.exit 직호출 금지(#249) — Windows(Node 24)에서 undici 핸들 정리와
//  process.exit 가 겹치면 libuv 가 src/win/async.c:76 어서션으로 abort 한다(작업은 끝난 뒤라 무해하지만
//  매 세션 빨간 에러). dispatcher 를 먼저 닫고 루프가 비면 자연 종료, 안 비면 250ms unref 타이머가
//  강제 종료한다 — "훅이 안 끝나 세션이 멈추는" 회귀 없음. fetch 전 조기 exit 는 그대로 둔다(핸들 없음).
function safeExit(code = 0) {
  process.exitCode = code;
  try { globalThis[Symbol.for("undici.globalDispatcher.1")]?.close?.()?.catch?.(() => {}); } catch { /* noop */ }
  const t = setTimeout(() => process.exit(code), 250);
  if (typeof t.unref === "function") t.unref();
}

// 훅 입력(JSON)을 짧게 읽는다 — 기록 범위 판정에 세션 폴더(cwd)와 세션 id 가 필요하다(클로드·코덱스가 싣는다).
//  ⚠ 이 훅은 원래 stdin 을 안 읽었다(hang 원천 차단). 그래서 상한을 짧게 두고, 못 읽으면 빈 입력으로 간다 —
//   그때는 CLAUDE_PROJECT_DIR·LIVELY_SESSION_DIR·프로세스 cwd 가 폴더를 정한다(record-scope.mjs sessionDirOf).
function readHookInput(ms = 300) {
  return new Promise((resolveIn) => {
    let buf = "", done = false;
    const fin = () => { if (done) return; done = true; try { resolveIn(JSON.parse(buf || "{}") || {}); } catch { resolveIn({}); } };
    try {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => { buf += c; if (buf.length > 262144) fin(); });
      process.stdin.on("end", fin);
      process.stdin.on("error", fin);
      const t = setTimeout(fin, ms);
      if (typeof t.unref === "function") t.unref();
    } catch { fin(); }
  });
}

// 플러그인 설치인가(#5016 알림 문구용) — 이 훅이 플러그인 트리(<root>/hooks/ 옆에 .claude-plugin/plugin.json)에서 돌거나
//  CLAUDE_PLUGIN_ROOT 가 실렸으면 그렇다. 키트 설치는 ~/.lively/hooks/ 라 옆에 plugin.json 이 없다.
const PLUGIN_INSTALL = (() => {
  if (String(process.env.CLAUDE_PLUGIN_ROOT || "").trim()) return true;
  try { return existsSync(join(dirname(dirname(fileURLToPath(import.meta.url))), ".claude-plugin", "plugin.json")); } catch { return false; }
})();

// 사람에게 한 줄(systemMessage)을 그리지 않는 화면인가 — 그러면 AI 가 첫 답 끝에 그 한 줄을 대신 말하게 한다(record-scope.mjs insideNotice 의 say).
//  클로드 터미널(CLAUDE_CODE_ENTRYPOINT=cli)은 시작 배너 아래에 그린다(2.1.327 실측). 데스크톱 앱 Code 탭은 훅은 돌지만 그 한 줄이 화면에
//  없다(2026-11-18 상민님 화면 실측). 데스크톱 진입점 값은 클로드 바이너리(2.1.327)의 데스크톱 묶음 그대로다 — 재지 않은 화면(VS Code 확장 등)은
//  넣지 않는다(그 화면이 한 줄을 그리면 두 번 말하게 된다). 사람 없이 도는 실행(표의 headless)은 읽을 사람이 없어 뺀다.
const DESKTOP_ENTRYPOINTS = new Set(["claude-desktop", "claude-desktop-3p", "local-agent"]);
function lineHidden() {
  const h = harness(HARNESS);
  if (h.id !== "claude") return false;
  return DESKTOP_ENTRYPOINTS.has(String(process.env.CLAUDE_CODE_ENTRYPOINT || "").trim()) && !h.headless({}, process.env);
}

// 기록 범위(#5016) — 범위 밖(작업 폴더 밖 · 제외 폴더 안)에서 켠 세션이면 인코그니토와 같다. 판정 규칙은 record-scope.mjs 머리말.
//  여기서만 하는 일 셋: ① 이 컴퓨터 설정을 서버와 맞춘다(세션 id·폴더·대화는 안 보낸다 — 범위 밖이어도 이 조회는 해야
//  웹에서 새로 등록한 폴더가 그 폴더의 세션에 닿는다) ② 범위 밖이면 사람에게 한 줄 + AI 에게 안내를 남기고 끝낸다
//  ③ 범위 안이면 «켜져 있다 · 끄는 법» 알림을 정해 둔다(ON_NOTICE — 내보내기는 emitContext 가 회사 맥락과 함께 한다).
//  키트 자가 업데이트는 기록이 아니라서 범위 밖에서도 띄운다 — 안 그러면 이 기능의 고침도 그 컴퓨터에 영영 안 닿는다.
//  라이블리가 띄운 세션(SPAWNED)은 판정할 것이 없다(언제나 켬) — 입력도 안 읽고 종전 경로 그대로 간다.
const envSessionId = () => {
  if ((harness(HARNESS).id || "claude") !== "claude") return "";
  const v = String(process.env.CLAUDE_CODE_SESSION_ID || "").trim();
  return isSessionId(v) ? v : "";
};
function emitSessionOff(sid, again) {
  const n = sessionOffNotice({ sid, harness: harness(HARNESS).id || "claude", lively: join(homedir(), ".lively") });
  process.stdout.write(JSON.stringify({ ...(again ? {} : { systemMessage: n.user }), hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: n.ai } }) + "\n");
}
//  라이블리가 띄운 세션(SPAWNED)의 세션 id — 범위 판정이 없는 자리라 입력을 읽지 않던 길이다.
//   클로드: 훅에 싣는 env(지금 세션 값)로 본다 — 입력을 안 읽는다(종전 그대로 · again 없음).
//   코덱스: 그 env 가 없다(훅 프로세스엔 CODEX_THREAD_ID 가 보장되지 않는다). 그래서 종전엔 sid 가 늘 빈 값이라, 사람이 꺼 둔
//    라이블리 띄운 코덱스 세션을 이어 열면 회사 맥락이 다시 들어갔다. 훅 입력의 session_id 로 본다 — 셸의 `lively off`(CODEX_SESSION_ID
//    = 뿌리 세션 id, codex-rs core/src/exec_env.rs)가 세운 표식과 같은 값이다(훅 입력 session_id 도 뿌리 세션 id — core/src/hook_runtime.rs).
//   그 밖의 하네스는 세션 id 로 끄지 않는다(빈 값 — 종전 그대로).
async function spawnedSession() {
  const sid = envSessionId();
  if (sid || (harness(HARNESS).id || "claude") !== "codex") return { sid, again: false };
  const input = await readHookInput();
  return { sid: hookSessionId(input), again: String(input.source || "") === "compact", input };
}
async function scopeGate(input) {
  const lively = join(homedir(), ".lively");
  //  세션 id — 훅 입력이 정본이다. 입력을 제때 못 읽었으면 클로드가 훅에 싣는 env(지금 세션 값 — 2.1.327 실측)로 메운다.
  const hid = harness(HARNESS).id || "claude";
  const sid = String(input.session_id || input.sessionId || "") || envSessionId();
  //  사람이 꺼 둔 세션(이 세션만 끄기)이 다시 시작했다(이어 열기 · 압축 뒤) — 꺼진 채로 두고 그 사실과 다시 켜는 법만 알린다.
  //   서버 왕복(설정 맞추기)보다 먼저 가른다 — 꺼 둔 세션은 게이트웨이를 건드리지 않는다(설정은 다음 켜진 세션이 맞춘다).
  if (sessionOff(sid, lively)) { emitSessionOff(sid, String(input.source || "") === "compact"); return true; }
  //  세션 안에서 읽기전용으로 바꿔 둔 세션이 다시 시작했다 — 읽기전용 배너를 붙이고 켜짐 알림이 지금 모드를 말하게 한다.
  if (!READONLY && sessionReadonly(sid, lively)) markReadonly();
  let kitVersion = null;
  if (TOKEN) {
    const r = await syncScopeSettings({ lively, gw: GW, token: TOKEN, send: fetch, timeoutMs: 1500 }).catch(() => ({ ok: false }));
    if (r.ok) kitVersion = r.kit_version;
  }
  const d = decideRecordScope({ env: process.env, dir: sessionDirOf({ env: process.env, input, cwd: process.cwd(), harness: HARNESS }), lively });
  if (d.inScope) {
    if (TOKEN) noteSingleSession(lively, sid, d.dir, GW, d.reason);
    clearStartedOutside(sid);   // 이어 연 세션이 이제 범위 안이면 시작 주입이 맞는다 — 늦은 주입 표식은 걷는다
    //  켜짐 알림(꺼짐 알림의 짝 — record-scope.mjs insideNotice 머리말). 토큰이 없는 컴퓨터는 연결된 것이 아니라 알리지 않는다.
    //  압축 뒤 다시 도는 시작 훅(source: compact)은 같은 대화의 한가운데다 — AI 안내만 다시 싣고 사람에게 한 줄은 되풀이하지 않는다.
    //  지금 모드와 바꾸는 법도 같은 한 줄에 싣는다(상민님 2026-11-25) — 읽기전용으로 **연** 세션은 여기서 일반으로 못 바꾼다고 말한다.
    const on = TOKEN ? insideNotice({ dir: d.dir, reason: d.reason, root: d.root, sid, mode: READONLY ? "readonly" : "normal", modeFixed: READONLY_OPENED, harness: hid, plugin: PLUGIN_INSTALL, lively }) : null;
    const again = String(input.source || "") === "compact";
    if (on) ON_NOTICE = { user: again ? "" : on.user, ai: on.ai + (!again && lineHidden() ? "\n" + on.say : "") };
    return false;
  }
  //  플러그인만 깐 클로드엔 /lively-connect 도 lively CLI 도 없다 — 안내가 웹 화면을 가리키게 한다(PLUGIN_INSTALL 머리말).
  const n = outsideNotice({ dir: d.dir, reason: d.reason, root: d.root, harness: hid, plugin: PLUGIN_INSTALL, lively });
  // 사람에게 한 줄(systemMessage) + AI 에게 안내(additionalContext). 클로드는 시작 배너 아래에 보여 준다(2.1.310 실측),
  //  코덱스(0.157) SessionStart 출력 스키마도 같은 두 칸을 받는다. 그 밖의 어댑터는 이 출력을 버리거나 본문만 꺼낸다.
  process.stdout.write(JSON.stringify({ systemMessage: n.user, hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: n.ai } }) + "\n");
  markStartedOutside(sid);    // 이 세션에서 폴더를 등록하면 다음 지시 때 run-custom 이 맥락을 한 번 넣는다
  maybeSelfUpdate(kitVersion);
  return true;
}

// 전체 하드 타임박스 4.5s — 어느 경로든 exit 0
// 출력 = [정적 org-context(게이트웨이 우선, 로컬 폴백)]. 라이브 현황 블록은 폐기(v6 — 구 item/curate 모델 기반이라 제거).
async function main() {
  if (OFF) process.exit(0);                              // incognito — 아무것도 안 함(클린룸)
  const input = SPAWNED ? null : await readHookInput();
  const sp = SPAWNED ? await spawnedSession() : null;
  const sid = sp?.sid || hookSessionId(input) || envSessionId();
  const modeDir = SPAWNED ? livelyDirOf() : machineDir();
  const off = sessionOff(sid, modeDir);
  const options = { input, harness: HARNESS, ...(sid ? { sid } : {}) };
  const route = off ? workspaceRoute(options) : await prepareWorkspace({ ...options, start: true, send: fetch });
  if (route) {
    if (!READONLY && sessionReadonly(sid, modeDir)) markReadonly();
    const creds = workspaceCreds(route, "hook");
    const disabled = off || !route.inScope || !creds.token;
    const message = workspaceNotice(route, HARNESS, disabled ? "incognito" : READONLY ? "readonly" : "normal");
    if (disabled) {
      const guidance = "라이블리에 대화를 보내지 마세요. 켜기를 요청받으면 대상과 이번만 쓸지, 이 폴더에 기억할지 물으세요. 이전 대화를 제외하려면 새 세션으로 시작합니다.";
      process.stdout.write(JSON.stringify({ systemMessage: message, hookSpecificOutput: {
        hookEventName: "SessionStart", additionalContext: message + "\n" + guidance } }) + "\n");
      return;
    }
    GW = creds.gw;
    TOKEN = creds.token;
    routedDir = route.link.lively;
    STATIC = readLocal("context.md");
    if (!SPAWNED) ON_NOTICE = { user: message, ai: message };
  } else mirrorPluginCreds();                                   // 플러그인 설치면 자격을 ~/.lively 에도 굳힌다(#1473). 키트 설치면 무동작.
  //  라이블리가 띄운 세션은 범위 판정을 건너뛰지만(언제나 켬) «이 세션만 끄기» 는 듣는다 — 세션 id 는 spawnedSession 머리말.
  if (!route && sp) {
    if (sessionOff(sp.sid, join(homedir(), ".lively"))) { emitSessionOff(sp.sid, sp.again); process.exit(0); }
    if (!READONLY && sessionReadonly(sp.sid, join(homedir(), ".lively"))) markReadonly();   // 세션 안에서 읽기전용으로 바꾼 세션(이어 열기)
  }
  if (!route && !SPAWNED && await scopeGate(input).catch(() => true)) { safeExit(0); return; }   // 기록 범위 밖(#5016) · 꺼 둔 세션 — 아래 전부 건너뜀
  // 레포 준비 실패 통지(#1155) — 로컬 마커만 읽으므로 토큰 유무와 무관하게 항상 계산한다(무토큰 세션도 코드는 필요하다).
  const repoNotice = [repoStatusNotice(), linkedFoldersNotice()].filter(Boolean).join("\n\n") || null;
  if (!TOKEN) { emitContext(withRo([repoNotice, STATIC].filter(Boolean).join("\n\n"))); process.exit(0); }  // 토큰 없으면 라이브 스킵, 정적 org-context 만 주입(멤버 기본 상태)
  try {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms, null));
    // 런타임설정 갱신 + org-context(동적)를 병렬로 — 전부 4.5s 타임박스 안. 타임아웃이면 null.
    const result = await Promise.race([Promise.all([refreshRuntimeConfig(), fetchOrgContext(sp?.input)]), sleep(4500)]);
    const [rc, orgCtx] = Array.isArray(result) ? result : [null, null];
    // 자산 sync 자기치유 + kit 훅 중복 dedup — 타임박스 밖(로컬 FS + 러너 1회, 러너는 자체 타임박스).
    //  dedup 먼저(깨끗한 베이스 위에 배선 판정) — 둘 다 정상 상태면 즉시 false·무기록.
    if (!route) dedupKitWiring();
    // ext-pull 배선(#959) — race 밖·다른 self-heal 과 순차(settings.json 쓰기 겹침 회피). rc 없으면(타임아웃) 스킵.
    if (!route && rc) applyExtPullWiring(rc.pull_tools);
    const healed = !route && healAssetSyncWiring();
    // 자가 업데이트는 **맨 마지막**에 띄운다 — 업데이터도 settings.json 을 만지므로, 위 두 자기치유의 쓰기가
    //  끝난 뒤에 시작해야 read-modify-write 가 겹치지 않는다. spawn 은 즉시 반환한다(타임박스 무관).
    const notice = takeUpdateNotice(); // 직전 업데이트 결과 안내(있으면 이번 세션에 1회)
    if (!route || route.link.original) maybeSelfUpdate(rc && rc.kit_version);
    // 설정 갱신 후 판정 — session_preload 비활성이면 컨텍스트 주입만 스킵(설정은 이미 갱신돼 재활성화 가능).
    if (hookDisabled("session_preload")) { emitContext("", { reloadSkills: healed, contextOff: true }); safeExit(0); return; }
    // 레포 통지는 org-context 앞에 — 길이가 긴 컨텍스트 뒤에 묻히면 안 되는 '지금 이 세션의 상태'다.
    const blocks = [notice, repoNotice, orgCtx || STATIC].filter(Boolean); // 업데이트 안내 → 레포 실패 → org-context(없으면 로컬 STATIC)
    emitContext(withRo(blocks.join("\n\n")), { reloadSkills: healed }); // 읽기전용이면 배너를 맨 앞에(#1007)
  } catch {
    // fail-open — 라이브가 터져도 정적 컨텍스트(로컬)·레포 통지는 내보낸다.
    emitContext(withRo([repoNotice, STATIC].filter(Boolean).join("\n\n")));
  }
  safeExit(0);
}

// main-guard(#959) — 이 파일이 직접 실행될 때만 main() 을 돈다. 테스트가 reconcileExtPullWiring 을 import 할 때
//  최상위 부수효과가 안 나게(user-install.mjs 의 DIRECT_RUN 과 동일 패턴). realpath 비교: 심링크(/tmp→/private/tmp)에서도 일치.
//  판정 불가(realpathSync throw)면 **fail-open = 실행** — 이 파일의 종전 기본 동작이 '항상 최상위 실행'이었고, 훅이
//  안 도는 무주입이 오판보다 나쁘다(user-install 동일 근거). 훅 정상 호출(node "<abs>")에선 argv[1] 이 늘 풀려 안 던진다.
function isMain() {
  try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] || ""); }
  catch { return true; }
}
if (isMain()) main();
