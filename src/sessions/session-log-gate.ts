// 대화 기록을 중앙에 남겨도 되는가. 훅이 올리는 길(session-log-routes)과, 끊겨도 이어받으려고 확정하는 길(agent-runtime/box-live)이 같은 문을 지난다(#6706).
import { captureMode, type SessionMode } from "../org/auth/agent-identity.js";
import { getRuntimeConfig, listEnabledHooks } from "../org/store.js";
import { currentTenant } from "../org/tenant-context.js";
import { itemsPool } from "../db/client.js";
import { sessionOwner } from "../v6/session-log-store.js";

// append 인가 판정(순수) — 프라이버시가 걸린 게이트라 HTTP 없이 단위검증한다. ok면 null, 막으면 {status,message}.
//  ① enabled 꺼짐 → 403(조직이 안 켰으면 저장 안 함) ② 정책 밖 하네스 → 403 ③ 소유자 아님 → 403
//  ④ 오프셋 형식 오류 → 400. requester 부재 → 403(신원 필수).
export interface AppendGateInput {
  enabled: boolean; harnesses: string[];
  requester: string; harness: string | null; owner: string | null; atOffset: number;
  purged?: boolean;   // 이 좌표가 완전 삭제된 적 있나(#1850) — 있으면 다시 받지 않는다.
  mode: SessionMode;  // 보낸 실행 세션의 모드(#5048, requestCapture) — normal 이 아니면 받지 않는다. 필수: 빠뜨린 호출자가 게이트를 조용히 잃지 않게.
}
export function checkAppendGate(g: AppendGateInput): { status: number; message: string } | null {
  if (!g.requester) return { status: 403, message: "사용자 신원이 없습니다" };
  if (!Number.isFinite(g.atOffset) || g.atOffset < 0 || Math.floor(g.atOffset) !== g.atOffset) return { status: 400, message: "at(오프셋)은 0 이상 정수여야 합니다" };
  // 🔑 묘비 게이트(#1850) — 소유자가 완전 삭제한 세션은 **다시 받지 않는다**. 이게 없으면 삭제로 워터마크가 0이
  //  된 자리에 캡처 훅이 다음 턴에 전문을 처음부터 다시 올려 **지운 것이 부활한다**(세션이 아직 살아 있을 때).
  //  enabled 검사보다 앞에 둔다 — 조직 스위치와 무관하게 개인의 삭제 결정이 우선한다.
  if (g.purged) return { status: 410, message: "완전 삭제된 세션입니다 — 이 기록은 다시 수집하지 않습니다" };
  // 모드 게이트(#5048) — 읽기전용·인코그니토 세션의 대화는 받지 않는다. 묘비와 같은 자리(조직 스위치보다 앞)다:
  //  세션을 연 사람이 «남기지 않는다» 를 고른 것이라 조직이 수집을 켰어도 그 선택이 우선한다.
  if (g.mode !== "normal") return { status: 403, message: `${g.mode === "incognito" ? "인코그니토" : "읽기전용"} 세션은 대화 기록을 남기지 않습니다` };
  if (!g.enabled) return { status: 403, message: "세션 공유가 꺼져 있습니다(관리탭 ▸ 세션 공유에서 켜세요)" };
  if (g.harness && !g.harnesses.includes(g.harness)) return { status: 403, message: `하네스 '${g.harness}' 는 수집 대상이 아닙니다` };
  if (g.owner && g.owner !== g.requester) return { status: 403, message: "이 세션 로그의 소유자가 아닙니다" };
  return null;
}

//  기록은 조직 훅이 올린다. 조직이 그 훅을 끄거나 그 사람을 빼거나 본인이 끄면 평소의 기록이 없다. 턴마다 여러 번 묻는 값이라 잠깐 기억한다.
/** 대화 기록을 올리는 조직 훅. 턴이 끝날 때 돈다. */
export const CAPTURE_HOOK = "session-log-capture";
const HOOK_MS = 30_000, captures = new Map<string, { at: number; on: Promise<boolean> }>();
/** 기억을 비운다. 시험에서만 부른다. */
export const forgetCaptures = (): void => captures.clear();
function captured(owner: string, harness: string): Promise<boolean> {
  const key = JSON.stringify([currentTenant()?.id ?? "", owner, harness]);
  let known = captures.get(key);
  if (!known || Date.now() - known.at > HOOK_MS) {
    if (captures.size > 2_000) captures.clear();
    captures.set(key, known = { at: Date.now(), on: listEnabledHooks(harness, owner).then((l) => l.some((h) => h.id === CAPTURE_HOOK)) });
    known.on.catch(() => captures.delete(key));
  }
  return known.on;
}

/**
 * 이 세션의 대화를 중앙에 남겨도 되나. 다른 길로 저장하면서 이 문을 지나지 않으면, 사람이 남기지 않기로 한 대화가 남는다.
 * 완전 삭제는 어느 컴퓨터의 이름으로 지웠든 같은 대화다. 조회하지 못하면 던진다. 모르면 남기지 않는다.
 */
export async function mayKeepLog(s: { nodeId: string; conversation: string; harness: string; owner: string; read_only: boolean; incognito: boolean }): Promise<boolean> {
  const [cfg, owner, purged] = await Promise.all([getRuntimeConfig().then((c) => c.session_share), sessionOwner(s.nodeId, s.conversation),
    itemsPool.query("SELECT 1 FROM session_purged WHERE session_id=$1 LIMIT 1", [s.conversation]).then((r) => r.rows.length > 0)]);
  return !checkAppendGate({ enabled: cfg.enabled, harnesses: cfg.harnesses, requester: s.owner, harness: s.harness, owner, atOffset: 0, purged, mode: captureMode("normal", s) })
    && await captured(s.owner, s.harness);
}
