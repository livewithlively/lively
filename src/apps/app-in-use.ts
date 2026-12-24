// 이 워크스페이스가 그 앱을 쓰고 있나(#6805) — 기본에서 뺀 앱을 거둬도 되는지 시더가 묻는다. 하나라도 걸리면 거두지 않는다:
//  · 고친 판이 있다 — 구성원이 저장한 판(origin 'member')이나 초안(draft_by). 지금 설치된 상태의 source 만으로는 모른다: 고쳐 쓰던 앱을 원본 판으로
//    되돌리면(app_revert) 덮어쓰기 표식이 걷혀 «고친 적 없는 앱» 과 같아 보인다. 공개하지 않은 되돌리기면 다른 사람은 여전히 고친 공개 판을 쓰고 있다.
//  · 쌓은 데이터가 있다 — 앱의 표에 이 워크스페이스의 행이 하나라도.
import { itemsPool } from "../db/client.js";
import { listAppVersions, type OrgApp } from "../org/store/apps.js";
import { liveTableNames } from "./app-view.js";
import { appSchemaFor } from "./store-schema.js";
import { isBuiltinSource, qualifiedAppTable } from "./store-ddl.js";

/** 런타임 풀(itemsPool)로 읽는다: 기본 앱의 표는 여러 워크스페이스가 나눠 쓰고, 그 풀이 RLS 로 이 워크스페이스의 행만 보여 준다.
 *  표가 아직 없으면(42P01 · 3F000) 빈 것으로 본다. 그 밖의 읽기 실패는 던진다 — «못 읽었다» 를 «비었다» 로 읽어 쓰던 앱을 거두지 않게. */
export async function appHasRows(app: OrgApp): Promise<boolean> {
  const schema = appSchemaFor(isBuiltinSource(app.source));
  for (const table of await liveTableNames(app)) {
    try {
      const r = await itemsPool.query(`SELECT EXISTS (SELECT 1 FROM ${qualifiedAppTable(schema, app.id, table)}) AS has`);
      if (r.rows[0]?.has === true) return true;
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      if (code !== "42P01" && code !== "3F000") throw err;
    }
  }
  return false;
}

export async function appInUse(app: OrgApp): Promise<boolean> {
  if (app.draft_by) return true;
  if ((await listAppVersions(app.id)).some((v) => v.origin === "member")) return true;
  return appHasRows(app);
}
