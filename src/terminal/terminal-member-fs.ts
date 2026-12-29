// 중앙 박스 구성원 격리(#524) — 격리 홈(멤버 700)의 파일 op 를 그 멤버 OS 계정으로 수행.
//  게이트웨이(비-root lively)는 멤버 700 홈에 직접 접근 못 하므로, 파일 API(ls/stat/read/write/mkdir)를
//  sudo → box-spawn 로 **멤버 uid** 에서 실행한다(wrapAsMember). 구조적 op(ls/stat)는 node one-liner 로
//  JSON emit(ls 출력 파싱 대신 안전), 스트리밍(read/write)은 cat / sh-redirect. 생성 파일 소유자=멤버(정합).
//  ⚠ 경로 봉쇄(세션 dir 내부)는 호출부(terminal-files resolveInSession)가 이미 건다 — 여기선 uid 만 내린다.
//  ⚠ #3668 T2 — op 가 도는 «자리» 는 둘이다: 파일 op 는 종전 멤버 경계, **프로그램을 실행하는 op**(설치 번들·git)는
//   그 세션의 컨테이너. 고르는 규칙과 그 이유는 아래 `ExecAt` 머리말에 있다.
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { memberExecConfigured, wrapAsMember } from "./terminal-isolation.js";
import { tenantSlug } from "./catalog.js";
import { execTopology } from "../exec-topology.js";   // #2599 T2 — 중계 설정의 단일 출처
import { PROBE_JS, PROBE_STAT_JS, type PathProbe } from "./path-jail.js";   // #3668 T1 — 경로 해소 한 줄(판정은 path-jail.confined)
import { sessionSpawnArgv } from "./session-exec.js";   // #3668 T2 — 프로그램 실행 op 의 두 번째 자리(세션 컨테이너)
import { collectText } from "./stream-text.js";   // #4135 — 조각을 모아 한 번에 UTF-8 로(경계에 걸린 한글이 깨지지 않게)

// node one-liner(멤버 PATH 의 node 로 실행). argv[1]=대상 절대경로. 셸 미경유(argv) — 인젝션 없음.
// 심링크(#1744): dirent 의 isDirectory() 는 링크에 대해 **항상 false** 라, 폴더를 가리키는 링크가 '파일'로 나왔다
//  (세션 폴더의 ./project 가 그 대표 — 눌러도 미리보기가 열려 못 들어갔다). statSync 는 링크를 따라가므로 그 값으로
//  실효 종류를 정하고, link/linkTarget 으로 '링크였다'는 사실도 함께 싣는다(끊어진 링크는 stat 이 던져 file 로 남는다).
export const LS_JS =
  "const fs=require('fs'),p=process.argv[1],o=[];" +
  "for(const e of fs.readdirSync(p,{withFileTypes:true})){const l=e.isSymbolicLink();let d=e.isDirectory(),s=0,m=0,t='';" +
  "try{const st=fs.statSync(p+'/'+e.name);m=Math.floor(st.mtimeMs);if(l)d=st.isDirectory();if(!d)s=st.size}catch{}" +
  "if(l){try{t=fs.readlinkSync(p+'/'+e.name)}catch{}}" +
  "o.push({name:e.name,type:d?'dir':'file',size:s,mtime:m,link:l,linkTarget:t})}" +
  "process.stdout.write(JSON.stringify(o))";
const STAT_JS =
  "const fs=require('fs'),strict=process.argv[2]==='strict-file';try{" +
  "const s=strict?fs.lstatSync(process.argv[1]):fs.statSync(process.argv[1]);" +
  "if(strict&&!s.isFile())throw Error('expected a regular file');" +
  "process.stdout.write(JSON.stringify({size:s.size,file:s.isFile(),dir:s.isDirectory(),mtime:Math.floor(s.mtimeMs)}))}" +
  "catch(e){if(strict&&e.code!=='ENOENT')throw e;process.stdout.write('null')}";

