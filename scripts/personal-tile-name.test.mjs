#!/usr/bin/env node
// 개인 워크스페이스 타일 글자(2026-12-09 원준 — «lively.agent.3의 워크스페이스» 가 «L워» 로 그려졌다).
//  타일은 워크스페이스 이름이 아니라 그 사람의 이름에서 글자를 딴다 — 레일 아래 내 아바타와 같은 글자여야 한다.
//  컴파일된 화면 모듈(public/app/lib/*.js)을 돌린다. 빌드가 없으면 건너뛴다(CI 는 run-tests --build).
//
//  T1  이름이 영문 한 덩어리(lively.agent.3) · 워크스페이스 이름이 «…의 워크스페이스» → 타일 글자 = 내 아바타 글자(LI) · «L워» 가 아니다
//  T2  한글 이름 → 첫 글자(원)
//  T3  닉네임을 쓰기로 켰다 → 닉네임에서
//  T4  이름이 없다 → 아이디에서 · 아이디도 없다 → 워크스페이스 이름에서(빈 글자가 아니다)
//  W1  타일(switcher.workspaceFace)이 이 함수를 쓴다 — 워크스페이스 이름을 그대로 넘기지 않는다
import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pn = join(root, "public/app/lib/person-name.js"), av = join(root, "public/app/lib/avatar.js");
if (!existsSync(pn) || !existsSync(av)) { console.log("personal-tile-name: 빌드가 없어 건너뜀(npm run build)"); process.exit(0); }
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.location ??= { origin: "http://x", pathname: "/ui/", search: "", hash: "", href: "http://x/ui/" };
const { personalTileName } = await import(pn);
const { initials } = await import(av);
let n = 0;
const ws = "lively.agent.3의 워크스페이스";
const me = { userId: "lively.agent.3", display_name: "lively.agent.3" };
assert.equal(initials(personalTileName(me, ws)), initials(me.display_name), "T1 타일 글자가 내 아바타 글자와 다르다"); n++;
assert.notEqual(initials(personalTileName(me, ws)), "L워", "T1 ★ 워크스페이스 이름에서 글자를 땄다(L워)"); n++;
assert.equal(initials(personalTileName(me, ws)), "LI"); n++;
assert.equal(initials(personalTileName({ userId: "wonjoon-jang", display_name: "원준" }, "원준의 워크스페이스")), "원", "T2"); n++;
assert.equal(personalTileName({ userId: "u", display_name: "장원준", nickname: "준", use_nickname: true }, "x"), "준", "T3"); n++;
assert.equal(personalTileName({ userId: "lively.agent.3", display_name: "" }, ws), "lively.agent.3", "T4 이름이 없으면 아이디"); n++;
assert.equal(personalTileName({ userId: "", display_name: "" }, ws), ws, "T4 아이디도 없으면 워크스페이스 이름"); n++;
assert.equal(personalTileName(null, ws), ws, "T4 사람 정보가 없다"); n++;
const sw = readFileSync(join(root, "web/v2/switcher.ts"), "utf8");
const line = sw.split("\n").find((l) => l.includes("w.kind === 'personal'") && l.includes("profileAvatar"));
assert.ok(line && line.includes("personalTileName(me, w.name)"), "W1 ★ 개인 워크스페이스 타일이 워크스페이스 이름으로 글자를 딴다"); n++;
console.log(`personal-tile-name: ${n} passed`);
