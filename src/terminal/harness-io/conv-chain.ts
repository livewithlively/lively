// 세션 = 대화 **여럿** (#2233) — 타임라인이 세션 전체를 보려면 파일 하나로는 모자란다.
//
//  ── 무엇이 잘못됐었나 ──
//  화면의 타임라인은 「지금 붙어 있는 대화 파일」 하나만 읽었다(org_session_state.claude_session_id, last-write-wins).
//  그런데 한 박스는 살면서 대화를 여러 번 갈아탄다 — `/clear` · resume · **포크**(claude 가 「제목 (2)」 로 새 파일을
//  연다) · 맥락 압축 롤오버(compact_boundary). 갈아탈 때마다 그 전 대화의 질문이 화면에서 통째로 사라졌다.
//   실측(2026-08-27, box-jang-ebdb3a82): 그 박스 폴더에 대화 파일 5개 · 사람이 던진 질문 43개인데 타임라인엔 **1개**.
//
//  ── 무엇을 합치나(그리고 왜 폴더를 통째로 믿지 않나) ──
//  ① 기록된 사슬(org_session_conv) — 훅이 보고한 (박스, 대화) 쌍. **확정**이다. 오늘 이후의 모든 갈아탐을 덮는다.
//  ② 맥락 압축 사슬 — 파일 첫 줄 compact_boundary.logicalParentUuid 로 이어진 부모(terminal-transcript.findPrevTranscript).
//     파일 안의 증거라 확정이고, 기록이 없던 과거에도 통한다.
//  ③ 폴더의 나머지 대화 — **이 폴더를 이 박스만 쓸 때만**. 박스 세션 폴더(~/box/<나>/sessions/<box-id>)는 늘 단독이고,
//     프로젝트 폴더는 세션을 여럿 띄우면 공유된다(실측: project/1719 에 박스 11개). 공유 폴더를 통째로 합치면
//     **남의 질문이 내 타임라인에 뜬다** — 빠지는 것보다 나쁘다. 그래서 공유면 ①②만 쓴다.
//  어느 경우든 **다른 박스가 자기 것으로 갖고 있는 대화는 배제**한다(마지막 안전핀).
//
//  ── #6302 «폴더» 가 작업 폴더가 아닌 하네스 ──
//  ③ 은 «대화 폴더 = 작업 폴더의 칸» 인 하네스(claude `<cwd 인코딩>/`)에서만 뜻이 있다. codex 의 대화 폴더는 **날짜 칸**
//   (`sessions/Y/M/D`)이라 그날 그 홈의 모든 codex 대화(다른 프로젝트 · 승인 검토 · 보조 에이전트 · codex exec · 비격리 홈이면 다른
//   구성원)가 함께 있다. 종전엔 이 구분이 없었고 파일 이름에서 확장자만 떼어 대화 id 로 읽었다 — codex 이름(`rollout-<시각>-<id>`)은
//   기록된 id 와 안 맞아 ① 의 지난 대화가 빠졌고, 단독 작업 폴더면 ③ 이 그 칸의 **남의 대화를 전부** 이었다(배제 목록도 같은 꼴이라
//   못 걸렀다). 이제 이름 → 대화 id 와 «폴더가 작업 폴더의 것인가» 는 어댑터가 답한다(adapter.ts siblings).
//   ① 의 대화가 지금 폴더 밖에 있으면(codex 는 다른 날 칸) 기록된 경로(org_session_conv.transcript_path)로 찾는다 — 검증은 knownConvFiles.
//
//  ── 읽기는 왜 여기서 안 하나 ──
//  여기서는 '어떤 파일들인가'만 정한다. 파일을 어떻게 여는지(로컬 fs · 멤버 실행환경 중계)는 transcript-fs 파사드가,
//  창 정렬·파싱은 window/parse-cache 가 이미 안다 — 라우트가 그 셋을 엮는다.
import path from "node:path";
import type { HarnessSessionAdapter } from "./adapter.js";
import { reportedPathOk } from "./locate.js";
import type { DirFile, TranscriptFs } from "./transcript-fs.js";
import { readAlignedWindow } from "./window.js";
import { parseWindow } from "./parse-cache.js";
import { toThinNdjson } from "./chat-line.js";

/** io = 이 파일의 형식이 지금 대화와 다를 때(#6520 — AI 를 바꾸기 전 대화)만. */
export interface ConvFile { uuid: string; file: string; size: number; mtimeMs: number; io?: HarnessSessionAdapter }

