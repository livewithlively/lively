// 암호 관리의 웍스 설정(#5918, #6283)은 유지한다. 등록부에서 선택 앱 사용을 꺼 둔 웍스에도 암호 관리 기능을 열지 않는다.
//
//  사양 엣지 표 — 행마다 시험이 있다
//   S1  기존 스위치의 기본값은 켜짐이다. 실제 사용은 앱도 켜져 있어야 한다. S2a 저장 값을 사용한다. S2b 칸·표가 없는 옛 DB에서는 꺼짐이다.
//   S2c 그 밖의 읽기 실패 → 주소 · 도구는 실패로 답하고, 보여 주기만 하는 자리는 꺼짐으로 접는다
//   S3 · S4 · S5 주소 · AI 도구 · 스위치 바꾸기는 apps/builtin/passwords/server/switch.test.ts 가 실제로 불러 본다. 여기는 S5 의 권한표만
//   S6  내 정보: 로그인 전 false · 읽기 실패 false · true 면 true
//   S7  부팅 시딩: 스위치에 묶인다 · 앱 id = 패키지 id
//   W0  화면의 스위치 읽기: me 없음 · vault 빠짐 · "true" · 1 · null(참 같은 값의 경계) → 꺼짐, true 만 켜짐
//   W1  앱 표: 암호 관리 줄이 vault 에 묶임 · 꺼지면 그 줄이 서지 않는다
//   W2  꺼진 채 #/passwords → 최근 기록 · 앱 인스턴스 없음 · W3 칸을 부르기 전에 «켜져 있지 않다» · W4 [나] 창 줄은 켜졌을 때만
//   W5  사람이 웹 칸에서 직접 로그인할 때 앱이 묻는 것(apps/builtin/passwords/ui/autosave.ts) — 화면은 스위치가 켜졌을 때만 앱에 «켜짐» 을 알린다(꺼지면 앱은 묻지 않는다)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*|--)/.test(l)).join("\n");

let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: Infinity })})`}`); } };
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);

const SCHEMA = code(read("src/org/schema/runtime-config.ts"));
const EN = code(read("src/vault/enabled.ts"));
const PERM = code(read("src/capabilities/permission-map.ts"));
const WHO = code(read("src/capabilities/whoami.ts"));
const SEED = code(read("src/apps/seed.ts"));
const SWITCHES = code(read("src/apps/builtin-switches.ts"));
const APPS = code(read("web/v2/apps.ts"));
const MAIN = code(read("web/v2/main.ts"));
const PW = code(read("apps/builtin/passwords/ui/app.ts"));
const ME = code(read("web/v2/me-modal.ts"));
const PKG = (() => { try { return JSON.parse(read("apps/builtin/passwords/lively-app.json")); } catch { return {}; } })();

// ── 서버 ─────────────────────────────────────────────────────────────────
// S1
ok(/ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS vault BOOLEAN NOT NULL DEFAULT true;/.test(SCHEMA), "S1 기존 웍스 스위치의 기본값을 보존한다(org_runtime_config.vault 기본 true)");

// S2
const enabledFn = (EN.match(/export async function vaultEnabled\(\)[\s\S]*?\n\}/) || [""])[0];
ok(/SELECT vault FROM org_runtime_config WHERE id = 1/.test(enabledFn) && /r\.rows\.length === 0 \|\| r\.rows\[0\]\.vault === true;/.test(enabledFn), "S2a 설정 행이 없으면 켜짐이고, 행이 있으면 저장 값을 쓴다", enabledFn.slice(0, 200));
ok(/new Set\(\["42703", "42P01"\]\)/.test(EN) && /if \(NOT_INSTALLED\.has\([^\n]*\)\) return false;\s*throw e;/.test(enabledFn), "S2b 칸 · 표가 없는 옛 DB 는 꺼짐 · S2c 그 밖의 읽기 실패는 던진다", enabledFn.slice(-160));
const available = (EN.match(/export async function vaultAvailable\(\)[\s\S]*?\n\}/) || [""])[0];
ok(/if \(!await vaultEnabled\(\)\) return false;/.test(available) && /return appIsOn\(VAULT_APP_ID\);/.test(available),
  "S2c 웍스 스위치와 앱 등록부가 모두 허용해야 암호 관리가 열린다");
ok(/export const vaultEnabledSafe = \(\): Promise<boolean> => vaultAvailable\(\)\.catch\(\(\) => false\);/.test(EN),
  "S2c 보여 주기만 하는 자리에서는 두 설정 중 하나라도 읽지 못하면 꺼진 것으로 표시한다");

// S5
ok(/"org_vault_set"/.test((PERM.match(/admin: \[[\s\S]*?\],/) || [""])[0]), "S5 권한표의 admin 에 있다");

// S6
ok(/vaultEnabledSafe\(\),/.test(WHO) && WHO.includes('vault: products?.find(entry => entry.id === "browser")?.modules.passwords ?? (vaultOn === true),'), "S6 브라우저와 암호 설정을 함께 확인하고, 목록이 없으면 안전한 읽기 결과만 쓴다");
ok(/: \[\[\], null, null, null, \{ firstRun: false, pending: false, lockSession: null \}, false, false, false, false, null, true\];/.test(WHO), "S6 로그인 전에는 암호가 꺼져 있고 앱 목록을 보내지 않는다");

// S7
ok(/\[VAULT_APP_ID, vaultEnabled\]/.test(SWITCHES) && /return switches\.get\(id\)\?\.\(\) \?\? true;/.test(SWITCHES)
  && /if \(!await \(deps\.builtinAppOn \?\? builtinAppOn\)\(id\)\)/.test(SEED),
  "S7 암호 관리 앱을 처음 설치할 때는 웍스 설정을 확인한다");
