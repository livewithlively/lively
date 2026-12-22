// 이 컴퓨터의 격리 실행(#6707) — 작은 리눅스를 켜고 끄는 일, 파일 준비, 폴더 연결, 서버에 상태 알리기를 맡는다.
//  Electron 을 모른다. 로그인, 알림, 절전, 저장 위치는 main.mjs 가 넘긴다. 판단은 guest-policy.mjs, 내려받기는 guest-files.mjs 에 있다.
//
//  지키는 것
//   - 사람이 준비를 허락한 계정에서만 켠다. 계정마다 설정과 디스크가 따로다.
//   - 준비가 끝나지 않았으면 끝났다고 알리지 않는다. 그동안 새 대화는 중앙에서 열린다.
//   - 쓰지 않으면 끈다. 메모리는 끌 때 돌아온다. 세션을 열 일이 생기면 서버가 깨운다.
//   - 폴더를 끊으면 실행기가 먼저 막는다. 게스트가 협조하지 않아도 더는 읽거나 쓸 수 없다.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { rm, statfs } from "node:fs/promises";
import { networkInterfaces, release as osRelease } from "node:os";
import { join } from "node:path";
import { accountKey, failureOf, folderName, guestSize, readinessOf, reasonText, RETRY_REASONS, retryDelay, shouldStop } from "./guest-policy.mjs";
import { doubtRelease, ensureDisk, ensureRelease, haveRelease, pruneReleases } from "./guest-files.mjs";

const TICK_MS = 20_000, REPORT_MS = 60_000, BOOT_MS = 120_000;

/** 실행기와의 줄 단위 통로. 게스트의 답은 번호로, 실행기의 알림은 사건으로 온다. */
export function runnerLink(child, { onEvent = () => {} } = {}) {
  let seq = 0, buffer = "", closed = false;
  const waits = new Map(), hostWaits = [];
  const settleAll = (e) => { closed = true; for (const w of waits.values()) w.no(e); waits.clear(); for (const w of hostWaits.splice(0)) w.no(e); };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buffer += d;
    for (let n; (n = buffer.indexOf("\n")) >= 0;) {
      const line = buffer.slice(0, n); buffer = buffer.slice(n + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.host) {
        const i = hostWaits.findIndex((w) => w.event === m.host.event);
        if (i >= 0) hostWaits.splice(i, 1)[0].ok(m.host);
        onEvent(m.host);
      } else if (m.event) onEvent({ ...m, guest: true });
      else { const w = waits.get(m.id); waits.delete(m.id); if (m.ok) w?.ok(m.data); else w?.no(Error(m.error || "guest-error")); }
    }
  });
  child.stdin.on("error", () => {});
  const exited = new Promise((ok) => { child.once("error", (e) => { settleAll(e); ok({ error: e }); }); child.once("exit", (code) => { settleAll(Error("guest-stopped")); ok({ code }); }); });
  const timed = (start, ms, what) => new Promise((ok, no) => {
    if (closed) return no(Error("guest-stopped"));
    const t = setTimeout(() => { drop(); no(Error(`timeout: ${what}`)); }, ms);
    const drop = start({ ok: (v) => { clearTimeout(t); ok(v); }, no: (e) => { clearTimeout(t); no(e); } });
  });
  return {
    exited,
    send: (o) => { if (!closed) child.stdin.write(JSON.stringify(o) + "\n"); },
    call(op, args = {}, ms = 30_000) { return timed((w) => { const id = ++seq; waits.set(id, w); this.send({ id, op, args }); return () => waits.delete(id); }, ms, op); },
    host(command, event, ms = 20_000) { return timed((w) => { const e = { ...w, event }; hostWaits.push(e); this.send(command); return () => { const i = hostWaits.indexOf(e); if (i >= 0) hostWaits.splice(i, 1); }; }, ms, event); },
    end: () => child.stdin.end(),
    kill: () => child.kill(),
  };
}

