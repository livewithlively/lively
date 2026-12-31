// 분산 노드(#869) — 게이트웨이 ↔ 노드 에이전트 단일 WSS 위의 멀티플렉스 프로토콜.
// 연결 방향은 항상 노드 → 게이트웨이(아웃바운드 전용 — 노드는 포트를 열지 않는다, F1).
// 프레임 2종:
//  - 텍스트 프레임 = JSON 제어 메시지(아래 NodeMsg/GwMsg).
//  - 바이너리 프레임 = attach 채널의 PTY 데이터: [1B kind=0x01][4B BE chan][payload...]
//    (tmux -CC 출력은 멀티바이트가 프레임 경계에서 쪼개질 수 있어 서버가 디코드하지 않고
//     바이트 그대로 릴레이한다 — terminal-pty 와 동일 원칙.)
import type { SessionInfo } from "../terminal/terminal-sessions.js";
import type { KeepAwakeStatus } from "./keep-awake.js";   // #1849 — hello 로 보고하는 잠자기 억제 상태(타입만)
import type { WorkerRunSnapshot } from "../apps/worker-host.js";

export const NODE_WS_PATH = "/node/ws";
export const PROTO_VER = 1;

/**
 * 노드 채널 close 코드 — **이 노드가 게이트웨이 자신이 도는 박스다**(#2592). 종결 코드다: 재연결해도 결과가 같다.
 *
 * 게이트웨이 쪽 사연은 self-node.ts 머리말. 여기(공유 프로토콜)에 두는 이유는 **끊는 쪽과 끊기는 쪽이 같은 값을
 *  봐야 하기 때문**이다 — 에이전트는 이 코드를 받으면 백오프 재연결 루프를 돌지 않고 사유를 남기고 끝낸다.
 *  4426(proto-ver-mismatch)과 같은 부류이고, 4462(node-offline, 일시 상태)와는 반대다.
 */
export const CLOSE_SELF_NODE = 4409;

// 게이트웨이 주소 → 노드 채널 WSS. 에이전트가 쓰지만 **여기** 두는 이유: agent.ts 는 임포트 즉시
//  환경변수를 검사하고 종료하는 실행 스크립트라 테스트가 못 붙는다(그래서 이 규칙이 오래 안 지켜졌다).
//  ⚠ pathname 을 **덮어쓰면 안 된다**(실측 #1541): 서브패스로 서비스되는 게이트웨이
//   (프리뷰 `https://호스트/preview/<env>`, 리버스프록시 하위 마운트)의 접두사가 통째로 날아가
//   전혀 다른 게이트웨이에 붙는다. 실제로 프리뷰에 등록한 윈도우 노드가 `wss://dev.lvly.io/node/ws`
//   (운영)로 연결돼, 브라우저(프리뷰)에선 그 노드가 영영 안 보이고 attach 가 무한 재시도했다.
//   등록한 곳과 붙는 곳은 **같은 오리진 + 같은 베이스경로**여야 한다.
export function nodeWsUrl(base: string): string {
  const u = new URL(base);
  u.protocol = u.protocol === "http:" ? "ws:" : u.protocol === "https:" ? "wss:" : u.protocol;
  u.pathname = u.pathname.replace(/\/+$/, "") + NODE_WS_PATH;   // 베이스경로를 보존하고 이어붙인다
  u.search = "";
  u.hash = "";
  return u.toString();
}

// 바이너리 채널 프레임 kind. 현재 PTY 데이터 하나 — 추후 파일 스트림 등 확장 여지.
export const FRAME_PTY = 0x01;

export function encodeChanFrame(chan: number, payload: Buffer | Uint8Array): Buffer {
  const head = Buffer.allocUnsafe(5);
  head.writeUInt8(FRAME_PTY, 0);
  head.writeUInt32BE(chan >>> 0, 1);
  return Buffer.concat([head, Buffer.isBuffer(payload) ? payload : Buffer.from(payload)]);
}

export function decodeChanFrame(buf: Buffer): { kind: number; chan: number; payload: Buffer } | null {
  if (buf.length < 5) return null;
  return { kind: buf.readUInt8(0), chan: buf.readUInt32BE(1), payload: buf.subarray(5) };
}

// 노드 리소스 스냅샷(P2 §10) — 상시 노출(상태 push 에 동봉). 스케줄러의 리소스-적합 배치 입력.
export interface NodeResources {
  codex_version?: string; // 새 세션이 쓰는 중앙 검증판. 기존 노드·수동 고정은 생략
  cpus: number; load1: number;            // 논리 코어 수 · 1분 로드애버리지
  mem_total_mb: number; mem_free_mb: number;
  disk_total_mb: number; disk_free_mb: number; // 공유 워크스페이스 루트 기준
}

