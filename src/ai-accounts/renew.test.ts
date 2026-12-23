// 더한 ChatGPT 로그인의 갱신(#6745 · renew.ts) — 갱신 토큰은 한 번 쓰면 바뀌어, 순서 하나가 틀리면 로그인이 통째로 끊긴다.
//  이게 틀리면: 바뀐 갱신 토큰을 잃어 다시 로그인해야 하거나 · 두 곳이 같은 토큰을 쓰거나 · 토큰이 명령줄에 실리거나 · 토큰 파일이 주인의 홈에 남는다.
import assert from "node:assert/strict";
import { renewChatgpt, type RenewDeps } from "./renew.js";

let n = 0;
const t = async (name: string, fn: () => Promise<void>): Promise<void> => { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { console.error(`FAIL ${name}\n${(e as Error).message}`); process.exitCode = 1; } };
const NOW = Date.UTC(2026, 11, 23, 3), TAG = "own-codex-0123456789abcdef", NEED = 600_000, jwt = (o: unknown): string => `x.${Buffer.from(JSON.stringify(o)).toString("base64url")}.y`;
const auth = (leftMs: number, refresh: string, acct = "a1"): string => JSON.stringify({ auth_mode: "chatgpt", tokens: { id_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: acct } }), access_token: jwt({ exp: Math.floor((NOW + leftMs) / 1000) }), refresh_token: refresh } });
interface World { stored: string | null; /** 갱신이 끝난 뒤의 파일. null = 그대로다. */ after: string | null; ran: boolean; locked: boolean; seat: boolean; failWrite: boolean; log: string[]; script: string; files: Map<string, string> }
const world = (o: Partial<World> = {}): World & { d: RenewDeps } => {
  const w: World = { stored: auth(1000, "R1"), after: auth(9e8, "R2"), ran: true, locked: false, seat: true, failWrite: false, log: [], script: "", files: new Map(), ...o };
  const d: RenewDeps = {
    now: () => NOW,
    lock: async (tag) => { assert.equal(tag, TAG); if (w.locked) return null; w.log.push("잠금"); return async () => { w.log.push("풀기"); }; },
    stored: async () => { w.log.push("읽기"); return w.stored; },
    save: async (_t, a) => { w.log.push("저장"); w.stored = a; },
    seat: async (owner) => (w.seat && owner === "me" ? {
      home: "/home/box_me", mkdir: async (p) => { w.log.push(`폴더 ${p}`); },
      write: async (f, text) => { if (w.failWrite) throw new Error("자리가 없다"); w.log.push("쓰기"); w.files.set(f, text); },
      run: async (s) => { w.log.push("갱신"); w.script = s; if (w.after !== null) for (const k of w.files.keys()) w.files.set(k, w.after); return w.ran; },
      read: async (f) => w.files.get(f) ?? "", remove: async (p) => { w.log.push(`치우기 ${p}`); for (const k of [...w.files.keys()]) if (k.startsWith(p)) w.files.delete(k); },
    } : null),
  };
  return Object.assign(w, { d });
};
const DIR = `/home/box_me/.lively-ai-login/${TAG}`;

await t("R1 ★ 잠그고 다시 읽은 뒤에 갱신하고, 바뀐 것을 저장한 다음에 폴더를 치우고 푼다", async () => {
  const w = world(), v = await renewChatgpt(TAG, "me", NEED, w.d);
  assert.deepEqual(v, { value: auth(9e8, "R2"), until: NOW + 9e8 }); assert.equal(w.stored, auth(9e8, "R2")); assert.equal(w.files.size, 0);
  assert.deepEqual(w.log, ["잠금", "읽기", `폴더 ${DIR}/.codex`, "쓰기", "갱신", "저장", `치우기 ${DIR}`, "풀기"]);
});
await t("R2 ★ 토큰은 명령줄에 없다 — 스크립트에는 폴더의 이름만 있다", async () => { const w = world(); await renewChatgpt(TAG, "me", NEED, w.d); assert.ok(w.script.includes(DIR)); assert.ok(!/R1|R2|eyJ|"refresh_token"\s*:\s*"/.test(w.script.replace(/original\.tokens\?\.refresh_token/g, ""))); });
await t("R3 ★ 기다리는 사이 다른 곳이 갱신했으면 그것을 쓰고, 주인의 자리는 건드리지 않는다", async () => { const w = world({ stored: auth(9e8, "R9") }); assert.equal((await renewChatgpt(TAG, "me", NEED, w.d))?.value, auth(9e8, "R9")); assert.deepEqual(w.log, ["잠금", "읽기", "풀기"]); });
await t("R4 잠그지 못했으면 아무것도 하지 않고 던진다(잠깐 막힘)", async () => { const w = world({ locked: true }); await assert.rejects(renewChatgpt(TAG, "me", NEED, w.d)); assert.deepEqual(w.log, []); });
await t("R5 돌리지 못했으면 던지고(잠깐 막힘), 돌았는데 그대로면 다시 로그인이다 — 저장하지 않는다", async () => {
  const off = world({ ran: false, after: null }); await assert.rejects(renewChatgpt(TAG, "me", NEED, off.d)); assert.ok(!off.log.includes("저장")); assert.equal(off.log.at(-1), "풀기"); assert.ok(off.log.includes(`치우기 ${DIR}`));
  const same = world({ after: null }); assert.equal(await renewChatgpt(TAG, "me", NEED, same.d), null); assert.ok(!same.log.includes("저장"));
});
await t("R6 ★ 갱신 토큰이 바뀌었으면 남은 시간이 모자라거나 끝까지 돌지 못했어도 저장한다 — 앞의 것은 이미 쓰여 통하지 않는다", async () => {
  const short = world({ after: auth(1000, "R2") }); assert.equal(await renewChatgpt(TAG, "me", NEED, short.d), null); assert.equal(short.stored, auth(1000, "R2"));
  const cut = world({ ran: false, after: auth(9e8, "R2") }); assert.equal((await renewChatgpt(TAG, "me", NEED, cut.d))?.value, auth(9e8, "R2")); assert.equal(cut.stored, auth(9e8, "R2"));
});
await t("R7 다른 계정으로 바뀐 것은 저장하지도 쓰지도 않는다", async () => { const w = world({ after: auth(9e8, "R2", "a2") }), was = w.stored; assert.equal(await renewChatgpt(TAG, "me", NEED, w.d), null); assert.equal(w.stored, was); });
await t("R8 주인의 자리가 없거나 저장된 것이 없거나 깨졌으면 다시 로그인이다", async () => { for (const o of [{ seat: false }, { stored: null }, { stored: "{깨짐" }]) { const w = world(o); assert.equal(await renewChatgpt(TAG, "me", NEED, w.d), null, JSON.stringify(o)); assert.equal(w.log.at(-1), "풀기"); } });
await t("R9 쓰다가 실패해도 폴더를 치우고 잠금을 푼다", async () => { const w = world({ failWrite: true }); await assert.rejects(renewChatgpt(TAG, "me", NEED, w.d)); assert.deepEqual(w.log.slice(-2), [`치우기 ${DIR}`, "풀기"]); });
console.log(`\n${n} 통과`);
