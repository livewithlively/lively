// #6704. 이 컴퓨터가 맡은 시도의 기록. 에이전트가 다시 떠도, 감시 프로세스가 따로 돌아도 같은 파일을 본다.
// 폐기한 시도는 남겨 둔다. 늦게 도착한 시작이나 갱신이 끝난 시도를 되살리지 못하게 한다.
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ProcRef } from "./proc-control.js";

export interface ExecRecord {
  v:1; session:string; run:string; attempt:string|null;
  procs:ProcRef[];
  /** 컨테이너로 뜬 세션이라 임대를 브로커가 본다. 이 컴퓨터의 감시(lease-guard)는 건드리지 않는다. */
  boxed?:true;
  /** 이 시각이 지나면 멈춘다. 갱신을 청한 순간부터 센다. null이면 임대 없이 도는 세션이다. */
  leaseUntil:number|null;
  /** 멈춰 둔 까닭. lease는 임대가 끝나서, move는 옮기려고 재는 중이라서다. */
  frozen:"lease"|"move"|null; frozenAt:number|null;
  /** 임대를 모르는 옛 서버에 붙어 있어 임대를 내려놓았다. 아는 서버에 다시 붙으면 먼저 묻는다. */
  parked?:true;
  retired:string[];
  /** 스스로 끝난 시도. 같은 시도로 다시 띄우지 않는 것은 폐기와 같지만, 원문과 파일이 여기 있어 다른 컴퓨터로 옮길 때 잴 수 있다. */
  ended?:string[];
}
/** 이 컴퓨터의 감시가 볼 임대가 있나. */
export const guarded=(r:ExecRecord)=>r.leaseUntil!==null && !r.boxed;
const RETIRED_MAX=50;
// 세션 번호가 그대로 파일 이름이 된다. 폴더를 벗어날 수 있는 이름은 받지 않는다.
const FILE_NAME=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const execDir=(home=process.env.LIVELY_HOME||os.homedir())=>path.join(home,".lively","exec");
const fileOf=(session:string,dir:string)=>{
  if (!FILE_NAME.test(session)) throw Error("세션 번호 형식이 잘못되었습니다");
  return path.join(dir,session+".json");
};
export const blankRecord=(session:string,run=session):ExecRecord=>
  ({v:1,session,run,attempt:null,procs:[],leaseUntil:null,frozen:null,frozenAt:null,retired:[]});

export async function readRecord(session:string,dir=execDir()):Promise<ExecRecord|null> {
  let raw:string;
  try { raw=await fsp.readFile(fileOf(session,dir),"utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code==="ENOENT") return null; throw e; }
  const r=JSON.parse(raw) as ExecRecord;
  if (r?.v!==1 || r.session!==session || !Array.isArray(r.retired) || !Array.isArray(r.procs)) throw Error("실행 기록을 읽을 수 없습니다");
  return r;
}
export async function writeRecord(r:ExecRecord,dir=execDir()):Promise<void> {
  await fsp.mkdir(dir,{recursive:true,mode:0o700});
  const file=fileOf(r.session,dir), tmp=`${file}.${process.pid}.${Date.now()}.tmp`;
  const fh=await fsp.open(tmp,"wx",0o600);
  // 폐기 기록이 전원 차단으로 사라지면 끝난 시도가 되살아난다. 내용까지 내려간 다음에 이름을 바꾼다.
  try { await fh.writeFile(JSON.stringify({...r,retired:r.retired.slice(-RETIRED_MAX),...(r.ended ? {ended:r.ended.slice(-RETIRED_MAX)} : {})})); await fh.sync(); } finally { await fh.close(); }
  await fsp.rename(tmp,file);
}
export async function listRecords(dir=execDir()):Promise<ExecRecord[]> {
  const names=await fsp.readdir(dir).catch(()=>[] as string[]);
  const out:ExecRecord[]=[];
  for (const n of names) if (n.endsWith(".json")) {
    const r=await readRecord(n.slice(0,-5),dir).catch(()=>null);
    if (r) out.push(r);
  }
  return out;
}

// 에이전트와 감시가 같은 기록을 고친다. 한 세션의 고치기는 한 줄로 세운다. 잠금에는 쥔 프로세스를 적는다.
const LOCK_STALE_MS=30_000;
let locks=0;
const dead=(held:string)=>{ const pid=Number(held.split(":")[0]); if (!(pid>0)) return false; try { process.kill(pid,0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code==="ESRCH"; } };
export async function withRecord<T>(session:string,fn:(r:ExecRecord|null)=>Promise<{next?:ExecRecord;value:T}>,dir=execDir()):Promise<T> {
  await fsp.mkdir(dir,{recursive:true,mode:0o700});
  const lock=fileOf(session,dir)+".lock";
  for (const until=Date.now()+20_000;;) {
    try { fs.writeFileSync(lock,`${process.pid}:${Date.now()}:${++locks}`,{flag:"wx",mode:0o600}); break; }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code!=="EEXIST") throw e;
      const [held,st]=await Promise.all([fsp.readFile(lock,"utf8").catch(()=>null),fsp.stat(lock).catch(()=>null)]);
      // 쥔 채로 끝난 프로세스의 잠금이다(갱신하려고 다시 뜬 에이전트). 치우는 사이 다른 쪽이 새로 잡았으면 그 잠금은 제자리에 돌려놓는다.
      if (held!==null && st && (dead(held) || Date.now()-st.mtimeMs>LOCK_STALE_MS)) {
        const aside=`${lock}.${process.pid}.${++locks}`;
        await fsp.rename(lock,aside).catch(()=>undefined);
        if (await fsp.readFile(aside,"utf8").catch(()=>held)!==held) await fsp.link(aside,lock).catch(()=>undefined);
        await fsp.rm(aside,{force:true});
        continue;
      }
      if (Date.now()>until) throw Error("실행 기록이 사용 중입니다");
      await new Promise(r=>setTimeout(r,40));
    }
  }
  // 판을 띄우는 데 오래 걸려도 다른 쪽이 버려진 잠금으로 읽지 않게 살아 있음을 남긴다.
  const beat=setInterval(()=>{ const now=new Date(); void fsp.utimes(lock,now,now).catch(()=>undefined); },LOCK_STALE_MS/6);
  try {
    const {next,value}=await fn(await readRecord(session,dir));
    if (next) await writeRecord(next,dir);
    return value;
  } finally { clearInterval(beat); await fsp.rm(lock,{force:true}); }
}
