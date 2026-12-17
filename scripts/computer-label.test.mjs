// «돌아가는 컴퓨터» 는 컴퓨터 id 가 아니라 컴퓨터 이름 (원준 2026-12-17: «컴퓨터 이름을 띄워야 하는데 컴퓨터 id 를 띄우는 문제»).
//  web/lib/node-platform.ts computerLabel 을 값으로 고정한다. 화면(설정 창 · 곁칸 머리)은 scripts/chat-node-coord-runtime.test.mjs Q1~Q4.
//  엣지 표:
//   C1 좌표 없음(null · 빈 글 · 공백) → «중앙 컴퓨터»
//   C2 세션 호스트 좌표 → 이름이 있어도 «중앙 컴퓨터»(호스트 이름·id 가 새지 않는다)
//   C3 멤버 PC · 행 배지에 이름 → 그 이름
//   C4 멤버 PC · 이름 끝 «.local»(대소문자 무시) → 뗀 이름
//   C5 멤버 PC · 배지에 이름 없음 · 노드 목록에서 기억한 이름 → 기억한 이름
//   C6 멤버 PC · 이름이 어디에도 없음 → id (이름을 지어내지 않는다)
//   C7 배지 이름과 기억한 이름이 다르면 → 배지(그 행이 말하는 이름)
//   C8 이름 없는 노드 목록이 와도 앞서 기억한 이름을 지우지 않는다 / 공백뿐인 배지 이름은 이름이 아니다(C5·C6 갈래)
//   C9 이름이 «.local» 뿐이라 떼면 빈 글 → id
//   C10 기억 표를 비우면(clearNodePlatforms) 이름도 사라진다
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import path from "node:path";

const ROOT = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");   // 빨강 입증용 — 옛 소스 트리를 가리킬 수 있다
const code = buildSync({ entryPoints: [path.join(ROOT, "web/lib/node-platform.ts")], bundle: true, format: "esm", write: false, platform: "browser", logLevel: "silent" }).outputFiles[0].text;
const M = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
let pass = 0, fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok  ${name}`); return; }
  fail++; console.error(`FAIL  ${name}${detail !== undefined ? " — 실제 " + JSON.stringify(detail) : ""}`);
};
const label = (...a) => (typeof M.computerLabel === "function" ? M.computerLabel(...a) : "(computerLabel 없음)");
const HOST = "sesshost-lively-46e3-i-0abc123def4567890";
M.clearNodePlatforms();

ok(typeof M.computerLabel === "function", "배선 · computerLabel 이 내보내져 있다");
ok(label(null) === "중앙 컴퓨터" && label(undefined) === "중앙 컴퓨터" && label("") === "중앙 컴퓨터" && label("   ") === "중앙 컴퓨터", "C1 좌표 없음 → 중앙 컴퓨터", [label(null), label("")]);
ok(label(HOST, "호스트이름") === "중앙 컴퓨터", "C2 세션 호스트 → 이름이 있어도 중앙 컴퓨터", label(HOST, "호스트이름"));
ok(label("desktop-h5vvtbv", "사무실 모니터 PC") === "사무실 모니터 PC", "C3 멤버 PC · 배지 이름 → 그 이름", label("desktop-h5vvtbv", "사무실 모니터 PC"));
ok(label("laibeulliui-macmini", "laibeulliui-Macmini.local") === "laibeulliui-Macmini" && label("x", "Foo.LOCAL") === "Foo", "C4 «.local» 을 뗀다(대소문자 무시)", [label("laibeulliui-macmini", "laibeulliui-Macmini.local"), label("x", "Foo.LOCAL")]);
ok(label("desktop-h5vvtbv") === "desktop-h5vvtbv", "C6 이름이 어디에도 없으면 id(지어내지 않는다)", label("desktop-h5vvtbv"));

M.rememberNodePlatforms([{ id: "desktop-h5vvtbv", name: "사무실 모니터 PC", platform: "win32" }, { id: "verui-macbookpro", name: "장원준의 MacBookPro", platform: "darwin" }]);
ok(label("desktop-h5vvtbv") === "사무실 모니터 PC" && label("verui-macbookpro", null) === "장원준의 MacBookPro", "C5 배지에 이름이 없으면 노드 목록에서 기억한 이름", [label("desktop-h5vvtbv"), label("verui-macbookpro", null)]);
ok(label("desktop-h5vvtbv", "다른 이름") === "다른 이름", "C7 배지 이름이 기억한 이름보다 앞선다", label("desktop-h5vvtbv", "다른 이름"));
M.rememberNodePlatforms([{ id: "desktop-h5vvtbv", name: "", platform: "win32" }, { id: "verui-macbookpro", platform: "darwin" }]);
ok(label("desktop-h5vvtbv") === "사무실 모니터 PC" && label("verui-macbookpro") === "장원준의 MacBookPro", "C8 이름 없는 노드 목록이 와도 앞서 기억한 이름을 지우지 않는다", [label("desktop-h5vvtbv"), label("verui-macbookpro")]);
ok(label("desktop-h5vvtbv", "   ") === "사무실 모니터 PC", "C8 공백뿐인 배지 이름은 이름이 아니다 → 기억한 이름", label("desktop-h5vvtbv", "   "));
ok(label("zzz", ".local") === "zzz", "C9 이름이 .local 뿐이면 id", label("zzz", ".local"));
M.clearNodePlatforms();
ok(label("desktop-h5vvtbv") === "desktop-h5vvtbv", "C10 기억 표를 비우면 이름도 사라진다", label("desktop-h5vvtbv"));

console.log(`\n${pass} passed, ${fail} failed — computerLabel`);
process.exit(fail ? 1 : 0);
