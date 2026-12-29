// #6686. 대화나 실행을 새로 만들지 않고 한 턴의 끝에서 실행 시도만 교체한다.
// 이 모듈에는 하네스나 메신저별 동작이 없다. checkpoint는 중앙에 확정된 전체 기록을 가리킨다.
import { isDeepStrictEqual } from "node:util";

export type Location = { kind:"central" } | { kind:"node"; id:string };
export interface Attempt {
  workspace:string; conversation:string; run:string; attempt:string; place:Location;
  identity:string; account:string; audience:string; harness:string;
}
export interface MoveRequest {
  reason:string; remaining:string; destination?:Location; os?:string;
  cpus?:number; memMb?:number; tools:readonly string[];
  /** 예약할 메모리. 상한(memMb)과 다르다. 없으면 상한만큼 비어 있는 자리를 찾는다. */
  requestMb?:number;
  /** 사람이 화면에서 직접 고른 자리다. 격리하지 않은 컴퓨터는 이때만 후보가 된다. */
  chosen?:true;
  /** 고른 자리가 받지 못해 노드에서 다시 여는 것이다. 격리하지 않은 컴퓨터여도 돌아갈 수 있다. 누가 청했는지는 chosen이 그대로 말한다. */
  back?:true;
  /** 돌리기 전에 처음 고른 자리. 다른 자리도 안 되면 여기를 새 시도로 다시 연다. 사양만 바꾸려던 것이면 null이다. */
  wanted?:Location|null;
  /** 자리는 그대로 두고 사양만 바꾼다. 원본이 끝난 뒤 같은 자리에서 새 시도로 연다. */
  respec?:true;
  /** 원본이 기본보다 늘려 쓰던 사양. 청한 것이 아니므로 받을 여유가 없는 자리에서는 버린다. */
  grown?:{cpus?:number;memMb?:number};
}
export interface Candidate {
  workspace:string; place:Location; os:string; tools:readonly string[]; harnesses:readonly string[];
  online:boolean; isolated:boolean; availableCpus:number;
  /** 새로 예약할 수 있는 메모리와, 한 자리에 걸 수 있는 상한. 상한이 없으면 예약 가능량과 같게 본다. */
  availableMb:number; maxMb?:number;
  /** 판정 전에 이미 막힌 까닭(옛 판의 에이전트, 로그인 안 됨 등). 후보로 쓰지 않고 화면에만 보인다. */
  blocked?:string;
  /** 쓰지 않아 꺼 두었다. 고르면 켠다. */
  asleep?:true;
}
// 응답하지 않는 자리에서 잇는 이동. 원본에 묻지 않는다. 임대가 끝난 것과 중앙에 확정된 판만 근거로 삼는다.
export interface Lost {
  /** 단절로 판단한 시각과 그때 중앙이 가진 임대의 끝(중앙 시계, ms). */
  at:number; leaseUntil:number;
  /** 저장 지점 번호. 폴더를 담지 못해 새 말에 한해 검증한 대화는 이 이동에만 붙인다. */
  confirmed:number|Checkpoint;
  /** 끊길 때 하던 턴도 전하지 못한 말도 없었다. 이어 갈 일이 없으므로 새 자리에서 말을 걸지 않는다. */
  idle?:true;
  /** 사람이 멈춘 턴에 전했던 말(입력함의 번호). 다시 전하지 않는다. */
  dropped?:number[];
  /** 답을 하던 도중의 지점에서 잇지만, 그 답은 저장한 뒤에 사람이 멈췄거나(stopped) 그 컴퓨터에서 끝났다(ended). */
  over?:"stopped"|"ended";
}
export interface Checkpoint {
  id:string; attempt:string; transcript:string; files:string; approvals:string; tools:string;
  inputSeq:number; unknownWrites:number; runningJobs:number; conflicted:boolean;
  // 중앙 장부는 실제 자료를 검증한 판만 받는다. 대화·답변·도구 인수·파일 경로는 저장하지 않는다.
  seal?:Seal;
}
export interface Seal {
  v:1; session:string; bytes:number; project:number|null; scope:string; inputs:string; waiting:number[];
  /** 그때까지 발급한 동작 번호. 이보다 큰 번호는 확정 뒤에 시작한 동작이다. */
  ops?:number;
  /** 대화 곁 파일의 지문. */
  side?:string;
  /** 사람 세션에서 그때 아직 전달하지 않은 말의 번호와 지문. 끊긴 턴에 전달한 것을 가려 다시 전한다. */
  queued?:number[]; queue?:string;
  /** 답을 하던 도중에 둔 지점이다. 도구가 모두 끝난 자리까지 담았고, 전했지만 아직 읽지 않은 말은 queued에 함께 있다. */
  halfway?:true;
  /** 등록 실행의 저장 지점(run-saves.ts). 하네스의 대화 번호, 기록에 이미 든 말의 번호, 그 작업이 일을 마치고 남긴 마지막 지점인가. */
  talk?:string; read?:number[]; last?:true;
}
export interface Seat { id:string; attempt:string; expiresAt:number; place:Location }
export interface Transfer {
  id:string; from:Attempt; to:Attempt; request:MoveRequest; seat:Seat;
  stage:"reserved"|"fenced"|"stopped"|"starting"|"running"|"aborted";
  checkpoint?:Checkpoint; created:number;
  stopping?:true; releasePending?:true;
  /** stopping이 고른 자리만 버리고 다른 자리로 돌리는 중이라는 뜻이다. 이동을 접는 것이 아니다. */
  rerouting?:true;
  lost?:Lost;
  /** 목적지를 쓸 수 없어 다른 자리로 돌린 이동이면 앞선 이동의 번호. */
  redirected?:string;
}