/** 실행기를 한 번 불러 답 하나를 받는다(준비 확인, 폴더 확인, 윈도우 기능 켜기). */
export function askRunner(runner, args, input, { ms = 30_000, run = spawn } = {}) {
  return new Promise((ok, no) => {
    const c = run(runner, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let out = ""; const t = setTimeout(() => { c.kill(); no(Error("timeout")); }, ms);
    c.stdout.on("data", (d) => { out += d; }); c.stdin.on("error", () => {});
    c.once("error", (e) => { clearTimeout(t); no(e); });
    c.once("close", () => { clearTimeout(t); try { ok(JSON.parse(out.trim().split("\n").pop()).host); } catch { no(Error("runner-answer")); } });
    c.stdin.end(input === undefined ? "" : JSON.stringify(input) + "\n");
  });
}

/** 이 컴퓨터가 지금 쓰는 IPv4 주소. 게스트가 이 주소들을 늘 막는다. 사내 네트워크를 허용해도 AI가 이 컴퓨터 자체에는 접속하지 못한다. */
export const ownAddresses = (all = networkInterfaces()) =>
  [...new Set(Object.values(all).flat().filter((x) => x && !x.internal && (x.family === "IPv4" || x.family === 4)).map((x) => x.address))].sort().slice(0, 64);

/**
 * @param {{ dir:string, runner:string, release:object|null, api:(method:string,path:string,body?:object)=>Promise<any>, deviceName:()=>string,
 *   hostNode?:()=>string|null, onChange?:()=>void, onFirstReady?:()=>void, log?:(m:string)=>void, platform?:string, arch?:string, run?:Function, request?:Function, now?:()=>number, idleMs?:number, kernel?:string, addresses?:()=>string[], pause?:(ms:number)=>Promise<void> }} o
 */
export function createGuest(o) {
  const { dir, runner, release, api, log = () => {}, onChange = () => {}, onFirstReady = () => {}, platform = process.platform, arch = process.arch, run = spawn, request = fetch, now = Date.now, idleMs, kernel = osRelease(), addresses = ownAddresses, pause = (ms) => new Promise((ok) => setTimeout(ok, ms)) } = o;
  const settingsFile = join(dir, "settings.json"), files = join(dir, "files"), key = `${platform}-${arch === "x64" ? "x64" : arch}`;
  mkdirSync(join(dir, "data"), { recursive: true, mode: 0o700 }); mkdirSync(join(dir, "run"), { recursive: true, mode: 0o700 });
  let settings = {}; try { settings = JSON.parse(readFileSync(settingsFile, "utf8")); } catch { /* 처음이거나 깨졌다. 다시 허락을 받는다 */ }
  if (!/^[0-9a-f]{32}$/.test(settings.device)) settings = { device: randomBytes(16).toString("hex"), tag: 0, accounts: {} };
  const save = () => { const t = `${settingsFile}.tmp`; writeFileSync(t, JSON.stringify(settings, null, 1), { mode: 0o600 }); renameSync(t, settingsFile); };

  let account = null, link = null, starting = null, abort = null, phase = "off";
  let view = { state: "off", reason: "signed-out" }, readiness = null, lastStatus = null, busySince = now(), crashes = [], shares = new Map(), installing = new Set(), reportedAt = 0, asleep = false, tries = 0, retryAt = 0, toldNetwork = null;
  const mine = () => account && (settings.accounts[account.key] ??= { enabled: false, lan: false, folders: [], harnesses: [] });
  function set(state, reason = null, percent) {
    if (view.state === state && view.reason === reason && view.percent === percent) return;
    const quiet = view.state === state && view.reason === reason;   // 진행률만 바뀌었다
    view = { state, reason, ...(percent === undefined ? {} : { percent }) };
    onChange();
    if (!quiet || percent % 5 === 0) void report();
  }
  async function report() {
    const a = mine();
    if (!a?.node) return;
    reportedAt = now();
    try {
      await api("POST", `/api/ui/nodes/${a.node}/guest`, { state: view.state, reason: view.reason, percent: view.percent });
      if (view.reason === "cut") void settle();   // 다시 허용됐다
    }
    catch (e) {
      if (e.status === 403) return void cutOff();
      reportedAt = 0;   // 다음 점검 때 다시 알린다
      if (e.status === 404 && phase === "off") { delete a.node; save(); }
    }
  }

  /** 사람이나 관리자가 이 컴퓨터의 연결을 끊었다. 다시 허용할 때까지 끄고 기다린다(1분마다 다시 묻는다). */
  async function cutOff() {
    if (view.reason === "cut") return;
    abort?.abort(); await halt();
    view = { state: "off", reason: "cut" }; onChange();
  }

  async function check() {
    let raw = null;
    try { raw = await askRunner(runner, ["readiness"], undefined, { run }); } catch (e) { log(`준비 확인: ${e.message}`); }
    const disk = await statfs(dir).then((s) => s.bavail * s.bsize / 2 ** 20, () => undefined);
    const have = release && await haveRelease(files, release.version);
    readiness = { ...readinessOf(raw, { platform, arch, release: kernel, freeDiskMb: have ? undefined : disk }), cpus: raw?.cpus ?? 0, memoryMb: raw?.memoryMb ?? 0 };
    if (readiness.state === "ready" && !release) readiness = { ...readiness, state: "unsupported", reason: "virtualization-unavailable" };
    return readiness;
  }

  // ── 켜기 ──
  function start() {
    starting ??= boot().catch(async (e) => {
      log(`켜기 실패: ${e.stack ?? e}`);
      await halt();
      if (e.status === 403) { await cutOff(); return false; }
      if (account && mine().enabled && !abort?.signal.aborted) {
        const why = failureOf(e);
        if (RETRY_REASONS.includes(why)) retryAt = now() + retryDelay(tries++);   // 컴퓨터를 켠 직후라 네트워크가 아직 붙지 않은 때가 흔하다
        set("off", why);
      }
      return false;
    }).finally(() => { starting = null; });
    return starting;
  }
  async function boot() {
    if (phase === "running") return true;
    const me = account, a = mine();
    if (!me || !a.enabled) return false;
    abort = new AbortController();
    const signal = abort.signal, same = () => { signal.throwIfAborted(); if (account !== me) throw Error("account-changed"); };
    phase = "starting"; set("preparing", "starting");
    const r = await check(); same();
    if (r.state !== "ready") { phase = "off"; set(r.state, r.reason); getAhead(r); return false; }
    const { at, spec } = await prepare(signal); same();
    const data = join("data", `${me.key}.${platform === "win32" ? "qcow2" : "img"}`);
    await ensureDisk(join(dir, data), platform);
    const enrolled = await api("POST", "/api/ui/nodes/guest", { device: settings.device, os: platform, name: o.deviceName(), host_node: o.hostNode?.() ?? undefined }); same();
    a.node = enrolled.node; save();
    set("preparing", "starting");
    const size = guestSize(r), rel = (f) => platform === "win32" ? `files/${spec.version}/${f}` : join(at, f);
    const boot1 = { root: dir, qemu: rel("qemu"), kernel: rel("vmlinuz"), initrd: rel("initrd.img"), system: rel("system.squashfs"), session: rel("session.squashfs"), data: platform === "win32" ? data.replace(/\\/g, "/") : join(dir, data), cpus: size.cpus, memoryMb: size.memoryMb };
    let l;
    for (let i = 0; ; i++) {
      const t = now();
      l = await launch(boot1);
      if (l) break;
      same();
      //  곧바로 끝났다면 앞서 끈 게스트가 아직 디스크를 놓지 않은 것일 수 있다(앱을 껐다 바로 켠 때). 조금 기다렸다 다시 한다.
      if (now() - t <= 15_000 && i < 5) { await pause(4000); same(); continue; }
      //  이 판이 켜지지 않는다. 파일이 상했을 수 있으니 다음에는 다시 확인하고 받는다. 전에 잘 켜지던 판이 남아 있으면 그것으로 켠다.
      await doubtRelease(files, spec);
      if (spec.version === release.version && settings.good !== release.version && await haveRelease(files, settings.good ?? "")) {
        log(`${spec.version} 판이 켜지지 않아 ${settings.good} 판으로 돌아간다`);
        settings.bad = release.version; save(); phase = "off";
        return boot();
      }
      throw Error("start: no-ready");
    }
    same();
    await l.call("clock", { at: now() });
    const net = network(); toldNetwork = JSON.stringify(net);
    await l.call("configure", { slug: enrolled.workspace.slug, workspaceId: enrolled.workspace.id, gateway: me.gateway, nodeId: enrolled.node, nodeToken: enrolled.token, member: enrolled.member,
      image: spec.session, ...net, reserveMb: size.reserveMb, sessionCpus: size.sessionCpus, sessionMemMb: size.sessionMemMb }, 5 * 60_000);
    same();
    await connected(a.node, same);
    phase = "running"; busySince = now(); shares = new Map(); lastStatus = await l.call("status").catch(() => null);
    settings.good = spec.version; tries = 0; save();
    void pruneReleases(files, [spec.version, release.version]);
    await syncNetwork(l);   // 켜는 사이에 사람이 허용을 바꿨을 수 있다
    await syncFolders().catch((e) => log(`폴더 연결: ${e.message}`));
    set("ready");
    if (!a.told) { a.told = true; save(); onFirstReady(); }
    for (const id of a.harnesses) void installHarness(id).catch((e) => log(`${id} 설치: ${e.message}`));
    return true;
  }
  /** 게스트 안의 노드가 서버에 붙을 때까지 기다린다(30초). 파일은 받아도 웹소켓이 막힌 망이 있어, 붙은 것을 서버에 확인한 뒤에만 준비됐다고 한다. online 을 답하지 않는 옛 서버면 지나간다. */
  async function connected(node, same) {
    for (let i = 0; ; i++) {
      const r = await api("POST", `/api/ui/nodes/${node}/guest`, { state: "preparing", reason: "starting" }); same();
      if (r?.online !== false) return;
      if (i >= 60) throw Error("agent-offline");
      await pause(500); same();
    }
  }
  /** 실행기를 띄우고 게스트가 준비됐다고 할 때까지 기다린다. 준비되지 못하고 끝나면 null. */
  async function launch(what) {
    const child = run(runner, [], { cwd: dir, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.stderr?.on("data", (d) => log(`실행기: ${String(d).trim().slice(0, 300)}`));
    let ready; const booted = new Promise((ok) => { ready = ok; });
    const l = runnerLink(child, { onEvent: (e) => { if (e.guest && e.event === "ready") ready(true); else if (e.event === "failed" || e.event === "stopped") log(`실행기 ${e.event}: ${e.reason ?? e.error ?? ""}`); else if (e.guest && e.event === "agent") log(`에이전트 ${e.version}`); } });
    link = l;
    void l.exited.then((x) => ended(l, x));
    l.send(what);
    let timer;
    const up = await Promise.race([booted, l.exited.then(() => false), new Promise((ok) => { timer = setTimeout(ok, BOOT_MS, false); })]);
    clearTimeout(timer);
    if (up) return l;
    if (link === l) { link = null; l.end(); }
    return null;
  }
  /** 켤 판을 고른다. 새 판이 있으면 새 판, 없고 예전에 잘 켜진 판이 있으면 그것으로 바로 켜고 새 판은 뒤에서 받는다. 둘 다 없으면 받을 때까지 기다린다. */
  async function prepare(signal) {
    const fresh = settings.bad !== release.version && await haveRelease(files, release.version);
    const spec = fresh ? release : settings.good ? await haveRelease(files, settings.good) : null;
    if (!fresh && !(spec && settings.bad === release.version)) {   // 켜지지 않던 판은 사람이 다시 시도하거나 앱이 새 판을 가져올 때까지 받지 않는다
      const job = fetchRelease();
      if (spec) job.catch((e) => log(`새 판 받기: ${e.message}`));
      else {
        set("preparing", "download", 0);
        await Promise.race([job, new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true }))]);
      }
    }
    const use = spec ?? release;
    return { at: join(files, use.version), spec: use };
  }
  /** 내려받기는 한 번에 하나다. 화면이 기다리는 중이면 진행률을 보인다. */
  let fetching = null;
  function fetchRelease() {
    if (fetching) return fetching.job;
    const stop = new AbortController();
    const job = ensureRelease({ dir: files, release, signal: stop.signal, request, progress: (p) => { if (phase === "starting" && view.reason === "download") set("preparing", "download", Math.min(99, Math.floor(p * 100))); } });
    fetching = { job, stop };
    job.catch((e) => { e.at ??= "download"; }).finally(() => { fetching = null; });
    return job;
  }
  /** 운영체제의 승인은 받았고 재시작만 남았다. 그동안 받아 두면 다시 시작한 뒤 곧바로 켠다. 끊겨도 이어받는다. */
  function getAhead(r) { if (r.state === "needs-reboot" && !fetching) fetchRelease().catch((e) => log(`미리 받기: ${e.message}`)); }
  const stopFetching = async () => { const f = fetching; f?.stop.abort(Error("stopped")); await f?.job.catch(() => {}); };
  async function halt() {
    const l = link; link = null; phase = "off"; lastStatus = null; shares = new Map();
    if (!l) return;
    l.end();   // 표준 입력을 닫으면 실행기가 게스트를 정리하고 끝난다(15초 뒤에는 강제로 끈다)
    let t; const late = new Promise((ok) => { t = setTimeout(ok, 25_000, "late"); });
    if (await Promise.race([l.exited, late]) === "late") l.kill();
    clearTimeout(t);
  }
  /** 시키지 않았는데 끝났다. 일하던 세션이 있었으면 다시 켜서 이어갈 수 있게 한다. 자꾸 죽으면 멈춘다. */
  function ended(l, x) {
    if (link !== l) return;
    log(`게스트가 끝났다: ${JSON.stringify(x)}`);
    const had = (lastStatus?.sandboxes ?? 0) > 0;
    link = null; lastStatus = null; shares = new Map();
    if (phase !== "running") return;
    phase = "off"; crashes = [...crashes.filter((t) => now() - t < 10 * 60_000), now()];
    if (crashes.length > 2) return set("off", "start-failed");
    set("idle"); if (had) void start();
  }

  // ── 폴더 ──
  let turn = Promise.resolve();
  function syncFolders() {
    const job = turn.then(async () => {
      if (!link) return;
      const a = mine();
      const got = await link.host({ host: "share", shares: a.folders.map((f) => ({ tag: f.tag, path: f.path, write: f.write, identity: f.identity })) }, "shared");
      const next = new Map(a.folders.map((f) => [f.id, got.folders.find((x) => x.tag === f.tag) ?? { ok: false, reason: "folder-unavailable" }]));
      const changed = JSON.stringify([...next].map(([id, s]) => [id, s.ok, s.source])) !== JSON.stringify([...shares].map(([id, s]) => [id, s.ok, s.source]));
      if (changed) {
        const r = await link.call("folders", { folders: a.folders.filter((f) => next.get(f.id).ok).map((f) => ({ name: f.name, source: next.get(f.id).source, write: f.write })) }, 60_000);
        for (const f of a.folders) if (r.failed?.[f.name]) next.set(f.id, { ok: false, reason: "folder-unavailable" });
      }
      // 끊긴 폴더는 다음에 새 이름표로 다시 연다. 같은 이름표를 쓰면 게스트가 옛 연결을 붙들고 있을 수 있다.
      for (const f of a.folders) if (!next.get(f.id).ok) f.tag = `mnt${++settings.tag}`;
      shares = next;
      if (changed) { save(); onChange(); }
    });
    turn = job.catch(() => {});
    return job;
  }
  async function addFolder(path, write) {
    const a = mine();
    if (!a) throw Error("signed-out");
    const r = await askRunner(runner, ["folder"], { path }, { run });
    if (!r.ok) throw Error(r.reason || "folder-unavailable");
    if (a.folders.some((f) => f.identity === r.identity)) throw Error("folder-already");
    if (a.folders.length >= 8) throw Error("too-many-folders");
    const f = { id: randomBytes(6).toString("hex"), tag: `mnt${++settings.tag}`, name: folderName(path, a.folders.map((x) => x.name)), path, write: write === true, identity: r.identity };
    a.folders.push(f); save(); onChange();
    await syncFolders();
    return f.id;
  }
  async function removeFolder(id) {
    const a = mine(); if (!a) return;
    a.folders = a.folders.filter((f) => f.id !== id); save(); onChange();
    await syncFolders();
  }

  // ── AI 도구 ──
  const harnessSpec = (id) => (release?.harnesses ?? []).find((h) => h.id === id);
  async function installHarness(id) {
    const h = harnessSpec(id), a = mine();
    if (!h || !a) throw Error("unknown-harness");
    if (!a.harnesses.includes(id)) { a.harnesses.push(id); save(); }
    if (phase !== "running") { await start(); return; }   // 켜지면 목록에 있는 것을 설치한다
    if (installing.has(id) || lastStatus?.harnesses?.[id] === h.version) return;
    installing.add(id); onChange();
    try {
      await link.call("harness", { id: h.id, version: h.version, files: h.files, links: h.links, bin: h.bin }, 20 * 60_000);
      lastStatus = await link.call("status");
    } finally { installing.delete(id); onChange(); }
  }

  // ── 돌아가는 동안 ──
  /** 세션이 닿아도 되는 곳. 사내 네트워크를 허용했는지와, 늘 막을 이 컴퓨터의 주소다. */
  const network = () => ({ lan: mine().lan === true, hosts: addresses() });
  /** 바뀐 때만 게스트에 알린다. 와이파이를 옮기거나 VPN 을 켜면 주소가 바뀐다. 도는 작업은 멈추지 않는다. */
  async function syncNetwork(l) {
    const net = network(), k = JSON.stringify(net);
    if (k !== toldNetwork) { await l.call("network", net); toldNetwork = k; }
  }
  async function tick() {
    if (now() - reportedAt >= REPORT_MS) void report();
    if (phase === "off" && !starting && !asleep && view.state === "off" && RETRY_REASONS.includes(view.reason) && mine()?.enabled && now() >= retryAt) return void start();
    if (phase !== "running" || starting || asleep) return;
    const l = link;
    try {
      const s = await l.call("status", {}, 15_000);
      if (link !== l) return;
      lastStatus = s;
      if (Math.abs(s.at - now()) > 1000) await l.call("clock", { at: now() });
      if (waiting && !s.sandboxes && !installing.size) { const to = waiting; await setAccount(to); return; }
      if (s.sandboxes > 0 || installing.size) busySince = now();
      else if (shouldStop({ sandboxes: s.sandboxes, busySince, now: now(), idleMs })) { await halt(); set("idle"); return; }
      await syncNetwork(l);
      await syncFolders();
      onChange();
    } catch (e) { log(`상태 확인: ${e.message}`); }
  }
  const timer = setInterval(() => void tick(), TICK_MS); timer.unref?.();

  /** 창이 보는 워크스페이스를 따라간다. 다른 워크스페이스의 작업이 돌고 있으면 그것이 끝난 다음에 옮긴다. force 는 로그아웃이다(바로 끈다). */
  let waiting = null;
  async function setAccount(next, { force = false } = {}) {
    const to = next?.gateway && next?.member ? { gateway: next.gateway, member: next.member, key: accountKey(next.gateway, next.member) } : null;
    waiting = null;
    if (to?.key === account?.key) return;
    if (!force && account && (starting || (lastStatus?.sandboxes ?? 0) > 0)) { waiting = to; return; }
    if (account && mine().node) { view = { state: "off", reason: "signed-out" }; await report(); }
    abort?.abort(); await halt();
    account = to; crashes = [];
    if (!account) return set("off", "signed-out");
    await settle();
  }
  /** 켜지 않은 채로 지금 형편을 정한다. */
  async function settle() {
    const r = await check();
    if (r.state === "unsupported") return set(r.state, r.reason);
    if (!mine().enabled) return set("needs-consent", r.state === "needs-consent" ? r.reason : "not-enabled");
    if (r.state !== "ready") { set(r.state, r.reason); return getAhead(r); }
    //  준비를 허락한 기기다. 한 번 켜 본 적이 있고 필요한 판이 있으면 쉬는 상태로 둔다. 아니면 이어서 준비한다(재시작이나 앱 업데이트 뒤가 여기다).
    //  파일만 있는 것은 준비된 것이 아니다. 재시작을 기다리는 동안 미리 받아 두기 때문이다.
    if (!mine().node) return void start();
    if (await haveRelease(files, release.version)) return set("idle");
    if (settings.good && await haveRelease(files, settings.good)) {
      set("idle");
      if (settings.bad !== release.version) fetchRelease().catch((e) => log(`새 판 받기: ${e.message}`));
      return;
    }
    void start();
  }

  return {
    setAccount, tick, addFolder, removeFolder, installHarness,
    wake: () => (asleep ? Promise.resolve(false) : (busySince = now(), start())),
    check: settle,
    async enable(harnesses = []) {
      const a = mine(); if (!a) throw Error("signed-out");
      delete settings.bad; crashes = [];   // 사람이 다시 해 보라고 했다
      a.enabled = true; for (const id of harnesses) if (harnessSpec(id) && !a.harnesses.includes(id)) a.harnesses.push(id);
      save(); return start();
    },
    async disable() { const a = mine(); if (!a) return; a.enabled = false; save(); abort?.abort(); await stopFetching(); await halt(); set("off", "disabled"); },
    /** 이 계정의 디스크까지 지운다. 다른 계정이 쓰지 않으면 받은 파일도 지운다. */
    async remove() {
      const a = mine(); if (!a) return;
      const node = a.node;
      abort?.abort(); await stopFetching(); await halt();
      await rm(join(dir, "data", `${account.key}.${platform === "win32" ? "qcow2" : "img"}`), { force: true });
      delete settings.accounts[account.key];
      if (!Object.values(settings.accounts).some((x) => x.enabled)) { await pruneReleases(files, []); delete settings.good; }
      save();
      if (node) await api("DELETE", `/api/ui/nodes/${node}`).catch((e) => log(`노드 지우기: ${e.message}`));
      set("needs-consent", "not-enabled"); onChange();
    },
    async setLan(on) {
      const a = mine(); if (!a || a.lan === (on === true)) return;
      a.lan = on === true; save();
      //  켜는 중이면 다 켠 다음에 맞춘다(boot). 게스트가 답하지 않으면 다시 켜서라도 거둔다.
      if (phase === "running") await syncNetwork(link).catch(async (e) => { log(`네트워크 설정: ${e.message}`); await halt(); await start(); });
    },
    async requestPlatform() {
      const r = await askRunner(runner, ["request-platform"], undefined, { run, ms: 15 * 60_000 });
      await settle();
      return r.state;
    },
    async suspend() { asleep = true; if (phase === "running") await link.call("suspend", {}, 4000).catch((e) => log(`절전: ${e.message}`)); if (mine()?.node && view.state === "ready") { view = { state: "off", reason: "sleeping" }; await report(); } },
    async resume() {
      asleep = false;
      if (phase !== "running") return account ? settle() : undefined;
      await syncNetwork(link).catch((e) => log(`네트워크 설정: ${e.message}`));   // 통신을 열기 전에. 잠든 사이 다른 곳으로 옮겼을 수 있다
      try { await link.call("resume", { at: now() }, 40_000); set("ready"); }
      catch (e) { log(`복귀: ${e.message}`); await halt(); await start(); }
    },
    async quit() { clearInterval(timer); abort?.abort(); void stopFetching(); const a = mine(); if (a?.node && a.enabled) { view = { state: "off", reason: "quit" }; await Promise.race([report(), new Promise((ok) => setTimeout(ok, 1500))]); }
      account = null; const l = link; link = null; phase = "off"; l?.end();   // 표준 입력이 닫히면 실행기가 게스트를 끄고 스스로 끝난다. 앱은 기다리지 않는다
      if (l) await Promise.race([l.exited, new Promise((ok) => setTimeout(ok, 1500))]); },
    account: () => account && { gateway: account.gateway, member: account.member },
    running: () => phase !== "off", sessions: () => lastStatus?.sandboxes ?? 0, node: () => mine()?.node ?? null,
    /** 화면에 보일 값. 파일 경로와 토큰은 넣지 않는다. */
    state() {
      const a = mine();
      return { state: view.state, reason: view.reason, text: reasonText(view.reason), percent: view.percent ?? null, enabled: !!a?.enabled, lan: !!a?.lan, sessions: lastStatus?.sandboxes ?? 0,
        bytes: release?.bytes ?? 0, notices: release ? new URL("NOTICES.txt", release.base).href : null, node: a?.node ?? null, size: readiness ? guestSize(readiness) : null,
        folders: (a?.folders ?? []).map((f) => ({ id: f.id, name: f.name, write: f.write, ok: phase !== "running" || shares.get(f.id)?.ok !== false, reason: shares.get(f.id)?.reason ?? null })),
        harnesses: (release?.harnesses ?? []).map((h) => ({ id: h.id, name: h.name, vendor: h.vendor, bytes: h.bytes, version: h.version, wanted: !!a?.harnesses.includes(h.id), installing: installing.has(h.id) })) };
    },
  };
}