/**
 * 멤버 파일 op 실행 seam — 기본은 **로컬 uid 강하**(설정 없으면 종전과 완전히 동일하다).
 *
 * 왜 필요한가: 이 파일의 모든 op 는 "게이트웨이와 파일이 같은 호스트에 있다"는 가정으로
 *  sudo→box-spawn 을 부른다. 그 가정이 깨지는 배포(파일은 실행 노드, 게이트웨이는 중앙 컨테이너)
 *  에서는 여기 하나만 갈아끼우면 상위(terminal-files·upload·session-project)는 한 줄도 안 바뀐다 —
 *  tmuxExecArgv 와 같은 자리·같은 교리다.
 *
 * 계약: 지정한 프로그램을 `<중계> <osUser> -- <argv...>` 로 실행한다. 중계는 argv 를 **그 멤버의
 *  실행 환경**(우리 배포에선 그 테넌트의 컨테이너)에서 돌리고, stdio 를 바이트 그대로 잇고,
 *  argv 의 종료코드로 끝난다 — 로컬 실행과 같은 규약이라 상위 파서·에러 처리가 그대로 동작한다.
 *
 * ★★ `{slug}` 템플릿인데 테넌트 컨텍스트가 없으면 **던진다.** 로컬로 폴백하면 그 op 가 게이트웨이
 *  컨테이너의 (존재하지 않거나 남의) 경로를 만진다 — tmuxExecArgv 의 판단과 같은 교리다.
 */
export function memberExecArgv(): string[] {
  const raw = execTopology().hooks.memberExec;
  if (!raw) return [];
  if (!raw.includes("{slug}")) return raw.split(/\s+/);
  const slug = tenantSlug();
  if (!slug) throw new Error("멤버 파일 op 중계에 테넌트 컨텍스트가 필요합니다 — 컨텍스트 밖에서 호출됐습니다");
  return raw.replace("{slug}", slug).split(/\s+/);
}

// box-spawn 경유로 멤버 uid 에서 프로세스 스폰. wrapAsMember = ["sudo","-n","-u",osUser,"--",BOX_SPAWN,...argv].
//  중계 배포(memberExecConfigured)면 `<중계> <osUser> -- <argv...>` — memberExecArgv 머리말 참조.
/**
 * (순수 — 테스트 seam) 멤버 경계에서 argv 를 돌릴 **전체 명령**을 조립한다.
 *  · 중계 배포(LIVELY_MEMBER_EXEC): `<중계> <osUser> -- <argv…>` — 그 멤버의 실행 환경(테넌트 컨테이너)에서 돈다.
 *  · 로컬 격리:                      `sudo -n -u <osUser> -- box-spawn <argv…>`(wrapAsMember).
 * 파일 op 말고도 **멤버 uid 로 떠야 하는 장수 프로세스**(#2055 codex app-server)가 같은 자리를 쓴다 —
 * 경계 계산이 두 벌이 되면 한쪽만 고쳐져 조용히 게이트웨이 권한으로 도는 프로세스가 생긴다.
 */
export function memberSpawnArgv(osUser: string, argv: string[]): string[] {
  const relay = memberExecConfigured() ? memberExecArgv() : [];
  return relay.length ? [...relay, osUser, "--", ...argv] : wrapAsMember(osUser, argv);
}

/**
 * 실행 자리(#3668 T2) — «누구 uid 로» 는 그대로 그 멤버이고, «어느 감옥 안에서» 가 갈린다.
 *  · 문자열(osUser)             = 종전 그대로 **멤버 경계**(중계 배포면 테넌트 파일 op 컨테이너, 셀프호스트면 sudo→box-spawn).
 *  · `{ osUser, sessionId }`    = 그 **세션 컨테이너 안**. 세션 경계 중계가 없는 배포에선 멤버 경계로 떨어진다(무회귀).
 *
 * 왜 가르나 — 폭발반경이 다르다. 파일 op(ls·stat·read·write·mkdir)는 게이트웨이가 쓴 명령이라 파일 «내용» 이
 *  실행되지 않는다. 그런데 설치 번들과 gitconfig 는 **우리가 안 쓴 코드가 무엇을 실행할지 정한다**
 *  (`user-install.mjs` · git 의 alias/pager/credential.helper). 파일 op 자리는 #3668 T3 에서 gVisor 컨테이너를
 *  걷고 게이트웨이 박스의 상주 헬퍼로 내려갈 자리라, 그 전에 «실행되는 코드» 를 세션 컨테이너(gVisor 유지)로
 *  옮겨 둔다 — T3 가 감옥을 바꿀 수 있는 근거가 이 갈래다.
 *
 * ⚠ **세션 경계로 보내는 op 에는 stdin 이 없어야 한다.** 세션 경계 중계는 우리 stdin 의 EOF 를 컨테이너로
 *  전파하지 않는다(session-exec-relay.cjs 의 `pipe(socket, { end:false })` — 장수 대화 다리를 위한 의도된 선택).
 *  `cat > file` 류를 그리로 보내면 EOF 를 기다리며 매달린다. 시크릿을 stdin 으로 넘기는 쓰기는 애초에 파일 op 라
 *  멤버 경계에 남는다 — memberSh 가 그 조합을 **던져서** 막는다.
 */