export interface ConvChainReport {
  dropped: number;
  /** 예산·개수 상한을 적용하기 전, 파일에서 읽을 수 있었던 첫 대화. */
  oldest?: string;
  /** 기록이 있지만 본문에 담을 수 없었던 첫 대화. 중간에 빠진 대화는 여기에 들지 않는다. */
  omittedHead?: string;
}

export interface ConvChainOpts {
  /** 지금 붙어 있는 대화 파일(늘 사슬의 마지막). */
  curFile: string;
  curUuid: string;
  curSize: number;
  /** 이 폴더를 이 박스만 쓰나 — 아니면 폴더의 나머지는 안 본다(머리말 ③). 대화 폴더가 작업 폴더의 것인 하네스(siblings.perCwd)에서만 뜻이 있다. */
  exclusive: boolean;
  /** 기록된 사슬(org_session_conv)의 대화 uuid — 확정. */
  known?: string[];
  /**
   * #6302 — 기록된 사슬의 대화 파일 경로(대화 uuid → 경로). 지금 폴더에 없는 대화(codex 의 다른 날 칸)를 찾는다.
   *  **검증된 것만** 넘긴다(knownConvFiles — 그 하네스 이름 규약 · 그 주인의 뿌리 안 · 이름이 그 대화의 것).
   */
  knownFiles?: ReadonlyMap<string, string>;
  /** #6520 — 그중 **다른 AI 의 기록**인 것(knownFiles 와 같은 검사를 그 AI 의 규약으로 통과한 것만). */
  foreignFiles?: ReadonlyMap<string, { file: string; io: HarnessSessionAdapter }>;
  /** 다른 박스가 갖고 있는 대화 uuid — 무슨 일이 있어도 배제. */
  taken?: ReadonlySet<string>;
  /** 사슬 전체(**지금 대화를 포함**)가 읽을 원문 바이트 상한. 넘치면 최신 대화부터 담고 거기서 끊는다. */
  budget: number;
  /** 사슬에 담을 파일 수 상한(폭주 방지). */
  maxFiles?: number;
  /** #6308 — 기록에 등장하지만 로컬 파일이 없는 대화에 내용이 있었는지 확인한다. */
  hasArchivedLog?: (uuid: string) => Promise<boolean>;
  report?: ConvChainReport;
}

const MAX_FILES = 12;

/**
 * #6308 — 얇은 판(사슬)의 **앞이 잘렸나**. 콘솔의 «처음 시킨 것» 이 발자취의 첫 말을 믿어도 되는지가 여기에 달렸다.
 *  종전엔 응답의 from(=지금 대화 창의 시작)만 보았다. 그런데 사슬은 옛 대화를 **통째로 빼기도** 하고(다른 박스도 가진 대화 ·
 *  열람 게이트 · 예산), 옛 대화를 **앞을 잘라** 담기도 한다(대화마다 상한) — 그래도 from 은 0 이라 화면이 «처음부터 다 있다» 고 믿었다
 *  (실측 2026-12-15 #6254: 77.7MB 옛 대화가 빠지고 «처음 시킨 것» 이 옮긴 뒤 첫 말 «안녕»).
 *  판정: 예산·개수 상한으로 더 오래된 대화를 버렸으면 잘렸다. 이 박스가 기록한 가장 오래된 대화(oldest)가 있으면
 *   **그 대화를 앞까지 담았나**(whole)로 정한다 — 가운데 대화가 빠지거나 지금 대화의 창이 잘린 것은 «처음» 과 무관하다.
 *   기록한 옛 대화가 없으면 종전대로 지금 대화의 창이 잘렸나(curFrom>0)로 정한다.
 */
export function trailHeadCut(o: { oldest: string | null | undefined; whole: ReadonlySet<string>; curFrom: number; dropped?: number }): boolean {
  if ((o.dropped ?? 0) > 0) return true;
  if (o.oldest) return !o.whole.has(o.oldest);
  return o.curFrom > 0;
}

/** #6308 — «처음» 제목을 응답 헤더(X-Log-Head-Title)에 싣는 꼴: 200 **글자**(코드 포인트 — 서로게이트 쌍을 가르면 encodeURIComponent 가
 *  던져 200 이 500 이 된다 · 격리 리뷰) · URI 인코딩(헤더는 ASCII). 빈 제목·인코딩 실패는 null(싣지 않는다). */
