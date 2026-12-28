// 암호 관리(#5918) — 새 로그인의 «AI 사용 권한» 기본값(원준 2026-12-28 «디폴트 값을 사용자화할 수 있게»). 실행: node desktop/main/vault-default-policy.test.mjs
//  사양: 저장 창의 [기본값으로 저장]을 누르면 고른 권한이 이 컴퓨터에 남고, 그 뒤 새 로그인을 저장하는 창은 그 권한을 먼저 골라 둔다.
//  엣지 표:
//   P1 정한 적 없음(새 파일 · 이 기능 전에 만든 파일) · 저장된 값이 이상함 → 매번 묻기
//   P2 세 권한 모두 저장된다 · 앱을 다시 열어도 남는다 · 마지막에 고른 것 · 매번 묻기로 되돌리기
//   P3 사람 · 워크스페이스 · 게이트웨이마다 따로
//   P4 모르는 권한 · 모르는 사람 → 거절하고 파일을 건드리지 않는다
//   P5 기본값을 저장해도 로그인 · 묻지 않기 · 믿는 컴퓨터가 그대로 · 로그인을 저장하고 지워도 기본값이 그대로 · 이미 저장한 로그인의 권한은 바뀌지 않는다
//   P6 파일을 못 쓰면 던지고 옛 기본값이 남는다 · 못 여는 파일은 덮어쓰지 않는다
//   P7 다른 컴퓨터로 보내지 않는다(보낼 바뀜이 생기지 않는다)
//   P8 배선 — 새로 저장하는 창 둘(방금 한 로그인 · 새 로그인과 AI 의 부탁)이 기본값을 쓴다 · 비밀번호 바꾸기와 고치기는 그 로그인의 권한 · 저장은 저장 창에서만 · 누구 것인지는 메인이 정한다
//   P9 저장한 뒤 화면 — 저장 위치와 다시 볼 곳을 따로 적는다
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AI_POLICIES, createLocalVault, whereText } from "./vault-local.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8");
let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const disk = (inner) => {
  const d = { file: inner === undefined ? null : JSON.stringify({ v: 1, blob: Buffer.from(JSON.stringify(inner)).toString("base64") }), writes: 0, full: false, locked: false };
  d.io = () => ({
    read: () => d.file, write: (s) => { if (d.full) throw new Error("ENOSPC"); d.writes++; d.file = s; },
    encrypt: (s) => Buffer.from(s, "utf8"), decrypt: (b) => { if (d.locked) throw new Error("locked"); return b.toString("utf8"); }, available: () => true,
  });
  return d;
};
const who = { origin: "https://g.example", member: "alice", ws: "" };
const login = (title, ai_policy = "ask") => ({ title, hosts: ["github.com"], values: { username: "a", password: "p" }, ai_policy });

