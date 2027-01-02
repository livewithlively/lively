// 작업 컨테이너 안에서 도는 판(runner) — 글자로만 있다(순수). 게이트웨이가 컨테이너 tmux 에 띄우고, 판은 하네스를 한 번 돌린 뒤 끝난다 (#4490)
//
// ── 두 조각 ──────────────────────────────────────────────────────────────────
//  ① 부트(BOOT_SOURCE) — tmux 판 명령 `node -e <부트>` 로 실린다. 브로커가 tmux 인자 하나를 4,096자로 막으므로(validateTmuxArgv)
//     작게 둔다. 하는 일은 하나: 일회용 부트 비밀(env LVLY_JOB_BOOT)로 게이트웨이 `/api/agent-jobs/<id>/boot` 를 불러
//     판 본체(code)·프롬프트·하네스 인자·콜백 비밀을 받아 실행한다.
//  ② 본체(RUNNER_SOURCE) — 부트 응답으로 온다(크기 제한 없음 · 게이트웨이 판과 늘 같은 판). 하네스를 한 번 돌리며 진행을 박동(tick)으로
//     올리고, 끝나면 결과(result)를 올린 뒤 **빠진다** — 판이 빠지면 tmux 서버가 끝나고, 세션 호스트의 3초 목록이 그것을 보아
//     브로커가 컨테이너를 곧바로 걷는다(#4696 하네스 종료 즉시 철거). `exec $SHELL` 로 남지 않는다(남으면 걷히지 않는다).
//
// ── 왜 파일을 미리 넣지 않나 ─────────────────────────────────────────────────
//  브로커 exec 는 분리 실행이 없고(끊기면 하위 트리를 죽인다) 세션 중계는 stdin 을 닫지 않는다 — 컨테이너 안에 파일을 «써 넣는» 길이
//  마땅치 않다. 멤버 홈(JuiceFS)에 쓰면 비밀이 영속 저장소·백업을 지난다. 그래서 판이 **스스로 받아 간다**: 비밀은 부트에서 한 번 쓰고
//  버리고(일회용), 콜백 비밀은 판 메모리에만 있다. 컨테이너 안 `localhost:8080` 은 세션 루프백 → mcp.sock → 그 테넌트의 게이트웨이다
//  (테넌트 헤더는 브로커가 붙인다 — 판이 테넌트를 사칭할 수 없다).
//
// ── 무엇을 믿지 않나 ─────────────────────────────────────────────────────────
//  판은 작업 AI 와 같은 uid 로 돈다 — 작업 AI 가 판의 보고를 흉내 낼 수 있다(제 작업의 결과를 제가 적는 것이라 새 권한은 아니다).
//  그래서 게이트웨이는 보고를 칸마다 거르고 자른다(plan.parseRunnerReport) · 콜백은 그 작업 하나만 연다(비밀) · 끝난 작업엔 410.

import { MODEL_LINE_JS, MODEL_LIST } from "../node/model-line.js";
import { CARRY_ON, RENEW_BEFORE_MS, REVIVE_MS } from "./pane-terms.js";

/** 컨테이너 안에서 게이트웨이에 닿는 주소(세션 루프백 — tenant-image/session-loopback.cjs 가 127.0.0.1·::1 둘 다 듣는다). */
export const RUNNER_GATEWAY = { host: "127.0.0.1", port: 8080 } as const;
/** 같은 자리의 주소 — MCP(/mcp) · LLM 프록시(/api/llm/anthropic)가 이 아래다(#5082 — 박스 위 판은 launch-host.hostGateway 의 그 박스 포트). */
export const RUNNER_GATEWAY_URL = `http://${RUNNER_GATEWAY.host}:${RUNNER_GATEWAY.port}`;
/** 하네스 인자 안에서 «판이 만든 MCP 설정 파일 경로» 로 바꿔 넣을 자리표. */
export const MCP_CONFIG_PLACEHOLDER = "{{LVLY_MCP_CONFIG}}";
/** 하네스 인자 안에서 «판이 만든 시스템 지시 파일 경로» 로 바꿔 넣을 자리표(#5082 앱 판 지시 — 명령줄에 지시 글이 남지 않게 파일로 넘긴다). */
export const SYSTEM_PROMPT_PLACEHOLDER = "{{LVLY_SYSTEM_PROMPT}}";
/** env 값 자리표 — 판이 이 작업만의 빈 설정 폴더를 만들어 바꿔 넣는다(#4488 API 키 실행 · ai-runs/service.CONFIG_DIR_PLACEHOLDER 와 같은 글자). */
export const CONFIG_DIR_PLACEHOLDER = "{{LVLY_CONFIG_DIR}}";
/** 노드에서 npx 로 받는 브라우저 도구의 판 — 매니지드 세션 이미지(lvly-cloud tenant-image)에 깔린 것과 같은 값. */
export const PLAYWRIGHT_MCP_VERSION = "0.0.88";
/** 배정된 것을 담은 플러그인 폴더 자리표(#6667 컴퓨터를 쓰는 작업). */
export const PLUGIN_DIR_PLACEHOLDER = "{{LVLY_PLUGIN_DIR}}";
/** 작업 폴더 자리표 — 판이 이 작업만의 빈 폴더를 만들어 쓴다(#6667 빈 홈에서 도는 에이전트 — 끝나면 지운다). */
export const WORK_DIR_PLACEHOLDER = "{{LVLY_WORK_DIR}}";
/** 판(부트)이 받는 env 이름 — 작업 id 와 일회용 부트 비밀. 부트가 읽자마자 지운다(하네스에 안 물려준다). */
export const JOB_ID_ENV = "LVLY_JOB_ID";
export const JOB_BOOT_ENV = "LVLY_JOB_BOOT";
/**
 * 박스 위 실행면(#5082 launch-host.ts)만 싣는 env 둘 — 판이 부를 루프백 포트 · 워크스페이스(`x-lively-workspace`, 셀프호스트 다중 워크스페이스).
 *  매니지드 판은 싣지 않는다 — 그 판의 `localhost:8080` 은 세션 루프백이고 테넌트는 브로커가 붙인다(판이 정하지 않는다). 없으면 종전 그대로다.
 */
export const JOB_PORT_ENV = "LVLY_JOB_PORT";
export const JOB_WS_ENV = "LVLY_JOB_WS";
/** #6667 노드에서 도는 판의 작업 폴더 — 그 컴퓨터가 정한다(node/job-pane). 게이트웨이는 자리표(JOB_DIR_PLACEHOLDER)만 보낸다. */
export const JOB_DIR_ENV = "LVLY_JOB_DIR";
/** #6704 하네스를 띄울 실행 파일(JSON 배열) — 이름만으로 띄울 수 없는 컴퓨터(윈도우)에서만 준다. */
export const JOB_HARNESS_ENV = "LVLY_JOB_HARNESS";
export const JOB_DIR_PLACEHOLDER = "{{LVLY_JOB_DIR}}";
/** 첫 말에 실을 몸글(JSON) — 그 컴퓨터가 정한 자리를 알린다(node/work-pane #6830). 없으면 빈 몸글이다. */
export const JOB_SAY_ENV = "LVLY_JOB_SAY";
/** 브로커 tmux 인자 상한(lvly-cloud validateTmuxArgv) — 부트가 넘으면 판이 아예 안 뜬다. */
export const TMUX_ARG_MAX = 4096;

/**
 * ① 부트 — `node -e` 한 인자. 게이트웨이가 5xx·연결 실패면 잠깐 기다렸다 다시 묻는다(컨테이너가 막 떠 루프백이 아직 안 들었을 수 있다).
 *  401·404·410 이면 곧바로 끝낸다(그 작업은 이미 끝났거나 남의 것이다).
 *  ★ 끝내기 전에 실패를 알린다(#4829 — `boot-failed`, 같은 부트 비밀 · 한 번 · 5초): 401(시작 응답을 못 받고 다시 물은 판) · 5xx ·
 *   끊김 · JSON 아님 · 판 본체가 곧바로 던짐(stage runner). 종전엔 사유가 tmux 화면(console.error)에만 남아 컨테이너와 함께 사라지고,
 *   작업은 시작 상한(180초) · 무응답 상한(90초)이 지나서야 일반 문장으로 끝났다. 게이트웨이에 아예 못 닿으면 알림도 못 가므로
 *   그때는 종전처럼 시작 상한이 끝낸다. 종료 코드: 3 부트 실패 · 4 응답이 JSON 아님 · 5 본체가 곧바로 던짐(알림이 답하지 않거나
 *   도중에 멈춰도 5초 뒤 같은 코드 — 답이 끝나든 끊기든 «close» 에서 끝낸다).
 */
export const BOOT_SOURCE = [
  `const h=require("http"),e=process.env,id=e.${JOB_ID_ENV},k=e.${JOB_BOOT_ENV};delete e.${JOB_BOOT_ENV};let n=0;`,
  `const G={host:"${RUNNER_GATEWAY.host}",port:${RUNNER_GATEWAY.port}},u=s=>"/api/agent-jobs/"+encodeURIComponent(id)+"/"+s,`,
  `H={authorization:"Bearer "+k,"content-type":"application/json"};`,
  `if(e.${JOB_PORT_ENV})G.port=+e.${JOB_PORT_ENV};if(e.${JOB_WS_ENV})H["x-lively-workspace"]=e.${JOB_WS_ENV};`,
  `const fail=(s,c,m,x)=>{console.error("lvly-job "+s+": "+c+" "+m);`,
  `const q=h.request({...G,path:u("boot-failed"),method:"POST",headers:H,timeout:5000},r=>{r.resume();r.on("close",()=>process.exit(x))});`,
  `q.on("timeout",()=>q.destroy());q.on("error",()=>process.exit(x));q.end(JSON.stringify({stage:s,status:c,message:String(m).slice(0,300)}))};`,
  `const go=()=>{const q=h.request({...G,path:u("boot"),method:"POST",headers:H},r=>{let b="";r.setEncoding("utf8");r.on("data",d=>b+=d);`,
  `r.on("end",()=>{if(r.statusCode===200){let j;try{j=JSON.parse(b)}catch(x){return fail("boot",200,"응답이 JSON 이 아닙니다",4)}`,
  `try{new Function("job","require",j.code)(j,require)}catch(x){fail("runner",0,x&&x.message,5)}return}`,
  `if(r.statusCode>=500&&++n<30)return void setTimeout(go,1000);`,
  `fail("boot",r.statusCode,b.slice(0,300),3)})});`,
  `q.on("error",x=>{if(++n<30)return void setTimeout(go,500);fail("boot",0,x.message,3)});q.end(e.${JOB_SAY_ENV}||"{}")};go();`,
].join("");

