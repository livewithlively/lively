// 프로젝트 상세 페이지 백엔드 — 공유 폴더(파일 API) + 터미널 세션 + 작업 타임라인.
//  터미널 인프라 재사용: 폴더는 project-fs(projectAbsPath), 세션은 terminal-sessions(listSessions/createSession),
//  타임라인은 v6/project-activity-store(listProjectActivities). terminal-files.ts 와 동형(경로 realpath 봉쇄, .. 탈출 차단).
//  ★ 파일 op 는 project-storage 를 지난다(#4064) — 저장소가 분리된 배포(매니지드)에선 세션이 일하는 멤버 저장소를
//   멤버 경계로 만진다. 게이트웨이 로컬을 직접 읽으면 곁칸 [자료]가 세션이 만든 파일을 못 본다.
//  게이트: 인증된 멤버(auth) — 단일 조직 신뢰모델(터미널 browse/세션과 동일 수준). express.json 이후 마운트(업로드 raw 보존).
//  prefix+deps 로 일반화 — org(/api/ui/projects, org_project) + v6(/api/ui/v6/projects, project) 양쪽 등록.
import express from "express";
import path from "node:path";
import type { Writable } from "node:stream";
import { sessionOrBearer } from "../auth/http-auth.js";
import type { BearerVerifier } from "../auth/bearer.js";
import type { LivelyUser } from "../context.js";
import { wrap, HttpError } from "../http/rest-util.js";
import { assertNotAppFolderMount } from "../terminal/app-folder-guard.js";   // #4684 — `.lively/apps` 는 세션 앱 폴더 자리
import { projectAbsPath } from "./project-fs.js";
import { projectStorage, type ProjectStorage } from "./project-storage.js";
import { canSeeProjectRow, effectiveViewer } from "../v6/visibility.js";
import { viewerOf } from "../capabilities/principal.js";
import { listSessions, listRestorableSessions, validateInvites, type CreateInput } from "../terminal/terminal-sessions.js";
import { SESSION_STARTING_GRACE_MS } from "../terminal/sessions.js";   // #4065 — AI 세션 탭과 같은 창(배럴 비노출 — 모듈에서 직접)
import { dropTrashedRows, mergeSessionViews } from "../sessions/session-merge.js"; // #1716 — 출처가 겹쳐도 세션 카드는 1장
import { trashMapFor } from "../sessions/session-trash.js";
import { projectSessionBelongs } from "./project-session-scope.js";   // #4135 — 프로젝트 세션 판정 한 자리(projectId 우선)   // #3778 — 휴지통에 있는 세션은 이 목록에 서지 않는다
import { ensureAgentsMd, forgetAgentsMd, readProjectAgentsMd } from "../v6/agents-md.js";
import { provisionProjectRepos } from "./project-provision.js";
import { startProjectProvision, projectProvisionStatus } from "./project-provision-jobs.js";
import { provisionProjectOnNode, provisionStatusOnNode, nodeProjectSessions } from "../node/provision-remote.js";
import { launchReply, launchSession, sessionInputFromBody } from "../terminal/session-launch.js";   // #3626 — 세션 생성 관문(홈·프로젝트 공용)
import { isSelfNode, gatewayDefersHere } from "../node/registry.js";
import { relayNodeId } from "../node/self-node.js";   // #2592 — 셀프 노드 좌표는 릴레이 지시가 아니다(중앙 경로로 접는다)
import { decorateNodeRows } from "../terminal/node-session-state.js";   // #1791 — 노드 세션 desired-state(정본 = DB)
import { uploadError, nfcPath } from "../terminal/upload-file.js";
import {
  supersedeLocalPath, countActiveLocalUnder, stampTrashedLocalPath, newFileTrashStamp, heldPathOf,
  getTrashedFile, reviveTrashedFile, fileTrashBatchRemaining, fileTrashBatchCleanup, FILE_TRASH_DIR,
} from "../ingest/local-file.js";
import { deleteSource, canSeeSource } from "../v6/source-store.js";
import { purgeDeleted } from "../v6/trash-store.js";
import { auditOrgContent } from "../v6/content-audit.js";
import { finishUpload } from "../ingest/upload-finish.js";
import { settleFileMove } from "../files/file-move.js";   // #4688 — 이름 바꾸기·옮기기 뒤 자료 좌표 + «옛 경로 → 새 경로»
import { SHARED_MOVE_SCOPE, findFileMove } from "../v6/file-move-store.js";
import { followMovedPath, normalizeMovePath } from "../files/file-move-core.js";   // #4822 — 읽기 라우트가 옛 경로를 따라간다
import { logger } from "../log.js";
import { previewContentType, rangeResponse } from "../files/byte-range.js";   // #5480 — 미리보기 상한 대신 구간 응답
import { writeZipStream, zipEntryName, ZipAbortedError, type ZipStreamEntry } from "../files/zip-stream.js";   // #6005 폴더 내려받기
import { projectFoldersUnder, isFolderOrAncestorOf } from "../v6/shared-folder-store.js";
import { perTenantState } from "../org/tenant-context.js";
import { uploadEntryOf } from "../ingest/upload-entry.js";   // #4233: 들어온 길(up-sync 훅은 세션 헤더를 싣는다 → AI 가 만든 파일)   // #3787 D: 업로드 마무리는 브라우즈 라우트와 한 함수
import { bindSessionTask, sessionTaskList, setSessionTaskOrder, taskForProjectSession, taskKickoffPrompt, tasksKickoffPrompt } from "../v6/session-task.js";   // #4084 — 태스크에서 연 세션 · #4135 허브 「태스크에 붙이기」

const MAX_UPLOAD = 1024 * 1024 * 1024; // 1GB (#1870 — terminal-files 와 동일해야 한다. receiveUpload 스트리밍이라 RAM 무관)
// 폴더 내려받기(#6005) 상한 — 파일 수만 건다. 걷기 한 번이 멤버 저장소 중계 한 번이고 중앙 목록을 끝까지 쥐어야 해서다.
//  바이트는 걸지 않는다(흘려 쓰기 · ZIP64 — 파일을 하나씩 따로 받는 것과 게이트웨이 부담이 같다).
export const ZIP_MAX_FILES = 10_000;
/** 한 번에 고를 수 있는 항목 수(주소 길이 — 곁칸 «여럿 고르기» 한 번이 이보다 많을 일은 드물다). */
export const ZIP_MAX_PICKS = 200;

/** 한 사람이 동시에 받는 zip 수(리뷰 N2) — 같은 요청을 여럿 열어 게이트웨이의 압축 · 읽기를 묶어 두지 못하게. 화면은 한 번에 하나만 보낸다. */
export const ZIP_MAX_PER_USER = 2;
const zips = perTenantState(() => new Map<string, number>());   // 구성원 id 는 워크스페이스마다 겹친다
/** 자리를 잡으면 놓는 함수를, 이미 가득이면 null(순수에 가까운 계수기 — 시험이 직접 부른다). */
export function takeZipSlot(who: string, max = ZIP_MAX_PER_USER): (() => void) | null {
  const zipRunning = zips(), n = zipRunning.get(who) ?? 0;
  if (n >= max) return null;
  zipRunning.set(who, n + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const m = (zipRunning.get(who) ?? 1) - 1;
    if (m > 0) zipRunning.set(who, m); else zipRunning.delete(who);
  };
}

/** 고른 경로들(?path= 되풀이 · 순수) — 없으면 `[""]`(전체). qs 는 같은 키가 20개를 넘으면 배열 대신 {0:…} 객체로 줄 수 있어 그것도 받는다. */
export function zipPicks(raw: unknown): string[] {
  const list = raw === undefined ? [""] : Array.isArray(raw) ? raw : raw !== null && typeof raw === "object" ? Object.values(raw as object) : [raw];
  return list.map((v) => (typeof v === "string" ? v : String(v ?? "")));
}

