#!/usr/bin/env node
// SessionStart 훅 — 조직 하네스 자산(스킬·서브에이전트·슬래시커맨드)을 게이트웨이에서 받아 멤버 하네스
// 디스크에 **비파괴 materialize** 한다. 훅(run-custom)과 결정적으로 다른 점: 하네스가 디스크를 '스캔'해야
// 자산을 발견하므로(name+description 상시광고, 본문 온디맨드) 본문을 파일로 굳힌다 — 훅처럼 임시실행·삭제가 아니다.
//
//   Claude:  skill→ ~/.claude/skills/<id>/SKILL.md · subagent→ ~/.claude/agents/<id>.md · command→ ~/.claude/commands/<id>.md
//   Codex:   skill→ ~/.codex/skills/<id>/SKILL.md (Agent Skills 오픈표준 = Claude 와 **같은 파일**)
//            subagent→ ~/.codex/agents/<id>.toml (포맷이 다르다 — composeCodexSubagent 가 변환)
//            command→ ~/.codex/skills/<id>/SKILL.md (스킬 꼴 `$<id>` — 커스텀 프롬프트 `/prompts:<id>` 는 0.170 에서 빠졌다.
//                     composeCodexCommandSkill 이 변환 · 종전 자리 prompts/<id>.md 의 사본은 옮기며 거둔다 — harness-registry legacy)
//
// 동기화 모델(session-preload 의 auto-approve reconcile 와 동형): ~/.lively/managed-harness-assets.json 매니페스트로
//  'lively 가 심은 것'만 추적 → 멤버 본인 스킬은 절대 안 건드리고, lively 가 더는 원치 않는 것만 회수한다.
//  content_hash 로 변경분만 재작성(불필요 write skip). Claude 는 reloadSkills:true 로 같은 세션 즉시 반영.
//
// **워크스페이스(다중 워크스페이스 게이트웨이)**: 멤버가 속한 워크스페이스 **전부**의 자산을 받는다. 디스크(~/.claude/skills 등)는
//  머신에 한 벌이라 세션의 워크스페이스만 받으면, 다른 워크스페이스 세션을 켤 때마다 서로의 자산을 회수했다(받은 목록이 하네스로만
//  나뉘어 있어서). 그래서 세션 워크스페이스를 먼저, 이어 내가 속한 나머지 워크스페이스를 차례로 받고, 받은 목록 항목에 주인 워크스페이스
//  (ws)를 적어 둔다. 회수는 그 주인 워크스페이스의 목록을 받았는데 빠졌을 때, 또는 내가 그 워크스페이스에서 빠졌을 때만 한다.
//  같은 id 가 두 워크스페이스에 있으면 먼저 받은 쪽(세션 워크스페이스)이 그 자리를 갖는다(지금 그 자리를 가진 워크스페이스의 목록을
//  못 받은 받기에서는 그대로 둔다). 남의 워크스페이스 자산은 게이트웨이가
//  명부로 막는다(x-lively-workspace + 멤버 게이트). 훅(run-custom)은 세션 워크스페이스 것만 돈다.
//
// **회수 정책(설계): fail-OPEN(last-known-good).** 훅(run-custom)은 control 이라 fail-CLOSED(게이트웨이 미도달→무실행)지만,
//  자산은 capability 라 게이트웨이 블립에 스킬을 잃으면 안 된다 → fetch 실패 시 디스크 현상 유지(prune 안 함).
//  위험 자산의 즉시 무력화는 짝훅(paired_hook, fail-CLOSED 런너)이 담당한다(그 액션을 차단).
//
// 보안: id 슬러그 재검증 + 경로 containment(대상 디렉터리 밖이면 skip) + 심링크 통과 거부(멤버 파일 탈취 방지).
// 페일오픈: 어떤 실패든 조용히 exit 0 — 실제 작업 세션을 절대 막지 않는다. 토큰 값은 절대 출력/로깅하지 않는다.
// 비활성화(incognito): LIVELY_OFF=1 → no-op. 어드민 토글: hooks-config.json hooks.sync_harness_assets===false.
import { readFileSync, writeFileSync, mkdirSync, rmSync, rmdirSync, existsSync, lstatSync, readdirSync, renameSync, statSync, linkSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { join, dirname, basename, relative, isAbsolute } from "node:path";
// 하네스별 규약(경로·확장자·본문형식·재로드)은 **표 한 벌**에서 온다 — 종전엔 placement()·assetDirs() 두 곳이
//  따로 하드코딩돼 어긋날 수 있었다(어긋나면 관측·로컬토글에서 그 종류가 통째로 안 보인다).
//  ⚠ 이 import 가 성립하려면 harness-registry.mjs 가 이 파일과 **같은 디렉터리**로 설치돼야 한다
//   (설치 시 ~/.lively/hooks/ 로 평평하게 복사되므로) → user-install 의 HOOK_SCRIPTS 에 등재돼 있다.
import { resolveHarness, harness, placementFor, assetDirsFor, assetDirNames, isForeignGrokInvocation, isForeignCursorInvocation, claudeConfigDir, codexHomeDir, sessionTokenFromFile, sessionTokenFile } from "./harness-registry.mjs";
import { hostEffects } from "./host-effects-port.mjs";
import { workspaceRoute, inScopeNow } from "./record-scope.mjs";
import { holdDir, mySkills, safeRel, skillHome } from "./my-skills.mjs";

const fetch = (...args) => hostEffects.fetch(...args);

// #1750 — 세션 소속 신호: 게이트웨이가 x-lively-session(→ 세션 정본 gw_session_map)·x-lively-workspace 로
//  이 세션의 워크스페이스 컨텍스트를 되찾는다. 안 실으면 primary 로 간주되므로(폴백) secondary 세션의
//  훅 호출이 조용히 primary 데이터를 읽고 쓴다 — dev '다온' 실측이 정확히 그 사고다.
const SCOPE_HDRS = {
  ...(String(process.env.LIVELY_SESSION_ID || "").trim() ? { "x-lively-session": String(process.env.LIVELY_SESSION_ID).trim() } : {}),
  ...(String(process.env.LVLY_TENANT_SLUG || "").trim() ? { "x-lively-workspace": String(process.env.LVLY_TENANT_SLUG).trim() } : {}),
};


// grok compat 이중발화 가드(#1701) — grok 이 ~/.claude/settings.json 의 우리 훅을 그대로 실행한 사본이면
//  비켜선다(사본은 --harness 없이 돌아 claude 자리에 sync 하므로 grok 세션에서 무의미 + 이중 fetch).
// #4927 — Cursor 도 같은 compat 로 이 훅을 돌린다(CLI 는 끌 수 없다). 정본은 cursor-adapter 가 LIVELY_HARNESS=cursor 로 띄우는 경로.
if (isForeignGrokInvocation() || isForeignCursorInvocation()) process.exit(0);

const OFF = process.env.LIVELY_OFF === "1" || process.env.LIVELY_HOOKS_OFF === "1";
if (OFF) process.exit(0);

const HOME = process.env.LIVELY_HOME || homedir();
const LIVELY = join(HOME, ".lively");
// CLAUDE_CONFIG_DIR(프로필 격리) — 단 LIVELY_HOME 샌드박스 밖의 값은 무시(harness-registry.claudeConfigDir 계약, 2026-08-19 실측 참조).
const CLAUDE_DIR = claudeConfigDir(HOME);
// CODEX_HOME(여럿이 쓰는 컴퓨터의 구성원별 자리 #6355) — 그 세션의 codex 가 읽는 폴더에 받는다(harness-registry.codexHomeDir 계약, #6053).
const CODEX_DIR = codexHomeDir(HOME);
const FETCH_MS = 3000;
const HARD_MS = 4000;
//  직접 받은 스킬을 올리고 받는 데 더 쓰는 시간(#7117). 바뀐 것이 없으면 쓰지 않는다. 코덱스의 훅 제한(10초) 안이어야 한다.
const MY_SKILLS_MS = 3500;
let reload = false;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MANIFEST = join(LIVELY, "managed-harness-assets.json");

const readLocal = (rel) => { try { return readFileSync(join(LIVELY, rel), "utf8").trim() || null; } catch { return null; } };

// machine-id(#891) — 한 멤버의 여러 PC 를 구분. ~/.lively/machine-id 에 1회 생성(UUID), 이후 재사용.
//  이게 있어야 집·회사 PC 의 로컬 관측·토글이 서로 안 덮어쓴다. 실패는 조용히(관측이라 비치명 — 서버가 host 폴백).
function machineId() {
  try {
    const p = join(LIVELY, "machine-id");
    const cur = readFileSync(p, "utf8").trim();
    if (/^[a-f0-9-]{8,64}$/i.test(cur)) return cur;
  } catch { /* 없음 → 생성 */ }
  try { const id = randomUUID(); writeFileSync(join(LIVELY, "machine-id"), id + "\n", { mode: 0o600 }); return id; }
  catch { return ""; } // 못 쓰면 서버가 host 로 폴백
}

const HARNESS = resolveHarness(process.argv, process.env); // 미설정=claude 기본(session-preload 와 동일 규약)

function hookDisabled() {
  try {
    const c = JSON.parse(readFileSync(join(LIVELY, "hooks-config.json"), "utf8"));
    return !!(c && c.hooks && c.hooks.sync_harness_assets === false);
  } catch { return false; }
}

// 자격·주소 — 사람이 연 셸이면 파일이, 라이블리가 띄운 pane(LIVELY_SESSION_ID)이면 env 가 이긴다(#959).
//  근거 전문은 hooks/session-preload.mjs 의 «훅의 자격·주소 우선순위» 주석.
const SPAWNED = !!(process.env.LIVELY_SESSION_ID || "").trim();
const pickCred = (envName, fileVal) => {
  const env = (process.env[envName] || "").trim();
  return (SPAWNED ? (env || fileVal) : (fileVal || env)) || "";
};
//  #4135 — 세션 토큰 파일이 있으면 그것이 먼저다(게이트웨이가 이 세션 앞으로 나중에 실어 준 정본 — harness-registry sessionTokenFile 머리말).
const TOKEN = sessionTokenFromFile("hook", HOME, (p) => readFileSync(p, "utf8")) || pickCred("LIVELY_TOKEN", readLocal("token"));
const GW = (pickCred("LIVELY_GATEWAY_URL", readLocal("gateway-url")) || "http://localhost:8080").replace(/\/$/, "");

// ── 대상 하네스별 자산 배치 규약 ──
// 반환: { root(자산 루트), file(절대경로), skillDir?(스킬 디렉터리) } 또는 null(미지원=skip).
//  규약 자체는 harness-registry 의 표에 있다 — 여기선 위임만 한다(경로 하드코딩을 두 곳에 두지 않는다).
function placement(kind, id) {
  return placementFor(HARNESS, kind, id, HOME);
}

// YAML frontmatter 방출 — 값은 문자열(JSON 이중따옴표=유효 YAML flow scalar)·불리언·숫자·문자열배열.
//  항상 JSON.stringify 문자열 → `:`·개행·한글 등 특수문자 안전(모호성 0). 관리 파일이라 가독성보다 정확성 우선.
function yamlValue(v) {
  if (typeof v === "boolean" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return "[" + v.map((e) => JSON.stringify(String(e))).join(", ") + "]";
  return JSON.stringify(String(v ?? ""));
}
// provenance 한 줄(#932) — 이 파일은 중앙 asset 의 사본이라 손으로 만든 로컬 자산과 겉이 같다.
//  머리 문장(PROVENANCE_HEAD)은 «우리가 쓴 사본» 판정(isOurCopy, #5019)의 표식이기도 하다 — 바꾸면 이미 깔린 사본을 못 알아본다.
const PROVENANCE_HEAD = "라이블리가 materialize 한 사본입니다.";
const PROVENANCE = `${PROVENANCE_HEAD} 편집은 MCP org_harness_asset_upsert(또는 관리탭 ▸ 하네스) — 이 파일 직접 수정은 다음 sync 에 덮어써집니다.`;

// codex 서브에이전트 = **TOML**(md 아님). 필수 키 name·description·developer_instructions(본문=시스템 프롬프트).
//  값은 전부 TOML basic 문자열(JSON.stringify) — 개행·따옴표·한글이 그대로 escape 된다. multi-line `"""` 를 쓰면
//  본문에 `"""` 나 끝나는 따옴표가 있을 때 파일 전체가 깨지므로 쓰지 않는다(yamlValue 와 같은 철학: 가독성보다 정확성).
//  ⚠ claude frontmatter 의 model·tools 는 **옮기지 않는다** — 모델 슬러그("sonnet")도 툴 이름도 하네스마다 달라
//   그대로 넣으면 codex 가 뜨지 않거나 조용히 무시한다. 넘기는 건 이식 가능한 셋(name·description·본문)뿐이다.
function composeCodexSubagent(asset) {
  const fm = (asset.frontmatter && typeof asset.frontmatter === "object" && !Array.isArray(asset.frontmatter)) ? asset.frontmatter : {};
  const name = fm.name != null ? String(fm.name) : String(asset.id || "");
  const desc = asset.description != null ? String(asset.description) : String(fm.description ?? "");
  return [
    `# ${PROVENANCE}`,
    `name = ${JSON.stringify(name)}`,
    `description = ${JSON.stringify(desc)}`,
    `developer_instructions = ${JSON.stringify(String(asset.body || ""))}`,
    "",
  ].join("\n");
}

// codex 커맨드 = **스킬 폴더**(skills/<id>/SKILL.md — `$<id>` 로 부른다 · harness-registry codex assets.command 머리말).
//  종전엔 커스텀 프롬프트(prompts/<id>.md)로 깔았는데 0.170 에서 그 기능이 빠져 조직 커맨드가 코덱스에선 조용히 죽어 있었다.
//  frontmatter 는 코덱스 스킬이 읽는 name·description 만 싣는다(codex-rs skills/src/parser.rs @rust-v0.172.0 — 그 밖의 키는 안 읽는다).
//   name 은 id 다(클로드에서 `/<id>` 로 부르던 이름 그대로 `$<id>`). description 이 비면 코덱스가 그 스킬을 통째로 버린다
//   (MissingField("description")) — 비었으면 id 로 한 줄을 만든다(코덱스 자체의 커맨드→스킬 이전도 같은 폴백을 쓴다).
//  claude 커맨드의 argument-hint·allowed-tools·model 은 옮기지 않는다 — 다른 codex 변환기와 같은 판단(이식 가능한 최소셋).
//  본문 앞 한 단락: 커맨드였다는 것과 자리표시의 뜻. 스킬은 `$ARGUMENTS`·`$1` 을 치환하지 않는다 — 키트의 «여기 연결» 스킬은 그 문장을
//   지워서 맞추지만(user-install connectCommandFiles) 조직 본문은 고쳐 쓸 수 없어 뜻만 알린다(자리표시가 있을 때만).
function composeCodexCommandSkill(asset) {
  const fm = (asset.frontmatter && typeof asset.frontmatter === "object" && !Array.isArray(asset.frontmatter)) ? asset.frontmatter : {};
  const id = String(asset.id || "");
  const desc0 = asset.description != null ? String(asset.description) : String(fm.description ?? "");
  const desc = desc0.trim() ? desc0 : `조직 커맨드 ${id}`;
  const body = String(asset.body || "");
  const call = "`$" + id + "`";
  const lead = `조직 슬래시 커맨드 «${id}» 를 코덱스 스킬로 옮긴 것이다 — 사람이 ${call} 로 부르거나 이 커맨드를 해 달라고 하면 아래 본문을 그 지시로 따른다.`
    + (/\$ARGUMENTS|\$\d/.test(body) ? " 본문의 `$ARGUMENTS`(또는 `$1`·`$2` …)는 사람이 함께 적은 말이다 — 적은 말이 없으면 빈 것으로 본다." : "");
  return `---\nname: ${yamlValue(id)}\ndescription: ${yamlValue(desc)}\n---\n\n<!-- ${PROVENANCE} -->\n\n> ${lead}\n\n${body}\n`;
}

// 본문 변환기 — 어느 형식으로 쓸지는 표의 assets[kind].compose 가 정한다(하네스 이름으로 분기하지 않는다).
//  "markdown" = frontmatter + 본문(claude 계열 공통, 스킬은 오픈표준이라 어느 하네스든 여기로 온다).
const COMPOSERS = {
  "codex-toml": composeCodexSubagent,
  "codex-command-skill": composeCodexCommandSkill,
  "opencode-agent": composeOpencodeAgent,
  "opencode-command": composeOpencodeCommand,
  "antigravity-agent": composeAntigravityAgent,
  "antigravity-workflow": composeAntigravityWorkflow,
  "grok-agent": composeGrokAgent,
  "cursor-agent": composeCursorAgent,
  "cursor-command": composeCursorCommand,
};
// opencode 서브에이전트 = md 지만 **frontmatter 스키마가 claude 와 다르다.**
//  실측(1.18.12): `tools` 는 배열이 아니라 객체 · `color` 는 hex 또는 지정 enum · `model` 은 `provider/model` 형식.
//  claude 값을 그대로 넣으면 `Configuration is invalid` 로 거부되고 — 여기가 중요하다 — **그 파일만 빠지는 게
//  아니라 설정 로드가 통째로 실패해 스킬까지 0개가 된다**(실측). 그래서 이식 가능한 셋만 넘긴다:
//  description + mode(subagent) + 본문. 나머지(color·model·tools)는 하네스가 알아서 기본값을 쓴다.
function composeOpencodeAgent(asset) {
  const fm = (asset.frontmatter && typeof asset.frontmatter === "object" && !Array.isArray(asset.frontmatter)) ? asset.frontmatter : {};
  const desc = asset.description != null ? String(asset.description) : String(fm.description ?? "");
  return `---\ndescription: ${yamlValue(desc)}\nmode: "subagent"\n---\n\n<!-- ${PROVENANCE} -->\n\n${asset.body || ""}\n`;
}

// opencode 커맨드 — 같은 이유로 description 만 넘긴다(claude 의 argument-hint·allowed-tools 는 opencode 스키마에 없다).
//  본문은 `template` 이 된다.
function composeOpencodeCommand(asset) {
  const fm = (asset.frontmatter && typeof asset.frontmatter === "object" && !Array.isArray(asset.frontmatter)) ? asset.frontmatter : {};
  const desc = asset.description != null ? String(asset.description) : String(fm.description ?? "");
  return `---\ndescription: ${yamlValue(desc)}\n---\n\n<!-- ${PROVENANCE} -->\n\n${asset.body || ""}\n`;
}

// antigravity 서브에이전트(agents/<n>/agent.md) — 실측(#1689)으로 안전 확인된 name·description 만 이식한다.
//  claude 의 tools·color·model 은 antigravity 스키마 미확인이라 싣지 않는다(codex·opencode 와 같은 판단 —
//  잘못된 frontmatter 의 폭발 반경이 하네스마다 달라도, 이식 가능 최소셋만 넘기는 규칙은 같다).
function composeAntigravityAgent(asset) {
  const fm = (asset.frontmatter && typeof asset.frontmatter === "object" && !Array.isArray(asset.frontmatter)) ? asset.frontmatter : {};
  const desc = asset.description != null ? String(asset.description) : String(fm.description ?? "");
  const name = fm.name != null ? String(fm.name) : String(asset.id || "");
  return `---\nname: ${yamlValue(name)}\ndescription: ${yamlValue(desc)}\n---\n\n<!-- ${PROVENANCE} -->\n\n${asset.body || ""}\n`;
}

// antigravity 워크플로우(workflows/<n>.md — 슬래시커맨드 등가, `/<이름>` 으로 호출) — description + 본문만.
//  실측(#1689): description frontmatter 워크플로우가 print 모드 포함 정상 실행. argument-hint 류는 미지원이라 제외.
function composeAntigravityWorkflow(asset) {
  const fm = (asset.frontmatter && typeof asset.frontmatter === "object" && !Array.isArray(asset.frontmatter)) ? asset.frontmatter : {};
  const desc = asset.description != null ? String(asset.description) : String(fm.description ?? "");
  return `---\ndescription: ${yamlValue(desc)}\n---\n\n<!-- ${PROVENANCE} -->\n\n${asset.body || ""}\n`;
}

// grok 서브에이전트(agents/<id>.md) — frontmatter 파서는 관용(#1701 실측: 미지 필드·claude 필드 로드됨,
//  이웃 무해)이지만, claude 의 model 슬러그("sonnet")·tools 이름의 **런타임 의미**는 미실측이다.
//  codex·opencode·antigravity 와 같은 판단으로 이식 가능 최소셋(name·description·본문)만 넘긴다.
function composeGrokAgent(asset) {
  const fm = (asset.frontmatter && typeof asset.frontmatter === "object" && !Array.isArray(asset.frontmatter)) ? asset.frontmatter : {};
  const desc = asset.description != null ? String(asset.description) : String(fm.description ?? "");
  const name = fm.name != null ? String(fm.name) : String(asset.id || "");
  return `---\nname: ${yamlValue(name)}\ndescription: ${yamlValue(desc)}\n---\n\n<!-- ${PROVENANCE} -->\n\n${asset.body || ""}\n`;
}

// cursor 서브에이전트(agents/<id>.md, #4927) — 파서는 단순 `key: value`(번들 실측: name·description·model·tools·readonly·
//  is_background 를 읽고 모르는 키는 무시). claude 의 model 슬러그·tools 이름의 **백엔드 해석**은 미실측이라 다른 하네스와
//  같은 판단으로 이식 최소셋(name·description·본문)만 넘긴다. ⚠ 본문이 비면 Cursor 가 그 파일을 건너뛴다(실측) — 본문은 그대로.
function composeCursorAgent(asset) {
  const fm = (asset.frontmatter && typeof asset.frontmatter === "object" && !Array.isArray(asset.frontmatter)) ? asset.frontmatter : {};
  const desc = asset.description != null ? String(asset.description) : String(fm.description ?? "");
  const name = fm.name != null ? String(fm.name) : String(asset.id || "");
  return `---\nname: ${yamlValue(name)}\ndescription: ${yamlValue(desc)}\n---\n\n<!-- ${PROVENANCE} -->\n\n${asset.body || ""}\n`;
}

// cursor 커맨드(commands/<id>.md, #4927) — ⚠ Cursor 는 frontmatter 를 **해석하지 않는다**: 파일 전문(trim)이 프롬프트이고
//  **첫 줄이 제목**이다(번들 실측). claude 형 YAML 을 그대로 두면 제목이 `---` 로 보이고 YAML 이 프롬프트로 샌다.
//  그래서 첫 줄 = 설명(사람이 고를 때 보는 제목), 그 뒤 provenance 주석, 그 뒤 본문. `$ARGUMENTS`·`$1` 치환은 Cursor 가
//  claude 와 같은 규약으로 한다(실측) — 본문을 그대로 두면 된다. 설명이 없으면 본문 첫 줄이 곧 제목이 된다.
function composeCursorCommand(asset) {
  const fm = (asset.frontmatter && typeof asset.frontmatter === "object" && !Array.isArray(asset.frontmatter)) ? asset.frontmatter : {};
  const desc = String(asset.description != null ? asset.description : (fm.description ?? "")).replace(/\s+/g, " ").trim();
  //  설명이 없으면 provenance 주석이 첫 줄(=제목)이 되지 않게 맨 끝으로 보낸다.
  if (!desc) return `${asset.body || ""}\n\n<!-- ${PROVENANCE} -->\n`;
  return `${desc}\n\n<!-- ${PROVENANCE} -->\n\n${asset.body || ""}\n`;
}

// 자산 body 는 **frontmatter 를 담지 않는다** — 파일의 frontmatter 는 composeFile 이 description 컬럼·frontmatter
//  필드에서 만든다. 그런데 자산을 올리는 경로가 **파일 전문(frontmatter 포함)을 body 에 통째로** 넣은 것이 실재한다
//  (2026-08-20 실측: 조직 자산 65개 중 8개). 그대로 심으면 frontmatter 가 두 벌인 파일이 되고, 두 번째 블록은
//  로더가 이미 첫 블록을 먹었으므로 **본문 첫 단락으로 새어든다** — 스킬 설명이 YAML 로 시작한다.
//  ⚠ 벗겨낸 값은 쓰지 않고 **버린다** — name·description 은 컬럼이 진실원천이라, body 사본이 이기면 중앙 편집이
//   조용히 무시된다(관리탭에서 고쳤는데 멤버 디스크는 안 바뀌는 종류의 결함).
//  YAML 파서를 들이지 않는다(이 훅의 계약 = 런타임 의존 0). 블록의 **첫 비공백 줄**이 `key:` 꼴일 때만
//   frontmatter 로 본다 — 본문이 `---` 수평선으로 시작하는 마크다운을 잘라먹지 않기 위한 조건이다.
//   ⚠ 두 조건이 다 필요하다 — ①**첫** 비공백 줄이어야 하고(블록 어딘가에 콜론 줄이 있으면 되는 게 아니다)
//    ②콜론 뒤가 공백이나 줄끝이어야 한다(YAML 매핑 규칙). 하나라도 빠지면 수평선으로 시작해 `TODO: 고칠 것` 이나
//    맨 URL(`https://…` 은 `^키:` 에 걸린다)을 지나 두 번째 `---` 를 만나는 본문이 잘려나간다(실측으로 확인).
//  ⚠ 이 방어는 **앞으로 심는 것**만 고친다: 이미 두 벌로 깔린 파일은 content_hash 가 그대로라 writeAsset 이
//   재작성을 skip 한다(변경분만 쓰는 설계). 그 머신들을 고치려면 중앙 자산의 body 를 교정해 hash 를 바꿔야 한다.
export function stripLeadingFrontmatter(body) {
  const t = String(body ?? "");
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(t);
  if (!m) return t;
  const head = m[1].split(/\r?\n/).find((l) => l.trim() !== "");
  if (!head || !/^[ \t]*[A-Za-z_][\w-]*[ \t]*:(?:[ \t]|$)/.test(head)) return t;
  return t.slice(m[0].length).replace(/^\s*\n/, "");
}

function composeFile(asset0) {
  const asset = { ...asset0, body: stripLeadingFrontmatter(asset0.body) };   // 위 참조 — 모든 composer 가 정규화된 body 를 받는다
  const spec = harness(HARNESS).assets[asset.kind];
  const custom = spec && COMPOSERS[spec.compose];
  if (custom) return custom(asset);
  const fm = (asset.frontmatter && typeof asset.frontmatter === "object" && !Array.isArray(asset.frontmatter)) ? asset.frontmatter : {};
  const ordered = [];
  const seen = new Set();
  const push = (k, v) => { if (!seen.has(k)) { ordered.push([k, v]); seen.add(k); } };
  push("name", fm.name != null ? fm.name : asset.id);          // frontmatter.name 우선, 없으면 id
  push("description", asset.description != null ? asset.description : (fm.description ?? "")); // description 컬럼이 진실원천
  for (const k of Object.keys(fm)) if (k !== "name" && k !== "description") push(k, fm[k]);
  const lines = ordered.map(([k, v]) => `${k}: ${yamlValue(v)}`);
  // 세션이 파일만 봐도 '사본이니 중앙을 고쳐라'를 알게 마커를 박는다
  //  (frontmatter 뒤 = 로더 무영향, HTML 주석 = 렌더 무영향, 한 줄 = 노이즈 최소).
  return `---\n${lines.join("\n")}\n---\n\n<!-- ${PROVENANCE} -->\n\n${asset.body || ""}\n`;
}

const PRIMARY_WS = "primary";
const WS_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const wsSlug = (v) => { const s = String(v || "").trim().toLowerCase(); return WS_SLUG.test(s) ? s : null; };

async function getJson(path, headers, ms) {
  if (!TOKEN || ms <= 0) return null;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(`${GW}${path}`, { signal: ctl.signal, headers: { authorization: `Bearer ${TOKEN}`, ...headers } });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
  finally { clearTimeout(t); }
}

async function fetchAssets(headers, ms) {
  const j = await getJson(`/api/ui/org/runner/assets?harness=${encodeURIComponent(HARNESS)}`, headers, ms);
  if (j === null) return null;
  return Array.isArray(j?.assets) ? j.assets : [];
}

// 내 워크스페이스 목록과, 세션 신호로 게이트웨이가 판정한 이 세션의 워크스페이스(current).
//  slugs=null 은 모른다(실패) → 다른 워크스페이스 항목은 건드리지 않는다. registry 모드가 아니면(single·managed) 이
//  게이트웨이에서 헤더로 갈 다른 워크스페이스가 없다 → [] (managed 는 워크스페이스마다 주소가 달라 헤더 전환이 아니다).
async function fetchMemberWorkspaces(ms) {
  const j = await getJson("/api/ui/me/workspaces", SCOPE_HDRS, ms);
  if (!j || typeof j !== "object") return { current: null, slugs: null };
  const current = wsSlug(j.current);
  if (j.mode !== "registry") return { current, slugs: [] };
  if (!Array.isArray(j.workspaces)) return { current, slugs: null };
  const slugs = j.workspaces
    .filter((w) => w && (w.state === undefined || w.state === "active"))
    .map((w) => wsSlug(w.slug)).filter(Boolean);
  return { current, slugs };
}

function loadManifest() {
  try { const m = JSON.parse(readFileSync(MANIFEST, "utf8")); return (m && typeof m === "object") ? m : {}; }
  catch { return {}; }
}
// 받은 목록 저장(#5019) — 다른 하네스의 받기와 겹쳐도 남의 몫을 지우지 않는다.
//  종전엔 시작할 때 읽은 목록 전체를 그대로 덮어써서, 두 하네스의 받기가 겹치면(claude·cursor 대화 시작이 동시,
//  열린 세션 옆의 `lively update`) 나중에 쓴 쪽이 먼저 쓴 쪽 몫을 지웠다(#5013 테스트에서 3/3 재현). 몫이 지워진 파일은
//  다음 받기가 «멤버 파일»로 보고 비켜서 영영 갱신·회수되지 않았다.
//  → 쓰기 직전에 다시 읽어 **이 하네스 몫만** 바꾸고, 임시 파일 → rename 으로 원자 저장한다(반쯤 쓴 목록이 안 보이게).
//   다시 읽기~rename 은 잠금 안에서 한다. 잠금은 디렉터리 생성(mkdir — 모든 플랫폼에서 원자적)이고, 못 잡아도(1.5초)
//   그냥 쓴다 — 세션 시작을 막지 않는다(fail-open). 죽은 잠금(10초 넘음 — 받기 한 번은 5초 안에 스스로 끝난다)은 치운다.
//  ⚠ 막는 건 **하네스끼리**의 겹침이다. 같은 하네스 둘이 겹치면(두 프로필·`lively update` 와 대화 시작) 각자 시작 때 계산한
//   자기 몫을 통째로 쓰므로 여전히 나중 쪽이 이긴다 — 같은 자산 목록이라 대개 같은 결과고, 빠진 몫은 isOurCopy 가 다음 받기에서
//   되찾는다(단 그사이 회수된 자산의 파일은 고아로 남을 수 있다).
const LOCK = MANIFEST + ".lock";
const LOCK_WAIT_MS = 1500;
const LOCK_STALE_MS = 10000;
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* 못 자면 바로 재시도 */ } };
function withManifestLock(fn) {
  // 상한은 단조 시계로 잰다(벽시계가 뒤로 뛰어도 늘지 않게). 죽은 잠금 판정만 mtime 과 견주는 벽시계다.
  const deadline = performance.now() + LOCK_WAIT_MS;
  let held = false;
  for (;;) {
    try { mkdirSync(LOCK); held = true; break; }
    catch (e) {
      // 상한은 맨 앞에서 본다 — 어떤 갈래로 돌아도(치울 수 없는 잠금 자리 등) 1.5초를 넘기지 않는다.
      if (e?.code !== "EEXIST" || performance.now() > deadline) break;
      let age = 0; try { age = Date.now() - lstatSync(LOCK).mtimeMs; } catch { continue; } // 방금 풀림 → 다시 잡기
      if (age > LOCK_STALE_MS) { try { rmdirSync(LOCK); continue; } catch { /* 다른 쪽이 먼저 치움 · 디렉터리가 아님 */ } }
      sleepSync(25);
    }
  }
  try { return fn(); }
  finally { if (held) { try { rmdirSync(LOCK); } catch { /* 이미 없음 */ } } }
}
function saveManifestFor(key, entries) {
  try {
    mkdirSync(LIVELY, { recursive: true });
    withManifestLock(() => {
      const m = loadManifest();
      m[key] = entries;
      const text = JSON.stringify(m, null, 2);
      const tmp = `${MANIFEST}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
      // 임시 파일은 어떤 실패로 끝나도 치운다 — 이름이 매번 달라 남으면 아무도 안 지운다.
      try { writeFileSync(tmp, text, { mode: 0o600 }); }
      catch { try { rmSync(tmp, { force: true }); } catch { /* */ } return; }
      // rename 이 실패하면(윈도우는 대상을 누가 열고 있으면 EPERM 등) 직접 쓰기로 물러선다 — 그 한 번은 원자적이지 않다.
      try { renameSync(tmp, MANIFEST); }
      catch { try { writeFileSync(MANIFEST, text, { mode: 0o600 }); } catch { /* fail-soft */ } finally { try { rmSync(tmp, { force: true }); } catch { /* */ } } }
    });
  } catch { /* fail-soft */ }
}

// 경로가 root 아래인지(containment). 심링크 통과는 별도 lstat 로 거부.
//  ⚠ 문자열 prefix 검사(`root + "/"`)를 쓰면 **윈도우에서 항상 false** 다 — path.join 이 `\` 로 만드는데
//   `/` 로 끝나는 접두사를 찾기 때문. 그러면 writeAsset 이 전부 조기 반환해 **조직 자산이 한 개도 안 깔린다**
//   (게다가 그 분기는 stderr 도 안 내서 매 세션 조용히 실패한다 — 윈도우 실기기에서 자산 0개로 실측).
//   path.relative 로 판정하면 구분자·드라이브 문자·대소문자를 path 모듈이 플랫폼에 맞게 처리한다.
export function within(root, p) {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
// 대상 파일/디렉터리 경로 중 하나라도 심링크면 true(멤버 파일 탈취·트리 밖 write 방지).
function anySymlink(paths) {
  for (const p of paths) { try { if (lstatSync(p).isSymbolicLink()) return true; } catch { /* 없음=OK */ } }
  return false;
}

// 목록에 없는데 자리에 있는 파일이 **라이블리가 쓴 사본**인가(#5019) — 모든 composer 가 PROVENANCE 를 박는다(최초 공개부터 같은 문구).
//  그런 파일은 받은 목록에서 몫이 지워졌거나(동시 저장 경합 — saveManifestFor 머리말) 자산을 쓴 뒤 목록 저장 전에 끊긴 고아 사본이다.
//  멤버 파일로 보고 비켜서면 그 자산은 영영 갱신·회수되지 않으므로 다시 맡는다 — 이미 피해를 본 PC 도 다음 받기에서 풀린다.
//  표식 없는 파일(멤버 본인 자산)은 종전대로 보존. 표식은 composer 가 넣는 **줄 머리 모양**(`<!-- …` · TOML `# …`)일 때만
//  인정한다 — 멤버 스킬이 본문에서 이 문장을 인용만 해도 걸리지 않게. ⚠ 사본을 표식째 손으로 고친 것(다른 하네스 자리로
//  복사해 고친 것 포함)은 덮이는데, 표식 문구가 곧 «직접 수정은 다음 sync 에 덮어써집니다» 라는 계약이다.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const OUR_COPY_RE = new RegExp("^(?:<!-- |# )" + escapeRe(PROVENANCE_HEAD), "m");
function isOurCopy(file) {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return false;
    return OUR_COPY_RE.test(readFileSync(file, "utf8"));
  } catch { return false; }
}

// 윈도우는 읽는 중인 파일 위로 rename을 거부할 수 있다. 열린 파일은 그대로 옮기고 완성된 새 판만 연결한다.
// 그 사이 다른 파일이 생겼으면 설치와 복구 모두 덮어쓰지 않는다. 복구도 실패하면 이전 판은 임시 이름으로 보존한다.
function replaceOpenAsset(pending, file) {
  const previous = pending + ".old";
  renameSync(file, previous);
  let installed = false;
  try {
    linkSync(pending, file);
    installed = true;
  } finally {
    if (!installed) linkSync(previous, file);
    try { rmSync(previous); } catch { /* 읽고 있는 이전 판이 잠겨 있을 수 있다. */ }
  }
}

// 자산 1개 materialize(변경 시에만 write). prevEntry=이전에 lively 가 심은 매니페스트 엔트리(있으면). 반환: {ok, changed, entry} | {ok:false}(skip).
function writeAsset(asset, prevEntry) {
  const id = String(asset.id || "").trim().toLowerCase();
  if (!SLUG.test(id)) return { ok: false }; // 서버가 검증하지만 2차 방어(경로 traversal 차단)
  const kind = asset.kind;
  const place = placement(kind, id);
  if (!place) return { ok: false, unsupported: true, id, kind }; // codex subagent/command 등 미지원
  const file = place.file;
  const root = place.root;
  if (!within(root, file)) return { ok: false }; // containment 위반(있을 수 없지만 방어)
  // 링크된 파일과 다른 사용자의 설치본은 변경하지 않는다.
  const chain = [root, place.skillDir, file].filter(Boolean);
  if (anySymlink(chain)) return { ok: false, symlink: true, id };
  const inspect = () => lstatSync(file, { bigint: true, throwIfNoEntry: false });
  let before;
  try { before = inspect(); } catch { return { ok: false }; }
  if (before && (!before.isFile() || before.nlink !== 1n || process.geteuid && before.uid !== BigInt(process.geteuid()))) return { ok: false };
  // ★ 비파괴① — lively 가 심지 않은 기존 파일(멤버 본인 자산)은 절대 덮지 않는다. 슬러그 충돌(admin id == 멤버 로컬 스킬 id)
  //  시 org 자산을 그 멤버엔 미배포하고 멤버 파일을 보존한다(managed=매니페스트에 이 id 가 있었나 = lively 소유였나).
  const managed = !!prevEntry && prevEntry.file === file;
  if (!managed && existsSync(file) && !isOurCopy(file)) return { ok: false, collision: true, id };

  const content = composeFile(asset);
  // 서버의 content_hash는 하네스마다 다른 표지·형식까지 담지 않는다. 대화별 사본은 설치 바이트로 확인한다.
  const materializedHash = createHash("sha256").update(content).digest("hex");
  const entry = { kind, materializedHash, hash: asset.content_hash || "", file, ...(Number.isInteger(asset.version) ? { version: asset.version } : {}) };
  if (managed && prevEntry.hash && prevEntry.hash === entry.hash && before) return { ok: true, changed: false, entry };
  // 설치 도중 보이는 0바이트 파일을 대화 실행기가 개인 파일로 오인하지 않도록 완성한 판만 공개한다.
  // 처음 설치할 때는 다른 대화나 사용자가 방금 만든 파일도 덮어쓰지 않는다.
  const pending = join(dirname(file), ".lively-asset-" + randomUUID() + ".tmp");
  let written = false;
  try {
    mkdirSync(dirname(file), { recursive: true });
    if (anySymlink(chain)) return { ok: false };
    writeFileSync(pending, content, { mode: 0o644, flag: "wx" });
    written = true;
    if (anySymlink(chain)) return { ok: false };
    if (!before) linkSync(pending, file);
    else {
      const unchanged = () => {
        const now = inspect();
        return now && now.dev === before.dev && now.ino === before.ino && now.ctimeNs === before.ctimeNs && now.nlink === 1n;
      };
      if (!unchanged()) return { ok: false };
      try {
        renameSync(pending, file);
        written = false;
      } catch (error) {
        if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
        if (anySymlink(chain) || !unchanged()) return { ok: false };
        replaceOpenAsset(pending, file);
      }
    }
    return { ok: true, changed: true, entry };
  } catch { return { ok: false }; }
  finally { if (written) { try { rmSync(pending); } catch { /* 직접 만든 임시 파일만 정리한다. */ } } }
}

// 새 위치와 이전 위치를 모두 레지스트리에서 가져온다.
const ASSET_DIR_RE = new RegExp(`[/\\\\](${[...assetDirNames()].join("|")})[/\\\\]`);

// 자산 제거(매니페스트에 있으나 desired 에 없음) — 그 파일만 삭제, 빈 스킬 디렉터리 정리.
function removeAsset(entry) {
  try {
    const f = entry.file;
    // 방어 — 매니페스트가 변조돼도 자산 디렉터리 밖 파일은 절대 삭제하지 않는다.
    //  ⚠ 목록은 **표에서 파생**한다(손으로 적지 않는다) — 새 하네스의 디렉터리명을 빠뜨리면 회수(prune)가
    //   조용히 안 돌아 '중앙에서 지운 자산이 멤버 디스크에 영원히 남는' 결함이 된다.
    if (!f || !ASSET_DIR_RE.test(f)) return;
    if (!lstatSyncIsSymlink(f)) { try { rmSync(f, { force: true }); } catch { /* */ } }
    if (basename(f) === "SKILL.md") removeAssetFiles(dirname(f), entry.files);
    // 스킬은 <root>/<id>/SKILL.md 구조 → 부모 디렉터리가 비면 제거(rmdirSync=빈 디렉터리 전용, 비었을 때만 성공).
    //  스킬 꼴로 까는 다른 종류(코덱스 커맨드)도 같다 — 빈 폴더가 남으면 다음 관측이 그것을 «내 스킬» 로 보고한다.
    if (entry.kind === "skill" || basename(f) === "SKILL.md") {
      const d = dirname(f);
      try { if (existsSync(d) && !lstatSync(d).isSymbolicLink() && readdirSync(d).length === 0) rmdirSync(d); } catch { /* 비-빈/경합 시 보존 */ }
    }
  } catch { /* fail-soft */ }
}
function lstatSyncIsSymlink(p) { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } }

// ── 팀 스킬과 함께 설치하는 파일(#7117) ──
//  SKILL.md 와 같은 폴더에 놓는다. 라이블리가 놓은 것만 받은 목록(entry.files)에 적고, 그것만 바꾸고 거둔다.
async function fetchAssetFiles(id, headers, ms) {
  const j = await getJson(`/api/ui/org/runner/asset-files?id=${encodeURIComponent(id)}`, headers, ms);
  return Array.isArray(j?.files) && j.files.every((f) => safeRel(f?.path) && typeof f.data === "string") ? j : null;
}
function writeAssetFiles(skillDir, files, prevFiles) {
  const ours = new Set(prevFiles || []), put = [];
  for (const f of files) {
    const parts = f.path.split("/"), file = join(skillDir, ...parts);
    if (!within(skillDir, file) || anySymlink([skillDir, ...parts.map((_, i) => join(skillDir, ...parts.slice(0, i + 1)))])) continue;
    const data = Buffer.from(f.data, "base64");
    try {
      const was = existsSync(file) ? readFileSync(file) : null;
      if (was && !ours.has(f.path) && !was.equals(data)) continue;   // 그 사람이 둔 파일
      if (!was?.equals(data)) {
        mkdirSync(dirname(file), { recursive: true });
        const tmp = join(dirname(file), ".lively-asset-" + randomUUID() + ".tmp");
        try { writeFileSync(tmp, data, { mode: f.x ? 0o755 : 0o644, flag: "wx" }); renameSync(tmp, file); }
        finally { rmSync(tmp, { force: true }); }
      }
      put.push(f.path);
    } catch { if (ours.has(f.path)) put.push(f.path); }
  }
  removeAssetFiles(skillDir, [...ours].filter((p) => !files.some((f) => f.path === p)));
  return put;
}
function removeAssetFiles(skillDir, paths) {
  for (const p of Array.isArray(paths) ? paths : []) {
    if (!safeRel(p)) continue;
    const parts = p.split("/"), file = join(skillDir, ...parts);
    if (anySymlink([skillDir, ...parts.map((_, i) => join(skillDir, ...parts.slice(0, i + 1)))])) continue;
    try { rmSync(file, { force: true }); } catch { continue; }
    for (let i = parts.length - 1; i > 0; i--) { try { rmdirSync(join(skillDir, ...parts.slice(0, i))); } catch { break; } }
  }
}

// Claude 는 SessionStart 훅 완료 후 skills/commands 재스캔(같은 세션 반영). 변경 시에만 발화.
function emitReload() {
  if (!harness(HARNESS).reloadAssets) return; // 동적 재로드 미지원(codex·opencode 는 재시작) — 무출력
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", reloadSkills: true } }) + "\n");
}

// ── 로컬 하네스 인벤토리 관측·보고(#891 온보딩 C) — 웹에서 로컬↔라이블리 하네스를 한눈에 보게 한다. ──
//  ⚠ **메타만**(id·kind·managed, 라이블리가 심은 파일이면 받은 판 hash) push — 스킬 본문·메모리는 절대 안 읽는다(사생활·용량). managed = 매니페스트에
//   이 id 가 있나(=라이블리가 심음). 매니페스트에 없는 = 그 사람 자산(shadow 후보). 실패는 조용히 삼킨다(관측이라 비치명).
// 사용자 **자체** 훅 관측(#893 후속) — ~/.claude/settings.json 의 hooks 중 라이블리 배선(.lively/) 아닌 것만.
//  라이블리 훅은 파일이 아니라 run-custom 중앙 디스패치라 여기선 안 센다(웹은 '배선된 PC=전부 실행'으로 다룬다).
//  훅은 settings.json 항목이지 파일이 아니므로 managed=false 표시전용(비파괴 .disabled 토글 대상 아님).
// codex 자체 훅 관측 — ~/.codex/config.toml 의 [[hooks.<E>.hooks]] 중 **라이블리 배선이 아닌 것**만.
//  라이블리 배선은 ① 관리 센티넬 블록 안이거나 ② command 가 .lively/hooks 를 가리킨다 — 둘 다 뺀다.
//  TOML 파서를 들이지 않는다(이 훅의 계약 = 런타임 의존 0). 관측·표시 전용이라 정규식으로 충분하고, 틀려도
//  웹 목록에 한 줄이 더/덜 보일 뿐 배포·회수엔 영향이 없다(claude 쪽 scanLocalHooks 와 같은 성격).
//  ⚠ 센티넬 리터럴은 setup/user-install.mjs·user-uninstall.mjs 와 **정확히 같아야** 한다.
const CDX_BEGIN = "# >>> lively-managed (auto-generated by workflow-std/adapters/codex — do not edit) >>>";
const CDX_END = "# <<< lively-managed <<<";
function scanLocalHooksCodex() {
  let raw;
  try { raw = readFileSync(join(CODEX_DIR, "config.toml"), "utf8"); } catch { return []; }
  const bi = raw.indexOf(CDX_BEGIN);
  if (bi !== -1) {
    const ei = raw.indexOf(CDX_END, bi);
    raw = raw.slice(0, bi) + (ei === -1 ? "" : raw.slice(ei + CDX_END.length));
  }
  const out = [], seen = new Set();
  // [[hooks.<E>.hooks]] 헤더부터 다음 테이블 헤더 전까지가 한 핸들러 블록.
  const blocks = /\[\[hooks\.([A-Za-z]+)\.hooks\]\]([\s\S]*?)(?=\n[ \t]*\[|$)/g;
  let m;
  while ((m = blocks.exec(raw))) {
    const event = m[1];
    const cm = /(^|\n)[ \t]*command[ \t]*=[ \t]*("(?:[^"\\]|\\.)*"|'[^']*')/.exec(m[2]);
    if (!cm) continue;
    const lit = cm[2];
    let cmd = lit;
    try { cmd = lit.startsWith("'") ? lit.slice(1, -1) : JSON.parse(lit); } catch { /* 원문 그대로 */ }
    if (!cmd || cmd.includes(".lively/") || cmd.includes(".lively\\")) continue; // 라이블리 배선분 제외 = 내 것만
    const tok = cmd.replace(/["']/g, "").split(/\s+/).find((t) => /[\\/]/.test(t) && !t.startsWith("-")) || cmd.split(/\s+/)[0] || "hook";
    const base = (tok.split(/[\\/]/).pop() || tok).slice(0, 40);
    let id = `${event}:${base}`.slice(0, 60);
    while (seen.has(id)) id = id.length < 62 ? id + "~" : id.slice(0, -1) + "~";
    seen.add(id);
    out.push({ id, kind: "hook", managed: false });
  }
  return out;
}

function scanLocalHooks() {
  if (HARNESS === "codex") return scanLocalHooksCodex();
  // settings-merge(claude) 가 아닌 하네스(opencode·antigravity)는 claude settings 를 읽으면 **남의 하네스 훅**을
  //  이 하네스 것으로 잘못 보고한다 — 로컬 훅 스캐너가 없는 하네스는 정직하게 빈 목록(#1689, 종전엔 opencode 가
  //  이 폴스루로 claude settings 를 읽었다).
  if (harness(HARNESS).wiring !== "settings-merge") return [];
  let cfg;
  try { cfg = JSON.parse(readFileSync(join(CLAUDE_DIR, "settings.json"), "utf8")); } catch { return []; }
  const hooksCfg = cfg && typeof cfg === "object" ? cfg.hooks : null;
  if (!hooksCfg || typeof hooksCfg !== "object") return [];
  const out = [], seen = new Set();
  for (const [event, groups] of Object.entries(hooksCfg)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      const hs = g && Array.isArray(g.hooks) ? g.hooks : [];
      for (const h of hs) {
        const cmd = h && typeof h.command === "string" ? h.command : "";
        if (!cmd || cmd.includes(".lively/")) continue; // 라이블리 배선분 제외 = 내 것만
        // 읽기 쉬운 id: <event>:<명령 요약(스크립트 basename)>. 길이/중복 가드.
        const tok = cmd.replace(/["']/g, "").split(/\s+/).find((t) => /[\\/]/.test(t) && !t.startsWith("-")) || cmd.split(/\s+/)[0] || "hook";
        const base = (tok.split(/[\\/]/).pop() || tok).slice(0, 40);
        let id = `${event}:${base}`.slice(0, 60);
        while (seen.has(id)) id = id.length < 62 ? id + "~" : id.slice(0, -1) + "~";
        seen.add(id);
        out.push({ id, kind: "hook", managed: false });
      }
    }
  }
  return out;
}

// 하네스별 자산 디렉터리 — [kind, root, isDir, ext]. isDir=true 면 <root>/<id>/(스킬), 아니면 <root>/<id><ext>.
//  ⚠ placement() 와 **짝을 맞춰야** 한다 — 여기 빠진 종류는 관측(#891)·로컬토글에서 통째로 안 보이고,
//   claude 는 전부 .md 지만 codex 서브에이전트만 .toml 이라 확장자를 하드코딩하면 스캔이 조용히 0건이 된다.
function assetDirs() {
  return assetDirsFor(HARNESS, HOME);
}
// 한 자리를 두 종류가 같이 쓰는 하네스가 있다(코덱스 — 커맨드도 skills/ 다, harness-registry codex assets.command).
//  자리마다 한 번만 훑어야 한다: 두 번 훑으면 관측은 같은 폴더를 skill·command 두 줄로 보고하고, 로컬 끄기(.disabled)는
//  첫 바퀴가 끈 것을 둘째 바퀴가 «끌 대상 아님» 으로 보고 도로 켠다. kinds = 그 자리를 쓰는 종류들(표의 순서 — 먼저 나온 것이 본래 종류).
function assetDirsOnce() {
  const all = assetDirs();
  const seen = new Set();
  return all.filter(([, root]) => !seen.has(root) && seen.add(root))
    .map(([kind, root, isDir, ext]) => ({ kind, root, isDir, ext, kinds: all.filter(([, r]) => r === root).map(([k]) => k) }));
}

//  managed = 이번 받기가 확정한 매니페스트 맵(id → { kind, hash, file }). 라이블리가 심은 파일이면 받은 판(hash)도 싣는다 —
//   관리자가 «누구 컴퓨터에 어느 판이 깔렸나» 를 볼 수 있게(서버가 hash 를 판 번호로 푼다).
function scanLocalAssets(managed) {
  const out = [];
  for (const { kind: kind0, root, isDir, ext, kinds } of assetDirsOnce()) {
    let entries;
    try { entries = readdirSync(root, { withFileTypes: true }); } catch { continue; } // 디렉터리 없음 = 자산 0
    for (const e of entries) {
      // skill = <root>/<id>/SKILL.md(디렉터리) · 그 외 = <root>/<id><ext>(파일). .disabled 접미사는 무시(비활성분).
      let id = null;
      //  SKILL.md 가 없는 폴더는 스킬이 아니다(다른 도구가 둔 폴더).
      if (isDir) { if ((e.isDirectory() || e.isSymbolicLink()) && !e.name.endsWith(".disabled") && (kind0 !== "skill" || existsSync(join(root, e.name, "SKILL.md")))) id = e.name; }
      else if ((e.isFile() || e.isSymbolicLink()) && e.name.endsWith(ext)) id = e.name.slice(0, -ext.length);
      if (!id || !SLUG.test(id)) continue;
      const mine = Object.prototype.hasOwnProperty.call(managed, id) ? managed[id] : null;
      //  같이 쓰는 자리면 종류는 받은 목록이 정한다(라이블리가 심은 것) — 목록에 없으면 그 자리의 본래 종류다.
      const kind = mine && kinds.includes(mine.kind) ? mine.kind : kind0;
      out.push(mine && mine.kind === kind && typeof mine.hash === "string" && mine.hash ? { id, kind, managed: true, hash: mine.hash } : { id, kind, managed: !!mine });
    }
  }
  for (const h of scanLocalHooks()) out.push(h); // 자체 훅(표시전용)
  return out;
}

async function reportLocalInventory(managed) {
  try {
    const assets = scanLocalAssets(managed);
    let host; try { host = hostname(); } catch { /* 무명 */ }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    await fetch(`${GW}/api/ui/me/harness-report`, {
      method: "POST", signal: ctrl.signal,
      headers: { "Authorization": `Bearer ${TOKEN}`, ...SCOPE_HDRS, "Content-Type": "application/json" },
      body: JSON.stringify({ harness: HARNESS, host, machine_id: machineId(), default_mode: readLocal("mode") || "normal", assets }),
    }).catch(() => {});
    clearTimeout(t);
  } catch { /* 관측 실패는 비치명 — 배포/정리에 영향 없음 */ }
}

// 웹에서 이 머신에 대해 끄기로 지시한 로컬 파일을 끈다(#891 슬라이스 2) — 비파괴(원본 보존). 파일은 .disabled 로 이름을 바꾸고, 스킬 폴더는 ~/.lively/skills-off 로 옮긴다.
//  다시 켜기(지시 해제 or false)면 원래 자리로 되돌린다. 라이블리 managed 자산은 대상 아님(그건 me_asset_pref).
async function applyLocalPref() {
  try {
    const mid = machineId();
    if (!mid) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(`${GW}/api/ui/me/harness-local-pref/plan?machine_id=${encodeURIComponent(mid)}`, {
      signal: ctrl.signal, headers: { "Authorization": `Bearer ${TOKEN}`, ...SCOPE_HDRS },
    }).catch(() => null);
    clearTimeout(t);
    if (!res || !res.ok) return; // 계획 못 받으면 아무것도 안 함(fail-safe — 사용자 파일 안 건드림)
    const plan = await res.json().catch(() => null);
    if (!plan || !Array.isArray(plan.disabled)) return;
    const wantDisabled = new Set(plan.disabled.map((x) => `${x.kind}:${x.id}`)); // 꺼야 할 것
    // 현재 로컬을 훑어 지시대로 맞춘다 — 켜진 파일 중 꺼야 할 건 .disabled 로, 꺼진 것 중 켜야 할 건 복원.
    // 로컬 파일은 보고할 때의 종류로 찾는다. 코덱스 skills/의 개인 스킬에 옛 command 설정을 적용하지 않는다.
    for (const { kind, root, isDir, ext } of assetDirsOnce()) {
      let entries; try { entries = readdirSync(root, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        const base = e.name.endsWith(".disabled") ? e.name.slice(0, -".disabled".length) : e.name;
        const id = isDir ? base : (base.endsWith(ext) ? base.slice(0, -ext.length) : null);
        if (!id || !SLUG.test(id)) continue;
        const isOff = e.name.endsWith(".disabled");
        const shouldOff = wantDisabled.has(`${kind}:${id}`);
        //  스킬 폴더는 이름만 바꿔서는 꺼지지 않는다(SKILL.md 가 있는 폴더를 모두 읽는다). 스킬 폴더 밖으로 옮긴다(#7117).
        if (isDir && shouldOff) { try { const held = join(holdDir(LIVELY, root, "local"), id); if (!existsSync(held)) renameSync(join(root, e.name), held); } catch { /* skip */ } }
        else if (shouldOff && !isOff) { try { renameSync(join(root, e.name), join(root, e.name + ".disabled")); } catch { /* skip */ } }
        else if (!shouldOff && isOff) { try { renameSync(join(root, e.name), join(root, base)); } catch { /* skip */ } }
      }
      if (!isDir) continue;
      const hold = holdDir(LIVELY, root, "local");
      for (const id of readdirSync(hold)) {
        if (!SLUG.test(id) || wantDisabled.has(`${kind}:${id}`) || existsSync(join(root, id))) continue;
        try { renameSync(join(hold, id), join(root, id)); } catch { /* skip */ }
      }
    }
  } catch { /* 비치명 */ }
}

// 훅 입력(JSON)을 짧게 읽는다 — 코덱스의 «이 세션만 끔» 판정에 세션 id 가 필요하다(session-preload readHookInput 과 같은 꼴·같은 상한).
//  하네스는 입력을 쓰고 곧 닫으므로 보통 바로 끝난다. 못 읽으면 빈 입력이다(폴더 판정만 — 종전 동작).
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

async function main() {
  // 대화 전용 배정은 실행기가 직전에 준비했다. 다른 대화가 공유하는 사용자 설정은 건드리지 않는다.
  if (process.env.LIVELY_SESSION_ASSET_FILE === "1") return;
  const credential = sessionTokenFile(HOME);
  try {
    // 꼭 실행할 훅만 확인하는 대화는 사용자 설정을 그대로 쓰므로 팀 스킬도 여기서 받는다.
    const env = process.env.LIVELY_ASSET_SCOPE;
    const scope = env ? JSON.parse(env) : credential && existsSync(credential) ? JSON.parse(readFileSync(credential, "utf8"))?.assetScope : null;
    if (scope && scope.sharedHome !== true) return;
  } catch { return; }
  // 전역 도구 설정에 한 조직의 자산을 다른 조직용으로 덮어쓰지 않는다.
  if (workspaceRoute()) return;
  if (hookDisabled()) return;
  if (!TOKEN) return;
  // 기록 범위(#5016) — 작업 폴더 밖 세션은 인코그니토와 같다(자산 받기·인벤토리 보고 없음). 이미 깔린 스킬 파일은 그대로다 —
  //  하네스가 시작할 때 사용자 폴더에서 읽는 것이라 훅으로는 숨길 수 없다. 판정은 record-scope.mjs 하나.
  //  ⚠ 설치·업데이트가 «다음 세션 몫» 을 미리 받으려고 부를 때(--preload, lively.mjs preloadHarnessAssets)는 세션이 아니다 — 판정하지
  //   않는다. 그 cwd 는 설치 명령을 친 자리일 뿐이라, 판정하면 작업 폴더 밖에서 설치한 컴퓨터는 미리 받기가 조용히 0이 된다.
  //  «이 세션만 끔» 도 여기서 듣는다. 클로드는 훅에 싣는 지금 세션 id(env)로 본다 — 입력을 안 읽는다(종전 그대로).
  //   코덱스는 그 env 가 없어(훅 프로세스엔 CODEX_THREAD_ID 가 보장되지 않는다) 훅 입력을 읽는다 — session_id 는 셸의 `lively off`
  //   (CODEX_SESSION_ID — 뿌리 세션 id)가 세운 표식과 같은 값이고, cwd 까지 넘겨 다른 코덱스 훅(run-custom·work-flag)과 같은 재료로 판정한다.
  //   그 밖의 하네스는 폴더 판정만(세션 id 로 끄는 하네스는 클로드·코덱스다 — record-scope.mjs «이 세션만 끄기»).
  if (!process.argv.includes("--preload")) {
    const sidEnv = HARNESS === "claude" || !HARNESS ? String(process.env.CLAUDE_CODE_SESSION_ID || "").trim() : "";
    const input = HARNESS === "codex" ? await readHookInput() : (sidEnv ? { session_id: sidEnv } : null);
    if (!inScopeNow({ env: process.env, input, cwd: process.cwd(), harness: HARNESS, lively: LIVELY }).inScope) return;
  }
  const deadline = Date.now() + HARD_MS;
  const left = () => Math.min(FETCH_MS, deadline - Date.now() - 100);
  //  직접 받은 스킬(#7117) — 팀 스킬과 함께 묻고, 팀 스킬을 놓은 다음 맞춘다. 팀 목록을 못 받아도 이쪽은 따로 맞춘다.
  const home = skillHome({ HOME, LIVELY, sessionToken: TOKEN, sessionGateway: GW });
  let host; try { host = hostname(); } catch { /* 무명 */ }
  const own = home && mySkills({ HOME, home, hostEffects, machineId: machineId(), host });
  const [sessionAssets, mine, ownPlan] = await Promise.all([fetchAssets(SCOPE_HDRS, left()), fetchMemberWorkspaces(left()), own ? own.plan(left()) : null]);
  const syncOwn = async () => {
    if (!ownPlan) return;
    //  자리마다 그 AI 도구의 받은 목록을 본다. ~/.agents 에는 팀 스킬을 놓지 않는다.
    const sent = loadManifest();
    const team = (place, id) => { const e = sent[place]?.[id]; return !!e?.file && existsSync(e.file) && isOurCopy(e.file); };
    if ((await own.sync(ownPlan, { team, deadline: deadline + MY_SKILLS_MS })).changed) reload = true;
  };
  if (sessionAssets === null) { await syncOwn(); return; } // fetch 실패/타임아웃 → fail-OPEN(현상 유지, prune 안 함)
  // 세션 자산을 받은 그 헤더로 게이트웨이가 판정한 값이 정본이다 — env 는 그 응답을 못 받았을 때의 추정일 뿐이다.
  const SESSION_WS = mine.current || wsSlug(process.env.LVLY_TENANT_SLUG) || PRIMARY_WS;
  // current 를 못 받았고 slug env 도 없으면 세션 목록이 어느 워크스페이스 것인지 모른다 — 세션 id 가 있으면 세션 맵이, 없어도
  //  매니지드면 주소(테넌트)가 워크스페이스를 정하므로 primary 라는 보장이 없다(매니지드의 이 조회는 CP 를 거친다 — CP 가 느리거나
  //  죽으면 실패한다). 그래서 세션 목록은 자리를 갖고 갱신하되 이미 적힌 주인은 바꾸지 않는다(아래 guessedSession) — 추정 라벨로
  //  자리를 가리면 세션 몫 갱신이 멈춘다(매니지드에서 CP 가 실패하는 동안 실측).
  const sessionWsUnknown = !mine.current && !wsSlug(process.env.LVLY_TENANT_SLUG);
  // 회수까지 미루는 것은 세션 맵으로만 소속이 정해지는 세션(세션 id 만 있음)이다 — 그 추정으로 회수하면 엉뚱한 워크스페이스 몫을 지운다.
  //  세션 id 도 없으면 registry·single 은 primary 가 확실하고, 매니지드는 적힌 주인(테넌트)의 목록을 못 받은 것으로 보여 보류(held)된다.
  const labelGuessed = sessionWsUnknown && !!SCOPE_HDRS["x-lively-session"];
  const memberWs = mine.slugs;
  const otherWs = memberWs ? [...new Set(memberWs)].filter((ws) => ws !== SESSION_WS) : [];
  const otherAssets = await Promise.all(otherWs.map((ws) => fetchAssets({ "x-lively-workspace": ws }, left())));
  // 짝훅(paired_hook_id)은 그 자산의 위험 통제인데 훅은 세션 워크스페이스 것만 돈다 — 다른 워크스페이스 세션에선 통제 없이
  //  쓰이게 되므로 그 워크스페이스 세션에서만 깐다(다른 워크스페이스 세션에서는 받지 않은 것으로 보고 회수한다).
  const unguarded = (a) => !(a && a.paired_hook_id);
  const plans = [{ ws: SESSION_WS, assets: sessionAssets }, ...otherWs.map((ws, i) => ({ ws, assets: otherAssets[i] && otherAssets[i].filter(unguarded) }))];
  const fetched = new Set(plans.filter((p) => p.assets !== null).map((p) => p.ws));
  const members = memberWs ? new Set([SESSION_WS, ...memberWs]) : null;

  const manifest = loadManifest();
  const prev = (manifest[HARNESS] && typeof manifest[HARNESS] === "object") ? manifest[HARNESS] : {};
  // 종전 항목엔 ws 가 없다 — 세션 워크스페이스 하나만 받던 때라 그 세션의 것으로 본다(같은 받기에서 다른 워크스페이스가 원하면 그쪽이 갖는다).
  const ownerOf = (e) => (e && typeof e.ws === "string" && e.ws) ? e.ws : SESSION_WS;
  // 짝훅 자산은 주인 워크스페이스 세션이 아니면 통제 훅이 안 돈다 — 세션 목록을 받은 받기에서는 다른 워크스페이스 몫을 남겨 두지 않는다.
  const unguardedHere = (e) => e?.paired && ownerOf(e) !== SESSION_WS;
  // 주인 워크스페이스의 목록을 이번에 못 받은 항목은 그대로 둔다(fail-OPEN) — 그 자리는 다른 워크스페이스가 가져가지 않는다.
  const held = (e) => !unguardedHere(e) && !fetched.has(ownerOf(e)) && (!members || members.has(ownerOf(e)));
  // 회수 보류 — held 에 더해, 라벨이 추정이면 이번엔 회수하지 않는다(쓰기·갱신은 그대로 한다). 짝훅 자산은 라벨로 주인을 가릴 수
  //  없으므로 세션 목록에 있을 때만 산다(그 경우는 아래 desiredBy 갈래가 유지한다).
  const keep = (e) => held(e) || (labelGuessed && !e?.paired);
  // 종전 항목(ws 없음)의 주인은 사실 모른다 — 마지막 세션의 워크스페이스 몫이다. 이번에 목록을 못 받은 워크스페이스가 하나라도
  //  있으면 그쪽 몫일 수 있으므로, 이번 받기의 어느 목록도 가져가지 않은 종전 항목은 회수하지 않는다(모든 목록을 받은 받기에서 정리된다).
  const allFetched = memberWs !== null && plans.every((p) => p.assets !== null);
  const legacyHeld = (e) => !allFetched && !(e && typeof e.ws === "string" && e.ws);
  const next = {};
  let changed = false;
  const desiredBy = new Map(); // id → { ws, paired } 이번에 그 자리를 가진 워크스페이스
  const shadowed = [];         // 같은 이름 자산이 이미 자리를 가져 생략한 다른 워크스페이스 몫 — 워크스페이스마다 기본 스킬이 시드돼 겹치므로 한 줄로 모아 알린다
  const sameFile = (a, b) => {
    if (relative(a, b) === "") return true;
    try { const x = statSync(a), y = statSync(b); return x.dev === y.dev && x.ino === y.ino; } catch { return false; }
  };
  // 받은 목록 항목의 file 이 **지금 하네스 홈에서** 그 종류·id 가 놓이는 자리인가. 받은 목록은 HOME 에 하나라, 한 OS 계정을
  //  여러 Claude 프로필(CLAUDE_CONFIG_DIR)이 같이 쓰면 — 비격리 중앙 박스의 구성원별 프로필(#346)이 기본값이다 — 항목이 다른
  //  프로필의 자리를 가리킬 수 있다. 그 파일은 그 프로필의 사본이다(지우면 그 구성원 세션의 스킬이 사라진다).
  const placedHere = (e, id) => { const p = e?.kind ? placement(e.kind, id) : null; return !!p && sameFile(p.file, e.file); };
  // 받은 목록 항목이 표가 옮기기 전의 자리(legacy — 코덱스 커맨드 prompts/<id>.md)인가. 그 자리도 이 하네스 홈의 것이라
  //  새 자리에 쓴 뒤 거둔다 — 안 거두면 회수할 길이 없는 사본이 남는다(받은 목록은 새 자리만 적는다).
  const legacyHere = (e, id) => {
    const spec = e?.kind ? harness(HARNESS).assets[e.kind] : null;
    if (!spec?.legacy?.length) return false;
    const home = harness(HARNESS).home(HOME);
    return spec.legacy.some((l) => sameFile(join(l.root(home), `${id}${l.ext || ""}`), e.file));
  };

  //  같은 이름이면 그 사람의 스킬이 먼저다. 팀 것은 받지 않은 것으로 보고 거둔다.
  const ownIds = own ? own.ids(ownPlan) : new Set();
  for (const p of plans) if (p.assets) p.assets = p.assets.filter((a) => !(a?.kind === "skill" && ownIds.has(String(a.id || "").trim().toLowerCase())));
  //  함께 설치할 파일은 판이 바뀐 스킬만 받는다.
  await Promise.all(plans.flatMap((p) => (p.assets ?? []).filter((a) => a?.kind === "skill" && a.file_count && SLUG.test(String(a.id)) && !(prev[a.id]?.hash === a.content_hash && prev[a.id].files?.length && existsSync(prev[a.id].file)))
    .map(async (a) => { const got = await fetchAssetFiles(a.id, p.ws === SESSION_WS ? SCOPE_HDRS : { "x-lively-workspace": p.ws }, left()); if (got && got.content_hash === a.content_hash) a.files = got.files; else a.pending = true; })));

  for (const { ws: planWs, assets } of plans) {
    if (assets === null) continue;
    // 세션 목록이 실제로 어느 워크스페이스 것인지 모르면 — 세션 몫은 자리를 갖고 갱신하되, 이미 적힌 주인은 바꾸지 않는다.
    const guessedSession = sessionWsUnknown && planWs === SESSION_WS;
    for (const a of assets) {
      const id = String(a?.id || "").trim().toLowerCase();
      if (!SLUG.test(id)) continue;
      const ws = guessedSession && prev[id]?.ws ? prev[id].ws : planWs;
      if (desiredBy.has(id) || (!guessedSession && prev[id] && held(prev[id]))) {
        if (desiredBy.get(id)?.ws !== ws) shadowed.push(`${id}@${ws}`);
        continue;
      }
      desiredBy.set(id, { ws, paired: !!a.paired_hook_id }); // 게이트웨이가 이 멤버에게 원하는 자산(써졌든 아니든)
      const res = a.pending ? { ok: false } : writeAsset(a, prev[id]);   // 파일을 못 받은 판은 SKILL.md 만 먼저 놓지 않는다
      if (res.ok) {
        const had = prev[id]?.file === res.entry.file ? prev[id].files : undefined;
        const files = a.files || !a.file_count ? writeAssetFiles(dirname(res.entry.file), a.kind === "skill" ? a.files ?? [] : [], had) : had;
        if (files?.length) res.entry.files = files;
        // 다음 대화의 실행기는 사용자가 고른 훅 중 이 짝훅이 실제로 있는지 확인한다.
        next[id] = { ...res.entry, ws, ...(a.paired_hook_id ? { paired: true, pairedHookId: a.paired_hook_id } : {}) };
        if (res.changed) changed = true;
        // 같은 id 라도 워크스페이스마다 종류가 다를 수 있다(skill ↔ command) — 자리가 바뀌면 옛 자리의 사본을 거둔다.
        //  단 옛 자리가 이 하네스 홈의 것일 때만이다(placedHere · legacyHere) — 다른 프로필의 사본은 종류 전환이 아니다.
        //  (코덱스는 스킬·커맨드가 같은 자리라 종류가 바뀌어도 같은 파일이다 — sameFile 이 걸러 방금 쓴 파일을 지우지 않는다.)
        if (prev[id]?.file && !sameFile(prev[id].file, res.entry.file) && (placedHere(prev[id], id) || legacyHere(prev[id], id))) { removeAsset(prev[id]); changed = true; }
      }
      else if (res.collision) process.stderr.write(`[lively] 자산 '${id}' — 동명의 로컬 파일이 이미 있어 배포 생략(멤버 자산 보존)\n`);
      // res.ok=false(미지원 codex·심링크·충돌·일시 write 실패): next 에 안 넣지만 desiredBy 에 있어 prune 안 됨(멤버 파일 보존·다음 세션 재시도).
    }
  }
  if (shadowed.length) process.stderr.write(`[lively] 같은 이름 자산 ${shadowed.length}개는 먼저 받은 워크스페이스 판을 썼다(생략: ${shadowed.join(", ")})\n`);
  for (const id of Object.keys(prev)) {
    if (next[id]) continue;
    const e = prev[id];
    // desired 지만 이번에 (재)작성 안 됨(일시 실패 등) → 소유권 유지 위해 이전 매니페스트 엔트리 보존(파일 prune 방지).
    if (desiredBy.has(id)) {
      // 쓰지 못한 판은 이전 것과 짝훅이 같다고 확인할 수 없다. 이름은 다음 성공 때만 기록한다.
      const { paired: oldPair, pairedHookId: _oldId, materializedHash: _oldHash, ...rest } = e;
      const d = desiredBy.get(id);
      next[id] = { ...rest, ws: d.ws, ...(oldPair || d.paired ? { paired: true } : {}) };
      continue;
    }
    if (keep(e) || legacyHeld(e)) { next[id] = e; continue; }
    // prune — 주인 워크스페이스가 더는 원치 않거나(회수/비활성/타깃 제외) 내가 그 워크스페이스에서 빠졌다. fetch 성공했을 때만 도달(fail-OPEN).
    removeAsset(e); changed = true;
  }
  saveManifestFor(HARNESS, next);
  if (changed) reload = true;

  // 웹 토글 지시 반영(#891 슬라이스 2) — 이 머신에서 끄기로 한 로컬 파일을 .disabled rename(비파괴).
  //  ⚠ 관측 push 보다 **먼저** — 그래야 rename 결과가 반영된 상태로 인벤토리가 올라간다(웹이 최신 상태를 봄).
  await applyLocalPref();
  await syncOwn();
  // 배포·정리가 끝난 뒤 로컬 인벤토리를 관측·보고(#891) — managed = 방금 확정한 매니페스트 소유분.
  //  이 자산 종류들(claude 하네스 파일 자산)만 push; org_hook(파일 아님)은 서버가 이미 안다.
  await reportLocalInventory(next);
}

// fetch 이후의 종료는 process.exit 직호출 금지(#249) — Windows(Node 24)에서 undici 핸들 정리와
//  process.exit 가 겹치면 libuv 어서션(src/win/async.c:76) abort. session-preload.mjs safeExit 와 동형:
//  dispatcher 닫고 자연 종료, 안 비면 250ms unref 타이머가 강제 종료(세션 시작을 막는 회귀 없음).
try { await Promise.race([main(), new Promise((r) => setTimeout(r, HARD_MS + MY_SKILLS_MS + 1000))]); } catch { /* fail-open */ }
if (reload) emitReload();
process.exitCode = 0;
try { globalThis[Symbol.for("undici.globalDispatcher.1")]?.close?.()?.catch?.(() => {}); } catch { /* noop */ }
const finalT = setTimeout(() => process.exit(0), 250);
if (typeof finalT.unref === "function") finalT.unref();
