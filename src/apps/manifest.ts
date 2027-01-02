// 라이블리 앱 매니페스트 — 계약(#1780). "앱 = 매니페스트로 묶인 구성요소 번들"의 정본 스키마.
//  발주(윤상민 2026-08-19): OS/앱 계층 분리 — 앱은 하네스 설정(스킬·훅·서브에이전트) + MCP/도구 + UI +
//  스케줄 잡 + 데이터를 선언하는 응용프로그램. 형식은 발명하지 않고 **Claude Code 플러그인 상위호환**으로 둔다
//  (plugin.json 은 그 파일이 담당, 이 파일은 라이블리 확장: permissions·ui·jobs·data·sections).
//
// 설계 근거: 지식 lively-os-app-layer-analysis-2026-08 · 설계문서 project/1780/design-v1.md (R1·R2 적대검증 반영).
// 핵심 불변식:
//  - permissions 는 **상한 선언**이다(설치 시 사람이 보고 동의, 실행 시 이 범위로 축소). admin·runtime scope 선언은 거부.
//    permissions.optional_scopes(선택 권한)도 상한에 들지만 동의 창은 주지 않는다 — 필요한 사람만 따로 받는다(grant.ts resolveGrant).
//  - id 는 워크스페이스 유일·32자 상한(자산 id 합성 `app-<hash10>-<slug>` 이 64자 STRICT_SLUG 를 넘지 않게 — design R1-F4).
//  - 검증은 **순수**(DB·FS 무접근). 설치 파이프라인(별도)이 이 파서를 먼저 태운 뒤 전개한다.
import { z } from "zod";
import { validAppVersion } from "./package-version.js";
import { createHash } from "node:crypto";
import { HttpError } from "../http-error.js";
import { SCOPES_ALLOWED } from "../auth/scopes.js";
import { STRICT_SLUG, assertAssetId } from "../org/asset-id.js";
import { parseColumnType, defaultLiteralText, DEFAULT_EXPRS } from "./store-ddl.js";
import { SOURCE_KINDS } from "../v6/source-kinds.js";   // #5100 맥락 범위의 자료 종류(잎 모듈 — DB 무접근)
import { jobRouteError } from "./app-jobs-plan.js";        // 앱 v2 #121 server 정기 작업의 route 검사(순수 — 타입 import 만 있는 잎 모듈)
import { isValidCron } from "../scheduler/cron-expr.js";   // 앱 v2 #121 server 정기 작업의 schedule 검사(순수)
import { dependenciesSchema, providesSchema } from "./app-contributions.js";

// ── 상수 ──────────────────────────────────────────────────────────────────────

// 앱 id: STRICT_SLUG 와 같은 charset 이되 **32자 상한**(자산 id 합성 여유).
//  appAssetId = `app-<sha256(id).slice(0,10)>-<자산슬러그>` → 4+3+10+1+최대? ; 앱 id 자체는 해시로 접히므로
//  실제 상한 압박은 자산 슬러그 쪽이지만, 매니페스트 id 를 짧게 강제해 두면 사람이 읽는 식별자가 안정적이다.
export const APP_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;

// 앱이 **선언조차 할 수 없는** scope — 관리면·런타임 노브는 앱의 몫이 아니다(design D3 불변식).
export const APP_FORBIDDEN_SCOPES: ReadonlySet<string> = new Set(["admin", "runtime"]);

// UI 표시 모드(MCP Apps 차용 — design D5-2). 발명하지 않는다.
export const APP_DISPLAY_MODES = ["inline", "fullscreen", "pip"] as const;

// 위젯이 붙을 수 있는 셸 표면(design D5-1).
export const APP_WIDGET_SURFACES = ["home", "aside", "launchpad"] as const;

// 잡 실행 종류(design D4 — v1 은 headless 만 실효, inject/managed 는 스펙 예약).
//  server(앱 v2 #121) — 에이전트 없이 앱 서버 라우트를 백그라운드 작업으로 부른다(run.route · run.body · web.server 필요). 누구로 도는지는
//   설치 뒤 관리자가 정한다(org_app_job_set — 기본은 앱 책임자). scheduler/actions/app-server-job.ts.
export const APP_JOB_KINDS = ["headless", "inject", "server"] as const;
/** server 정기 작업 본문(run.body) 상한 — JSON 글 바이트. 작업 본문 상한(정책)보다 훨씬 작게: 정해진 설정만 싣는다. */
export const APP_SERVER_JOB_BODY_MAX = 8 * 1024;

// 앱 **실행 인스턴스**가 프로젝트 맥락을 갖는 방식(#1780 v2.1).
//  package 설치와 instance 실행은 다른 축이다: 같은 package 에서 프로젝트가 다른 인스턴스가 여러 개 열릴 수 있다.
export const APP_PROJECT_AFFINITIES = ["global", "optional", "required"] as const;
export const APP_INSTANCE_MULTIPLICITIES = ["single", "multiple"] as const;

// OS가 직접 그리는 builtin 전용 renderer. 매니페스트에는 기록되지만, 소비자는 source.kind='builtin' 일 때만 신뢰한다.
//  외부 앱이 같은 문자열을 선언해도 generic opaque iframe 경로를 벗어나지 못한다.
//  inbox — 「확인할 것」은 #6578 에 앱에서 뺐지만(패키지 없음 · 시더가 회수) 이름은 남긴다. 저장된 매니페스트를 다시 읽는 자리
//   (capabilities/app-instances.ts 인스턴스 목록 · worker-service 등)가 이 enum 으로 검증하는데, 아직 회수되지 않은 행(다음 시딩 전 ·
//   배포가 겹치는 동안 옛 판이 다시 심은 행)을 읽다가 400 으로 던지면 그 목록이 통째로 실패한다. 빌트인만 신뢰하는 이름이라 남겨도 열리는 길은 없다.
export const APP_SYSTEM_RENDERERS = ["session", "browser", "classic", "inbox", "sources", "taxonomy", "learn", "builder", "connect", "archive", "trash", "agents", "passwords", "agile", "automation", "previews"] as const;   // builder = 앱빌더(#4632) · connect · archive · trash = 외부 앱 연결 · 지난 세션 · 휴지통(#5568) · passwords = 암호 관리(#5918) · agile = 애자일(#5975)
/** #1891 — 알림 권한이 함의하는 능력 이름. 이 이름이 바뀌면 파생도 같이 바뀌어야 한다. */
export const NOTIFY_TOOL = "app_notify";
/** #4594 — 「세션에 글 보내기」 권한(permissions.chat_send)이 함의하는 능력 이름. 앱 화면의 lively.chat.send 가 이 도구를 grant 에서 찾는다. */
export const CHAT_SEND_TOOL = "app_chat_send";
/** #4482 앱 주소 iframe 에 선언으로만 위임하는 장치 권한(권한 정책 이름 그대로). */
export const APP_DEVICES = ["microphone", "camera", "clipboard-read", "geolocation"] as const;
export type AppDevice = (typeof APP_DEVICES)[number];
/** #4592 — 「붙은 세션의 프로젝트 자료에서 파일 읽기」 권한(permissions.project_files)이 함의하는 능력 이름. 앱 화면의 lively.files 가 이 도구를 grant 에서 찾는다. */
export const PROJECT_FILES_TOOL = "app_project_files";
/** #4629 — 「전체 자료에서 파일 읽기」 권한(permissions.workspace_files)이 함의하는 능력 이름. lively.files 의 scope 'all' 이 이 도구를 grant 에서 찾는다. */
export const WORKSPACE_FILES_TOOL = "app_workspace_files";
/** #4673 — 「이 앱의 앱 폴더에 파일을 올리고 받기」 권한(permissions.app_folder)이 함의하는 능력 이름. 앱 주체가 file_url 로 제 앱 폴더(apps/<앱>/…)의 서명 주소를 받는다. */
export const FILE_URL_TOOL = "file_url";
/** #4488 — 「AI 실행」 권한(permissions.ai_runs)이 함의하는 능력 이름들(capabilities/ai-runs.ts AI_RUN_TOOLS 와 같은 글자). 앱 주소 /_lively/ai/* · lively.ai.* 가 이 도구를 grant 에서 찾는다. */
export const AI_RUN_TOOLS = ["app_ai_run", "app_ai_run_get", "app_ai_runs", "app_ai_run_cancel", "app_ai_targets"] as const;
export const AI_RUN_TOOL = AI_RUN_TOOLS[0];
/**
 * #4486 — 서버를 선언한 앱(web.server)이 함의하는 «백그라운드 작업» 도구들(capabilities/app-jobs.ts 와 같은 글자). 앱 서버 SDK livelyJobs() · 앱 주소 /_lively/jobs ·
 *  lively.jobs.* 가 이 도구를 grant 에서 찾는다. 작업은 그 앱의 서버 코드를 그 사람 이름으로 뒤에서(15분까지) 돌리는 것이라 동의 창에 «백그라운드 작업» 줄로 보인다.
 */
