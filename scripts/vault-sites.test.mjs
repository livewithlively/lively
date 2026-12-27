// 암호 관리(#6567) — 같은 사이트의 여러 계정을 묶는 규칙(ui/sites.ts) · 계정에 붙인 사람(ui/people.ts) · 로고 표(ui/site-names.ts).
//  원준 2026-12-28 «여러 계정이면 묶어서 그 안에 세부로 여러 계정 · 사람들 이름 · 아바타» · «유명한 사이트는 로고, 아니면 파비콘».
//
//  사양 엣지 표 — 행마다 시험이 있다
//   K1 accounts.google.com · .google.com · www.google.com          → 한 사이트(google.com)
//   K2 두 칸 국가 도메인 www.hometax.go.kr · hometax.go.kr           → hometax.go.kr(go.kr 로 뭉치지 않는다)
//   K3 공용 접미사 a.github.io · b.github.io                        → 서로 다른 사이트 · 이름은 주소 그대로
//   K4 비었거나 이상한 주소(빈 글자 · undefined · 한 칸)               → 던지지 않는다
//   K5 표에 더 깊은 주소로 적힌 곳(console.aws.amazon.com)             → aws.amazon.com(아마존 쇼핑과 다른 사이트)
//   K6 객체의 기본 이름과 같은 도메인(constructor · __proto__)          → 표에 없는 사이트로 읽는다
//   K7 www. 만 앞에 붙은 곳(www.gov.kr · www.wordpress.com)           → 뗀 주소와 같은 사이트
//   K8 한 서비스의 여러 도메인(notion.so · notion.com, x.com · twitter.com)  → 한 사이트다(같은 이름이 두 줄로 서지 않는다)
//   G1 구글 5 · 네이버 2 · 깃허브 1                                   → 묶음 3 · 하나도 잃지 않는다
//   G2 주소가 없는 옛 로그인 둘                                        → 뭉치지 않고 따로
//   T1 저절로 채워진 이름(주소 · 사이트 이름)                            → 지은 이름이 아니다(null) · T2 사람이 지은 이름은 그대로
//   N1 구성원 이름과 같으면 구성원 · N2 없는 이름은 글자 · N3 같은 이름 둘은 고르게 · N4 빈 글자 · N5 40자 경계
//   N6 켜고 끄기 · N7 8명에서 더 붙지 않는다(경계 8) · N8 화면의 꼴 · 한도를 서버(plan.ts normalizePeople)가 그대로 받는다
//   L1 표가 가리키는 로고 파일이 모두 있고 남는 파일이 없다 · L2 로고 200개 이상 · L3 로고에 스크립트 · 바깥 주소가 없다
//   P1 공용 접미사 · 국가 도메인 표가 서버(src/apps/app-credential/plan.ts)와 같다
//   D1 앱의 저장 창(desktop/main/vault-site.mjs)이 표의 모든 도메인과 표에 없는 주소를 웹과 같은 이름 · 로고 · 열쇠로 읽는다
//   D2 이름을 비우고 저장하면 붙는 이름은 화면이 «저절로 채운 이름» 으로 읽는다 · D3 앱이 로고를 모두 그림으로 싣고, 폴더를 벗어나지 않는다
//   D4 창에 넣는 그림은 그림 종류 · 크기만(경계 200,000바이트) · D5 탭의 아이콘은 https 만, 쿠키 없이, 앞의 것이 안 되면 다음 것 · D6 사이트마다 마지막 것 · 40곳까지
//   D7 설치본에 로고와 이름표가 담긴다 · D8 AI 사용 권한의 이름이 웹 · 서버 · 앱 · 저장 창에서 같고, 글이 가리키는 단추가 실제 단추다
//   D9 저장 · 승인 창과 저장한 뒤의 문장에 문구 규칙(#6915)이 막은 기호 · 「넣다」 가 없다 · D10 화면이 낮아도 [저장]이 보인다(버튼 줄이 아래에 붙는다)
//   W1 AI 도구 vault_list 는 붙인 사람을 내놓지 않는다
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: Infinity })})`}`); } };
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);

