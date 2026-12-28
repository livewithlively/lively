// #6704. 옮기거나 확정할 작업 폴더의 판을 중앙에 둔다. 파일은 지문으로 저장하므로 바뀐 것만 오간다.
// 보내고 받는 쪽은 한 번 쓰는 표(ticket)만 가진다. 세션 토큰을 쓰면 실행권을 거두는 순간 복원도 막힌다.
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { defaultBlobStoreKind, getBlob, SHA256_RE, storeBlobs, streamBlob } from "../apps/app-blob-store.js";
import { itemsPool, one, q, withTx, type Db } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { advanced, baseOf, begun, blank, fileUnit, LOOSE, measured, merged, needed, pathOf, readsOf, repoUnit, took, unitsOf, vectorOf, type Held, type Said, type Version } from "./folder-versions.js";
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
interface Ticket { run:string; attempt:string; place:string; mode:"push"|"pull"; files:number|null;
  /** 공유 폴더 아래의 작업 폴더. 그 자리가 지금까지 담아 본 판을 이 이름으로 찾는다. */
  folder:string|null;
  /** 재기 시작하며 받은 판 번호와, 그때 그 폴더가 담은 것. */
  began:{id:number;held:Held}|null }

/** temp는 그 작업만 쓰는 임시 폴더의 이름이다. 한 컴퓨터에서 여럿이 함께 뜨므로 자리의 기록을 폴더마다 나눈다. 나누지 않으면 서로의 기록을 덮어 기준을 잃는다. */
export async function issueTicket(a:Pick<Attempt,"run"|"attempt"|"place">,mode:"push"|"pull",o:{files?:number;folder?:string|null;temp?:string|null}={}):Promise<string> {
  const raw=randomBytes(32).toString("base64url");
  await itemsPool.query("DELETE FROM org_execution_ticket WHERE expires_at<now()");
  await itemsPool.query(`INSERT INTO org_execution_ticket(hash,run_ref,attempt,place,mode,files_id,folder,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,now()+make_interval(secs=>$8::double precision/1000))`,
    [hash(raw),a.run,a.attempt,placeKey(a.place)+(o.temp ? "#"+o.temp : ""),mode,o.files??null,o.folder??null,TICKET_MS]);
  return raw;
}
export async function openTicket(raw:unknown,mode?:"push"|"pull"):Promise<Ticket> {
  const r=typeof raw==="string" && raw.length>=40 && raw.length<=80 ? await one(itemsPool,`SELECT run_ref AS run,attempt,place,mode,files_id AS files,folder,began
    FROM org_execution_ticket WHERE hash=$1 AND expires_at>now()`,[hash(raw)]) : null;
  if (!r || (mode && r.mode!==mode)) throw new HttpError(401,"파일 전달 표가 없거나 끝났습니다");
  return {run:r.run,attempt:r.attempt,place:r.place,mode:r.mode,files:r.files===null?null:Number(r.files),folder:r.folder,began:r.began};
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

// ── 폴더의 판 ── 규칙은 folder-versions.ts에 있다. 여기서는 읽고 적는다. 한 폴더의 기록은 한 번에 하나만 고친다.
const lockFolder=(db:Db,folder:string)=>db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,6704))",[JSON.stringify([currentWorkspaceId(),folder])]);
const heldRow=(r:Record<string,any>):Held=>({at:r.root,seen:r.held.seen,open:r.held.open});
const heldAt=async(db:Db,folder:string,place:string):Promise<Held|null>=>{ const r=await one(db,"SELECT root,held FROM org_execution_folder WHERE folder=$1 AND place=$2",[folder,place]); return r ? heldRow(r) : null; };
async function keepHeld(db:Db,folder:string,place:string,h:Held) {
  const row=[folder,place,h.at,JSON.stringify({seen:h.seen,open:h.open})];
  if (await one(db,"UPDATE org_execution_folder SET root=$3,held=$4::jsonb,updated_at=now() WHERE folder=$1 AND place=$2 RETURNING id",row)) return;
  await db.query("INSERT INTO org_execution_folder(folder,place,root,held) VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING",row);
}
// 폴더의 표식은 그 폴더 안에 둔다(node/workspace-pack-job.ts). 적지 못하는 폴더면 자리 이름으로 센다.
const rootOf=(t:Pick<Ticket,"place">,root:unknown)=>typeof root==="string" && /^[\w-]{8,64}$/.test(root) ? root : t.place;
/** 지금 그 폴더가 담은 것. 적어 둔 것이 새로 만들기 전의 폴더 것이면 잇지 않는다. */
const heldNow=async(db:Db,t:{folder:string;place:string},at:string)=>{ const h=await heldAt(db,t.folder,t.place); return h?.at===at ? h : blank(at); };
const nextId=async(db:Db)=>Number((await one(db,"SELECT nextval(pg_get_serial_sequence('org_execution_files','id')) AS id"))!.id);