// 각 단계의 로그는 중앙 저장소에 남긴다. replace는 행 잠금 안에서 단계와 원래 시도를 비교한다.
// fenced로 바꿀 때 과거 쓰기 권한과 토큰을 함께 거둔다. starting으로 바꿀 때 취소와 새 입력을 다시 읽는다.
export interface TransferJournal {
  load(id:string):Promise<Transfer|null>;
  insert(move:Transfer):Promise<boolean>;
  replace(previous:Transfer, next:Transfer):Promise<boolean>;
  // 시작 여부가 불분명할 때는 재예약하지 않는다. 확실히 멈춘 경우에만 같은 기기와 시도로 갱신한다.
  renew?(previous:Transfer, seat:Seat):Promise<boolean>;
  released?(m:Transfer):Promise<void>;
  /** 떠나기 전에 원본이 끊겼다. 잡아 둔 자리는 그대로 두고 확정 지점에서 잇는 이동으로 바꾼다. null이면 원본이 돌아와 되돌린다. */
  lose?(previous:Transfer, lost:Lost|null):Promise<boolean>;
  // 끝난 것이 확인된 목적지만 버리고, 같은 확정 지점을 다른 자리로 보낸다. 두 기록을 한 번에 바꾼다.
  redirect?(previous:Transfer, next:Transfer):Promise<boolean>;
}

