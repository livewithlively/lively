// 윈도우에서 git을 찾는 순서. PATH를 먼저 보고, 없으면 흔한 설치 자리를 본다. 여기서는 진짜 git을 부르는 작은 스크립트를 그 자리에 둔다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, test } from "node:test";
import { findGit } from "../util/find-git.js";

const skip=process.platform==="win32" ? "스크립트를 git으로 둘 수 없다" : false;
const dir=mkdtempSync(join(tmpdir(),"find-git-")), platform=Object.getOwnPropertyDescriptor(process,"platform")!, was={PATH:process.env.PATH,LOCALAPPDATA:process.env.LOCALAPPDATA}, git=process.platform==="win32" ? "" : execFileSync("which",["git"],{encoding:"utf8"}).trim();
after(()=>{ Object.defineProperty(process,"platform",platform); process.env.PATH=was.PATH; if (was.LOCALAPPDATA===undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA=was.LOCALAPPDATA; rmSync(dir,{recursive:true,force:true}); });

test("PATH에 git이 없으면 흔한 자리에서 찾고, 정말 없으면 없다고 한다",{skip},async()=>{
  const root=join(dir,"work"), repo=join(root,"app"), tmp=join(dir,"tmp"), run=(...a:string[])=>execFileSync(git,["-c","user.name=t","-c","user.email=t@example.invalid",...a],{cwd:repo}); mkdirSync(repo,{recursive:true}); mkdirSync(tmp);
  run("init","-q","-b","main"); writeFileSync(join(repo,"a.txt"),"1\n"); run("add","-A"); run("commit","-qm","첫 커밋");
  const {packWorkspace}=await import("./workspace-pack.js"); Object.defineProperty(process,"platform",{...platform,value:"win32"}); process.env.PATH=join(dir,"빈 자리"); process.env.LOCALAPPDATA=join(dir,"local");
  await assert.rejects(packWorkspace(root,{tmp}),{code:"no-git"});
  // 낡은 판이 남아 있으면 가장 새 것을 쓴다. 낡은 판은 부르면 실패한다.
  for (const [v,body] of [["app-3.9.1","exit 9"],["app-3.10.0",`exec ${git} "$@"`]] as const) { const exe=join(dir,"local/GitHubDesktop",v,"resources/app/git/cmd/git.exe"); mkdirSync(dirname(exe),{recursive:true}); writeFileSync(exe,"#!/bin/sh\n"+body+"\n",{mode:0o755}); }
  const {manifest}=await packWorkspace(root,{tmp}); assert.deepEqual(manifest.repos.map(r=>r.path),["app"]);
});
test("PATH의 상대 경로와 빈 칸은 보지 않고, 따옴표로 싼 자리는 본다",{skip},()=>{
  Object.defineProperty(process,"platform",{...platform,value:"win32"}); const here=process.cwd(), put=(...p:string[])=>{ const f=join(dir,...p,"git.exe"); mkdirSync(dirname(f),{recursive:true}); writeFileSync(f,""); return f; }; put("상대"); put("."); put("상대/Programs/Git/cmd"); const own=process.env.LOCALAPPDATA; process.env.LOCALAPPDATA="상대";
  try { process.chdir(dir); process.env.PATH=["","상대",".","./상대"].join(delimiter); assert.equal(findGit(),null); const good=put("바른 자리"); process.env.PATH=["상대",`"${dirname(good)}"`].join(delimiter); assert.equal(findGit(),good); }
  finally { process.chdir(here); if (own===undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA=own; }
});
test("PATH에 없어도 라이블리의 도구 폴더에 풀어 둔 MinGit을 쓴다",{skip},()=>{
  Object.defineProperty(process,"platform",{...platform,value:"win32"}); const home=join(dir,"집"), exe=join(home,".lively/tools/mingit/cmd/git.exe"), old=[process.env.USERPROFILE,process.env.LOCALAPPDATA,process.env.PATH]; mkdirSync(dirname(exe),{recursive:true});
  try { process.env.USERPROFILE=home; delete process.env.LOCALAPPDATA; process.env.PATH=join(dir,"빈 자리"); assert.equal(findGit(),null); writeFileSync(exe,""); assert.equal(findGit(),exe); }
  finally { for (const [i,k] of ["USERPROFILE","LOCALAPPDATA","PATH"].entries()) if (old[i]===undefined) delete process.env[k]; else process.env[k]=old[i]; }
});
test("윈도우의 SSH 명령은 빈칸과 작은따옴표가 든 경로에서도 sh가 그대로 읽는다",{skip},async()=>{
  Object.defineProperty(process,"platform",{...platform,value:"win32"}); process.env.PATH=was.PATH; const temp=process.env.TMPDIR; process.env.TMPDIR=join(dir,"O'Brien 임시"); mkdirSync(process.env.TMPDIR);
  try {
    const {prepareGitAuth}=await import("../org/credentials/git-auth-prepare.js"), a=await prepareGitAuth({kind:"ssh",ssh_private_key:"k"} as never), args=execFileSync("sh",["-c",a.env!.GIT_SSH_COMMAND!.replace(/^ssh /,"printf '%s\\n' ")],{encoding:"utf8"}).split("\n"); await a.cleanup();
    assert.ok(args[1]!.startsWith(join(dir,"O'Brien 임시")) && args[1]!.endsWith("/id"),args[1]); assert.match(args.find(x=>x.startsWith("UserKnownHostsFile="))!,/^UserKnownHostsFile=".*O'Brien 임시.*\/known_hosts"$/);
  } finally { if (temp===undefined) delete process.env.TMPDIR; else process.env.TMPDIR=temp; }
});
