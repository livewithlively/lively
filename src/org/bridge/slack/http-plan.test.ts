// 슬랙 HTTP 수신의 순수 판정(#6668) — 서명 · 중계 서명 · 본문 읽기 · 설치 가르기. 틀리면 남이 슬랙인 척 글을 넣거나, 한 회사의 글이 다른 회사로 간다.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { installationEnded, readSlackBody, sameInstallation, signRelay, verifyRelay, verifySlackSignature } from "./http-plan.js";

const SECRET = "slack-signing-secret-for-test", NOW = 1_800_000_000;
const body = Buffer.from(JSON.stringify({ type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: "Ev1", event: { type: "app_mention" } }));
const sign = (b: Buffer, ts = NOW, secret = SECRET): Record<string, string> =>
  ({ "x-slack-request-timestamp": String(ts), "x-slack-signature": `v0=${crypto.createHmac("sha256", secret).update(`v0:${ts}:`).update(b).digest("hex")}` });

test("서명 — 맞는 것만 · 본문 한 글자 · 다른 비밀 · 5분 지난 것 · 머리 없음 · 비밀 없음은 거절", () => {
  const v = (h: Record<string, string>, b = body, secret: string | null = SECRET): boolean => verifySlackSignature(secret, { rawBody: b, headers: h, nowSec: NOW }).ok;
  assert.equal(v(sign(body)), true);
  assert.equal(v(sign(body), Buffer.from(body.toString().replace("T1", "T2"))), false, "본문이 바뀌었다");
  assert.equal(v(sign(body, NOW, "other")), false);
  assert.equal(v(sign(body, NOW - 301)), false, "옛 요청을 다시 보냈다");
  assert.equal(v(sign(body, NOW - 299)), true);
  assert.equal(v({}), false);
  assert.equal(v(sign(body), body, null), false, "비밀이 비면 늘 거절한다");
});

test("중계 서명 — 워크스페이스 · 다리 · 시각 · 본문이 모두 묶여 있다", () => {
  const o = { workspaceId: "w1", bridgeId: "liv-t1", ts: NOW }, header = signRelay("shared", o, body);
  const v = (p: Partial<{ workspaceId: string; bridgeId: string; header: string | undefined; nowSec: number }> = {}, b = body, secret: string | null = "shared"): boolean =>
    verifyRelay(secret, { workspaceId: "w1", bridgeId: "liv-t1", header, nowSec: NOW, ...p }, b).ok;
  assert.equal(v(), true);
  assert.equal(v({ workspaceId: "w2" }), false, "다른 워크스페이스로 옮겨 보낼 수 없다");
  assert.equal(v({ bridgeId: "liv-t2" }), false, "다른 다리로 옮겨 보낼 수 없다");
  assert.equal(v({ nowSec: NOW + 301 }), false);
  assert.equal(v({}, Buffer.from("{}")), false);
  assert.equal(v({ header: undefined }), false); assert.equal(v({ header: "t=1,v1=zz" }), false);
  assert.equal(v({}, body, "other"), false); assert.equal(v({}, body, null), false, "비밀이 없는 배포는 중계를 받지 않는다");
  //  계정 서버(lvly-cloud)의 시험이 같은 값을 맞춘다 — 한쪽만 바뀌면 여기서 드러난다.
  assert.equal(signRelay("relay-example", { workspaceId: "00000000-0000-4000-8000-0000000000a1", bridgeId: "liv-t0000001", ts: 1700000000 }, Buffer.from('{"a":1}')),
    `t=1700000000,v1=${crypto.createHmac("sha256", crypto.createHmac("sha256", "relay-example").update("lively-slack-relay/v1").digest()).update('v1:1700000000:00000000-0000-4000-8000-0000000000a1:liv-t0000001:{"a":1}').digest("hex")}`);
});

test("본문 — 주소 확인 · 이벤트 · 버튼 · 명령 · 깨진 것", () => {
  const read = (s: string, type = "application/json"): ReturnType<typeof readSlackBody> => readSlackBody(Buffer.from(s), { "content-type": type });
  assert.deepEqual(read(JSON.stringify({ type: "url_verification", challenge: "abc" })), { kind: "challenge", challenge: "abc" });
  const e = read(body.toString()); assert.equal(e.kind, "envelope");
  assert.ok(e.kind === "envelope" && e.appId === "A1" && e.teamId === "T1" && !e.interactive && e.env.type === "events_api");
  const form = "application/x-www-form-urlencoded";
  const p = read(`payload=${encodeURIComponent(JSON.stringify({ type: "block_actions", api_app_id: "A1", team: { id: "T1" }, user: { id: "U1" } }))}`, form);
  assert.ok(p.kind === "envelope" && p.interactive && p.teamId === "T1" && p.env.type === "interactive");
  const c = read("command=%2Fliv&team_id=T1&api_app_id=A1&user_id=U1&text=hi", form);
  assert.ok(c.kind === "envelope" && c.env.type === "slash_commands");
  assert.equal(read("ssl_check=1&token=x", form).kind, "ssl_check");
  for (const [s, t] of [["{", "application/json"], ["payload=%7B", form], ["a=b", form], ["", form]] as const) assert.equal(read(s, t).kind, "bad", s);
});

test("설치 — 앱과 팀이 둘 다 맞아야 한다 · 팀을 모르면 받지 않는다", () => {
  const want = { app_id: "A1", team_id: "T1" };
  assert.equal(sameInstallation({ appId: "A1", teamId: "T1" }, want), true);
  assert.equal(sameInstallation({ appId: "A1", teamId: "T2" }, want), false);
  assert.equal(sameInstallation({ appId: "A2", teamId: "T1" }, want), false);
  assert.equal(sameInstallation({ appId: "A1", teamId: null }, want), false);
  assert.equal(sameInstallation({ appId: "A1", teamId: "T1" }, { app_id: null, team_id: null }), false);
});

test("설치가 끝난 이벤트 — 앱을 지움 · 봇 토큰을 거둠. 사람 토큰만 거둔 것은 아니다", () => {
  const ev = (event: Record<string, unknown>): string | null => installationEnded({ type: "events_api", payload: { event } });
  assert.ok(ev({ type: "app_uninstalled" }));
  assert.ok(ev({ type: "tokens_revoked", tokens: { bot: ["U1"], oauth: [] } }));
  assert.equal(ev({ type: "tokens_revoked", tokens: { oauth: ["U1"], bot: [] } }), null);
  assert.equal(ev({ type: "message" }), null);
});
