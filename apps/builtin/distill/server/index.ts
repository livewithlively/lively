// 증류 앱의 서버 입구. 코어 기능을 먼저 채우고 나머지를 불러온다(core.ts).
import type { CreateBuiltinServer } from "../../../../src/apps/builtin-contract.js";
import { connectCore } from "./core.js";

const create: CreateBuiltinServer = async (lively) => {
  connectCore(lively);
  return (await import("./app.js")).server;
};
export default create;
