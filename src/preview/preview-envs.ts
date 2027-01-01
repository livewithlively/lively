// 미리보기(프리뷰) 환경 — org_preview_env(desired state) + ensure. #1036.
//  사람이 고르는 건 **무엇을 미리볼지(프로젝트·레포)** 뿐이고, 나머지(작업 폴더 생성·빌드·서빙)는 전부 자동이다.
//  work: backing_mode = shared-proxy(작업 폴더의 화면 파일을 그대로 서빙 · API 는 이 서버) | throwaway(전용 서버를
//        띄워 연결) | existing-ref(이미 떠 있는 주소로 연결). stage: 여러 작업을 합쳐 한 화면으로(preview-stage.ts).
//  ⚠ 작업 폴더 준비·빌드는 수십 초~수 분이라 ensure 는 **즉시 'preparing' 을 돌려주고 백그라운드로 진행**한다
//   (#600 에서 동기 provision 이 504 를 낸 전례). 화면은 상태를 폴링해 '준비 중 → 실행 중'으로 바뀐다.
import { dataStores } from "../db/data-stores.js";
import path from "node:path";
import { lstatSync, statSync } from "node:fs";
import { HttpError } from "../http-error.js";
import { itemsPool } from "../db/client.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";   // #1875 — 라우팅 조회의 primary 폴백
import { SINGLE_TENANT_ID } from "../db/tenant-column.js";
import { PRIMARY_SLUG } from "../org/tenancy/registry.js";
import { ensureStageWorktree, currentStageInputs, readStageRecord, writeStageRecord, stageRebuildVerdict, type StageInputs } from "./preview-stage.js";
import { ensureProjectWorktree, ensureDeps, runBuild, buildFailureHint, installFailureHint, missingEntryAssets } from "./preview-prepare.js";
import { createPrepareQueue, prepareConcurrencyFromEnv } from "./prepare-queue.js";
import { assertPreviewHere, previewHere } from "./preview-scope.js";
// 공유 워크스페이스 루트 = project-fs 의 단일 정의(TERMINAL_ROOT_SHARED). 여기서 따로 계산하면 설치에 따라
//  provision 이 만든 작업 폴더와 다른 자리를 가리켜 '방금 만든 워크트리를 못 찾는' 오진이 난다.
import { PROJECT_SHARED_BASE as SHARED_BASE } from "../project/project-fs.js";
import { absoluteUrl } from "../gateway-url.js";
import { logger } from "../log.js";

export interface PreviewEnv {
  id: string; label: string | null; kind: string; owner_member: string | null;
  project_id: number | null; repo: string; branch: string | null; worktree_path: string | null;
  backing_mode: string; backing_ref: string | null; status: string; last_error: string | null;
  last_active_at: string | null; ttl_idle_sec: number; enabled: boolean; note: string | null; sort: number;
  member_branches: string[]; base_ref: string | null; merge_trigger: string; merge_status: Record<string, string>;
  port: number | null; pid: number | null; stack_profile: string | null;
  project_name?: string | null; // 목록 표시용(조회 시 join) — 화면에 '#1036' 대신 프로젝트 이름이 보이게
}

export interface StackProfile {
  id: string; label: string | null; repo: string | null; static_only: boolean;
  start_cmd: string | null; build_cmd: string | null; port_env: string; env_json: Record<string, string>;
  healthcheck_path: string | null; note: string | null; sort: number;
}


function invalidWorktree(): never {
  throw new HttpError(403, "미리보기 작업 폴더가 지정한 프로젝트 또는 합치기 환경과 일치하지 않습니다. 레포와 프로젝트를 다시 선택해 주세요.");
}

function checkRepo(repo: string): void {
  if (typeof repo !== "string" || !repo || repo.trim() !== repo || repo === "." || repo === ".."
      || /[\\/\0]/.test(repo)) invalidWorktree();
}

export function canonicalWorktree(projectId: number | null | undefined, repo: string): string | null {
  checkRepo(repo);
  if (projectId == null) return null;
  if (!Number.isSafeInteger(Number(projectId)) || Number(projectId) < 1 || String(Number(projectId)) !== String(projectId)) invalidWorktree();
  return path.join(SHARED_BASE, "project", String(projectId), repo);
}