export const APP_JOB_TOOLS = ["app_job_start", "app_job_get", "app_jobs", "app_job_cancel"] as const;
/**
 * #6667 — 다른 앱의 공개 기능 부르기(permissions.app_calls)가 함의하는 도구. 부를 기능마다 동의에 이름이 하나씩 담긴다(appCallGrant) — 동의한 뒤에 앱이 기능을 더하면
 *  그 기능만 다시 동의를 받는다. 이름은 라이블리 도구가 아니라 동의의 칸이다(부르기는 capabilities/app-call).
 */
export const APP_CALL_TOOLS = ["app_call", "app_call_get"] as const;
export const signalGrant = (kind: "event" | "request", name: string) => "app_signal__" + kind + "__" + name;
export const APP_CALL_GRANT_PREFIX = "app_call__";
/** "messenger.send" → 동의에 담기는 이름. 앱 id 에는 _ 가 없어 - 를 _ 로 바꿔도 두 이름이 겹치지 않는다. */
export const appCallGrant = (name: string): string => APP_CALL_GRANT_PREFIX + name.replace(/-/g, "_").replace(".", "__");

// ── zod 스키마 ────────────────────────────────────────────────────────────────

const idSchema = z.string().regex(APP_ID_RE, "id 는 소문자 영숫자/- 2~32자(소문자·숫자로 시작)여야 합니다");

// 앱과 코어의 설치 판정에 같은 버전 문법을 쓴다.
const semverSchema = z.string().refine(
  validAppVersion,
  "version 은 semver(예: 1.2.0)여야 합니다",
);

// 자산 슬러그(스킬/에이전트/커맨드/위젯/페이지 key) — STRICT_SLUG 그대로.
const slugSchema = z.string().regex(STRICT_SLUG, "key/name 은 소문자 영숫자/_/- 1~64자여야 합니다");

// 호스트: 외부 백엔드·프록시 도구가 나갈 수 있는 호스트(url_allowlist 에 등록될 값). 스킴 없음.
//  대소문자 관대 입력 + **소문자 정규화**(url_allowlist·SSRF 는 소문자 비교라 저장은 소문자로 굳힌다).
const hostSchema = z.string().regex(/^[A-Za-z0-9.-]+(?::\d+)?$/, "host 는 호스트[:포트] 형식(스킴 없이)이어야 합니다")
  .transform((s) => s.toLowerCase());

// 도구 이름 또는 글롭(예: "knowledge_search", "ext__slack__*").
const toolGlobSchema = z.string().min(1).max(128).regex(/^[a-z0-9_*]+$/i, "tool 이름/글롭 형식이 아닙니다");

const permissionsSchema = z.object({
  scopes: z.array(z.string()).default([]),
  // 앱 v2 #124 선택 권한 — 동의 창이 주지 않고, 그 권한이 필요한 사람만 따로 받는 scope(me_app_grant optional_scopes).
  //  예: 정기 작업을 도는 한 사람(run_as)만 줄 code. 받지 않아도 «다시 동의» 빈칸이 아니어서(#1644) 그 scope 를 가진 구성원 모두가
  //  앱이 그 권한을 더할 때마다 다시 동의하지 않아도 된다. 받지 않은 사람 이름으로는 앱이 그 scope 를 못 쓴다(앱의 권한 = 구성원 ∩ 동의).
  optional_scopes: z.array(z.string()).default([]),
  tools: z.array(toolGlobSchema).default([]),        // lively 능력(빌트인) allowlist. 빈 배열 = lively 툴 0
  ext_tools: z.array(toolGlobSchema).default([]),    // 프록시(ext__*)·HTTP 도구 allowlist(글롭)
  hosts: z.array(hostSchema).default([]),            // 자체 백엔드 — 설치 시 url_allowlist 병합
  db_sources: z.array(z.string().min(1).max(128)).default([]), // 읽을 소스 뷰(src.*)
  // #1891 — 이 앱이 사용자에게 알림을 보낼 수 있나. 기본 false(fail-closed): 선언하지 않은 앱은 못 쏜다.
  //  선언만으로도 부족하고 그 멤버의 활성 grant 가 함께 있어야 한다(src/apps/notify-policy.ts).
  notifications: z.boolean().default(false),
  // #4594 — 이 앱 화면이 **붙은 세션에 글을 바로 보낼** 수 있나(lively.chat.send). 기본 false(fail-closed). 그 사람의 AI 세션에 말이
  //  들어가는 능력이라 동의 항목이다 — 선언만으로 부족하고 그 멤버의 활성 grant 에 app_chat_send 가 있어야 한다(apps/app-chat-send.ts).
  chat_send: z.boolean().default(false),
  // #4592 — 이 앱 화면이 **붙은 세션의 프로젝트 자료(공유 폴더)** 에서 읽을 수 있는 파일 확장자(점 없이 · 소문자). 빈 배열 = 못 읽는다(fail-closed).
  //  목록(최신순)과 내용 읽기뿐이고 쓰기는 없다(lively.files.list / .read). 그 사람이 볼 수 있는 프로젝트의 파일이 앱으로 들어오는 능력이라
  //  동의 항목이다 — 선언만으로 부족하고 그 멤버의 활성 grant 에 app_project_files 가 있어야 한다(apps/app-project-files.ts).
  project_files: z.array(z.string().regex(/^[a-z0-9]{1,8}$/, "확장자는 점 없이 소문자·숫자 1~8자")).max(8).default([]),
  // #4629 — 이 앱 화면이 **그 사람이 볼 수 있는 모든 프로젝트의 자료**에서 읽을 수 있는 파일 확장자(lively.files 의 scope 'all').
  //  project_files 보다 넓은 능력이라 **따로** 선언하고 따로 동의받는다(app_workspace_files) — 붙은 세션의 프로젝트 밖 파일이 앱으로 들어온다.
  //  읽기뿐이고, 여전히 세션에 붙은 앱 화면에서만 · 프로젝트 공개 범위 안에서만 닿는다(apps/app-project-files.ts).
  workspace_files: z.array(z.string().regex(/^[a-z0-9]{1,8}$/, "확장자는 점 없이 소문자·숫자 1~8자")).max(8).default([]),
  // #4673 — 이 앱(화면 · 서버)이 **제 앱 폴더**(워크스페이스 apps/<앱>/)에 파일을 올리고 받을 수 있나. 기본 false(fail-closed).
  //  그 사람 이름으로 워크스페이스 저장소에 쓰는 능력이라 동의 항목이다 — 선언만으로 부족하고 그 멤버의 활성 grant 에 file_url 이 있어야 한다
  //  (files/file-access.ts). 남의 앱 폴더 · 공유 폴더는 이 선언으로 열리지 않는다(프로젝트 파일 읽기는 project_files 그대로).
  app_folder: z.boolean().default(false),
  // #4488 — 이 앱이 **AI 를 실행**할 수 있나(/_lively/ai/runs · lively.ai.run). 기본 false(fail-closed). 워크스페이스 API 키의 돈을 쓰거나 그 사람 구독으로 작업을
  //  돌리는 능력이라 동의 항목이다 — 선언만으로 부족하고 그 멤버의 활성 grant 에 app_ai_run 이 있어야 한다(ai-runs/service · 동의 창 web/v2/app-session.ts).
  ai_runs: z.boolean().default(false),
  // #6667 — 이 앱이 부를 다른 앱의 공개 기능("앱 id.기능" — 예 "messenger.send" · 목록은 app_functions). 다른 앱에서 그 사람 이름으로 하는 일이라 기능마다 동의를 받는다.
  app_calls: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}\.[a-z][a-z0-9_]{0,63}$/, "app_calls 는 \"앱 id.기능\" 꼴이어야 합니다(예 \"messenger.send\")")).max(20).default([])
    .describe("이 앱이 부를 다른 앱의 공개 기능 — \"앱 id.기능\"(예 \"messenger.send\"). 무엇이 있는지는 app_functions. 부르기는 app_call(앱 서버는 POST /api/ui/app-calls)"),
}).strict();

