// ───────────────────────────────────────────────────────────────────────────
// org_hook 소스 (event=Stop, harness=all) — 관리탭 ▸ 커스텀 훅으로 등록. (#905 C3 up-sync)
//  ⚠ 키트 번들 파일 아님. run-custom.mjs 가 매 턴 끝에 게이트웨이에서 fetch 해 임시 .mjs(ESM)로 실행한다.
//  하는 일: 마커 sync="both" 인 프로젝트 폴더에서, **턴 중에 로컬에서 바뀐 공유문서를 게이트웨이로 올린다**(↑up).
//   여태 공유폴더는 중앙→멤버 **단방향**이었다(pull only). 멤버가 로컬에서 문서를 고치면 아무 데도 안 갔다.
//  불변식: 훅 실패로 세션을 막지 않는다(무조건 exit 0). stdout 은 아래 ⑥ 의 «막기» 한 줄 말고는 쓰지 않는다(부수효과만) —
//   Stop 이 아닌 판(PostToolUse·UserPromptSubmit·SessionStart)의 stdout 은 러너가 맥락으로 싣기 때문이다.
//
//  ── 안전 설계 (이 훅은 **팀 공유문서를 지우고 덮을 수 있다** — 그래서 규칙이 전부다) ──
//   ① **sync="both" 일 때만 동작한다.** none/pull/미명시는 즉시 종료 = 기존 설치 전원 무영향(옵트인).
//   ② **서버가 우리 기준선 이후로 바뀐 파일은 절대 안 건드린다.** 기준선 = 마커의 last_pull(= 우리가 **전량 수렴**한
//      마지막 서버 스냅샷. pull 훅이 전량 확보 때만 올린다 — 그래서 "s.mtime <= last_pull ⟹ 우리가 그 버전을
//      갖고 있다"가 성립한다). 서버 mtime > last_pull 이면 남이 고친 것 → 덮으면 **남의 작업이 사라진다**.
//      → 충돌로 기록만 하고 건너뛴다. "모르면 안 건드린다".
//   ③ **삭제는 원장(.lively/sync-ledger.json)에 있는 것만 전파한다.** '로컬에 없음'은 **지웠음**과 **애초에 안
//      받았음**(예산초과·개별실패·나중에 서버에 생김)을 구분하지 못한다 — 구분 없이 지우면 **못 받은 남의 파일을
//      지운다**. 원장(=pull 이 실제로 받아 적은 것)에 있고, 서버가 그때 그대로일 때만 지운다.
//   ④ **판정 근거가 하나라도 불완전하면 통째로 포기한다.** 서버 매니페스트가 상한에 잘렸거나(truncated) 로컬
//      walk 가 잘렸으면 '없음'이 '안 보임'과 구분되지 않는다 → 삭제 전파 중단 + 신규 판정도 보류.
//   ⑤ 대상은 **문서뿐** — 숨김(. 시작)·git 레포 서브트리는 제외한다(코드는 git 이 수렴시킨다. 서버
//      manifestFiles 의 isGitRepoRoot 제외와 동형).
//   ⑥ **답에 적어 준 파일은 서버에 올라가 있어야 한다**(#5952 — Stop 판, 마지막 답을 주는 하네스에서만).
//      사람은 AI 가 답에 적은 경로를 곧 누르고, 그 경로는 서버의 파일을 연다. ④ 로 보류했거나 더미 폴더로 뺀 파일이어도
//      답에 적혔으면 **그 경로 하나를 서버에 직접 물어(HEAD — 있나 · 크기 · 시각)** 그 상태로 같은 판정을 한다: 없으면 올리고,
//      있으면 «같은 판 / 로컬만 바뀜(올림) / 남도 고침(충돌)» 을 가른다 — ④ 가 막으려던 «안 보이는 남의 최신본을 덮기» 는
//      직접 물으면 생기지 않는다. 지금 내용이 끝내 서버에 없는 것(크기 상한 · 충돌 · 실패 · 확인 못 함)은 턴을 한 번 붙잡아
//      (decision:block) AI 가 «눌러도 안 열린다(또는 다른 판이 열린다)» 를 사람에게 사실대로 말하게 한다. 이미 한 번 이어 간
//      턴(stop_hook_active)은 안 붙잡는다. 충돌 판정(②③)은 뒤집지 않는다 — 답에 적혔다고 남의 작업을 덮거나 남의 삭제를
//      되살리지 않는다.
// lively-hook-idle-env: LVLY_STORAGE_LOCALITY=colocated — 저장소가 같은 중앙 세션에선 올릴 것이 없어 러너가 띄우지 않는다(#6822)
// ───────────────────────────────────────────────────────────────────────────
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

// #1750 — 세션 소속 신호: 게이트웨이가 x-lively-session(→ 세션 정본 gw_session_map)·x-lively-workspace 로
//  이 세션의 워크스페이스 컨텍스트를 되찾는다. 안 실으면 primary 로 간주되므로(폴백) secondary 세션의
//  훅 호출이 조용히 primary 데이터를 읽고 쓴다 — dev '다온' 실측이 정확히 그 사고다.
const SCOPE_HDRS = {
  ...(String(process.env.LIVELY_SESSION_ID || "").trim() ? { "x-lively-session": String(process.env.LIVELY_SESSION_ID).trim() } : {}),
  ...(String(process.env.LVLY_TENANT_SLUG || "").trim() ? { "x-lively-workspace": String(process.env.LVLY_TENANT_SLUG).trim() } : {}),
};


// ⏱ 시간 예산 — 이 훅은 run-custom.mjs 가 `execFileSync(..., {timeout, killSignal:"SIGKILL"})` 로 돌린다.
//  **SIGKILL 되면 정리 코드가 아예 안 돌아 sync-up.json 을 못 쓴다** = 충돌이 있어도 사용자에게 보일 유일한
//  표면이 통째로 사라진다. 그래서 죽기 전에 **우리가 먼저 멈춰** 기록을 남긴다.
//  상한은 run-custom 이 알려준다(LIVELY_HOOK_TIMEOUT_MS = 그 훅의 timeout_sec). 하드코딩하면 관리탭에서
//  timeout_sec 을 줄이는 순간 조용히 어긋난다. 구 run-custom(미전달)이면 시드 등록값 15s 로 가정.
//  70% 지점에서 네트워크를 끊고 남은 30% 로 기록한다. run-custom 은 훅들을 **순차** 실행하므로 여기서 시간을
//  다 쓰면 같은 Stop 의 다른 커스텀 훅이 굶는다 — 넉넉히 잡으면 안 되는 이유이기도 하다.
const HOOK_TIMEOUT_MS = Number(process.env.LIVELY_HOOK_TIMEOUT_MS) > 0
  ? Number(process.env.LIVELY_HOOK_TIMEOUT_MS)   // 🔴 하한을 깔면 안 된다 — run-custom 은 timeout_sec 을 1s 까지 허용하므로
  : 15_000;                                      //  하한(예: 2s)이 실제 킬(1s)보다 뒤에 오면 '먼저 멈춘다'가 정확히 깨진다

