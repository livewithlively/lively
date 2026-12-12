// 노드 작업 결과 알림(#6097) — 실패 · 목표 미달을 **노드 주인 ∪ 의뢰자**에게. 매니지드엔 cron-watch 가 없어 이게 유일한 통로다.
//
//  무엇을 울리나(그 밖은 조용히 — 정리는 30분마다 돈다)
//   · 실패(접수 거절 · 판 실패) — kit_outdated 면 «lively update», disk_full 이면 «디스크가 가득», 그 밖은 «정리가 실패».
//   · 목표 미달(shortfall > 0) — «파생물로는 목표에 못 닿는다. 큰 것은 [저장 공간] 에서 직접 확인».
//  같은 사실은 12시간에 한 번(dedupe_key 노드 × 사유). 앱은 증류 실패 알림과 같은 빌트인(ai-session — 알림 권한을 선언한 빌트인).
//  던지지 않는다 — 스케줄러 tick 을 깨면 안 된다.
import { getNode } from "../node/store.js";

export const NODE_ACTION_NOTICE_APP = "ai-session";
export const NODE_ACTION_NOTICE_COOLDOWN_MS = 12 * 60 * 60_000;
/** 누르면 갈 곳 — [내 설정 ▸ 내 컴퓨터]. 관리자는 같은 패널에서 공유 컴퓨터를 본다. */
export const NODE_ACTION_NOTICE_HREF = "#/system/me-nodes";

const gb = (b: unknown): string => (typeof b === "number" && Number.isFinite(b) ? `${(b / 1e9).toFixed(1)}GB` : "?");

/** (순수) 알림 한 건의 모양 — 울릴 일이 아니면 null. */
export function nodeActionNotice(o: {
  nodeId: string; nodeName: string; action: string; ok: boolean; reason: string | null;
  feedback: Record<string, unknown> | null;
}): { title: string; body: string; href: string; dedupe_key: string } | null {
  if (o.action !== "storage.evict") {
    //  지금은 정리만 알린다(보고서는 사람이 [저장 공간] 을 눌러 띄우는 것이라 실패도 화면에서 바로 보인다).
    return null;
  }
  const where = `컴퓨터 «${o.nodeName}»`;
  const outcome = typeof o.feedback?.outcome === "string" ? o.feedback.outcome : null;
  if (!o.ok || o.reason) {
    const r = o.reason ?? outcome ?? "failed";
    if (r === "kit_outdated") {
      return { title: "저장 공간 자동 정리가 멈췄어요", href: NODE_ACTION_NOTICE_HREF, dedupe_key: `node-action:${o.nodeId}:kit_outdated`,
        body: `${where} 의 lively 가 정리 작업을 모르는 옛 버전이에요. 그 컴퓨터에서 \`lively update\` 를 실행하면 다시 돕니다.` };
    }
    if (r === "disk_full") {
      return { title: "디스크가 가득 차 정리를 시작하지 못했어요", href: NODE_ACTION_NOTICE_HREF, dedupe_key: `node-action:${o.nodeId}:disk_full`,
        body: `${where} 의 디스크에 정리 기록을 쓸 자리도 없어요. 큰 파일을 직접 지워 공간을 조금 만든 뒤 [내 컴퓨터] 에서 [정리] 를 눌러 주세요.` };
    }
    return { title: "저장 공간 자동 정리가 실패했어요", href: NODE_ACTION_NOTICE_HREF, dedupe_key: `node-action:${o.nodeId}:failed`,
      body: `${where} 의 정리 작업이 끝나지 못했어요(${r}). [내 컴퓨터] 에서 최근 기록을 확인해 주세요.` };
  }
  const shortfall = Number(o.feedback?.shortfall_bytes);
  if (Number.isFinite(shortfall) && shortfall > 0 && outcome === "done") {
    return { title: "자동 정리로는 공간이 모자라요", href: NODE_ACTION_NOTICE_HREF, dedupe_key: `node-action:${o.nodeId}:shortfall`,
      body: `${where} 에서 다시 만들 수 있는 파일(node_modules · 빌드 결과물)을 ${gb(o.feedback?.freed_bytes)} 지웠지만 목표까지 ${gb(shortfall)} 가 모자라요. `
        + `라이블리 바깥의 큰 파일이나 오래된 프로젝트는 직접 정리해야 해요 — [내 컴퓨터 ▸ 저장 공간] 에서 무엇이 큰지 볼 수 있어요.` };
  }
  return null;
}

type NotifyFn = (input: {
  appId: string; memberId: string; title: string; body: string; href: string; dedupe_key: string; cooldownMs: number;
}) => Promise<{ ok: boolean }>;

/** 노드 주인 ∪ 의뢰자에게 보낸다(같은 사람이면 한 번). 보낸 사람 수를 돌려준다. */
export async function notifyNodeActionOwner(
  o: { nodeId: string; requester: string; action: string; ok: boolean; reason: string | null; feedback: Record<string, unknown> | null },
  notify?: NotifyFn,
): Promise<number> {
  try {
    const node = await getNode(o.nodeId).catch(() => null);
    const n = nodeActionNotice({ nodeId: o.nodeId, nodeName: node?.name || o.nodeId, action: o.action, ok: o.ok, reason: o.reason, feedback: o.feedback });
    if (!n) return 0;
    const send: NotifyFn = notify ?? (async (i) => (await import("../apps/notify.js")).notifyMember(i));
    const to = [...new Set([node?.owner_member ?? null, o.requester].filter((x): x is string => typeof x === "string" && x.length > 0))];
    let sent = 0;
    for (const memberId of to) {
      const r = await send({ appId: NODE_ACTION_NOTICE_APP, memberId, ...n, cooldownMs: NODE_ACTION_NOTICE_COOLDOWN_MS }).catch(() => ({ ok: false }));
      if (r.ok) sent++;
    }
    return sent;
  } catch {
    return 0;
  }
}
