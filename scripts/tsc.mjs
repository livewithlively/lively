#!/usr/bin/env node
// 코어의 컴파일과 형식 검사를 시작하는 자리다. 컴파일러는 TypeScript 7(네이티브)이고, 여기서는 메모리가 작은 곳인지만 본다.
//
//  왜: 7 은 Go 프로그램이라 컨테이너의 메모리 상한을 보지 않고 늘려 쓴다. 코어가 커지면서 3GiB 굽기 러너의 상한을 넘겨
//   «Killed» 로 죽었다(2027-01-01, 네 번 중 세 번). 작은 곳에서는 쓸 만큼을 알려 주고 검사기를 하나만 둔다.
//  실측(맥 미니 arm64 · 3코어): 그대로 3,012MB · 7초 / 상한 2,200MiB 와 검사기 하나 2,149MB · 9초. 결과 파일은 같다.
//  넉넉한 곳(4GiB 이상)에서는 아무것도 바꾸지 않는다. 직접 정한 값이 있으면 그것을 쓴다.
import { totalmem } from "node:os";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MiB = 1024 * 1024;
const ROOMY = 4096;      // 이보다 작으면 줄여서 띄운다
const OTHERS = 872;      // npm · node · 러너가 함께 쓰는 몫
const LEAST = 600;       // 이보다 낮추면 비우는 일에만 시간을 쓴다

/** 이 컴퓨터나 컨테이너가 쓸 수 있는 메모리(MiB)로 컴파일러에 줄 환경값과 인자를 정한다. */
export function memoryPlan(limitMiB, args = [], env = {}) {
  if (!(limitMiB > 0) || limitMiB >= ROOMY) return { env: {}, args: [] };
  const chosen = args.some((a) => /^--?(checkers|singleThreaded)$/i.test(a));
  return {
    env: env.GOMEMLIMIT ? {} : { GOMEMLIMIT: `${Math.max(LEAST, Math.floor(limitMiB) - OTHERS)}MiB` },
    args: chosen ? [] : ["--checkers", "1"],
  };
}

/** 컨테이너의 상한과 컴퓨터의 메모리 가운데 작은 쪽. 상한이 없으면 Node 는 0 이나 아주 큰 수를 준다. */
export const memoryLimit = () => Math.min(process.constrainedMemory?.() || Infinity, totalmem()) / MiB;

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const plan = memoryPlan(memoryLimit(), process.argv.slice(2), process.env);
  Object.assign(process.env, plan.env);
  process.argv.push(...plan.args);
  await import("../node_modules/typescript-native/lib/tsc.js");   // process.argv 와 process.env 를 읽어 실행 파일로 바꿔 띄운다
}