// ── 제어 메시지(JSON 텍스트 프레임) ──
// 노드 → 게이트웨이
// hello — 노드가 붙자마자 자기 신원을 밝힌다.
//  ver     = 프로토콜 버전(PROTO_VER). 게이트웨이가 대조한다 — 다르면 프레임 해석이 어긋나므로 붙이면 안 된다.
//  agentVer= **도는 번들 자신의 지문**(sha256 12hex — 키트의 kit-version 과 같은 모델: "설치가 반영하는 바이트가 곧
//            버전"이라 사람이 숫자를 올릴 필요도, 빠뜨릴 일도 없다). 게이트웨이가 서빙본 지문과 비교해 최신 여부를 안다.
//  caps    = **이 빌드가 실제로 구현한 op 목록**(NODE_OPS). 버전은 '어떤 바이트냐'지 '무엇을 할 수 있냐'가 아니다 —
//            그 질문엔 노드가 직접 답해야 한다. 없으면 구 노드 → v1 기준선으로 간주(nodeCaps).
//  harnesses = **이 PC 에서 실제로 세션을 띄울 수 있는 하네스**(#1713) = 이 번들의 카탈로그 ∩ PATH 에 있는 실행 파일.
//            caps 와 같은 이유로 노드가 직접 답한다 — 게이트웨이는 남의 PC 에 무엇이 깔렸는지 알 방법이 없고,
//            번들이 낡았는지도 이 값이 스스로 말한다(옛 빌드는 이 필드를 안 보낸다 → nodeHarnesses 가 기준선으로).
//  keepAwake = **이 PC 가 자지 않게 붙잡고 있나**(#1849). 노드가 붙어 있어야 원격 세션이 열리는데, 노트북은
//            전원이 꽂혀 있어도 유휴 잠자기에 들어가 링크가 끊긴다(실측: 1시간에 한 번, 60초씩만 연결).
//            에이전트가 스스로 억제를 걸고 그 결과를 여기로 보고한다 — 자동으로 못 막는 구멍(gaps: 뚜껑 닫기·
//            배터리·modern standby)까지 함께 보내야 화면이 "왜 아직 끊기는지"와 "무엇을 더 해야 하는지"를 말한다.
//            구 번들은 이 필드를 안 보낸다 → '모름'(undefined)이지 '안 걸림'이 아니다(그 구분은 UI 가 해야 한다).
//  models = **이 PC 의 AI 가 실제로 고를 수 있는 모델**(#5962) — 하네스 키 → { models, efforts }. codex 가 서버에서 받아 둔
//            models_cache.json 에서 읽는다(harness-models.ts). 새 모델은 CLI 를 올리지 않아도 생겨 손으로 적는 카탈로그가 뒤처졌다.
//            구 번들은 안 보낸다 → 게이트웨이·화면은 카탈로그(무회귀). 바뀌면 ModelsMsg 로 다시 온다.
//  logins = **이 PC 의 AI 가 로그인돼 있나**(#6237) — 하네스 키 → 참 · 거짓. 잴 줄 아는 AI(harness-login.ts LOGIN_PROBES)만 싣고,
//            없는 키는 «모름» 이다. 내 PC 세션은 그 PC 의 평소 로그인으로 도므로(#1541) «깔려 있다» 만으로는 세션이 로그인 화면에서 멈출 수 있다.
//            구 번들은 안 보낸다 → 모름(종전처럼 깔려 있으면 쓸 수 있다고 본다). 바뀌면 LoginsMsg 로 다시 온다.
//            ⚠ 지금 번들은 hello 에 싣지 않고 hello **뒤 곧바로** LoginsMsg 로 보낸다 — 재는 동안 hello 를 붙잡지 않으려고(느리게 뜨는 AI).
//            게이트웨이는 둘 다 받는다(hello 에 실려 와도 같은 규칙).
export interface HelloMsg {
  t: "hello"; ver: number; node: string; platform: string;
  agentVer?: string; caps?: string[]; harnesses?: string[]; host?: string; hasDocker?: boolean;
  keepAwake?: KeepAwakeStatus;
  models?: Record<string, { models: string[]; efforts: Record<string, string[]> }>;
  logins?: Record<string, boolean>;
}
/** #5962 모델 목록이 바뀌었다(codex 가 새 목록을 받았다) — hello.models 와 같은 꼴. 빈 객체 = 이제 못 읽는다(카탈로그로). */
export interface ModelsMsg { t: "models"; models: Record<string, { models: string[]; efforts: Record<string, string[]> }> }
export interface StateMsg { t: "state"; sessions: SessionInfo[]; res?: NodeResources }
/**
 * 내용 없는 박동 — «봤는데 지난번 그대로다» (#2600 T2 d6).
 *
 * 스냅샷을 다시 실어 보낼 이유는 없지만, **관측했다는 사실**은 게이트웨이가 알아야 한다. 목록 소유 판정이
 *  스냅샷의 나이를 보기 때문이다(`self-node.sessionHostVerdict` · `registry.STATE_STALE_MS` 12초).
 *  판정 규율과 실측은 `state-freshness.ts` 머리말 — 그 침묵 때문에 한가한 테넌트에서 소유가 영영 안 넘어갔다.
 *
 * ⚠ **못 봤을 때는 보내지 않는다.** 박동은 관측의 결과이지 «살아 있다» 의 표시가 아니다(그건 WS ping 의 몫).
 */
