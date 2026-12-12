// 암호 관리의 워크스페이스 스위치(#5918) — 기본 꺼짐. 화면 · DB 없이 잰다(scripts/agents-app.test.mjs 의 A 절과 같은 방식).
//  왜: 원준 2026-12-06 «위험하니까 거기까지 닫진 않았으면» — main 에 들어간 암호 관리가 구축형(어니스트 · 고위드)의 다음 배포에 딸려 가도
//   켜지 않은 워크스페이스에서는 앱 · 주소 · AI 도구가 하나도 서지 않아야 한다. 한 군데라도 스위치를 안 보면 그 길로 새어 나간다.
//
//  사양 엣지 표 — 행마다 시험이 있다
//   S1  새 워크스페이스(값을 정한 적 없음) → 꺼짐 · S2a 저장 값이 정확히 true → 켜짐 · S2b 칸/표가 없는 옛 DB(새로 들인 칸의 부재) → 꺼짐(오류 아님)
//   S2c 그 밖의 읽기 실패 → 주소 · 도구는 실패로 답하고, 보여 주기만 하는 자리는 꺼짐으로 접는다
//   S3  꺼진 채 사람 주소(/api/ui/vault/* 전부) → 사람 확인보다 먼저 404 not_enabled
//   S4  꺼진 채 AI 도구 셋(vault_list · browser_fill_secret · vault_save_ask) → 첫 줄에서 404 · 세션의 도구 목록에서도 빠짐 · 묶음의 이름 = 실제 MCP 도구 이름
//   S5  스위치 바꾸기: 관리자만 · 앱 자격 403 · enabled 가 불린이 아니면 400 · MCP 에 없음 · 켜면 그 앱만 깐다
//   S6  내 정보: 로그인 전 false · 읽기 실패 false · true 면 true
//   S7  부팅 시딩: 스위치에 묶인다 · 앱 id = 패키지 id
//   W0  화면의 스위치 읽기: me 없음 · vault 빠짐 · "true" · 1 · null(참 같은 값의 경계) → 꺼짐, true 만 켜짐
//   W1  앱 표: 암호 관리 줄이 vault 에 묶임 · 꺼지면 그 줄이 서지 않는다
//   W2  꺼진 채 #/passwords → 최근 기록 · 앱 인스턴스 없음 · W3 칸을 부르기 전에 «켜져 있지 않다» · W4 [나] 창 줄은 켜졌을 때만
//   W5  사람이 웹 칸에서 직접 로그인할 때 앱이 묻는 것(web/v2/vault-autosave.ts) — 화면은 스위치가 켜졌을 때만 앱에 «켜짐» 을 알린다(꺼지면 앱은 묻지 않는다)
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
const ROUTES = code(read("src/vault/routes.ts"));
const CAP = code(read("src/capabilities/vault.ts"));
const PERM = code(read("src/capabilities/permission-map.ts"));
const WHO = code(read("src/capabilities/whoami.ts"));
const SEED = code(read("src/apps/seed.ts"));
const APPS = code(read("web/v2/apps.ts"));
const MAIN = code(read("web/v2/main.ts"));
const PW = code(read("web/v2/passwords.ts"));
const ME = code(read("web/v2/me-modal.ts"));
const PKG = (() => { try { return JSON.parse(read("apps/builtin/passwords/lively-app.json")); } catch { return {}; } })();

// ── 서버 ─────────────────────────────────────────────────────────────────
// S1
ok(/ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS vault BOOLEAN NOT NULL DEFAULT false;/.test(SCHEMA), "S1 새 워크스페이스는 꺼짐이다(org_runtime_config.vault 기본 false)");

// S2
const enabledFn = (EN.match(/export async function vaultEnabled\(\)[\s\S]*?\n\}/) || [""])[0];
ok(/SELECT vault FROM org_runtime_config WHERE id = 1/.test(enabledFn) && /\?\.vault === true;/.test(enabledFn), "S2a 저장 값이 정확히 true 일 때만 켜짐이다", enabledFn.slice(0, 200));
ok(/new Set\(\["42703", "42P01"\]\)/.test(EN) && /if \(NOT_INSTALLED\.has\([^\n]*\)\) return false;\s*throw e;/.test(enabledFn), "S2b 칸 · 표가 없는 옛 DB 는 꺼짐 · S2c 그 밖의 읽기 실패는 던진다", enabledFn.slice(-160));
ok(/export const vaultEnabledSafe = \(\): Promise<boolean> => vaultEnabled\(\)\.catch\(\(\) => false\);/.test(EN), "S2c 보여 주기만 하는 자리의 읽기는 실패를 꺼짐으로 접는다");

