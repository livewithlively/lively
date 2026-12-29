// 스크럼 쓰기 칸의 [슬랙에 올리기] · [슬랙 설정](#2157)이 언제 보이나(#6805). 올릴 곳은 그날의 스크럼 리마인더 글이라, 리마인더가 없는 워크스페이스에서는 눌러도 늘 실패한다.
//  애자일이 기본 앱이 되면서 그런 워크스페이스에도 이 화면이 선다 — 거기서는 두 단추를 내지 않고 [슬랙 형식으로 복사]만 남긴다.
//  실제 모듈을 최소 화면 위에 그려 잰다. 실행: node scripts/agile-slack-controls.test.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import { loadAppModule } from "./app-ui-load.mjs";

let pass = 0, fail = 0;
const ok = (cond, name, got) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name} (got ${inspect(got, { depth: 4, breakLength: 200 })})`); } };

/** 이 모듈이 쓰는 만큼의 요소. */
class El {
  className = ""; children = []; hidden = false; disabled = false;
  get classList() {
    const has = () => this.className.split(/\s+/).filter(Boolean), put = (xs) => { this.className = [...new Set(xs)].join(" "); };
    return { contains: (c) => has().includes(c), add: (...cs) => put([...has(), ...cs]), remove: (...cs) => put(has().filter((c) => !cs.includes(c))),
      toggle: (c, on) => put(on ? [...has(), c] : has().filter((x) => x !== c)) };
  }
  get textContent() { return this.children.map((c) => c.textContent).join(""); }
  set textContent(t) { this.children = t ? [{ textContent: String(t) }] : []; }
  append(...xs) { this.children.push(...xs); }
  replaceChildren(...xs) { this.children = xs; }
  setAttribute() {}
  find(cls) { for (const c of this.children) { if (!(c instanceof El)) continue; const hit = c.classList.contains(cls) ? c : c.find(cls); if (hit) return hit; } return null; }
}
globalThis.document = { createElement: () => new El(), createTextNode: (t) => ({ textContent: t }) };
const { scrumSlackControls } = await loadAppModule("apps/builtin/agile/ui/slack-publish.ts", { "@lively/ui": "export const toast = () => {};", "@lively/shell": "export const api = (...a) => globalThis.slackApi(...a);" });

const EMPTY = { config: null, post: null, computers: [], logins: [], channels: [], slack_users: [] }, SAVED = { computer: "c1", vault_item: null, channel: "C0TEST0001" };
const ONLY_COPY = "복사(으뜸)", ALL = "올리기 · 복사 · 설정";
/** 보이는 단추 — 쓰기 칸의 위 · 아래 두 자리가 같아야 한다. */
const seen = (made) => [...new Set(made.map(({ root, copy }) => {
  const post = !root.find("aj-slack-post").hidden, set = !root.find("aj-slack-settings").hidden, main = copy.classList.contains("aj-primary");
  return !copy.hidden && post && set && !main ? ALL : !copy.hidden && !post && !set && main ? ONLY_COPY : inspect({ post, set, main, copy: !copy.hidden });
}))].join(" / ");
for (const [name, answer, want] of [
  ["C1 리마인더도 저장한 설정도 없으면 복사만 남는다", { ...EMPTY, reminder: false }, ONLY_COPY],
  ["C2 리마인더가 올라오면 올리기와 설정이 함께 보인다", { ...EMPTY, reminder: true }, ALL],
  ["C3 설정해 둔 사람에게는 리마인더가 없는 동안에도 보인다", { ...EMPTY, config: SAVED, reminder: false }, ALL],
  ["C4 설정을 읽지 못하면(권한 없음 등) 복사만 남는다", null, ONLY_COPY],
]) {
  globalThis.slackApi = async () => { if (!answer) throw new Error("403"); return answer; };
  const controls = scrumSlackControls("2026-12-24", async () => {});
  const made = ["head", "foot"].map((p) => { const copy = new El(); copy.className = `aj-chip aj-primary aj-copy aj-copy-${p}`; return { root: controls.mount(p, copy), copy }; });
  const before = seen(made);
  controls.start();
  await new Promise((r) => setTimeout(r));
  ok(before === ONLY_COPY && seen(made) === want, `${name} · 답이 오기 전에는 복사만 보인다`, [before, seen(made)]);
  controls.dispose();
}
//  단추의 꼴(.aj-chip)이 display 를 정하고 있어, 이 규칙이 없으면 hidden 을 달아도 그대로 보인다.
ok(/\.aj-page \[hidden\][^{]*\{ display: none !important; \}/.test(readFileSync(join(import.meta.dirname, "../apps/builtin/agile/ui/agile.css"), "utf8")), "C5 이 화면에서 hidden 은 언제나 감춘다");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
