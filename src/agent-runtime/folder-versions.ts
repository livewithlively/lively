// #6704. 한 프로젝트 폴더를 여러 컴퓨터에서 여러 세션이 함께 고친다. 자리마다 어느 판까지 담아 봤는지 적어 두고, 받는 쪽과 보낸 판이
// 함께 담아 본 가장 새 판을 찾는다. 그 뒤로 달라진 쪽이 고친 것이고, 둘 다 달라졌으면 겹친 것이다. 여기에는 계산만 있다.
//
// 저장소는 따로 센다. 세션은 제 저장소만 담으므로, 옆 세션의 판은 이 저장소를 말하지 않는다. 겹쳐서 따로 둔 것도 따로 센다. 합치기 전에는
// 담은 것이 아니다. 합쳤는지는 따로 둔 폴더에서 그것이 없어졌는지로 안다.

/** 폴더마다(at) 가장 새 판의 번호. 한 폴더에서는 한 번에 하나만 재고 번호는 재기 직전에 받는다. 그래서 거기서 앞서 잰 판도 모두 들어 있다. */
export type Vector=Record<string,number>;
/** 단위마다 담아 본 것. ""는 저장소 밖의 파일 전체, repo:는 저장소 하나, file:은 전체와 다르게 셀 파일이다. */
export type Seen=Record<string,Vector>;
/** 겹쳐서 따로 둔 것. at에서 없어지면 합친 것이고, 그때 seen까지 담은 것이 된다. */
export interface Open { unit:string; at:string; seen:Vector }
/** 판이 말하는 것. 저장소는 여기 있는 것만 말한다. 아직 합치지 않은 것은 판을 따라다닌다. */
export interface Said { seen:Seen; open:Open[] }
export interface Version extends Said { id:number; /** 잰 폴더 */ at:string }
/** 자리 하나의 폴더가 담은 것. at은 그 폴더의 표식이다. 같은 컴퓨터라도 폴더를 새로 만들었으면 다른 폴더다. */
export interface Held extends Said { at:string }
/** 판의 목록에서 여기 필요한 것만. */
export interface Listing { files:readonly {path:string}[]; repos:readonly {path:string}[]; skipped:readonly {path:string;reason:string}[] }

/** 담은 쪽에 있지만 그 판이 말하지 않는 저장소의 까닭. 옆 세션의 것이거나 git으로 읽지 못한 것이다. 지운 것으로 보지 않는다. */
export const UNSAID:ReadonlySet<string>=new Set(["other-session","broken-repo"]);
export const LOOSE="", repoUnit=(p:string)=>"repo:"+p, fileUnit=(p:string)=>"file:"+p;
const isFile=(u:string)=>u.startsWith("file:"), isRepo=(u:string)=>u.startsWith("repo:");
export const pathOf=(u:string)=>u.slice(5);
export const blank=(at:string):Held=>({seen:{},open:[],at});
// 따로 둔 파일이 이보다 많으면 하나씩 세지 않고 폴더째 담지 않은 것으로 둔다. 돌아올 때 겹쳤다고 더 묻게 될 뿐 잃는 것은 없다.
export const OPEN_MAX=200;

export const vectorOf=(s:Seen,u:string):Vector=>s[u] ?? (isFile(u) ? s[LOOSE] : undefined) ?? {};
const join=(a:Vector,b:Vector):Vector=>{ const out={...a}; for (const [p,n] of Object.entries(b)) out[p]=Math.max(out[p]??0,n); return out; };
const covers=(a:Vector,b:Vector)=>Object.entries(b).every(([p,n])=>(a[p]??0)>=n);
// 전체와 다를 것이 없어진 파일은 더 따로 세지 않는다.
const tidy=(s:Seen):Seen=>Object.fromEntries(Object.entries(s).filter(([u,v])=>!isFile(u) || !covers(v,s[LOOSE]??{})));

/** 재기 직전. 이 폴더에서 앞서 잰 것은 모두 이번 판에 들어간다. */
export const begun=(h:Held,id:number):Held=>({...h,seen:Object.fromEntries(Object.entries({[LOOSE]:{},...h.seen}).map(([u,v])=>[u,{...v,[h.at]:id}]))});

/** 따로 두었던 것이 그 자리에서 없어졌다. 합쳤거나 버린 것이므로 이제 담은 것이다. gone은 없어진 자리(at)다. */
export function merged(h:Held,gone:(at:string)=>boolean):Held {
  const done=h.open.filter(o=>gone(o.at)), seen:Seen={...h.seen};
  for (const o of done) seen[o.unit]=join(vectorOf(seen,o.unit),o.seen);
  return done.length ? {...h,seen:tidy(seen),open:h.open.filter(o=>!done.includes(o))} : h;
}

