// 격리 실행(#6707)을 앱에 잇는다 — 로그인 따라가기, 서버에 말하기, 서버가 부르면 켜기, 설정 칸의 동작, 종료 확인.
//  Electron 은 쓰지 않는다. 창, 확인 창, 쿠키는 main.mjs 가 함수로 넘긴다.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { createGuest } from "./guest.mjs";
import { readRelease, SANDBOX_EXE } from "./guest-policy.mjs";
import { enableSpec, folderErrorText, folderSpec, lanSpec, parseFolderId, parseAccounts, parseHarnesses, parseMemory, parseOn, platformSpec, removeSpec, restartSpec, toolSpec, trayLine } from "./guest-bridge.mjs";

/** 앱에 든 서명된 가상 머신 프로그램(guest-build.mjs). 켤 때 실행기가 이미지의 폴더에 놓고 쓴다. 앱 폴더의 것을 바로 켜면 도는 동안 앱을 업데이트할 수 없다. */
const sandboxOf = ({ platform, source }) => { const f = join(dirname(source), SANDBOX_EXE); return platform === "win32" && existsSync(f) ? f : null; };

/** 앱의 실행 파일(Lively.exe)과 이름이 달라야 한다. PowerShell 이 막힌 컴퓨터의 업데이트 설치기는 그 이름의 프로그램을 모두 끈다. 그러면 켜 둔 가상 머신까지 꺼진다(#6922). */
const RUNNER_EXE = "LivelyRunner.exe";
/** 윈도우에서는 실행 중인 파일을 갈아 끼울 수 없다. 앱 폴더 밖에 복사해 쓰면 앱 업데이트가 막히지 않는다. 관리자 승인 창에는 파일에 넣은 이름 «라이블리» 가 보인다(guest-build.mjs). */
export function runnerPath({ platform, source, dir }) {
  if (platform !== "win32" || !existsSync(source)) return source;
  try {
    const body = readFileSync(source), bin = join(dir, "bin"), hash = createHash("sha256").update(body).digest("hex").slice(0, 16), file = join(bin, hash, RUNNER_EXE);
    mkdirSync(join(bin, hash), { recursive: true, mode: 0o700 });
    if (!existsSync(file)) { copyFileSync(source, `${file}.new`); renameSync(`${file}.new`, file); }   // 복사하다 끊긴 파일을 쓰지 않는다
    for (const f of readdirSync(bin)) if (f !== hash) try { rmSync(join(bin, f), { recursive: true }); } catch { /* 앞선 게스트가 아직 쓰고 있다. 다음에 지운다 */ }
    return file;
  } catch { return source; }   // 백신이 새 파일을 잡고 있는 때가 있다. 앱이 뜨는 길이라 여기서 멈추지 않고, 이번에는 앱 폴더의 것을 쓴다
}
const ELSEWHERE = "이 컴퓨터의 격리 실행이 다른 워크스페이스의 작업을 하고 있습니다. 그 작업이 끝나면 이 워크스페이스에서 쓸 수 있습니다.";
/** 준비하겠느냐는 창이 이보다 빨리 닫혔으면 사람이 읽고 답한 것이 아니다(창이 숨어 있었거나, 쓰던 글의 엔터가 눌렀다). 웹(me-guest)과 같은 값이다. */
const GLANCE_MS = 700;
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };

/**
 * @param {{ dir:string, source:string, releaseFile:string, platform:string, arch:string, hostname:()=>string, hostNode:()=>string|null,
 *   currentAuth:()=>Promise<{gw:string,headers:object}|null>, authFor:(gateway:string)=>Promise<object|null>, viewing?:()=>string|null,
 *   confirm:(spec:object)=>Promise<boolean>, ask:(spec:object)=>Promise<number>, pickFolder:()=>Promise<string|null>,
 *   autolaunch:()=>boolean|null, setAutolaunch:(on:boolean)=>Promise<any>, changed:(s:object)=>void, prepared?:(tools:boolean)=>void, restart?:()=>void, log:(m:string)=>void, request?:Function, run?:Function, hostMemory?:Function, kernel?:string, version?:string }} o
 */
