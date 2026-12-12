// 하네스 자산 하나를 구성원의 각 컴퓨터가 어느 판으로 받았는지 — 세션훅 관측(harness_snapshot)과 판 이력으로 계산한다.
//  관측은 «마지막으로 본 것» 이다. 그 컴퓨터가 세션을 열지 않으면 at 이 멈춰 있고, 같은 컴퓨터에서 다른 하네스가 보고하면
//  그 하네스의 관측으로 바뀐다(관측 키가 컴퓨터 하나다). 관측은 구성원 주장이라 준수 증빙으로 쓰지 않는다.
import type { HarnessSnapshots } from "./store/members.js";

export interface AssetVersionMark { version: number; hash: string }

// current = 현재 판 · older = 판 번호를 아는 옛 판 · unknown = 판을 모름(hash 를 보내지 않는 키트, 이력에 없는 hash)
//  · shadowed = 같은 자리의 구성원 파일이 라이블리 판을 가렸다.
export type DeliveryStatus = "current" | "older" | "unknown" | "shadowed";

export interface DeliveredCopy {
  machine_id: string;
  host: string | null;
  harness: string | null;
  at: string | null;
  managed: boolean;
  hash: string | null;
  version: number | null;
  current: boolean;
  status: DeliveryStatus;
}

// 같은 내용이 여러 판에 걸칠 수 있다(표시용 칸만 바꾼 저장은 content_hash 가 그대로다) — 그중 가장 최근 판으로 푼다.
export function resolveDeliveredVersion(
  hash: string | null,
  latest: { version: number; content_hash: string | null },
  marks: AssetVersionMark[],
): { version: number | null; current: boolean } {
  if (!hash) return { version: null, current: false };
  if (latest.content_hash && hash === latest.content_hash) return { version: latest.version, current: true };
  let best: number | null = null;
  for (const m of marks) if (m.hash === hash && m.version < latest.version && (best === null || m.version > best)) best = m.version;
  return { version: best, current: false };
}

export function deliveriesOf(
  asset: { id: string; kind: string },
  snapshots: HarnessSnapshots,
  latest: { version: number; content_hash: string | null },
  marks: AssetVersionMark[],
): DeliveredCopy[] {
  const out: DeliveredCopy[] = [];
  for (const [machineId, snap] of Object.entries(snapshots)) {
    const seen = (snap.assets ?? []).find((a) => a.id === asset.id && a.kind === asset.kind);
    if (!seen) continue;
    const hash = seen.managed && seen.hash ? seen.hash : null;
    const resolved = resolveDeliveredVersion(hash, latest, marks);
    const status: DeliveryStatus = !seen.managed ? "shadowed"
      : resolved.current ? "current" : resolved.version === null ? "unknown" : "older";
    out.push({
      machine_id: machineId, host: snap.host ?? null, harness: snap.harness ?? null, at: snap.at ?? null,
      managed: !!seen.managed, hash, ...resolved, status,
    });
  }
  return out.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
}