export function headTitleHeader(title: string | null | undefined): string | null {
  const t = Array.from(String(title ?? "").trim()).slice(0, 200).join("");
  if (!t) return null;
  try { return encodeURIComponent(t); } catch { return null; }
}
const COMPACT_HOPS = 8;

/**
 * 이 대화 파일이 있는 폴더의 대화 uuid 전부(어댑터 규약을 통과한 이름만). '누가 가져갔나'를 한 번에 묻는 데 쓴다.
 *  #6302 — 이름 → 대화 id 는 어댑터가 읽는다(siblings.idOf). 형제를 모르는 하네스면 빈 배열이다.
 */
export async function convUuidsInDir(io: HarnessSessionAdapter, tfs: TranscriptFs, anyFile: string): Promise<string[]> {
  const idOf = io.siblings?.idOf;
  if (!idOf) return [];
  const entries = await tfs.listDir(path.dirname(anyFile)).catch(() => []);
  return entries.filter((e) => io.filePattern.test(e.name)).map((e) => idOf(e.name)).filter((u): u is string => !!u);
}

/**
 * #6302 — 기록된 사슬(org_session_conv)의 대화 파일 경로 중 **믿을 것만**(대화 uuid → 경로).
 *  · 그 하네스의 대화 파일 이름이고 그 주인의 뿌리 안이어야 한다 — 대화창이 훅 보고 경로에 거는 바로 그 검사(locate.reportedPathOk).
 *  · 경로가 **그 대화의 것**이어야 한다 — 이름으로 대화 id 를 읽는 하네스면 그 값이 같아야 하고, 아니면 경로에 그 id 가 들어 있어야 한다
 *    (보고를 받는 자리 /claude-uuid 가 거는 «id · 경로 짝» 과 같은 자).
 *  왜 기록된 경로를 쓰나: codex 는 대화가 **날마다 다른 칸**에 쌓여, 지난 대화가 지금 파일과 같은 폴더에 있다는 보장이 없다.
 */
export function knownConvFiles(
  io: HarnessSessionAdapter, convs: ReadonlyArray<{ conv_uuid: string; transcript_path?: string | null }>, roots: string[],
): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of convs) {
    const p = String(c.transcript_path || "");
    if (!c.conv_uuid || !p || !reportedPathOk(io, p, roots)) continue;
    const mine = io.siblings ? io.siblings.idOf(path.basename(p)) === c.conv_uuid : p.includes(c.conv_uuid);
    if (mine) out.set(c.conv_uuid, p);
  }
  return out;
}

/**
 * 이 세션이 살면서 돌린 대화 파일들 — **오래된 → 최신** 순. 첫 원소가 가장 오래된 대화, 마지막이 지금 대화다.
 * 지금 대화는 어떤 경우에도 빠지지 않는다(사슬을 못 만들어도 최소 1개).
 */
