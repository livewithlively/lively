// 구성원이 직접 받은 스킬(#7117) — 계정에 저장하고, 그 사람의 모든 컴퓨터에서 Claude 와 Codex 의 스킬 폴더에 설치한다.
//  sync-harness-assets.mjs 가 팀 스킬을 놓은 다음 부른다. 서버 쪽 짝은 src/capabilities/delivery/me-skills.ts 다.
//
// 누구의 스킬인가: 스킬 폴더의 주인이 기준이다. 한 컴퓨터를 여럿이 쓰면 대화를 연 사람과 폴더의 주인이 다를 수 있어서, 대화의 토큰으로
//  올리면 남의 스킬이 내 계정에 저장된다. 그래서 그 컴퓨터에 로그인한 계정(~/.lively/token)으로만 오간다.
//  구성원마다 폴더가 따로 있는 자리(CLAUDE_CONFIG_DIR · CODEX_HOME 을 라이블리가 정해 준 대화)에서는 대화를 연 사람이 곧 폴더의 주인이다.
//
// 상태(my-skills.json): { account, all: { 계정: { skills, skip, items, sent } } }. 스킬마다
//  hash = 모든 폴더를 맞춘 마지막 내용 · seen = 폴더마다 마지막으로 본 내용 · at = 지금 있는 폴더 · known = 놓은 적이 있는 폴더 · t = 맞추거나 비운 때
//  · off = 꺼 둠 · clear = 꺼 두면서 비운 폴더 · back = 다시 받은 것을 아직 알리지 못함 · used = «저장된 내용으로» 를 적용한 뒤 아직 알리지 못함 · ask = 사람이 고를 때까지 올리지 않음.
//  skip = { 스킬: [폴더] } 다른 사람이 놓은 것. 그 폴더들이 없어질 때까지 다루지 않는다.
//  폴더는 경로로 적는다. 같은 컴퓨터에서 설정 폴더(CLAUDE_CONFIG_DIR)를 바꿔 여는 사람이 있다.
//
// 지우지 않는다: 끄거나 지우거나 바꿀 때 지금 있던 폴더는 ~/.lively 안의 보관 자리로 옮긴다. 스킬 폴더 안에서 이름만 바꾸면 안 된다.
//  Claude 는 이름과 상관없이 SKILL.md 가 있는 폴더를 모두 읽기 때문이다.
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { claudeConfigDir, codexHomeDir, placementFor } from "./harness-registry.mjs";

const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_FILES = 200, MAX_BYTES = 2_000_000;
const KEEP_DAYS = 30;
const REPORT_MS = 1500;
//  라이블리가 스스로 까는 것(kit/setup/user-install.mjs CONNECT_IDS). Codex 에서는 스킬 폴더에 놓인다.
const KIT_IDS = new Set(["lively-connect", "lively-disconnect", "lively-mode"]);
const IGNORE = new Set([".DS_Store", "Thumbs.db", "desktop.ini", ".git", "node_modules", "__pycache__"]);
//  서버(src/org/skill-bundle.ts SECRET_NAME)와 같은 식이다.
const SECRET_NAME = /^(?:\.env(?!\.(?:example|sample|template)$)(?:\..+)?|.+\.(?:pem|p12|pfx)|id_(?:rsa|dsa|ecdsa|ed25519))$/i;
const TEAM_COPY = "라이블리가 materialize 한 사본입니다.";   // sync-harness-assets.mjs PROVENANCE_HEAD 와 같은 글

const stat = (p) => { try { return lstatSync(p); } catch { return null; } };
const sha = (b) => createHash("sha256").update(b).digest("hex");
const readText = (p) => { try { return readFileSync(p, "utf8").trim() || null; } catch { return null; } };
const same = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };

/** 이름이 겹치지 않게 옮긴다. 다른 디스크면 복사한 뒤 지운다. */
function move(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  try { renameSync(from, to); }
  catch (e) {
    if (e?.code !== "EXDEV") throw e;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    try { rmSync(from, { recursive: true, force: true }); }
    //  일부만 지워졌다(윈도우에서 열려 있는 파일). 반쪽을 남기면 다음에 고친 것으로 보인다.
    catch (err) { cpSync(to, from, { recursive: true, verbatimSymlinks: true, force: false }); rmSync(to, { recursive: true, force: true }); throw err; }
  }
}

