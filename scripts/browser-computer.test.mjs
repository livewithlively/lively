// #6211 — 데스크톱 앱이 여러 컴퓨터에 켜져 있을 때: 화면이 «어느 컴퓨터인지» 를 알리는 판정(web/v2/browser-computer.ts)과,
//  암호 관리에서 «이 컴퓨터에 저장해 둔 로그인 중 서버 목록에 올릴 것»(apps/builtin/passwords/ui/sync-plan.ts), 그리고 그 둘의 화면 배선.
//  상민 2026-12-14 «데스크탑 앱 2개이상 붙어있을때 웹브라우저가 자동으로 가장 마지막 세션 붙은 노드로 라우팅» ·
//   «맥미니에서 비밀번호 몇 개 자동으로 넣기로 저장해놨는데 하나도 안뜬다».
//
//  사양 엣지 표 — 행마다 단언이 있다(★ = 고치기 전 코드에서 빨간불)
//   B1 저장된 컴퓨터 id 가 꼴에 맞으면 그대로 쓰고(저장 안 함), 비었거나 꼴이 틀리면 새로 짓고 저장한다
//   B2 새 id 는 화면 꼴(c + 11~40자)과 게이트웨이 꼴(8~64자 · 영숫자 _ -)에 모두 든다
//   B3 스트림 주소 조각 — 빈 칸은 싣지 않고, 값은 주소용으로 감싼다
//   B4 다리 값 합치기 — 노드 · 열쇠 번호 · 이름은 꼴이 맞을 때만, 바뀌었을 때만 true
//   B5 상태 보고 꼴 — 빈 칸을 뺀다
//   V1 ★ 올릴 것 — 서버에 없거나 다른 메타만 · 다른 곳에서 지운 것과 [남겨 두기]는 빼고 · 서버 보관 칸과 id 가 같으면 다른 것으로 본다
//   W1 ★ 화면 배선 — 스트림 주소와 상태 보고에 컴퓨터 표시를 싣고, 페이지가 열린 탭의 세션만 «그 세션 탭» 으로 알린다
//   W2 ★ 자동 묻기 배선 — 저장 메타 올리기가 막히면 삼키지 않고 이 컴퓨터를 연결해 다시 올린다 · 켜질 때 한 번 올린다
//   W3 ★ 암호 관리 화면 — 연결 전 컴퓨터여도 이 컴퓨터의 로그인을 맞춘다(연결하고 올린다)
//   W4 ★ AI 의 저장 부탁(save_login) — 연결 전 컴퓨터여도 저장 창은 띄우고, 사람이 [저장]한 **뒤에만** 연결한다(부탁만으로는 연결하지 않는다)
//   S1 ★ 이 컴퓨터에 로그인이 없으면 연결하지 않는다(저절로 연결하는 근거는 «사람이 이 컴퓨터에 저장했다» 뿐)
//   S2 ★ 로그인이 있고 연결 전이면 연결한 뒤 서버에 없는 것만 올린다
//   S3 연결이 거절되면(토큰으로만 로그인한 앱 등) 올리지 않고 까닭과 로그인 수를 돌려준다
//   S4 ★ 서버 목록을 못 받아도 로그인 수는 잃지 않는다(사람에게 «N개가 목록에 없다» 를 말할 수 있게)
//   S5 이미 연결된 컴퓨터면 연결하지 않고 다른 것만 올린다
//   S6 하나를 못 올려도 나머지는 올리고, 못 올린 수와 첫 까닭을 돌려준다
//   S7 받아 둔 목록(given)이 있으면 처음엔 다시 받지 않는다 · 앱 목록을 못 읽으면 아무것도 안 한다
//   T1 ★ 토큰으로만 로그인한 앱이 받는 서버 거절 두 문구(사람 문 · 새 컴퓨터 등록)는 «할 일» 로 바꾼다 · 다른 문구는 그대로
//   T2 ★ 암호 관리 화면 — 그 경우 누르면 실패할 [이 컴퓨터 연결하기] 대신 할 일을 보인다 · 연결과 목록 받기의 거절도 같은 말로
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { transform } from "esbuild";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: Infinity })})`}`); } };
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);
const load = async (p) => { try { return await import(pathToFileURL(join(root, p)).href); } catch (e) { return { __err: String(e && e.message) }; } };

