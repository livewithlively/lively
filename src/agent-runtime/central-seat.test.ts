// #6706. 중앙에서 도는 세션을 잴 때도 그 자리의 표식을 본다. 옮기면 표식이 따라가지 않아 새 자리에서 다시 기록하게 된다.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const dir=mkdtempSync(join(tmpdir(),"central-seat-")), home=join(dir,"home"), bin=join(dir,"tmux"), cwd="/w", conv="11111111-2222-4333-8444-555555555555";
after(()=>rmSync(dir,{recursive:true,force:true}));
// 쉬느라 하네스를 끈 세션이다. 떠 있는 판이 없다고 답하는 tmux면 된다.
writeFileSync(bin,"#!/bin/sh\necho \"can't find session: x\" >&2\nexit 1\n"); chmodSync(bin,0o755);
for (const d of ["session-off","session-mode"]) mkdirSync(join(home,".lively",d),{recursive:true});
mkdirSync(join(home,".claude/projects/-w"),{recursive:true}); writeFileSync(join(home,".claude/projects/-w",conv+".jsonl"),"{}\n");
Object.assign(process.env,{HOME:home,TMUX_BIN:bin}); delete process.env.LIVELY_HOME; delete process.env.CLAUDE_CONFIG_DIR;
const {centralSeat}=await import("./central-seat.js");

test("기록을 끈 표식이 있으면 재지 않는다. 표식이 없으면 잰다",{skip:process.platform==="win32"?"중앙은 리눅스와 맥이다":false},async()=>{
  const ask=()=>centralSeat()("prepareTransfer",{session:"box-seat-00000001",attempt:"a",owner:"me",harness:"claude",conversation:conv,dir:cwd}), mark=(d:string)=>join(home,".lively",d,conv);
  const free=await ask(); assert.deepEqual([free.ok,free.ok && free.rest,free.ok && free.transcript.bytes],[true,true,3]);
  for (const d of ["session-off","session-mode"]) { writeFileSync(mark(d),"readonly\n"); const no=await ask(); assert.deepEqual([no.ok,!no.ok && no.reason],[false,"not-kept"]); rmSync(mark(d)); }
  assert.equal((await ask()).ok,true);
});