const DEADLINE_MS = Math.floor(HOOK_TIMEOUT_MS * 0.7);
const SLOW_WALK_MS = 15;            // 이 시간을 넘게 걷는 폴더면 PostToolUse 판은 자기제한을 켠다(#3787)
const REST_MS = 30 * 60_000;         // 로컬이 그대로인 동안 도구 · 지시 판이 쉬는 상한(#6793) — 턴 끝 판은 쉬지 않고 매번 서버와 대조한다
const REST_MAX_PATHS = 400;         // 이보다 많은 폴더는 쉬는 표를 남기지 않는다(러너가 파일마다 확인한다)
// 할 일이 없다는 표(#6793 — 읽는 쪽 규칙은 kit/hooks/hook-skip.mjs ②) — «이 이벤트들에서 · ms 동안 · 이 파일들이 이대로면» 러너가 이 훅을 띄우지 않는다.
//  자리(LIVELY_HOOK_IDLE_FILE)는 러너가 준다. 안 주면(옛 러너 · 막는 이벤트) 아무것도 적지 않는다 = 종전처럼 늘 뜬다.
const idle = (events, ms, paths = []) => {
  const file = String(process.env.LIVELY_HOOK_IDLE_FILE || "").trim();
  if (!file) return;
  const at = Date.now(), tmp = `${file}.${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try { fs.writeFileSync(tmp, JSON.stringify({ at, until: at + ms, events, paths }), { mode: 0o600 }); fs.renameSync(tmp, file); }
  catch { try { fs.rmSync(tmp, { force: true }); } catch { /* 표가 안 남으면 다음에 또 뜰 뿐이다 */ } }
};
const SLOW_MIN_INTERVAL_MS = 5000;  // 그때의 최소 간격 — 놓친 변경은 Stop 판이 쓸어담는다
const REQ_TIMEOUT_MS = 8000;  // 개별 요청 상한(남은 예산과 min 을 취한다 — 마지막 요청이 데드라인을 넘기지 못하게)
const MAX_PUSH = 200;     // 한 턴에 **올릴** 파일 상한(폭주 방어). walk 상한과 별개다 — 아래 MAX_WALK 주석 참조.
const MAX_DELETE = 50;    // 한 턴에 **지울** 파일 상한. 업로드보다 훨씬 보수적인 이유: 잘못 올린 건 충돌로 남거나
//  덮이지만 **삭제는 되돌릴 수 없다**. 로컬에서 큰 폴더가 실수로 날아간 경우 시간예산만으로는 수백 건이 나갈 수 있다.
//  남은 건 다음 턴에 나가므로 진짜 대량삭제도 결국 전파된다 — 사람이 알아챌 시간이 생길 뿐이다.
const MAX_WALK = 5000;    // 로컬 walk 상한 = 서버 manifestFiles 의 MANIFEST_FILE_CAP 과 동수.
//  🔴 walk 상한을 업로드 상한(200)으로 같이 묶으면 안 된다: walk 가 잘리면 **실재하는 로컬 파일이 '없음'으로
//   보이고**, 그게 곧 삭제 전파의 근거가 된다(문서 300개짜리 폴더에서 100개가 서버에서 지워진다). walk 는 stat 만
//   하므로 싸다 — 끝까지 본다. 비싼 건 업로드뿐이라 거기만 200 으로 막는다.
const BULK_DIR_MIN = 1000;  // 폴더 전체가 MAX_WALK 를 넘을 때, 바로 아래 파일이 이만큼 이상인 폴더를 «더미» 로 보고 뺀다(localFiles 주석).
const MAX_SCAN = 200_000;   // 더미를 가려내려고 **이름만** 훑는 상한(stat 없음). 이것도 넘는 폴더는 종전처럼 잘린 것으로 본다.
// 크기(2026-12-22, 원준 «훨씬 늘려. 저런 제약이 존재해야 할 이유가 없어») — 종전엔 25MiB 를 넘는 파일을 아예 올리지 않았다.
//  그 선은 서버의 것이 아니었다(서버 올리기 상한은 1GB — project-routes MAX_UPLOAD, 스트리밍). 이 훅이 턴을 붙잡고 도는
//  시간(요청 하나 8초 · 훅 전체 15초의 70%) 안에 못 끝낼 크기를 막던 것이다. 그래서 둘로 나눈다:
//   · INLINE_MAX_BYTES 까지 — 종전대로 훅 안에서 올린다(턴이 그 시간만큼 기다린다).
//   · 그보다 크고 BIG_MAX_BYTES 까지 — **분리된 프로세스가 뒤에서** 올린다(아래 «큰 파일»). 턴은 기다리지 않는다
//     (답에 적은 큰 파일만, 남은 시간 동안 끝나기를 기다려 본다).
//  BIG_MAX_BYTES 는 서버 상한과 같다 — 넘으면 서버가 413 으로 거절하므로 보내지 않는다. 서버 상한을 바꾼 설치는
//  LIVELY_PUSH_BIG_MAX_BYTES 로 맞춘다.
const INLINE_MAX_BYTES = 25 * 1024 * 1024;
const BIG_MAX_BYTES = Number(process.env.LIVELY_PUSH_BIG_MAX_BYTES) > 0 ? Number(process.env.LIVELY_PUSH_BIG_MAX_BYTES) : 1024 * 1024 * 1024;
const BG_HARD_MS = 30 * 60_000;      // 뒤에서 올리는 판 하나의 수명 — 넘으면 남은 파일은 다음 턴이 다시 넘긴다
const BG_MIN_BPS = 256 * 1024;       // 파일 하나의 제한 시간 = 60초 + 크기 ÷ 이 속도(1GiB ≈ 69분 → 수명에 먼저 걸린다)
const BG_HEAD_MS = 15_000;           // 올리기 직전에 서버 상태를 다시 묻는 요청의 제한 시간
const BG_REC = "push-bg.json";       // .lively/ 밑 — 뒤에서 올리는 판의 진행 기록(끝나도 남긴다)
const BG_LOCK = "push-bg.lock";      // 그 판의 잠금 — 만들기(wx)로만 잡고 끝나면 지운다. 기록과 따로 둔다(기록은 남기 때문에 잠금 노릇을 못 한다)
const BG_TRIES = "push-bg-tries.json";   // 같은 판(크기:시각)을 몇 번 올리지 못했나 — BG_MAX_TRIES 번이면 그 판은 더 넘기지 않는다
const BG_MAX_TRIES = 3;
const BG_WAIT_MAX_BYTES = 256 * 1024 * 1024;   // 답에 적은 큰 파일이 이보다 크면 끝나기를 기다리지 않는다(남은 몇 초 안에 못 끝낸다)
const BG_START_MS = 3000;            // 띄운 판이 이 안에 기록을 쓰지 않으면 시작하지 못한 것으로 본다
const BG_SELF_TAG = "lively-push-bg-";
const mib = (n) => (n / 1048576).toFixed(1) + "MiB";
const ANSWER_MAX = 20;          // 한 턴의 답에서 챙기는 파일 수 상한(⑥) — 파일마다 서버 왕복이 붙는다
const ANSWER_LINE_MAX = 400;    // 답 글에서 경로 하나로 읽는 길이 상한(그 줄의 나머지)
const STDIN_MAX = 2_000_000;    // 훅 입력 상한 — Stop 판은 마지막 답 글이 실려 온다(file-link-guard 와 같은 값)

// ── 프로젝트 폴더·동기화 모드 해석(#3787) — **서버가 권위, 마커는 캐시**. ──
//  종전엔 로컬 마커(.lively/project.json)가 권위였고, 마커에 sync 가 없으면 경로 모양 추측
//  (livelyOwnedDir: 조부모가 'lively' 인가)으로 폴백했다. 그런데 노드(멤버 노트북)의 프로젝트 폴더는
//  `<shared root>/project/<id>` 라 그 추측이 **항상 거짓**이었고, 마커를 쓰는 유일한 노드측 writer
//  (writeProvisionMarker)는 **레포 프로비저닝 때만** 돌면서 sync 를 안 썼다. 그래서 pull·pull-turn·push
//  셋이 전부 같은 관문에서 죽어 있었다 — 로컬 세션은 공유폴더를 영영 못 받고, 만든 것도 못 올렸다.
//  (#3787 실측: 웹 컴포저에 붙여넣은 스크린샷이 세션에 안 가서 AI 가 근처 다른 파일을 읽고 세 번 연속 오답)
//
//  왜 서버로 옮기는 게 안전한가: 「권위를 서버로 옮기면 오프라인에서 fail-open」 이 마커 설계의 근거였는데,
//  이 훅들은 **어차피 매니페스트 fetch 에 실패하면 즉시 return** 한다. 덮어쓰기·업로드는 전부 네트워크를
//  전제하므로 네트워크가 없으면 게이트가 뭐라 답하든 아무 일도 안 일어난다 — 새 실패모드가 없다.
//
//  해석 순서: ① 서버(execution_session → project_folder_binding) ② 마커 캐시(서버가 저술한 값만) ③ 없으면 no-op.
//  ⚠ **cwd 에서 위로 마커를 찾아 올라가지 않는다.** 그 탐색이 `lively init` 이후 사용자 폴더를 삼킬 수 있던
//   원래 위험원이었다. 이제 대상은 서버가 지목한 한 곳뿐이다.
const SYNC_MODES = ["none", "pull", "both"];
const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 이 노드의 공유 워크스페이스 루트 — 노드 에이전트 roots() 와 **같은 계산**이어야 한다(다르면 엉뚱한 자리에 쏟는다). */
function sharedRoot() {
  return process.env.TERMINAL_ROOT_SHARED || path.join(os.homedir(), "workspace");
}

/** 실행 세션 id — project-agents-inject 와 **같은 규약**(그 훅이 이미 프로덕션에서 이 축으로 돌고 있다). */
function executionSessionId(input, env = process.env) {
  const direct = String(env.LIVELY_SESSION_ID || "").trim();
  if (direct && SID_RE.test(direct)) return direct;
  const native = String((input && (input.session_id || input.sessionId)) || "").trim();
  const harness = String(env.LIVELY_HARNESS || "claude").trim().toLowerCase();
  if (native && harness === "codex" && SID_RE.test(`codex-${native}`)) return `codex-${native}`;
  if (native && harness === "cursor" && SID_RE.test(`cursor-${native}`)) return `cursor-${native}`;   // #4927 cursor-adapter
  if (native && harness === "claude" && SID_RE.test(`claude-${native}`)) return `claude-${native}`;
  const codex = String(env.CODEX_THREAD_ID || env.CODEX_SESSION_ID || "").trim();
  if (codex && SID_RE.test(`codex-${codex}`)) return `codex-${codex}`;
  const claude = String(env.CLAUDE_SESSION_ID || "").trim();
  if (claude && SID_RE.test(`claude-${claude}`)) return `claude-${claude}`;
  return null;
}

/** 구 `work.mjs` 폴더(`~/lively/projects/<id>`) 인가 — **레거시 마커 전용 폴백**(#905 P1-② 의 잔존 경로).
 *  왜 남기나: 그 시절 work.mjs 는 마커에 sync 를 안 적었다. 이걸 빼면 아직 그 설치를 쓰는 멤버의 동기화가
 *  조용히 끊긴다(project-pull-gate.test.mjs ②가 그 무회귀를 강제한다). 이 한 꼴만 인정한다 — 넓히면
 *  흔한 사용자 경로 `~/projects/<무언가>` 가 걸려 무음 파괴가 난다. work.mjs 가 canonical 슬롯으로 수렴하면 삭제한다.
 *  ⚠ 이건 **위치** 폴백이지 권한 폴백이 아니다: 모드는 여전히 서버가 답하거나 마커에 명시돼 있어야 한다. */
function legacyWorkDir(projDir, projectId) {
  const parent = path.dirname(projDir);
  return path.basename(projDir) === String(projectId)
    && path.basename(parent) === "projects"
    && path.basename(path.dirname(parent)) === "lively";
}

/** 서버가 canonical 슬롯을 지목했을 때, cwd 가 **이미 이 프로젝트의 다른 라이블리 폴더 안**이면 그쪽이 이긴다.
 *  (구 work.mjs 설치 — 사람이 실제로 그 폴더에서 일하고 있는데 슬롯에 쏟으면 아무 데도 안 맞는다.) */
function legacyDirForCwd(cwd, projectId) {
  let dir = path.resolve(cwd);
  for (let i = 0; i < 40; i++) {
    if (legacyWorkDir(dir, projectId)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** 마커 — 이제 **서버 응답의 사본**이다(판정 근거가 아니라 오프라인 폴백·워터마크 보관소). */
function readMarker(projDir) {
  try { return JSON.parse(fs.readFileSync(path.join(projDir, ".lively", "project.json"), "utf8")); } catch { return null; }
}
function writeMarker(projDir, patch) {
  try {
    const file = path.join(projDir, ".lively", "project.json");
    const prev = readMarker(projDir) || {};
    fs.mkdirSync(path.dirname(file), { recursive: true });
    //  임시 파일 → rename. 그 자리에 바로 쓰면(비우고 쓰기) 같은 순간 이 표식을 읽는 쪽이 빈 파일 · 반쪽 JSON 을 본다 — 기록 범위
    //   (record-scope findProjectMarker)는 «표식 없음» 으로 읽어 그 세션을 범위 밖으로 보고, 다른 받기 · 올리기 판(뒤에서 받는 판 포함)은
    //   빈 것을 prev 로 읽고 그 위에 써서 project_id · last_pull 을 잃는다. CI 실측(2026-12-08 run 48130872256): 뒤에서 받는 판이 표식을
    //   고쳐 쓰는 순간 읽은 시험이 «Unexpected end of JSON input». rename 이 실패하면(윈도우는 대상을 누가 열고 있으면 EPERM 등) 종전처럼 직접 쓴다.
    const text = JSON.stringify({ ...prev, ...patch }, null, 2) + "\n";
    const tmp = `${file}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
    try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); }
    catch { try { fs.unlinkSync(tmp); } catch { /* 없으면 그만 */ } fs.writeFileSync(file, text); }
  } catch { /* 캐시 실패는 무해 — 다음 턴에 서버가 다시 답한다 */ }
}

/** 같은 지시의 앞 훅(project-auto-bind)이 방금 받은 답(#6793) — 있으면 같은 것을 다시 묻지 않는다. 이 세션 · 이 노드의 답만 쓴다. */
function turnContext(execId, nodeId) {
  const file = String(process.env.LIVELY_HOOK_TURN_FILE || "").trim();
  if (!file) return null;
  try {
    const t = JSON.parse(fs.readFileSync(file, "utf8"));
    return t && t.exec === execId && t.node === String(nodeId || "") && t.body && typeof t.body === "object" ? t.body : null;
  } catch { return null; }
}

/** 서버에 "이 노드에서 이 프로젝트 폴더는 어디고 모드는 뭔가" 를 묻는다. 실패 → null(호출자가 캐시로 폴백). */
async function askServer(jfetch, execId, nodeId) {
  if (!execId) return null;
  try {
    // content=0 — 동기화 훅은 AGENTS.md 본문이 필요 없다(최대 128KB). 폴더·모드만 받는다.
    let j = turnContext(execId, nodeId);
    if (!j) {
      const r = await jfetch(`/api/ui/execution-sessions/${encodeURIComponent(execId)}/project-context`
        + `?content=0&knownRevision=-1&node=${encodeURIComponent(nodeId || "")}`);
      if (!r.ok) return null;
      j = await r.json();
    }
    if (!j || j.found !== true) return null;
    const pid = Number(j.project_id || 0);
    // 소속 없음 = 동기화 대상 아님. **캐시 폴백도 하지 않는다** — 서버가 "뗐다"고 말한 것이라 확실한 음답이다.
    if (!Number.isInteger(pid) || pid <= 0) return { projectId: null };
    if (j.sync === undefined) return null;          // 구 서버(node 파라미터 미지원) → 캐시로 폴백
    const folder = String(j.folder || "").trim();
    const mode = SYNC_MODES.includes(String(j.sync || "")) ? String(j.sync) : "none";
    // folder_abs_path = 사람이 `lively init` 으로 명시 바인딩한 절대경로. 없으면 라이블리 소유 슬롯인데, 그 자리는
    //  **서버가 세션 행에서 읽은 session_dir**(이 세션이 실제로 도는 프로젝트 폴더, #4135)이 먼저고, 그것도 없으면
    //  이 노드의 canonical 슬롯(<shared root>/<folder>)을 env 로 조립한다(옛 루트가 env 에 남은 세션이 엉뚱한 폴더를 봤다).
    const abs = j.folder_abs_path ? String(j.folder_abs_path)
      : j.session_dir ? String(j.session_dir)
      : (folder ? path.join(sharedRoot(), folder) : null);
    if (!abs) return { projectId: null };
    // slot = 라이블리가 소유하는 자리(없으면 만들어도 된다 — session_dir 도 여기 든다). false = 사람이 init 한 자기 폴더 —
    //  없으면 만들지 않는다(지운 폴더를 빈 껍데기로 되살리면 "여기 프로젝트가 산다"는 거짓 신호가 남는다).
    return { projectId: pid, projDir: abs, mode, slot: !j.folder_abs_path };
  } catch { return null; }
}

/** 서버가 안 잡힐 때의 폴백 — cwd 위로 **한 번만** 훑어 캐시 마커를 찾는다. 캐시의 sync 는 서버가 저술한 값이다.
 *  ⚠ 경로 모양 추측은 하지 않는다. 캐시에 sync 가 없으면(구 마커·수동 생성) 판정 불가 → none. */
