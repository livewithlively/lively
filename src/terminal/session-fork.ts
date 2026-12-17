// 세션 복제(#4135, 원준 2026-09-27) — **이 세션의 대화를 아는 새 세션**을 하나 더 만든다. 이 파일은 **순수**다.
//
// ── 무엇인가 ────────────────────────────────────────────────────────────────
//  원래 세션은 그대로 두고, 같은 작업 자리(폴더·프로젝트·AI·모델·권한)에 새 세션을 띄우되 하네스의 복제 수단으로 연다
//  (claude `--resume <id> --fork-session` · codex `fork <id>` — catalog.ts Harness.forkArgv). 새 세션은 복제한 순간까지의
//  대화를 알고, 그 뒤로 두 세션은 서로 영향을 주지 않는다(대화 파일이 따로다).
//
// ── 이어받기(복원)·전환(handoff)과 무엇이 다른가 ─────────────────────────────
//  · 복원  = 죽은 세션을 **같은 대화로** 다시 연다. 대화 하나에 세션 하나다(#3891 이 지키는 불변식).
//  · 전환  = 다른 AI 로 옮긴다. 하네스가 달라 대화 파일을 못 읽으니 화면이 추린 **요약 글**을 첫 지시로 넣는다.
//  · 복제  = 같은 AI 로, 하네스가 대화를 **통째로 복사한 새 대화**를 연다. 요약이 아니라 원문이고, 원래 세션은 살아 있다.
//
// ── 거절하는 경우(라우트가 이 판정을 그대로 사람 말로 돌려준다) ─────────────────
//  모르는 채로 띄우면 «복제했다» 는 답과 함께 **아무것도 모르는 세션**이 뜬다. 그래서 확인된 것만 띄운다.
//
// ── 복제본은 **누른 사람의 세션**이다 (#5925, 원준 2026-12-04) ─────────────────────────────────────────
//  «다른 사람이 나를 초대한 세션을 내가 복제하면 … 나를 초대한 사람이 같이 초대되어서 내가 그 다음에 하는 작업을 다 보게
//   되어있던데 … 세션 복제했을 때 그거 소유를 처음에는 디폴트로 나만 보게 가능? 다른 사람이 초대한 세션이더라도»
//  종전(#3870)엔 초대받은 사람의 복제본을 **주인 이름으로** 띄우고 초대 명단을 물려받았다 — 대화 기록이 주인의 하네스 설정 폴더에
//   있어 누른 사람 이름으로 띄운 하네스는 그 파일을 못 읽었기 때문이다. 그래서 주인이 복제본을 다 보고, 누른 사람은 주인이 아니라
//   사람을 내보낼 수도 없었다.
//  지금: 대화 기록 파일을 **누른 사람의 자리로 복사한 뒤**(session-fork-copy.ts) 누른 사람 이름으로 같은 복제 수단을 쓴다.
//   · 초대는 기본 0명(forkInvites) — 원하면 복제 창에서 «원래 함께하던 사람도 초대» 를 고른다. 주인이 복제해도 같다.
//   · 권한이 넓어지지 않는다: 초대받은 사람은 이미 그 대화 전문을 대화창으로 읽을 수 있다. 복사는 그것을 제 자리에 두는 것뿐이다.
//
// ── 어디서 띄우나 (#5925 후속, 원준 2026-12-04) ─────────────────────────────────────────
//  «복제본은 중앙 컴퓨터에서 뜹니다 -> 이러면 안될거같은데. 각자 노드에서 뜨게해야할거같은데 … 어디에서 띄울지 사용자가 중간에 선택하는 과정»
//  복제 창이 **띄울 컴퓨터**를 묻는다(요청의 node — '' = 중앙 · 그 밖 = 노드 id). 고른 곳이 원래 세션이 있는 바로 그 자리이고
//  내 세션이면 종전대로 그 자리에서 하네스의 복제 수단으로 연다(forkPlace.copy=false). 그 밖은 전부 «기록을 고른 컴퓨터의 내 자리로
//  복사한 뒤 그 컴퓨터에서 내 이름으로» 다 — 중앙이면 게이트웨이가 쓰고(writeForkCopy), 노드면 덩어리로 보내 그 PC 가 쓴다(forkStage op).
import path from "node:path";
import { normalizeSessionKind } from "../sessions/session-kind.js";
import type { SessionState } from "../sessions/session-state.js";
import { HARNESSES, RESUME_ID_RE, type CreateInput } from "./catalog.js";
import type { ResumeCheck } from "./resume-plan.js";
import { claudeProjectsDirExact, claudeProjectsDirName } from "./terminal-transcript.js";