// 저장할 때와 실제로 쓰는 순간에 다시 확인한다. 중간 폴더도 링크일 수 있고,
// 준비를 기다리는 동안 오래된 설정이 남거나 작업 폴더가 바뀔 수 있다.
function checkedWorktree(p: Pick<PreviewEnv, "id" | "kind" | "repo" | "project_id" | "worktree_path">): string | null {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(p.id)) invalidWorktree();
  const project = canonicalWorktree(p.project_id, p.repo);
  const expected = p.kind === "stage" ? path.join(SHARED_BASE, "stage", p.id) : project;
  if (p.worktree_path != null && p.worktree_path !== expected) invalidWorktree();
  if (!expected) return null;
  let current = SHARED_BASE;
  for (const part of path.relative(SHARED_BASE, expected).split(path.sep)) {
    current = path.join(current, part);
    const entry = lstatSync(current, { throwIfNoEntry: false });
    if (!entry) break;  // 아직 준비되지 않은 폴더는 생성할 수 있다.
    if (!entry.isDirectory()) invalidWorktree();
  }
  return expected;
}

// ── 스택 프로필(어떻게 띄우나 — 관리자가 미리 정의, 사용자는 고르기만) ──
export async function listStackProfiles(): Promise<StackProfile[]> {
  if (!previewHere()) return [];
  return (await itemsPool.query("SELECT * FROM org_stack_profile ORDER BY sort, id")).rows;
}
export async function getStackProfile(id: string): Promise<StackProfile | undefined> {
  return (await itemsPool.query("SELECT * FROM org_stack_profile WHERE id=$1", [id])).rows[0];
}
export async function upsertStackProfile(s: Partial<StackProfile> & { id: string }, actor?: string): Promise<StackProfile> {
  assertPreviewHere();
  const ex = await getStackProfile(s.id);
  const envJson = s.env_json ? JSON.stringify(s.env_json) : null;
  const args = [s.id, s.label ?? null, s.repo ?? null, typeof s.static_only === "boolean" ? s.static_only : null,
    s.start_cmd ?? null, s.build_cmd ?? null, s.port_env ?? null, envJson, s.healthcheck_path ?? null, s.note ?? null, actor ?? null];
  if (!ex) {
    return (await dataStores.runtime(itemsPool).query(
      `INSERT INTO org_stack_profile(id,label,repo,static_only,start_cmd,build_cmd,port_env,env_json,healthcheck_path,note,created_by,updated_by)
       VALUES($1,$2,$3,COALESCE($4,false),$5,$6,COALESCE($7,'PORT'),COALESCE($8,'{}')::jsonb,$9,$10,$11,$11) RETURNING *`, args)).rows[0];
  }
  return (await dataStores.runtime(itemsPool).query(
    `UPDATE org_stack_profile SET label=COALESCE($2,label), repo=COALESCE($3,repo), static_only=COALESCE($4,static_only),
       start_cmd=COALESCE($5,start_cmd), build_cmd=COALESCE($6,build_cmd), port_env=COALESCE($7,port_env),
       env_json=COALESCE($8::jsonb,env_json), healthcheck_path=COALESCE($9,healthcheck_path), note=COALESCE($10,note),
       version=version+1, updated_at=now(), updated_by=$11
     WHERE id=$1 RETURNING *`, args)).rows[0];
}
export async function deleteStackProfile(id: string): Promise<{ deleted: boolean; id: string }> {
  const r = await dataStores.runtime(itemsPool).query("DELETE FROM org_stack_profile WHERE id=$1", [id]);
  return { deleted: (r.rowCount ?? 0) > 0, id };
}

// 이 미리보기에 쓸 프로필 — 명시값이 우선, 없으면 **레포로 자동 매칭**(사용자가 고르지 않아도 빌드가 돌게).
//  throwaway 는 실행 명령이 있는 프로필이, 그 외에는 정적 프로필이 자연스러운 기본값이다.
async function resolveProfile(p: PreviewEnv): Promise<StackProfile | undefined> {
  if (p.stack_profile) return getStackProfile(p.stack_profile);
  if (!p.repo) return undefined;
  const wantRunnable = p.kind !== "stage" && p.backing_mode === "throwaway";
  const r = await itemsPool.query(
    `SELECT * FROM org_stack_profile WHERE repo=$1 AND static_only = $2 ORDER BY sort, id LIMIT 1`,
    [p.repo, !wantRunnable]);
  return r.rows[0];
}

