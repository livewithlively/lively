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
  let footprint = legacy;
  window.fetch = async () => Response.json(footprint);
  const sessions = ["a", "b"].map(sid => ({ sid, node: "", label: sid }));
  async function open(many = false, projects = []) {
    const pending = many ? actions.confirmSessionPurgeMany({ sessions, projects, title: "일괄 삭제" })
      : actions.confirmSessionPurge({ sid: "a", title: "단일 삭제" });
    const current = () => document.querySelector(".ov-back:not(.closing) .ov-confirm");
    for (let i = 0; i < 100 && !current(); i++) await new Promise(r => setTimeout(r, 5));
    const dialog = current();
    const confirm = () => { dialog.querySelector(".btn-danger").click(); return pending; };
    return { dialog, confirm, pending };
  }
  const results = [];
  for (const many of [false, true]) {
    const { dialog, confirm } = await open(many);
    const ids = [...dialog.querySelectorAll("input:checked")].map(el => el.id);
    const text = dialog.textContent;
    const choice = await confirm();
    results.push({ ids, text, choices: many ? [...choice.values()] : [choice] });
  }
  const multi = await open();
  const clear = multi.dialog.querySelector(".sess-purge-head button");
  clear.click();
  const cleared = [clear.disabled, multi.dialog.querySelectorAll(":checked").length, multi.dialog.textContent];
  multi.dialog.querySelector("#pg-src").click();
  const rechecked = [clear.disabled, multi.dialog.textContent, await multi.confirm()];

  footprint = { tmux_session_id: "box", activities: 1 };
  const single = await open();
  const singleText = single.dialog.textContent;
  single.dialog.querySelector("#pg-ac").click();
  const unchecked = [single.dialog.textContent, await single.confirm()];

  footprint = { tmux_session_id: "box" };
  const empty = await open();
  const noOptions = !empty.dialog.querySelector(".ov-confirm-extra");
  empty.dialog.querySelector(".btn-ghost").click();
  const canceled = await empty.pending;

  const project = { id: 42, name: "교환", created_here: true };
  footprint = { ...legacy, projects: [project] };
  const batch = await open(true, [project]);
  batch.dialog.querySelector(".sess-purge-head button").click();
  const batchText = batch.dialog.textContent;
  const batchChoices = [...(await batch.confirm()).values()];
  return { results, cleared, rechecked, singleText, unchecked, noOptions, canceled, batchText, batchChoices };
}
const html = `<!doctype html><meta charset="utf-8"><body><pre id="out"></pre>
<script>${bundle.replace(/<\/script/gi, "<\\/script")}</script>
<script>(${check.toString()})().catch(e => String(e.stack)).then(r => {
  document.querySelector("#out").textContent = JSON.stringify(r) + "ENDRESULT";
})</script>`;
const out = readOut(await dumpDom(chrome, { html, prefix: "purge-dialog-" }));
assert.ok(out.text, out.out);
const data = JSON.parse(out.text);
assert.ok(Array.isArray(data.results), String(data));
const { results, cleared, rechecked, singleText, unchecked, noOptions, canceled, batchText, batchChoices } = data;
assert.deepEqual(results.map(r => r.choices.length), [1, 2]);
for (const { ids, text, choices } of results) {
  assert.deepEqual(ids, ["pg-src", "pg-ac"]);
  assert.match(text, /함께 지울 항목전체 해제/);
  assert.doesNotMatch(text, /지식은 그대로 남습니다|결과물은 남기고/);
  assert.doesNotMatch(text, /인용 원본/);
  for (const c of choices) {
    assert.deepEqual(c.sources, [2]);
    assert.ok(c.log && c.activities && !("knowledge" in c) && !("revert" in c));
  }
}
console.log("ok  단일·일괄 삭제 확인창과 요청에서 지식과 인용 원본을 제외한다");

assert.deepEqual(cleared.slice(0, 2), [true, 0]);
assert.match(cleared[2], /대화 기록만 삭제합니다/);
assert.equal(rechecked[0], false);
assert.doesNotMatch(rechecked[1], /대화 기록만 삭제합니다/);
assert.deepEqual(rechecked[2].sources, [2]);
assert.equal(rechecked[2].activities, false);
assert.match(singleText, /작업 기록 1건도 함께 지우기/);
assert.doesNotMatch(singleText, /함께 지울 항목|전체 해제|대화 기록만 삭제합니다/);
assert.match(unchecked[0], /대화 기록만 삭제합니다/);
assert.equal(unchecked[1].activities, false);
assert.ok(noOptions);
assert.equal(canceled, null);
assert.match(batchText, /프로젝트 폴더/);
assert.doesNotMatch(batchText, /대화 기록만 삭제합니다|교환/);
for (const c of batchChoices) {
  assert.ok(c.log && !c.activities);
  assert.deepEqual(c.sources, []);
  assert.deepEqual(c.projects, []);
}
console.log("ok  추가 항목 수별 표시, 전체 해제와 재선택, 취소, 필수 프로젝트 경고");
