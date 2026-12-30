// 세션 대화 트랜스크립트 → '사용자 질문(프롬프트)만' 추출 (#745 카드 '내 질문' 팝아웃).
//  Claude Code 는 세션 대화를 ~/.claude/projects/<cwd 인코딩>/<sessionUuid>.jsonl 에 append 한다.
//  인코딩: cwd 의 **영숫자가 아닌 모든 글자**를 '-' 로 (예: /Users/lively/.openclaw/workspace/project/657 → -Users-lively--openclaw-workspace-project-657 ·
//   /home/box_wonjoon-jang/box → -home-box-wonjoon-jang-box). 상세는 claudeProjectsDirName.
//  ⚠ 접근 전제: 격리 OFF(현재 macOS 박스) = 세션이 게이트웨이 유저(lively)로 실행 → 트랜스크립트 직접 읽기 가능.
//   격리 ON(리눅스 box_ 700홈)이면 이 경로가 안 읽히므로, 향후 drop-priv(wrapAsMember)로 확장해야 한다(지금은 빈 결과 폴백).
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { EmbeddingProvider } from "../v6/embedding-provider.js";

const CLAUDE_PROJECTS = path.join(os.homedir(), ".claude", "projects");

function projectDirFor(cwd: string): string {
  return path.join(CLAUDE_PROJECTS, claudeProjectsDirName(cwd));
}

export interface Prompt { text: string; ts: string; author?: string; }

// 대화 기록이 실제로 쌓이는 뿌리들 — 공유 ~/.claude + **멤버별 프로필**(#1014 이후 웹터미널 세션은 항상
//  CLAUDE_CONFIG_DIR=<PROFILES_ROOT>/<슬러그>/claude 로 실행된다). 예전엔 공유 하나만 봐서, 세션에서 오간
//  질문 대부분이(특히 남이 던진 것) 팝업에 아예 안 떴다 — 실측: project/1045 는 공유 7 + yoon 프로필 3 = 대화
//  10개인데 공유의 최신 1개만 읽고 있었다.
export const PROFILES_ROOT = process.env.LIVELY_PROFILES_ROOT || path.join(os.homedir(), ".lively", "profiles");
// #1746 하네스 세션 I/O 어댑터(harness-io/claude.ts)가 쓰는 규약 조각 — 이 파일의 경로 지식을 한 곳에 둔다(어댑터가 다시 적지 않게).
//
//  ★ #3870 — 규약은 **Claude Code 번들에서 읽는다**(2.1.270 실측): `k(e) = e.replace(/[^a-zA-Z0-9]/g, "-")`,
//   결과가 200자를 넘으면 `${앞 200자}-${해시}`. 즉 **영숫자가 아닌 모든 글자**가 `-` 다.
//   종전 이 줄은 `/` 와 `.` 만 바꿔서 멤버 홈(`/home/box_<slug>/…`)의 **밑줄**을 그대로 뒀다 — 실측 대조:
//   cwd `/home/box_wonjoon-jang/box` 의 대화는 `-home-box-wonjoon-jang-box/` 에 있는데 이 함수는
//   `-home-box_wonjoon-jang-box` 라는 **없는 폴더**를 가리켰다. 그래서 훅 보고 경로가 없는 세션은
//   · 복원의 «대화가 그 기계에 있나» 가 거짓 «없다» 가 됐고(빈 피커 함정 수정의 전제를 무너뜨린다)
//   · 대화창·질문 목록이 그 폴더를 못 읽었고 · 완전 삭제(#1850)는 그 대화 파일을 못 지운 채 «지웠다» 고 답했다.
//  ⚠ 200자 초과는 해시 꼬리를 **재현하지 않는다**(그 해시는 번들 내부 함수라 판이 오르면 조용히 바뀐다).
//   그 경우 이 이름은 Claude Code 의 폴더와 다르다 — 정확해야 하는 호출부는 `claudeProjectsDirExact` 로 먼저 묻는다.
export const CLAUDE_PROJECT_DIR_MAX = 200;
export const claudeProjectsDirName = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, "-");
/** 이 cwd 의 폴더 이름을 규약만으로 **정확히** 짚을 수 있나 — 200자를 넘으면 Claude Code 가 해시 꼬리를 붙여 못 짚는다. */
export const claudeProjectsDirExact = (cwd: string): boolean => cwd.length <= CLAUDE_PROJECT_DIR_MAX;
/** 이 소유자의 세션이 볼 수 있는 claude 대화 뿌리들 — 공유 홈 + 멤버 프로필(CLAUDE_CONFIG_DIR) + (격리 홈은 homes 로 받는다). */
export function claudeTranscriptRoots(homes: string[], owner: string): string[] {
  const out = homes.map((h) => path.join(h, ".claude", "projects"));
  const me = String(owner || "").trim();
  if (me) out.push(path.join(PROFILES_ROOT, me, "claude", "projects"));
  return out;
}
const MAX_TRANSCRIPT_FILES = 20;   // 한 세션(cwd)당 읽을 대화 파일 상한 — 최근 수정순. 통합검색이 전 세션을 훑으므로 상한을 둔다.
export const MEMBER_HOME_BASE = process.env.LIVELY_MEMBER_HOME_BASE || "/home";   // 격리 ON(리눅스): useradd -m -d /home/box_<slug>
async function transcriptRoots(): Promise<Array<{ dir: string; author: string }>> {
  const roots = [{ dir: CLAUDE_PROJECTS, author: "" }];   // author='' = 공유(누구 프로필인지 알 수 없음)
  let slugs: string[] = [];
  try { slugs = await fsp.readdir(PROFILES_ROOT); } catch { /* 프로필 루트 없음(단일 프로필 박스) */ }
  for (const slug of slugs) roots.push({ dir: path.join(PROFILES_ROOT, slug, "claude", "projects"), author: slug });
  // 격리 ON 박스(멤버별 OS 유저·홈 700)에서는 기록이 그 홈에 떨어질 수 있다 → 후보에만 넣는다.
  //  ⚠ 홈이 700 이면 게이트웨이가 못 읽고 조용히 건너뛴다(권한 상승은 하지 않는다 — 그 경우 이 경로의 질문은
  //   여전히 안 보이며, 해결하려면 drop-priv 읽기가 필요하다. 여기선 '읽을 수 있으면 포함'까지만).
  //  ⚠⚠ 리눅스(또는 경로를 명시한 박스)에서만 훑는다 — macOS 의 /home 은 autofs 자동마운트 지점이라
  //   서비스 프로세스에서 readdir 하면 automountd 응답을 기다리며 **요청이 통째로 멈춘다**(실측: dev :8080 에서
  //   /prompts 가 20초+ 무응답. CLI 로는 즉시 0건이라 재현이 안 돼 오진하기 쉽다). 격리는 리눅스 전용 기능이다.
  const scanMemberHomes = process.platform === "linux" || !!process.env.LIVELY_MEMBER_HOME_BASE;
  if (scanMemberHomes) {
    let homes: string[] = [];
    try { homes = (await fsp.readdir(MEMBER_HOME_BASE)).filter((h) => h.startsWith("box_")); } catch { /* 격리 미사용·접근 불가 */ }
    for (const h of homes) roots.push({ dir: path.join(MEMBER_HOME_BASE, h, ".claude", "projects"), author: h.replace(/^box_/, "") });
  }
  return roots;
}