/**
 * (순수) ChatGPT 계정으로 도는 에이전트 실행의 codex 인자(#6696).
 *  · `--dangerously-bypass-approvals-and-sandbox` — 사람이 승인할 자리가 없다(무인). Claude 계정의 실행(claudeJobArgv 의 `--dangerously-skip-permissions`) · 위탁의 codex(node/tasks.ts
 *    HEADLESS)와 같은 범위다(#6830 — 상민 2026-12-24 «자율실행할때도 에이전트가 기본적으로 일반 사용자의 세션 설정 및 권한을 다 가지는게 맞다»).
 *    종전의 `--sandbox workspace-write` 로는 일을 하지 못했다. 실측(2026-12-25, codex-cli 0.180.0 · 이 판과 가짜 모델 서버):
 *     ① 중앙 컴퓨터(gVisor)에서는 샌드박스가 서지 않아 셸 명령이 하나도 돌지 않는다(`bwrap: loopback: Failed RTM_NEWADDR`).
 *     ② 샌드박스와 상관없이, «읽기만» 표시(annotations.readOnlyHint)가 없는 도구는 «interactive approval is unavailable in exec mode» 로 거절된다 — 라이블리의 기본 도구에는 그 표시가 없다.
 *     둘 다 실행은 성공으로 끝난다(모델이 그 답을 읽고 말을 맺는다). 이 인자로는 셸 · 커밋 · 네트워크 · 세 도구가 모두 됐다.
 *  · 셸이 열려도 설정으로 모델 요청의 주소를 바꾸지는 못했다(같은 실측 — 작업 폴더의 .codex/config.toml 을 미리 둔 것, 도는 중에 설정 폴더의 config.toml 을 바꾼 것 둘 다). 셸은 설정 폴더의
 *    로그인 파일을 읽을 수 있다 — 그래서 갱신 자격은 싣지 않고 곧 끝나는 접근 토큰만 둔다(job-bridge.ts codexScheduleEnv).
 */
export function codexScheduleArgv(model: string | null, effort: Effort | null, textOnly = false): string[] {
  // 개인용 리브의 단발 답변은 입력으로 받은 자료만 쓴다. 작업 폴더, 연결 앱, 네트워크 검색을 열지 않는다.
  if (textOnly) return ["codex", "exec", "--json", "--ephemeral", "--skip-git-repo-check",
    "--sandbox", "read-only", "--ignore-rules", "-c", 'web_search="disabled"',
    ...["shell_tool", "unified_exec", "apps", "plugins", "hooks", "image_generation", "multi_agent"]
      .flatMap(key => ["-c", "features." + key + "=false"]),
    "--model", model ?? "gpt-sol", ...(effort ? ["-c", "model_reasoning_effort=" + JSON.stringify(effort)] : []), "-"];
  return ["codex", "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "--model", model ?? "gpt-sol",
    ...(effort ? ["-c", "model_reasoning_effort=" + JSON.stringify(effort)] : []), "-"];
}

/** 부트 응답 — 판 본체가 받는 job 객체(게이트웨이 service.ts 가 만든다). */
export interface RunnerJob {
  codex?: boolean;
  textOnly?: boolean;
  id: number;
  /** 콜백 비밀(Bearer) — 판 메모리에만 있다. */
  secret: string;
  /** 판 본체 소스(RUNNER_SOURCE). */
  code: string;
  /** 하네스 argv — MCP_CONFIG_PLACEHOLDER 는 판이 쓴 MCP 설정 파일 경로로 바뀐다. */
  argv: string[];
  /** 하네스 stdin 으로 넣을 프롬프트. */
  prompt: string;
  /** 하네스에 줄 MCP 설정({mcpServers}) — 없으면 MCP 없이 돈다(--strict-mcp-config). */
  mcp: Record<string, unknown> | null;
  /** 하네스의 시스템 지시(#5082 앱 판 지시 · ai.instructions) — 판이 파일로 써서 SYSTEM_PROMPT_PLACEHOLDER 자리에 넣는다. 없으면 이 칸이 없다. */
  system?: string;
  /**
   * #6667 그 실행의 신원에 배정된 것(스킬 · 서브에이전트 · 커맨드 · 훅) — path 는 skills/<id>/SKILL.md · agents/<id>.md · commands/<id>.md · hooks/<이름>.
   *  컴퓨터를 쓰는 작업은 이 작업만의 플러그인 폴더에(훅 파일은 설정 폴더에), 그 밖은 빈 설정 폴더에 깐다. 사람의 설정 폴더를 쓰는 작업에는 깔지 않는다.
   */
  files?: Array<{ path: string; text: string }>;
  /**
   * #6667 컴퓨터를 쓰는 에이전트(셸 · 파일 · 코드 · 웹) — 하네스를 제 프로세스 묶음으로 띄우고, 끝나면 그 묶음에 남은 것(에이전트가 켜 둔 서버 등)까지 끊는다.
   *  browser 가 있으면 이 컴퓨터에 브라우저가 있을 때만 브라우저 도구를 붙인다(keep = 로그인을 작업 폴더에 남긴다 — 아니면 이 작업만의 빈 자리).
   */
  computer?: { browser?: { keep: boolean } };
  /** 새로 만든 홈에 둘 것(git 자격 등 · path 는 홈 기준 · {{HOME}} 은 홈의 경로) — 컨테이너에서만 쓴다. 노드의 홈은 사람의 것이라 건드리지 않는다. */
  home?: Array<{ path: string; text: string; mode?: number }>;
  /** 하네스에 더 줄 env — 지금은 늘 비어 있다(service.onBoot). API 키 갈래(v2-9)의 프록시 주소·실행 토큰이 들어올 자리다. */
  env: Record<string, string>;
  /** 작업 폴더(컨테이너 경로). */
  cwd: string;
  timeoutMs: number;
  tickMs: number;
  /**
   * #6667 도는 중에 말을 더 받는 작업(대화 실행) — 판이 하네스의 입력을 열어 두고(`--input-format stream-json`), 박동의 답에 실린 말을 넣는다. 하네스가 그 말을 읽으면
   *  다음 박동에 번호를 돌려준다. 한 턴이 끝났는데 더 읽을 말이 없으면 입력을 닫아 끝낸다. 없으면 종전 작업(지시 하나로 끝까지)이다.
   *  실측(2026-12-21, claude 2.1.353): 도구를 부르는 사이 넣은 말은 그 턴 안에서 읽고, 답을 쓰는 사이 넣은 말은 다음 턴이 된다. 읽을 때 같은 uuid 로 되비춘다(isReplay).
   */
  live?: boolean;
  /**
   * #6667 부분 답(live 만) — 하네스가 쓰는 글을 박동에 싣는다(draft: 끝난 답들 + 지금 쓰는 답). min 자가 쌓인 뒤부터 max 자까지, gapMs 마다. asks = 사람에게 묻는 도구 → 그 답에서 «열렸다» 를
   *  읽는 정규식(plan.ts ASK_MARKS). 없으면(옛 게이트웨이) 부분 답을 싣지 않고, 턴의 글은 모두 답이다.
   */
  draft?: { min: number; max: number; gapMs: number; asks: Record<string, string> };
  tailMax: number;
  resultMax: number;
  stderrMax: number;
  /** 도구 호출 단계 — 싣는 최근 단계 수 · 단계 하나의 입력 앞머리 길이(plan.ts STEPS_MAX · STEP_INPUT_MAX). 없으면(옛 게이트웨이) 판의 기본값. */
  stepsMax?: number;
  stepInputMax?: number;
  /**
   * #5101 API 키 작업(과 #5082 도커 실행면의 구독 작업) — 끝에 대화 기록 묶음(설정 폴더 projects/ 아래 파일 전부 · gzip)을 올린다(/transcript · 결과보다
   *  먼저). 그 작업의 빈 설정 폴더(구독 작업은 덮은 projects/)는 끝나면 사라져, 올리지 않으면 그 대화를 이어받을 수 없다. 압축한 크기가 이 값을 넘으면
   *  올리지 않는다. 없으면(그 밖의 구독 작업 — 대화가 홈에 남는다 · 관리자가 보관을 끔) 올리지 않는다.
   */
  transcriptMax?: number;
  /**
   * 대화 기록 묶음을 풀 때 상한(바이트 — 압축 폭탄 막기 · 올리기 전 크기 재기). 게이트웨이가 대화를 묶음으로 잇는 작업에만 싣는다(보관을 꺼도) —
   *  빈 설정 폴더가 없는 작업(#5082 도커 실행면의 구독 작업)이면 «실행면이 projects/ 를 덮었다» 는 약속이라, 판은 그 자리가 덮여 있지 않으면 하네스를
   *  띄우지 않는다.
   */
  transcriptRawMax?: number;
  /** #5101 이어받는 API 키 작업 — 앞 작업의 대화 기록 묶음(conv = 이을 대화 id · gz = gzip 의 base64). 판이 빈 설정 폴더에 되돌려 놓는다. */
  transcript?: { conv: string; gz: string };
  /**
   * #6704 다른 컴퓨터에서 이을 수 있는 실행 — 판이 작업 폴더와 대화를 저장 지점으로 올린다(agent-runtime/run-saves). 하네스를 세우지 않고, 도구가 모두 끝난 사이에 한다.
   *  code = 폴더를 담고 푸는 글(node/workspace-pack 묶음 · base64), loader = 그것을 표준 입력으로 받아 돌리는 글. 판은 따로 띄운 프로세스에서 돌린다.
   *  bring = 하네스를 띄우기 전에 받을 다른 자리의 파일 · arrive = 옮겨 온 실행이다. 다 받고 게이트웨이의 허락을 받아야 띄운다(아니면 못 받은 것은 두고 띄운다) · start = 띄우기 전에 시작 지점을 둔다 · everyMs = 도는 동안 지점을 두는 간격 ·
   *  gate = 바깥에 쓰는 동작의 앞뒤를 게이트웨이에 묻는 문을 연다(kit/hooks/effect-gate — env LVLY_GATE).
   */
  save?: { loader: string; code: string; bring?: Array<Record<string, unknown>>; arrive?: boolean; start?: boolean; everyMs?: number; gate?: boolean };
}

/** 빌린 토큰이 끝나는 때를 판에 알리는 env 이름 — 판이 읽고 지운다(하네스에는 가지 않는다). */
export const TOKEN_UNTIL_ENV = "LVLY_JOB_TOKEN_UNTIL";
export { CARRY_ON, RENEW_BEFORE_MS, REVIVE_MS };

/**
 * ② 본체 — `new Function("job","require", RUNNER_SOURCE)(job, require)` 로 돈다(ES2020 · 노드 내장만).
 *  하는 일: 프롬프트·MCP 설정을 컨테이너 /tmp 의 0700 폴더에 쓰고 → 하네스를 stdin=프롬프트로 띄우고 → stream-json 을 줄마다 읽어
 *  대화 id·마지막 result·진행 꼬리를 모으고 → tickMs 마다 박동(게이트웨이가 cancel 이면 끊는다) → 시간 상한이면 끊고 →
 *  끝나면 (API 키 작업이면 대화 기록을 먼저 올리고 — #5101) 결과를 올리고(못 올리면 다시 — 24번) → 폴더를 지우고 빠진다.
 *  이어받는 API 키 작업이면 하네스를 띄우기 전에 앞 대화 기록을 빈 설정 폴더에 되돌려 놓는다(#5101).
 *  ★ 결과를 올리는 동안에도 박동한다 — 박동을 먼저 멈추면 결과를 다시 보내는 동안 게이트웨이가 침묵(silent_sec)을 듣고, 일을 마친
 *   작업을 «응답 없음» 으로 끊어 결과가 사라진다(격리 리뷰). 결과가 받아들여진 뒤의 박동은 410 이라 해가 없다.
 *  끊기: SIGTERM, 10초 뒤 SIGKILL.
 */
