// ═══════════════════════════════════════════════════════════════════════════
// 노드 작업 러너 코어(#6097) — 노드 에이전트가 띄우는 **등록 작업**의 실행 규칙. 첫 작업: 저장소 정리.
//
//  스케줄은 중앙 org_cron, 실행은 노드(설계: 지식 node-automation-infra-design-6097). 노드 에이전트가 `runAction` 을 받으면
//   tmux 판에서 `lively node-action <key> --params <file> --json` 을 띄우고, 이 코어가 그 일을 한다.
//
//  등록 작업
//   · storage.evict@1  — 쉬는 워크트리의 **재생성 가능한 파생물**만 지운다(node_modules · dist · build …).
//       고르는 규칙은 workspace-reclaim-core 의 planEviction · planReclaim 한 벌(gitignored ∩ 알려진 파생물 이름 ·
//       보호 목록 제외 · 심링크 제외). **워크트리 자체는 지우지 않는다**(보존 자산 — 커밋 안 한 변경·안 올린 커밋·
//       무시된 개인 파일이 있을 수 있어 복구가 보장되지 않는다).
//   · storage.report@1 — 고정 범주 합계만(라이블리 루트 · 세션 스크래치 · 하네스 캐시 · 그 밖). 지우지 않는다.
//       임의 디렉터리 이름은 내지 않는다(개인 PC 의 홈 구조가 관리자 열람으로 새지 않게).
//
//  안전선(설계 2-8 — 실측·적대검증 근거는 그 문서)
//   · 남은 공간 기준(절대값) · 새 세션 차단선과 따로. 압박부터 보고 넉넉하면 끝낸다.
//   · 작업 중 판정(tmux · lsof)이 **실패하면 멈춘다**(activity_unknown). 지우기 **직전에 다시** 본다(TOCTOU).
//   · «최근 사용» 은 reflog **마지막 항목의 시각**으로 본다 — 저장소 원본의 git 정비(reflog expire)가 딸린 워크트리
//     전부의 logs/HEAD **파일** 시각을 일제히 갱신한다(12-11 맥미니 96개 실측).
//   · 지우기는 같은 볼륨의 휴지통으로 **옮긴 뒤** 지운다(중간에 끊겨도 반쯤 남은 node_modules 가 생기지 않게).
//   · 기계 잠금(한 기계가 워크스페이스 둘에 노드로 등록될 수 있다) — 낡은 잠금은 pid · 부팅 · 나이로 가려 탈취한다.
//   · 진행 줄·결과 줄은 **수치만**(관리자는 남의 위탁 로그를 읽는다). 경로·이름은 노드의 회차 폴더에만 남긴다.
//
//  zero-dep · 호스트 효과는 주입받는다(workspace-reclaim-core 와 같은 규율 — 시험이 가짜를 꽂아 판정만 본다).
// ═══════════════════════════════════════════════════════════════════════════
import path from "node:path";
import fsp from "node:fs/promises";

/** 이 kit 이 아는 노드 작업과 계약 버전. 노드 에이전트는 이 목록을 caps(`action:<key>@<v>`)로 선언한다. */
export const NODE_ACTIONS = Object.freeze([
  Object.freeze({ key: "storage.evict", versions: Object.freeze([1]) }),
  Object.freeze({ key: "storage.report", versions: Object.freeze([1]) }),
]);
export const NODE_ACTION_CONTRACT = 1;

export const GB = 1e9;
/** 예비 파일 — 디스크가 100% 일 때 정리를 띄울 자리. 노드 에이전트가 판을 띄우기 전에 지우고, 러너가 끝나면 다시 만든다. */
export const RESERVE_BYTES = 64 * 1024 * 1024;
export const RUNS_KEEP = 20;
export const RUNS_KEEP_EVICTED = 50;
export const PLAN_MAX_AGE_MS = 30 * 60_000;
export const SCAN_CACHE_MAX_AGE_MS = 6 * 3600_000;
export const SCAN_CACHE_DISK_DELTA = 1 * GB;
/** 작업 timeout(15분) + 여유 — 이보다 오래된 잠금은 낡은 것이다. */
export const LOCK_MAX_AGE_MS = 20 * 60_000;
/** 탈취 표(.takeover)가 이보다 묵었으면 탈취하다 죽은 실행이 남긴 것이다(탈취는 밀리초 일이다). */
export const TAKEOVER_GUARD_STALE_MS = 60_000;
/** 스캔 캐시 — 고른 게 없던 까닭에 «작업 중» 이 섞였으면 짧게 본다(그 워크트리가 곧 쉬게 될 수 있다). */
export const SCAN_CACHE_ACTIVE_MAX_AGE_MS = 1 * 3600_000;
export const TRASH_DIR = ".lively-evict-trash";

