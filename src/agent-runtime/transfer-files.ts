// #6704. 옮기거나 확정할 작업 폴더의 판을 중앙에 둔다. 파일은 지문으로 저장하므로 바뀐 것만 오간다.
// 보내고 받는 쪽은 한 번 쓰는 표(ticket)만 가진다. 세션 토큰을 쓰면 실행권을 거두는 순간 복원도 막힌다.
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { defaultBlobStoreKind, SHA256_RE, storeBlobs, streamBlob } from "../apps/app-blob-store.js";
import { itemsPool, one, q, withTx, type Db } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { currentWorkspaceId } from "./ports.js";
import type { Mark } from "../node/workspace-pack.js";
import type { Attempt, Location } from "./turn-transfer.js";

export const TICKET_HEADER="x-lively-transfer";
export const BLOB_MAX=200*1024*1024;
const TICKET_MS=30*60_000, KEEP=4;
export const placeKey=(p:Location)=>p.kind==="central" ? "central" : "node:"+p.id;
const hash=(raw:string)=>createHash("sha256").update(raw).digest("hex");

// 목록의 형식은 node/workspace-pack이 정한다. 여기서는 저장에 필요한 칸만 확인한다.
export interface StoredManifest {
  v:1; digest:string; files:{path:string;size:number;sha256:string;exec:boolean}[]; dirs:string[];
  repos:{path:string;branch:string|null;head:string;index:string;work:string;origin:string|null;needs:string[];
    /** 이 판에서 새로 묶은 것과, 그것이 기대는 전체 묶음. 등록되지 않은 저장소를 처음 받는 자리는 둘 다 필요하다. */
    bundle:{sha256:string;size:number}|null;whole?:{sha256:string;size:number}}[];
  skipped:{path:string;reason:string}[];
}
export interface SideEntry { name:string; size:number; sha256:string }
// 자리마다 가장 새 판의 번호. 한 자리에서는 한 번에 하나만 재고 번호는 재기 직전에 받는다. 그래서 그 번호가 들어 있으면 그 자리의 앞선 판도 모두 들어 있다.
type Seen=Record<string,number>;
interface Ticket { run:string; attempt:string; place:string; mode:"push"|"pull"; files:number|null;
  /** 공유 폴더 아래의 작업 폴더. 그 자리가 지금까지 담아 본 판을 이 이름으로 찾는다. */
  folder:string|null;
  /** 재기 시작한 때 그 폴더가 담아 본 것. 이 표로 올릴 판의 번호도 들어 있다. */
  seen:Seen }

export async function issueTicket(a:Pick<Attempt,"run"|"attempt"|"place">,mode:"push"|"pull",o:{files?:number;folder?:string|null}={}):Promise<string> {
  const raw=randomBytes(32).toString("base64url");
  await itemsPool.query("DELETE FROM org_execution_ticket WHERE expires_at<now()");
  await itemsPool.query(`INSERT INTO org_execution_ticket(hash,run_ref,attempt,place,mode,files_id,folder,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,now()+make_interval(secs=>$8::double precision/1000))`,
    [hash(raw),a.run,a.attempt,placeKey(a.place),mode,o.files??null,o.folder??null,TICKET_MS]);
  return raw;
}
export async function openTicket(raw:unknown,mode?:"push"|"pull"):Promise<Ticket> {
  const r=typeof raw==="string" && raw.length>=40 && raw.length<=80 ? await one(itemsPool,`SELECT run_ref AS run,attempt,place,mode,files_id AS files,folder,seen
    FROM org_execution_ticket WHERE hash=$1 AND expires_at>now()`,[hash(raw)]) : null;
  if (!r || (mode && r.mode!==mode)) throw new HttpError(401,"파일 전달 표가 없거나 끝났습니다");
  return {run:r.run,attempt:r.attempt,place:r.place,mode:r.mode,files:r.files===null?null:Number(r.files),folder:r.folder,seen:r.seen??{}};
}
export const closeTicket=(raw:string)=>itemsPool.query("DELETE FROM org_execution_ticket WHERE hash=$1",[hash(raw)]).then(()=>undefined);

