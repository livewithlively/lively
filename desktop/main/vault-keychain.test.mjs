// 암호 관리(#5918) · 개발 실행의 키체인(#6087) — 패키지가 아닌 실행은 진짜 키체인을 쓰지 않는다. 실행: node desktop/main/vault-keychain.test.mjs
//  계기: 화면 캡처용으로 띄운 개발용 Electron 이 설치한 앱의 «lively-desktop Safe Storage» 를 읽으려 해, 사람 화면에 로그인 키체인 암호 창이 떴다.
//  엣지 표:
//   K1 스위치 이름은 Chromium 의 그것 그대로
//   K2 맥 × 패키지 아님 → 모의 키체인 · 맥 × 패키지 → 없음(설치한 앱은 진짜 키체인) · 윈도우 · 리눅스 → 없음
//   K3 packaged 를 모르면(undefined · null) 진짜 키체인을 쓰지 않는 쪽 — true 일 때만 진짜
//   K4 메인이 앱 준비 **전에** 건다 · 판정에 app.isPackaged 와 process.platform 을 넘긴다
//   K5 모의 열쇠로 못 여는 파일은 덮어쓰지 않는다(설치한 앱과 데이터 폴더를 같이 쓰는 개발 실행)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MOCK_KEYCHAIN_SWITCH, keychainSwitchFor, createVaultKeys } from "./vault-device.mjs";
import { createLocalVault, normalizeSaveInput } from "./vault-local.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const MAIN = readFileSync(join(here, "main.mjs"), "utf8");
let pass = 0;
const ok = (n) => { pass++; console.log(`ok  ${n}`); };

{
  assert.equal(MOCK_KEYCHAIN_SWITCH, "use-mock-keychain");
  ok("K1 스위치 이름");
}
{
  assert.equal(keychainSwitchFor({ packaged: false, platform: "darwin" }), MOCK_KEYCHAIN_SWITCH, "★ 개발 실행이 진짜 키체인을 읽는다 — 설치한 앱의 열쇠를 묻는 창이 뜬다");
  assert.equal(keychainSwitchFor({ packaged: true, platform: "darwin" }), null, "★ 설치한 앱이 모의 키체인을 쓴다 — 열쇠가 잠기지 않는다");
  for (const platform of ["win32", "linux"]) for (const packaged of [true, false]) assert.equal(keychainSwitchFor({ packaged, platform }), null, `${platform} 에는 걸지 않는다`);
  ok("K2 맥 × 패키지 아님만 모의 키체인");
}
{
  assert.equal(keychainSwitchFor({ packaged: undefined, platform: "darwin" }), MOCK_KEYCHAIN_SWITCH);
  assert.equal(keychainSwitchFor({ packaged: null, platform: "darwin" }), MOCK_KEYCHAIN_SWITCH);
  assert.equal(keychainSwitchFor({ packaged: 1, platform: "darwin" }), MOCK_KEYCHAIN_SWITCH, "true 가 아닌 참 같은 값은 패키지로 치지 않는다");
  ok("K3 packaged 를 모르면 진짜 키체인을 쓰지 않는다");
}
{
  const call = MAIN.indexOf("keychainSwitchFor({ packaged: app.isPackaged, platform: process.platform })");
  assert.ok(call >= 0, "★ 메인이 판정에 app.isPackaged · process.platform 을 넘기지 않는다");
  const at = MAIN.indexOf("if (keychainSwitch) app.commandLine.appendSwitch(keychainSwitch);");
  assert.ok(at > call, "★ 판정만 하고 스위치를 걸지 않는다");
  const lock = MAIN.indexOf("app.requestSingleInstanceLock()");
  const ready = MAIN.indexOf("app.whenReady()");
  assert.ok(lock >= 0 && ready >= 0, "수명 블록(단일 인스턴스 · whenReady)이 사라졌다");
  assert.ok(at < lock && at < ready, "★ 스위치가 준비 이후에 걸린다 — 안 먹는다(Chromium 이 이미 떴다)");
  ok("K4 메인이 준비 전에 건다");
}
{
  // 설치한 앱(진짜 키체인)이 쓴 파일을 모의 열쇠의 실행이 읽는다 — decrypt 가 던진다(실측: safeStorage.decryptString 이 던진다).
  const fileIo = (key, file) => {
    const st = { file, writes: 0 };
    return {
      st,
      read: () => st.file,
      write: (s) => { st.file = s; st.writes++; },
      encrypt: (s) => Buffer.from(`${key}:${s}`, "utf8"),
      decrypt: (b) => { const s = b.toString("utf8"); if (!s.startsWith(`${key}:`)) throw new Error("Error while decrypting the ciphertext provided to safeStorage.decryptString."); return s.slice(key.length + 1); },
      available: () => true,
    };
  };
  const real = fileIo("real", null);
  const id = createVaultKeys(real).identity();
  const devFile = real.st.file;
  const mock = fileIo("mock", devFile);
  assert.throws(() => createVaultKeys(mock).identity(), /decrypting/);
  assert.equal(mock.st.writes, 0, "★ 못 여는 열쇠 파일을 새로 만들어 덮어썼다 — 설치한 앱의 기기 등록이 끊긴다");
  assert.equal(mock.st.file, devFile);
  assert.equal(createVaultKeys(fileIo("real", devFile)).identity().key_id, id.key_id, "설치한 앱은 그대로 연다");

  const who = { origin: "https://g.example", member: "alice", ws: "" };
  const realLocal = fileIo("real", null);
  createLocalVault(realLocal).create(normalizeSaveInput({ title: "깃허브", hosts: ["github.com"], username: "a", password: "p", ai_policy: "ask" }), who);
  const localFile = realLocal.st.file;
  assert.ok(localFile, "설치한 앱이 로그인 파일을 썼다");
  const mockLocal = fileIo("mock", localFile);
  assert.throws(() => createLocalVault(mockLocal).create(normalizeSaveInput({ title: "다른 것", hosts: ["example.com"], username: "b", password: "q", ai_policy: "ask" }), who), /decrypting/);
  assert.throws(() => createLocalVault(mockLocal).list(who), /decrypting/, "목록도 못 연다고 말한다(빈 목록으로 꾸미지 않는다)");
  assert.equal(mockLocal.st.writes, 0, "★ 못 여는 로그인 파일을 덮어썼다 — 설치한 앱의 로그인이 통째로 사라진다");
  assert.equal(mockLocal.st.file, localFile);
  ok("K5 모의 열쇠로 못 여는 파일은 덮어쓰지 않는다");
}

console.log(`\n${pass} passed`);
