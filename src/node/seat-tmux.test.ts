// #6704. 진짜 tmux에서 판을 멈췄다 잇는다. tmux는 판의 첫 프로세스가 멈추면 깨워 버리므로, tmux 없이 하는 시험은 이 고장을 보지 못한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harnessLaunchArgv, seatArgv, TMUX_BIN } from "../terminal/catalog.js";
import { freezeSession, procBorn, sessionProcs, thawSession } from "./proc-control.js";

const tmux=[TMUX_BIN,"tmux"].find(b=>spawnSync(b,["-V"]).status===0);
const wait=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
test("tmux 안에서 멈췄다 이어도 하네스가 터미널을 쥐고 있고, 런처는 아무것도 눈치채지 못한다",
  {skip:process.platform==="win32" || !tmux ? "tmux가 없다" : false},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"sx-")), id="box-tmux-"+process.pid.toString(16).padStart(8,"0"), {TMUX:_t,TMUX_PANE:_p,...env}=process.env;
  const T=(...a:string[])=>execFileSync(tmux!,["-S",join(dir,"s"),...a],{encoding:"utf8",env}).trim();
  t.after(async()=>{ spawnSync(tmux!,["-S",join(dir,"s"),"kill-server"],{env}); await rm(dir,{recursive:true,force:true}); });
  const until=async(ok:()=>boolean)=>{ for (const end=Date.now()+15_000;Date.now()<end;await wait(50)) if (ok()) return true; return false; };
  const harness='process.stdin.setRawMode(true);process.stdin.on("data",d=>{if(String(d)==="q")process.exit(3);process.stdout.write("받음:"+d)});require("child_process").spawn("sleep",["60"]);process.stdout.write("준비")';
  T("new-session","-d","-x","100","-y","30","-s",id,"-e","LIVELY_SESSION_ID="+id,"-e","SHELL=/bin/sh",...seatArgv(harnessLaunchArgv("claude",[process.execPath,"-e",harness])));
  const screen=()=>T("capture-pane","-p","-t",id), command=()=>T("list-panes","-t",id,"-F","#{pane_current_command}");
  assert.ok(await until(()=>screen().includes("준비"))); const before=command(); assert.match(before,/node/);
  const root=Number(T("list-panes","-t",id,"-F","#{pane_pid}")), roots=[{pid:root,born:await procBorn(root)}];
  const states=async()=>{ const pids=(await sessionProcs(id,roots)).filter(p=>p!==root); return execFileSync("ps",["-o","stat=","-p",pids.join(",")],{encoding:"utf8"}).trim().split("\n").map(s=>s.trim()[0]); };
  await freezeSession(id,roots); await wait(300);
  const held=await states(); assert.ok(held.length>=3 && held.every(s=>s==="T"),"런처·하네스·도구가 모두 멈췄다: "+held.join("")); assert.equal(command(),before,"멈춘 동안에도 전면은 하네스다");
  T("send-keys","-t",id,"-l","a"); await wait(300); assert.ok(!screen().includes("받음"));
  await thawSession(id,roots); assert.ok(await until(()=>screen().includes("받음:a")),"멈춘 동안 친 글자는 이은 뒤에 받는다"); assert.equal(command(),before);
  T("send-keys","-t",id,"-l","q"); assert.ok(await until(()=>/sh$/.test(command())),"하네스가 비정상으로 끝나면 런처는 종전처럼 안내와 셸로 간다");
});