ok(/export const VAULT_APP_ID = "passwords";/.test(EN) && PKG.id === "passwords", "S7 스위치의 앱 id 가 패키지의 id 와 같다", PKG.id);

// ── 화면 ─────────────────────────────────────────────────────────────────
// W0 · W1 — 빌드 산출물의 실제 판정으로 잰다(앱 찾기 · 최근 · 고정 · 통합검색이 같은 appShownBy 를 쓴다 — agents-app.test A1).
let G = null, ST = null, gErr = "";
try { G = await import(pathToFileURL(join(root, "public/app/lib/app-gate.js")).href); ST = await import(pathToFileURL(join(root, "public/app/lib/state.js")).href); } catch (e) { gErr = String(e && e.message); }
ok(!!G && !!ST, "W0 판정 모듈이 빌드 산출물로 불린다", gErr);
const row = (APPS.match(/\{ key: 'passwords',[^\n]*\}/) || [""])[0];
const needs = (row.match(/needs: '([a-z_]+)'/) || [, undefined])[1];
ok(needs === "vault", "W1 앱 표의 암호 관리 줄이 스위치(vault)에 묶여 있다", row.slice(0, 160));
ok(/needs\?: 'agent_record' \| 'agile' \| 'vault';/.test(APPS), "W1 앱 표의 스위치 이름 타입에 vault 가 있다");
if (G && ST) {
  const meBefore = ST.state.me;
  const feat = (me) => { ST.state.me = me; try { return ST.featureOn("vault"); } finally { ST.state.me = meBefore; } };
  eq([feat(null), feat(undefined), feat({}), feat({ vault: false }), feat({ vault: "true" }), feat({ vault: 1 }), feat({ vault: null }), feat({ agent_record: true })],
    [false, false, false, false, false, false, false, false], "W0 me 없음 · vault 빠짐(옛 서버) · 참 같은 값 · 다른 스위치만 켜짐 → 꺼짐");
  eq(feat({ vault: true }), true, "W0 vault 가 true 면 켜짐");
  const on = () => true;
  const shown = (me) => { ST.state.me = me; try { return G.appShownBy({ hidden: false, tab: null, needs }, on, ST.featureOn); } finally { ST.state.me = meBefore; } };
  eq([shown({}), shown({ vault: false }), shown({ agent_record: true }), shown({ vault: true })], [false, false, false, true], "W1 그 줄은 vault 가 켜졌을 때만 선다");
}

// W2
const branch = (MAIN.match(/else if \(page === 'passwords'\) \{[\s\S]*?\n {4}\} else if/) || [""])[0];
const gatedBlk = (branch.match(/if \(featureOn\('vault'\)\) void noteInstalledAppOpened\('browser'\);/) || [""])[0];
const outside = branch.replace(gatedBlk, "");
ok(!!branch && !!gatedBlk && /browserSurface\(\{ url: '', passwordRoute: tab\.route \}\)/.test(branch) &&
  !/noteAppUse\(|noteInstalledAppOpened\(/.test(outside) && !/ensureSingletonAppInstance/.test(branch),
  "W2 꺼진 채 주소로 들어오면 최근 기록에 적지 않고 앱 인스턴스도 만들지 않는다(라우터)", branch.slice(0, 160));

// W3
const render = (PW.match(/export async function renderPasswords[\s\S]*?\n\}/) || [""])[0];
const pwOff = render.indexOf("if (!featureOn('vault') || !productOn(state.me, 'passwords'))"), firstLoad = render.indexOf("vapi(");
const pwOffBlk = pwOff >= 0 && firstLoad > pwOff ? render.slice(pwOff, firstLoad) : "";
ok(pwOff > 0 && firstLoad > pwOff && /return;/.test(pwOffBlk) && /켜져 있지 않습니다/.test(pwOffBlk) && !/api\(|vapi\(/.test(pwOffBlk), "W3 꺼진 채 들어오면 칸을 부르기 전에 «켜져 있지 않다» 를 보이고 끝낸다", [pwOff, firstLoad]);

// W4
ok(/if \(featureOn\('vault'\) && productOn\(state\.me, 'passwords'\)\) kids\.push\([^\n]*name: '사이트 로그인'[^\n]*goTo\('#\/passwords'\)/.test(ME) && (ME.match(/#\/passwords/g) || []).length === 1, "W4 [나] 창의 사이트 로그인 줄은 브라우저와 암호 관리가 허용된 때만 선다");

// W5
const AS = code(read("apps/builtin/passwords/ui/autosave.ts"));
const ctxFn = (code(read("apps/builtin/passwords/ui/context.ts")).match(/export function autosaveContext[\s\S]*?\n\}/) || [""])[0];
ok(/return vaultOn && member \? \{ on: true, member, ws \} : \{ on: false, member: '', ws: '' \};/.test(ctxFn), "W5 스위치가 꺼졌거나 누구인지 모르면 앱에 on:false", ctxFn.slice(0, 200));
ok(/autosaveContext\([^\n]*featureOn\('vault'\)/.test(AS), "W5 화면이 앱에 알리는 값은 스위치(vault)를 본다");
ok(/if \(!SOLO && !EMBEDDED\) void warmAppScreens\(\);/.test(MAIN) && /export const start: AppUi\['start'\] = startVaultAutosave;/.test(read("apps/builtin/passwords/ui/main.ts")) && /if \(started \|\| !v \|\| typeof v\.context !== 'function'\) return;/.test(AS), "W5 셸의 본 창에서, 묻는 다리가 있는 앱에서만 시작한다");

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