/** 재기 직전에 부른다. 올릴 판의 번호를 받는다. */
export async function beginFiles(raw:unknown,root?:unknown):Promise<void> {
  const t=await openTicket(raw,"push"), {folder,place}=t;
  if (folder===null) return;
  await withTx(async c=>{
    await lockFolder(c,folder);
    const id=await nextId(c), held=begun(await heldNow(c,{folder,place},rootOf(t,root)),id);
    await keepHeld(c,folder,place,held);
    await c.query("UPDATE org_execution_ticket SET began=$2::jsonb WHERE hash=$1",[hash(raw as string),JSON.stringify({id,held})]);
  });
}

// 앞으로 쓸 일이 없는 판을 지운다. 확정했거나 옮기는 중인 판, 실행마다 최근 몇 개, 그리고 기준이 될 수 있는 판은 남긴다. gone은 오래전에 끝난 세션의 것이다.
const PINNED=`(EXISTS(SELECT 1 FROM org_execution_confirm k WHERE k.run_ref=x.run_ref AND k.checkpoint->>'files'=x.digest)
  OR EXISTS(SELECT 1 FROM org_execution_transfer m WHERE m.run_ref=x.run_ref AND m.stage NOT IN ('running','aborted') AND m.payload->'checkpoint'->>'files'=x.digest))`;
async function prune(c:Db,folder:string,gone="false"):Promise<void> {
  const rows=await q(c,`SELECT x.id,x.root AS at,x.said,${PINNED} OR (row_number() OVER (PARTITION BY x.run_ref ORDER BY x.id DESC)<=${KEEP} AND NOT (${gone})) AS pinned
    FROM org_execution_files x WHERE x.folder=$1`,[folder]);
  const list=rows.map(r=>({id:Number(r.id),at:String(r.at),seen:r.said.seen,open:r.said.open,pinned:r.pinned===true}));
  const held=(await q(c,"SELECT root,held FROM org_execution_folder WHERE folder=$1",[folder])).map(heldRow), keep=needed(list,[...held,...list.filter(v=>v.pinned)]);
  const drop=list.filter(v=>!v.pinned && !keep.has(v.id)).map(v=>v.id);
  if (drop.length) await c.query("DELETE FROM org_execution_files WHERE id=ANY($1::bigint[])",[drop]);
}

