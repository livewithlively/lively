// 암호 관리(#5918) — **개인 로그인은 이 컴퓨터에만**(원준 2026-12-06 «우리 서버에 개인 비번 안오는 방식 · 너도 못봐야함»).
//  데스크톱(desktop/main/vault-local.mjs)과 서버(apps/builtin/passwords/server/local.ts · plan.ts · totp.ts)가 같은 규칙인가 + 값이 서버 · AI · 웹 화면으로 갈 길이 없는가.
//  실행: npm run build && node scripts/vault-local.test.mjs   (dist 가 없으면 건너뛴다)
//  사양: 엣지 표 E1–E11 (DB 가 필요한 E5 · E8 의 SQL 은 apps/builtin/passwords/server/vault-local.pg-test.mjs)
//   E1 사이트 규칙이 두 쪽에서 같다      E2 저장 입력(빈 값 · 비밀번호 공백 · 2단계 키)   E3 탭 주소 → 저장할 사이트
//   E4 메타 서명 — 맞음만 받는다(다른 기기 · 끊긴 기기 · 다른 사람 · 본문 바꿈 · ±5분 경계)
//   E6 넣기(컴퓨터 보관) — 칸 없음 · never 어느 쪽이든 · ask/always 섞이면 묻기 · 2단계 번호는 이 컴퓨터가 만든다
//   E7 컴퓨터 파일 — 키체인 없음 · 못 엶 · 다른 출처/사람   E9 저장 창 — 둘째 요청 · 닫기 = declined
//   E10 handoff 뒤 저장 안내   E11 device 행인데 device_key 없음 · 서버 값 길에 device 행이 안 들어간다
//   I2 값이 지나는 길 — 메타에 값이 없다 · 저장 창은 바깥 연결이 없고 화면 찍기에서 빠진다 · 웹 화면으로는 메타만 돌아간다
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
const APP = "dist/builtin-apps/passwords/server";
const load = (p) => import(new URL(`../${p}`, import.meta.url).href);
if (!existsSync(join(root, APP, "local.js"))) { console.log("vault-local: dist 없음 — 건너뜀(빌드 뒤 돈다)"); process.exit(0); }
await (await load("dist/apps/builtin-servers.js")).loadBuiltinServers();   // 앱 파일은 게이트웨이가 준 손잡이로 돈다
const SL = await load(`${APP}/local.js`);
const SP = await load(`${APP}/plan.js`);
const ST = await load(`${APP}/totp.js`);
const L = await load("desktop/main/vault-local.mjs");
const DV = await load("desktop/main/vault-device.mjs");
const read = (p) => readFileSync(join(root, p), "utf8");

const memIo = (opts = {}) => {
  let file = opts.file ?? null;
  let writes = 0;
  return {
    get file() { return file; }, get writes() { return writes; },
    read: () => file, write: (s) => { writes++; file = s; },
    encrypt: (s) => Buffer.from("enc:" + Buffer.from(s, "utf8").toString("base64")),
    decrypt: (b) => { if (opts.locked) throw new Error("keychain locked"); const t = b.toString(); assert.ok(t.startsWith("enc:")); return Buffer.from(t.slice(4), "base64").toString("utf8"); },
    available: () => opts.available !== false,
  };
};
const outcome = (fn) => { try { return { ok: true, v: fn() }; } catch (e) { return { ok: false, e: String(e?.message || e) }; } };

// ── E1 사이트 규칙 — 데스크톱과 서버가 같은 판정 ──
{
  const cases = [
    "github.com", "GitHub.com", " github.com ", ".google.com", "accounts.google.com", "https://github.com/login", "github.com, gitlab.com",
    "", "   ", "1.2.3.4", "[::1]", ".github.io", ".co.uk", "foo.co.uk", ".foo.co.uk", "github.com:8443", "localhost", "intranet",
    "xn--bcher-kva.example", "a..b.com", "-bad.com", ["github.com", ".github.com"], ["x.com", "x.com"],
  ];
  for (const c of cases) {
    const d = outcome(() => L.normalizeHosts(c)), s = outcome(() => SP.normalizeHosts(c));
    assert.equal(d.ok, s.ok, `판정이 다르다: ${JSON.stringify(c)} desktop=${JSON.stringify(d)} server=${JSON.stringify(s)}`);
    if (d.ok) assert.deepEqual(d.v, s.v, `정리 결과가 다르다: ${JSON.stringify(c)}`);
  }
  for (const bad of ["", "1.2.3.4", ".github.io", ".co.uk", "localhost", "github.com:8443"]) assert.equal(outcome(() => L.normalizeHosts(bad)).ok, false, `받으면 안 된다: ${bad}`);
  assert.deepEqual(L.normalizeHosts(".google.com"), [".google.com"]);
  assert.deepEqual(L.normalizeHosts("GitHub.com"), ["github.com"]);
  ok(`E1 사이트 규칙 — ${cases.length}개 입력에서 데스크톱 · 서버 판정과 정리 결과가 같다 · IP · 공용 접미사 앞 점 · 포트 · 내부 이름은 거절`);
}

