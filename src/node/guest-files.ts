// 게스트에서 세션의 파일과 대화 기록을 다룬다 (#6707).
//  보통 노드는 그 사람의 컴퓨터라 에이전트가 파일을 직접 읽고 쓴다. 게스트에서는 세션의 파일이 그 사람의 파일 도우미(LIVELY_MEMBER_EXEC)에게만 보이고,
//  에이전트는 세션과 다른 계정으로 돈다. 세션은 제 tmux 값을 바꿀 수 있으므로 거기 적힌 작업 폴더를 믿지 않는다. 세션이 보는 자리 안인지 도우미가 다시 본다.
import path from "node:path";
import { findRolloutSh } from "../terminal/harness-io/codex-chat-runtime.js";
import type { Located, LocateCtx } from "../terminal/harness-io/locate.js";
import type { HarnessSessionAdapter } from "../terminal/harness-io/adapter.js";
import type { LocalRolloutChunk } from "../terminal/harness-io/codex-app-server-daemon.js";
import { memberNodeJson, memberShOut } from "../terminal/terminal-member-fs.js";
import { memberSlug, osUsername } from "../terminal/terminal-isolation.js";
import { MEMBER_HOME_BASE, type PromptFile } from "../terminal/terminal-transcript.js";
import { sessionDir } from "../terminal/tmux-exec.js";
import { guestMember } from "./guest-ai.js";
import type { NodeOp } from "./protocol.js";

/** 게스트에서 하지 않는 일. 세션 컨테이너 밖에서 프로그램을 돌리거나 이 사람의 컴퓨터를 다루는 연산이다. 서버에는 못 한다고 알린다. */
const NOT_IN_GUEST: ReadonlySet<NodeOp> = new Set<NodeOp>(["runTask", "watchTask", "tailTask", "runAction", "actionArtifact", "runJob", "stopJob", "provision", "provisionStatus",
  "stageWorkerChunk", "startWorker", "workerStatus", "stopWorker", "setKeepAwake", "pcAiMember", "convProbe", "sessionTokens"]);
export const guestOps = (all: readonly NodeOp[]): NodeOp[] => all.filter((o) => !NOT_IN_GUEST.has(o));

/**
 * 파일 도우미 안에서 도는 글. 값은 모두 stdin 으로 받는다.
 *  이름으로 확인한 다음 연 것이 실제로 어디인지 /proc 로 한 번 더 본다. 확인과 열기 사이에 링크로 바뀌어도 바깥을 읽거나 쓰지 않는다.
 */
export const FILE_JS = `
const fs=require("fs"),path=require("path"),C=fs.constants;let d="";
process.stdin.on("data",c=>d+=c).on("end",()=>{
const a=JSON.parse(d),say=v=>process.stdout.write(JSON.stringify(v)),inside=(p,r)=>p===r||p.startsWith(r+"/");
try{
const root=fs.realpathSync(a.root),base=fs.realpathSync(a.base);
const ok=p=>{if(!inside(base,root)||!inside(p,base))throw Error("outside");return p};
const open=(p,how)=>{const fd=fs.openSync(p,how|C.O_NOFOLLOW|C.O_NONBLOCK,0o666);ok(fs.readlinkSync("/proc/self/fd/"+fd));return fd};
const dirs=p=>{let up=p;while(!fs.existsSync(up))up=path.dirname(up);ok(fs.realpathSync(up));fs.mkdirSync(p,{recursive:true});return "/proc/self/fd/"+open(ok(fs.realpathSync(p)),C.O_RDONLY|C.O_DIRECTORY)+"/"};
if(a.op==="ls"){
const at="/proc/self/fd/"+open(ok(fs.realpathSync(a.abs)),C.O_RDONLY|C.O_DIRECTORY)+"/",items=[];
for(const e of fs.readdirSync(at,{withFileTypes:true})){if(e.name.startsWith("."))continue;
const link=e.isSymbolicLink();let dir=e.isDirectory(),size=0,to="";
try{const s=fs.statSync(at+e.name);dir=s.isDirectory();if(!dir)size=s.size}catch{}
if(link)try{to=fs.readlinkSync(at+e.name)}catch{}
items.push({name:e.name,type:dir?"dir":"file",size,...(link?{link:true,linkTarget:to}:{})})}
say({items})}
else if(a.op==="read"){
const fd=open(ok(fs.realpathSync(a.abs)),C.O_RDONLY),s=fs.fstatSync(fd);if(!s.isFile())throw Error("not-file");
const n=Math.max(0,Math.min(a.len,s.size-a.offset)),b=Buffer.alloc(n),got=n?fs.readSync(fd,b,0,n,a.offset):0;
say({size:s.size,data:b.toString("base64",0,got),eof:a.offset+got>=s.size})}
else if(a.op==="write"){
let to=dirs(path.dirname(a.abs))+path.basename(a.abs);try{to=ok(fs.realpathSync(a.abs))}catch(e){if(e.code!=="ENOENT")throw e}
const fd=open(to,C.O_WRONLY|C.O_CREAT),s=fs.fstatSync(fd),b=Buffer.from(a.data,"base64");if(!s.isFile())throw Error("not-file");
if(!a.offset)fs.ftruncateSync(fd,0);for(let i=0,at=a.offset?s.size:0;i<b.length;)i+=fs.writeSync(fd,b,i,b.length-i,at+i);
say({})}
else if(a.op==="mkdir"){dirs(a.abs);say({})}
else throw Error("op")
}catch(e){say({error:e.code||e.message})}});`;