const C = await load("public/app/v2/browser-computer.js");
const P = await loadAppModule("apps/builtin/passwords/ui/sync-plan.ts");
ok(typeof C.computerIdFrom === "function", "B0 컴퓨터 표시 판정이 잎 모듈(v2/browser-computer.ts)에 있고 빌드 산출물로 불린다", C.__err);
ok(typeof P.toUpload === "function", "V0 올릴 것 판정이 잎 모듈(sync-plan.ts)에 있다");

if (typeof C.computerIdFrom === "function") {
  const fresh = () => "cfreshfreshfresh01";
  eq(C.computerIdFrom("cabcdefghijk123", fresh), { id: "cabcdefghijk123", save: false }, "B1 꼴에 맞는 저장값은 그대로");
  for (const bad of [null, undefined, "", "short", "x".repeat(70), "c has space 123", "habcdefghijk123"]) {
    eq(C.computerIdFrom(bad, fresh), { id: "cfreshfreshfresh01", save: true }, `B1 꼴이 틀린 저장값(${JSON.stringify(bad)})은 새로 짓고 저장`);
  }
  let n = 0;
  const id = C.newComputerId((len) => { n = len; return Uint8Array.from({ length: len }, (_, i) => (i * 37) % 256); });
  ok(C.COMPUTER_ID_RE.test(id) && /^[A-Za-z0-9_-]{8,64}$/.test(id) && n >= 12, "B2 새 id 는 화면 꼴과 게이트웨이 꼴에 모두 든다", id);
  eq(C.computerQuery({ id: "cabcdefghijk123" }), "&computer=cabcdefghijk123", "B3 빈 칸은 싣지 않는다");
  eq(C.computerQuery({ id: "cabcdefghijk123", name: "상민 맥북", node: "laibeulliui-macmini", vault_key: "a".repeat(24) }),
    `&computer=cabcdefghijk123&cname=${encodeURIComponent("상민 맥북")}&node=laibeulliui-macmini&vkey=${"a".repeat(24)}`, "B3 값은 주소용으로 감싼다");
  const m = { id: "cabcdefghijk123" };
  eq(C.mergeComputer(m, { node: "laibeulliui-macmini", vault: { ok: true, key_id: "a".repeat(24), label: "laibeulliui-Macmini" } }), true, "B4 처음 알면 true");
  eq(m, { id: "cabcdefghijk123", node: "laibeulliui-macmini", vault_key: "a".repeat(24), name: "laibeulliui-Macmini" }, "B4 노드 · 열쇠 번호 · 이름을 합친다");
  eq(C.mergeComputer(m, { node: "laibeulliui-macmini", vault: { ok: true, key_id: "a".repeat(24), label: "laibeulliui-Macmini" } }), false, "B4 같으면 false(다시 보고하지 않는다)");
  eq(C.mergeComputer(m, { node: "Bad Node!", vault: { ok: false, key_id: "b".repeat(24), label: "남의 이름" } }), false, "B4 꼴이 틀린 노드 · 실패한 다리 값은 받지 않는다");
  eq(C.mergeComputer({ id: "cabcdefghijk123" }, { node: undefined, vault: { ok: true, key_id: "zz", label: "a\u0000b" } }), true, "B4 열쇠 번호 꼴이 틀리면 이름만");
  eq(C.computerReport({ id: "cabcdefghijk123", name: "", node: undefined }), { id: "cabcdefghijk123" }, "B5 빈 칸을 뺀다");
}

if (typeof P.toUpload === "function") {
  const meta = (id, title = "깃허브", ai_policy = "always") => ({ id, title, hosts: ["github.com"], fields: ["username", "password"], ai_policy });
  const row = (id, title = "깃허브", store = "device", ai_policy = "always") => ({ id, store, title, hosts: ["github.com"], fields: ["username", "password"], ai_policy });
  const local = [
    { meta: meta("vi_new"), sig: "s1" },              // 서버에 없다 → 올린다
    { meta: meta("vi_same"), sig: "s2" },             // 같다 → 뺀다
    { meta: meta("vi_changed", "깃허브 회사"), sig: "s3" }, // 이름이 다르다 → 올린다
    { meta: meta("vi_dead"), sig: "s4" },             // 다른 곳에서 지웠다 → 뺀다
    { meta: meta("vi_kept"), sig: "s5" },             // [남겨 두기] → 뺀다
    { meta: meta("vi_server"), sig: "s6" },           // 같은 id 의 서버 보관 칸 → 다른 것으로 본다(올린다 — 서버가 판정한다)
    { meta: meta("vi_policy", "깃허브", "ask"), sig: "s7" }, // 권한이 다르다 → 올린다
  ];
  const items = [row("vi_same"), row("vi_changed"), row("vi_server", "깃허브", "server"), row("vi_policy")];
  eq(P.toUpload(local, items, ["vi_dead"], new Set(["vi_kept"])).map((x) => x.sig), ["s1", "s3", "s6", "s7"], "V1 ★ 서버에 없거나 다른 것만 · 지운 것과 남겨 두기는 뺀다");
  eq(P.toUpload([], items, [], new Set()), [], "V1 이 컴퓨터에 없으면 올릴 것도 없다");
  eq(P.sameMeta(meta("vi_x"), undefined), false, "V1 서버에 없으면 다르다");
}