export interface BeatMsg { t: "beat" }
/** #6704 — 이 PC 가 맡은 시도의 임대 갱신을 청한다. at = 청을 보낸 이 PC 의 시각. 답이 오면 그 시각부터 센다 — 잠든 사이 쌓인 답이 새 임대를 주지 못하게. */
export interface LeaseMsg { t: "lease"; at: number; seats: LeaseSeat[] }
/** off — 사람이 도중에 이 대화의 기록을 껐다. blind — 대화의 자리를 몰라 껐는지 볼 수 없다. 지금 대화를 알려 달라(#6706). */
export interface LeaseSeat { run: string; attempt: string; off?: true; blind?: true }
/** #6704 — ok = 이어졌다 · gone = 다른 자리가 맡았다(끝낸다) · free = 중앙이 이어받을 세션이 아니다(임대를 풀고 그대로 둔다) · hold = 옮기는 중이다(재려고 멈춘 것을 풀지 않는다). 어디에도 없으면 판정하지 못한 것이다. */
export interface LeasedMsg { t: "leased"; at: number; ok: string[]; gone: string[]; free?: string[]; hold?: string[] }
export interface ResMsg { t: "res"; id: number; ok: boolean; data?: unknown; error?: string }
export interface OpenedMsg { t: "opened"; chan: number }
export interface OpenFailMsg { t: "openfail"; chan: number; code: number; reason: string }
// 위탁 태스크 종결 보고(P2) — 노드가 exit 파일 감지·결과 수집 후 1회 push. summary 는 상한 잘라 전송.
//  metrics(#6111) — 노드가 스트림에서 잰 실행 기록(run-metrics.ts RunMetrics). 구 노드는 안 싣는다. 게이트웨이는 받은 값을
//   sanitizeRunMetrics 로 다시 만들어 남긴다(노드가 보낸 모양을 그대로 믿지 않는다).
// sessionId(#6097) — 이 보고를 낸 판의 세션 id. 게이트웨이는 **있을 때만** 행의 session_id 와 대조해 다른 판의 늦은 보고를 버린다.
//  옛 번들은 이 칸을 안 싣는다 — 없으면 종전대로 받는다(옛 번들의 보고를 버리면 위탁이 timeout 까지 멈춘다).
// capsUpdate(#6097) — hello 뒤에 능력이 바뀌었다(노드의 kit 이 갱신돼 새 작업을 알게 됐다 등). 옛 게이트웨이는 모르는 t 를 무시한다.
export interface CapsUpdateMsg { t: "capsUpdate"; caps: string[] }
// harnesses(#6218) — hello 뒤에 이 PC 에서 띄울 수 있는 AI 가 늘었다. hello.harnesses 와 같은 꼴(그 노드가 지금 띄울 수 있는 **전체** 목록).
//  앱의 처음 설정은 노드를 먼저 켜고 AI 를 나중에 깐다 — 이 알림이 없으면 노드는 다시 붙을 때까지 «셸만» 으로 남아 홈이 «AI를 못 찾음» 으로
//  잠근다. 옛 게이트웨이는 모르는 t 를 무시한다(그때는 종전처럼 다음 hello 가 싣는다).
export interface HarnessesMsg { t: "harnesses"; harnesses: string[] }
// logins(#6237) — hello 뒤에 이 PC 의 AI 로그인이 바뀌었다(로그인 · 로그아웃 · 새로 깔린 AI 를 처음 쟀다). hello.logins 와 같은 꼴 —
//  그 노드가 지금 아는 **전체** 표. 옛 게이트웨이는 모르는 t 를 무시한다(그때는 다음 hello 가 싣는다).
export interface LoginsMsg { t: "logins"; logins: Record<string, boolean> }
export interface TaskDoneMsg { t: "taskdone"; taskId: number; ok: boolean; exit: number | null; summary?: string; error?: string; metrics?: unknown; sessionId?: string }
export interface WorkerStateMsg { t: "workerState"; snapshot: WorkerRunSnapshot }
// 게이트웨이 → 노드
export interface ReqMsg { t: "req"; id: number; op: NodeOp; args?: Record<string, unknown> }
export interface OpenMsg { t: "open"; chan: number; session: string }
export interface CtlMsg { t: "ctl"; chan: number; m: Record<string, unknown> } // 브라우저 제어(i/r/cap) 포워딩
// 양방향
export interface CloseChanMsg { t: "close"; chan: number }
// 게이트웨이 → 노드, hello 직후 1회(#1713) — "지금 서빙 중인 번들은 이 지문이다".
//  노드는 자기 AGENT_VER 와 비교해 다르면 스스로 새 번들을 받아 교체하고 종료한다(런처가 되살린다).
//  ⚠ 이게 없으면 노드는 자기가 낡았다는 걸 알 방법이 없다 — 실측(#1713): launchd 는 `lively node` CLI 가 아니라
//   받아 둔 agent.mjs 를 **직접** 실행하므로 재시작해도 pull 이 일어나지 않아, 노드가 영원히 옛 번들로 돈다.
//  lease(#6704) = 이 서버는 임대를 갱신해 준다. 없으면 옛 서버다(되돌린 배포) — 노드는 맡은 임대를 내려놓는다. 그대로 두면 60초 뒤 세션이 멈추고 풀 쪽이 없다.
export interface HelloOkMsg { t: "helloOk"; agentVerLatest?: string | null; lease?: true }