/**
 * (순수) 정리 기준 기본값 — 디스크 크기에 비례(설계 D4): 시작 = min(20GB, 10%) 남음 · 목표 = min(40GB, 20%) 남음.
 *  고정값이면 작은 디스크에서 상시 «못 닿음», 퍼센트 사용률이면 APFS(스왑·Preboot)가 상시 압박을 만든다.
 */
export function defaultThresholds(totalBytes) {
  const t = Number(totalBytes);
  if (!Number.isFinite(t) || t <= 0) return { pressureFreeBytes: 20 * GB, targetFreeBytes: 40 * GB };
  return { pressureFreeBytes: Math.min(20 * GB, t * 0.10), targetFreeBytes: Math.min(40 * GB, t * 0.20) };
}

/**
 * (순수) 쉬는 기간 기본값 — 그 회차의 남은 공간으로 정한다(#6183 · 대표 2026-12-15 «3일 너무 보수적»):
 *  시작 기준 아래면 1일, 그 절반 아래(심각)면 6시간, 압박이 없으면 3일(자동이면 어차피 아무것도 안 한다 — 미리보기용).
 *  지우는 것은 다시 만들 수 있는 산출물뿐이라 디스크가 찰수록 더 최근 것까지 내준다. 작업 중 워크트리는 기간과 상관없이 늘 남는다.
 */
export function idleDaysFor(freeBytes, pressureFreeBytes) {
  const f = Number(freeBytes), p = Number(pressureFreeBytes);
  if (!Number.isFinite(f) || !Number.isFinite(p) || !(f < p)) return 3;
  return f < p / 2 ? 0.25 : 1;
}

/**
 * (순수) 계약 v1 params 정규화. 모르는 값은 기본으로(실패하지 않는다) — 단 mode 는 셋 중 하나여야 하고,
 *  apply_plan 은 plan_task_id 가 있어야 한다(없으면 null = 거절).
 */
export function normalizeEvictParams(raw, totalBytes) {
  const p = raw && typeof raw === "object" ? raw : {};
  const mode = ["auto", "preview", "apply_plan"].includes(p.mode) ? p.mode : null;
  if (!mode) return null;
  const planTaskId = Number(p.plan_task_id);
  if (mode === "apply_plan" && !(Number.isInteger(planTaskId) && planTaskId > 0)) return null;
  const def = defaultThresholds(totalBytes);
  const gbOr = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < 100_000 ? n * GB : d; };
  const pressureFreeBytes = gbOr(p.pressure_free_gb, def.pressureFreeBytes);
  const targetFreeBytes = Math.max(pressureFreeBytes, gbOr(p.target_free_gb, def.targetFreeBytes));
  const idle = Number(p.idle_days);
  //  idleDays null = 정해 두지 않았다 — 회차마다 남은 공간으로 정한다(idleDaysFor). 정해 둔 값(1~365일)은 남은 공간과 상관없이 쓴다.
  const idleDays = Number.isFinite(idle) && idle >= 1 && idle <= 365 ? idle : null;
  return { mode, planTaskId: mode === "apply_plan" ? planTaskId : null, pressureFreeBytes, targetFreeBytes, idleDays };
}

/**
 * (순수) reflog 텍스트의 **마지막 항목** 시각(ms). 줄 꼴: `<old> <new> <이름> <이메일> <유닉스초> <±hhmm>\t<메시지>`.
 *  비었거나 못 읽으면 null(그 신호를 버린다 — 파일 시각을 대신 쓰지 않는다).
 */
export function reflogLastEntryMs(text) {
  const lines = String(text ?? "").split("\n").filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /> (\d{9,11}) [+-]\d{4}(?:\t|$)/.exec(lines[i]);
    if (m) return Number(m[1]) * 1000;
  }
  return null;
}

