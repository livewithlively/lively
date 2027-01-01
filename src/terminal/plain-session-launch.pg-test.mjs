// #6933. 고른 것이 없는 대화를 중앙의 격리 환경에서 실제로 띄운다. createSession과 데이터베이스는 진짜이고, 터미널과 구성원 경계만 가짜 중계로 대신한다.
//
//  사양(경우 → 기대):
//   H1  클로드, 코덱스 · 새 대화(관리형, 자체 설치)       → 대화별 설정 폴더가 없다. 폴더 환경값과 자동 업데이트 끔 표시가 없다. 자격 파일에는 세션 자격만 있다
//   H1b 훅 연결이 없는 계정(설치 기록이 없음)            → 그래도 열린다. 무언가를 고른 대화와 꼭 실행할 훅이 있는 대화는 409
//   H1c 자격 파일을 쓴 대화의 종료 보고                 → 전용 자격의 보고를 받는 실행으로 적는다
//   H15 자격 파일을 쓰지 못함                         → 남아 있던 파일을 지우고 구성원의 로그인으로 열며, 종료 보고도 공용 로그인으로 받는다
//   H15b 자격을 만들지 못함                          → 까닭을 실행 기록에 남기고 구성원의 로그인으로 열며, 종료 보고도 공용 로그인으로 받는다
//   H16 자격 파일을 쓰지 않는 대화(다른 AI 도구)         → 파일도 전용 자격도 없이 종전대로 연다
//   A1  이어서 새 번호로 연다 · 그사이 기본 담당이 바뀜    → 판을 띄우는 명령을 보낼 때 이미 새 번호에 맡던 담당이 적혀 있다
//   A2  담당을 바꾸고 닫았다가 다시 연다. 하네스는 말을 하기 전에도 대화 번호와 파일 자리를 보고한다
//        · 그 자리에 파일이 없고 요청한 적도 없다         → 새 담당의 새 대화로 연다
//        · 주고받은 말이 있다                         → 문답만 옮긴 사본으로 이어 연다
//        · 파일은 없는데 요청한 기록이 있다 / 파일이 있는지 확인하지 못했다 → 409. 아무것도 띄우지 않는다
//        · 복제하거나 이어 연 대화에서 아직 말을 하지 않았다   → 원래 대화에 이력이 없어도, 초대받은 사람이 복제했어도 409. 이어받은 문답을 잃지 않는다
//        · 코덱스는 말을 하기 전에 번호를 알리지 않는다        → 담당을 저장하는 자리에서 409. 대화는 켜진 채로 둔다
//   E   요청을 처리하는 중에 사람이 대화를 종료하거나 지우거나 휴지통으로 보낸다. 이미 꺼진 대화도 같다 → 그 요청을 바로 닫는다. 답을 마쳤으면 완료다
//       · 대기열에 있는 글은 다시 열면 보낸다   → 그 요청은 남긴다. 완전히 지우면 보낼 곳이 없어 함께 닫는다
//       · 화면이 곧바로 다시 열려고 닫는다       → 하던 요청을 남겨 다시 연 대화가 이어 적게 한다
import "../../scripts/test-apps-root.mjs";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import fs from "node:fs";
import {createServer} from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { flowTest, until } from "../messenger/test-world.mjs";