export interface MemberExecAt { osUser: string; sessionId?: string | null }
export type ExecAt = string | MemberExecAt;

/** (순수) 실행 자리 정규화 — 문자열은 «세션 없음»(멤버 경계)이다. */
export const execAt = (at: ExecAt): MemberExecAt => (typeof at === "string" ? { osUser: at } : at);

/**
 * (순수 — 테스트 seam) 그 자리에서 argv 를 돌릴 **전체 명령**.
 *  경계 계산은 두 벌이 아니다 — 세션은 `sessionSpawnArgv`, 멤버는 `memberSpawnArgv` 각각 하나뿐이고
 *  여기서는 **둘 중 어느 쪽인지만** 고른다.
 */
export function execAtArgv(at: ExecAt, argv: string[]): string[] {
  const { osUser, sessionId } = execAt(at);
  if (sessionId) {
    const inSession = sessionSpawnArgv(sessionId, argv);
    if (inSession.length) return inSession;   // 매니지드 — 그 세션의 컨테이너 안
    // 세션 경계 중계가 없는 배포(셀프호스트)다 → 아래 멤버 경계가 곧 종전 동작이다.
  }
  return memberSpawnArgv(osUser, argv);
}

function memberSpawn(at: ExecAt, argv: string[], stdio: Array<"ignore" | "pipe">): ChildProcess {
  const full = execAtArgv(at, argv);
  return spawn(full[0], full.slice(1), { stdio });
}
// 자식 stderr 를 문자열로 수집(진단). 스트림 null 이면 no-op.
//  ⚠ stdout·stderr 모두 **조각을 모았다가 한 번에** 푼다(stream-text) — 조각마다 글자로 바꾸면 64KB 경계에 걸린 한글이
//   깨져 «같은 내용인데 다르다» 가 된다(#4135 — AGENTS.md 가 8초마다 다시 쓰이던 원인).
function collectErr(c: ChildProcess): { get: () => string } {
  const err = collectText(c.stderr);
  return { get: () => err.get().trim() };
}

export interface LsEntry { name: string; type: "dir" | "file"; size: number; mtime: number; link?: boolean; linkTarget?: string; }

// 업로드 정지(#1272) — 본문이 **한 바이트도 오지 않는데 요청이 닫히지도 않는** 상태의 상한.
//  실측(고객사 A 실박스): 중간에서(사내 PC 문서보안(DLP)·프록시) 브라우저에만 403 을 돌려주고 본문 중계를 멈추면,
//  요청은 data·end·error·close 를 **하나도** 못 받고 영구히 열려 있다(33분 경과 요청 + `cat` 자식 + 0바이트 임시파일 생존).
//  Node 의 server.requestTimeout(기본 300s)도 이 경로를 구제하지 못했으므로 여기서 직접 idle 상한을 건다.
//  진행 중인 업로드는 청크마다 상한이 다시 시작되므로 느린 회선을 끊지 않는다.
export const UPLOAD_STALLED = "upload stalled";
export const UPLOAD_STALL_MS = 120_000;

export function memberLs(osUser: string, absPath: string): Promise<LsEntry[]> {
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["node", "-e", LS_JS, absPath], ["ignore", "pipe", "pipe"]);
    const err = collectErr(c);
    const out = collectText(c.stdout);
    c.on("error", reject);
    c.on("close", (code) => {
      if (code !== 0) return reject(new Error(err.get() || `member ls exit ${code}`));
      try { resolve(JSON.parse(out.get() || "[]") as LsEntry[]); } catch (e) { reject(e as Error); }
    });
  });
}

// 멤버 uid 로 `sh -c <script>` 를 돌리고 **stdout 을 받는다**.
//  ⚠ memberSh 와 다르다: 그쪽은 stdout 을 **버리고** `Promise<void>` 를 돌려준다(성공/실패만 본다).
//   출력이 필요한 자리에서 memberSh 를 쓰면 `await` 값이 undefined 라 **조용히 빈 문자열**이 된다 —
//   실측(2026-08-27, #2055): rolloutPath 가 그렇게 써서 격리·매니지드 배포에서 대화 파일 경로를 **항상 ""**
//   로 돌려줬고, 그 결과 화면이 답이 쓰인 파일을 못 찾아 «답이 안 온다» 가 됐다. 타입이 void 라
//   컴파일러도 안 잡는 자리다(String(undefined ?? "") 는 합법). 그래서 통로를 따로 둔다.
//  스크립트는 우리 코드의 **고정 리터럴**만(사용자 입력 X → 인젝션 없음) — memberSh 와 같은 계약이다.
export function memberShOut(osUser: string, script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["sh", "-c", script], ["ignore", "pipe", "pipe"]);
    const err = collectErr(c);
    const out = collectText(c.stdout);
    c.on("error", reject);
    c.on("close", (code) => (code === 0 ? resolve(out.get()) : reject(new Error(err.get() || `member sh exit ${code}`))));
  });
}