/** (순수) 락파일로 고르는 복구 명령 — 지운 기록에 함께 남겨, 며칠 뒤 돌아온 사람이 무엇을 치면 되는지 안다. */
export function restoreHint(files) {
  const has = (f) => files.includes(f);
  if (has("pnpm-lock.yaml")) return "pnpm install";
  if (has("yarn.lock")) return "yarn install";
  if (has("bun.lockb") || has("bun.lock")) return "bun install";
  if (has("package-lock.json")) return "npm ci";
  if (has("Cargo.lock")) return "cargo build";
  if (has("Podfile.lock")) return "pod install";
  if (has("poetry.lock")) return "poetry install";
  if (has("uv.lock")) return "uv sync";
  if (files.some((f) => /^requirements.*\.txt$/.test(f))) return "pip install -r requirements.txt";
  if (has("go.sum")) return "go build ./...";
  if (has("build.gradle") || has("build.gradle.kts")) return "./gradlew build";
  return "의존성 설치 · 빌드를 다시 하세요";
}

/** (순수) 경로가 루트 안인가 — realpath 를 거친 값으로 부른다. 루트 자신은 안이 아니다. */
export function insideRoot(p, root) {
  const rel = path.relative(root, p);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * (순수) 낡은 잠금인가. 잡은 프로세스가 죽었거나 · 그 뒤 재부팅했거나 · timeout 을 넘겨 오래됐으면 낡았다.
 *  timeout·stall 의 tmux kill 은 러너의 정리 코드를 못 돌게 해 잠금이 남는다 — 이게 없으면 정리가 영영 «잠김» 으로 선다.
 */
export function lockIsStale(holder, { now, bootAt, isAlive }) {
  if (!holder || typeof holder !== "object") return true;
  if (!Number.isInteger(holder.pid) || !isAlive(holder.pid)) return true;
  //  부팅 시각(분)은 «지금 − 가동 시간» 으로 어림한다 — 가동 시간이 초 단위로 끊겨(darwin) 실행마다 1분 경계를 넘나들 수 있다.
  //   1 차이는 같은 부팅이다(검토 지적: 같으면만 같다고 보면 살아 있는 잠금을 낡았다고 탈취한다). 재부팅은 그보다 훨씬 크게 벌어진다.
  if (!Number.isFinite(holder.bootAt) || Math.abs(holder.bootAt - bootAt) > 1) return true;
  if (!Number.isFinite(holder.at) || now - holder.at > LOCK_MAX_AGE_MS) return true;
  return false;
}

/** 기계 잠금을 잡는다. 성공 `{ ok:true, release }` · 다른 실행이 쥐고 있으면 `{ ok:false, holder }`. */
export async function acquireMachineLock(file, { taskId, now, pid, bootAt, isAlive }) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const body = JSON.stringify({ pid, bootAt, taskId, at: now });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fh = await fsp.open(file, "wx");
      try { await fh.writeFile(body); } finally { await fh.close(); }
      return {
        ok: true,
        release: async () => {
          try { const cur = JSON.parse(await fsp.readFile(file, "utf8")); if (cur?.taskId === taskId && cur?.pid === pid) await fsp.rm(file, { force: true }); }
          catch { /* 이미 없음 */ }
        },
      };
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
      const raw = await fsp.readFile(file, "utf8").catch(() => null);
      let holder = null;
      try { holder = raw == null ? null : JSON.parse(raw); } catch { holder = null; }
      if (!lockIsStale(holder, { now, bootAt, isAlive })) return { ok: false, holder };
      //  낡았다 — 탈취는 **한 쪽만** 한다. 두 실행이 같은 낡은 잠금을 보고 둘 다 치우면, 늦은 쪽이 먼저 쪽이 방금 만든 새 잠금을
      //   치우고 둘 다 잡는다(검토 지적). 탈취 표를 wx 로 잡은 쪽만, 그 사이 잠금 내용이 그대로일 때만 치운다.
      const guard = `${file}.takeover`;
      if (!(await takeGuard(guard))) return { ok: false, holder };
      try {
        const again = await fsp.readFile(file, "utf8").catch(() => null);
        if (again === null) continue;                        // 그 사이 풀렸다 — 다시 잡아 본다
        if (again !== raw) return { ok: false, holder };     // 그 사이 남이 탈취했다
        await fsp.rename(file, `${file}.stale-${now}`).catch(() => { /* 다음 시도의 wx 가 가른다 */ });
      } finally { await fsp.rm(guard, { force: true }).catch(() => {}); }
    }
  }
  return { ok: false, holder: null };
}