export function createGuestApp(o) {
  const request = o.request ?? fetch, key = `${o.platform}-${o.arch}`;
  const release = readRelease(readJson(o.releaseFile), key);
  async function api(method, path, body, at = guest.account()) {
    const headers = at && await o.authFor(at.gateway);
    if (!headers) throw Object.assign(Error("signed-out"), { status: 401 });
    const r = await request(at.gateway + path, { method, headers: { ...headers, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(Error(j.error || `http ${r.status}`), { status: r.status });
    return j;
  }
  //  윈도우의 업데이트 설치기는 앱 폴더 안의 프로그램을 모두 끈다. 실행기를 앱 밖에 복사하지 못했으면 가상 머신을 켜 둔 채 떠날 수 없다.
  const runner = runnerPath({ platform: o.platform, source: o.source, dir: o.dir }), stays = o.platform !== "win32" || runner !== o.source;
  const guest = createGuest({ dir: o.dir, runner, stays, sandbox: sandboxOf(o), release, api, platform: o.platform, arch: o.arch, diskFree: o.diskFree, hostMemory: o.hostMemory,
    deviceName: o.hostname, hostNode: o.hostNode, log: o.log, request, run: o.run, kernel: o.kernel, edition: o.version, onChange: () => o.changed(view()), onFirstReady: () => o.prepared?.(state().harnesses.some((h) => h.wanted)), onRestart: () => o.restart?.() });
  function state() { return { ...guest.state(), available: !!release && existsSync(o.source) }; }
  /** 창은 다른 워크스페이스로 옮겨갔는데 게스트는 앞 워크스페이스의 작업을 하고 있다. 작업이 끝나면 따라온다(guest setAccount). */
  function elsewhere() {
    const at = guest.account(), here = o.viewing?.();
    try { return !!at && !!here && new URL(at.gateway).origin !== new URL(here).origin; } catch { return false; }
  }
  /** 화면에 주는 상태. 앞 워크스페이스의 폴더 이름과 작업 수를 다른 워크스페이스의 화면에 보이지 않는다. */
  function view() {
    const s = state();
    return elsewhere() ? { ...s, state: "off", reason: "elsewhere", text: ELSEWHERE, percent: null, enabled: false, prepared: false, lan: false, sessions: 0, node: null, folders: [], harnesses: s.harnesses.map((h) => ({ ...h, wanted: false, installing: false, installed: false })) } : s;
  }

  // ── 로그인 ──
  const members = new Map();
  let syncing = null, again = false, away = false;   // away 는 업데이트하려고 켜 둔 채 떠난 뒤다. 앱이 끝나기 전에 다시 붙으면 종료가 막힌다
  /** 창이 보는 워크스페이스를 따라간다. 매인 곳의 로그인이 풀렸으면 바로 끈다. 겹쳐 부르면 한 번 더 돈다. */
  function sync() {
    if (syncing) { again = true; return syncing; }
    syncing = (async () => {
      do {
        again = false;
        if (away || !(await guest.adopt())) continue;
        const bound = guest.account();
        if (bound && !(await o.authFor(bound.gateway))) { members.clear(); await guest.setAccount(null, { force: true }); }
        const auth = await o.currentAuth();
        if (!auth) continue;
        const gateway = auth.gw.replace(/\/+$/, ""), id = createHash("sha256").update(gateway + JSON.stringify(auth.headers)).digest("hex");
        if (!members.has(id)) {
          const r = await request(`${gateway}/api/ui/me/whoami`, { headers: auth.headers, signal: AbortSignal.timeout(15_000) });
          const me = r.ok ? await r.json() : null;
          if (!me?.member_id) continue;
          members.set(id, me.member_id);
        }
        if (!away) await guest.setAccount({ gateway, member: members.get(id) });   // 살피는 사이에 업데이트하려고 떠났으면 따라가지 않는다. 쉬는 중이라고 알리면 서버가 켜 둔 세션을 끝난 것으로 적는다
      } while (again);
    })().catch((e) => o.log(`로그인 따라가기: ${e.message}`)).finally(() => { syncing = null; });
    return syncing;
  }
  /**
   * 라이블리를 처음 설치하는 컴퓨터다(main autoTool). 로그인한 그 워크스페이스에서 묻지 않고 준비한다. 시작했으면 true. 던지지 않는다.
   *  앱이 그 로그인을 따라오지 못했거나 다른 곳을 보고 있으면 시작하지 않는다. 그때는 화면이 지금처럼 한 번 묻는다. 페이지는 이것을 부를 수 없다(bridge 에 없다).
   */
  async function begin(gateway) {
    try {
      await sync();
      const at = guest.account();
      if (!at || new URL(at.gateway).origin !== new URL(gateway).origin || !state().available || !(await guest.begin())) return false;
      //  격리 실행은 앱이 켠다. 앱이 꺼져 있으면 재시작 뒤의 준비도, 다른 기기에서 여는 세션도 이어지지 않는다. 켰다는 말은 준비가 끝났다는 알림에서 한다.
      if (o.autolaunch() === false) await o.setAutolaunch(true);
      return true;
    } catch (e) { o.log(`처음 준비: ${e.message}`); return false; }
  }
  /** 서버의 알림 스트림에서 온 사건. 이 기기의 것만 본다. */
  function onEvent(ev) {
    if (ev?.type !== "device" || !ev.node || ev.node !== guest.node()) return false;
    o.log(`서버가 부른다: ${ev.kind}${ev.ai ? ` ${ev.ai}` : ""}`);
    if (ev.kind === "wake") void guest.wake();
    else if (ev.kind === "harness") void install(ev.ai);
    return true;
  }
  /** 화면에서 AI 도구 설치를 눌렀다. 새 도구를 받는 일이라 이 컴퓨터에서 한 번 더 묻는다. 사람이 그만두면 false. */
  async function install(id) {
    const s = state(), h = s.harnesses.find((x) => x.id === id);
    if (!h || !s.enabled) return false;
    if (!h.wanted && !(await o.confirm(toolSpec(h)))) return false;
    guest.installHarness(id).catch((e) => o.log(`${id} 설치: ${e.message}`));
    return true;
  }

  const no = (text) => ({ ok: false, text, state: view() }), cancelled = () => ({ ok: false, cancelled: true, state: view() }), yes = () => ({ ok: true, state: view() });
  const later = (p, what) => { p.catch((e) => o.log(`${what}: ${e.message}`)); };
  /** 윈도우 기능을 켜는 관리자 승인 창을 띄운다. 거부하면 아무것도 바뀌지 않는다. */
  async function askPlatform() {
    const r = await guest.requestPlatform();
    if (r === "declined" || r === "failed") guest.later();   // 거절했거나 회사 정책으로 막혔다. 앱을 열 때마다 또 묻지 않는다. 설정에서는 언제든 켤 수 있다
    if (r === "declined") return cancelled();
    if (r === "failed") return no("Windows 기능을 켜지 못했습니다. 회사에서 관리하는 컴퓨터라면 관리자에게 문의해 주세요.");
    if (state().enabled && r === "ready") later(guest.enable(), "준비");
    return yes();
  }
  const actions = {
    async enable(arg) {
      const s = state(), known = s.harnesses.map((h) => h.id), harnesses = parseHarnesses(arg, known), accounts = parseAccounts(arg, known);
      if (!harnesses) return no("요청을 읽지 못했습니다.");
      if (!s.available || s.state === "unsupported") return no(s.text || "이 컴퓨터에서는 쓸 수 없습니다.");
      if (!guest.account()) return no("워크스페이스에 로그인한 뒤 다시 시도해 주세요.");
      const asked = Date.now();
      if (!(await o.confirm(enableSpec({ state: s, harnesses })))) {
        if (Date.now() - asked >= GLANCE_MS) guest.later();
        return cancelled();
      }
      if (o.autolaunch() === false) await o.setAutolaunch(true).catch(() => {});
      const job = guest.enable(harnesses, accounts); later(job, "준비");   // 오래 걸린다. 화면은 상태 알림으로 따라온다
      if (s.reason !== "platform-off") return yes();
      await job.catch(() => {});   // 윈도우 기능이 꺼져 있으면 준비는 거기서 바로 멈춘다. 이어서 승인을 받는다(무엇을 켜는지는 방금 창에서 말했다)
      return askPlatform();
    },
    async platform() {
      if (state().reason !== "platform-off") return yes();
      const asked = Date.now();
      if (await o.confirm(platformSpec(state()))) return askPlatform();
      if (Date.now() - asked >= GLANCE_MS) guest.later();
      return cancelled();
    },
    async tool(arg) { const ids = parseHarnesses(arg, state().harnesses.map((h) => h.id)); if (ids?.length !== 1) return no("요청을 읽지 못했습니다."); return await install(ids[0]) ? yes() : cancelled(); },
    /** 화면이 알려 온, 사람이 연결한 AI 계정. 준비한 뒤에 연결한 계정의 도구를 받는다. 무엇을 받는지는 설정의 AI 도구 칸이 보인다. 묻지 않고 준비한 컴퓨터에서는 화면이 그때 알린다. */
    async accounts(arg) { const s = state(); if (s.enabled) guest.follow(parseAccounts(arg, s.harnesses.map((h) => h.id)) ?? []); return yes(); },
    async disable() { await guest.disable(); return yes(); },
    async resume() { if (!state().prepared) return no("먼저 준비해 주세요."); later(guest.enable(), "켜기"); return yes(); },
    async remove() {
      if (!(await o.confirm(removeSpec({ state: state() })))) return cancelled();
      try { await guest.remove(); return yes(); } catch (e) { o.log(`지우기: ${e.message}`); return no("지우지 못했습니다. 잠시 뒤에 다시 시도해 주세요."); }
    },
    async addFolder() {
      if (!state().enabled) return no("먼저 준비해 주세요.");
      const path = await o.pickFolder(); if (!path) return cancelled();
      const how = await o.ask(folderSpec(path)); if (how !== 0 && how !== 1) return cancelled();
      try { await guest.addFolder(path, how === 1); return yes(); } catch (e) { o.log(`폴더 연결: ${e.message}`); return no(folderErrorText(e)); }
    },
    async removeFolder(arg) { const id = parseFolderId(arg); if (!id) return no("요청을 읽지 못했습니다."); await guest.removeFolder(id); return yes(); },
    async setLan(arg) {
      const on = parseOn(arg); if (on === null) return no("요청을 읽지 못했습니다.");
      if (on && !(await o.confirm(lanSpec()))) return cancelled();
      later(guest.setLan(on), "네트워크 설정"); return yes();
    },
    /** 작업을 멈추고 지금 바꾸는 것(restart)은 끄기와 같은 일이라, 화면이 묻고 여기서 또 묻지 않는다. */
    async setMemory(arg) {
      const gb = parseMemory(arg, state().memory?.choices); if (gb === null) return no("요청을 읽지 못했습니다.");
      await guest.setMemory(gb, arg.restart === true); return yes();
    },
  };
  //  화면이 보는 워크스페이스의 것이 아니면 어떤 동작도 하지 않는다. 확인 창을 띄운 사이에 창이 옮겨갔을 수도 있어 부를 때 한 번 본다.
  const bridge = { state: async () => { void sync(); return view(); },
    ...Object.fromEntries(Object.entries(actions).map(([name, fn]) => [name, async (arg) => (elsewhere() ? no(ELSEWHERE) : fn(arg))])) };
  return {
    bridge, sync, begin, onEvent, state, preparedOn: guest.preparedOn, busy: guest.busy,
    /**
     * 앱이 새 버전으로 다시 시작하기 전에 부른다. 도는 세션은 그대로 두고 떠난다. 새로 뜬 앱이 다시 맡는다(#6922).
     *  켜 둔 채 떠날 수 없는 때에는 도는 작업을 멈춰도 되는지 묻고 끈다. 사람이 계속하겠다고 하면 false.
     */
    async handOver() {
      if (guest.leave()) return away = true;
      const n = guest.sessions();
      if (n && (await o.ask(restartSpec(n))) !== 1) return false;
      away = true; await guest.setAccount(null, { force: true }); return true;
    },
    /** 업데이트를 적용하지 못해 앱이 그대로 남았다. 켜 둔 것을 다시 맡는다. */
    comeBack() { away = false; return sync(); },
    suspend: guest.suspend, resume: guest.resume, tick: guest.tick, trayLine: () => trayLine(state()), sessions: guest.sessions, running: guest.running,
    /** 앱을 끝내도 되나. 도는 작업이 있으면 false 다. 그때 앱은 창만 치우고 남아 작업을 돌본다(#6922). force 는 사람이 작업까지 멈추라고 했거나 컴퓨터를 끄는 중일 때다. */
    async quit({ force = false } = {}) {
      if (!force && (await guest.count()) > 0) return false;
      await guest.quit(); return true;
    },
  };
}
