// 매번 새 질문을 받았을 때만 한 번 더 읽는다. 활성 수집이 있으면 그 수집의 저장까지 기다린다.
// 전송을 재시도하거나 알림 조건을 바꿀 때, 주기적으로 제안할 때는 이 경로에 들어오지 않는다.
import { setTimeout as pause } from "node:timers/promises";
import type { LivelyUser } from "../context.js";
import type { ReplyRead } from "../org/collect/personal-refresh.js";
import type { CollectRunView } from "./collect-run.js";

type ReadDeps = {
  direct?(): Promise<boolean>;
  busy(): Promise<boolean>;
  start(expiresAt: number): Promise<{runId: string; units?: number}>;
  read(id: string): Promise<Pick<CollectRunView, "state" | "ingest">>;
  wait(ms: number): Promise<unknown>;
  now(): number;
};

function savedEveryRoom(ingest: CollectRunView["ingest"], units: number | undefined, selected: number | undefined) {
  if (!units || (selected !== undefined && selected !== units) ||
      ingest?.state !== "done" || ingest.mode !== "collect" || ingest.partial !== false ||
      ingest.units !== units || ingest.proof_held !== 0) return false;
  const rows = ingest.per_unit;
  return Array.isArray(rows) && rows.length === units &&
    rows.every(row => Number.isSafeInteger(row?.id) && row.complete === true && row.conflicts === 0 &&
      row.failed === 0 && !row.unparsed && !row.reason && !row.proof &&
      (selected === undefined ? row.originals_confirmed === true : row.originals_confirmed === undefined)) &&
    new Set(rows.map(row => row.id)).size === units;
}

export async function waitForReplyRead(d: ReadDeps, selected: number | undefined, budgetMs = 25_000): Promise<"updated" | "unconfirmed" | "periodic"> {
  const end = d.now() + budgetMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Error("새 글을 확인할 시간이 지났습니다");
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(timeout), budgetMs);
  });
  // 대기를 끝낸 뒤 늦게 도착한 응답이 다음 읽기를 시작하지 않게 한다.
  async function within<T>(work: () => Promise<T>) {
    if (d.now() >= end) throw timeout;
    const result = await Promise.race([work(), deadline]);
    if (d.now() >= end) throw timeout;
    return result;
  }
  try {
    if (d.direct && !await within(d.direct)) return "periodic";
    // 주기 확인이 시작된 뒤 글이 올라왔을 수 있어, 앞선 수집의 결과를 새 확인으로 대신하지 않는다.
    while (await within(() => d.busy())) await within(() => d.wait(1000));
    const run = await within(() => d.start(end));
    for (;;) {
      await within(() => d.wait(1200));
      const { state, ingest } = await within(() => d.read(run.runId));
      if (state === "running" || ingest?.state === "running") continue;
      return savedEveryRoom(ingest, run.units, selected) ? "updated" : "unconfirmed";
    }
  } catch {
    // 수집 실행 자체의 기록과 복구는 일반 수집이 맡는다. 연결 오류 원문을 슬랙에 넘기지 않는다.
    return "unconfirmed";
  } finally {
    clearTimeout(timer);
  }
}

export async function refreshForReply(user: LivelyUser, request: Omit<ReplyRead, "expiresAt">, selected: number) {
  return waitForReplyRead({
    direct: async () => {
      if (request.provider !== "claude") return true;
      const { getClaudeCollectRunner } = await import("../org/store/runtime-config.js");
      return await getClaudeCollectRunner() === "direct";
    },
    busy: async () => {
      const { runningCollectOwners } = await import("./collect-run.js");
      const { collectRunBusy } = await import("../org/collect/run-log.js");
      return runningCollectOwners().has(request.member) || await collectRunBusy(request.member);
    },
    start: async expiresAt => {
      const { startCollectRun } = await import("./collect-run.js");
      return startCollectRun(user, {
        provider:request.provider, mode:"collect", app:"slack", replyRead:{...request,expiresAt},
      });
    },
    read: async id => (await import("./collect-run.js")).readCollectRun(user,id),
    wait: pause, now: Date.now,
  }, request.sources ? undefined : selected);
}