// watchTask = 노드 재연결 시 노드 작업(과 앞 버전이 띄워 아직 도는 위탁)의 감시 재장전(에이전트 재시작 복구)
//  · tailTask = 진행 로그(stream.jsonl) 오프셋 tail 릴레이(§11 CLI 미러링).
// fs* = 노드 세션 파일 릴레이(#875) — 세션 작업폴더(@box_dir) 기준. 바이트는 base64 청크(maxPayload 1MB 회피),
//  게이트웨이가 nodeCanAttach 로 인가 후 위임(정책=게이트웨이, 실행=노드 F7). fsRead(len=0)=stat.
//
// ── 🔒 v1 기준선(#905 C4) — **이 배열은 절대 늘리지 않는다.** ──
//  구 노드는 hello 에 caps 를 안 싣는다(그 필드가 없던 빌드다). 그때 게이트웨이가 "이 노드는 무엇을 할 수 있나"를
//  물으면 답할 근거가 이 목록뿐이다 — "ver=1 로 붙은 노드는 최소한 이건 다 한다"는 사실. 여기에 새 op 를 끼워넣으면
//  **구 노드가 못 하는 걸 한다고 주장하게 되고**, 게이트웨이는 그걸 믿고 디스패치해 정체불명의 문자열 에러를 받는다
//  (그게 정확히 이 과업이 없애려는 상태다). 새 op 는 반드시 NODE_OPS_NEW 로만 들어간다.
//  runTask(위탁을 노드가 직접 돌리고 지켜보던 op)는 없앴다(#6830) — 이제 보내는 곳도 듣는 곳도 없다. 위탁은 runWork 를 선언한 노드에만 간다.
const NODE_OPS_V1 = ["list", "create", "kill", "edit", "gone", "label", "watchTask", "tailTask",
  "fsLs", "fsRead", "fsWrite", "fsMkdir", "prompts"] as const;
