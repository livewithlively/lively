// 이 컴퓨터의 격리 실행(#6707) — 작은 리눅스를 켜고 끄는 일, 파일 준비, 폴더 연결, 서버에 상태 알리기를 맡는다.
//  Electron 을 모른다. 로그인, 알림, 절전, 저장 위치는 main.mjs 가 넘긴다. 판단은 guest-policy.mjs, 내려받기는 guest-files.mjs 에 있다.
//
//  지키는 것
//   - 사람이 준비를 허락한 계정에서만 켠다. 계정마다 설정과 디스크가 따로다.
//   - 준비가 끝나지 않았으면 끝났다고 알리지 않는다. 그동안 새 대화는 중앙에서 열린다.
//   - 실행 중에 빈 메모리를 돌려주고 쓰지 않으면 끈다. 세션을 열 일이 생기면 서버가 깨운다.
//   - 폴더를 끊으면 실행기가 먼저 막는다. 게스트가 협조하지 않아도 더는 읽거나 쓸 수 없다.
//   - 앱이 업데이트로 다시 시작하거나 오류로 꺼져도 도는 세션을 끊지 않는다(#6922). 실행기가 LINGER_S 동안 켜 둔 채 기다리고, 새로 뜬 앱이 다시 붙는다(rejoin).
import { memoryReclaimer, readHostMemory, startupMemoryMb } from "./guest-memory.mjs";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { realpath, rm, statfs } from "node:fs/promises";
import { networkInterfaces, release as osRelease } from "node:os";
import { join } from "node:path";
import { accountKey, failureOf, folderName, guestMemory, guestSize, readinessOf, reasonText, RETRY_REASONS, retryDelay, serverHere, shouldStop, smallerMemory } from "./guest-policy.mjs";
import { doubtRelease, ensureDisk, ensureRelease, haveRelease, pruneReleases } from "./guest-files.mjs";

const TICK_MS = 20_000, REPORT_MS = 60_000, BOOT_MS = 120_000;
/** 앱이 떠난 뒤 실행기가 가상 머신을 켜 둔 채 기다리는 시간(초). 느린 컴퓨터의 업데이트가 끝나고도 남게 잡는다. 지나면 스스로 끈다. 돌볼 앱 없이 메모리를 쥐고 있지 않게 한다. */
const LINGER_S = 600;

/** 실행기와의 줄 단위 통로. 게스트의 답은 번호로, 실행기의 알림은 사건으로 온다. */
export function runnerLink(child, { onEvent = () => {} } = {}) {
  let seq = Math.floor(Math.random() * 1e9), buffer = "", closed = false;   // 앞의 앱이 물은 것의 늦은 답을 이 앱의 답으로 읽지 않게 번호를 겹치지 않는다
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
    exited, heard: new Promise((ok) => { child.stdout.once("close", ok); }),
    send: (o) => { if (!closed) child.stdin.write(JSON.stringify(o) + "\n"); },
    call(op, args = {}, ms = 30_000) { return timed((w) => { const id = ++seq; waits.set(id, w); this.send({ id, op, args }); return () => waits.delete(id); }, ms, op); },
    host(command, event, ms = 20_000) { return timed((w) => { const e = { ...w, event }; hostWaits.push(e); this.send(command); return () => { const i = hostWaits.indexOf(e); if (i >= 0) hostWaits.splice(i, 1); }; }, ms, event); },
    /** 게스트를 켜 둔 채 떠난다. 실행기가 다음 앱을 기다린다. */
    leave: () => child.stdin.end(),
    kill: () => child.kill(),
  };
}

/**
 * 앞의 앱이 켠 가상 머신과의 통로(#6922). 잇는 프로세스만 끝나면 다시 잇는다. 그 사이에 보낸 말은 이은 다음에 가므로 쓰는 쪽은 끊긴 것을 모른다.
 *  붙을 곳이 없어졌을 때 비로소 끝난 것이다(exited). 통로가 끊긴 것을 꺼진 것으로 다루면 서버가 그 안의 세션을 끝난 것으로 적는다.
 *  open 은 한 번 붙어 { link, hello } 를 준다. 켜져 있는 것이 없으면 null 이고, 붙는 프로세스를 띄우지 못했거나 답이 없으면(silent) 던진다.
 *  던진 것은 꺼졌다는 뜻이 아니라서 몇 번 더 해 본다. 처음 붙을 때 답이 없는 것은 바로 던진다. 부른 쪽이 나중에 다시 한다.
 */
export async function steadyLink(open, { pause = (ms) => new Promise((ok) => setTimeout(ok, ms)) } = {}) {
  let left = false;
  const attempt = async (tries, patient) => { for (let i = 1; ; i++) { try { return await open(); } catch (e) { if (left || i >= tries || (e.silent && !patient)) throw e; } await pause(1000); } };
  const first = await attempt(5, false); if (!first) return null;
  let at = first.link, next = null, end; const exited = new Promise((ok) => { end = ok; });
  const ready = async () => { await next; return at; };
  const within = (ms, what, job) => { let t; return Promise.race([job, new Promise((_, no) => { t = setTimeout(() => no(Error(`timeout: ${what}`)), ms); })]).finally(() => clearTimeout(t)); };
  const kill = () => { at.kill(); try { process.kill(first.hello.pid); } catch { /* 벌써 끝났다 */ } };
  const again = () => attempt(10, true).catch(() => { if (!left) kill(); return null; });   // 끝내 잇지 못했다. 돌볼 수 없는 가상 머신을 남기지 않는다. 꺼졌다고 할 것이므로 정말 끈다
  const watch = () => void at.exited.then(async (x) => {
    const got = left ? null : await (next = again()); next = null;
    if (got) { at = got.link; if (!left) return watch(); at.leave(); }
    end(x);
  });
  watch();
  return { hello: first.hello, link: {
    stays: true, exited, get heard() { return at.heard; }, get cut() { return !!next; },   // cut 은 지금 끊겨 있어 말이 가지 못한다는 뜻이다
    send: (o) => { if (next) void ready().then((l) => l.send(o)); else at.send(o); },
    call: (op, args, ms = 30_000) => (next ? within(ms, op, ready().then((l) => l.call(op, args, ms))) : at.call(op, args, ms)),
    host: (command, event, ms = 20_000) => (next ? within(ms, event, ready().then((l) => l.host(command, event, ms))) : at.host(command, event, ms)),
    leave: () => { left = true; at.leave(); },
    kill,
  } };
}