// 멤버 uid 로 node 한 줄(고정 리터럴)을 돌리고 stdin JSON → stdout JSON 을 받는다(#1719 session-project — 세션 폴더 안
//  마커·링크·셔틀을 격리 홈(700)에 쓰려면 이 통로뿐이다). 스크립트는 우리 코드의 **고정 리터럴**, 값은 전부 stdin JSON.
//  opts.timeoutMs — 그 안에 안 끝나면 자식을 끝내고(SIGTERM) 실패로 돌려준다(사람이 기다리는 조회용 — #4672 같은 이름 후보).
//   중계 너머의 프로세스까지 멈춘다는 보장은 아니다 — 스크립트가 스스로 시간 상한을 지는 것이 먼저고, 이것은 기다리는 쪽의 안전판이다.
export function memberNodeJson<T>(osUser: string, js: string, input: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
  return nodeJsonAt(osUser, js, input, opts);
}
/** 같은 일을 자리를 골라 한다(#6704) — 저장소의 git 을 돌리는 일은 매니지드에서 그 세션의 컨테이너 안이어야 한다(위 ExecAt).
 *  ⚠ 세션으로 보내는 스크립트는 입력의 끝(end)을 기다리면 안 된다 — 중계가 끝을 전하지 않는다. JSON 뒤의 줄바꿈을 끝으로 읽는다. */
export function nodeJsonAt<T>(at: ExecAt, js: string, input: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    const c = memberSpawn(at, ["node", "-e", js], ["pipe", "pipe", "pipe"]);
    const err = collectErr(c);
    const out = collectText(c.stdout);
    let timer: NodeJS.Timeout | null = null;
    c.on("error", (e) => { if (timer) clearTimeout(timer); reject(e); });
    if (!c.stdin) return reject(new Error("member node: no stdin"));
    if (opts.timeoutMs) timer = setTimeout(() => { c.kill(); reject(new Error(`member node: ${opts.timeoutMs}ms 안에 끝나지 않음`)); }, opts.timeoutMs);
    c.stdin.on("error", reject);
    c.stdin.end(JSON.stringify(input) + "\n");
    c.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (code !== 0) return reject(new Error(err.get() || `member node exit ${code}`));
      try { resolve(JSON.parse(out.get() || "null") as T); } catch (e) { reject(e as Error); }
    });
  });
}

/**
 * 격리 멤버 uid 로 stat. mtime(ms, floor)까지 준다 — 업로드 응답의 **결과 도장**이 그 값이어야
 *  up-sync 훅이 로컬 mtime 을 맞추고 원장 기준선으로 적는다(#3787: 게이트웨이 fsp.stat 은 700 홈을 못 읽어
 *  개인 폴더 업로드만 도장이 비어 있었다). 필드 보탬이라 size·file·dir 만 읽던 호출부엔 무영향.
 *  ⚠ 자는 `Math.floor(mtimeMs)` — 매니페스트·원장·프로젝트 라우트와 **같아야** 한다(round 로 재면 같은 파일이
 *   두 값으로 갈려 «바뀌었다» 오판이 난다, #762).
 */
export function memberStat(osUser: string, absPath: string, opts: { strictFile?: boolean } = {}): Promise<{ size: number; file: boolean; dir: boolean; mtime?: number } | null> {
  return new Promise((resolve, reject) => {
    // 로그인 재발급처럼 파일이 없을 때만 허용할 작업은 중계·권한 오류, 링크, 빈 응답을 부재로 취급하지 않는다.
    const argv = ["node", "-e", STAT_JS, absPath];
    if (opts.strictFile) argv.push("strict-file");
    const c = memberSpawn(osUser, argv, ["ignore", "pipe", "pipe"]);
    const err = collectErr(c);
    const out = collectText(c.stdout);
    c.on("error", reject);
    c.on("close", (code) => {
      if (code !== 0) return reject(new Error(err.get() || `member stat exit ${code}`));
      try {
        const result = JSON.parse(out.get() || (opts.strictFile ? "" : "null"));
        if (opts.strictFile && result !== null && (result?.file !== true || !Number.isSafeInteger(result.size) || result.size < 0))
          throw new Error("멤버 파일 상태를 확인하지 못했습니다.");
        resolve(result);
      } catch (e) { reject(e as Error); }
    });
  });
}