/** 내려받을 zip 이름(순수) — 경로 문자 · 제어 문자를 지우고 120자로. 비면 «자료». `.zip` 을 붙인다. */
export function zipDownloadName(raw: unknown): string {
  // eslint-disable-next-line no-control-regex
  const s = String(raw ?? "").normalize("NFC").replace(/[\/\\:*?"<>|\u0000-\u001f\u007f]/g, "_").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 120);
  const name = s || "자료";
  return name.toLowerCase().endsWith(".zip") ? name : name + ".zip";
}
// 미리보기에 크기 상한이 없다(#5480) — 종전 25MB 413 은 스트리밍 응답이라 메모리를 지키지도 않으면서 큰 영상·문서를 «못 읽었어요» 로
//  만들었다. 큰 파일은 HTTP Range(files/byte-range)로 필요한 구간만 나간다.
const userOf = (req: express.Request): LivelyUser => (req.auth?.extra ?? {}) as unknown as LivelyUser;
// 신원 id — 터미널/세션로그 라우트와 동일 헬퍼(userId 우선, email 폴백). 노드 세션 소유/가시성 판정이 그 라우트들과
//  같은 값을 써야 노드에서 연 프로젝트 세션이 어느 표면에서든 일관되게 보인다(#905 C4).
const idOf = (u: LivelyUser): string => u.userId || u.email || "";

// 확장자→Content-Type. **PDF/이미지 인라인 미리보기의 핵심** — 이 헤더가 없으면 브라우저가 blob 을 text 로
//  취급해 iframe 에 PDF 원시바이트(%PDF-1.3…)가 그대로 노출된다. 미지정 확장자는 octet-stream(다운로드 유도).
//  표는 files/byte-range 한 자리(브라우즈 라우트와 같은 값 — 영상·소리를 주소로 바로 틀 때도 이 값이 쓰인다).
const contentTypeFor = previewContentType;

// 프로젝트 소스 의존성 — org / v6 가 같은 라우트 로직을 공유하되 데이터 접근만 갈아끼운다.
interface ProjectDeps {
  prefix: string;
  getProject: (id: number) => Promise<{ id: number; name: string; folder: string | null } | undefined | null>;
  isProjectMember: (id: number, memberId: string) => Promise<boolean>;
  listProjectActivities: (id: number, authorPerson?: string, limit?: number, offset?: number) => Promise<unknown[]>;
  // folder 가 비었을 때 물리 폴더를 생성하고 DB 에 반영 후 상대경로 반환(v6 보강용). 없으면 폴더 없음 400.
  ensureFolder?: (project: { id: number; name: string }) => Promise<string>;
}

/**
 * 디렉터리를 못 읽었을 때 무엇으로 답할 것인가(순수 판정).
 *
 * 프로젝트의 물리 폴더는 **첫 세션·첫 업로드가 만들기 전까지 없다** — DB(project.folder)엔 경로가 배정돼
 *  있는데 디스크엔 없는 창이 정상 경로에 존재한다(실측 2026-08-25 매니지드: 대화로 만든 프로젝트를 열자
 *  자료 화면이 404 로 깨졌다). 그 상태의 사실은 "**빈 폴더**"이지 "없는 프로젝트"가 아니다.
 * ⚠ 루트일 때만 빈 목록이다 — 없는 **하위 경로**까지 빈 목록으로 덮으면 오타·죽은 링크가 조용히
 *  "빈 폴더"로 보인다(그건 404 보다 더 나쁜 거짓말이다).
 * @returns 루트면 빈 목록 응답, 하위 경로면 null(= 호출자가 404)
 */
export function missingDirResponse(base: string, abs: string): { path: string; parent: null; items: never[] } | null {
  return path.relative(base, abs) === "" ? { path: "", parent: null, items: [] } : null;
}

/**
 * 파일 응답의 캐시 머리(#3870) — 판이 실린 미리보기만 브라우저가 보관해도 된다.
 *  ver = 요청 주소의 `v`(web/v2/file-preview.ts pvVersion 이 `<내림한 mtime>.<size>` 로 만든다).
 *  · 판이 **지금 파일과 같을 때만** 오래 보관(private · immutable) — 판이 바뀌면 부르는 쪽 주소가 바뀌므로 옛 바이트가 남을 길이 없다.
 *  · Vary — 같은 브라우저라도 다른 사람(다른 토큰·쿠키)에게는 보관본을 주지 않는다.
 *  · 내려받기(download=1)·판 없음·판 다름(바뀐 뒤 옛 주소) → 종전 그대로 no-store.
 *  실측(2026-09-30 매니지드): 파일 하나에 0.34~0.55초가 고정으로 들어(멤버 저장소 왕복), 칸을 열 때마다 전부 다시 받던 것이
 *   «미리보기가 느리다»의 대부분이었다.
 */
export function fileCacheHeaders(ver: unknown, st: { mtime: number; size: number }, download: boolean): Record<string, string> {
  const v = typeof ver === "string" ? ver : "";
  if (!download && v && v === `${Math.floor(st.mtime)}.${st.size}`) {
    return { "Cache-Control": "private, max-age=2592000, immutable", Vary: "Authorization, Cookie" };
  }
  return { "Cache-Control": "no-store" };
}

// base 기준 안전 경로 해소(.. 탈출 차단). requireFile=true 면 루트 자신 거부(파일 경로 필요).
/**
 * 글자 판정 + **심링크 봉쇄**(#3668 T1) — 쓰기(업로드·폴더 생성)가 지나는 문.
 *  글자만 보는 resolveIn 은 `base/링크/…` 를 통과시킨다: 프로젝트 폴더 안에 `/etc` 를 가리키는 링크가 있으면
 *  그 아래로 파일을 **써 넣을 수 있다**. 브라우즈 라우트는 이 관문이 있었고(terminal-files.ts assertJailed)
 *  프로젝트 라우트에만 없었다 — 설계된 차이가 아니라 한쪽에만 있던 것이다.
 *  거부 문구·코드는 글자 판정과 같다(어느 관문에 걸렸는지는 알려 줄 값이 아니다).
 */
async function resolveInProject(store: ProjectStorage, rel: unknown, requireFile: boolean): Promise<string> {
  const abs = resolveIn(store.base, rel, requireFile);
  //  해소는 op 가 도는 자리에서 한다(project-storage.confined) — 게이트웨이 로컬이면 fs realpath, 멤버 저장소면 멤버 경계.
  if (!(await store.confined(abs))) throw new HttpError(400, "허용 경로를 벗어났습니다");
  return abs;
}

/**
 * 읽기·이름 바꾸기·옮기기·삭제의 심링크 봉쇄 — **멤버 저장소일 때만**.
 *  그 저장소는 세션이 마음대로 쓰는 자리이고 브라우즈 라우트가 같은 자리를 이미 봉쇄한다(terminal-files assertJailed).
 *  게이트웨이 로컬 갈래는 종전 그대로 둔다(글자 판정만) — 이 변경의 범위 밖이다.
 */
async function jailIfMember(store: ProjectStorage, abs: string): Promise<void> {
  if (store.osUser && !(await store.confined(abs))) throw new HttpError(400, "허용 경로를 벗어났습니다");
}

function resolveIn(base: string, rel: unknown, requireFile: boolean): string {
  const r = String(rel ?? "").replace(/^[/\\]+/, "");
  const abs = path.resolve(base, r);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new HttpError(400, "허용 경로를 벗어났습니다");
  if (requireFile && (r === "" || abs === base)) throw new HttpError(400, "파일 경로가 필요합니다");
  return abs;
}

/**
 * 폴더 내려받기 계획(#6005) — 고른 상대경로들(`""` = 프로젝트 폴더 전체) → zip 항목. 봉쇄 · 없는 경로 · 상한 판정이 **여기서 다 끝난다**
 *  (보내기 시작한 뒤에는 상태 코드를 바꿀 수 없다). 항목의 내용은 아직 읽지 않는다(pipeTo 는 쓸 때 연다).
 *  · 고른 것마다 맨 위 이름 하나(폴더면 그 아래로 `이름/상대경로`) — 같은 이름은 zipEntryName 이 « (2)» 로 가른다.
 *  · 폴더 안은 매니페스트 걷기(manifest(…, under)) 그대로 — 파일만 · 숨김 · git 레포 · 링크는 안 든다. 빈 폴더는 폴더 항목 하나.
 *  · defaultName — 하나면 그 이름, 여럿이면 그것들이 든 폴더 이름(맨 위면 프로젝트 이름). 화면이 name 으로 덮을 수 있다.
 */
export async function planProjectZip(store: ProjectStorage, rels: readonly string[], projectName: string, maxFiles = ZIP_MAX_FILES)
  : Promise<{ entries: ZipStreamEntry[]; files: number; bytes: number; defaultName: string }> {
  if (!rels.length || rels.length > ZIP_MAX_PICKS) throw new HttpError(400, `한 번에 ${ZIP_MAX_PICKS}개까지 선택할 수 있습니다.`);
  const tooMany = (): HttpError => new HttpError(413, `파일이 ${maxFiles.toLocaleString("ko-KR")}개를 넘어 한 번에 내려받을 수 없습니다. 폴더를 나눠 받아 주세요.`);
  const entries: ZipStreamEntry[] = [];
  const used = new Set<string>();
  const tops: string[] = [];
  let files = 0, bytes = 0;
  let firstAbs = "";
  //  로컬 저장소는 읽기 직전에 봉쇄를 다시 잰다(리뷰 N4) — 걷은 뒤 보내기까지(큰 zip 이면 몇 분) 사이에 파일이 링크로 바뀌면
  //   게이트웨이 권한으로 폴더 밖을 읽게 된다. 실패하면 그 항목은 첫 바이트 전 실패라 빠지고 «빠진 파일» 목록에 남는다.
  //   멤버 저장소는 그 구성원 uid 로 읽어 OS 가 막는다(파일마다 중계를 한 번 더 타지 않는다).
  const readJailed = (fabs: string) => async (d: Writable): Promise<void> => {
    if (!store.osUser && !(await store.confined(fabs))) throw new Error("폴더 밖을 가리키는 링크로 바뀌었습니다");
    return store.readTo(fabs, d);
  };
  for (const rel of rels) {
    //  자료 칸이 보여 주지 않는 것은 시작점으로도 받지 않는다(리뷰 N3) — 숨김(.lively · .git …)과 코드 레포(provision 워크트리).
    //   폴더 안을 걷는 규칙(매니페스트)과 같은 말을 시작점에도 한다.
    if (String(rel).split(/[\\/]/).some((seg) => seg.startsWith("."))) throw new HttpError(400, `숨김 경로는 zip 으로 받을 수 없어요: ${rel}`);
    const abs = await resolveInProject(store, rel, false);
    if (!firstAbs) firstAbs = abs;
    const st = await store.stat(abs);
    if (!st || (!st.file && !st.dir)) throw new HttpError(404, `없는 경로예요: ${rel || "(자료)"}`);
    if (st.dir && abs !== store.base && (await store.stat(path.join(abs, ".git")))) {
      throw new HttpError(400, `코드 저장소 폴더는 zip 으로 받지 않아요(git 으로 받아 주세요): ${rel}`);
    }
    const top = abs === store.base ? (projectName || "자료") : path.basename(abs);
    tops.push(top);
    if (st.file) {
      if (++files > maxFiles) throw tooMany();
      bytes += st.size;
      entries.push({ name: zipEntryName(top, used), mtime: st.mtime, size: st.size, pipeTo: readJailed(abs) });
      continue;
    }
    const m = await store.manifest(maxFiles - files + 1, abs);
    if (m.truncated || files + m.files.length > maxFiles) throw tooMany();
    if (!m.files.length) { entries.push({ name: zipEntryName(top + "/", used), mtime: st.mtime, dir: true }); continue; }
    for (const f of m.files) {
      files++;
      bytes += f.size;
      const fabs = path.join(abs, f.path);
      entries.push({ name: zipEntryName(top + "/" + f.path, used), mtime: f.mtime, size: f.size, pipeTo: readJailed(fabs) });
    }
  }
  const parent = path.dirname(firstAbs);
  const defaultName = rels.length === 1 ? tops[0] : parent === store.base || !parent.startsWith(store.base) ? (projectName || "자료") : path.basename(parent);
  return { entries, files, bytes, defaultName };
}

// 목록·검색·매니페스트(재귀 walk, provision 레포/워크트리 제외 + truncated 신호)는 ./project-storage.js 가 저장소별로
//  같은 사양을 낸다(#4064 — 로컬은 종전 project-manifest.manifestFiles·searchFiles 그대로, 멤버 저장소는 같은 사양의 한 줄).

// AGENTS.md 생성기·규칙 로더는 ./v6/agents-md.js 로 분리(캐퍼빌리티 계층도 생성 직후 호출). 여기선 import 만.
//  '내 컴퓨터에서 작업'은 웹 모달이 `node ~/.lively/work.mjs <id> …` 한 줄을 직접 렌더한다(web/projects.ts) —
//  work.mjs 가 공유폴더 pull(자체 HTTP API: 매니페스트 + /file, 단방향·dotfile 제외)·레포·.lively 마커·실행까지 자동.
//  (구 단계별 가이드 빌더 buildLocalWorkGuide + /local-work/guide 라우트는 그 한 줄 방식으로 대체되어 제거 — mutagen 은 미사용 placeholder 였음.)

// 한 소스(org 또는 v6)에 대해 파일/세션/타임라인 라우트를 prefix 아래 등록한다.
function mountProjectRoutes(app: express.Express, auth: express.RequestHandler, deps: ProjectDeps): void {
  const { prefix } = deps;
  const isV6 = prefix.includes("/v6/");  // AGENTS.md 생성·규칙 엔드포인트는 v6 전용(getProject 가 v6).
  //  #6793 — 이 프로젝트의 파일·규칙을 바꾸는 요청이면 «AGENTS.md 를 맞춰 둔 자리» 기억을 지운다(agents-md.ts ensureAgentsMd).
  //   매니페스트가 바뀐 것 없는 호출에서 저장소를 건드리지 않게 된 대신, 게이트웨이로 들어온 변경 뒤에는 바로 다음 호출이 끝까지 간다.
  //   들어올 때와 **끝났을 때** 두 번 지운다 — 올리기는 본문을 받는 동안 길게 열려 있고, 그사이 다른 요청이 옛 파일을 보고
  //   «맞춰 뒀다» 고 적을 수 있다. 읽기(GET·HEAD)는 건드리지 않는다. 막는 것이 없다 — 판정·권한은 아래 각 라우트가 종전대로 한다.
  if (isV6) {
    app.use(`${prefix}/:id`, (req, res, next) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        const id = Number(req.params.id);
        forgetAgentsMd(id);
        res.once("close", () => forgetAgentsMd(id));   // 다 보냈을 때도, 도중에 끊겼을 때도 온다
      }
      next();
    });
  }

  // 프로젝트 + 폴더 절대경로(검증됨). v6 는 folder 비면 ensureFolder 로 생성.
  //  #452: 프로젝트 리소스(파일·세션·규칙·provision·타임라인)는 어사이니/멤버십 무관 **로그인 전원** 접근.
  //  #1291: 그 전원 개방은 '공개된 리스트'에 한한다. 공개범위가 걸린 리스트의 프로젝트라면 그 대상만 — 그리고
  //   여기 한 곳이 파일 목록·다운로드·업로드·rename·삭제·매니페스트·rules·세션 생성·provision·타임라인을 전부 덮는다.
  //   메타(project_get_v6)만 막고 파일·세션을 열어두면 세션에 들어가 폴더를 그대로 읽을 수 있어 잠금이 무의미해진다.
  //   거부는 404 — 존재를 숨긴다.
  const projBase = async (id: number, req?: express.Request): Promise<{ project: { id: number; name: string; folder: string }; base: string }> => {
    const project = await deps.getProject(id);
    if (!project) throw new HttpError(404, "프로젝트를 찾을 수 없습니다");
    if (req) {
      // ⚠ v2: **admin 도 우회하지 않는다.** 이 라우트는 capability 어댑터를 안 지나 자체 판정하므로,
      //  어댑터의 viewerOf 와 같은 규칙을 여기서도 지켜야 한다(v1 의 admin→null 정규화가 여기 남아
      //  잠긴 프로젝트의 **파일 목록이 admin 에게 그대로 열려 있었다** — e2e 가 잡았다).
      //  우회는 긴급 열람으로만 — effectiveViewer 가 그걸 반영한다.
      //  ⚠ 신원 규칙도 어댑터 것을 그대로 쓴다 — `u?.userId ?? null` 은 빈 문자열을 살려 보내 viewerOf 와 갈린다.
      const viewer = await effectiveViewer(viewerOf(userOf(req)));
      if (viewer !== null && !(await canSeeProjectRow(id, viewer))) throw new HttpError(404, "프로젝트를 찾을 수 없습니다");
    }
    let folder = project.folder;
    // ⚠ 읽기전용(#1007) 예외: folder 미설정이면 여기서 project.folder 를 지연 persist 한다(capabilities 게이트 밖의 유일한
    //  project 테이블 쓰기). 이건 **결정적 폴더 경로 배정**이라 기밀 콘텐츠가 아니고, 이 파일 브라우징 라우트는 웹 UI 표면이라
    //  x-lively-mode 헤더가 실리는 AI MCP 세션에선 사실상 안 탄다 → 게이트하지 않는다(막으면 폴더 없는 프로젝트 브라우징이 깨짐).
    if (!folder && deps.ensureFolder) folder = await deps.ensureFolder({ id: project.id, name: project.name });
    if (!folder) throw new HttpError(400, "프로젝트 폴더가 없습니다");
    return { project: { id: project.id, name: project.name, folder }, base: projectAbsPath(folder) };
  };

  // 파일 op 가 쓰는 입구 — 게이트는 projBase 그대로, 자리·실행 주체는 요청자 권한으로 연 저장소(#4064).
  //  base 는 그 저장소의 프로젝트 폴더다(매니지드면 세션 cwd 와 같은 멤버 저장소 경로). 세션·provision 라우트는
  //  파일을 안 만지므로 projBase 를 그대로 쓴다.
  const projStore = async (id: number, req: express.Request): Promise<{ project: { id: number; name: string; folder: string }; store: ProjectStorage; base: string }> => {
    const { project } = await projBase(id, req);
    const store = await projectStorage(project.folder, { user: userOf(req) }, { id: project.id, name: project.name });
    return { project, store, base: store.base };
  };

  // 다른 프로젝트의 폴더 자리(#4688) — DB 에 이 프로젝트 폴더 안쪽으로 적힌 프로젝트 폴더(또는 그것을 담은 폴더)는 이름을 바꾸거나
  //  옮기지 않는다. 그 프로젝트의 폴더 · 자료 좌표 · 공개범위 판정이 그 경로를 기준으로 한다(홈 탐색기와 같은 판정 — shared-folder-store).
  //  안쪽 프로젝트 폴더 목록(nested)은 요청마다 한 번 읽는다(projectFoldersUnder) — 묶음 옮기기에서 항목마다 묻지 않게.
  const assertNotProjectFolder = (project: { folder: string }, nested: readonly string[], ...rels: string[]): void => {
    for (const rel of rels) {
      if (isFolderOrAncestorOf(path.join(project.folder, rel), nested)) throw new HttpError(400, "프로젝트 폴더이거나 프로젝트 폴더가 들어 있는 폴더라 이름을 바꾸거나 옮길 수 없습니다.");
    }
  };

  // 이름 바꾸기·옮기기 뒷일(#4688) — 파일을 옮긴 **뒤에** 그 자리에서: 자료 좌표(`project:<id>/…`)를 같은 행 그대로 옮기고,
  //  링크 좌표(공유 루트의 `<folder>/…` — localFileUrl 과 같은 꼴)로 «옛 경로 → 새 경로» 를 남긴다. 실패는 남기고 삼킨다(files/file-move).
  //  isDir = 옮긴 것이 폴더인가(옮기기 전에 잰 값) — 파일이면 자료를 좌표 하나로 바로 찾는다(폴더만 하위 전부를 훑는다).
  const settleProjectMove = (project: { id: number; name: string; folder: string }, base: string, fromAbs: string, toAbs: string, isDir: boolean, req: express.Request): Promise<void> => {
    const fromRel = path.relative(base, fromAbs);
    const toRel = path.relative(base, toAbs);
    return settleFileMove({
      scope: SHARED_MOVE_SCOPE,
      fromPath: path.join(project.folder, fromRel),
      toPath: path.join(project.folder, toRel),
      local: { root: { kind: "project", id: project.id }, fromRel, toRel, folder: project.folder, channelFallback: project.name, isDir },
      by: viewerOf(userOf(req)),
    });
  };

  // 옛 경로 → 이 프로젝트 안의 지금 자리(#4822) — 읽기 라우트(미리보기 · 내려받기 · HEAD)가 파일을 못 찾으면 «옛 경로 → 새 경로» 기록을
  //  따라간다. 본문에 박힌 그림 주소(`…/file?path=<옛 경로>`)가 웹에서 이름을 바꾸거나 옮긴 뒤에도 그대로 보이게 하는 것이 목적이다.
  //  규칙은 옛 링크 풀기(terminal-files browse/moved)와 같고, 판정은 이 프로젝트의 projStore 그대로다 — 그래서 **같은 프로젝트 안에서만**
  //  닿는다(다른 프로젝트 · 공유 폴더로 옮겨졌으면 없는 것과 같다). 기록은 공유 루트 기준 경로라 `<프로젝트 폴더>/<상대경로>` 로 묻는다.
  //  쓰기 라우트(올리기 · 지우기 · 이름 바꾸기)는 부르지 않는다 — 옛 자리에 새로 쓰는 것이 그 경로의 뜻이다.
  //  ⚠ «닿은 자리 재판정» 은 여기선 «같은 프로젝트 안인가» 하나다 — 프로젝트 폴더 안에는 경로마다 다른 공개범위가 없고(이 라우트의 직접 읽기도
  //   같은 판정이다), 탐색기만 그 안에 담긴 다른 프로젝트 폴더를 따로 가린다. 그 안쪽 이름은 이 라우트의 직접 읽기로도 이미 열리는 자리다.
  const movedInProject = async (project: { folder: string }, store: ProjectStorage, base: string, abs: string)
    : Promise<{ abs: string; rel: string; st: NonNullable<Awaited<ReturnType<ProjectStorage["stat"]>>> } | null> => {
    const root = normalizeMovePath(project.folder);
    if (!root) return null;
    const inProject = (p: string): string | null => (p.startsWith(root + "/") ? p.slice(root.length + 1) : null);
    //  이 프로젝트 안의 그 자리 — 글자 판정 · 멤버 봉쇄를 지난 절대경로와 stat. 밖이거나 봉쇄에 걸리면 null. 자리마다 한 번만 본다
    //   (마지막 자리를 따라가기 안에서 보고 답할 때 또 보지 않게 — 멤버 저장소면 한 번이 중계 두 번이다).
    const seen = new Map<string, Promise<{ abs: string; st: Awaited<ReturnType<ProjectStorage["stat"]>> } | null>>();
    const at = (rel: string) => {
      let v = seen.get(rel);
      if (!v) {
        v = (async () => {
          let a: string;
          try { a = resolveIn(base, rel, true); await jailIfMember(store, a); } catch { return null; }
          return { abs: a, st: await store.stat(a).catch(() => null) };
        })();
        seen.set(rel, v);
      }
      return v;
    };
    const hit = await followMovedPath(path.join(project.folder, path.relative(base, abs)), {
      lookup: (p, since) => findFileMove(SHARED_MOVE_SCOPE, p, since),
      //  이 프로젝트 밖은 «여기엔 없다» — 이 라우트가 열 자리가 아니다(따라가기는 그 너머의 기록을 더 볼 수 있다).
      exists: async (p) => { const rel = inProject(p); return rel !== null && !!(await at(rel))?.st; },
      visible: (p) => inProject(p) !== null,
    });
    const rel = hit ? inProject(hit.path) : null;
    const got = rel !== null ? await at(rel) : null;
    return rel !== null && got?.st ? { abs: got.abs, rel, st: got.st } : null;
  };

  // ── ① 공유 폴더 — 목록 / 검색(q) ──
  app.get(`${prefix}/:id/files`, auth, wrap(async (req, res) => {
    const { store, base } = await projStore(Number(req.params.id), req);
    res.setHeader("Cache-Control", "no-store");
    const q = String(req.query.q ?? "").trim();
    //  `skip=heavy` — node_modules·git 레포 속은 걷지 않는다(터미널 경로 열기의 꼬리 찾기, #4562). 자료 탭 검색은 안 붙인다.
    if (q) { res.json({ search: q, items: await store.search(q, undefined, { skipHeavy: req.query.skip === "heavy" }) }); return; }
    const abs = resolveIn(base, req.query.path, false);
    //  멤버 저장소에선 세션이 심은 링크를 따라 폴더 밖 목록이 나가지 않게 — 다른 파일 라우트·브라우즈 목록과 같은 관문.
    await jailIfMember(store, abs);
    //  못 읽은 디렉터리는 null 로 온다. 멤버 경계 중계가 고장 난 것은 **던진다** — 그걸 빈 폴더로 덮으면 거짓말이다.
    const listed = await store.list(abs);
    if (!listed) {
      // ★ 프로젝트 폴더가 아직 **디스크에 없는** 경우(실측 2026-08-25 매니지드): 폴더 경로는 배정돼 있고
      //  (위 projBase 의 ensureFolder 는 `project.folder` 값만 정한다 — mkdir 은 세션·업로드가 처음 할 때 한다)
      //  파일만 하나도 없는 상태다. 그건 "**빈 폴더**"이지 "없는 프로젝트"가 아니다 — 404 를 던지면 자료 화면이
      //  통째로 에러가 되어, 방금 만든 프로젝트를 열자마자 깨진 화면을 본다(대화로 만든 프로젝트는 세션이 뜨기
      //  전까지 폴더가 없으므로 **정상 경로에서 재현된다**).
      //  ⚠ 루트일 때만 빈 목록이다. 하위 경로가 없는 건 진짜로 없는 경로이므로 404 를 유지한다(오타·죽은 링크를
      //   조용히 빈 화면으로 덮으면 그게 더 나쁜 거짓말이다).
      const empty = missingDirResponse(base, abs);
      if (empty) { res.json(empty); return; }
      throw new HttpError(404, "디렉터리 없음");
    }
    //  항목의 repo(provision 레포 — 자료 칸만 가린다)·empty(빈 폴더 그림) 표시는 저장소가 같은 사양으로 싣는다.
    const items = listed.slice();
    items.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
    const rel = path.relative(base, abs);
    res.json({ path: rel, parent: rel ? (path.dirname(rel) === "." ? "" : path.dirname(rel)) : null, items });
  }));

  // 다운로드 / 미리보기
  app.get(`${prefix}/:id/file`, auth, wrap(async (req, res) => {
    const { project, store, base } = await projStore(Number(req.params.id), req);
    let abs = resolveIn(base, req.query.path, true);
    //  #6629 봉쇄 판정과 stat 을 한 번에 — 멤버 저장소에선 중계 한 번이 0.1~0.2초라, 파일 하나를 여는 데 세 번(봉쇄 · stat · 읽기) 줄 서던 것을 두 번으로.
    const probed = await store.statForRead(abs);
    if (!probed.ok) throw new HttpError(400, "허용 경로를 벗어났습니다");
    let st = probed.st;
    //  #4822 — 없으면 옮긴 기록을 따라 이 프로젝트 안의 지금 자리를 연다(본문 그림 주소가 이름 바꾸기에 안 깨지게). 옛 자리에 무엇이 있으면 그것이 이긴다.
    let movedTo: string | null = null;
    if (!st) {
      //  최선 노력 — 기록 조회가 실패하면 따라가지 않고 남기기만 한다(없는 파일은 종전처럼 404 — 따라가기 때문에 500 이 되면 안 된다).
      const moved = await movedInProject(project, store, base, abs).catch((e) => {
        logger.warn({ err: e, project: Number(req.params.id) }, "[project] 옛 경로 따라가기 실패(비치명 — 종전대로 답한다)");
        return null;
      });
      if (moved) { abs = moved.abs; st = moved.st; movedTo = moved.rel; }
    }
    if (!st) throw new HttpError(404, "파일 없음");
    if (!st.file) throw new HttpError(400, "파일이 아닙니다");
    const download = req.query.download === "1";
    //  따라갔으면 어디로 갔는지 머리로 남긴다(X-File-Moved-To — 프로젝트 폴더 기준 지금 경로, URI 인코딩). 성공 응답에만 싣는다.
    if (movedTo !== null) res.setHeader("X-File-Moved-To", encodeURIComponent(movedTo));
    //  #3870 판이 실린 미리보기(`&v=`)는 판이 지금 파일과 같을 때만 브라우저가 보관해도 된다 — 판정은 fileCacheHeaders 한 자리.
    for (const [k, v] of Object.entries(fileCacheHeaders(req.query.v, st, download))) res.setHeader(k, v);
    // 파일 도장(#762) — 뷰어의 «살아 있는 미리보기»가 HEAD 로 「바뀌었나」만 묻는다. 시각은 ms, 크기까지 둘이라
    //  같은 초 안에 두 번 저장한 것도 가른다(Last-Modified 는 초 단위라 그걸로는 못 가른다 — 표준 클라이언트용으로만 둔다).
    res.setHeader("Last-Modified", new Date(st.mtime).toUTCString());
    //  ⚠ **내림(floor)** — 매니페스트(project-manifest.ts)가 floor 다. 자가 다르면(round vs floor) 같은 파일의
    //   도장이 두 값으로 갈려 화면이 «바뀌었다»로 오판한다(실측: 아무 일 없이도 8초마다 뷰어가 다시 펴져 PDF 가
    //   맨 위로 튀었다 — 원준 2026-09-05 신고). 자는 한 자리에서 하나여야 한다(저장소 stat 이 이미 floor 로 준다).
    res.setHeader("X-File-Mtime", String(Math.floor(st.mtime)));
    res.setHeader("X-File-Size", String(st.size));
    // 미리보기는 실제 MIME 으로(PDF=application/pdf → iframe 네이티브 뷰어 렌더). 다운로드는 octet-stream +
    //  Content-Disposition: attachment 로 강제 저장(브라우저가 인라인 표시하지 않게).
    if (download) {
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}`);
    } else {
      res.setHeader("Content-Type", contentTypeFor(abs));
    }
    //  #5480 — 구간 요청(영상·소리 요소가 보낸다)이면 그 구간만. 상한 없이 1GB 영상도 바로 튼다.
    const rr = rangeResponse(req.headers.range, st.size);
    for (const [k, v] of Object.entries(rr.headers)) res.setHeader(k, v);
    res.status(rr.status);
    // HEAD 는 머리만 — 익스프레스는 HEAD 를 GET 핸들러로 보내는데, 여기서 안 끊으면 1.5초마다 PDF 를 통째로 읽는다.
    if (req.method === "HEAD" || rr.status === 416) { res.end(); return; }
    await store.readTo(abs, res, rr.range).catch((e) => {
      if (!res.headersSent) throw new HttpError(500, "읽기 실패");
      res.destroy(e as Error);
    });
  }));

  // 업로드(raw 스트림 → 임시파일 → rename). 취소·끊김이면 목적지는 손대지 않는다(#797 — upload-file.ts).
  //  응답에 결과 mtime/size 를 싣는다(#905 C3): up-sync 훅은 올린 뒤 **로컬 mtime 을 이 값으로 맞추고 원장에
  //  기준선으로 적어야** 다음 pull 이 "내가 올린 것"과 "남이 고친 것"을 구별한다. 이게 없으면 자기 push 를 남의
  //  변경으로 오인해 영구 거짓충돌이 나거나(수렴 불가), 크기·시각 추측으로 동일성을 때려맞히다 **남의 최신본을
  //  덮는다**(같은 바이트 크기 · 다른 내용은 흔하다). 기존 클라이언트는 이 필드를 무시하므로 하위호환.
  app.put(`${prefix}/:id/file`, auth, wrap(async (req, res) => {
    const { project, store, base } = await projStore(Number(req.params.id), req);
    assertNotAppFolderMount(req.query.path);
    const abs = await resolveInProject(store, nfcPath(req.query.path), true);   // 저장 이름은 NFC 정본(#1278b)
    // 조건부 올리기(X-Lively-If-State) — 올리기 훅이 큰 파일을 뒤에서 올릴 때 싣는다. 값은 그 훅이 «올려도 안전하다» 고 판정할 때
    //  본 서버 상태다: 없었으면 "absent", 있었으면 "크기:시각(ms)". 본문을 다 받은 뒤 **목적지를 바꾸기 직전에** 지금 상태와 견줘
    //  다르면 412 로 거절한다(목적지 무손상). 큰 파일은 받는 데 몇 분이 걸려, 그사이 남이 올리거나 지운 것을 덮거나 되살리게 된다.
    //  이 머리를 싣지 않은 요청은 종전 그대로다. 목록(shared/manifest)의 cond_put 이 «이 서버는 이 머리를 지킨다» 는 표시다.
    const cond = typeof req.headers["x-lively-if-state"] === "string" ? req.headers["x-lively-if-state"].trim() : "";
    const before = cond ? async (): Promise<void> => {
      const st = await store.stat(abs);
      const now = !st ? "absent" : st.file ? `${st.size}:${Math.floor(st.mtime)}` : "other";
      if (now !== cond) throw new HttpError(412, "올리는 사이 서버의 파일이 바뀌어 저장하지 않았습니다. 파일을 확인한 뒤 다시 올려 주세요.");
    } : undefined;
    try { await store.receive(req, abs, MAX_UPLOAD, before); }
    catch (e) { if (e instanceof HttpError) throw e; const he = uploadError(e, MAX_UPLOAD); if (!he) return; throw he; } // he=null → 업로드 취소, 응답할 상대가 없다
    // 마무리(그룹 rw·자료 등록·좌표 ref·결과 도장)는 **브라우즈 업로드와 같은 함수**다(#3787 D) — 갈리지 않게.
    //  osUser 는 바이트가 놓인 자리의 것이다 — 멤버 저장소면 자료 등록·도장도 그 경계로 읽어야 한다.
    const u = userOf(req);
    res.json(await finishUpload({
      coord: { root: { kind: "project", id: project.id }, base, folder: project.folder, channelFallback: project.name },
      abs, osUser: store.osUser, uploader: { id: viewerOf(u), name: u?.email ?? null }, entry: uploadEntryOf(req.headers),
    }));
  }));

  // 폴더 내려받기(#6005, 원준 2026-12-09 «폴더안에 있는거 한 번에 다운받는 기능이 없네») — 고른 것(폴더 · 파일, 여럿 가능)을 zip 하나로 흘려 보낸다.
  //  GET …/zip?path=<상대경로>[&path=…][&name=<zip 이름>][&tz=<getTimezoneOffset>] — path 가 없으면 프로젝트 폴더 전체.
  //  무엇이 드나 = 자료 칸이 보여 주는 것: 매니페스트 걷기 규칙 그대로 숨김(.lively · .git …) · git 레포(provision 워크트리) · 링크(심링크)는 안 든다.
  //  판정은 이 프로젝트의 다른 파일 라우트와 같다(projStore — 프로젝트 공개범위 · 멤버 저장소). 출발점은 봉쇄를 지난다(resolveInProject —
  //   링크로 폴더 밖을 가리키는 폴더 · 파일을 고르면 400). 파일이 상한을 넘으면 **보내기 전에** 413 — 반쯤 받은 zip 을 남기지 않는다.
  app.get(`${prefix}/:id/zip`, auth, wrap(async (req, res) => {
    const { project, store } = await projStore(Number(req.params.id), req);
    const rels = zipPicks(req.query.path);
    const { entries, files, bytes, defaultName } = await planProjectZip(store, rels, project.name);
    const zipName = zipDownloadName(req.query.name ?? defaultName);
    const release = takeZipSlot(userOf(req).userId || "?");
    if (!release) throw new HttpError(429, "먼저 요청한 zip 파일을 아직 내려받는 중입니다. 끝나면 다시 받아 주세요.");
    res.once("close", release);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`);
    res.setHeader("Cache-Control", "no-store");
    //  화면이 «파일 N개(크기)를 묶는 중» 을 말하는 재료 — 압축 전 합이라 받는 바이트와는 다르다.
    res.setHeader("X-Zip-Files", String(files));
    res.setHeader("X-Zip-Bytes", String(bytes));
    if (req.method === "HEAD") { res.end(); return; }
    const t0 = Date.now();
    try {
      const r = await writeZipStream(res, entries, { tzOffsetMin: Number(req.query.tz), skippedNote: "_빠진 파일.txt" });
      res.end();
      logger.info({ project: project.id, picks: rels.length, files: r.files, skipped: r.skipped.length, bytes: r.bytes, ms: Date.now() - t0 }, "[project] 폴더 내려받기(zip)");
    } catch (e) {
      if (e instanceof ZipAbortedError) return;   // 받는 사람이 끊었다 — 응답할 상대가 없다
      logger.warn({ err: e, project: project.id }, "[project] 폴더 내려받기(zip) 실패");
      //  이미 보내기 시작했으면 끊는다 — 끝 레코드 없는 zip 은 풀개가 «망가진 파일» 로 알린다(조용히 일부만 든 정상 zip 이 되지 않는다).
      if (!res.headersSent) throw new HttpError(500, "zip 파일을 만들지 못했습니다. 다시 받아 주세요.");
      res.destroy(e as Error);
    }
  }));

  // 새 폴더 생성
  app.post(`${prefix}/:id/folder`, auth, wrap(async (req, res) => {
    const { store } = await projStore(Number(req.params.id), req);
    assertNotAppFolderMount(req.query.path);
    const abs = await resolveInProject(store, nfcPath(req.query.path), true);   // 폴더 이름도 NFC 정본(#1278b)
    // 게이트웨이 소유(lively)·umask(755)로 생긴 폴더는 box_ 격리 세션(lively-shared 그룹)이 못 쓴다 —
    //  프로젝트 폴더 자체(2770)와 같은 계약을 하위에도(#1246 신고 증상: 웹에서 만든 폴더에 클로드 쓰기 불가).
    //  로컬 저장소의 mkdirp 가 그 그룹 rw 까지 건다(멤버 저장소는 권한 비트를 안 건드린다 — project-storage 머리말).
    await store.mkdirp(abs);
    res.json({ ok: true });
  }));

  // 이름 변경 — 같은 폴더 안에서 이름만(파일·폴더 공통). body: { path, name }.
  //  ⚠ 경로가 `/file/rename` 인 이유(#4114): 종전엔 `${prefix}/:id/rename` 이었는데, 그 경로를 **프로젝트
  //   이름짓기 능력**(capabilities/projects-v6.ts project_rename_v6, REST `POST /api/ui/v6/projects/:id/rename`)이
  //   이미 쓰고 있었다. 둘은 같은 자리를 놓고 다투고, express 는 먼저 등록된 쪽(web.ts 의 restMounts —
  //   registerWebUi 가 이 함수보다 먼저 돈다)만 부른다. 그래서 자료 칸의 [새 폴더]·[이름 바꾸기]가
  //   **파일이 아니라 프로젝트의 이름을 고치려 들었고**, 사람이 지은 이름은 덮지 않는 규약 덕에 겉으로는
  //   «아무 일도 안 일어남»(200 {applied:false})으로 보였다 — 이름이 자동으로 붙은 프로젝트였다면 그 자리에서
  //   **프로젝트 이름이 조용히 바뀐다**. 파일 이름은 파일 이름의 자리(`/file/…`)에서 바꾼다.
  //   같은 종류의 충돌을 다시 만들지 않게 scripts/route-collision.test.mjs 가 전 경로를 훑는다.
  app.post(`${prefix}/:id/file/rename`, auth, wrap(async (req, res) => {
    const { project, store, base } = await projStore(Number(req.params.id), req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const fromAbs = resolveIn(base, b.path, true);
    const newName = nfcPath(b.name).trim();   // 새 이름도 NFC 정본(#1278b)
    if (!newName || /[/\\]/.test(newName) || newName === "." || newName === ".." || newName.startsWith(".")) {
      throw new HttpError(400, "올바른 이름이 필요합니다(/ \\ · 숨김 불가)");
    }
    const toAbs = path.join(path.dirname(fromAbs), newName);
    if (toAbs !== base && !toAbs.startsWith(base + path.sep)) throw new HttpError(400, "허용 경로를 벗어났습니다");
    assertNotAppFolderMount(path.relative(base, fromAbs), path.relative(base, toAbs));
    await jailIfMember(store, fromAbs);
    await jailIfMember(store, toAbs);
    const fromStat = await store.stat(fromAbs);
    if (!fromStat) throw new HttpError(404, "대상이 없습니다");
    if (await store.stat(toAbs)) throw new HttpError(409, "같은 이름이 이미 있습니다");
    assertNotProjectFolder(project, await projectFoldersUnder(project.folder), path.relative(base, fromAbs), path.relative(base, toAbs));
    await store.move(fromAbs, toAbs);
    await settleProjectMove(project, base, fromAbs, toAbs, fromStat.dir, req);   // #4688 — 자료가 새 이름으로 이어지고 옛 링크가 새 자리로 열린다
    res.json({ ok: true });
  }));

  // 이동 — 다른 폴더로 옮긴다(자료 앱의 '폴더로 정리', #1819). body: { paths: string[], to: string }.
  //  to = 목적지 **폴더**의 상대경로(""=루트). 이름은 그대로 두고 자리만 옮긴다 — 이름 변경은 /rename 이 맡는다.
  //  왜 여러 개를 한 번에 받나: 사각형 선택으로 고른 여러 자료를 한 번에 끌어다 놓는 게 이 기능의 본래 쓰임이라,
  //  건별 왕복이면 중간에 실패했을 때 사용자가 '어디까지 갔는지' 알 길이 없다. 건별 결과를 모아 돌려준다.
  app.post(`${prefix}/:id/move`, auth, wrap(async (req, res) => {
    const { project, store, base } = await projStore(Number(req.params.id), req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const list = Array.isArray(b.paths) ? b.paths : (b.path != null ? [b.path] : []);
    if (!list.length) throw new HttpError(400, "옮길 대상이 필요합니다");
    const destDir = resolveIn(base, nfcPath(b.to ?? ""), false);
    assertNotAppFolderMount(path.relative(base, destDir), ...list);
    await jailIfMember(store, destDir);
    const dstat = await store.stat(destDir);
    if (!dstat || !dstat.dir) throw new HttpError(400, "목적지가 폴더가 아닙니다");
    const moved: string[] = [];
    const failed: Array<{ path: string; error: string }> = [];
    const nested = await projectFoldersUnder(project.folder);   // #4688 — 안쪽 프로젝트 폴더(대개 없다)는 한 번만 읽는다
    for (const raw of list) {
      const fromAbs = resolveIn(base, raw, true);
      const name = path.basename(fromAbs);
      const toAbs = path.join(destDir, name);
      try {
        if (toAbs === fromAbs) { moved.push(path.relative(base, toAbs)); continue; }   // 제자리 — 성공으로 친다
        // 폴더를 자기 안으로 넣으면 트리가 사라진다(rename 이 EINVAL 을 주기도, 조용히 먹기도 한다) — 먼저 막는다.
        if (toAbs.startsWith(fromAbs + path.sep)) throw new HttpError(400, "폴더를 자기 안으로 옮길 수 없습니다");
        await jailIfMember(store, fromAbs);
        const fromStat = await store.stat(fromAbs);
        if (!fromStat) throw new HttpError(404, "대상이 없습니다");
        if (await store.stat(toAbs)) throw new HttpError(409, "같은 이름이 이미 있습니다");
        assertNotProjectFolder(project, nested, path.relative(base, fromAbs), path.relative(base, toAbs));
        await store.move(fromAbs, toAbs);
        //  #4688 — 옮긴 바로 뒤, 항목마다(일부만 성공이 보통이라). 뒷일은 던지지 않는다 — 아래 권한 비트가 실패해도 파일은 이미 옮겨졌다.
        await settleProjectMove(project, base, fromAbs, toAbs, fromStat.dir, req);
        //  그룹 rw 는 로컬 저장소 계약이다 — 멤버 저장소는 권한 비트를 안 건드린다. 종류는 옮기기 전에 잰 값을 쓴다(왕복 한 번 덜).
        if (!store.osUser) await store.grantGroup(toAbs, fromStat.dir ? "dir" : "file");
        moved.push(path.relative(base, toAbs));
      } catch (e) {
        failed.push({ path: String(raw), error: e instanceof HttpError ? e.message : String((e as Error)?.message || e) });
      }
    }
    res.json({ ok: failed.length === 0, moved, failed });
  }));

  // 삭제 — 파일/폴더(폴더는 내용까지 재귀). 루트 자신은 거부(requireFile). path 필수.
  //  #3778 파일 휴지통: **자료가 달린 경로**는 지우지 않고 `.lively/trash/<batch>/` 로 옮긴다(휴지통 「자료」 탭에서 되살린다).
  //   자료가 하나도 없는 경로(코드 폴더·빈 폴더)는 종전대로 바로 지운다 — 세울 줄이 없는 것을 숨김 자리에 쌓지 않는다.
  //   응답 trashed = 휴지통으로 간 자료 수(0 이면 바로 지워진 것) — 화면이 그 숫자로 «휴지통으로 보냈어요/삭제했어요» 를 가른다.
  app.delete(`${prefix}/:id/file`, auth, wrap(async (req, res) => {
    const { project, store, base } = await projStore(Number(req.params.id), req);
    const abs = resolveIn(base, req.query.path, true);
    await jailIfMember(store, abs);
    const rel = path.relative(base, abs);
    const root = { kind: "project" as const, id: project.id };
    //  보관 자리 자체(.lively/…)를 지우라는 요청은 휴지통으로 돌리지 않는다 — 자기 안으로 옮기는 꼴이 된다.
    const inHidden = rel.split(path.sep)[0] === ".lively";
    const live = inHidden ? 0 : await countActiveLocalUnder(root, rel).catch(() => 0);
    if (live > 0) {
      const stamp = newFileTrashStamp(project.id, rel, viewerOf(userOf(req)));
      const heldAbs = resolveIn(base, stamp.held_rel, true);
      await store.mkdirp(path.dirname(heldAbs));
      await store.move(abs, heldAbs);
      //  도장은 옮긴 **뒤에** — 옮기기가 실패하면 자료는 그대로 active 다(화면과 디스크가 어긋나지 않는다).
      //  ★ 도장이 실패하거나 0건이면(그새 자료가 사라진 경합) **옮긴 것을 되돌린다** — 도장 없는 보관 파일은 휴지통에 안 서서
      //   «지운 것도 아니고 되살릴 수도 없는» 채로 숨는다(리뷰 지적 2026-09-20). 되돌린 뒤 0건이면 아래 종전 길(바로 삭제)로 간다.
      let n = 0; let stampErr: unknown = null;
      try { n = await stampTrashedLocalPath(root, rel, stamp); } catch (e) { stampErr = e; }
      if (n > 0) { res.json({ ok: true, trashed: n, batch: stamp.batch }); return; }
      await store.move(heldAbs, abs);
      await store.remove(path.dirname(heldAbs)).catch(() => { /* 빈 묶음 폴더 — 비치명 */ });
      if (stampErr) throw new HttpError(500, "휴지통으로 보내지 못했습니다. 파일은 그대로 있습니다. 잠시 뒤 다시 시도해 주세요.");
    }
    await store.remove(abs);
    // 자료 전파(#1881) — 그 경로(폴더면 하위 전부)의 자료를 superseded 로. 파생 지식은 그대로(지식은 사람 결정).
    await supersedeLocalPath(root, rel)
      .catch((e) => console.warn(`[local-ingest] 삭제 전파 실패 ${abs}: ${(e as Error)?.message ?? e}`));
    res.json({ ok: true, trashed: 0 });
  }));

  // ── 파일 휴지통(#3778) — 되살리기 / 완전 삭제. 대상은 자료 id(휴지통 화면의 한 줄 = 자료 한 건). ──
  //  둘 다 그 프로젝트의 파일 권한(projStore)과 자료 공개범위(canSeeSource)를 함께 지난다 — 안 보이는 자료는 되살릴 수도 지울 수도 없다.
  const trashedFileOf = async (req: express.Request) => {
    const { project, store, base } = await projStore(Number(req.params.id), req);
    const sourceId = Number((req.body as { source_id?: unknown } | undefined)?.source_id);
    if (!Number.isInteger(sourceId) || sourceId <= 0) throw new HttpError(400, "source_id 가 필요합니다");
    const row = await getTrashedFile(sourceId);
    if (!row || Number(row.stamp.project_id) !== project.id) throw new HttpError(404, "휴지통에 없는 자료입니다. 이미 되돌렸거나 완전히 지워졌을 수 있습니다. 목록을 새로고침해 주세요.");
    if (!(await canSeeSource(sourceId, viewerOf(userOf(req))))) throw new HttpError(404, "휴지통에 없는 자료입니다. 이미 되돌렸거나 완전히 지워졌을 수 있습니다. 목록을 새로고침해 주세요.");
    const heldAbs = resolveIn(base, heldPathOf(row.stamp, row.path), true);
    await jailIfMember(store, heldAbs);
    return { project, store, base, row, heldAbs };
  };

  app.post(`${prefix}/:id/file-trash/restore`, auth, wrap(async (req, res) => {
    const { store, base, row, heldAbs } = await trashedFileOf(req);
    const toAbs = await resolveInProject(store, row.path, true);
    if (!(await store.stat(heldAbs))) throw new HttpError(410, "보관해 둔 파일이 없습니다. 폴더에서 직접 지워졌을 수 있습니다.");
    if (await store.stat(toAbs)) throw new HttpError(409, "원래 위치에 같은 이름의 파일이 이미 있습니다. 그 파일의 이름을 바꾼 뒤 다시 되돌려 주세요.");
    await store.mkdirp(path.dirname(toAbs));
    await store.move(heldAbs, toAbs);
    if (!store.osUser) await store.grantGroup(toAbs, "file");
    await reviveTrashedFile(row.id);
    //  보관 묶음 치우기 — **되살리기는 아무것도 없애지 않는다**: 파일 하나짜리 묶음일 때만(fileTrashBatchCleanup). 실패해도 되살리기는 끝났다.
    if (fileTrashBatchCleanup("restore", row.stamp, row.path, await fileTrashBatchRemaining(row.stamp.batch).catch(() => 1)) === "remove") {
      await store.remove(resolveIn(base, path.posix.join(FILE_TRASH_DIR, row.stamp.batch), true)).catch(() => { /* 비치명 */ });
    }
    res.json({ ok: true, restored: true, id: row.id, path: row.path });
  }));

  app.post(`${prefix}/:id/file-trash/purge`, auth, wrap(async (req, res) => {
    const { store, base, row, heldAbs } = await trashedFileOf(req);
    const ctx = { actor: viewerOf(userOf(req)), source: "web" };
    await store.remove(heldAbs).catch(() => { /* 이미 없으면 지울 것이 없다 */ });
    //  자료 행도 남기지 않는다 — 삭제(감사 before) → 그 스냅샷 본문 비우기 → «누가 언제 파기했다» 한 줄. 지식·프로젝트 파기와 같은 원칙(#1850).
    await deleteSource(row.id, ctx);
    const scrubbed = await purgeDeleted("source", String(row.id));
    await auditOrgContent("source", String(row.id), "purge", null, { scrubbed_rows: scrubbed }, ctx);
    //  마지막 자료까지 완전히 지웠으면 묶음째 치운다 — 같은 폴더에서 함께 지웠던 그 밖의 파일(자료 아닌 것)도 이때 사라진다(확인창이 말한다).
    if (fileTrashBatchCleanup("purge", row.stamp, row.path, await fileTrashBatchRemaining(row.stamp.batch).catch(() => 1)) === "remove") {
      await store.remove(resolveIn(base, path.posix.join(FILE_TRASH_DIR, row.stamp.batch), true)).catch(() => { /* 비치명 */ });
    }
    res.json({ ok: true, purged: true, id: row.id });
  }));

  // ── ①-b 공유 폴더 매니페스트 — 로컬 작업 PC 의 pull 동기화 기준(재귀 [{path,mtime,size}] + newest). 전원 접근(#452). ──
  //  v6: 매니페스트 전 AGENTS.md 를 현재 프로젝트 상태로 재생성(write-if-changed) → pull 마다 최신 digest 가 따라감.
  app.get(`${prefix}/:id/shared/manifest`, auth, wrap(async (req, res) => {
    const { store } = await projStore(Number(req.params.id), req);
    if (isV6) await ensureAgentsMd(Number(req.params.id), store).catch(() => { /* 비치명 */ });
    res.setHeader("Cache-Control", "no-store");
    const includeDirectories = req.query.directories === "1";
    const { files, truncated, directories } = await store.manifest(undefined, undefined, includeDirectories);
    const newest = files.reduce((m, f) => (f.mtime > m ? f.mtime : m), 0);
    //  cond_put — 이 서버의 파일 올리기가 X-Lively-If-State(조건부 올리기)를 지킨다. 올리기 훅은 이 표시가 있을 때만 큰 파일을 뒤에서 올린다.
    res.json({ files, newest, count: files.length, truncated, cond_put: true, ...(includeDirectories ? { directories: directories || [] } : {}) });
  }));

  // ── ①-c 프로젝트 규칙(AGENTS.md 의 '규칙' 영역) — 로드/저장. digest 는 자동, 규칙만 사람이 편집. v6 전용. ──
  if (isV6) {
    app.get(`${prefix}/:id/rules`, auth, wrap(async (req, res) => {
      const { store } = await projStore(Number(req.params.id), req);
      res.setHeader("Cache-Control", "no-store");
      res.json(await readProjectAgentsMd(store));
    }));
    app.post(`${prefix}/:id/rules`, auth, wrap(async (req, res) => {
      const { project, store } = await projStore(Number(req.params.id), req);
      const rules = String(((req.body ?? {}) as Record<string, unknown>).rules ?? "");
      await ensureAgentsMd(project.id, store, rules);
      res.json({ ok: true });
    }));

    // ── ①-d AGENTS.md 전문(#1856 B) — **실행 중** 세션에 프로젝트 규칙을 주입하는 훅이 읽는다. ──
    //  왜 /file?path=AGENTS.md 로 안 쓰나: 그 라우트는 ensureAgentsMd 를 부르지 않아 **stale digest**
    //   (태스크 인덱스·필요지식이 낡은 판)가 갈 수 있다. 여기선 먼저 최신화한 뒤 읽는다.
    //  왜 매니페스트로 안 쓰나: 매니페스트는 폴더 전체를 순회한다 — 훅은 파일 하나만 필요하다.
    //  규칙(rules)만 주는 /rules 와도 다르다 — 주입에는 digest(레포·태스크·필요지식)까지 있어야 쓸모가 있다.
    app.get(`${prefix}/:id/agents`, auth, wrap(async (req, res) => {
      const { project, store } = await projStore(Number(req.params.id), req);
      await ensureAgentsMd(project.id, store).catch(() => { /* 비치명 — 기존 파일이라도 준다 */ });
      res.setHeader("Cache-Control", "no-store");
      const content = (await store.readText(path.join(store.base, "AGENTS.md"))) ?? "";   // 아직 없음 → 빈 문자열
      res.json({ project_id: project.id, name: project.name, content, bytes: Buffer.byteLength(content) });
    }));
  }

  // ── ② 터미널 세션(공동) — 목록·생성 모두 어사이니/멤버십 무관 전원(#452). projBase 가 게이트 안 함. ──
  //  (프로젝트 상세 페이지는 #280 이후 전원 공개, 입장 게이트 canAttach 도 프로젝트 세션 전원 개방.)
  app.get(`${prefix}/:id/sessions`, auth, wrap(async (req, res) => {
    const { base } = await projBase(Number(req.params.id), req);
    res.setHeader("Cache-Control", "no-store");
    //  #2600 T2 d4 — AI 세션 탭(terminal/routes.ts)과 **같은 규칙**: 선언된 세션 호스트가 주인으로 서 있으면
    //   게이트웨이는 목록을 자기 tmux 로 만들지 않는다. 두 탭이 갈리면 같은 세션이 한쪽에선 호스트가 만든
    //   카드로, 다른 쪽에선 게이트웨이가 만든 카드로 보인다(#1746 이 적어 둔 «두 목록의 답을 같게» 규율).
    const sessionHostOwns = gatewayDefersHere();   // #2600 T2 d6 — 스코프+판정+계수 한 자리(registry)
    const all = sessionHostOwns ? [] : await listSessions(userOf(req));
    const pid = Number(req.params.id);
    //  #4135(2026-10-04) — 판정은 projectSessionBelongs 한 자리: projectId 가 이 프로젝트면 이 프로젝트 것이다(경로는 옛 행 보조).
    //   종전엔 경로만 봐서 중앙 세션 호스트의 중단된 세션(/work/shared/project/<id>)이 통째로 빠졌다.
    const mine = (s: { dir?: string; projectId?: number | null; node?: unknown }): boolean => projectSessionBelongs(s, pid, base, path.sep);
    const local = all.filter(mine);
    // 복원 가능(#1059 E) — 재부팅·회수로 죽었으나 desired-state 가 남은 이 프로젝트 폴더의 세션(라이브 우선, 이중표기 방지).
    // 노드 프로젝트 세션(#905 C4) 병합 — 노드에서 연 이 프로젝트 세션도 목록에 보이게(가시성=invites 스냅샷 판정).
    //  각 항목의 .node 로 프론트가 &node= 입장/삭제를 릴레이한다. 로컬은 dir 로, 노드는 projectId 로 좁힌다.
    const remote = nodeProjectSessions(idOf(userOf(req)), Number(req.params.id));
    // #1791 — 복원 가능 행에 노드 세션(node_id)도 온다: 노드 경로는 이 박스의 base 아래가 아니므로 projectId 로 좁힌다.
    //  노드 스냅샷에 살아 있는 id 는 라이브가 SoT(local ∪ remote 제외).
    //  #4065 — AI 세션 탭과 같은 규칙: 갓 만든 세션은 «중단됨» 이 아니라 «시작 중» 이다.
    const restorable = (await listRestorableSessions(userOf(req), new Set([...all, ...remote].map((s) => s.id)),
      { startingGraceMs: SESSION_STARTING_GRACE_MS }))
      .filter(mine);
    await decorateNodeRows(restorable);
    // AI 세션 탭과 같은 규칙으로 이중표기를 접는다(#1716) — 게이트웨이와 노드가 같은 박스면 같은 tmux 세션이
    //  local·remote 양쪽에 잡힌다. 인자 순서 = 우선순위(로컬 라이브 > 노드 스냅샷 > 복원 가능).
    //  #3778 — 내가 휴지통으로 보낸 세션은 뺀다(이 목록은 휴지통을 그리지 않는다). 표식 조회가 죽어도 목록은 나간다(best-effort).
    let rows = mergeSessionViews(local, remote, restorable);
    try { rows = dropTrashedRows(rows, await trashMapFor(idOf(userOf(req)))); } catch { /* 표식 없이 나간다 */ }
    res.json({ sessions: rows });
  }));
  app.post(`${prefix}/:id/sessions`, auth, wrap(async (req, res) => {
    const { project } = await projBase(Number(req.params.id), req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    // cwd(subpath) 는 기본 프로젝트 폴더 — provision 된 레포 워크트리에서 열려면 그 하위경로를 받되 프로젝트 폴더 안으로 봉쇄
    //  (타 프로젝트 폴더로 열어 이 프로젝트 멤버십을 도용하는 걸 차단). resolveRootPath 가 .. 탈출은 별도 차단.
    let subpath = project.folder;
    const want = String(b.subpath ?? "").trim().replace(/^[/\\]+|[/\\]+$/g, "");
    if (want && (want === project.folder || want.startsWith(project.folder + "/"))) subpath = want;
    else if (want) throw new HttpError(400, "세션 작업 경로가 프로젝트 폴더 밖입니다");
    // #3626 — 공통 필드(하네스·플래그·테마·runtime·kind·첫 지시…)는 관문(session-launch.ts sessionInputFromBody)이
    //  홈 입구와 **같은 표로** 읽는다. 종전엔 여기서 따로 읽어 theme·runtime 이 빠졌고, 그 차이가 «홈에서만 죽는» 사고의
    //  모양이었다(그 파일 머리말). 여기 남는 것은 프로젝트 입구만의 것 — 봉쇄된 cwd·프로젝트 id·read 축소.
    // rootKey="shared" + folder 라는 **좌표**를 로컬·노드 분기가 같이 쓴다. 절대경로로 푸는 건 각 자리다 — 게이트웨이
    //  에선 격리 멤버면 멤버 저장소(SHARED_ISOLATED_BASE), 아니면 PROJECT_SHARED_BASE. 파일 라우트도 같은 해소를
    //  쓴다(projStore → project-storage, #4064) — 그래야 세션이 만든 파일이 곁칸 [자료]에 뜬다.
    const input: CreateInput = {
      ...sessionInputFromBody(req.headers as Record<string, unknown>, b, userOf(req)),
      rootKey: "shared", subpath,
      restrictRead: !!b.restrictRead,   // #1291 v2 — read 축소. writeVis 미지정이면 프로젝트 폴더에서 파생한다(= 프로젝트 공개범위).
      // 세션에 프로젝트 id 를 박아 입장 게이트가 폴더가 아닌 멤버십(id)으로 판정하게 한다(폴더 드리프트 면역).
      projectId: project.id, projectSrc: prefix.includes("/v6/") ? "v6" : "org",
      // 초대(2026-09-09) — 홈 입구(terminal/routes.ts)와 **같은 자리에서 같은 값을** 싣는다. 중앙 세션은
      //  createSession 이 이 값을 스스로 검증한다(validInvites). 종전엔 아예 안 실어서, 프로젝트에서 연 세션은
      //  화면에서 누굴 고르든 **만든 사람만** 보는 세션이 됐다(#1876 D1 이후 invites 가 유일한 열쇠인데도).
      invites: b.invites,
    };
    // #4084 세션 = 태스크 — 태스크에서 연 세션. 이 프로젝트 안의 태스크만 받는다(남의 프로젝트 태스크를 잇는 길을 막는다).
    //  세션 이름 = 태스크 이름(사람이 적은 이름이라 AI 가 다시 짓지 않는다 — label 이 오면 human 출처로 박힌다),
    //  첫 지시를 비워 보내면 «#<id> 진행해» + 본문으로 채운다. 잇기 자체는 관문이 소속을 쓴 뒤에 한다(launchSession).
    // #4135 — 태스크 **여러 개**를 순서대로 맡겨 연다(곁칸 «프로젝트» 앱의 [담기] 뒤 [시키기]). 1번이 taskId 와 같은 길로
    //  이어지고, 나머지는 관문이 순서 목록에 싣는다. 첫 지시 = 순서 안내 + 1번 본문 + 사람이 덧붙인 말(있으면).
    const taskIdsRaw = Array.isArray(b.taskIds) ? (b.taskIds as unknown[]).map(Number) : [];
    if (taskIdsRaw.length) {
      const uniq = [...new Set(taskIdsRaw)].slice(0, 30);
      const picked = [];
      for (const n of uniq) {
        const t = Number.isInteger(n) && n > 0 ? await taskForProjectSession(project.id, n) : null;
        if (!t) throw new HttpError(400, `태스크 #${n} 는 이 프로젝트의 태스크가 아닙니다`);
        picked.push(t);
      }
      input.taskId = picked[0].id;
      input.taskIds = picked.map((t) => t.id);
      if (!String(input.label ?? "").trim()) input.label = picked[0].name;
      input.initialPrompt = tasksKickoffPrompt(picked, input.initialPrompt);
    }
    const taskIdRaw = taskIdsRaw.length || b.taskId == null || b.taskId === "" ? 0 : Number(b.taskId);
    if (taskIdRaw) {
      const task = Number.isInteger(taskIdRaw) && taskIdRaw > 0 ? await taskForProjectSession(project.id, taskIdRaw) : null;
      if (!task) throw new HttpError(400, `태스크 #${b.taskId} 는 이 프로젝트의 태스크가 아닙니다`);
      input.taskId = task.id;
      if (!String(input.label ?? "").trim()) input.label = task.name;
      if (!input.initialPrompt) input.initialPrompt = taskKickoffPrompt(task);
    }
    res.setHeader("Cache-Control", "no-store");
    // 노드 프로젝트 세션(#905 C4) — body.node 면 그 원격 노드에서 연다(provision 과 같은 게이트). 노드는 프로젝트
    //  무지(DB 없음)라 owner∪invites 로만 가시성을 판정하므로, 게이트웨이가 검증한 invites 스냅샷을 실어 보낸다.
    //  ⚠ 그 스냅샷은 **사람이 고른 초대**다(2026-09-09). 종전엔 현재 프로젝트 멤버 전원이었다 — #452(프로젝트 세션
    //   전원 공개) 시절의 잔재로, 그 정책은 #1876 D1 에서 폐기됐는데 이 경로만 안 따라왔다. 그 결과 같은 모달에서
    //   실행 위치만 바꾸면 «중앙=나만 / 노드=팀 전원» 으로 갈렸다. 이제 두 경로가 같은 값을 쓴다.
    const nodeId = String(b.node ?? "").trim();
    const invites = nodeId ? await validateInvites(b.invites, idOf(userOf(req))) : [];   // 실제 org 멤버만·요청자(owner) 제외·중복 제거
    //  #4906 — 서버가 넣을 첫 지시(태스크로 채운 글 포함)를 함께 답한다 — 화면이 그 글을 첫 지시로 기억한다(launchReply 머리말).
    res.json(launchReply(await launchSession(userOf(req), input, { nodeId, invites, requestHeaders: req.headers }), input));
  }));
  // ── ②-a 세션을 태스크에 붙이기(#4135 허브 세션 위젯 「태스크에 붙이기」) — 이미 도는 세션에 이 프로젝트의 태스크를 잇는다.
  //  잇기 규칙은 v6/session-task.ts bindSessionTask 그대로(세션 주인만 · 같은 프로젝트의 태스크만 · 잇는 순간 «진행 중»).
  //  남의 세션·다른 프로젝트 태스크·없는 세션은 bindSessionTask 가 null 을 주고, 여기선 404 로 «못 이었다» 를 말한다.
  app.post(`${prefix}/:id/sessions/:sid/task`, auth, wrap(async (req, res) => {
    const { project } = await projBase(Number(req.params.id), req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const taskIdRaw = Number(b.taskId ?? 0);
    const task = Number.isInteger(taskIdRaw) && taskIdRaw > 0 ? await taskForProjectSession(project.id, taskIdRaw) : null;
    if (!task) throw new HttpError(400, `태스크 #${b.taskId} 는 이 프로젝트의 태스크가 아닙니다`);
    const sid = String(req.params.sid ?? "").trim();
    const bound = await bindSessionTask({ sessionId: sid, owner: idOf(userOf(req)), taskId: task.id });
    if (!bound) throw new HttpError(404, "이 세션에 태스크를 연결하지 못했습니다. 내 세션이 아니거나 이 프로젝트의 세션이 아닙니다.");
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, session_id: sid, task: bound });
  }));

  // ── ②-c 세션의 태스크 순서(#4135 곁칸 «프로젝트» 앱 «이 세션의 태스크» 1. 2. 3.) — 읽기 · 통째로 정하기.
  //  담기·끌기·번호 메뉴·빼기가 전부 PUT 한 길이다(목록을 통째로 보낸다 — 부분 연산을 여러 벌 두지 않는다).
  //  규칙은 v6/session-task.ts setSessionTaskOrder(세션 주인만 · 이 프로젝트의 태스크만 · 지금 하는 것 = 맨 앞의 안 끝난 것).
  app.get(`${prefix}/:id/sessions/:sid/tasks`, auth, wrap(async (req, res) => {
    await projBase(Number(req.params.id), req);
    const sid = String(req.params.sid ?? "").trim();
    res.setHeader("Cache-Control", "no-store");
    res.json({ session_id: sid, tasks: await sessionTaskList(sid, idOf(userOf(req))) });
  }));
  app.put(`${prefix}/:id/sessions/:sid/tasks`, auth, wrap(async (req, res) => {
    await projBase(Number(req.params.id), req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (!Array.isArray(b.taskIds)) throw new HttpError(400, "taskIds(순서대로 태스크 번호 배열)가 필요합니다");
    const sid = String(req.params.sid ?? "").trim();
    const tasks = await setSessionTaskOrder({ sessionId: sid, owner: idOf(userOf(req)), taskIds: (b.taskIds as unknown[]).map(Number) });
    if (!tasks) throw new HttpError(404, "순서를 바꾸지 못했습니다. 내 세션이 아니거나, 이 세션이 속한 프로젝트의 태스크가 아닌 것이 있습니다.");
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, session_id: sid, tasks });
  }));

  // ── ②-b 레포 provision — 입력 경로 확보(없으면 레지스트리 clone_url 로 clone) + 옵션 worktree(project/<id>/<repo>).
  //  기본은 게이트웨이(박스)가 직접 실행(work.mjs 의 서버측 대응). body.node 를 주면 **그 원격 노드에서** provision 한다
  //  (#905 C4 — 노드엔 DB 가 없어 게이트웨이가 git_url·자격을 실어 보낸다). 결과 경로는 그 실행 호스트의
  //  .lively/project.json(provisioned)에 기록된다. 전원 접근(#452). ──
  app.post(`${prefix}/:id/provision`, auth, wrap(async (req, res) => {
    const { project } = await projBase(Number(req.params.id), req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const specs = Array.isArray(b.repos) ? b.repos as { name: string; path?: string; worktree?: boolean; branch?: string }[] : [];
    if (!specs.length) throw new HttpError(400, "provision 할 레포가 없습니다");
    const nodeId = String(b.node ?? "").trim();
    const requester = idOf(userOf(req));
    // 비동기 모드(#1180) — `async:true` 면 **시작만 하고 즉답**한다(clone 은 분 단위라 브라우저를 붙들 이유가 없다).
    //  세션 cwd 는 레포가 아니라 프로젝트 폴더라(#918) 워크트리가 뒤늦게 생겨도 안전하고, 그 사이 세션엔
    //  마커(repos_pending)→프리로드가 "받는 중"을 알린다. 완료 확인은 아래 /provision/status 폴링.
    if (b.async === true) {
      // 시작 자체의 실패(노드 오프라인·권한·폴더 없음)는 여기서 4xx/5xx 로 그대로 나간다 — 그건 '준비 중'이 아니라
      //  아예 시작을 못 한 것이라 화면이 즉시 알아야 한다. 시작 이후의 레포별 실패만 비동기로 흘러간다.
      if (nodeId) await provisionProjectOnNode(nodeId, project.id, project.folder, specs, requester, { waitForCompletion: false });
      else await startProjectProvision(project.id, project.folder, specs, { clone: b.clone !== false, memberId: requester || null });
      res.setHeader("Cache-Control", "no-store");
      res.status(202).json({ async: true, started: true });
      return;
    }
    // #1155 — 준비 실패는 4xx/5xx 로 요청을 죽이지 않는다(이 경로 뒤에 사람이 세션을 연다). 실패한 레포만 건너뛰고
    //  나머지를 준비한 뒤 failed 를 함께 돌려준다. 화면은 그걸 경고로 보여주고, 세션엔 마커→프리로드로 주입된다.
    //  (레포명·브랜치 형식 오류 같은 입력 검증은 그대로 4xx — 세션 안에서 고칠 수 있는 종류가 아니다.)
    const { provisioned, failed } = nodeId
      ? await provisionProjectOnNode(nodeId, project.id, project.folder, specs, requester)
      : await provisionProjectRepos(project.id, project.folder, specs, { clone: b.clone !== false, memberId: requester || null, failOpen: true });
    res.setHeader("Cache-Control", "no-store");
    res.json({ provisioned, failed });
  }));

  // ── ②-b-2 provision 진행 상태(#1180) — 비동기 시작 뒤 화면이 폴링한다. 노드면 그 노드의 상태를 릴레이.
  //  known:false = 실행 주체가 재시작돼 작업 기억을 잃음 → 화면이 '다시 준비' 를 권한다(여기서 몰래 재시작하지 않는다).
  app.get(`${prefix}/:id/provision/status`, auth, wrap(async (req, res) => {
    const { project } = await projBase(Number(req.params.id), req);
    //  #2592 — 셀프 노드 좌표는 접는다(relayNodeId): 그 provision 은 이 박스에서 돈 것이라 중앙 상태가 정본이다.
    const nodeId = relayNodeId(req.query.node as string | undefined, isSelfNode);
    const st = nodeId ? await provisionStatusOnNode(nodeId, project.id) : projectProvisionStatus(project.id);
    res.setHeader("Cache-Control", "no-store");
    res.json(st);
  }));

  // ── ②-c '내 컴퓨터에서 작업'은 웹 모달이 work.mjs 한 줄을 직접 렌더(web/projects.ts) — 서버측 가이드 라우트 불필요(제거). ──

  // ── ③ 작업 타임라인 — 팀원 activity(author_person 지정 시 그 사람만) ──
  app.get(`${prefix}/:id/activity`, auth, wrap(async (req, res) => {
    const id = Number(req.params.id);
    await projBase(id, req); // 존재·폴더 확인(멤버십 게이트 없음 — #452)
    const authorPerson = req.query.author_person ? String(req.query.author_person) : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    const offset = req.query.offset ? Number(req.query.offset) : 0;   // #709 페이지네이션 — 과거 타임라인 도달
    res.setHeader("Cache-Control", "no-store");
    res.json({ activities: await deps.listProjectActivities(id, authorPerson, limit, offset) });
  }));
}

// v6(project) 라우트 등록 — 같은 파일/세션/타임라인 로직, 데이터만 v6. ensureFolder 로 폴더 lazy 생성.
export function registerProjectV6Routes(
  app: express.Express,
  verifier: BearerVerifier,
  deps: {
    getProject: ProjectDeps["getProject"];
    isProjectMember: ProjectDeps["isProjectMember"];
    listProjectActivities: ProjectDeps["listProjectActivities"];
    ensureFolder: NonNullable<ProjectDeps["ensureFolder"]>;
  },
): void {
  const auth = sessionOrBearer(verifier); // 세션 쿠키(웹 로그인) OR bearer(에이전트) — 둘 다 수용
  mountProjectRoutes(app, auth, { prefix: "/api/ui/v6/projects", ...deps });
}