{
  assert.equal(createLocalVault(disk().io()).defaultPolicy(who), "ask");
  assert.equal(createLocalVault(disk({ items: {}, never: {} }).io()).defaultPolicy(who), "ask", "이 기능 전에 만든 파일");
  const key = "https://g.example||alice";
  for (const bad of ["always", [], null, { [key]: null }, { [key]: "always" }, { [key]: { ai_policy: "root" } }]) assert.equal(createLocalVault(disk({ items: {}, defaults: bad }).io()).defaultPolicy(who), "ask", JSON.stringify(bad));
  assert.equal(createLocalVault(disk({ items: {}, defaults: { [key]: { ai_policy: "never" } } }).io()).defaultPolicy(who), "never", "위 검사가 실제로 그 자리를 읽는다");
  ok("P1 정한 적 없거나 이상하면 매번 묻기");
}
{
  assert.deepEqual([...AI_POLICIES].sort(), ["always", "ask", "never"]);
  for (const p of AI_POLICIES) {
    const d = disk();
    createLocalVault(d.io()).setDefaultPolicy(p, who);
    assert.equal(createLocalVault(d.io()).defaultPolicy(who), p, `다시 열어도 ${p}`);
    assert.deepEqual(Object.keys(JSON.parse(d.file)).sort(), ["blob", "updated_at", "v"], "잠긴 덩어리 안에만 둔다");
  }
  const d = disk(), V = createLocalVault(d.io());
  V.setDefaultPolicy("always", who); V.setDefaultPolicy("never", who);
  assert.equal(V.defaultPolicy(who), "never");
  V.setDefaultPolicy("ask", who);
  assert.equal(createLocalVault(d.io()).defaultPolicy(who), "ask");
  ok("P2 세 권한 모두 남는다 · 마지막에 고른 것 · 되돌리기");
}
{
  const d = disk(), V = createLocalVault(d.io());
  V.setDefaultPolicy("always", who); V.setDefaultPolicy("never", { ...who, ws: "acme" });
  const A = createLocalVault(d.io());
  assert.deepEqual([who, { ...who, ws: "acme" }, { ...who, ws: "beta" }, { ...who, member: "bob" }, { ...who, origin: "https://other.example" }].map((w) => A.defaultPolicy(w)), ["always", "never", "ask", "ask", "ask"]);
  ok("P3 사람 · 워크스페이스 · 게이트웨이마다 따로");
}
{
  const d = disk(), V = createLocalVault(d.io());
  for (const p of ["", "root", "ALWAYS", null, undefined, {}, "__proto__"]) assert.throws(() => V.setDefaultPolicy(p, who), /AI 사용 권한/, String(p));
  for (const w of [null, undefined, { ...who, member: "" }, { ...who, origin: "javascript:x" }]) { assert.throws(() => V.setDefaultPolicy("always", w), /계정/); assert.equal(V.defaultPolicy(w), "ask"); }
  assert.equal(d.writes, 0);
  ok("P4 모르는 권한 · 모르는 사람은 거절 · 파일 그대로");
}
const peer = { key_id: "a".repeat(24), enc_pub: "A".repeat(43), sign_pub: "B".repeat(43), label: "맥미니" };
{
  const d = disk(), V = createLocalVault(d.io());
  const a = V.create(login("깃허브", "never"), who);
  V.addNever("bank.example.com", who); V.addPeer(peer, who);
  V.setDefaultPolicy("always", who);
  let B = createLocalVault(d.io());
  assert.deepEqual([B.get(a.id, who).ai_policy, B.get(a.id, who).values.password, B.neverHosts(who), B.peers(who).length], ["never", "p", ["bank.example.com"], 1]);
  const b = B.create(login("둘째"), who); B.update(b.id, { title: "셋째" }, who); B.remove(a.id, who); B.addNever("x.example.com", who);
  B = createLocalVault(d.io());
  assert.equal(B.defaultPolicy(who), "always", "다른 것을 저장해도 기본값이 남는다");
  assert.equal(B.get(b.id, who).ai_policy, "ask", "저장은 창이 준 권한 그대로 — 기본값이 몰래 덮지 않는다");
  ok("P5 서로 덮어쓰지 않는다 · 이미 저장한 로그인의 권한은 그대로");
}
{
  const d = disk(), V = createLocalVault(d.io());
  V.setDefaultPolicy("never", who);
  d.full = true;
  assert.throws(() => V.setDefaultPolicy("always", who), /ENOSPC/);
  assert.equal(V.defaultPolicy(who), "never", "못 썼으면 바뀐 척하지 않는다");
  d.full = false;
  V.addNever("x.example.com", who);
  assert.equal(createLocalVault(d.io()).defaultPolicy(who), "never", "실패한 값이 다음 저장에 묻어 들어가지 않는다");
  const before = d.file, n = d.writes; d.locked = true;
  assert.throws(() => createLocalVault(d.io()).setDefaultPolicy("always", who));
  assert.deepEqual([d.file, d.writes], [before, n]);
  ok("P6 못 쓰면 옛 기본값 · 못 여는 파일은 덮어쓰지 않음");
}
{
  const V = createLocalVault(disk().io());
  V.addPeer(peer, who);
  V.setDefaultPolicy("always", who);
  assert.deepEqual(V.takePending(who), []);
  V.create(login("깃허브"), who);
  assert.equal(V.takePending(who).length, 1, "위 검사가 실제로 바뀜을 센다");
  ok("P7 기본값은 다른 컴퓨터로 가지 않는다");
}
{
  const main = read("main/main.mjs"), pre = read("preload/vault-save.cjs"), js = read("renderer/vault-save.js"), html = read("renderer/vault-save.html");
  const cut = (from, to) => { const i = main.indexOf(from); assert.ok(i >= 0, from); return main.slice(i, main.indexOf(to, i)); };
  assert.match(cut("ipcMain.handle(IPC_WEB.VAULT_SAVE,", "\n});"), /ai_policy: defaultPolicyOf\(who\), who,/);
  assert.match(cut("function vaultAutosaveAsk(", "\n}\n"), /autoHost: cand\.host, who,[\s\S]*ai_policy: item \? item\.ai_policy : defaultPolicyOf\(who\)/);
  assert.match(cut("ipcMain.handle(IPC_WEB.VAULT_EDIT,", "\n});"), /mode: "edit", who,[^\n]*ai_policy: item\.ai_policy/);
  assert.equal(main.match(/ai_policy: "ask"/g), null, "새로 저장하는 창에 고정된 권한이 남아 있지 않다");
  const h = cut('ipcMain.handle("lively-vault-save:default-policy"', "\n});");
  assert.match(h, /^[^\n]*\n\s*if \(!fromSaveWin\(e\)\) return \{ ok: false/, "저장 창에서 온 것만");
  assert.match(h, /setDefaultPolicy\(String\(policy \|\| ""\), vaultSave\.init\.who\)/, "누구 것인지는 메인이 정한다");
  assert.match(cut('ipcMain.handle("lively-vault-save:init"', "\n});"), /default_policy: i\.mode === "edit" \? null : defaultPolicyOf\(i\.who\)/);
  assert.match(pre, /setDefaultPolicy: \(p\) => ipcRenderer\.invoke\("lively-vault-save:default-policy", String\(p \|\| ""\)\)/);
  assert.match(js, /await api\.setDefaultPolicy\(want\)/);
  assert.match(html, /<div class="vs-pol vs-extra">\s*<div class="vs-pol-h">[\s\S]*id="pol-def-save"[^>]*>기본값으로 저장<\/button>[\s\S]*<div class="vs-seg" role="radiogroup"/, "권한을 고르는 칸 안에 있다");
  ok("P8 배선 — 새로 저장하는 창만 기본값 · 저장 창에서만 · 사람은 메인이");
}
{
  const html = read("renderer/vault-save.html"), done = html.slice(html.indexOf('id="done-view"'));
  assert.deepEqual([whereText("Haru-MacBookPro"), whereText("")], ["이 컴퓨터 (Haru-MacBookPro)", "이 컴퓨터"]);
  assert.deepEqual([...done.matchAll(/<span class="vs-k">([^<]+)</g)].map((m) => m[1]), ["저장 위치", "다시 보기"]);
  const button = "다른 컴퓨터에서 가져오기", app = readFileSync(join(here, "../../apps/builtin/passwords/ui/app.ts"), "utf8");
  assert.ok(done.includes(`[${button}]`) && app.includes(`text = '${button}'`), "글이 가리키는 버튼이 암호 관리 화면에 실제로 있다");
  ok("P9 저장한 뒤 화면 — 저장 위치 · 다시 보기 · 가리키는 버튼이 실제로 있다");
}
console.log(`\nvault-default-policy: ${pass} 묶음 통과`);