const shas=(v:unknown):string[]=>{
  if (!Array.isArray(v) || v.length>60_000 || !v.every(x=>typeof x==="string" && SHA256_RE.test(x))) throw new HttpError(400,"파일 지문 목록의 형식이 잘못되었습니다");
  return [...new Set(v as string[])];
};
/** 아직 없는 지문만 답한다. 있는 것은 방금 쓴 것으로 표시해 받는 사이 정리되지 않게 한다. */
export async function missingBlobs(list:unknown):Promise<string[]> {
  const want=shas(list), kind=defaultBlobStoreKind();
  const have=new Set((await q(itemsPool,`UPDATE org_app_blob SET last_used_at=now() WHERE store=$1 AND stored AND sha256=ANY($2::text[]) RETURNING sha256`,[kind,want])).map(r=>String(r.sha256)));
  return want.filter(h=>!have.has(h));
}
export async function putBlob(sha:string,body:Buffer):Promise<void> {
  if (!SHA256_RE.test(sha) || body.length>BLOB_MAX) throw new HttpError(400,"받을 수 없는 파일입니다");
  await storeBlobs(defaultBlobStoreKind(),[{h:sha,size:body.length,read:async()=>body}]);
}
/** 표가 가리키는 판에 든 지문만 내준다. 다른 실행의 파일을 지문으로 꺼낼 수 없다. */
export async function blobFor(t:Ticket,sha:string):Promise<{size:number;stream:Readable}|null> {
  if (!SHA256_RE.test(sha) || t.files===null) return null;
  const kind=defaultBlobStoreKind();
  const r=await one(itemsPool,`SELECT b.size FROM org_execution_blob x JOIN org_app_blob b ON b.sha256=x.sha256 AND b.store=$3 AND b.stored
    WHERE x.files_id=$1 AND x.sha256=$2`,[t.files,sha,kind]);
  const stream=r ? await streamBlob(kind,sha,Number(r.size)) : null;
  return stream ? {size:Number(r!.size),stream} : null;
}

const text=(v:unknown,max=4096)=>typeof v==="string" && v.length>0 && v.length<=max;
const size=(v:unknown)=>Number.isSafeInteger(v) && (v as number)>=0;
function manifestOf(v:unknown):StoredManifest {
  const m=v as StoredManifest;
  const ok=m?.v===1 && SHA256_RE.test(m.digest) && Array.isArray(m.files) && m.files.length<=50_000 && Array.isArray(m.dirs) &&
    m.dirs.every(d=>text(d)) && Array.isArray(m.repos) && m.repos.length<=200 && Array.isArray(m.skipped) &&
    m.files.every(f=>text(f?.path) && size(f.size) && SHA256_RE.test(f.sha256) && typeof f.exec==="boolean") &&
    m.repos.every(r=>text(r?.path) && [r.head,r.index,r.work].every(x=>/^[a-f0-9]{40,64}$/.test(x)) && Array.isArray(r.needs) &&
      [r.bundle,r.whole??null].every(b=>b===null || SHA256_RE.test(b?.sha256) && size(b.size)));
  if (!ok) throw new HttpError(400,"작업 폴더 목록의 형식이 잘못되었습니다");
  return m;
}
const blobsOf=(m:StoredManifest,side:readonly SideEntry[])=>
  [...new Set([...m.files.map(f=>f.sha256),...m.repos.flatMap(r=>[r.bundle,r.whole].flatMap(b=>b?[b.sha256]:[])),...side.map(f=>f.sha256)])];