/** 내용이 모두 도착한 판만 저장한다. */
export async function saveManifest(t:Pick<Ticket,"run"|"attempt"|"place"|"folder"|"began">,raw:unknown,side:readonly SideEntry[]=[]):Promise<number> {
  const m=manifestOf(raw), need=blobsOf(m,side);
  const lost=await missingBlobs(need);
  if (lost.length) throw new HttpError(409,`아직 받지 못한 파일이 ${lost.length}개 있습니다`);
  if (t.folder && !t.began) throw new HttpError(409,"재기 전에 판 번호를 받지 않았습니다");
  return withTx(async c=>{
    const {folder}=t, began=folder===null ? null : t.began!;
    if (folder!==null) await lockFolder(c,folder);
    const got=began && measured(began.held,began.id,m), id=began?.id ?? await nextId(c);
    // 답을 받지 못해 다시 보낸 것이면 이미 같은 번호로 적혀 있다.
    await c.query(`INSERT INTO org_execution_files(id,run_ref,attempt,folder,root,said,digest,manifest,side) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9::jsonb) ON CONFLICT DO NOTHING`,
      [id,t.run,t.attempt,folder,began?.held.at??null,got ? JSON.stringify(got.version) : null,m.digest,JSON.stringify(m),JSON.stringify(side)]);
    await c.query("INSERT INTO org_execution_blob(files_id,sha256) SELECT $1,h FROM unnest($2::text[]) AS h ON CONFLICT DO NOTHING",[id,need]);
    if (folder!==null && began && got) {
      const now=await heldAt(c,folder,t.place);
      if (now?.at===began.held.at) await keepHeld(c,folder,t.place,advanced(now,began.held,got.held));
      await prune(c,folder);
    } else await c.query(`DELETE FROM org_execution_files x WHERE run_ref=$1 AND folder IS NULL AND NOT ${PINNED}
      AND id<=(SELECT id FROM org_execution_files WHERE run_ref=$1 AND folder IS NULL ORDER BY id DESC OFFSET $2 LIMIT 1)`,[t.run,KEEP]);
    return id;
  });
}

/** 받기 전에 따로 두었던 것이 그 폴더에서 없어졌다. 여기서 합쳤거나 버린 것이다. */
export async function filesMerged(t:Ticket,b:{root?:unknown;gone?:unknown}):Promise<void> {
  const {folder,place}=t, gone=new Set(Array.isArray(b?.gone) ? b.gone : []);
  if (folder===null) return;
  await withTx(async c=>{
    await lockFolder(c,folder);
    await keepHeld(c,folder,place,merged(await heldNow(c,{folder,place},rootOf(t,b.root)),at=>gone.has(at)));
  });
}
/** 받는 자리가 그 판을 모두 놓았다. aside는 겹쳐서 folder 아래에 따로 둔 것(저장소는 이름 끝에 /. 앞서 둔 자리에 이어서 놓았으면 at에 그 자리), left는 앞서 따로 두었던 것 가운데 아직 남은 자리다. */
export async function filesPlaced(t:Ticket,b:{root?:unknown;aside?:{folder?:unknown;paths?:unknown;at?:unknown};left?:unknown}={}):Promise<void> {
  const {folder,place,files}=t, texts=(v:unknown)=>Array.isArray(v) ? v.filter((x):x is string=>typeof x==="string") : [];
  if (folder===null || files===null) return;
  const left=new Set(texts(b.left)), under=String(b.aside?.folder??""), at=(b.aside?.at ?? {}) as Record<string,unknown>;
  const aside=under ? texts(b.aside?.paths).map(p=>{ const repo=p.endsWith("/"), path=repo ? p.slice(0,-1) : p; return {unit:repo ? repoUnit(path) : fileUnit(path),at:Object.hasOwn(at,p) ? String(at[p]) : under+"/"+path}; }) : [];
  await withTx(async c=>{
    await lockFolder(c,folder);
    const said=(await one(c,"SELECT said FROM org_execution_files WHERE id=$1 AND folder=$2",[files,folder]))?.said;
    if (said) await keepHeld(c,folder,place,took(await heldNow(c,{folder,place},rootOf(t,b.root)),said,aside,at=>left.has(at)));
  });
}