// ── E2 저장 입력 ──
{
  const base = { title: "깃허브", hosts: "github.com" };
  assert.throws(() => L.normalizeSaveInput({ ...base }), /하나는/);
  assert.throws(() => L.normalizeSaveInput({ ...base, username: "  ", password: "", otp: "" }), /하나는/);
  assert.deepEqual(L.normalizeSaveInput({ ...base, password: "x" }).values, { password: "x" });
  assert.equal(L.normalizeSaveInput({ ...base, password: "  pa ss  " }).values.password, "  pa ss  ");
  assert.equal(L.normalizeSaveInput({ ...base, username: "  me@x.com " }).values.username, "me@x.com");
  assert.throws(() => L.normalizeSaveInput({ ...base, password: "a\nb" }));
  assert.throws(() => L.normalizeSaveInput({ ...base, title: "깃\n허브", password: "x" }), /줄바꿈/);
  assert.throws(() => L.normalizeSaveInput({ ...base, username: "a\tb" }), /줄바꿈/);
  assert.throws(() => L.normalizeSaveInput({ ...base, otp: "not a seed !!" }), /2단계 인증 키/);
  assert.equal(L.normalizeSaveInput({ ...base, otp: "JBSW Y3DP EHPK 3PXP" }).values.otp, "JBSW Y3DP EHPK 3PXP");
  assert.equal(L.normalizeSaveInput({ ...base, password: "x" }).ai_policy, "ask");
  assert.throws(() => L.normalizeSaveInput({ ...base, password: "x", ai_policy: "sometimes" }));
  assert.throws(() => L.normalizeSaveInput({ hosts: "github.com", password: "x" }), /이름/);
  ok("E2 저장 입력 — 셋 다 비면 거절 · 하나면 받음 · 비밀번호 앞뒤 공백 그대로 · 줄바꿈 · 탭 거절(서버가 받지 않는 이름을 만들지 않는다) · 읽지 못하는 2단계 키 거절 · 권한 기본 «매번 묻기»");
}

// ── E3 탭 주소 → 저장할 사이트 ──
{
  assert.deepEqual(L.siteOfTabUrl("https://GitHub.com/login?x=1"), { ok: true, host: "github.com" });
  assert.deepEqual(L.siteOfTabUrl("https://github.com:443/login"), { ok: true, host: "github.com" });
  for (const u of ["http://github.com/login", "https://github.com:8443/", "about:blank", "", "file:///etc/passwd", "https://1.2.3.4/", "https://localhost/", "chrome://settings"]) {
    assert.equal(L.siteOfTabUrl(u).ok, false, `저장 창을 띄우면 안 된다: ${u}`);
  }
  ok("E3 탭 주소 — https 기본 포트만 사이트가 된다(http · 다른 포트 · about:blank · IP · 내부 이름은 저장 창을 띄우지 않는다)");
}

// ── TOTP 같음(2단계 번호는 이 컴퓨터가 만든다 — 서버 · 데스크톱이 같은 번호) ──
{
  for (const seed of ["JBSWY3DPEHPK3PXP", "otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8&period=30&algorithm=SHA256"]) {
    const d = L.parseOtpSeed(seed), s = ST.parseOtpSeed(seed);
    for (const t of [59_000, 1_111_111_109_000, 2_000_000_000_000]) assert.equal(L.totpCode(d, t), ST.totpCode(s, t));
  }
  ok("TOTP — 데스크톱과 서버가 같은 2단계 번호를 만든다(SHA1 · SHA256 · 자릿수 · 주기)");
}