/** 탈취 표를 잡는다(wx). 탈취하다 죽은 실행이 남긴 오래된 표는 치우고 한 번 더. */
async function takeGuard(guard) {
  for (let i = 0; i < 2; i++) {
    try { const fh = await fsp.open(guard, "wx"); await fh.close(); return true; }
    catch (e) {
      if (e?.code !== "EEXIST") return false;
      const st = await fsp.stat(guard).catch(() => null);
      if (!st || Date.now() - st.mtimeMs <= TAKEOVER_GUARD_STALE_MS) return false;
      await fsp.rm(guard, { force: true }).catch(() => {});
    }
  }
  return false;
}

/** 실제 경로가 루트 안이면 그 실제 경로, 아니면 null — 심링크로 루트 밖을 가리키는 자리는 손대지 않는다(검토 지적). */
export async function realInside(p, root) {
  const real = await fsp.realpath(p).catch(() => null);
  return real && insideRoot(real, root) ? real : null;
}

/**
 * 작업 중 판정 재료를 실제 경로로도 넓힌다 — 워크트리를 실제 경로로 비교하므로, 심링크를 거쳐 들어간 세션 경로
 *  (예: 노드 에이전트가 넘긴 위탁 폴더 · 심링크 별칭으로 cd 한 셸)를 놓치지 않게 원래 값과 실제 경로를 둘 다 둔다.
 */
export async function withRealDirs(dirs) {
  const out = new Set();
  for (const d of dirs ?? []) {
    if (!d) continue;
    out.add(d);
    const r = await fsp.realpath(d).catch(() => null);
    if (r) out.add(r);
  }
  return [...out];
}

/** 워크트리를 마지막으로 쓴 때와 그 신호. 폴더 · index · HEAD 는 파일 시각, reflog 는 **마지막 항목의 시각**. 못 재면 ms=null. */
export async function worktreeLastUsedDetail(wt, gitDirOf) {
  const gitDir = await gitDirOf(wt).catch(() => "");
  const cands = [];
  const st = async (f, by) => { try { cands.push({ ms: (await fsp.stat(f)).mtimeMs, by }); } catch { /* 없음 */ } };
  await st(wt, "dir");
  if (gitDir) {
    await st(path.join(gitDir, "index"), "index");
    await st(path.join(gitDir, "HEAD"), "head");
    try {
      const fh = await fsp.open(path.join(gitDir, "logs", "HEAD"), "r");
      try {
        const size = (await fh.stat()).size;
        const len = Math.min(size, 8192);
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, Math.max(0, size - len));
        const ms = reflogLastEntryMs(buf.toString("utf8"));
        if (ms != null) cands.push({ ms, by: "reflog" });
      } finally { await fh.close(); }
    } catch { /* reflog 없음 */ }
  }
  let best = null;
  for (const c of cands) if (!best || c.ms > best.ms) best = c;
  return best ?? { ms: null, by: null };
}

/**
 * 루트 아래 워크트리 목록 — `<root>/<x>` 가 레포면 그것, 아니면 그 안의 레포들(project/<id>/<repo> · delegated/task-<id>/<repo>).
 *  **실제 경로**로 돌려주고 루트 안인 것만 남긴다 — 레포 자리가 심링크(예: project/12/repo → ~/code/repo)면 그 실제 저장소는
 *  라이블리 루트 밖이다. 프로젝트 폴더 자체가 심링크면 따라가지 않는다.
 */
export async function worktreesUnder(root, reposIn) {
  const out = [];
  for (const name of (await fsp.readdir(root).catch(() => [])).sort()) {
    if (name === TRASH_DIR) continue;
    const dir = path.join(root, name);
    const ls = await fsp.lstat(dir).catch(() => null);
    if (!ls || !ls.isDirectory()) continue;   // 심링크는 가리키는 곳이 디렉터리여도 따라가지 않는다
    if (await fsp.stat(path.join(dir, ".git")).then(() => true).catch(() => false)) out.push(dir);
    else out.push(...await reposIn(dir));
  }
  const real = [];
  for (const wt of out) { const r = await realInside(wt, root); if (r) real.push(r); }
  return [...new Set(real)];
}

/** 휴지통에 남은 것을 비운다(지난 회차가 중간에 끊긴 잔여). */
async function emptyTrash(root) {
  const t = path.join(root, TRASH_DIR);
  for (const name of await fsp.readdir(t).catch(() => [])) await fsp.rm(path.join(t, name), { recursive: true, force: true }).catch(() => {});
}

