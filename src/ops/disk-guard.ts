// 디스크 가드(#813 T5) — **차기 전에 막는다.**
//
// 왜: 2026-07-13 에 디스크가 100% 에 닿자 Postgres 가 crash recovery 에 갇혀 **로그인을 포함한 전 기능이 500** 이
//  됐고, 공간을 16GB 비워도 살아나지 않았다 — VM/컨테이너를 재시작해야 했다(수동 개입). 즉 디스크풀은 '느린
//  성능저하'가 아니라 **전면 다운 + 수동 복구**로 착지한다. 그러니 100% 에 닿기 **전에** 막아야 한다.
//  (지식: gateway-disk-leak-audit-2026-07-13)
//
// 무엇을 막나 — **디스크를 크게 쓰는 신규 작업만**: 세션 생성 · 레포 클론 · 파일 업로드.
//  ⚠ 읽기·기존 세션·DB 쓰기는 **막지 않는다.** 목적은 서비스를 죽이는 게 아니라 **더 못 붓게 하는 것**이다.
//   (그래서 /readyz 도 디스크 때문에 503 을 내지 않는다 — 멀쩡한 게이트웨이를 LB 에서 빼는 건 자해다.)
//
// 임계치는 관리탭 저장소 정책이 단일 출처(src/org/policies/storage-policy.ts) — 고객 박스는 .env 를 못 고친다.
//  #4780 — 사용률만이 아니라 **남은 공간도** 본다(위험 = 95% 이상 **이면서** 5GB 미만). 근거는 health.ts Thresholds 머리말.
import os from "node:os";
import { checkDisks, type Thresholds, type Level, FALLBACK_THRESHOLDS } from "./health.js";
import { onNode } from "../exec-topology.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";

export interface DiskState {
  usedPct: number;
  level: Level;
  path: string;
  availBytes: number;
}

// 쓰기 경로마다 statfs 를 때리면 낭비 → 짧게 캐시. 디스크는 초 단위로 급변하지 않는다.
//  등급(level)은 임계치로 정해지고 임계치는 워크스페이스마다 다를 수 있다 — 잰 곳과 임계치가 같을 때만 다시 쓴다.
const cache = new Map<string, { at: number; state: DiskState | null }>();
const TTL_MS = Number(process.env.DISK_GUARD_TTL_MS ?? 15_000);

/** 감시 대상 볼륨 중 **가장 나쁜 것**. 하나라도 위험하면 위험이다. 못 재면 null(가드는 통과 — 못 잰다고 서비스를 막지 않는다). */
export async function diskState(paths: string[], thresholds: Thresholds, now: () => number = Date.now): Promise<DiskState | null> {
  const key = JSON.stringify([paths, thresholds]), hit = cache.get(key);
  if (hit && now() - hit.at < TTL_MS) return hit.state;
  let worst: DiskState | null = null;
  try {
    for (const d of await checkDisks(paths, thresholds)) {
      if (!worst || d.usedPct > worst.usedPct) {
        worst = { usedPct: d.usedPct, level: d.level, path: d.path, availBytes: d.availBytes };
      }
    }
  } catch (err) {
    logger.warn({ err }, "디스크 상태 확인 실패 — 가드는 통과시킨다(못 잰다고 서비스를 막지 않는다)");
    worst = null;
  }
  cache.set(key, { at: now(), state: worst });
  return worst;
}

export function invalidateDiskState(): void {
  cache.clear();
}

/**
 * 507 Insufficient Storage — 정체불명 500 대신 **무엇을 해야 하는지** 말해준다.
 *  t 를 주면 막는 기준을 한 문장으로 싣는다 — 얼마나 비워야 다시 열리는지 사람이 셈할 수 있게(#4780).
 *  ⚠ 노드(사람 컴퓨터)에서 찬 건 **그 컴퓨터의 디스크**다. 전체 설정 ▸ 서버 ▸ 저장 공간 는 서버 디스크를 보여 주므로 그리로 보내면
 *   헛걸음이다(2026-10-16 맥미니 노드 실측 문구가 그랬다). 화면에선 다른 컴퓨터로 볼 수 있어 «이 컴퓨터» 대신 이름을 댄다.
 */