const merged=(a:Seen,b:Seen):Seen=>{ const out={...a}; for (const [p,id] of Object.entries(b)) out[p]=Math.max(out[p]??0,id); return out; };
const lockFolder=(db:Db,folder:string)=>db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,6704))",[JSON.stringify([currentWorkspaceId(),folder])]);
const seenAt=async(db:Db,folder:string,place:string):Promise<Seen>=>(await one(db,"SELECT seen FROM org_execution_folder WHERE folder=$1 AND place=$2",[folder,place]))?.seen ?? {};
async function noteSeen(db:Db,folder:string,place:string,seen:Seen) {
  if (await one(db,"UPDATE org_execution_folder SET seen=$3::jsonb,updated_at=now() WHERE folder=$1 AND place=$2 RETURNING id",[folder,place,JSON.stringify(seen)])) return;
  await db.query("INSERT INTO org_execution_folder(folder,place,seen) VALUES ($1,$2,$3::jsonb) ON CONFLICT DO NOTHING",[folder,place,JSON.stringify(seen)]);
}
// 기준이 될 수 없는 판인가(x는 org_execution_files). 어느 자리나 확정해 둔 판이 담아 본 것 가운데 자리마다 가장 새 판은 남긴다.
const UNUSED=`NOT EXISTS(SELECT 1 FROM (SELECT p.seen FROM org_execution_folder p WHERE p.folder=x.folder
    UNION ALL SELECT y.seen FROM org_execution_files y JOIN org_execution_confirm k ON k.run_ref=y.run_ref AND k.checkpoint->>'files'=y.digest WHERE y.folder=x.folder) r
  WHERE (r.seen->>x.place)::bigint>=x.id AND NOT EXISTS(SELECT 1 FROM org_execution_files z
    WHERE z.folder=x.folder AND z.place=x.place AND z.id>x.id AND z.id<=(r.seen->>x.place)::bigint))`;

/** 재기 직전에 부른다. 올릴 판의 번호를 받는다. 그 자리의 폴더가 앞서 담아 본 것은 모두 이 판에 들어 있다. */
export async function beginFiles(raw:unknown):Promise<void> {
  const t=await openTicket(raw,"push"), {folder,place}=t;
  if (folder===null) return;
  await withTx(async c=>{
    await lockFolder(c,folder);
    const id=Number((await one(c,"SELECT nextval(pg_get_serial_sequence('org_execution_files','id')) AS id"))!.id);
    const seen={...await seenAt(c,folder,place),[place]:id};
    await noteSeen(c,folder,place,seen);
    await c.query("UPDATE org_execution_ticket SET seen=$2::jsonb WHERE hash=$1",[hash(raw as string),JSON.stringify(seen)]);
  });
}
/** 내용이 모두 도착한 판만 저장한다. */
export async function saveManifest(t:Pick<Ticket,"run"|"attempt"|"place"|"folder"|"seen">,raw:unknown,side:readonly SideEntry[]=[]):Promise<number> {
  const m=manifestOf(raw), need=blobsOf(m,side);
  const lost=await missingBlobs(need);
  if (lost.length) throw new HttpError(409,`아직 받지 못한 파일이 ${lost.length}개 있습니다`);
  return withTx(async c=>{
    const own=t.folder ? t.seen[t.place] : undefined, row=[t.run,t.attempt,t.folder,t.place,m.digest,JSON.stringify(m),JSON.stringify(side),JSON.stringify(t.seen)];
    if (t.folder && own===undefined) throw new HttpError(409,"재기 전에 판 번호를 받지 않았습니다");
    // 답을 받지 못해 다시 보낸 것이면 이미 같은 번호로 적혀 있다.
    const id=own ?? Number((await one(c,"SELECT nextval(pg_get_serial_sequence('org_execution_files','id')) AS id"))!.id);
    await c.query(`INSERT INTO org_execution_files(id,run_ref,attempt,folder,place,digest,manifest,side,seen) VALUES ($9,$1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb) ON CONFLICT DO NOTHING`,[...row,id]);
    await c.query("INSERT INTO org_execution_blob(files_id,sha256) SELECT $1,h FROM unnest($2::text[]) AS h ON CONFLICT DO NOTHING",[id,need]);
    // 기준으로 쓰이지 않고 확정 지점도 가리키지 않는 옛 판을 정리한다.
    await c.query(`DELETE FROM org_execution_files x WHERE run_ref=$1 AND id<=(SELECT id FROM org_execution_files WHERE run_ref=$1 ORDER BY id DESC OFFSET $2 LIMIT 1)
      AND ${UNUSED}
      AND NOT EXISTS(SELECT 1 FROM org_execution_confirm k WHERE k.run_ref=$1 AND k.checkpoint->>'files'=x.digest)
      AND NOT EXISTS(SELECT 1 FROM org_execution_transfer m WHERE m.run_ref=$1 AND m.stage NOT IN ('running','aborted') AND m.payload->'checkpoint'->>'files'=x.digest)`,[t.run,KEEP]);
    return id;
  });
}
/** 받는 자리가 그 판을 모두 놓았다. 그 판이 이어받은 것까지 함께 담은 것이다. */
export async function filesPlaced(t:Ticket):Promise<void> {
  const {folder,place,files}=t;
  if (folder===null || files===null) return;
  await withTx(async c=>{
    await lockFolder(c,folder);
    const got=(await one(c,"SELECT seen FROM org_execution_files WHERE id=$1 AND folder=$2",[files,folder]))?.seen;
    if (got) await noteSeen(c,folder,place,merged(await seenAt(c,folder,place),got));
  });
}