// ── preview_env CRUD ──
export async function listPreviewEnvs(): Promise<PreviewEnv[]> {
  if (!previewHere()) return [];
  // 프로젝트 이름을 함께 — 목록에 '#1036' 같은 숫자만 남으면 사람이 무엇의 미리보기인지 알 수 없다.
  return (await itemsPool.query(
    `SELECT e.*, p.name AS project_name
       FROM org_preview_env e LEFT JOIN project p ON p.id = e.project_id
      ORDER BY e.sort, e.id`)).rows;
}
export async function getPreviewEnv(id: string): Promise<PreviewEnv | undefined> {
  if (!previewHere()) return undefined;
  return (await itemsPool.query("SELECT * FROM org_preview_env WHERE id=$1", [id])).rows[0];
}

/**
 * 라우팅용 조회 — **지금 워크스페이스에서 못 찾으면 primary 에서 한 번 더 본다**(#1875 실측).
 *
 * 프리뷰 환경 표는 테넌트 축 위에 있는데, 프리뷰는 워크스페이스 데이터가 아니라 **박스 단위 개발 도구**다.
 *  그래서 개인 워크스페이스에 서 있는 사람이 프리뷰 링크를 열면, 그 워크스페이스의 표에서 못 찾고
 *  `프리뷰 환경 없음` 404 가 나갔다 — **로그인 요청까지** 포함해 그 주소의 모든 API 가 죽는다
 *  (클라이언트가 /api/ 전부에 lvly_ws 를 붙이므로 예외가 없다). 사람 눈엔 "계정을 제대로 넣었는데
 *  로그인이 안 된다"로만 보인다.
 *
 * 지금 스코프를 **먼저** 보는 이유: 개인 워크스페이스 안에서 만든 프리뷰도 그 자리에서 계속 열려야 한다.
 *  못 찾을 때만 primary 로 한 번 더 — 넓히는 방향이라 종전에 열리던 것이 닫히지 않는다.
 */
export async function getPreviewEnvForRoute(id: string): Promise<PreviewEnv | undefined> {
  let env = await getPreviewEnv(id);
  if (!env) {
    const t = currentTenant();
    if (!t || t.id === SINGLE_TENANT_ID) return undefined;
    env = await withTenant({ id: SINGLE_TENANT_ID, slug: PRIMARY_SLUG }, () => getPreviewEnv(id));
  }
  if (env?.worktree_path) {
    try { checkedWorktree(env); }
    catch (error) { if (error instanceof HttpError) return undefined; throw error; }
  }
  return env;
}

const slug = (s: unknown): string =>
  String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

// 아이디를 사용자에게 묻지 않기 위한 해소 — ① 같은 프로젝트·레포·종류의 미리보기가 이미 있으면 **그걸 재사용**
//  (같은 걸 두 번 만들지 않는다), ② 없으면 읽을 만한 아이디를 만든다.
export async function resolvePreviewId(input: Partial<PreviewEnv>): Promise<string> {
  if (input.id) return input.id;
  const kind = input.kind || "work";
  if (input.project_id && input.repo) {
    const found = await itemsPool.query(
      "SELECT id FROM org_preview_env WHERE project_id=$1 AND repo=$2 AND kind=$3 ORDER BY id LIMIT 1",
      [input.project_id, input.repo, kind]);
    if (found.rows[0]) return found.rows[0].id;
  }
  const base = [kind === "stage" ? "stage" : null, input.project_id ? "p" + input.project_id : null, slug(input.repo)]
    .filter(Boolean).join("-") || "preview";
  let id = base;
  for (let n = 2; n <= 50 && await getPreviewEnv(id); n++) id = `${base}-${n}`;
  return id;
}

