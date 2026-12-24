// 「에이전트」 설정의 «바깥 앱 계정»(#6818) — 셈과 글(apps/builtin/agent-record/ui/app-accounts-model.ts)을 값으로, 배선을 소스로 잰다. 서버는 src/capabilities/agent-accounts.pg-test.mjs.
//  실행: npm run build:web && node scripts/agents-app-accounts-ui.test.mjs
//  이게 틀리면: 책임자가 제 계정을 에이전트에게 넘기는 줄 모르고 허용하거나, 연결한 계정이 없는데 쓸 수 있다고 보인다. 또는 넣은 토큰이 책임자 본인의 자격으로 저장된다.
//
//  사양 엣지 표(행 = 단언 하나 이상)
//   F1 이름 — 로그인 앱 · 토큰 앱 · 표에 없는 앱(관리자가 등록한 서버 · 이름만 아는 토큰 · 아무 데도 없는 종류) · 같은 종류를 주소로 가른 것
//   S1 상태 — 에이전트의 계정(계정 이름 · 이름표 · 마지막으로 쓴 날이 있을 때와 없을 때) · 공용으로 읽기만 · 공용으로 다 됨 · 없음 · 제 계정이 있으면 공용은 말하지 않는다
//   O1 차례 — 쓰지 못하는 것, 읽기만 되는 것, 되는 것, 꺼 둔 앱 · 같으면 이름 차례
//   B1 누를 수 있는 것 — 로그인 앱 · 토큰 앱 × 제 계정이 있을 때와 없을 때 · 꺼 둔 앱
//   T1 로그인 전에 묻는 말 — 내 계정으로 허용하면 어떻게 되는지   T2 끊기 전에 묻는 말 — 끊은 뒤에 남는 것(없음 · 읽기만 · 다 됨) · 토큰이면 그쪽에서도 지우라고
//   K1 토큰 폼 — 저장과 확인을 에이전트의 주소로 보낸다 · 칸(scope_key)을 그대로 보내고 호스트를 묻지 않는다 · 내 자격의 폼은 그대로다
//   W  화면이 부르는 주소가 서버 정의에 같은 방법으로 있다 · 볼 수 있다고 확인된 뒤에만 보인다 · 로그인과 끊기는 묻는다 · 암호로 저장할 준비가 안 됐으면 단추가 잠긴다
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), ".."), read = (p) => readFileSync(join(root, p), "utf8"), code = (s) => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
let pass = 0, fail = 0;
const ok = (c, n, got) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL  ${n}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: 160 })})`}`); } }, eq = (got, want, n) => ok(isDeepStrictEqual(got, want), n, got);
const M = await loadAppModule("apps/builtin/agent-record/ui/app-accounts-model.ts", { "@lively/shell": "export * from './web/lib/ai-account-pane-view.ts';" });

const SVC = [{ key: "notion", label: "Notion", oauth: "notion" }, { key: "outlook", label: "Outlook", oauth: "microsoft" }, { key: "gitlab", label: "GitLab", oauth: "gitlab", token: "gitlab_pat" }, { key: "figma", label: "Figma", token: "figma_token" }];
const KINDS = [{ kind: "figma_token", label: "Figma 토큰" }, { kind: "prometheus_bearer", label: "Prometheus Bearer 토큰" }];
const app = (o = {}) => ({ server: null, kind: "figma_token", scope_key: "", tools: 3, writes: 0, shared: false, own: null, ...o }), own = (o = {}) => ({ account: null, label: null, at: "2026-12-20T00:00:00Z", last_used_at: null, ...o });
const face = (o) => { const f = M.appFace(app(o), SVC, KINDS); return [f.key, f.label]; };