// S3 — 길이 하나 늘어도 이 셈이 같이 늘어야 초록이다(새 길이 스위치 밖으로 새지 않게).
const routeCount = (ROUTES.match(/app\.(get|post|put|patch|delete)\(/g) || []).length;
const humanFirst = (ROUTES.match(/app\.(?:get|post|put|patch|delete)\("[^"]+", \.\.\.mw, send\(async \(req\) => \{\n\s*const h = await human\(req\);/g) || []).length;
ok(routeCount >= 8 && humanFirst === routeCount, "S3 /api/ui/vault/* 의 모든 길이 맨 먼저 human(req) 를 지난다", { routeCount, humanFirst });
const human = (ROUTES.match(/const human = async \(req: express\.Request\) => \{[\s\S]*?\n {2}\};/) || [""])[0];
const offAt = human.indexOf('if (!(await vaultEnabled())) throw new HttpError(404, VAULT_OFF, { body: { code: "not_enabled" } });'), gateAt = human.indexOf("requireVaultHuman(");
ok(offAt > 0 && gateAt > offAt, "S3 꺼졌으면 사람 확인보다 먼저 404 not_enabled 다", human);
ok(/\.\.\.\(code \? \{ code \} : \{\}\)/.test(ROUTES), "S3 404 응답에 code(not_enabled)가 실린다 — 받는 쪽이 «꺼짐» 과 «없는 칸» 을 가를 수 있게");

// S4
const handlerHead = (name) => ((CAP.match(new RegExp(`name: "${name}",[\\s\\S]*?handler: async \\([^)]*\\) => \\{\\n([^\\n]*)`)) || [, ""])[1]).trim();
ok(handlerHead("vault_list") === "await requireVaultOn();", "S4 vault_list 는 핸들러 첫 줄에서 스위치를 본다", handlerHead("vault_list"));
ok(handlerHead("browser_fill_secret") === "await requireVaultOn();", "S4 browser_fill_secret 은 핸들러 첫 줄에서 스위치를 본다", handlerHead("browser_fill_secret"));
ok(handlerHead("vault_save_ask") === "await requireVaultOn();", "S4 vault_save_ask 는 핸들러 첫 줄에서 스위치를 본다", handlerHead("vault_save_ask"));
ok(/async function requireVaultOn\(\): Promise<void> \{\s*if \(!\(await vaultEnabled\(\)\)\) throw new HttpError\(404, VAULT_OFF, \{ body: \{ code: "not_enabled" \} \}\);/.test(CAP), "S4 꺼졌으면 404 not_enabled");
ok(/addToolGate\(VAULT_MCP_TOOL_NAMES, vaultEnabled\);/.test(CAP), "S4 두 도구는 세션의 도구 목록에서도 스위치에 묶인다(addToolGate)");
const mcpTools = [...CAP.matchAll(/name: "([a-z_]+)",[\s\S]*?expose: \{ mcp: (true|false)/g)].filter((m) => m[2] === "true").map((m) => m[1]).sort();
const gatedNames = (((EN.match(/VAULT_MCP_TOOL_NAMES: readonly string\[\] = \[([^\]]*)\]/) || [, ""])[1]).match(/"([a-z_]+)"/g) || []).map((s) => s.replaceAll('"', "")).sort();
ok(mcpTools.length === 3 && isDeepStrictEqual(mcpTools, gatedNames), "S4 묶음의 이름이 이 파일의 MCP 도구 이름과 같다(새 도구가 묶음 밖으로 새지 않는다)", { mcpTools, gatedNames });

// S5
const setBlk = (CAP.match(/name: "org_vault_set",[\s\S]*?\n\};/) || [""])[0];
ok(/scope: "admin",/.test(setBlk) && /expose: \{ mcp: false, rest: \[\{ method: "POST", paths: \["\/api\/ui\/org\/vault"\]/.test(setBlk), "S5 스위치 바꾸기는 관리자만 · REST 만(세션의 도구 목록에 없다)", setBlk.slice(0, 120));
ok(/if \(user\?\.appId\) throw new HttpError\(403,/.test(setBlk) && /typeof input\?\.enabled !== "boolean"\) throw new HttpError\(400,/.test(setBlk), "S5 앱의 자격은 403 · enabled 가 불린이 아니면 400");
ok(/seedBuiltinApps\(undefined, undefined, \{ only: \[VAULT_APP_ID\] \}\)/.test(setBlk), "S5 켜면 「암호 관리」 빌트인 앱만 그 자리에서 깐다");
ok(/"org_vault_set"/.test((PERM.match(/admin: \[[\s\S]*?\],/) || [""])[0]), "S5 권한표의 admin 에 있다");

// S6
ok(/vaultEnabledSafe\(\),/.test(WHO) && /vault: vaultOn === true,/.test(WHO), "S6 내 정보의 vault 는 Safe 읽기의 === true 다(읽기 실패 = false)");
ok(/: \[\[\], null, null, null, \{ firstRun: false, pending: false, lockSession: null \}, false, false(?:, false)*\];/.test(WHO), "S6 로그인 전(구성원 없음)에는 false 다");   // #6107 — 뒤에 스위치(관리자 세션의 바로 확정)가 더 붙어도 모두 false

// S7
ok(/\[VAULT_APP_ID\]: vaultEnabled/.test((SEED.match(/const GATED_BUILTIN_APPS[^\n]*/) || [""])[0]), "S7 「암호 관리」 빌트인 앱은 스위치가 켜진 워크스페이스에만 새로 깔린다");
ok(/export const VAULT_APP_ID = "passwords";/.test(EN) && PKG.id === "passwords", "S7 스위치의 앱 id 가 패키지의 id 와 같다", PKG.id);

// ── 화면 ─────────────────────────────────────────────────────────────────
// W0 · W1 — 빌드 산출물의 실제 판정으로 잰다(앱 찾기 · 최근 · 고정 · 통합검색이 같은 appShownBy 를 쓴다 — agents-app.test A1).
let G = null, ST = null, gErr = "";
try { G = await import(pathToFileURL(join(root, "public/app/lib/app-gate.js")).href); ST = await import(pathToFileURL(join(root, "public/app/lib/state.js")).href); } catch (e) { gErr = String(e && e.message); }
ok(!!G && !!ST, "W0 판정 모듈이 빌드 산출물로 불린다", gErr);
const row = (APPS.match(/\{ key: 'passwords',[^\n]*\}/) || [""])[0];
const needs = (row.match(/needs: '([a-z_]+)'/) || [, undefined])[1];
ok(needs === "vault", "W1 앱 표의 암호 관리 줄이 스위치(vault)에 묶여 있다", row.slice(0, 160));
ok(/needs\?: 'agent_record' \| 'vault';/.test(APPS), "W1 앱 표의 스위치 이름 타입에 vault 가 있다");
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
const gatedBlk = (branch.match(/if \(featureOn\('vault'\)\) \{[\s\S]*?\n {6}\}/) || [""])[0];
const outside = branch.replace(gatedBlk, "");
ok(!!branch && /noteAppUse\('passwords'\)/.test(gatedBlk) && /ensureSingletonAppInstance\('passwords'/.test(gatedBlk) && !/noteAppUse\(/.test(outside) && !/ensureSingletonAppInstance/.test(outside),
  "W2 꺼진 채 주소로 들어오면 최근 기록에 적지 않고 앱 인스턴스도 만들지 않는다(라우터)", branch.slice(0, 160));

// W3
const render = (PW.match(/export async function renderPasswords[\s\S]*?\n\}/) || [""])[0];
const pwOff = render.indexOf("if (!featureOn('vault'))"), firstLoad = render.indexOf("vapi(");
const pwOffBlk = pwOff >= 0 && firstLoad > pwOff ? render.slice(pwOff, firstLoad) : "";
ok(pwOff > 0 && firstLoad > pwOff && /return;/.test(pwOffBlk) && /켜져 있지 않아요/.test(pwOffBlk) && !/api\(|vapi\(/.test(pwOffBlk), "W3 꺼진 채 들어오면 칸을 부르기 전에 «켜져 있지 않다» 를 보이고 끝낸다", [pwOff, firstLoad]);

// W4
ok(/if \(featureOn\('vault'\)\) kids\.push\([^\n]*\n\s*moreLink\('#\/passwords'/.test(ME) && (ME.match(/moreLink\('#\/passwords'/g) || []).length === 1, "W4 [나] 창의 사이트 로그인 줄은 켜졌을 때만 선다");

// W5
const AS = code(read("web/v2/vault-autosave.ts"));
const ctxFn = (code(read("web/v2/vault-context.ts")).match(/export function autosaveContext[\s\S]*?\n\}/) || [""])[0];
ok(/return vaultOn && member \? \{ on: true, member, ws \} : \{ on: false, member: '', ws: '' \};/.test(ctxFn), "W5 스위치가 꺼졌거나 누구인지 모르면 앱에 on:false", ctxFn.slice(0, 200));
ok(/autosaveContext\([^\n]*featureOn\('vault'\)/.test(AS), "W5 화면이 앱에 알리는 값은 스위치(vault)를 본다");
ok(/startVaultAutosave\(\);/.test(MAIN) && /hasBrowserSurface\(\)\) startVaultAutosave\(\)/.test(MAIN), "W5 웹 칸이 있는 앱 창에서만 시작한다");

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