// #4488 — AI 를 쓰는 작업 선언(ai.jobs). 이름으로 선언해 두면 워크스페이스 관리 도구(app_ai_account_set)에서 작업별 실행 계정을 따로 걸 수 있다(설계 §12 ④ 조건 ④).
const aiJobSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "ai.jobs[].name 은 소문자·숫자·_·- 1~64자"),
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
}).strict();
//  #5082 — 작업별 지시 파일(ai.instructions — 작업 이름 → 앱 묶음 안 파일 경로). 그 작업 이름으로 도는 AI 실행에 게이트웨이가 «부른 사람의 판» 의 그 파일을
//   시스템 지시로 싣는다(apps/app-job-instructions.ts). 앱 데이터 폴더(작업 폴더)에 둔 지시는 구성원 · 작업 AI 가 고칠 수 있어, 판으로 검수된 지시가 필요한
//   앱은 이 자리를 쓴다 — 지시를 실은 에이전트 작업은 작업 폴더의 CLAUDE.md · .claude/(skills · agents · commands · settings)를 읽지 않는다(runner.claudeJobArgv).
//   ★ ai.jobs[] 안이 아니라 ai 바로 아래에 둔다 — ai.jobs[] 는 strict 라, 이 칸을 모르는 옛 코어로 되돌리면 그 앱의 매니페스트를 아예 못 읽는다
//    (ai 는 passthrough 라 옛 코어는 이 칸을 모르는 채 무시한다 — web.root 와 같은 까닭).
//   ★ 여기는 모양(글 → 글)만 본다. 뜻(선언한 작업 이름인가 · 묶음 안 상대 경로인가 · 파일 · 크기 · 글자)은 설치 · 판 저장 때 loader 가 본다 —
//    저장된 매니페스트를 다시 읽는 자리(동의 · 인스턴스 · 워커)가 많아, 옛 코어가 저장한 매니페스트 하나로 그 자리들이 400 으로 막히지 않게(격리 리뷰 N4 · #5050 과 같다).
//  작업별 «라이블리 MCP 만»(ai.mcp_only — 작업 이름 목록). 에이전트 작업은 권한 묻기 없이 하네스 내장 도구(셸 · 파일 · 웹)를 다 쥐고 돌아, 실행 계정이
//   읽을 수 있는 박스의 다른 폴더까지 닿는다. 앱 토큰으로 좁힌 도구만 쓰게 해야 하는 앱이 그 작업 이름을 여기 적으면 판이 내장 도구를 끄고 MCP 만 싣는다
//   — 작업 폴더 설정도 읽지 않는다(도구를 꺼도 .claude/settings*.json 의 apiKeyHelper 등은 셸을 돌린다 · runner.claudeJobArgv).
//   instructions 와 같은 자리 · 같은 까닭으로 ai 바로 아래에 두고, 뜻(선언한 작업 이름인가)은 loader 가 본다.
const aiSchema = z.object({
  jobs: z.array(aiJobSchema).max(32).default([]),
  instructions: z.record(z.string(), z.string()).optional()
    .describe("작업 이름(ai.jobs[].name) → 앱 묶음 안 지시 파일(예: { \"answer\": \"ai/answer.md\" } · 64KiB 이하 · 비지 않은 UTF-8 글 · NUL 없이). 그 작업으로 도는 AI 실행에 게이트웨이가 부른 사람(앱 주소 · 앱 서버면 그 주소)의 판에서 그 파일을 시스템 지시로 싣는다 — 접수 때 한 번 읽는다. 에이전트 작업은 작업 폴더의 CLAUDE.md · .claude/(skills · agents · commands · settings)를 읽지 않는다(구독 실행은 실행 계정 홈의 ~/.claude 는 그대로 읽는다)"),
  mcp_only: z.array(z.string()).max(32).optional()
    .describe("내장 도구 없이 라이블리 MCP 도구만 쓰는 작업 이름(ai.jobs[].name) 목록(예: [\"answer\"]). 그 작업으로 도는 에이전트 작업은 하네스 내장 도구(셸 · 파일 읽기 · 쓰기 · 웹)를 끄고 앱 토큰의 라이블리 MCP 도구(permissions.tools · 동의로 좁혀진 것)만 본다 — 실행 계정이 읽을 수 있는 박스의 다른 폴더에 닿지 않는다. 접수 때 부른 사람(앱 주소 · 앱 서버면 그 주소)의 판에서 읽는다. 형식 재시도는 앞 작업의 값을 그대로 쓰고, 이어받기는 앞 작업이나 지금 판 중 하나라도 MCP 만이면 MCP 만이다. 작업 이름(job) 없이 부른 실행 · 목록에 없는 작업 이름으로 부른 실행에는 걸리지 않는다 — 앱 코드가 job 을 정해 부를 것. 단발은 원래 도구가 없다. 작업 폴더의 설정(.claude/settings*.json · CLAUDE.md)도 읽지 않는다(구독 실행은 실행 계정 홈의 ~/.claude 는 그대로 읽는다 — 같은 계정으로 도는 다른 작업이 고칠 수 있는 자리다)"),
  tools: z.record(z.string(), z.array(z.string()).max(64)).optional()
    .describe("작업 이름(ai.jobs[].name) → 그 작업의 에이전트가 쓸 수 있는 라이블리 도구 이름 목록(예: { \"answer\": [\"knowledge_get\", \"knowledge_search\"] }). 그 작업으로 도는 에이전트 작업의 라이블리 신원(작업 토큰)은 이 목록 안의 도구만 쓴다 — 앱 동의(permissions.tools)에 있어도 목록 밖은 도구 목록에 안 보이고 부르면 거절된다. 앱 서버가 쓰려고 동의에 넣은 도구(앱 표 SQL 등)를 에이전트에게는 닫을 때 쓴다. 그 작업 토큰은 앱 도구의 문(능력 API · MCP)에서만 받는다 — 세션 · 파일 · 프로젝트 길은 열리지 않는다. 도구 이름은 글롭이 아닌 정확한 이름(대소문자까지)이고 permissions.tools · ext_tools(글롭 포함)에 맞아야 한다. 빈 목록이면 라이블리 도구를 하나도 쓰지 못한다. 이 목록은 라이블리 신원만 좁힌다 — 하네스 내장 도구(셸 · 파일)를 연 작업은 실행 계정이 읽을 수 있는 다른 자격에 닿을 수 있으니 ai.mcp_only 와 함께 쓴다. 목록에 넣은 도구로 시킨 일(예: app_job_start 의 앱 서버 작업)에는 이 상한이 따라가지 않는다. 접수 때 부른 사람(앱 주소 · 앱 서버면 그 주소)의 판에서 읽는다. 형식 재시도는 앞 작업의 목록을 그대로 쓰고, 이어받기는 조이는 쪽으로만 합친다(앞 작업과 지금 판의 목록이 둘 다 있으면 겹치는 것만, 하나만 있으면 그것). 작업 이름(job) 없이 부른 실행 · 목록에 없는 작업 이름으로 부른 실행에는 걸리지 않는다 — 앱 코드가 job 을 정해 부를 것"),
}).passthrough().optional();

const uiPageSchema = z.object({
  key: slugSchema,
  title: z.string().min(1).max(200),
  entry: z.string().min(1).max(512),                 // 패키지 내 상대경로(예: ui/index.html) — 검증 단계가 탈출 거부
  display: z.array(z.enum(APP_DISPLAY_MODES)).default(["inline"]),
}).strict();

const uiWidgetSchema = z.object({
  key: slugSchema,
  title: z.string().min(1).max(200),
  entry: z.string().min(1).max(512),
  surfaces: z.array(z.enum(APP_WIDGET_SURFACES)).default(["launchpad"]),
}).strict();

// ── CSP 선언 (MCP Apps `csp{connectDomains,resourceDomains,frameDomains}` 채택 — 발명하지 않는다) ──
//  앱 UI 의 기본값은 **네트워크 0 · 프레임 0** 이다(app-ui.ts 가 srcdoc 에 CSP meta 를 박는다).
//  그보다 넓은 것이 필요하면 매니페스트에 적어 **설치(관리자)·동의(사용자) 때 사람이 보게** 한다.
//   · frame_domains   — 이 앱 화면 안에 실을 사이트(브라우저형 앱). `*` 허용 = https 전체.
//     남의 페이지는 **불투명 오리진**으로 실려 우리 오리진·토큰엔 닿지 못하고, 앱도 그 안을 읽지 못한다(교차출처).
//   · connect_domains — 앱 UI 가 직접 fetch 할 곳. ⚠ `*` **금지** — 그 하나가 곧 데이터 유출 통로다(명시 호스트만).
//   · resource_domains — 이미지·폰트·미디어 출처.
const cspHostSchema = z.string().min(1).max(253)
  .regex(/^(\*|\*\.[a-z0-9-]+(\.[a-z0-9-]+)+|[a-z0-9-]+(\.[a-z0-9-]+)+|localhost)$/i,
    "csp 도메인은 호스트·*.호스트·* 형식이어야 합니다");
const cspSchema = z.object({
  connect_domains: z.array(cspHostSchema).default([]),
  resource_domains: z.array(cspHostSchema).default([]),
  frame_domains: z.array(cspHostSchema).default([]),
}).strict().default({});

const uiSchema = z.object({
  pages: z.array(uiPageSchema).default([]),
  widgets: z.array(uiWidgetSchema).default([]),
}).strict();

const instancesSchema = z.object({
  project: z.enum(APP_PROJECT_AFFINITIES).default("optional"),
  multiplicity: z.enum(APP_INSTANCE_MULTIPLICITIES).default("multiple"),
}).strict().default({});

const systemSchema = z.object({
  renderer: z.enum(APP_SYSTEM_RENDERERS),
  route: z.string().max(512).optional(),
  home: z.string().url().max(2000).optional(),
}).strict().optional();