eq([face({ server: "microsoft", kind: "microsoft_oauth" }), face({ server: "gitlab", kind: "gitlab_oauth" }), face({}), face({ kind: "gitlab_pat" })], [["outlook", "Outlook"], ["gitlab", "GitLab"], ["figma", "Figma"], ["gitlab", "GitLab"]], "F1 아는 앱은 사람이 아는 이름으로 — 로그인이든 토큰이든");
eq([face({ server: "wiki-server", kind: "mcp_oauth" }), face({ kind: "prometheus_bearer" }), face({ kind: "acme_token" })], [["wiki-server", "wiki-server"], ["prometheus_bearer", "Prometheus Bearer 토큰"], ["acme_token", "acme_token"]], "F1 표에 없는 앱도 숨기지 않는다 — 등록한 이름 그대로");
eq([face({ kind: "wiki_token", name: "사내 위키" }), face({ name: "figma-server" }), face({ kind: "prometheus_bearer", name: "metrics" })], [["사내 위키", "사내 위키"], ["figma", "Figma"], ["metrics", "Prometheus Bearer 토큰"]], "F1 열쇠로 붙는 외부 도구 서버는 자격의 종류 대신 등록한 이름으로 — 사람이 아는 이름이 있으면 그것이 먼저다");
eq([face({ kind: "gitlab_pat", scope_key: "git.example.com" }), face({ server: "wiki-server", kind: "mcp_oauth", scope_key: "wiki-server" })], [["gitlab", "GitLab · git.example.com"], ["wiki-server", "wiki-server"]], "F1 같은 종류를 주소로 가르면 주소도 적는다 · 이름과 같으면 두 번 적지 않는다");

eq([M.accountLine(app({ own: own({ account: "bot@example.invalid", label: "운영용", last_used_at: "2020-03-04T03:00:00Z" }) })), M.accountLine(app({ own: own() }))].map((x) => [x.tone, x.text.replace(/마지막으로 쓴 날 .+$/, "마지막으로 쓴 날 …")]), [["live", "에이전트의 계정으로 써요 · bot@example.invalid · 운영용 · 마지막으로 쓴 날 …"], ["live", "에이전트의 계정으로 써요"]], "S1 에이전트의 계정 — 아는 것만 덧붙인다");
eq([app({ shared: true, writes: 4 }), app({ shared: true }), app({ writes: 4 })].map((x) => { const l = M.accountLine(x); return [l.tone, l.text]; }), [["watch", "워크스페이스 공용 계정으로 읽어요. 바깥에 쓰는 도구 4개는 에이전트의 계정이 있어야 써요"], ["live", "워크스페이스 공용 계정으로 써요"], ["off", "연결한 계정이 없어 아직 쓰지 못해요"]], "★ S1 공용 계정으로는 쓰지 못하는 도구가 있다고, 계정이 없으면 쓰지 못한다고 말한다");
ok(!/공용/.test(M.accountLine(app({ shared: true, writes: 4, own: own() })).text), "S1 제 계정이 있으면 공용 계정은 말하지 않는다");
eq(M.accountRows([app({ server: "notion", kind: "notion_oauth", own: own() }), app({ kind: "gitlab_pat", shared: true, writes: 1 }), app({}), app({ kind: "acme_token" })], SVC, KINDS).map((r) => r.label), ["acme_token", "Figma", "GitLab", "Notion"], "O1 손볼 것이 앞에 선다 · 같으면 이름 차례");
eq(M.accountRows([], SVC, KINDS), [], "O1 켜 둔 앱이 없으면 빈 목록");
const both = [app({ server: "gitlab", kind: "gitlab_oauth" }), app({ kind: "gitlab_pat" })], hows = (xs) => M.accountRows(xs, SVC, KINDS).map((r) => [r.label, r.how]);
eq([hows([...both, app({})]), hows([both[1], app({})]), hows([both[0], app({ kind: "gitlab_pat", scope_key: "git.example.com" })])],
  [[["Figma", null], ["GitLab", "로그인"], ["GitLab", "토큰"]], [["Figma", null], ["GitLab", null]], [["GitLab", null], ["GitLab · git.example.com", null]]], "★ O2 한 앱이 로그인과 토큰 두 길로 붙어 있으면 어느 줄인지 적는다 · 한 줄뿐이거나 이름이 이미 다르면 적지 않는다");