function fromCache(cwd) {
  let dir = path.resolve(cwd);
  for (let i = 0; i < 40; i++) {
    const meta = readMarker(dir);
    if (meta) {
      if (meta.kind === "session") {                                   // 세션 폴더 마커 → 프로젝트 폴더로 건너뛴다(#1856)
        const pd = typeof meta.project_dir === "string" ? meta.project_dir : null;
        if (!pd) return null;
        const pm = readMarker(pd);
        if (!pm || pm.kind === "session") return null;
        const m = String(pm.sync || "").trim().toLowerCase();
        if (!SYNC_MODES.includes(m) || m === "none") return null;
        return { projectId: Number(pm.project_id) || null, projDir: pd, mode: m, slot: false };
      }
      const pid = Number(meta.project_id) || null;
      let m = String(meta.sync || "").trim().toLowerCase();
      // 구 work.mjs 마커(sync 미기재) 무회귀 — 그 한 꼴에서만 pull 로 본다. 그 밖엔 "모르면 안 쓴다".
      if (!SYNC_MODES.includes(m)) m = (pid && legacyWorkDir(dir, pid)) ? "pull" : "none";
      if (m === "none") return null;
      return { projectId: pid, projDir: dir, mode: m, slot: false };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}


// 동기화 비교 키는 **NFC 정본**이다(#1278b). 맥은 로컬에 NFD 로 저장된 이름을 readdir 로 그대로 돌려주므로
//  (실측: NFC 로 써도 readdir 은 NFD 반환) 서버 경로와 바이트 비교하면 같은 파일이 매번 '새 파일'로 보인다
//  → 전량 재업로드·중복. 원장 키·서버 조회 키를 전부 이걸로 접는다. 디스크 접근 경로는 접지 않는다(실제 이름 필요).
const nk = (p) => String(p ?? "").normalize("NFC");

// ── 싱크 원장 v2 — **base(공통조상)** 이다. 「지금 보유 중」이 아니라 「마지막으로 양쪽이 일치한 상태」. ──
//  🔴 v1 이 진동을 냈다(#3787, 2026-09-14 실측): 원장을 pull 은 「지금 서버에 있는 것」으로, push 는
//   「한때 받은 적 있는 것」으로 읽었다. 그래서 중앙에서 지운 파일을 ①push 가 «되살리지 않는다» 로 막고
//   ②pull 이 원장을 서버 스냅샷으로 통째 교체해 그 기억을 지우고 ③다음 push 가 «진짜 새 문서» 로 재업로드
//   → 사람이 또 지움 → 반복. pull(턴마다)·push(도구마다)라 주기가 초 단위여서 자료함이 눈에 띄게 깜빡였다.
//
//  v2 는 **삭제도 하나의 base 상태**로 적는다:
//    files: { <경로>: {mtime,size} }        — 양쪽이 일치한 서버 버전
//    tombs: { <경로>: {mtime,size,at} }     — **서버에서 사라진 걸 봤다**(사라지기 직전 우리가 갖고 있던 기준선)
//  이러면 push 가 「로컬이 묘비와 같으면 그건 중앙이 지운 그 파일 → 안 올린다 / 다르면 삭제 뒤 새로 쓴 것 → 올린다」
//  를 **추측 없이** 판정한다. 워터마크(last_pull)만으로 푸는 안은 «내가 올린 직후 남이 지운» 경우에 깨진다
//  (그 파일의 mtime 이 last_pull 보다 크다 — project-bidi.test.mjs ⑩ 이 그 자리를 강제한다).
//
//  묘비 수명: 로컬에서도 그 파일이 사라지면 함께 지운다(할 일 끝). 로컬에 남아 있는 한 유지 — 그게 곧
//  「이 파일은 이제 로컬 전용」이라는 사실이고, 그 기억이 없으면 다시 되살아난다.
//  v1 원장은 tombs 없음으로 읽어 그대로 동작한다(하위호환).
function readLedger(projDir) {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(projDir, ".lively", "sync-ledger.json"), "utf8"));
    const pick = (k) => {
      const v = (o && o[k] && typeof o[k] === "object" && !Array.isArray(o[k])) ? o[k] : {};
      return Object.fromEntries(Object.entries(v).map(([kk, vv]) => [nk(kk), vv]));   // 구 원장(NFD 키)도 여기서 접힌다
    };
    return { files: pick("files"), tombs: pick("tombs") };
  } catch (e) {
    // 없음·깨짐 → 빈 원장 = 보호도 삭제전파도 안 함(fail-safe). bad = 파일은 있는데 못 읽었다(쓰는 중·깨짐) —
    //  빈 원장 위에 «덧쓰기»를 하면 다른 기준선·묘비가 다 지워지므로, 덧쓰기만 하는 자리(healBaselines)는 이때 쓰지 않는다(#4609).
    return { files: {}, tombs: {}, bad: !(e && e.code === "ENOENT") };
  }
}
function writeLedger(projDir, files, tombs) {
  // 임시 파일 → rename(#4609). 그 자리에 바로 쓰면 같은 폴더의 다른 받기·올리기가 쓰다 만 원장을 읽어 «빈 원장»으로
  //  보고, 그 위에 쓰면서 다른 기준선·묘비를 지운다(묘비가 지워지면 중앙에서 지운 문서를 다시 올린다 — #3787 진동).
  const file = path.join(projDir, ".lively", "sync-ledger.json");
  const tmp = `${file}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ v: 2, at: new Date().toISOString(), files, tombs: tombs || {} }, null, 2) + "\n");
    fs.renameSync(tmp, file);
  } catch { try { fs.unlinkSync(tmp); } catch { /* */ } /* 실패는 무해 — 원장 없음은 fail-safe 쪽이다 */ }
}
/** 로컬 파일이 이 기준선과 **바이트 동일한 그 파일**인가 — pull·push 가 mtime 을 서버 값으로 맞추므로 정확히 일치한다. */
function sameAsBaseline(st, base) {
  return !!base && !!st && st.size === base.size && Math.floor(st.mtimeMs) === base.mtime;
}

// 서버가 자동 생성하는 파일 — up-sync 대상이 아니다(올리지도 지우지도 않는다). 내려주는 건 pull 이 한다.
//  ① 지우면: 그 안의 '규칙'은 **사람이 쓴 유일본**이라 파일과 함께 사라진다(서버는 규칙을 그 파일에 보관한다).
//  ② 올리면: 서버가 매니페스트 조회마다 재생성하므로(ensureAgentsMd) 프로젝트 digest 가 바뀔 때마다 우리 로컬본은
//     자동으로 '뒤처진 다른 내용'이 된다 → 매번 거짓 충돌이 뜬다. 규칙 편집은 전용 경로(웹/POST rules)가 있다.
const SERVER_OWNED = new Set(["AGENTS.md"]);

// 로컬 문서 walk — 숨김 제외 · git 레포 서브트리 제외(서버 manifestFiles 와 동형).
//  present: 로컬에 **존재**하는 문서 경로(삭제 판정용 — stat 이 실패해도 존재는 존재다).
//  files:   업로드 후보(stat 성공분).  truncated: 전체를 못 봤다는 신호 → 삭제·신규 판정 금지.
//  skipped: 통째로 건너뛴 접두사(git 서브트리 · 아래 «더미 폴더») — 그 밑은 '없음'이 아니라 '안 봄'이다.
//  bulk:    더미 폴더로 건너뛴 것 [{ path, files }] — sync-up.json 에 적어 사람과 AI 가 보게 한다.
//
//  ★ 더미 폴더(#5952, 2026-12-08). 폴더 전체가 MAX_WALK 를 넘으면 종전엔 walk 가 잘려(truncated) **새 문서가 하나도 안
//   올라갔다** — 그것도 기록 없이. 실측: 영상 프레임 4,986장짜리 폴더 둘이 생긴 프로젝트에서 그 뒤로 만든 결과물이
//   전부 서버에 없었고, AI 가 건넨 경로를 사람이 눌러도 열리지 않았다. 문서 폴더가 상한을 넘는 까닭은 거의 언제나
//   생성물 더미(프레임 · 캡처 · 캐시)가 한 폴더에 쏟아진 것이므로, **상한을 넘을 때만** 바로 아래 파일이 BULK_DIR_MIN 개
//   이상인 폴더를 큰 것부터 통째로(하위 폴더까지) 빼고 나머지를 끝까지 본다. 상한 안쪽 폴더는 아무것도 빼지 않는다 —
//   보는 파일은 종전과 같다(순서만 «폴더의 파일 먼저, 하위 폴더는 그 뒤» 로 묶인다).
//   뺀 폴더는 git 서브트리와 같은 '안 봄' 이라 그 밑의 원장 문서를 지우지 않는다. 그래도 넘치면(작은 폴더 수백 개에
//   퍼진 경우) 종전대로 잘린다 — 무엇을 뺄지 고를 근거가 없어서다.
async function localFiles(base) {
  const seen = [];                 // 본 폴더 · 파일의 [경로, mtimeMs, size] — 하나라도 달라지면 할 일이 생긴 것이다(쉬는 표 · 선검사 지문)
  const skipped = [], dirs = [];   // dirs: 훑은 순서대로 { abs, rel, names } — names 는 그 폴더 바로 아래 파일 이름
  let broken = false, scanned = 0;
  // 1) 이름만 훑는다(stat 없음) — 폴더마다 파일이 몇 개인지 알아야 더미를 가려낸다.
  async function scan(dir, rel, depth) {
    if (depth > 24) return;   // 서버 매니페스트와 **동일** 상한 → 원장 경로는 전부 이 안에 있다(거짓 부재 없음)
    let entries;
    //  폴더의 시각은 **읽기 전에** 잰다 — 읽는 사이 파일이 늘면 시각이 어긋나 다음 판이 다시 본다(뒤에 재면 놓친다).
    try { const st = await fsp.stat(dir); seen.push([dir, st.mtimeMs, st.size]); entries = await fsp.readdir(dir, { withFileTypes: true }); }
    catch { broken = true; return; }   // 읽기 실패 → 이 밑을 '없다'고 단정하면 남의 파일을 지운다
    const d = { abs: dir, rel, names: [] };
    dirs.push(d);
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;                       // .lively/.git/.env … 동기화 대상 아님
      if (++scanned > MAX_SCAN) { broken = true; return; }
      const child = path.join(dir, e.name);
      const childRel = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) {
        try { await fsp.stat(path.join(child, ".git")); skipped.push(nk(childRel) + "/"); continue; } catch { /* 레포 아님 → 들어간다 */ }
        await scan(child, childRel, depth + 1);
        continue;
      }
      if (e.isFile()) d.names.push(e.name);
    }
  }
  await scan(base, "", 0);

  // 2) 상한을 넘을 때만 더미 폴더를 큰 것부터 뺀다(맨 위 폴더 자신은 빼지 않는다 — 빼면 아무것도 안 올라간다).
  const bulk = [];
  let total = dirs.reduce((a, d) => a + d.names.length, 0);
  if (total > MAX_WALK) {
    const cands = dirs.filter((d) => d.rel && d.names.length >= BULK_DIR_MIN)
      .sort((a, b) => b.names.length - a.names.length || (a.rel < b.rel ? -1 : 1));
    for (const c of cands) {
      if (total <= MAX_WALK) break;
      if (c.out) continue;                                         // 더 큰 더미의 하위라 이미 빠졌다
      let n = 0;
      for (const d of dirs) if (!d.out && (d.rel === c.rel || d.rel.startsWith(c.rel + "/"))) { d.out = true; n += d.names.length; }
      total -= n;
      skipped.push(nk(c.rel) + "/");
      bulk.push({ path: c.rel, files: n });
    }
  }

  // 3) 남은 폴더의 파일을 stat 한다. 여기서도 상한을 넘으면 종전처럼 잘린다(삭제·신규 판정 금지).
  const files = [], present = new Set();
  let truncated = broken;
  outer: for (const d of dirs) {
    if (d.out) continue;
    for (const name of d.names) {
      if (present.size >= MAX_WALK) { truncated = true; break outer; }
      const child = path.join(d.abs, name);
      const childRel = d.rel ? d.rel + "/" + name : name;
      present.add(nk(childRel));
      try { const st = await fsp.stat(child); files.push({ path: childRel, abs: child, size: st.size, mtime: Math.floor(st.mtimeMs) }); seen.push([child, st.mtimeMs, st.size]); }
      catch { seen.push([child, -1, -1]); /* stat 불가 → 업로드 후보에서만 제외. present 에는 남는다(존재하므로). 지문은 늘 어긋나게 둔다 */ }
    }
  }
  return { files, present, skipped, truncated, bulk, seen };
}

// ── 답에 적어 준 파일(머리말 ⑥, #5952) ──
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// 경로가 끝날 수 있는 자리 — 공백 · 따옴표 · 백틱 · 닫는 괄호 · 마크다운 강조(*) · 쉼표 · 쌍점(`a.md:12` 의 줄번호) 앞.
const PATH_STOP = /[\s`'"*)\]>|,;:»」』”’]/;

/** 마지막 답 글에서 이 프로젝트 폴더 아래 **로컬에 실제로 있는 파일**을 찾는다 → [{ key, path, abs, size, mtime }].
 *  경로가 어디서 끝나는지는 글만으로 알 수 없다(이름에 공백이 들고 뒤에 조사 · 구두점이 붙는다). 그래서 프로젝트 폴더
 *  접두사가 나온 자리마다 그 줄의 나머지를 **긴 쪽부터** 줄여 가며 «실제로 있는 파일» 인 가장 긴 것을 고른다 — 없는 것은 버린다.
 *  (그래서 답에 적었어도 아직 만들지 않은 파일 · 지운 파일 · 다른 프로젝트의 파일은 여기서 걸러진다.)
 *  접두사: 라이블리가 만든 폴더(`…/project/<번호>`)면 `project/<번호>/` — 터미널이 프로젝트 자료로 여는 꼴 그대로라 앞자리가
 *  달라도(`~/…` · `/work/shared/…`) · 상대 경로여도 같은 파일이다. 사람이 `lively init` 한 자기 폴더면 그 절대 경로(와 `~` 꼴).
 *  올리는 대상이 아닌 것은 뺀다(walk 와 같은 자): 숨김 · 폴더 밖(`..`) · 심볼릭 링크 · git 서브트리(코드) 밑 · 서버 생성물. */
function answerFiles(reply, projDir, projectId) {
  const text = String(reply || "");
  const root = String(projDir || "").replace(/[\\/]+$/, "");
  if (!text.trim() || !root) return [];
  const fwd = root.replace(/\\/g, "/");
  const home = os.homedir().replace(/\\/g, "/").replace(/\/+$/, "");
  const heads = new RegExp(`(?:^|/)project/${Number(projectId)}$`).test(fwd)
    ? [`project/${Number(projectId)}`]
    : [fwd, home && fwd.startsWith(home + "/") ? "~" + fwd.slice(home.length) : null].filter(Boolean);
  const re = new RegExp(`(?<![A-Za-z0-9_.-])(?:${heads.map((h) => escRe(h).replace(/\//g, "[\\\\/]")).join("|")})[\\\\/]`, "g");
  const out = new Map();
  let realRoot = null;   // 처음 쓸 때 한 번 구한다
  for (let m, seen = 0; (m = re.exec(text)) && out.size < ANSWER_MAX && seen < 200; seen++) {
    let rest = text.slice(re.lastIndex, re.lastIndex + ANSWER_LINE_MAX);
    const nl = rest.search(/[\r\n]/);
    if (nl >= 0) rest = rest.slice(0, nl);
    if (path.sep === "\\") rest = rest.replace(/\\/g, "/");
    // 끝날 수 있는 자리 — 끝 글자(PATH_STOP) 앞 · 확장자 바로 뒤(조사가 붙어 온 `a.html을` — 그 사이엔 끝 글자가 없다) · 줄 끝.
    const ends = new Set([rest.length]);
    for (let i = 1; i < rest.length; i++) if (PATH_STOP.test(rest[i])) ends.add(i);
    for (const e of rest.matchAll(/\.[A-Za-z][A-Za-z0-9]{0,9}(?![A-Za-z0-9])/g)) ends.add(e.index + e[0].length);
    const cuts = [...ends].sort((a, b) => a - b).slice(0, 80);       // 앞에서부터 80곳까지만 본다
    for (let c = cuts.length - 1; c >= 0; c--) {                     // 긴 쪽부터
      const rel = rest.slice(0, cuts[c]).replace(/[.,;:!?…]+$/, "");
      const segs = rel.split("/");
      if (!rel || segs.some((x) => !x || x.startsWith("."))) continue;   // 빈 마디 · 숨김 · `.`/`..`(폴더 밖)
      const abs = path.join(root, ...segs);
      let st;
      try { st = fs.lstatSync(abs); } catch { continue; }
      if (!st.isFile()) continue;
      // 여기서 이 자리의 답은 정해졌다(가장 긴 실제 파일) — 대상이 아니면 더 짧게 줄여 보지 않는다.
      let ok = !SERVER_OWNED.has(nk(rel));
      for (let i = 1; ok && i < segs.length; i++) {
        const dir = path.join(root, ...segs.slice(0, i));
        try { if (!fs.lstatSync(dir).isDirectory()) ok = false; } catch { ok = false; }   // 심볼릭 링크 폴더는 walk 도 안 들어간다
        if (ok && fs.existsSync(path.join(dir, ".git"))) ok = false;                      // 코드 — git 이 수렴시킨다
      }
      // 디스크의 실제 이름으로 고친다 — 대소문자를 가리지 않는 파일시스템(macOS · Windows 기본)에서는 답에 적힌 철자(`agents.md`)로도
      //  파일이 잡힌다. 그 철자를 키로 쓰면 서버 생성물(AGENTS.md) 가림을 지나치고, 같은 파일이 다른 이름으로 한 벌 더 올라간다.
      //  위에서 중간 폴더와 파일이 링크가 아님을 확인했으므로 realpath 가 바꾸는 것은 철자뿐이다.
      let real = rel;
      if (ok) {
        try {
          if (realRoot === null) realRoot = fs.realpathSync.native(root);
          const ra = fs.realpathSync.native(abs);
          if (ra.startsWith(realRoot + path.sep)) real = ra.slice(realRoot.length + 1).split(path.sep).join("/");
          else ok = false;
        } catch { ok = false; }
        if (ok && SERVER_OWNED.has(nk(real))) ok = false;
      }
      const key = nk(real);
      if (ok && !out.has(key)) out.set(key, { key, path: real, abs: path.join(root, ...real.split("/")), size: st.size, mtime: Math.floor(st.mtimeMs) });
      break;
    }
  }
  return [...out.values()];
}

/** 답에 적은 파일이 끝내 서버에 없을 때 AI 에게 돌려줄 말 — 어느 경로가 왜 없는지, 그리고 무엇을 할지. */
// ── 큰 파일 — 뒤에서 올리는 판 ─────────────────────────────────────────────────
//  앞 판(이 훅)이 «올려도 안전하다» 고 **판정한** 큰 파일을 넘겨받아 올린다. 스스로 판정하지 않는다.
//  🔴 큰 파일은 올리는 데 몇 분이 걸린다 — 그사이 남이 그 파일을 고치거나 지울 수 있다(머리말 ②③). 그래서 판정 때 본 서버 상태를
//   올리기 요청에 싣고(X-Lively-If-State), **서버가 본문을 다 받은 뒤 바꾸기 직전에** 지금 상태와 견줘 다르면 거절한다(412).
//   서버가 이 머리를 지키지 않으면(목록의 cond_put 없음 — 옛 게이트웨이) 큰 파일을 아예 넘기지 않는다.
//   올리기 전에도 한 번 묻는다(HEAD) — 이미 바뀌었으면 몇백 MiB 를 보내지 않고 끝낸다.
//  기록(BG_REC) = { id, pid, at, files:[키], sigs:{키: "크기:시각"}, done:[키], failed:[{key, why}], ended }. 앞 판은 답에 적은
//   큰 파일이 남은 시간 안에 끝나는지 이 기록으로 본다. 끝나도 지우지 않는다 — 지우면 방금 끝난 결과를 앞 판이 못 읽는다.
//  잠금(BG_LOCK) = { pid, at }. 만들기(wx)로만 잡는다 — 한 폴더에 한 판만 돈다.
const bgFile = (projDir, name) => path.join(projDir, ".lively", name);
const readJson = (file) => { try { const o = JSON.parse(fs.readFileSync(file, "utf8")); return o && typeof o === "object" ? o : null; } catch { return null; } };
const readBg = (projDir) => readJson(bgFile(projDir, BG_REC));
function writeJson(file, o) {
  const body = JSON.stringify(o) + "\n", tmp = `${file}.${process.pid}-${Date.now()}.tmp`;
  try { fs.writeFileSync(tmp, body); fs.renameSync(tmp, file); }
  catch { try { fs.unlinkSync(tmp); } catch { /* */ } try { fs.writeFileSync(file, body); } catch { /* 윈도우 — 읽는 쪽이 잡고 있어 바꿔치기가 막히면 그 자리에 쓴다 */ } }
}
/** 이 폴더의 큰 파일을 뒤에서 올리는 판이 지금 살아 있나 — 잠금이 수명(+1분) 안이고 그 pid 가 살아 있다. */
function bgAlive(projDir) {
  const o = readJson(bgFile(projDir, BG_LOCK));
  if (!o || !(Date.now() - Number(o.at || 0) < BG_HARD_MS + 60_000)) return false;
  try { process.kill(Number(o.pid), 0); return true; } catch (e) { return !!(e && e.code === "EPERM"); }
}
/** 잠금을 잡는다 → 잡았나. 죽은 판의 잠금은 지우고 **다시 만들기로** 잡는다(둘이 동시에 넘겨받지 않게). */
function takeBgLock(projDir) {
  const file = bgFile(projDir, BG_LOCK), body = JSON.stringify({ pid: process.pid, at: Date.now() }) + "\n";
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(file, body, { flag: "wx" }); break; }
    catch (e) {
      if (i || !e || e.code !== "EEXIST" || bgAlive(projDir)) return false;
      try { fs.unlinkSync(file); } catch { /* 다른 판이 먼저 지웠다 — 아래 만들기가 가른다 */ }
    }
  }
  process.on("exit", () => { try { const o = readJson(file); if (o && o.pid === process.pid) fs.unlinkSync(file); } catch { /* 이미 없음 */ } });
  return true;
}
/** 같은 판(크기:시각)을 몇 번 올리지 못했나 — { 키: { sig, n, why } }. */
const readTries = (projDir) => readJson(bgFile(projDir, BG_TRIES)) || {};
/** 이 훅의 사본을 분리된 프로세스로 띄운다 → 띄웠나. run-custom 은 이 파일을 우리가 끝나는 즉시 지우므로 사본을 넘긴다
 *  (사본은 자식이 뜨자마자 지운다). 받기 훅의 spawnBackground 와 같은 방식이다. */
