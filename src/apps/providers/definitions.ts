// 제품 앱이 선언한 기능과 데이터 표를 서버·도구 검사에서 함께 읽는다.
// deck-edit은 기존 수정판의 자료 보호에만 쓴다. 제품 설치 목록에는 넣지 않는다.
import core from "./core/features.json" with { type: "json" };
import coreTables from "./core/tables.json" with { type: "json" };
import dashboard from "./dashboard/features.json" with { type: "json" };
import dashboardTables from "./dashboard/tables.json" with { type: "json" };
import companyBrain from "./company-brain/features.json" with { type: "json" };
import companyBrainTables from "./company-brain/tables.json" with { type: "json" };
import agentRecord from "./agent-record/features.json" with { type: "json" };
import agentRecordTables from "./agent-record/tables.json" with { type: "json" };
import projects from "./projects/features.json" with { type: "json" };
import projectsTables from "./projects/tables.json" with { type: "json" };
import connect from "./connect/features.json" with { type: "json" };
import connectTables from "./connect/tables.json" with { type: "json" };
import builder from "./builder/features.json" with { type: "json" };
import builderTables from "./builder/tables.json" with { type: "json" };
import browser from "./browser/features.json" with { type: "json" };
import browserTables from "./browser/tables.json" with { type: "json" };
import learn from "./learn/features.json" with { type: "json" };
import learnTables from "./learn/tables.json" with { type: "json" };
import deckEdit from "./deck-edit/features.json" with { type: "json" };
import deckEditTables from "./deck-edit/tables.json" with { type: "json" };

function unique<T extends Record<string,unknown>>(result:T, parts:Record<string,unknown>[]) {
  if (parts.reduce((n,p)=>n+Object.keys(p).length,0)!==Object.keys(result).length)
    throw new Error("앱의 기능 또는 표를 제공하는 이름이 중복되었습니다.");
  return result;
}
export const features=unique({
  ...core, ...dashboard, ...companyBrain, ...agentRecord, ...projects, ...connect, ...builder, ...browser, ...learn, ...deckEdit
}, [core, dashboard, companyBrain, agentRecord, projects, connect, builder, browser, learn, deckEdit]);
export const tablePrograms=unique({
  ...coreTables, ...dashboardTables, ...companyBrainTables, ...agentRecordTables, ...projectsTables, ...connectTables, ...builderTables, ...browserTables, ...learnTables, ...deckEditTables
}, [coreTables, dashboardTables, companyBrainTables, agentRecordTables, projectsTables, connectTables, builderTables, browserTables, learnTables, deckEditTables]);

// 한 표에 나중에 열을 추가하는 절차도 소유 앱이 지정한다. 원본 표와 변경 담당은 한 번만 센다.
export type TableOwner=keyof typeof tablePrograms;
export const tables=Object.fromEntries(
  Object.entries(tablePrograms).map(([id,groups])=>[id,[...new Set(Object.values(groups).flat())].sort()])
) as Record<TableOwner,string[]>;