const EMPTY:Omit<StoredManifest,"digest">={v:1,files:[],dirs:[],repos:[],skipped:[]};
/** 대화 곁 파일을 그 판에 붙인다. 작업 폴더를 옮기지 않는 세션이면 빈 판을 만들어 곁 파일만 담는다. */
export async function attachSide(a:Pick<Attempt,"run"|"attempt"|"place">,digest:string|null,as:string,side:readonly SideEntry[]):Promise<void> {
  if (digest===null) return void await saveManifest({run:a.run,attempt:a.attempt,place:placeKey(a.place),folder:null,seen:{}},{...EMPTY,digest:as},side);
  await withTx(async c=>{
    const r=await one(c,`UPDATE org_execution_files SET side=$3::jsonb WHERE id=(SELECT id FROM org_execution_files
      WHERE run_ref=$1 AND digest=$2 ORDER BY id DESC LIMIT 1) RETURNING id`,[a.run,digest,JSON.stringify(side)]);
    if (!r) throw new HttpError(409,"작업 폴더의 판을 찾지 못했습니다");
    await c.query("INSERT INTO org_execution_blob(files_id,sha256) SELECT $1,h FROM unnest($2::text[]) AS h ON CONFLICT DO NOTHING",
      [r.id,[...new Set(side.map(f=>f.sha256))]]);
  });
}

export interface FilesVersion { id:number; digest:string; manifest:StoredManifest; side:SideEntry[] }
const version=(r:Record<string,any>|undefined):FilesVersion|null => r ? {id:Number(r.id),digest:r.digest,manifest:r.manifest,side:r.side??[]} : null;
/** 그 실행이 확정한 지문의 판. 같은 지문이면 가장 최근 것이다. */
export async function filesByDigest(run:string,digest:string) {
  return version(await one(itemsPool,"SELECT id,digest,manifest,side FROM org_execution_files WHERE run_ref=$1 AND digest=$2 ORDER BY id DESC LIMIT 1",[run,digest]));
}
export async function latestFiles(a:Pick<Attempt,"run"|"attempt">,digest:string|null=null) {
  return version(await one(itemsPool,`SELECT id,digest,manifest,side FROM org_execution_files WHERE run_ref=$1 AND attempt=$2
    AND ($3::text IS NULL OR digest=$3) ORDER BY id DESC LIMIT 1`,[a.run,a.attempt,digest]));
}
/**
 * 받을 판과 그 기준. 기준은 받는 자리와 보낸 쪽이 모두 담아 본 판 가운데 가장 새것이다. 그 뒤로 달라진 쪽이 고친 것이다.
 * 받는 자리가 따로 올린 판은 보낸 쪽이 담은 적이 없으면 기준이 되지 못한다. 기준으로 삼으면 그 수정을 옛것으로 보고 덮는다.
 */