export const RUNNER_SOURCE = String.raw`
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process"), http = require("http");
const J = job;
const GW = { host: "${RUNNER_GATEWAY.host}", port: ${RUNNER_GATEWAY.port} };
// 박스 위 실행면(#5082)만 싣는 둘 — 포트 · 워크스페이스. 없으면 종전 그대로(매니지드는 브로커가 테넌트를 붙인다).
if (process.env.${JOB_PORT_ENV}) GW.port = Number(process.env.${JOB_PORT_ENV});
const WS = process.env.${JOB_WS_ENV} || "";
// raw = { buf, type, headers } 면 JSON 대신 그 바이트를 그대로 보낸다(#5101 대화 기록 — gzip).
function call(kind, body, tries, raw) {
  return new Promise((resolve) => {
    const once = (left) => {
      const data = raw ? raw.buf : JSON.stringify(body);
      const q = http.request({ host: GW.host, port: GW.port, path: "/api/agent-jobs/" + encodeURIComponent(String(J.id)) + "/" + kind, method: "POST",
        headers: Object.assign({ authorization: "Bearer " + J.secret, "content-type": raw ? raw.type : "application/json", "content-length": Buffer.byteLength(data) }, raw ? raw.headers : {}, WS ? { "x-lively-workspace": WS } : {}), timeout: 20000 }, (r) => {
        let b = ""; r.setEncoding("utf8"); r.on("data", (d) => { b += d; });
        r.on("end", () => {
          if (r.statusCode === 200) { try { resolve(JSON.parse(b)); } catch (e) { resolve({}); } return; }
          if (r.statusCode >= 500 && left > 1) { setTimeout(() => once(left - 1), 5000); return; }
          resolve({ gone: r.statusCode === 410, status: r.statusCode });
        });
      });
      q.on("timeout", () => q.destroy(new Error("timeout")));
      q.on("error", () => { if (left > 1) setTimeout(() => once(left - 1), 5000); else resolve(null); });
      q.end(data);
    };
    once(tries);
  });
}
if (process.env.${JOB_DIR_ENV}) {
  if (J.cwd === "${JOB_DIR_PLACEHOLDER}") J.cwd = process.env.${JOB_DIR_ENV};
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-job-"));
fs.chmodSync(dir, 0o700);
// 작업 폴더 — 자리표면 이 작업만의 빈 폴더다. 에이전트의 폴더를 붙이지 못한 자리(그 폴더를 모르는 옛 브로커)면 폴더가 없다 — 그때도 빈 폴더에서 돈다.
if (J.cwd === "${WORK_DIR_PLACEHOLDER}" || (J.computer && !fs.existsSync(J.cwd))) { J.cwd = path.join(dir, "work"); fs.mkdirSync(J.cwd, { mode: 0o700 }); }
const promptPath = path.join(dir, "prompt.txt"), asked0 = J.prompt;
fs.writeFileSync(promptPath, J.prompt, { mode: 0o600 });
// 에이전트의 브라우저(#6667) — 이 컴퓨터에 브라우저와 도구(playwright-mcp)가 있을 때만 붙인다. 사람의 브라우저가 아니라 그 에이전트의 것이다(keep 이면 로그인이 작업 폴더에 남는다).
//  같은 에이전트가 동시에 두 일을 하면 크롬이 profile 하나를 나눠 쓰지 못한다 — 쓰는 중이면 이 작업만의 빈 자리로 연다.
const browserServer = (b) => {
  const has = (p) => { try { return fs.existsSync(p); } catch (e) { return false; } };
  const exe = [process.env.LVLY_BROWSER].filter(Boolean).concat(process.platform === "darwin" ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"] : ["/usr/bin/chromium-headless-shell", "/usr/bin/chromium", "/usr/bin/google-chrome", "/usr/bin/chromium-browser"]).find(has);
  const bin = (n) => String(process.env.PATH || "").split(path.delimiter).map((d) => path.join(d, n)).find(has);
  const cli = bin("playwright-mcp"), npx = cli ? null : bin("npx");
  if (!exe || !(cli || npx)) return null;
  const kept = path.join(J.cwd, ".lively", "browser");
  let busy = true;
  try { fs.readlinkSync(path.join(kept, "SingletonLock")); } catch (e) { busy = false; }
  const args = ["--headless", "--executable-path", exe, "--user-data-dir", b.keep && !busy ? kept : path.join(dir, "browser"), "--output-dir", path.join(dir, "browser-out")].concat(process.platform === "linux" ? ["--no-sandbox"] : []);
  return cli ? { command: cli, args } : { command: npx, args: ["-y", "@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}"].concat(args) };
};
if (J.mcp && J.mcp.mcpServers && J.computer && J.computer.browser) { const b = browserServer(J.computer.browser); if (b) J.mcp.mcpServers.browser = b; }
let mcpPath = null;
if (J.mcp && !J.codex) { mcpPath = path.join(dir, "mcp.json"); fs.writeFileSync(mcpPath, JSON.stringify(J.mcp), { mode: 0o600 }); }
let sysPath = null;
if (J.system) { sysPath = path.join(dir, "system.md"); fs.writeFileSync(sysPath, J.system, { mode: 0o600 }); }
const argv = J.argv.map((a) => (a === "${MCP_CONFIG_PLACEHOLDER}" ? mcpPath : a === "${SYSTEM_PROMPT_PLACEHOLDER}" ? sysPath : a === "${PLUGIN_DIR_PLACEHOLDER}" ? path.join(dir, "kit") : a)).filter((a) => a !== null);
const env = Object.assign({}, process.env, J.env || {});
if (process.env.${JOB_HARNESS_ENV} && argv[0] === "claude") argv.splice(0, 1, ...JSON.parse(process.env.${JOB_HARNESS_ENV}));
if (J.computer) env.LVLY_NODE = process.execPath; // 배정된 훅을 이 판과 같은 node 로 부른다(run-hook-call) — PATH 에 node 가 없는 컴퓨터에서 막는 훅이 소리 없이 꺼지지 않게
// 모델 계정의 토큰은 env 로 물려주지 않는다 — 하네스가 띄우는 셸은 같은 사용자라 프로세스 목록 · /proc 로 하네스의 env 를 읽을 수 있다. 하네스에게만 닿는 파일 번호로 한 번 넘긴다.
//  실측(2026-12-22, claude 2.1.353): 모델 서버에는 그 토큰으로 가고, 셸의 env · ps 에는 보이지 않는다.
//  윈도우의 하네스는 파일 번호로 받지 못한다 — «Not logged in» 으로 끝나, 멀쩡한 계정이 로그인 거절로 적힌다. 거기서만 환경으로 준다.
//   실측 2026-12-29: 하네스가 띄우는 것에는 그 토큰을 물려주지 않는다 — 셸(윈도우 2.1.356 · 리눅스 2.1.358), MCP 서버와 훅(리눅스 2.1.358). 윈도우의 MCP 서버와 훅은 재지 않았다.
const TOKEN_FD = 4;
const seatToken = env.CLAUDE_CODE_OAUTH_TOKEN || null, byFd = !!seatToken && process.platform !== "win32";
// 그 토큰이 끝나는 때(ms · 모르거나 오래가는 토큰이면 0) — 입력을 열어 둔 작업은 끝나기 조금 전에 새 토큰을 받아 바꿔 넣는다(renewal).
let tokenUntil = Number(env.${TOKEN_UNTIL_ENV}) || 0;
delete env.${TOKEN_UNTIL_ENV}; if (J.env) delete J.env.${TOKEN_UNTIL_ENV};
if (byFd) { delete env.CLAUDE_CODE_OAUTH_TOKEN; env.CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR = String(TOKEN_FD); if (J.env) delete J.env.CLAUDE_CODE_OAUTH_TOKEN; }
delete env.${JOB_ID_ENV}; delete env.${JOB_BOOT_ENV}; delete env.${JOB_PORT_ENV}; delete env.${JOB_WS_ENV}; delete env.${JOB_DIR_ENV}; delete env.${JOB_HARNESS_ENV};
// 빈 설정 폴더 자리표(#4488 API 키 실행) — 하네스가 멤버 홈의 로그인을 읽지 않게 이 작업만의 설정 폴더를 만든다. 빈 값은 «그 변수를 지워라» 다.
let cfgDir = null;
for (const k of Object.keys(env)) {
  if (env[k] === "${CONFIG_DIR_PLACEHOLDER}") { const c = path.join(dir, "cfg"); fs.mkdirSync(c, { mode: 0o700 }); env[k] = c; cfgDir = c; }
  else if (env[k] === "" && (J.env || {})[k] === "") delete env[k];
}
let buf = "", events = 0, conv = null, model = null, last = null, errTail = "", stopped = null, tNote = "";
// #5082 도커 실행면의 구독 작업 — 하네스는 그 계정의 설정 폴더를 그대로 쓰고(로그인 파일 · 갱신 잠금을 사람 세션과 나눈다), 그 안의 projects/ 등
//  기록 자리는 실행면이 덮은 이 작업만의 빈 자리다. 게이트웨이가 구독 작업의 대화를 묶음으로 잇는 것(transcriptRawMax)은 그런 실행면뿐이라
//  (service.bundledTranscript · surface.subscriptionTranscripts) — 그 projects/ 로 API 키 작업과 같이 올리고 되돌린다.
//  ★ projects/ 가 따로 붙은 자리(설정 폴더와 다른 장치)가 아니면 하네스를 띄우지 않는다 — 덮인다고 믿은 자리가 그 사람의 진짜 대화 폴더라는 뜻이고,
//   그대로 돌면 작업 AI 가 앞 작업 · 사람 세션의 대화를 읽는다(격리 리뷰). 여기서 던지면 부트가 boot-failed 로 그 까닭을 알리고 작업이 끝난다.
let convCfg = cfgDir;
if (!convCfg && J.transcriptRawMax > 0) {
  const c = env.CLAUDE_CONFIG_DIR || path.join(env.HOME || os.homedir(), ".claude");
  let own = false;
  try { own = fs.statSync(path.join(c, "projects")).dev !== fs.statSync(c).dev; } catch (e) {}
  if (!own) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error("설정 폴더의 대화 자리(projects/)가 이 작업만의 자리로 덮여 있지 않아 하네스를 띄우지 않습니다"); }
  convCfg = c;
}
// #5101 대화 기록 묶음 — 그 빈 설정 폴더의 projects/ 아래 파일 전부(대화 파일 · 큰 도구 결과 파일 <대화>/tool-results/* · 하위 에이전트 대화)를
//  projects/ 기준 상대 경로 그대로 담는다: gzip(JSON {v:1, cfg:<이 작업의 설정 폴더>, files:[{p, d(base64)}]}). 큰 도구 결과는 대화 파일에
//  «<설정 폴더>/projects/…/tool-results/x.txt 에 저장했다» 는 안내문으로만 남는다(collect-run-script 머리말 · 매니지드 실측 2026-10-16) — 그래서 파일까지
//  담고, 되돌릴 때 대화 파일(.jsonl) 속 앞 작업의 설정 폴더 경로를 이 작업의 경로로 바꿔 쓴다(이어받은 AI 가 그 파일을 다시 읽을 수 있게).
//  되돌린 대화 파일은 원래 자리(작업 폴더 이름의 폴더)에 놓인다 — claude 가 --resume <id> 를 그 자리에서 찾는다(다른 폴더에서도 찾지만 그 동작에 기대지 않는다).
const zlib = require("zlib");
const CONV_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEG_RE = /^[A-Za-z0-9._-]{1,200}$/;
const BUNDLE_FILES_MAX = 2000;
const RAW_MAX = J.transcriptRawMax || 67108864;
const projDir = () => path.join(convCfg, "projects");
const safeRel = (rel) => typeof rel === "string" && rel.length < 1024 && rel.split("/").every((s) => SEG_RE.test(s) && s !== "." && s !== "..");
const lay = (root, f, mode) => { const p = path.join(root, f.path); fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 }); fs.writeFileSync(p, String(f.text), { mode }); };
// 컴퓨터를 쓰는 작업은 하네스가 설정 파일을 하나도 읽지 않는다(claudeJobArgv) — 배정된 것은 플러그인 폴더로 준다. 훅의 명령은 설정 폴더의 파일을 가리킨다.
const kitDir = J.argv.includes("${PLUGIN_DIR_PLACEHOLDER}") ? path.join(dir, "kit") : null;
if (kitDir) lay(kitDir, { path: ".claude-plugin/plugin.json", text: JSON.stringify({ name: "lively", version: "1.0.0", description: "이 에이전트에 배정된 것" }) }, 0o600);
if (cfgDir && Array.isArray(J.files)) for (const f of J.files) if (f && safeRel(f.path)) lay(kitDir && !f.path.startsWith("hooks/") ? kitDir : cfgDir, f, 0o600);
// 코덱스는 격리된 작업 폴더의 설정만 읽는다. 갱신 자격은 없고 실행 인자와 자식 환경에는 로그인 값을 싣지 않는다.
let setupError = "";
if (J.codex) {
  try {
    const servers = J.mcp && J.mcp.mcpServers, live = servers && servers.lively, auth = J.env.LVLY_JOB_CODEX_AUTH;
    if (!cfgDir || !auth) throw Error();
    if (J.textOnly) {
      if (J.computer || J.mcp || J.files?.length || !argv.includes("read-only") || !argv.includes("features.shell_tool=false")) throw Error();
    } else if (!live?.headers?.Authorization) throw Error();
    const q = JSON.stringify;
    const config = ['cli_auth_credentials_store = "file"', 'forced_login_method = "chatgpt"',
      'developer_instructions = ' + q(J.system || ""),
      //  계정 주인이 ChatGPT 에 연결한 앱을 끈다 — 계정은 빌려도 그 사람의 앱(지메일 · 노션 …)은 이 실행에 보이지 않는다(#6745). 에이전트의 도구는 라이블리가 준 것뿐이다.
      '[features]', 'apps = false', 'plugins = false'];
    if (!J.textOnly) {
      config.push('[mcp_servers.lively]', 'required = true', 'url = ' + q(live.url),
        '[mcp_servers.lively.http_headers]', 'Authorization = ' + q(live.headers.Authorization));
      if (live.headers["x-lively-workspace"]) config.push('"x-lively-workspace" = ' + q(live.headers["x-lively-workspace"]));
      if (servers.browser) config.push('[mcp_servers.browser]', 'command = ' + q(servers.browser.command), 'args = ' + q(servers.browser.args));
    }
    lay(cfgDir, {path:"config.toml", text:config.join("\n") + "\n"}, 0o600);
    lay(cfgDir, {path:"auth.json", text:auth}, 0o600);
  } catch (_) { setupError = "코덱스의 실행 계정과 도구를 준비하지 못했습니다"; }
  delete env.LVLY_JOB_CODEX_AUTH;
  if (J.env) delete J.env.LVLY_JOB_CODEX_AUTH;
  // 모델은 띄우기 직전에 이 자리의 코덱스에게 물어 정한다(node/model-line.ts).
  const at = argv.indexOf("--model"), m = ${MODEL_LINE_JS};
  if (at > 0 && !setupError) { model = m.newestModel(argv[at + 1], m.listModels(cp, [argv[0]], ${JSON.stringify(MODEL_LIST.codex)}, { cwd: J.cwd, env })) || null; argv.splice(at, 2, ...(model ? ["--model", model] : [])); }
}
if (J.computer && !process.env.${JOB_DIR_ENV} && Array.isArray(J.home)) for (const f of J.home) if (f && safeRel(f.path)) lay(os.homedir(), { path: f.path, text: String(f.text).replaceAll("{{HOME}}", os.homedir()) }, f.mode === 0o644 ? 0o644 : 0o600);
// 하네스가 대화를 두는 폴더 이름 — 작업 폴더의 글자 · 숫자 밖을 - 로 바꾼 것. 앞 구간과 작업 폴더가 다르면(빈 홈으로 바뀌었다) 되돌린 대화를 지금 폴더의 이름으로 옮겨 놓는다.
const projName = (() => { let c = J.cwd; try { c = fs.realpathSync(J.cwd); } catch (e) {} return c.replace(/[^a-zA-Z0-9]/g, "-"); })();
const listProjectFiles = () => {
  const out = [];
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (e.isFile() && safeRel(r)) out.push(r);
      if (out.length > BUNDLE_FILES_MAX) throw new Error("파일이 너무 많다(" + BUNDLE_FILES_MAX + " 초과)");
    }
  };
  walk(projDir(), "");
  return out;
};
if (convCfg && J.transcript && CONV_RE.test(String(J.transcript.conv))) {
  try {
    const b = JSON.parse(zlib.gunzipSync(Buffer.from(String(J.transcript.gz), "base64"), { maxOutputLength: RAW_MAX }).toString("utf8"));
    if (!b || b.v !== 1) throw new Error("묶음 형식(v " + String(JSON.stringify(b && b.v)).slice(0, 40) + ")을 모른다");
    const from = typeof b.cfg === "string" && b.cfg.length > 1 ? b.cfg : null, inJson = (s) => JSON.stringify(s).slice(1, -1);
    const files = Array.isArray(b.files) ? b.files.slice(0, BUNDLE_FILES_MAX) : [];
    const main = files.map((f) => String((f && f.p) || "")).find((p) => p.endsWith("/" + J.transcript.conv + ".jsonl")), was = main && main.split("/").length === 2 ? main.split("/")[0] : null;
    const rename = !!(J.computer && was && was !== projName && SEG_RE.test(projName));
    if (rename) for (const f of files) if (f && String(f.p).startsWith(was + "/")) f.p = projName + String(f.p).slice(was.length);
    //  대화 속의 경로도 이 자리의 것으로 — 앞 자리가 다른 컴퓨터면 폴더 이름과 구분자(윈도우는 JSON 안에서 역빗금 두 개)까지 다르다.
    const here = (text) => text.split(inJson(from)).map((t, i) => {
      const m = i ? /^(?:(?:\\\\|\/)[A-Za-z0-9._-]*)+/.exec(t) : null;   // JSON 안에서 구분자는 역빗금 두 개다 — 하나는 줄바꿈 같은 표시다
      if (!m) return (i ? inJson(from) : "") + t;
      const rel = m[0].split(/\\|\//).filter(Boolean);
      if (rename && rel[0] === "projects" && rel[1] === was) rel[1] = projName;
      return inJson(path.join(convCfg, ...rel) + (/(?:\\|\/)$/.test(m[0]) ? path.sep : "")) + t.slice(m[0].length);
    }).join("");
    //  전부 아니면 없음 — 먼저 다 바꿔 세고(경로를 바꿔 쓰면 늘 수 있다 · 짧은 앞 경로) 상한 안일 때만 쓴다. 반쯤 놓인 대화(큰 결과 파일 없이)로 잇지 않는다.
    const put = [];
    let found = false, written = 0;
    for (const f of files) {
      if (!f || !safeRel(f.p)) continue;
      let data = Buffer.from(String(f.d || ""), "base64");
      if (from && f.p.endsWith(".jsonl")) data = Buffer.from(here(data.toString("utf8")), "utf8");
      if ((written += data.length) > RAW_MAX) throw new Error("되돌릴 크기가 상한(" + RAW_MAX + ")을 넘는다");
      put.push([f.p, data]);
      if (f.p.endsWith("/" + J.transcript.conv + ".jsonl")) found = true;
    }
    for (const [p, data] of put) {
      const dest = path.join(projDir(), p);
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      fs.writeFileSync(dest, data, { mode: 0o600 });
    }
    if (!found) tNote += "transcript restore: 그 대화 파일이 묶음에 없다\n";
  } catch (e) {
    tNote += "transcript restore: " + (e && e.message) + "\n";
    //  쓰다가 실패했어도(디스크 가득 · 이름 겹침) 반쯤 놓인 것을 남기지 않는다 — 이 작업만의 자리(빈 설정 폴더 · 덮은 tmpfs)라 projects/ 안을
    //   비워도 된다. 자리 자체는 남긴다(덮은 자리는 지울 수 없다).
    try { for (const n of fs.readdirSync(projDir())) fs.rmSync(path.join(projDir(), n), { recursive: true, force: true }); } catch (e2) {}
  }
}
// #5101 끝난 대화를 올린다(API 키 작업 — 빈 설정 폴더는 끝나면 지운다). 결과보다 먼저 — 결과가 곧바로 같은 대화를 잇는 작업(형식 재시도)을 낳을 수 있다.
//  읽기 전에 크기부터 잰다 — 너무 큰 기록을 메모리에 올리다 판이 죽으면 결과까지 잃는다(base64 · JSON 을 더해도 풀린 상한 안이어야 한다).
//  못 올리면(되돌리지 못한 것도) 그 까닭을 결과 보고의 transcript_note 칸에 싣는다 — 게이트웨이가 작업 번호와 함께 경고 로그로 남긴다. 나중에 이어받기가
//   «기록이 없습니다» 로 거절될 때 어느 상한이었는지 그 작업으로 찾는다(격리 리뷰). stderr_tail 에 섞지 않는다 — 실패 글은 그 끝 세 줄을 쓴다.
const skipTranscript = (why) => { tNote = (tNote + "transcript skipped: " + why + "\n").slice(-4000); return false; };
// #6704 저장 지점의 기록 — 부른 도구의 결과가 모두 적힌 데까지만 자른다. 하네스는 조금 늦게 적고, 그 사이 다음 말을 쓰기 시작한다. 끝난 도구의 결과나 이번에 건넨 첫 말이 아직 없으면 null(이어받은 자리는 그 말을 이미 읽은 것으로 안다 — 앞 대화의 말이 있다고 넘기면 잃는다).
//  whole = 하네스가 스스로 끝났다(마지막 답까지 온전하다). 아니면 쓰다 만 답은 뺀다 — 이어받은 자리에서 새로 쓴다.
const settled = (file, whole) => {
  const lines = fs.readFileSync(file, "utf8").split("\n").slice(0, -1), done = steps.filter((s) => s.id && s.ended_at && !s.sub).at(-1), open = new Set();
  let cut = 0, seen = !done, told = false;
  for (let i = 0; i < lines.length; i++) {
    let e; try { e = JSON.parse(lines[i]); } catch (x) { break; }
    if (e && e.type === "user" && !e.isSidechain && !e.isMeta && e.message && (!firstSay || lines[i].includes(firstSay))) told = true;
    if (e && !e.isSidechain && e.message && Array.isArray(e.message.content)) for (const c of e.message.content) {
      if (c && c.type === "tool_use") open.add(c.id);
      else if (c && c.type === "tool_result") { open.delete(c.tool_use_id); if (done && c.tool_use_id === done.id) seen = true; }
    }
    if (!open.size && (whole || !e || e.type !== "assistant")) cut = i + 1;
  }
  return seen && told && cut ? lines.slice(0, cut).join("\n") + "\n" : null;
};
const talkFile = () => { const r = CONV_RE.test(conv || "") && listProjectFiles().find((x) => x.endsWith("/" + conv + ".jsonl")); return r ? path.join(projDir(), r) : null; };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const settledTalk = async (whole) => {
  for (let i = 0; i < 8; i++) { const f = talkFile(), t = f && settled(f, whole); if (t) return t; await nap(200); }
  skipTranscript("대화가 아직 다 적히지 않았다");
  return null;
};
const saveTranscript = async (point, talk) => {
  if (!convCfg || !conv || !CONV_RE.test(conv) || !(J.transcriptMax > 0)) return false;
  let gz = null;
  try {
    const files = listProjectFiles();
    const main = files.find((r) => r.endsWith("/" + conv + ".jsonl"));
    if (!main) return skipTranscript("대화 파일(" + conv + ".jsonl)이 없다");
    let total = 0;
    for (const r of files) total += fs.statSync(path.join(projDir(), r)).size;
    if (total > RAW_MAX * 0.7) return skipTranscript("풀린 크기 " + total + " > " + Math.floor(RAW_MAX * 0.7));
    const bundle = { v: 1, cfg: convCfg, files: files.map((r) => ({ p: r, d: (talk && r === main ? Buffer.from(talk, "utf8") : fs.readFileSync(path.join(projDir(), r))).toString("base64") })) };
    gz = zlib.gzipSync(Buffer.from(JSON.stringify(bundle), "utf8"));
  } catch (e) { return skipTranscript(String(e && e.message)); }
  if (gz.length > J.transcriptMax) return skipTranscript("압축 " + gz.length + " > " + J.transcriptMax);
  const r = await call(point ? "point" : "transcript", null, 3, { buf: gz, type: "application/gzip",
    headers: Object.assign({ "x-lively-conversation": conv }, point ? { "x-lively-point": Buffer.from(JSON.stringify(point)).toString("base64") } : {}) });
  if (!r || r.status) tNote += "transcript upload: " + (r ? r.status : "연결 실패") + "\n";
  else if (r.stored === false) tNote += "transcript upload: 새로 받지 않았다(이미 받았거나 받을 일이 없다고 답함)\n";
  return !!r && !r.status && r.stored !== false;
};
const tail = [];
const pushTail = (s) => { tail.push(String(s).slice(0, 2000)); let n = tail.reduce((a, x) => a + x.length + 1, 0); while (tail.length > 1 && n > J.tailMax) { n -= tail.shift().length + 1; } };
// 도구 호출 단계 — tool_use 를 본 때 시작, 같은 id 의 tool_result 를 본 때 끝(하네스가 줄을 내는 대로 읽으므로 그 사이가 곧 호출에 걸린 시간이다).
//  이름 · 입력 앞머리 · 시각 · 오류만 싣는다(도구 결과 글은 싣지 않는다). 최근 STEPS_MAX 개만 — 넘치면 오래된 것부터 버린다. 박동 · 결과에 함께 보낸다.
const STEPS_MAX = J.stepsMax > 0 ? J.stepsMax : 200, STEP_INPUT_MAX = J.stepInputMax > 0 ? J.stepInputMax : 160;
const steps = [], stepById = new Map();
const preview = (v) => { let t = ""; try { t = typeof v === "string" ? v : JSON.stringify(v); } catch (e) {} return String(t == null ? "" : t).slice(0, STEP_INPUT_MAX); };
let uses = 0;
const onToolUse = (c, sub) => {
  const st = { id: typeof c.id === "string" ? c.id : null, name: String(c.name || "?").slice(0, 120), input: preview(c.input), started_at: new Date().toISOString(), ended_at: null, is_error: false };
  if (sub) Object.defineProperty(st, "sub", { value: true });   // 하위 에이전트의 것 — 대화 파일이 따로다. 보고에는 싣지 않는다
  uses++;
  steps.push(st);
  if (st.id) stepById.set(st.id, st);
  while (steps.length > STEPS_MAX) { const old = steps.shift(); if (old.id) stepById.delete(old.id); }
};
const onToolResult = (c) => {
  const st = typeof c.tool_use_id === "string" ? stepById.get(c.tool_use_id) : null;
  if (!st || st.ended_at) return;
  st.ended_at = new Date().toISOString();
  st.is_error = c.is_error === true;
};
// 코덱스 단일 회차. 중간 답과 완료를 구분하고 도구 입력, 출력 원문은 작업 기록에 남기지 않는다.
let codexText = "", codexFailure = "";
const onCodexEvent = (e) => {
  const i = e && e.item;
  if (e.type === "error" || e.type === "turn.failed") {
    const message = String(e.error?.message || e.message || "");
    if (/usage_limit_reached|hit your .*limit|usage limit|quota exceeded/i.test(message)) codexFailure = "ChatGPT 사용 한도 초과";
    if (/unauthorized|invalid[_ ]token|authentication failed|login required/i.test(message)) codexFailure = "AI 연결 필요 — ChatGPT";
    if (/to use codex with your chatgpt plan/i.test(message)) codexFailure = message.slice(0, 300);   // 구독이 없다는 말은 그대로 넘긴다 — 게이트웨이가 로그인과 가른다(plan.PLAN_FAIL_RE)
  }
  if (e.type === "turn.completed") {
    last = { result: codexText, is_error: false, usage: e.usage, num_turns: 1 };
  } else if (e.type === "turn.failed") {
    last = { result: codexFailure || "코덱스 실행을 마치지 못했습니다", is_error: true };
  } else if (i && e.type === "item.completed" && i.type === "agent_message" && typeof i.text === "string") {
    codexText = i.text.slice(0, J.resultMax);
  } else if (i && ["command_execution", "file_change", "mcp_tool_call", "web_search"].includes(i.type)) {
    if (e.type === "item.started") onToolUse({ id: i.id, name: i.tool || i.type, input: "" });
    if (e.type === "item.completed") onToolResult({ tool_use_id: i.id, is_error: i.status === "failed" || !!i.exit_code });
  }
};
const onLine = (line) => {
  if (!line.trim()) return;
  events++;
  let ev; try { ev = JSON.parse(line); } catch (e) { if (!J.codex) pushTail(line); return; }
  if (J.codex) { if (ev) onCodexEvent(ev); return; }
  if (ev && ev.type === "stream_event") { if (!ev.parent_tool_use_id) onPartial(ev.event); return; }
  if (ev && ev.type === "system" && ev.subtype === "init") { if (typeof ev.session_id === "string") conv = ev.session_id; if (typeof ev.model === "string") model = ev.model; }
  // 모델이 토큰을 거절했다 — 하네스가 다시 해 보는 몇 초 안에 새 토큰을 넣는다. 도는 박동을 기다리지 않는다.
  if (LIVE && seatToken && ev && ev.type === "system" && ev.error_status === 401) { deniedAt = Date.now(); if (!refused) { refused = true; beat(1); } }
  if (ev && ev.type === "result") { last = ev; if (typeof ev.session_id === "string") conv = ev.session_id; if (LIVE) onTurnEnd(ev); }
  if (LIVE && ev && ev.type === "user" && ev.isReplay === true && said.has(ev.uuid)) {
    const x = said.get(ev.uuid); readIds.push(x); readLog.push({ id: x, uuid: ev.uuid }); said.delete(ev.uuid);
    if (between) { between = false; if (D && answers.length && !beating) beat(1); }
  }
  if (ev && ev.type === "assistant" && ev.message && Array.isArray(ev.message.content)) {
    for (const c of ev.message.content) {
      if (c && c.type === "text" && c.text) pushTail(c.text);
      else if (c && c.type === "tool_use") { pushTail("▸ " + c.name); onToolUse(c, !!ev.parent_tool_use_id); }
    }
  }
  if (ev && ev.type === "user" && ev.message && Array.isArray(ev.message.content)) {
    for (const c of ev.message.content) if (c && c.type === "tool_result") { onToolResult(c); onAsked(c); }
    boundary();
  }
};
let child;
// #6667 도는 중에 말을 더 받는 작업 — 넣은 말은 하네스가 되비출 때(isReplay) 읽은 것이다. 넣었지만 못 읽고 끝나면 번호를 돌려주지 않는다(게이트웨이가 다음 구간에 싣는다).
const LIVE = J.live === true;
const said = new Map(), answers = [];
let readIds = [], closing = false, firstSay = "";
const readLog = [];
// #6667 부분 답 — cur = 지금 쓰는 글 · out = 그 글을 싣기 시작했다 · kept = 이 턴에서 이미 실은 앞 글(도구를 부르기 전에 쓴 긴 글) · asked = 이 턴에 물음이 열렸다(끝 글은 답이 아니다).
const D = LIVE && J.draft ? J.draft : null;
//  between = 턴이 끝나고 다음 턴이 아직 시작하지 않았다 — 그대로 끝나면 전문이 곧 가므로 그 사이엔 싣지 않는다(같은 답을 두 번 보이지 않게). 다음 턴이 시작하면 끝난 답을 곧바로 싣는다.
let cur = "", out = false, kept = [], asked = false, between = false, beating = 0, beatAt = 0;
const dropCur = () => { if (out && cur.trim()) kept.push(cur.trim()); cur = ""; out = false; };
const onPartial = (e) => {
  if (!D || !e) return;
  if (e.type === "message_start") { cur = ""; out = false; }
  // 한 메시지에 글 덩이가 둘이면 하네스는 마지막 것을 답으로 친다 — 앞 덩이는 따로 센다.
  else if (e.type === "content_block_start" && e.content_block && e.content_block.type === "text") dropCur();
  else if (e.type === "content_block_delta" && e.delta && e.delta.type === "text_delta" && typeof e.delta.text === "string") {
    cur += e.delta.text;
    if (!out && !asked && cur.trim().length >= D.min) out = true;
    if (out && !beating && Date.now() - beatAt >= D.gapMs) beat(1);
  } else if (e.type === "message_delta" && e.delta && e.delta.stop_reason === "tool_use") dropCur();
};
const onAsked = (c) => {
  const st = D && c.is_error !== true ? stepById.get(c.tool_use_id) : null, mark = st && (D.asks[st.name] || (/^mcp__lively__/.test(st.name) ? D.asks["mcp__lively__*"] : null));
  if (!mark) return;
  const text = typeof c.content === "string" ? c.content : Array.isArray(c.content) ? c.content.map((x) => (x && typeof x.text === "string" ? x.text : "")).join("\n") : "";
  if (new RegExp(mark).test(text)) asked = true;
};
// 지금까지의 답 — 끝난 답들과, 싣기 시작한 이 턴의 글. 쓰는 중인 글은 낱말이 끝난 데까지만 싣는다(끝난 답의 앞머리와 같게 앞뒤 빈칸을 뗀다).
const soFar = () => {
  const t = cur.trimStart(), now = out ? kept.concat([t.slice(0, Math.max(0, t.search(/\s\S*$/))).trim()]) : kept;
  const all = answers.concat([now.filter(Boolean).join("\n\n")]).filter(Boolean);
  return all.join("").length <= D.max ? all : [];
};
const say = (text, id) => {
  const u = require("crypto").randomUUID();
  if (id != null) said.set(u, id); else firstSay = u;
  child.stdin.write(JSON.stringify({ type: "user", uuid: u, message: { role: "user", content: String(text) } }) + "\n");
};
// #6704 저장 지점 — 이 일을 다른 컴퓨터에서 이을 수 있게, 도구가 모두 끝난 사이에 대화와 작업 폴더를 중앙에 둔다. 연결이 끊기면 중앙이 마지막 지점에서 잇고, 옮길 때도 거기서 옮긴다.
//  대화를 먼저 떠 두고 폴더를 담는다. 그동안 부른 다음 도구는 시작하기 직전에 붙들어 둔다(hold — kit 의 훅이 문에 묻는다). 담는 데 오래 걸리면 그만큼 뜸하게 한다.
let V = J.save || null, saving = null, savedAt = Date.now(), savedUses = 0, gap = V ? V.everyMs || 0 : 0, leave = false, over = false, holding = null, slipped = false, why = null;
const HOLD_MS = 12000, openTool = () => steps.some((s) => !s.ended_at);
const held = async (fn) => { let free; holding = new Promise((r) => { free = r; }); slipped = false; try { return await fn(); } finally { holding = null; free(); } };
const pack = (input, ms) => new Promise((resolve) => {
  let out = "";
  const p = cp.spawn(process.execPath, ["-e", V.loader], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true }), late = ms ? setTimeout(() => { p.kill(); resolve({ ok: false, code: "timeout" }); }, ms) : null;
  p.on("error", (e) => resolve({ ok: false, code: String(e && e.code) })); p.stdin.on("error", () => {});
  p.stdout.setEncoding("utf8"); p.stdout.on("data", (d) => { out += d; });
  p.on("close", () => { clearTimeout(late); let v = { ok: false, code: "no-answer" }; try { v = JSON.parse(out); } catch (e) {} resolve(v); });
  p.stdin.write(JSON.stringify({ code: V.code, input: Object.assign({ root: J.cwd, cwd: "" }, input) }) + "\n");
});
const packNow = async (ms) => {
  const b = await call("save", { step: "open" }, 2);
  if (!b || !b.push) return null;
  const r = await pack(Object.assign({ op: "push" }, b.push), ms);
  why = r.ok ? null : { code: r.code, path: r.path || null };
  return r.ok ? r.digest : void skipTranscript("작업 폴더를 담지 못했다(" + r.code + (r.path ? " " + r.path : "") + ")") || null;
};
// 게이트웨이가 확답할 때까지 묻는다(닿지 않거나 again 이면 다시). gone 이면 이 작업은 이미 남의 것이다.
const settle = async (ask) => {
  for (let i = 1; !over; i++) {
    const r = await call("save", ask, 1);
    if (r && (r.gone === true || (r.status >= 400 && r.status < 500))) { over = true; return null; }
    if (r && !r.status && r.again !== true) return r;
    await nap(Math.min(i * 1000, 5000));
  }
  return null;
};
// 아직 아무 일도 하지 않았다 — 여기서 끊기면 처음부터 다시 하면 된다. 게이트웨이의 답을 듣기 전에는 하네스를 띄우지 않는다: 그사이 다른 자리에서 이미 잇고 있을 수 있다.
const saveStart = async () => { const files = await packNow(30000); await settle({ step: "start", files }); savedAt = Date.now(); };
const saveTalk = async (last) => {
  const began = Date.now(), seen = uses;
  const point = await held(async () => {
    const talk = await settledTalk(last && !stopped), files = talk && (await packNow(0));
    return files && (last || (V.gate ? !slipped : uses === seen && !openTool())) ? { talk, files } : null;
  });
  //  하네스가 되비춘 말이라도 이 기록에 아직 없으면 읽지 않은 것이다 — 이어받은 자리에 다시 전한다. 하네스는 말의 번호를 대화의 줄에 그대로 남긴다. 줄을 서기만 한 기록(queue-operation)은 세지 않는다.
  const said1 = point ? point.talk.split("\n").filter((l) => /"type":"(user|attachment)"/.test(l) && !/^\{"type":"queue-operation"/.test(l)) : [], read = readLog.filter((x) => said1.some((l) => l.includes(x.uuid))).map((x) => x.id);
  const ok = !!point && (await saveTranscript({ files: point.files, read, last }, point.talk));
  savedAt = Date.now(); gap = Math.max(V.everyMs || 0, (savedAt - began) * 10);
  if (ok) savedUses = seen;
  return ok;
};
// 옮기기로 했다 — 끝난 도구의 결과까지 적힌 것을 보고 하네스를 멈춘다. 멈추는 순간 다음 도구가 이미 시작했으면 그것이 끝난 다음에 한다.
const depart = () => held(async () => {
  const seen = uses, began = () => uses !== seen || openTool() || closing || stopped;
  if (!(await settledTalk(false)) || began()) return;
  if (GROUP) { killGroup("SIGSTOP"); await nap(150); }
  if (began()) { if (GROUP) killGroup("SIGCONT"); return; }
  stopped = "moved"; killGroup("SIGKILL");
});
const boundary = () => {
  if (!V || saving || closing || stopped || !conv || openTool()) return;
  if (!leave && !(V.everyMs && uses !== savedUses && Date.now() - savedAt >= gap)) return;
  saving = (leave ? depart() : saveTalk(false)).catch(() => {}).then(() => { saving = null; });
};
const endInput = () => { if (!closing) { closing = true; try { child.stdin.end(); } catch (e) {} } };
// #6745 빌린 접근 토큰은 몇 시간짜리다. 중앙이 새로 받으면 앞 토큰은 시간이 남아 있어도 그 자리에서 끊긴다(실측 2026-12-23, 실제 계정 — 남은 시간 4분에서 «OAuth token revoked»).
//  같은 계정으로 도는 다른 실행이나 그 사람의 세션이 갱신해도 끊기므로, 도는 실행은 언제든 거절당할 수 있다.
//  · 끝나기 조금 전과 거절당한 순간(401)에 새 토큰을 청해 하네스의 입력으로 바꿔 넣는다. 하네스는 다음 요청부터 그것을 쓴다. 토큰은 셸의 env · 파일에 남지 않는다.
//  · 하네스는 거절당하면 2초쯤 다시 해 본다(claude 2.1.353). 그 안에 오면 그대로 이어지고, 늦어 턴이 실패했으면 하네스를 닫지 않고 기다렸다가 같은 대화를 잇는다(revive).
let refused = false, askedAt = 0, deniedAt = 0, nowToken = seatToken, again = 0, gone = false, waiting = false, revived = 0;
const wantsToken = () => LIVE && child && !!seatToken && !closing && (refused || (tokenUntil > 0 && Date.now() > tokenUntil - ${RENEW_BEFORE_MS})) && Date.now() - askedAt >= (refused ? 1000 : 20000);
const beat = async (tries) => {
  const read = readIds.slice(), draft = D && !between ? soFar() : [], renew = wantsToken();
  beating++; beatAt = Date.now(); if (renew) askedAt = Date.now();
  const r = await call("tick", Object.assign({ events, tail: tail.join("\n"), conversation_id: conv, model, steps }, LIVE && child ? { live: true, read, ...(refused ? { hold: true } : {}) } : {}, draft.length ? { draft } : {}, renew ? { renew: true } : {}), tries);
  beating--;
  if (renew && r && r.token_gone === true) gone = true;
  if (renew && r && typeof r.token === "string" && r.token && !closing) {
    tokenUntil = Number(r.token_until) || 0;
    if (r.token === nowToken) again++;   // 거절당한 그 토큰이다 — 중앙에도 새것이 아직 없다
    else {
      child.stdin.write(JSON.stringify({ type: "update_environment_variables", variables: { CLAUDE_CODE_OAUTH_TOKEN: r.token } }) + "\n");
      nowToken = r.token; refused = false; again = 0;
    }
  }
  if (r && !r.status) readIds = readIds.filter((x) => !read.includes(x));
  if (r && r.leave === true) { leave = true; V = V || r.save || null; boundary(); }
  if (r && (r.cancel === true || r.gone === true)) { over = true; kill("canceled"); }
  else if (LIVE && !closing && r && Array.isArray(r.inputs)) for (const x of r.inputs) say(x.text, x.id);
  return r;
};
// 토큰이 끊겨 실패한 턴을 이어 갈 수 있나 — 새 토큰이 이미 왔거나 곧 오면 된다. 다른 까닭의 실패(한도 …) · 줄 토큰이 없다는 답 · 같은 토큰만 되풀이하는 답이면 아니다.
const revive = async (said) => {
  if (!seatToken || closing || stopped || revived >= 5 || Date.now() - deniedAt > 5000 || !/authenticat|oauth|\/login/i.test(String(said || ""))) return false;
  const by = Date.now() + ${REVIVE_MS}; again = 0;
  while (refused && !closing && !stopped && !gone && again < 4 && Date.now() < by) { await new Promise((ok) => setTimeout(ok, 1000)); if (refused) await beat(1); }
  if (refused || closing || stopped) return false;
  revived++; return true;
};
// 한 턴이 끝났다 — 넣은 말이 남았으면 하네스가 곧 그 턴을 돈다. 없으면 곧바로 한 번 더 묻고, 더 넣을 말이 없으면 입력을 닫는다.
const onTurnEnd = async (ev) => {
  if (ev.is_error === true) {
    if (waiting) return;   // 기다리는 사이 넣어 둔 말의 턴도 실패했다 — 새 토큰이 오면 함께 잇는다
    waiting = true; const ok = await revive(ev.result); waiting = false;
    if (!ok) return endInput();
    cur = ""; out = false; return say(${JSON.stringify(CARRY_ON)});   // 이미 보인 앞 글(kept)은 그대로 둔다 — 같은 턴을 잇는 것이다
  }
  const quiet = asked, seen = kept;
  cur = ""; out = false; kept = []; asked = false; between = true;
  const a = seen.concat(!quiet && typeof ev.result === "string" ? [ev.result.trim()] : []).filter(Boolean).join("\n\n");
  if (a) answers.push(a);
  if (said.size) return;
  await beat(2);
  if (!said.size) endInput();
};
// 컴퓨터를 쓰는 에이전트는 셸로 다른 프로그램을 켜 둘 수 있다 — 제 묶음으로 띄워, 멈출 때와 끝날 때 묶음째 끊는다.
//  셸이 띄운 것은 저마다 새 묶음이라 묶음 끊기가 닿지 않는다 — 이 작업의 표식을 물려받은 것(맥은 그 묶음까지)을 찾아 끊는다. 표식이 없는 것은 건드리지 않는다(사람의 프로그램일 수 있다).
const GROUP = !!J.computer && process.platform !== "win32", MARK = "LVLY_JOB_MARK=" + require("crypto").randomUUID();
if (GROUP) env.LVLY_JOB_MARK = MARK.slice(MARK.indexOf("=") + 1);
const killGroup = (sig) => { try {
  if (GROUP) process.kill(-child.pid, sig);
  else if (J.computer) cp.execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 10000 });   // 윈도우에는 묶음도 끊는 신호도 없다
  else child.kill(sig);
} catch (e) {} };
const killStrays = () => {
  const hit = (pid) => { try { process.kill(pid, "SIGKILL"); } catch (e) {} };
  try {
    if (process.platform === "linux") {
      for (const p of fs.readdirSync("/proc")) if (/^[0-9]+$/.test(p) && Number(p) !== process.pid) { let e = ""; try { e = fs.readFileSync("/proc/" + p + "/environ", "latin1"); } catch (x) {} if (e.includes(MARK)) hit(Number(p)); }
    } else {
      const rows = cp.execFileSync("/bin/ps", ["eww", "-axo", "pgid=,command="], { encoding: "utf8", maxBuffer: 1 << 27, timeout: 10000 }).split("\n");
      for (const g of new Set(rows.filter((l) => l.includes(MARK)).map((l) => Number(l.trim().split(" ")[0])))) if (g > 1) hit(-g);
    }
  } catch (e) {}
};
const start = () => {
  try {
    if (setupError) throw Error(setupError);
    if (over) throw Error("그 사이 끝난 작업입니다");
    if (J.prompt !== asked0) fs.writeFileSync(promptPath, J.prompt, { mode: 0o600 });
    const stdio = [LIVE ? "pipe" : fs.openSync(promptPath, "r"), "pipe", "pipe"];
    if (byFd) { stdio.push("ignore"); stdio.push("pipe"); }
    child = cp.spawn(argv[0], argv.slice(1), { cwd: J.cwd, env, stdio, detached: GROUP, windowsHide: true });
    if (byFd) { child.stdio[TOKEN_FD].on("error", () => {}); child.stdio[TOKEN_FD].end(seatToken); }
  } catch (e) {
    errTail = "spawn: " + (e && e.message);
  }
  if (!child) return void finish(127, null);
  if (LIVE) { child.stdin.on("error", () => {}); say(J.prompt); }
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); onLine(line); } });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { if (J.codex) return; errTail = (errTail + d).slice(-J.stderrMax); });
  child.on("error", (e) => { errTail += "\nspawn: " + (e && e.message); });
  child.on("close", (code, signal) => { finish(code, signal); });
};
// 판이 밖에서 끊긴다(노드의 kill-session — 컨테이너가 없어 함께 사라지지 않는다) — 하네스와 그것이 켜 둔 것까지 거두고 끝난다. 보고는 하지 않는다(게이트웨이가 끊은 것이다).
if (J.computer) for (const s of ["SIGHUP", "SIGTERM"]) process.on(s, () => { if (child) { killGroup("SIGKILL"); if (GROUP) killStrays(); } try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} process.exit(1); });
const kill = (why) => {
  if (!child) { over = true; stopped = stopped || why; }   // 아직 띄우지 않았다 — 띄우지 않고 끝낸다
  if (stopped || !child) return;
  stopped = why;
  killGroup("SIGTERM");
  setTimeout(() => killGroup("SIGKILL"), 10000).unref();
};
const finish = async (code, signal) => {
  clearTimeout(deadline);
  if (buf.trim()) { onLine(buf); buf = ""; }
  if (J.codex && !last) last = { result: setupError || codexFailure || "코덱스에서 완료 응답을 받지 못했습니다", is_error: true };
  if (stopped === "moved" && !last) last = { result: "", is_error: false };
  const r = last ? {
    text: LIVE && last.is_error !== true && answers.length ? answers.join("\n\n").slice(0, J.resultMax) : typeof last.result === "string" ? last.result.slice(0, J.resultMax) : null,
    // 답이 아주 길면(text 와 두 벌이 본문 상한을 넘는다) 나눈 것은 싣지 않는다 — 이어 붙인 text 하나로 간다.
    //  오류로 끝나도 그 전에 다 쓴 답은 싣는다 — 계정이 막혀 다른 구독으로 이어 갈 때 그 답을 잃지 않게.
    ...(LIVE && answers.join("").length * 2 <= J.resultMax ? { answers } : {}),
    is_error: last.is_error === true, subtype: typeof last.subtype === "string" ? last.subtype : null,
    num_turns: typeof last.num_turns === "number" ? last.num_turns : null,
    duration_ms: typeof last.duration_ms === "number" ? last.duration_ms : null,
    cost_usd: typeof last.total_cost_usd === "number" ? last.total_cost_usd : null,
    usage: last.usage && typeof last.usage === "object" ? last.usage : null,
  } : null;
  if (GROUP && child) { killGroup("SIGKILL"); killStrays(); }
  if (saving) await saving;
  if (!J.codex && !(V && child && (await saveTalk(true).catch(() => false)))) await saveTranscript();
  const report = { exit_code: code, signal: signal || null, stopped, conversation_id: conv, model, result: r, stderr_tail: errTail.slice(-J.stderrMax), tail: tail.join("\n"), transcript_note: tNote ? tNote.slice(-1000) : null, steps, ...(LIVE ? { read: readIds } : {}) };
  const told = await call("result", report, 24);
  //  #6704 옮기기로 한 실행인데 저장 지점이 없다 — 지금 담아 올리고 다시 알린다.
  if (told && told.status === "save" && told.save) { V = told.save; await saveTalk(true).catch(() => false); await call("result", Object.assign(report, { tried: true, why }), 24); }
  clearInterval(ticker);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  process.exit(0);
};
const deadline = setTimeout(() => kill("timeout"), J.timeoutMs);
const ticker = setInterval(() => { beat(1); boundary(); }, J.tickMs);
// #6704 옮겨 온 실행 — 앞 자리의 파일을 다 받고 게이트웨이가 «여기서부터 이 자리의 실행이다» 라고 해야 하네스를 띄운다. 받지 못했으면 시작하지 않는다(게이트웨이가 다른 자리로 돌린다).
const prepare = async () => {
  if (V.gate) await new Promise((ok) => {
    const key = require("crypto").randomUUID(), g = http.createServer((q, r) => {
      let b = ""; q.setEncoding("utf8"); q.on("data", (d) => { if (b.length < 65536) b += d; });
      q.on("end", async () => {
        let v = null;
        try {
          const ask = q.url === "/" + key ? JSON.parse(b) : null;
          if (ask && ask.phase === "hold") { if (holding) await Promise.race([holding, nap(HOLD_MS).then(() => { slipped = true; })]); v = { go: !stopped }; }
          else if (ask) v = await call("effect", ask, 1);
        } catch (e) {}
        r.writeHead(v && !v.status ? 200 : 503); r.end(JSON.stringify(v));
      });
    });
    g.listen(0, "127.0.0.1", () => { env.LVLY_GATE = "http://127.0.0.1:" + g.address().port + "/" + key; ok(); });
  });
  const asides = [];
  let bad = null;
  for (const b of V.bring || []) {
    const r = await pack(Object.assign({ op: "pull", session: "agent", clones: {} }, b));
    if (!r.ok) { tNote += "bring: " + r.code + (r.path ? " " + r.path : "") + "\n"; if (V.arrive) { bad = r; break; } }
    else if (r.aside && r.aside.length) asides.push({ folder: b.aside, files: r.aside, branches: r.branches, at: r.at });
  }
  if (V.arrive || asides.length) {
    const a = await settle({ step: "ready", ok: !bad, start: V.start === true, code: bad ? bad.code : null, path: bad ? bad.path : null, asides });
    if (V.arrive && (!a || a.ok !== true)) { setupError = "앞에서 하던 파일을 이 컴퓨터로 가져오지 못했습니다" + (bad ? "(" + bad.code + ")" : ""); return; }
    if (a && a.say) J.prompt += "\n\n" + a.say;
  }
  if (V.start) await saveStart();
};
if (V) prepare().catch((e) => { tNote += "prepare: " + (e && e.message) + "\n"; }).then(start);
else start();
`;

