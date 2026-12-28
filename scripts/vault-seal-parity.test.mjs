// 암호 관리(#5918) — 서버가 잠그고(apps/builtin/passwords/server/seal.ts) 데스크톱 메인이 연다(desktop/main/vault-device.mjs). 두 쪽이 같은 규칙인가.
//  실행: npm run build && node scripts/vault-seal-parity.test.mjs   (dist 가 없으면 건너뛴다)
//  S1 잠근 값을 그 기기만 연다 · S2 다른 기기 앞 상자 · 바꿔 낀 상자 · 만료는 못 연다 · S3 서명(요청 · 등록)을 서버가 확인한다
//  S4 열쇠 파일 — 다시 읽어도 같은 열쇠 · 키체인 없으면 만들지 않음 · 못 열면 갈아엎지 않음 · 깨진 파일은 알린다
//  D  넣기 판정 — https · 칸의 사이트만 · 묻기 창 기본은 «거절» · 격리 세계 검사 코드
//  W  페이지 읽기(lib/browser-page) — 비밀번호 칸 길이를 흘리지 않는다 · 찾기가 비밀번호 값을 뒤지지 않는다 · 가린 읽기
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };
if (!existsSync(join(root, "dist/builtin-apps/passwords/server/seal.js"))) { console.log("vault-seal-parity: dist 없음 — 건너뜀(빌드 뒤 돈다)"); process.exit(0); }
const S = await import(new URL("../dist/builtin-apps/passwords/server/seal.js", import.meta.url).href);
const D = await import(new URL("../desktop/main/vault-device.mjs", import.meta.url).href);

const memIo = (opts = {}) => {
  let file = opts.file ?? null;
  return {
    get file() { return file; },
    read: () => file, write: (s) => { file = s; },
    encrypt: (s) => Buffer.from("enc:" + s), decrypt: (b) => { if (opts.locked) throw new Error("keychain locked"); const t = b.toString(); assert.ok(t.startsWith("enc:")); return t.slice(4); },
    available: () => opts.available !== false,
  };
};

// ── S1 ──
const ioA = memIo(), A = D.createVaultKeys(ioA);
const B = D.createVaultKeys(memIo());
const idA = A.identity(), idB = B.identity();
assert.equal(idA.key_id, S.keyIdOf(idA.sign_pub));
assert.equal(S.validPublicKey("X25519", idA.enc_pub) && S.validPublicKey("Ed25519", idA.sign_pub), true);
ok("S1a 열쇠 번호 · 공개 열쇠 모양이 서버와 같다");
const payload = { v: 1, value: "s3cr3t 비밀", field: "password", hosts: ["github.com"], item: "깃허브", policy: "ask", use: 7, exp: Date.now() + 60_000 };
const boxA = S.sealFill({ key_id: idA.key_id, enc_pub: idA.enc_pub }, payload);
assert.deepEqual(A.open(boxA), payload);
ok("S1b 서버가 잠근 값을 그 기기가 연다(값 · 사이트 · 칸 · 기록 번호 그대로)");
assert.ok(!JSON.stringify(boxA).includes("s3cr3t"));
ok("S1c 상자에 값이 그대로 보이지 않는다");

// ── S2 ──
assert.throws(() => B.open(boxA));
ok("S2a 다른 기기는 못 연다");
const boxB = S.sealFill({ key_id: idB.key_id, enc_pub: idB.enc_pub }, payload);
assert.throws(() => A.open(boxB));
ok("S2b 다른 기기 앞 상자를 내 상자 자리에 끼워도 못 연다");
const forged = S.seal(idA.enc_pub, Buffer.from(JSON.stringify(payload)), S.fillAad(idB.key_id));
assert.throws(() => A.open(forged));
ok("S2c 받는 기기 번호(AAD)가 다르면 못 연다");
const tampered = { ...boxA, ct: boxA.ct.slice(0, -2) + (boxA.ct.endsWith("A") ? "BB" : "AA") };
assert.throws(() => A.open(tampered));
ok("S2d 상자를 고치면 못 연다(GCM 꼬리표)");
const old = S.sealFill({ key_id: idA.key_id, enc_pub: idA.enc_pub }, { ...payload, exp: Date.now() - 1 });
assert.throws(() => A.open(old), /유효 시간/);
ok("S2e 만료된 상자는 열지 않는다(되풀이 막기)");
const shortTag = { ...boxA, tag: boxA.tag.slice(0, 6) };
assert.throws(() => A.open(shortTag), /모양/);
ok("S2f 짧은 꼬리표는 받지 않는다(16바이트 고정)");