/** 스킬 폴더를 읽는다. 저장할 수 없으면 { why } 를 돌려준다: link(폴더 밖을 가리킴) · large · secret · read. */
export function readSkill(dir) {
  const files = [];
  let bytes = 0;
  const walk = (at, rel, depth) => {
    if (depth > 11) throw Object.assign(new Error("deep"), { why: "large" });
    for (const e of readdirSync(at, { withFileTypes: true })) {
      if (IGNORE.has(e.name)) continue;
      const p = join(at, e.name), r = (rel ? rel + "/" : "") + e.name.normalize("NFC");
      if (e.isDirectory()) { walk(p, r, depth + 1); continue; }
      if (!e.isFile()) throw Object.assign(new Error("link"), { why: "link" });
      if (SECRET_NAME.test(e.name)) throw Object.assign(new Error("secret"), { why: "secret" });
      const st = statSync(p);
      bytes += st.size;
      if (files.length >= MAX_FILES || bytes > MAX_BYTES) throw Object.assign(new Error("large"), { why: "large" });
      const data = readFileSync(p);
      files.push({ path: r, data, ...(process.platform !== "win32" && st.mode & 0o100 ? { x: true } : {}) });
    }
  };
  try { walk(dir, "", 0); } catch (e) { return { why: e?.why || "read" }; }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  //  지문은 서버의 skillHash 와 같은 식이다.
  return { files, hash: sha(files.map((f) => `${f.path}\0${sha(f.data)}\n`).join("")) };
}

/** 대상 폴더 밖으로 나가는 경로는 쓰지 않는다(서버도 저장할 때 막는다). */
export function safeRel(p) {
  const parts = typeof p === "string" ? p.split("/") : [];
  return parts.length > 0 && parts.length <= 12 && parts.every((s) => s && s !== "." && s !== ".." && !/[\\:\u0000-\u001f]/.test(s));
}
export function writeFiles(dir, files) {
  for (const f of files) {
    if (!safeRel(f.path)) throw new Error("path");
    const p = join(dir, ...f.path.split("/"));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, Buffer.from(f.data, "base64"), { mode: f.x ? 0o755 : 0o644, flag: "wx" });
    if (f.x) { try { chmodSync(p, 0o755); } catch { /* 윈도우 */ } }
  }
}

/** 계정에 저장하지 않는 node_modules 는 새 내용으로 바꿀 때 그대로 옮긴다. */
function carryModules(from, to) {
  let list = []; try { list = readdirSync(from, { withFileTypes: true }); } catch { return; }
  for (const e of list) {
    if (!e.isDirectory()) continue;
    const a = join(from, e.name), b = join(to, e.name);
    if (e.name === "node_modules") { try { if (!stat(b)) move(a, b); } catch { /* 다시 설치하면 된다 */ } }
    else if (!IGNORE.has(e.name) && stat(b)?.isDirectory()) carryModules(a, b);
  }
}

/** 꺼 둔 것을 두는 자리. 제거할 때 되돌릴 수 있게 원래 폴더를 .root 에 적어 둔다(user-uninstall.mjs restoreHeldSkills). */
export function holdDir(base, root, kind) {
  const dir = join(base, "skills-off", `${sha(root).slice(0, 12)}-${kind}`);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, ".root"))) writeFileSync(join(dir, ".root"), root);
  return dir;
}

/** 이 대화에서 다룰 폴더와 그 주인. 주인을 알 수 없으면 null 이고 아무것도 하지 않는다. */
export function skillHome({ HOME, LIVELY, env = process.env, sessionToken, sessionGateway }) {
  const claude = claudeConfigDir(HOME, env), codex = codexHomeDir(HOME, env);
  const own = [claude !== join(HOME, ".claude") && claude, codex !== join(HOME, ".codex") && codex].filter(Boolean);
  const spawned = !!String(env.LIVELY_SESSION_ID || "").trim();
  if (spawned && own.length) {
    return sessionToken ? { token: sessionToken, gateway: sessionGateway, base: dirname(own[0]), claude: own.includes(claude) ? claude : null, codex: own.includes(codex) ? codex : null, shared: null } : null;
  }
  const token = readText(join(LIVELY, "token")), gateway = readText(join(LIVELY, "gateway-url"));
  return token && gateway ? { token, gateway: gateway.replace(/\/$/, ""), base: LIVELY, claude, codex, shared: join(HOME, ".agents") } : null;
}