function spawnBigPush(target, token) {
  let copy = null;
  const drop = () => { try { if (copy) fs.unlinkSync(copy); } catch { /* 이미 없음 */ } };
  try {
    copy = path.join(os.tmpdir(), `${BG_SELF_TAG}${Date.now()}-${crypto.randomBytes(4).toString("hex")}.mjs`);
    fs.writeFileSync(copy, fs.readFileSync(fileURLToPath(import.meta.url)), { mode: 0o600 });
    const child = spawn(process.execPath, [copy], {
      detached: true, stdio: "ignore", windowsHide: true,
      env: { ...process.env, LIVELY_TOKEN: token, LIVELY_PUSH_BG: "1", LIVELY_PUSH_BG_TARGET: JSON.stringify(target), LIVELY_PUSH_BG_SELF: copy },
    });
    child.on("error", drop);
    child.unref();
    return true;
  } catch { drop(); return false; }
}
/** 뒤에서 올리는 판의 본체(LIVELY_PUSH_BG=1). stdin · stdout 을 쓰지 않는다. */
async function runBigPush() {
  const self = String(process.env.LIVELY_PUSH_BG_SELF || "");
  if (self && path.basename(self).startsWith(BG_SELF_TAG)) { try { fs.unlinkSync(self); } catch { /* 이미 없음 */ } }
  let t = null; try { t = JSON.parse(process.env.LIVELY_PUSH_BG_TARGET || ""); } catch { return; }
  const token = (process.env.LIVELY_TOKEN || "").trim();
  if (!t || !token || typeof t.id !== "string" || typeof t.projDir !== "string" || typeof t.base !== "string" || !Array.isArray(t.files)) return;
  const { projDir, base, projectId } = t;
  if (!takeBgLock(projDir)) return;                                  // 살아 있는 다른 판이 올린다 — 우리 몫은 다음 턴이 다시 넘긴다
  //  sigs = 넘겨받은 판의 신원(크기:시각). 같은 판이 오래 살아 있는 동안 그 파일이 또 바뀌면, 앞 판이 «옛 판을 올린 기록» 을
  //  «지금 내용이 올라갔다» 로 읽지 않게 한다.
  const sigOf = (f) => `${f.size}:${f.mtime}`;
  const state = { id: t.id, pid: process.pid, at: Date.now(), files: t.files.map((f) => f.key), sigs: Object.fromEntries(t.files.map((f) => [f.key, sigOf(f)])), done: [], failed: [], ended: false };
  const recFile = bgFile(projDir, BG_REC);
  writeJson(recFile, state);
  const hardAt = state.at + BG_HARD_MS;
  const url = (key, q = "") => `${base}/api/ui/v6/projects/${projectId}/file?path=${encodeURIComponent(key)}${q}`;
  const hdrs = { authorization: "Bearer " + token, ...SCOPE_HDRS };
  const timed = async (ms, fn) => {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), Math.max(1, ms));
    try { return await fn(ctl.signal); } finally { clearTimeout(tm); }
  };
  const num = (v) => (v == null || String(v).trim() === "" ? NaN : Number(v));
  const RETRY = " — 다음 턴에 다시 올림";
  const SERVER_MOVED = "서버 쪽이 바뀜(남의 작업일 수 있음) — 올리지 않음";
  // → 못 올렸으면 까닭(글), 올렸으면 null.
  const one = async (f) => {
    let st0; try { st0 = fs.statSync(f.abs); } catch { return "로컬에서 없어짐"; }
    if (st0.size !== f.size || Math.floor(st0.mtimeMs) !== f.mtime) return "올리기 전에 파일이 다시 바뀜" + RETRY;
    const cond = f.s ? `${f.s.size}:${f.s.mtime}` : "absent";         // 판정 때 본 서버 상태 — 없다고 봤으면 지금도 없어야 한다
    let status = 0, now = null;
    try {
      const r = await timed(Math.min(BG_HEAD_MS, hardAt - Date.now()), (signal) => fetch(url(f.key, "&download=1"), { method: "HEAD", headers: hdrs, signal }));
      status = r.status === 200 && r.headers.get("x-file-moved-to") ? 404 : r.status;
      if (status === 200) now = { size: num(r.headers.get("x-file-size")), mtime: num(r.headers.get("x-file-mtime")) };
    } catch { return "서버 상태를 다시 확인하지 못함(통신 실패)" + RETRY; }
    const same = f.s ? (status === 200 && now.size === f.s.size && now.mtime === f.s.mtime) : status === 404;
    if (!same) return status === 200 || status === 404 ? "올리기 직전에 " + SERVER_MOVED : `서버 상태를 다시 확인하지 못함(서버 응답 ${status})` + RETRY;
    let meta = null;
    try {
      const budget = Math.min(hardAt - Date.now(), 60_000 + Math.ceil(f.size / BG_MIN_BPS) * 1000);
      if (budget <= 0) return "시간 안에 올리지 못함" + RETRY;
      const r = await timed(budget, (signal) => fetch(url(f.key), {
        method: "PUT", signal, duplex: "half",                       // 흘려 보낸다 — 통째로 읽으면 1GiB 가 메모리에 올라간다
        headers: { ...hdrs, "content-type": "application/octet-stream", "content-length": String(f.size), "x-lively-if-state": cond },
        body: Readable.toWeb(fs.createReadStream(f.abs, { start: 0, end: f.size - 1 })),   // 판정한 크기까지만 — 올리는 사이 파일이 자라도 길이가 어긋나지 않는다
      }));
      if (r.status === 412) return "올리는 사이 " + SERVER_MOVED;
      if (!r.ok) return `서버가 받지 않음(응답 ${r.status})`;
      meta = await r.json().catch(() => ({}));
    } catch { return "올리다 끊김(통신 실패 또는 시간 초과)" + RETRY; }
    // 기준선 — putOne 과 같은 불변식(성공적으로 싱크된 파일은 로컬 mtime == 서버 mtime == 기준선 mtime).
    if (!(meta && typeof meta.mtime === "number")) return null;      // 구 게이트웨이 — 기준선을 모른다(cond_put 이 있으면 오지 않는 자리)
    let st1 = null; try { st1 = fs.statSync(f.abs); } catch { /* 없어짐 */ }
    const unchanged = !!st1 && st1.size === st0.size && st1.mtimeMs === st0.mtimeMs;
    if (unchanged) { try { const sec = (meta.mtime + 0.5) / 1000; fs.utimesSync(f.abs, sec, sec); } catch { /* 다음 pull 이 바로잡는다 */ } }
    else if (st1 && Math.floor(st1.mtimeMs) <= meta.mtime) {
      // 올리는 사이 로컬이 또 바뀌었다 — 서버에는 옛(또는 섞인) 내용이 올라갔다. 그 수정 시각은 서버가 받은 시각보다 앞이라,
      //  그대로 두면 다음 판정이 «로컬이 서버보다 옛것 — 할 일 없음» 으로 읽는다(크기가 같으면 영영). 로컬 시각을 서버보다 뒤로 민다.
      try { const sec = (meta.mtime + 1000.5) / 1000; fs.utimesSync(f.abs, sec, sec); } catch { /* */ }
    }
    const led = readLedger(projDir);                                 // 지금 원장 위에 한 줄만 — 그사이 다른 받기 · 올리기가 쓴 것을 지우지 않는다
    if (!led.bad) {
      // 로컬이 또 바뀌었어도 기준선은 적는다 — 안 적으면 다음 판정이 «서버도 바뀜(남의 작업)» 으로 읽어 그 수정분을 영영 안 올린다(#4135).
      led.files[f.key] = { mtime: meta.mtime, size: typeof meta.size === "number" ? meta.size : f.size };
      delete led.tombs[f.key];
      writeLedger(projDir, led.files, led.tombs);
    }
    return unchanged || !st1 ? null : "올리는 사이 파일이 다시 바뀜" + RETRY;
  };
  for (const f of t.files) {
    if (!f || typeof f.key !== "string" || typeof f.abs !== "string") continue;
    let why;
    if (Date.now() >= hardAt) why = "시간 안에 올리지 못함" + RETRY;
    else { try { why = await one(f); } catch { why = "올리기 실패"; } }
    if (why) state.failed.push({ key: f.key, why }); else state.done.push(f.key);
    writeJson(recFile, state);
    // 실패 횟수 — 같은 판을 BG_MAX_TRIES 번 못 올리면 앞 판이 더 넘기지 않는다(안 될 일을 턴마다 처음부터 다시 보내지 않게).
    //  파일이 바뀌어 못 올린 것(«다시 바뀜»)은 세지 않는다 — 다음 판은 다른 판(크기:시각)이다.
    const tries = readTries(projDir);
    if (!why) delete tries[f.key];
    else if (!/다시 바뀜/.test(why)) { const p = tries[f.key]; tries[f.key] = { sig: sigOf(f), n: (p && p.sig === sigOf(f) ? Number(p.n) || 0 : 0) + 1, why }; }
    writeJson(bgFile(projDir, BG_TRIES), tries);
  }
  state.ended = true;
  writeJson(recFile, state);
}

