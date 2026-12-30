// 연결마다 모델 목록을 새로 보고한다. 연결이 끝나면 agent의 teardown이 타이머를 해제한다.
import fs from "node:fs";
import WebSocket from "ws";
import { HARNESSES } from "../terminal/catalog.js";
import { cleanModelMenus, codexModelsCacheFile, readModelMenus, type ModelMenus } from "../terminal/harness-models.js";
import { askModelMenu, canAskModels, toldMenus } from "../terminal/member-model-menus.js";
import { perTenantState } from "../org/tenant-context.js";
import { guestMember, guestModelPoll } from "./guest-ai.js";
import type { HelloMsg, ModelsMsg } from "./protocol.js";

/** 도구에게 다시 묻는 간격(#6830). codex 는 켤 때마다 목록 파일을 새로 쓰지만, 오래 켜지 않은 컴퓨터의 파일에는 없어진 모델이 남는다. 다른 도구는 물어야만 안다. */
const ASK_EVERY_MS = 6 * 60 * 60_000;
const askedAt = perTenantState(() => new Map<string, number>());   // 연결이 끊겼다 이어져도 다시 묻지 않는다
async function askInstalled(installed: readonly string[]) {
  for (const h of HARNESSES) {
    if (!canAskModels(h.key) || !installed.includes(h.key) || Date.now() - (askedAt().get(h.key) ?? 0) < ASK_EVERY_MS) continue;
    askedAt().set(h.key, Date.now());
    await askModelMenu(h);
  }
}

async function localModels(installed: () => readonly string[]) {
  const file = codexModelsCacheFile();
  const modified = () => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
  const read = () => readModelMenus(f => fs.promises.readFile(f, "utf8"));
  let previous = modified(), codex = await read();
  const all = () => cleanModelMenus({ ...toldMenus(), ...codex });
  const initial = all();
  let sent = JSON.stringify(initial ?? {});
  const poll = async () => {
    await askInstalled(installed());
    const at = modified();
    if (at !== previous) {
      const menus = await read();
      if (menus || !at) { previous = at; codex = menus; } // 쓰는 도중이면 다음에 다시 읽는다.
    }
    const menus = all() ?? {}, text = JSON.stringify(menus);
    if (text === sent) return;
    sent = text;
    return menus;
  };
  return { initial, poll };
}

export async function reportNodeModels(
  ws: Pick<WebSocket, "readyState" | "send">, hello: Omit<HelloMsg, "models">,
  o: { run?: Parameters<typeof guestModelPoll>[0]; installed?: () => readonly string[] } = {},
): Promise<NodeJS.Timeout | null> {
  // 격리 실행은 파일 도우미를 기다리지 않고 연결부터 맺는다. 관리 프로그램의 목록은 보내지 않는다.
  const { initial, poll } = guestMember() ? { initial: null, poll: guestModelPoll(o.run) } : await localModels(o.installed ?? (() => hello.harnesses ?? []));
  if (ws.readyState !== WebSocket.OPEN) return null;
  ws.send(JSON.stringify({ ...hello, ...(initial ? { models: initial } : {}) } satisfies HelloMsg));
  const refresh = async () => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const models: ModelMenus | undefined = await poll();
    if (models && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "models", models } satisfies ModelsMsg));
  };
  void refresh();
  return setInterval(refresh, 60_000);
}
