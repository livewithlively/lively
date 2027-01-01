// 매번 새 질문을 받았을 때만 한 번 더 읽는다. 활성 수집이 있으면 그 수집의 저장까지 기다린다.
// 전송을 재시도하거나 알림 조건을 바꿀 때, 주기적으로 제안할 때는 이 경로에 들어오지 않는다.
import { setTimeout as pause } from "node:timers/promises";
import type { LivelyUser } from "../context.js";
import type { ReplyRead } from "../org/collect/personal-refresh.js";
import type { CollectRunView } from "./collect-run.js";

type ReadDeps = {
  busy(): Promise<boolean>;
  start(): Promise<{runId: string; units?: number}>;
  read(id: string): Promise<Pick<CollectRunView, "state" | "ingest">>;
  wait(ms: number): Promise<unknown>;
  now(): number;
};

export async function waitForReplyRead(d: ReadDeps, selected: number | undefined): Promise<boolean> {
  const end = d.now() + 25_000;
  try {
    // 주기 확인이 시작된 뒤 글이 올라왔을 수 있어, 앞선 수집의 결과를 새 확인으로 대신하지 않는다.
    while (await d.busy()) {
      if (d.now() >= end) return false;
      await d.wait(1000);
    }
    if (d.now() >= end) return false;
    const run = await d.start();
    while (d.now() < end) {
      await d.wait(1200);
      const { state, ingest } = await d.read(run.runId);
      if (state === "running" || ingest?.state === "running") continue;
      return ingest?.state === "done" && ingest.mode === "collect" && ingest.partial === false &&
        !!run.units && run.units === ingest.units && (selected === undefined || selected === run.units);
    }
  } catch {
    // 수집 실행 자체의 기록과 복구는 일반 수집이 맡는다. 연결 오류 원문을 슬랙에 넘기지 않는다.
  }
  return false;
}

export async function refreshForReply(user: LivelyUser, request: ReplyRead, selected: number) {
  if (request.provider === "claude") {
    const { getClaudeCollectRunner } = await import("../org/store/runtime-config.js");
    if (await getClaudeCollectRunner() !== "direct") return "periodic";
  }
  const { runningCollectOwners, startCollectRun, readCollectRun } = await import("./collect-run.js");
  const { collectRunBusy } = await import("../org/collect/run-log.js");
  const complete = await waitForReplyRead({
    busy: async () => runningCollectOwners().has(request.member) || await collectRunBusy(request.member),
    start: () => startCollectRun(user, {provider:request.provider, mode:"collect", app:"slack", replyRead:request}),
    read: id => readCollectRun(user,id), wait: pause, now: Date.now,
  }, request.sources ? undefined : selected);
  return complete ? "updated" : "unconfirmed";
}
