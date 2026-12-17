// 원격 items DB 면 로컬 items-db 컨테이너를 띄우지 않는다 (deploy/lib/common.sh · deploy/update.sh).
//  bash 함수를 source 해 부르고, docker 는 셸 함수 dc 를 재정의해 호출만 기록한다(네트워크·docker 없음).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const COMMON = join(here, "lib", "common.sh");
let pass = 0;
const t = (name, fn) => { if (process.env.ONLY && !name.startsWith(process.env.ONLY)) return; fn(); pass++; console.log(`ok  ${name}`); };

const DC_RECORD = `dc() { echo "dc $*"; }`;

function run(snippet, { dotenv, env = {}, args = [], dc = DC_RECORD } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "items-db-remote-"));
  try {
    if (dotenv !== undefined) writeFileSync(join(dir, ".env"), dotenv);
    const script = `set -euo pipefail; source '${COMMON}'; APP_DIR='${dir}'; ${dc}; ${snippet}`;
    const r = spawnSync("bash", ["-c", script, "bash", ...args], {
      env: { PATH: process.env.PATH, HOME: dir, ...env },
      encoding: "utf8",
    });
    const envPath = join(dir, ".env");
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, envAfter: existsSync(envPath) ? readFileSync(envPath, "utf8") : null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const verdict = (url) => {
  const r = run(`h=$(items_db_host "$1"); rc=0; items_db_is_remote "$1" || rc=$?; printf 'host=%s\\nrc=%s\\n' "$h" "$rc"`, { args: [url] });
  assert.equal(r.status, 0, `${url}: ${r.stderr}`);
  const host = /^host=(.*)$/m.exec(r.stdout)?.[1];
  const rc = /^rc=(.*)$/m.exec(r.stdout)?.[1];
  return { host, rc };
};

const dcCalls = (stdout) => stdout.split("\n").filter((l) => l.startsWith("dc "));
const upCalls = (stdout) => dcCalls(stdout).filter((l) => /\bup\b/.test(l));
const servicesAfterUp = (line) => {
  const toks = line.split(/\s+/);
  return toks.slice(toks.indexOf("up") + 1).filter((x) => x && !x.startsWith("-"));
};
const startsItemsDb = (stdout) => upCalls(stdout).some((l) => servicesAfterUp(l).includes("items-db"));

t("S1a 로컬 목록 → 로컬(1) · 호스트 추출", () => {
  const rows = [
    ["", ""],
    ["postgres://lively:pw@localhost:5432/items", "localhost"],
    ["postgresql://u:p@LocalHost/items", "localhost"],
    ["postgres://u:p@127.0.0.1:5432/items", "127.0.0.1"],
    ["postgres://u:p@127.10.20.30/items", "127.10.20.30"],
    ["postgres://u:p@[::1]:5432/items", "::1"],
    ["postgres://u:p@items-db:5432/items", "items-db"],
    ["postgres:///items?host=/var/run/postgresql", ""],
    ["postgres://u:p@ss@localhost:5432/items", "localhost"],
    ["postgres://u:p@localhost:5432/items?sslmode=verify-full&sslrootcert=/path/ca.pem", "localhost"],
    ["postgres://u:p@0.0.0.0:5432/items", "0.0.0.0"],
    ["postgres://u:p@localhost.:5432/items", "localhost"],
    ["host=db.example.com user=lively password=secret dbname=items", ""],
    ["lively:pw@db.example.com:5432/items", ""],
    ["postgres://u:p@localhost:5432,db2.example.com:5432/items", ""],
  ];
  for (const [url, host] of rows) assert.deepEqual(verdict(url), { host, rc: "1" }, url);
});

t("S1b 원격 목록 → 원격(0) · 호스트 추출", () => {
  const rows = [
    ["postgres://lively:pw@mydb.abc123.eu-west-1.db.example.com:5432/items", "mydb.abc123.eu-west-1.db.example.com"],
    ["postgresql://u:p@10.0.12.34:5432/items", "10.0.12.34"],
    ["postgres://u:p@pg-primary.internal/items", "pg-primary.internal"],
    ["postgres://u:p@DB.Example.COM/items", "db.example.com"],
    ["postgres://u:p@[2001:db8::10]:5432/items", "2001:db8::10"],
    ["postgres://u:p@localhost@db.example.com:5432/items", "db.example.com"],
    ["postgres://u:p@db.example.com:5432/items?sslmode=verify-full&sslrootcert=/path/ca.pem", "db.example.com"],
  ];
  for (const [url, host] of rows) assert.deepEqual(verdict(url), { host, rc: "0" }, url);
});

t("S2a .env 에 같은 키가 여러 줄이면 마지막 줄 (환경변수보다 우선)", () => {
  const r = run(`items_db_url`, {
    dotenv: "PORT=1\nITEMS_DATABASE_URL=postgres://a:a@first/items\nX=1\nITEMS_DATABASE_URL=postgres://b:b@second/items\n",
    env: { ITEMS_DATABASE_URL: "postgres://c:c@fromenv/items" },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "postgres://b:b@second/items");
});

t("S2b 작은/큰따옴표로 감싼 값은 벗긴다", () => {
  for (const q of [`'`, `"`]) {
    const r = run(`items_db_url`, { dotenv: `ITEMS_DATABASE_URL=${q}postgres://u:p@db.example.com/items${q}\n` });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "postgres://u:p@db.example.com/items", `quote ${q}`);
  }
});

t("S2c .env 에 키가 없거나 .env 가 없으면 caller 환경변수", () => {
  for (const dotenv of ["PORT=18999\n", undefined]) {
    const r = run(`items_db_url`, { dotenv, env: { ITEMS_DATABASE_URL: "postgres://u:p@fromenv.example.com/items" } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "postgres://u:p@fromenv.example.com/items", `dotenv=${JSON.stringify(dotenv)}`);
  }
});

const REMOTE_URL = "postgres://lively:Sup3rSecretPw@mydb.abc123.db.example.com:5432/items";

t("S3a store_up 원격 — items-db 기동 없음 · 로그에 호스트 · 비번 없음", () => {
  const r = run(`store_up`, { dotenv: `ITEMS_DATABASE_URL=${REMOTE_URL}\n` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(startsItemsDb(r.stdout), false, r.stdout);
  assert.match(r.stderr, /mydb\.abc123\.db\.example\.com/);
  assert.doesNotMatch(r.stdout + r.stderr, /Sup3rSecretPw/);
});

t("S3b store_up 로컬 — compose up -d --wait items-db", () => {
  const r = run(`store_up`, { dotenv: "ITEMS_DATABASE_URL=postgres://lively:pw@localhost:5432/items\n" });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(dcCalls(r.stdout).some((l) => /\bcompose\b.*\bup -d --wait items-db\b/.test(l)), r.stdout);
});

t("S3c store_up 로컬 기동 실패 → die (exit 1)", () => {
  const r = run(`store_up`, {
    dotenv: "ITEMS_DATABASE_URL=postgres://lively:pw@localhost:5432/items\n",
    dc: `dc() { echo "dc $*"; case "$*" in *items-db*) return 7;; esac; }`,
  });
  assert.equal(r.status, 1, `stdout=${r.stdout}\nstderr=${r.stderr}`);
});

t("S4 WITH_EMBEDDINGS=1 + 원격 — 임베딩만 이름 지정해 띄우고 items-db 를 끌어오지 않는다", () => {
  const r = run(`store_up`, { dotenv: `ITEMS_DATABASE_URL=${REMOTE_URL}\n`, env: { WITH_EMBEDDINGS: "1" } });
  assert.equal(r.status, 0, r.stderr);
  const ups = upCalls(r.stdout);
  assert.ok(ups.some((l) => servicesAfterUp(l).includes("embeddings")), r.stdout);
  for (const l of ups) assert.ok(servicesAfterUp(l).length > 0, `서비스 이름 없는 up: ${l}`);
  assert.equal(startsItemsDb(r.stdout), false, r.stdout);
});

t("S5 update.sh — items_db_up 으로 반영 · items-db 직접 compose up 없음 · 임베딩은 건드리지 않음", () => {
  const lines = readFileSync(join(here, "update.sh"), "utf8").split("\n").filter((l) => !/^\s*#/.test(l));
  assert.ok(lines.some((l) => /\bitems_db_up\b/.test(l)), "items_db_up 호출 없음");
  assert.ok(!lines.some((l) => /\bstore_up\b/.test(l)), "update.sh 가 store_up 을 부르면 WITH_EMBEDDINGS 로 사이드카를 띄운다");
  const direct = lines.filter((l) => /\bcompose\b.*\bup\b.*\bitems-db\b/.test(l));
  assert.deepEqual(direct, []);
});

t("S5b items_db_up — WITH_EMBEDDINGS=1 이어도 items-db 만 띄운다", () => {
  const r = run(`items_db_up`, { dotenv: "ITEMS_DATABASE_URL=postgres://lively:pw@localhost:5432/items\n", env: { WITH_EMBEDDINGS: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(upCalls(r.stdout).map(servicesAfterUp), [["items-db"]], r.stdout);
});

const lastEnvValue = (text, key) => {
  const v = text.split("\n").filter((l) => l.startsWith(`${key}=`)).pop()?.slice(key.length + 1);
  return v?.replace(/^(['"])(.*)\1$/, "$2");
};

t("S6a ensure_env 새 .env — export 한 ITEMS_DATABASE_URL 그대로", () => {
  const r = run(`ensure_env`, { env: { ITEMS_DATABASE_URL: REMOTE_URL } });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.envAfter !== null, ".env 미생성");
  assert.equal(lastEnvValue(r.envAfter, "ITEMS_DATABASE_URL"), REMOTE_URL);
});

t("S6b ensure_env 새 .env — export 없으면 lively:<hex>@localhost:<ITEMS_DB_PORT|5432>/items", () => {
  for (const [env, port] of [[{}, "5432"], [{ ITEMS_DB_PORT: "15432" }, "15432"]]) {
    const r = run(`ensure_env`, { env });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.envAfter !== null, ".env 미생성");
    assert.match(lastEnvValue(r.envAfter, "ITEMS_DATABASE_URL") ?? "", new RegExp(`^postgres://lively:[0-9a-f]+@localhost:${port}/items$`), JSON.stringify(env));
  }
});

t("S6c ensure_env 기존 .env — 내용 그대로 (export 가 있어도)", () => {
  const before = "PORT=18999\nITEMS_DATABASE_URL=postgres://lively:old@localhost:5432/items\n";
  const r = run(`ensure_env`, { dotenv: before, env: { ITEMS_DATABASE_URL: REMOTE_URL } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.envAfter, before);
});

console.log(`\n${pass} passed`);
