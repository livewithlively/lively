// 하네스 자산 받은 판 추적 사양테스트 — resolveDeliveredVersion·deliveriesOf 를 DB·서버 없이 표로 검사한다(B1~B11).
//  실행: npx tsx src/org/asset-delivery.test.ts  (또는 npm run build 뒤 node scripts/run-tests.mjs asset-delivery)
import assert from "node:assert/strict";
import { resolveDeliveredVersion, deliveriesOf, type AssetVersionMark } from "./asset-delivery.js";

let pass = 0;
const ok = (name: string) => { pass++; console.log(`ok  ${name}`); };

const LATEST = { version: 5, content_hash: "h5" };
const MARKS: AssetVersionMark[] = [
  { version: 3, hash: "hA" },
  { version: 1, hash: "hA" },
  { version: 4, hash: "hB" },
  { version: 2, hash: "hA" },
  { version: 3, hash: "hA" },
  { version: 5, hash: "h5" },
  { version: 4, hash: "h5" },
  { version: 6, hash: "hA" },
  { version: 2, hash: "" },
];
const UNKNOWN = { version: null, current: false };

{
  const cases: Array<[string, string | null]> = [["null", null], ["빈 문자열", ""]];
  for (const [label, hash] of cases) assert.deepEqual(resolveDeliveredVersion(hash, LATEST, MARKS), UNKNOWN, label);
  ok("B1 hash 가 null·빈 문자열이면 판 미상");
}

{
  assert.deepEqual(resolveDeliveredVersion("h5", LATEST, MARKS), { version: 5, current: true });
  ok("B2 현재 판 content_hash 와 같으면 latest.version · current (과거 판에 같은 hash 가 있어도)");
}

{
  const cases: Array<[string, number]> = [["hA", 3], ["hB", 4]];
  for (const [hash, version] of cases) {
    assert.deepEqual(resolveDeliveredVersion(hash, LATEST, MARKS), { version, current: false }, hash);
  }
  ok("B3 과거 hash 는 현재 판보다 작은 판 중 가장 큰 번호로 푼다(중복·무순서·현재 이상 판 무시)");
}

{
  assert.deepEqual(resolveDeliveredVersion("hZ", LATEST, MARKS), UNKNOWN);
  ok("B4 과거 기록에 없는 hash 는 판 미상");
}

{
  const latest = { version: 5, content_hash: null };
  const cases: Array<[string | null, { version: number | null; current: boolean }]> = [
    ["h5", { version: 4, current: false }],
    ["hA", { version: 3, current: false }],
    ["hZ", UNKNOWN],
    [null, UNKNOWN],
  ];
  for (const [hash, want] of cases) assert.deepEqual(resolveDeliveredVersion(hash, latest, MARKS), want, String(hash));
  ok("B5 latest.content_hash 가 null 이면 어떤 hash 도 현재 판이 아니다");
}

type Snap = Parameters<typeof deliveriesOf>[1][string];
const ID = "liv-skill";
const ASSET = { id: ID, kind: "skill" };
const entry = (o: Partial<Snap["assets"][number]> = {}) => ({ id: ID, kind: "skill", managed: true, hash: "h5", ...o });
const snap = (assets: Snap["assets"], meta: Partial<Omit<Snap, "assets">> = { at: "2026-12-01T00:00:00Z", host: "mac", harness: "cursor" }): Snap => ({ ...meta, assets });
const run = (snapshots: Record<string, Snap>) => deliveriesOf(ASSET, snapshots, LATEST, MARKS);

{
  const rows = run({
    m1: snap([entry()]),
    m2: snap([entry({ id: "other" })]),
    m3: snap([entry({ kind: "hook" })]),
    m4: snap([entry({ kind: "command" }), entry({ kind: "subagent" })]),
    m5: snap([entry({ kind: "command", hash: "hZ" }), entry({ hash: "hA" })]),
  });
  const got = rows.map((r) => [r.machine_id, r.version]).sort();
  assert.deepEqual(got, [["m1", 5], ["m5", 3]]);
  ok("B6 id 와 kind 가 모두 같은 항목을 가진 컴퓨터만 · 같은 id 의 다른 kind 는 세지 않는다");
}

{
  const [row] = run({ m1: snap([entry({ managed: false, hash: "h5" })]) });
  assert.deepEqual(
    { managed: row.managed, hash: row.hash, version: row.version, current: row.current },
    { managed: false, hash: null, version: null, current: false },
  );
  ok("B7 managed=false 는 hash 가 실려 와도 hash·version null, current false");
}

{
  const cases: Array<[string, Snap["assets"][number], { hash: string | null; version: number | null; current: boolean }]> = [
    ["현재 판", entry({ hash: "h5" }), { hash: "h5", version: 5, current: true }],
    ["과거 판", entry({ hash: "hA" }), { hash: "hA", version: 3, current: false }],
    ["기록 없는 hash", entry({ hash: "hZ" }), { hash: "hZ", version: null, current: false }],
    ["옛 키트(hash 키 없음)", { id: ID, kind: "skill", managed: true }, { hash: null, version: null, current: false }],
  ];
  for (const [label, asset, want] of cases) {
    const [row] = run({ m1: snap([asset]) });
    assert.deepEqual({ hash: row.hash, version: row.version, current: row.current }, want, label);
  }
  ok("B8 managed=true 는 hash 를 B1~B5 로 푼다 · hash 없는 옛 보고는 판 미상");
}

{
  const cases: Array<[string, Partial<Omit<Snap, "assets">>, { host: string | null; harness: string | null; at: string | null }]> = [
    ["모두 없음", {}, { host: null, harness: null, at: null }],
    ["모두 있음", { at: "2026-12-07T09:00:00Z", host: "mac-1", harness: "cursor" }, { host: "mac-1", harness: "cursor", at: "2026-12-07T09:00:00Z" }],
  ];
  for (const [label, meta, want] of cases) {
    const [row] = run({ m1: snap([entry()], meta) });
    assert.deepEqual({ host: row.host, harness: row.harness, at: row.at }, want, label);
  }
  ok("B9 host·harness·at 이 없으면 null");
}

{
  const rows = run({
    old: snap([entry()], { at: "2026-12-01T00:00:00Z" }),
    none: snap([entry()], {}),
    newest: snap([entry()], { at: "2026-12-07T00:00:00Z" }),
    mid: snap([entry()], { at: "2026-12-04T00:00:00Z" }),
  });
  assert.deepEqual(rows.map((r) => r.machine_id), ["newest", "mid", "old", "none"]);
  ok("B10 at 최근 순 · at 없는 것은 뒤");
}

{
  const cases: Array<[string, Snap["assets"][number], string]> = [
    ["managed=false(현재 hash 실림)", entry({ managed: false, hash: "h5" }), "shadowed"],
    ["managed=false(hash 없음)", { id: ID, kind: "skill", managed: false }, "shadowed"],
    ["현재 판", entry({ hash: "h5" }), "current"],
    ["과거 판", entry({ hash: "hA" }), "older"],
    ["기록 없는 hash", entry({ hash: "hZ" }), "unknown"],
    ["hash 없음", { id: ID, kind: "skill", managed: true }, "unknown"],
  ];
  for (const [label, asset, want] of cases) {
    const [row] = run({ m1: snap([asset]) });
    assert.equal(row.status, want, label);
  }
  ok("B11 status — managed=false 는 shadowed, 그 밖엔 current·older·unknown");
}

console.log(`\n${pass} checks passed (asset-delivery)`);