/** 복제본 이름의 꼬리 — 「이름 (복제)」 · 복제본을 또 복제하면 「이름 (복제 2)」. */
const FORK_TAIL_RE = /\s*\(복제(?:\s+(\d+))?\)\s*$/;
export const FORK_LABEL_MAX = 80;

/**
 * 복제본의 이름. 원래 이름이 없으면(아직 id 가 이름인 세션) 빈 문자열 — 새 세션도 이름 없는 세션으로 시작한다.
 *  ⚠ 길이는 **꼬리를 지키는 쪽**으로 자른다: 앞을 줄이고 「(복제)」 는 남긴다(꼬리가 잘리면 목록에서 둘이 같은 이름이 된다).
 */
export function forkLabel(label: string | null | undefined, id: string): string {
  const raw = String(label ?? "").trim();
  if (!raw || raw === id) return "";
  const m = FORK_TAIL_RE.exec(raw);
  const base = (m ? raw.slice(0, m.index) : raw).trim();
  const n = m ? (Number(m[1]) || 1) + 1 : 1;
  const tail = n === 1 ? " (복제)" : ` (복제 ${n})`;
  const room = Math.max(1, FORK_LABEL_MAX - tail.length);
  return (base.length > room ? base.slice(0, room).trimEnd() : base) + tail;
}

/** 이 하네스가 복제 수단을 갖고 있나(catalog 가 실증한 것만). */
export function forkSupported(harness: string | null | undefined): boolean {
  const h = HARNESSES.find((x) => x.key === String(harness || "claude"));
  return typeof h?.forkArgv === "function";
}

export interface ForkFacts {
  /** 원래 세션의 실행 설정(desired-state 행). 없으면 복제할 좌표를 모른다. */
  st: SessionState | null | undefined;
  /** 요청한 사람. */
  me: string;
  /**
   * 요청한 사람이 이 세션에 **초대받았나**(#3870 — 원준 2026-09-30 «초대받은 사람도 세션 복제가 되게»). 생략 = 아니다.
   *  #5925 — 초대받은 사람의 복제본은 **그 사람의 세션**으로 뜬다(머리말 «복제본은 누른 사람의 세션이다»). 대화 기록은 그 사람 자리로 복사한다.
   *  권한이 넓어지지 않는다: 초대받은 사람은 이미 그 대화 전문을 대화창으로 읽을 수 있다.
   */
  invited?: boolean;
  /** 원래 세션이 돌고 있는 하네스 대화 id(훅이 보고한 값). */
  convId: string | null | undefined;
  /** 그 대화 파일이 실제로 있나 — 확인할 수 있는 자리에서만 present/absent, 아니면 unknown. */
  check: ResumeCheck;
  /** 세션이 다른 컴퓨터(노드)에 있으면 그 노드 id, 아니면 ''. */
  nodeId: string;
  /** 그 노드가 지금 연결돼 있나(nodeId 가 있을 때만 본다). */
  nodeOnline: boolean;
  /** 그 노드가 `forkSession` op 를 선언했나(nodeId 가 있을 때만 본다). */
  nodeCanFork: boolean;
  /**
   * 그 노드가 대화 기록을 보내 줄 수 있나(`chatTranscript` op) — **기록을 복사하는 복제**만 본다(#5925). 생략 = 못 한다.
   */
  nodeCanRead?: boolean;
  /**
   * 기록을 복사해 다른 자리에서 띄우나(forkPlace.copy) — 남의 세션이거나, 내 세션을 다른 컴퓨터에서 띄울 때.
   *  복사하는 복제는 원래 자리의 forkSession 이 아니라 기록 읽기(chatTranscript)가 필요하다. 생략 = 남의 세션이면 복사.
   */
  copy?: boolean;
  /** 원래 세션이 지금 살아 있나 — 대화 파일이 없는 이유를 가른다(살아 있으면 «아직 말을 안 했다», 아니면 «기록이 없다»). 생략 = 모른다. */
  sourceLive?: boolean;
}