/** 한 항목을 휴지통으로 옮긴 뒤 지운다. 옮기기 실패(다른 볼륨 등)면 그 자리에서 지운다. */
async function moveThenRemove(abs, root, now, seq) {
  const t = path.join(root, TRASH_DIR);
  await fsp.mkdir(t, { recursive: true });
  const dest = path.join(t, `${now}-${seq}`);
  try { await fsp.rename(abs, dest); } catch { await fsp.rm(abs, { recursive: true, force: true }); return; }
  await fsp.rm(dest, { recursive: true, force: true });
}

/** 그 워크트리의 최상위 파일 이름(락파일 판별용) — 못 읽으면 빈 목록. */
async function topFiles(wt) { return (await fsp.readdir(wt).catch(() => [])).filter((x) => !x.startsWith(".")); }

/** 프로젝트 폴더 마커에 지운 기록을 덧댄다(최근 50건). 프로젝트 폴더 밖(위탁 폴더 등)이면 그 워크트리의 부모에 둔다. */
async function appendEvictionMarker(wt, rec) {
  const file = path.join(path.dirname(wt), ".lively", "evictions.json");
  let prev = [];
  try { const j = JSON.parse(await fsp.readFile(file, "utf8")); if (Array.isArray(j?.evictions)) prev = j.evictions; } catch { /* 없음 */ }
  const next = [...prev, rec].slice(-50);
  try { await fsp.mkdir(path.dirname(file), { recursive: true }); await fsp.writeFile(file, JSON.stringify({ evictions: next }, null, 2) + "\n"); }
  catch { /* 기록은 best-effort — 지우기는 이미 끝났다 */ }
}