// ── E4 메타 서명 ──
const keysA = DV.createVaultKeys(memIo()), keysB = DV.createVaultKeys(memIo());
const idA = keysA.identity(), idB = keysB.identity();
const devA = { key_id: idA.key_id, sign_pub: idA.sign_pub, revoked_at: null };
const devB = { key_id: idB.key_id, sign_pub: idB.sign_pub, revoked_at: null };
const item = { id: "vi_12345678-1234-4234-8234-123456789abc", member: "alice", title: "깃허브", hosts: ["github.com"], values: { username: "me", password: "s3cr3t-PW" }, ai_policy: "ask" };
const now = 1_800_000_000_000;
const sign = (keys, m) => keys.signLocalMeta(L.localMetaMessage(m));
const rejected = (why, msg) => assert.ok(typeof why === "string" && why.length > 0, msg || "받으면 안 되는 메타를 받았다");
{
  const m = L.metaOf(item, idA.key_id, "put", now);
  assert.equal(L.localMetaMessage(m), SL.localMetaMessage(m));
  assert.deepEqual(SL.parseLocalMeta(JSON.parse(JSON.stringify(m))), m);
  const sig = sign(keysA, m);
  assert.equal(SL.localMetaVerdict(m, sig, "alice", devA, now), null);
  assert.equal(SL.localMetaVerdict(m, sig, "alice", devA, now + SL.LOCAL_META_SKEW_MS), null);
  assert.equal(SL.localMetaVerdict(m, sig, "alice", devA, now - SL.LOCAL_META_SKEW_MS), null);
  rejected(SL.localMetaVerdict(m, sig, "alice", devA, now + SL.LOCAL_META_SKEW_MS + 1));
  rejected(SL.localMetaVerdict(m, sig, "alice", devA, now - SL.LOCAL_META_SKEW_MS - 1));
  rejected(SL.localMetaVerdict(m, sig, "bob", devA, now));
  rejected(SL.localMetaVerdict(m, sig, "alice", { ...devA, revoked_at: "2026-12-01" }, now));
  rejected(SL.localMetaVerdict(m, sig, "alice", null, now));
  rejected(SL.localMetaVerdict(m, sig, "alice", devB, now));
  rejected(SL.localMetaVerdict(m, sign(keysB, m), "alice", devA, now));
  for (const patch of [{ title: "깃허브2" }, { hosts: ["evil.com"] }, { ai_policy: "always" }, { fields: ["password"] }, { ts: now + 1 }, { id: "vi_12345678-1234-4234-8234-123456789abd" }]) {
    rejected(SL.localMetaVerdict({ ...m, ...patch }, sig, "alice", devA, now), `본문을 바꿨는데 받았다: ${JSON.stringify(patch)}`);
  }
  assert.throws(() => keysA.signLocalMeta("lively-vault-request-v1\nPOST\n/x"), /서명할 수 없는/);
  ok("E4 메타 서명 — 그 기기가 ±5분 안에 서명한 것만 받는다(경계 ±5분 정각은 받음 · 1ms 넘으면 거절) · 다른 기기 · 끊긴 기기 · 다른 사람 · 본문 바꿈 거절 · 서명 열쇠는 이 머리의 글만 서명");
}
{
  const m = L.metaOf(item, idA.key_id, "put", now);
  const shapes = [
    { ...m, v: 2 }, { ...m, op: "delete" }, { ...m, id: "x" }, { ...m, member: "a b" }, { ...m, key_id: "zz" }, { ...m, ts: 1.5 },
    { ...m, title: "" }, { ...m, title: "a\u0007b" }, { ...m, title: "x".repeat(121) }, { ...m, hosts: ["GitHub.com"] }, { ...m, hosts: "github.com" },
    { ...m, fields: [] }, { ...m, fields: ["password", "username"] }, { ...m, fields: ["password", "password"] }, { ...m, ai_policy: "x" },
  ];
  for (const s of shapes) assert.throws(() => SL.parseLocalMeta(s), undefined, `모양이 틀렸는데 받았다: ${JSON.stringify(s).slice(0, 120)}`);
  ok(`E4 메타 모양 — 판 · 종류 · id · 사람 · 기기 번호 · 시각 · 이름 · 정리 안 된 사이트 · 칸 순서/겹침 · 권한이 틀린 ${shapes.length}가지를 서버가 받지 않는다`);
}