// 트랜스크립트 원문에서 **첫 cwd**(세션이 실행된 절대경로)를 뽑는다 — 이어받기(#905 C1)에서 그 경로로 세션을 열어야
//  claude --resume 이 로컬 jsonl(경로=cwd 인코딩)을 찾는다. 세션 row 엔 cwd 가 없어 본문에서 회수한다.
/**
 * #6101 — 기록 내용이 말하는 하네스. 첫 줄이 Codex rollout 의 session_meta(payload 를 가진)면 "codex", 아니면 null(모른다).
 *  왜: 중앙 기록의 harness 칸은 캡처 훅의 LIVELY_HARNESS(없으면 "claude")라, 터미널에서 직접 연 Codex 대화가 "claude" 로 적힐 수
 *   있다. 그 기록이 중앙 · 공유 루트 아래로 보이면 Claude 전용 «중앙에서 잇기» 로 가서 rollout 바이트가 Claude 대화 파일로 놓인다
 *   (격리 리뷰 지적). 내용이 정본이다.
 */
export function transcriptHarnessHint(jsonl: string): "codex" | null {
  for (const line of jsonl.split("\n", 8)) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as { type?: unknown; payload?: unknown };
      return o && o.type === "session_meta" && !!o.payload && typeof o.payload === "object" ? "codex" : null;
    } catch { return null; }   // 첫 줄이 JSON 이 아니면 모른다(첫 줄만 본다 — 그 아래는 대화 내용이다)
  }
  return null;
}

export function firstTranscriptCwd(jsonl: string): string | null {
  for (const line of jsonl.split("\n")) {
    if (!line.trim() || line.indexOf('"cwd"') < 0) continue;
    let o: { cwd?: unknown; type?: unknown; payload?: { cwd?: unknown } };
    try { o = JSON.parse(line); } catch { continue; }
    if (o && typeof o.cwd === "string" && o.cwd.trim()) return o.cwd.trim();
    //  #6101 — Codex 대화 파일(rollout)은 첫 줄 session_meta 의 payload 에 폴더를 적는다(0.172 실측 · turn_context 도 같은 꼴).
    //   최상위 cwd 만 보면 Codex 대화는 «폴더를 모른다» 가 되어 원래 컴퓨터에서 이어 열 수 없었다.
    if (o && (o.type === "session_meta" || o.type === "turn_context") && typeof o.payload?.cwd === "string" && o.payload.cwd.trim()) {
      return o.payload.cwd.trim();
    }
  }
  return null;
}