// 멤버 uid 로 **경로를 해소**한다(#3668 T1) — 봉쇄 판정의 재료. 게이트웨이가 realpath 를 부르면 안 되는 이유는
//  path-jail.ts 머리말 참조(격리 홈은 못 읽고, 매니지드 게이트웨이엔 그 경로가 아예 없다).
//  ⚠ 이 한 줄(PROBE_JS)과 로컬 probeLocal 은 **같은 사양**이다 — 한쪽만 고치면 격리 조직에서만 옛 동작이 남는다.
export function memberPathProbe(osUser: string, base: string, target: string): Promise<PathProbe> {
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["node", "-e", PROBE_JS, base, target], ["ignore", "pipe", "pipe"]);
    const err = collectErr(c);
    const out = collectText(c.stdout);
    c.on("error", reject);
    c.on("close", (code) => {
      if (code !== 0) return reject(new Error(err.get() || `member realpath exit ${code}`));
      try { resolve(JSON.parse(out.get() || "null") as PathProbe); } catch (e) { reject(e as Error); }
    });
  });
}

/** 해소 + stat 을 중계 한 번으로(#6629) — 값은 memberPathProbe · memberStat 이 따로 주던 것과 같다. */
export function memberProbeStat(osUser: string, base: string, target: string)
  : Promise<{ probe: PathProbe; st: { size: number; file: boolean; dir: boolean; mtime: number } | null }> {
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["node", "-e", PROBE_STAT_JS, base, target], ["ignore", "pipe", "pipe"]);
    const err = collectErr(c);
    const out = collectText(c.stdout);
    c.on("error", reject);
    c.on("close", (code) => {
      if (code !== 0) return reject(new Error(err.get() || `member realpath+stat exit ${code}`));
      try { resolve(JSON.parse(out.get())); } catch (e) { reject(e as Error); }
    });
  });
}

export function memberMkdir(osUser: string, absPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["mkdir", "-p", "--", absPath], ["ignore", "ignore", "pipe"]);
    const err = collectErr(c);
    c.on("error", reject);
    c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.get() || `member mkdir exit ${code}`))));
  });
}

// 멤버 uid 로 이름변경/이동(mv). 덮어쓰기 방지(대상 존재 확인)는 호출부에서 memberStat 로.
export function memberMv(osUser: string, fromAbs: string, toAbs: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["mv", "--", fromAbs, toAbs], ["ignore", "ignore", "pipe"]);
    const err = collectErr(c);
    c.on("error", reject);
    c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.get() || `member mv exit ${code}`))));
  });
}

// 멤버 uid 로 삭제(rm -rf, 파일/폴더). ⚠ 경로 봉쇄(루트 내부)는 호출부(resolveRootPath)가 이미 건다 — 여긴 uid 만 내린다.
export function memberRm(osUser: string, absPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["rm", "-rf", "--", absPath], ["ignore", "ignore", "pipe"]);
    const err = collectErr(c);
    c.on("error", reject);
    c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.get() || `member rm exit ${code}`))));
  });
}

// 멤버 파일 → dest(res). cat 으로 스트리밍, dest 로 pipe(백프레셔 존중).
//  range(양끝 포함)가 오면 그 구간만 — 영상 미리보기의 HTTP Range(#5480, files/byte-range). 스크립트는 고정 리터럴, 값은 argv.
export function memberReadTo(osUser: string, absPath: string, dest: Writable, range?: { start: number; end: number } | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const argv = range
      ? ["sh", "-c", 'tail -c +"$1" -- "$3" | head -c "$2"', "lively-range", String(Math.floor(range.start) + 1), String(Math.floor(range.end) - Math.floor(range.start) + 1), absPath]
      : ["cat", "--", absPath];
    const c = memberSpawn(osUser, argv, ["ignore", "pipe", "pipe"]);
    const err = collectErr(c);
    c.on("error", reject);
    if (!c.stdout) return reject(new Error("member read: no stdout"));
    //  받는 쪽이 먼저 닫히면(내려받기 취소 · zip 실패) 읽기를 멈춘다 — pipe 는 풀기만 해서 `cat` 이 가득 찬 파이프에 영영 매달렸다(#6005).
    //   우리 쪽 파이프를 닫고(cat 은 다음 쓰기에서 SIGPIPE) 프로세스도 끈다. 그렇게 끝난 건 실패가 아니다.
    let outEnded = false, stopped = false;
    c.stdout.on("end", () => { outEnded = true; });
    dest.once("close", () => {
      if (outEnded || c.exitCode !== null || c.signalCode !== null) return;
      stopped = true;
      c.stdout?.destroy();
      c.kill();
    });
    c.stdout.on("error", (e) => { if (!stopped) reject(e); });
    c.stdout.pipe(dest);
    c.on("close", (code) => (code === 0 || stopped ? resolve() : reject(new Error(err.get() || `member read exit ${code}`))));
  });
}

