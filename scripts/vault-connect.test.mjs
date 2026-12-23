// 암호 관리(#5918) — «이 컴퓨터를 연결할 수 있나» 판정(apps/builtin/passwords/ui/connect.ts)과 화면 배선.
//  원준 2026-12-06 «연결된 컴퓨터 없음 / 라이블리 데스크톱 앱에서 이 화면을 열고 [이 컴퓨터 연결하기]를 누르세요?? 이건 왜이러니» —
//   데스크톱 앱(v0.1.433, 열쇠 다리 없음) 안에서 보는데 «데스크톱 앱에서 여세요» 라고 했다. 할 일은 «앱을 새 버전으로» 였다.
//
//  사양 엣지 표 — 행마다 시험이 있다
//   C1 다리 있음 · 이 컴퓨터 연결됨                 → ok · 할 일 없음
//   C2 다리 있음 · 이 컴퓨터 연결 전(다른 컴퓨터 있어도) → warn · [이 컴퓨터 연결하기]
//   C3 앱 안 · 다리 없음(구 앱) · 연결 0대          → warn · 앱을 새 버전으로(«데스크톱 앱에서 여세요» 가 아니다)
//   C3b 앱 안 · 다리 없음 · 다른 컴퓨터 연결 1대(경계)  → 여전히 «새 버전으로» · 다른 컴퓨터 수를 함께 말한다
//   C4 앱 밖(웹 브라우저) · 연결 1대 이상(경계 1)     → ok · 연결된 컴퓨터 N대
//   C5 앱 밖 · 연결 0대(경계)                      → warn · 데스크톱 앱 받기 · «웹 브라우저로 보고 있다» 고 말한다
//   C6 연결 수가 비었거나 이상함(undefined · NaN · 음수 · 소수) → 0 대로 읽는다(«NaN대» 가 화면에 나오지 않는다)
//   W1 화면의 두 자리(왼쪽 아래 상태 · [연결된 컴퓨터] 화면)가 이 판정 하나를 쓴다 — 옛 문구의 사본이 남아 있지 않다
//   W2 구 앱의 [다시 시작] 버튼은 발치 띠와 같은 업데이트 다리(desktop-update)를 쓴다
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect, isDeepStrictEqual } from "node:util";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return ""; } };
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${got === undefined ? "" : ` (got ${inspect(got, { depth: 4, breakLength: Infinity })})`}`); } };
const eq = (got, want, name) => ok(isDeepStrictEqual(got, want), name, got);

let M = null, err = "";
try { M = await loadAppModule("apps/builtin/passwords/ui/connect.ts"); } catch (e) { err = String(e && e.message); }
ok(!!M && typeof M.connectState === "function", "W0 판정이 잎 모듈(connect.ts)에 있다", err);

if (M) {
  const c = (bridge, inDesktop, thisDevice, active) => M.connectState({ bridge, inDesktop, thisDevice, active });
  const ta = (s) => [s.tone, s.action];
  const OLD_WRONG = "데스크톱 앱에서 이 화면을 열고 [이 컴퓨터 연결하기]를 누르세요";

  // C1 · C2
  eq(ta(c(true, true, true, 1)), ["ok", null], "C1 다리 있고 이 컴퓨터가 연결돼 있으면 할 일이 없다");
  eq([ta(c(true, true, false, 0)), ta(c(true, true, false, 3))], [["warn", "register"], ["warn", "register"]], "C2 다리 있고 연결 전이면 [이 컴퓨터 연결하기] — 다른 컴퓨터가 연결돼 있어도");

  // C3 — 이번 버그
  const old0 = c(false, true, false, 0), old1 = c(false, true, false, 1);
  eq([ta(old0), ta(old1)], [["warn", "update"], ["warn", "update"]], "C3 데스크톱 앱 안인데 다리가 없으면(구 앱) 할 일은 «새 버전으로» 다 — 연결 수와 상관없이");
  ok(!old0.sub.includes(OLD_WRONG) && !old0.title.includes("연결된 컴퓨터 없음") && /새 버전/.test(old0.title + old0.sub), "C3 구 앱 안에서 «데스크톱 앱에서 여세요» 라고 하지 않고 새 버전을 말한다", old0);
  ok(!/다른 컴퓨터/.test(old0.sub) && /다른 컴퓨터 1대/.test(old1.sub), "C3b 다른 컴퓨터가 연결돼 있으면 그 수를 함께 말한다(0대면 말하지 않는다)", [old0.sub, old1.sub]);

  // C4 · C5
  const web1 = c(false, false, false, 1), web2 = c(false, false, false, 2), web0 = c(false, false, false, 0);
  eq([ta(web1), web1.title, web2.title], [["ok", null], "연결된 컴퓨터 1대", "연결된 컴퓨터 2대"], "C4 웹 브라우저에서 연결된 컴퓨터가 있으면 ok · 그 수");
  eq(ta(web0), ["warn", "download"], "C5 웹 브라우저 · 연결 0대 → 데스크톱 앱 받기");
  ok(/웹 브라우저/.test(web0.sub), "C5 웹 브라우저로 보고 있다는 사실을 말한다(왜 여기서 연결이 안 되는지)", web0.sub);

  // C6
  const odd = [undefined, NaN, -2, 1.7, "3"].map((a) => c(false, false, false, a));
  eq(odd.map((s) => s.title), ["연결된 컴퓨터 없음", "연결된 컴퓨터 없음", "연결된 컴퓨터 없음", "연결된 컴퓨터 1대", "연결된 컴퓨터 3대"], "C6 연결 수가 비었거나 이상하면 0 으로 읽고 소수는 내린다");
  ok(odd.every((s) => !/NaN|undefined|-\d/.test(s.title + s.sub)), "C6 화면 문구에 NaN · undefined · 음수가 나오지 않는다", odd.map((s) => s.title));
}

// W1 · W2 — 배선
const PW = code(read("apps/builtin/passwords/ui/app.ts"));
const dev = (PW.match(/function deviceStatus\(st: VState\): HTMLElement \{[\s\S]*?\n\}/) || [""])[0];
const devView = (PW.match(/function renderDevices[\s\S]*?\n\}/) || [""])[0];
ok(/const c = connectState\(st\);/.test(dev) && /connectActionEl\(st, c\.action, true\)/.test(dev), "W1 왼쪽 아래 상태가 판정을 쓴다", dev.slice(0, 200));
ok(/const cs = connectState\(st\);/.test(devView) && /connectActionEl\(st, cs\.action\)/.test(devView), "W1 [연결된 컴퓨터] 화면이 같은 판정을 쓴다", devView.slice(0, 120));
ok(/connectStateOf\(\{ bridge: !!vaultBridge\(\), inDesktop: inDesktopApp\(\), thisDevice: !!st\.this_device, active: st\.devices\.filter\(\(d\) => !d\.revoked_at\)\.length \}\)/.test(PW)
  && /const inDesktopApp = \(\): boolean => !!\(window as unknown as \{ livelyDesktop\?: unknown \}\)\.livelyDesktop;/.test(PW), "W1 화면은 사실(다리 · 앱 안 · 이 컴퓨터 · 연결 수)만 모아 넘긴다");
ok(!PW.includes("라이블리 데스크톱 앱에서 이 화면을 열고 [이 컴퓨터 연결하기]를 누르세요.") && !PW.includes("라이블리 데스크톱 앱을 열고 [암호 관리] ▸ [이 컴퓨터 연결하기]를 누르세요."), "W1 옛 문구의 사본이 화면에 남아 있지 않다");
ok(/void desktopUpdateState\(\)\.then/.test(PW) && /void applyDesktopUpdate\(\);/.test(PW) && /import \{[^}]*applyDesktopUpdate, desktopUpdateState[^}]*\} from '@lively\/shell'/.test(PW) && /export \{ applyDesktopUpdate, desktopUpdateState \} from '\.\/desktop-update\.js'/.test(read("web/app-shell.ts")), "W2 구 앱의 [다시 시작]은 발치 띠와 같은 업데이트 다리를 쓴다");
const DU = code(read("web/desktop-update.ts"));
ok(/export async function desktopUpdateState\(\): Promise<UpdateState \| null> \{\s*const b = bridge\(\);\s*if \(!b\) return null;/.test(DU) && /export function applyDesktopUpdate\(\): Promise<void> \{ return apply\(\); \}/.test(DU), "W2 업데이트 다리가 없는 판(브라우저 · 아주 옛 앱)에서는 상태가 null 이다");

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
