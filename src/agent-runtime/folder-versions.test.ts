// #6704. 여러 컴퓨터와 여러 세션이 한 폴더를 무작위로 고치고 옮기고 끊긴다. 내용마다 무엇을 보고 고친 것인지 적어 두고,
// 규칙이 덮어도 된다고 한 것과 겹쳤다고 한 것을 그 기록과 대조한다. 규칙은 그 기록을 보지 못한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { baseOf, begun, blank, fileUnit, LOOSE, measured, merged, needed, pathOf, repoUnit, took, unitsOf, vectorOf, type Held, type Version } from "./folder-versions.js";

/**
 * id는 그 파일을 고친 일 하나, body는 내용이다. 예전 내용으로 되돌리면 body는 같고 id는 새것이다. 지운 것은 0이다.
 * past는 이 자리가 알게 된 모든 일이다. 두 자리에서 따로 같은 내용으로 고친 것이 만나면 twins다. 규칙은 body만 본다.
 */
interface Text { id:number; body:number; twins:readonly number[]; past:ReadonlySet<number> }
type Tree=Map<string,Text>;
interface Folder { name:string; files:Tree; repos:Tree; /** 지운 것을 보고 지웠나 */ gone:Map<string,Text>; held:Held }
interface Snap extends Version { files:Tree; repos:Tree; gone:Map<string,Text>; silent:Set<string> }
interface Sess { name:string; at:Folder; own:string|null; confirmed:Snap|null }