// #1059 — 이 소유자로 실행되는 세션이 **자기 홈에서 볼 수 있는** 뿌리만 남긴다.
//  ⚠ 이걸 안 걸면 남의 홈에 있는 대화를 골라 `--resume <uuid>` 를 걸고, 그 세션은 그 파일을 못 봐서
//   claude 가 "No conversation found with session ID: …" 로 즉시 죽는다(2026-07-28 마이크 실측 사고).
//   격리(#524)에서는 멤버마다 홈이 따로라 **같은 작업 폴더의 대화도 사람별로 다른 파일**이다.
//  포함: author==='' (공유 ~/.claude — 비격리 세션이 쓰는 곳) + author===그 소유자(프로필·격리 홈).
function rootsForOwner(roots: Array<{ dir: string; author: string }>, owner: string): Array<{ dir: string; author: string }> {
  const me = String(owner || "").trim().toLowerCase();
  if (!me) return roots.filter((r) => !r.author);          // 소유자 미상이면 공유만(남의 것 절대 안 봄)
  return roots.filter((r) => !r.author || r.author.toLowerCase() === me);
}

// #1059 — 이 UUID 의 대화 기록이 **실제로 있나**. restore 가 `--resume <uuid>` 를 걸기 전에 확인한다.
//  없는 UUID 로 resume 하면 claude 가 "No conversation found with session ID: …" 를 뱉고 **즉시 종료**하는데,
//  box-spawn 이 `exec claude` 라 그 순간 tmux 세션도 사라진다 → 웹터미널이 4410 을 받아 다시 복원을 시도하며
//  **복원 루프**가 돈다(2026-07-28 실측 신고: "계속 새로고침"). 매핑이 있어도 그 대화가 없을 수 있다 —
//  SessionStart 훅은 대화가 한 줄도 쌓이기 전에 UUID 를 보고하므로(세션을 열고 아무 말도 안 하면 파일이 없다).
//  0바이트 파일도 없는 것으로 본다(claude 가 못 읽는다). 뿌리(공유·프로필·격리홈) 전부를 훑는다 — access 뿐이라 싸다.
export async function transcriptExists(cwd: string, sessionUuid: string, owner = ""): Promise<boolean> {
  if (!cwd || !sessionUuid) return false;
  const enc = claudeProjectsDirName(cwd);
  // owner 를 주면 그 사람이 볼 수 있는 뿌리만 — 남의 홈에 있는 동명 파일로 '있다'고 오판하지 않게.
  for (const { dir } of rootsForOwner(await transcriptRoots(), owner)) {
    try {
      const st = await fsp.stat(path.join(dir, enc, `${sessionUuid}.jsonl`));
      if (st.isFile() && st.size > 0) return true;
    } catch { /* 이 뿌리엔 없음 — 다음 */ }
  }
  return false;
}

// #1719 세션 대화창 — 이 UUID 의 대화 파일 **경로**를 찾는다(transcriptExists 와 같은 뿌리·같은 소유자 스코프).
//  존재 여부만으로는 모자라다: 대화창이 그 파일을 오프셋부터 이어 읽어야 한다(터미널 대신 말풍선으로 라이브 세션을 보인다).
//  못 찾으면 null — 호출자가 '아직 기록 없음'으로 다룬다(추측 폴백 없음, 위 주석의 원칙 그대로).
export async function findTranscriptFile(cwd: string, sessionUuid: string, owner = ""): Promise<{ file: string; size: number } | null> {
  if (!cwd || !sessionUuid) return null;
  const enc = claudeProjectsDirName(cwd);
  for (const { dir } of rootsForOwner(await transcriptRoots(), owner)) {
    const file = path.join(dir, enc, `${sessionUuid}.jsonl`);
    try {
      const st = await fsp.stat(file);
      if (st.isFile()) return { file, size: st.size };
    } catch { /* 이 뿌리엔 없음 — 다음 */ }
  }
  return null;
}

