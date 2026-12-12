// 떠 있는 세션에 **모델·추론강도 바꾸는 명령**을 넣는 통로 (#1758 · #4772 · #2439 · #6080).
//
//  POST /api/ui/terminal/sessions/:id/runtime 의 배달 부분을 떼어 낸 것이다. 리브 2턴 스윕(#6080)이 2턴 증류 지시를 넣기 직전에
//  같은 통로로 리브 세션을 증류 등급으로 올린다 — 통로를 두 벌로 두지 않는다(아웃박스·확인창·대화 런타임 규율이 한 곳에 있다).
//
//  세 갈래(라우트에 있던 판정 그대로):
//   ① 대화 런타임 세션(chat) — pane 이 셸이라 tmux 에 치면 bash 가 받는다(#2439). 프롬프트와 같은 통로(deliverPrompt)로 보낸다.
//   ② 노드(멤버 PC) 세션 — 아웃박스 배달자가 닿지 않는다. 릴레이(injectPrompt) 후 claude 면 확인창을 눌러 준다(#4772, best-effort).
//   ③ 이 박스의 세션 — 아웃박스에 control 로 넣는다(큐가 세션당 직렬이라 뒤에 넣는 프롬프트보다 먼저 들어간다). 잠깐 결말을 본다.
//  접근 판정·값 화이트리스트·codex 갈래 판정은 여기 없다 — 부르는 쪽(라우트: 사람 요청 · 스윕: 서버가 그 세션 주인을 안다)이 한다.
import { HttpError } from "../http/rest-util.js";
import type { Harness } from "./catalog.js";

export interface SwitchSendResult {
  via: "chat" | "node" | "box";
  /** 박스 갈래에서 아웃박스 결말을 봤나(아직 대기 중이면 false). 다른 갈래는 넣었으면 true. */
  settled: boolean;
  /** 박스 갈래에서 아웃박스가 «넣지 않은 까닭» (없으면 null). */
  failed: string | null;
}

/** 노드 세션의 화면 읽기·Enter — 확인창 처리(confirmRuntimeSwitch)와 codex 입력칸 판정이 함께 쓴다. */
export async function nodeSwitchExec(nodeId: string, sessionId: string): Promise<{ peek(): Promise<{ ok: boolean; pane?: string }>; enter(): Promise<void> }> {
  const { nodeRpc } = await import("../node/registry.js");
  return {
    peek: async () => {
      const r = await nodeRpc<{ ok?: boolean; pane?: string }>(nodeId, "outboxStep", { step: "peek", id: sessionId }).catch(() => null);
      return r && r.ok ? { ok: true, pane: String(r.pane ?? "") } : { ok: false };
    },
    enter: async () => { await nodeRpc(nodeId, "outboxStep", { step: "keys", id: sessionId, down: 0, enter: true }).catch(() => undefined); },
  };
}

/**
 * 명령(cmds — `/model opus` 같은 한 줄들)을 그 세션에 넣는다. 순서는 cmds 순서.
 *  · nodeId — remoteNodeOfSession 의 답(빈 문자열 = 이 박스).
 *  · beforeNodeInject — 노드 갈래에서 치기 직전에 부른다(라우트의 codex 입력칸 확인). 던지면 치지 않는다.
 *  · waitMs — 박스 갈래에서 아웃박스 결말을 기다리는 상한.
 */
export async function sendRuntimeCommands(sessionId: string, o: {
  harness: Harness; cmds: string[]; owner: string; nodeId: string; waitMs: number;
  beforeNodeInject?: () => Promise<void>;
}): Promise<SwitchSendResult> {
  const h = o.harness;
  const { sessionRuntimeMode } = await import("./session-runtime-mode.js");
  if (sessionRuntimeMode({ harness: h.key }) === "chat") {
    const { deliverPrompt } = await import("./deliver-prompt.js");
    for (const c of o.cmds) await deliverPrompt(sessionId, c, { owner: o.owner, nodeId: o.nodeId });
    return { via: "chat", settled: true, failed: null };
  }

  //  여기부터는 터미널 입력칸에 치는 길이다 — 사람이 치던 글을 치워 두는 키를 앞에 붙인다(catalog runtimeDraftStash).
  const typed = o.cmds.map((c) => (h.runtimeDraftStash ?? "") + c);
  if (o.nodeId) {
    const { injectPrompt } = await import("../node/session-inject.js");
    const { confirmRuntimeSwitch } = await import("./runtime-switch-confirm.js");
    const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
    const exec = await nodeSwitchExec(o.nodeId, sessionId);
    if (o.beforeNodeInject) await o.beforeNodeInject();
    for (const c of typed) {
      try { await injectPrompt(sessionId, c); }
      catch (e) {
        const msg = (e as Error)?.message ?? String(e);
        if (msg === "node-offline") throw new HttpError(503, "그 컴퓨터가 지금 연결돼 있지 않습니다.");
        if (msg.startsWith("node-unsupported-op:")) throw new HttpError(409, "그 컴퓨터의 라이블리가 오래돼 받지 못합니다. 업데이트가 필요합니다.");
        if (msg === "node-rpc-timeout") throw new HttpError(504, "그 컴퓨터가 응답하지 않습니다.");
        throw e;
      }
      //  #4772 — 그 컴퓨터의 화면을 읽고 확인창이면 Enter. 옛 번들은 못 읽어 "unknown" 으로 조용히 포기한다(명령은 이미 나갔다).
      //   다음 명령을 넣기 전에 이 명령의 확인창을 닫는다(두 번째 명령이 첫 창에 타이핑되는 것 방지).
      if (h.key === "claude") await confirmRuntimeSwitch(exec, { sleep }).catch(() => undefined);
    }
    return { via: "node", settled: true, failed: null };
  }
  const { enqueuePrompt, waitOutboxSettled } = await import("../sessions/session-outbox.js");
  const ids: number[] = [];
  for (const c of typed) ids.push((await enqueuePrompt(sessionId, c, { kind: "control" })).id);
  //  큐에 넣고 끝내지 않고 **잠깐 결말을 본다** — 입력창이 떠 있는 보통의 경우 몇 초 안에 끝난다. 아직 대기 중이면 그대로(settled=false) —
  //   로그인 화면에 멈춘 세션은 뜨는 즉시 배달자가 넣는다(아웃박스가 들고 있다).
  const done = await waitOutboxSettled(ids, o.waitMs);
  return { via: "box", settled: done.settled, failed: done.failed };
}