// ── S3 ──
const ts = Date.now();
const bodySha = S.sha256Hex(JSON.stringify({ title: "x" }));
const sig = A.signRequest({ method: "POST", path: "/api/ui/vault/items", ts, body_sha: bodySha });
assert.equal(S.verifySig(idA.sign_pub, S.requestMessage("POST", "/api/ui/vault/items", ts, bodySha), sig), true);
assert.equal(S.verifySig(idA.sign_pub, S.requestMessage("POST", "/api/ui/vault/items/x/delete", ts, bodySha), sig), false);
assert.equal(S.verifySig(idB.sign_pub, S.requestMessage("POST", "/api/ui/vault/items", ts, bodySha), sig), false);
ok("S3a 요청 서명 — 서버가 확인 · 경로가 다르거나 다른 기기 열쇠면 아니다");
assert.throws(() => A.signRequest({ method: "POST", path: "/api/ui/browser/eval", ts, body_sha: bodySha }), /서명할 수 없는/);
assert.throws(() => A.signRequest({ method: "DELETE", path: "/api/ui/vault/items", ts, body_sha: bodySha }), /서명할 수 없는/);
assert.throws(() => A.signRegister({ member: "a\nb", ts }), /서명할 수 없는/);
ok("S3b 정해진 꼴에만 서명한다(암호 관리 길 · GET/POST · 줄바꿈 든 이름 거절)");
const proof = A.signRegister({ member: "alice", ts });
assert.equal(S.verifySig(idA.sign_pub, S.registerMessage("alice", ts, idA.enc_pub, idA.sign_pub), proof), true);
assert.equal(S.verifySig(idA.sign_pub, S.registerMessage("mallory", ts, idA.enc_pub, idA.sign_pub), proof), false);
ok("S3c 등록 증명 — 그 사람 · 그 열쇠로만");

// ── S4 ──
const A2 = D.createVaultKeys(memIo({ file: ioA.file }));
assert.deepEqual(A2.identity(), idA);
assert.deepEqual(A2.open(boxA), payload);
ok("S4a 저장한 열쇠를 다시 읽어 같은 기기로 연다");
assert.ok(!ioA.file.includes(JSON.parse(ioA.file).enc_priv.slice(0, 0) + "\"d\""));
assert.ok(JSON.parse(ioA.file).enc_priv && !/"d":/.test(ioA.file));
ok("S4b 파일에는 개인 열쇠가 잠긴 채로만 있다");
assert.throws(() => D.createVaultKeys(memIo({ available: false })).identity(), /키체인/);
ok("S4c 키체인을 못 쓰면 열쇠를 만들지 않는다");
const lockedIo = memIo({ file: ioA.file, locked: true });
assert.throws(() => D.createVaultKeys(lockedIo).identity());
assert.equal(lockedIo.file, ioA.file);
ok("S4d 못 열어도 열쇠 파일을 갈아엎지 않는다(등록이 끊기지 않게)");
assert.throws(() => D.createVaultKeys(memIo({ file: "{broken" })).identity(), /손상되었습니다/);
ok("S4e 깨진 파일은 다시 등록하라고 알린다");

// ── D 넣기 판정 ──
assert.deepEqual(D.fillUrlDecision("https://github.com/login", ["github.com"]), { ok: true, host: "github.com" });
assert.equal(D.fillUrlDecision("http://github.com/login", ["github.com"]).ok, false);
assert.equal(D.fillUrlDecision("https://github.com.evil.io/", ["github.com"]).ok, false);
assert.equal(D.fillUrlDecision("https://accounts.google.com/", [".google.com"]).ok, true);
assert.equal(D.fillUrlDecision("about:blank", ["github.com"]).ok, false);
assert.equal(D.fillUrlDecision("https://github.com:8443/", ["github.com"]).ok, false);
ok("D1 탭의 실제 주소 — https · 칸의 사이트만(서버 urlAllowed 와 같은 규칙)");
const spec = D.askDialogSpec(payload, "github.com");
assert.deepEqual([spec.buttons, spec.defaultId, spec.cancelId], [["입력", "거절"], 1, 1]);
assert.match(spec.message, /깃허브/);
ok("D2 묻기 창 — 기본 · 취소는 «거절»(엔터 · Esc 로 넣지 않는다)");
for (const f of ["username", "password", "otp"]) {
  const src = D.elementCheckSource(f, "before");
  new Function(src);   // 문법이 맞는가
  assert.ok(!/\.value\b(?!\.length)/.test(src.replace(/el\.value\.length/g, "")), `${f} — 값을 읽지 않는다`);
}
assert.match(D.elementCheckSource("password", "before"), /\["password"\]/);
ok("D3 격리 세계 검사 코드 — 문법 · 값을 읽지 않음(길이만) · 비밀번호는 password 칸에만");