export interface TransferHost {
  now():number;
  current(a:Attempt):Promise<"active"|"cancelled"|"unknown">;
  // 허용 기기·파일·실행 계정·신원·대화 공개 범위·비용을 모두 현재 정책으로 판정한다.
  allowed(from:Attempt,to:Attempt,need:MoveRequest):Promise<boolean>;
  seats(from:Attempt):Promise<Candidate[]>;
  // 목적지에서 시도 번호로 멱등 처리한다. 예약이 만료되면 아직 시작하지 않은 시도는 거절한다.
  reserve(to:Attempt,need:MoveRequest):Promise<Seat|null>;
  valid(seat:Seat):Promise<boolean>;
  // 같은 예약의 반납은 멱등이다. 반납이 확정된 예약으로 늦게 들어오는 기동은 거절한다.
  release(seat:Seat):Promise<void>;
  // 턴이 끝나지 않았거나 중앙 저장이 끝나지 않았으면 null. 짧은 인수인계 문구는 허용하지 않는다.
  checkpoint(from:Attempt,move:Transfer):Promise<Checkpoint|null>;
  stop(from:Attempt):Promise<"gone"|"still"|"unknown">;
  // 시작은 같은 번호로 여러 번 호출해도 한 번이다. 취소된 시도와 만료 예약은 실행기에서도 차단한다.
  start(move:Transfer,checkpoint:Checkpoint):Promise<"running"|"unknown"|"refused">;
  // 새 입력은 inputSeq 다음부터 전달한다. 실행 직후 응답이 끊기면 먼저 상태를 조회한다.
  status(to:Attempt):Promise<"running"|"gone"|"unknown">;
  // 끊겼던 자리가 임대를 다시 받아 제 일을 잇고 있다. 실행권을 거두기 전이면 복구를 그만둔다.
  returned?(m:Transfer):Promise<boolean>;
  // 새 자리가 떠 있는 것을 확인했다. running으로 확정하기 전에 세션 행과 기록의 자리를 옮긴다. 던지면 확정하지 않고 다시 한다.
  settle?(m:Transfer):Promise<void>;
  // 실행권을 거두기 전에 멈췄다. 재려고 세워 둔 원본을 다시 잇는다. open이면 곧 다시 해 볼 이동이어도 입력을 푼다.
  unseal?(m:Transfer,open?:boolean):Promise<void>;
  /** 떠나지 못하고 접었다. 그만두라고 한 사람이 없으니 왜 그대로인지 알린다. unseal보다 먼저 부른다. */
  folded?(m:Transfer):Promise<void>;
  /** 방금 확정하지 못한 까닭이 기다려도 풀리지 않는 것인가. 그러면 예약이 끝날 때까지 되풀이하지 않고 접어 알린다. */
  hopeless?(m:Transfer):Promise<boolean>;
  // 새 자리는 running으로 확정됐다는 답을 들어야 일을 시작하나. 그러면 확정하지 못한 자리를 버리고 다른 자리로 돌려도 안전하다.
  startsOnAccept?(m:Transfer):boolean;
}

export function samePlace(a:Location,b:Location) {
  return a.kind === "central" ? b.kind === "central" : b.kind === "node" && a.id === b.id;
}

/** 사람이 고른 자리에서 열렸나. 돌리다 처음 고른 자리에서 결국 열린 것도 같다. */
export const asPicked=(m:Pick<Transfer,"to"|"request"|"redirected">)=>m.request.chosen===true && (!m.redirected || !!m.request.wanted && samePlace(m.to.place,m.request.wanted));

// 자리를 고를 수 없는 까닭. 화면과 도구가 같은 판정을 쓴다. null이면 고를 수 있다.
export type Unfit = "workspace"|"here"|"elsewhere"|"offline"|"not-isolated"|"os"|"harness"|"tools"|"cpus"|"memory";
export function unfit(a:Attempt, q:MoveRequest, c:Candidate, back=false):Unfit|null {
  if (a.workspace!==c.workspace) return "workspace";
  if (q.destination && !samePlace(q.destination,c.place)) return "elsewhere";
  // 사양만 바꾸는 요청은 지금 자리만, 이동은 다른 자리만 본다. 원본이 이미 끝난 뒤에는 원래 자리로 돌아갈 수 있다.
  if (!back && samePlace(a.place,c.place)!==!!q.respec) return "here";
  // 꽉 찼거나 로그인이 없다는 것은 새로 앉을 때의 이야기다. 지금까지 돌던 자리에서 다시 여는 것은 막지 않는다. 되는지는 예약이 정한다.
  if (!c.online || c.blocked && !(samePlace(a.place,c.place) && ["memory","login"].includes(c.blocked))) return "offline";
  if (!c.isolated && (q.respec || !((q.chosen || q.back) && q.destination))) return "not-isolated";
  if (q.os && q.os!==c.os) return "os";
  if (!c.harnesses.includes(a.harness)) return "harness";
  if (!q.tools.every(t=>c.tools.includes(t))) return "tools";
  if (c.availableCpus < (q.cpus ?? 0)) return "cpus";
  // 같은 자리에서 사양만 바꾸면 늘어난 몫만 더 잡는다. 남은 양으로 되는지는 예약이 정한다.
  if ((!q.respec && c.availableMb < (q.requestMb ?? q.memMb ?? 0)) || (c.maxMb ?? c.availableMb) < (q.memMb ?? 0)) return "memory";
  return null;
}

