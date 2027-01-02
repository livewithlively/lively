// 직접 받은 스킬(#7117) 사양 테스트 — 컴퓨터 여러 대(샌드박스 HOME)와 가짜 게이트웨이로 훅을 실제로 돌린다(네트워크 · 실 홈 미접촉).
//  실행: node scripts/run-tests.mjs my-skills · 하나만: node kit/hooks/my-skills-1.test.mjs M5
//  훅을 200번쯤 띄워 파일당 시간 예산을 넘으므로 kit/hooks/my-skills-{1..4}.test.mjs 가 나눠 돌린다.
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv } from "./os-sandbox.mjs";
import { restoreHeldSkills } from "../setup/user-uninstall.mjs";

const RUNNER = join(dirname(fileURLToPath(import.meta.url)), "..", "hooks", "sync-harness-assets.mjs");
const BOX = mkdtempSync(join(tmpdir(), "my-skills-test-"));
let pass = 0, fail = 0;
const eq = (n, got, want) => { if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); } };

// ── 가짜 게이트웨이: 토큰이 곧 사람이다. 저장 · 충돌 · 지움은 서버(org/store/member-skills.ts)와 같은 규칙 ──
const sha = (b) => createHash("sha256").update(b).digest("hex");
const hashOf = (files) => sha([...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => `${f.path}\0${sha(Buffer.from(f.data, "base64"))}\n`).join(""));
let accounts, team, teamFiles, calls, down;
const acct = (m) => accounts[m] ??= { skills: {}, devices: {} };
const server = createServer((req, res) => {
  const send = (code, body) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
  const u = new URL(req.url, "http://x"), member = String(req.headers.authorization || "").replace("Bearer ", "");
  let raw = "";
  req.on("data", (d) => { raw += d; });
  req.on("end", () => {
    const body = raw ? JSON.parse(raw) : {}, a = acct(member), p = u.pathname;
    calls.push(`${member} ${req.method} ${p}`);
    if (down?.test(p)) return send(500, {});
    if (p === "/api/ui/org/runner/assets") return send(200, { assets: team });
    if (p === "/api/ui/org/runner/asset-files") return send(200, { content_hash: team.find((t) => t.id === u.searchParams.get("id"))?.content_hash, files: teamFiles[u.searchParams.get("id")] ?? [] });
    if (p.endsWith("harness-local-pref/plan")) return send(200, { disabled: a.localOff ?? [] });
    if (p === "/api/ui/me/skills/plan") {
      const mid = u.searchParams.get("machine_id");
      return send(200, { member, skills: Object.entries(a.skills).map(([id, s]) => ({ id, hash: s.hash, on: s.on !== false && !s.off?.includes(mid), deleted_at: s.deleted_at ?? null, ...(s.use ? { use: s.use } : {}) })) });
    }
    if (p === "/api/ui/me/skills/files") { const s = a.skills[u.searchParams.get("id")]; return s ? send(200, { hash: s.hash, files: s.files }) : send(404, {}); }
    if (p === "/api/ui/me/skills/upload") {
      const cur = a.skills[body.id], hash = hashOf(body.files);
      if (body.files.some((f) => Buffer.from(f.data, "base64").includes("SECRET-SHAPE"))) return send(400, { code: "secret_in_content" });
      if (cur && !cur.deleted_at && cur.hash !== hash && cur.hash !== body.base) return send(409, {});
      if (cur?.deleted_at && body.base) return send(409, {});
      a.skills[body.id] = { ...(cur && !cur.deleted_at ? cur : {}), hash, files: body.files };
      return send(200, { id: body.id, hash });
    }
    if (p === "/api/ui/me/skills/state") {
      a.devices[body.machine_id] = body.items;
      for (const id of body.removed) (a.skills[id].off ??= []).push(body.machine_id);
      for (const id of body.restored) { a.skills[id].off = []; a.skills[id].on = true; }
      for (const [id, v] of Object.entries(body.items)) if (v.s === "ok" && a.skills[id]) delete a.skills[id].use;
      for (const id of body.used ?? []) delete a.skills[id]?.use;
      return send(200, { ok: true });
    }
    return send(200, {});
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const GW = `http://127.0.0.1:${server.address().port}`;

// ── 컴퓨터 한 대 ──
let seq = 0;
function pc(token = "won", dirs = [".claude", ".codex"]) {
  const home = join(BOX, `pc${++seq}`), lv = join(home, ".lively"), id = randomUUID();
  mkdirSync(lv, { recursive: true });
  for (const d of dirs) mkdirSync(join(home, d), { recursive: true });
  writeFileSync(join(lv, "token"), token + "\n"); writeFileSync(join(lv, "gateway-url"), GW + "\n"); writeFileSync(join(lv, "machine-id"), id);
  const at = (place, ...rest) => join(home, place, "skills", ...rest);
  return {
    home, lv, id, at,
    put(place, skill, files) { for (const [p, t] of Object.entries(files)) { const f = at(place, skill, ...p.split("/")); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, t); } },
    rm(place, skill) { rmSync(at(place, skill), { recursive: true }); },
    read(place, skill, file = "SKILL.md") { try { return readFileSync(at(place, skill, file), "utf8"); } catch { return null; } },
    //  Claude 가 스킬로 읽는 폴더 — 이름과 상관없이 SKILL.md 가 있는 모든 폴더.
    seen(place) { try { return readdirSync(at(place)).filter((n) => existsSync(at(place, n, "SKILL.md"))).sort(); } catch { return []; } },
    open(harness = "claude", env = {}) {
      return new Promise((done) => {
        const p = spawn(process.execPath, [RUNNER, "--harness", harness, "--preload"], { stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, ...offlineLivelyEnv(), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_HOME: home, LIVELY_SESSION_ID: "", LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "", CLAUDE_CONFIG_DIR: "", CODEX_HOME: "", LIVELY_SESSION_ASSET_FILE: "", LIVELY_ASSET_SCOPE: "", ...env } });
        let out = ""; p.stdout.on("data", (d) => { out += d; }); p.stderr.resume();
        p.on("close", () => done(out));
      });
    },
  };
}
const md = (t) => `---\nname: s\ndescription: ${t}\n---\n\n${t}\n`;
const LAYOUT = { "SKILL.md": md("v1"), "grouping.md": "묶기\n", "agents/openai.yaml": "a: 1\n" };
const reset = () => { accounts = {}; team = []; teamFiles = {}; calls = []; down = null; };
const won = () => acct("won").skills;
const teamSkill = (id, v, n = 0) => ({ id, kind: "skill", description: v, body: v, frontmatter: {}, content_hash: `h-${v}`, ...(n ? { file_count: n } : {}) });
const b64 = (t) => Buffer.from(t).toString("base64");

const cases = {
  async "M1"() {   // 받은 스킬은 저장되고 그 컴퓨터의 Codex 에도 설치된다
    const a = pc(); a.put(".claude", "better-layout", LAYOUT);
    const out = await a.open();
    eq("M1 계정에 폴더째 저장", won()["better-layout"]?.files.map((f) => f.path), ["SKILL.md", "agents/openai.yaml", "grouping.md"]);
    eq("M1 Codex 에도 같은 내용", [a.read(".codex", "better-layout"), a.read(".codex", "better-layout", "agents/openai.yaml")], [LAYOUT["SKILL.md"], "a: 1\n"]);
    eq("M1 열고 있는 Claude 가 다시 읽는다", out.includes("reloadSkills"), true);
    eq("M1 상태를 알린다", acct("won").devices[a.id], { "better-layout": { s: "ok" } });
    calls = []; await a.open();
    eq("M1b 바뀐 것이 없으면 묻기만 한다", calls.filter((c) => c.includes("/me/skills")), ["won GET /api/ui/me/skills/plan"]);
  },
  async "M2"() {   // 다른 컴퓨터에 설치된다
    const a = pc(), b = pc(), c = pc("won", [".claude"]); a.put(".codex", "x", LAYOUT);
    await a.open("codex"); await b.open(); await c.open();
    eq("M2 두 폴더 모두", [b.read(".claude", "x", "grouping.md"), b.read(".codex", "x")], ["묶기\n", LAYOUT["SKILL.md"]]);
    eq("M2b Codex 를 쓰지 않는 컴퓨터에는 Codex 폴더를 만들지 않는다", [c.seen(".claude"), existsSync(join(c.home, ".codex"))], [["x"], false]);
  },
  async "M3"() {   // 팀원이 받은 것은 건드리지 않는다
    const a = pc("won"), y = pc("yoon"); a.put(".claude", "mine", LAYOUT); y.put(".claude", "theirs", LAYOUT);
    await a.open();
    //  윤의 컴퓨터에서 원준이 대화를 열었다(토큰은 원준, 폴더는 윤의 것).
    await y.open("claude", { LIVELY_SESSION_ID: "s1", LIVELY_TOKEN: "won", LIVELY_GATEWAY_URL: GW });
    eq("M3 내 계정에 팀원의 스킬이 올라가지 않는다", Object.keys(won()), ["mine"]);
    eq("M3b 팀원의 컴퓨터에 내 스킬이 설치되지 않는다", [y.seen(".claude"), y.seen(".codex")], [["theirs"], ["theirs"]]);
  },
  async "M4"() {   // 구성원별 폴더를 쓰는 대화는 그 사람의 스킬을 쓴다
    const a = pc("won"), y = pc("yoon"); a.put(".claude", "mine", LAYOUT); await a.open();
    const dir = join(y.lv, "profiles", "won", "claude"); mkdirSync(dir, { recursive: true });
    await y.open("claude", { LIVELY_SESSION_ID: "s1", LIVELY_TOKEN: "won", LIVELY_GATEWAY_URL: GW, CLAUDE_CONFIG_DIR: dir });
    eq("M4", [existsSync(join(dir, "skills", "mine", "SKILL.md")), y.seen(".claude"), y.seen(".codex")], [true, [], []]);
  },
  async "M5"() {   // 끄면 읽는 폴더에서 빠지고 켜면 돌아온다
    const a = pc(), b = pc(); a.put(".claude", "x", LAYOUT); await a.open(); await b.open();
    won().x.on = false; await a.open(); await b.open();
    eq("M5 모든 컴퓨터에서 꺼진다", [a.seen(".claude"), a.seen(".codex"), b.seen(".claude")], [[], [], []]);
    won().x.on = true; down = /skills\/files/; await a.open(); down = null;
    eq("M5b 다시 받지 않고 돌아온다", [a.seen(".claude"), a.seen(".codex"), a.read(".claude", "x", "grouping.md")], [["x"], ["x"], "묶기\n"]);
    won().x.off = [a.id]; await a.open(); await b.open();
    eq("M5c 한 컴퓨터에서만 끈다", [a.seen(".claude"), b.seen(".claude")], [[], ["x"]]);
  },
  async "M6"() {   // 지우면 모든 컴퓨터에서 빠진다
    const a = pc(), b = pc(); a.put(".claude", "x", LAYOUT); await a.open(); await b.open();
    won().x = { hash: won().x.hash, deleted_at: new Date(Date.now() - 60_000).toISOString() };   // 컴퓨터의 시계가 1분 빠른 셈이다
    await a.open(); await b.open(); await b.open();
    eq("M6 되살아나지 않는다", [a.seen(".claude"), a.seen(".codex"), b.seen(".claude"), !!won().x.deleted_at], [[], [], [], true]);
    eq("M6b 폴더는 보관한다", readdirSync(join(a.lv, "skills-trash")).length, 2);
    a.put(".claude", "x", LAYOUT); await a.open(); await b.open();
    eq("M6c 지운 뒤 다시 받으면 새로 저장한다", [!!won().x.deleted_at, b.seen(".claude")], [false, ["x"]]);
  },
  async "M7"() {   // 한 컴퓨터에서 폴더를 지우면 그 컴퓨터에서만 빠진다
    const a = pc(), b = pc(); a.put(".claude", "x", LAYOUT); await a.open(); await b.open();
    a.rm(".claude", "x"); a.rm(".codex", "x"); await a.open(); await b.open(); await a.open();
    eq("M7", [a.seen(".claude"), b.seen(".claude"), won().x.off], [[], ["x"], [a.id]]);
    a.put(".claude", "x", LAYOUT); await a.open();
    eq("M7b 다시 받으면 그 컴퓨터에서도 다시 쓴다", [a.seen(".claude"), a.seen(".codex"), won().x.off], [["x"], ["x"], []]);
    a.rm(".codex", "x"); await a.open(); await a.open();
    eq("M7c 한쪽 폴더만 지우면 그쪽에만 다시 설치하지 않는다", [a.seen(".claude"), a.seen(".codex"), won().x.off], [["x"], [], []]);
  },
  async "M8"() {   // 고치면 다른 컴퓨터도 바뀐다
    const a = pc(), b = pc(); a.put(".claude", "x", LAYOUT); await a.open(); await b.open();
    a.put(".claude", "x", { "SKILL.md": md("v2") }); await a.open(); await b.open();
    eq("M8", [a.read(".codex", "x"), b.read(".claude", "x"), b.read(".codex", "x")], [md("v2"), md("v2"), md("v2")]);
  },
  async "M9"() {   // 두 컴퓨터에서 다르게 고치면 사람이 고른다
    const a = pc(), b = pc(); a.put(".claude", "x", LAYOUT); await a.open(); await b.open();
    a.put(".claude", "x", { "SKILL.md": md("A") }); b.put(".claude", "x", { "SKILL.md": md("B") });
    await a.open(); await b.open();
    eq("M9 어느 쪽도 덮지 않는다", [b.read(".claude", "x"), acct("won").devices[b.id].x?.s, Buffer.from(won().x.files[0].data, "base64").toString()], [md("B"), "diff", md("A")]);
    won().x.use = "account"; await b.open();
    eq("M9b 저장된 내용으로", [b.read(".claude", "x"), b.read(".codex", "x"), acct("won").devices[b.id].x?.s, won().x.use ?? null], [md("A"), md("A"), "ok", null]);
    eq("M9c 바꾸기 전 내용은 보관한다", readdirSync(join(b.lv, "skills-trash")).some((n) => readFileSync(join(b.lv, "skills-trash", n, "SKILL.md"), "utf8") === md("B")), true);
    a.put(".claude", "x", { "SKILL.md": md("A2") }); b.put(".claude", "x", { "SKILL.md": md("B2") }); await a.open(); await b.open();
    won().x.use = "computer"; await b.open(); await a.open();
    eq("M9d 이 컴퓨터의 내용으로", [b.read(".codex", "x"), a.read(".claude", "x")], [md("B2"), md("B2")]);
  },
  async "M10"() {   // 저장하면 안 되는 것은 이유를 알린다
    const a = pc(), room = 2_000_000 - Buffer.byteLength(md("v1"));
    a.put(".claude", "env", { ...LAYOUT, ".env": "A=1" }); a.put(".claude", "key", { ...LAYOUT, "run.sh": "T=SECRET-SHAPE" });
    a.put(".claude", "big", { "SKILL.md": md("v1"), "b.bin": "x".repeat(room + 1) }); a.put(".claude", "edge", { "SKILL.md": md("v1"), "b.bin": "x".repeat(room) });
    const many = (n) => ({ "SKILL.md": md("v1"), ...Object.fromEntries(Array.from({ length: n - 1 }, (_, i) => [`f${i}.md`, "x"])) });
    a.put(".claude", "many", many(201)); a.put(".claude", "many-edge", many(200));
    a.put(".claude", "ok", { ...LAYOUT, ".env.example": "A=" });
    a.put(".claude", "ln", LAYOUT); symlinkSync(join(a.home, ".lively", "token"), a.at(".claude", "ln", "t"));
    await a.open(); await a.open();
    eq("M10 저장한 것", Object.keys(won()).sort(), ["edge", "many-edge", "ok"]);
    eq("M10b 이유", Object.fromEntries(Object.entries(acct("won").devices[a.id]).map(([k, v]) => [k, v.why ?? v.s]).sort()), { big: "large", edge: "ok", env: "secret", key: "secret", ln: "link", many: "large", "many-edge": "ok", ok: "ok" });
  },
  async "M11"() {   // 팀 스킬과 라이블리가 까는 것은 내 스킬이 아니다
    const a = pc(); team = [teamSkill("team-a", "v1")];
    a.put(".codex", "lively-mode", LAYOUT); mkdirSync(a.at(".claude", "synced"), { recursive: true });
    await a.open(); await a.open("codex"); await a.open();
    eq("M11", [Object.keys(won()), a.seen(".claude")], [[], ["team-a"]]);
  },
  async "M12"() {   // 같은 이름의 팀 스킬이 있어도 내 것을 쓴다
    const a = pc(), b = pc(); b.put(".claude", "x", LAYOUT); await b.open();
    const mine = won().x; delete acct("won").skills.x;
    team = [teamSkill("x", "team")]; await a.open();
    eq("M12 먼저 팀 것이 깔린 컴퓨터", a.read(".claude", "x")?.includes("team"), true);
    acct("won").skills.x = mine; await a.open(); await a.open("codex");
    eq("M12b 내 것으로 바뀐다", [a.read(".claude", "x"), a.read(".codex", "x")], [LAYOUT["SKILL.md"], LAYOUT["SKILL.md"]]);
    won().x.on = false; await a.open(); await a.open();
    eq("M12c 내 것을 끄면 팀 것을 쓴다", a.read(".claude", "x")?.includes("team"), true);
    won().x.on = true; await a.open();
    eq("M12d 다시 켜면 내 것", a.read(".claude", "x"), LAYOUT["SKILL.md"]);
  },
  async "M13"() {   // 팀 스킬의 딸린 파일
    const a = pc(); team = [teamSkill("t", "v1", 2)]; teamFiles = { t: [{ path: "a.md", data: b64("A1") }, { path: "d/b.sh", data: b64("B1"), x: true }] };
    await a.open();
    eq("M13 함께 설치", [a.read(".claude", "t", "a.md"), a.read(".claude", "t", "d/b.sh"), process.platform === "win32" || !!(lstatSync(a.at(".claude", "t", "d", "b.sh")).mode & 0o100)], ["A1", "B1", true]);
    eq("M13b 내 스킬로 저장하지 않는다", Object.keys(won()), []);
    calls = []; await a.open();
    eq("M13c 판이 같으면 다시 받지 않는다", calls.some((c) => c.includes("asset-files")), false);
    team = [teamSkill("t", "v2", 1)]; teamFiles = { t: [{ path: "a.md", data: b64("A2") }] }; down = /asset-files/; await a.open();
    eq("M13d 파일을 못 받으면 지난 판을 그대로 쓴다", [a.read(".claude", "t")?.includes("v1"), a.read(".claude", "t", "a.md")], [true, "A1"]);
    down = null; await a.open();
    eq("M13e 새 판으로 바뀌고 빠진 파일은 거둔다", [a.read(".claude", "t")?.includes("v2"), a.read(".claude", "t", "a.md"), existsSync(a.at(".claude", "t", "d"))], [true, "A2", false]);
    team = []; await a.open();
    eq("M13f 회수하면 폴더도 없다", existsSync(a.at(".claude", "t")), false);
  },
  async "M14"() {   // npx skills 로 받은 것(~/.agents/skills 와 링크)
    const a = pc(), b = pc(); a.put(".agents", "x", LAYOUT);
    mkdirSync(a.at(".claude"), { recursive: true }); symlinkSync(join("..", "..", ".agents", "skills", "x"), a.at(".claude", "x"));
    await a.open(); await b.open();
    eq("M14 다른 컴퓨터에는 폴더로, 그 컴퓨터의 Codex 에는 두 번 설치하지 않는다", [b.read(".claude", "x"), a.seen(".codex"), lstatSync(a.at(".claude", "x")).isSymbolicLink()], [LAYOUT["SKILL.md"], [], true]);
    b.put(".claude", "x", { "SKILL.md": md("v2") }); await b.open(); await a.open();
    eq("M14b 고친 내용이 링크를 지키며 들어온다", [a.read(".agents", "x"), a.read(".claude", "x"), lstatSync(a.at(".claude", "x")).isSymbolicLink(), acct("won").devices[a.id].x?.s], [md("v2"), md("v2"), true, "ok"]);
    won().x.on = false; await a.open();
    eq("M14c 끄면 둘 다 빠진다", [a.seen(".claude"), a.seen(".agents")], [[], []]);
    won().x.on = true; await a.open();
    eq("M14d 켜면 둘 다 돌아온다", [a.read(".claude", "x"), a.seen(".agents"), a.seen(".codex")], [md("v2"), ["x"], []]);
  },
  async "M15"() {   // 다른 사람이 로그인하면 전 사람의 스킬을 올리거나 지우지 않는다
    const a = pc("won"); a.put(".claude", "x", LAYOUT); await a.open();
    writeFileSync(join(a.lv, "token"), "yoon"); await a.open(); a.put(".claude", "y", LAYOUT); await a.open();
    eq("M15", [Object.keys(acct("yoon").skills), a.seen(".claude")], [["y"], ["x", "y"]]);
  },
  async "M16"() {   // 서버가 답하지 않거나, 다른 대화가 맞추는 중이거나, 상태 파일이 깨졌다
    const a = pc(); a.put(".claude", "x", LAYOUT); await a.open();
    down = /./; a.rm(".codex", "x"); await a.open(); down = null;
    eq("M16 답이 없으면 그대로", [a.seen(".claude"), won().x.off ?? null], [["x"], null]);
    a.put(".claude", "z", LAYOUT); mkdirSync(join(a.lv, "my-skills.lock")); await a.open();
    eq("M16b 맞추는 중이면 다음으로 미룬다", [Object.keys(won()), a.seen(".claude")], [["x"], ["x", "z"]]);
    rmSync(join(a.lv, "my-skills.lock"), { recursive: true }); writeFileSync(join(a.lv, "my-skills.json"), "{깨짐"); await a.open();
    eq("M16c 상태 파일이 깨져도 잃지 않는다", [Object.keys(won()), a.seen(".claude"), a.seen(".codex")], [["x", "z"], ["x", "z"], ["x", "z"]]);
  },
  async "M17"() {   // 이 컴퓨터에만 있는 스킬을 끄면 읽는 폴더에서 빠진다
    const a = pc(); a.put(".claude", "env", { ...LAYOUT, ".env": "A=1" }); a.put(".claude", "old.disabled", LAYOUT);
    acct("won").localOff = [{ kind: "skill", id: "env" }, { kind: "skill", id: "old" }]; await a.open();
    eq("M17 이름만 바꾼 예전 것도 옮긴다", a.seen(".claude"), []);
    acct("won").localOff = []; await a.open();
    eq("M17b 켜면 돌아온다", a.seen(".claude"), ["env", "old"]);
  },
  async "M18"() {   // 라이블리를 제거하면 꺼 둔 스킬이 돌아온다
    const a = pc(); a.put(".claude", "x", LAYOUT); await a.open(); won().x.on = false; await a.open();
    eq("M18", [a.seen(".claude"), restoreHeldSkills(a.lv), a.seen(".claude"), a.seen(".codex")], [[], 2, ["x"], ["x"]]);
    const b = pc(); b.put(".claude", "x", LAYOUT); await b.open(); b.put(".claude", "x", { "SKILL.md": md("new") }); restoreHeldSkills(b.lv, false, true);
    eq("M18c 완전히 지울 때 같은 이름이 있으면 따로 남긴다", [b.read(".claude", "x"), readFileSync(join(b.home, "lively-skills-backup", readdirSync(join(b.home, "lively-skills-backup"))[0], "SKILL.md"), "utf8")], [md("new"), LAYOUT["SKILL.md"]]);
    eq("M18b 꺼 둔 것이 없으면 0", restoreHeldSkills(join(a.home, "none")), 0);
  },
  async "M19"() {   // 서버가 준 경로가 폴더 밖을 가리키면 쓰지 않는다
    const a = pc(), files = [{ path: "SKILL.md", data: b64(md("e")) }, { path: "../../../evil", data: b64("x") }];
    won().e = { hash: hashOf(files), files }; await a.open();
    eq("M19", [a.seen(".claude"), existsSync(join(a.home, "evil")), existsSync(join(a.home, ".claude", "evil")), existsSync(join(a.home, ".lively", "evil"))], [[], false, false, false]);
  },
  async "M20"() {   // 밖의 폴더로 이은 스킬은 옛 내용이어도 새 내용을 덮지 않는다
    const a = pc(), b = pc(), out = join(a.home, "dotfiles", "x"); mkdirSync(out, { recursive: true }); writeFileSync(join(out, "SKILL.md"), md("v1"));
    mkdirSync(a.at(".claude"), { recursive: true }); symlinkSync(out, a.at(".claude", "x"), "junction");
    await a.open(); await b.open(); b.put(".claude", "x", { "SKILL.md": md("v2") }); await b.open();
    const v2 = won().x.hash; await a.open(); await a.open(); await a.open();
    eq("M20", [won().x.hash === v2, a.read(".codex", "x"), readFileSync(join(out, "SKILL.md"), "utf8"), acct("won").devices[a.id].x], [true, md("v2"), md("v1"), { s: "diff", why: "link" }]);
    a.put(".codex", "x", { "SKILL.md": md("v3") }); await a.open();
    eq("M20b 맞춰진 폴더에서 고친 것은 올라간다", Buffer.from(won().x.files[0].data, "base64").toString(), md("v3"));
    writeFileSync(join(out, "SKILL.md"), md("v1b")); await a.open();
    eq("M20c 옛 내용에서 고친 것은 사람이 고른다", [Buffer.from(won().x.files[0].data, "base64").toString(), acct("won").devices[a.id].x?.s], [md("v3"), "diff"]);
  },
  async "M21"() {   // 설치하지 못한 폴더의 옛 내용을 올리지 않는다
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const a = pc(), b = pc(); a.put(".claude", "x", { "SKILL.md": md("v1") }); await a.open(); await b.open();
    b.put(".claude", "x", { "SKILL.md": md("v2") }); await b.open(); const v2 = won().x.hash;
    chmodSync(a.at(".claude"), 0o555); await a.open(); await a.open(); chmodSync(a.at(".claude"), 0o755);
    eq("M21", [won().x.hash === v2, a.read(".claude", "x"), a.read(".codex", "x")], [true, md("v1"), md("v2")]);
    await a.open(); eq("M21b 쓸 수 있게 되면 들어온다", a.read(".claude", "x"), md("v2"));
  },
  async "M22"() {   // 계정에 저장한 적이 없는 내용은 지울 때 기한 없이 보관한다
    const a = pc(), b = pc(); b.put(".claude", "x", { "SKILL.md": md("mine") }); a.put(".claude", "x", { "SKILL.md": md("v1") }); await a.open(); await b.open();
    won().x.deleted_at = new Date(Date.now() + 5000).toISOString(); await a.open(); await b.open();
    const kept = (p) => readdirSync(join(p.lv, "skills-trash")).map((n) => n.startsWith("keep-")).sort();
    eq("M22", [b.seen(".claude"), kept(a), kept(b)], [[], [false, false], [true]]);
  },
  async "M23"() {   // Claude 설정 폴더가 둘이면 다른 폴더에 없는 것을 지운 것으로 보지 않는다
    const a = pc("won", [".claude", "p2/skills"]); a.put(".claude", "x", LAYOUT); await a.open();
    await a.open("claude", { CLAUDE_CONFIG_DIR: join(a.home, "p2") });
    eq("M23", [won().x.off ?? null, a.seen("p2"), a.seen(".claude")], [null, ["x"], ["x"]]);
    rmSync(join(a.home, "p2"), { recursive: true }); mkdirSync(join(a.home, "p2")); await a.open();
    eq("M23b", [won().x.off ?? null, a.seen(".claude")], [null, ["x"]]);
  },
  async "M24"() {   // 다른 사람이 쓰다가 돌아와도 내 스킬은 계속 맞춘다
    const a = pc("won"); a.put(".claude", "x", LAYOUT); await a.open();
    writeFileSync(join(a.lv, "token"), "yoon"); await a.open(); a.put(".claude", "y", LAYOUT); await a.open();
    writeFileSync(join(a.lv, "token"), "won"); won().x.on = false; await a.open();
    eq("M24", [a.seen(".claude"), Object.keys(won())], [["y"], ["x"]]);
  },
  async "M25"() {   // 예전 판 키트가 SKILL.md 만 놓아 둔 팀 스킬은 파일을 채운다
    const a = pc(); team = [teamSkill("t", "v1", 1)]; teamFiles = { t: [{ path: "a.md", data: b64("A1") }] }; await a.open();
    const f = join(a.lv, "managed-harness-assets.json"), m = JSON.parse(readFileSync(f, "utf8")); delete m.claude.t.files; writeFileSync(f, JSON.stringify(m)); rmSync(a.at(".claude", "t", "a.md"));
    await a.open(); eq("M25", a.read(".claude", "t", "a.md"), "A1");
  },
  async "M26"() {   // git 으로 받은 폴더는 물어보고 바꾼다
    const a = pc(), b = pc(); a.put(".claude", "x", { "SKILL.md": md("v1"), ".git/HEAD": "ref" }); await a.open(); await b.open();
    b.put(".claude", "x", { "SKILL.md": md("v2") }); await b.open(); await a.open(); await a.open();
    eq("M26", [a.read(".claude", "x"), a.read(".claude", "x", ".git/HEAD"), acct("won").devices[a.id].x], [md("v1"), "ref", { s: "diff", why: "git" }]);
    won().x.use = "computer"; await a.open();
    eq("M26b 이 컴퓨터의 내용으로", [Buffer.from(won().x.files[0].data, "base64").toString(), a.read(".codex", "x"), a.read(".claude", "x", ".git/HEAD")], [md("v1"), md("v1"), "ref"]);
  },
  async "M27"() {   // 설정 폴더가 둘이면 다른 폴더에 남은 사본은 다시 받은 것이 아니다
    const a = pc("won", [".claude", ".codex", "p2/skills"]), p2 = { CLAUDE_CONFIG_DIR: join(a.home, "p2") };
    a.put(".claude", "x", LAYOUT); await a.open(); await a.open("claude", p2);
    won().x.on = false; await a.open(); await a.open("claude", p2); await a.open();
    eq("M27 끈 것은 두 폴더에서 모두 빠진다", [won().x.on, a.seen(".claude"), a.seen("p2"), a.seen(".codex")], [false, [], [], []]);
    won().x.on = true; await a.open(); await a.open("claude", p2);
    eq("M27b 켜면 모두 돌아온다", [a.seen(".claude"), a.seen("p2"), a.seen(".codex")], [["x"], ["x"], ["x"]]);
    await a.open(); a.rm(".claude", "x"); a.rm(".codex", "x"); await a.open(); await a.open("claude", p2); await a.open();
    eq("M27c 이 컴퓨터에서 지운 것도 되살아나지 않는다", [won().x.off, a.seen(".claude"), a.seen("p2"), a.seen(".codex")], [[a.id], [], [], []]);
    a.put("p2", "x", LAYOUT); await a.open("claude", p2);
    eq("M27d 그 폴더에 다시 받으면 다시 쓴다", [won().x.off, a.seen("p2")], [[], ["x"]]);
  },
  async "M28"() {   // 계정에서 지운 것도 다른 설정 폴더의 사본 때문에 되살아나지 않는다(컴퓨터의 시계가 1분 빠르다)
    const a = pc("won", [".claude", "p2/skills"]), p2 = { CLAUDE_CONFIG_DIR: join(a.home, "p2") };
    a.put(".claude", "x", LAYOUT); await a.open(); await a.open("claude", p2);
    won().x = { hash: won().x.hash, deleted_at: new Date(Date.now() - 60_000).toISOString() };
    await a.open(); await a.open("claude", p2); await a.open();
    eq("M28", [!!won().x.deleted_at, a.seen(".claude"), a.seen("p2")], [true, [], []]);
  },
  async "M29"() {   // 꺼 둔 것을 다시 받았는데 알리지 못해도 그 폴더를 치우지 않는다
    const a = pc(); a.put(".claude", "x", LAYOUT); await a.open(); won().x.off = [a.id]; await a.open();
    a.put(".claude", "x", { "SKILL.md": md("new") }); down = /skills\/state/; await a.open(); await a.open(); down = null; await a.open();
    eq("M29", [won().x.off, a.read(".claude", "x"), a.read(".codex", "x")], [[], md("new"), md("new")]);
    won().x.on = false; await a.open(); await a.open();
    eq("M29b 그 뒤에 끄면 꺼진다", [won().x.on, a.seen(".claude"), a.seen(".codex")], [false, [], []]);
  },
  async "M30"() {   // «저장된 내용으로» 는 한 번만 적용한다
    const a = pc(), b = pc(); a.put(".claude", "x", LAYOUT); await a.open(); await b.open();
    a.put(".claude", "x", { "SKILL.md": md("A") }); b.put(".claude", "x", { "SKILL.md": md("B") }); await a.open(); await b.open();
    won().x.use = "account"; down = /skills\/state/; await b.open(); down = null; eq("M30 배선", [b.read(".claude", "x"), won().x.use], [md("A"), "account"]);
    b.put(".claude", "x", { "SKILL.md": md("B2") }); await b.open();
    eq("M30b 그 뒤에 고친 것은 올라간다", [b.read(".claude", "x"), b.read(".codex", "x"), won().x.use ?? null], [md("B2"), md("B2"), null]);
    await a.open(); a.put(".claude", "x", { "SKILL.md": md("A3") }); b.put(".claude", "x", { "SKILL.md": md("B3") }); await a.open(); await b.open();
    eq("M30c", acct("won").devices[b.id].x?.s, "diff"); won().x.use = "account"; await b.open();
    eq("M30d 다시 고르면 다시 적용한다", b.read(".claude", "x"), md("A3"));
  },
  async "M31"() {   // 다른 사람이 같은 이름으로 바꿔 놓은 폴더는 내 계정에 올리지도, 치우지도 않는다
    const a = pc("won"), to = (w) => writeFileSync(join(a.lv, "token"), w); a.put(".claude", "x", LAYOUT); await a.open(); const v1 = won().x.hash;
    to("yoon"); await a.open(); a.put(".claude", "x", { "SKILL.md": md("yoon") }); await a.open(); to("won"); await a.open(); await a.open();
    eq("M31", [won().x.hash === v1, a.read(".claude", "x"), acct("won").devices[a.id].x?.s], [true, md("yoon"), "diff"]);
    won().x.use = "computer"; await a.open(); eq("M31b 사람이 고르면 올린다", Buffer.from(won().x.files[0].data, "base64").toString(), md("yoon"));
    const b = pc("won"), tb = (w) => writeFileSync(join(b.lv, "token"), w); b.put(".claude", "z", LAYOUT); await b.open(); won().z.on = false; await b.open();
    tb("yoon"); await b.open(); b.put(".claude", "z", { "SKILL.md": md("yoon z") }); await b.open(); tb("won"); await b.open(); await b.open();
    eq("M31c 꺼 둔 것의 자리에 다른 사람이 받은 것", [won().z.on, b.read(".claude", "z"), Object.keys(acct("yoon").skills)], [false, md("yoon z"), ["z"]]);
    b.rm(".claude", "z"); rmSync(b.at(".codex", "z"), { recursive: true, force: true }); won().z.on = true; await b.open(); eq("M31d 그 폴더가 없어지면 다시 맞춘다", b.read(".claude", "z"), LAYOUT["SKILL.md"]);
  },
  async "M34"() {   // 다른 사람의 내용인지 물어보는 중에 껐다 켜도 올리지 않는다 · 건너뛰던 것도 사람이 고르면 적용한다
    const a = pc("won"), to = (w) => writeFileSync(join(a.lv, "token"), w); a.put(".claude", "x", LAYOUT); await a.open(); const v1 = won().x.hash;
    to("yoon"); await a.open(); a.put(".claude", "x", { "SKILL.md": md("yoon") }); to("won"); await a.open();
    won().x.on = false; await a.open(); won().x.on = true; await a.open(); await a.open();
    eq("M34", [won().x.hash === v1, acct("won").devices[a.id].x?.s], [true, "diff"]);
    const b = pc("won"), tb = (w) => writeFileSync(join(b.lv, "token"), w); b.put(".claude", "x", { "SKILL.md": md("B") }); await b.open();
    tb("yoon"); await b.open(); tb("won"); await b.open(); won().x.use = "account"; await b.open();
    eq("M34b", [b.read(".claude", "x"), won().x.use ?? null], [LAYOUT["SKILL.md"], null]);
  },
  async "M32"() {   // 새 내용으로 바꿔도 내려받아 둔 node_modules 는 남는다
    const a = pc(), b = pc(); a.put(".claude", "x", { ...LAYOUT, "s/run.js": "1" }); await a.open(); await b.open();
    b.put(".claude", "x", { "node_modules/d/i.js": "1", "s/node_modules/e.js": "2" });
    a.put(".claude", "x", { "SKILL.md": md("v2") }); await a.open(); await b.open();
    eq("M32", [b.read(".claude", "x"), b.read(".claude", "x", "node_modules/d/i.js"), b.read(".claude", "x", "s/node_modules/e.js"), won().x.files.length], [md("v2"), "1", "2", 4]);
  },
  async "M33"() {   // 올리지 못한 수정은 지우거나 바꿀 때 기한 없이 보관하고, 완전히 제거해도 남긴다
    const a = pc(), b = pc(); a.put(".claude", "x", LAYOUT); await a.open(); await b.open();
    a.put(".claude", "x", { "SKILL.md": md("A") }); b.put(".claude", "x", { "SKILL.md": md("B") }); await a.open(); await b.open();
    won().x.use = "account"; await b.open();
    const keep = () => readdirSync(join(b.lv, "skills-trash")).filter((n) => n.startsWith("keep-")).map((n) => readFileSync(join(b.lv, "skills-trash", n, "SKILL.md"), "utf8"));
    eq("M33", keep(), [md("B")]);
    a.put(".claude", "x", { "SKILL.md": md("A2") }); b.put(".claude", "x", { "SKILL.md": md("B2") }); await a.open(); await b.open();
    won().x.deleted_at = new Date(Date.now() + 5000).toISOString(); await b.open();
    eq("M33b", [b.seen(".claude"), keep().sort()], [[], [md("B"), md("B2")]]);
    restoreHeldSkills(b.lv, false, true); eq("M33c", readdirSync(join(b.home, "lively-skills-backup")).length, 2);
  },
};
/** part 번째 몫(0부터)만 돌린다. */
export const PARTS = 4;
export async function runPart(part) {
try {
  const only = process.argv[2];
  for (const [i, [name, run]] of Object.entries(cases).entries()) { if (only ? name !== only : i % PARTS !== part) continue; reset(); try { await run(); } catch (e) { fail++; console.error(`FAIL ${name} — ${e.stack}`); } }
} finally { server.close(); rmSync(BOX, { recursive: true, force: true }); }
console.log(`\n${fail ? "실패" : "통과"} — ${pass} ok · ${fail} fail`);
process.exit(fail || !pass ? 1 : 0);
}