export async function resolveConvChain(
  io: HarnessSessionAdapter, tfs: TranscriptFs, opts: ConvChainOpts,
): Promise<ConvFile[]> {
  const dir = path.dirname(opts.curFile);
  const taken = opts.taken ?? new Set<string>();
  const maxFiles = opts.maxFiles ?? MAX_FILES;

  // 폴더에 무엇이 있나 — 이름은 어댑터 규약을 통과하고 **대화 id 를 읽을 수 있는** 것만(claude `<uuid>.jsonl` · codex `rollout-<시각>-<uuid>.jsonl`).
  //  #6302 — 형제를 모르는 하네스(siblings=null)면 폴더 이름으로는 아무것도 잇지 않는다(기록된 경로만 쓴다).
  //  ⚠ 크기와 mtime 은 **이 목록이 준 값**을 쓴다. 파일마다 stat 을 부르지 마라 — 중계 배포에선 물음 하나가 프로세스 하나다.
  //   종전엔 담을 것(최대 12개)을 고르기 전에 전부 재서, 대화가 215개인 폴더면 이 함수 하나가 214번을 물었다(#6820).
  const listings = new Map<string, Map<string, DirFile>>();      // 폴더 → (이름 → 파일) — 기록된 경로의 크기 · mtime 도 여기서 읽는다
  const listing = async (d: string): Promise<Map<string, DirFile>> => {
    let m = listings.get(d);
    if (!m) { m = new Map((await tfs.listDir(d).catch(() => [])).map((e) => [e.name, e] as const)); listings.set(d, m); }
    return m;
  };
  const idOf = io.siblings?.idOf ?? null;
  const nameOfUuid = new Map<string, string>();
  if (idOf) {
    for (const name of (await listing(dir)).keys()) {
      const u = io.filePattern.test(name) ? idOf(name) : null;
      if (u) nameOfUuid.set(u, name);
    }
  }

  // ── 후보 모으기 ──
  const want = new Set<string>();                       // 대화 uuid
  for (const u of opts.known ?? []) if (u && u !== opts.curUuid) want.add(u);
  //  ② 맥락 압축 사슬 — 지금 파일에서 거슬러 올라간다(파일 안의 증거라 공유 폴더에서도 안전).
  let cursor: string | null = opts.curFile;
  for (let hop = 0; hop < COMPACT_HOPS && cursor; hop++) {
    const prev: string | null = await tfs.prevTranscript(cursor).catch(() => null);
    if (!prev || prev === opts.curUuid || want.has(prev)) break;
    want.add(prev);
    const nm = nameOfUuid.get(prev);
    cursor = nm ? path.join(dir, nm) : null;
  }
  //  ③ 단독 폴더면 나머지도 이 박스의 것이다 — **대화 폴더가 작업 폴더의 것일 때만**(#6302 siblings.perCwd — codex 의 날짜 칸은 아니다).
  if (opts.exclusive && io.siblings?.perCwd) for (const u of nameOfUuid.keys()) if (u !== opts.curUuid) want.add(u);

  // ── 실물로 굳히기 ──
  const olders: ConvFile[] = [];
  for (const uuid of want) {
    if (taken.has(uuid) || uuid === opts.curUuid) continue;
    //  지금 폴더에 있으면 그 파일, 없으면 기록된 경로(#6302 — codex 의 다른 날 칸). 둘 다 없으면(지워졌거나 다른 호스트) 조용히 건너뛴다.
    const name = nameOfUuid.get(uuid);
    const foreign = name || opts.knownFiles?.has(uuid) ? undefined : opts.foreignFiles?.get(uuid);
    const file = name ? path.join(dir, name) : opts.knownFiles?.get(uuid) ?? foreign?.file;
    if (!file || file === opts.curFile) continue;
    const found = (await listing(path.dirname(file))).get(path.basename(file));
    if (!found?.size) continue;                         // 그 폴더에 없다 · 0바이트
    olders.push({ uuid, file, size: found.size, mtimeMs: found.mtimeMs, ...(foreign ? { io: foreign.io } : {}) });
  }
  olders.sort((a, b) => a.mtimeMs - b.mtimeMs);

  // ── 예산 — 최신부터 담고, 안 들어가는 순간 **거기서 끊는다**. 지금 대화는 예산과 무관하게 늘 담는다. ──
  //  ⚠ 못 담은 것을 건너뛰고 더 작은 옛 대화를 마저 담으면 사슬 **가운데가 빈다** — 화면엔 옛 질문과 최근 질문
  //   사이가 통째로 사라진 것처럼 보이고, 그건 "앞부분만 못 불러왔어요"라는 안내로 설명되지 않는다.
  //   잘림은 늘 **앞쪽 한 군데**여야 한다(파일 안에서 꼬리부터 읽는 것과 같은 규율).
  //  ⚠ 예산은 지금 대화까지 **포함한** 총량이다 — 세션 화면을 열 때마다 게이트웨이가 파싱하는 양의 천장이고,
  //   그 천장이 사슬 때문에 늘어나면 안 된다(종전엔 파일 하나에 같은 상한이 걸려 있었다).
  const cur: ConvFile = { uuid: opts.curUuid, file: opts.curFile, size: opts.curSize, mtimeMs: Number.MAX_SAFE_INTEGER };
  const picked: ConvFile[] = [];
  let spent = Math.min(opts.curSize, opts.budget);
  for (let i = olders.length - 1; i >= 0; i--) {
    if (picked.length + 1 >= maxFiles) break;
    const f = olders[i];
    if (spent + f.size > opts.budget) break;
    spent += f.size;
    picked.push(f);
  }
  if (opts.report) {   // #6308 — 못 담은 것은 늘 앞쪽(위 규율)이다
    opts.report.dropped = olders.length - picked.length;
    opts.report.oldest = olders.length ? olders[0].uuid : opts.curUuid;
    opts.report.omittedHead = undefined;
    const readable = new Set(olders.map((f) => f.uuid));
    // known 은 오래된 순이다. 읽을 수 있는 첫 기록을 찾으면 이후 누락은 앞부분에 영향을 주지 않는다.
    for (const uuid of opts.known ?? []) {
      if (!uuid || uuid === opts.curUuid) continue;
      if (readable.has(uuid)) break;
      const name = nameOfUuid.get(uuid);
      const takenOnDisk = !!name && taken.has(uuid) && !!(await listing(dir)).get(name)?.size;
      if (takenOnDisk || await opts.hasArchivedLog?.(uuid).catch(() => false)) {
        opts.report.omittedHead = uuid;
        break;
      }
    }
  }
  picked.sort((a, b) => a.mtimeMs - b.mtimeMs);
  return [...picked, cur];
}