const shut = app({ server: "notion", kind: "notion_oauth", off: true, tools: 0, own: own({ account: "bot@example.invalid" }) });
eq([M.accountLine(shut), M.accountRows([shut, app({ own: own() }), app({ kind: "acme_token" })], SVC, KINDS).map((r) => r.label)], [{ tone: "off", text: "꺼 둔 앱이라 지금은 쓰지 않아요. 앱을 다시 켜면 이 계정으로 써요 · bot@example.invalid" }, ["acme_token", "Figma", "Notion"]], "★ S1 · O1 계정을 넣어 둔 뒤에 꺼진 앱 — 지금은 쓰지 않는다고, 다시 켜면 쓴다고 말하고 맨 뒤에 선다");
eq([app({ server: "notion" }), app({ server: "notion", own: own() }), app({}), app({ own: own() }), shut, app({ own: own(), off: true })].map(M.accountButtons), [{ drop: false, add: "연결하기" }, { drop: true, add: null }, { drop: false, add: "토큰 넣기" }, { drop: true, add: "바꾸기" }, { drop: true, add: null }, { drop: true, add: null }],
  "★ B1 로그인한 앱은 끊고 다시 연결한다 — 저장된 로그인이 살아 있으면 «바꾸기» 를 눌러도 창이 열리지 않는다 · 꺼 둔 앱은 끊기만 된다");

const ask = M.loginAsk("Notion", "스크럼 마스터");
ok(/에이전트용 계정으로 바꾼 뒤에 허용/.test(ask.message) && /내 계정으로 허용하면 스크럼 마스터에게 일을 맡길 수 있는 사람이 모두 내 계정으로 읽고 쓸 수 있어요/.test(ask.message) && /내 계정 말고/.test(M.ACCOUNTS_ABOUT), "★ T1 내 계정으로 허용하면 어떻게 되는지 로그인 창을 열기 전에 말한다", ask);
eq([app({ own: own() }), app({ own: own(), shared: true, writes: 2 }), app({ own: own(), shared: true }), app({ server: "notion", own: own() })].map((x) => M.dropAsk(x, x.server ? "Notion" : "Figma", "리브").message),
  ["다음 도구 호출부터 이 계정을 쓰지 않아요. 리브는 Figma을(를) 쓰지 못해요. 발급한 토큰은 Figma에서도 지워 주세요.", "다음 도구 호출부터 이 계정을 쓰지 않아요. 워크스페이스 공용 계정으로 읽기만 해요. 발급한 토큰은 Figma에서도 지워 주세요.", "다음 도구 호출부터 이 계정을 쓰지 않아요. 워크스페이스 공용 계정으로 써요. 발급한 토큰은 Figma에서도 지워 주세요.", "다음 도구 호출부터 이 계정을 쓰지 않아요. 리브는 Notion을(를) 쓰지 못해요."], "T2 끊은 뒤에 무엇이 남는지 말한다");
eq(M.dropAsk(shut, "Notion", "리브").message, "저장해 둔 계정을 지워요. 앱을 다시 켜도 이 계정으로 쓰지 않아요.", "T2 꺼 둔 앱은 다시 켰을 때를 말한다");

