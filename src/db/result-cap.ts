// db_query 결과의 메모리 상한 — 엔진(mysql-engine · query-exec)은 행을 받는 도중에 이 상한으로 멈춘다.
//  다 받은 뒤 자르면 LIMIT 없는 조회 하나가 큰 테이블을 통째로 힙에 올려 게이트웨이 프로세스가 죽는다.

/** 한 조회가 들고 있을 결과의 대략적인 크기 상한. 넘긴 행까지는 담고 멈춘다(최소 1행은 돌려준다). */
export const MAX_RESULT_BYTES = 32 * 1024 * 1024;

const cellBytes = (v: unknown): number => {
  if (typeof v === "string") return v.length;
  if (v instanceof Uint8Array) return v.byteLength;
  if (v !== null && typeof v === "object" && !(v instanceof Date)) return JSON.stringify(v).length;
  return 8;
};

/** 행을 하나씩 받는 그릇. add 가 false 면 그 행은 담기지 않았고 결과가 잘린 것이다 — 더 읽지 않는다. */
export class CappedRows {
  readonly rows: unknown[][] = [];
  truncated = false;
  private bytes = 0;
  constructor(private readonly maxRows: number, private readonly maxBytes: number = MAX_RESULT_BYTES) {}

  add(row: unknown[]): boolean {
    if (this.truncated || this.rows.length >= this.maxRows || this.bytes >= this.maxBytes) {
      this.truncated = true;
      return false;
    }
    this.rows.push(row);
    for (const v of row) this.bytes += cellBytes(v);
    return true;
  }
}