// ── I2 메타 · 서버로 가는 것에 값이 없다 ──
{
  const m = L.metaOf(item, idA.key_id, "put", now);
  const wire = JSON.stringify({ meta: m, sig: sign(keysA, m) });
  assert.ok(!wire.includes("s3cr3t-PW") && !wire.includes('"me"'), wire);
  assert.deepEqual(Object.keys(m).sort(), ["ai_policy", "fields", "hosts", "id", "key_id", "member", "op", "title", "ts", "v"]);
  ok("I2 메타 — 이름 · 사이트 · 칸 종류 · 권한 · 기기 · 시각뿐이다(아이디 · 비밀번호가 실리지 않는다)");
}

// ── E6 넣기(컴퓨터 보관) ──
{
  const it = { ...item, values: { username: "me", password: " pw ", otp: "JBSWY3DPEHPK3PXP" } };
  const p = L.localFillPayload(it, "password", "ask", now);
  assert.equal(p.ok, true); assert.equal(p.p.value, " pw "); assert.deepEqual(p.p.hosts, ["github.com"]); assert.equal(p.p.policy, "ask");
  assert.equal(L.localFillPayload(null, "password", "ask").ok, false);
  assert.equal(L.localFillPayload(it, "note", "ask").ok, false);
  assert.equal(L.localFillPayload({ ...it, values: { username: "me" } }, "password", "ask").ok, false);
  assert.equal(L.localFillPayload({ ...it, ai_policy: "never" }, "password", "always").ok, false);
  assert.equal(L.localFillPayload({ ...it, ai_policy: "always" }, "password", "never").ok, false);
  assert.equal(L.localFillPayload({ ...it, ai_policy: "always" }, "password", "ask").p.policy, "ask");
  assert.equal(L.localFillPayload({ ...it, ai_policy: "ask" }, "password", "always").p.policy, "ask");
  assert.equal(L.localFillPayload({ ...it, ai_policy: "always" }, "password", "always").p.policy, "always");
  assert.equal(L.localFillPayload({ ...it, ai_policy: "always" }, "password", "bogus").ok, false, "모르는 서버 권한은 «쓰지 않음» 으로 읽는다");
  assert.equal(L.localFillPayload({ ...it, hosts: [] }, "password", "ask").ok, false);
  const o = L.localFillPayload(it, "otp", "ask", now);
  assert.equal(o.p.value, ST.totpCode(ST.parseOtpSeed("JBSWY3DPEHPK3PXP"), now));
  ok("E6 넣기 — 칸 없음 · 모르는 칸 종류 · 값 없음 · 사이트 없음 · never(어느 쪽이든)는 거절 · ask/always 섞이면 묻기 · 2단계 번호는 이 컴퓨터가 만든다");
}
// ── E6 넣기 요청(메인의 local) — 이 컴퓨터 · 이 출처 · 워크스페이스 · 사람의 칸만 ──
{
  const io = memIo();
  const V = L.createLocalVault(io);
  const origin = "https://lively.example";
  const a = V.create(L.normalizeSaveInput({ title: "깃허브", hosts: "github.com", password: "pw" }), { origin, member: "alice", ws: "acme" });
  const req = { item: a.id, key: idA.key_id, member: "alice", ws: "acme", field: "password", policy: "ask" };
  const r = L.localFillFor(V, req, idA.key_id, origin);
  assert.equal(r.ok, true); assert.equal(r.p.value, "pw");
  assert.equal(L.localFillFor(V, { ...req, key: idB.key_id }, idA.key_id, origin).ok, false, "다른 컴퓨터 앞 요청");
  assert.equal(L.localFillFor(V, req, "", origin).ok, false, "이 컴퓨터 열쇠가 없으면");
  assert.equal(L.localFillFor(V, { ...req, member: "bob" }, idA.key_id, origin).ok, false, "다른 사람");
  assert.equal(L.localFillFor(V, { ...req, ws: "" }, idA.key_id, origin).ok, false, "다른 워크스페이스");
  assert.equal(L.localFillFor(V, req, idA.key_id, "https://other.example").ok, false, "다른 게이트웨이");
  assert.equal(L.localFillFor(V, { ...req, policy: "never" }, idA.key_id, origin).ok, false, "서버 쪽 never");
  assert.equal(L.localFillFor(V, { ...req, policy: undefined }, idA.key_id, origin).ok, false, "서버 권한이 없으면 never");
  assert.equal(L.localFillFor(V, null, idA.key_id, origin).ok, false);
  ok("E6 넣기 요청 — 이 컴퓨터 열쇠 앞 · 같은 게이트웨이 · 같은 워크스페이스 · 같은 사람의 칸만 넣는다 · 서버 권한이 없거나 never 면 거절");
}