// 멤버 파일의 바이트 구간 [start,end) — 대화 파일 창 읽기(harness-io/transcript-fs)가 쓴다.
//  `tail -c +K | head -c N`(K=start+1, 1-based). 스크립트는 고정 리터럴, 값(오프셋·길이·경로)은 전부 argv(인젝션 없음).
//  head 가 N 바이트를 받으면 파이프를 닫아 tail 이 스스로 끝난다 — 우리 쪽에서 EOF 를 신호할 일이 없다(중계 채널은
//  half-close 를 전체 종료로 전파하므로 stdin 없는 op 여야 한다). 파일이 짧으면 짧게 돌아온다(=EOF, ByteReader 계약).
export function memberReadRange(osUser: string, absPath: string, start: number, end: number): Promise<Buffer> {
  const s = Math.max(0, Math.floor(start));
  const n = Math.floor(end) - s;
  if (n <= 0) return Promise.resolve(Buffer.alloc(0));
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["sh", "-c", 'tail -c +"$1" -- "$3" | head -c "$2"', "lively-range", String(s + 1), String(n), absPath], ["ignore", "pipe", "pipe"]);
    const err = collectErr(c);
    const chunks: Buffer[] = [];
    c.stdout?.on("data", (d: Buffer) => chunks.push(d));
    c.on("error", reject);
    c.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(err.get() || `member range exit ${code}`))));
  });
}

// 멤버 uid 로 `sh -c <script>` 실행(선택 stdin) — 스크립트는 **우리 코드의 고정 리터럴**만(사용자입력 X → 인젝션 없음).
//  시크릿(git 개인키·토큰 등)은 argv 아닌 **stdin** 으로만 전달한다(ps/argv 노출 회피). git 자격 materialize(#540)에 쓰인다.
//  #3668 T2 — 첫 인자가 실행 자리(ExecAt)다. `{ osUser, sessionId }` 를 주면 **그 세션 컨테이너 안**에서 돈다
//   (설치 번들·git 처럼 «우리가 안 쓴 코드»가 실행되는 op 전용 — ExecAt 머리말).
export function memberSh(at: ExecAt, script: string, stdin?: string): Promise<void> {
  // ★ fail-closed — 세션 경계는 stdin EOF 를 전파하지 않는다(ExecAt 머리말). 조용히 매달리는 대신 여기서 죽는다.
  if (stdin != null && execAt(at).sessionId) {
    return Promise.reject(new Error("세션 경계 op 에는 stdin 을 쓸 수 없습니다 — 중계가 EOF 를 전파하지 않아 매달립니다(파일 쓰기는 멤버 경계에 남긴다)"));
  }
  return new Promise((resolve, reject) => {
    const c = memberSpawn(at, ["sh", "-c", script], [stdin != null ? "pipe" : "ignore", "ignore", "pipe"]);
    const err = collectErr(c);
    c.on("error", reject);
    if (stdin != null) {
      if (!c.stdin) return reject(new Error("member sh: no stdin"));
      c.stdin.on("error", reject);
      c.stdin.end(stdin);
    }
    c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.get() || `member sh exit ${code}`))));
  });
}