const EMPTY:Omit<StoredManifest,"digest">={v:1,files:[],dirs:[],repos:[],skipped:[]};
/** 대화 곁 파일을 그 판에 붙인다. 작업 폴더를 옮기지 않는 세션이면 빈 판을 만들어 곁 파일만 담는다. */
export async function attachSide(a:Pick<Attempt,"run"|"attempt"|"place">,digest:string|null,as:string,side:readonly SideEntry[]):Promise<void> {
  if (digest===null) return void await saveManifest({run:a.run,attempt:a.attempt,place:placeKey(a.place),folder:null,began:null},{...EMPTY,digest:as},side);
  await withTx(async c=>{
    const r=await one(c,`UPDATE org_execution_files SET side=$3::jsonb WHERE id=(SELECT id FROM org_execution_files
      WHERE run_ref=$1 AND digest=$2 ORDER BY id DESC LIMIT 1) RETURNING id`,[a.run,digest,JSON.stringify(side)]);
    if (!r) throw new HttpError(409,"작업 폴더의 판을 찾지 못했습니다");
    await c.query("INSERT INTO org_execution_blob(files_id,sha256) SELECT $1,h FROM unnest($2::text[]) AS h ON CONFLICT DO NOTHING",
      [r.id,[...new Set(side.map(f=>f.sha256))]]);
  });
}

/** 다른 자리에서 담은 것 가운데 이 자리가 아직 받지 않은 판. 서로 모르고 갈라졌으면 여럿이고 오래된 것부터 준다. fresh면 이 자리의 폴더가 비어 있다. */
export async function filesToBring(folder:string,place:Location,fresh=false):Promise<number[]> {
  const here=fresh ? null : await heldAt(itemsPool,folder,placeKey(place)), has=(seen:Record<string,number>,v:{id:number;at:string})=>(seen[v.at]??0)>=v.id;
  const last=(await q(itemsPool,"SELECT DISTINCT ON (root) id,root,said FROM org_execution_files WHERE folder=$1 AND root IS DISTINCT FROM $2 ORDER BY root,id DESC",[folder,here?.at??null]))
    .map(r=>({id:Number(r.id),at:String(r.root),seen:vectorOf(r.said.seen,LOOSE)}));
  return last.filter(v=>!(here && has(vectorOf(here.seen,LOOSE),v)) && !last.some(o=>o!==v && has(o.seen,v))).map(v=>v.id).sort((a,b)=>a-b).slice(-8);
}

/** 등록 실행의 저장 지점은 대화 묶음을 그때의 폴더 판에 딸려 둔다. 판이 지워지면 함께 지워진다. */
export async function putTalk(gz:Buffer):Promise<string> { const sha=createHash("sha256").update(gz).digest("hex"); await putBlob(sha,gz); return sha; }
export const pinTalk=(db:Db,files:number,sha:string)=>db.query("INSERT INTO org_execution_blob(files_id,sha256) VALUES ($1,$2) ON CONFLICT DO NOTHING",[files,sha]).then(()=>undefined);
export async function readTalk(sha:string):Promise<Buffer> {
  const gz=await getBlob(defaultBlobStoreKind(),sha);
  if (!gz) throw new HttpError(409,"저장 지점의 대화를 찾지 못했습니다");
  return gz;
}

export interface FilesVersion { id:number; digest:string; manifest:StoredManifest; side:SideEntry[] }
const version=(r:Record<string,any>|undefined):FilesVersion|null => r ? {id:Number(r.id),digest:r.digest,manifest:r.manifest,side:r.side??[]} : null;
/** 그 실행이 확정한 지문의 판. 같은 지문이면 가장 최근 것이다. */
export async function filesByDigest(run:string,digest:string) {
  return version(await one(itemsPool,"SELECT id,digest,manifest,side FROM org_execution_files WHERE run_ref=$1 AND digest=$2 ORDER BY id DESC LIMIT 1",[run,digest]));
}
/** 그 판을 담을 때 git 정보가 망가져 빼 둔 저장소(workspace-pack.ts). 떠나온 컴퓨터에만 있다. */
export const leftRepos=async(run:string,digest="")=>(await q(itemsPool,`SELECT s->>'path' AS path FROM (SELECT manifest FROM org_execution_files WHERE run_ref=$1 AND digest=$2 ORDER BY id DESC LIMIT 1) f,
  jsonb_array_elements(f.manifest->'skipped') s WHERE s->>'reason'='broken-repo'`,[run,digest])).map(r=>String(r.path));