export async function upsertPreviewEnv(p: Partial<PreviewEnv> & { id: string }, actor?: string): Promise<PreviewEnv> {
  assertPreviewHere();
  const ex = await getPreviewEnv(p.id);
  const repo = p.repo ?? ex?.repo;
  if (!repo) throw new HttpError(400, "어떤 레포를 미리볼지 골라 주세요.");
  const kind = p.kind ?? ex?.kind ?? "work";
  const project_id = p.project_id ?? ex?.project_id ?? null;
  const worktree = checkedWorktree({ id: p.id, kind, repo, project_id, worktree_path: p.worktree_path ?? null });
  const mb = p.member_branches !== undefined ? JSON.stringify(p.member_branches) : null;
  const common = [p.label ?? null, p.kind ?? null, p.owner_member ?? null, p.project_id ?? null,
    p.branch ?? null, worktree, p.backing_mode ?? null, p.backing_ref ?? null,
    typeof p.ttl_idle_sec === "number" ? p.ttl_idle_sec : null,
    typeof p.enabled === "boolean" ? p.enabled : null, p.note ?? null,
    mb, p.base_ref ?? null, p.merge_trigger ?? null, p.stack_profile ?? null, actor ?? null];
  if (!ex) {
    const branch = p.branch ?? (p.project_id ? "project/" + p.project_id : null);
    return (await dataStores.runtime(itemsPool).query(
      `INSERT INTO org_preview_env(id,label,kind,owner_member,project_id,repo,branch,worktree_path,backing_mode,backing_ref,ttl_idle_sec,enabled,note,member_branches,base_ref,merge_trigger,stack_profile,created_by,updated_by)
       VALUES($1,$2,COALESCE($3,'work'),$4,$5,$17,COALESCE($6,$18),$7,COALESCE($8,'shared-proxy'),$9,COALESCE($10,0),COALESCE($11,true),$12,COALESCE($13,'[]')::jsonb,$14,COALESCE($15,'manual'),$16,$19,$19) RETURNING *`,
      [p.id, ...common.slice(0, 15), repo, branch, actor ?? null])).rows[0];
  }
  return (await dataStores.runtime(itemsPool).query(
    `UPDATE org_preview_env SET
       label=COALESCE($2,label), kind=COALESCE($3,kind), owner_member=COALESCE($4,owner_member),
       project_id=COALESCE($5,project_id), branch=COALESCE($6,branch), worktree_path=$7,
       backing_mode=COALESCE($8,backing_mode), backing_ref=COALESCE($9,backing_ref),
       ttl_idle_sec=COALESCE($10,ttl_idle_sec), enabled=COALESCE($11,enabled), note=COALESCE($12,note),
       member_branches=COALESCE($13::jsonb,member_branches), base_ref=COALESCE($14,base_ref),
       merge_trigger=COALESCE($15,merge_trigger), stack_profile=COALESCE($16,stack_profile),
       repo=COALESCE($17,repo), version=version+1, updated_at=now(), updated_by=$18
     WHERE id=$1 RETURNING *`,
    [p.id, ...common.slice(0, 15), p.repo ?? null, actor ?? null])).rows[0];
}

export async function deletePreviewEnv(id: string): Promise<{ deleted: boolean; id: string }> {
  try { const { stopProc } = await import("./preview-proc.js"); stopProc(id); } catch { /* 띄운 서버가 없으면 그만 */ }
  const r = await dataStores.runtime(itemsPool).query("DELETE FROM org_preview_env WHERE id=$1", [id]);
  return { deleted: (r.rowCount ?? 0) > 0, id };
}

async function setStatus(id: string, status: string, error: string | null): Promise<{ id: string; status: string; action: string; error?: string }> {
  await dataStores.runtime(itemsPool).query("UPDATE org_preview_env SET status=$2, last_error=$3, updated_at=now() WHERE id=$1", [id, status, error]);
  return { id, status, action: status, error: error ?? undefined };
}

// 정규 주소(#1169) — 모드에 무관하게 `/preview/<id>/ui/` 다(preview/routes 가 루트 진입을 여기로 302 한다).
//  **절대 URL** 로 돌려준다: 에이전트가 이 값을 사람에게 그대로 전달하면 바로 클릭된다. 예전엔 상대경로만 줘서
//  에이전트가 게이트웨이 주소를 따로 캐거나(org_overview 덤프) 못 누르는 링크를 보냈다.
//  게이트웨이 주소 미설정이면 상대경로로 폴백한다(링크가 없어지는 것보다 낫다 — gateway-url.ts).
const previewPath = (id: string): string => "/preview/" + id + "/ui/";
const previewUrl = (id: string): Promise<string> => absoluteUrl(previewPath(id));
const hasDir = (dir: string): boolean => { try { return statSync(dir).isDirectory(); } catch { return false; } };

// 준비가 '멈춘' 것으로 볼 시간 — 첫 준비는 의존성 설치(최대 10분) + 빌드(최대 15분)라 그 합보다 넉넉해야 한다.
//  짧으면 정상 진행 중인 준비 위에 두 번째 준비가 겹쳐 **같은 워크트리에서 npm 이 두 개** 돌게 된다.
const PREPARE_STUCK_MS = 30 * 60_000;
const stuckSince = (p: PreviewEnv): number =>
  p.last_active_at ? Date.now() - new Date(p.last_active_at).getTime() : Infinity;

