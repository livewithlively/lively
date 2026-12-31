// 매니지드에서 코덱스는 컨테이너를 회수할 때마다 모든 대화의 색인과 긴 대화의 표시 데이터를 다시 만든다.
// #5648 때문에 실행 중인 WAL은 공유 홈에 놓을 수 없다. 대화가 쉬는 동안 SQLite 온라인 백업을 떠 두고,
// 같은 원본을 이어 열 때만 검증한 목록과 필요한 화면 기록을 새 컨테이너에 넣는다. 원본 jsonl은 읽기 전용이다.
import { nodeJsonAt, type MemberExecAt } from "./terminal-member-fs.js";
import { CODEX_SQLITE_HOME_IN_CONTAINER } from "./catalog.js";

export async function codexResumeCache(at: MemberExecAt, op: "save" | "restore", id: string): Promise<boolean> {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) return false;
  const start = Date.now();
  const hit = await nodeJsonAt<boolean>(at, CODEX_CACHE_JS, { op, id, local: CODEX_SQLITE_HOME_IN_CONTAINER },
    { timeoutMs: op === "save" ? 6500 : 11000 }).catch(() => false);
  console.info("[codex-resume-cache]", op, hit ? "ok" : "miss", Date.now() - start, "ms");
  return hit;
}

// 중계가 코덱스와 동일한 구성원 계정·컨테이너에서 실행한다. 경로나 번호를 명령문에 보간하지 않는다.
// 공유 영역에는 닫힌 사본만 둔다. 중계 시간 초과 후 늦게 도착한 사본이 실행 중인 DB를 덮지 않도록
// 새 디렉터리 단위로만 공개한다. 저장 공간과 정리 대상도 이 기능이 만든 파일로 한정한다.
export const CODEX_CACHE_JS = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { join } = path;
const root = join(require('node:os').homedir(), '.codex');
const cache = join(root, '.lively-resume-v1');
const names = ['state_5.sqlite', 'thread_history_1.sqlite'];
const maxBytes = 192 * 1024 * 1024;
const ttl = 7 * 86400000;
const started = Date.now();
process.umask(0o077);

function check(b) { if (!b) throw Error('cache miss'); }
function file(p) {
  const st = fs.lstatSync(p);
  check(st.isFile() && st.size > 0);
  return st;
}
function digest(p) {
  const hash = createHash('sha256');
  const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const buf = Buffer.allocUnsafe(512 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length)) > 0) hash.update(buf.subarray(0, n));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}
