// 세션 안에서 띄운 **다른 AI** 가 바깥 세션의 신원을 쓰지 못하게 가르는 판정 (#6123, 순수).
//
// ── 무엇이 문제였나 ─────────────────────────────────────────────────────────
//  상민님 신고(2026-12-12): 맥미니 박스 세션(box-…370e8bc3, Claude Code)이 사이드바에 두 줄로 섰다 — 실행 중인 세션 한 줄과
//   «기록만 남은 세션» 한 줄. 기록 쪽에서 [이어받기]를 누르면 «이 대화는 지금 열려 있어요(프로세스 …)» 로 막혔다.
//  그 Claude 가 19:51 에 시험으로 `codex exec` 를 돌렸다. 그 Codex 는 박스의 env(LIVELY_SESSION_ID · 토큰)를 물려받아
//   ① Codex 훅이 POST …/claude-uuid 로 **자기 대화 id 를 박스의 대화로** 보고했다. 저장은 last-write-wins 이고 진짜 Claude 는
//      (박스, 대화)당 한 번만 보고하므로 틀린 값이 그대로 남았다 → 진짜 대화의 기록이 박스 줄과 합쳐지지 못했다.
//      (2026-08-18 `s7` 사고 뒤 생긴 «대화 id 와 경로가 어긋나면 거절» 검사는 통과했다 — Codex 경로에는 Codex id 가 들어 있다.)
//   ② 주입된 «세션 이름 짓기» 안내를 따라 session_rename 으로 박스 이름을 «명령·신원 확인» 으로 바꿨다.
//  ⇒ 박스의 하네스(org_session_state.harness)와 **다른 하네스**가 보낸 보고·호출은 그 박스의 것이 아니다.
//
// ── 판정 ────────────────────────────────────────────────────────────────────
//  · 박스 하네스를 모르거나 셸이면 가리지 않는다 — 셸 박스는 사람이 손으로 무엇이든 띄우는 자리다(종전 그대로).
//  · 보고·호출한 하네스를 모르면 가리지 않는다 — 옛 훅 · 모르는 경로 · 하네스를 밝히지 않는 클라이언트(종전 그대로).
//  · 둘 다 알고 다르면 «바깥 세션의 것이 아니다».
//  ⚠ 같은 하네스의 중첩(Claude Code 안에서 띄운 `claude -p`)은 이 자로 가릴 수 없다 — 이번 범위 밖(프로젝트 #6123 본문).

/** 하네스 이름의 정본 — 훅·박스 행은 `claude`, MCP 접속 신원(agent-identity normalizeHarness)은 `claude-code` 를 쓴다. */
const KNOWN_HARNESS = new Set(["claude", "codex", "opencode", "antigravity", "grok", "cursor", "shell"]);
const ALIAS: Readonly<Record<string, string>> = { "claude-code": "claude", claudecode: "claude", agy: "antigravity" };

/** 하네스 이름을 한 꼴로 맞춘다. 모르는 이름은 null — 모르는 것을 아는 하네스로 추측하지 않는다. */
export function harnessKeyOf(raw: string | null | undefined): string | null {
  const k = String(raw ?? "").trim().toLowerCase();
  if (!k) return null;
  const key = ALIAS[k] ?? k;
  return KNOWN_HARNESS.has(key) ? key : null;
}

const UUID_JSONL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;

/**
 * 대화 파일 경로가 **어느 하네스의 대화인지** — 그 하네스만 쓰는 자리 표식이 분명할 때만 답한다(모르면 null).
 *  하네스를 밝히지 않는 옛 훅의 보고를 가를 때 쓴다. 자리는 각 어댑터의 roots·filePattern(harness-io/*.ts)과 같다.
 *  ⚠ 모르는 꼴은 null 이다(=가리지 않는다). 프로필·격리 홈처럼 `.claude` 가 아닌 자리에 사는 Claude 대화를 다른 하네스로
 *   잘못 읽는 일이 없도록, 각 하네스의 표식은 그 하네스 고유의 폴더 이름까지 함께 본다.
 */
