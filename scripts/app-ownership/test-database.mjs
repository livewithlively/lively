// 로컬 *_test는 시험용 DB를 만들고 반납할 때만 사용한다. 업무 SQL은 이 실행의 사본에만 보낸다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

export function localTestDatabase(address) {
  let base;
  // URL 파싱 오류가 입력 주소(인증 정보 포함)를 그대로 출력하지 않게 한다.
  try { base = new URL(address); }
  catch { throw new Error("연결 주소에 로컬 시험 데이터베이스를 지정해 주세요."); }
  const { protocol, hostname, pathname, searchParams } = base;
  assert.ok(["postgres:", "postgresql:"].includes(protocol)
    && ["localhost", "127.0.0.1", "[::1]"].includes(hostname)
    && /^\/[a-z0-9_]*_test$/.test(pathname), "로컬 *_test 데이터베이스에서만 실행할 수 있습니다.");
  assert.ok(searchParams.size === 0 || (searchParams.size === 1 && searchParams.get("host")?.startsWith("/")),
    "연결 옵션에는 로컬 소켓 하나만 지정할 수 있습니다.");
  return base;
}

export class TestDatabases {
  #base;
  #admin;
  #created = new Set();

  constructor(address) {
    this.#base = localTestDatabase(address);
    this.#admin = new pg.Client({ connectionString: this.#base.href });
  }

  connect() { return this.#admin.connect(); }
  get user() { return this.#admin.user; }

  async create(source) {
    if (source !== undefined) assert.ok(this.#created.has(source), "이번 시험에서 만든 DB만 복제할 수 있습니다.");
    const name = "lively_pgt_transition_" + randomUUID().replaceAll("-", "");
    await this.#admin.query("CREATE DATABASE " + name + " TEMPLATE " + (source ?? "template0"));
    this.#created.add(name);
    return name;
  }

  url(db) {
    assert.ok(this.#created.has(db), "이번 시험에서 만든 DB만 사용할 수 있습니다.");
    const url = new URL(this.#base);
    url.pathname = "/" + db;
    return url;
  }

  async close() {
    const errors = [];
    for (const db of [...this.#created].reverse()) {
      assert.match(db, /^lively_pgt_transition_[a-f0-9]{32}$/);
      await this.#admin.query("DROP DATABASE " + db).catch(e => errors.push(e));
    }
    this.#created.clear();
    await this.#admin.end();
    if (errors.length) throw new AggregateError(errors, "시험 데이터베이스 반납 실패");
  }
}
