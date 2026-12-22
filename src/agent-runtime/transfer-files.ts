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
interface Ticket { run:string; attempt:string; place:string; mode:"push"|"pull"; files:number|null;
  /** 공유 폴더 아래의 작업 폴더. 그 자리가 마지막으로 가진 판을 이 이름으로 찾는다. */
  folder:string|null }

export async function issueTicket(a:Pick<Attempt,"run"|"attempt"|"place">,mode:"push"|"pull",o:{files?:number;folder?:string|null}={}):Promise<string> {
  const raw=randomBytes(32).toString("base64url");
  await itemsPool.query("DELETE FROM org_execution_ticket WHERE expires_at<now()");
  await itemsPool.query(`INSERT INTO org_execution_ticket(hash,run_ref,attempt,place,mode,files_id,folder,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,now()+make_interval(secs=>$8::double precision/1000))`,
    [hash(raw),a.run,a.attempt,placeKey(a.place),mode,o.files??null,o.folder??null,TICKET_MS]);
  return raw;
}
export async function openTicket(raw:unknown,mode?:"push"|"pull"):Promise<Ticket> {
  const r=typeof raw==="string" && raw.length>=40 && raw.length<=80 ? await one(itemsPool,`SELECT run_ref AS run,attempt,place,mode,files_id AS files,folder
    FROM org_execution_ticket WHERE hash=$1 AND expires_at>now()`,[hash(raw)]) : null;
  if (!r || (mode && r.mode!==mode)) throw new HttpError(401,"파일 전달 표가 없거나 끝났습니다");
  return {run:r.run,attempt:r.attempt,place:r.place,mode:r.mode,files:r.files===null?null:Number(r.files),folder:r.folder};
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

/** 내용이 모두 도착한 판만 저장한다. 그 자리의 그 폴더는 이제 이 판을 가진다. */
export async function saveManifest(t:Pick<Ticket,"run"|"attempt"|"place"|"folder">,raw:unknown,side:readonly SideEntry[]=[]):Promise<number> {
  const m=manifestOf(raw), need=blobsOf(m,side);
  const lost=await missingBlobs(need);
  if (lost.length) throw new HttpError(409,`아직 받지 못한 파일이 ${lost.length}개 있습니다`);
  return withTx(async c=>{
    const id=Number((await one(c,`INSERT INTO org_execution_files(run_ref,attempt,digest,manifest,side) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb) RETURNING id`,
      [t.run,t.attempt,m.digest,JSON.stringify(m),JSON.stringify(side)]))!.id);
    await c.query("INSERT INTO org_execution_blob(files_id,sha256) SELECT $1,h FROM unnest($2::text[]) AS h ON CONFLICT DO NOTHING",[id,need]);
    if (t.folder) await holds(c,t.folder,t.place,id);
    // 어느 자리도 가지지 않고 확정 지점도 가리키지 않는 옛 판을 정리한다.
    await c.query(`DELETE FROM org_execution_files f WHERE run_ref=$1 AND id<=(SELECT id FROM org_execution_files WHERE run_ref=$1 ORDER BY id DESC OFFSET $2 LIMIT 1)
      AND NOT EXISTS(SELECT 1 FROM org_execution_folder p WHERE p.files_id=f.id)
      AND NOT EXISTS(SELECT 1 FROM org_execution_confirm k WHERE k.run_ref=$1 AND k.checkpoint->>'files'=f.digest)
      AND NOT EXISTS(SELECT 1 FROM org_execution_transfer m WHERE m.run_ref=$1 AND m.stage NOT IN ('running','aborted') AND m.payload->'checkpoint'->>'files'=f.digest)`,[t.run,KEEP]);
    return id;
  });
}
async function holds(db:Db,folder:string,place:string,files:number) {
  if (await one(db,"UPDATE org_execution_folder SET files_id=$3,updated_at=now() WHERE folder=$1 AND place=$2 RETURNING id",[folder,place,files])) return;
  await db.query("INSERT INTO org_execution_folder(folder,place,files_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",[folder,place,files]);
}
/** 받은 자리가 그 판을 모두 놓았다. 다음에 이 폴더로 돌아올 때의 기준이 된다. */
export const folderHolds=(folder:string,place:Location,files:number)=>holds(itemsPool,folder,placeKey(place),files);

const EMPTY:Omit<StoredManifest,"digest">={v:1,files:[],dirs:[],repos:[],skipped:[]};
/** 대화 곁 파일을 그 판에 붙인다. 작업 폴더를 옮기지 않는 세션이면 빈 판을 만들어 곁 파일만 담는다. */
export async function attachSide(a:Pick<Attempt,"run"|"attempt"|"place">,digest:string|null,as:string,side:readonly SideEntry[]):Promise<void> {
  if (digest===null) return void await saveManifest({run:a.run,attempt:a.attempt,place:placeKey(a.place),folder:null},{...EMPTY,digest:as},side);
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
/** 받을 판과, 받는 자리가 마지막으로 가졌던 판. */
export async function manifestFor(t:Ticket):Promise<{manifest:StoredManifest;base:StoredManifest|null}|null> {
  if (t.files===null) return null;
  const want=await one(itemsPool,"SELECT manifest FROM org_execution_files WHERE id=$1 AND run_ref=$2",[t.files,t.run]);
  const base=await one(itemsPool,`SELECT f.manifest FROM org_execution_folder p JOIN org_execution_files f ON f.id=p.files_id
    WHERE p.folder=$1 AND p.place=$2`,[t.folder,t.place]);
  return want ? {manifest:want.manifest,base:base?.manifest??null} : null;
}

/** 끝난 지 오래된 세션이 남긴 판과 확정 지점을 지운다. 폴더의 기준으로 쓰이는 판은 남긴다. 다시 돌아오지 않는 폴더의 기준은 더 오래 두고 지운다. */
export async function forgetOldFiles(days=14):Promise<void> {
  const over=(at:string)=>`${at}<now()-make_interval(days=>$1) AND NOT EXISTS(SELECT 1 FROM org_session_state s WHERE s.id=x.run_ref AND s.exited_at IS NULL AND s.superseded_by IS NULL)`;
  await itemsPool.query("DELETE FROM org_execution_folder WHERE updated_at<now()-make_interval(days=>$1)",[days*6]);
  await itemsPool.query(`DELETE FROM org_execution_confirm x WHERE ${over("confirmed_at")}`,[days]);
  await itemsPool.query(`DELETE FROM org_execution_files x WHERE ${over("created_at")} AND NOT EXISTS(SELECT 1 FROM org_execution_folder f WHERE f.files_id=x.id)`,[days]);
}

/** 중앙 자리가 제 저장소와 주고받는 길. 자기 서버에 HTTP로 묻지 않는다. 워크스페이스는 부른 쪽의 문맥이 정한다. */
export const localFiles=(raw:string)=>({
  async json(method:string,path:string,body?:unknown):Promise<unknown> {
    if (path==="/missing") { await openTicket(raw,"push"); return {missing:await missingBlobs((body as {sha256?:unknown})?.sha256)}; }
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