export function safeCheckpoint(a:Attempt, p:Checkpoint|null|undefined): p is Checkpoint {
  return !!p && p.attempt===a.attempt && [p.id,p.transcript,p.files,p.approvals,p.tools].every(v=>typeof v==="string" && v.trim()) &&
    p.runningJobs===0 && p.unknownWrites===0 && p.conflicted===false && Number.isSafeInteger(p.inputSeq) && p.inputSeq>=0;
}

// 동작 번호는 실행과 중앙에서 발급한 작업 번호뿐으로 정한다. 이동 전후나 재시도에도 동일하다.
export function effectKey(a:Attempt, operation:number):string {
  if (!Number.isSafeInteger(operation) || operation<1) throw Error("invalid-operation");
  return JSON.stringify([a.workspace,a.run,operation]);
}

export function transfers(journal:TransferJournal, host:TransferHost) {
  const permitted = async (m:Transfer) => m.seat.expiresAt>host.now() && m.seat.attempt===m.to.attempt &&
    samePlace(m.to.place,m.seat.place) && await host.valid(m.seat) && await host.allowed(m.from,m.to,m.request);
  // 같은 출발 시도에서는 한 계획만 받는다. id와 nextAttempt는 코어가 발급한다.
  // lost가 있으면 원본에 묻지 않는 복구다. 자리를 잡는 절차는 같고 실행권을 거두는 근거만 다르다.
  async function plan(id:string, nextAttempt:string, from:Attempt, request:MoveRequest, lost?:Lost) {
    const mb=(n:number|undefined)=>n===undefined || (Number.isSafeInteger(n) && n>0);
    if (!id || !nextAttempt || nextAttempt===from.attempt || !request.reason.trim() || !request.remaining.trim() ||
      (request.cpus!==undefined && !(Number.isFinite(request.cpus) && request.cpus>0)) ||
      !mb(request.memMb) || !mb(request.requestMb) || (request.respec && lost)) throw Error("invalid-move");
    const existing = await journal.load(id);
    if (existing) {
      if (!isDeepStrictEqual(existing.from,from)) throw Error("foreign-move");
      return existing;
    }
    if (await host.current(from)!=="active") return null;
    for (const candidate of await host.seats(from)) {
      if (unfit(from,request,candidate)) continue;
      const to:Attempt={...from,attempt:nextAttempt,place:candidate.place};
      if (!await host.allowed(from,to,request)) continue;
      // 늘려 쓰던 사양까지 받는 자리면 그대로 잡고, 아니면 그 자리의 기본 사양으로 잡는다. 상한을 걸지 않는 자리에는 뜻이 없다.
      const {grown,...plain}=request;
      let taken:MoveRequest=grown && candidate.isolated ? request : plain, seat=await host.reserve(to,taken);
      if (!seat && taken.grown) seat=await host.reserve(to,taken=plain);
      if (!seat) continue;
      const move:Transfer={id,from,to,request:taken,seat,stage:"reserved",created:host.now(),...(lost?{lost}:{})};
      if (await permitted(move) && await journal.insert(move)) return move;
      // 중복 요청이 이미 같은 예약으로 기록된 경우에만 해제하지 않는다.
      const winner=await journal.load(id);
      if (!winner || winner.seat.id!==seat.id || !samePlace(winner.to.place,to.place)) await host.release(seat);
      if (winner && !isDeepStrictEqual(winner.from,from)) throw Error("foreign-move");
      return winner;
    }
    return null;
  }

  // 떠나기 전에 원본이 끊긴 예약을 확정 지점에서 잇는 이동으로 바꾼다. 접고 다시 잡으면 그 틈에 온 말이 중앙을 먼저 잡는다. 자리를 더 쓸 수 없으면 null이다.
  async function lose(m:Transfer, lost:Lost):Promise<Transfer|null> {
    return await permitted(m) && await journal.lose?.(m,lost) ? {...m,lost} : null;
  }

  // 응답이 없다는 이유로 이전 판을 다시 살리거나, 다른 컴퓨터에서 중복 실행하지 않는다.
  async function advance(id:string):Promise<string> {
    for (let step=0;step<6;step++) {
      const m=await journal.load(id);
      if (!m) return "absent";
      const change=(stage:Transfer["stage"],checkpoint=m.checkpoint) => journal.replace(m,{...m,stage,...(checkpoint?{checkpoint}:{})});
      const release=async (record:Transfer) => {
        if (record.releasePending) {
          try { await host.release(record.seat); await journal.released?.(record); }
          catch { return "waiting-release"; }
        }
        return "aborted";
      };
      const abort=async (tell=false) => {
        // 취소 표시가 먼저 확정되어야 늦은 시작 응답이 running으로 되살릴 수 없다.
        let previous=m;
        if (m.stage==="starting") {
          if (!m.stopping) {
            previous={...m,stopping:true};
            if (!await journal.replace(m,previous)) return "conflict";
          }
          if (await host.stop(m.to)!=="gone") return "waiting-stop";
        }
        const cancelled:Transfer={...previous,stage:"aborted",releasePending:true};
        if (!await journal.replace(previous,cancelled)) return "conflict";
        if (m.stage==="reserved") {
          if (tell && (!m.lost || m.request.chosen)) await host.folded?.(m).catch(()=>undefined);
          if (!m.lost) await host.unseal?.(m).catch(()=>undefined);
        }
        return release(cancelled);
      };
      const accept=async () => {
        const latest=await journal.load(m.id);
        if (!latest) return "waiting-start";
        if (latest.stopping || latest.stage==="aborted") {
          // 기동 호출이 진행되는 동안 다른 작업자가 이미 취소를 마쳤을 수 있다.
          return await host.stop(m.to)==="gone" ? "conflict" : "waiting-stop";
        }
        if (latest.stage==="running") return "running";
        const now=await host.current(m.from);
        if (now==="unknown") return "waiting";
        if (now==="cancelled") return abort();
        // 옮기는 사이 쓸 수 없게 된 자리다. 확정을 듣기 전에는 아무것도 시작하지 않는 자리면 접지 않고 다른 자리로 돌린다.
        if (!await host.allowed(m.from,m.to,m.request)) return host.startsOnAccept?.(m) ? "waiting-destination" : abort();
        if (host.settle) { try { await host.settle(m); } catch { return "waiting-start"; } }
        if (await change("running")) return "running";
        const live=await journal.load(m.id);
        if (live?.stopping || live?.stage==="aborted") {
          if (await host.stop(m.to)!=="gone") return "waiting-stop";
        }
        return "conflict";
      };
      if (m.stage==="running") return "running";
      if (m.stage==="aborted") return release(m);
      if (m.stopping && !m.rerouting) return abort();
      const state=await host.current(m.from);
      if (state==="unknown") return "waiting";
      // 원본은 이미 멈췄다. 여기서 접으면 아무 데서도 잇지 못한다. 돌리던 쪽이 끝내거나, 그쪽이 꺼졌으면 정비가 이어서 돌린다.
      if (m.stopping) return state==="cancelled" ? abort() : "waiting-destination";
      if (m.stage==="reserved") {
        const back=!!m.lost && !!await host.returned?.(m);
        // 끊긴 컴퓨터가 떠나기 전에 돌아왔다. 사람이 고른 것이면 접지 않고 평소처럼 그 컴퓨터에서 떠난다.
        if (back && m.request.chosen && state==="active") return await journal.lose?.(m,null) ? "waiting-turn" : "conflict";
        if (state==="cancelled" || back || !await permitted(m)) return abort(state!=="cancelled");
        const checkpoint=await host.checkpoint(m.from,m);
        const thaw=async (why:string)=>{ if (!m.lost) await host.unseal?.(m).catch(()=>undefined); return why; };
        if (!safeCheckpoint(m.from,checkpoint)) return (!m.lost || m.request.chosen) && await host.hopeless?.(m) ? abort(true) : thaw("waiting-checkpoint");
        const latest=await host.current(m.from);
        if (latest==="unknown") return thaw("waiting");
        if (latest==="cancelled" || !await permitted(m)) return abort(latest!=="cancelled");
        if (!await change("fenced",checkpoint)) {
          // 다른 작업자가 이미 거뒀으면 멈춘 채로 둔다. 그대로 예약 상태이거나 재는 사이 그만뒀으면 원본을 잇는다.
          return ["reserved","aborted"].includes((await journal.load(m.id))?.stage ?? "") ? thaw("conflict") : "conflict";
        }
        continue;
      }
      if (!safeCheckpoint(m.from,m.checkpoint)) return "waiting-checkpoint";
      if (m.stage==="fenced") {
        if (await host.stop(m.from)!=="gone") return "waiting-stop";
        if (!await change("stopped")) return "conflict";
        continue;
      }
      if (state==="cancelled") return abort();
      if (m.stage==="starting") {
        const observed=await host.status(m.to);
        if (observed==="unknown") return "waiting-start";
        if (observed==="running") return accept();
      }
      if (!await permitted(m)) {
        if (!journal.renew || m.seat.expiresAt > host.now() || !await host.allowed(m.from,m.to,m.request)) return "waiting-destination";
        const renewal=await host.reserve(m.to,m.request);
        if (!renewal) return "waiting-destination";
        if (!await permitted({...m,seat:renewal})) {
          await host.release(renewal);
          return "waiting-destination";
        }
        if (!await journal.renew(m,renewal)) {
          const live=await journal.load(id);
          if (live?.seat.id!==renewal.id) await host.release(renewal);
          return "conflict";
        }
        continue;
      }
      if (m.stage==="stopped") {
        if (!await change("starting")) return "conflict";
        continue;
      }
      // status/valid를 기다리는 사이 다른 작업자가 취소했을 수 있다.
      const beforeStart=await host.current(m.from);
      if (beforeStart==="unknown") return "waiting";
      const live=await journal.load(id);
      if (!live || live.stopping || live.stage!=="starting" || !isDeepStrictEqual(live.seat,m.seat)) return "conflict";
      if (beforeStart==="cancelled") return abort();
      const started=await host.start(m,m.checkpoint);
      if (started!=="running") {
        const latest=await journal.load(id);
        if (latest?.stopping || latest?.stage==="aborted") return await host.stop(m.to)==="gone" ? "conflict" : "waiting-stop";
        return started==="refused"?"waiting-destination":"waiting-start";
      }
      return accept();
    }
    return "waiting";
  }

  // 원본을 멈춘 뒤 목적지를 쓸 수 없게 됐다. 그대로 두면 아무 데서도 이어 가지 못한다.
  // 시작한 적이 없거나 끝난 것이 확인된 목적지만 버린다. 확정 지점과 원본 시도는 그대로 둔다.
  async function redirect(id:string, nextId:string, nextAttempt:string, destination:Location):Promise<Transfer|"waiting-stop"|"conflict"|null> {
    let m=await journal.load(id);
    if (!m || !journal.redirect || !nextId || nextId===id || !nextAttempt || [m.from.attempt,m.to.attempt].includes(nextAttempt)) return null;
    if (m.stage!=="stopped" && m.stage!=="starting") return null;
    if (await host.current(m.from)!=="active") return null;
    if (m.stage==="starting") {
      // 늦게 뜬 목적지가 running으로 확정되지 않게 먼저 표시하고, 끝났다는 확답을 받는다.
      if (!m.stopping) {
        const marked:Transfer={...m,stopping:true,rerouting:true};
        if (!await journal.replace(m,marked)) return "conflict";
        m=marked;
      }
      if (await host.stop(m.to)!=="gone") return "waiting-stop";
    }
    // 어디서든 잇는 것이 먼저다. 바라던 사양은 이어진 다음 다시 청할 수 있다.
    const {respec,back:_back,cpus:_cpus,memMb:_mem,requestMb:_request,grown:_grown,...need}=m.request;
    const request:MoveRequest={...need,destination,wanted:m.request.wanted!==undefined ? m.request.wanted : respec ? null : m.to.place,...(destination.kind==="node"?{back:true as const}:{})};
    const candidate=(await host.seats(m.from)).find(c=>!unfit(m.from,request,c,true));
    if (!candidate) return null;
    const to:Attempt={...m.from,attempt:nextAttempt,place:candidate.place};
    if (!await host.allowed(m.from,to,request)) return null;
    const seat=await host.reserve(to,request);
    if (!seat) return null;
    const next:Transfer={id:nextId,from:m.from,to,request,seat,stage:"stopped",created:host.now(),
      checkpoint:m.checkpoint,redirected:m.id,...(m.lost?{lost:m.lost}:{})};
    if (!await permitted(next) || !await journal.redirect(m,next)) {
      await host.release(seat);
      return "conflict";
    }
    return next;
  }
  return {plan,lose,advance,redirect};
}
