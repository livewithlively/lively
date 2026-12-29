// 예전 서버가 지식 목록을 보내도 단일·일괄 삭제 확인창과 요청에는 실리지 않는다.
import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { dumpDom, findChrome, readOut } from "./headless-chrome.mjs";

const chrome = findChrome();
if (!chrome) { console.log("skip  세션 삭제 확인창 (크롬 없음)"); process.exit(0); }
const bundle = buildSync({
  entryPoints: ["web/session-actions.ts"], bundle: true, write: false, format: "iife", globalName: "actions",
}).outputFiles[0].text;

async function check() {
  const legacy = {
    tmux_session_id: "box", knowledge_created: [{ name: "made" }], knowledge_edited: [{ name: "edited" }],
    sources: [{ id: 1, linked: true, title: "인용 원본" }, { id: 2, linked: false, title: "미연결 원본" }],
    activities: 1,
  };
  window.fetch = async () => Response.json(legacy);
  const results = [];
  for (const many of [false, true]) {
    const sessions = ["a", "b"].map(sid => ({ sid, node: "", label: sid }));
    const previous = document.querySelector(".ov-confirm");
    const pending = many ? actions.confirmSessionPurgeMany({ sessions, title: "일괄 삭제" })
      : actions.confirmSessionPurge({ sid: "a", title: "단일 삭제" });
    const current = () => [...document.querySelectorAll(".ov-confirm")].find(el => el !== previous);
    for (let i = 0; i < 100 && !current(); i++)
      await new Promise(r => setTimeout(r, 5));
    const dialog = current();
    const ids = [...dialog.querySelectorAll("input")].map(el => el.id);
    const text = dialog.textContent;
    dialog.querySelector(".btn-danger").click();
    const choice = await pending;
    results.push({ ids, text, choices: many ? [...choice.values()] : [choice] });
  }
  return results;
}
const html = `<!doctype html><meta charset="utf-8"><body><pre id="out"></pre>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${check.toString()})().catch(e => String(e.stack)).then(r => {
  document.querySelector("#out").textContent = JSON.stringify(r) + "ENDRESULT";
})</script>`;
const out = readOut(await dumpDom(chrome, { html, prefix: "purge-dialog-" }));
assert.ok(out.text, out.out);
const results = JSON.parse(out.text);
assert.ok(Array.isArray(results), String(results));
assert.deepEqual(results.map(r => r.choices.length), [1, 2]);
for (const { ids, text, choices } of results) {
  assert.deepEqual(ids, ["pg-src", "pg-ac"]);
  assert.match(text, /지식은 그대로 남습니다/);
  assert.doesNotMatch(text, /인용 원본/);
  for (const c of choices) {
    assert.deepEqual(c.sources, [2]);
    assert.ok(c.log && c.activities && !("knowledge" in c) && !("revert" in c));
  }
}
console.log("ok  단일·일괄 삭제 확인창과 요청에서 지식과 인용 원본을 제외한다");
