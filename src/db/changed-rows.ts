// 되풀이해 읽는 큰 목록에서 바뀐 줄만 다시 받는다 (#6887).
//
// 화면은 보이는 동안 8초마다 같은 목록을 다시 받는다. 종전에는 그때마다 모든 줄을 DB 에서 받았다. 2026-12-25 매니지드에서 재니 세션 목록 한 번이
//  3,842줄 · 1.1MB 였고 분당 36번이었는데, 그 1분 동안 바뀐 줄은 하나였다. DB 와 앱 서버가 다른 영역에 있으면 이 통신에 요금도 든다.
//
// 그래서 줄을 묶음으로 나눠 묶음마다 지문만 받고(모두 합쳐 약 5KB), 지문이 달라진 묶음의 줄만 다시 받는다.
//  · 지문은 줄의 id 와 xmin(그 줄을 마지막으로 쓴 트랜잭션의 번호)으로 만든다. 어느 칸을 누가 고쳐도 xmin 이 바뀌므로, 고친 쪽이 updated_at 을
//    빠뜨려도 놓치지 않는다. 지운 줄과 늦게 커밋된 줄도 지문에 드러난다.
//  · 부를 때마다 DB 에 지문을 묻는다. 기억한 값을 확인 없이 돌려주지 않으므로, 다른 프로세스가 고친 것도 다음 호출에 보인다.
//
// 줄이 많고 드물게 바뀌며 되풀이해 읽는 목록에만 쓴다. 몇 줄만 찾는 조회는 그냥 읽는 편이 싸다.
import { itemsPool } from "./client.js";

/** 2의 거듭제곱. 4천 줄이면 묶음 하나가 서른 줄 남짓이라, 한 줄이 바뀔 때 다시 받는 양과 매번 받는 지문의 양이 비슷하다. */
const BUCKETS = 128;
/** 이만큼 찾는 이가 없는 목록은 메모리에서 내린다. 다음에 찾으면 처음부터 받는다. */
const IDLE_MS = 10 * 60_000;

export interface ChangedRowsSpec<T> {
  table: string;
  /** 고를 줄. 값은 $1 부터 부를 때의 params 로 준다. */
  where: string;
  /** 고른 줄 안에서 겹치지 않는 글자(text) 칸. */
  id: string;
  cols: string;
  map: (row: Record<string, any>) => T;
}

interface Bucket<T> { mark: string; rows: ReadonlyArray<readonly [string, T]> }
interface Kept<T> { at: number; buckets: ReadonlyMap<number, Bucket<T>>; rows: ReadonlyMap<string, T> }

/**
 * 목록 하나를 읽는 함수를 만든다. scope 는 기억을 나누는 이름이다. **워크스페이스와 params 를 함께 넣는다** — 한 문장이 두 워크스페이스에 같은 id 로
 *  쓴 줄은 xmin 까지 같아서, 기억을 함께 쓰면 남의 줄이 나온다.
 *  돌려준 Map 과 그 안의 값은 다음 호출이 다시 쓴다. 고치지 않는다. 바뀐 줄이 없으면 지난번과 같은 Map 을 준다.
 */
export function changedRows<T>(spec: ChangedRowsSpec<T>): (scope: string, params?: readonly unknown[]) => Promise<ReadonlyMap<string, T>> {
  const kept = new Map<string, Kept<T>>();
  const bucket = `(hashtext(${spec.id}) & ${BUCKETS - 1})`;

  return async (scope, params = []) => {
    const at = Date.now();
    for (const [k, v] of kept) if (at - v.at > IDLE_MS) kept.delete(k);
    const had = kept.get(scope);
    const marks = await itemsPool.query<{ bucket: number; mark: string }>(
      `SELECT ${bucket} AS bucket, count(*) || ':' || bit_xor(hashtextextended(${spec.id} || ' ' || xmin::text, 0)) AS mark
         FROM ${spec.table} WHERE ${spec.where} GROUP BY 1 ORDER BY 1`, [...params]);
    // 묶음 번호 순으로 늘어놓는다 — 같은 내용이면 늘 같은 차례라, 이 목록으로 만든 응답도 같은 글이 된다(304).
    const buckets = new Map<number, Bucket<T>>();
    const changed = new Map<number, Array<readonly [string, T]>>();
    for (const { bucket: no, mark } of marks.rows) {
      const b = had?.buckets.get(no);
      if (b?.mark === mark) { buckets.set(no, b); continue; }
      const rows: Array<readonly [string, T]> = [];
      buckets.set(no, { mark, rows });
      changed.set(no, rows);
    }
    if (had && !changed.size && buckets.size === had.buckets.size) { had.at = at; return had.rows; }
    if (changed.size) {
      // 지문을 받은 뒤 또 바뀐 줄은 새 값으로 온다. 적어 둔 지문은 옛 것이라 다음 호출이 그 묶음을 한 번 더 받을 뿐, 낡은 값이 굳지 않는다.
      const r = await itemsPool.query(
        `SELECT ${spec.cols}, ${spec.id} AS _id, ${bucket} AS _bucket FROM ${spec.table} WHERE ${spec.where} AND ${bucket} = ANY($${params.length + 1}::int[]) ORDER BY _id`,
        [...params, [...changed.keys()]]);
      for (const row of r.rows as Array<Record<string, any>>) changed.get(row._bucket)?.push([row._id, spec.map(row)]);
    }
    const rows = new Map([...buckets.values()].flatMap((b) => b.rows));
    kept.set(scope, { at, buckets, rows });
    return rows;
  };
}