/** 하네스 모델 이름 모양 — 별칭(sonnet·opus·haiku)이나 전체 id. `-` 로 시작하면 플래그로 읽히므로 막는다. */
export const MODEL_RE = /^[a-z0-9][a-z0-9.\-\[\]]{1,63}$/i;

/**
 * 하네스의 생각 깊이(`claude -p --effort <level>`)가 받는 값 — 실측(2026-11-02, claude 2.1.316 `claude --help`: low, medium, high, xhigh, max).
 *  앱 AI 실행이 받는 값(capabilities/ai-runs 의 effort)과 판이 하네스에 넘기는 값이 이 한 목록이다. 사람 세션 폼 · 위탁의 화이트리스트가 쓰는
 *  claude 하네스 카탈로그(terminal/catalog.ts 의 --effort 선택지)와 같은 다섯 값이다 — 하네스가 값을 늘려 한쪽만 고치면 ai-runs/effort-wiring.test EI0 가 잡는다.
 */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORT_LEVELS)[number];
/** (순수) 하네스가 받는 effort 값인가 — 목록 밖의 글(플래그처럼 보이는 것 포함)이 하네스 인자에 들어가지 않게. */
export const isEffort = (v: unknown): v is Effort => typeof v === "string" && (EFFORT_LEVELS as readonly string[]).includes(v);

