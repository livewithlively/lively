// #6706. 옮겨 온 파일을 조각째 받아 하네스가 찾는 자리에 둔다. 노드와 중앙이 함께 쓴다. 오래 쓴 대화는 수백 MB라 메모리에 모으지 않는다.
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { measureTransferFile } from "../agent-runtime/file-digest.js";
import { partAt, type SeatFiles } from "./seat-files.js";

const KEEP_MS=24*60*60_000;
type Args=Record<string,unknown>;
const str=(v:unknown)=>typeof v==="string"?v:"";

/** 옮기다 만 것은 저절로 지워지지 않는다. 하루가 지나면 그 이동은 이미 끝났다. */
export async function dropOld(dir:string,prefix="") {
  for (const name of await fsp.readdir(dir).catch(()=>[] as string[])) {
    if (!name.startsWith(prefix)) continue;
    const at=path.join(dir,name), s=await fsp.lstat(at).catch(()=>null);
    if (s && Date.now()-s.mtimeMs>KEEP_MS) await fsp.rm(at,{recursive:true,force:true}).catch(()=>undefined);
  }
}

export interface StageHost {
  /** 조각을 모으는 폴더를 만들어 준다. 대화가 담기므로 이 프로세스의 계정만 볼 수 있어야 한다. */
  dir():Promise<string>;
  /** 하네스가 찾는 원문의 자리와, 거기에 쓰는 법. */
  target(user:LivelyUser,a:Args):Promise<{file:string;hand:SeatFiles}|null>;
  gone(session:string):Promise<boolean|null>;
}

export function seatStage(h:StageHost) {
  const stageOf=async(a:Args)=>path.join(await h.dir(),createHash("sha256").update([a.session,a.attempt,a.part].map(str).join("\0")).digest("hex"));
  async function put(a:Args) {
    const file=await stageOf(a), offset=Number(a.offset), data=Buffer.from(str(a.data),"base64");
    if (!Number.isSafeInteger(offset) || offset<0) throw Error("위치가 잘못되었습니다");
    if (offset===0) await dropOld(path.dirname(file));
    const fh=await fsp.open(file,offset===0?"w":"r+",0o600);
    try {
      if ((await fh.stat()).size!==offset) throw Error("조각의 순서가 어긋났습니다");
      await fh.write(data,0,data.length,offset);
    } finally { await fh.close(); }
    return {size:offset+data.length};
  }
  // 받은 조각의 길이와 지문을 확인한 다음 하네스가 찾는 자리에 둔다. 두지 못하면 부르는 쪽이 처음부터 다시 보낸다.
  async function commit(a:Args,user:LivelyUser) {
    const file=await stageOf(a), part=str(a.part);
    try {
      const got=await measureTransferFile(file).catch(()=>null);
      if (!got || got.bytes!==Number(a.bytes) || got.sha256!==a.sha256) return {ok:false,code:"corrupt"};
      const to=await h.target(user,a), at=to && partAt(to.file,part);
      if (!to || !at) return {ok:false,code:"no-place"};
      if (await h.gone(str(a.session))!==true) return {ok:false,code:"conflict"}; // 같은 번호의 세션이 이 파일을 쓰고 있다.
      if ((await to.hand.measure(at).catch(()=>null))?.sha256!==got.sha256) {
        const fh=await fsp.open(file,"r");
        try { await to.hand.place(at,{size:got.bytes,read:async (from,end)=>{ const b=Buffer.alloc(end-from); return b.subarray(0,(await fh.read(b,0,b.length,from)).bytesRead); }},part==="transcript"); }
        finally { await fh.close(); }
      }
      return {ok:true,file:at};
    } finally { await fsp.rm(file,{force:true}); }
  }
  return {put,commit};
}