// 서버측 앱 코드는 worker 한 종류만(v2.1). external은 후속으로 미뤘으므로 어휘에도 넣지 않는다.
// runtime 부재는 "실행 코드 없음"이 아니라 별도 서버 worker 없음(UI/system renderer만 실행 가능)을 뜻한다.
const runtimeEntrySchema = z.string().min(1).max(512)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*\.(?:m?js)$/, "entry 는 패키지 안의 .js/.mjs 상대경로여야 합니다")
  .refine((entry) => !entry.split("/").includes(".."), "entry 에 '..' 경로를 쓸 수 없습니다");
const runtimeSchema = z.object({
  kind: z.literal("worker").default("worker"),
  entry: runtimeEntrySchema,
  placement: z.enum(["any", "central", "remote"]).default("any"),
  idle_timeout_sec: z.number().int().min(30).max(3600).default(300),
  memory_mb: z.number().int().min(64).max(512).default(256),
}).strict().optional();

const jobSchema = z.object({
  key: slugSchema,
  schedule: z.string().min(1).max(120),              // cron 식 — 스케줄러가 재검증(server 는 설치 때도 본다)
  run: z.object({
    kind: z.enum(APP_JOB_KINDS),
    prompt_asset: z.string().min(1).max(512).optional(), // 패키지 내 프롬프트 파일 상대경로(headless · inject)
    prompt: z.string().max(20000).optional(),             // (headless · inject)
    route: z.string().min(1).max(512).optional(),         // server — 부를 앱 라우트(/ 로 시작 · app_job_start 의 route 와 같은 규칙)
    body: z.record(z.string(), z.unknown()).optional(),   // server — 작업 본문(JSON 객체 · APP_SERVER_JOB_BODY_MAX 까지)
  }).strict(),
}).strict();

const IDENT_RE = /^[a-z_][a-z0-9_]{0,62}$/;
// #4483 칸 제약·구조 변경 — 전부 선택. 값 정합성은 DB 가 지킨다(앱 코드·AI 가 틀린 값을 넣어도 거부된다).
const dataColumnSchema = z.object({
  name: z.string().regex(IDENT_RE, "컬럼명은 소문자 영숫자/_(소문자·_로 시작)"),
  type: z.string().min(1).max(64),                   // 선언형 — DDL 생성기가 화이트리스트 검증(store-ddl.parseColumnType)
  not_null: z.boolean().optional(),
  default: z.unknown().optional(),                   // 값 기본값(JSON) — 형에 맞는 리터럴로(store-ddl.defaultLiteralText)
  default_expr: z.string().max(40).optional(),       // 식 기본값 — store-ddl.DEFAULT_EXPRS 만
  unique: z.boolean().optional(),
  check: z.string().min(1).max(1000).optional(),     // 검사 식 — 설치 때 검사기가 해석한다(그 표의 칸만 · 위험 함수 거부)
  references: z.object({
    table: z.string().regex(IDENT_RE, "references.table 은 같은 앱의 테이블 이름"),
    //  가리킬 칸 — 없으면 id. 그 표에서 unique 로 선언한 칸이고 형이 같아야 한다(글자 코드로 잇는 표 — 예 `code`).
    column: z.string().regex(IDENT_RE, "references.column 은 가리킬 표의 칸 이름").optional(),
    on_delete: z.enum(["cascade", "set null", "restrict", "no action"]).optional(),
  }).strict().optional(),
  values: z.array(z.string().min(1).max(200)).min(1).max(200).optional(),   // type: enum 의 값
  renamed_from: z.string().regex(IDENT_RE, "renamed_from 은 옛 칸 이름").optional(),
}).strict();

// #4226 인덱스 선언 — 테이블이 커지면 인덱스 없는 조회가 전체 훑기가 되어 자유 SQL 의 문장 시간 상한(5초)에 걸린다.
//  칸은 선언한 칸 또는 시스템 칸(id·created_at)만(parseAppManifest 가 대조). unique 는 같은 값 두 번을 막는다.
const dataIndexSchema = z.object({
  columns: z.array(z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, "인덱스 칸 이름은 소문자 영숫자/_")).min(1).max(8),
  unique: z.boolean().default(false),
  //  조건부 인덱스 — 조건에 맞는 행만 담는다(그 표의 칸만 쓰는 식 하나 · 설치 때 검사기가 해석한다).
  //   unique 와 함께면 «조건에 맞는 행끼리만» 겹치지 않는다(예 열린 판은 칸마다 하나 — `valid_to IS NULL`).
  where: z.string().min(1).max(1000).optional(),
}).strict();

const dataTableSchema = z.object({
  name: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, "테이블명은 소문자 영숫자/_(소문자·_로 시작)"),
  columns: z.array(dataColumnSchema).min(1),
  indexes: z.array(dataIndexSchema).max(20).default([]),
  // #4483 여러 칸에 걸친 검사(예 `starts_at < ends_at`) · 지울 칸(데이터가 있으면 보관 스키마로 옮긴 뒤 지운다).
  checks: z.array(z.string().min(1).max(1000)).max(20).default([]),
  drop_columns: z.array(z.string().regex(IDENT_RE, "drop_columns 는 칸 이름")).max(100).default([]),
}).strict();

const sectionSchema = z.object({
  key: slugSchema,
  file: z.string().min(1).max(512),                  // 패키지 내 상대경로(예: persona.md)
}).strict();

// #4595 — 앱이 **세션에 붙었을 때 그 세션의 AI 에게 실리는 지침**. 사람이 읽는 설명이 아니라 AI 의 행동 규칙이다
//  («HTML 을 만들면 이 앱에 올려라» · «이런 글이 오면 표를 읽어 답을 적어라»). 붙은 앱 목록(session_apps)에 그대로 실리고,
//  시드 훅 session-apps-inject 가 테이블 안내 뒤에 붙인다. 없던 때는 AI 가 테이블 이름만 보고 앱의 목적을 짐작해야 했다.
//  reinject_every — 대화가 길어져 하네스가 앞부분을 요약하면 한 번 실린 안내가 흐려진다. 이 턴 수마다 같은 목록이어도
//   다시 알린다(붙은 앱이 여럿이면 가장 작은 값). 4000자 상한은 매 턴 맥락에 들어가는 글이라 짧게 두라는 뜻이다.
//  구성원 앱(app_save)도 가질 수 있다 — 지침은 그 세션 안에서만 읽히는 글이라 다른 사람에게 새는 것이 없다(member-app.ts 위반 아님).
const agentSchema = z.object({
  instructions: z.string().min(1).max(4000),
  reinject_every: z.number().int().min(5).max(500).default(40),
}).strict().optional();