export interface ForkRefusal { status: number; message: string }

const NO_TALK_YET = "이 세션에는 아직 복제할 대화가 없습니다 — 한 번이라도 말을 주고받은 뒤에 복제할 수 있어요.";

/**
 * 대화 파일이 그 컴퓨터에 있는지 **노드에 직접 물을까** (2026-09-28 매니지드 실측).
 *  게이트웨이는 사람 PC 노드의 파일을 못 본다(`unknown`). 그대로 띄우면 말을 주고받기 전의 Claude Code 세션도 복제가 받아들여지고,
 *  복제본은 «No conversation found with session ID» 로 끝난 채 열린다. 원래 세션이 그 노드에 살아 있으면 노드가 확답을 줄 수 있다.
 *  · claude 만 — Codex 는 말을 주고받기 전에는 대화 id 자체가 없어 앞의 판정이 이미 거절한다(실측).
 *  · 작업 폴더를 규약으로 정확히 못 짚으면(dirExact=false) 묻지 않는다 — 노드도 같은 규약으로 찾으므로 빈손이 «없다» 가 아니다.
 *  · 살아 있지 않은 세션은 묻지 않는다 — 노드는 제 tmux 에 있는 세션의 파일만 찾아 준다.
 */
export function shouldAskNodeForTranscript(f: {
  check: ResumeCheck; harness: string | null | undefined; nodeId: string; convId: string | null | undefined;
  dirExact: boolean; sourceLive: boolean; nodeCanStat: boolean;
}): boolean {
  return f.check === "unknown" && !!f.nodeId && !!String(f.convId ?? "").trim()
    && String(f.harness || "claude") === "claude" && f.dirExact && f.sourceLive && f.nodeCanStat;
}

/**
 * 노드가 돌려준 대화 파일 크기 조회(`chatTranscript` · len=0)의 답 → 세 값.
 *  모양이 어긋난 답·빈 답은 «못 봤다» 다 — «없다» 로 읽으면 멀쩡한 대화를 두고 복제를 거절한다.
 */
export function forkCheckFromNodeStat(raw: unknown): ResumeCheck {
  if (!raw || typeof raw !== "object") return "unknown";
  const o = raw as Record<string, unknown>;
  if (typeof o.found !== "boolean") return "unknown";
  if (!o.found) return "absent";
  const size = Number(o.size);
  if (!Number.isFinite(size) || size < 0) return "unknown";
  return size > 0 ? "present" : "absent";          // 0바이트 파일은 없는 것으로 본다(하네스가 못 읽는다)
}

/**
 * 복제를 거절해야 하면 그 이유, 아니면 null.
 *  순서가 곧 사람이 받는 안내의 우선순위다 — 고칠 수 없는 것(내 세션이 아님)부터, 기다리면 풀리는 것(노드 갱신)은 뒤에.
 */
