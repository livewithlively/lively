// 암호 관리(#5918) — 화면이 데스크톱 앱에 알리는 «누구 · 켜졌나»(apps/builtin/passwords/ui/context.ts autosaveContext).
//  이게 on 이어야 앱이 웹 칸 로그인에 «저장할까요?» 를 묻고, 믿는 컴퓨터끼리 우편 동기화도 돈다.
//  원준 2026-12-06 «ycombinator 로그인 마쳤는데 너 따로 뭐 하는거 없더라?» — 화면이 member_id 를 읽었는데 내 정보(/api/ui/me)의
//   구성원 열쇠는 userId 라 늘 꺼짐이었다. 그래서 표의 첫 줄은 **서버가 실제로 주는 모양**이다.
//
//  표: 내 정보 × 스위치 → 알릴 것
//   1 서버가 주는 내 정보(userId) · 켜짐        → on, member = userId
//   2 같은 내 정보 · 꺼짐                       → off
//   3 내 정보가 아직 없음(null · undefined)      → off
//   4 userId 가 빈 글 · 공백뿐                   → off
//   5 userId 가 글이 아님(숫자 · null)           → off
//   배선: 서버 whoami 가 userId 를 준다 · 화면이 state.me 를 그대로 넘긴다(두 곳) · 앱이 그 member 를 받는다(VAULT_MEMBER_RE)
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync } from "node:fs";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
const eq = (got, want, name) => { assert.deepEqual(got, want, `${name}: ${JSON.stringify(want)} 여야 하는데 ${JSON.stringify(got)}`); pass++; console.log(`ok  ${name}`); };
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`ok  ${name}`); };
const read = (p) => readFileSync(join(root, p), "utf8");

const { autosaveContext } = await loadAppModule("apps/builtin/passwords/ui/context.ts");
const OFF = { on: false, member: "", ws: "" };

//  /api/ui/me 가 실제로 주는 모양(2026-12-06 라이브 응답의 열쇠 그대로 · 값은 시험용).
const ME = { userId: "wonjoon-jang", email: "x@example.com", scopes: [], display_name: "장원준", vault: true, workspace: "lively", teams: [] };

eq(autosaveContext(ME, true, "lively"), { on: true, member: "wonjoon-jang", ws: "lively" }, "1 서버가 주는 내 정보 · 켜짐 → on");
eq(autosaveContext(ME, false, "lively"), OFF, "2 꺼짐 → off");
eq(autosaveContext(null, true, "lively"), OFF, "3 내 정보 없음(null) → off");
eq(autosaveContext(undefined, true, "lively"), OFF, "3 내 정보 없음(undefined) → off");
eq(autosaveContext({ ...ME, userId: "" }, true, "lively"), OFF, "4 userId 빈 글 → off");
eq(autosaveContext({ ...ME, userId: "   " }, true, "lively"), OFF, "4 userId 공백뿐 → off");
eq(autosaveContext({ ...ME, userId: 42 }, true, "lively"), OFF, "5 userId 숫자 → off");
eq(autosaveContext({ ...ME, userId: null }, true, "lively"), OFF, "5 userId null → off");

//  배선 — 위 표의 첫 줄이 «서버가 실제로 주는 모양» 이라는 것을 코드에서 다시 확인한다.
const WHOAMI = read("src/capabilities/whoami.ts");
ok(/userId:\s*u\.userId/.test(WHOAMI), "배선 서버 /api/ui/me 가 구성원 열쇠를 userId 로 준다");
const AS = read("apps/builtin/passwords/ui/autosave.ts");
ok((AS.match(/autosaveContext\(state\.me as MeLike \| null, featureOn\('vault'\)/g) || []).length === 2, "배선 화면이 state.me 를 그대로 넘긴다(저장 묻기 · 우편 동기화 두 곳)");
const MAINJS = read("desktop/main/main.mjs");
const reSrc = (MAINJS.match(/const VAULT_MEMBER_RE = \/(.+)\/;/) || [])[1];
ok(!!reSrc, "배선 앱의 구성원 검사식을 찾았다");
ok(new RegExp(reSrc).test(autosaveContext(ME, true, "lively").member), "배선 앱이 화면이 알린 member 를 받는다(VAULT_MEMBER_RE)");

console.log(`\n${pass} passed`);