// 화면 파일이 준비됐나 — 폴더 존재 + **진입 자산까지**. 폴더만 보면 빌드 산출물이 통째로 없어도 통과한다(#2143).
const staticReady = (workdir: string): { ok: boolean; missing: string[] } => {
  const pub = path.join(workdir, "public");
  if (!hasDir(pub)) return { ok: false, missing: [] };
  const missing = missingEntryAssets(pub);
  return { ok: missing.length === 0, missing };
};

// 준비(합치기·설치·빌드)는 줄을 선다 — 기본 한 번에 하나. 빌드가 게이트웨이와 같은 메모리 한도 안에서 돌아서다
//  (이유·실측은 prepare-queue.ts 머리말, #4119).
const prepareQueue = createPrepareQueue(prepareConcurrencyFromEnv(),
  (id, e) => logger.warn({ err: e, id }, "미리보기 준비 실패(백그라운드)"));

// 줄에 세운다 — 사람이 누른 것은 앞, 자동 갱신·멈춤 복구는 뒤. 이미 줄에 있거나 도는 중이면 false.
function schedulePrepare(id: string, front: boolean): boolean {
  return prepareQueue.schedule([currentTenant()?.id, id].filter(Boolean).join(" "), () => runQueuedPrepare(id), { front });   // 환경 id 는 워크스페이스마다 겹친다
}

// 차례가 온 준비. '준비 중' 표시와 멈춤 시계(last_active_at)는 **실제로 시작할 때** 찍는다 — 줄에서 기다리는
//  동안 자동 갱신 대상은 직전 빌드를 계속 서빙하고(503 을 안 낸다), 사람이 누른 것은 ensure 가 이미 '준비 중'
//  으로 바꿔 두었다. 기다리는 사이 사람이 멈췄으면 되살리지 않는다.
async function runQueuedPrepare(id: string): Promise<void> {
  const p = await getPreviewEnv(id);
  if (!p || !p.enabled || p.status === "stopped") return;
  await dataStores.runtime(itemsPool).query(
    "UPDATE org_preview_env SET status='preparing', last_error=NULL, last_active_at=now(), updated_at=now() WHERE id=$1", [id]);
  await preparePreviewEnv(id);
}

// 자동 합치기 stage 를 다시 빌드할까 — 합칠 입력(base·작업 끝 커밋·빌드 명령)이 마지막 성공 때와 같으면
//  아니다(#4119 · preview-stage.stageRebuildVerdict). 워크트리나 화면 파일이 없으면 잴 것 없이 다시 빌드한다.
async function stageRefreshVerdict(p: PreviewEnv, fetched: Set<string>): Promise<{ rebuild: boolean; reason: string }> {
  checkedWorktree(p);
  const wt = p.worktree_path;
  if (!wt || !hasDir(wt)) return { rebuild: true, reason: "no-worktree" };
  if (!staticReady(wt).ok) return { rebuild: true, reason: "not-ready" };
  const current = await currentStageInputs(wt, p.base_ref, p.member_branches || [], fetched);
  if (current.fetchError) logger.warn({ id: p.id, err: current.fetchError }, "미리보기 자동 갱신 — 원격을 받지 못해 옛 참조로 판정한다");
  const [record, profile] = await Promise.all([readStageRecord(wt), resolveProfile(p)]);
  return stageRebuildVerdict(record, current, profile?.build_cmd ?? null);
}

