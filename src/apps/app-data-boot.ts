import { applyDataSteps, type DataProgress, type DataStep } from "../db/app-data.js";
import { packageOf } from "./product-packages.js";
import type { LoadedServer } from "./builtin-servers.js";

// 기본 앱의 서버가 직접 만들거나 열을 추가하는 표. 전체 목록과 변경 책임은 db/app-data에 있다.
// 별칭으로 설치된 경우에도 스키마와 업무 규칙의 주인은 제품 패키지 하나다.
export const SERVER_SCHEMA_TABLES: Readonly<Record<string, readonly string[]>> = {
  agile: ["plan_cycle", "plan_item", "plan_item_project", "retro_note", "scrum_entry", "scrum_line"],
  distill: ["org_classifier", "org_distiller", "org_distill_agent", "org_distill_batch", "org_distill_setting", "org_distill_trouble"],
  passwords: ["vault_device", "vault_group", "vault_group_member", "vault_item", "vault_mail", "vault_mail_gap", "vault_pair", "vault_use"],
};

export async function bootAppData(servers: readonly LoadedServer[], phase: "schema" | "migrate", completed?: DataProgress): Promise<void> {
  const steps: DataStep[] = [];
  for (const { id, server } of servers) {
    const boot = server.boot;
    if (!boot?.[phase]) continue;
    const owner = packageOf({ kind: "builtin", id })?.key ?? id;
    const tables = phase === "schema" ? SERVER_SCHEMA_TABLES[id] ?? [] : [];
    steps.push({ owner, name: id, phase, tables, apply: async () => { await boot[phase]?.(); } });
  }
  await applyDataSteps(steps, completed);
}