// v1 이후 추가된 op — 이걸 지원하는 노드는 hello.caps 로 **스스로 선언한다**. 선언 없으면 게이트웨이가 안 보낸다.
//  provision = 프로젝트 레포를 노드에 clone→worktree(#905 C4, 비동기 — clone 이 RPC 15s 를 넘겨 백그라운드로 돈다).
//  provisionStatus = 그 백그라운드 작업 상태 폴링(즉답 — RPC 안에 든다). 이 둘이 "노드에서 프로젝트 provision"의 실체다.
//  markActive = 하네스 훅이 게이트웨이에 보고한 활동·실행단계(#1221)를 **그 세션의 tmux 를 가진 노드**로 넘긴다.
//   노드 세션의 상태 메타(@box_last_busy·@box_state)는 노드 tmux 에 사니 게이트웨이가 직접 못 쓴다.
//  sendKeys = 그 세션의 PTY 에 프롬프트를 넣고 제출한다(#1664). 게이트웨이의 주입(크론·리브)은 여태
//   **로컬 tmux 를 직접** 불렀기에 노드 세션엔 닿지 못했다 — 사람이 웹터미널에 붙어 손으로 치는 수밖에.
//   Windows 노드는 mux 가 psmux 라 입력 표면이 다른데, 그 인코딩은 terminal/send-keys 가 흡수한다.
//  setProject = 그 세션의 프로젝트 소속을 바꾼다. DB current는 게이트웨이가 먼저 기록하고,
//   노드는 tmux @box_project 실행 캐시만 적용한다(cwd·project.json·링크·셔틀은 건드리지 않는다).
//  injectFirstPrompt = 프로젝트 세션 create와 첫 지시를 둘로 나눠, 게이트웨이가 DB current를 기록한 뒤에만
//   노드의 입력창 대기·주입을 시작한다. 즉답 후 백그라운드 실행이라 90초 폴링이 RPC 상한을 잡아먹지 않는다.
//  markSeen = 사람이 **그 세션 화면을 보고 있다**는 도장(#1954 3차, @box_last_seen). markActive 와 같은 이유로 릴레이가
//   필요하다 — 노드 세션의 tmux 는 그 PC 에 있어 게이트웨이가 직접 못 쓴다. 이 op 를 모르는 구 노드에서는
//   그 세션만 종전 동작(attach 시각만으로 판정)으로 남는다 — 안 보내면 그만이라 무회귀다.
//  outboxStep = 아웃박스(첫 지시·대화 입력 배달)의 **한 걸음** — 보기(peek)·누르기(keys)·치기(type) (#2600 T2 d6 · #3773).
//   준비 판정은 게이트웨이가 이 걸음이 돌려준 화면으로 하고, 그 세션의 호스트는 실행만 한다(terminal/outbox-host-step 머리말).
//   sendKeys 와 달리 실패도 **값으로** 답한다 — «한 글자도 안 쳤다» 가 오류 문자열로 뭉개지면 게이트웨이가 다시 쳐도 되는지 모른다.
//   선언하지 않은 호스트엔 보내지 않는다(nodeRpc 관문 · sessionHostFor 의 unsupported) — 그 세션은 게이트웨이 경로에 남는다.
//  chatTranscript = 노드 하네스가 로컬에 남긴 대화 기록을 제한 바이트 청크로 읽는다(#3982·#3870).
//   임의 경로를 받지 않고 threadId만 받으며, 게이트웨이가 세션 매핑·인가·공통 ChatLine 파싱을 맡는다.
//  sessionTokens(#4135) = 이미 떠 있는 세션에 게이트웨이가 나중에 구운 훅·MCP 토큰을 파일로 심는다(session-ops → session-token-file).
//   선언하지 않은 노드(옛 번들)엔 보내지 않는다 — 그 노드의 살아 있는 세션은 번들이 갱신될 때까지 종전 신원으로 남는다.
//  forkSession(#4135) = 세션 복제 — **그 대화를 아는 새 세션**을 띄운다(input.fork = 원래 세션의 하네스 대화 id). 하는 일은 create 와
//   같은데 op 를 따로 둔 이유는 하나다: input.fork 를 모르는 옛 번들이 `create` 로 받으면 그 필드를 **조용히 무시하고 빈 새 대화**를
//   연다 — 사람은 «복제했다» 는 답을 받았는데 아무것도 모르는 세션 앞에 앉는다. op 가 따로면 선언하지 않은 노드엔 아예 안 보낸다
//   (게이트웨이가 «그 컴퓨터는 아직 복제를 모른다» 고 말한다 — session-fork.ts forkRefusal).
//  forkStage(#5925) = 복제본을 이 PC 에서 띄우기 전에 **대화 기록을 받아 그 사람의 하네스 자리에 둔다**(덩어리 → 다 받으면 둔다).
//   자리는 노드가 정한다(게이트웨이는 좌표·대화 id 만 보낸다 — session-fork-copy runForkStage). 선언하지 않은 옛 번들엔 보내지 않는다 —
//   게이트웨이가 «고른 컴퓨터는 아직 복제본 받기를 모른다» 고 말한다(session-fork.forkTargetRefusal).
//  stopStep(#5043) = 원격 PC 하네스 종료 규칙의 **한 걸음** — 그 PC 의 tmux·프로세스·대화 파일로만 답할 수 있는 재료를 준다:
//   화면(색 포함 캡처) · 키 하나(질문 탭 넘기기) · 하네스가 띄운 작업 판정 · 그 PC 터미널에서 직접 붙은 클라이언트 · 한도 자동 이어감 대기 ·
//   안 본 결과. 판정·정책은 게이트웨이가 하고(sessions/node-stop-rule.ts) 노드는 실행만 한다(F7). 선언하지 않은 옛 번들 노드엔 보내지 않는다 —
//   그 노드의 세션은 이 규칙에서 빠진다(종전 그대로 아무도 안 끈다).
//  convProbe(#6089) = 기록만 남은 대화를 **원래 컴퓨터에서** 이어 열기 전에 그 PC 만 아는 사실을 잰다 — 그 대화 파일이 있나 ·
//   지금 그 대화를 쥐고 도는 하네스 프로세스가 있나 · 그 폴더를 세션 좌표(루트 + 하위 경로)로 말할 수 있나 · 그 폴더가 있나(node/conv-probe.ts).
//   읽기만 한다. 판정은 게이트웨이가 한다(sessions/archived-resume.ts). 선언하지 않은 옛 번들엔 보내지 않는다 — 게이트웨이가
//   «그 컴퓨터의 라이블리를 갱신해야 한다» 고 말하고, 종전처럼 중앙에 대화 없는 세션을 몰래 만들지 않는다.
//  runAction(#6097) = 노드 작업(등록 작업 — 첫 작업 저장소 정리)을 tmux 판으로 띄운다. 무엇을 할 줄 아는지는 caps 의 `action:<key>@<v>` 로
//   따로 선언한다(kit 이 그 작업을 아는지 확인한 뒤에만). actionArtifact = 그 판이 노드에 남긴 상세(plan · evicted · report)를 읽는다.
//   둘 다 선언하지 않은 옛 번들 노드엔 보내지 않는다 — 게이트웨이는 그 노드에 노드 작업을 배정하지 않는다.
//  runJob(#6667) = 에이전트의 작업을 이 컴퓨터에서 돌리는 판을 띄운다(node/job-pane — 작업 컨테이너와 같은 판). stopJob = 그 판을 끊는다. 선언하지 않은 옛 번들엔 보내지 않는다 —
//   게이트웨이가 «그 컴퓨터의 라이블리가 옛 판» 이라고 말하고 다른 곳에서 돌리지 않는다.
//  runWork(#6830) = 에이전트의 실행으로 도는 위탁 · 정기 작업의 판을 띄운다(node/work-pane — 곧바로 답하고 뒤에서 준비한다). stopWork = 그 준비나 판을 멈춘다. 선언하지 않은 옛 번들엔 보내지 않는다.
//  lendLogin(#6745) = 중앙의 AI 로그인에서 빌린 접근 토큰을 그 사람의 홈에 둔다(node/guest-login). 격리 실행 환경(게스트)만 선언한다 — 보통 노드는 그 컴퓨터의 로그인을 쓴다.
//  resources(#6705) = 그 세션의 CPU·메모리를 조회하고 바꾼다(terminal/local-resources). 선언하지 않은 옛 번들엔 보내지 않는다 —
//   게이트웨이가 «그 컴퓨터의 라이블리를 갱신해야 한다» 고 답한다.
// 대화별 자산은 서버가 실행 번호·설정 판을 붙여 처음부터 보낸다. 구 노드는 명시 선택을 받지 않는다.
//  sessionAssetsV3 = 고른 것 없이 꼭 실행할 훅만 있는 대화를 설정 폴더를 바꾸지 않고 연다. 선언하지 않은 노드에는 그런 대화의 범위를 보내지 않는다.
const NODE_OPS_NEW = ["runWork", "stopWork", "provision", "provisionStatus", "markActive", "markSeen", "sendKeys", "setProject", "createAppSession", "stageWorkerChunk", "startWorker", "workerStatus", "stopWorker", "injectFirstPrompt", "chatTranscript", "chatTranscriptStored", "outboxStep", "sessionTokens", "sessionAssets", "sessionAssetsV2", "sessionAssetsV3", "forkSession", "stopStep", "forkStage", "convProbe", "runAction", "actionArtifact", "runJob", "stopJob", "pcAi", "pcAiMember", "setKeepAwake", "resources", "exec", "lendLogin"] as const;

