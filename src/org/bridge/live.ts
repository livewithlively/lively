// 다리의 살아 있는 바깥(슬랙 Web API · 소켓 · 작업 시작 · 금고 · 시계)과 시험이 그것을 바꿔 끼우는 자리.
//  맞추기(manager.ts)와 떨어져 있는 까닭: 메신저 대화(src/messenger)가 답을 보일 때 이 바깥만 쓴다. 맞추기를 import 하면 받는 코드와 서로 물린다.
import os from "node:os";
import { getMemberSecret } from "../credentials/member-secret-store.js";
import type { CoreDeps } from "./core.js";
import type { TokenRef } from "./plan.js";
import { liveSlackApi } from "./slack/api.js";
import { isSlackSocketUrl } from "./slack/plan.js";
import type { SlackDeps } from "./slack/transport.js";

/** 다리의 바깥 — 공통 코어(작업 시작 · 금고 · 시계)와 슬랙 받는 코드(슬랙 Web API · 소켓)의 것. */
export type BridgeDeps = CoreDeps & SlackDeps;

export async function readSecretOf(ref: TokenRef): Promise<string | null> {
  const r = await getMemberSecret(ref.owner, ref.kind, ref.scope_key);
  return r?.secret ? r.secret.trim() : null;
}

let depsOverride: BridgeDeps | null = null;
/** 시험 전용 — 다리 흐름의 바깥(슬랙 · 작업 시작 · 금고 · 시계)을 바꿔 끼운다. 관리 도구가 부르는 맞추기 · 웹훅 입구도 이것을 쓴다. null 이면 되돌린다. */
export function setBridgeDepsForTest(d: BridgeDeps | null): void { depsOverride = d; }

export function liveBridgeDeps(): BridgeDeps {
  if (depsOverride) return depsOverride;
  return {
    api: liveSlackApi(),
    allowSocketUrl: isSlackSocketUrl,
    startJob: async (input, user, ctx) => (await import("../../apps/app-jobs.js")).startAppJob(input, user, ctx),
    readSecret: readSecretOf,
    now: () => Date.now(),
    holder: `${os.hostname()}:${process.pid}`,
  };
}