// #1719 세션 대화창 — **맥락 압축(compact) 사슬**. Claude Code 는 압축 때 **새 세션 uuid 의 새 파일**을 열고(첫 줄 system/compact_boundary,
//  logicalParentUuid = 이전 파일의 마지막 메시지 uuid) 옛 파일은 그대로 둔다(실측 2026-08-18: 108b6fb2 → e722ab02). 화면이 압축 전
//  대화까지 이어 보이려면 '이 파일의 이전 파일'을 알아야 한다 — 같은 폴더의 다른 대화 파일 중 그 uuid 를 가진 파일을 찾는다.
//  파일이 수십 MB 라 매 요청마다 뒤지지 않는다: 결과를 프로세스 캐시에 둔다(파일 → 이전 uuid|null). 최근 수정 순으로 최대 12개만 본다.
const prevCache = new Map<string, string | null>();
export async function findPrevTranscript(file: string): Promise<string | null> {
  if (prevCache.has(file)) return prevCache.get(file) ?? null;
  let prev: string | null = null;
  try {
    const fh = await fsp.open(file, "r");
    let head = "";
    try { const buf = Buffer.alloc(8192); const r = await fh.read(buf, 0, 8192, 0); head = buf.subarray(0, r.bytesRead).toString("utf8"); }
    finally { await fh.close(); }
    const first = head.split("\n")[0] || "";
    let o: any = null; try { o = JSON.parse(first); } catch { /* 첫 줄이 잘렸거나 JSON 아님 */ }
    const lp = o && o.type === "system" && o.subtype === "compact_boundary" ? String(o.logicalParentUuid || "") : "";
    if (lp && /^[A-Za-z0-9-]{8,64}$/.test(lp)) {
      const dir = path.dirname(file);
      const names = (await fsp.readdir(dir)).filter((n) => n.endsWith(".jsonl") && path.join(dir, n) !== file);
      const stats = await Promise.all(names.map(async (n) => ({ n, m: (await fsp.stat(path.join(dir, n)).catch(() => null))?.mtimeMs ?? 0 })));
      stats.sort((a, b) => b.m - a.m);
      const needle = `"uuid":"${lp}"`;
      for (const { n } of stats.slice(0, 12)) {
        const txt = await fsp.readFile(path.join(dir, n), "utf8").catch(() => "");
        if (txt.includes(needle)) { prev = n.replace(/\.jsonl$/, ""); break; }
      }
    }
  } catch { prev = null; }
  prevCache.set(file, prev);
  return prev;
}

// ⚠ '그 폴더의 가장 최근 대화'로 resume 을 추측하는 함수가 여기 있었다가 제거됐다(2026-07-28).
//  왜 다시 만들지 말아야 하나: ① 격리(#524)는 멤버마다 홈이 따로라 남의 홈 대화를 집으면 그 세션이 못 읽어
//  claude 가 즉시 죽는다(실측 사고) ② 소유자로 스코프해도 같은 폴더의 다른 대화를 '최신'이라며 집을 수 있다.
//  추측해서 틀리는 것보다 후보 picker 로 사용자가 고르게 하는 편이 낫다 — 매핑(work-flag 훅 보고)이 정답 경로다.

// 중앙 트랜스크립트를 이 박스의 claude 프로젝트 경로로 물질화 — **없을 때만**(라이브 로컬 기록을 덮지 않는다).
//  이어받기가 로컬 기록이 이미 있으면 그대로, 리핑/타지 유입이면 중앙본으로 채운다. 비격리 박스(공유 ~/.claude) 전제.
export async function materializeTranscriptIfMissing(cwd: string, sessionId: string, data: Buffer): Promise<boolean> {
  const dir = projectDirFor(cwd);
  const file = path.join(dir, `${sessionId}.jsonl`);
  try { await fsp.access(file); return false; }   // 이미 있음 → 안 건드림
  catch { /* 없음 → 물질화 */ }
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(file, data);
  return true;
}

