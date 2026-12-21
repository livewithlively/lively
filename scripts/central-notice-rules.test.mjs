#!/usr/bin/env node
// #6543 «이 세션은 중앙 컴퓨터에서 열려요» 안내 창의 판정(web/lib/central-notice-rules.ts) — 순수 함수라 표로 본다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//   S1 ★ 중앙 · 매니지드 · 브라우저 · 내 컴퓨터 없음 · 고르지 않음 → 띄운다(컴퓨터 목록이 비었거나 남의 공유 컴퓨터뿐)
//   S2 내 컴퓨터 · 남의 공유 컴퓨터로 열린다(중앙 아님) → 띄우지 않는다
//   S3 셀프호스트(계정 체계 없음 — 컴퓨팅 크레딧이 없다) → 띄우지 않는다
//   S4 데스크톱 앱 안(«이 컴퓨터에 앱이 없다» 가 거짓) → 띄우지 않는다
//   S5 «다시 보지 않기» 를 골랐다 → 띄우지 않는다
//   S6 ★ 내 컴퓨터가 있는데 꺼져서 중앙에서 열린다 → 띄우지 않는다(앱은 이미 깔았다)
//   S7 구 게이트웨이(mine 없음) — 공유가 아니면 내 것으로 본다(run-prefs 와 같은 폴백)
//   K1 «다시 보지 않기» — 사람마다 따로 남는다 · 저장소가 없거나 막히면 false(던지지 않는다)
//   O1 ★ 앱을 깔 수 있는 기기 — 맥 · 윈도우만. 아이폰(«like Mac OS X» — 손가락 수를 못 읽어도) · 아이패드(데스크톱 꼴 + 손가락) · 안드로이드 · 리눅스는 null
//   L1 [앱 받기] 단추의 말 — 맥 · 윈도우만, 그 밖은 null(단추 없음)
//   M1 남은 컴퓨팅 크레딧 막대 — 한도가 있을 때만 · 넘어 쓴 만큼 음수가 되지 않는다 · 한도 없음 · 0 · 못 읽음은 null
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const out = mkdtempSync(path.join(tmpdir(), "central-notice-rules-"));
execFileSync(path.join(path.resolve(import.meta.dirname, ".."), "node_modules/typescript/bin/tsc"),
  [path.join(root, "web/lib/central-notice-rules.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "inherit" });
const M = await import(path.join(out, "central-notice-rules.js"));
const { shouldShowCentralNotice, readNoticeSkip, markNoticeSkip, installOs, noticeGetLabel, noticeMeter, CENTRAL_NOTICE_SKIP_KEY } = M;

let pass = 0, fail = 0;
const t = (name, fn) => {
  try { fn(); pass++; console.log(`ok  ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name}\n     ${String(e.message).split("\n").slice(0, 4).join("\n     ")}`); }
};
const f = (o = {}) => ({ nodeId: "", nodes: [], managed: true, inDesktop: false, skipped: false, ...o });

t("S1 ★ 중앙 · 매니지드 · 브라우저 · 내 컴퓨터 없음 · 고르지 않음 → 띄운다", () => {
  assert.equal(shouldShowCentralNotice(f()), true);
  assert.equal(shouldShowCentralNotice(f({ nodes: [{ mine: false, shared: true }] })), true, "남의 공유 컴퓨터만 있으면 내 컴퓨터가 없는 것이다");
});
t("S2 내 컴퓨터로 열린다 → 띄우지 않는다", () => {
  assert.equal(shouldShowCentralNotice(f({ nodeId: "pc-1", nodes: [{ mine: true }] })), false);
  assert.equal(shouldShowCentralNotice(f({ nodeId: "team-pc", nodes: [{ mine: false, shared: true }] })), false, "남의 공유 컴퓨터에서 열리는데(중앙 아님) 띄웠다");
});
t("S3 셀프호스트 → 띄우지 않는다", () => { assert.equal(shouldShowCentralNotice(f({ managed: false })), false); });
t("S4 데스크톱 앱 안 → 띄우지 않는다", () => { assert.equal(shouldShowCentralNotice(f({ inDesktop: true })), false); });
t("S5 «다시 보지 않기» → 띄우지 않는다", () => { assert.equal(shouldShowCentralNotice(f({ skipped: true })), false); });
t("S6 ★ 내 컴퓨터가 꺼져서 중앙에서 열린다 → 띄우지 않는다", () => {
  assert.equal(shouldShowCentralNotice(f({ nodes: [{ mine: true, online: false }] })), false);
});
t("S7 구 게이트웨이(mine 없음) — 공유가 아니면 내 것", () => {
  assert.equal(shouldShowCentralNotice(f({ nodes: [{ shared: false }] })), false);
  assert.equal(shouldShowCentralNotice(f({ nodes: [{ shared: true }] })), true);
});
t("K1 «다시 보지 않기» — 사람마다 · 저장소가 없거나 막히면 false", () => {
  const m = new Map();
  const store = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, v); } };
  assert.equal(readNoticeSkip(store, "u1"), false);
  assert.equal(markNoticeSkip(store, "u1"), true);
  assert.equal(readNoticeSkip(store, "u1"), true);
  assert.equal(readNoticeSkip(store, "u2"), false, "남이 고른 것을 물려받았다");
  assert.ok(m.size === 1 && [...m.keys()].every((k) => k.startsWith(CENTRAL_NOTICE_SKIP_KEY + ":")));
  assert.equal(readNoticeSkip(null, "u1"), false); assert.equal(markNoticeSkip(null, "u1"), false);
  const bad = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal(readNoticeSkip(bad, "u1"), false); assert.equal(markNoticeSkip(bad, "u1"), false);
});
t("O1 ★ 앱을 깔 수 있는 기기 — 맥 · 윈도우만", () => {
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36";
  const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36";
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
  const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36";
  assert.equal(installOs("mac", MAC, 0), "mac");
  assert.equal(installOs("win", WIN, 0), "win");
  assert.equal(installOs("win", WIN, 10), "win", "터치 노트북(윈도우)은 깔 수 있다");
  assert.equal(installOs("mac", IPHONE, 5), null, "아이폰을 맥으로 읽었다");
  assert.equal(installOs("mac", IPHONE, 0), null, "손가락 입력을 못 읽은(0) 아이폰을 맥으로 읽었다");
  assert.equal(installOs("mac", MAC, 5), null, "아이패드(데스크톱 꼴 + 손가락)를 맥으로 읽었다");
  assert.equal(installOs("linux", ANDROID, 5), null);
  assert.equal(installOs("linux", "X11; Linux x86_64", 0), null);
  assert.equal(installOs(null, "", 0), null);
});
t("L1 [앱 받기] 단추의 말", () => {
  assert.equal(noticeGetLabel("mac"), "Mac용 앱 받기");
  assert.equal(noticeGetLabel("win"), "Windows용 앱 받기");
  assert.equal(noticeGetLabel("linux"), null);
  assert.equal(noticeGetLabel(null), null);
});
t("M1 남은 컴퓨팅 크레딧 막대", () => {
  assert.deepEqual(noticeMeter({ used: 3, limit: 20 }), { left: 17, limit: 20, pct: 85 });
  assert.deepEqual(noticeMeter({ used: 2.5, limit: 20 }), { left: 17.5, limit: 20, pct: 88 });
  assert.deepEqual(noticeMeter({ used: 25, limit: 20 }), { left: 0, limit: 20, pct: 0 }, "넘어 쓴 만큼 음수가 됐다");
  assert.deepEqual(noticeMeter({ used: 0, limit: 20 }), { left: 20, limit: 20, pct: 100 });
  assert.equal(noticeMeter({ used: 3, limit: null }), null, "한도 없음에 막대를 그렸다");
  assert.equal(noticeMeter({ used: 0, limit: 0 }), null);
  assert.equal(noticeMeter(null), null); assert.equal(noticeMeter(undefined), null);
  assert.equal(noticeMeter({ used: Number.NaN, limit: 20 }), null);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