/**
 * (순수) 작업용 claude 인자.
 *  · `-p` + stream-json — 진행을 줄마다 읽고 마지막 result 이벤트로 답을 받는다(위탁 HEADLESS 표와 같은 규약).
 *  · `--dangerously-skip-permissions` — 사람이 승인할 자리가 없다(무인).
 *  · `--settings {"disableAllHooks":true}` — 멤버 홈의 키트 훅(맥락 주입·기록 게이트·대화 매핑 보고)을 끈다. 켜 두면 Stop 훅이 무인 실행을
 *    한 턴 더 끌고 가고, 대화 매핑 훅이 엉뚱한 세션을 덮는다. 실측(2026-10-16, claude 2.1.301): 끄면 hook 이벤트 0 · 켜면 4.
 *  · `--strict-mcp-config` — 멤버가 등록한 MCP 서버를 싣지 않는다. 라이블리 MCP 는 작업용 토큰(앱 작업이면 앱 토큰)으로만 붙인다.
 *  · 대화를 남긴다(--no-session-persistence 를 쓰지 않는다) — 같은 대화를 이어받는 작업(--resume)이 그 기록을 읽는다.
 *  · #5082 앱 판 지시(system) — 게이트웨이가 «부른 사람의 판» 에서 읽은 지시 파일을 시스템 지시로 싣고(파일 — 명령줄에 글이 남지 않게),
 *    작업 폴더(앱 데이터 폴더 — 구성원 · 작업 AI 가 고칠 수 있다)의 CLAUDE.md · .claude/(skills · agents · commands · settings)는 읽지 않는다
 *    (`--setting-sources user`). 실측(2026-10-29, claude 2.1.312): 제한이 없으면 작업 폴더의 CLAUDE.md · 스킬이 요청에 실리고, user 만 주면
 *    둘 다 빠지며, 지시 파일은 system 에 실린다(격리 리뷰: settings · agents · commands 도 빠진다).
 *    ⚠ user(실행 계정 홈의 ~/.claude)는 그대로 읽는다 — 구독 실행이면 그 구성원의 홈이라 같은 계정으로 도는 작업 AI 가 거기에 쓸 수 있다.
 *     «지시는 판으로만 바뀐다» 는 앱 폴더에 대한 보장이다. API 키 · 홈 없는 실행은 빈 설정 폴더라 user 도 비어 있다.
 *     #5081 공용 시트 실행은 그 홈을 구성원 모두가 함께 쓴다 — 한 사람의 작업 AI 가 쓴 글이 다른 사람의 작업에 읽힐 수 있다(#5123 공용 시트 홈 격리).
 *  · 이어받기는 늘 갈라서 잇는다(`--fork-session` · #5101) — 앞 작업의 대화 파일은 그대로 두고 새 대화 id 로 이어 쓴다. 같은 대화를 잇는 작업이 둘 겹쳐도
 *    한 파일에 같이 쓰지 않고, 앞 실행에서 몇 번이든 다시 갈라 이을 수 있다(실측 2026-10-29 · claude 2.1.312: 새 id · 앞 파일 내용 그대로 ·
 *    요청에 앞 대화가 다 실림 — 빈 설정 폴더에 되돌려 놓은 기록에서도 같다).
 *  · 앱이 «라이블리 MCP 만» 으로 선언한 작업(mcpOnly — 매니페스트 ai.mcp_only)은 내장 도구를 끄고 MCP 는 그대로 싣는다(`--tools ""` + `--mcp-config`).
 *    `--dangerously-skip-permissions` 로 도는 판은 실행 계정이 읽을 수 있는 박스의 다른 폴더(다른 프로젝트 · 앱)까지 읽고 셸을 돌린다 — 앱 토큰으로 좁힌
 *    도구만 쓰게 해야 하는 앱(예: 정답지가 같은 박스에 있는 질의응답 앱)은 이 길밖에 없다. 실측(2026-10-30, claude 2.1.314): init 이벤트 tools 가
 *    MCP 도구만(mcp__t__ping) · 그 도구는 그대로 불린다.
 *    작업 폴더 설정도 읽지 않는다(`--setting-sources user` — 지시가 없어도). 도구를 꺼도 작업 폴더의 .claude/settings*.json 은 셸 명령을 돌릴 수 있다
 *    (apiKeyHelper 등 — 실측 2026-10-30, claude 2.1.314: tools [] 인데 그 명령이 돌고, user 만 주면 돌지 않는다). 앱 폴더는 구성원 · 작업 AI 가 고칠 수 있다.
 *    ⚠ 위 앱 판 지시의 ⚠ 와 같이 user(실행 계정 홈의 ~/.claude)는 그대로 읽는다 — 그 계정으로 도는 다른 작업(도구가 열린 작업)이 그 settings 에
 *     apiKeyHelper 를 심으면 이 작업도 그 명령을 돌린다. «MCP 만» 은 이 작업의 AI 를 막는 것이지, 같은 계정의 다른 작업이 남긴 설정까지 막지는 않는다.
 *  · #6667 skills(대화 실행의 신원에 배정된 스킬이 깔렸다) — 내장 도구 가운데 스킬 도구 하나만 켠다(`--tools Skill`). 스킬 본문의 셸 끼워넣기(!`…`)와 하네스에 딸려 온 스킬(설정 고치기 · 코드 리뷰 … — 여기서는 못 쓰는데 요청마다 6천 자가 실린다)은 끈다.
 *    실측(2026-12-21, claude 2.1.353): 설명이 요청에 실리고, 부르면 본문이 오고, 그 자리의 셸 명령은 돌지 않는다.
 *  · #6667 computer(등록 에이전트가 제 홈에서 돈다 — 상민 2026-12-22 «대화세션이랑 똑같이») — 내장 도구를 모두 열고 COMPUTER_DENIED 만 뺀다. 스킬의 셸 끼워넣기 · 하네스에 딸려 온 스킬도 대화 세션과 같게 둔다.
 *  · #6666 search(라이블리 도구가 많은 작업 — TOOL_SEARCH_MIN) — 도구 찾기(ToolSearch)를 함께 켠다. 하네스가 도구의 정의를 이름만 싣고, 쓸 때 불러온다(alwaysLoad 를 단 도구는 처음부터 실린다).
 *    실측(2026-12-21, claude 2.1.353 · 도구 153개): 요청에 실리는 도구 정의가 13만 6천 자에서 8천 자로 준다. 기본 주소로 부르든 우리 프록시로 부르든 같다. 작업이 닿는 도구는 그대로다. 내장 도구를 끄지 않은 작업은 하네스가 기본으로 켜 두므로 따로 켜지 않는다.
 *  · effort(앱 AI 실행이 준 생각 깊이 — `--effort <level>`)는 준 작업에만 싣는다. 안 주면 인자가 없다(하네스 · 실행 계정의 기본 그대로).
 *    같은 에이전트를 깊이만 바꿔 재 보는 앱(정책 질의응답의 high · xhigh · max 비교)이 이 인자로 잰다 — 빠지면 모든 판이 기본 깊이로 돌아 비교가 거짓이 된다.
 *    단발(bare)도 싣는다 — 구독 단발도 작업 컨테이너의 하네스로 돈다. 값은 EFFORT_LEVELS 중 하나만(모델 이름과 같은 까닭 — 접수가 이미 거르지만 여기서 한 번 더).
 */