// 사용자 질문이 아닌 '주입/노이즈' 메시지 — 슬래시커맨드 래퍼·태스크알림·시스템리마인더·caveat·중단표시 등.
//  대화 검색 색인(v6/conv-search.ts, #4517)과 다시 전할 말 고르기(agent-runtime/transfer-artifacts.ts, #6827)도 같은 자로 사람 말을 가른다 — 규칙을 두 벌로 두지 않는다.
//  화면(web/lib/ask-text.ts)과 키트(kit/hooks/prompt-origin.mjs)의 목록과 같다 — 서로 가져올 수 없어 사본을 두고 prompt-origin.test.mjs 가 견준다.
//  `[라이블리 자동 확인]`(#6174) — 오래 안 본 세션에 라이블리가 넣는 확인 글(sessions/session-stop-rule.ts STALE_REMINDER_HEAD). 사람 말이 아니다.
export const INJECTED_RE = /^\s*(<command-name|<local-command-|<command-message|<command-args|<bash-|<task-notification|<system-reminder|<agent-message|<teammate-message|<channel-message|<cross-session-message|<user-prompt-submit-hook|\[Request interrupted|Caveat:|This session is being continued|Another Claude session sent a message|Permission granted for:|Permission granted for this exact command|Your claude\.ai usage limit|\[라이블리 자동 확인\])/;
// 사용자가 보내고 esc 로 취소한 표식('[Request interrupted by user]' / '...for tool use'). 그 앞 턴을 폐기하는 신호.
const INTERRUPT_RE = /^\s*\[Request interrupted/;

/** 질문을 뽑을 기록 하나. */
export interface PromptFile { author: string; text(): Promise<string> }
/** 후보 파일 수집(뿌리 × 그 폴더의 모든 jsonl) → 최근 수정순 상한. */
async function localPromptFiles(folder: string): Promise<PromptFile[]> {
  const cands: Array<{ file: string; author: string; mt: number }> = [];
  for (const root of await transcriptRoots()) {
    const dir = path.join(root.dir, folder);
    let names: string[];
    try { names = (await fsp.readdir(dir)).filter((f) => f.endsWith(".jsonl")); }
    catch { continue; }   // 이 뿌리엔 이 폴더의 대화가 없음
    for (const f of names) {
      try { const st = await fsp.stat(path.join(dir, f)); cands.push({ file: path.join(dir, f), author: root.author, mt: st.mtimeMs }); }
      catch { /* skip */ }
    }
  }
  return cands.sort((a, b) => b.mt - a.mt).slice(0, MAX_TRANSCRIPT_FILES).map((c) => ({ author: c.author, text: () => fsp.readFile(c.file, "utf8") }));
}

// 한 세션(폴더)에서 **사람이 AI 에게 던진 질문 전부**를 시간순(오래된→최신)으로.
//  이전엔 '공유 ~/.claude 의 최신 jsonl 하나' = 그 폴더의 마지막 대화, 그것도 공유 트리에 있는 것만이라
//  같은 세션에서 오간 질문의 대부분이 누락됐다. 이제 (1) 공유 + 멤버 프로필 트리를 모두 훑고
//  (2) 그 폴더의 대화 파일을 전부 합친다. 각 질문엔 어느 프로필에서 왔는지(author=멤버 슬러그)를 달아
//  프론트가 '누가 물었는지'를 보여줄 수 있게 한다(공유 트리 출처는 author='').
//  접근통제는 라우트(canAttach)에서 — 여기선 파일만 읽는다. 실패·읽기불가 = 빈 결과(비치명).
export async function sessionPrompts(cwd: string, limit = 300, filesOf: (folder: string) => Promise<PromptFile[]> = localPromptFiles): Promise<{ prompts: Prompt[]; total: number; found: boolean }> {
  if (!cwd) return { prompts: [], total: 0, found: false };
  const files = await filesOf(path.basename(projectDirFor(cwd)));
  if (!files.length) return { prompts: [], total: 0, found: false };
  const out: Prompt[] = [];
  //  같은 대화가 두 뿌리에 있을 수 있다(이어받기 물질화 materializeTranscriptIfMissing) → (시각+본문)으로 중복 제거.
  const seen = new Set<string>();
  for (const f of files) {
    let raw: string;
    try { raw = await f.text(); }
    catch { continue; }
    for (const line of raw.split("\n")) {
      if (!line) continue;
      let o: any;
      try { o = JSON.parse(line); } catch { continue; }
      if (!o || o.type !== "user" || o.isMeta || o.isSidechain) continue;
      const c = o.message && o.message.content;
      let text = "";
      if (typeof c === "string") text = c;
      else if (Array.isArray(c)) text = c.filter((x: any) => x && x.type === "text").map((x: any) => x.text || "").join("\n");
      text = (text || "").trim();
      if (!text || INJECTED_RE.test(text)) continue;   // 툴결과·주입 메시지 제외 → 사람이 친 질문만
      const ts = o.timestamp || "";
      const key = ts + "\u0000" + text;   // 리터럴 NUL 금지 — git 이 바이너리 취급하고 grep 이 파일을 통째로 건너뛴다
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ text, ts, author: f.author });
    }
  }
  // 파일을 가로질러 합쳤으므로 시간순으로 다시 세운다(빈 timestamp 는 맨 앞).
  out.sort((a, b) => (Date.parse(a.ts) || 0) - (Date.parse(b.ts) || 0));
  const total = out.length;
  return { prompts: out.slice(-limit), total, found: true };
}

// 세션이력 웹뷰 렌더(#905 C1 슬⑤b) — 중앙에서 받은 트랜스크립트 JSONL **원문**을 사람이 읽을 항목으로 파싱한다.
//  "채널필터"(설계 §5 — 의미 있는 4.2%만): **사람 발화 + 어시스턴트 산문 + 툴콜 이름**만 남기고
//  툴결과·서명·토큰통계·주입노이즈는 버린다. 순수함수(파일·DB 무관) — 원문 문자열만 받아 단위검증 가능.
export interface TranscriptItem { role: "user" | "assistant" | "tool"; text: string; ts?: string; tool?: string }

// 툴 입력 한 줄 요약 — 흔한 필드(명령·경로·패턴) 우선, 없으면 첫 문자열 값. 길면 자른다(렌더 노이즈 억제).
function toolSummary(input: unknown): string {
  if (input == null) return "";
  const o = input as Record<string, unknown>;
  const pick = o.command ?? o.file_path ?? o.path ?? o.pattern ?? o.query ?? o.url ?? o.description;
  let s = typeof pick === "string" ? pick : "";
  if (!s) { for (const v of Object.values(o)) { if (typeof v === "string" && v.trim()) { s = v; break; } } }
  s = (s || "").replace(/\s+/g, " ").trim();
  return s.length > 140 ? s.slice(0, 140) + "…" : s;
}

