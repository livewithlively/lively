// [전체 설정]의 정보구조와 옛 주소 풀이(web/lib/settings-map.ts, #6702 원준 2026-12-23).
//  이게 틀리면: 옛 북마크 · 문서 · 화면 안 링크(#/system/<키>)가 엉뚱한 화면을 열거나, 관리 화면에 있던 설정이 아무 데서도 안 열린다.
//  컴파일된 모듈(public/app/lib/settings-map.js)을 돌린다 — 빌드가 없으면 건너뛴다(CI 의 run-tests --build 가 돈다).
//  이관 표(SECTION_EXIT · V2_MOVED · SECTION_REMAP)와 패널 등록은 admin-shell 이 주인이라 소스에서 읽어 넣는다(사본을 두지 않는다).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
//  SETTINGS_MAP_JS — 다른 빌드(뮤테이션 · fail-first)를 물릴 때.
const mod = process.env.SETTINGS_MAP_JS || join(root, "public/app/lib/settings-map.js");
if (!existsSync(mod)) { console.log("settings-map: 빌드 없음(public/app/lib/settings-map.js) — 건너뜀"); process.exit(0); }
const S = await import(pathToFileURL(mod).href);

let pass = 0, fail = 0;
const check = (ok, name, got) => { if (ok) { pass++; console.log("ok  " + name); } else { fail++; console.error("FAIL  " + name + (got === undefined ? "" : " — " + JSON.stringify(got))); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const read = (p) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const code = read("web/admin-shell.ts").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
/** 소스의 `const NAME… = { '키': '값', … };` 를 읽는다. */
const table = (name) => {
  const body = (code.match(new RegExp("const " + name + "\\b[^=]*= \\{([\\s\\S]*?)\\};")) || [])[1] || "";
  return Object.fromEntries([...body.matchAll(/'([\w-]+)':\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));
};
const EXIT = table("SECTION_EXIT"), MOVED = table("V2_MOVED"), REMAP = table("SECTION_REMAP");
const sizes = [EXIT, MOVED, REMAP].map((t) => Object.keys(t).length);
check(sizes.every((n) => n > 0) && REMAP["mcp"] === "tools", "0 이관 표 셋을 소스에서 읽었다(못 읽으면 아래가 공허하게 통과한다)", sizes);
const at = (k) => S.resolveSettings(k, { ...MOVED, ...EXIT }, REMAP);
const nowhere = (k) => { const t = at(k); return t.kind === "menu" && t.menu === null; };

// ── A. 목록 ──
const keys = S.SETTINGS_MENUS.map((m) => m.key);
check(keys.length === 13 && new Set(keys).size === 13, "A1 메뉴는 열셋, 겹치는 키 없음", keys);
check(same(S.SETTINGS_GROUPS.map((g) => S.SETTINGS_MENUS.filter((m) => m.group === g.key).length), [2, 6, 5]), "A2 개인 2 · 워크스페이스 6 · 관리 5");
check(same(S.SETTINGS_MENUS.filter((m) => m.group === "me").map((m) => m.label), ["내 스킬", "내 컴퓨터"]), "A3 ★ 개인에는 [나] 창과 겹치는 것을 두지 않는다(원준 2026-12-23)");
const parts = S.SETTINGS_MENUS.flatMap((m) => m.parts.map((p) => p.key));
check(new Set(parts).size === parts.length, "A4 한 패널은 한 자리에만 선다", parts.filter((k, i) => parts.indexOf(k) !== i));

// ── B. 패널 — 적어 둔 키가 실제로 등록돼 있다 ──
const reg = new Set(readdirSync(join(root, "web")).filter((f) => /^admin-.*\.ts$/.test(f)).flatMap((f) => [...read("web/" + f).matchAll(/registerPanel\(\s*'([\w-]+)'/g)].map((m) => m[1])));
check(reg.size > 20, "B0 등록된 패널을 소스에서 읽었다", reg.size);
const ghost = parts.filter((k) => !k.startsWith("@") && !reg.has(k));
check(ghost.length === 0, "B1 ★ 메뉴가 부르는 패널은 전부 등록돼 있다(아니면 빈 화면)", ghost);
const own = [...read("web/v2/settings.ts").matchAll(/'(@[\w-]+)':/g)].map((m) => m[1]).sort();
check(same(parts.filter((k) => k.startsWith("@")).sort(), own), "B2 직접 그리는 칸(@)은 v2/settings.ts 와 짝이 맞는다", own);

// ── C. 옛 주소 ──
const lost = [...reg].filter(nowhere);
check(lost.length === 0, "C1 ★ 등록된 패널의 키로 들어오면 전부 제 자리로 간다(첫 메뉴로 떨어지지 않는다)", lost);
const old = [...new Set([EXIT, MOVED, REMAP].flatMap(Object.keys))].filter(nowhere);
check(old.length === 0, "C2 ★ 이관 표에 있는 옛 키도 전부 제 자리로 간다", old);
const strayed = Object.entries(EXIT).filter(([k, h]) => { const t = at(k); return t.kind !== "route" || t.href !== h; }).map(([k]) => [k, at(k)]);
check(strayed.length === 0, "C3 관리 화면을 떠난 섹션은 admin-shell 이 적은 새 주소로 간다", strayed);
const CASES = [
  ["", { kind: "menu", menu: null }], ["없는-키", { kind: "menu", menu: null }],
  ["me-assets", { kind: "menu", menu: "skill", part: "me-assets" }], ["me-nodes", { kind: "menu", menu: "pc", part: "me-nodes" }],
  ["me-profile", { kind: "me", tab: "profile" }], ["me-ai", { kind: "me", tab: "aiacct" }],
  ["members", { kind: "menu", menu: "members" }], ["member-add", { kind: "menu", menu: "members", add: true }],
  ["member-access", { kind: "menu", menu: "login", part: "tokens" }], ["agent-assets", { kind: "menu", menu: "assets" }],
  ["custom-hooks", { kind: "menu", menu: "assets", part: "custom-hooks" }], ["record-scope", { kind: "menu", menu: "record", part: "record-scope" }],
  ["mcp", { kind: "menu", menu: "tools", part: "mcp" }], ["tools-proxy", { kind: "menu", menu: "tools", part: "tools-proxy" }],
  ["automation", { kind: "route", href: "#/automation" }], ["managed-sessions", { kind: "route", href: "#/automation/sessions" }], ["preview-envs", { kind: "route", href: "#/previews" }],
];
const badC = CASES.filter(([k, w]) => !same(at(k), w)).map(([k]) => [k, at(k)]);
check(badC.length === 0, "C4 자주 쓰는 옛 주소 " + CASES.length + "가지가 표와 같다", badC);
check(same(["#/system", "#/system/", "#/system/teams", "#/system?x=1", "#/systems", "#/p/1", ""].map((h) => S.SETTINGS_ROUTE.test(h)), [true, true, true, true, false, false, false]), "C5 설정 주소 판정(비슷한 이름은 아니다)");
const read6 = ["#/system", "#/system/teams", "#/system/teams?a=1", "#/system/teams/x", "#/system/%", ""].map(S.settingsKeyOf);
check(same(read6, ["", "teams", "teams", "teams", "%", ""]), "C6 주소에서 키 읽기(깨진 글자도 던지지 않는다)", read6);
//  #6933 — 수집 · 증류의 AI 주입기 설정에 있던 키트 자동 업데이트는 전체 설정의 [일반]에서만 고친다. 옛 주소도 그 칸을 연다.
const KIT = ["#/context/deliver/kit", "#/context/deliver/kit?from=settings"];
check(KIT.every((h) => S.SETTINGS_ROUTE.test(h) && same(at(S.settingsKeyOf(h)), { kind: "menu", menu: "general", part: "@update" })), "C7 ★ 키트 자동 업데이트의 옛 주소는 일반의 자동 업데이트를 연다", KIT.map((h) => at(S.settingsKeyOf(h))));
check(!["#/context/deliver", "#/context/deliver/work", "#/context/deliver/kitten", "#/context/recall"].some((h) => S.SETTINGS_ROUTE.test(h)), "C8 수집 · 증류의 다른 화면은 그대로 제 화면이다");
//  담당 앱으로 옮긴 설정은 전체 설정에서 왔다는 표시(?from=settings)를 붙여 열고, 그 화면에서 전체 설정으로 돌아온다.
const BACK = "#/system/inject";
check(same(at(S.settingsKeyOf(BACK)), { kind: "menu", menu: "inject" }), "C9 돌아오는 주소는 AI 주입 문구 메뉴다", at(S.settingsKeyOf(BACK)));
const went = [...read("web/v2/me-auto.ts").matchAll(/'(#\/[^']*from=settings)'|'(\?from=settings)'/g)].length;
const back = [["web/context-deliver.ts", 1], ["web/context-history.ts", 1], ["apps/builtin/agent-record/ui/app.ts", 1]].filter(([f, n]) => (read(f).match(/#\/system\/inject/g) || []).length !== n);
check(went === 3 && back.length === 0 && /전체 설정으로 돌아가기/.test(read("apps/builtin/agent-record/ui/app.ts")), "C10 ★ 전체 설정에서 여는 담당 화면 셋(AI 주입기 설정 · 지식 소환 · 공통 설정)은 저마다 전체 설정으로 돌아온다", { went, back });

// ── D. 권한 — 판정은 admin-shell 의 것을 부르고, 여기서는 안 보이는 칸을 뺀다 ──
const vis = (f) => S.visibleSettings(f).map((m) => m.key);
check(same(vis(() => true), keys), "D1 다 보이면 열셋");
check(same(vis(() => false), []), "D2 다 안 보이면 빈 목록(빈 메뉴가 서지 않는다)");
check(same(S.visibleSettings((p) => p.key !== "login-idp").find((m) => m.key === "login").parts.map((p) => p.key), ["tokens", "profiles"]), "D3 한 칸만 안 보이면 그 칸만 빠진다");
check(S.SETTINGS_MENUS.find((m) => m.key === "login").parts.length === 3, "D4 거르는 일이 원본 표를 고치지 않는다");
const ungated = S.SETTINGS_MENUS.flatMap((m) => m.parts).filter((p) => p.gate === null).map((p) => p.key).sort();
check(same(ungated, ["@inject", "@links", "@name", "@transfer", "@update"]), "D5 ★ 권한 규칙이 비어 있는 칸은 이 다섯뿐이다(새 칸은 규칙을 적는다)", ungated);

// ── E. 찾기 ──
const all = S.visibleSettings(() => true);
const hit = (q, o) => S.searchSettings(q, all, o).map((h) => h.label);
check(hit("팀")[0] === "팀", "E1 이름이 같은 것이 맨 앞", hit("팀").slice(0, 3));
check(hit("감사 로그").includes("AI 도구 호출") && hit("sso").includes("회사 로그인") && hit("세션 공유").includes("대화 모으기"), "E2 옛 이름으로도 찾는다(대소문자를 보지 않는다)");
check(same([hit(""), hit("   "), hit("없는설정이름")], [[], [], []]), "E3 빈 말 · 없는 말은 0개");
check(hit("프로필").includes("프로필") && !hit("사용량").includes("사용량") && hit("사용량", { managed: true }).includes("사용량"), "E4 [나] 창의 것도 찾고, 사용량은 매니지드에서만");
check(hit("키트 자동 업데이트").includes("자동 업데이트") && hit("소환 설정").includes("지식 소환"), "E6 자리를 옮긴 설정은 옛 이름으로도 찾는다", [hit("키트 자동 업데이트"), hit("소환 설정")]);
check(hit("자동화").includes("자동화") && !hit("미리보기", { can: (g) => g !== "preview-envs" }).includes("미리보기"), "E5 앱으로 옮긴 것도 찾고, 권한이 없으면 안 나온다");

console.log(`settings-map: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