if (process.platform === "win32") { console.log("ok  관리형 서버와 격리 환경은 리눅스와 맥에만 있다"); process.exit(0); }
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "plain-launch-")), at = (...p) => path.join(root, ...p);
const home = at("members", "box_alpha"), sent = at("sent.json"), hold = at("hold"), refuse = at("refuse"), blind = at("blind"), alive = at("alive"), seen = at("member.log");
const write = (file, body, mode = 0o644) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, body, {mode}); return file; };
const program = (name, body) => write(at("tools", name), `#!/bin/sh\n${body}\n`, 0o755);
// 구성원 경계. refuse가 있으면 자격 파일을 쓰는 명령만, blind가 있으면 대화 파일을 보는 명령만 거절한다.
const inMember = program("member", `shift 2
HOME="${home}"; export HOME
printf '%s\\n' "$*" | tr '\\n' ' ' | cut -c1-400 >> "${seen}"; echo >> "${seen}"
if [ -e "${refuse}" ]; then case "$*" in *session-tokens*) case "$*" in *"rm -rf"*) ;; *) cat > /dev/null; exit 1;; esac;; esac; fi
if [ -e "${blind}" ]; then case "$*" in *.jsonl*) exit 1;; esac; fi
exec "$@"`);
// 터미널 중계. 판을 띄우는 명령을 받으면 적어 두고, hold가 있으면 없어질 때까지 답하지 않는다. 띄운 판만 떠 있다고 답한다.
const relay = write(at("tools", "relay"), `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(process.argv.indexOf("--relay") + 1);
const seat = flag => ${JSON.stringify(alive)} + "/" + args[args.indexOf(flag) + 1];
if (args.includes("has-session") && !fs.existsSync(seat("-t"))) { console.error("can't find session: " + args[args.indexOf("-t") + 1]); process.exit(1); }
if (args.includes("kill-session")) fs.rmSync(seat("-t"), {force:true});
if (args.includes("new-session")) {
  fs.writeFileSync(seat("-s"), "");
  fs.writeFileSync(${JSON.stringify(sent)} + ".part", JSON.stringify(args)); fs.renameSync(${JSON.stringify(sent)} + ".part", ${JSON.stringify(sent)});
  for (let i = 0; i < 400 && fs.existsSync(${JSON.stringify(hold)}); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
}
`, 0o755);
for (const bin of ["claude", "codex", "grok"]) program(bin, "exit 0");
fs.symlinkSync(process.execPath, at("tools", "node"));
for (const dir of ["gateway", "shared", "alive"]) fs.mkdirSync(at(dir));
Object.assign(process.env, {
  HOME:at("gateway"), TERMINAL_ROOT_SHARED:at("shared"), LIVELY_MULTIPROFILE:"0", LIVELY_MEMBER_HOME_BASE:at("members"), PATH:`${at("tools")}:/usr/bin:/bin`,
  LIVELY_MEMBER_EXEC:inMember, TMUX_BIN:program("tmux", `exec "${relay}" --relay "$@"`),
  LIVELY_SESSION_ENSURE:program("ensure", `exec node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify({container:"c",created:true,attempt:JSON.parse(s).attempt})))'`),
});
for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "LIVELY_NODE_TOKEN", "LIVELY_GUEST_MEMBER", "TMUX", "TMUX_PANE"]) delete process.env[k];
fs.mkdirSync(home, {recursive:true});