const SAID: Readonly<Record<string, string>> = { outside: "허용 경로를 벗어났습니다", ELOOP: "허용 경로를 벗어났습니다", "not-file": "파일이 아닙니다", EACCES: "이 파일을 열 권한이 없습니다", ENOSPC: "이 컴퓨터의 격리 공간에 자리가 없습니다" };
type Ask = { op: "ls" | "mkdir" } | { op: "read"; offset: number; len: number } | { op: "write"; offset: number; data: string };
type Answer = { items?: unknown[]; size?: number; data?: string; eof?: boolean; error?: string };

export interface GuestFileDeps {
  member: string; roots: readonly string[];
  dir: (id: string) => Promise<string>;
  run: (osUser: string, js: string, input: unknown) => Promise<unknown>;
  sh: (osUser: string, script: string) => Promise<string>;
}
const live = (): GuestFileDeps => ({
  member: guestMember(), dir: sessionDir, run: memberNodeJson, sh: memberShOut,
  roots: [process.env.TERMINAL_ROOT_SHARED, process.env.TERMINAL_ROOT_PERSONAL].filter((r): r is string => !!r),
});

export function guestFiles(d: GuestFileDeps = live()) {
  const me = osUsername(memberSlug(d.member)), home = `${MEMBER_HOME_BASE}/${me}`;
  const ask = async (root: string, base: string, abs: string, a: Ask): Promise<Answer> => (await d.run(me, FILE_JS, { ...a, root, base, abs })) as Answer;

  /** 그 세션의 작업 폴더 아래 한 자리에 시킨다. */
  async function at(args: Record<string, unknown>, sub: unknown, named: boolean, a: Ask, missing: string): Promise<{ base: string; abs: string; r: Answer }> {
    const base = path.posix.resolve(await d.dir(String(args.id))), root = [...d.roots, home].find((r) => base === r || base.startsWith(`${r}/`));
    const abs = path.posix.resolve(base, String(sub ?? "").replace(/^[/\\]+/, ""));
    if (!root || (abs !== base && !abs.startsWith(`${base}/`))) throw new Error(SAID.outside);
    if (named && abs === base) throw new Error("경로가 필요합니다");
    const r = await ask(root, base, abs, a);
    if (r.error) throw new Error(SAID[r.error] ?? (/^E(NOENT|NOTDIR|NAMETOOLONG)$/.test(r.error) ? missing : `파일 작업을 하지 못했습니다(${r.error})`));
    return { base, abs, r };
  }

  const ops: Partial<Record<NodeOp, (args: Record<string, unknown>) => Promise<unknown>>> = {
    //  답의 모양은 agent.ts 의 같은 연산과 같다.
    async fsLs(args) {
      const { base, abs, r } = await at(args, args.sub, false, { op: "ls" }, "디렉터리 없음");
      const items = (r.items as Array<{ name: string; type: string }>).sort((x, y) => (x.type === y.type ? x.name.localeCompare(y.name) : x.type === "dir" ? -1 : 1));
      const rel = path.posix.relative(base, abs), up = path.posix.dirname(rel);
      return { path: rel, parent: rel ? (up === "." ? "" : up) : null, items, root: base };
    },
    async fsRead(args) {
      const { r } = await at(args, args.path, true, { op: "read", offset: Number(args.offset) || 0, len: Math.min(Number(args.len) || 0, 1 << 20) }, "파일 없음");
      return { size: r.size, data: r.data, eof: r.eof };
    },
    async fsWrite(args) {
      const { abs } = await at(args, args.path, true, { op: "write", offset: Number(args.offset) || 0, data: String(args.data ?? "") }, "디렉터리 없음");
      return { ok: true, path: abs };
    },
    async fsMkdir(args) { await at(args, args.sub, true, { op: "mkdir" }, "디렉터리 없음"); return { ok: true }; },
  };

  // ── 대화 기록 ── 자리는 하네스의 규약으로만 정한다. 찾은 자리는 기억해 두고 읽을 때마다 다시 찾지 않는다.
  const known = new Map<string, string>();
  async function chunk(file: string, offset: number, len: number): Promise<LocalRolloutChunk> {
    const from = Math.max(0, Math.floor(offset) || 0), r = await ask(home, home, file, { op: "read", offset: from, len: Math.max(0, Math.min(Math.floor(len) || 0, 1 << 20)) });
    if (r.error || typeof r.size !== "number") return { found: false, size: 0, offset: 0, data: "", eof: true };
    return { found: true, size: r.size, offset: Math.min(from, r.size), data: r.data ?? "", eof: r.eof === true };
  }
  const transcripts = {
    async locate(io: HarnessSessionAdapter, ctx: LocateCtx): Promise<Located | null> {
      const key = `${io.key}:${ctx.convId}:${ctx.cwd}`, was = known.get(key);
      for (const file of was ? [was] : io.roots([home], ctx.owner).map((r) => io.pathFor?.(r, { cwd: ctx.cwd, convId: ctx.convId }))) {
        const c = file ? await chunk(file, 0, 0) : null;
        if (file && c?.found) { known.set(key, file); return { file, size: c.size, via: "convention" }; }
      }
      known.delete(key); return null;
    },
    readFile: chunk,
    async readCodex(threadId: string, offset: number, len: number): Promise<LocalRolloutChunk> {
      const was = known.get(threadId), first = was ? await chunk(was, offset, len) : null;
      if (first?.found) return first;
      known.delete(threadId);
      const file = /^[A-Za-z0-9-]{8,64}$/.test(threadId) ? (await d.sh(me, `HOME=${home}; ${findRolloutSh(threadId)}`)).trim().split("\n")[0] ?? "" : "";
      const got = await chunk(file || `${home}/.codex/none`, offset, len);
      if (got.found) known.set(threadId, file);
      return got;
    },
  };

  /** 사람이 한 질문만 담은 기록 줄. 큰 기록을 통째로 나르지 않게 도우미 안에서 고른다. */
  async function promptFiles(folder: string): Promise<PromptFile[]> {
    const r = await d.run(me, PROMPTS_JS, { dir: `${home}/.claude/projects/${folder}` }).catch(() => []);
    return (Array.isArray(r) ? r : []).map((f: { text?: unknown }) => ({ author: "", text: async () => String(f.text ?? "") }));
  }
  return { ops, transcripts, promptFiles };
}

/** 최근 기록 20개의 끝 8MB 에서 사람의 줄만 준다. 도구 결과도 사람의 줄로 적히므로 뺀다. */
const PROMPTS_JS = `
const fs=require("fs");let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const {dir}=JSON.parse(d),out=[];try{
const files=fs.readdirSync(dir).filter(n=>n.endsWith(".jsonl")).map(n=>{const s=fs.lstatSync(dir+"/"+n);return{n,s}}).filter(f=>f.s.isFile()).sort((a,b)=>b.s.mtimeMs-a.s.mtimeMs).slice(0,20);
for(const {n,s} of files){const fd=fs.openSync(dir+"/"+n,"r"),b=Buffer.alloc(Math.min(s.size,8<<20));fs.readSync(fd,b,0,b.length,s.size-b.length);fs.closeSync(fd);
out.push({text:b.toString("utf8").split("\\n").filter(l=>l.includes('"type":"user"')&&!l.includes('"tool_result"')).join("\\n")})}
}catch{}process.stdout.write(JSON.stringify(out))});`;
