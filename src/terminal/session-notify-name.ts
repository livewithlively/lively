import { sessionNotifyName } from "../../kit/client-core/notify.mjs";
import { hostOwnedCentralSessions, nodeSessionsFor } from "../node/registry.js";
import { SESSION_ID_RE } from "../org/auth/agent-identity.js";
import { sessionActivityTitle } from "./phase.js";
import { tmux } from "./tmux-exec.js";

export interface NotifySessionInfo {
  label: string | null;
  savedLabel?: string | null;
  title?: string;
  nodeId?: string;
  dir?: string | null;
}

interface NameSources {
  nodeSessionsFor: (owner: string) => NameRow[];
  hostOwnedCentralSessions: () => NameRow[] | null;
  tmux: (args: string[]) => Promise<string>;
}
type NameRow = { id: string; owner: string; node?: { id: string }; label: string; title?: string };
const sources: NameSources = { nodeSessionsFor, hostOwnedCentralSessions, tmux };

// #6452 — 이름 칸에 번호만 남은 세션은 화면처럼 작업 제목을 쓴다. 완료를 기다리는 6초 사이에
// 제목이 바뀔 수 있어 발행할 때 같은 소유자·기기의 목록을 확인한다. 노드의 터미널은 중앙에서 읽지 않는다.
export async function phaseNotifyName(id: string, owner: string, info: NotifySessionInfo, read = sources): Promise<string> {
  const name = sessionNotifyName(id, info.label, info.savedLabel);
  if (name) return name;
  const rows = info.nodeId ? read.nodeSessionsFor(owner) : read.hostOwnedCentralSessions();
  if (rows) {
    const live = rows.find(s => s.id === id && s.owner === owner && (!info.nodeId || s.node?.id === info.nodeId));
    return sessionNotifyName(id, live?.label, live?.title, info.title);
  }
  // 전용 호스트가 없는 중앙 세션만 한 번 읽는다. 종료로 사라진 경우에도 알림은 보낸다.
  if (!SESSION_ID_RE.test(id)) return "";
  const raw = await read.tmux(["display-message", "-p", "-t", id, "#{@box_label}\t#{@box_harness}\t#{pane_title}"]).catch(() => "");
  const [label, harness, title] = raw.split("\t");
  return sessionNotifyName(id, label, sessionActivityTitle(title, harness));
}