export function forkRefusal(f: ForkFacts): ForkRefusal | null {
  const st = f.st;
  if (!st) return { status: 409, message: "이 세션의 실행 설정을 찾지 못해 복제할 수 없습니다 — 새 세션으로 열어 주세요." };
  //  대화 파일은 **만든 사람의 자리**(그 사람의 하네스 설정 폴더)에 있다. 다른 사람 이름으로 띄운 하네스는 그 파일을 못 읽는다.
  //   그래서 초대받은 사람의 복제본은 기록을 그 사람 자리로 복사한 뒤 뜬다(#5925 머리말) — 초대받지 않은 사람만 여기서 거절한다.
  if (st.owner !== f.me && !f.invited) return { status: 403, message: "이 세션을 만든 사람이나 초대받은 사람만 복제할 수 있습니다." };
  if (st.app_id) return { status: 409, message: "앱으로 연 세션은 아직 복제할 수 없습니다." };
  const harness = HARNESSES.find((h) => h.key === String(st.harness || "claude"));
  if (!harness || typeof harness.forkArgv !== "function") {
    return { status: 409, message: `${harness?.label || st.harness || "이 AI"} 세션은 아직 복제할 수 없습니다 — 지금은 Claude Code 와 Codex 세션만 됩니다.` };
  }
  const conv = String(f.convId ?? "").trim();
  if (!conv || !RESUME_ID_RE.test(conv)) return { status: 409, message: NO_TALK_YET };
  if (f.check === "absent") {
    //  살아 있는 세션인데 대화 파일이 없다 = 하네스가 대화 id 는 받았지만 아직 한 줄도 적지 않았다(Claude Code 는 첫 말을 받아야 파일을 만든다).
    return f.sourceLive
      ? { status: 409, message: NO_TALK_YET }
      : { status: 409, message: "복제할 대화 기록을 찾지 못했습니다 — 세션이 있던 컴퓨터에 그 기록이 남아 있지 않습니다." };
  }
  if (f.nodeId) {
    if (!f.nodeOnline) return { status: 409, message: "그 세션이 있는 컴퓨터가 지금 연결돼 있지 않아 복제할 수 없습니다 — 컴퓨터가 켜지면 다시 시도하세요." };
    if (f.copy ?? st.owner !== f.me) {
      //  #5925 — 기록을 복사하는 복제. 노드는 **제 tmux 에 살아 있는 세션**의 기록만 찾아 준다(agent.ts chatTranscript).
      if (!f.nodeCanRead) return { status: 409, message: "그 컴퓨터의 라이블리 프로그램이 아직 대화 기록 보내기를 모릅니다 — 프로그램은 스스로 갱신되니 잠시 뒤 다시 시도하세요." };
      if (!f.sourceLive) return { status: 409, message: "원래 세션이 그 컴퓨터에서 꺼져 있어 대화 기록을 가져올 수 없습니다 — 그 세션이 켜져 있을 때 다시 복제해 주세요." };
      return null;
    }
    //  op 를 선언하지 않은 노드에 create 로 보내면 fork 를 모르는 번들이 **빈 새 대화**를 연다(node/protocol.ts 머리말).
    if (!f.nodeCanFork) return { status: 409, message: "그 컴퓨터의 라이블리 프로그램이 아직 세션 복제를 모릅니다 — 프로그램은 스스로 갱신되니 잠시 뒤 다시 시도하세요." };
  }
  return null;
}

/**
 * 복제본의 초대 명단(#5925) — 기본은 **아무도 없다**(누른 사람만 본다).
 *  share = 복제 창의 «원래 함께하던 사람도 초대». 그때는 원래 세션의 주인과 초대받은 사람 전부에서 누른 사람을 뺀 명단이다
 *  (누른 사람은 복제본의 주인이다). 중복·빈 값은 접는다. 실제 구성원인지는 부르는 쪽이 validateInvites/createSession 으로 거른다.
 */
export function forkInvites(f: { owner: string; me: string; invites: readonly string[] | null | undefined; share: boolean }): string[] {
  if (!f.share) return [];
  const me = String(f.me || "").trim();
  const out: string[] = [];
  for (const raw of [f.owner, ...(f.invites ?? [])]) {
    const v = String(raw || "").trim();
    if (v && v !== me && !out.includes(v)) out.push(v);
  }
  return out;
}

//  ⚠ 크기로 거절하지 않는다(원준 2026-12-04 «대화 기록이 크다고 왜 거절해??»). 한때 512MB(노드 128MB) 상한을 뒀는데, 이 맥의 실제 기록
//   1001개 중 가장 큰 것이 175MB 였다 — 노드 상한은 **긴 대화일수록 복제가 안 되는** 꼴이었다. 복사는 덩어리로 흘러 메모리에 다 들지 않는다.

