// 복원이 «그 대화를 쥔 프로세스가 그 컴퓨터에 살아 있나» 를 묻는다 (#6163). 순수 — 노드 RPC·지원 판정은 주입으로 받는다.
//
// 왜: 노드 세션 복원(routes restore)은 노드에 «그 tmux 판이 끝났나»(gone)만 물었다. 맥 노드가 과부하로 tmux 서버를 하나 더 띄우면
//  (지식 tmux-socket-takeover-attach-startserver-4605) 옛 서버의 판은 안 보이는데 그 판의 하네스는 살아서 일한다 — gone 은 «끝났다» 를
//  답하고, 복원은 `--resume <대화>` 로 같은 대화를 한 번 더 띄웠다. 2026-12-12 맥미니: 6개 대화가 두 곳에서 같은 기록 파일에 썼다.
//  그 컴퓨터의 대화 확인(convProbe — #6089)이 «쥔 프로세스» 를 잰다(Claude ~/.claude/sessions/<pid>.json · Codex·Cursor 파일을 쥔 프로세스).
// 규칙:
//  · 쥔 프로세스가 있다(확답) → 그 pid(·라이블리 세션 id)를 돌려준다 — 라우트는 새로 띄우지 않고 409(사람이 고르면 force).
//  · 없다 · 모른다(옛 번들 · 무응답 · 그 하네스를 못 잰다) → null — 종전대로 간다(모르면 막지 않는다 — 복원이 막다른 길이 되지 않게).
import { RESUMABLE_ON_NODE } from "../sessions/archived-resume.js";

export interface ConvHolder {
  pid: number;
  name?: string;
  /** 그 프로세스가 도는 라이블리 세션 id(새 번들만 싣는다 — #6123) */
  box?: string;
}

const BOX_RE = /^box-[a-z0-9-]+-[a-f0-9]{8}$/;

export async function conversationHolderOnNode(o: {
  nodeId: string; owner: string; harness: string; convId: string; hostProfile?: boolean;
  supports: (nodeId: string, op: string) => boolean;
  rpc: (nodeId: string, op: string, args: Record<string, unknown>) => Promise<unknown>;
}): Promise<ConvHolder | null> {
  const harness = String(o.harness || "claude");
  if (!o.convId || !RESUMABLE_ON_NODE.has(harness) || !o.supports(o.nodeId, "convProbe")) return null;
  const a = await o.rpc(o.nodeId, "convProbe", {
    user: { userId: o.owner }, harness, convId: o.convId, cwd: "", ...(o.hostProfile === undefined ? {} : { hostProfile: o.hostProfile }),
  }).catch(() => null) as { running?: { pid?: unknown; name?: unknown; box?: unknown } | null } | null;
  const pid = Number(a?.running?.pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const name = typeof a?.running?.name === "string" && a.running.name ? a.running.name.slice(0, 40) : undefined;
  const box = typeof a?.running?.box === "string" && BOX_RE.test(a.running.box) ? a.running.box : undefined;
  return { pid, ...(name ? { name } : {}), ...(box ? { box } : {}) };
}

/** 복원을 멈출 때 사람에게 보일 말 — 그 세션 자신이 아직 도는지(tmux 갈림) · 다른 세션에서 도는지 가른다. */
export function heldRestoreMessage(id: string, h: ConvHolder): string {
  const where = h.box && h.box !== id ? `다른 세션(${h.box})의 프로세스 ${h.pid}` : `그 컴퓨터의 프로세스 ${h.pid}`;
  return `이 대화는 ${where}에서 아직 돌고 있어 새로 띄우지 않았습니다 — 같은 대화를 두 곳에서 이으면 기록이 섞입니다.`
    + (h.box && h.box !== id ? "" : " 세션이 화면에서 사라졌는데 이렇게 나오면 그 컴퓨터의 tmux 서버가 둘로 갈렸을 수 있습니다.")
    + " 그 프로세스를 먼저 끝낸 뒤 다시 되살려 주세요. [강제로 되살리기]를 누르면 옛 프로세스가 살아 있는 채로 하나 더 떠, 같은 대화가 두 곳에서 돕니다.";
}