export function harnessOfTranscriptPath(p: string | null | undefined): string | null {
  const s = String(p ?? "").trim().replace(/\\/g, "/");
  if (!s) return null;
  const base = s.slice(s.lastIndexOf("/") + 1);
  if (s.includes("/.codex/sessions/") && /^rollout-.*\.jsonl$/.test(base)) return "codex";
  if (s.includes("/.grok/sessions/") && base === "updates.jsonl") return "grok";
  if (s.includes("/.gemini/antigravity-cli/brain/") && /^transcript(_full)?\.jsonl$/.test(base)) return "antigravity";
  if (s.includes("/.cursor/projects/") && base.endsWith(".jsonl")) return "cursor";
  if (/\/\.claude\/projects\/[^/]+\/[^/]+$/.test(s) && UUID_JSONL.test(base)) return "claude";
  return null;
}

/** 훅 보고를 보낸 하네스 — 훅이 밝힌 값(#6123 이후 훅)이 먼저, 없으면 대화 파일 경로의 꼴(그 전 훅). */
export function reportedHarness(declared: unknown, transcriptPath?: string | null): string | null {
  return harnessKeyOf(typeof declared === "string" ? declared : null) ?? harnessOfTranscriptPath(transcriptPath);
}

/**
 * 이 보고·호출이 박스의 하네스가 아닌 **다른 하네스**에서 왔나.
 *  모르는 쪽이 하나라도 있거나 박스가 셸이면 false — 종전 동작을 그대로 둔다(가릴 근거가 있을 때만 가린다).
 */
export function isForeignHarness(boxHarness: string | null | undefined, reported: string | null | undefined): boolean {
  const box = harnessKeyOf(boxHarness);
  const rep = harnessKeyOf(reported);
  if (!box || !rep || box === "shell") return false;
  return box !== rep;
}

/** 훅 보고(/claude-uuid · /active · /last-prompt)를 박스에 적지 않을 때의 답 — 200 으로 보낸다(아래 foreignReportReply). */
export const FOREIGN_REPORT_REPLY = Object.freeze({ ok: false as const, ignored: "foreign-harness" as const });

/**
 * 이 훅 보고를 **박스에 적지 않고** 돌려보낼 답 — 박스 안에서 띄운 다른 하네스의 보고면 그 답, 아니면 null(종전대로 적는다).
 *  라우트 세 곳이 저장하기 **전에** 이 한 함수를 지난다(scripts/nested-harness-wiring.test.mjs 가 그 순서를 잰다).
 *  ⚠ 200 으로 답한다 — 훅은 상태코드만 보고 (박스, 그 대화)를 «보고 끝» 으로 적는다. #2151 의 «못 적었으면 200 금지» 는
 *   다시 보내면 적힐 수 있는 실패 얘기고, 이건 영영 적지 않을 보고다. 박스 하네스의 대화(다른 짝)는 영향이 없다.
 */
export function foreignReportReply(
  box: { harness?: string | null } | null | undefined, declared: unknown, transcriptPath?: string | null,
): typeof FOREIGN_REPORT_REPLY | null {
  return box && isForeignHarness(box.harness, reportedHarness(declared, transcriptPath)) ? FOREIGN_REPORT_REPLY : null;
}

const LABEL: Readonly<Record<string, string>> = {
  claude: "Claude Code", codex: "Codex", cursor: "Cursor", opencode: "OpenCode", grok: "Grok Build", antigravity: "Antigravity", shell: "셸",
};

/** 세션 도구(session_rename · session_task · session_set_project)가 다른 하네스의 호출을 받지 않을 때 그 AI 에게 돌려줄 말. */
export function foreignCallerNote(boxHarness: string | null | undefined, caller: string | null | undefined): string {
  const b = harnessKeyOf(boxHarness), c = harnessKeyOf(caller);
  const outer = (b && LABEL[b]) || "바깥 세션의 AI";
  const inner = (c && LABEL[c]) || "다른 AI";
  return `이 요청은 ${outer} 세션 안에서 띄운 ${inner}에서 왔습니다. 바깥 세션의 이름·태스크·프로젝트는 그 세션의 ${outer}만 바꿉니다 — 이 호출은 적용하지 않았습니다(다시 부르지 마세요).`;
}