// 미리보기 띄우기 — 준비할 게 없으면 바로 '실행 중', 있으면 '준비 중'을 돌려주고 뒤에서 진행한다.
//  background(자동 갱신)면 줄 뒤에 세우기만 하고 상태는 그대로 둔다 — 차례가 올 때까지 직전 빌드를 서빙한다.
export async function ensurePreviewEnv(p: PreviewEnv, opts: { background?: boolean } = {}): Promise<{ id: string; status: string; url?: string; action: string; error?: string; port?: number }> {
  if (!p.enabled) return { id: p.id, status: "stopped", action: "disabled" };
  checkedWorktree(p);
  const url = await previewUrl(p.id);

  // 이미 떠 있는 주소로 연결 — 준비할 게 없다.
  if (p.kind !== "stage" && p.backing_mode === "existing-ref") {
    const ref = (p.backing_ref || "").trim();
    if (!/^https?:\/\/.+/.test(ref)) return setStatus(p.id, "error", "연결할 주소를 입력해 주세요 (예: http://localhost:8081)");
    await dataStores.runtime(itemsPool).query("UPDATE org_preview_env SET status='running', last_error=NULL, last_active_at=now(), updated_at=now() WHERE id=$1", [p.id]);
    return { id: p.id, status: "running", url, action: "ready" };
  }

  // 입력이 모자라면 준비를 시작하기 전에 알려준다(사람이 고칠 수 있게).
  if (p.kind === "stage" && !(Array.isArray(p.member_branches) && p.member_branches.length)) {
    return setStatus(p.id, "error", "합쳐서 볼 작업(브랜치)을 한 개 이상 지정해 주세요");
  }
  if (p.kind !== "stage" && !p.worktree_path && !p.project_id) {
    return setStatus(p.id, "error", "어떤 프로젝트의 작업을 미리볼지 골라 주세요");
  }
  const profile = await resolveProfile(p);
  if (p.kind !== "stage" && p.backing_mode === "throwaway" && (!profile || profile.static_only || !profile.start_cmd)) {
    return setStatus(p.id, "error", "이 방식은 ‘어떻게 띄울지’(스택 프로필)를 골라야 합니다");
  }

  // 이미 준비 중이면 겹쳐 시작하지 않는다 — 같은 워크트리에서 설치·빌드가 두 벌 돌면 서로를 깨뜨린다.
  //  (사람이 [띄우기]를 두 번 누르거나, 아래 reconcile 과 겹치는 자리다. 멈춘 지 오래면 그때만 다시 건다.)
  if (p.status === "preparing" && stuckSince(p) < PREPARE_STUCK_MS) {
    return { id: p.id, status: "preparing", url, action: "preparing" };
  }

  // 준비가 필요한가 — 작업 폴더가 없거나, 화면 파일(진입 자산)이 아직 없거나, 빌드가 걸려 있거나,
  //  전용 서버/합치기가 필요한 경우.
  const wt = p.worktree_path || canonicalWorktree(p.project_id, p.repo);
  const needsPrepare = p.kind === "stage"
    || p.backing_mode === "throwaway"
    || !!profile?.build_cmd
    || !wt || !staticReady(wt).ok;
  if (!needsPrepare) {
    await dataStores.runtime(itemsPool).query(
      "UPDATE org_preview_env SET status='running', last_error=NULL, worktree_path=$2, last_active_at=now(), updated_at=now() WHERE id=$1", [p.id, wt]);
    return { id: p.id, status: "running", url, action: "ready" };
  }

  if (opts.background) {
    const queued = schedulePrepare(p.id, false);
    return { id: p.id, status: p.status, url, action: queued ? "queued" : "already-queued" };
  }
  // last_active_at 도 함께 찍는다 — '준비가 멈췄나'를 재는 시계가 이 값이다. 안 찍으면 직전 사용 시각이
  //  그대로 남아, 시작하자마자 '15분 넘게 멈춤'으로 판정돼 reconcile 이 두 번째 준비를 건다.
  await dataStores.runtime(itemsPool).query(
    "UPDATE org_preview_env SET status='preparing', last_error=NULL, last_active_at=now(), updated_at=now() WHERE id=$1", [p.id]);
  schedulePrepare(p.id, true);
  return { id: p.id, status: "preparing", url, action: "preparing" };
}