// src(req) → 멤버 파일. `sh -c 'cat > "$0"' <abs>` 로 멤버 소유 파일 생성. maxBytes 초과 시 중단('too large').
//  ⚠ 호출부는 **임시 경로**를 주고 완료 후 memberMv 로 목적지에 옮긴다(upload-file.ts) — cat 은 목적지를 즉시 truncate 하므로
//  업로드가 끊기면(취소) 여기에 목적지를 바로 주면 원본이 잘려나간다(#797).
export function memberWriteFrom(
  osUser: string, absPath: string, src: Readable, maxBytes: number, stallMs = UPLOAD_STALL_MS,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["sh", "-c", 'cat > "$0"', absPath], ["pipe", "ignore", "pipe"]);
    const err = collectErr(c);
    c.on("error", reject);
    const stdin = c.stdin;
    if (!stdin) return reject(new Error("member write: no stdin"));
    let size = 0, aborted = false;
    let idle: NodeJS.Timeout | undefined;
    const clearIdle = (): void => { if (idle) { clearTimeout(idle); idle = undefined; } };
    // 진행이 있으면 상한을 다시 센다(느린 회선 보호) — 아무것도 안 오면 stallMs 뒤 정지로 판정(#1272).
    const armIdle = (): void => {
      clearIdle();
      if (stallMs > 0) idle = setTimeout(() => abort(new Error(UPLOAD_STALLED)), stallMs);
    };
    const abort = (e: Error): void => {
      if (aborted) return;
      aborted = true;
      clearIdle();
      // ⚠ 자식 사슬은 **stdin 을 닫아서** 끝낸다 — kill 은 직접 자식인 `sudo` 하나만 종료시키고,
      //  그 아래 `box-spawn → sh → cat` 은 고아로 살아남아 임시파일을 계속 붙잡는다(사슬 종료가 파이프 닫힘에
      //  간접적으로 의존하게 된다). stdin 을 닫으면 cat 이 EOF 를 보고 사슬 전체가 정상 종료(exit 0)된다.
      //  kill 은 그래도 best-effort 로 함께 시도한다(실측: sudo 의 real uid = 게이트웨이 uid → 시그널은 허용된다).
      try { stdin.destroy(); } catch { /* 이미 닫혔으면 무시 */ }
      try { c.kill("SIGKILL"); } catch { /* 이미 죽었으면 무시 */ }
      reject(e);
    };
    armIdle();
    src.on("data", (chunk: Buffer) => {
      size += chunk.length;
      armIdle();
      // 초과분은 더 읽지 않되 소켓은 죽이지 않는다 — 죽이면 413 응답을 보낼 상대가 사라진다.
      if (size > maxBytes && !aborted) { src.pause(); abort(new Error("too large")); return; }
      // 받는 쪽이 밀리면 기다린다. 디스크에서 수백 MB를 넘길 때 기다리지 않으면 남은 것이 모두 이 프로세스의 메모리에 쌓인다(#6706).
      if (!stdin.write(chunk)) { src.pause(); stdin.once("drain", () => src.resume()); }
    });
    src.on("end", () => { clearIdle(); try { stdin.end(); } catch { /* */ } });
    src.on("error", abort); // 클라이언트가 업로드를 끊음(취소) — cat 도 같이 끝내 stdin 열린 채 남지 않게
    // error 없이 끊긴 경우(런타임·프록시에 따라 close 만 오기도) — 응답할 상대가 없으니 취소로 본다(uploadError→null).
    src.on("close", () => { if (!src.readableEnded) abort(new Error("aborted")); });
    c.on("close", (code) => {
      clearIdle();
      if (aborted) return;
      code === 0 ? resolve() : reject(new Error(err.get() || `member write exit ${code}`));
    });
  });
}

// 문자열 → 멤버 소유 파일(작은 파일 전용, #1780 앱 세션 물질화). `umask 077 && cat > "$0" && chmod "$1" "$0"` 로 멤버 uid 에서
//  파일을 만들고 모드를 굳힌다 — 경로·모드는 **argv**($0·$1)로만 넘겨 스크립트 본문에 문자열을 안 섞는다(인젝션 없음,
//  memberWriteFrom 의 `cat > "$0"` 규약과 동일). data 는 우리 코드가 만든 내용(앱 토큰·조립된 자산)이라 stdin 으로 준다.
//  ⚠ 스트리밍 업로드(memberWriteFrom)와 달리 상한/스톨 가드가 없다 — 서버가 만든 유한한 작은 문자열에만 쓴다.
export function memberWriteFile(osUser: string, absPath: string, data: string, mode = 0o600): Promise<void> {
  const octal = (mode & 0o777).toString(8).padStart(3, "0");
  return new Promise((resolve, reject) => {
    //  `umask 077` — 새 파일이 **만들어지는 순간부터** 그 멤버 전용이다(#4422 위탁 자격 파일). 없으면 cat 이 기본 umask(022·002)로
    //   만든 뒤 chmod 까지의 틈에 남이 읽을 수 있다. 최종 모드는 종전대로 chmod 가 정한다(다른 호출자 무회귀).
    const c = memberSpawn(osUser, ["sh", "-c", 'umask 077 && cat > "$0" && chmod "$1" "$0"', absPath, octal], ["pipe", "ignore", "pipe"]);
    const err = collectErr(c);
    c.on("error", reject);
    const stdin = c.stdin;
    if (!stdin) return reject(new Error("member write: no stdin"));
    stdin.on("error", reject);
    stdin.end(data);
    c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.get() || `member write exit ${code}`))));
  });
}