/** 실행기를 한 번 불러 답 하나를 받는다(준비 확인, 폴더 확인, 윈도우 기능 켜기). */
export function askRunner(runner, args, input, { ms = 30_000, run = spawn, signal } = {}) {
  return new Promise((ok, no) => {
    if (signal?.aborted) return no(signal.reason);
    const c = run(runner, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let out = ""; const stop = (e) => { c.kill(); no(e); }, t = setTimeout(stop, ms, Error("timeout")), quit = () => { clearTimeout(t); stop(signal.reason); };
    signal?.addEventListener("abort", quit, { once: true });
    c.stdout.on("data", (d) => { out += d; }); c.stdin.on("error", () => {});
    c.once("error", (e) => { clearTimeout(t); no(e); });
    c.once("close", () => { clearTimeout(t); signal?.removeEventListener("abort", quit); try { ok(JSON.parse(out.trim().split("\n").pop()).host); } catch { no(Error("runner-answer")); } });
    c.stdin.end(input === undefined ? "" : JSON.stringify(input) + "\n");
  });
}

const freeDiskMb = (dir) => statfs(dir).then((s) => s.bavail * s.bsize / 2 ** 20, () => undefined);
/** 이 컴퓨터가 지금 쓰는 IPv4 주소. 게스트가 이 주소들을 늘 막는다. 사내 네트워크를 허용해도 AI가 이 컴퓨터 자체에는 접속하지 못한다. */
export const ownAddresses = (all = networkInterfaces()) =>
  [...new Set(Object.values(all).flat().filter((x) => x && !x.internal && (x.family === "IPv4" || x.family === 4)).map((x) => x.address))].sort().slice(0, 64);

/**
 * @param {{ dir:string, runner:string, sandbox?:string|null, release:object|null, api:(method:string,path:string,body?:object)=>Promise<any>, deviceName:()=>string,
 *   stays?:boolean, hostNode?:()=>string|null, onChange?:()=>void, onFirstReady?:()=>void, onRestart?:()=>void, log?:(m:string)=>void, platform?:string, arch?:string, run?:Function, request?:Function, now?:()=>number, diskFree?:(dir:string)=>Promise<number|undefined>, idleMs?:number, hostMemory?:Function, kernel?:string, edition?:string, addresses?:()=>string[], pause?:(ms:number)=>Promise<void> }} o
 */
export function createGuest(o) {
  const { dir, runner, stays = true, sandbox = null, release, api, log = () => {}, onChange = () => {}, onFirstReady = () => {}, onRestart = () => {}, platform = process.platform, arch = process.arch, run = spawn, request = fetch, now = Date.now, idleMs, kernel = osRelease(), diskFree = freeDiskMb, edition = "", addresses = ownAddresses, pause = (ms) => new Promise((ok) => setTimeout(ok, ms)) } = o;
  const settingsFile = join(dir, "settings.json"), files = join(dir, "files"), key = `${platform}-${arch === "x64" ? "x64" : arch}`;
  mkdirSync(join(dir, "data"), { recursive: true, mode: 0o700 }); mkdirSync(join(dir, "run"), { recursive: true, mode: 0o700 });
  let settings = {}; try { settings = JSON.parse(readFileSync(settingsFile, "utf8")); } catch { /* 처음이거나 깨졌다. 다시 허락을 받는다 */ }
  if (!/^[0-9a-f]{32}$/.test(settings.device)) settings = { device: randomBytes(16).toString("hex"), tag: 0, accounts: {} };
  //  켜지지 않은 판은 앱의 버전과 함께 적는다. 앱이 새로워지면 실행기가 고쳐졌을 수 있으니 그 판을 한 번 더 해 본다.
  const trial = release && (edition ? `${release.version}@${edition}` : release.version);
  const save = () => { const t = `${settingsFile}.tmp`; writeFileSync(t, JSON.stringify(settings, null, 1), { mode: 0o600 }); renameSync(t, settingsFile); };

  let account = null, link = null, starting = null, abort = null, phase = "off";
  let over = false;   // 앱이 끝나는 중이다. 이제 맡지도 켜지도 알리지도 않는다. 꺼졌다고 알린 다음에 쉬는 중이라고 하면 서버가 없는 앱을 기다린다
  let view = { state: "off", reason: "signed-out" }, readiness = null, lastStatus = null, busySince = now(), crashes = [], shares = new Map(), installing = new Set(), reportedAt = 0, asleep = false, tries = 0, retryAt = 0, toldNetwork = null, current = null, mute = 0, offline = 0, toolTries = {};
  const mine = () => account && (settings.accounts[account.key] ??= { enabled: false, lan: false, folders: [], harnesses: [] });
  function set(state, reason = null, percent) {
    if (over) return;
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
      const r = await api("POST", `/api/ui/nodes/${a.node}/guest`, { state: view.state, reason: view.reason, percent: view.percent });
      if (view.reason === "cut") void settle();   // 다시 허용됐다
      offline = r?.online === false && view.state === "ready" ? offline + 1 : 0;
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

  let kept = false;   // 이 판을 이미 받아 두었다. 같은 컴퓨터의 다른 계정이 먼저 준비했으면 또 받지 않는다
  async function check() {
    let raw = null;
    try { raw = await askRunner(runner, ["readiness"], undefined, { run }); } catch (e) { log(`준비 확인: ${e.message}`); }
    const disk = await diskFree(dir);
    kept = !!release && !!await haveRelease(files, release.version);
    const have = kept || release && settings.good && await haveRelease(files, settings.good);
    readiness = { ...readinessOf(raw, { platform, arch, release: kernel, freeDiskMb: have ? undefined : disk }), cpus: raw?.cpus ?? 0, memoryMb: raw?.memoryMb ?? 0 };
    if (readiness.state === "ready" && !release) readiness = { ...readiness, state: "unsupported", reason: "virtualization-unavailable" };
    if (readiness.state !== "unsupported" && serverHere(account?.gateway)) readiness = { ...readiness, state: "unsupported", reason: "server-here" };
    return readiness;
  }

  // 운영체제에 물을 수 없으면 원래 크기와 유휴 시간을 지킨다. 실패를 메모리 부족으로 보지 않는다.
  const measureMemory = o.hostMemory ?? readHostMemory;
  async function hostMemory() {
    try { return await measureMemory(); } catch { return null; }
  }
  let idleStopping = null, protectUntil = 0;
  function protectStartup() {
    busySince = now();
    protectUntil = busySince + 60_000;   // 세션을 열려고 깨웠다. 서버가 첫 작업을 붙일 시간을 준다.
  }

  // ── 켜기 ──
  function start() {
    if (over) return Promise.resolve(false);
    if (idleStopping) {
      const me = account;
      return idleStopping.then(() => account === me && !asleep && !over && wanted() && start());
    }
    starting ??= boot().catch(async (e) => {
      log(`켜기 실패: ${e.stack ?? e}`);
      await halt();
      if (e.status === 403) { await cutOff(); return false; }
      if (account && wanted() && !abort?.signal.aborted) {
        const why = failureOf(e);
        if (RETRY_REASONS.includes(why)) retryAt = now() + retryDelay(tries++);   // 컴퓨터를 켠 직후라 네트워크가 아직 붙지 않은 때가 흔하다
        set("off", why);
      }
      return false;
    }).finally(() => { starting = null; });
    return starting;
  }
  /** 켜는 길에서 부르는 서버. 답을 받지 못했으면 표시해 둔다. 네트워크나 서버의 일이라 게스트의 판을 탓하지 않는다. */
  const ask = (method, path, body) => api(method, path, body).catch((e) => { throw e.status ? e : Object.assign(Error(e.message, { cause: e }), { at: "server" }); });
  /** 사람이 준비를 허락했고 끄지 않았다. */
  const wanted = () => { const a = mine(); return !!a?.enabled && !a.off; };
  /** avoid 는 방금 켜지지 않은 새 판이다. 쓰던 판으로 켜 보고, 그것이 켜지면 새 판의 잘못으로 적는다. 둘 다 안 되면 판의 잘못이 아니다. */
  async function boot(avoid = null) {
    if (phase === "running") return true;
    const me = account, a = mine();
    if (!me || !wanted()) return false;
    abort = new AbortController();
    const signal = abort.signal, same = () => { signal.throwIfAborted(); if (account !== me) throw Error("account-changed"); };
    phase = "starting"; set("preparing", "starting");
    const r = await check(); same();
    if (r.state !== "ready") { phase = "off"; set(r.state, r.reason); getAhead(r); return false; }
    if (await rejoin()) { same(); return true; }
    const { at, spec } = await prepare(signal, avoid); same();
    try {
      await bring(me, a, r, at, spec, same);
      await syncNetwork(link);   // 켜는 사이에 사람이 허용을 바꿨을 수 있다
    } catch (e) {
      same();
      if (e.status || e.at === "server" || e.at === "disk") throw e;   // 서버가 거절했거나 답이 없다. 또는 디스크가 상했다. 어느 판으로 켜도 같다
      await halt();
      //  앱이 먼저 새로워져, 있던 판이 이 앱의 명령을 모른다. 그 판은 더 쓸 수 없다. 새 판을 다 받을 때까지 기다렸다 켠다.
      if (e.message === "unknown-op" && spec.version !== release.version && !avoid) {
        log(`${spec.version} 판이 이 앱의 명령을 모른다. 새 판을 받아 켠다`);
        delete settings.good; save(); return boot();
      }
      //  파일이 상했을 수 있으니 다음에는 다시 확인하고 받는다. 서버에 붙지 못한 것은 파일의 잘못이 아니다.
      if (failureOf(e) === "start-failed") await doubtRelease(files, spec).catch((x) => log(`판 확인: ${x.message}`));
      if (spec.version !== release.version || settings.good === release.version || !await haveRelease(files, settings.good ?? "")) throw e;
      log(`${spec.version} 판이 켜지지 않아 ${settings.good} 판으로 해 본다: ${e.message}`);
      return boot(release.version);
    }
    settings.good = spec.version; if (avoid) settings.bad = trial; save();
    void pruneReleases(files, [spec.version, release.version]);
    await syncFolders().catch((e) => log(`폴더 연결: ${e.message}`)); same();
    //  AI 도구가 하나도 없으면 할 수 있는 일이 없다. 설치한 다음에만 준비됐다고 한다. 하나라도 되면 나머지는 켜 둔 채로 다시 해 본다(tick).
    const lack = missing();
    if (lack.length) {
      set("preparing", "harness");
      await Promise.all(lack.map((id) => installHarness(id).catch((e) => log(`${id} 설치: ${e.message}`)))); same();
      if (missing().length === a.harnesses.length) throw Object.assign(Error("AI 도구를 하나도 설치하지 못했다"), { at: "download" });
    }
    tries = 0; protectStartup(); set("ready");
    if (!a.told) { a.told = true; save(); onFirstReady(); }
    return true;
  }
  /** 서버에 이 기기를 등록하고 게스트에 줄 설정을 만든다. 토큰은 부를 때마다 새로 나온다. */
  async function enroll(me, a, spec, size) {
    const e = await ask("POST", "/api/ui/nodes/guest", { device: settings.device, os: platform, name: o.deviceName(), host_node: o.hostNode?.() ?? undefined });
    if (account !== me) throw Error("account-changed");
    a.node = e.node; save();
    return { slug: e.workspace.slug, workspaceId: e.workspace.id, gateway: me.gateway, nodeId: e.node, nodeToken: e.token, member: e.member,
      image: spec.session, reserveMb: size.reserveMb, sessionCpus: size.sessionCpus, sessionMemMb: size.sessionMemMb };
  }
  /** 이 판을 띄워 설정하고, 게스트의 노드가 서버에 붙는 데까지. */
  async function bring(me, a, r, at, spec, same) {
    const data = join("data", `${me.key}.${platform === "win32" ? "qcow2" : "img"}`);
    await ensureDisk(join(dir, data), platform);
    const size = guestSize(r, settings.memoryGb), rel = (f) => platform === "win32" ? `files/${spec.version}/${f}` : join(at, f);
    const requestedMb = size.memoryMb;
    if (!settings.memoryGb) {
      const mb = startupMemoryMb(size.memoryMb, await hostMemory()); same();
      if (mb < size.memoryMb) log(`메모리 여유가 적어 이번에는 ${mb}MB로 켠다(기본 ${size.memoryMb}MB)`);
      size.memoryMb = mb;
    }
    const config = await enroll(me, a, spec, size); same();
    set("preparing", "starting");
    //  linger 와 app 은 앱이 떠난 다음의 일이다. 새로 뜬 앱이 무엇이 도는지 실행기에 물으면 app 을 그대로 돌려받는다. 토큰은 여기에 싣지 않는다.
    const boot1 = { root: dir, qemu: rel("qemu"), kernel: rel("vmlinuz"), initrd: rel("initrd.img"), system: rel("system.squashfs"), session: rel("session.squashfs"), data: platform === "win32" ? data.replace(/\\/g, "/") : join(dir, data), cpus: size.cpus, memoryMb: size.memoryMb, ...(sandbox ? { sandbox } : {}),
      ...(stays ? { linger: LINGER_S } : {}), app: { gateway: me.gateway, member: me.member, version: spec.version } };
    let l;
    for (let i = 0; ; i++) {
      const t = now(); refused = "";
      // 업데이트로 다시 붙을 때도 자동으로 줄인 크기와 사람이 바꾼 설정을 구별한다.
      if (boot1.app && boot1.memoryMb < requestedMb) boot1.app.reducedFromMb = requestedMb;
      l = await launch(boot1); same();
      if (l) break;
      //  윈도우는 켤 때 가상 머신의 메모리를 전부 잡는다. 다른 프로그램이 많이 쓰고 있어 잡지 못했으면 줄여서 켠다(#6824).
      const less = /guest memory/i.test(refused) && smallerMemory(boot1.memoryMb);
      if (less) { log(`메모리 ${boot1.memoryMb}MB를 잡지 못해 ${less}MB로 켠다`); boot1.memoryMb = less; continue; }
      //  곧바로 끝났다면 앞서 끈 게스트가 아직 디스크를 놓지 않은 것일 수 있다(앱을 껐다 바로 켠 때). 조금 기다렸다 다시 한다.
      if (now() - t > 15_000 || i >= 5) throw Error("start: no-ready");
      await pause(4000); same();
    }
    current = { spec, memoryMb: boot1.memoryMb, reducedFromMb: boot1.app?.reducedFromMb, config };
    await l.call("clock", { at: now() });
    await configure(l); same();
    await connected(a.node, same);
    phase = "running"; shares = new Map(); mute = 0; offline = 0; toolTries = {};
    lastStatus = await l.call("status").catch(() => null); keepTools();
  }
  async function configure(l) {
    current.config ??= await enroll(account, mine(), current.spec, guestSize(readiness, settings.memoryGb));   // 앞의 앱이 켠 것에 다시 붙었으면 토큰을 모른다
    const net = network(); toldNetwork = JSON.stringify(net);
    await l.call("configure", { ...current.config, ...net }, 5 * 60_000);
  }
  /** 게스트 안의 노드가 서버에 붙을 때까지 기다린다(30초). 파일은 받아도 웹소켓이 막힌 망이 있어, 붙은 것을 서버에 확인한 뒤에만 준비됐다고 한다. online 을 답하지 않는 옛 서버면 지나간다.
   *  게스트는 이미 떠 있다. 묻는 말이 잠깐 막혔다고 끄지 않고 세 번까지 다시 묻는다. */
  async function connected(node, same) {
    for (let i = 0, missed = 0; ; i++) {
      const r = await ask("POST", `/api/ui/nodes/${node}/guest`, { state: "preparing", reason: "starting" }).catch((e) => { if (e.status && e.status < 500 || ++missed > 3) throw e; return { online: false }; }); same();
      if (r?.online !== false) return;
      if (i >= 60) throw Error("agent-offline");
      await pause(500); same();
    }
  }
  /** 실행기를 띄우고 게스트가 준비됐다고 할 때까지 기다린다. 준비되지 못하고 끝나면 null 이고, 실행기가 말한 까닭은 refused 에 남는다. */
  let refused = "";
  async function launch(what) {
    //  떼어 놓고 띄운다(detached). 윈도우에서는 앱이 끝나면 그 자식도 함께 끝난다.
    const child = run(runner, [], { cwd: dir, detached: true, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.stderr?.on("data", (d) => log(`실행기: ${String(d).trim().slice(0, 300)}`));
    let ready; const booted = new Promise((ok) => { ready = ok; });
    const l = runnerLink(child, { onEvent: (e) => {
      if (e.guest && e.event === "ready") return ready(true);
      if (e.guest && e.event === "failed") return ready({ failed: e.reason });
      if (!e.guest && e.event === "started") {
        l.stays = e.stays === true;
        if (e.reclaim === true) l.reclaim = memoryReclaimer(what.memoryMb);
      }
      hear(e);
    } });
    link = l;
    void l.exited.then((x) => ended(l, x));
    l.send(what);
    let timer;
    const up = await Promise.race([booted, l.exited.then(() => false), new Promise((ok) => { timer = setTimeout(ok, BOOT_MS, false); })]);
    clearTimeout(timer);
    if (up === true) return l;
    if (link === l) link = null;
    await stop(l);   // 아직 도는 게스트의 파일은 지우거나 바꿀 수 없다. 다 끝난 다음에 돌아간다
    if (up) throw Object.assign(Error(`guest: ${up.failed}`), { at: "disk" });
    return null;
  }
  const hear = (e) => { if (e.event === "failed" || e.event === "stopped") log(`실행기 ${e.event}: ${refused = String(e.reason ?? e.error ?? "")}`); else if (e.guest && e.event === "agent") log(`에이전트 ${e.version}`); };
  /**
   * 켜져 있는 실행기에 붙어 무엇이 도는지 묻는다. 넉넉히 기다린다. 업데이트 직후에는 백신이 새 파일을 살피느라 늦다.
   *  켜져 있는 것이 없으면 붙는 프로세스가 곧바로 1 로 끝난다. 그때만 null 이다. 답이 없으면(silent) 켜져 있는데 바쁜 것이고, 그 밖에는 붙는 프로세스를 띄우지 못했거나 누가 끈 것이라 알 수 없다.
   */
  async function openAttached() {
    let l = null;
    try { l = runnerLink(run(runner, ["attach"], { cwd: dir, stdio: ["pipe", "pipe", "ignore"], windowsHide: true }), { onEvent: hear }); return { link: l, hello: await l.host({ host: "hello" }, "hello", 30_000) }; }
    catch (e) {
      l?.kill(); if (/^timeout/.test(e.message)) throw Object.assign(Error("켜져 있는 실행기가 답하지 않는다"), { silent: true });
      if (l && (await l.exited).code === 1) return null;
      throw e;
    }
  }
  /**
   * 앞의 앱이 켜 둔 가상 머신이 있으면 다시 붙는다(#6922). 앱을 업데이트했거나, 앱이 오류로 꺼졌다가 다시 뜬 때다. 도는 세션은 앱이 없던 것을 모른다.
   *  그 가상 머신의 계정을 따라간다. 맡을 수 없는 것이면(설정을 마치지 못했거나, 그 계정에서 껐거나, 다른 계정으로 켜려는 참이면) 끄고 false 를 준다.
   *  켜져 있는데 답이 없으면 던진다. 없는 것으로 치면 하나를 더 켜게 된다.
   */
  async function rejoin() {
    if (!Object.values(settings.accounts).some((x) => x.node)) return false;   // 켠 적이 없는 컴퓨터다
    //  붙는 프로세스를 띄우지도 못하는 컴퓨터(보안 프로그램이 막았다)에서는 가상 머신도 켤 수 없다. 켜져 있는 것이 없는 것으로 보고, 왜 쓸 수 없는지는 준비 확인(check)이 말한다.
    const me = account, got = await steadyLink(openAttached, { pause }).catch((e) => { if (e.silent) throw e; log(`다시 붙기: ${e.message}`); return null; }); if (!got) return false;
    const { link: l, hello } = got;
    if (hello.reclaim === true) l.reclaim = memoryReclaimer(hello.spec?.memoryMb);
    if (!readiness) await check();
    const { gateway, member, version } = hello.spec?.app ?? {}, key = gateway && member && accountKey(gateway, member), a = settings.accounts[key], spec = a && await haveRelease(files, version);
    const s = await l.call("status").catch((e) => { log(`다시 붙은 뒤 상태 확인: ${e.message}`); return null; });   // 바빠서 답이 늦은 것은 tick 이 가린다
    if (account !== me || (me && me.key !== key) || !spec || !a.node || !a.enabled || a.off || s?.configured === false) { log("켜져 있던 가상 머신을 맡을 수 없어 끈다"); await stop(l); return false; }
    account ??= { gateway, member, key }; link = l; phase = "running"; void l.exited.then((x) => ended(l, x));
    current = { spec, memoryMb: hello.spec.memoryMb, reducedFromMb: hello.spec.app.reducedFromMb, config: null };
    lastStatus = { ...s, sandboxes: s?.sandboxes ?? 1 };   // 세지 못했으면 도는 것으로 친다. 없다고 치면 앱을 종료할 때 도는 세션까지 꺼진다
    shares = new Map(); toldNetwork = null; mute = 0; offline = 0; toolTries = {}; tries = 0; if (s) keepTools();
    log(`켜져 있던 가상 머신에 다시 붙었다: ${version}, 세션 ${s?.sandboxes ?? "?"}개`);
    await syncNetwork(l).catch((e) => log(`네트워크 설정: ${e.message}`)); await syncFolders().catch((e) => log(`폴더 연결: ${e.message}`));
    if (link !== l) return false;
    protectStartup(); set("ready"); if (s?.network === "closed") void tick();   // 앞의 앱이 세션의 통신을 막아 둔 채 떠났다(잠들었다 깨는 참이었다). tick 이 연다
    if (release && version !== release.version && settings.bad !== trial && !await haveRelease(files, release.version)) fetchRelease().catch((e) => log(`새 판 받기: ${e.message}`));   // 앱이 새로워졌다. 다음에 켤 때 새 판을 쓴다
    return true;
  }
  /** 잠들기 전에 막은 세션의 통신을 연다. 게스트가 세션마다 실행권을 확인하고 연다. 확인이 늦어지면 준비하는 중으로 두고, 게스트가 뒤에서 열기를 기다린다(tick). */
  async function reopen(l) {
    const r = await l.call("resume", { at: now() }, 40_000);
    if (link !== l) return;
    if (r?.network === "closed") set("preparing", "starting"); else if (!starting) set("ready");
  }
  /** 끄라고 하면 실행기가 게스트를 정리하고 끝난다(15초 뒤에는 강제로 끈다). 그래도 끝나지 않으면 죽인다. */
  async function stop(l) {
    const within = (ms, what = l.exited) => { let t; return Promise.race([what.then(() => true), new Promise((ok) => { t = setTimeout(ok, ms, false); })]).finally(() => clearTimeout(t)); };
    l.send({ host: "stop" });
    if (!await within(25_000)) { l.kill(); await within(5000); }
    await within(1000, l.heard);   // 끝나기 직전에 한 말까지 듣는다. 끝났다는 소식이 먼저 오는 때가 있다
  }
  /** 켤 판을 고른다. 새 판이 있으면 새 판, 없고 예전에 잘 켜진 판이 있으면 그것으로 바로 켜고 새 판은 뒤에서 받는다. 둘 다 없으면 받을 때까지 기다린다. */
  async function prepare(signal, avoid) {
    const skip = settings.bad === trial || avoid === release.version;
    const fresh = !skip && await haveRelease(files, release.version);
    const spec = fresh ? release : settings.good ? await haveRelease(files, settings.good) : null;
    if (!fresh && !(spec && skip)) {   // 켜지지 않던 판은 사람이 다시 시도하거나 앱이 새 판을 가져올 때까지 받지 않는다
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
    //  윈도우의 백신은 처음 여는 파일을 검사한다. 받은 김에 한 번 불러 두면 세션을 열려고 켤 때 그 시간을 기다리지 않는다.
    const firstRun = platform === "win32" ? (at, signal) => askRunner(runner, ["warm"], { dir: join(at, "qemu"), sandbox: sandbox ?? "" }, { run, ms: 5 * 60_000, signal }).then((r) => { if (!r.ok) log(`미리 불러 두기: ${r.reason}`); }) : undefined;
    const job = ensureRelease({ dir: files, release, signal: stop.signal, request, firstRun, progress: (p) => { if (phase === "starting" && view.reason === "download") set("preparing", "download", Math.min(99, Math.floor(p * 100))); } });
    fetching = { job, stop };
    job.catch((e) => { e.at ??= "download"; }).finally(() => { fetching = null; }).then(() => { if (phase === "off" && view.state === "idle") return settle(); }).catch((e) => log(`새 판 준비: ${e.message}`));
    return job;
  }
  /**
   * 운영체제의 승인이나 재시작을 기다리는 동안 받아 둔다. 그러면 다시 시작한 뒤 곧바로 켠다. 끊겨도 이어받는다.
   *  재시작이 남았으면 한 번 알린다. 승인 전에는 처음 설치와 함께 준비하는 기기(ahead)만 받는다. 사람이 승인을 거절했으면(later) 쓰지 않을 파일을 받지 않는다.
   */
  let toldRestart = false;
  function getAhead(r) {
    const reboot = r.state === "needs-reboot";
    if (!reboot && !(r.state === "needs-consent" && mine()?.ahead && !settings.laterAt)) return;
    if (reboot && !toldRestart) { toldRestart = true; onRestart(); }
    if (!fetching) fetchRelease().catch((e) => log(`미리 받기: ${e.message}`));
  }
  const stopFetching = async () => { const f = fetching; f?.stop.abort(Error("stopped")); await f?.job.catch(() => {}); };
  async function halt() {
    const l = link; link = null; phase = "off"; lastStatus = null; current = null; shares = new Map();
    if (l) await stop(l);
  }
  /** 시키지 않았는데 끝났다. 일하던 세션이 있었으면 다시 켜서 이어갈 수 있게 한다. 자꾸 죽으면 멈춘다. */
  function ended(l, x) {
    if (link !== l) return;
    log(`게스트가 끝났다: ${JSON.stringify(x)}`);
    const had = (lastStatus?.sandboxes ?? 0) > 0, was = phase;
    link = null; lastStatus = null; current = null; shares = new Map();
    if (was !== "running") return;
    phase = "off"; fell(had);
  }
  function fell(had) {
    crashes = [...crashes.filter((t) => now() - t < 10 * 60_000), now()];
    if (crashes.length > 2) return set("off", "start-failed");
    set("idle"); if (had) void start();
  }
  /** 켜져 있는데 답이 없거나 서버에 돌아오지 못한다. 그대로 두면 «켜짐» 으로 보이면서 메모리만 쓴다. 껐다 다시 켠다. */
  async function revive(why) {
    log(`다시 켠다: ${why}`);
    const had = (lastStatus?.sandboxes ?? 0) > 0;
    await halt(); fell(had);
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
    //  쓰기를 허락한 폴더 안에 다른 연결이 있으면, 게스트가 바깥쪽 연결로 안쪽 폴더의 자리를 바꿔치기할 수 있다. 겹치는 연결은 받지 않는다.
    const real = async (x) => { const r = (await realpath(x).catch(() => x)).normalize("NFC").toLowerCase(); return `${(platform === "win32" ? r.replaceAll("\\", "/") : r).replace(/\/+$/, "")}/`; }, at = await real(path);
    for (const f of a.folders) { const had = await real(f.path); if (at.startsWith(had) || had.startsWith(at)) throw Error("folder-overlaps"); }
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
  const harnessSpec = (id) => ((current?.spec ?? release)?.harnesses ?? []).find((h) => h.id === id);
  const installed = (id) => lastStatus?.harnesses?.[id] === harnessSpec(id)?.version;
  /** 고른 도구 중 아직 없는 것. 이 판에 없는 도구는 세지 않는다. */
  const missing = () => (mine()?.harnesses ?? []).filter((id) => harnessSpec(id) && !installed(id));
  /** 꺼 둔 동안에도 알 수 있게 무엇이 설치됐는지 적어 둔다. 도구는 판마다 따로 설치된다. */
  function keepTools() {
    if (!current || !lastStatus) return;
    const a = mine(), next = { tag: current.spec.session, ids: a.harnesses.filter((id) => harnessSpec(id) && installed(id)) };
    if (JSON.stringify(a.tools) !== JSON.stringify(next)) { a.tools = next; save(); }
  }
  /** 그 판으로 바로 일할 수 있나. */
  const toolsReady = (spec) => !mine().harnesses.length || (mine().tools?.tag === spec.session && mine().tools.ids.length > 0);
  async function installHarness(id) {
    const h = harnessSpec(id), a = mine();
    if (!h || !a) throw Error("unknown-harness");
    if (!a.harnesses.includes(id)) { a.harnesses.push(id); save(); }
    if (phase !== "running") { await start(); return; }   // 켜지면 목록에 있는 것을 설치한다
    if (installing.has(id) || installed(id)) return;
    installing.add(id); onChange();
    try {
      const l = link;
      await l.call("harness", { id: h.id, version: h.version, files: h.files, links: h.links, bin: h.bin }, 20 * 60_000);
      const s = await l.call("status"); if (link === l) { lastStatus = s; keepTools(); }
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
  // 세션 수를 모르면 쉬고 있다고 볼 수 없다. 메모리를 읽는 사이 시작된 작업도 마지막에 다시 센다.
  async function restIfIdle(l) {
    const safe = () => link === l && !l.cut && !starting && !asleep && !over && view.state === "ready"
      && !installing.size && lastStatus?.sandboxes === 0 && now() >= protectUntil;
    if (!safe()) return false;
    const elapsed = shouldStop({ sandboxes: 0, busySince, now: now(), idleMs });
    if (!elapsed && (await hostMemory())?.pressure !== true) return false;
    if (!safe()) return "changed";
    const latest = await l.call("status", {}, 3000).catch(() => null);
    if (!safe()) return "changed";
    if (latest?.sandboxes !== 0) {
      busySince = now();
      if (latest?.sandboxes > 0) lastStatus = latest;
      return "changed";
    }
    if (!elapsed) log("메모리가 부족하고 진행 중인 작업이 없어 격리 환경을 끈다");
    // 끄는 도중 온 깨움은 디스크를 놓고 쉬는 상태로 돌아간 뒤 처리한다.
    const me = account;
    idleStopping = halt().then(async () => {
      if (account !== me || !wanted() || over || asleep) return;
      set("idle"); await settle();
    }).finally(() => { idleStopping = null; });
    await idleStopping;
    return "stopped";
  }
  async function tick() {
    if (now() - reportedAt >= REPORT_MS) void report();
    if (phase === "off" && !starting && !asleep && view.state === "off" && RETRY_REASONS.includes(view.reason) && wanted() && now() >= retryAt) return void start();
    if (phase !== "running" || starting || asleep) return;
    const l = link, sampledAt = now();
    let s;
    try { s = await l.call("status", {}, 15_000); mute = 0; }
    catch (e) {
      log(`상태 확인: ${e.message}`);
      if (link === l && !starting && !asleep && ++mute >= ((lastStatus?.sandboxes ?? 0) > 0 ? 9 : 3)) await revive("답이 없다");   // 도는 작업이 있으면 더 기다린다
      return;
    }
    if (link !== l || starting || asleep) return;
    try {
      //  게스트의 관리 프로세스가 다시 떴다(설정을 잃었다). 또는 켜져 있는데 노드가 서버에서 사라졌다. 설정을 다시 보내면 세션을 두고 이어진다.
      if (s.configured === false || offline === 3) {
        log(s.configured === false ? "설정을 다시 보낸다" : "노드를 다시 붙인다");
        offline++; shares = new Map(); await configure(l); if (link !== l) return;
      } else if (offline > 6 && s.sandboxes === 0) return void await revive("서버에 돌아오지 못한다");
      //  게스트가 세션을 세지 못했으면 수를 주지 않는다. 앞서 알던 수를 두고, 도는 작업이 있는 것으로 대한다.
      lastStatus = { ...s, sandboxes: s.sandboxes ?? lastStatus?.sandboxes ?? 0 }; keepTools();
      if (view.state === "preparing" && view.reason === "starting" && s.network === "open") set("ready");   // 깨어난 뒤 통신이 늦게 열렸다
      if (view.state === "ready" && s.network === "closed") await reopen(l);
      if (Math.abs(s.at - now()) > 1000) await l.call("clock", { at: now() });
      if (waiting && s.sandboxes === 0 && !installing.size) { const to = waiting; await setAccount(to); return; }
      let idle;
      if (s.sandboxes !== 0 || installing.size) busySince = now();
      else idle = await restIfIdle(l);
      if (idle === "stopped" || link !== l || starting || asleep) return;
      //  켜 둔 채로 빠진 도구를 다시 받는다. 몇 번 해도 안 되면 사람이 누를 때까지 둔다.
      for (const id of missing()) {
        const t = toolTries[id] ??= { n: 0, at: 0 };
        if (t.n < 5 && now() >= t.at && !installing.has(id)) { t.at = now() + retryDelay(t.n++); void installHarness(id).catch((e) => log(`${id} 설치: ${e.message}`)); }
      }
      await syncNetwork(l);
      await syncFolders();
      // 게스트는 메모리를 먼저 읽고 응답할 때 시각을 찍는다. 수집과 폴더 확인에 걸린 시간까지 본다.
      if (l.reclaim && link === l) {
        const at = now(), expiresAt = sampledAt + 3000;
        const fresh = idle !== "changed" && !l.cut && !starting && !asleep && !over && !waiting && !installing.size &&
          view.state === "ready" && s.configured !== false && s.network !== "closed" &&
          Number.isInteger(s.sandboxes) && s.sandboxes >= 0 &&
          at >= sampledAt && at < expiresAt && Math.abs(s.at - at) <= 3000;
        const mb = l.reclaim(fresh ? s.memMb : null, s.at);
        if (mb) l.send({ host: "reclaim", mb, expiresAt });
      }
      onChange();
    } catch (e) { log(`점검: ${e.message}`); }
  }
  const timer = setInterval(() => void tick(), TICK_MS); timer.unref?.();

  /** 창이 보는 워크스페이스를 따라간다. 다른 워크스페이스의 작업이 돌고 있으면 그것이 끝난 다음에 옮긴다. force 는 로그아웃이다(바로 끈다). */
  let waiting = null;
  async function setAccount(next, { force = false } = {}) {
    if (over) return;
    const to = next?.gateway && next?.member ? { gateway: next.gateway, member: next.member, key: accountKey(next.gateway, next.member) } : null;
    waiting = null;
    if (to?.key === account?.key) return;
    if (!force && account && (starting || (lastStatus?.sandboxes ?? 0) > 0)) { waiting = to; return; }
    if (account && mine().node && !mine().off) { view = { state: "off", reason: "signed-out" }; await report(); }   // 사람이 꺼 둔 것은 그대로 둔다. 잠깐 못 쓰는 것으로 바꿔 적으면 웹이 세션을 중앙으로 보낸다
    abort?.abort(); await halt();
    account = to; crashes = [];
    if (!account) return set("off", "signed-out");
    await settle();
  }
  /**
   * 앞의 앱이 켜 둔 가상 머신이 있으면 맡는다. 앱이 막 떴거나, 켜 둔 채 떠나려다 그대로 남았을 때 한 번 한다. 서버에 묻지 않는다. 서버가 잠깐 답하지 않아도 도는 작업을 놓치지 않는다.
   *  false 를 주면 켜져 있는 것이 있는데 답이 없는 것이다. 아직 아무것도 정하지 말고 다음에 다시 부른다. 그 안에서 세션이 돌고 있을 수 있다.
   */
  let left = true, joining = null;
  async function adopt() {
    if (left && !account && !link && !over) await (joining ??= rejoin().then(() => { left = false; }, (e) => log(`다시 붙기: ${e.message}`)).finally(() => { joining = null; }));
    return !left || !!account;
  }
  /** 켜지 않은 채로 지금 형편을 정한다. */
  async function settle() {
    const r = await check(); if (!account) return;   // 살피는 사이에 앱이 끝나는 중이거나 로그아웃했다
    if (r.state === "unsupported") return set(r.state, r.reason);
    if (!mine().enabled) return set("needs-consent", r.state === "needs-consent" ? r.reason : "not-enabled");
    if (mine().gateway !== account.gateway) { mine().gateway = account.gateway; save(); }
    if (mine().off) return set("off", "disabled");
    if (r.state !== "ready") { set(r.state, r.reason); return getAhead(r); }
    //  준비를 허락한 기기다. 한 번 켜 본 적이 있고 필요한 판이 있으면 쉬는 상태로 둔다. 아니면 이어서 준비한다(재시작이나 앱 업데이트 뒤가 여기다).
    //  파일만 있는 것은 준비된 것이 아니다. 재시작을 기다리는 동안 미리 받아 두기 때문이다.
    if (!mine().node) return void start();
    //  새 판을 받아 두었으면 도구까지 갖춘 다음에 쉰다. 세션을 열 때 비로소 도구를 받기 시작하면 그 세션에는 AI 가 없다.
    if (settings.bad !== trial && await haveRelease(files, release.version)) return toolsReady(release) ? set("idle") : void start();
    const good = settings.good && await haveRelease(files, settings.good);
    if (!good || !toolsReady(good)) return void start();
    set("idle");
    if (settings.bad !== trial) fetchRelease().catch((e) => log(`새 판 받기: ${e.message}`));
  }

  return {
    adopt, setAccount, tick, addFolder, removeFolder, installHarness,
    /**
     * 준비하겠느냐는 창이나 Windows 기능을 켜겠느냐는 창에 «나중에» 라고 답했다. 웹은 주소마다 기억이 따로라, 워크스페이스를 옮길 때마다 또 묻지 않게 이 컴퓨터가 기억한다.
     *  승인을 기다리며 받던 것은 멈춘다. 받은 만큼은 두었다가 나중에 승인하면 이어받는다.
     */
    later() { settings.laterAt = now(); save(); if (view.reason === "platform-off") void stopFetching(); onChange(); },
    /** 그 워크스페이스의 누군가가 이 컴퓨터를 준비해 두었나. 로그인을 확인하기 전에 묻는다. */
    preparedOn: (gateway) => Object.values(settings.accounts).some((x) => x.enabled && !x.off && x.gateway && new URL(x.gateway).origin === new URL(gateway).origin),
    /** 지금 앱이 다시 시작하면 안 되나. 켜는 중이거나, 잠들었다 깨는 중이라 세션의 통신이 막혀 있거나, 켜 둔 채 떠날 수 없는데 도는 세션이 있다. */
    busy: () => !!starting || (phase === "running" && view.state !== "ready") || (!link?.stays && (lastStatus?.sandboxes ?? 0) > 0),
    wake: () => (asleep ? Promise.resolve(false) : (protectStartup(), start())),
    check: settle,
    /** accounts 는 지금 연결한 AI 계정이다. 계정이 있는데 고르지 않은 도구는 사람이 뺀 것이라 적어 두고, 나중에 따라 받지 않는다(follow). */
    async enable(harnesses = [], accounts = null) {
      const a = mine(); if (!a) throw Error("signed-out");
      delete settings.bad; crashes = [];   // 사람이 다시 해 보라고 했다
      a.enabled = true; delete a.off; a.gateway = account.gateway; for (const id of harnesses) if (harnessSpec(id) && !a.harnesses.includes(id)) a.harnesses.push(id);
      if (accounts) a.skip = accounts.filter((id) => !harnesses.includes(id));
      save(); return start();
    },
    /**
     * 라이블리를 처음 설치하는 컴퓨터에서 묻지 않고 준비를 시작한다(상민 2026-12-23 «새로 설치한 유저는 노드 등 설치할 때 뒤에서 받는다. 따로 확인 안 받고»).
     *  쓸 수 있는 컴퓨터이고, 이 컴퓨터에서 아무도 준비한 적이 없고, 나중에 하겠다고 답한 적도 없을 때만이다. 앞사람이 끈 컴퓨터에서 다음 사람에게 말없이 켜지 않는다.
     *  AI 도구는 계정을 연결하면 받는다(follow). 시작했으면 true.
     */
    async begin() {
      const a = mine();
      if (!a || settings.laterAt || view.state !== "needs-consent" || Object.values(settings.accounts).some((x) => x.enabled)) return false;
      a.ahead = true; void this.enable([], []);
      return true;
    },
    /** 연결한 AI 계정에 맞는 도구 가운데 없는 것을 받는다. 켜 둔 때만 부른다. 준비할 때 이렇게 받는다고 말하지 않았으면(skip 이 없다) 받지 않는다. */
    follow(accounts) {
      const a = mine();
      if (!a?.skip) return;
      for (const id of accounts) if (harnessSpec(id) && !a.harnesses.includes(id) && !a.skip.includes(id)) installHarness(id).catch((e) => log(`${id} 설치: ${e.message}`));
    },
    /** 사람이 껐다. 허락과 받은 것은 그대로 두어 다시 켤 수 있다. */
    async disable() { const a = mine(); if (!a) return; a.off = true; save(); abort?.abort(); await stopFetching(); await halt(); set("off", "disabled"); },
    /** 이 계정의 디스크까지 지운다. 다른 계정이 쓰지 않으면 받은 파일도 지운다. */
    async remove() {
      const me = account, a = mine(); if (!a) return;   // 지우는 사이에 창이 다른 워크스페이스로 옮겨가도 지금 계정의 것만 지운다
      const node = a.node;
      abort?.abort(); await stopFetching(); await halt();
      //  윈도우는 방금 끝난 게스트의 파일을 잠깐 놓지 않는다.
      await rm(join(dir, "data", `${me.key}.${platform === "win32" ? "qcow2" : "img"}`), { force: true, maxRetries: 20, retryDelay: 250 });
      delete settings.accounts[me.key]; settings.laterAt = now();   // 방금 지운 사람에게 다시 준비하겠느냐고 묻지 않는다
      if (!Object.values(settings.accounts).some((x) => x.enabled)) { await pruneReleases(files, []); delete settings.good; kept = false; }
      save();
      if (node) await api("DELETE", `/api/ui/nodes/${node}`, undefined, me).catch((e) => log(`노드 지우기: ${e.message}`));
      if (account === me) { set("needs-consent", "not-enabled"); onChange(); }
    },
    async setLan(on) {
      const a = mine(); if (!a || a.lan === (on === true)) return;
      a.lan = on === true; save();
      //  켜는 중이면 다 켠 다음에 맞춘다(boot). 게스트가 답하지 않으면 다시 켜서라도 거둔다.
      if (phase === "running") await syncNetwork(link).catch(async (e) => { log(`네트워크 설정: ${e.message}`); await halt(); await start(); });
    },
    /**
     * 격리 실행이 쓸 메모리(GB)를 바꾼다. 가상 머신의 크기는 켤 때 정해진다. 도는 작업이 없으면 바로 끄고 쉰다(다음 세션이 새 크기로 켠다).
     *  작업이 있으면 그대로 두고 다음에 켤 때 바꾼다. restart 면 사람이 작업을 멈추고 지금 바꾸겠다고 한 것이다.
     */
    async setMemory(gb, restart = false) {
      const { usual, choices } = guestMemory(readiness?.memoryMb ?? 0);
      if (!choices.includes(gb)) return;
      if (gb === usual) delete settings.memoryGb; else settings.memoryGb = gb;
      save(); onChange();
      const l = link;
      if (phase !== "running" || current.memoryMb === gb * 1024 || current.reducedFromMb === gb * 1024) return;
      const s = await l.call("status").catch(() => null);
      if (link !== l || starting) return;
      if (s?.sandboxes === 0 && !installing.size) { await halt(); set("idle"); await settle(); }
      else if (restart) { log("메모리를 바꾸려고 다시 켠다"); await halt(); set("idle"); void start(); }
    },
    async requestPlatform() {
      const r = await askRunner(runner, ["request-platform"], undefined, { run, ms: 15 * 60_000 });
      await settle();
      return r.state;
    },
    async suspend() { asleep = true; await joining; if (phase === "running") await link.call("suspend", {}, 4000).catch((e) => log(`절전: ${e.message}`)); if (mine()?.node && view.state === "ready") { view = { state: "off", reason: "sleeping" }; await report(); } },
    async resume() {
      asleep = false; await joining;
      //  켜는 중이었으면 하던 일이 끝나며 상태를 정한다. 여기서 «쉬는 중» 이라고 알리면 서버가 막 붙은 노드를 끊는다.
      if (phase !== "running") return account && !starting ? settle() : undefined;
      await syncNetwork(link).catch((e) => log(`네트워크 설정: ${e.message}`));   // 통신을 열기 전에. 잠든 사이 다른 곳으로 옮겼을 수 있다
      try { await reopen(link); }
      catch (e) { log(`복귀: ${e.message}`); await halt(); await start(); }
    },
    async quit() { await joining; over = true; clearInterval(timer); abort?.abort(); void stopFetching(); const a = mine(); if (a?.node && wanted()) { view = { state: "off", reason: "quit" }; await Promise.race([report(), new Promise((ok) => setTimeout(ok, 1500))]); }
      account = null; lastStatus = null; const l = link; link = null; phase = "off"; l?.send({ host: "stop" });   // 실행기가 게스트를 끄고 스스로 끝난다. 앱은 기다리지 않는다
      if (l) await Promise.race([l.exited, new Promise((ok) => setTimeout(ok, 1500))]);
      if (l?.cut) l.kill(); },   // 통로를 다시 잇지 못해 끄라는 말이 가지 않았다. 이대로 끝나면 작업이 앱 없이 더 돈다
    /** 가상 머신을 켜 둔 채 떠난다. 앱이 새 버전으로 다시 시작하기 직전에 부른다. 새로 뜬 앱이 다시 붙는다(rejoin). 켜 둘 수 없으면 아무것도 하지 않고 false. */
    leave() {
      const l = link; if (phase !== "running" || starting || !l?.stays) return false;
      log("가상 머신을 켜 둔 채 떠난다"); left = true; link = null; phase = "off"; account = null; lastStatus = null; current = null; shares = new Map(); l.leave();
      return true;
    },
    /** 지금 도는 세션 수를 새로 센다. 20초마다 세어 둔 값은 방금 연 세션을 모른다. */
    async count() { await joining; const l = link; const s = phase === "running" && await l.call("status", {}, 3000).catch(() => null); if (s && link === l) lastStatus = { ...s, sandboxes: s.sandboxes ?? lastStatus?.sandboxes ?? 0 }; return lastStatus?.sandboxes ?? 0; },
    account: () => account && { gateway: account.gateway, member: account.member },
    running: () => phase !== "off" || !!joining, sessions: () => lastStatus?.sandboxes ?? 0, node: () => mine()?.node ?? null,
    /** 화면에 보일 값. 파일 경로와 토큰은 넣지 않는다. */
    state() {
      const a = mine(), size = readiness && guestSize(readiness, settings.memoryGb);
      return { laterAt: settings.laterAt ?? null, quiet: !!a?.ahead, state: view.state, reason: view.reason, text: reasonText(view.reason, platform), percent: view.percent ?? null, enabled: wanted(), prepared: !!a?.enabled, lan: !!a?.lan, sessions: lastStatus?.sandboxes ?? 0,
        bytes: kept ? 0 : release?.bytes ?? 0, notices: release ? new URL("NOTICES.txt", release.base).href : null, node: a?.node ?? null,
        size: size && { ...size, memoryMb: phase === "running" ? current.memoryMb : size.memoryMb }, memory: size && { ...guestMemory(readiness.memoryMb), gb: size.memoryMb / 1024, reduced: current?.reducedFromMb === size.memoryMb },
        folders: (a?.folders ?? []).map((f) => ({ id: f.id, name: f.name, write: f.write, ok: phase !== "running" || shares.get(f.id)?.ok !== false, reason: shares.get(f.id)?.reason ?? null })),
        harnesses: (release?.harnesses ?? []).map((h) => ({ id: h.id, name: h.name, vendor: h.vendor, bytes: h.bytes, version: h.version, wanted: !!a?.harnesses.includes(h.id), installing: installing.has(h.id), installed: phase === "running" ? installed(h.id) : !!a?.tools?.ids.includes(h.id) })) };
    },
  };
}