// ── W 페이지 읽기 ──
const page = readFileSync(join(root, "web/lib/browser-page.ts"), "utf8");
assert.ok(!page.includes("'•'.repeat("), "비밀번호 칸 점 개수로 길이를 흘리지 않는다");
assert.match(page, /secretish \? '' :/);
assert.match(page, /hideValues/);
ok("W1 읽기 — 비밀번호 길이 · 찾기로 값 맞추기 · 넣은 탭 값 가리기");
const host = readFileSync(join(root, "web/v2/browser-host.ts"), "utf8");
assert.match(host, /case 'eval': return withTab\(S, a, false, \(t\) => \{\n\s+if \(t\.secretAt\) throw new Error\(SECRET_LOCK_MSG\);/);
assert.match(host, /t\.aiEvalAt \|\| \(origin && evalOrigins\.has\(origin\)\)/);
assert.match(host, /case 'screenshot': return withTab\(S, a, false, \(t\) => \{\n[^\n]*\n\s+if \(t\.secretAt\) throw new Error\(SECRET_LOCK_MSG\);/);
assert.match(host, /sessionStorage\.setItem\(EVAL_ORIGINS_KEY/);
ok("W2 화면 — 넣은 탭의 eval · 화면 찍기 막기 · eval 한 탭 · 출처(새로고침 뒤에도)에는 넣지 않기");
const gate = readFileSync(join(root, "apps/builtin/passwords/server/gate.ts"), "utf8");
const routes = readFileSync(join(root, "apps/builtin/passwords/server/routes.ts"), "utf8");
assert.ok(!/firstDevice|first-device/.test(gate + routes), "첫 기기 예외가 없다");
assert.match(routes, /if \(h\.via !== "session"\) throw lively\.error\(403, REGISTER_NEEDS_SESSION\);/);
ok("W3 새 열쇠 등록은 웹 로그인 세션에서만(토큰 이름표 · 기기 서명으로는 새 열쇠를 못 올린다)");
const main = readFileSync(join(root, "desktop/main/main.mjs"), "utf8");
const fill = main.slice(main.indexOf("ipcMain.handle(IPC_WEB.VAULT_FILL"), main.indexOf("// 웹 칸 페이지 대화상자(#5883) — 게이트웨이 화면만"));
assert.ok(fill.indexOf("did-start-navigation") > 0 && fill.indexOf("moved") < fill.indexOf("await wc.insertText"));
assert.ok(/if \(!d\.ok \|\| moved \|\| !c\?\.ok\) return/.test(fill) && fill.lastIndexOf("fillUrlDecision") < fill.indexOf("await wc.insertText"));
ok("W4 메인 — 치기 바로 앞에서 주소 · 칸 · 이동을 다시 본다");
const pwUi = readFileSync(join(root, "apps/builtin/passwords/ui/app.ts"), "utf8");
//  DOM append · replaceChildren 은 null 을 글자 «null» 로 넣는다 — 빌 수 있는 자리가 든 호출은 kids() 로 거른다(화면에 «null» 이 뜨던 것).
//  2026-12-05 v2 화면: 빌 수 있는 자리는 el() · replaceKids() 의 자식으로만 넣는다(둘 다 null 을 건너뛴다).
//   DOM 의 append · replaceChildren 을 직접 부를 땐 맨 바깥 인자에 «… ? … : null» · «&& …» 가 없어야 한다(괄호 깊이를 세어 맨 바깥만 본다).
const domCalls = [];
for (const m of pwUi.matchAll(/\.(append|replaceChildren)\(/g)) {
  let depth = 1, i = m.index + m[0].length, top = "";
  for (; i < pwUi.length && depth > 0; i++) {
    const c = pwUi[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    if (depth === 1 && c !== ")") top += c;
  }
  domCalls.push(top);
}
assert.ok(domCalls.length >= 3, "DOM 직접 호출을 찾았다");
for (const top of domCalls) assert.ok(!/\?[^?]*:\s*null|&&/.test(top), "맨 바깥 인자에 빈 자리: " + top.slice(0, 80));
assert.ok(/replaceKids\(/.test(pwUi), "빌 수 있는 자리는 replaceKids 로 넣는다");
ok("W5 화면 — 빈 자리(null)가 글자로 뜨지 않는다");

console.log(`\nvault-seal-parity: ${pass} 단언 통과`);