// ── 사슬 읽기 ────────────────────────────────────────────────────────────────
//  지난 대화 파일은 **더 자라지 않는다**(끝난 대화다). 그래서 (경로+크기)가 같으면 얇은 판도 같다 —
//  세션 화면을 열 때마다 수십 MB 를 다시 파싱하지 않도록 그 결과만 들고 있는다. 지금 대화는 계속 자라
//  거의 늘 빗나가므로 캐시가 있으나 마나지만, 옛 파일에서 값을 다 뽑는다(사슬의 덩치는 거기 있다).
//  ⚠ 열쇠에 **상한(cap)까지** 넣는다 — 얇은 판의 내용은 (파일, 크기) 만으로 정해지지 않는다. 상한이 작으면
//   꼬리부터만 읽으므로 같은 파일이라도 답이 다르고, '앞이 잘렸다(from)'도 함께 달라진다. 상한을 뺀 열쇠로
//   캐시하면 잘린 판을 안 잘린 것처럼 돌려주게 된다(실측: 테스트 [16]이 from=0 으로 잡아냈다).
interface ThinPart { text: string; from: number }
const thinCache = new Map<string, ThinPart>();
let thinCacheBytes = 0;
const THIN_CACHE_MAX = 32 * 1024 * 1024;

function thinCached(key: string): ThinPart | undefined {
  const hit = thinCache.get(key);
  if (hit === undefined) return undefined;
  thinCache.delete(key); thinCache.set(key, hit);          // LRU — 방금 쓴 것을 맨 뒤로
  return hit;
}
function thinRemember(key: string, part: ThinPart): void {
  if (part.text.length > THIN_CACHE_MAX) return;
  thinCache.set(key, part); thinCacheBytes += part.text.length;
  while (thinCacheBytes > THIN_CACHE_MAX) {
    const oldest = thinCache.keys().next().value;
    if (oldest === undefined) break;
    thinCacheBytes -= (thinCache.get(oldest)?.text ?? "").length;
    thinCache.delete(oldest);
  }
}

/**
 * 사슬을 통째로 **얇은 판**(#1819 fmt=thin) 으로. 오래된 대화가 앞에, 지금 대화가 뒤에 온다.
 * 돌려주는 `from` 은 **가장 오래된 파일에서 잘라 낸 앞머리 바이트** — 0 이 아니면 화면이 "앞이 잘렸다"를 알린다.
 */
export async function readThinChain(
  io: HarnessSessionAdapter, tfs: TranscriptFs, chain: ConvFile[], perFileCap: number, source: string,
): Promise<{ ndjson: string; from: number; headReadFailed: boolean }> {
  const parts: string[] = [];
  let from = 0;
  let headReadFailed = false;
  for (let i = 0; i < chain.length; i++) {
    const f = chain[i];
    const key = `${f.file}|${f.size}|${perFileCap}`;
    const done = i < chain.length - 1;                                // 지금 대화는 계속 자라므로 캐시하지 않는다
    let part = done ? thinCached(key) : undefined;
    if (!part) {
      const start = Math.max(0, f.size - perFileCap);
      let text = "";
      let readFailed = false;
      if (f.size > start) {
        const win = await tfs.read(f.file, f.size, (r) => readAlignedWindow(r, f.size, start, f.size, false)).catch(() => null);
        if (win && win.data.length) {
          const lines = parseWindow((f.io ?? io).parse!, `${source}|${f.file}`, win.from, win.to, win.data.toString("utf8"));
          text = toThinNdjson(lines);
        } else {
          readFailed = !win || start === 0;
        }
      }
      part = { text, from: start };
      if (i === 0) headReadFailed = readFailed;
      if (done && !readFailed) thinRemember(key, part);
    }
    if (i === 0) from = part.from;
    if (part.text) parts.push(part.text);
  }
  return { ndjson: parts.join(""), from, headReadFailed };
}