// #5100 앱 v2-43 — 앱이 **읽을 맥락의 범위**. 선언하면 이 앱 토큰(앱 세션 · 앱 작업 · 앱 서버 · 앱 화면)의 지식 · 자료 읽기가
//  공개범위 ∩ 이 범위로 좁혀진다(v6/read-scope.ts). 선언하지 않으면 종전과 같다(실행 멤버가 보는 것 전부).
//  · knowledge_categories — 읽을 지식의 카테고리 key(category_list 의 key). 적은 카테고리만 — 카테고리 사이 연결선(의존 관계)이나 화면 묶음은
//    따라가지 않는다(상민 2026-10-28 결정 ①). 없는 key 는 설치 · 저장 때 거절한다(apps/app-context.ts assertContextInstallable).
//  · source_kinds — 읽을 자료의 종류(v6/source-kinds.ts). **적지 않으면 자료는 하나도 못 읽는다**(닫힘 — 결정 ②).
//  · folders — 다음 판이다. 지금 적으면 저장을 거절한다(적은 범위가 지켜지지 않는데 지켜진다고 믿게 두지 않는다).
//  · repos — 판 읽기 도구(repo_refs · repo_diff · repo_file · repo_grep · 앱 v2 #124)로 읽을 등록 레포 이름. **적지 않으면 레포는 하나도 못 읽는다**
//    (새 도구라 닫힌 쪽이 기본 — context 를 아예 적지 않은 앱도 같다). 도구 이름(permissions.tools) · code scope 동의는 따로 있어야 한다.
//    없는 레포는 설치 · 저장 때 거절한다. 판정은 능력 handler 가 한다(apps/app-context.ts assertAppRepoAllowed).
//  ★ strict — 최상위(passthrough)와 달리 오타를 거절한다: 좁히는 선언에서 모르는 칸을 버리면 앱 제작자는 좁혔다고 믿는데 실제로는
//   안 좁혀진다(권한 선언 permissions 가 strict 인 것과 같은 까닭). 이 칸을 모르는 옛 코어로 되돌리면 범위 없이 읽힌다 — 롤백 메모.
//   (repos 를 적은 매니페스트는 그 칸을 모르는 옛 코어에서 다시 읽을 때 400 이다 — 판 읽기 도구도 옛 코어엔 없어 닫히는 쪽이다.)
const contextSchema = z.object({
  knowledge_categories: z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "카테고리 key 는 소문자 슬러그(a-z0-9_-, 64자 이내) — category_list 의 key"))
    .max(50).default([])
    .describe("이 앱이 읽을 지식의 카테고리 key(category_list 의 key). 적은 카테고리에 든 지식만 읽힌다 — 연결선 · 묶음은 따라가지 않는다"),
  source_kinds: z.array(z.enum(SOURCE_KINDS)).max(SOURCE_KINDS.length).default([])
    .describe("이 앱이 읽을 자료의 종류. 적지 않으면 자료 도구(source_*)로는 하나도 못 읽는다 — 파일 권한(project_files · workspace_files · 앱 폴더)은 이 범위 밖이다(폴더 범위는 다음 판)"),
  folders: z.unknown().optional().describe("다음 판 — 지금 적으면 저장을 거절한다"),
  repos: z.array(z.string().regex(/^(?!\.+$)[A-Za-z0-9._-]{1,100}$/, "레포 이름(repo_list 의 name — 영문 · 숫자 · . _ - 100자 이내)"))
    .max(100).default([])
    .describe("판 읽기 도구(repo_refs · repo_diff · repo_file · repo_grep)로 읽을 등록 레포 이름(repo_list 의 name). 적은 레포만 읽힌다 — 적지 않으면 하나도 못 읽는다. 도구 이름(permissions.tools)과 code scope 는 따로 적는다"),
}).strict().optional()
  .describe("이 앱이 읽을 맥락의 범위(#5100). 적으면 이 앱 토큰의 지식 · 자료 읽기(검색 · 목록 · 상세 · 링크)가 공개범위 ∩ 이 범위로 좁혀지고, 활동 · 프로젝트에 달린 지식 참조에서도 범위 밖은 빠진다. 범위 밖을 이름으로 열면 거절된다. 범위를 지킬 수 없는 도구(휴지통 · 실행 취소 · 내 사용 내역 · 맥락 파이프라인(수집 · 증류 · 카테고리 붙이기 · 관리기) · 새 토큰 발급 · 구성원 이름의 실행(위탁 · 브로커 · 예약 작업 · 프로젝트 대화 · 리브 · 처음 설정 분석) · self 소스 SQL)와 지운 문서의 이력은 쓸 수 없다. 범위를 적은 앱은 도구를 «전부»(permissions.tools · ext_tools 의 *)로 받을 수 없다 — 쓸 도구를 이름이나 좁은 꼴로 적는다. 항상-주입 문서(규칙 · 페르소나 섹션)는 범위와 무관하게 모든 세션에 들어간다. 범위는 실수를 막는 안전망이라 알려진 길을 막은 것이다 — 능력 밖 길(앱 세션의 터미널 세션 만들기 등)은 다음 판이다. 적지 않으면 실행한 사람이 보는 것 전부");

// 이 코어가 **설치**할 줄 아는 매니페스트 스키마 버전. 파싱은 어떤 버전이든 받는다(아래 주석) — 설치만 이 값으로 게이트.
export const SUPPORTED_MANIFEST_SCHEMA = 1;

// #4769 앱 아이콘 선언 — 선 그림(path d · 24 격자 · 2000자) + 색(#RRGGBB) · 다크 색(선택). strict: 모르는 칸은 거부.
//  describe 글은 public/lively-app.schema.json(scripts/gen-app-schema.mjs 가 이 스키마로 만든다)의 편집기 설명이 된다.
const appIconSchema = z.object({
  path: z.string().min(1).max(2000).regex(/^[MmZzLlHhVvCcSsQqTtAa0-9eE.,\-\s]+$/, "path 는 SVG path 명령 · 숫자 · 구분자만")
    .describe("SVG path 명령 · 숫자 · 구분자만(24×24 격자 · 선 1.7)"),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "색은 #RRGGBB").describe("라이트 테마의 선 색 #RRGGBB(흰 타일 위 3:1 이상)"),
  color_dark: z.string().regex(/^#[0-9a-fA-F]{6}$/, "다크 색은 #RRGGBB").describe("다크 테마의 선 색 #RRGGBB(없으면 color)").optional(),
}).strict()
  .describe("#4769 앱 아이콘 — 24 격자 선 그림(SVG path d) 하나와 색. 선언이 없으면 기본 그림(화면이 있는 앱은 펄스 점, 없는 앱은 터미널).")
  .optional();

// 매니페스트 전체.
//  ★ 최상위는 **passthrough**(미지 키 통과), 중첩은 strict — #1780 v2 §7-1 전방호환(설계 R2-C4).
//   v2 코어가 `runtime`·`triggers`·`config` 같은 최상위 키를 더한 매니페스트를 설치한 뒤 이 코어로 **롤백**하면
//   저장된 매니페스트가 grant 시점에 다시 파싱된다(capabilities/apps.ts) — strict 면 거기서 400 → 동의 불가·
//   빌트인 앱 failed. 최상위 미지 키는 "이 코어가 모르는 선언" 일 뿐 위험이 아니므로 통과시키고, 중첩(permissions 등)
//   은 오타가 곧 권한 오해라 종전대로 거부한다. 미지 키는 값 그대로 보존된다(재저장 시 유실 없음).
//  ⚠ export — scripts/gen-app-schema.mjs 가 이 스키마로 public/lively-app.schema.json 을 만든다(#4769 에서 export 가 위 아이콘 스키마로 옮겨 붙어
//   생성기가 못 돌았다 — #5050 에서 되돌림).
export const appManifestSchema = z.object({
  // 편집기 자동완성용 관례 키 — 값은 쓰지 않는다.
  //  앱 개발자가 "$schema": "<게이트웨이>/ui/lively-app.schema.json" 를 적으면 VS Code 등이 그 자리에서 검증해 준다.
  $schema: z.string().max(500).optional(),
  // 매니페스트 스키마 버전 — 없으면 1. 파싱은 어떤 정수든 받고(롤백 재파싱 안전), 설치는 assertInstallableManifest 가
  //  SUPPORTED_MANIFEST_SCHEMA 초과를 거부한다("이 코어가 모르는 버전" 을 절반만 전개하지 않게).
  schema_version: z.number().int().min(1).default(1),
  id: idSchema,
  title: z.string().min(1).max(200),
  version: semverSchema,
  publisher: z.object({
    name: z.string().min(1).max(200),
    url: z.string().url().max(500).optional(),
  }).strict().optional(),
  min_core: semverSchema.optional(),                 // 최소 코어(build-info.version) — 설치가 대조
  harness: z.object({
    plugin: z.string().min(1).max(512).default("./"), // Claude 플러그인 루트(상대경로)
  }).strict().optional(),
  permissions: permissionsSchema.default({}),
  tools: z.object({
    mcp_servers: z.array(z.record(z.unknown())).default([]), // org_mcp_server 프리셋 형식(설치가 재검증)
    http_tools: z.array(z.record(z.unknown())).default([]),  // org_tool 프리셋 형식(설치가 재검증)
  }).strict().default({}),
  ui: uiSchema.default({}),
  //  #4481 앱 v2-2 — 여러 파일 앱의 화면 폴더(web.root — 패키지 안 상대경로 · 예: "dist" · 패키지 맨 위면 "."). 주면 그 폴더의 파일 **전부**를
  //   앱 주소(<앱>-<워크스페이스>.lvly.app)에서 그 경로 그대로 낸다(빌드 산출물 · 이미지 · 폰트). 화면 entry 는 이 폴더 안이어야 한다.
  //   없으면 종전(v1) — 화면은 entry HTML 한 장이고 앱 주소 맨 앞(/) 에만 선다. 판정은 webRootOf.
  //   ★ 최상위 칸에 둔다(ui 안이 아니라) — ui 는 strict 라, 이 칸을 모르는 옛 코어로 되돌리면 여러 파일 앱의 매니페스트를 아예 못 읽는다.
  //    최상위는 passthrough 라 옛 코어는 이 칸을 모르는 채 무시한다(그 앱을 화면 한 장 앱으로 본다 — 격리 리뷰 롤백 메모).
  //    web 안도 같은 까닭으로 passthrough — 다음 단계(v2-5 서버 등)가 web 에 칸을 더한 뒤 이 코어로 되돌려도 읽힌다.
  //  #4482 앱 v2-3 — 앱 주소 iframe 에 넘길 장치 권한(web.devices). 선언한 앱의 iframe 에만 `allow` 로 위임한다(상민님 2026-10-16 «선언한 앱만»):
  //   크롬 · 파이어폭스는 iframe 의 권한을 **맨 위 사이트(워크스페이스 주소) 이름**으로 받고 한 번 허용하면 같은 워크스페이스의 다른 앱 iframe 도
  //   다시 묻지 않고 쓴다 — 늘 위임하면 한 앱에 준 마이크를 다른 앱이 몰래 쓴다. 클립보드 쓰기 · 전체 화면 · 공유는 늘 위임한다(사람이 누를 때만 돈다).
  //   permissions(strict)가 아니라 web(passthrough)에 두는 까닭은 web.root 와 같다 — 이 칸을 모르는 옛 코어로 되돌려도 매니페스트가 읽힌다.
  web: z.object({
    root: z.string().min(1).max(512).optional(),
    devices: z.array(z.enum(APP_DEVICES)).max(APP_DEVICES.length).optional(),
    //  제 머리줄이 있는 기본 앱(#6760) — 크게 보기에서 셸의 머리줄을 접어 달라는 말(lively.ui.chrome)을 셸이 받는다. 읽는 곳은 apps/builtin-decl.ts ownHeaderOf.
    own_header: z.boolean().optional().describe("기본 앱만 — 제 머리줄이 있어 크게 보기에서 라이블리의 머리줄을 접을 수 있다. 구성원이 만든 앱에 적으면 무시한다"),
  }).passthrough().optional(),
  // 실행 인스턴스 정책. 기존 v1 앱은 optional+multiple 로 해석해 무회귀.
  instances: instancesSchema,
  // builtin/system app 만 소비하는 셸 renderer 선언. 설치 파서는 보존하고 실행 경계가 source.kind 로 제한한다.
  system: systemSchema,
  runtime: runtimeSchema,
  csp: cspSchema,
  jobs: z.array(jobSchema).default([]),
  data: z.object({ tables: z.array(dataTableSchema).default([]) }).strict().default({}),
  sections: z.array(sectionSchema).default([]),
  agent: agentSchema,
  provides: providesSchema.optional(),
  dependencies: dependenciesSchema.optional(),
  //  #4769 앱 아이콘 — 구성원이 만든 앱도 제 그림을 갖는다. 24 격자 선 그림(path d)과 색 둘(라이트 · 다크). 선언이 없으면
  //   화면이 있는 앱은 liv, 없는 앱은 term(web/v2/glass-icon.ts builtinAppIcon). 최상위 passthrough 라 이 칸을 모르는 옛 코어도 읽는다.
  icon: appIconSchema,
  //  #4488 AI 실행 작업 선언 — 최상위 passthrough 라 이 칸을 모르는 옛 코어로 되돌려도 매니페스트가 읽힌다.
  ai: aiSchema,
  //  #5100 읽을 맥락의 범위(위 contextSchema 머리말).
  context: contextSchema,
  //  #5050 앱이 구성원의 AI 에 **내놓는** 도구(앱 v2-40) — permissions.tools(앱이 쓰는 라이블리 도구) · tools.*(앱이 설치하는 프록시 도구)와 다른 말이다.
  //   최상위 칸이다(tools 는 strict 라 거기 두면 이 칸을 모르는 옛 코어가 매니페스트를 통째로 못 읽는다 — web.root 와 같은 까닭).
  //   여기서는 «객체의 배열» 만 본다(tools.mcp_servers 와 같은 규약 — 설치가 재검증): 항목의 뜻 검사는 설치 · 판 저장 때 apps/app-mcp-decl.ts
  //   assertAppMcpToolsInstallable(loader 가 부른다)이, 저장된 것 읽기는 appMcpToolsOf(틀린 항목만 건너뜀)가 한다 — 새 코어가 항목에 칸을 더해도
  //   이 코어의 재파싱(동의 · 표시)이 깨지지 않게. 선언이 없으면 칸도 만들지 않는다(기본값 없음 — 도구 목록의 DB 읽기가 이 칸이 있는 앱만 고른다).
  mcp_tools: z.array(z.record(z.unknown()))
    .describe("이 앱이 구성원의 AI 대화창(라이블리 MCP)에 내놓는 도구 — 항목 { name, title?, description, input?, run: { kind, … }, level?: 'L0'|'L1' }. 앱 개발 가이드 «mcp_tools» 절")
    .optional(),
}).passthrough();