// opts.includeSidechain — 서브에이전트 트랜스크립트(#905 C1 슬⑥)는 모든 줄이 isSidechain 이라, 그 파일을 렌더할 땐 포함해야 한다.
export function renderTranscript(jsonl: string, limit = 5000, opts?: { includeSidechain?: boolean }): TranscriptItem[] {
  const out: TranscriptItem[] = [];
  let pendingUserIdx = -1;   // 진행 중 턴의 사람 발화 위치(out 내). 중단(esc)되면 여기부터 끝까지 폐기.
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let o: any;
    try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isMeta || (o.isSidechain && !opts?.includeSidechain)) continue;
    const ts: string = o.timestamp || "";
    if (o.type === "user") {
      const c = o.message && o.message.content;
      let text = "";
      if (typeof c === "string") text = c;
      else if (Array.isArray(c)) text = c.filter((x: any) => x && x.type === "text").map((x: any) => x.text || "").join("\n");
      text = (text || "").trim();
      // 취소된 턴 — 사용자가 보내고 esc 로 끊은 질문 + 그 부분답변을 통째로 버린다(재작성본만 남게, 사용자 요청).
      if (INTERRUPT_RE.test(text)) { if (pendingUserIdx >= 0) out.length = pendingUserIdx; pendingUserIdx = -1; continue; }
      // 그 외 주입/노이즈(슬래시·bash·리마인더)는 표시 안 하되 '이전 턴 종료' 경계로만 삼는다 — 뒤의 중단표식이
      //  이미 끝난 앞 턴을 잘못 지우지 않도록 pendingUserIdx 를 무효화(예: 완료턴 → bash 실행 → esc).
      if (!text || INJECTED_RE.test(text)) { pendingUserIdx = -1; continue; }
      pendingUserIdx = out.length;
      out.push({ role: "user", text, ts });
    } else if (o.type === "assistant") {
      const c = o.message && o.message.content;
      if (!Array.isArray(c)) continue;
      for (const b of c) {
        if (b && b.type === "text" && typeof b.text === "string" && b.text.trim()) out.push({ role: "assistant", text: b.text.trim(), ts });
        else if (b && b.type === "tool_use" && b.name) out.push({ role: "tool", tool: String(b.name), text: toolSummary(b.input), ts });
      }
    }
    if (out.length >= limit) break;
  }
  return out;
}