await flowTest("plainlaunch", async ({ chk, T1, withTenant, owner }) => {
  const mod = p => import("../../dist/" + p), inT = fn => withTenant(T1, fn);
  const {itemsPool} = await mod("db/client.js"), {upsertMember} = await mod("org/store/members.js"), {verifyDbToken} = await mod("org/store/tokens.js");
  const {createSession} = await mod("terminal/sessions.js"), {openConversationSession} = await mod("terminal/opening.js");
  const {installTenantSlugResolver} = await mod("terminal/catalog.js"), {registerGatewayCapabilities, stageSessionCarry} = await mod("sessions/gateway-capabilities.js");
  const {carrySessionAgents, carryHeldAgent} = await mod("v6/record/session-agent.js"), {carrySessionApps} = await mod("apps/session-apps.js");
  const {setDefaultAgent} = await mod("v6/record/default-agent-choice.js"), {mintSessionHookToken, mintSessionMcpToken} = await mod("terminal/profiles.js");
  const scopes = ["items", "context", "memory"], user = {userId:"alpha", email:"alpha@example.test", scopes, projects:[], tokenSource:"session"};
  const sql = (s, p = []) => inT(async () => (await itemsPool.query(s, p)).rows);
  await inT(async () => {
    for (const id of ["alpha", "beta"]) await upsertMember({id, display_name:id, state:"active", scopes, identities:[{system:"lvly_account", external_id:"launch-" + id}]}, "test");
    await itemsPool.query("INSERT INTO org_runtime_config(id) VALUES (1) ON CONFLICT DO NOTHING");
    await itemsPool.query("INSERT INTO agent(key,name,sponsor_member,created_by,stage) VALUES('liv','리브','beta','beta','working'),('survey','조사 담당','beta','beta','working')");
    await itemsPool.query("INSERT INTO agent_default(id,agent_id,source,set_by) SELECT 1,id,'created','beta' FROM agent WHERE key='liv'");
    await (await mod("apps/seed.js")).seedBuiltinApps(undefined, undefined, {only:["ai-session", "agent-record", "projects", "company-brain"]});
  });
  registerGatewayCapabilities({sessionAppFolders:{listFor:async () => [], afterCreate:() => {}, carryHeld:carryHeldAgent, carry:(from, to) => stageSessionCarry(from, to, carrySessionApps, carrySessionAgents)}});

  // 관리형은 대화마다 컨테이너가 있고 그 안의 터미널을 중계로 부른다. 자체 설치의 격리는 이 컴퓨터의 터미널을 쓴다.
  const place = where => {
    installTenantSlugResolver(() => where === "managed" ? T1.slug : null);
    for (const k of ["LIVELY_TMUX_EXEC", "LIVELY_SESSION_EXEC"]) delete process.env[k];
    if (where === "managed") Object.assign(process.env, {LIVELY_TMUX_EXEC:`${relay} {slug} --relay`, LIVELY_SESSION_EXEC:inMember});
  };
  let n = 0;
  const number = () => `box-alpha-${(++n).toString(16).padStart(8, "0")}`, tokens = path.join(home, ".lively", "session-tokens"), views = path.join(home, ".lively", "session-views");
  const issue = async id => inT(async () => ({id, hookToken:await mintSessionHookToken("alpha", id), mcpToken:await mintSessionMcpToken("alpha", id)}));
  const launch = async (more = {}, given = number()) => {
    fs.rmSync(sent, {force:true});
    const input = {kind:"human", label:"시험", rootKey:"personal", subpath:"", harness:"claude", autoApprove:false, flags:{}, ...more, preissued:"preissued" in more ? more.preissued : await issue(given)};
    const {id} = await inT(() => createSession(user, input)); // 미리 만든 자격이 없으면 번호도 새로 정한다
    return {id, input, args:JSON.parse(fs.readFileSync(sent, "utf8")), file:path.join(tokens, id + ".json"), row:(await sql("SELECT end_note,held_agent FROM org_session_state WHERE id=$1", [id]))[0]};
  };
  const saved = file => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
  const count = dir => fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
  const scope = (id, more) => ({sessionId:id, runId:"run", revision:"1", requiredEvents:[], requiredHooks:[], ...more});

  for (const where of ["managed", "box"]) {
    place(where);
    for (const harness of ["claude", "codex"]) {
      const s = await launch({harness}), kept = saved(s.file), text = s.args.join("\n");
      const who = kept && await inT(async () => (await Promise.all([kept.hook, kept.mcp].map(t => verifyDbToken(t)))).map(u => [u?.userId, u?.sessionCredential?.sessionId, u?.sessionCredential?.purpose].join()));
      chk(`H1 ★ ${where} · ${harness} — 대화별 설정 폴더가 없고 구성원의 설정 폴더와 자동 업데이트를 그대로 쓴다`,
        count(views) === 0 && !/session-views|CLAUDE_CONFIG_DIR=|CODEX_HOME=|LIVELY_NO_AUTO_UPDATE|LIVELY_SESSION_ASSET_FILE|LIVELY_ASSET_SCOPE|CLAUDE_SECURESTORAGE/.test(text), {views:count(views)});
      chk(`H1 ★ ${where} · ${harness} — 자격 파일에는 이 대화의 자격만 있고 범위가 없다`,
        !!who && who.join(" ") === `alpha,${s.id},hook alpha,${s.id},mcp` && Object.keys(kept).sort().join() === "at,hook,mcp" && (fs.statSync(s.file).mode & 0o777) === 0o600, {who, keys:kept && Object.keys(kept)});
      chk(`H1c ★ ${where} · ${harness} — 종료 보고는 전용 자격으로 받는다`, /^[0-9a-f]{32}$/.test(s.row.end_note.reportId) && !s.row.end_note.reportShared && text.includes("LIVELY_SESSION_REPORT_ID=" + s.row.end_note.reportId), s.row);
      chk(`H1 ${where} · ${harness} — 명령과 환경값에 자격을 싣지 않는다`, !!kept && ![kept.hook, kept.mcp].some(t => text.includes(t)));
    }
    const grok = await launch({harness:"grok"});
    chk(`H16 ${where} · 자격 파일을 쓰지 않는 AI 도구는 종전대로 구성원의 로그인으로 열고 종료 보고도 그 로그인으로 받는다`, !fs.existsSync(grok.file) && grok.row.end_note.reportShared === true, grok.row);

    // 같은 번호로 다시 여는데 지난 판의 자격 파일이 남아 있고, 이번에는 쓰지 못한다.
    const again = number();
    write(path.join(tokens, again + ".json"), JSON.stringify({hook:"지난 판", mcp:"지난 판", at:1}), 0o600);
    fs.writeFileSync(refuse, "");
    try {
      const s = await launch({}, again);
      chk(`H15 ★ ${where} · 자격 파일을 쓰지 못하면 지난 판의 파일을 지우고 구성원의 로그인으로 연다`, !fs.existsSync(s.file), saved(s.file));
      chk(`H15 ★ ${where} · 그 대화의 종료 보고는 공용 로그인으로 받는다`, s.row.end_note.reportShared === true, s.row);
    } finally { fs.rmSync(refuse); }

    const warn = console.warn, said = [];
    await owner(`CREATE FUNCTION no_tokens() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no more tokens'; END $$;
      CREATE TRIGGER no_tokens BEFORE INSERT ON auth_token FOR EACH ROW EXECUTE FUNCTION no_tokens()`);
    console.warn = (...a) => { said.push(a.join(" ")); };
    let bare;
    try { bare = await launch({preissued:undefined}); }
    finally { console.warn = warn; await owner("DROP TRIGGER no_tokens ON auth_token; DROP FUNCTION no_tokens()"); }
    chk(`H15b ★ ${where} · 자격을 만들지 못하면 까닭을 실행 기록에 남긴다`, said.some(line => line.includes(bare.id) && line.includes("no more tokens")), said);
    chk(`H15b ${where} · 그 대화는 구성원의 로그인으로 열고 종료 보고도 그 로그인으로 받는다`, !fs.existsSync(bare.file) && bare.row.end_note.reportShared === true, bare.row);

    // 이 계정에는 설치 기록(session-kit.json)이 없다. 위의 대화는 모두 열렸다.
    for (const [name, more] of [["무언가를 고른 대화", {fileKinds:["skill"]}], ["꼭 실행할 훅이 있는 대화", {sharedHome:true, requiredEvents:["PreToolUse"], requiredHooks:["must"], requiredByEvent:{PreToolUse:["must"]}}]]) {
      const id = number(), refused = await launch({assetScope:scope(id, more)}, id).then(() => 200, e => e.status);
      chk(`H1b ${where} · 훅 연결을 확인할 수 없으면 ${name}는 열지 않고, 설정 폴더도 남기지 않는다`, refused === 409 && count(views) === 0, {refused, views:count(views)});
    }
  }

  // 복제와 다른 AI로 열기는 같은 입구로 새 번호를 연다. 관리자가 그사이 기본 담당을 바꿨다.
  place("managed");
  const {id:from} = await launch();
  await inT(() => setDefaultAgent("beta", {agent:"survey", was:"liv"}));
  const heldBy = async id => (await sql("SELECT held_agent FROM org_session_state WHERE id=$1", [id]))[0]?.held_agent ?? null;
  chk("A1 원래 대화는 맡던 담당이 계속 맡는다", await heldBy(from) === "liv", await heldBy(from));
  const to = number();
  fs.rmSync(sent, {force:true}); fs.writeFileSync(hold, "");
  let early = "판을 띄우는 명령이 오지 않았다";
  const input = {kind:"human", label:"사본", rootKey:"personal", subpath:"", harness:"claude", autoApprove:false, flags:{}, preissued:await issue(to)};
  const opening = inT(() => openConversationSession(input, "alpha", null, () => createSession(user, input), async () => assert.fail("열린 대화를 끄지 않는다"), "web", from));
  try { if (await until(() => fs.existsSync(sent))) early = await heldBy(to); } finally { fs.rmSync(hold); }
  await opening;
  chk("A1 ★ 이어서 연 새 번호에는 판을 띄우기 전에 맡던 담당이 적혀 있다", early === "liv", early);
  chk("A1 ★ 그 대화에도 범위와 설정 폴더가 없다", input.assetScope === undefined && count(views) === 0 && !!saved(path.join(tokens, to + ".json")));

  const {registerTerminal} = await mod("terminal/routes.js"), {changeSessionAgent} = await mod("agent-runtime/session-settings.js"), {setClaudeSessionId} = await mod("sessions/session-state.js");
  const {claudeProjectsDirName} = await mod("terminal/terminal-transcript.js");
  const app = express(), server = createServer(app); app.use(express.json()); app.use((_req, _res, next) => { withTenant(T1, () => next()); });
  registerTerminal(app, server, {verifyAccessToken:async token => ({token, clientId:"alpha", scopes, expiresAt:Math.floor(Date.now() / 1000) + 3600, extra:{userId:"alpha", scopes, projects:[]}})});
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const press = async (method, to, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/ui/terminal/sessions/${to}`, {method, headers:{authorization:"Bearer x", "content-type":"application/json"}, ...(body ? {body:JSON.stringify(body)} : {})});
    return {status:r.status, body:await r.json().catch(() => ({}))};
  };
  /** 담당을 바꾸고 닫은 클로드 대화. 로그인 화면에 멈춘 대화를 정비는 «답을 기다림»으로 적는다. */
  const handed = async (said, more = async () => {}, {source, agent = "liv", ...talk} = {}) => {
    const id = number(), conv = randomUUID(), input = {kind:"human", label:"말 없는 대화", rootKey:"personal", subpath:"", harness:"claude", autoApprove:false, flags:{}, ...talk, preissued:await issue(id)};
    await inT(() => openConversationSession(input, "alpha", null, () => createSession(user, input), async () => assert.fail("열린 대화를 끄지 않는다"), "web", source));
    const [{dir}] = await sql("SELECT dir FROM org_session_state WHERE id=$1", [id]), file = path.join(home, ".claude", "projects", claudeProjectsDirName(dir), conv + ".jsonl");
    assert.ok(await inT(() => setClaudeSessionId(id, conv, "alpha", file)));
    if (said) write(file, said.map(row => JSON.stringify({sessionId:conv, cwd:dir, uuid:randomUUID(), timestamp:new Date().toISOString(), ...row})).join("\n") + "\n");
    await sql(`UPDATE org_session_state SET last_run_state='{"at":1,"run":"asking"}' WHERE id=$1`, [id]); await more(id);
    assert.ok((await inT(() => changeSessionAgent({userId:"alpha"}, id, agent))).handoff_pending); // 지금 기본 담당은 조사 담당이다
    assert.equal((await press("DELETE", id + "?reclaim=1")).status, 200);
    fs.rmSync(sent, {force:true});
    return {id, conv};
  };
  const agentOf = async id => (await sql("SELECT a.key FROM org_session_agent x JOIN agent a ON a.key=x.agent_key WHERE x.session_id=$1", [id]))[0]?.key;
  const resumed = () => { const text = saved(sent)?.join("\n") ?? null; return text === null ? "띄우지 않음" : text.match(/--resume[= '"\\]+([0-9a-f-]{36})/)?.[1] ?? (text.includes("--resume") ? "고르는 화면" : "새 대화"); };
  try {
    const quiet = await handed(null), opened = await press("POST", quiet.id + "/restore", {}), next = opened.body.session?.id;
    chk("A2 ★ 말을 하지 않은 클로드 대화의 담당을 바꿔 다시 열면 새 담당의 새 대화로 연다",
      opened.status === 200 && !!next && next !== quiet.id && resumed() === "새 대화" && await agentOf(next) === "liv", {status:opened.status, body:opened.body, resumed:resumed()});

    const talked = await handed([{type:"user", message:{role:"user", content:"첫 물음"}}, {type:"assistant", message:{role:"assistant", content:[{type:"text", text:"첫 답"}]}}]);
    const kept = await press("POST", talked.id + "/restore", {}), copy = resumed();
    chk("A2 주고받은 말이 있으면 문답만 옮긴 사본으로 이어 연다", kept.status === 200 && /^[0-9a-f-]{36}$/.test(copy) && copy !== talked.conv, {status:kept.status, body:kept.body, copy});

    const asked = await handed(null, id => sql("UPDATE org_session_state SET last_prompt='물음' WHERE id=$1", [id])), lost = await press("POST", asked.id + "/restore", {});
    chk("A2 ★ 요청한 기록이 있는데 대화 파일이 없으면 새 대화로 바꿔 열지 않는다", lost.status === 409 && /이전 기록을 확인할 수 없습니다/.test(lost.body.error) && resumed() === "띄우지 않음", {lost, resumed:resumed()});

    const unseen = await handed(null); fs.writeFileSync(blind, "");
    const unknown = await press("POST", unseen.id + "/restore", {}).finally(() => fs.rmSync(blind));
    chk("A2 ★ 대화 파일이 있는지 확인하지 못하면 새 대화로 바꿔 열지 않는다", unknown.status === 409 && /찾지 못해 옮길 수 없습니다/.test(unknown.body.error) && resumed() === "띄우지 않음", {unknown, resumed:resumed()});
    const later = await press("POST", unseen.id + "/restore", {});
    chk("A2 확인할 수 있게 된 뒤에는 다시 열린다", later.status === 200 && resumed() === "새 대화", {status:later.status, body:later.body});

    // 폴더 이름이 너무 길면 클로드가 기록을 둔 자리를 정확히 알 수 없다. 찾지 못한 것이 없다는 뜻은 아니다.
    const deep = await handed(null, id => sql("UPDATE org_session_state SET dir='/w/' || repeat('d', 240) WHERE id=$1", [id])), vague = await press("POST", deep.id + "/restore", {});
    chk("A2 ★ 기록을 둔 자리를 정확히 알 수 없으면 새 대화로 바꿔 열지 않고 할 일을 알린다", vague.status === 409 && vague.body.code === "handoff_history" && /이전 담당으로 되돌리면 이어서 열 수 있습니다\.$/.test(vague.body.error) && resumed() === "띄우지 않음", {vague, resumed:resumed()});

    const talk = randomUUID(), entryOf = async id => (await sql("SELECT parent_id,parent_run FROM session_entry WHERE session_id=$1", [id]))[0];
    for (const [name, more, parent] of [["복제한 대화", {fork:talk, source:from, agent:"survey"}, from], ["초대받은 사람이 복제한 대화", {fork:talk}, talk]]) {
      const copied = await handed(null, undefined, more), no = await press("POST", copied.id + "/restore", {}), entry = await entryOf(copied.id);
      chk(`A2 ★ ${name}에서 말을 하기 전에 담당을 바꾸면 이어받은 문답 없이 열지 않고 할 일을 알린다`,
        no.status === 409 && no.body.code === "handoff_history" && /이어받은 내용을 아직 확인할 수 없습니다/.test(no.body.error) && resumed() === "띄우지 않음" && entry.parent_id === parent && entry.parent_run === null, {no, entry, resumed:resumed()});
    }
    const codex = number(), input = {kind:"human", label:"이어 연 대화", rootKey:"personal", subpath:"", harness:"codex", autoApprove:false, flags:{}, resume:talk, preissued:await issue(codex)};
    await inT(() => openConversationSession(input, "alpha", null, () => createSession(user, input), async () => assert.fail("열린 대화를 끄지 않는다"), "web"));
    const no = await inT(() => changeSessionAgent({userId:"alpha"}, codex, "liv")).then(() => null, e => e), entry = await entryOf(codex), [row] = await sql("SELECT exited_at FROM org_session_state WHERE id=$1", [codex]);
    chk("A2 ★ 지난 기록에서 이어 연 코덱스 대화는 말을 하기 전에 담당을 저장하는 자리에서 막고 켜진 채로 둔다", no?.status === 409 && no.body?.code === "handoff_history" && /말을 한 번 주고받은 뒤/.test(no.message)
      && entry.parent_id === talk && row.exited_at === null && !(await sql("SELECT 1 FROM org_session_assets WHERE session_id=$1", [codex])).length, {no:no?.message, entry, row});
    // 하네스가 끝 보고를 하지 못한 채 꺼져도 하던 요청이 «실행 중»으로 남지 않는다.
    const {applyNotice, observeInput} = await mod("agent-runtime/session-ledger.js"), {getSessionState} = await mod("sessions/session-state.js");
    const ledger = id => sql("SELECT r.state,r.settings->>'closed' AS why,(SELECT bool_and(s.ended_at IS NOT NULL) FROM session_run_segment s WHERE s.run_id=r.id) AS segments FROM session_run r WHERE r.session_id=$1 ORDER BY r.id", [id]);
    const {applySessionTrashOp} = await mod("sessions/session-trash-ops.js");
    const {dispatchOwn} = await mod("agent-runtime/dispatched-turn.js");
    for (const [name, off, query, phase, want, kept] of [
      ["E1 ★ 켜져 있는 대화를 종료하면", false, "?reclaim=1", null, "cancelled"], ["E1 ★ 켜져 있는 대화를 지우면", false, "", null, "cancelled"],
      ["E2 ★ 이미 꺼진 대화를 종료하면", true, "?reclaim=1", null, "cancelled"], ["E2 ★ 이미 꺼진 대화를 지우면", true, "", null, "cancelled"],
      ["E4 ★ 답을 마치고 맡긴 작업만 남은 대화를 종료하면", false, "?reclaim=1", {action:"phase", phase:"idle", bg:1}, "done"],
      ["E5 ★ 켜져 있는 대화를 멈추고 휴지통으로 보내면", false, {op:"trash", stopLive:true}, null, "cancelled"],
      ["E5 ★ 이미 꺼진 대화를 완전히 지우면", true, {op:"purge"}, null, "cancelled"],
      ["E6 ★ 대기열에 글이 있는 대화를 종료하면", false, "?reclaim=1", null, "cancelled", true], ["E6 ★ 대기열에 글이 있는 꺼진 대화를 종료하면", true, "?reclaim=1", null, "cancelled", true],
      ["E6 ★ 대기열에 글이 있는 대화를 휴지통으로 보내면", true, {op:"trash"}, null, "cancelled", true],
      ["E6 대기열에 글이 있는 대화를 지우면", false, "", null, "cancelled", false], ["E6 대기열에 글이 있는 꺼진 대화를 지우면", true, "", null, "cancelled", false],
      ["E6 대기열에 글이 있는 대화를 완전히 지우면", true, {op:"purge"}, null, "cancelled", false],
    ]) {
      const id = number(), input = {kind:"human", label:"하던 대화", rootKey:"personal", subpath:"", harness:"codex", autoApprove:false, flags:{}, preissued:await issue(id)};
      await inT(() => openConversationSession(input, "alpha", null, () => createSession(user, input), async () => assert.fail("열린 대화를 끄지 않는다"), "web"));
      await inT(async () => observeInput(await getSessionState(id), "m1", false, undefined, {request:"m1"}));
      if (phase) await inT(() => applyNotice(id, "alpha", {...phase, event:"m1", request:"m1"}));
      if (kept !== undefined) await inT(() => dispatchOwn(id, "앱이 보낸 글", "event", async () => ({queued:true, outbox_id:Number((await itemsPool.query("INSERT INTO org_session_outbox(session_id,seq,text,status) VALUES($1,1,'앱이 보낸 글','queued') RETURNING id", [id])).rows[0].id)})));
      const before = (await ledger(id)).map(r => r.state).join(); if (off) fs.rmSync(path.join(at("alive"), id));
      const {status} = typeof query === "string" ? await press("DELETE", id + query)
        : {status:(await inT(() => applySessionTrashOp(user, "alpha", query.op, [id], query))).done.includes(id) ? 200 : 409};
      const over = await until(async () => (await ledger(id)).slice(0, kept ? 1 : 2).every(r => r.segments), 4_000), [now, wait, ...more] = await ledger(id);
      if (kept !== undefined) chk(`${name} 그 글의 요청은 ${kept ? "다시 열 때 받도록 남긴다" : "함께 닫는다"}`, wait?.state === (kept ? "running" : "cancelled") && wait.segments === !kept && wait.why === null, wait);
      chk(`${name} 하던 요청을 바로 ${want === "done" ? "완료로" : "취소로"} 닫는다`, status === 200 && before === (phase ? "finishing" : kept === undefined ? "running" : "running,running") && over && !more.length && !wait === (kept === undefined) && now.state === want && now.why === null, {status, before, now, wait, more});
    }
    // 로그인 카드의 [다시 열기]처럼 화면이 곧바로 다시 열려고 닫는다.
    const {recordNotice} = await mod("agent-runtime/session-ledger.js");
    for (const [name, query, want, lost, phase] of [["E7 ★ 곧바로 다시 열려고 닫은 대화는 하던 요청을 다시 연 대화에 이어 적는다", "?reclaim=1&reopen=1", "running:true,false"], ["E7 그냥 종료했다가 다시 열면 취소한 요청을 되살리지 않는다", "?reclaim=1", "cancelled:true"],
      ["E7 ★ 이어 열 대화를 몰라 새 대화로 열면 하던 요청은 중단으로 닫는다", "?reclaim=1&reopen=1", "interrupted:true", true],
      ["E7 ★ 답을 마치고 맡긴 작업만 남은 대화를 새 대화로 열면 완료로 닫는다", "?reclaim=1&reopen=1", "done:true", true, {action:"phase", phase:"idle", bg:1, event:"m1", request:"m1"}]]) {
      const id = number(), conv = randomUUID(), input = {kind:"human", label:"하던 대화", rootKey:"personal", subpath:"", harness:"claude", autoApprove:false, flags:{}, preissued:await issue(id)};
      await inT(() => openConversationSession(input, "alpha", null, () => createSession(user, input), async () => assert.fail("열린 대화를 끄지 않는다"), "web"));
      const [{dir}] = await sql("SELECT dir FROM org_session_state WHERE id=$1", [id]), file = path.join(home, ".claude", "projects", claudeProjectsDirName(dir), conv + ".jsonl");
      if (!lost) assert.ok(await inT(() => setClaudeSessionId(id, conv, "alpha", file)));
      if (!lost) write(file, [{type:"user", message:{role:"user", content:"첫 물음"}}, {type:"assistant", message:{role:"assistant", content:[{type:"text", text:"첫 답"}]}}].map(row => JSON.stringify({sessionId:conv, cwd:dir, uuid:randomUUID(), timestamp:new Date().toISOString(), ...row})).join("\n") + "\n");
      await inT(async () => observeInput(await getSessionState(id), "m1", false, undefined, {request:"m1"}));
      await sql("UPDATE session_run_segment SET started_at=now()-interval '1 minute' WHERE session_id=$1", [id]);
      if (phase) await inT(() => applyNotice(id, "alpha", phase));
      const shut = await press("DELETE", id + query), open = await press("POST", id + "/restore", {fresh:true}); await inT(() => recordNotice(id, async () => {}));
      const got = (await sql("SELECT r.state||':'||(SELECT string_agg((s.ended_at IS NOT NULL)::text,',' ORDER BY s.n) FROM session_run_segment s WHERE s.run_id=r.id) AS row FROM session_run r WHERE r.owner='alpha' AND EXISTS (SELECT 1 FROM session_run_segment s WHERE s.run_id=r.id AND s.session_id=$1)", [id])).map(r => r.row).join(" ");
      chk(name, shut.status === 200 && open.status === 200 && got === want, {shut, open:open.status, got});
    }
  } finally { server.closeAllConnections?.(); server.close(); }
}).finally(() => fs.rmSync(root, {recursive:true, force:true}));