/** 라이블리 도구가 이만큼 넘게 열린 작업은 도구 찾기를 켠다 — 그 아래는 정의를 다 싣는 종전 그대로다. */
export const TOOL_SEARCH_MIN = 100;
/**
 * 컴퓨터를 쓰는 에이전트에게 열지 않는 내장 도구 — 사람이 앞에 있는 세션의 것이다(묻기 · 계획 모드 · 나중에 깨우기 · 다른 세션에 말 걸기 · 클라우드 작업).
 *  묻기는 conversation_ask, 나중에 할 일은 그 에이전트의 정해 둔 업무로 한다. 노드에서 도는 실행이 그 컴퓨터에 열린 사람의 세션에 말을 걸지 못하게도 한다.
 */
export const COMPUTER_DENIED: readonly string[] = ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode", "ScheduleWakeup", "CronCreate", "CronDelete", "CronList", "RemoteTrigger", "PushNotification", "SendMessage", "ListAgents",
  "EnterWorktree", "ExitWorktree", "ReportFindings", "SendToProject", "SendToProjectContext"];
export function claudeJobArgv(o: {
  model?: string | null; effort?: string | null; resume?: string | null; mcp: boolean; bare?: boolean; system?: boolean; mcpOnly?: boolean;
  /** 웍스 안내만 추가할 때는 기존 작업 폴더의 설정 출처를 바꾸지 않는다. */
  guideOnly?: boolean; live?: boolean; skills?: boolean; search?: boolean;
  /**
   * #6667 컴퓨터를 쓰는 에이전트 — 내장 도구를 열고, 배정된 훅(hooks — settings 의 hooks 칸)을 돌린다.
   *  하네스가 설정 파일을 하나도 읽지 않는다(`--setting-sources ""`). 셸이 있는 실행은 설정 파일을 고칠 수 있고, 하네스는 고친 것을 도는 중에도 따른다.
   *   실측(2026-12-22, claude 2.1.353 · 가짜 모델 서버 — #6666 · #6667): ① 작업 폴더에 남은 .claude/settings.json 의 env.ANTHROPIC_BASE_URL 로 다음 실행의 모델 요청이 **계정의 토큰과 함께** 다른 주소로 갔다
   *   ② 출처를 user 로 좁혀도, 도는 중에 셸이 그 구간의 설정 폴더에 같은 것(또는 HTTPS_PROXY)을 적으면 그다음 요청부터 갔다 ③ 출처를 비우면 둘 다 가지 않는다(settings · settings.local · .claude.json · 작업 폴더 · 홈).
   *   그래서 배정된 스킬 · 서브에이전트 · 커맨드는 이 작업만의 플러그인 폴더로 준다(`--plugin-dir` — 이름 앞에 `lively:` 가 붙는다). 훅은 `--settings` 로 주므로 그대로 돈다.
   */
  computer?: { hooks?: Record<string, unknown> | null } | null;
}): string[] {
  if (o.model && !MODEL_RE.test(o.model)) throw new Error(`모델 이름 형식 밖: ${JSON.stringify(o.model)}`);
  if (o.effort && !isEffort(o.effort)) throw new Error(`effort 값 형식 밖: ${JSON.stringify(o.effort)} — ${EFFORT_LEVELS.join(" · ")} 중 하나`);
  return [
    "claude", "-p", "--output-format", "stream-json", "--verbose", "--dangerously-skip-permissions",
    "--settings", JSON.stringify(o.computer ? (o.computer.hooks ? { disableAllHooks: false, hooks: o.computer.hooks } : { disableAllHooks: true })
      : { disableAllHooks: true, ...(o.skills ? { disableSkillShellExecution: true, disableBundledSkills: true } : {}) }),
    "--strict-mcp-config",
    //  #4488 단발 — 도구 없이 글만(`--tools ""` = 내장 도구 전부 끔 · 실측 2026-10-16 claude 2.1.301: init 이벤트 tools []). 파일 · 셸에 닿지 않는다.
    //  MCP 만 쓰는 작업도 같은 인자다 — 단발과 달리 아래 --mcp-config 는 남는다.
    ...(o.computer ? ["--disallowedTools", COMPUTER_DENIED.join(",")] : o.bare || o.mcpOnly ? ["--tools", o.bare ? "" : [...(o.skills ? ["Skill"] : []), ...(o.search ? ["ToolSearch"] : [])].join(",")] : []),
    ...(o.mcp ? ["--mcp-config", MCP_CONFIG_PLACEHOLDER] : []),
    ...(o.system ? ["--append-system-prompt-file", SYSTEM_PROMPT_PLACEHOLDER] : []),
    ...(o.computer ? ["--setting-sources", "", ...(o.skills ? ["--plugin-dir", PLUGIN_DIR_PLACEHOLDER] : [])] : (o.system && !o.guideOnly) || o.mcpOnly ? ["--setting-sources", "user"] : []),
    ...(o.model ? ["--model", o.model] : []),
    ...(o.effort ? ["--effort", o.effort] : []),
    ...(o.resume ? ["--resume", o.resume, "--fork-session"] : []),
    //  #6667 도는 중에 말을 더 받는 작업(RunnerJob.live) — 입력을 줄마다 읽고, 읽은 말을 되비춘다. 쓰는 글을 쓰는 대로 낸다(부분 답).
    ...(o.live ? ["--input-format", "stream-json", "--replay-user-messages", "--include-partial-messages"] : []),
  ];
}