// 백그라운드 준비 — 작업 폴더 확보 → (필요하면) 빌드 → 서빙 준비. 각 단계 실패는 사람이 읽을 안내로 남긴다.
export async function preparePreviewEnv(id: string): Promise<void> {
  const p = await getPreviewEnv(id);
  if (!p || !p.enabled) return;
  try {
    if (!checkedWorktree(p)) invalidWorktree();
    // 1) 볼 파일이 있는 폴더 확보
    let workdir: string;
    let stageInputs: StageInputs | null = null;
    if (p.kind === "stage") {
      const r = await ensureStageWorktree(p.id, p.repo, p.base_ref || "origin/main", p.member_branches || []);
      workdir = r.worktree_path;
      stageInputs = r.inputs;
      await dataStores.runtime(itemsPool).query("UPDATE org_preview_env SET merge_status=$2::jsonb WHERE id=$1", [p.id, JSON.stringify(r.merge_status)]);
      // 실패는 **사유별로 다른 말**을 한다(#3778) — 사람이 할 일이 정반대다. 충돌이면 코드를 봐야 하고,
      //  그 밖의 실패면 그 브랜치를 base 에 리베이스하거나 서버 사정을 봐야 한다. 종전엔 둘 다 «서로 충돌» 이라
      //  적어, 있지도 않은 코드 충돌을 찾으러 가게 만들었다.
      const failed = Object.keys(r.failures || {});
      const parts: string[] = [];
      if (r.conflicts.length) parts.push(`서로 충돌해 빠졌습니다: ${r.conflicts.join(", ")}`);
      if (failed.length) parts.push(`합치지 못했습니다: ${failed.map((b) => `${b} — ${r.failures[b]}`).join(" · ")}`);
      if (parts.length) {
        await dataStores.runtime(itemsPool).query("UPDATE org_preview_env SET last_error=$2 WHERE id=$1",
          [p.id, `일부 작업이 이번 화면에서 빠졌습니다. ${parts.join(" / ")}`]);
      }
    } else if (p.worktree_path && hasDir(p.worktree_path)) {
      workdir = p.worktree_path;
    } else {
      workdir = await ensureProjectWorktree(p.project_id as number, p.repo, p.owner_member);
    }
    const checkCurrent = () => checkedWorktree({ ...p, worktree_path: workdir });
    checkCurrent();
    await dataStores.runtime(itemsPool).query("UPDATE org_preview_env SET worktree_path=$2 WHERE id=$1", [p.id, workdir]);

    // 2) 의존성 → 빌드. 설치는 실행할 명령이 걸린 프로필일 때만 한다(명령이 없으면 node_modules 도 쓸 데가 없다).
    const profile = await resolveProfile(p);
    if (profile?.build_cmd || profile?.start_cmd) {
      checkCurrent();
      const dep = await ensureDeps(workdir);
      if (!dep.ok) { await setStatus(p.id, "error", installFailureHint(dep.out)); return; }
    }
    if (profile?.build_cmd) {
      checkCurrent();
      const b = await runBuild(workdir, profile.build_cmd);
      if (!b.ok) { await setStatus(p.id, "error", buildFailureHint(b.out)); return; }
    }

    // 3) 서빙 준비 — 전용 서버를 띄우거나(throwaway), 화면 파일을 확인한다(정적).
    if (p.kind !== "stage" && p.backing_mode === "throwaway" && profile?.start_cmd) {
      const { startProc } = await import("./preview-proc.js");
      const env = (profile.env_json && typeof profile.env_json === "object") ? profile.env_json as Record<string, string> : {};
      checkCurrent();
      const r = await startProc(p.id, workdir, profile.start_cmd, profile.port_env || "PORT", env, profile.healthcheck_path);
      await dataStores.runtime(itemsPool).query(
        "UPDATE org_preview_env SET status='running', last_error=$3, port=$2, pid=$4, last_active_at=now(), updated_at=now() WHERE id=$1",
        [p.id, r.port, r.healthy ? null : "서버는 떴지만 응답 확인에 실패했습니다 — 잠시 뒤 새로고침해 보세요", r.pid]);
      return;
    }
    // 화면 파일 확인은 **폴더가 아니라 진입 자산까지** 본다 — 여기서 통과시키면 그 다음은 하얀 화면이고,
    //  그때는 상태가 'running' 이라 무엇이 잘못됐는지 아무 데도 안 남는다(#2143).
    const ready = staticReady(workdir);
    if (!ready.ok) {
      await setStatus(p.id, "error", ready.missing.length
        ? `화면 파일이 준비되지 않았습니다 — ${ready.missing.slice(0, 3).join(", ")} 가 없습니다.`
          + (profile?.build_cmd
            ? " 빌드는 끝났는데 이 파일이 생기지 않았습니다 — 스택 프로필의 빌드 명령을 확인해 주세요."
            : " 이 레포는 빌드가 필요합니다 — 스택 프로필에 빌드 명령을 넣어 주세요.")
        : "미리볼 화면 파일을 찾지 못했습니다 — 이 프로젝트가 빌드가 필요한 종류라면 스택 프로필에 빌드 명령을 넣어 주세요");
      return;
    }
    await dataStores.runtime(itemsPool).query(
      "UPDATE org_preview_env SET status='running', last_active_at=now(), updated_at=now() WHERE id=$1", [p.id]);
    // 자동 갱신이 «같은 입력이면 건너뛰기» 를 재는 근거 — **성공한** 준비만 적는다(#4119). 못 적으면 다음
    //  점검이 «기록 없음» 으로 다시 빌드한다 — 쓰기가 계속 실패하면(권한 등) 그 하나는 **점검마다** 빌드한다.
    //  줄이 한 번에 하나로 묶어 멈춤까지는 안 가지만 낭비라, 매번 경고로 남겨 드러나게 한다.
    if (stageInputs) {
      await writeStageRecord(workdir, { ...stageInputs, build_cmd: profile?.build_cmd ?? null })
        .catch((e) => logger.warn({ err: e, id: p.id, workdir }, "stage 준비 기록을 남기지 못했다 — 쓸 수 있을 때까지 점검마다 다시 빌드한다"));
    }
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    await setStatus(p.id, "error", msg.length > 300 ? msg.slice(0, 300) + "…" : msg);
  }
}