/** 잰 것에 무엇이 들어 있나. h는 재기 직전의 것이다. version은 그 판이 말하는 것이고, held는 그 자리의 폴더가 담은 것이다. */
export function measured(h:Held,id:number,m:Listing):{version:Said;held:Held} {
  const there=new Set([...m.files,...m.repos,...m.skipped].map(x=>x.path)), silent=new Set(m.skipped.filter(s=>UNSAID.has(s.reason)).map(s=>repoUnit(s.path)));
  const seen:Seen={...h.seen};
  for (const r of m.repos) seen[repoUnit(r.path)]??={[h.at]:id};
  // 따로 둔 폴더째로 세는 것은 그 아래에 하나라도 있으면 남은 것이다.
  const held=merged({...h,seen},at=>!there.has(at) && (at.includes("/") || ![...there].some(p=>p.startsWith(at+"/"))));
  return {version:{seen:Object.fromEntries(Object.entries(held.seen).filter(([u])=>!silent.has(u))),open:held.open},held};
}

/** 재는 사이 이 자리의 기록이 더 나아갔어도(두 서버가 잠깐 함께 돌 때) 잃지 않게, 재면서 달라진 것만 지금 기록에 얹는다. */
export function advanced(now:Held,before:Held,after:Held):Held {
  const left=new Set(after.open.map(o=>o.at)), seen:Seen={...now.seen};
  for (const [u,v] of Object.entries(after.seen)) if (!before.seen[u]) seen[u]=join(now.seen[u]??{},v);
  return merged({...now,seen},at=>before.open.some(o=>o.at===at) && !left.has(at));
}

/**
 * 그 판을 다 놓았다. aside는 겹쳐서 at에 따로 둔 것이다. 그것은 아직 담은 것이 아니다. left는 앞서 따로 두었던 것(양쪽의 open)이 놓은 뒤에도
 * 여기 남아 있나다. 없으면 이 판이나 앞의 판을 놓으며 지운 것, 곧 다른 자리에서 합친 것이다. 합친 것이 여기 놓였으면 v가 이미 말하고,
 * 그것과 또 겹쳤으면 새로 따로 둔 것이 가지고 있다. 여기서 합친 것이 아니므로 담았다고 적지 않는다.
 */
export function took(h:Held,v:Said,aside:readonly {unit:string;at:string}[],left:(at:string)=>boolean):Held {
  const files=aside.filter(a=>isFile(a.unit)), folder=files.length>OPEN_MAX ? files[0]!.at.split("/")[0]! : null;
  const put=folder===null ? [...aside] : [...aside.filter(a=>isRepo(a.unit)),{unit:LOOSE,at:folder}], kept=new Set(put.map(a=>a.unit));
  const seen:Seen={}, units=new Set([LOOSE,...Object.keys(h.seen),...Object.keys(v.seen),...kept]);
  for (const u of units) {
    const mine=vectorOf(h.seen,u);
    seen[u]=kept.has(u) || isFile(u) && kept.has(LOOSE) || isRepo(u) && !v.seen[u] ? mine : join(mine,vectorOf(v.seen,u));
  }
  const open=new Map<string,Open>();
  // 앞서 따로 둔 자리에 이어서 놓았으면 그 자리는 두 판을 모두 담은 것이다.
  for (const o of [...[...h.open,...v.open].filter(o=>left(o.at)),...put.map(a=>({...a,seen:vectorOf(v.seen,a.unit)}))]) {
    const k=o.unit+"\0"+o.at, was=open.get(k);
    open.set(k,was ? {...o,seen:join(was.seen,o.seen)} : o);
  }
  return {seen:tidy(seen),open:[...open.values()],at:h.at};
}