// ── E7 컴퓨터 파일 ──
{
  const who = { origin: "https://lively.example", member: "alice" };
  const input = L.normalizeSaveInput({ title: "깃허브", hosts: "github.com", username: "me", password: "s3cr3t-PW" });
  const off = memIo({ available: false });
  assert.throws(() => L.createLocalVault(off).create(input, who), /키체인/);
  assert.equal(off.writes, 0);
  const io = memIo();
  const V = L.createLocalVault(io);
  const a = V.create(input, who);
  assert.ok(!io.file.includes("s3cr3t-PW") && !io.file.includes("github.com"), "파일에 평문이 있다");
  assert.deepEqual(V.list(who).map((x) => [x.id, x.fields, "values" in x]), [[a.id, ["username", "password"], false]]);
  const V2 = L.createLocalVault(memIo({ file: io.file }));
  assert.equal(V2.get(a.id, who).values.password, "s3cr3t-PW");
  assert.equal(V2.get(a.id, { ...who, member: "bob" }), null);
  assert.equal(V2.get(a.id, { ...who, origin: "https://other.example" }), null);
  assert.deepEqual(V2.list({ ...who, member: "bob" }), []);
  assert.deepEqual(V2.list({ origin: "javascript:alert(1)", member: "alice" }), []);
  assert.equal(V2.remove(a.id, { ...who, member: "bob" }), false);
  assert.equal(V2.get(a.id, { ...who, ws: "other-ws" }), null, "다른 워크스페이스");
  assert.deepEqual(V2.list({ ...who, ws: "other-ws" }), []);
  assert.deepEqual(V2.list({ ...who, ws: "Bad WS!" }), [], "이상한 워크스페이스 이름");
  const b = V2.create(input, { ...who, ws: "acme" });
  assert.deepEqual(V2.list(who).map((x) => x.id), [a.id], "기본 워크스페이스 목록에 acme 칸이 섞이지 않는다");
  assert.deepEqual(V2.list({ ...who, ws: "acme" }).map((x) => x.id), [b.id]);
  const lockedIo = memIo({ file: io.file, locked: true });
  const before = lockedIo.file;
  assert.throws(() => L.createLocalVault(lockedIo).create(input, who));
  assert.equal(lockedIo.file, before); assert.equal(lockedIo.writes, 0);
  const brokenIo = memIo({ file: "{not json" });
  assert.throws(() => L.createLocalVault(brokenIo).list(who), /손상/);
  assert.equal(brokenIo.writes, 0);
  ok("E7 컴퓨터 파일 — 키체인 없으면 만들지 않음 · 못 열거나 깨졌으면 갈아엎지 않음 · 파일에 평문 없음 · 다른 출처 · 워크스페이스 · 사람의 칸은 보이지도 지워지지도 않는다");
}