/**
 * 복제본을 어디서 띄우고, 기록을 복사해야 하나.
 *  requested = 복제 창이 보낸 «띄울 컴퓨터»('' = 중앙 · 노드 id). 안 보냈으면(옛 화면) 종전 규칙 — 내 세션은 원래 자리, 남의 세션은 중앙.
 *  copy = false 는 **내 세션을 원래 자리에서** 복제할 때뿐이다(그때만 대화 파일이 이미 내 자리에 있다).
 */
export function forkPlace(f: { owner: string; me: string; source: string; requested: unknown }): { target: string; copy: boolean } {
  const target = typeof f.requested === "string" ? f.requested.trim() : (f.owner === f.me ? f.source : "");
  return { target, copy: !(f.owner === f.me && target === f.source) };
}

/**
 * 고른 컴퓨터(노드)로 기록을 보내 띄울 수 있나 — 못 하면 그 이유(접근·연결은 launchSession 의 requireCreatableNode 가 따로 본다).
 *  · 받는 쪽이 `forkStage` 를 모르면(옛 번들) 기록을 둘 수 없다 · `forkSession` 을 모르면 fork 를 무시하고 빈 대화를 연다(protocol 머리말).
 *  · 그 PC 가 보고한 하네스 목록에 이 AI 가 없으면 못 띄운다(미보고 = 제한 없음 — 새 세션 피커와 같은 규칙).
 */
export function forkTargetRefusal(f: { harness: string; canStage: boolean; canFork: boolean; harnesses: readonly string[] | null | undefined }): ForkRefusal | null {
  if (!f.canStage || !f.canFork) return { status: 409, message: "고른 컴퓨터의 라이블리 프로그램이 아직 복제본 받기를 모릅니다 — 프로그램은 스스로 갱신되니 잠시 뒤 다시 시도하거나 다른 컴퓨터를 고르세요." };
  if (Array.isArray(f.harnesses) && f.harnesses.length && !f.harnesses.includes(f.harness)) {
    const label = HARNESSES.find((h) => h.key === f.harness)?.label || f.harness;
    return { status: 409, message: `고른 컴퓨터에 ${label} 가 설치돼 있지 않아 거기서 띄울 수 없습니다 — 다른 컴퓨터를 고르세요.` };
  }
  return null;
}

/** codex 대화 파일 이름 `rollout-<YYYY-MM-DDTHH-MM-SS>-<대화 id>.jsonl` — 하네스가 이 이름으로 대화를 찾는다(0.172 실측: 색인 없이 파일만 둬도 찾음). */
const CODEX_ROLLOUT_RE = /^rollout-(\d{4})-(\d{2})-(\d{2})T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/;

/**
 * codex 대화 파일의 이름 — 원래 이름이 규약에 맞고 그 대화 id 로 끝나면 그대로, 아니면(노드에서 받아 이름을 모를 때) 첫 줄의
 *  시각(session_meta.payload.timestamp · 줄 timestamp)으로 짓고, 그것도 없으면 now. 이름이 대화 id 로 끝나야 `codex fork <id>` 가 찾는다.
 */
export function codexRolloutName(convId: string, sourceName: string | null | undefined, firstLine: string | null | undefined, now: Date = new Date()): string {
  const m = CODEX_ROLLOUT_RE.exec(String(sourceName || ""));
  if (m && m[4] === convId) return String(sourceName);
  let at: Date | null = null;
  try {
    const o = JSON.parse(String(firstLine || "")) as { timestamp?: unknown; payload?: { timestamp?: unknown } };
    for (const v of [o?.payload?.timestamp, o?.timestamp]) {
      const d = typeof v === "string" ? new Date(v) : null;
      if (d && Number.isFinite(d.getTime())) { at = d; break; }
    }
  } catch { /* 첫 줄이 JSON 이 아니다 — now */ }
  const stamp = (at ?? now).toISOString().slice(0, 19).replace(/:/g, "-");
  return `rollout-${stamp}-${convId}.jsonl`;
}