export type LivelyAppManifest = z.infer<typeof appManifestSchema>;

/** #4769 앱 아이콘 선언 — 화면(SVG · CSS)에 그대로 들어가므로 글자를 좁게 받는다. path 는 SVG path 명령 · 숫자 · 구분자만, 색은 #RRGGBB. */
export const APP_ICON_PATH_RE = /^[MmZzLlHhVvCcSsQqTtAa0-9eE.,\-\s]{1,2000}$/;
export const APP_ICON_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export interface AppIconSpec { path: string; color: string; color_dark?: string }
/** 저장된 매니페스트에서 아이콘 선언을 읽는다 — 모양이 틀리면 null(화면은 기본 그림). 던지지 않는다. */
export function appIconSpecOf(manifest: unknown): AppIconSpec | null {
  const raw = (manifest as { icon?: unknown } | null)?.icon;
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const path = typeof o.path === "string" ? o.path.trim() : "";
  const color = typeof o.color === "string" ? o.color.trim() : "";
  const dark = typeof o.color_dark === "string" ? o.color_dark.trim() : "";
  if (!APP_ICON_PATH_RE.test(path) || !APP_ICON_COLOR_RE.test(color)) return null;
  return dark && APP_ICON_COLOR_RE.test(dark) ? { path, color, color_dark: dark } : { path, color };
}

/** 선언한 장치 권한(중복 · 모르는 값은 버린다). 저장된 매니페스트를 읽는 자리라 던지지 않는다. */
export function webDevicesOf(manifest: unknown): AppDevice[] {
  const raw = (manifest as { web?: { devices?: unknown } } | null)?.web?.devices;
  if (!Array.isArray(raw)) return [];
  return APP_DEVICES.filter((d) => raw.includes(d));
}

/**
 * #4481 여러 파일 앱의 화면 폴더 — 패키지 기준 정규 상대경로(맨 위면 ""). v1 앱(web.root 없음)이면 null. 모양이 틀리면 null(설치 관문은
 *  loader 가 400 으로 막는다 — 여기는 저장된 매니페스트를 읽는 자리라 던지지 않는다).
 */
export function webRootOf(manifest: unknown): string | null {
  const raw = (manifest as { web?: { root?: unknown } } | null)?.web?.root;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const s = raw.trim();
  if (s.includes("\\") || s.includes("\0") || s.startsWith("/")) return null;
  const parts = s.split("/").filter((x) => x !== "" && x !== ".");
  if (parts.some((x) => x === ".." || x.startsWith("."))) return null;
  return parts.join("/");
}

/**
 * 설치 게이트 — 파싱은 통과했지만 이 코어가 **설치**하기엔 너무 새로운 매니페스트를 거부한다(400).
 *  재파싱(grant·표시)은 이걸 부르지 않는다: 이미 설치된 것은 버전과 무관하게 계속 읽혀야 한다(롤백 안전).
 */
export function assertInstallableManifest(m: LivelyAppManifest): void {
  if (m.schema_version > SUPPORTED_MANIFEST_SCHEMA) {
    throw new HttpError(400,
      `매니페스트 오류 [schema_version]: ${m.schema_version} 은 이 코어가 지원하지 않는 버전입니다(지원: ≤${SUPPORTED_MANIFEST_SCHEMA}) — 코어를 업데이트하세요`);
  }
}

// 저장한 매니페스트에는 사건·요청별 동의 키도 있다. 그 키에는 일반 도구 이름에 없는 점과 붙임표가 올 수 있다.
// 동의 키를 도구 글롭으로 허용하지 않는다. 선언에서 그대로 재생성되는 키만 걷고 아래에서 다시 만든다.
function withoutDerivedSignalGrants(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const m = raw as Record<string, unknown>;
  const p = m.permissions;
  if (!p || typeof p !== "object" || Array.isArray(p)) return raw;
  const { tools } = p as Record<string, unknown>;
  const isSignalGrant = (key: unknown): key is string => typeof key === "string" && /^app_signal__(?:event|request)__/.test(key);
  if (!Array.isArray(tools) || !tools.some(isSignalGrant)) return raw;
  const provides = providesSchema.safeParse(m.provides);
  const allowed = new Set(provides.success && tools.includes("app_signal") ? signalGrants(provides.data) : []);
  if (tools.some(k => isSignalGrant(k) && !allowed.has(k))) {
    throw new HttpError(400, "매니페스트 오류 [permissions.tools]: 앱이 보내는 사건과 요청을 provides에 선언해 주세요.");
  }
  return { ...m, permissions: { ...p, tools: tools.filter(k => !isSignalGrant(k)) } };
}

function signalGrants(provides: NonNullable<LivelyAppManifest["provides"]>): string[] {
  return [
    ...(provides.events ?? []).map(e => signalGrant("event", e.key)),
    ...(provides.requests ?? []).map(e => signalGrant("request", e.key)),
  ];
}

// ── 파서 ─────────────────────────────────────────────────────────────────────

/**
 * 원시 매니페스트(파싱된 JSON)를 검증해 정규 매니페스트를 돌려준다. 순수(DB·FS 무접근).
 *  실패는 HttpError(400) — 설치 파이프라인이 그대로 사용자에게 전달한다.
 *  scope 상한(admin·runtime 거부, 알 수 없는 scope 거부)은 zod 밖에서 명시적으로(더 나은 메시지).
 */