const S = await loadAppModule("apps/builtin/passwords/ui/sites.ts");
const P = await loadAppModule("apps/builtin/passwords/ui/people.ts");
const { SITE_NAMES } = await loadAppModule("apps/builtin/passwords/ui/site-names.ts");

// ── 사이트 열쇠 ──
eq(["accounts.google.com", ".google.com", "www.google.com", "google.com"].map((h) => S.siteOf(h).key), Array(4).fill("google.com"), "K1 하위 주소 · 앞 점 · www 는 한 사이트다");
eq([S.siteKey("www.hometax.go.kr"), S.siteKey("hometax.go.kr"), S.siteKey("a.b.co.jp")], ["hometax.go.kr", "hometax.go.kr", "b.co.jp"], "K2 두 칸 국가 도메인은 회사 이름까지");
{
  const [a, b] = ["a.github.io", "b.github.io"].map(S.siteOf);
  ok(a.key !== b.key && a.name === "a.github.io" && a.logo === null, "K3 공용 접미사 아래는 서로 다른 사이트 · 주소 그대로", [a, b]);
}
eq(["", undefined, "localhost"].map((h) => S.siteOf(h).logo), [null, null, null], "K4 비었거나 이상한 주소에도 던지지 않는다");
eq([S.siteOf("console.aws.amazon.com").key, S.siteOf("www.amazon.com").key], ["aws.amazon.com", "amazon.com"], "K5 아마존 웹 서비스와 아마존은 다른 사이트다");
eq(["constructor", "x.constructor"].map((h) => { const s = S.siteOf(h); return [s.name, s.logo]; }), [["Constructor", null], ["X", null]], "K6 객체의 기본 이름과 같은 도메인을 표에 있는 것으로 읽지 않는다");
eq([S.siteOf("www.gov.kr").name, S.siteOf("www.wordpress.com").name], ["정부24", "워드프레스"], "K7 www. 만 붙은 곳은 뗀 주소와 같다");

eq([["www.notion.so", "notion.com"], ["x.com", "twitter.com"], ["login.live.com", "login.microsoftonline.com"], ["claude.ai", "claude.com"]].map(([a, b]) => S.siteOf(a).key === S.siteOf(b).key), [true, true, true, true], "K8 한 서비스의 여러 도메인은 한 사이트다");
{
  const by = new Map();
  for (const d of Object.keys(SITE_NAMES)) { const s = S.siteOf(d); by.set(s.name, (by.get(s.name) || new Set()).add(s.key)); }
  eq([...by].filter(([, k]) => k.size > 1).map(([n]) => n), [], "K8 표 전체에서 같은 이름이 두 사이트로 나뉘지 않는다");
}

// ── 묶기 ──
{
  const it = (id, host, title = host) => ({ id, title, hosts: host ? [host] : [] });
  const items = [...[1, 2, 3, 4, 5].map((n) => it(`g${n}`, "accounts.google.com")), it("n1", "nid.naver.com"), it("n2", ".naver.com"), it("h", "github.com")];
  const g = S.groupBySite(items);
  eq(g.map((x) => [x.site.name, x.items.length]).sort(), [["구글", 5], ["깃허브", 1], ["네이버", 2]], "G1 사이트별로 묶이고 하나도 잃지 않는다");
  eq(S.groupBySite([it("a", "", "옛 것"), it("b", "", "옛 것")]).length, 2, "G2 주소가 없는 로그인은 따로 선다");
}
eq([["accounts.google.com", "accounts.google.com"], ["google.com", "accounts.google.com"], ["구글", "accounts.google.com"], ["https://github.com/login", "github.com"], ["  ", "github.com"]]
  .map(([title, h]) => S.ownTitle({ title, hosts: [h] })), Array(5).fill(null), "T1 저절로 채워진 이름은 지은 이름이 아니다");
eq(S.ownTitle({ title: "인스타그램 채용", hosts: ["www.instagram.com"] }), "인스타그램 채용", "T2 사람이 지은 이름은 그대로");

