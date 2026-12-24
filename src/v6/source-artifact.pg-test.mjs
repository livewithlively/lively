// 자료의 원본을 어느 연결로 여는가(#6131) — PG 통합 시험. 실제 Postgres 가 필요하다(기본 npm test 밖, CI 의 PG 잡에서 돈다).
//    npm run build && ITEMS_DATABASE_URL=… node src/v6/source-artifact.pg-test.mjs
//
//  연결(토큰)은 수집기마다 따로 적혀 있다. 기본 설정만 보면, 수집기로 모으는 워크스페이스에서는 모든 파일이 «사라졌다» 로 읽힌다.
//  슬랙과 구글의 답만 가짜이고 나머지는 실제 코드다. 가짜 저장소는 «어느 토큰으로 왔는지» 를 파일 내용으로 돌려준다.
//
//   한 곳이 열 수 있다                      그 연결로 받는다 (꺼진 수집기도)
//   앞 수집기가 모르거나 연결이 끊겼다        다음 수집기로 받는다
//   모두 모른다고 답했다                     «원본 삭제/이동/권한상실»
//   받은 곳이 없고 하나라도 까닭을 댔다        그 까닭을 그대로 말한다 — 사라졌다고 하지 않는다
//   토큰을 새로 저장했다                     새 토큰을 쓴다
//   수집기가 없는 배포                       전처럼 기본 설정을 쓴다
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const state = mkdtempSync(path.join(tmpdir(), "artifact-pg-"));
process.env.LIVELY_STATE_DIR = state;
for (const k of Object.keys(process.env)) if (/^(SLACK|GDRIVE|GOOGLE)_/.test(k)) delete process.env[k];   // 이 컴퓨터의 토큰이 섞이지 않게
const DIST = new URL("../../dist", import.meta.url).href;
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { materializeSourceArtifact } = await import(`${DIST}/v6/source-artifact.js`);

