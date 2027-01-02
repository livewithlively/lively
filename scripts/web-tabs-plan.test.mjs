// #7109 웹 탭 줄의 꼴(web/lib/web-tabs-plan.ts) — 이름이 들어가면 이름, 아니면 그림. 켜진 탭은 늘 이름을 지키고 가까운 이웃이 먼저 이름을 받는다.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const r = await build({ entryPoints: [path.join(root, "web/lib/web-tabs-plan.ts")], bundle: true, format: "esm", write: false });
const { planWebTabs, WTS } = await import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].text).toString("base64"));
let bad = 0;
const check = (ok, name, got) => { console.log((ok ? "ok   " : "FAIL ") + name + (ok ? "" : " — 실제 " + JSON.stringify(got))); if (!ok) bad++; };
const named = (p) => p.named.flatMap((b, i) => (b ? [i] : []));
const fits = (n) => WTS.on + (n - 1) * (WTS.name + WTS.gap);
let p = planWebTabs(1, 0, 200); check(p.mode === "labels", "P1 탭 하나는 늘 이름", p);
p = planWebTabs(3, 1, fits(3)); check(p.mode === "labels" && named(p).length === 3, "P2 딱 들어가면 이름", p);
p = planWebTabs(3, 1, fits(3) - 1); check(p.mode === "line" && named(p).includes(1), "P3 1px 모자라면 한 줄 꼴 — 켜진 탭은 이름을 지킨다", p);
p = planWebTabs(11, 4, 240); check(p.mode === "line" && JSON.stringify(named(p)) === "[4]", "P5 좁으면 켜진 탭만 이름", p);
p = planWebTabs(11, 4, 620); check(p.mode === "line" && named(p).includes(4) && named(p).includes(3) && !named(p).includes(0), "P6 남는 폭은 가까운 이웃부터", p);
p = planWebTabs(11, 0, 620); check(named(p).includes(0) && named(p).includes(1), "P7 첫 탭이 켜져도 이웃이 이름을 받는다", p);
p = planWebTabs(5, -1, 200); check(p.mode === "line" && p.named.length === 5, "P8 켜진 탭이 없어도 죽지 않는다", p);
p = planWebTabs(11, 4, 0); check(p.mode === "labels", "P9 숨어 폭이 0 이면 판정을 미룬다(보이면 다시 잰다)", p);
for (let w = 100; w < 1600; w += 7) { const q = planWebTabs(11, 5, w); if (!q.named[5]) { check(false, "P10 켜진 탭은 늘 이름", { w, q }); break; } }
process.exit(bad ? 1 : 0);