export async function latestFiles(a:Pick<Attempt,"run"|"attempt">,digest:string|null=null) {
  return version(await one(itemsPool,`SELECT id,digest,manifest,side FROM org_execution_files WHERE run_ref=$1 AND attempt=$2
    AND ($3::text IS NULL OR digest=$3) ORDER BY id DESC LIMIT 1`,[a.run,a.attempt,digest]));
}
/** 받을 판과 그 기준. 기준은 여러 판에서 단위마다 골라 모은 것이다. 받는 쪽이 이것과 다르면 여기서 고친 것이고, 보낸 판이 다르면 저쪽에서 고친 것이다. */
export interface Offer {
  manifest:StoredManifest; base:StoredManifest; mark:Mark;
  /** 겹쳐서 따로 두었던 자리. here는 이 폴더의 것, theirs는 그 판에 딸려 온 것이다. */
  open:{here:string[];theirs:string[]};
  /** 앞서 따로 둔 자리 가운데 이번에도 겹치면 이어서 놓을 수 있는 곳. 거기 있는 것이 base 그대로면 이 판의 앞선 내용이다. */
  spots:{path:string;at:string;repo:boolean;base:StoredManifest["files"][number]|StoredManifest["repos"][number]|null}[];
}
export async function manifestFor(t:Ticket,root?:unknown):Promise<Offer|null> {
  if (t.files===null) return null;
  // 어느 판을 줄지는 표를 낸 쪽이 정했다. 같은 대화의 다음 실행은 앞 실행이 남긴 판을 받는다.
  const want=await one(itemsPool,"SELECT manifest,said,root FROM org_execution_files WHERE id=$1",[t.files]);
  if (!want) return null;
  const at=rootOf(t,root), folder=t.folder, here=folder===null ? blank(at) : await heldNow(itemsPool,{folder,place:t.place},at), theirs:Said=want.said ?? {seen:{},open:[]};
  const list:Version[]=folder===null ? [] : (await q(itemsPool,"SELECT id,root AS at,said FROM org_execution_files WHERE folder=$1",[folder])).map(r=>({id:Number(r.id),at:r.at,...r.said as Said}));
  const units=unitsOf(list,here.seen,theirs.seen), vectors=(u:string)=>[vectorOf(here.seen,u),vectorOf(theirs.seen,u)] as const;
  // 그 자리가 보낸 판에도 있으면 저쪽도 아직 합치지 않은 것이라 다른 내용으로 덮을 수 없다.
  const carried=new Set([...(want.manifest as StoredManifest).files,...(want.manifest as StoredManifest).repos].map(x=>x.path)), spots=here.open.filter(o=>o.unit!==LOOSE && !carried.has(o.at) && (!o.unit.startsWith("repo:") || theirs.seen[o.unit]));
  const reads=[...new Set([...units.flatMap(u=>readsOf(list,...vectors(u),u)),...spots.flatMap(o=>readsOf(list,o.seen,vectorOf(theirs.seen,o.unit),o.unit))])], all=new Map((await q(itemsPool,"SELECT id,manifest FROM org_execution_files WHERE id=ANY($1::bigint[])",[reads]))
    .map(r=>{ const m=r.manifest as StoredManifest; return [Number(r.id),{files:new Map(m.files.map(f=>[f.path,f])),repos:new Map(m.repos.map(x=>[x.path,x])),dirs:new Map(m.dirs.map(d=>[d,d]))}] as const; }));
  type File=StoredManifest["files"][number]; type Repo=StoredManifest["repos"][number];
  const files=(u:string,[a,b]=vectors(u))=>baseOf<Version,File>(list,a,b,u,v=>all.get(v.id)!.files,(x,y)=>x.sha256===y.sha256), loose=files(LOOSE), repos:Repo[]=[];
  const repo=(u:string,[a,b]=vectors(u))=>baseOf<Version,Repo>(list,a,b,u,v=>all.get(v.id)!.repos,(x,y)=>[x.branch,x.head,x.index,x.work].join()===[y.branch,y.head,y.index,y.work].join()).get(pathOf(u));
  for (const u of units) {
    if (u.startsWith("file:")) { const p=pathOf(u), f=files(u).get(p); if (f) loose.set(p,f); else loose.delete(p); }
    else if (u!==LOOSE) { const r=repo(u); if (r) repos.push(r); }
  }
  const dirs=[...baseOf<Version,string>(list,...vectors(LOOSE),LOOSE,v=>all.get(v.id)!.dirs,()=>true).keys()];
  return {manifest:want.manifest,base:{v:1,digest:"",files:[...loose.values()],dirs,repos,skipped:[]},
    mark:{id:t.files,at:want.root??"",seen:theirs.seen,here:at,last:vectorOf(here.seen,LOOSE)[at]??0,known:at!==t.place},open:{here:here.open.map(o=>o.at),theirs:theirs.open.map(o=>o.at)},
    spots:spots.map(o=>{ const path=pathOf(o.unit), pair=[o.seen,vectorOf(theirs.seen,o.unit)] as const, isRepo=o.unit.startsWith("repo:"); return {path,at:o.at,repo:isRepo,base:(isRepo ? repo(o.unit,pair) : files(o.unit,pair).get(path))??null}; })};
}

