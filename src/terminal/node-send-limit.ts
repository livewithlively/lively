// 노드에 직접 보내는 말의 상한.
//
// 이 길은 노드가 받을 때까지 데이터베이스 연결 하나를 쥔다(session-state acceptPrompt — 그동안 담당을 바꾸지 못하게). 연결은 프로세스에
// 스무 개뿐이라, 답하지 않는 컴퓨터 한 대로 말이 몰려도 그 컴퓨터는 둘까지만 쥐고 모두 합쳐 여덟을 넘지 않는다. 넘치는 말은 연결을 잡기
// 전에 온 순서대로 기다린다.
import { currentTenant } from "../org/tenant-context.js";

const ALL_NODES = 8, ONE_NODE = 2;

interface Gate { limit: number; open: number; waiting: Array<() => void> }
const everyone: Gate = { limit: ALL_NODES, open: 0, waiting: [] };
const nodes = new Map<string, Gate>();

async function enter(gate: Gate): Promise<void> {
  if (gate.open < gate.limit) gate.open++;
  else await new Promise<void>(go => gate.waiting.push(go));   // 나가는 쪽이 제 자리를 그대로 넘긴다
}
function leave(gate: Gate): void {
  const next = gate.waiting.shift();
  if (next) next(); else gate.open--;
}

export async function withNodeSend<T>(nodeId: string, send: () => Promise<T>): Promise<T> {
  const key = JSON.stringify([currentTenant()?.id ?? "", nodeId]);
  let node = nodes.get(key);
  if (!node) nodes.set(key, node = { limit: ONE_NODE, open: 0, waiting: [] });
  await enter(node);
  try {
    await enter(everyone);
    try { return await send(); } finally { leave(everyone); }
  } finally {
    leave(node);
    if (!node.open) nodes.delete(key);
  }
}
