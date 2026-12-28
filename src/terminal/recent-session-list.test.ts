// 정비가 세션 목록을 함께 쓴다(#6820) — tmux-exec.recentSessionList · listSessionsRaw({ recent }).
//
//   행 | 장면                                         | 기대
//   ---|----------------------------------------------|------------------------------------------------
//   C1 | 5초 안에 여럿이 묻는다(동시에 · 잇달아)       | 프로그램은 한 번 뜬다 · 모두 같은 답
//   C2 | ★ 떠 있는 세션이 없다(«서버 없음» 확답)       | 그 답도 함께 쓴다 — 묻는 것의 대부분이 이 워크스페이스들이다
//   C3 | 5초가 지났다                                 | 다시 묻는다
//   C4 | ★ 못 봤다(중계 끊김)                          | 남기지 않는다 — 다음에 묻는 쪽이 다시 묻는다
//   C5 | ★ 워크스페이스가 다르다                       | 서로의 답을 받지 않는다
//   C6 | recent 를 안 준 목록                          | 늘 새로 묻는다 · 그 답은 뒤이어 함께 쓴다
import { strict as assert } from "node:assert";
import test, { afterEach, beforeEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installTenantSlugResolver } from "./catalog.js";
import { recentSessionList, askSessionList, RECENT_LIST_MS, isNoTmuxServer } from "./tmux-exec.js";
import { listSessionsRaw } from "./sessions.js";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-recent-list-"));
const LOG = path.join(DIR, "calls"), RELAY = path.join(DIR, "relay.sh");
//  가짜 중계 — 불린 워크스페이스를 적고, 그 워크스페이스의 답 파일을 그대로 낸다(없으면 «서버 없음»). 동시에 묻는 장면이 겹치게 잠깐 쉰다.
fs.writeFileSync(RELAY, `#!/bin/sh\necho "$1" >> '${LOG}'\nsleep 0.1\nif [ -f '${DIR}'/"$1".err ]; then cat '${DIR}'/"$1".err >&2; exit 1; fi\nif [ -f '${DIR}'/"$1".out ]; then cat '${DIR}'/"$1".out; exit 0; fi\necho 'no server running' >&2; exit 1\n`, { mode: 0o755 });
const calls = (): string[] => { try { return fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean); } catch { return []; } };
const row = (id: string): string => [id, "1700000000", "0", "yoon", "claude", "/w", "0", ...Array(12).fill(""), "이름"].join("\t") + "\n";
//  시험마다 다른 워크스페이스를 쓴다 — 함께 쓰는 답이 시험 사이로 새지 않게.
let slug = "", n = 0;
beforeEach(() => {
  process.env.LIVELY_TMUX_EXEC = `${RELAY} {slug}`; slug = `acme-${++n}`; installTenantSlugResolver(() => slug);
  fs.rmSync(LOG, { force: true });
});
afterEach(() => { delete process.env.LIVELY_TMUX_EXEC; installTenantSlugResolver(() => null); });

test("[C1] ★ 5초 안에 여럿이 묻는다(동시에 · 잇달아) → 프로그램은 한 번 뜨고 모두 같은 답을 받는다", async () => {
  fs.writeFileSync(path.join(DIR, `${slug}.out`), row("box-a"));
  const together = await Promise.all([recentSessionList(0), recentSessionList(0), recentSessionList(50)]);
  assert.deepEqual([...new Set(together)], [row("box-a")]);
  assert.equal(await recentSessionList(RECENT_LIST_MS - 1), row("box-a"));
  assert.deepEqual(calls(), [slug], "★ 같은 목록을 저마다 물었다");
});

test("[C2] ★ 떠 있는 세션이 없는 워크스페이스의 «서버 없음» 도 확답이다 — 함께 쓴다", async () => {
  for (const at of [0, 0, 1_000]) await assert.rejects(recentSessionList(at), (e) => isNoTmuxServer(e));
  assert.deepEqual(calls(), [slug], "★ 빈 워크스페이스에 저마다 물었다 — 묻는 것의 대부분이 여기다");
  assert.deepEqual(await listSessionsRaw({ recent: true, strict: true }), [], "확답이라 strict 도 빈 목록으로 받는다");
});

test("[C3] 5초가 지나면 다시 묻는다", async () => {
  await assert.rejects(recentSessionList(0));
  fs.writeFileSync(path.join(DIR, `${slug}.out`), row("box-new"));
  assert.equal(await recentSessionList(RECENT_LIST_MS), row("box-new"));
  assert.equal(calls().length, 2);
});

test("[C4] ★ 못 본 것은 남기지 않는다 — 함께 기다린 쪽은 같은 실패를 받고, 다음에 묻는 쪽은 다시 묻는다", async () => {
  const err = path.join(DIR, `${slug}.err`);
  fs.writeFileSync(err, "브로커 응답 없음\n");
  const both = await Promise.allSettled([recentSessionList(0), recentSessionList(0)]);
  assert.deepEqual(both.map((r) => r.status), ["rejected", "rejected"]);
  assert.equal(calls().length, 1);
  fs.rmSync(err); fs.writeFileSync(path.join(DIR, `${slug}.out`), row("box-a"));
  assert.equal(await recentSessionList(1), row("box-a"), "★ 못 본 답을 붙들고 있다 — 중계가 돌아왔는데 목록이 안 보인다");
});

test("[C5] ★ 다른 워크스페이스의 답을 받지 않는다 — 동시에 물어도", async () => {
  const [a, b] = [`${slug}-a`, `${slug}-b`];
  fs.writeFileSync(path.join(DIR, `${a}.out`), row("box-a")); fs.writeFileSync(path.join(DIR, `${b}.out`), row("box-b"));
  slug = a; const pa = recentSessionList(0);
  slug = b; const pb = recentSessionList(0);
  assert.deepEqual([await pa, await pb], [row("box-a"), row("box-b")], "★ 남의 워크스페이스 목록을 받았다");
  slug = a; assert.equal(await recentSessionList(1), row("box-a"));
  assert.deepEqual(calls().sort(), [a, b]);
});

test("[C6] recent 를 안 준 목록은 늘 새로 묻는다 · 그 답은 뒤이어 함께 쓴다", async () => {
  const out = path.join(DIR, `${slug}.out`);
  fs.writeFileSync(out, "");
  await listSessionsRaw({ recent: true }); await listSessionsRaw({ recent: true });
  assert.equal(calls().length, 1);
  await listSessionsRaw(); await listSessionsRaw({ strict: true });
  assert.equal(calls().length, 3, "★ 새로 읽어야 하는 목록이 묵은 답을 받았다");
  fs.writeFileSync(out, row("box-new")); await askSessionList();
  assert.equal(await recentSessionList(), row("box-new"), "★ 함께 쓰는 목록이 방금 새로 읽은 것보다 옛것이다");
  assert.equal(calls().length, 4);
});
