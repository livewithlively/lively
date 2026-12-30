// node --import tsx src/v6/source-sort.pg-test.mjs
// 실제 listSources SQL을 빈 시험 DB에서 실행한다. 로컬 시험 클러스터가 없으면 전용 컨테이너를 띄운다.
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const name='lively-source-sort-6213-'+process.pid;
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const url = process.env.ITEMS_DATABASE_URL ? new URL(process.env.ITEMS_DATABASE_URL) : null;
const disposable = url && ['localhost','127.0.0.1','[::1]'].includes(url.hostname) && url.pathname.endsWith('_test');
const db = 'source_sort_' + randomBytes(8).toString('hex') + '_test';
let pool, setup, admin, created = false;
try {
 const { Pool, Client } = await import('pg');
 if (disposable) {
   admin = new Client({ connectionString:url.href });
   await admin.connect();
   await admin.query('CREATE DATABASE ' + db);
   created = true;
   url.pathname = '/' + db;
   process.env.ITEMS_DATABASE_URL = url.href;
 } else {
   docker('run','--rm','-d','--name',name,'-e','POSTGRES_HOST_AUTH_METHOD=trust','-p','127.0.0.1::5432','pgvector/pgvector:pg18');
   const mapping=JSON.parse(docker('inspect','--format','{{json .NetworkSettings.Ports}}',name));
   process.env.ITEMS_DATABASE_URL='postgres://postgres@127.0.0.1:'+mapping['5432/tcp'][0].HostPort+'/postgres';
 }
 setup=new Pool({connectionString:process.env.ITEMS_DATABASE_URL,connectionTimeoutMillis:500});
 for(let n=0;;n++) { try {await setup.query('SELECT 1');break;} catch(e) {if(n>40)throw e;await new Promise(r=>setTimeout(r,100));} }
 await setup.query(`CREATE TABLE org_runtime_config(id int,visibility_axes jsonb); INSERT INTO org_runtime_config VALUES(1,'{}');
 CREATE TABLE source(id int PRIMARY KEY,name text,kind text,title text,body_md text,provenance text,external_system text,external_url text,occurred_at timestamptz,updated_at timestamptz,fields jsonb,parent_external_id text,visibility text,lifecycle text);
 CREATE TABLE knowledge_source(source_id int,name text); CREATE TABLE knowledge_category(name text,category_id int,state text); CREATE TABLE category(id int,key text,name text,state text);
 INSERT INTO source(id,name,kind,title,body_md,provenance,external_system,occurred_at,updated_at,fields,lifecycle) VALUES
 (1,'a','minutes','Alpha','needle','authored','fixture','2026-01-01','2026-01-01','{}','active'),
 (2,'b','minutes','Beta','needle','authored','fixture','2026-02-01','2026-02-01','{}','active'),
 (3,'c','minutes','Beta','needle','authored','fixture','2026-02-01','2026-02-01','{}','active'),
 (4,'d','minutes',NULL,'needle','authored','fixture',NULL,NULL,'{}','active'),
 (5,'e','minutes','needle title','needle','authored','fixture','2025-01-01','2025-01-01','{}','active'),
 (6,'f','minutes','Hidden','needle','authored','other','2030-01-01','2030-01-01','{}','active');`);
 await setup.end(); setup = undefined;
 ({itemsPool:pool}=await import('../../dist/db/client.js'));
 const sourceStore=process.env.LIVELY_SOURCE_STORE_UNDER_TEST || new URL('../../dist/v6/source-store.js',import.meta.url).href;
 const {listSources}=await import(sourceStore);
 const ids=async(f={})=>(await listSources({system:'fixture',...f})).map(r=>r.id);
 assert.deepEqual(await ids(),[3,2,1,5,4]);
 assert.deepEqual(await ids({sort:'newest'}),[3,2,1,5,4]);
 assert.deepEqual(await ids({sort:'oldest'}),[5,1,2,3,4]);
 assert.deepEqual(await ids({sort:'title'}),[1,2,3,5,4]);
 // Tied titles/dates must stay in the same order across page boundaries.
 assert.deepEqual(await ids({sort:'title',limit:1,offset:1}),[2]);
 assert.deepEqual(await ids({sort:'title',limit:1,offset:2}),[3]);
 assert.deepEqual(await ids({q:'needle'}),[5,3,2,1,4]);
 assert.deepEqual(await ids({q:'needle',sort:'newest'}),[3,2,1,5,4]);
 assert.deepEqual(await ids({q:'needle',sort:'oldest'}),[5,1,2,3,4]);
 assert.deepEqual(await ids({sort:'title DESC; DROP TABLE source; --'}),[3,2,1,5,4]);
 const {sourceCapabilities}=await import('../../dist/capabilities/source.js');
 const {z}=await import('zod');
 const capability=sourceCapabilities.find(c=>c.name==='source_list');
 const schema=z.object(capability.input);
 const parse=capability.expose.rest.find(r=>r.paths.includes('/api/ui/sources')).parse;
 for(const sort of ['newest','oldest','title'])assert.equal(schema.parse(parse({query:{sort}})).sort,sort);
 assert.equal(schema.safeParse(parse({query:{sort:'title DESC'}})).success,false);
 assert.equal(schema.parse(parse({query:{}})).sort,undefined);
 console.log('15 source ordering/filters/pagination/relevance/API whitelist assertions passed');
} finally {
 if(pool)await pool.end();
 await setup?.end();
 if (admin) {
   try { if (created) await admin.query('DROP DATABASE ' + db + ' WITH (FORCE)'); }
   finally { await admin.end(); }
 } else {
   try { docker('stop',name); } catch {}
 }
}