// 이 빌드가 아는 op 전량. **타입이 이 배열에서 파생**되므로 목록과 타입이 어긋날 수 없다.
export const NODE_OPS = [...NODE_OPS_V1, ...NODE_OPS_NEW] as const;
export type NodeOp = typeof NODE_OPS[number];
export const NODE_BASELINE_OPS: readonly NodeOp[] = NODE_OPS_V1;

// 이 노드가 실제로 할 수 있는 op 집합. caps 를 안 보낸 구 노드는 v1 기준선으로 본다.
//  ⚠ "모르면 못 한다고 본다"가 원칙 — 기준선 밖의 op 는 **선언한 노드에만** 보낸다.
export function nodeCaps(caps: readonly string[] | null | undefined): Set<string> {
  return new Set(Array.isArray(caps) ? caps : NODE_BASELINE_OPS);
}

// ── 이 노드에서 실제로 열 수 있는 하네스(#1713) ──────────────────────────────────────
// 왜 필요한가: 노드 세션은 게이트웨이가 하네스를 검증하지 않고 그대로 릴레이하고, 판정은 **그 PC 에서 도는 번들**이
//  한다. 번들은 `lively node` 실행 시점에 pull 한 것이라 데몬이 도는 동안 갱신되지 않는다 — 그래서 게이트웨이가
//  antigravity 를 지원해도 노드가 옛 번들이면 "허용되지 않은 하네스입니다"(502)로 튕긴다. 실측(2026-08-14):
//  라이브 노드 4대가 전부 옛 번들이라 claude·codex·shell 만 알았다. 사용자는 그걸 **[생성하기]를 누른 뒤에야** 알았다.
//  여기에 바이너리 부재까지 겹친다 — 번들이 최신이어도 그 PC 에 `agy` 가 없으면 세션이 뜨자마자 죽는다.
//  두 문제의 답은 같다: **노드가 자기가 띄울 수 있는 것을 스스로 말한다.**
//
// 기준선(구 노드가 harnesses 를 안 보낼 때) = 옛 번들이 실제로 알던 것. 이것도 caps 와 같은 원칙이다 —
//  "모르면 못 한다고 본다". 여기에 새 하네스를 끼워넣으면 구 노드가 못 하는 걸 한다고 주장하게 된다.
export const NODE_BASELINE_HARNESSES: readonly string[] = ["claude", "codex", "shell"];
export function nodeHarnesses(reported: readonly string[] | null | undefined): string[] {
  const list = Array.isArray(reported) ? reported.filter((h) => typeof h === "string" && h) : null;
  return list && list.length ? [...new Set(list)] : [...NODE_BASELINE_HARNESSES];
}

/**
 * (순수, #6218) 붙은 뒤 온 harnesses 알림의 값 — 꼴이 아니면 null(= 아무것도 바꾸지 않는다).
 *  hello 와 달리 «미보고 → 기준선» 으로 읽지 않는다: 이미 hello 로 아는 노드라, 꼴이 틀린 알림(배열 아님 · 쓸 값 없음)을
 *  기준선(claude·codex·shell)으로 받으면 «모른다» 가 «둘 다 있다» 로 바뀐다.
 */
