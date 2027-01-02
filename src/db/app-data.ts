// 제품 표의 구조를 바꾸는 담당과 원본 이름. 접근 권한을 부여하는 목록으로 쓰지 않는다.
// app:<설치 키>/<논리 표>는 매니페스트가 관리한다. 웍스마다 물리 이름이 다를 수 있다.
import { tables as definitions } from "../apps/providers/definitions.js";

export type DataOwner = keyof typeof definitions;
export type TablePolicy = {
  readonly owner: DataOwner;
  readonly table: string;
  readonly storage: "public" | "app" | "access-scope";
  readonly restore: "original" | "prior-columns";
  readonly files: "original-acl" | "app-folder";
};

/** 기본 앱 표는 여러 웍스에 걸쳐 있다. 기존 열을 유지하고 이전 판이 그대로 읽게 한다.
 * 웍스 앱의 스냅숏은 그 웍스 범위로만 만들며 공유 표의 복구에 섞지 않는다. */
export function appStorePolicy(builtin: boolean) {
  return {
    protectColumns: builtin ? "existing" : "declared",
    restore: builtin ? "prior-columns" : "snapshot",
    files: "app-folder",
  } as const;
}

export function tablePolicies(groups: Readonly<Record<DataOwner, readonly string[]>>): ReadonlyMap<string, TablePolicy> {
  const byName = new Map<string, TablePolicy>();
  for (const owner of Object.keys(groups) as DataOwner[]) {
    for (const table of groups[owner]) {
      const app = /^app:([a-z0-9-]+)\/[a-z_][a-z_0-9]*$/.exec(table);
      if (!app && !/^[a-z_][a-z_0-9]*$/.test(table)) throw new Error("표 이름을 확인하세요. " + table);
      if (app && app[1] !== owner) throw new Error("다른 앱의 표를 등록할 수 없습니다. " + table);
      if (byName.has(table)) throw new Error("표의 변경 담당이 겹칩니다. " + table);
      byName.set(table, Object.freeze({
        owner, table, storage: app ? "app" : table === "lively_vis_scope" ? "access-scope" : "public",
        restore: app ? "prior-columns" : "original", files: app ? "app-folder" : "original-acl",
      }));
    }
  }
  return byName;
}
const catalog = tablePolicies(definitions);
export const dataPolicy = (table: string): TablePolicy | undefined => catalog.get(table);
export const registeredTables = (): readonly TablePolicy[] => [...catalog.values()];

export interface DataStep {
  readonly owner: string;
  readonly name: string;
  readonly phase: "schema" | "isolate" | "migrate";
  readonly tables: readonly string[];
  readonly apply: () => Promise<void>;
}
export type DataProgress = (step: Omit<DataStep, "apply">) => void;

const order = { schema: 0, isolate: 1, migrate: 2 } as const;

/**
 * 실행 전에 전체 선언을 검증한다. 먼저 끝난 변경은 그대로 두고 다음 기동 때 기존의
 * 멱등 초기화·보정 함수를 처음부터 다시 실행한다. 업무 자료나 첨부를 복사·삭제하지 않는다.
 * 한 묶음을 한꺼번에 바꿔야 하는 앱의 공개 절차는 store-schema의 트랜잭션을 사용한다.
 */
export async function applyDataSteps(steps: readonly DataStep[], completed?: DataProgress): Promise<void> {
  const seen = new Set<string>();
  let previous = -1;
  for (const step of steps) {
    const key = [step.phase, step.owner, step.name].join("/");
    if (!step.owner.trim() || !step.name.trim() || seen.has(key)) throw new Error("데이터 변경 작업을 구분할 수 없습니다. " + key);
    if (order[step.phase] < previous) throw new Error("데이터 변경 순서가 맞지 않습니다. " + key);
    for (const name of step.tables) {
      const policy = dataPolicy(name);
      if (!policy || policy.owner !== step.owner || policy.storage !== "public") {
        throw new Error("이 작업이 변경할 수 없는 표입니다. " + key + " " + name);
      }
    }
    seen.add(key);
    previous = order[step.phase];
  }
  for (const { apply, ...step } of steps) {
    await apply();
    completed?.(step);
  }
}
