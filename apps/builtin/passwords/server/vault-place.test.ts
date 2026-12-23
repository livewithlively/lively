import { strict as assert } from "node:assert";
import test from "node:test";
import type { HostSummary } from "../../../../src/browser/relay.js";
import { useLively } from "./lively.js";

const { livelyFor } = await import(new URL("../../../../dist/apps/builtin-servers.js", import.meta.url).href) as typeof import("../../../../src/apps/builtin-servers.js");
useLively(await livelyFor("passwords"));
const { fillPlace } = await import("./tools.js");

// ── 암호 관리 — 넣을 컴퓨터 판정(#6211) ─────────────────────────────────────────────────────────
//  상민 2026-12-14: 맥미니에 저장한 로그인을, 맥북 브라우저를 쓰는 AI 가 넣으려 하면 «그 컴퓨터에 없다» 로 끝나고 어디서 하면 되는지 몰랐다.
//  사양 엣지 표 — 행마다 단언이 있다
//   F1 명령이 갈 컴퓨터를 모르면(옛 화면 — 열쇠 번호 없음 · 고를 컴퓨터 없음) 판정하지 않는다(null — 종전대로 화면이 판정)
//   F2 컴퓨터에만 있는 로그인 · 그 컴퓨터로 간다 → null(넣는다)
//   F3 ★ 컴퓨터에만 있는 로그인 · 다른 컴퓨터로 간다 · 가진 컴퓨터가 연결돼 있다 → other_computer + computer 에 줄 이름
//   F4 ★ 같은데 가진 컴퓨터가 연결돼 있지 않다 → computer_off(켜 달라 · 가져오게 하라 · 그 전엔 handoff)
//   F5 가진 컴퓨터가 모두 끊겼다(연결 해제) → null — 뒤의 device_gone 이 알린다
//   F6 서버 로그인(공유 그룹) · 연결된 컴퓨터로 간다 → null
//   F7 서버 로그인 · [암호 관리]에 연결 안 된 컴퓨터로 간다 · 연결된 다른 컴퓨터가 켜져 있다 → other_computer
const host = (computer: string, name: string, vault_key: string | null): HostSummary => ({
  id: `h-${computer}`, connected_at: 0, active_at: 0, focused: false, sessions: [], app: null, platform: "darwin", silent: false,
  computer, name, node: null, vault_key,
});
const MINI = host("c-mini", "laibeulliui-Macmini", "a".repeat(24));
const BOOK = host("c-book", "Sangmin-MacBookAir", "b".repeat(24));
const OLD = host("h-old", "맥 컴퓨터 1234", null);
const labels = new Map([["a".repeat(24), "laibeulliui-Macmini"], ["b".repeat(24), "Sangmin-MacBookAir"]]);
const onMini = { title: "깃허브", store: "device" as const, holders: ["a".repeat(24)] };
const group = { title: "팀 노션", store: "server" as const, holders: [] };

test("F1~F7 넣을 컴퓨터 판정", () => {
  assert.equal(fillPlace(onMini, null, ["a".repeat(24)], [MINI], labels), null, "F1 고를 컴퓨터가 없는데 판정했다");
  assert.equal(fillPlace(onMini, OLD, ["a".repeat(24)], [MINI, OLD], labels), null, "F1 옛 화면(열쇠 번호 모름)인데 판정했다");
  assert.equal(fillPlace(onMini, MINI, ["a".repeat(24), "b".repeat(24)], [MINI, BOOK], labels), null, "F2 가진 컴퓨터로 가는데 막았다");
  const f3 = fillPlace(onMini, BOOK, ["a".repeat(24), "b".repeat(24)], [MINI, BOOK], labels);
  assert.equal(f3?.reason, "other_computer", "F3 ★ 다른 컴퓨터로 가는데 막지 않았다");
  assert.match(f3!.message, /computer: "laibeulliui-Macmini"/, "F3 ★ 어느 컴퓨터를 고르면 되는지 말하지 않았다");
  assert.match(f3!.message, /Sangmin-MacBookAir/, "F3 지금 어느 컴퓨터를 쓰는지 말하지 않았다");
  const f4 = fillPlace(onMini, BOOK, ["a".repeat(24), "b".repeat(24)], [BOOK], labels);
  assert.equal(f4?.reason, "computer_off", "F4 ★ 가진 컴퓨터가 꺼졌는데 판정이 다르다");
  assert.match(f4!.message, /browser_handoff/);
  assert.match(f4!.message, /laibeulliui-Macmini/, "F4 어느 컴퓨터에 있는지 말하지 않았다");
  assert.equal(fillPlace(onMini, BOOK, ["b".repeat(24)], [BOOK], labels), null, "F5 가진 컴퓨터가 끊긴 로그인을 여기서 판정했다(device_gone 의 몫)");
  assert.equal(fillPlace(group, BOOK, ["a".repeat(24), "b".repeat(24)], [MINI, BOOK], labels), null, "F6 연결된 컴퓨터에서 서버 로그인을 막았다");
  const f7 = fillPlace(group, BOOK, ["a".repeat(24)], [MINI, BOOK], labels);
  assert.equal(f7?.reason, "other_computer", "F7 연결 안 된 컴퓨터로 서버 로그인을 보냈다");
  assert.match(f7!.message, /연결되지 않은 컴퓨터/);
});
