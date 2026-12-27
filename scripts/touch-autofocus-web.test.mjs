// 손가락 기기에서는 화면이 뜨자마자 입력 칸에 커서를 두지 않는다(#6197, 2026-12-14).
//  휴대폰 앱의 웹뷰(iOS)는 그 커서에 키보드를 곧바로 올려 화면을 밀어 올렸다 — 로그인 직후 홈에서 머리줄(탐색 · 알림)이
//  가려져 아무 데도 못 갔다(시뮬레이터 실측). 모바일 사파리는 사람 손 없이 키보드를 올리지 않아 그동안 드러나지 않았다.
//  판정 조각(web/lib/touch-only.ts)은 컴파일된 모듈로 돌리고, 두 입력 칸이 그 판정을 거치는지는 소스로 본다.
import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mod = join(root, "public/app/lib/touch-only.js");

test("T1 판정 — 손가락만(hover 없음 · 굵은 포인터)일 때만 참 · matchMedia 가 없거나 던지면 거짓", { skip: !existsSync(mod) && "빌드 없음(public/app/lib/touch-only.js)" }, async () => {
  const { touchOnly } = await import(mod);
  const asked = [];
  const mm = (answer) => (q) => { asked.push(q); return { matches: answer }; };
  assert.equal(touchOnly(mm(true)), true);
  assert.equal(touchOnly(mm(false)), false);
  assert.deepEqual([...new Set(asked)], ["(hover: none) and (pointer: coarse)"], "판정은 포인터로 한다(폭이 아니라 — iPad+트랙패드는 마우스다)");
  assert.equal(touchOnly(null), false);
  assert.equal(touchOnly(() => { throw new Error("no media"); }), false);
});

test("T2 배선 — 홈의 시키는 칸 · 프로젝트의 새 세션 칸이 자동 커서 전에 그 판정을 거친다", () => {
  const comp = readFileSync(join(root, "web/v2/launch-composer.ts"), "utf8");
  const views = readFileSync(join(root, "web/v2/views.ts"), "utf8");
  const parts = readFileSync(join(root, "web/v2/panes-parts.ts"), "utf8");
  for (const [name, src] of [["launch-composer.ts", comp], ["panes-parts.ts", parts]]) {
    assert.match(src, /import \{ [^}]*\btouchOnly\b[^}]*\} from '\.\.\/lib\/touch-only\.js';/, `${name}: 판정을 들여오지 않는다`);
  }
  //  홈 — 화면이 뜬 직후의 커서. 칸의 settle() 하나가 커서를 두고, 홈은 그것만 부른다.
  assert.match(comp, /settle\(\) \{\s*grow\(\);\s*if \(!touchOnly\(\)\) ta\.focus\(\);/, "launch-composer.ts: 홈의 자동 커서가 손가락 기기에서도 돈다");
  const home = views.slice(views.indexOf("export function renderHome"), views.indexOf("export function renderInbox"));
  assert.match(home, /window\.setTimeout\(settle, 30\);/, "views.ts: 홈이 그 자리를 거치지 않는다");
  assert.ok(home.length > 1000 && !/\.focus\(\)/.test(home), "views.ts: 홈이 따로 커서를 둔다");
  //  프로젝트 — 칸을 새로 세울 때의 커서
  assert.match(parts, /if \(fresh && !handIsElsewhere\(\) && !touchOnly\(\)\) ta\.focus\(\);/, "panes-parts.ts: 새 세션 칸의 자동 커서가 손가락 기기에서도 돈다");
});