/** 끝난 지 오래된 세션이 남긴 판과 확정 지점을 지운다. 폴더의 기준으로 쓰이는 판은 남긴다. 다시 돌아오지 않는 폴더의 기준은 더 오래 두고 지운다. */
export async function forgetOldFiles(days=14):Promise<void> {
  const over=(at:string)=>`${at}<now()-make_interval(days=>${Math.trunc(days)}) AND NOT EXISTS(SELECT 1 FROM org_session_state s WHERE s.id=x.run_ref AND s.exited_at IS NULL AND s.superseded_by IS NULL)`;
  await itemsPool.query("DELETE FROM org_execution_folder WHERE updated_at<now()-make_interval(days=>CASE WHEN place LIKE '%#%' THEN 1 ELSE $1 END)",[days*6]);
  await itemsPool.query(`DELETE FROM org_execution_confirm x WHERE ${over("confirmed_at")}`);
  await itemsPool.query(`DELETE FROM org_execution_files x WHERE folder IS NULL AND ${over("created_at")}`);
  for (const r of await q(itemsPool,`SELECT DISTINCT folder FROM org_execution_files x WHERE folder IS NOT NULL AND ${over("created_at")}`))
    await withTx(async c=>{ await lockFolder(c,r.folder); await prune(c,r.folder,over("x.created_at")); });
}

/** 중앙 자리가 제 저장소와 주고받는 길. 자기 서버에 HTTP로 묻지 않는다. 워크스페이스는 부른 쪽의 문맥이 정한다. */
export const localFiles=(raw:string)=>({
  async json(method:string,path:string,body?:unknown):Promise<unknown> {
    if (path==="/missing") { await openTicket(raw,"push"); return {missing:await missingBlobs((body as {sha256?:unknown})?.sha256)}; }
    if (path==="/begin") { await beginFiles(raw,(body as {root?:unknown})?.root); return {ok:true}; }
    if (path==="/merged") { await filesMerged(await openTicket(raw,"pull"),body as object); return {ok:true}; }
    if (path==="/placed") { await filesPlaced(await openTicket(raw,"pull"),body as object); return {ok:true}; }
    if (method==="PUT") return {ok:true,id:await saveManifest(await openTicket(raw,"push"),body)};
    return manifestFor(await openTicket(raw,"pull"),new URLSearchParams(path.split("?")[1]).get("root"));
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
