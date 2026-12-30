// 세션이 쓰는 컴퓨터를 세션 행에 적어 둔다(#6921) — 서버가 새 판으로 다시 떠도 AI 의 브라우저 명령이 하던 컴퓨터로 가게.
//  값은 { by, id, name } 하나다. by = 중계 열쇠(워크스페이스 + 사람) — 초대받은 사람이 같은 세션에서 제 브라우저를 부리면 서로의 컴퓨터를 물려받지 않는다.
//  세션 행이 없으면(노드에서 직접 띄운 세션 등) 적지 않는다 — 그 세션은 종전처럼 메모리에만 기억한다.
import type { PinStore } from "./relay.js";
import { dataStores } from "../db/data-stores.js";

export const sessionPinStore: PinStore = {
  async load(key, session) {
    const { itemsPool } = await import("../db/client.js");
    const r = await itemsPool.query("SELECT browser_computer AS c FROM org_session_state WHERE id=$1", [session]);
    const c = r.rows[0]?.c as { by?: unknown; id?: unknown; name?: unknown } | null | undefined;
    if (!c || c.by !== key || typeof c.id !== "string" || !c.id) return null;
    return { id: c.id, name: typeof c.name === "string" && c.name ? c.name : c.id };
  },
  async save(key, session, computer) {
    const { itemsPool } = await import("../db/client.js");
    //  updated_at 은 올리지 않는다 — 세션의 활동이 아니다(목록 순서가 바뀌지 않게).
    await dataStores.agents(itemsPool).query("UPDATE org_session_state SET browser_computer=$2::jsonb WHERE id=$1", [session, JSON.stringify({ by: key, id: computer.id, name: computer.name })]);
  },
};
