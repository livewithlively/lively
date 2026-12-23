// 단위 시험의 준비. 앱의 시험은 이 파일을 **맨 먼저** 가져온다 — 게이트웨이 대신 진짜 코어 기능을 채워, 뒤이어 읽히는 앱 파일이 그 값을 쓴다.
//  경로는 지은 뒤의 자리(dist/builtin-apps/distill/server) 기준이다. 정적으로 가져와야 한다(await 로 기다리면 다른 파일이 먼저 읽힌다).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { BuiltinLively } from "../../../../src/apps/builtin-contract.js";
// @ts-expect-error 원본 자리에는 없고 지은 뒤에 있다
import { coreFeatures } from "../../../apps/core-features.js";
// @ts-expect-error 위와 같다
import { HttpError } from "../../../http-error.js";
import * as core from "./core.js";

const here = path.dirname(fileURLToPath(import.meta.url));
core.connectCore({
  ...coreFeatures,
  error: (status: number, message: string, body?: Record<string, unknown>) => new HttpError(status, message, { body }),
  log: { info: () => {}, warn: () => {}, error: () => {} },
} as BuiltinLively);

/** 앱에 공개하지 않은 코어 모듈을 시험에서만 쓴다. rel 은 dist 기준이다(예: node/task-rules.js). */
export const coreModule = <T>(rel: string): Promise<T> => import(new URL(`../../../${rel}`, import.meta.url).href) as Promise<T>;
/** 저장소 뿌리(dist 의 부모). */
export const repoRoot = path.resolve(here, "../../../..");
/** 저장소의 원본 파일. */
export const repoFile = (rel: string): string => readFileSync(path.join(repoRoot, rel), "utf8");
/** 이 앱 서버의 원본 파일(예: distill/lanes.ts). */
export const appFile = (rel: string): string => repoFile(`apps/builtin/distill/server/${rel}`);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  test("core.ts 가 내놓는 이름은 코어가 모두 채운다", () => {
    for (const [name, value] of Object.entries(core)) assert.notEqual(value, undefined, `${name} 이 비어 있다 — src/apps/core-features.ts 와 core.ts 의 이름을 맞춘다`);
  });
}