function blockReason(list, projDir) {
  return [
    "[라이블리 — 답에 적은 파일이 서버에 없습니다] 방금 답에 적은 아래 파일은 지금 내용이 공유 폴더(서버)에 올라가 있지 않습니다(올라갔는지 확인하지 못한 것은 줄에 그렇게 적었습니다). 사람이 그 경로를 누르면 열리지 않거나, 지금 내용이 아닌 다른 판이 열립니다:",
    ...list.slice(0, 8).map((x) => `  - ${path.join(projDir, ...x.path.split("/"))} — ${x.why}`),
    "지금 한두 줄로 바로잡으세요 — «뒤에서 올리는 중» 이라고 적힌 것은 기다리면 올라가니 «아직 올리는 중이라 잠시 뒤에 열린다» 고만 알리고,",
    "그 밖에 올라가게 할 수 있는 것은(충돌이면 `lively status` 가 알려 주는 순서대로 풀기 · 상한을 넘으면 파일을 줄이거나 나누기) 그렇게 한 뒤 경로를 다시 알리고,",
    "그럴 수 없으면 «이 파일은 서버에 올라가지 않아 눌러도 열리지 않는다(또는 다른 판이 열린다)» 는 사실과 그 까닭을 사람에게 그대로 알리세요. 올라갔는지는 `lively status` 의 «올린 변경» 줄에서 봅니다.",
  ].join("\n");
}

