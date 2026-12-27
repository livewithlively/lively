// #6706. 중앙에 둔 대화 원문(session_log_chunk)을 조각째 읽어 지문을 내고 턴의 끝을 본다. 원문은 턴마다 뒤로 길어지기만 하므로 지난번에 확인한 곳부터
// 이어서 본다. 통째로 들면 오래 쓴 대화 하나가 게이트웨이의 메모리를 수백 MB씩 쓰고, 읽는 동안 다른 사람의 요청도 멈춘다.
import { createHash, type Hash } from "node:crypto";
import { promisify } from "node:util";
import { zstdDecompress } from "node:zlib";
import { q, type Db } from "../db/client.js";
import { currentTenant } from "../org/tenant-context.js";
import { readSessionLog } from "../v6/session-log-store.js";
import { TurnReader, type FileDigest } from "./transfer-artifacts.js";

/** 옮기고 이어받을 수 있는 원문의 크기. 훅이 남은 작업을 세려고 처음부터 읽는 상한(kit/hooks/bg-jobs.mjs)과 같다. */
export const TALK_MAX=1024*1024*1024;
const PAGE=4*1024*1024, SLICE=1024*1024, KEEP=500;

/** 확정한 원문. 통째로 들지 않고 필요한 만큼 읽는다. */
export interface Talk extends FileDigest { read(from:number,to:number):Promise<Buffer> }
export const talkAt=(node:string,conversation:string,want:FileDigest):Talk=>({...want,
  read:async (from,to)=>(await readSessionLog(node,conversation,from,Math.min(to,want.bytes))).data});

interface Point { bytes:number; rows:number; mark:string; hash:Hash; turn:TurnReader }
interface Piece { at:number; size:number; made:string }
const points=new Map<string,Point>(), unzip=promisify(zstdDecompress), breathe=()=>new Promise<void>(ok=>setImmediate(ok));
const markOf=(rows:readonly Piece[])=>createHash("sha256").update(rows.map(r=>`${r.at},${r.size},${r.made}`).join("\n")).digest("hex");

/** 앞에서 want바이트까지의 지문과 턴의 상태. 조각이 이어지지 않거나 모자라면 null이다. */
export async function readTalk(db:Db,node:string,conversation:string,harness:string,want:number):Promise<{sha256:string;turn:TurnReader}|null> {
  const rows=(await q(db,`SELECT at_offset,COALESCE(raw_len,octet_length(data)) AS size,created_at::text AS made FROM session_log_chunk
    WHERE node_id=$1 AND session_id=$2 AND at_offset<$3 ORDER BY at_offset`,[node,conversation,want])).map((r):Piece=>({at:Number(r.at_offset),size:Number(r.size),made:String(r.made)}));
  let end=0;
  for (const r of rows) { if (r.at!==end || !Number.isSafeInteger(r.size) || r.size<=0) return null; end+=r.size; }
  if (end<want) return null;
  // 조각은 덧붙이기만 하고 고치지 않는다. 앞부분이 다른 것으로 바뀌었으면 적은 때가 다르므로 처음부터 다시 본다.
  const key=[currentTenant()?.id ?? "",node,conversation,harness].join("\0"), had=points.get(key);
  const from=had && had.bytes<=want && had.rows<=rows.length && had.mark===markOf(rows.slice(0,had.rows)) ? had : null;
  const hash=from ? from.hash.copy() : createHash("sha256"), turn=from ? from.turn.copy() : new TurnReader(harness,conversation);
  let at=from?.bytes ?? 0;
  const keep=(n:number)=>{
    if (turn.open>SLICE) return; // 그림이 든 줄의 가운데다. 많이 기억하면 메모리가 커진다.
    points.delete(key); points.set(key,{bytes:at,rows:n,mark:markOf(rows.slice(0,n)),hash:hash.copy(),turn:turn.copy()});
    if (points.size>KEEP) points.delete(points.keys().next().value!);
  };
  for (let i=from?.rows ?? 0;i<rows.length;) {
    let last=i, size=rows[i]!.size;
    while (last+1<rows.length && size+rows[last+1]!.size<=PAGE) size+=rows[++last]!.size;
    const page=await q(db,`SELECT at_offset,data,codec FROM session_log_chunk WHERE node_id=$1 AND session_id=$2 AND at_offset BETWEEN $3 AND $4 ORDER BY at_offset`,
      [node,conversation,rows[i]!.at,rows[last]!.at]);
    if (page.length!==last-i+1) return null;
    for (const row of page) {
      const piece=rows[i]!, data=Buffer.from(row.data);
      if (Number(row.at_offset)!==piece.at || (row.codec!==null && row.codec!=="zstd")) return null;
      const raw=row.codec==="zstd" ? await unzip(data,{maxOutputLength:piece.size}).catch(()=>null) : data;
      if (raw?.length!==piece.size) return null;
      // 확정한 길이가 조각 가운데일 수 있다. 그 뒤는 끝나지 않은 턴이다. 같은 자리를 다시 볼 때는 이 조각부터 본다.
      if (at+raw.length>want && i>(from?.rows ?? 0)) keep(i);
      const part=raw.subarray(0,want-at);
      for (let o=0;o<part.length;o+=SLICE) { const x=part.subarray(o,o+SLICE); hash.update(x); turn.feed(x); if (part.length>SLICE) await breathe(); }
      at+=part.length; i++;
    }
  }
  if (end===want && rows.length>(from?.rows ?? 0)) keep(rows.length);
  return {sha256:hash.digest("hex"),turn};
}
