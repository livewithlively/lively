// 정비 여섯 가지가 떠 있는 세션 목록을 함께 쓴다(#6820) — 배선 시험. 목록을 읽는 길은 바꿔 끼우지 않고, 중계 프로그램이 몇 번 떴나를 센다.
//  각 정비가 묵은 목록만 믿고 끄거나 만들거나 알리지 않는다는 것은 그 정비의 시험이 지킨다.
import { strict as assert } from "node:assert";
import test, { after } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installTenantSlugResolver } from "../terminal/catalog.js";
import { currentTenant, withTenant } from "../org/tenant-context.js";
import { sweepSessionStopRule } from "./session-stop-rule.js";
import { reapIdleSessions } from "./session-reaper.js";
import { sweepLostSessions } from "./session-end-lost.js";
import { backfillSessionStates } from "./session-state-backfill.js";
import { sweepConnectHelperIdle } from "./connect-helper-close.js";
import { sweepAwaitingNotifications } from "./awaiting-notifier.js";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-sweep-list-"));
const LOG = path.join(DIR, "calls"), RELAY = path.join(DIR, "relay.sh");
fs.writeFileSync(RELAY, `#!/bin/sh\necho "$1 $2" >> '${LOG}'\necho 'no server running' >&2; exit 1\n`, { mode: 0o755 });
process.env.LIVELY_TMUX_EXEC = `${RELAY} {slug}`;
installTenantSlugResolver(() => currentTenant()?.slug ?? null);   // 부팅 배선이 하는 일
after(() => { delete process.env.LIVELY_TMUX_EXEC; installTenantSlugResolver(() => null); fs.rmSync(DIR, { recursive: true, force: true }); });

const none = async (): Promise<never[]> => [];
const db = { listStates: none, listManaged: none };
const sweeps: Record<string, () => Promise<unknown>> = {
  "session-stop-rule": () => sweepSessionStopRule({ ...db, enabled: () => true, loadPolicy: async () => ({}) }),
  "session-reaper": () => reapIdleSessions({ ...db, loadPolicy: async () => ({ idle_ttl_minutes: 60 }) }),
  "session-end-lost": () => sweepLostSessions({ ...db, enabled: () => true }),
  "session-state-backfill": () => backfillSessionStates(db),
  "connect-helper-close": () => sweepConnectHelperIdle({ helperIds: none }),
  "awaiting-notify": () => sweepAwaitingNotifications({ helperIds: async () => new Set<string>() }),
};
const runAll = (id: string, slug: string): Promise<unknown> => withTenant({ id, slug }, async () => {
  const all = Object.values(sweeps);
  await Promise.all(all.slice(0, 3).map((run) => run()));
  for (const run of all.slice(3)) await run();
});

test("★ 한 워크스페이스의 정비 여섯 가지가 겹치거나 잇달아 돌아도 목록은 한 번만 묻는다 — 워크스페이스끼리는 따로 묻는다", async () => {
  await Promise.all([
    runAll("11111111-1111-4111-8111-111111111111", "acme-1a2b"),
    runAll("22222222-2222-4222-8222-222222222222", "beta-3c4d"),
  ]);
  assert.deepEqual(fs.readFileSync(LOG, "utf8").trim().split("\n").sort(), ["acme-1a2b list-sessions", "beta-3c4d list-sessions"],
    `★ 정비(${Object.keys(sweeps).join(" · ")})가 저마다 물었다 — 매니지드는 물을 때마다 프로세스를 새로 띄운다`);
});