/** 회차 폴더 정리 — 최근 RUNS_KEEP 개 + «무언가 지운» 회차 RUNS_KEEP_EVICTED 개를 남긴다. */
export async function pruneRuns(runsRoot, keep = RUNS_KEEP, keepEvicted = RUNS_KEEP_EVICTED) {
  const names = (await fsp.readdir(runsRoot).catch(() => [])).filter((n) => /^\d+$/.test(n)).sort((a, b) => Number(b) - Number(a));
  let evictedKept = 0;
  for (let i = 0; i < names.length; i++) {
    if (i < keep) continue;
    const dir = path.join(runsRoot, names[i]);
    const ev = await fsp.readFile(path.join(dir, "evicted.json"), "utf8").then((t) => JSON.parse(t)).catch(() => null);
    if (Array.isArray(ev?.evicted) && ev.evicted.length && evictedKept < keepEvicted) { evictedKept++; continue; }
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const emptySkip = () => ({ active: 0, fresh: 0, empty: 0, unknown_age: 0, moved: 0 });
const emptyFresh = () => ({ dir: 0, index: 0, head: 0, reflog: 0 });

/**
 * storage.evict 한 회차.
 * @param {{
 *   params: object, taskId: number,
 *   roots: string[],          // realpath 를 거친 라이블리 루트(project · legacy-project · delegated)
 *   runsRoot: string, runDir: string, lockFile: string, reserveFile: string,
 *   ops: { planReclaim: Function, applyReclaim?: Function },  // workspace-reclaim-core createReclaim 결과
 *   core: { planEviction: Function, reposIn: Function, isWorktreeActive: Function },
 *   gitDirOf: (wt:string)=>Promise<string>,
 *   collectActive: ()=>Promise<string[]>,   // 실패하면 던진다(멈춘다)
 *   disk: ()=>Promise<{ totalBytes:number, freeBytes:number }|null>,
 *   emit: (line:object)=>void, now: ()=>number, pid: number, bootAt: number, isAlive: (pid:number)=>boolean,
 * }} d
 */
export async function runStorageEvict(d) {
  const result = (o) => ({ type: "result", v: NODE_ACTION_CONTRACT, ok: true, outcome: "done",
    need_bytes: 0, picked_bytes: 0, freed_bytes: 0, shortfall_bytes: 0, skip_counts: emptySkip(), fresh_by: emptyFresh(), ...o });
  d.emit({ type: "progress", v: NODE_ACTION_CONTRACT, phase: "start" });
  const lock = await acquireMachineLock(d.lockFile, { taskId: d.taskId, now: d.now(), pid: d.pid, bootAt: d.bootAt, isAlive: d.isAlive });
  if (!lock.ok) return result({ outcome: "locked", holder_task: lock.holder?.taskId ?? null });
  try {
    await fsp.rm(d.reserveFile, { force: true }).catch(() => {});
    for (const r of d.roots) await emptyTrash(r);

    const disk = await d.disk().catch(() => null);
    if (!disk || !Number.isFinite(disk.freeBytes) || !Number.isFinite(disk.totalBytes)) return result({ ok: false, outcome: "disk_unknown" });
    const prm = normalizeEvictParams(d.params, disk.totalBytes);
    if (!prm) return result({ ok: false, outcome: "bad_params" });
    const idleDays = prm.idleDays ?? idleDaysFor(disk.freeBytes, prm.pressureFreeBytes);
    const idleHours = Math.round(idleDays * 24);
    const policy = prm.mode === "preview"
      ? { force: true, idleDays }
      : { pressureFreeBytes: prm.pressureFreeBytes, targetFreeBytes: prm.targetFreeBytes, idleDays, force: prm.mode === "apply_plan" };

    //  압박부터(자동만) — 넉넉하면 아무것도 훑지 않는다.
    if (prm.mode === "auto" && disk.freeBytes >= prm.pressureFreeBytes) return result({ outcome: "no_pressure", idle_hours: idleHours });
    const need = prm.mode === "auto" ? Math.ceil(prm.targetFreeBytes - disk.freeBytes) : 0;

    //  스캔 캐시(자동만) — 직전 전수 스캔이 고른 게 없고 디스크가 거의 그대로면 6시간까지 다시 훑지 않는다(맥미니 1회 37초).
    const cacheFile = path.join(d.runsRoot, "..", "scan-cache.json");
    if (prm.mode === "auto") {
      const c = await fsp.readFile(cacheFile, "utf8").then((t) => JSON.parse(t)).catch(() => null);
      const ttl = (c?.skip_counts?.active ?? 0) > 0 ? SCAN_CACHE_ACTIVE_MAX_AGE_MS : SCAN_CACHE_MAX_AGE_MS;
      //  쉬는 기간이 바뀌었으면(남은 공간이 심각으로 내려가 1일 → 6시간) 디스크가 거의 그대로여도 다시 훑는다.
      if (c && c.picks === 0 && c.idle_days === idleDays && d.now() - c.at < ttl && Math.abs(disk.freeBytes - c.freeBytes) < SCAN_CACHE_DISK_DELTA) {
        return result({ need_bytes: need, shortfall_bytes: need, skip_counts: c.skip_counts ?? emptySkip(), fresh_by: c.fresh_by ?? emptyFresh(), cached: true, idle_hours: idleHours });
      }
    }

    let active;
    try { active = await withRealDirs(await d.collectActive()); } catch { return result({ outcome: "activity_unknown" }); }

    const cutoff = d.now() - idleDays * 86_400_000;
    const skip = emptySkip(), freshBy = emptyFresh();
    let picks = [];   // [{ worktree, root, rels:[{rel,bytes}], bytes, lastUsedMs }]
    let pickedBytes = 0, shortfall = 0;

    if (prm.mode === "apply_plan") {
      const planFile = path.join(d.runsRoot, String(prm.planTaskId), "plan.json");
      const plan = await fsp.readFile(planFile, "utf8").then((t) => JSON.parse(t)).catch(() => null);
      if (!plan || plan.v !== NODE_ACTION_CONTRACT || !Array.isArray(plan.picks)) return result({ ok: false, outcome: "plan_missing" });
      if (!(d.now() - Number(plan.created_at) <= PLAN_MAX_AGE_MS)) return result({ ok: false, outcome: "plan_stale" });
      for (const p of plan.picks) {
        //  계획의 경로는 미리보기가 쓴 **실제 경로**다. 지금도 실제 경로가 그대로이고 루트 안일 때만 — 루트 밖 · 그 사이 심링크로
        //   바뀐 자리는 손대지 않는다(검토 지적: 글자만 보는 루트 판정은 심링크를 통과시킨다).
        let root = null;
        for (const r of d.roots) { if ((await realInside(String(p.worktree), r)) === p.worktree) { root = r; break; } }
        if (!root) { skip.moved++; continue; }
        picks.push({ worktree: p.worktree, root, rels: (p.rels ?? []).map((x) => ({ rel: String(x.rel), bytes: Number(x.bytes) || 0 })), bytes: Number(p.bytes) || 0, lastUsedMs: p.last_used ?? null });
      }
      pickedBytes = picks.reduce((s, p) => s + p.bytes, 0);
    } else {
      const candidates = [];
      const meta = new Map();
      let scanned = 0;
      const all = [];
      for (const root of d.roots) for (const wt of await worktreesUnder(root, d.core.reposIn)) all.push({ wt, root });
      for (const { wt, root } of all) {
        scanned++;
        if (scanned % 10 === 0) d.emit({ type: "progress", v: NODE_ACTION_CONTRACT, phase: "scan", scanned, total: all.length });
        if (d.core.isWorktreeActive(wt, active)) { skip.active++; continue; }   // 작업 중 — git 도 안 부른다
        const lu = await worktreeLastUsedDetail(wt, d.gitDirOf);
        if (lu.ms == null) { skip.unknown_age++; continue; }
        if (lu.ms > cutoff) { skip.fresh++; if (lu.by) freshBy[lu.by]++; continue; }
        const plan = await d.ops.planReclaim(wt, { activeSessionDirs: active, skipCheck: true });
        const rels = plan.entries.filter((e) => e.kind === "derived").map((e) => ({ rel: e.rel, bytes: e.bytes }));
        meta.set(wt, { root, rels });
        candidates.push({ worktree: wt, reclaimableBytes: plan.reclaimableBytes, lastUsedMs: lu.ms, active: false });
      }
      const ev = d.core.planEviction({ candidates, disk: { ...disk, usedPct: 100 * (1 - disk.freeBytes / disk.totalBytes) }, policy });
      skip.empty += ev.skipped.empty;
      skip.unknown_age += ev.skipped.unknown_age;
      picks = ev.picks.map((c) => ({ worktree: c.worktree, root: meta.get(c.worktree).root, rels: meta.get(c.worktree).rels, bytes: c.reclaimableBytes, lastUsedMs: c.lastUsedMs }));
      pickedBytes = ev.pickedBytes;
      shortfall = prm.mode === "auto" ? Math.max(0, need - pickedBytes) : 0;
    }

    if (prm.mode === "preview") {
      await fsp.mkdir(d.runDir, { recursive: true });
      await fsp.writeFile(path.join(d.runDir, "plan.json"), JSON.stringify({
        v: NODE_ACTION_CONTRACT, created_at: d.now(), free_bytes: disk.freeBytes, total_bytes: disk.totalBytes,
        picks: picks.map((p) => ({ worktree: p.worktree, bytes: p.bytes, last_used: p.lastUsedMs, rels: p.rels })),
      }, null, 2));
      return result({ picked_bytes: pickedBytes, skip_counts: skip, fresh_by: freshBy, picks: picks.length, idle_hours: idleHours });
    }

    //  지우기 — 워크트리마다 **직전에** 다시 본다(작업 중인가 · 그 사이 쓰였나). 판정이 실패하면 그 자리에서 멈춘다.
    const evicted = [];
    let freed = 0, seq = 0, stoppedForActivity = false;
    for (const p of picks) {
      let act;
      try { act = await withRealDirs(await d.collectActive()); } catch { stoppedForActivity = true; break; }
      //  그 사이 자리가 심링크로 바뀌었거나 루트 밖으로 옮겨졌으면 손대지 않는다.
      if ((await realInside(p.worktree, p.root)) !== p.worktree) { skip.moved++; continue; }
      if (d.core.isWorktreeActive(p.worktree, act)) { skip.active++; continue; }
      const lu = await worktreeLastUsedDetail(p.worktree, d.gitDirOf);
      if (lu.ms == null || lu.ms > cutoff) { skip.fresh++; if (lu.by) freshBy[lu.by]++; continue; }
      //  지금도 «gitignored ∩ 파생물» 인 것만(사람이 본 계획이어도 그 사이 바뀌었을 수 있다).
      const now = await d.ops.planReclaim(p.worktree, { activeSessionDirs: act, skipCheck: true });
      if (now.active_session) { skip.active++; continue; }
      const nowDerived = new Map(now.entries.filter((e) => e.kind === "derived").map((e) => [e.rel, e.bytes]));
      const removed = [];
      let bytes = 0;
      for (const { rel } of p.rels) {
        if (!nowDerived.has(rel)) continue;
        const abs = path.join(p.worktree, rel);
        if (!insideRoot(abs, p.worktree)) continue;
        const ls = await fsp.lstat(abs).catch(() => null);
        if (!ls || ls.isSymbolicLink()) continue;
        //  중간 폴더가 심링크여도 워크트리 밖이다 — 그 부모의 실제 경로가 워크트리 안이어야 한다.
        const parentReal = await fsp.realpath(path.dirname(abs)).catch(() => null);
        if (!parentReal || !(parentReal === p.worktree || insideRoot(parentReal, p.worktree))) continue;
        try { await moveThenRemove(abs, p.root, d.now(), seq++); removed.push(rel); bytes += nowDerived.get(rel) ?? 0; }
        catch { /* 그 항목만 건너뛴다 */ }
      }
      if (removed.length) {
        freed += bytes;
        const rec = { at: new Date(d.now()).toISOString(), worktree: p.worktree, removed, bytes, restore: restoreHint(await topFiles(p.worktree)) };
        evicted.push(rec);
        await appendEvictionMarker(p.worktree, rec);
      }
      d.emit({ type: "progress", v: NODE_ACTION_CONTRACT, phase: "evict", done: evicted.length, freed_bytes: freed });
    }
    await fsp.mkdir(d.runDir, { recursive: true });
    await fsp.writeFile(path.join(d.runDir, "evicted.json"), JSON.stringify({ evicted }, null, 2));
    if (prm.mode === "auto") {
      const after = await d.disk().catch(() => null);
      await fsp.writeFile(cacheFile, JSON.stringify({ at: d.now(), freeBytes: after?.freeBytes ?? disk.freeBytes, picks: picks.length, skip_counts: skip, fresh_by: freshBy, idle_days: idleDays })).catch(() => {});
    }
    await pruneRuns(d.runsRoot).catch(() => {});
    return result({
      outcome: stoppedForActivity ? "activity_unknown" : "done",
      need_bytes: need, picked_bytes: pickedBytes, freed_bytes: freed,
      shortfall_bytes: prm.mode === "auto" ? Math.max(0, need - freed) : shortfall,
      skip_counts: skip, fresh_by: freshBy, idle_hours: idleHours,
    });
  } finally {
    await lock.release();
    //  예비 파일을 다시 만든다 — 남은 공간이 넉넉할 때만(빠듯하면 그 64MB 가 곧 장애가 된다).
    try {
      const after = await d.disk();
      if (after && after.freeBytes > RESERVE_BYTES * 8) {
        await fsp.mkdir(path.dirname(d.reserveFile), { recursive: true });
        //  ⚠ truncate 로 늘리면 희소 파일이라(APFS·ext4) 실제 블록을 안 잡는다 — 0 을 **써서** 잡아야 예비가 된다.
        const fh = await fsp.open(d.reserveFile, "w");
        try { const chunk = Buffer.alloc(1024 * 1024); for (let w = 0; w < RESERVE_BYTES; w += chunk.length) await fh.write(chunk); }
        finally { await fh.close(); }
      }
    } catch { /* 예비는 best-effort */ }
  }
}

/**
 * storage.report 한 회차 — 고정 범주 합계만. 지우지 않는다. 경로·이름은 결과에 싣지 않는다.
 * @param {{ categories: Record<string, string[]>, sizeOf: (paths:string[])=>Promise<number|null>,
 *           disk: ()=>Promise<{totalBytes:number,freeBytes:number}|null>, runDir: string, emit: Function }} d
 */
export async function runStorageReport(d) {
  d.emit({ type: "progress", v: NODE_ACTION_CONTRACT, phase: "start" });
  const disk = await d.disk().catch(() => null);
  const sizes = {};
  let measured = 0;
  for (const [cat, paths] of Object.entries(d.categories)) {
    const b = await d.sizeOf(paths).catch(() => null);
    sizes[cat] = b;
    if (Number.isFinite(b)) measured += b;
  }
  const used = disk ? disk.totalBytes - disk.freeBytes : null;
  const other = used != null ? Math.max(0, used - measured) : null;
  const out = { type: "result", v: NODE_ACTION_CONTRACT, ok: !!disk, outcome: disk ? "done" : "disk_unknown",
    total_bytes: disk?.totalBytes ?? null, free_bytes: disk?.freeBytes ?? null, categories: { ...sizes, other } };
  await fsp.mkdir(d.runDir, { recursive: true }).catch(() => {});
  await fsp.writeFile(path.join(d.runDir, "report.json"), JSON.stringify(out, null, 2)).catch(() => {});
  return out;
}