export async function manifestFor(t:Ticket):Promise<{manifest:StoredManifest;base:StoredManifest|null;mark:Mark}|null> {
  if (t.files===null) return null;
  const want=await one(itemsPool,"SELECT manifest,seen,place FROM org_execution_files WHERE id=$1 AND run_ref=$2",[t.files,t.run]);
  if (!want) return null;
  const here=t.folder ? await seenAt(itemsPool,t.folder,t.place) : {}, theirs:Seen=want.seen, both=Object.keys(here).filter(p=>theirs[p]);
  // 받다 만 판이나 정리한 판은 남아 있지 않다. 그 앞의 판도 둘 다 담은 것이라 기준이 된다.
  const base=await one(itemsPool,`SELECT x.manifest FROM org_execution_files x JOIN unnest($2::text[],$3::bigint[]) AS c(place,upto) ON c.place=x.place AND x.id<=c.upto
    WHERE x.folder=$1 ORDER BY x.id DESC LIMIT 1`,[t.folder,both,both.map(p=>Math.min(here[p]!,theirs[p]!))]);
  return {manifest:want.manifest,base:base?.manifest??null,mark:{id:t.files,place:want.place??"",seen:theirs,here:t.place,last:here[t.place]??0}};
}

/** 끝난 지 오래된 세션이 남긴 판과 확정 지점을 지운다. 폴더의 기준으로 쓰이는 판은 남긴다. 다시 돌아오지 않는 폴더의 기준은 더 오래 두고 지운다. */
export async function forgetOldFiles(days=14):Promise<void> {
  const over=(at:string)=>`${at}<now()-make_interval(days=>$1) AND NOT EXISTS(SELECT 1 FROM org_session_state s WHERE s.id=x.run_ref AND s.exited_at IS NULL AND s.superseded_by IS NULL)`;
  await itemsPool.query("DELETE FROM org_execution_folder WHERE updated_at<now()-make_interval(days=>$1)",[days*6]);
  await itemsPool.query(`DELETE FROM org_execution_confirm x WHERE ${over("confirmed_at")}`,[days]);
  await itemsPool.query(`DELETE FROM org_execution_files x WHERE ${over("created_at")} AND ${UNUSED}`,[days]);
}

/** 중앙 자리가 제 저장소와 주고받는 길. 자기 서버에 HTTP로 묻지 않는다. 워크스페이스는 부른 쪽의 문맥이 정한다. */
export const localFiles=(raw:string)=>({
  async json(method:string,path:string,body?:unknown):Promise<unknown> {
    if (path==="/missing") { await openTicket(raw,"push"); return {missing:await missingBlobs((body as {sha256?:unknown})?.sha256)}; }
    if (path==="/begin") { await beginFiles(raw); return {ok:true}; }
    if (path==="/placed") { await filesPlaced(await openTicket(raw,"pull")); return {ok:true}; }
    if (method==="PUT") return {ok:true,id:await saveManifest(await openTicket(raw,"push"),body)};
    return manifestFor(await openTicket(raw,"pull"));
  },
  async upload(b:{file:string;sha256:string}):Promise<void> {
    await openTicket(raw,"push");
    const data=await readFile(b.file);
    if (createHash("sha256").update(data).digest("hex")!==b.sha256) throw Object.assign(Error("읽는 사이 파일이 바뀌었습니다"),{code:"changed-while-reading"});
    await putBlob(b.sha256,data);
  },
  async download(sha:string,file:string):Promise<void> {
    const b=await blobFor(await openTicket(raw,"pull"),sha);
    if (!b) throw new HttpError(404,"이 판에 없는 파일입니다");
    await pipeline(b.stream,createWriteStream(file,{mode:0o600}));
  },
  close() {},
});