export function parseAppManifest(raw: unknown): LivelyAppManifest {
  const parsed = appManifestSchema.safeParse(withoutDerivedSignalGrants(raw));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path.join(".") || "(root)";
    throw new HttpError(400, `매니페스트 오류 [${path}]: ${first?.message ?? "형식이 올바르지 않습니다"}`);
  }
  const m = parsed.data;

  // #1891 — `notifications: true` 는 `app_notify` 도구를 **함의한다**.
  //  앱 토큰의 도구 allowlist(permissions.tools)가 비면 lively 툴이 0개라, 알림 권한만 선언한 앱은
  //  정작 app_notify 를 못 부른다(dev 실측: 403 "앱 권한 밖"). 개발자가 같은 뜻을 두 군데 적게 하는 대신
  //  여기서 파생한다 — 사람에게 보이는 권한은 '알림'이고, 도구 이름은 배관이다.
  if (m.permissions.notifications && !m.permissions.tools.includes(NOTIFY_TOOL)) {
    m.permissions.tools = [...m.permissions.tools, NOTIFY_TOOL];
  }
  // #4594 — `chat_send: true` 는 `app_chat_send` 도구를 함의한다(알림과 같은 규약 — 사람에게 보이는 권한은 「세션에 글 보내기」, 도구 이름은 배관).
  if (m.permissions.chat_send && !m.permissions.tools.includes(CHAT_SEND_TOOL)) {
    m.permissions.tools = [...m.permissions.tools, CHAT_SEND_TOOL];
  }
  // #4592 — `project_files: ["html"]` 은 `app_project_files` 도구를 함의한다(같은 규약 — 사람에게 보이는 권한은 「프로젝트 자료에서 파일 읽기」).
  if (m.permissions.project_files.length && !m.permissions.tools.includes(PROJECT_FILES_TOOL)) {
    m.permissions.tools = [...m.permissions.tools, PROJECT_FILES_TOOL];
  }
  // #4629 — `workspace_files: ["html"]` 은 `app_workspace_files` 도구를 함의한다(같은 규약 — 사람에게 보이는 권한은 「전체 자료에서 파일 읽기」).
  if (m.permissions.workspace_files.length && !m.permissions.tools.includes(WORKSPACE_FILES_TOOL)) {
    m.permissions.tools = [...m.permissions.tools, WORKSPACE_FILES_TOOL];
  }
  // #4673 — `app_folder: true` 는 `file_url` 도구를 함의한다(같은 규약 — 사람에게 보이는 권한은 「앱 폴더에 파일을 올리고 받기」).
  // #4488 — `ai_runs: true` 는 AI 실행 도구 다섯을 함의한다(사람에게 보이는 권한은 「AI 실행」, 도구 이름은 배관).
  if (m.permissions.ai_runs) {
    for (const t of AI_RUN_TOOLS) if (!m.permissions.tools.includes(t)) m.permissions.tools = [...m.permissions.tools, t];
  }
  if (m.permissions.app_folder && !m.permissions.tools.includes(FILE_URL_TOOL)) {
    m.permissions.tools = [...m.permissions.tools, FILE_URL_TOOL];
  }
  // 앱이 사건 발신을 명시한 경우에만 해당 종류와 이름에 대한 동의를 받는다.
  if (m.permissions.tools.includes("app_signal") && m.provides) {
    const items = signalGrants(m.provides);
    m.permissions.tools = [...new Set([...m.permissions.tools,"app_signal_get","app_signal_cancel",...items])];
  }
  if (m.permissions.app_calls.length) {
    m.permissions.tools = [...new Set([...m.permissions.tools, ...APP_CALL_TOOLS, ...m.permissions.app_calls.map(appCallGrant)])];
  }
  // #4486 — 서버를 선언한 앱(web.server 가 객체이거나 true — apps/app-server-config.ts serverDeclOf 와 같은 판정)은 백그라운드 작업 도구 넷을 함의한다
  //  (사람에게 보이는 권한은 「백그라운드 작업」 — 그 앱의 서버 코드를 내 이름으로 뒤에서 돌리기). web 은 passthrough 라 원문을 본다.
  const srv = (m as { web?: { server?: unknown } }).web?.server;
  if (srv === true || (!!srv && typeof srv === "object" && !Array.isArray(srv))) {
    for (const t of APP_JOB_TOOLS) if (!m.permissions.tools.includes(t)) m.permissions.tools = [...m.permissions.tools, t];
  }

  // #5100 폴더 범위는 다음 판 — 적어 둔 범위가 지켜지지 않는데 지켜진다고 믿게 두지 않는다(결정 ②).
  if (m.context && m.context.folders !== undefined) {
    throw new HttpError(400, "매니페스트 오류 [context.folders]: 폴더 범위는 아직 지원하지 않습니다(다음 판) — 지금은 knowledge_categories · source_kinds · repos 만 적을 수 있습니다");
  }

  // scope 상한 — 허용 scope 안이면서 앱 금지 scope(admin·runtime)가 아니어야 한다.
  for (const s of m.permissions.scopes) {
    if (!SCOPES_ALLOWED.has(s)) throw new HttpError(400, `매니페스트 오류 [permissions.scopes]: 알 수 없는 scope '${s}'`);
    if (APP_FORBIDDEN_SCOPES.has(s)) throw new HttpError(400, `매니페스트 오류 [permissions.scopes]: '${s}' 는 앱이 요청할 수 없는 scope 입니다(관리·런타임)`);
  }
  //  앱 v2 #124 선택 권한 — 같은 상한 규칙. 필수와 선택에 함께 두면 동의 창이 주는지가 흐려지니 거절한다.
  for (const s of m.permissions.optional_scopes) {
    if (!SCOPES_ALLOWED.has(s)) throw new HttpError(400, `매니페스트 오류 [permissions.optional_scopes]: 알 수 없는 scope '${s}'`);
    if (APP_FORBIDDEN_SCOPES.has(s)) throw new HttpError(400, `매니페스트 오류 [permissions.optional_scopes]: '${s}' 는 앱이 요청할 수 없는 scope 입니다(관리·런타임)`);
    if (m.permissions.scopes.includes(s)) throw new HttpError(400, `매니페스트 오류 [permissions.optional_scopes]: '${s}' 가 permissions.scopes 에도 있습니다 — 필수(scopes)와 선택(optional_scopes) 가운데 한 곳에만 둡니다`);
  }
  m.permissions.optional_scopes = [...new Set(m.permissions.optional_scopes)];

  // connect_domains 의 `*` 는 거부한다 — 프레임(남의 페이지를 보여줌)과 달리 connect 는 **우리 안의 데이터를
  //  임의 서버로 보내는 통로**다. 넓게 열고 싶다는 선언을 그대로 받아 주면 동의 화면이 의미를 잃는다.
  if (m.csp.connect_domains.includes("*")) {
    throw new HttpError(400, "매니페스트 오류 [csp.connect_domains]: '*' 는 허용되지 않습니다 — 연결할 호스트를 명시하세요");
  }

  // UI/잡/자산 key 중복 거부(같은 표면 안에서).
  assertUniqueKeys("ui.pages", m.ui.pages.map((p) => p.key));
  assertUniqueKeys("ui.widgets", m.ui.widgets.map((w) => w.key));
  assertUniqueKeys("jobs", m.jobs.map((j) => j.key));
  assertUniqueKeys("data.tables", m.data.tables.map((t) => t.name));
  // #4226 인덱스 칸은 그 테이블의 칸이어야 한다 — 없는 칸이면 설치 때 DDL 이 실패해 원인이 흐려진다.
  // #4483 칸 타입·제약·구조 변경 — 모양만 여기서(DB 없이). 검사 식의 뜻(칸·함수)은 설치 때 검사기가 본다.
  const tableNames = new Set(m.data.tables.map((t) => t.name));
  for (const t of m.data.tables) {
    const where = (c: string) => `매니페스트 오류 [data.tables.${t.name}.columns.${c}]`;
    const names = new Set<string>();
    for (const c of t.columns) {
      if (names.has(c.name)) throw new HttpError(400, `${where(c.name)}: 같은 칸 이름이 두 번 있습니다`);
      names.add(c.name);
      const ty = parseColumnType(c.type);                                   // 400 — 허용 밖 타입·범위
      if (ty.enum !== (c.values !== undefined)) throw new HttpError(400, `${where(c.name)}: enum 타입에는 values 를, values 는 enum 에만 씁니다`);
      if (c.values && new Set(c.values).size !== c.values.length) throw new HttpError(400, `${where(c.name)}: values 에 같은 값이 두 번 있습니다`);
      if (c.default !== undefined && c.default_expr !== undefined) throw new HttpError(400, `${where(c.name)}: default 와 default_expr 은 함께 쓸 수 없습니다`);
      if (c.default_expr !== undefined && !Object.hasOwn(DEFAULT_EXPRS, c.default_expr.toLowerCase())) {
        throw new HttpError(400, `${where(c.name)}: default_expr 은 ${Object.keys(DEFAULT_EXPRS).join(" · ")} 중 하나입니다(값은 default 에 JSON 으로)`);
      }
      if (c.default !== undefined) defaultLiteralText(c.default, ty);      // 400 — 형과 맞지 않는 기본값 모양
      if (c.values && c.default !== undefined && c.default !== null && !c.values.includes(String(c.default))) {
        throw new HttpError(400, `${where(c.name)}: default '${String(c.default)}' 가 values 에 없습니다`);
      }
      if (c.references) {
        if (!tableNames.has(c.references.table)) throw new HttpError(400, `${where(c.name)}: references.table '${c.references.table}' 는 이 앱이 선언한 테이블이 아닙니다`);
        //  id 를 가리키면 정수형 — 다른 칸(references.column)을 가리키면 그 칸과 같은 형인지 아래(표를 다 읽은 뒤)에서 본다.
        if ((c.references.column ?? "id") === "id" && !ty.integer) throw new HttpError(400, `${where(c.name)}: references 칸은 정수형(int · bigint · int4 · smallint)이어야 합니다 — 가리키는 표의 id 와 맞춥니다`);
        if (c.references.on_delete === "set null" && c.not_null) throw new HttpError(400, `${where(c.name)}: on_delete 'set null' 과 not_null 은 함께 쓸 수 없습니다`);
      }
      if (c.renamed_from !== undefined && (c.renamed_from === c.name || t.columns.some((o) => o.name === c.renamed_from))) {
        throw new HttpError(400, `${where(c.name)}: renamed_from '${c.renamed_from}' 는 지금 선언한 다른 칸과 겹칩니다`);
      }
      if (c.check !== undefined && /;/.test(c.check)) throw new HttpError(400, `${where(c.name)}: check 는 식 하나입니다(세미콜론 없이)`);
    }
    for (const d of t.drop_columns) {
      if (names.has(d)) throw new HttpError(400, `매니페스트 오류 [data.tables.${t.name}.drop_columns]: '${d}' 는 지금 선언한 칸입니다 — 지울 칸만 적으세요`);
      if (["id", "created_at", "tenant_id"].includes(d)) throw new HttpError(400, `매니페스트 오류 [data.tables.${t.name}.drop_columns]: 시스템 칸 '${d}' 는 지울 수 없습니다`);
    }
    for (const ck of t.checks) if (/;/.test(ck)) throw new HttpError(400, `매니페스트 오류 [data.tables.${t.name}.checks]: 식 하나씩(세미콜론 없이)`);
  }
  for (const t of m.data.tables) {
    const cols = new Set(["id", "created_at", ...t.columns.map((c) => c.name)]);
    const seen = new Set<string>();
    for (const ix of t.indexes) {
      for (const c of ix.columns) {
        if (!cols.has(c)) throw new HttpError(400, `매니페스트 오류 [data.tables.${t.name}.indexes]: '${c}' 는 이 테이블의 칸이 아닙니다`);
      }
      if (new Set(ix.columns).size !== ix.columns.length) throw new HttpError(400, `매니페스트 오류 [data.tables.${t.name}.indexes]: 같은 칸을 두 번 적었습니다(${ix.columns.join(", ")})`);
      if (ix.where !== undefined && /;/.test(ix.where)) throw new HttpError(400, `매니페스트 오류 [data.tables.${t.name}.indexes]: where 는 식 하나입니다(세미콜론 없이)`);
      const key = `${ix.unique ? "u" : "i"}:${ix.columns.join(",")}${ix.where !== undefined ? `:${ix.where}` : ""}`;
      if (seen.has(key)) throw new HttpError(400, `매니페스트 오류 [data.tables.${t.name}.indexes]: 같은 인덱스가 두 번 있습니다(${ix.columns.join(", ")})`);
      seen.add(key);
    }
    //  references.column — 가리킬 칸이 그 표에 있고, unique(칸의 unique 또는 그 칸 하나짜리 조건 없는 unique 인덱스)이며, 형이 같아야 한다.
    //   외래키는 가리키는 쪽 값이 늘 하나로 정해져야 걸린다(Postgres 는 대상 칸에 유일 제약을 요구한다).
    for (const c of t.columns) {
      const tc = c.references?.column;
      if (!c.references || tc === undefined || tc === "id") continue;
      const loc = `매니페스트 오류 [data.tables.${t.name}.columns.${c.name}]`;
      const target = m.data.tables.find((x) => x.name === c.references!.table)!;
      const tcol = target.columns.find((x) => x.name === tc);
      if (!tcol) throw new HttpError(400, `${loc}: references.column '${tc}' 는 '${target.name}' 의 칸이 아닙니다`);
      const uniq = tcol.unique === true || target.indexes.some((ix) => ix.unique && ix.where === undefined && ix.columns.length === 1 && ix.columns[0] === tc);
      if (!uniq) throw new HttpError(400, `${loc}: references.column '${target.name}.${tc}' 는 unique 로 선언한 칸이어야 합니다(칸의 unique: true 또는 그 칸 하나짜리 unique 인덱스)`);
      const a = parseColumnType(c.type), b = parseColumnType(tcol.type);
      if (a.array || b.array || a.canonical !== b.canonical) {
        throw new HttpError(400, `${loc}: 형(${c.type})이 가리키는 칸 '${target.name}.${tc}' 의 형(${tcol.type})과 같아야 합니다`);
      }
    }
  }
  assertUniqueKeys("sections", m.sections.map((s) => s.key));

  // 잡 run — 에이전트 잡(headless · inject)은 prompt_asset 또는 prompt 가, server 잡은 route 가 있어야 한다(서로의 칸은 받지 않는다).
  for (const j of m.jobs) {
    const at = `매니페스트 오류 [jobs.${j.key}.run]`;
    if (j.run.kind === "server") {
      if (j.run.prompt_asset || j.run.prompt) throw new HttpError(400, `${at}: server 잡은 에이전트를 띄우지 않습니다 — prompt · prompt_asset 대신 route 를 적으세요`);
      const routeErr = jobRouteError(j.run.route);
      if (routeErr) throw new HttpError(400, `${at}: ${routeErr}`);
      const srv = (m as { web?: { server?: unknown } }).web?.server;
      if (!(srv === true || (!!srv && typeof srv === "object" && !Array.isArray(srv)))) {
        throw new HttpError(400, `${at}: server 잡은 앱 서버(web.server)를 선언한 앱만 둘 수 있습니다`);
      }
      if (j.run.body && Buffer.byteLength(JSON.stringify(j.run.body), "utf8") > APP_SERVER_JOB_BODY_MAX) {
        throw new HttpError(400, `${at}: body 는 JSON ${APP_SERVER_JOB_BODY_MAX} 바이트까지입니다`);
      }
      //  틀린 cron 식은 스케줄러에서 조용히 «때가 아님» 이 되어 영영 돌지 않는다(cron-due) — server 잡은 설치 때 막는다.
      if (!isValidCron(j.schedule)) throw new HttpError(400, `매니페스트 오류 [jobs.${j.key}.schedule]: cron 식(분 시 일 월 요일)이 아닙니다 — '${j.schedule}'`);
      continue;
    }
    if (j.run.route || j.run.body) throw new HttpError(400, `${at}: route · body 는 server 잡에만 씁니다`);
    if (!j.run.prompt_asset && !j.run.prompt) {
      throw new HttpError(400, `${at}: prompt_asset 또는 prompt 가 필요합니다`);
    }
  }
  return m;
}