// ── 사람 ──
const M = [{ id: "kim", name: "김도윤" }, { id: "lee1", name: "이서아" }, { id: "lee2", name: "이서아" }];
eq(P.personFromText("  김도윤 ", M), { value: "member:kim" }, "N1 구성원 이름을 그대로 적으면 그 구성원이다(얼굴이 나온다)");
eq(P.personFromText("회사  공용", M), { value: "name:회사 공용" }, "N2 구성원이 아닌 이름은 글자로 붙는다");
eq(P.personFromText("이서아", M), { value: null, why: "twins" }, "N3 같은 이름이 둘이면 멋대로 고르지 않는다");
eq(P.personFromText("   ", M).value, null, "N4 빈 글자는 붙이지 않는다");
eq([P.personFromText("가".repeat(40), M).value.length, P.personFromText("가".repeat(41), M).value.length], [45, 45], "N5 이름은 40자까지");
eq([P.togglePerson(["name:a"], "name:b"), P.togglePerson(["name:a", "name:b"], "name:a")], [["name:a", "name:b"], ["name:b"]], "N6 누르면 붙고 다시 누르면 떨어진다");
{
  const seven = Array.from({ length: 7 }, (_, i) => `name:${i}`), eight = P.togglePerson(seven, "name:7");
  eq([eight.length, P.togglePerson(eight, "name:8").length, P.togglePerson(eight, "name:0").length], [8, 8, 7], "N7 8명까지 붙고, 가득 차도 떼는 것은 된다");
}
{
  const plan = read("apps/builtin/passwords/server/plan.ts");
  const num = (n) => Number(new RegExp(`export const ${n} = (\\d+)`).exec(plan)?.[1]);
  eq([num("MAX_PEOPLE"), num("MAX_PERSON_NAME")], [P.MAX_PEOPLE, P.MAX_NAME], "N8 화면과 서버의 한도가 같다");
}