if (typeof P.friendlyVaultError === "function") {
  const serverGate = read("apps/builtin/passwords/server/gate.ts");
  const human = /export const HUMAN_ONLY =\s*"([^"]+)"/.exec(serverGate)?.[1] ?? "";
  const reg = /export const REGISTER_NEEDS_SESSION =\s*"([^"]+)"/.exec(serverGate)?.[1] ?? "";
  ok(!!human && !!reg, "T1 전제 — 서버 문구 둘을 서버 소스에서 읽었다", { human, reg });
  eq(P.friendlyVaultError(human), P.TOKEN_LOGIN_HELP, "T1 ★ 사람 문 거절(HUMAN_ONLY) → 할 일");
  eq(P.friendlyVaultError(reg), P.TOKEN_LOGIN_HELP, "T1 ★ 새 컴퓨터 등록 거절(REGISTER_NEEDS_SESSION) → 할 일");
  eq(P.friendlyVaultError("기기는 10대까지입니다 — 안 쓰는 기기를 먼저 끊으세요"), "기기는 10대까지입니다 — 안 쓰는 기기를 먼저 끊으세요", "T1 다른 문구는 그대로");
  ok(/\[앱에서 열기\]/.test(P.TOKEN_LOGIN_HELP) && /로그인/.test(P.TOKEN_LOGIN_HELP), "T1 할 일에는 무엇을 누르는지가 있다");
}

