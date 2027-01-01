// 뒤에 더한 칸이 이 DB 에 있나(#6933). 새 판은 표를 고치기 전에도 요청을 받는다(자체 설치의 재시작 직후 · 롤 창).
//  거래 안에서는 «없는 칸» 오류를 잡아 되돌아갈 수 없으므로 읽기 전에 묻는다. 칸은 사라지지 않으므로 있다는 결과만 기억한다.
import { itemsPool, type Db } from "./client.js";
import { HttpError } from "../http-error.js";

const present = new Set<string>();

export async function columnReady(table: string, column: string, db: Db = itemsPool): Promise<boolean> {
  const key = `${table}.${column}`;
  if (!present.has(key) && (await db.query("SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass($1) AND attname=$2 AND NOT attisdropped", [table, column])).rows.length) present.add(key);
  return present.has(key);
}

/** 그 칸 없이는 적을 수 없는 기록 — 아직 없으면 «준비 중» 으로 알린다. */
export async function needColumn(table: string, column: string, db: Db = itemsPool): Promise<void> {
  if (!(await columnReady(table, column, db))) throw new HttpError(503, "새 버전을 적용하는 중이라 지금은 저장할 수 없습니다. 잠시 뒤 다시 시도해 주세요.", { body: { code: "not_ready" } });
}
