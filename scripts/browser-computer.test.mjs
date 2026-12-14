// #6211 — 데스크톱 앱이 여러 컴퓨터에 켜져 있을 때: 화면이 «어느 컴퓨터인지» 를 알리는 판정(web/v2/browser-computer.ts)과,
//  암호 관리에서 «이 컴퓨터에 저장해 둔 로그인 중 서버 목록에 올릴 것»(web/lib/vault-sync-plan.ts), 그리고 그 둘의 화면 배선.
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
//   W4 ★ AI 의 저장 부탁(save_login) — 연결 전 컴퓨터면 거절하지 않고 먼저 연결한다
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: Infinity })})`}`); } };
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);
const load = async (p) => { try { return await import(pathToFileURL(join(root, p)).href); } catch (e) { return { __err: String(e && e.message) }; } };

const C = await load("public/app/v2/browser-computer.js");
const P = await load("public/app/lib/vault-sync-plan.js");
ok(typeof C.computerIdFrom === "function", "B0 컴퓨터 표시 판정이 잎 모듈(v2/browser-computer.ts)에 있고 빌드 산출물로 불린다", C.__err);
ok(typeof P.toUpload === "function", "V0 올릴 것 판정이 잎 모듈(lib/vault-sync-plan.ts)에 있다", P.__err);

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

//  ── 배선(소스 단언 — DOM 이 있어야 도는 자리라 실제 앱 화면에서 끝단을 본다) ──
const host = code(read("web/v2/browser-host.ts"));
ok(/'\/api\/ui\/browser\/host\/stream' \+ q\)/.test(host) && /\+ computerQuery\(computer\);/.test(host), "W1 ★ 스트림 주소에 컴퓨터 표시를 싣는다");
ok(/host\/state', \{[^}]*computer: computerReport\(computer\)/.test(host), "W1 ★ 상태 보고에 컴퓨터 표시를 싣는다");
ok(/allTabs\(\)\.filter\(\(t\) => t\.url && !isBlankUrl\(t\.url\)\)\.map\(\(t\) => sessionOfKey\(t\.key\)\)/.test(host), "W1 ★ 페이지가 열린 탭의 세션만 알린다(빈 탭이 첫 명령을 끌어오지 않게)");
ok(/computer\.id = loadComputerId\(\);/.test(host) && /localStorage\.setItem\(COMPUTER_STORE_KEY/.test(host), "W1 컴퓨터 id 를 앱 저장소에 둔다(다시 실어도 같다)");
const auto = code(read("web/v2/vault-autosave.ts"));
ok(!/registerLocalMeta\([^)]*\)\.catch\(\(\) => undefined\)/.test(auto), "W2 ★ 저장 메타 올리기의 실패를 삼키지 않는다");
ok(/\.catch\(\(\) => \{ void listThisComputer\(p\.meta\.member, true\); \}\)/.test(auto), "W2 ★ 막히면 이 컴퓨터를 연결해 다시 올린다");
ok(/if \(c\.on\) void listThisComputer\(c\.member, false\);/.test(auto), "W2 ★ 켜질 때 한 번 이 컴퓨터의 로그인을 올린다");
ok(/toast\(`이 컴퓨터에 저장한 로그인이 \[암호 관리\] 목록에 올라가지 못했습니다/.test(auto), "W2 못 올렸으면 사람에게 알린다");
const pw = code(read("web/v2/passwords.ts"));
const syncFn = /async function syncLocal\([\s\S]*?\n\}/.exec(pw)?.[0] ?? "";
ok(!/if \(!v\?\.local \|\| !st\.this_device\) return;/.test(syncFn) && /if \(!st\.this_device\) \{\s*const r = await syncThisComputer\(st\.me, st\)/.test(syncFn), "W3 ★ 연결 전 컴퓨터에서도 이 컴퓨터의 로그인을 맞춘다");
const save = /async function opSaveLogin\([\s\S]*?\n\}/.exec(host)?.[0] ?? "";
ok(/if \(!keys\.includes\(me\.key_id\)\) \{\s*try \{ await connectThisComputer\(/.test(save), "W4 ★ 연결 전 컴퓨터면 먼저 연결한다");
const sync = code(read("web/v2/vault-sync.ts"));
ok(/if \(!out\.local\) return out;/.test(sync) && sync.indexOf("if (!out.local) return out;") < sync.indexOf("await connectThisComputer(member)"), "W3 이 컴퓨터에 로그인이 없으면 연결하지 않는다(연결은 그 컴퓨터에 저장했을 때만 저절로)");

console.log(`\n${pass} 통과 · ${fail} 실패`);
if (fail) process.exit(1);
