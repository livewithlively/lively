// 연결마다 모델 목록을 새로 보고한다. 연결이 끝나면 agent의 teardown이 타이머를 해제한다.
import fs from "node:fs";
import WebSocket from "ws";
import { codexModelsCacheFile, readModelMenus, type ModelMenus } from "../terminal/harness-models.js";
import { guestMember, guestModelPoll } from "./guest-ai.js";
import type { HelloMsg, ModelsMsg } from "./protocol.js";

async function localModels() {
  const file = codexModelsCacheFile();
  const modified = () => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
  const read = () => readModelMenus(f => fs.promises.readFile(f, "utf8"));
  let previous = modified();
  const initial = await read();
  const poll = async () => {
    const at = modified();
    if (at === previous) return;
    const menus = await read();
    if (!menus && at) return; // 쓰는 도중이면 다음에 다시 읽는다.
    previous = at;
    return menus ?? {};
  };
  return { initial, poll };
}

export async function reportNodeModels(
  ws: Pick<WebSocket, "readyState" | "send">, hello: Omit<HelloMsg, "models">,
  run?: Parameters<typeof guestModelPoll>[0],
): Promise<NodeJS.Timeout | null> {
  // 격리 실행은 파일 도우미를 기다리지 않고 연결부터 맺는다. 관리 프로그램의 목록은 보내지 않는다.
  const guest = guestMember();
  const { initial, poll } = guest ? { initial: null, poll: guestModelPoll(run) } : await localModels();
  if (ws.readyState !== WebSocket.OPEN) return null;
  ws.send(JSON.stringify({ ...hello, ...(initial ? { models: initial } : {}) } satisfies HelloMsg));
  const refresh = async () => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const models: ModelMenus | undefined = await poll();
    if (models && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "models", models } satisfies ModelsMsg));
  };
  if (guest) void refresh();
  return setInterval(refresh, 60_000);
}