// ── 로고 ──
{
  const files = new Set(readdirSync(join(root, "public/site-logos")).filter((f) => f.endsWith(".svg")).map((f) => f.slice(0, -4)));
  const used = new Set(Object.values(SITE_NAMES).map((x) => x[1]).filter(Boolean));
  eq([[...used].filter((x) => !files.has(x)), [...files].filter((x) => !used.has(x))], [[], []], "L1 표와 로고 파일이 서로 빠짐없이 맞는다");
  ok(files.size >= 200, "L2 로고가 200개 이상이다", files.size);
  const risky = [...files].filter((f) => /<script|\son\w+=|(href|src)="(?!#)|url\((?!#)/i.test(read(`public/site-logos/${f}.svg`)));
  eq(risky, [], "L3 로고 그림에 스크립트나 바깥 주소가 없다");
}

// ── 다른 곳과의 약속 ──
{
  const cred = read("src/apps/app-credential/plan.ts");
  const list = [...(/SHARED_SUFFIXES[^[]*\[([^\]]*)\]/.exec(cred)?.[1] || "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  ok(list.length > 10 && isDeepStrictEqual([...list].sort(), [...S.SHARED_SUFFIXES].sort()), "P1 공용 접미사 표가 서버와 같다", list);
  const re = (src) => /SECOND_LEVEL = (\/.*\/);/.exec(src)?.[1];
  ok(!!re(cred) && re(cred) === re(read("apps/builtin/passwords/ui/sites.ts")), "P1 두 칸 국가 도메인 규칙이 서버와 같다");
  const tools = read("apps/builtin/passwords/server/tools.ts");
  const out = tools.slice(tools.indexOf("items: items.map((i) => ({"), tools.indexOf("devices,", tools.indexOf("items: items.map((i) => ({")));
  ok(out.includes("i.title") && !/people|\.\.\.i\b/.test(out), "W1 vault_list 는 붙인 사람을 AI 에게 내놓지 않는다", out);
}

// ── 데스크톱 앱의 저장 창 — 웹과 같은 사이트로 보이나 ──
{
  const D = await import("../desktop/main/vault-site.mjs");
  const hosts = [...Object.keys(SITE_NAMES).flatMap((d) => [d, `.${d}`, `www.${d}`, `login.${d}`]), "a.github.io", "x.b.co.jp", "haru.com", "constructor", "", "localhost", "WWW.Naver.com", "naver.com."];
  const pickOf = ({ key, name, logo }) => ({ key, name, logo });
  eq(hosts.filter((h) => !isDeepStrictEqual(pickOf(D.siteOf(h)), pickOf(S.siteOf(h)))), [], `D1 앱과 웹이 주소 ${hosts.length}개를 같은 사이트로 읽는다`);
  const plain = ["accounts.google.com", "www.notion.so", "login.haru.com", "a.github.io", ...Object.keys(SITE_NAMES)];
  eq(plain.filter((h) => S.ownTitle({ title: D.defaultTitle(h), hosts: [h] }) !== null), [], "D2 비워 두고 저장한 이름은 화면이 사람이 지은 이름으로 읽지 않는다");
  eq([D.defaultTitle("accounts.google.com"), D.defaultTitle(".login.haru.com")], ["구글", "login.haru.com"], "D2 아는 사이트는 이름, 모르는 사이트는 주소");
  const bad = Object.keys(SITE_NAMES).filter((d) => { const v = D.siteView(d); return SITE_NAMES[d][1] ? !/^data:image\/svg\+xml;base64,[\w+/=]{40,}$/.test(v.logo || "") : v.logo !== null; });
  eq(bad, [], "D3 로고가 있는 사이트는 모두 그림이 실린다");
  eq([D.siteView(""), D.siteView("../../secret")?.logo ?? null], [null, null], "D3 빈 주소 · 이상한 주소는 그림이 없다");

  const png = (n) => `data:image/png;base64,${"A".repeat(n)}`;
  eq([png(10), "data:image/svg+xml;charset=utf-8,%3Csvg/%3E", "data:text/html,<b>", "https://x.com/i.png", "data:image/png", null, png(280_001)].map((v) => !!D.safeIcon(v)), [true, true, false, false, false, false, false], "D4 그림 종류의 data 주소만, 너무 크면 버린다");

  const calls = [];
  const res = (type, size, status = 200) => ({ ok: status === 200, headers: new Headers({ "content-type": type }), arrayBuffer: async () => new ArrayBuffer(size) });
  const table = { "https://a.com/404.png": () => res("image/png", 5, 404), "https://a.com/page": () => res("text/html", 5), "https://a.com/big.png": () => res("image/png", D.ICON_MAX_BYTES + 1), "https://a.com/max.png": () => res("image/png; charset=binary", D.ICON_MAX_BYTES), "https://a.com/err.png": () => { throw new Error("끊김"); } };
  const fetchFn = async (url, init) => { calls.push([url, init.credentials]); return table[url](); };
  const got = async (...urls) => { const v = await D.loadIcon(urls, fetchFn); return v && v.slice(0, 22); };
  eq([await got("http://a.com/max.png"), await got("https://a.com/404.png"), await got("https://a.com/page"), await got("https://a.com/big.png"), await got("https://a.com/err.png", "https://a.com/max.png"), await got()], [null, null, null, null, "data:image/png;base64,", null], "D5 https · 그림 · 200,000바이트까지만 받고, 안 되면 다음 것을 본다");
  ok(calls.length === 5 && calls.every(([u, c]) => u.startsWith("https://") && c === "omit"), "D5 http 는 부르지 않고 쿠키를 싣지 않는다", calls);
  const alive = setTimeout(() => {}, 2000);   // AbortSignal.timeout 은 시험 프로세스를 붙들지 않는다
  eq(await D.loadIcon(["https://a.com/slow"], (_u, o) => new Promise((_r, no) => o.signal.addEventListener("abort", () => no(o.signal.reason))), 30), null, "D5 오래 걸리면 그만둔다(창은 첫 글자로 남는다)");
  clearTimeout(alive);

  const book = D.createIconBook(2);
  book.note("https://accounts.google.com/x", ["https://g/1"]); book.note("https://myaccount.google.com/", ["https://g/2"]);
  book.note("http://plain.com/", ["https://p/1"]); book.note("about:blank", ["https://p/1"]); book.note("https://b.com/", []);
  eq([book.of("accounts.google.com"), book.of("plain.com"), book.of("b.com")], [["https://g/2"], [], []], "D6 같은 사이트의 마지막 그림 · https 페이지만");
  book.note("https://b.com/", ["https://b/1"]); book.note("https://c.com/", ["https://c/1"]);
  eq([book.of("google.com"), book.of("c.com")], [[], ["https://c/1"]], "D6 넘치면 오래된 것부터 잊는다");

  const packed = JSON.parse(read("desktop/package.json")).build.files.find((f) => f && f.from === "../public/site-logos");
  const files = readdirSync(join(root, "public/site-logos"));
  ok(packed?.to === "site-logos" && packed.filter.includes("*.svg") && packed.filter.includes("names.json") && files.includes("names.json"), "D7 설치본에 로고와 이름표가 담긴다", packed);

  const L = await import("../desktop/main/vault-local.mjs"), V = await import("../desktop/main/vault-device.mjs");
  const app = read("apps/builtin/passwords/ui/app.ts"), html = read("desktop/renderer/vault-save.html"), saveJs = read("desktop/renderer/vault-save.js");
  const labelsIn = (src) => Object.fromEntries([...(/(?:POLICY_LABEL|AI_POLICY_LABEL)[^=]*= \{([^}]*)\}/.exec(src)?.[1] || "").matchAll(/(always|ask|never): ['"]([^'"]+)['"]/g)].map((m) => [m[1], m[2]]));
  const inHtml = Object.fromEntries([...html.matchAll(/value="(always|ask|never)" \/><span><i class="vs-dot"><\/i>([^<]+)</g)].map((m) => [m[1], m[2]]));
  eq([labelsIn(app), labelsIn(read("apps/builtin/passwords/server/plan.ts")), inHtml], Array(3).fill({ ...L.POLICY_LABEL }), "D8 권한 이름이 웹 · 서버 · 앱 · 저장 창에서 같다");
  const yes = V.askDialogSpec({ item: "깃허브", field: "password" }, "github.com").buttons[0];
  ok([app, saveJs, read("apps/builtin/passwords/server/tools.ts")].every((s) => s.includes(`[${yes}]`) && !s.includes("[넣기]")), "D8 글이 가리키는 단추 이름이 앱의 실제 단추와 같다", yes);

  const noComment = (s) => s.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");
  const said = (f) => { const s = noComment(read(f)); return f.endsWith(".html") ? [...s.matchAll(/>([^<]+)<|(?:placeholder|aria-label|title)="([^"]*)"/g)].map((m) => m[1] || m[2] || "") : [...s.matchAll(/"([^"\n]*)"|`([^`]*)`/g)].map((m) => m[1] || m[2] || ""); };
  const words = ["desktop/renderer/vault-save.html", "desktop/renderer/vault-save.js", "desktop/renderer/vault-pair.html", "desktop/renderer/vault-pair.js", "desktop/main/vault-local.mjs", "desktop/main/vault-pair.mjs", "desktop/main/vault-pair-desk.mjs"]
    .flatMap((f) => said(f).filter((t) => /[가-힣]/.test(t)));
  const local = read("apps/builtin/passwords/server/local.ts"), from = local.indexOf("export function localMetaVerdict(");
  words.push(L.whereText("하루의 컴퓨터"), ...[...local.slice(from, local.indexOf("\n}", local.indexOf("export function whereSentence("))).matchAll(/"([^"\n]*)"|`([^`]*)`/g)].map((m) => m[1] || m[2] || "").filter((t) => /[가-힣]/.test(t)));
  ok(words.length > 60, "D9 훑은 문장이 충분하다(빈 검사가 아니다)", words.length);
  eq(words.filter((t) => /[«»—→▸·]|넣/.test(t)), [], "D9 막은 기호 · 「넣다」 가 없다");
  ok(/\.vs-save form > \.vs-btns \{[^}]*position: sticky; bottom: 0;/.test(read("desktop/renderer/vault-save.css")), "D10 버튼 줄이 창 아래에 붙는다");
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