const says=(v:Version,u:string)=>!isRepo(u) || v.seen[u]!==undefined;
/** 그 폴더의 n번까지에서 이 단위를 말하는 가장 새 판. n번이 지워졌으면(대화를 완전히 지운 경우) 그 앞의 것을 쓴다. */
function newest<V extends Version>(list:readonly V[],u:string,at:string,n:number):V|null {
  let best:V|null=null;
  for (const v of list) if (v.at===at && v.id<=n && says(v,u) && (!best || v.id>best.id)) best=v;
  return best;
}
// 받는 자리와 보낸 판이 이 단위에서 함께 담아 본 판 가운데 가장 새것. 서로 모르고 갈라졌던 것이 양쪽에 다 들어와 있으면 여럿이다.
// exact면 그 번호의 판이 하나라도 없을 때 답하지 않는다.
function bases<V extends Version>(list:readonly V[],a:Vector,b:Vector,u:string,exact:boolean):V[]|null {
  const found:V[]=[];
  for (const at of Object.keys(a)) if (b[at]) {
    const n=Math.min(a[at]!,b[at]!), v=newest(list,u,at,n);
    if (exact && v?.id!==n) return null;
    if (v) found.push(v);
  }
  return found.filter(x=>!found.some(y=>y!==x && (vectorOf(y.seen,u)[x.at]??0)>=x.id)).sort((x,y)=>x.id-y.id);
}
/**
 * 이 단위의 기준. 받는 쪽의 것이 기준과 같으면 여기서 고치지 않은 것이고, 보낸 쪽의 것이 기준과 같으면 저쪽에서 고치지 않은 것이다.
 * 갈라졌던 판이 여럿이면 그 판들을 다시 그 앞의 기준으로 합친 것이 기준이다. 거기서도 겹쳤던 것은 기준이 없다. 그러면 묻게 된다.
 */
export const baseOf=<V extends Version,T>(list:readonly V[],a:Vector,b:Vector,u:string,read:(v:V)=>ReadonlyMap<string,T>,same:(x:T,y:T)=>boolean):Map<string,T>=>
  baseIn(list,a,b,u,read,same,false)!;
function baseIn<V extends Version,T>(list:readonly V[],a:Vector,b:Vector,u:string,read:(v:V)=>ReadonlyMap<string,T>,same:(x:T,y:T)=>boolean,exact:boolean):Map<string,T>|null {
  const all=bases(list,a,b,u,exact);
  if (!all) return null;
  const [first,...rest]=all, equal=(x:T|undefined,y:T|undefined)=>x===y || x!==undefined && y!==undefined && same(x,y);
  if (!first) return new Map();
  const out=new Map(read(first));
  let vec=vectorOf(first.seen,u);
  for (const next of rest) {
    const other=read(next), theirs=vectorOf(next.seen,u);
    let under:Map<string,T>|null|undefined;
    for (const p of new Set([...out.keys(),...other.keys()])) {
      const x=out.get(p), y=other.get(p);
      if (equal(x,y)) continue;
      if (under===undefined) under=baseIn(list,vec,theirs,u,read,same,true);
      const z=under?.get(p);
      if (under && equal(x,z) && y!==undefined) out.set(p,y); else if (!under || !equal(y,z) || y===undefined) out.delete(p);
    }
    vec=join(vec,theirs);
  }
  return out;
}
/** baseOf가 읽을 수 있는 판. 목록은 커서 이것만 가져온다. */
export function readsOf(list:readonly Version[],a:Vector,b:Vector,u:string):number[] {
  const out=new Set<number>();
  baseOf(list,a,b,u,v=>{ out.add(v.id); return new Map([["",v.id]]); },(x,y)=>x===y);
  return [...out];
}
/** 기준을 따로 골라야 하는 단위. 보낸 판이 말하지 않는 저장소는 들지 않는다. 어느 판에서든 따로 세던 파일은 따로 고른다. */
export const unitsOf=(list:readonly Version[],here:Seen,theirs:Seen):string[]=>
  [...new Set([LOOSE,...Object.keys(theirs),...[here,...list.map(v=>v.seen)].flatMap(s=>Object.keys(s).filter(isFile))])];

/** 앞으로 기준이 될 수 있어 남겨야 하는 판과, 그런 판이 여럿일 때 다시 견줄 그 앞의 판. refs는 자리마다의 폴더와 확정해 둔 판이 담은 것이다. 합치면 담게 될 것도 센다. */
export function needed(list:readonly Version[],refs:readonly Said[]):Set<number> {
  const out=new Set<number>(), want=refs.flatMap(r=>[...Object.entries(r.seen),...r.open.map((o):[string,Vector]=>[o.unit,o.seen])]);
  for (const [u,vec] of want) for (const [at,n] of Object.entries(vec)) {
    const v=newest(list,u,at,n);
    if (!v) continue;
    out.add(v.id);
    for (const [from,m] of Object.entries(vectorOf(v.seen,u))) { const w=newest(list,u,from,m); if (w) out.add(w.id); }
  }
  return out;
}