//  ── 배선(소스 단언 — DOM 이 있어야 도는 자리라 실제 앱 화면에서 끝단을 본다) ──
const host = code(read("web/v2/browser-host.ts"));
ok(/'\/api\/ui\/browser\/host\/stream' \+ q\)/.test(host) && /\+ computerQuery\(computer\);/.test(host), "W1 ★ 스트림 주소에 컴퓨터 표시를 싣는다");
ok(/host\/state', \{[^}]*computer: computerReport\(computer\)/.test(host), "W1 ★ 상태 보고에 컴퓨터 표시를 싣는다");
ok(/allTabs\(\)\.filter\(\(t\) => t\.url && !isBlankUrl\(t\.url\)\)\.map\(\(t\) => sessionOfKey\(t\.key\)\)/.test(host), "W1 ★ 페이지가 열린 탭의 세션만 알린다(빈 탭이 첫 명령을 끌어오지 않게)");
ok(/computer\.id = loadComputerId\(\);/.test(host) && /localStorage\.setItem\(COMPUTER_STORE_KEY/.test(host), "W1 컴퓨터 id 를 앱 저장소에 둔다(다시 실어도 같다)");
const auto = code(read("apps/builtin/passwords/ui/autosave.ts"));
ok(!/registerLocalMeta\([^)]*\)\.catch\(\(\) => undefined\)/.test(auto), "W2 ★ 저장 메타 올리기의 실패를 삼키지 않는다");
ok(/\.catch\(\(\) => \{ void listThisComputer\(p\.meta\.member, true\); \}\)/.test(auto), "W2 ★ 막히면 이 컴퓨터를 연결해 다시 올린다");
ok(/if \(c\.on\) void listThisComputer\(c\.member, false\);/.test(auto), "W2 ★ 켜질 때 한 번 이 컴퓨터의 로그인을 올린다");
ok(/toast\(`이 컴퓨터에 저장한 로그인이 \[암호 관리\] 목록에 올라가지 못했습니다/.test(auto), "W2 못 올렸으면 사람에게 알린다");
const pw = code(read("apps/builtin/passwords/ui/app.ts"));
const syncFn = /async function syncLocal\([\s\S]*?\n\}/.exec(pw)?.[0] ?? "";
ok(!/if \(!v\?\.local \|\| !st\.this_device\) return;/.test(syncFn) && /if \(!st\.this_device\) \{\s*const r = await syncThisComputer\(st\.me, st\)/.test(syncFn), "W3 ★ 연결 전 컴퓨터에서도 이 컴퓨터의 로그인을 맞춘다");
const pwRender = /export async function renderPasswords\([\s\S]*?\n\}/.exec(pw)?.[0] ?? "";
//  #6238 — 안내는 앱에 [계정으로 로그인] 다리가 있는지에 따라 갈린다(그 판정은 scripts/desktop-login-return.test.mjs). 실패할 연결 단추를 숨기는 것은 그대로다.
ok(/const said = friendlyVaultError\(errMsg\(e\), !!bridge\);/.test(pwRender) && /vaultBridge\(\) && !tokenOnly \? registerButton\(/.test(pwRender), "T2 ★ 토큰 로그인 앱에는 실패할 연결 단추 대신 할 일을 보인다");
const vsync = code(read("apps/builtin/passwords/ui/sync.ts"));
ok(/catch \(e\) \{ throw new Error\(friendlyVaultError\(/.test(vsync) && /state: \(\) => vapi\('\/api\/ui\/vault\/state'\)\.catch\(\(e: unknown\) => \{ throw new Error\(friendlyVaultError\(/.test(vsync), "T2 ★ 연결 · 목록 받기의 거절도 같은 말로 바꾼다");
const save = /async function opSaveLogin\([\s\S]*?\n\}/.exec(host)?.[0] ?? "";
{
  //  셸 쪽 절반 — 이 함수가 부르는 것만 흉내 내어 실제로 돌린다.
  const log = [], tab = { key: "s1", url: "https://github.com/login", view: { getWebContentsId: () => 7 } };
  const env = { SESSIONLESS: "", SAVE_DECLINE_HOLD_MS: 600_000, saveDeclinedAt: new Map(), pickTab: () => tab, markAi() {}, reveal() {}, tabNoOfKey: () => 1,
    notifyHuman: () => log.push("notify"), askAppUi: async (name, a) => { log.push(name + (a ? ` ${a.id} ${a.connected}` : "")); return env[name](); } };
  const opSaveLogin = new Function(...Object.keys(env), (await transform(save, { loader: "ts" })).code + "\nreturn opSaveLogin;")(...Object.values(env));
  const ask = async (computer, login, keys = ["k1"]) => { log.length = 0; Object.assign(env, { vaultComputer: computer, saveLogin: login }); return opSaveLogin("s1", { keys, member: "me" }); };
  const me = async () => ({ ok: true, saves: true, key_id: "k1" }), cut = async () => { throw new Error("끊김"); };
  eq([await ask(me, async () => ({ outcome: "saved", meta: 1 })), [...log]], [{ outcome: "saved", meta: 1, tab: 1 }, ["vaultComputer", "notify", "saveLogin 7 true"]], "W4 ★ 사람에게 알린 뒤 저장을 앱에 맡기고, 저장했으면 탭 번호를 붙인다");
  await ask(me, async () => ({ outcome: "failed" }), []);
  ok(log.includes("saveLogin 7 false"), "W4 연결 전인 컴퓨터라고 알린다", [...log]);
  const lost = await ask(cut);
  ok(lost.outcome === "failed" && /불러오지 못했습니다.*끊김/.test(lost.reason) && !log.includes("notify"), "W4 앱을 받지 못하면 사람을 부르지 않고 실패라고 한다", lost);
  eq(await ask(me, cut), { outcome: "failed", reason: "끊김" }, "W4 저장이 던지면 그 까닭으로 실패라고 한다");
  eq((await ask(async () => ({ ok: true, saves: false }))).outcome, "refused", "W4 저장 창이 없는 구 앱이면 거절한다");
  eq(await ask(me, async () => ({ outcome: "declined" })), { outcome: "declined" }, "W4 사람이 저장하지 않았다");
  eq([(await ask(me)).outcome, [...log]], ["declined", ["vaultComputer"]], "W4 ★ 방금 저장하지 않은 사이트는 다시 묻지 않는다");
}
ok(/vault = await askAppUi\('vaultComputer'\)/.test(host) && /mergeComputer\(computer, \{ node, vault \}\)/.test(host), "W4 이 컴퓨터의 열쇠 번호도 앱에 묻는다");
{
  const log = [];
  globalThis.W4 = { toast: (m) => log.push("toast " + m), api: async (p, o) => { log.push(`${o?.method ?? "GET"} ${p}`); if (globalThis.W4.refuse === p) throw new Error("서버가 거절했다"); return {}; } };
  const S = await loadAppModule("apps/builtin/passwords/ui/save-login.ts", {
    "@lively/ui": "export const toast = (...a) => W4.toast(...a), el = () => null;",
    "@lively/shell": "export const api = (...a) => W4.api(...a), currentWorkspace = () => 'w';",
  });
  const desktop = (answer) => ({ browserVault: {
    identity: async () => ({ ok: true, key_id: "k1", label: "맥", enc_pub: "e", sign_pub: "s" }),
    sign: async (a) => { if (a.kind === "register") log.push("sign register"); return { ok: true, sig: "sig", key_id: "k1" }; },
    save: async (a) => { log.push(`save ${a.ws}`); return answer; },
  } });
  const run = async (answer, connected, refuse) => { log.length = 0; globalThis.W4.refuse = refuse; globalThis.window = { livelyDesktop: answer && desktop(answer) }; return S.saveLogin({ id: 1, member: "me", title: "", message: "", connected }); };
  const meta = { id: "vi_a" }, saved = { outcome: "saved", meta, sig: "ms", label: "맥" };
  const DEV = "POST /api/ui/vault/devices", PUT = "POST /api/ui/vault/local-items";
  eq([await run({ outcome: "declined" }, false), [...log]], [{ outcome: "declined", reason: null }, ["save w"]], "W4 ★ 사람이 저장하지 않으면 연결하지 않는다");
  eq([await run(saved, false), log.slice(0, 4)], [{ outcome: "saved", meta, sig: "ms", label: "맥" }, ["save w", "sign register", DEV, PUT]], "W4 ★ 연결은 사람이 [저장]한 뒤에 하고, 그다음 목록에 올린다");
  await run(saved, true);
  ok(!log.includes(DEV) && log.includes(PUT), "W4 이미 연결된 컴퓨터면 연결하지 않는다", [...log]);
  const failed = await run(saved, false, "/api/ui/vault/devices");
  ok(failed.outcome === "failed" && /연결하지 못해/.test(failed.reason) && !log.includes(PUT) && log.some((l) => /^toast .*목록에는 올리지 못했습니다/.test(l)), "W4 연결이 거절되면 올리지 않고 사람과 AI 에게 까닭을 말한다", { failed, log });
  eq((await run({ outcome: "refused", reason: "다른 창이 떠 있다" }, true)), { outcome: "refused", reason: "다른 창이 떠 있다" }, "W4 앱이 거절하면 그 까닭을 그대로 준다");
  eq(await S.vaultComputer(), { ok: true, key_id: "k1", label: "맥", error: undefined, saves: true }, "W4 이 컴퓨터의 열쇠 번호와 저장 창이 있는지를 답한다");
  delete globalThis.window.livelyDesktop.browserVault.save;
  eq((await S.vaultComputer()).saves, false, "W4 저장 창이 없는 구 앱");
  globalThis.window = {};
  eq(await S.vaultComputer(), null, "W4 데스크톱 앱이 아니면 null");
  delete globalThis.window;
}

//  ── S. 맞추기 흐름(syncWith — 가짜 다리) ──
if (typeof P.syncWith === "function") {
  const meta = (id, title = "깃허브") => ({ id, title, hosts: ["github.com"], fields: ["password"], ai_policy: "always" });
  const row = (id, title = "깃허브") => ({ id, store: "device", title, hosts: ["github.com"], fields: ["password"], ai_policy: "always" });
  const rig = (o = {}) => {
    const log = [];
    let connected = !!o.connected;
    const deps = {
      local: async () => { log.push("local"); if (o.localThrows) throw new Error("앱 다리 실패"); return o.local ?? { ok: true, items: [] }; },
      state: async () => { log.push("state"); if (o.stateThrows) throw new Error("사람만 열 수 있습니다"); return { this_device: connected ? "k1" : null, items: o.items ?? [], tombstones: o.tombstones ?? [] }; },
      connect: async () => { log.push("connect"); if (o.connectThrows) throw new Error("새 컴퓨터 등록은 웹에 로그인한 화면에서만 합니다"); connected = o.connectWorks !== false; return { existed: false }; },
      upload: async (m) => { log.push(`up:${m.id}`); if ((o.failIds ?? []).includes(m.id)) throw new Error(`올리기 실패 ${m.id}`); return {}; },
      kept: new Set(o.kept ?? []),
    };
    return { deps, log };
  };
  {
    const { deps, log } = rig({ local: { ok: true, items: [] } });
    const r = await P.syncWith(deps);
    eq([r.local, r.connectedNow, r.uploaded, log.includes("connect")], [0, false, 0, false], "S1 ★ 로그인이 없으면 연결하지 않는다");
  }
  {
    const items = [{ meta: meta("vi_a"), sig: "sa" }, { meta: meta("vi_b"), sig: "sb" }];
    const { deps, log } = rig({ local: { ok: true, items }, items: [row("vi_b")] });
    const r = await P.syncWith(deps);
    eq({ local: r.local, connectedNow: r.connectedNow, connected: r.connected, uploaded: r.uploaded, failed: r.failed }, { local: 2, connectedNow: true, connected: true, uploaded: 1, failed: 0 }, "S2 ★ 연결한 뒤 서버에 없는 것만 올린다");
    eq(log, ["local", "state", "connect", "state", "up:vi_a"], "S2 순서 — 목록 · 연결 · 다시 목록 · 올리기");
  }
  {
    const { deps, log } = rig({ local: { ok: true, items: [{ meta: meta("vi_a"), sig: "sa" }] }, connectThrows: true });
    const r = await P.syncWith(deps);
    ok(r.local === 1 && r.uploaded === 0 && /웹에 로그인한 화면/.test(r.error ?? "") && !log.some((x) => x.startsWith("up:")), "S3 연결이 거절되면 올리지 않고 까닭과 로그인 수를 준다", r);
  }
  {
    const { deps } = rig({ local: { ok: true, items: [{ meta: meta("vi_a"), sig: "sa" }, { meta: meta("vi_b"), sig: "sb" }] }, stateThrows: true });
    const r = await P.syncWith(deps);
    ok(r.local === 2 && /사람만/.test(r.error ?? ""), "S4 ★ 서버 목록을 못 받아도 로그인 수를 잃지 않는다", r);
  }
  {
    const { deps, log } = rig({ connected: true, local: { ok: true, items: [{ meta: meta("vi_a", "새 이름"), sig: "sa" }, { meta: meta("vi_b"), sig: "sb" }] }, items: [row("vi_a"), row("vi_b")] });
    const r = await P.syncWith(deps);
    ok(!log.includes("connect") && r.uploaded === 1 && log.includes("up:vi_a") && !log.includes("up:vi_b"), "S5 이미 연결됐으면 연결하지 않고 다른 것만 올린다", { r, log });
  }
  {
    const items = [{ meta: meta("vi_a"), sig: "sa" }, { meta: meta("vi_b"), sig: "sb" }, { meta: meta("vi_c"), sig: "sc" }];
    const { deps } = rig({ connected: true, local: { ok: true, items }, failIds: ["vi_a"] });
    const r = await P.syncWith(deps);
    ok(r.uploaded === 2 && r.failed === 1 && /vi_a/.test(r.error ?? ""), "S6 하나를 못 올려도 나머지는 올린다", r);
  }
  {
    const { deps, log } = rig({ connected: true, local: { ok: true, items: [{ meta: meta("vi_a"), sig: "sa" }] } });
    const r = await P.syncWith(deps, { this_device: "k1", items: [], tombstones: [] });
    ok(!log.includes("state") && r.uploaded === 1, "S7 받아 둔 목록이 있으면 다시 받지 않는다", { r, log });
    const bad = rig({ local: { ok: false, error: "키체인을 열지 못했습니다" } });
    const r2 = await P.syncWith(bad.deps);
    ok(r2.local === 0 && /키체인/.test(r2.error ?? "") && bad.log.join() === "local", "S7 앱 목록을 못 읽으면 아무것도 안 한다", { r2, log: bad.log });
  }
}

console.log(`\n${pass} 통과 · ${fail} 실패`);
if (fail) process.exit(1);