const FORM = code(read("web/admin-credentials.ts")), form = FORM.slice(FORM.indexOf("function svcTokenForm("), FORM.indexOf("function credVaultCard("));
ok(/api\(to\?\.path \?\? '\/api\/ui\/me\/credential', \{ method: 'POST'/.test(form) && /api\(to \? `\$\{to\.path\}\/verify` : '\/api\/ui\/me\/credential\/verify'/.test(form), "★ K1 저장과 확인이 함께 그 에이전트의 주소로 간다 — 한쪽만 바뀌면 책임자의 자격을 건드린다");
ok(/if \(to\) payload\.scope_key = to\.scope_key;\s+else if \(spec\.scope/.test(form) && /spec\.scope && !to \? field\(/.test(form) && (form.match(/\/api\/ui\/me\/credential/g) ?? []).length === 2, "K1 어느 칸인지 그대로 보내고 호스트를 묻지 않는다 · 내 자격의 폼은 그대로다");

const V = code(read("apps/builtin/agent-record/ui/app-accounts.ts")), S = code(read("apps/builtin/agent-record/ui/app.ts")), SRV = read("src/capabilities/agent-accounts.ts");
const served = new Set([...SRV.matchAll(/method: "(GET|POST)", paths: \[at\("([^"]*)"\)\]/g)].map((m) => `${m[1]} ${m[2]}`));
const called = new Set([...[...V.matchAll(/api\(base\)/g)].map(() => "GET "), ...[...V.matchAll(/(?:api|send)\((?:b, )?`\$\{base\}(\/[a-z/]+)`/g)].map((m) => `POST ${m[1]}`), ...[...V.matchAll(/path: `\$\{base\}(\/[a-z/]+)`/g)].flatMap((m) => [`POST ${m[1]}`, `POST ${m[1]}/verify`])]);
eq([[...served].sort(), [...called].sort()], [["GET ", "POST /connect", "POST /disconnect", "POST /key", "POST /key/verify"], ["GET ", "POST /connect", "POST /disconnect", "POST /key", "POST /key/verify"]], "W 화면이 부르는 주소가 서버 정의에 같은 방법으로 있다");
ok(/const at = \(rest: string\): string => `\/api\/ui\/record\/agents\/:agent\/accounts\$\{rest\}`/.test(SRV) && /base = `\/api\/ui\/record\/agents\/\$\{encodeURIComponent\(key\)\}\/accounts`/.test(V) && /appAccountsTile\(String\(a\.key\), String\(a\.name\)\)/.test(S), "W 같은 자리를 부르고 설정에 칸이 서 있다");
ok(/box\.hidden = true;\s+void draw\(\);/.test(V.replace(/\/\/[^\n]*/g, "")) && /\[403, 404\]\.includes\(Number\([^\n]*\)\) box\.hidden = true/.test(V), "★ W 볼 수 있는 사람인지 알기 전에는 칸이 없고, 볼 수 없으면 그대로 숨는다");
ok([V, code(read("apps/builtin/agent-record/ui/git.ts"))].every((s) => /box\.hidden = true; else \{ box\.hidden = false; replaceKids\(slot, el\('p', \{ class: 'ag-mute' \}, errText\(e\)\)\); \} return;/.test(s)), "★ W 읽지 못했으면(403 · 404 가 아닌 오류) 숨은 채로 두지 않고 까닭을 보인다 — 코드 저장소 계정도 같다");
ok(/'aria-label': `\$\{app\} \$\{how \? `\$\{how\} ` : ''\}계정 끊기`/.test(V) && /'aria-label': `\$\{label\} \$\{can\.add === '바꾸기' \? '토큰 바꾸기' : can\.add\}`/.test(V) && /can\.drop \? drop\(x, label, how\) : null, add\)/.test(V) && /el\('strong', \{\}, how \? `\$\{label\} · \$\{how\}` : label\)/.test(V), "W 단추를 소리로 들어도 어느 앱의 것인지 안다 · 누를 수 있는 것만 보인다");
ok((V.match(/await confirmDialog\(/g) ?? []).length === 2 && V.indexOf("await confirmDialog({ ...ask, confirmText: '로그인 창 열기'") > 0 && V.indexOf("await confirmDialog({ ...ask, confirmText: '로그인 창 열기'") < V.indexOf("`${base}/connect`"), "★ W 로그인 창을 열기 전에, 끊기 전에 묻는다");
ok(/\^https\?:/.test(V) && V.indexOf("^https?:") < V.indexOf("window.open(url, '_blank', 'noopener')") && /disabled: 'true'/.test(V), "W 웹 주소만 연다 · 암호로 저장할 준비가 안 됐으면 단추가 잠긴다");
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