export async function stopPreviewEnv(p: PreviewEnv): Promise<{ id: string; status: string; action: string }> {
  if (p.backing_mode === "throwaway") {
    try { const { stopProc } = await import("./preview-proc.js"); stopProc(p.id); } catch { /* 이미 없음 */ }
  }
  await dataStores.runtime(itemsPool).query("UPDATE org_preview_env SET status='stopped', pid=NULL, updated_at=now() WHERE id=$1", [p.id]);
  return { id: p.id, status: "stopped", action: "stopped" };
}

// 주기 점검(크론 preview_reconcile) — ① 오래 안 쓴 것 정리, ② 자동 합치기 갱신, ③ 죽은 전용 서버 되살리기,
//  ④ 재시작 등으로 '준비 중'에 멈춘 것 복구. 정지된 건 자동으로 켜지 않는다(사람이 띄운 것만 유지).
//  ② 는 **합칠 입력이 바뀐 것만** 줄 뒤에 세운다 — 종전엔 5분마다 전부를 한꺼번에 다시 빌드해 게이트웨이를
//  멈춰 세웠다(#4119). 결과의 action 에 판정 사유(up-to-date · member-moved:<브랜치> …)가 실린다.
export async function reconcilePreviewEnvs(): Promise<Array<{ id: string; status?: string; action?: string; error?: string }>> {
  const rows = await listPreviewEnvs();
  const out: Array<{ id: string; status?: string; action?: string; error?: string }> = [];
  const fetched = new Set<string>(); // 이번 판에 이미 받아 온 저장소 — stage 들은 base 클론 하나를 같이 쓴다
  for (const p of rows) {
    if (p.status === "preparing") { // 준비 중인 채 오래 멈춰 있으면(프로세스 재시작 등) 되살린다
      if (stuckSince(p) > PREPARE_STUCK_MS) {
        out.push({ id: p.id, action: schedulePrepare(p.id, false) ? "re-preparing" : "already-queued" });
      }
      continue;
    }
    if (p.ttl_idle_sec > 0 && p.status === "running" && p.last_active_at) {
      if (Date.now() - new Date(p.last_active_at).getTime() > p.ttl_idle_sec * 1000) {
        await stopPreviewEnv(p);
        out.push({ id: p.id, action: "reaped-idle" });
        continue;
      }
    }
    if (!p.enabled || p.status !== "running") continue;
    if (p.kind === "stage" && p.merge_trigger === "auto") {
      try {
        const v = await stageRefreshVerdict(p, fetched);
        if (!v.rebuild) { out.push({ id: p.id, status: p.status, action: v.reason }); continue; }
        logger.info({ id: p.id, reason: v.reason }, "미리보기 자동 갱신 — 합칠 입력이 바뀌어 다시 빌드한다");
        const r = await ensurePreviewEnv(p, { background: true });
        out.push({ ...r, action: `${r.action}:${v.reason}` });
      } catch (e) { out.push({ id: p.id, error: (e as Error)?.message ?? String(e) }); }
    } else if (p.kind !== "stage" && p.backing_mode === "throwaway") {
      const { isAlive } = await import("./preview-proc.js");
      if (!isAlive(p.id)) {
        try { out.push(await ensurePreviewEnv(p)); } catch (e) { out.push({ id: p.id, error: (e as Error)?.message ?? String(e) }); }
      }
    }
  }
  return out;
}