/**
 * 비밀 파일 — 멤버 uid 소유 0600 을 **원자적으로** 제자리에 둔다(#4422 위탁 자격 파일).
 *  memberWriteFile 은 `cat > 경로` 라, 그 경로가 **다른 멤버도 쓰는 폴더**(공유 루트의 작업 폴더 2770)에 있으면 틈이 생긴다:
 *   남이 같은 이름을 미리 만들거나 심볼릭 링크를 심으면 `cat >` 이 **그 사람 파일에** 비밀을 쓴다(chmod 는 실패해도 이미 늦다).
 *  그래서 추측할 수 없는 임시 이름을 noclobber(`set -C` = O_EXCL)로 새로 만들고 rename 으로 바꿔 넣는다 — rename 은 목적지의
 *   링크를 따라가지 않고 링크 자체를 갈아 끼운다. 목적지가 디렉터리면 그 안으로 옮겨지는 대신 거절한다.
 *  경로·임시 꼬리는 argv($0·$1), 값은 stdin 이다(memberWriteFile 과 같은 인젝션 없는 규약).
 */
export function memberWriteSecretFile(osUser: string, absPath: string, data: string): Promise<void> {
  const nonce = crypto.randomBytes(12).toString("hex");
  const script = 'umask 077; [ -d "$0" ] && { echo "목적지가 디렉터리다: $0" >&2; exit 1; }; t="$0.$1.tmp"; set -C; '
    + 'if cat > "$t" && mv -f "$t" "$0"; then exit 0; fi; rm -f "$t"; exit 1';
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["sh", "-c", script, absPath, nonce], ["pipe", "ignore", "pipe"]);
    const err = collectErr(c);
    c.on("error", reject);
    const stdin = c.stdin;
    if (!stdin) return reject(new Error("member secret write: no stdin"));
    stdin.on("error", reject);
    stdin.end(data);
    c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.get() || `member secret write exit ${code}`))));
  });
}

/** 임시 비밀 스크립트(memberWriteTempSecret) — 시험이 진짜 셸로 돌려 본다(폴더 0700 · 파일 0600 · 실패하면 만든 폴더를 남기지 않는다). */
export const MEMBER_TEMP_SECRET_SCRIPT = 'umask 077; d=$(mktemp -d "${TMPDIR:-/tmp}/lvly-job.XXXXXXXX") || exit 1; '
  + 'if cat > "$d/boot"; then printf "%s" "$d/boot"; exit 0; fi; rm -f -- "$d/boot"; rmdir -- "$d"; exit 1';

/**
 * 비밀을 그 멤버만 여는 **새 임시 폴더**(mktemp -d — 0700 · 추측할 수 없는 이름) 안 파일(0600)에 두고 그 경로를 돌려준다(#5082 박스 위
 *  작업 판의 부트 비밀). 경로를 부르는 쪽이 정하지 않는다 — 그 멤버가 폴더를 새로 만들므로 남이 미리 심어 둔 파일 · 링크에 쓸 일이 없다.
 *  값은 stdin 이다(argv · 프로세스 목록에 안 남는다 — memberWriteSecretFile 과 같은 규약). 읽는 쪽이 파일과 폴더를 지운다.
 */
export function memberWriteTempSecret(osUser: string, data: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const c = memberSpawn(osUser, ["sh", "-c", MEMBER_TEMP_SECRET_SCRIPT], ["pipe", "pipe", "pipe"]);
    const err = collectErr(c);
    const out = collectText(c.stdout);
    c.on("error", reject);
    const stdin = c.stdin;
    if (!stdin) return reject(new Error("member temp secret: no stdin"));
    stdin.on("error", reject);
    stdin.end(data);
    c.on("close", (code) => {
      const p = out.get().trim();
      if (code === 0 && p.startsWith("/") && p.endsWith("/boot")) return resolve(p);
      reject(new Error(err.get() || `member temp secret exit ${code}`));
    });
  });
}