const FILES=["가","나","다","라"], ASIDE="따로";
const asked={all:0,needless:0,quiet:0,joined:0};
function world(seed:number) {
  let x=seed*2654435761>>>0; const rnd=(n:number)=>{ x^=x<<13; x>>>=0; x^=x>>>17; x^=x<<5; x>>>=0; return x%n; };
  let ids=0, texts=0, asides=0; const list:Snap[]=[], log:string[]=[];
  const fresh=(name:string):Folder=>({name,files:new Map(),repos:new Map(),gone:new Map(),held:blank(name+"#"+(++asides))});
  const places=["중앙","맥","윈도우"].map(fresh), bodies=new Map<number,number>(), pasts=new Map<number,ReadonlySet<number>>(), write=(body:number|null,...from:(Text|undefined)[]):Text=>{ const id=++texts, t={id,body:body??id,twins:[id],past:new Set(from.flatMap(t=>t ? [t.id,...t.past] : []))}; bodies.set(id,t.body); pasts.set(id,t.past); return t; };
  const after=(...from:(Text|undefined)[])=>write(null,...from);
  const mix=(t:Text,...more:Text[]):Text=>({...t,past:new Set([...t.past,...more.flatMap(m=>[m.id,...m.past])].filter(n=>n!==t.id))});
  const sessions:Sess[]=["A","B","C"].map((name,i)=>({name,at:places[0]!,own:i<2 ? "저장소"+name : null,confirmed:null}));
  for (const f of FILES) places[0]!.files.set(f,after()); for (const r of ["저장소A","저장소B","함께"]) places[0]!.repos.set(r,after());
  const others=(s:Sess)=>new Set(sessions.flatMap(o=>o!==s && o.own ? [o.own] : []));
  const push=(s:Sess):Snap=>{
    const f=s.at, id=++ids; f.held=begun(f.held,id); const silent=new Set([...others(s)].filter(r=>f.repos.has(r)));
    const repos=new Map([...f.repos].filter(([p])=>!silent.has(p)));
    const r=measured(f.held,id,{files:[...f.files.keys()].map(path=>({path})),repos:[...repos.keys()].map(path=>({path})),skipped:[...silent].map(path=>({path,reason:id%2 ? "other-session" : "broken-repo"}))}); f.held=r.held;
    const v:Snap={...r.version,id,at:f.held.at,files:new Map(f.files),repos,gone:new Map(f.gone),silent}; list.push(v); return v;
  };
  /** 실제 되살리기(workspace-pack의 applyWorkspace)와 같은 판단. 덮거나 지울 때마다, 겹쳤다고 할 때마다 기록과 대조한다. */
  const pull=(v:Snap,q:Folder,aside:boolean):boolean=>{
    q.held=merged(q.held,at=>!q.files.has(at) && !q.repos.has(at));
    const here=q.held.seen, at=ASIDE+(++asides), from=(kind:"files"|"repos",u:string)=>baseOf(list,vectorOf(here,u),vectorOf(v.seen,u),u,x=>x[kind],(x,y)=>x.body===y.body);
    const units=unitsOf(list,here,v.seen), loose=from("files",LOOSE);
    for (const u of units) if (u.startsWith("file:")) { const t=from("files",u).get(pathOf(u)); if (t) loose.set(pathOf(u),t); else loose.delete(pathOf(u)); }
    // 지우는 것을 먼저 한다. 저쪽에서 합치고 지운 자리에 이번 것을 이어서 둘 수 있다.
    const drop:(()=>void)[]=[], put:(()=>void)[]=[], kept:{unit:string;at:string}[]=[], why=(what:string,path:string,h?:Text,f?:Text)=>`${what} ${path}@${q.name} ← ${v.id}@${v.at} 여기 ${h?.id}(${h?.body}) 저쪽 ${f?.id}(${f?.body})\n${log.slice(-Number(process.env.LOG??30)).join("\n")}`;
    // t가 old를 보고 난 다음의 것인가. 본 뒤에 저쪽에서 더 고쳤더라도 마지막으로 본 내용으로 돌아와 있으면 잃는 것이 없다.
    const saw=(t:Text,id:number)=>t.id===id || t.past.has(id);
    const after=(t:Text,old:Text)=>old.twins.some(n=>saw(t,n)), knows=(t:Text|undefined,old:Text)=>{
      if (!t || after(t,old)) return !!t;
      const seen=[...old.past].filter(n=>saw(t,n)); return seen.some(n=>bodies.get(n)===old.body && !seen.some(m=>pasts.get(m)!.has(n)));
    };
    const step=(kind:"files"|"repos",path:string,b:Text|undefined,says:boolean)=>{
      const f=v[kind].get(path), h=q[kind].get(path), own=kind==="files" ? fileUnit(path) : repoUnit(path), known=!!h && b?.body===h.body, agreed=!!f && b?.body===f.body;
      if (!says) return true;
      const both=()=>{ const newer=saw(f!,h!.id), older=saw(h!,f!.id); q[kind].set(path,f!.body!==h!.body || older ? mix(h!,f!) : newer ? mix(f!,h!) : {...mix(h!,f!),twins:[...new Set([...h!.twins,...f!.twins])]}); };
      if (f?.body===h?.body) { if (f && h) put.push(both); return true; }
      if (f && h) {
        if (known || agreed) asked.quiet++;
        if (known) { assert.ok(knows(f,h),why("모르고 덮었다",path,h,f)); put.push(()=>q[kind].set(path,mix(f,h))); return true; }
        if (agreed) { assert.ok(knows(h,f),why("새것을 버렸다",path,h,f)); put.push(both); return true; }
        // 서로 다르게 고친 것을 두 자리에서 따로 합쳤으면 기준이 없다. 그때만 한쪽이 다른 쪽을 알아도 묻는다.
        asked.all++; if (after(f,h) || after(h,f)) { asked.needless++; assert.ok(!b,why("겹치지 않았는데 겹쳤다고 했다",path,h,f)); }
        if (!aside) return false;
        // 앞서 따로 둔 것이 이 판의 앞선 내용 그대로면 거기에 이어서 놓는다. 사본이 세션 수만큼 늘지 않는다. 그 자리가 저쪽에도 있으면 저쪽도 아직 합치지 않은 것이다.
        const spot=q.held.open.filter(o=>o.unit===own && !v[kind].has(o.at)).map(o=>({at:o.at,h:q[kind].get(o.at),b:baseOf(list,o.seen,vectorOf(v.seen,own),own,x=>x[kind],(x,y)=>x.body===y.body).get(path)})).find(s=>s.h && (s.h.body===f.body || s.b?.body===s.h.body));
        if (spot && spot.h!.body!==f.body) { asked.joined++; assert.ok(knows(f,spot.h!),why("따로 둔 것을 모르고 덮었다",path,spot.h,f)); }
        const to=spot?.at ?? at+"/"+path; kept.push({unit:own,at:to}); put.push(()=>q[kind].set(to,spot ? mix(f,spot.h!) : f)); return true;
      }
      if (f) { if (kind==="files" && agreed) { assert.ok(knows(q.gone.get(path),f),why("지운 적 없는데 지웠다고 봤다",path,h,f)); put.push(()=>{ q.gone.set(path,mix(q.gone.get(path)!,f)); }); } else put.push(()=>{ const was=q.gone.get(path); q[kind].set(path,was ? mix(f,was) : f); }); return true; }
      if (!b) return true;
      if (known) { assert.ok(knows(v.gone.get(path),h!),why("모르고 지웠다",path,h,f)); drop.push(()=>{ q[kind].delete(path); q.gone.set(path,mix(v.gone.get(path)!,h!)); }); return true; }
      return aside;
    };
    let ok=true;
    for (const path of new Set([...v.files.keys(),...q.files.keys()])) ok=step("files",path,loose.get(path),true) && ok;
    for (const path of new Set([...v.repos.keys(),...q.repos.keys()])) ok=step("repos",path,from("repos",repoUnit(path)).get(path),v.seen[repoUnit(path)]!==undefined) && ok;
    if (!ok) return false;
    for (const f of [...drop,...put]) f();
    // 저쪽에서 지운 것을 알고도 여기 것이 남았으면, 지운 것까지 보고 남긴 것이다.
    for (const [path,t] of v.gone) if (!v.files.has(path) && !v.repos.has(path)) {
      const at=q.files.has(path) ? q.files : q.repos.has(path) ? q.repos : q.gone, mine=at.get(path); at.set(path,mine ? mix(mine,t) : t);
    }
    q.held=took(q.held,v,kept,x=>q.files.has(x) || q.repos.has(x)); if (kept.length) log.push(`  따로 둠 ${q.name} ${at} ${kept.map(k=>k.unit)}`);
    return true;
  };
  // 앞으로 쓸 일이 없다고 한 판은 바로 지운다. 확정해 둔 판만 붙든다.
  const prune=()=>{ const held=sessions.flatMap(s=>s.confirmed ? [s.confirmed] : []), keep=needed(list,[...places.map(p=>p.held),...held]); for (let i=list.length-1;i>=0;i--) if (!keep.has(list[i]!.id) && !held.includes(list[i]!)) list.splice(i,1); };
  const ops:[number,string,()=>void][]=[
    [9,"고침",()=>{ const p=places[rnd(3)]!, kind=rnd(3) ? "files" as const : "repos" as const, all=[...p[kind].keys()].filter(k=>!k.startsWith(ASIDE)), path=all[rnd(all.length||1)]; if (!path) return; p[kind].set(path,after(p[kind].get(path))); log.push(`고침 ${p.name} ${path} → ${texts}`); }],
    [1,"되돌림",()=>{ const p=places[rnd(3)]!, path=FILES[rnd(4)]!, t=p.files.get(path), old=t ? [...t.past].filter(n=>bodies.get(n)) : []; if (!t || !old.length) return; p.files.set(path,write(bodies.get(old[rnd(old.length)]!)!,t)); log.push(`되돌림 ${p.name} ${path} → ${texts} (내용 ${p.files.get(path)!.body})`); }],
    [1,"올리다 실패",()=>{ const p=places[rnd(3)]!; p.held=begun(p.held,++ids); log.push(`올리지 못함 ${p.name} = ${ids}`); }],
    [1,"새 파일",()=>{ const p=places[rnd(3)]!, path=FILES[rnd(4)]!; if (p.files.has(path)) return; p.files.set(path,after(p.gone.get(path))); log.push(`새로 씀 ${p.name} ${path} → ${texts}`); }],
    [1,"지움",()=>{ const p=places[rnd(3)]!, path=FILES[rnd(4)]!, t=p.files.get(path); if (!t) return; p.files.delete(path); p.gone.set(path,write(0,t)); log.push(`지움 ${p.name} ${path}`); }],
    [6,"확정",()=>{ const s=sessions[rnd(3)]!; s.confirmed=push(s); log.push(`확정 ${s.name}@${s.at.name} = ${s.confirmed.id}`); }],
    [7,"옮김",()=>{ const s=sessions[rnd(3)]!, to=places[rnd(3)]!; if (to===s.at) return; const v=push(s), beside=!rnd(3); log.push(`옮김 ${s.name} ${s.at.name}→${to.name} = ${v.id}${beside ? " (따로 두기)" : ""}`); s.confirmed=v; if (pull(v,to,beside)) s.at=to; else log.push("  겹쳐서 멈춤"); }],
    [3,"끊김",()=>{ const p=places[1+rnd(2)]!, all=sessions.filter(s=>s.at===p && s.confirmed?.at===p.held.at); all.sort(()=>rnd(2)-.5); for (const s of all) { log.push(`이어받음 ${s.name} ${p.name}→중앙 = ${s.confirmed!.id}`); assert.ok(pull(s.confirmed!,places[0]!,true)); s.at=places[0]!; } }],
    [3,"합침",()=>{ const p=places[rnd(3)]!; for (const kind of ["files","repos"] as const) for (const [path,t] of [...p[kind]]) if (path.startsWith(ASIDE) && rnd(2)) { const to=path.slice(path.indexOf("/")+1), was=p[kind].get(to) ?? p.gone.get(to); p[kind].set(to,after(was,t)); p[kind].delete(path); p.gone.set(path,write(0,t)); log.push(`합침 ${p.name} ${path} → ${texts}`); } }],
    [1,"새 폴더",()=>{ if (rnd(4)) return; const i=1+rnd(2), p=places[i]!; if (sessions.some(s=>s.at===p)) return; Object.assign(p,fresh(p.name)); log.push(`폴더를 새로 만듦 ${p.name}`); }],
  ], bag=ops.flatMap(([n,,run])=>Array(n).fill(run) as (()=>void)[]);
  return {step:()=>{ bag[rnd(bag.length)]!(); prune(); },list};
}

test("어떤 순서로 고치고 옮기고 끊겨도 모르는 것을 덮지 않고, 겹치지 않은 것을 겹쳤다고 하지 않는다",()=>{
  let most=0; for (let seed=1;seed<=Number(process.env.SEEDS??2500);seed++) { const w=world(seed); for (let i=0;i<70;i++) { try { w.step(); } catch (e) { (e as Error).message=`씨앗 ${seed} · ${i}번째\n`+(e as Error).message; throw e; } most=Math.max(most,w.list.length); } }
  assert.ok(most<60,"남겨 두는 판이 끝없이 늘지 않는다: "+most);
  // 다르다고 다 묻는 것이 아니다. 대부분은 묻지 않고 합치고, 물은 것 가운데 묻지 않아도 됐던 것은 드물다.
  assert.ok(asked.quiet>asked.all && asked.needless<asked.all*.03,JSON.stringify(asked)); console.log("# "+JSON.stringify({...asked,most}));
});