/**
 * 복제 기록을 둘 자리 — 누른 사람의 하네스가 `--resume <id> --fork-session` · `fork <id>` 로 **찾는 그 자리**(#5925). 못 정하면 null.
 *  · claude: `<설정 폴더>/projects/<작업 폴더를 규약으로 바꾼 이름>/<대화 id>.jsonl` — 하네스는 지금 작업 폴더의 칸에서만 찾는다.
 *    규약이 그 폴더를 정확히 못 짚으면(200자 초과) 둘 자리를 모른다.
 *  · codex: `<홈>/.codex/sessions/<Y>/<M>/<D>/<rollout 이름>` — 날짜 칸은 이름의 날짜를 따른다.
 */
export function forkCopyDest(f: {
  harness: string; convId: string; cwd: string; claudeRoot: string; codexHome: string;
  sourceName?: string | null; firstLine?: string | null; now?: Date;
}): string | null {
  if (!RESUME_ID_RE.test(f.convId)) return null;
  if (f.harness === "claude") {
    if (!f.cwd || !claudeProjectsDirExact(f.cwd) || !f.claudeRoot) return null;
    return path.join(f.claudeRoot, "projects", claudeProjectsDirName(f.cwd), `${f.convId}.jsonl`);
  }
  if (f.harness === "codex") {
    if (!f.codexHome) return null;
    const name = codexRolloutName(f.convId, f.sourceName, f.firstLine, f.now);
    const m = CODEX_ROLLOUT_RE.exec(name);
    if (!m) return null;
    return path.join(f.codexHome, "sessions", m[1], m[2], m[3], name);
  }
  return null;
}

/**
 * 복제본이 원래 세션의 태스크를 물려받나 — 같은 프로젝트의 **진행 중** 태스크일 때만.
 *  끝난(또는 아직 시작 안 한) 태스크는 물려주지 않는다: 세션에 태스크를 잇는 순간 상태가 「진행 중」 으로 바뀌므로,
 *  복제했다는 이유만으로 끝난 일이 다시 열리면 안 된다.
 */
export function forkInheritsTask(task: { id: number; status: string; project_id: number } | null | undefined, projectId: number | null | undefined): boolean {
  //  #6549 — 옛 값 active 도 진행 중으로 읽는다(부팅 이주 전 · 롤링 배포 중 옛 판이 쓴 행).
  //   v6/project-status.ts 를 가져오지 않는다 — 이 파일은 노드 에이전트 번들에 들고, 노드는 v6/ 를 싣지 않는 것이 계약이다.
  const st = String(task?.status ?? "");
  return !!task && Number(task.id) > 0 && Number(task.project_id) === Number(projectId) && (st === "in_progress" || st === "active");
}

/**
 * 복제본의 생성 입력 — 원래 세션의 작업 자리·프로젝트·AI·모델·권한을 그대로 물려받고 `fork` 만 얹는다.
 *  ⚠ 첫 지시(initialPrompt)는 없다: 복제본은 원래 대화를 이미 알고, 사람의 다음 말을 기다리는 상태로 뜬다.
 *  ⚠ carryConv 도 없다(CreateInput.fork 머리말 — 복제본은 원래 대화를 «도는» 세션이 아니다).
 */
export function sessionForkInput(st: SessionState, convId: string, owner = st.owner): CreateInput {
  return {
    kind: normalizeSessionKind(st.kind),
    creationOrigin: owner === st.owner ? st.creation_origin : undefined,
    label: forkLabel(st.label, st.id), rootKey: st.root_key || "personal", subpath: st.subpath || "",
    harness: st.harness || "claude", flags: st.flags || {}, autoApprove: st.auto_approve, invites: st.invites,
    projectId: st.project_id || undefined, projectSrc: st.project_src === "org" ? "org" : "v6",
    readOnly: st.read_only, incognito: st.incognito, writeVis: st.write_vis ?? undefined,
    restrictRead: !!st.restrict_read,
    fork: convId,
  };
}
