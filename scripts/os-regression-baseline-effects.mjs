// #7029 실제 진입점을 격리된 자료와 대역으로 호출한다. 계정, DB, 하네스, 채널에 연결하지 않는다.
// node scripts/os-regression-baseline-effects.mjs <빌드한 lively 폴더> <새 JSON 파일>
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";

async function installations(load) {
  const { seedBuiltinApps } = await load("apps/seed.js");
  const root = mkdtempSync(join(tmpdir(), "os-baseline-"));
  const id = "sample-app";
  const scenarios = {};
  try {
    mkdirSync(join(root, id));
    writeFileSync(join(root, id, "lively-app.json"), JSON.stringify({
      id, title: "시험", version: "1.1.0", permissions: { scopes: [], tools: [] },
    }));
    for (const name of ["new", "existing", "off", "override", "custom"]) {
      const writes = [];
      const source = name === "custom" ? { kind: "inline" }
        : { kind: "builtin", overrides_builtin: name === "override", builtin_id: id };
      const existing = name === "new" ? null : { id, source, content_hash: "old", status: "active" };
      const result = await seedBuiltinApps(root, {
        builtinAppOn: async () => name !== "off",
        getApp: async () => existing,
        installLoadedApp: async (app) => {
          writes.push("install:" + app.manifest.id);
          return { id, created: !existing, components: 0 };
        },
        setAppBuiltinVersion: async (appId, version) => { writes.push("version:" + appId + "@" + version); },
        persistUiAssets: async () => { writes.push("ui"); },
        persistRuntimeAsset: async () => { writes.push("runtime"); },
        removeInstalledApp: async () => { writes.push("remove"); },
        withAppInstallLock: async (_, fn) => fn(),
        appInUse: async () => false,
      }, { only: [id] });
      scenarios[name] = { result, writes };
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return scenarios;
}

async function sessionChat(load) {
  const { sendFromApp, RateWindow } = await load("apps/app-chat-send.js");
  const { CHAT_SEND_TOOL } = await load("apps/manifest.js");
  const input = { appId: "sample-app", sessionId: "box-a", member: "owner", text: "안녕하세요" };
  const tools = [CHAT_SEND_TOOL];
  const scenarios = {};
  for (const name of ["sent", "revoked", "detached", "wrongOwner", "gone"]) {
    const deliveries = [];
    const deps = {
      getApp: async () => ({
        id: input.appId, enabled: true, status: "active", visibility: "all", manifest: { permissions: { tools } },
      }),
      getGrant: async () => name === "revoked" ? null : { tools },
      sessionOwner: async () => name === "wrongOwner" ? "other" : input.member,
      listAttached: async () => name === "detached" ? [] : [{ app_id: input.appId }],
      isGone: async () => name === "gone",
      deliver: async (session, member, text) => {
        deliveries.push({ session, member, text });
        return { ok: true, queued: true, transport: "outbox" };
      },
    };
    try {
      scenarios[name] = { result: await sendFromApp(input, deps, new RateWindow()), deliveries };
    } catch (error) {
      if (!error.status) throw error;
      scenarios[name] = { status: error.status, draft: error.body?.draft ?? false, deliveries };
    }
  }
  return scenarios;
}

async function notifications(load) {
  const { resetAwaitingState, sweepAwaitingNotifications } = await load("sessions/awaiting-notifier.js");
  const scenarios = {};
  for (const name of ["waiting", "answered", "denied"]) {
    resetAwaitingState();
    const calls = [];
    const deps = {
      list: async (options) => [{
        id: "box-a", owner: "owner", awaiting: name !== "answered" || !!options?.recent,
        lastActive: Math.floor(Date.now() / 1000),
      }],
      helperIds: async () => new Set(),
      notify: async ({ memberId, href, kind, dedupe_key }) => {
        calls.push({ memberId, href, kind, dedupe_key });
        return { ok: name !== "denied" };
      },
    };
    const first = await sweepAwaitingNotifications(deps);
    const again = await sweepAwaitingNotifications(deps);
    scenarios[name] = { first, again, calls };
  }
  resetAwaitingState();
  return scenarios;
}

async function posts(load) {
  const { runSlackScrumPost } = await load("builtin-apps/agile/server/publish-run.js");
  const scenarios = {};
  for (const name of ["sent", "revoked", "interrupted", "preview", "alreadyPosted", "retry"]) {
    const actions = [];
    let checks = 0;
    const result = await runSlackScrumPost({
      users: ["UTEST"], target: { channel: "CTEST", ts: "1.1", team: null, url: "" },
      message: { text: "시험", html: "시험", editor_text: "시험", hash: "fixture" },
      operation: "test-only", dry_run: name === "preview",
    }, {
      now: () => 1000, wait: async () => {}, phase: async () => {},
      login: async () => false, open: async () => "test-tab",
      active: async () => { if (++checks === 2 && name === "revoked") throw Error("revoked"); },
      page: async (_, { action }) => {
        actions.push(action);
        if (action === "send" && name === "interrupted") throw Error("timeout");
        if (action === "open" && name === "retry" && actions.length === 1) return { code: "loading" };
        if (action === "check" || name === "alreadyPosted") return { code: "posted", ts: "1.2" };
        return { code: { open: "ready", prepare: "prepared", send: "sending" }[action] };
      },
    });
    scenarios[name] = { status: result.status, actions, checks };
  }
  return scenarios;
}

async function delegation(load) {
  const { endOf } = await load("agent-runtime/delegated.js");
  return Object.fromEntries(Object.entries({
    completed: { result: { work: { exit: 0 } } },
    canceled: { status: "canceled", result: { lost: true } },
    retry: { result: { lost: true } },
    timeout: { status: "timeout" },
    denied: { result: { unlaunched: { fatal: true } } },
  }).map(([name, job]) => {
    const result = endOf({ status: "failed", cancel_reason: null, ...job },
      { attempt: 1, max_attempts: 2, timeout_sec: 60, node_id: "test" }, { online: false, stall: "stall" });
    return [name, { decision: result.do, ok: result.ok ?? null }];
  }));
}

export async function collectEffects(root) {
  const load = (file) => import(pathToFileURL(resolve(root, "dist", file)));
  return {
    install: await installations(load), chat: await sessionChat(load), notifications: await notifications(load),
    post: await posts(load), delegate: await delegation(load),
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , root, out] = process.argv;
  if (!root || !out) throw Error("빌드한 lively 폴더와 결과를 쓸 새 파일이 필요합니다.");
  const effects = await collectEffects(root);
  writeFileSync(out, JSON.stringify(effects, null, 2) + "\n", { flag: "wx" });
}