function inventory() {
  const list = {};
  for (const folder of ['sessions', 'archived_sessions']) {
    const dir = join(root, folder);
    if (!fs.existsSync(dir)) continue;
    check(fs.lstatSync(dir).isDirectory());
    for (const rel of fs.readdirSync(dir, {recursive:true})) {
      if (!path.basename(rel).startsWith('rollout-')) continue;
      const p = join(folder, rel);
      const st = file(join(root, p));
      list[p] = st.size + ':' + st.mtimeMs;
    }
  }
  return list;
}
function entries() {
  return fs.readdirSync(cache, {withFileTypes:true})
    .filter(e => e.isDirectory() && /^[a-f0-9-]{36}\.[0-9]{13}\.[a-zA-Z0-9]{6}$/.test(e.name))
    .map(e => ({dir:join(cache,e.name), id:e.name.slice(0,36), at:Number(e.name.split('.')[1])}))
    .sort((a,b) => b.at-a.at);
}
function prune() {
  let bytes = 0;
  const kept = new Set();
  for (const e of entries()) {
    if (!fs.existsSync(join(e.dir,'ready.json')) && started-e.at < 60000) continue;
    const size = names.reduce((s,n) => s + (fs.statSync(join(e.dir,n),{throwIfNoEntry:false})?.size || 0), 0);
    if (!kept.has(e.id) && started-e.at <= ttl && bytes+size <= 2*maxBytes && size) {
      kept.add(e.id);
      bytes += size;
    } else {
      for (const f of [...names,'ready.json']) fs.rmSync(join(e.dir,f),{force:true});
      fs.rmdirSync(e.dir);
    }
  }
}
// 변환해 온 대화 등 legacy 형식은 원문에서 직접 그린다. 화면 DB가 없거나 다른 대화의 행만 있을 수 있다.
// 복사해 둔 목록에서 형식을 읽는다. 빠진 파일이나 사본의 설명만으로는 기존 형식이라고 판단하지 않는다.
function databases(dir,id) {
  const db = new DatabaseSync(join(dir,names[0]),{readOnly:true});
  try {
    const mode = db.prepare('SELECT history_mode FROM threads WHERE id=?').get(id)?.history_mode;
    check(mode === 'legacy' || mode === 'paginated');
    return mode === 'legacy' ? names.slice(0,1) : names;
  } finally { db.close(); }
}
function validate(dir,id,selected) {
  const db = new DatabaseSync(join(dir,names[0]),{readOnly:true});
  let history;
  try {
    check(db.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok');
    check(db.prepare('SELECT status FROM backfill_state WHERE id=1').get()?.status === 'complete');
    const rows = db.prepare('SELECT id, rollout_path FROM threads').all();
    const files = new Map(rows.map(r => [r.id, path.relative(root,r.rollout_path)]));
    const target = files.get(id);
    check(target?.startsWith('sessions/') && target.endsWith('-'+id+'.jsonl'));
    const indexed = [...files.values()];
    if (selected.length === 1) return {hashes:{[target]:digest(join(root,target))}, indexed};
    history = new DatabaseSync(join(dir,names[1]),{readOnly:true});
    check(history.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok');
    const projections = history.prepare('SELECT thread_id, next_rollout_byte_offset FROM thread_history_projection_state').all();
    check(projections.some(r => r.thread_id === id));
    const hashes = {};
    for (const row of projections) {
      const rel = files.get(row.thread_id);
      check(rel?.startsWith('sessions/') && rel.endsWith('-'+row.thread_id+'.jsonl'));
      const p = join(root,rel);
      check(row.next_rollout_byte_offset <= file(p).size);
      hashes[rel] = digest(p);
    }
    return {hashes, indexed};
  } finally { history?.close(); db.close(); }
}
async function save(local,id,version,tmp) {
  check(fs.lstatSync(local).isDirectory());
  let bytes = 0;
  async function copy(n) {
    const src = join(local,n);
    check(file(src).size <= maxBytes);
    const db = new DatabaseSync(src,{readOnly:true});
    try {
      const size = db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size;
      check((bytes += size) <= maxBytes);
      await backup(db,join(tmp,n),{rate:1024});
    } finally { db.close(); }
  }
  await copy(names[0]);
  const selected = databases(tmp,id);
  if (selected.length === 2) await copy(names[1]);
  const list = inventory();
  const {hashes,indexed} = validate(tmp,id,selected);
  // 보관 대상은 코덱스가 대화 파일에서 만든 색인이다. 원격 제어 등록이 든 상태 DB는 재사용하지 않는다.
  const db = new DatabaseSync(join(tmp,names[0]),{readOnly:true});
  try { check(!db.prepare("SELECT 1 FROM remote_control_enrollments LIMIT 1").get()); }
  finally { db.close(); }
  check(indexed.every(p => list[p]));
  check(Object.keys(hashes).every(p => {
    const st = file(join(root,p));
    return list[p] === st.size + ':' + st.mtimeMs;
  }));
  const sums = selected.map(n => digest(join(tmp,n)));
  const dir = fs.mkdtempSync(join(cache,id+'.'+started+'.'));
  try {
    for (const n of selected) fs.copyFileSync(join(tmp,n),join(dir,n));
    fs.writeFileSync(join(dir,'ready.json'), JSON.stringify({version,hashes,list,sums}));
  } catch (err) { fs.rmSync(dir,{force:true,recursive:true}); throw err; }
  try { prune(); } catch {}
}
// 코덱스의 체크포인트는 한 곳뿐이라 오래된 다른 대화 한 건이 바뀌면 그 뒤의 모든 파일을 다시 읽는다.
// 건너뛸 양이 클 때만 바뀐 원문을 분리해 같은 버전의 목록 작성기를 돌린다. 로그인·설정·대화 요청은
// 전달하지 않는다. 전부 반영됐을 때만 임시 목록을 채택한다. 실패하면 원래 체크포인트로 돌아간다.
function refreshChanged(tmp,paths,known,list,previous,from) {
  const tail = paths.slice(from);
  const delta = tail.filter(p => !known.has(p) || list[p] !== previous[p]);
  const bytes = files => files.reduce((total,p) => total + Number(list[p].split(':')[0]),0);
  const size = bytes(delta);
  if (delta.length > 128 || size > 512*1024*1024 || bytes(tail)-size < 256*1024*1024) return false;
  const work = fs.mkdtempSync(join(tmp,'list-'));
  const home = join(work,'home'), sql = join(work,'db');
  const stage = join(sql,names[0]), dest = join(tmp,names[0]);
  try {
    fs.mkdirSync(sql);
    fs.copyFileSync(dest,stage);
    const db = new DatabaseSync(stage);
    try { db.exec("UPDATE backfill_state SET status='pending',last_watermark=NULL WHERE id=1"); }
    finally { db.close(); }
    // 다른 세션이 쓰는 중일 수 있다. 처음 목록을 읽을 때의 크기까지만 복사한다.
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (const p of delta) {
      check(/^sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-[^/]+\.jsonl$/.test(p));
      const src = join(root,p), copy = join(home,p);
      const [length,mtime] = list[p].split(':').map(Number);
      fs.mkdirSync(path.dirname(copy),{recursive:true});
      const fd = fs.openSync(src,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const st = fs.fstatSync(fd);
        check(st.isFile() && (st.size > length || (st.size === length && st.mtimeMs === mtime)));
        const out = fs.openSync(copy,'wx');
        try {
          for (let left=length;left>0;) {
            const n = fs.readSync(fd,buf,0,Math.min(buf.length,left),null);
            check(n > 0 && fs.writeSync(out,buf,0,n) === n);
            left -= n;
          }
        } finally { fs.closeSync(out); }
      } finally { fs.closeSync(fd); }
      fs.utimesSync(copy,mtime/1000,mtime/1000);
    }
    const input = [
      {id:1,method:'initialize',params:{clientInfo:{name:'lively',version:'1'}}},
      {method:'initialized',params:{}},
      {id:2,method:'thread/list',params:{limit:1}},
    ].map(x => JSON.stringify(x)+'\n').join('');
    const timeout = 9200-(Date.now()-started);
    check(timeout > 0);
    execFileSync('codex',['app-server'],{
      cwd:work,input,stdio:['pipe','ignore','ignore'],timeout,killSignal:'SIGKILL',
      env:{PATH:process.env.PATH,LANG:'C.UTF-8',HOME:work,CODEX_HOME:home,CODEX_SQLITE_HOME:sql,
        HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'},
    });
    const next = new DatabaseSync(stage);
    try {
      check(next.prepare('SELECT status FROM backfill_state WHERE id=1').get()?.status === 'complete');
      const move = next.prepare('UPDATE threads SET rollout_path=? WHERE id=? AND rollout_path=?');
      next.exec('BEGIN');
      for (const p of delta) {
        const match = /-([a-f0-9-]{36})\.jsonl$/.exec(p);
        check(match && move.run(join(root,p),match[1],join(home,p)).changes === 1);
      }
      check(next.prepare('SELECT count(*) AS n FROM threads').get().n === paths.length);
      check(!next.prepare('SELECT 1 FROM remote_control_enrollments LIMIT 1').get());
      next.exec('COMMIT');
      check(next.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok');
      check(next.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy === 0);
    } finally { next.close(); }
    check(file(stage).size <= maxBytes);
    fs.renameSync(stage,dest);
    return true;
  } finally { fs.rmSync(work,{recursive:true,force:true}); }
}
function restore(local,id,version,tmp) {
  const e = entries().find(e => e.id===id && started-e.at <= ttl);
  check(e);
  const meta = join(e.dir,'ready.json');
  check(file(meta).size < 4*1024*1024);
  const m = JSON.parse(fs.readFileSync(meta,'utf8'));
  check(m.version === version);
  const list = inventory();
  check(Object.keys(m.list).every(p => list[p]));
  function copy(i) {
    const n = names[i];
    const src = join(e.dir,n);
    check(file(src).size <= maxBytes);
    fs.copyFileSync(src,join(tmp,n));
    check(digest(join(tmp,n)) === m.sums[i]);
  }
  copy(0);
  const selected = databases(tmp,id);
  check(m.sums.length === selected.length);
  if (selected.length === 2) copy(1);
  const {hashes,indexed} = validate(tmp,id,selected);
  check(Object.keys(hashes).every(p => list[p] && hashes[p] === m.hashes[p]));
  // 다른 세션이 만들거나 갱신한 기록은 코덱스의 원래 백필로 반영한다. 0.180의 체크포인트는
  // 홈 상대경로 순으로 마지막으로 읽은 파일이다(rollout/src/metadata.rs). 개인 사본만 바꾼다.
  const known = new Set(indexed);
  const paths = Object.keys(list).sort();
  const from = paths.findIndex(p => !known.has(p) || list[p] !== m.list[p]);
  if (from >= 0) {
    let refreshed = false;
    try { refreshed = refreshChanged(tmp,paths,known,list,m.list,from); } catch {}
    if (!refreshed) {
      const db = new DatabaseSync(join(tmp,names[0]));
      try {
        db.prepare("UPDATE backfill_state SET status='pending',last_watermark=? WHERE id=1").run(paths[from-1] ?? null);
      } finally { db.close(); }
    }
  }
  // 목록을 갱신하는 사이에 이어 열 원문이 다시 쓰였으면 방금 만든 사본도 쓰지 않는다.
  for (const p of Object.keys(hashes)) {
    const st = file(join(root,p));
    check(list[p] === st.size + ':' + st.mtimeMs);
  }
  check(!fs.existsSync(local) && Date.now()-started < 10300);
  fs.renameSync(tmp,local);
}
async function run({op,local,id,version}) {
  check(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id));
  if (op==='restore') check(!fs.existsSync(local) && fs.existsSync(cache));
  else check(op==='save' && fs.existsSync(local));
  const v = version || execFileSync('codex',['--version'],{timeout:1000,encoding:'utf8'}).trim();
  check(/^(?:codex-cli )?0\.180\.\d+$/.test(v));
  if (op==='save') fs.mkdirSync(cache,{recursive:true,mode:0o700});
  const st = fs.lstatSync(cache);
  check(st.isDirectory() && st.uid===process.getuid() && !(st.mode & 0o077));
  const tmp = fs.mkdtempSync(local+'-resume-');
  try {
    if (op==='save') await save(local,id,v,tmp);
    else restore(local,id,v,tmp);
    return true;
  } finally { fs.rmSync(tmp,{force:true,recursive:true}); }
}
require('node:readline').createInterface({input:process.stdin}).once('line', line => {
  process.stdin.pause();
  // 세션 중계는 입력의 끝을 전하지 않는다. 응답이 다 나간 뒤 명시적으로 끝낸다.
  run(JSON.parse(line)).catch(() => false).then(ok => process.stdout.write(JSON.stringify(ok), () => process.exit(0)));
});
`;