// 여러 세션 통합 검색(#745) — 접근 가능한 세션들의 트랜스크립트에서 질문을 찾아 어느 세션인지와 함께 반환.
//  단순 부분문자열이 아니라 **토큰(공백분리) AND + 관련도 랭킹**: 모든 단어를 포함한 질문(순서·조사 무관)을
//  경계·빈도·근접·정확구문 점수로 정렬. 전부 매치되는 게 없으면 **부분(일부 단어) 폴백**으로 그래도 결과를 준다.
export interface SearchHit { sessionId: string; label: string; projectId: number; text: string; ts: string; }
// 질문 텍스트(소문자) 관련도 점수. 반환 matched = 매치된 단어 수(AND 판정용).
const BOUNDARY_RE = /[\s.,!?()[\]{}"'“”‘’·\-—:;/\\]/;
export function scoreText(textLower: string, terms: string[], phrase: string): { score: number; matched: number } {
  let score = 0, matched = 0;
  const positions: number[] = [];
  for (const t of terms) {
    const idx = textLower.indexOf(t);
    if (idx === -1) continue;
    matched++; positions.push(idx);
    score += 10;
    if (idx === 0 || BOUNDARY_RE.test(textLower[idx - 1])) score += 5;   // 단어 경계에서 시작(조사 앞 등)
    let c = 0, i: number = idx; while (i !== -1 && c < 5) { c++; i = textLower.indexOf(t, i + t.length); }
    score += Math.min(c - 1, 3);                                          // 빈도(캡)
  }
  if (matched === 0) return { score: 0, matched: 0 };
  if (terms.length > 1) {
    if (matched === terms.length && positions.length) {
      const span = Math.max(...positions) - Math.min(...positions);
      if (span < 30) score += 20; else if (span < 100) score += 8;       // 단어들이 가까이 = 관련↑
    }
    if (textLower.includes(phrase)) score += 50;                          // 정확 구문(연속) = 최상
  }
  return { score, matched };
}
export function queryTerms(q: string): string[] {
  return [...new Set((q || "").trim().toLowerCase().split(/\s+/).filter(Boolean))];
}
export async function searchPrompts(sessions: Array<{ id: string; label: string; dir: string; projectId?: number }>, q: string, limit = 120): Promise<{ results: SearchHit[]; total: number; truncated: boolean; partial: boolean }> {
  const query = (q || "").trim();
  if (!query) return { results: [], total: 0, truncated: false, partial: false };
  const phrase = query.toLowerCase();
  const terms = queryTerms(query);
  const all: Array<SearchHit & { score: number; matched: number }> = [];
  for (const s of sessions) {
    const { prompts } = await sessionPrompts(s.dir, 1000);
    for (const p of prompts) {
      const { score, matched } = scoreText(p.text.toLowerCase(), terms, phrase);
      if (matched >= 1) all.push({ sessionId: s.id, label: s.label || s.id, projectId: Number(s.projectId) || 0, text: p.text, ts: p.ts, score, matched });
    }
  }
  const strict = all.filter((h) => h.matched === terms.length);          // 모든 단어 포함(정밀)
  const partial = strict.length === 0 && terms.length > 1;               // 전부 매치 없으면 부분 폴백(일부 단어)
  const pool = partial ? all : strict;
  pool.sort((a, b) => b.score - a.score || (b.ts || "").localeCompare(a.ts || ""));  // 관련도 → 최신
  const results = pool.slice(0, limit).map(({ score, matched, ...r }) => r);
  return { results, total: pool.length, truncated: pool.length > limit, partial };
}

// ── 의미(임베딩) 하이브리드 검색(#745) — 렉시컬(정확 단어) ∪ 시맨틱(bge-m3 코사인)을 RRF 로 융합. ──
//  단어가 달라도 뜻이 비슷하면(예: '버튼 크게' ↔ '버튼 사이즈 키우기') 찾는다. provider off/실패면 라우트가 렉시컬 폴백.
//  프롬프트 임베딩은 인메모리 캐시(내용 해시=텍스트키) — 첫 검색만 임베딩(최신순 예산 내), 이후 캐시 재사용.
const RRF_K = 60, SIM_FLOOR = 0.50, SEM_TOPN = 25;
const promptEmbedCache = new Map<string, number[]>();   // 열쇠 = 모델 + 글. 같은 모델과 같은 글이면 벡터가 같아 워크스페이스끼리 나눠 써도 된다
const embKey = (p: EmbeddingProvider, text: string): string => `${p.kind}|${p.model}|${p.dimensions}\0${text}`;
const EMBED_CACHE_MAX = 6000;
function cacheEmb(key: string, vec: number[]): void {
  if (promptEmbedCache.size >= EMBED_CACHE_MAX) { const k = promptEmbedCache.keys().next().value; if (k !== undefined) promptEmbedCache.delete(k); }
  promptEmbedCache.set(key, vec);
}
function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0; const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return (na && nb) ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}
interface Doc { sessionId: string; label: string; projectId: number; text: string; ts: string; lexScore: number; lexMatched: boolean; sim: number; }
// 사람이 기다리는 검색이다 — 임베딩은 이 예산 안에서만 기다린다(요청당 시간 상한 기본 300초와 별개). 임베딩 서버가 백필로 밀려 있으면 몇 분씩 매달리기 때문이다.
//  넘기면 모은 데까지로 답한다. 이미 보낸 요청은 끊지 않는다 — 늦게 온 프롬프트 벡터는 기억해 다음 검색이 쓴다.
export const PROMPT_EMBED_BUDGET_MS = 20_000;
/** 시험 전용 — 이 글의 벡터를 기억하고 있나. */
export const __promptEmbedded = (provider: EmbeddingProvider, text: string): boolean => promptEmbedCache.has(embKey(provider, text));
/** 질의 벡터를 얻고, 있으면 texts() 의 프롬프트 벡터를 예산 안에서 기억에 채운다. 질의 벡터를 못 얻으면 null(렉시컬로 답한다). */
export async function embedPromptsWithin(provider: EmbeddingProvider, query: string, texts: () => string[], budgetMs = PROMPT_EMBED_BUDGET_MS): Promise<number[] | null> {
  const until = Date.now() + budgetMs;
  const inTime = async <T>(p: Promise<T>): Promise<T | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, until - Date.now())); });
    try { return await Promise.race([p, late]); } finally { if (timer) clearTimeout(timer); }
  };
  let qEmb: number[] | null = null;
  try { qEmb = (await inTime(provider.embed([query], { purpose: "query" })))?.[0] || null; } catch { qEmb = null; }
  if (!qEmb) return null;
  const uniq = [...new Set(texts())];
  const BATCH = 128;
  for (let i = 0; i < uniq.length && Date.now() < until; i += BATCH) {
    const chunk = uniq.slice(i, i + BATCH);
    const stored = provider.embed(chunk).then((vecs) => { chunk.forEach((t, j) => { if (vecs[j]) cacheEmb(embKey(provider, t), vecs[j]); }); });
    //  예산이 끝났으면(null) 여기서 멈춘다 — 타이머는 Date.now() 기준 until 보다 1ms 일찍 깰 수 있어 위 for 조건만으로는 뒤 배치가 새 나간다.
    try { if ((await inTime(stored)) === null) break; } catch { /* 이 배치 스킵 → 렉시컬만 */ }
  }
  return qEmb;
}
export async function searchPromptsHybrid(sessions: Array<{ id: string; label: string; dir: string; projectId?: number }>, q: string, provider: EmbeddingProvider, limit = 120, embedBudget = 500): Promise<{ results: SearchHit[]; total: number; truncated: boolean; partial: boolean; semantic: boolean }> {
  const query = (q || "").trim();
  if (!query) return { results: [], total: 0, truncated: false, partial: false, semantic: false };
  const phrase = query.toLowerCase();
  const terms = queryTerms(query);
  const docs: Doc[] = [];
  for (const s of sessions) {
    const { prompts } = await sessionPrompts(s.dir, 500);
    for (const p of prompts) {
      const { score, matched } = scoreText(p.text.toLowerCase(), terms, phrase);
      docs.push({ sessionId: s.id, label: s.label || s.id, projectId: Number(s.projectId) || 0, text: p.text, ts: p.ts, lexScore: score, lexMatched: matched === terms.length && matched > 0, sim: 0 });
    }
  }
  if (!docs.length) return { results: [], total: 0, truncated: false, partial: false, semantic: true };
  // 쿼리 임베딩(실패 시 렉시컬로 폴백 신호 = semantic:false 로 라우트가 처리하도록 예외 throw 하지 않고 빈 sim)
  //  캐시 안 된 프롬프트를 최신순으로 예산만큼 임베딩(배치) — 첫 검색만 비용, 이후 캐시.
  const qEmb = await embedPromptsWithin(provider, query, () => docs.filter((d) => d.text && !promptEmbedCache.has(embKey(provider, d.text)))
    .sort((a, b) => (b.ts || "").localeCompare(a.ts || "")).slice(0, embedBudget).map((d) => d.text));
  if (qEmb) for (const d of docs) { const e = promptEmbedCache.get(embKey(provider, d.text)); if (e) d.sim = cosine(qEmb, e); }
  // 채널별 랭크 → RRF 융합. 후보 = 렉시컬 전부(AND) ∪ 시맨틱 상위(SIM_FLOOR 이상).
  const byLex = docs.filter((d) => d.lexMatched).sort((a, b) => b.lexScore - a.lexScore);
  const bySim = docs.filter((d) => d.sim >= SIM_FLOOR).sort((a, b) => b.sim - a.sim).slice(0, SEM_TOPN);
  const lexRank = new Map<Doc, number>(); byLex.forEach((d, i) => lexRank.set(d, i + 1));
  const simRank = new Map<Doc, number>(); bySim.forEach((d, i) => simRank.set(d, i + 1));
  const cand = new Set<Doc>([...byLex, ...bySim]);
  const scored = [...cand].map((d) => {
    const lr = lexRank.get(d), sr = simRank.get(d);
    const rrf = (lr ? 1 / (RRF_K + lr) : 0) + (sr ? 1 / (RRF_K + sr) : 0);
    return { d, rrf };
  });
  scored.sort((a, b) => b.rrf - a.rrf || b.d.sim - a.d.sim || (b.d.ts || "").localeCompare(a.d.ts || ""));
  const results = scored.slice(0, limit).map(({ d }) => ({ sessionId: d.sessionId, label: d.label, projectId: d.projectId, text: d.text, ts: d.ts }));
  return { results, total: scored.length, truncated: scored.length > limit, partial: false, semantic: !!qEmb };
}