export function diskFullError(what: string, st: DiskState, t?: Thresholds): HttpError {
  // #5564 — 위험 비율 0 은 «비율을 보지 않는다» 다. 그때 «사용률이 0% 이상이고» 는 뜻 없는 말이라 남은 공간만 말한다.
  const rule = !t ? ""
    : t.criticalFreeBytes
      ? t.criticalPct > 0
        ? `사용률이 ${t.criticalPct}% 이상이고 남은 공간이 ${fmtMb(t.criticalFreeBytes)}보다 적으면 새 작업을 막습니다. `
        : `남은 공간이 ${fmtMb(t.criticalFreeBytes)}보다 적으면 새 작업을 막습니다. `
      : `사용률이 ${t.criticalPct}% 이상이면 새 작업을 막습니다. `;
  const hint = onNode()
    ? `노드 컴퓨터(${os.hostname()})의 디스크에서 공간을 비우세요.`
    : `전체 설정 ▸ 서버 ▸ 저장 공간 에서 프로젝트 워크스페이스를 정리하거나 디스크를 늘리세요.`;
  return new HttpError(
    507,
    `디스크 공간이 부족해 ${what}을(를) 시작할 수 없습니다 (${st.usedPct}% 사용, ${fmtMb(st.availBytes)} 남음). ${rule}${hint}`,
  );
}

function fmtMb(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, "")}GB` : `${Math.round(bytes / 1024 ** 2)}MB`;
}

/**
 * 디스크를 크게 쓰는 작업 **직전**에 부른다. 위험(기본: 95% 이상이면서 5GB 미만)이면 507 로 거부한다.
 * 경고(85%, 또는 95% 를 넘었어도 5GB 넘게 남음)에선 막지 않고 로그만 — 아직은 쓸 수 있다.
 * 상태를 못 재면 **통과**시킨다(가드가 못 재는 이유로 서비스를 막는 건 과잉).
 */
export async function assertDiskWritable(what: string, paths: string[], thresholds: Thresholds = FALLBACK_THRESHOLDS): Promise<void> {
  const st = await diskState(paths, thresholds);
  if (!st) return;
  if (st.level === "critical") {
    logger.error({ what, usedPct: st.usedPct, availBytes: st.availBytes, path: st.path }, "디스크 위험 — 신규 작업 차단");
    throw diskFullError(what, st, thresholds);
  }
  if (st.level === "warn") {
    logger.warn({ what, usedPct: st.usedPct, availBytes: st.availBytes, path: st.path }, "디스크 경고 — 아직 허용하지만 정리가 필요하다");
  }
}

// ── ENOSPC 인식 ───────────────────────────────────────────────────────
// 가드를 통과했어도 작업 도중 디스크가 찰 수 있다(경계에서). 그때 나가는 건 지금 정체불명 500 이라
//  사용자도 운영자도 원인을 모른다. ENOSPC 는 원인이 명확하니 그대로 말해준다.
//  ⚠ Node 의 errno 뿐 아니라 **자식 프로세스(git clone 등)의 stderr 문구**도 잡아야 한다 — 그쪽이 훨씬 흔하다.
const ENOSPC_TEXT = /ENOSPC|no space left on device|디스크.*부족|quota exceeded/i;

export function isDiskFullError(err: unknown): boolean {
  if (!err) return false;
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "ENOSPC" || code === "EDQUOT") return true;
  const msg = err instanceof Error ? `${err.message}` : String(err);
  return ENOSPC_TEXT.test(msg);
}

/** 자식 프로세스 실패 문자열(git stderr 등)에서 디스크 부족을 판정. */
export function isDiskFullText(text: string | undefined | null): boolean {
  return !!text && ENOSPC_TEXT.test(text);
}

// ── 주기 감시는 box-watch.ts 로 이관(#813) ──────────────────────────────
// 여기서 로그만 찍던 것을, 이제 **디스크 + DB 를 함께 보고 등록된 웹훅으로 밀어서 알리는** box-watch 가 맡는다.
//  (이 파일은 '가드'와 '상태 조회'만 — 감시·경보는 box-watch 의 책임이다.)
// 남은 stopDiskWatch/startDiskWatch 는 없다: src/ops/box-watch.ts 의 startBoxWatch 를 쓴다.