let pass = 0, fail = 0;
const same = (name, got, want) => {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL ${name}\n     받음 ${a}\n     기대 ${b}`); }
};

// ── 가짜 바깥 ──
let slack = {}, drive = {}, download = 200, asked = [];
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init) => {
  const u = new URL(String(input)), by = /^Bearer (.+)$/.exec(new Headers(init?.headers).get("authorization") ?? "")?.[1] ?? "";
  if (u.hostname === "slack.com") {
    asked.push(by); const a = slack[by] ?? "invalid_auth";
    return json(a === "ok" ? { ok: true, file: { id: "F1", name: "ir.pdf", mimetype: "application/pdf", url_private_download: "https://files.slack.com/ir.pdf" } } : { ok: false, error: a });
  }
  if (u.hostname === "files.slack.com") return new Response(download === 200 ? `원본 ${by}` : "", { status: download, headers: { "content-type": "application/pdf" } });
  if (u.hostname === "oauth2.googleapis.com") return json({ access_token: `at-${new URLSearchParams(String(init.body)).get("refresh_token")}`, expires_in: 3599 });
  if (u.hostname === "www.googleapis.com") { asked.push(by); return drive[by] === "ok" ? new Response(`원본 ${by}`, { headers: { "content-type": "application/pdf" } }) : json({}, drive[by] ?? 401); }
  throw new Error(`배선: 예상하지 못한 주소 ${u.origin}`);
};

// ── 준비 ──
const KEY = "pgtest-artifact", TEAM = "T_PG_ARTIFACT";
const other = (await itemsPool.query(`SELECT (SELECT count(*) FROM org_collector WHERE preset_key IN ('slack', 'gdrive') AND key NOT LIKE '${KEY}%') + (SELECT count(*) FROM org_connector WHERE system IN ('slack', 'gdrive')) AS n`)).rows[0].n;
if (Number(other)) { console.error(`슬랙이나 드라이브 연결이 이미 있는 데이터베이스에서는 돌리지 않는다(${other}건)`); process.exit(1); }
const clear = async () => { await itemsPool.query(`DELETE FROM org_collector WHERE key LIKE '${KEY}%'`); await itemsPool.query(`DELETE FROM org_connector WHERE system = 'slack' AND updated_by = '${KEY}'`); };
/** 수집기를 이 줄들로 갈아 끼운다. 적은 차례가 곧 순서다. */
const collectors = async (...rows) => {
  await clear(); asked = [];
  for (const [i, { preset = "slack", enabled = true, ...secrets }] of rows.entries())
    await itemsPool.query(`INSERT INTO org_collector(key, preset_key, instance_key, enabled, sort, config, secrets) VALUES($1, $2, $1, $3, $4, $5, $5)`, [`${KEY}-${i}`, preset, enabled, i, JSON.stringify(secrets)]);
};
const addSource = async (kind, system, ext) => Number((await itemsPool.query(
  `INSERT INTO source(kind, title, body_md, provenance, external_system, external_instance, external_id) VALUES($1, 'ir.pdf', '[BINARY] filename=ir.pdf', 'observed', $2, '${TEAM}', $3) RETURNING id`, [kind, system, ext])).rows[0].id);
const open = async (id) => { try { return readFileSync((await materializeSourceArtifact(id)).path, "utf8"); } catch (e) { return e.message; } };
/** 받은 말에서 까닭만 — 우리말 안내가 바뀌어도 시험이 깨지지 않게. */
const why = async (id) => { const m = await open(id); return /unavailable/.test(m) ? "사라짐" : (/token_revoked|HTTP 500|연결이 없습니다/.exec(m)?.[0] ?? m); };

try {
  await itemsPool.query(`DELETE FROM source WHERE external_instance = '${TEAM}'`);
  const F = await addSource("slack", "slack", "file:F1"), G = await addSource("drive_file", "gdrive", "G1"), L = await addSource("local_file", "local", "pgtest/none.pdf");

  slack = { "xoxp-a": "ok" };
  await collectors({ preset: "gdrive", refresh_token: "rx", client_id: "c", client_secret: "s" }, { user_token: "xoxp-a" });
  same("수집기에만 토큰이 있어도 그 연결로 연다", [await open(F), asked], ["원본 xoxp-a", ["xoxp-a"]]);

  slack = { "xoxp-a": "file_not_found", "xoxb-b": "ok" };
  await collectors({ user_token: "xoxp-a" }, { bot_token: "xoxb-b" });
  same("앞 수집기가 그 파일을 모르면 다음 수집기로 연다", [await open(F), asked], ["원본 xoxb-b", ["xoxp-a", "xoxb-b"]]);

  slack = { "xoxp-a": "token_revoked", "xoxb-b": "ok" };
  await collectors({ user_token: "xoxp-a" }, { bot_token: "xoxb-b" });
  same("앞 수집기의 연결이 끊겼어도 다음 수집기로 연다", await open(F), "원본 xoxb-b");

  slack = { "xoxp-a": "ok", "xoxb-b": "ok" };
  await collectors({ user_token: "xoxp-a", enabled: false }, { bot_token: "xoxb-b" });
  same("켜진 수집기를 먼저 쓴다", [await open(F), asked], ["원본 xoxb-b", ["xoxb-b"]]);
  await collectors({ user_token: "xoxp-a", enabled: false });
  same("꺼진 수집기만 남았으면 그 연결로 연다", await open(F), "원본 xoxp-a");

  slack = { "xoxp-a": "file_not_found", "xoxb-b": "file_deleted" };
  await collectors({ user_token: "xoxp-a" }, { bot_token: "xoxb-b" });
  same("모두 모른다고 하면 사라진 것이다", [await why(F), asked.length], ["사라짐", 2]);

  slack = { "xoxp-a": "token_revoked", "xoxb-b": "file_not_found" };
  await collectors({ user_token: "xoxp-a" });
  same("연결이 끊긴 것을 사라졌다고 하지 않는다", await why(F), "token_revoked");
  await collectors({ user_token: "xoxp-a" }, { bot_token: "xoxb-b" });
  same("하나는 끊기고 하나는 모른다고 해도 까닭을 말한다", await why(F), "token_revoked");
  await collectors({});
  same("토큰이 없는 것을 사라졌다고 하지 않는다", [await why(F), asked], ["연결이 없습니다", []]);

  slack = { "xoxp-a": "ok" }; download = 500;
  await collectors({ user_token: "xoxp-a" });
  same("내려받다 실패한 것을 사라졌다고 하지 않는다", await why(F), "HTTP 500");
  download = 404; same("내려받을 파일이 없으면 사라진 것이다", await why(F), "사라짐"); download = 200;

  slack = { "xoxp-old": "token_revoked", "xoxp-new": "ok" };
  await collectors({ user_token: "xoxp-old" });
  const before = await why(F);
  await itemsPool.query(`UPDATE org_collector SET secrets = '{"user_token":"xoxp-new"}' WHERE key = '${KEY}-0'`);
  same("다시 연결하면 새 토큰을 쓴다", [before, await open(F)], ["token_revoked", "원본 xoxp-new"]);

  drive = { "at-ra": 404, "at-rb": "ok" };
  await collectors({ preset: "gdrive", refresh_token: "ra", client_id: "c", client_secret: "s" }, { preset: "gdrive", refresh_token: "rb", client_id: "c", client_secret: "s" });
  same("구글 계정이 둘이면 저마다의 토큰으로 연다", [await open(G), asked], ["원본 at-rb", ["at-ra", "at-rb"]]);
  asked = []; same("두 번째에도 계정이 섞이지 않는다", [await open(G), asked], ["원본 at-rb", ["at-ra", "at-rb"]]);

  slack = { "xoxb-base": "ok" };
  await collectors();
  await itemsPool.query(`INSERT INTO org_connector(system, enabled, config, secrets, updated_by) VALUES('slack', true, '{}', '{"bot_token":"xoxb-base"}', '${KEY}')`);
  same("수집기가 없는 배포는 기본 설정으로 연다", await open(F), "원본 xoxb-base");
  same("올린 파일은 전처럼 — 없으면 사라진 것이다", await why(L), "사라짐");
} finally {
  await clear(); await itemsPool.query(`DELETE FROM source WHERE external_instance = '${TEAM}'`); rmSync(state, { recursive: true, force: true });
}
console.log(`\n통과 ${pass} · 실패 ${fail}`);
await itemsPool.end();
process.exit(fail ? 1 : 0);