export function harnessesFromUpdate(reported: unknown): string[] | null {
  if (!Array.isArray(reported)) return null;
  const list = reported.filter((h): h is string => typeof h === "string" && !!h);
  return list.length ? nodeHarnesses(list) : null;
}

/** 로그인 표의 키 꼴 — 하네스 키(카탈로그의 key)와 같은 모양만. */
const LOGIN_KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/;
/** 로그인 표에 받는 키 수 상한 — 하네스는 열 개도 안 된다. 노드가 보낸 큰 객체를 그대로 들고 있지 않는다. */
const LOGINS_MAX = 16;
/**
 * (순수, #6237) 노드가 알린 로그인 표(hello.logins · LoginsMsg.logins) — 꼴이 아니면 null(= 아무것도 바꾸지 않는다).
 *  평범한 객체만 받는다. 키는 하네스 키 꼴, 값은 불(boolean)인 칸만 남긴다 — 나머지 칸은 «모름» 이다(지어내지 않는다).
 *  빈 객체는 꼴이 맞다(«아는 것이 없다»).
 */
export function nodeLogins(reported: unknown): Record<string, boolean> | null {
  if (!reported || typeof reported !== "object" || Array.isArray(reported)) return null;
  const out: Record<string, boolean> = {};
  let n = 0;
  for (const [k, v] of Object.entries(reported as Record<string, unknown>)) {
    if (n >= LOGINS_MAX) break;
    if (!LOGIN_KEY_RE.test(k) || typeof v !== "boolean") continue;
    out[k] = v;
    n++;
  }
  return out;
}

// 이 노드가 최신 번들을 도는가 — **3상**이다(#905 C4). 순수 함수로 둬 라우트 없이 검증한다.
//  · true  = 서빙본과 같은 바이트
//  · false = 다른 바이트(업데이트 필요)
//  · null  = **판정 불가** — 노드가 agentVer 를 안 보냈거나(구 에이전트) 게이트웨이에 번들이 없다.
//    🔴 null 을 false 로 뭉개면 근거 없이 "업데이트하세요"를 띄운다. 라이브 노드 2대가 지금 정확히 이 상태다
//    (구 번들이라 agentVer 미전송) — 뭉갰다면 첫 화면부터 전원 '구버전'이라는 거짓말을 보게 된다.
export function agentIsLatest(nodeVer: string | null | undefined, servedVer: string | null | undefined): boolean | null {
  if (!nodeVer || !servedVer) return null;
  return nodeVer === servedVer;
}

/**
 * 자가 갱신이 **이 배포에서 구조적으로 막혔나** — 그 실패 코드로 가른다 (#3720, 순수).
 *
 * ── 왜 가르나 (실측 2026-09-08~09) ──────────────────────────────────────────
 * 매니지드 세션 호스트는 테넌트 uid 로 돌고 코드 디렉터리(`/opt/lvly-sesshost/<slug>`)는 **root 소유**다.
 *  그건 사고가 아니라 **의도**다 — 테넌트 uid 가 자기 실행 코드를 바꿀 수 있으면 격리가 뜻을 잃는다
 *  (#3711 의 판단, #3696 이 소유를 root 로 되돌리며 재확인). 그래서 자가 갱신의 시도 플래그 쓰기가
 *  EACCES 로 죽는데, **플래그가 안 써지니 쿨다운이 영영 안 걸린다** — 재접속마다 다시 시도하고
 *  다시 죽는다. 그 로그가 **24시간에 25건**이었다. 고쳐지지도 멈추지도 않는 상태다.
 *
 * ★ 가르는 기준은 «심각한가» 가 아니라 **«다시 하면 달라지나»** 다:
 *   · 권한·읽기전용(EACCES·EPERM·EROFS) → 다음 연결에도 **같은 답**이다. 그때 「다음 연결에 다시
 *     시도」라고 적는 것은 거짓말이므로, 접고 한 번만 말한다. 갱신은 설치자(root)가 한다
 *     (lvly-cloud `deploy/lvly-sesshost-update.timer`).
 *   · 그 밖(ENOSPC 등) → 다음에 풀릴 수 있다. **접지 않는다** — 접으면 고칠 수 있는 노드가
 *     영영 옛 코드로 남고, 그건 이 축이 없애려는 바로 그 상태의 다른 얼굴이다.
 *
 * ⚠ 접는 것은 «시도» 이지 «보고» 가 아니다 — 낡았다는 사실은 `agentVer` 로 계속 게이트웨이에
 *  올라가고(`agentIsLatest` 가 그걸 읽는다), 그 값이 롤의 되읽기가 보는 값이다.
 */
export function selfUpdateBlockedForever(code: string | null | undefined): boolean {
  return code === "EACCES" || code === "EPERM" || code === "EROFS";
}