// 개인 세션 기록 완전 삭제(#1850) — 이 uuid 의 **로컬 대화 파일**을 지운다. 중앙(purgeSessionLog)만 지우면
//  같은 대화가 박스 디스크에 그대로 남고, `--resume` 이나 통합검색이 그걸 다시 읽어 낸다(=안 지워진 것).
//  · 소유자 스코프(rootsForOwner)만 훑는다 — 남의 홈에 있는 동명 파일을 지우지 않는다(#1059 와 같은 근거).
//  · 뿌리 전부를 훑는다(공유 ~/.claude + 프로필 + 격리홈) — 한 곳만 지우면 나머지에서 되살아난다.
//  · `<enc>/<uuid>/` 하위(서브에이전트 대화록)도 함께 — 같은 대화의 다른 절반이다.
//  · 못 지운 건(권한 없는 격리 홈 등) 조용히 건너뛴다. 호출자는 지운 개수를 사람에게 사실대로 전한다.
export async function deleteTranscriptFiles(cwd: string, sessionUuid: string, owner = ""): Promise<number> {
  // uuid 형식 방어 — 이 값은 경로 조각이 된다. 라우트에서 이미 검증하지만 여기서도 막는다(삭제는 비가역).
  if (!cwd || !sessionUuid || !/^[A-Za-z0-9._-]{1,64}$/.test(sessionUuid) || sessionUuid.includes("..")) return 0;
  const enc = claudeProjectsDirName(cwd);
  let removed = 0;
  for (const { dir } of rootsForOwner(await transcriptRoots(), owner)) {
    const base = path.join(dir, enc);
    try { await fsp.rm(path.join(base, `${sessionUuid}.jsonl`)); removed++; }
    catch { /* 이 뿌리엔 없음 */ }
    // 서브에이전트 폴더 — 캡처 훅과 같은 규약(<트랜스크립트 폴더>/<sid>/subagents/*.jsonl).
    try {
      const subDir = path.join(base, sessionUuid);
      const files = (await fsp.readdir(path.join(subDir, "subagents"))).filter((f) => f.endsWith(".jsonl"));
      await fsp.rm(subDir, { recursive: true, force: true });
      removed += files.length;
    } catch { /* 서브에이전트 없음 */ }
  }
  return removed;
}