/** (순수) 앱 묶음 안 상대 경로 꼴인가 — 앞 «/» · «\\» · 빈 마디 · «.» · «..» 마디 · 제어 글자가 없다. */
export function isPackageRelPath(p: string): boolean {
  if (!p || p.startsWith("/") || p.includes("\\") || /[\x00-\x1f]/.test(p)) return false;
  return p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

function assertUniqueKeys(where: string, keys: string[]): void {
  const seen = new Set<string>();
  for (const k of keys) {
    if (seen.has(k)) throw new HttpError(400, `매니페스트 오류 [${where}]: key '${k}' 가 중복입니다`);
    seen.add(k);
  }
}

// ── 자산 id 합성 (design D1/R1-F4) ────────────────────────────────────────────

/**
 * 앱 자산의 물질화 id — `app-<sha256(appId).slice(0,10)>-<slug>`.
 *  draftAssetId(#990) 와 동형: 하이픈 구분자 모호성 제거(앱id는 고정 10hex로 접힘) + STRICT_SLUG(≤64·ASCII) 보장.
 *  원 슬러그(앱 번들 내 이름)는 org_app_component.orig_name 이 보존 → 세션 물질화 시 원명으로 복원(앱 내부 상호참조 유지).
 */
export function appAssetId(appId: string, slug: string): string {
  if (!APP_ID_RE.test(appId)) throw new HttpError(400, `앱 id 형식 오류: '${appId}'`);
  const h = createHash("sha256").update(appId).digest("hex").slice(0, 10);
  return assertAssetId(`app-${h}-${slug}`); // 총길이(≤64)·charset 최종 검증(방어적)
}