export function mySkills({ HOME, home, hostEffects, machineId, host, env = process.env, now = () => Date.now() }) {
  const STATE = join(home.base, "my-skills.json"), LOCK = join(home.base, "my-skills.lock");
  const TRASH = join(home.base, "skills-trash");
  //  Codex 는 ~/.agents/skills 도 읽는다(npx skills 가 설치하는 자리). 거기 있으면 Codex 폴더에 또 설치하지 않는다.
  const places = [["claude", home.claude], ["codex", home.codex], ["shared", home.shared]]
    .filter(([, dir]) => dir && existsSync(dir))
    .map(([key, dir]) => ({ key, root: key === "shared" ? join(dir, "skills") : placementFor(key, "skill", "x", HOME, env).root }));

  async function api(path, ms, body) {
    if (ms <= 0) return { status: 0 };
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
    try {
      const res = await hostEffects.fetch(`${home.gateway}${path}`, { signal: ctl.signal, method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${home.token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: res.status, json: await res.json().catch(() => null) };
    } catch { return { status: 0 }; }
    finally { clearTimeout(t); }
  }

  async function plan(ms) {
    if (!places.length || !machineId) return null;
    const r = await api(`/api/ui/me/skills/plan?machine_id=${encodeURIComponent(machineId)}`, ms);
    return r.status === 200 && r.json?.member && Array.isArray(r.json.skills) ? r.json : null;
  }

  const loadState = () => { try { const s = JSON.parse(readFileSync(STATE, "utf8")); return s && typeof s === "object" ? s : null; } catch { return null; } };
  function saveState(s) {
    const tmp = `${STATE}.${randomUUID().slice(0, 8)}.tmp`;
    try { writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 }); renameSync(tmp, STATE); }
    catch { try { writeFileSync(STATE, JSON.stringify(s), { mode: 0o600 }); } catch { /* 다음에 다시 쓴다 */ } finally { rmSync(tmp, { force: true }); } }
  }
  //  keep- 로 시작하는 것은 기한이 지나도 치우지 않는다. 계정에 저장한 적이 없어 여기에만 있는 내용이다.
  const trashName = (id, key, keep) => join(TRASH, `${keep ? "keep-" : ""}${now()}-${id}-${key}`);
  const stash = (dir, id, key, keep) => move(dir, trashName(id, key, keep));
  function sweepTrash() {
    try { for (const n of readdirSync(TRASH)) { const at = Number(n.split("-")[0]); if (at && now() - at > KEEP_DAYS * 86_400_000) rmSync(join(TRASH, n), { recursive: true, force: true }); } } catch { /* 없음 */ }
  }

  /** 이 컴퓨터의 스킬 폴더들. 팀 스킬과 라이블리가 까는 것은 뺀다. */
  function scan(team) {
    const found = new Map();
    for (const p of places) {
      let names = []; try { names = readdirSync(p.root); } catch { continue; }
      for (const id of names) {
        if (!SLUG.test(id) || KIT_IDS.has(id)) continue;
        const dir = join(p.root, id), md = join(dir, "SKILL.md");
        if (!existsSync(md)) continue;
        let text = ""; try { text = readFileSync(md, "utf8"); } catch { continue; }
        if (team(p.key, id) || text.includes(TEAM_COPY)) { (found.get(id) ?? found.set(id, { team: new Set(), at: [] }).get(id)).team.add(p.key); continue; }
        (found.get(id) ?? found.set(id, { team: new Set(), at: [] }).get(id)).at.push({ ...p, dir, link: !!stat(dir)?.isSymbolicLink(), git: !!stat(join(dir, ".git")), ctime: statSync(md).ctimeMs });
      }
    }
    return found;
  }

  const offState = (id, k) => ({ hash: k?.hash, seen: k?.seen ?? {}, at: [], off: true, t: k?.off ? k.t : now(), ...(k?.ask ? { ask: true } : {}),
    clear: [...new Set([...(k?.off && k.clear || []), ...places.filter((q) => existsSync(q.root) && !stat(join(q.root, id))).map((q) => q.root)])] });

  /** 다 만든 폴더를 한 번에 놓는다. 있던 폴더는 보관하고, 놓지 못하면 되돌린다. */
  function put(place, id, files, keep) {
    const dir = join(place.root, id), tmp = join(home.base, "skills-tmp", randomUUID());
    try {
      writeFiles(tmp, files);
      mkdirSync(place.root, { recursive: true });
      let old = null;
      if (stat(dir)) { old = trashName(id, place.key, keep); move(dir, old); }
      try { move(tmp, dir); } catch (e) { if (old) move(old, dir); throw e; }
      if (old && !stat(old).isSymbolicLink()) carryModules(old, dir);
      return true;
    } catch { return false; }
    finally { rmSync(tmp, { recursive: true, force: true }); }
  }

  /**
   * 계정과 이 컴퓨터를 맞춘다. team(place, id) = 그 자리의 팀 스킬인가.
   *  돌려주는 값: changed = 스킬 폴더가 바뀌었다.
   */
  async function sync(p, { team, deadline }) {
    //  마지막에 상태를 알릴 시간(REPORT_MS)은 남긴다.
    const left = (max) => Math.min(max, deadline - REPORT_MS - now());
    try { mkdirSync(LOCK); }
    catch { const age = now() - (stat(LOCK)?.mtimeMs ?? 0); if (age < 30_000) return { changed: false }; try { rmdirSync(LOCK); mkdirSync(LOCK); } catch { return { changed: false }; } }
    let changed = false;
    try {
      const account = `${p.member}@${home.gateway}`, disk = loadState()?.all ? loadState() : { account: null, all: {} };
      const local = scan(team), mine = new Map(p.skills.map((s) => [s.id, s]));
      const st = disk.all[account] ??= { skills: {}, skip: {} };
      for (const [id, roots] of Object.entries(st.skip)) if (!roots.some((root) => stat(join(root, id)))) delete st.skip[id];
      if (disk.account && disk.account !== account && disk.account.slice(0, disk.account.lastIndexOf("@")) !== p.member) {
        //  다른 사람이 로그인했다. 이 사람과 맞춘 내용이 아닌 폴더는 앞 사람의 것일 수 있어 올리거나 지우지 않는다. 쓰는 중인 스킬이면 사람이 고른다.
        for (const [id, { at }] of local) {
          const k = st.skills[id], s = mine.get(id);
          const other = at.filter((h) => !k || k.clear?.includes(h.root) || readSkill(h.dir).hash !== (k.seen?.[h.root] ?? k.hash));
          if (!other.length) continue;
          if (k && !k.off && s?.on && !s.deleted_at) k.ask = true; else st.skip[id] = other.map((h) => h.root);
        }
      }
      disk.account = account;
      const items = {}, removed = [], restored = [];
      for (const id of new Set([...mine.keys(), ...local.keys()])) {
        if (left(1) <= 0) break;
        if (mine.get(id)?.on && mine.get(id).use) delete st.skip[id];   // 사람이 골랐다
        if (st.skip[id]) continue;
        const s = mine.get(id), here = local.get(id)?.at ?? [], teamAt = local.get(id)?.team ?? new Set();
        //  알린 것이 서버에 닿았다(답만 받지 못했다).
        if (s?.on && st.skills[id]?.back) { if (st.skills[id].off) delete st.skills[id]; else delete st.skills[id].back; }
        if (s?.use !== "account" && st.skills[id]?.used) delete st.skills[id].used;
        const k = st.skills[id];
        //  계정에 저장된 적이 없는 내용인가.
        const unsaved = (dir, root) => { const h = readSkill(dir).hash; return !h || (h !== s?.hash && h !== (k?.seen?.[root] ?? k?.hash)); };
        const heldAt = (q) => join(home.base, "skills-off", `${sha(q.root).slice(0, 12)}-mine`, id);
        try {
          // ── 계정에서 지웠다 ──
          //  지운 뒤에 사람이 새로 받은 것은 지우지 않는다. 맞춘 적이 있는 폴더는 그 뒤에 바뀐 것만 새것이다(컴퓨터의 시계가 서버보다 빨라도 되살아나지 않게).
          if (s?.deleted_at && !here.some((h) => h.ctime > Math.max(Date.parse(s.deleted_at), k?.t ?? 0))) {
            for (const h of here) { stash(h.dir, id, h.key, unsaved(h.dir, h.root)); changed = true; }
            for (const q of places) if (stat(heldAt(q))) stash(heldAt(q), id, q.key, unsaved(heldAt(q), q.root));
            //  다른 설정 폴더에 남은 사본도 지울 수 있게 맞춘 때를 남긴다.
            if (k) st.skills[id] = { hash: k.hash, seen: k.seen ?? {}, at: [], t: k.t };
            continue;
          }
          const live = s && !s.deleted_at ? s : null;
          // ── 꺼 두었다 ──
          if (live && !live.on) {
            //  끈 뒤에 사람이 다시 받았다: 비운 폴더에 다시 생겼거나, 끈 뒤에 쓴 것이다. 다른 설정 폴더에 남아 있던 사본은 다시 받은 것이 아니다.
            if (here.length && (k?.back || (k?.off && here.some((h) => k.clear?.includes(h.root) || h.ctime > k.t)))) { restored.push(id); k.back = true; }
            else {
              for (const h of here) {
                const held = join(holdDir(home.base, h.root, "mine"), id);
                if (stat(held)) stash(held, id, h.key, unsaved(held, h.root));
                move(h.dir, held); changed = true;
              }
              st.skills[id] = offState(id, k);
              continue;
            }
          }
          // ── 다시 켰다: 보관한 폴더를 되돌린다 ──
          if (live?.on && k?.off) {
            for (const q of places) {
              const held = heldAt(q), dir = join(q.root, id);
              if (!stat(held) || stat(dir)) continue;
              move(held, dir); changed = true;
              here.push({ ...q, dir, link: !!stat(dir)?.isSymbolicLink(), git: !!stat(join(dir, ".git")), ctime: now() });
            }
            k.off = false; k.known = [];
          }
          // ── 사람이 이 컴퓨터에서 지웠다 ──
          //  스킬 폴더가 통째로 없는 것은 지운 것이 아니라 아직 안 보이는 것일 수 있다(디스크를 잇기 전). AI 도구를 지운 자리는 세지 않는다.
          const were = live && k && !k.off && !here.length && !teamAt.size ? k.at.filter((root) => existsSync(dirname(root))) : [];
          if (were.length && were.every((root) => existsSync(root) && !stat(join(root, id)))) {
            removed.push([id, k]); st.skills[id] = offState(id, k);
            continue;
          }
          const read = here.map((h) => ({ ...h, ...readSkill(h.dir) })), bad = read.find((h) => h.why);
          if (bad) { items[id] = { s: "blocked", why: bad.why }; continue; }
          const use = k?.used ? undefined : live?.use, hashes = new Set(read.map((h) => h.hash));
          let want = live?.hash ?? null, source = null;
          //  고친 것 = 그 폴더에서 마지막으로 본 내용과도, 계정의 내용과도 다르다. 설치하지 못해 옛 내용이 남은 폴더는 고친 것이 아니다.
          const seen = (h) => k?.seen?.[h.root] ?? k?.hash, differ = read.filter((h) => h.hash !== want);
          const edited = differ.filter((h) => h.hash !== seen(h)), versions = new Set(edited.map((h) => h.hash));
          const upload = async (from, base) => {
            const body = { id, base, machine_id: machineId, host, ...(process.platform === "win32" ? { no_mode: true } : {}), files: from.files.map((f) => ({ path: f.path, data: f.data.toString("base64"), ...(f.x ? { x: true } : {}) })) };
            const r = await api("/api/ui/me/skills/upload", left(8000), body);
            if (r.status === 200) { want = r.json?.hash ?? from.hash; source = body.files; return true; }
            if (r.status) items[id] = r.status === 409 ? { s: "diff" } : { s: "blocked", why: r.json?.code === "secret_in_content" ? "secret" : r.json?.code === "skill_large" ? "large" : r.json?.code === "skill_count" ? "count" : "read" };
            return false;
          };
          if (!live) {
            if (!here.length) continue;
            if (hashes.size > 1) { items[id] = { s: "diff" }; continue; }
            if (!await upload(read[0], null)) continue;
          } else if (use === "computer" ? differ.length : edited.length && use !== "account") {
            //  이 컴퓨터에서만 고쳤으면 올린다. 계정도 바뀌었거나 두 폴더의 내용이 서로 다르면 사람이 고른다.
            const only = !k?.ask && versions.size === 1 && edited.every((h) => seen(h) === live.hash);
            if (!(only || use === "computer") || !await upload(edited[0] ?? differ[0], live.hash)) { items[id] ??= { s: "diff" }; continue; }
          }
          const need = places.filter((q) => q.key !== "shared" && !teamAt.has(q.key)
            && !(q.key === "codex" && !here.some((h) => h.key === "codex") && here.some((h) => h.key === "shared"))
            //  전에 설치했는데 한쪽 폴더에서만 지웠으면 그 폴더에는 다시 설치하지 않는다.
            && !(k && !k.off && k.known?.includes(q.root) && !here.some((h) => h.key === q.key) && existsSync(q.root))
            && read.find((h) => h.key === q.key)?.hash !== want);
          const stale = read.filter((h) => h.key === "shared" && h.hash !== want);
          const at = new Set(read.filter((h) => h.hash === want).map((h) => h.root)), shared = places.find((x) => x.key === "shared")?.root;
          let failed = false;
          if (need.length || stale.length) {
            if (!source) { const r = await api(`/api/ui/me/skills/files?id=${encodeURIComponent(id)}`, left(8000)); source = r.status === 200 && Array.isArray(r.json?.files) && r.json.hash === want ? r.json.files : null; }
            if (!source) continue;   // 다음에 다시 받는다
            for (const q of [...need, ...stale]) {
              const h = read.find((x) => x.key === q.key);
              //  링크가 가리키는 폴더와 git 으로 받은 폴더는 다른 도구가 관리한다. 사람이 바꾸기로 골랐을 때만 떼고 설치한다.
              if ((h?.link || h?.git) && use !== "account") { if (h.link && (at.has(shared) || stale.some((x) => same(x.dir, h.dir)))) continue; items[id] = { s: "diff", why: h.link ? "link" : "git" }; failed = true; continue; }
              if (put(q, id, source, !!h && unsaved(h.dir, h.root))) { at.add(q.root); changed = true; } else failed = true;
            }
            for (const h of read) if (h.link && readSkill(h.dir).hash === want) at.add(h.root);
          }
          const last = { ...k?.seen }; for (const h of read) last[h.root] = h.hash; for (const root of at) last[root] = want;
          st.skills[id] = { hash: failed ? k?.hash : want, seen: last, at: [...new Set([...at, ...read.map((h) => h.root)])], known: [...new Set([...(k?.known ?? []), ...at])], t: now(),
            ...(k?.back ? { back: true } : {}), ...(live?.use === "account" && !failed ? { used: true } : {}) };
          if (!failed) items[id] = { s: "ok" }; else items[id] ??= { s: "blocked", why: "write" };
        } catch { items[id] = { s: "blocked", why: "write" }; }
      }
      //  이번에 다루지 못한 것(시간이 모자람 · 받지 못함)은 지난번에 알린 상태를 그대로 둔다.
      for (const [id, v] of Object.entries(st.items ?? {})) if (!items[id] && !st.skills[id]?.off && (local.has(id) || (mine.get(id)?.on && !mine.get(id).deleted_at))) items[id] = v;
      st.items = items;
      for (const id of Object.keys(st.skills)) if (!mine.has(id) && !local.has(id)) delete st.skills[id];
      //  달라진 것이 있거나 하루가 지났을 때만 알린다.
      const key = sha(JSON.stringify([items, host]));
      const used = Object.keys(st.skills).filter((id) => st.skills[id].used);
      if (removed.length || restored.length || used.length || st.sent !== key || now() - (st.sent_at ?? 0) > 86_400_000) {
        //  알리는 동안 끊겨도 폴더에 한 일은 남게 먼저 적는다. 지운 것은 알린 다음에 적는다. 못 알렸으면 다음에 다시 판정한다.
        const gone = removed.map(([id]) => [id, st.skills[id]]);
        for (const [id, k] of removed) st.skills[id] = k;
        saveState(disk);
        const r = await api("/api/ui/me/skills/state", Math.max(REPORT_MS, Math.min(3000, deadline - now())), { machine_id: machineId, host, items, removed: removed.map(([id]) => id), restored, used });
        if (r.status === 200) {
          st.sent = key; st.sent_at = now(); for (const [id, v] of gone) st.skills[id] = v;
          for (const id of used) delete st.skills[id].used;
          for (const id of restored) { if (st.skills[id]?.off) delete st.skills[id]; else delete st.skills[id]?.back; }
        }
      }
      saveState(disk);
      sweepTrash();
      return { changed };
    } finally { try { rmdirSync(LOCK); } catch { /* 이미 없음 */ } }
  }
  /** 이 컴퓨터에서 쓰는 내 스킬. 같은 이름의 팀 스킬보다 먼저다. */
  const ids = (p) => new Set((p?.skills ?? []).filter((s) => s.on && !s.deleted_at).map((s) => s.id));
  return { plan, sync, ids };
}