(async () => {
  if (process.env.LIVELY_PUSH_BG === "1") { await runBigPush(); return; }   // 뒤에서 큰 파일을 올리는 판(위 «큰 파일»)
  // ── 저장 지역성 게이트 (#2258 Phase 4) ──────────────────────────────────────
  //  ★ 세션 파일이 **게이트웨이와 같은 저장소**면 동기화할 것이 없다. 매니지드에서 세션과
  //   게이트웨이는 JuiceFS 위 **같은 바이트**를 본다 — 받아 오고 올려 보내는 게 전부 낭비다
  //   (실측: 턴당 ~50ms, 파일 수에 거의 비례하지 않음 — 2파일 46ms · 237파일 54ms).
  //  ⚠ **`colocated` 라고 명시했을 때만** 건너뛴다. 미설정·오타·모르는 값은 종전대로 동기화한다 —
  //   잘못 건너뛰면 **파일이 영영 안 오고**(조용한 데이터 부재), 잘못 동기화하면 낭비일 뿐이다.
  //   값을 넣는 쪽은 세션을 만드는 자리다(control/src/sessionbroker.ts storageLocality).
  //  러너가 머리말의 lively-hook-idle-env 로 먼저 보고 띄우지 않는다 — 여기는 그 표시를 모르는 옛 러너와 직접 실행을 위한 같은 판정이다.
  if (String(process.env.LVLY_STORAGE_LOCALITY || "").trim().toLowerCase() === "colocated") {
    idle(["PostToolUse", "UserPromptSubmit", "Stop"], 60 * 60_000);   // 세션이 도는 동안 바뀌지 않는 값이다(다르면 러너가 다른 표를 본다)
    return;
  }
  const startedAt = Date.now();
  // 1) 훅 입력(stdin JSON) — cwd 는 폴백 해석에만 쓴다(대상은 서버가 지목한다).
  const stdinData = await new Promise((resolve) => {
    let d = "", done = false; const fin = () => { if (!done) { done = true; resolve(d); } };
    try { process.stdin.setEncoding("utf8"); process.stdin.on("data", (c) => { d += c; if (d.length > STDIN_MAX) fin(); }); process.stdin.on("end", fin); process.stdin.on("error", fin); setTimeout(fin, 500); }
    catch { fin(); }
  });
  let input = {}; try { input = JSON.parse(stdinData || "{}"); } catch { /* */ }
  const cwd = (input && typeof input.cwd === "string" && input.cwd) ? input.cwd : process.cwd();
  // PostToolUse 로도 돌기 때문에(#3787 — Stop 만으론 턴 하나가 통째로 싱크 지연) 이벤트를 구분한다.
  //  Stop 은 한 턴에 한 번이라 무조건 돌고, PostToolUse 는 아래 ⑶ 선검사·자기제한을 통과해야 돈다.
  const perTool = String(input.hook_event_name || input.hookEventName || "") === "PostToolUse";

  // 2) 게이트웨이 base + 토큰 — 해석보다 먼저다(서버에 물어야 하므로).
  const HOME = process.env.LIVELY_HOME || os.homedir();
  const readLocal = (rel) => { try { return fs.readFileSync(path.join(HOME, ".lively", rel), "utf8").trim() || null; } catch { return null; } };
  const token = (process.env.LIVELY_TOKEN || "").trim() || readLocal("token");
  if (!token) return;
  let base = ((process.env.LIVELY_GATEWAY_URL || "").trim() || readLocal("gateway-url") || "http://localhost:8080");
  base = base.replace(/\/?(mcp)?\/*$/i, "").replace(/\/+$/, "");
  // 남은 예산 — 모든 네트워크는 이 안에서 끝난다(위 DEADLINE_MS 주석: SIGKILL 되면 충돌 기록을 못 남긴다).
  const left = () => startedAt + DEADLINE_MS - Date.now();
  const jfetch = async (p, opts = {}) => {
    const budget = Math.min(REQ_TIMEOUT_MS, left());
    if (budget <= 0) throw new Error("시간 예산 소진");   // 남은 건 다음 턴에
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), budget);
    try { return await fetch(base + p, { ...opts, signal: ctl.signal, headers: { authorization: "Bearer " + token, ...SCOPE_HDRS, ...(opts.headers || {}) } }); }
    finally { clearTimeout(t); }
  };

  // ── 3) 상태 파일 — 실행 세션 단위. **직전 해석 결과(projDir)를 품는다.** ──
  //  🔴 왜 projDir 을 캐시하나: 이 훅은 PostToolUse 로도 돈다(Bash 포함). 서버 조회를 선검사보다 먼저 두면
  //   **도구를 쓸 때마다 게이트웨이 왕복**이 붙는다 — 한 턴에 Bash 를 100번 쓰면 왕복 100회다. 바뀐 게 없는
  //   흔한 경우에 네트워크를 0으로 만들려면 «어느 폴더를 볼지»를 네트워크 없이 알아야 하고, 그 답이 이 캐시다.
  //   소속이 턴 중에 바뀌면 캐시는 낡지만, 그때는 조기 종료가 한 번 헛돌 뿐이고 **Stop 판이 매 턴 전체 해석을
  //   다시 한다** — 낡음의 비용이 «한 사이클 늦음» 으로 유계다.
  const execId = executionSessionId(input);
  const statePath = path.join(os.tmpdir(), "lively-hooks", `push-${(execId || "anon").replace(/[^A-Za-z0-9._-]/g, "_")}.state`);
  const prevState = (() => { try { return JSON.parse(fs.readFileSync(statePath, "utf8")); } catch { return null; } })();

  // 걷기 — 실측 0.02~0.13ms(레포 서브트리·닷파일은 안 걷는다), 자료 1,000건이어도 ~9ms.
  const walkOf = async (dir) => {
    const t0 = Date.now();
    const l = await localFiles(dir);
    return { local: l, walkMs: Date.now() - t0, stamp: stampOf(l) };
  };
  //  로컬의 지문 — 파일마다의 (경로 · 크기 · 시각). 종전 «가장 늦은 시각 : 개수» 는 옛 시각을 단 파일로 바꿔치기한 것(압축 풀기 · cp -p)을 못 봤다.
  const stampOf = (l) => crypto.createHash("sha256").update(JSON.stringify(l.files.map((f) => [f.path, f.size, f.mtime]).sort((a, b) => (a[0] < b[0] ? -1 : 1))) + l.present.size).digest("hex");
  //  올릴 것이 없다고 확인한 로컬 — 이대로인 동안 도구 · 지시 판은 쉰다(#6793). 다 못 본 폴더 · 파일이 너무 많은 폴더는 종전처럼 늘 뜬다.
  const rest = (l, turnToo) => {
    if (l.truncated || l.bulk.length || l.seen.length > REST_MAX_PATHS) return;
    idle(turnToo ? ["PostToolUse", "UserPromptSubmit"] : ["PostToolUse"], REST_MS, l.seen);
  };

  // 3-a) 🔴 PostToolUse 저지연 경로 — **네트워크 앞에서** 끝낸다.
  //  · 지난 성공 이후 로컬이 그대로면 올릴 것이 없다 → 즉시 종료(왕복 0).
  //  · 걷기가 느린 폴더(자료 수천 건)면 스스로 물러나 최소 간격을 둔다 — 놓친 건 Stop 이 쓸어담는다.
  //  ⚠ Stop 은 이 경로를 타지 않는다. 로컬이 그대로여도 서버는 바뀔 수 있고(남이 중앙에서 문서를 지움) 그건
  //   push 가 충돌로 보고해야 할 사건이다 — 매 턴 대조하지 않으면 조용히 묻힌다(project-bidi.test.mjs ⑥).
  let pre = null;
  if (perTool && prevState && prevState.proj_dir && fs.existsSync(prevState.proj_dir)) {
    if (Number(prevState.walk_ms) > SLOW_WALK_MS && Date.now() - Number(prevState.at || 0) < SLOW_MIN_INTERVAL_MS) return;
    pre = await walkOf(prevState.proj_dir);
    if (pre.stamp === prevState.stamp && prevState.pushed_clean) { rest(pre.local, prevState.turn_clean === true); return; }   // 로컬 무변경 → 네트워크 안 탄다
  }

  // 3-b) 대상 해석 — 서버가 권위, 실패 시 마커 캐시. push 는 both 에서만 돈다(사람이 그렇게 정한 폴더).
  const target = (await askServer(jfetch, execId, process.env.LIVELY_NODE_ID)) ?? fromCache(cwd);
  const noTarget = () => idle(["PostToolUse"], 30_000);   // 올릴 자리가 없는 세션 — 도구마다 서버에 묻지 않는다(붙으면 턴 끝 판이 올린다)
  if (!target || !target.projectId || !target.projDir) { noTarget(); return; }
  // 서버가 canonical 슬롯을 지목했는데 cwd 가 이미 이 프로젝트의 구 work.mjs 폴더 안이면 그쪽이 이긴다.
  if (target.slot) { const legacy = legacyDirForCwd(cwd, target.projectId); if (legacy) { target.projDir = legacy; target.slot = false; } }
  const { projectId, projDir } = target;
  if (target.mode !== "both") { noTarget(); return; }
  if (!fs.existsSync(projDir)) return;                  // 올릴 폴더가 없다 — 만들지 않는다(push 는 읽기에서 시작한다)
  const lastPull = Number((readMarker(projDir) || {}).last_pull) || 0;

  // 선검사에서 **같은 폴더를** 이미 걸었으면 그 결과를 쓴다(두 번 걷지 않는다).
  const walked = (pre && prevState && prevState.proj_dir === projDir) ? pre : await walkOf(projDir);
  const { local, walkMs } = walked;
  const saveState = (extra) => {
    try { fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(statePath, JSON.stringify({ stamp: stampOf(local), at: Date.now(), walk_ms: walkMs, proj_dir: projDir, ...extra })); } catch { /* 무해 */ }
  };

  // 5) 서버 매니페스트 — '남이 그 사이 고쳤나'를 판정할 유일한 근거.
  let manifest;
  try { const r = await jfetch(`/api/ui/v6/projects/${projectId}/shared/manifest`); if (!r.ok) return; manifest = await r.json(); }
  catch { return; }
  const server = new Map((Array.isArray(manifest.files) ? manifest.files : []).map((f) => [nk(f.path), f]));

  const led = readLedger(projDir);
  const ledger = led.files, tombs = led.tombs;
  // 🔴 서버·로컬 어느 쪽이든 전체를 못 봤으면 '서버에 없음'/'로컬에 없음'이 **'안 보임'과 구분되지 않는다**.
  //  그 상태에서 신규 판정(→덮어쓰기)도 삭제 판정(→지우기)도 하면 안 된다. 수정분 올리기는 여전히 안전하다
  //  (매니페스트에 **있는** 파일만 근거로 삼으므로).
  const complete = !manifest.truncated && !local.truncated;

  // 6) 판정 — 올릴 것 / 충돌
  const push = [], conflicts = [], tombDrop = [];
  const heldKeys = new Set();   // 전체를 못 봐서 올리지 않고 둔 새 파일(정본 키) — 기록에 수를 남긴다(#5952: 종전엔 이 보류가 안 보였다)
  /** 로컬 파일 하나를 서버 목록 · 원장과 견줘 push / conflicts / heldKeys 에 넣는다(아무 데도 안 넣으면 «할 일 없음»).
   *  known = { s } 를 주면 서버 목록 대신 **그 경로를 서버에 직접 물어 얻은 상태**(s: { size, mtime }, 없으면 null)로 판정한다 —
   *  목록이 잘려 보류하던 파일도 그 경로의 상태를 알면 목록이 온전했을 때와 같은 결론이 나온다(아래 8-b). */
  const judgedS = new Map();    // 올릴 것으로 판정한 파일(정본 키) → 그 판정이 본 서버 상태({ size, mtime } 또는 없음 null). 큰 파일을 뒤에서 올릴 때 다시 견준다
  const judge = (f, known = null) => {
    if (f.size > BIG_MAX_BYTES) return;                              // 서버 상한을 넘는다 — 보내도 413 이다
    if (SERVER_OWNED.has(f.path)) return;                            // 서버 생성물 — 위 SERVER_OWNED 주석 참조
    const key = nk(f.path);                                          // 서버·원장 대조는 정본 키로(#1278b)
    const s = known ? known.s : server.get(key);
    if (!s) {
      // 서버에 없다 — **세 가지가 이 모습이다**: ① 진짜 새 문서 ② 남이 중앙에서 지운 문서를 우리가 아직 들고 있는 것
      // ③ 매니페스트 상한에 잘려 안 보이는 서버 문서. ②③ 을 ① 로 오인해 올리면 각각 **남의 삭제를 되살리고**,
      // **남의 최신본을 우리 옛본으로 덮는다**. 원장과 truncated 가 셋을 가른다.
      if (!complete && !known) { heldKeys.add(key); return; }       // ③ 가능성 — 모르면 안 올린다(수는 센다)
      // ② 기준선이 있다 = 한때 서버에서 받은 파일이다. 그 기준선은 **두 자리에** 있을 수 있다:
      //   files — 아직 원장에 남아 있음(pull 이 삭제를 아직 못 봄. 지운 파일이 최신이었으면 manifest.newest 가
      //           내려가 pull 이 `newest <= last_pull` 로 조기 종료하므로 이 상태가 오래 간다)
      //   tombs — pull 이 「서버에서 사라진 걸 봤다」고 옮겨 적음(#3787 — 원장 재작성에도 안 지워진다)
      //  판정은 **한 규칙**이다: 로컬이 기준선 그대로면 «중앙이 지운 그 파일» 이라 안 올리고, 다르면
      //  «삭제 뒤 로컬에서 새로 쓴 것» 이라 올린다. 두 자리를 다르게 판정하면 같은 상황이 pull 타이밍에 따라
      //  갈린다 — 그게 지금 «로컬에서 고쳤는데 영영 안 올라가는» 자리였다.
      const baseline = ledger[key] || tombs[key];
      if (baseline) {
        if (f.size === baseline.size && f.mtime === baseline.mtime) {
          conflicts.push({ path: f.path, why: "받아둔 문서인데 서버에서 사라짐(중앙에서 삭제된 듯) — 되살리지 않고 로컬에 그대로 둠(올리려면 파일을 고치세요)", held_mtime: baseline.mtime, last_pull: lastPull });
          return;
        }
        if (tombs[key]) tombDrop.push(key);                          // 고쳤다 → 묘비를 걷고 올린다
      }
      push.push(f); judgedS.set(key, null);                          // ① 진짜 새 문서(기준선 없음) 또는 삭제 뒤 새로 씀
      return;
    }
    if (f.size === s.size && f.mtime <= s.mtime) return;             // 로컬이 서버와 같거나 더 옛것 → 할 일 없음
    // 여기부터 로컬이 서버와 다르다. 서버가 우리 기준선 이후로 바뀌었으면 **남이 고친 것**이다.
    //  ★ 기준선은 둘이다 (#4135, 2026-09-28).
    //   ① 원장의 그 파일 항목 — «마지막으로 양쪽이 일치한 서버 버전»(받았거나 · **우리가 올렸거나**, 위 ⑧ 이 적는다).
    //      서버 사본이 지금도 그 (mtime,size) 그대로면 그 뒤로 아무도 안 고쳤다 → 로컬 수정분을 올려도 남의 작업이 안 사라진다.
    //   ② 워터마크(last_pull) — 원장에 항목이 없는 파일의 근거(종전 규칙 그대로).
    //  종전엔 ②만 봤다. 그러면 **우리가 올린 파일**은 서버 mtime(= 우리가 올린 시각)이 last_pull 보다 늘 뒤라, 그 파일을 한 번 더
    //  고치면 «남이 고쳤을 수 있음» 으로 보고 영영 안 올렸다. pull 은 로컬이 기준선과 다른 파일이 있으면 수렴을 못 해 last_pull 을
    //  못 올리고, push 는 last_pull 이 낮아 못 올리는 맞물림이라 스스로 풀리지도 않았다.
    //  (실측: 프로젝트 4135 — 마커에 last_pull 없음 · 시안 HTML 의 첫 판만 올라가 있고 고친 판 셋이 하루 동안 충돌로 남음.
    //   사람은 자료 칸에서 깨진 첫 판을 봤다.)
    const held = ledger[key];
    const serverIsBaseline = !!held && typeof held.mtime === "number" && held.mtime === s.mtime && held.size === s.size;
    if (!serverIsBaseline && s.mtime > lastPull) { conflicts.push({ path: f.path, why: "서버도 우리가 마지막으로 받은 뒤에 바뀜(남의 작업일 수 있음)", server_mtime: s.mtime, local_mtime: f.mtime, last_pull: lastPull }); return; }
    push.push(f); judgedS.set(key, { size: s.size, mtime: s.mtime }); // 로컬만 바뀜 → 안전하게 올린다
  };
  for (const f of local.files) judge(f);

  // 7) 판정 — 지울 것. **원장에 있는 것만** 후보다(= pull 이 실제로 받아준 것 = '한때 우리가 들고 있던 것').
  //    (#4609 부터 pull 은 «바이트가 같다고 확인한» 로컬 파일도 원장에 적는다 — 같은 경로에 같은 내용이면 받은 파일과
  //     같게 본다. 그 로컬 파일을 지우면 여기서 서버본 삭제가 전파된다.)
  const del = [], ledgerDrop = [], ledgerDropAfterPush = [];
  if (complete) {
    for (const [p, baseline] of Object.entries(ledger)) {
      if (!baseline || typeof baseline.mtime !== "number") continue; // 기준선이 온전치 않으면 판정 불가
      if (local.present.has(p)) continue;                            // 로컬에 있다 — 삭제가 아니다
      if (local.skipped.some((pre) => p.startsWith(pre))) continue;  // git 서브트리 밑 — '없음'이 아니라 '안 봄'
      if (SERVER_OWNED.has(p)) continue;                             // 서버 생성물 — 지우면 규칙이 사라진다
      const s = server.get(p);
      if (!s) { ledgerDrop.push(p); continue; }                      // 서버에도 이미 없다 — 원장만 정리
      // 서버가 우리가 받은 그 버전 **그대로**일 때만 지운다. 한 톨이라도 다르면 남이 손댄 것이다.
      if (s.mtime !== baseline.mtime || s.size !== baseline.size) {
        conflicts.push({ path: p, why: "로컬에서 지웠지만 서버본이 우리가 받은 뒤 바뀜(남의 작업) — 지우지 않음", server_mtime: s.mtime, held_mtime: baseline.mtime });
        continue;
      }
      del.push({ key: p, path: s.path });   // 서버가 준 실제 경로로 지운다(정본 키와 다를 수 있다)
    }
  }

  // 7-b) 답에 적어 준 파일(머리말 ⑥) — Stop 판에서만, 마지막 답을 주는 하네스에서만. 사람이 곧 누를 경로이므로
  //    올릴 것 가운데 **먼저** 올린다(한 턴 상한 · 데드라인에 밀리지 않게).
  const stopEvent = String(input.hook_event_name || input.hookEventName || "") === "Stop";
  const reply = stopEvent ? (input.last_assistant_message ?? input.lastAssistantMessage) : null;
  const mentioned = (typeof reply === "string" && reply.trim()) ? answerFiles(reply, projDir, projectId) : [];
  if (mentioned.length) {
    // walk 가 보지 않은 것(더미 폴더 밑 · 잘린 뒤쪽)도 위 6) 과 **같은 판정**에 태운다 — 서버에 이미 있는 파일을 로컬에서 고쳤으면
    //  그 수정분이 올라가야 사람이 옛 판을 열지 않는다(남이 고친 것이면 충돌로 남는다).
    const walked = new Set(local.files.map((f) => nk(f.path)));
    for (const m of mentioned) if (!walked.has(m.key)) judge(m);
    const first = new Set(mentioned.map((m) => m.key));
    push.sort((a, b) => Number(first.has(nk(b.path))) - Number(first.has(nk(a.path))));   // 안정 정렬 — 나머지 순서는 그대로
  }

  // 8) 업로드(원자적 PUT — 서버가 임시파일→rename, #797) → 삭제. 개별 실패는 다음 턴 재시도.
  //    상한(MAX_PUSH)·데드라인에 걸려 못 한 건 **개수를 남긴다** — 조용히 잘리면 "다 올라갔다"로 읽힌다.
  let todo = push.length + del.length;
  const ledgerSet = {};   // 올리기 성공분의 새 기준선 — 아래 ⑨ 에서 원장에 반영
  const putKeys = new Set(), failedKeys = new Set();   // 이번 실행에서 올라간 것 · 올리다 실패한 것(정본 키)
  let deleted = 0, delFailed = 0;
  /** 파일 하나를 올리고 기준선을 맞춘다 → 성공했나. 정상 올리기와 8-b(답에 적힌 파일)가 **같은 길**을 쓴다. */
  const putOne = async (f) => {
    const key = nk(f.path);
    try {
      const body = await fsp.readFile(f.abs);
      const r = await jfetch(`/api/ui/v6/projects/${projectId}/file?path=${encodeURIComponent(key)}`, {
        method: "PUT", headers: { "content-type": "application/octet-stream" }, body,
      });
      if (!r.ok) { failedKeys.add(key); return false; }
      putKeys.add(key); failedKeys.delete(key);
      // 🔴 올린 뒤 **로컬 mtime 을 서버 결과값에 맞추고 기준선으로 적는다** — pull 이 다운로드 후 utimes 로 하는 것과
      //  대칭이다. 불변식: *성공적으로 싱크된 파일은 로컬 mtime == 서버 mtime == 기준선 mtime*. 어긋난 것만이 변경이다.
      //  이걸 안 하면 우리가 올린 파일이 영원히 '기준선과 다른 로컬'로 남아 → 다음 pull 이 보호(=수렴 불가) → 그다음
      //  push 가 자기 업로드를 '남의 변경'으로 오인해 **영구 거짓 충돌**을 낸다. 같은 파일 두 번 고치는 게 안 된다는 뜻.
      const meta2 = await r.json().catch(() => ({}));
      if (typeof meta2.mtime === "number") {
        // 초 단위 수 + 0.5ms 로 찍는다 — Date 를 넘기면 Node 18~22 에서 절반쯤이 1ms 내려 찍혀 «받은 그대로» 판정이
        //  어긋난다(#4609 실측, pull 훅 stampMtime 과 같은 이유).
        //  올리는 동안 파일이 그대로였으면 우리가 찍은 새 시각을 지문에도 옮긴다(#6793) — 안 그러면 방금 올린 파일 때문에 다음 도구 호출이 서버를 한 번 더 다녀온다.
        const row = local.seen.find((x) => x[0] === f.abs);
        const intact = (() => { try { const st = fs.statSync(f.abs); return !!row && st.mtimeMs === row[1] && st.size === row[2]; } catch { return false; } })();
        const settle = () => {
          const st = fs.statSync(f.abs), item = local.files.find((x) => x.abs === f.abs);
          if (intact && item && st.size === row[2] && Math.floor(st.mtimeMs) === meta2.mtime) { row[1] = st.mtimeMs; item.mtime = meta2.mtime; }
        };
        try { const s = (meta2.mtime + 0.5) / 1000; fs.utimesSync(f.abs, s, s); settle(); } catch { /* 실패해도 아래 기준선이 안 맞을 뿐 — 다음 pull 이 바로잡는다 */ }
        ledgerSet[key] = { mtime: meta2.mtime, size: typeof meta2.size === "number" ? meta2.size : f.size };
      } else {
        // 구 게이트웨이(mtime 미반환) → 기준선을 **모른다**. 거짓 기준선을 적느니 지운다(원장 없음 = fail-safe).
        //  다음 pull 이 종전 휴리스틱으로 받아가며 기준선을 다시 세운다.
        ledgerDropAfterPush.push(key);
      }
      return true;
    } catch { failedKeys.add(key); return false; }
  };
  const isBig = (f) => f.size > INLINE_MAX_BYTES;                    // 큰 파일은 여기서 올리지 않는다 — 아래 8-c 가 뒤에서 올린다
  for (const f of push.filter((x) => !isBig(x)).slice(0, MAX_PUSH)) {
    if (left() <= 0) break;
    await putOne(f);
  }
  for (const d of del.slice(0, MAX_DELETE)) {
    if (left() <= 0) break;
    try {
      const r = await jfetch(`/api/ui/v6/projects/${projectId}/file?path=${encodeURIComponent(d.path)}`, { method: "DELETE" });
      if (r.ok) { deleted++; ledgerDrop.push(d.key); } else delFailed++;
    } catch { delFailed++; }
  }

  // 8-b) 답에 적어 준 파일은 **지금 내용이** 서버에 올라가 있어야 한다(머리말 ⑥, #5952).
  //    위에서 못 올라간 것 — ④ 로 보류한 새 파일 · 크기 상한 · 충돌 · 실패 · 데드라인 — 을 하나씩 본다.
  //    🔴 6) 이 보류한 것은 **그 경로 하나를 서버에 직접 묻는다**(HEAD — 있나 · 크기 · 시각). 목록이 잘렸으면 «목록에 없음» 은
  //     «안 보임» 일 수 있고, 그때 그냥 올리면 남의 최신본을 우리 옛본으로 덮는다(④). 직접 물어 얻은 상태로 6) 과 **같은 판정**을
  //     다시 한다 — 없으면 새 문서, 있으면 «같은 판 / 로컬만 바뀜 / 남도 고침(충돌)» 을 목록이 온전했을 때와 똑같이 가른다.
  //     «있다» 만 보고 넘어가면 안 된다 — 서버의 판이 지금 내용과 다르면 사람은 그 경로에서 옛 판을 연다.
  //     옛 자리에서 옮겨 간 파일을 따라가 준 200(X-File-Moved-To)은 «이 경로엔 없다» 로 읽는다.
  const UNFINISHED_SMALL = "올리기를 마치지 못함(통신 실패 또는 시간 부족 — 다음 턴에 다시 시도)";
  const unopenable = [];   // 답에 적었는데 지금 내용이 끝내 서버에 없는 것 [{ path, why }]
  const bigMentioned = []; // 답에 적은 큰 파일 가운데 올릴 것 — 8-c 가 뒤에서 올린다
  if (mentioned.length) {
    const localByKey = new Map(local.files.map((f) => [nk(f.path), f]));
    const pushKeys = new Set(push.map((f) => nk(f.path)));           // 6) 이 «올려도 안전하다» 고 판정한 것
    const UNFINISHED = UNFINISHED_SMALL;
    for (const m of mentioned) {
      if (putKeys.has(m.key)) continue;                              // 방금 올렸다
      const c = conflicts.find((x) => nk(x.path) === m.key);
      if (c) { unopenable.push({ path: m.path, why: c.why }); continue; }   // 6) 이 «올리면 안 된다» 고 한 것 — 뒤집지 않고 알린다
      const f = localByKey.get(m.key) || m;                          // walk 가 본 항목 우선
      if (pushKeys.has(m.key)) {                                     // 올려야 하는데 위에서 못 올렸다(실패 · 데드라인) — 한 번 더
        if (isBig(f)) bigMentioned.push(m);                          // 큰 파일 — 8-c 가 뒤에서 올리고, 끝났는지 거기서 본다
        else if (left() <= 0 || !(await putOne(f))) unopenable.push({ path: m.path, why: UNFINISHED });
        continue;
      }
      // 여기부터는 6) 이 아무 데도 넣지 않은 것 — 서버와 같은 판 · 크기 상한 · ④ 보류.
      let s = server.get(m.key) || null;
      const listed = !!s;
      if (!listed) {
        let status = 0, stamp = null;
        const num = (v) => (v == null || String(v).trim() === "" ? NaN : Number(v));   // 머리가 없거나 비었으면 «모른다»(Number("") 는 0 이다)
        try {
          const r = await jfetch(`/api/ui/v6/projects/${projectId}/file?path=${encodeURIComponent(m.key)}&download=1`, { method: "HEAD" });
          status = r.status === 200 && r.headers.get("x-file-moved-to") ? 404 : r.status;
          if (status === 200) stamp = { size: num(r.headers.get("x-file-size")), mtime: num(r.headers.get("x-file-mtime")) };
        } catch { status = 0; }
        if (!(status === 404 || (status === 200 && Number.isFinite(stamp.size) && Number.isFinite(stamp.mtime)))) {
          // 모른다 — 있는지(권한 · 서버 오류 · 그 이름의 폴더(400) · 통신 실패 · 시간 부족), 또는 어느 판인지(크기 · 시각을 주지 않는 옛 게이트웨이).
          //  조용히 넘어가면 사람은 열리지 않거나 옛 판이 열리는 경로를 받는다. 받은 그대로인 파일(원장 기준선과 같음)만 넘어간다.
          const b = ledger[m.key];
          const asReceived = !!b && f.size === b.size && f.mtime === b.mtime;
          if (status === 200) { if (!asReceived) unopenable.push({ path: m.path, why: "서버에 있는 판이 지금 내용과 같은지 확인하지 못함(서버가 크기 · 시각을 주지 않음)" }); }
          else if (!manifest.truncated) unopenable.push({ path: m.path, why: "서버에 없는데 " + UNFINISHED });   // 목록이 온전하면 «목록에 없음» 이 곧 «서버에 없음»
          else if (!asReceived) unopenable.push({ path: m.path, why: `서버에 올라가 있는지 확인하지 못함(${status ? "서버 응답 " + status : "통신 실패 또는 시간 부족"} — 다음 턴에 다시 시도)` });
          continue;
        }
        s = status === 200 ? stamp : null;
        heldKeys.delete(m.key);                                      // 이 경로의 서버 상태를 직접 확인했다 — «못 봐서 둔 것» 이 아니다
      }
      if (f.size > BIG_MAX_BYTES) {                                  // 서버 상한 — 서버에 같은 판이 있을 때만 괜찮다
        if (!(s && f.size === s.size && f.mtime <= s.mtime)) {
          unopenable.push({ path: m.path, why: `${Math.round(BIG_MAX_BYTES / 1048576)}MiB 를 넘는 파일이라 올리지 않음(${mib(f.size)} — 서버가 받는 상한)${s ? " — 서버에는 다른 판이 있음" : ""}` });
        }
        continue;
      }
      if (listed) continue;                                          // 목록에서 본 것 — 6) 이 «서버와 같은 판» 으로 판정했다
      const np = push.length, nc = conflicts.length;
      judge(f, { s });                                               // 직접 물어 얻은 상태로 6) 과 같은 판정
      if (push.length > np) {
        pushKeys.add(m.key); todo++;                                 // 보류하던 것 — 이제 올릴 것에 든다(남은 수 계산)
        if (isBig(f)) bigMentioned.push(m);
        else if (left() <= 0 || !(await putOne(f))) unopenable.push({ path: m.path, why: UNFINISHED });
      } else if (conflicts.length > nc) {
        unopenable.push({ path: m.path, why: conflicts[conflicts.length - 1].why });   // 남도 고침 · 중앙에서 지움 — 뒤집지 않고 알린다
      }                                                              // 둘 다 아니면 서버에 같은 판(또는 더 새 판)이 있다
    }
  }

  // 8-c) 큰 파일(INLINE_MAX_BYTES 초과) — 분리된 프로세스에 넘겨 **뒤에서** 올린다(위 «큰 파일»). 턴은 기다리지 않는다.
  //    · PostToolUse 판은 넘기지 않는다 — 턴 중에 여러 번 고쳐 쓰는 큰 파일(영상 · 묶음)을 도구를 쓸 때마다 다시 올리게 된다.
  //      Stop · UserPromptSubmit · SessionStart 판이 넘긴다(턴에 한두 번).
  //    · 이미 올리는 판이 살아 있으면 새로 띄우지 않는다 — 그 판이 끝난 뒤의 턴이 남은 것을 넘긴다.
  //    · 답에 적은 큰 파일만은 남은 시간 동안 그 판의 기록을 보며 기다린다(BG_WAIT_MAX_BYTES 까지). 그 안에 끝나면
  //      «올라갔다», 아니면 «뒤에서 올리는 중» 으로 알린다(사람이 지금 누르면 아직 안 열린다 — 사실대로).
  //    · 서버가 조건부 올리기를 지키지 않으면(cond_put 없음) 넘기지 않는다.
  const bigAll = push.filter(isBig);
  let bgHanded = 0, bgBytes = 0, bgGaveUp = [];
  if (bigAll.length && !perTool) {
    const bigByKey = new Map(bigAll.map((f) => [nk(f.path), f]));
    const sig = (f) => `${f.size}:${f.mtime}`;
    const condPut = manifest.cond_put === true;                      // 서버가 조건부 올리기를 지킨다(위 «큰 파일» 🔴)
    // 같은 판을 BG_MAX_TRIES 번 못 올렸으면 더 넘기지 않는다. 한 번이라도 못 올린 것은 뒤로 보낸다(다른 파일을 굶기지 않게).
    const tries = readTries(projDir);
    const triedN = (f) => { const p = tries[nk(f.path)]; return p && p.sig === sig(f) ? Number(p.n) || 0 : 0; };
    const gaveUp = new Map(bigAll.filter((f) => triedN(f) >= BG_MAX_TRIES).map((f) => [nk(f.path), (tries[nk(f.path)] || {}).why || ""]));
    bgGaveUp = [...gaveUp].map(([key, why]) => ({ path: bigByKey.get(key).path, why }));
    const queue = bigAll.filter((f) => !gaveUp.has(nk(f.path))).sort((a, b) => triedN(a) - triedN(b));
    let run = null, spawnFailed = false, started = 0;
    if (bgAlive(projDir)) run = readBg(projDir);                     // 살아 있는 판에 얹힌다(그 판이 무엇을 넘겨받았는지는 기록이 말한다)
    else if (condPut && queue.length) {
      const id = crypto.randomBytes(6).toString("hex");
      const files = queue.slice(0, MAX_PUSH).map((f) => ({ key: nk(f.path), abs: f.abs, size: f.size, mtime: f.mtime, s: judgedS.get(nk(f.path)) || null }));
      run = spawnBigPush({ id, projectId, projDir, base, files }, token) ? { id, sigs: Object.fromEntries(files.map((f) => [f.key, sig(f)])) } : null;
      if (run) { bgHanded = files.length; bgBytes = files.reduce((n, f) => n + f.size, 0); started = Date.now(); } else spawnFailed = true;
    }
    // 그 판이 **지금 이 내용**을 넘겨받았나 — 살아 있던 판에 얹히는 경우, 같은 이름의 옛 판을 넘겨받았을 수 있다.
    const handed = (key) => !!run && !!run.sigs && bigByKey.has(key) && run.sigs[key] === sig(bigByKey.get(key));
    // 답에 적은 큰 파일은 남은 시간 동안 그 판의 기록을 보며 기다린다 — 그 안에 끝날 만한 크기일 때만.
    const waiting = bigMentioned.filter((m) => handed(m.key) && bigByKey.get(m.key).size <= BG_WAIT_MAX_BYTES);
    const WAIT_LEFT_MS = 400;                                        // 기록 · 상태를 쓸 시간은 남긴다
    let seen = null, neverStarted = false;
    while (waiting.length) {
      const o = readBg(projDir);
      if (o && o.id === run.id) {
        seen = o;
        const settled = new Set([...(o.done || []), ...(o.failed || []).map((x) => x.key)]);
        if (waiting.every((m) => settled.has(m.key)) || o.ended) break;
      } else if (started && Date.now() - started > BG_START_MS) { neverStarted = true; break; }   // 띄웠는데 기록이 없다 — 잠금을 못 잡았거나 뜨지 못했다
      if (left() <= WAIT_LEFT_MS) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    const done = new Set((seen ? seen.done || [] : []).filter(handed));
    const failedWhy = new Map((seen ? seen.failed || [] : []).filter((x) => x && handed(x.key)).map((x) => [x.key, x.why]));
    for (const k of done) putKeys.add(k);                            // 뒤에서 올라갔다 — 원장 · mtime 은 그 판이 맞췄다
    for (const m of bigMentioned) {
      if (done.has(m.key)) continue;
      const size = mib((bigByKey.get(m.key) || m).size);
      const say = (why) => unopenable.push({ path: m.path, why: `큰 파일(${size}) — ${why}` });
      if (gaveUp.has(m.key)) say(`${BG_MAX_TRIES}번 올리지 못해 멈춤(${gaveUp.get(m.key)}). 파일을 다시 저장하면 다시 올림`);
      else if (failedWhy.has(m.key)) say(`올리지 못함: ${failedWhy.get(m.key)}`);
      else if (!condPut && !run) say("이 서버는 큰 파일 올리기를 아직 받지 않음(게이트웨이를 올려야 함)");
      else if (spawnFailed || neverStarted) say("뒤에서 올릴 프로세스가 시작되지 않음 — 다음 턴에 다시 시도");
      else if (handed(m.key)) say("뒤에서 올리는 중 — 다 올라간 뒤에 열림");
      else say("앞서 넘긴 다른 큰 파일을 아직 올리는 중 — 다음 턴에 올림");
    }
  }
  const pushed = putKeys.size, failed = failedKeys.size + delFailed;

  // 9) 원장 갱신 — **우리가 방금 확인한 것만** 손댄다.
  //    · 올리기 성공분 → 서버가 돌려준 결과값을 기준선으로(위 ⑧ 불변식). 이건 '받은 적 있다'가 아니라
  //      '지금 서버본이 곧 우리 것'이라 과다 주장이 아니다 — 서버가 그 바이트를 갖고 있다고 방금 응답했다.
  //    · 사라진 게 확실한 것(서버에도 없음 · 우리가 지움) → 제거. 안 빼면 우리가 지운 파일이 원장에 남고,
  //      삭제로 서버 newest 가 낮아져 pull 이 조기 종료하면 영영 남는다.
  if (ledgerDrop.length || ledgerDropAfterPush.length || tombDrop.length || Object.keys(ledgerSet).length) {
    try {
      // 지금 원장 위에 우리 변경만 얹는다 — 훅을 시작할 때 읽은 사본 위에 쓰면 그사이 뒤에서 올리는 판(8-c)이 적은
      //  기준선이 지워진다(기준선이 없으면 그 파일의 다음 수정분이 «남의 작업» 으로 읽혀 영영 안 올라간다 — #4135).
      //  지금 원장을 못 읽으면(쓰는 중 · 깨짐) 종전대로 시작할 때의 사본을 쓴다.
      const cur = readLedger(projDir);
      const next = { ...(cur.bad ? ledger : cur.files), ...ledgerSet };
      for (const p of [...ledgerDrop, ...ledgerDropAfterPush]) delete next[p];
      const nextTombs = { ...(cur.bad ? tombs : cur.tombs) };
      for (const p of tombDrop) delete nextTombs[p];                 // 고쳐서 올렸다 → 묘비 해제
      for (const p of Object.keys(ledgerSet)) delete nextTombs[p];   // 올라간 건 더 이상 묘비가 아니다
      writeLedger(projDir, next, nextTombs);
    } catch { /* 실패는 무해 — 다음 pull 이 다시 쓴다 */ }
  }

  // 10) 결과를 사람이 볼 수 있게 남긴다(호스트 로컬 — 동기화 안 됨). 충돌은 **조용히 사라지면 안 된다**:
  //    자동 up 은 확인할 사람이 없으므로(수동 업로드의 #877 confirm 과 다름) 기록이 유일한 표면이다.
  //    `lively status` 가 이 파일을 읽어 보여준다. **해결된 충돌이 남아 보이면 안 되므로** 조건 없이 덮어쓴다
  //    (여기까지 왔다는 건 판정을 끝냈다는 뜻 — 그때의 결론이 곧 현재 상태다).
  //    unopenable 은 **지난 답**에 대한 기록이다 — 답을 판정한 판(Stop + 마지막 답)이 새로 쓴다. 그 밖의 판(PostToolUse 등)이
  //    빈 값으로 덮으면 서버에 여전히 없는데 `lively status` 가 깨끗해 보이므로, 아직 풀리지 않은 것은 이어 적는다.
  //    기록에서 빠지는 때: 올라갔을 때 · 로컬에서 없어졌을 때 · 서버에 같은 판이 생겼을 때 · **다음 답을 판정했을 때**(그 답에
  //    다시 적히지 않았으면 풀리지 않았어도 빠진다 — 그 턴에 이미 한 번 붙잡아 사람에게 알렸다).
  let unopenableKept = unopenable;
  if (!(stopEvent && typeof reply === "string" && reply.trim())) {
    try {
      const prev = JSON.parse(await fsp.readFile(path.join(projDir, ".lively", "sync-up.json"), "utf8"));
      unopenableKept = (Array.isArray(prev.unopenable) ? prev.unopenable : []).filter((x) => {
        if (!x || typeof x.path !== "string" || typeof x.why !== "string") return false;
        const segs = x.path.split("/");
        if (segs.some((seg) => !seg || seg === "." || seg === "..")) return false;
        const key = nk(x.path);
        if (putKeys.has(key)) return false;                          // 이번에 올라갔다
        let st; try { st = fs.lstatSync(path.join(projDir, ...segs)); } catch { return false; }   // 로컬에서 사라졌다
        const sv = server.get(key);
        return !(sv && st.size === sv.size && Math.floor(st.mtimeMs) <= sv.mtime);   // 서버에 같은 판이 있으면 풀렸다
      }).slice(0, ANSWER_MAX).map((x) => ({ path: x.path, why: x.why }));
    } catch { unopenableKept = []; /* 지난 기록이 없거나 깨짐 */ }
  }
  try {
    await fsp.writeFile(path.join(projDir, ".lively", "sync-up.json"),
      JSON.stringify({
        at: new Date().toISOString(), pushed, deleted, failed,
        remaining: Math.max(0, todo - pushed - deleted - failed),   // 상한·데드라인에 걸려 다음 턴으로 밀린 것
        conflicts,
        // ── 올리지 않고 둔 것(#5952) — 종전 기록은 «올림 0 · 실패 0 · 남음 0» 이라 «올릴 것이 없다» 와 구분되지 않았다 ──
        held: heldKeys.size,                                         // 전체를 못 봐서(④) 올리지 않고 둔 새 파일 수
        truncated: complete ? null : { local: !!local.truncated, server: !!manifest.truncated },   // 무엇을 다 못 봤나
        bulk: local.bulk || [],                                      // 통째로 뺀 더미 폴더 [{ path, files }]
        background: bgHanded ? { files: bgHanded, bytes: bgBytes } : null,   // 이번에 뒤에서 올리도록 넘긴 큰 파일(8-c)
        background_gave_up: bgGaveUp,                                // 여러 번 올리지 못해 더 넘기지 않는 큰 파일 [{ path, why }] — 파일을 다시 저장하면 풀린다
        unopenable: unopenableKept,                                  // 지난 답에 적었는데 지금 내용이 서버에 없는 파일 [{ path, why }]
      }, null, 2) + "\n");
  } catch { /* 기록 실패는 무해 */ }

  // 11) 선검사 상태 저장(#3787) — **완주했을 때만** pushed_clean 을 세운다. 남은 게 있는데 clean 으로 적으면
  //    다음 PostToolUse·Stop 이 "로컬 무변경" 으로 오판해 밀린 업로드를 영영 안 한다(워터마크 규율과 같은 자).
  //    PostToolUse 판이 일부러 넘기지 않은 큰 파일(8-c)은 «남은 것» 으로 치지 않는다 — 치면 그 파일이 올라갈 때까지
  //    도구를 쓸 때마다 선검사를 못 넘겨 게이트웨이를 왕복한다. 그 파일은 턴 끝(Stop — 선검사를 타지 않는다)이 넘긴다.
  const bigSkipped = perTool ? bigAll.filter((f) => !putKeys.has(nk(f.path))).length : 0;
  const clean = failed === 0 && todo - pushed - deleted - bigSkipped === 0;
  const turnClean = clean && bigSkipped === 0;                       // 큰 파일이 남았으면 지시 판은 쉬지 않는다 — 그 판이 뒤로 넘긴다(8-c)
  saveState({ pushed_clean: clean, turn_clean: turnClean });
  if (clean) rest(local, turnClean);

  // 12) 답에 적은 파일이 끝내 서버에 없으면 이 턴을 **한 번** 붙잡는다(머리말 ⑥). 기록 · 상태를 다 남긴 뒤다.
  //    unopenable 은 Stop 판에서만 찬다 — 다른 판의 stdout 은 러너가 맥락으로 싣기 때문에 아무것도 쓰지 않는다.
  //    이미 Stop 훅으로 한 번 이어 간 턴이면 쓰지 않는다(러너도 한 번 더 거른다 — 조직 훅 하나가 턴을 끝없이 붙잡지 않게).
  if (unopenable.length && !(input.stop_hook_active === true || input.stopHookActive === true)) {
    const line = JSON.stringify({ decision: "block", reason: blockReason(unopenable, projDir) }) + "\n";
    await new Promise((resolve) => { try { process.stdout.write(line, () => resolve()); } catch { resolve(); } });   // 다 쓴 뒤에 끝낸다
  }
})().then(() => process.exit(0)).catch(() => process.exit(0));
