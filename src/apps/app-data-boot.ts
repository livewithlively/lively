import { applyDataSteps, type DataProgress, type DataStep } from "../db/app-data.js";
import { schemaWork } from "../db/data-client.js";
import { packageOf } from "./product-packages.js";
import type { LoadedServer } from "./builtin-servers.js";

import { serverSchemaTables } from "../db/schema-programs.js";

export async function bootAppData(servers: readonly LoadedServer[], phase: "schema" | "migrate", completed?: DataProgress): Promise<void> {
  const steps: DataStep[] = [];
  for (const { id, server } of servers) {
    const boot = server.boot;
    if (!boot?.[phase]) continue;
    const owner = packageOf({ kind: "builtin", id })?.key ?? id;
    const tables = phase === "schema" ? serverSchemaTables(id,owner) : [];
    const start = async () => { await boot[phase]?.(); };
    steps.push({ owner, name:id, phase, tables, apply:phase==="schema" ? ()=>schemaWork(owner,tables,start) : start });
  }
  await applyDataSteps(steps, completed);
}