export type NodeToGwMsg = LeaseMsg | { t: "keepAwake"; status: KeepAwakeStatus } | HelloMsg | ModelsMsg | StateMsg | BeatMsg | ResMsg | OpenedMsg | OpenFailMsg | CloseChanMsg | TaskDoneMsg | WorkerStateMsg | CapsUpdateMsg | HarnessesMsg | LoginsMsg;

/**
 * 빌린 Codex 로그인으로 위탁을 그 판만의 폴더에서 돌릴 수 있다(#6830 · codex-run-home). op 가 아니라 caps 로 따로 알린다 — 위탁(runWork)은 하지만 이것은 못 하는 컴퓨터가 있다(윈도우).
 *  게이트웨이는 선언한 노드에만 그 계정으로 맡긴다(ai-accounts/delegate-live).
 */
export const CODEX_LEASE_CAP = "codexLease";
/** (순수) 노드가 알리는 능력 — hello 와 capsUpdate 가 같은 식을 쓴다(한쪽만 고치면 10분 뒤 능력이 사라진다). 위탁을 받지 않는 게스트와, 판의 셸이 sh 가 아닌 윈도우는 빼고 알린다. */
export function declaredCaps(ops: readonly string[], actions: readonly string[], platform: string): string[] {
  return [...ops, ...actions, ...(ops.includes("runWork") && platform !== "win32" ? [CODEX_LEASE_CAP] : [])];
}

// ── 노드 작업 능력(#6097) — caps 의 `action:<key>@<계약버전>`. 게이트웨이가 아는 버전과 교집합이 있고 runAction 을 선언했을 때만 보낸다.
//  계약 버전이 다르면 보내지 않는다 — 새 안전 인자가 옛 러너에서 조용히 무시되지 않게.
export const NODE_ACTION_CONTRACT = 1;
export const NODE_ACTION_KEYS = ["storage.evict", "storage.report"] as const;
export type NodeActionKey = typeof NODE_ACTION_KEYS[number];
export function actionCap(key: string, v: number = NODE_ACTION_CONTRACT): string { return `action:${key}@${v}`; }
/** (순수) 이 노드가 그 노드 작업을 받을 수 있나 — runAction 선언 ∧ 그 작업의 지원 계약 버전. */
export function nodeSupportsAction(caps: Iterable<string> | null | undefined, key: string, versions: readonly number[] = [NODE_ACTION_CONTRACT]): boolean {
  const set = new Set(caps ?? []);
  if (!set.has("runAction")) return false;
  return versions.some((v) => set.has(actionCap(key, v)));
}
export type GwToNodeMsg = ReqMsg | OpenMsg | CtlMsg | CloseChanMsg | HelloOkMsg | LeasedMsg;

export function parseMsg<T>(raw: unknown): T | null {
  try {
    const s = typeof raw === "string" ? raw : Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
    const m = JSON.parse(s) as T & { t?: string };
    return m && typeof m.t === "string" ? (m as T) : null;
  } catch { return null; }
}

// 노드 세션 뷰어 판정(정책은 게이트웨이 소유 — F7 정책/실행 분리). 노드 세션은 v1 에서 전부
//  '개인 세션' 규칙(소유자 또는 초대 멤버)만 적용한다 — 프로젝트 폴더 전체공개 규칙(#452)은
//  게이트웨이 로컬 dir 판정이라 원격 경로에 적용하지 않는다(멤버 PC 프라이버시 기본, D2).
export function nodeSessionVisible(s: Pick<SessionInfo, "owner" | "invites">, viewer: string): boolean {
  return s.owner === viewer || (s.invites || []).includes(viewer);
}

// 스냅샷 세션 → 목록 행 투영(#2533). 오프라인 노드의 세션은 마지막 스냅샷으로 계속 보여주되(#1834),
//  **라이브 신호는 전부 접는다** — agentState·attached 만이 아니라 working·awaiting 도.
//  working/awaiting 은 화면에서 접속 기반 판정을 이기는 신호인데(#1819·#1221, web/session-status.ts), 그 특권은
//  노드가 붙어 3초 push 로 신선할 때의 것이다. 끊긴 노드의 값은 얼어붙은 과거라, awaiting=true 를 그대로 실으면
//  **아무도 답할 수 없는 세션이 '확인 필요'로 «지금 볼 것» 에 영구 고정**된다(#2533 실측: 절전 노드의 세션이
//  이틀 전 값으로 그랬다 — 누르면 4462 재연결만 반복). 노드가 다시 붙으면 다음 push 가 실제 값을 되살린다.
export function projectNodeSession(s: SessionInfo, online: boolean, viewer: string): SessionInfo {
  return {
    ...s,
    owned: s.owner === viewer,
    agentState: online ? s.agentState : "offline",
    attached: online ? s.attached : false,
    working: online ? s.working : false,
    awaiting: online ? s.awaiting : false,
    background: online ? s.background : false,   // #4502 — 같은 «라이브 신호» 다. 끊긴 노드의 백그라운드 작업은 모른다
  };
}
