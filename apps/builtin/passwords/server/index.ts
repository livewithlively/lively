// 암호 관리(#5918) 앱의 서버 입구. 파일마다 하는 일: routes 사람 화면이 부르는 길 · tools AI 도구 · store 표 읽고 쓰기 · gate 사람만 지나는 문.
import type { CreateBuiltinServer } from "../../../../src/apps/builtin-contract.js";
import { PAIR_BODY, VAULT_BASE, VAULT_SIG_HEADER } from "./gate.js";
import { useLively } from "./lively.js";
import { urlAllowed } from "./plan.js";
import { vaultRoutes } from "./routes.js";
import { initVault } from "./schema.js";
import { listItems, ownerKeysOf } from "./store.js";

const createServer: CreateBuiltinServer = async (lively) => {
  useLively(lively);
  const { vaultCapabilities } = await import("./tools.js");   // 도구의 입력 칸이 손잡이의 것을 쓴다 — 채운 뒤에 읽는다
  return {
    base: VAULT_BASE, scope: "memory", routes: vaultRoutes, headers: [VAULT_SIG_HEADER], bodies: [PAIR_BODY],
    tools: vaultCapabilities, toolsOn: lively.vaultSwitch.on,
    functions: {
      loginSavedFor: async ({ member, url }) => {
        if (!(await lively.vaultSwitch.on())) return null;
        return (await listItems((await ownerKeysOf(member)).owners)).some((i) => urlAllowed(url, i.hosts));
      },
    },
    boot: { schema: () => initVault(lively.db) },
  };
};
export default createServer;