// ── E9 · I2 저장 창 배선(데스크톱 메인 — 일렉트론이라 글로 본다) ──
{
  const main = read("desktop/main/main.mjs");
  const html = read("desktop/renderer/vault-save.html");
  const pre = read("desktop/preload/vault-save.cjs");
  const web = read("desktop/preload/web.cjs");
  const blockOf = (ch) => { const i = main.indexOf(`ipcMain.handle(IPC_WEB.${ch},`); assert.ok(i > 0, ch); return main.slice(i, main.indexOf("\n});", i)); };
  for (const ch of ["VAULT_SAVE", "VAULT_EDIT"]) {
    const b = blockOf(ch);
    assert.match(b, /if \(!fromGateway\(e\)\) return/, `${ch} 출처 확인`);
    assert.match(b, /if \(vaultSave\) \{[^\n]*return \{ outcome: "refused"/, `${ch} 둘째 창 거절`);
    assert.match(b, /if \(out\.outcome !== "saved"\) return out;\n\s*return \{ outcome: "saved", \.\.\.signedLocalMeta\(out\.item\)/, `${ch} 돌려주는 것은 서명한 메타`);
    assert.ok(!/values/.test(b.slice(b.indexOf('return { outcome: "saved"'))), `${ch} 돌려주는 줄에 값이 없다`);
  }
  for (const ch of ["VAULT_LOCAL", "VAULT_REMOVE", "VAULT_POLICY"]) assert.match(blockOf(ch), /if \(!fromGateway\(e\)\) return/, `${ch} 출처 확인`);
  assert.match(main, /function signedLocalMeta\(item\) \{[\s\S]{0,400}metaOf\(/);
  assert.match(main, /d0 = localFillFor\(vaultLocalOf\(\), arg\.local, me\.key_id, gatewayOriginNow\(\)\)/, "메인의 넣기는 localFillFor 를 지난다");
  assert.match(main, /const vaultWho = \(arg\) => \(\{ origin: gatewayOriginNow\(\), member: [^\n]*ws: /, "칸 주인에 워크스페이스가 들어간다");
  const win = main.slice(main.indexOf("function openVaultSaveWindow"), main.indexOf("function openVaultSaveWindow") + 4000);
  assert.match(win, /setContentProtection\(true\)/);
  assert.match(win, /sandbox: true/); assert.match(win, /contextIsolation: true/); assert.match(win, /nodeIntegration: false/);
  assert.match(win, /will-navigate/); assert.match(win, /setWindowOpenHandler\(\(\) => \(\{ action: "deny" \}\)\)/);
  assert.match(win, /"closed"[\s\S]{0,300}outcome: "declined"/, "창을 닫으면 declined");
  assert.match(main, /const fromSaveWin = \(e\) =>/);
  for (const ch of ["init", "submit", "cancel", "never", "close", "fit", "site"]) assert.match(main, new RegExp(`ipcMain\\.handle\\("lively-vault-save:${ch}", [^\\n]*\\{\\n\\s*if \\(!fromSaveWin\\(e\\)\\)`), `저장 창 ${ch} 은 그 창에서 온 것만`);
  //  창 높이 맞추기 — 창이 잰 높이는 saveWindowHeight 를 지나(화면 안 · 최소) 내용 크기로만 쓴다.
  const fitB = main.slice(main.indexOf("function fitVaultWindow("), main.indexOf("\n}", main.indexOf("function fitVaultWindow(")));
  assert.match(fitB, /saveWindowHeight\(/); assert.match(fitB, /setContentSize\(\w+, \w+\)/);
  assert.match(pre, /fit: \(h\) => ipcRenderer\.invoke\("lively-vault-save:fit", Number\(h\) \|\| 0\)/, "창이 보내는 것은 숫자 하나");
  //  사이트 이름 · 로고(#6567) — 앱에 든 표에서만 찾고, 바깥에서 온 그림은 검사를 지난 것만 창에 보낸다.
  assert.match(main, /ipcMain\.handle\("lively-vault-save:site"[\s\S]{0,260}siteView\(normalizeHosts\(/);
  assert.match(win, /st\.icon = safeIcon\(icon\);\n[^\n]*webContents\.send\("lively-vault-save:icon"/);
  assert.match(html, /connect-src 'none'/); assert.match(html, /default-src 'none'/); assert.match(html, /form-action 'none'/);
  assert.ok(!/<script>[\s\S]*?<\/script>/.test(html.replace(/<script src="[^"]+"><\/script>/g, "")), "인라인 스크립트가 없다");
  assert.match(pre, /contextBridge\.exposeInMainWorld\("vaultSave"/);
  assert.ok(!/lively-vault-save:/.test(web), "게이트웨이 화면(web.cjs)은 저장 창 채널을 모른다");
  ok("E9 · I2 저장 창 — 둘째 요청 거절 · 닫으면 declined · 화면 찍기 막음 · 샌드박스 · 이동/새 창 막음 · 바깥 연결 없음 · 저장 창 채널은 그 창에서만 · 웹 화면에는 서명한 메타만 돌아간다");
}

// ── E10 handoff 뒤 저장 안내 ──
{
  if (!existsSync(join(root, "dist/capabilities/browser.js"))) throw new Error("dist/capabilities/browser.js 없음 — 빌드하세요");
  const B = await load("dist/capabilities/browser.js");
  const user = { userId: "alice" };
  const done = { done: true, url: "https://github.com/login" };
  const asked = [];
  const saved = (answer) => async (q) => { asked.push(q); return answer; };
  assert.match(await B.saveHintAfterHandoff(done, user, saved(false)), /vault_save_ask[\s\S]*github\.com|github\.com[\s\S]*vault_save_ask/);
  assert.deepEqual(asked, [{ member: "alice", url: done.url }], "그 사람의 그 주소로 묻는다");
  assert.equal(await B.saveHintAfterHandoff(done, user, saved(true)), null, "이미 있다");
  assert.equal(await B.saveHintAfterHandoff(done, user, saved(null)), null, "암호 관리를 쓰지 않는 워크스페이스");
  assert.equal(await B.saveHintAfterHandoff({ ...done, done: false }, user, saved(false)), null);
  assert.equal(await B.saveHintAfterHandoff({ done: true, url: "http://github.com/" }, user, saved(false)), null);
  assert.equal(await B.saveHintAfterHandoff({ done: true, url: "https://github.com:8443/" }, user, saved(false)), null);
  assert.equal(await B.saveHintAfterHandoff(done, user, async () => { throw new Error("db down"); }), null);
  const src = read("src/capabilities/browser.ts");
  assert.match(src, /const out = await run\(user, ctx, "handoff", [\s\S]{0,200}saveHintAfterHandoff\(out, user\)/);
  ok("E10 handoff 뒤 — 사람이 끝냈고(done) 그 https 사이트의 로그인이 없을 때만 저장 안내 · 있음 · 꺼짐 · 미완 · http · 다른 포트 · 읽기 실패는 안내 없음");
}

// ── E11 새로 도입한 칸이 빌 때 ──
{
  const cap = read("apps/builtin/passwords/server/tools.ts");
  const store = read("apps/builtin/passwords/server/store.ts");
  //  값을 가진 컴퓨터(holders — 처음 저장한 컴퓨터 + 다른 컴퓨터 승인으로 받은 컴퓨터) 중 연결된 것이 없으면 거절.
  assert.match(cap, /if \(item\.store === "device"\) \{[\s\S]{0,600}const holders = item\.holders\.filter\(\(k\) => devices\.some\(\(d\) => d\.key_id === k\)\);\s*const holder = holders\.length \? devices\.find\(\(d\) => d\.key_id === holders\[0\]\) : undefined;\s*if \(!holder\) \{\s*await refuse\(409, "device_gone"/);
  const devBranch = cap.slice(cap.indexOf('if (item.store === "device") {'), cap.indexOf("} else {", cap.indexOf('if (item.store === "device") {')));
  assert.ok(!/itemValue|sealFill/.test(devBranch), "컴퓨터 보관 칸은 서버 값 길을 타지 않는다");
  assert.match(store, /export async function itemValue[\s\S]{0,600}store <> 'device' AND deleted_at IS NULL/);
  const SS = await load(`${APP}/store.js`);
  const row = { id: "vi_x", owner: "member:alice", title: "t", hosts: ["a.com"], ai_policy: "ask", store: "device", device_key: null };
  assert.deepEqual(SS.itemOf({ ...row, device_fields: [], has_password: true, has_username: true }).fields, [], "device 행은 _enc 칸(has_*)으로 칸 종류를 읽지 않는다");
  assert.deepEqual(SS.itemOf({ ...row, device_fields: null }).fields, []);
  assert.deepEqual(SS.itemOf({ ...row, device_fields: ["otp", "password", "bogus"] }).fields, ["password", "otp"]);
  assert.deepEqual(SS.itemOf({ ...row, store: "server", device_fields: ["otp"], has_password: true }).fields, ["password"], "서버 행은 device_fields 를 보지 않는다");
  //  holders — 새로 도입한 칸이 비었을 때(device_keys 없음 · null · device_key 없음) · 겹침 · 서버 행
  assert.deepEqual(SS.itemOf({ ...row, device_key: "k1" }).holders, ["k1"], "device_keys 가 없는 옛 행");
  assert.deepEqual(SS.itemOf({ ...row, device_key: "k1", device_keys: null }).holders, ["k1"]);
  assert.deepEqual(SS.itemOf({ ...row, device_key: "k1", device_keys: ["k2", "k1", "", 7] }).holders, ["k1", "k2"], "겹침 · 빈 값 · 글이 아닌 값은 뺀다");
  assert.deepEqual(SS.itemOf({ ...row, device_keys: ["k2"] }).holders, ["k2"], "device_key 가 없어도 받은 컴퓨터는 남는다");
  assert.deepEqual(SS.itemOf({ ...row, store: "server", device_key: "k1", device_keys: ["k2"] }).holders, [], "서버 행은 holders 가 없다");
  ok("E11 device 행 — device_key 가 없거나 끊긴 컴퓨터면 넣기 거절(device_gone) · 서버 값 길(itemValue · 상자)에 들어가지 않는다 · 칸 종류는 device_fields 에서");
}

console.log(`\n${pass} passed`);
