// 애자일(#5975) 앱의 서버 입구. 파일마다 하는 일: specs 도구 정의 · plan 계획 · 스크럼 · 회고의 구현 · slack-sync 모아 둔 슬랙 글로 스크럼 맞추기 ·
//  slack-read 슬랙에서 가져오기 · publish* 내 스크럼을 슬랙에 올리기 · schema 표.
//  도구는 에이전트 기록과 같은 등록부에서 돈다(트랜잭션 · 신원 · 재시도 열쇠가 같다). 주소도 기록의 것(/api/ui/record/…)을 그대로 쓴다.
import type { CreateBuiltinServer } from "../../../../src/apps/builtin-contract.js";
import { useLively } from "./lively.js";
import { registerPlan } from "./plan.js";
import { agileSlackPublishCapabilities } from "./publish.js";
import { AGILE_TABLES, initAgile } from "./schema.js";
import { scrumSlackRead } from "./slack-read.js";
import { registerSlackSync } from "./slack-sync.js";
import { AGILE_TOOL_SPECS } from "./specs.js";

const createServer: CreateBuiltinServer = (lively) => {
  useLively(lively);
  const records = lively.record.addRecordTools({ specs: AGILE_TOOL_SPECS, tables: AGILE_TABLES, register: (def) => { registerPlan(def); registerSlackSync(def); } });
  return {
    tools: [...records, scrumSlackRead, ...agileSlackPublishCapabilities],
    toolsOn: lively.agileEnabled,
    boot: { schema: () => initAgile(lively.db) },
  };
};
export default createServer;
