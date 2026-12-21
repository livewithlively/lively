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
}
export interface Candidate {
  workspace:string; place:Location; os:string; tools:readonly string[]; harnesses:readonly string[];
  online:boolean; isolated:boolean; availableCpus:number; availableMb:number;
}
export interface Checkpoint {
  id:string; attempt:string; transcript:string; files:string; approvals:string; tools:string;
  inputSeq:number; unknownWrites:number; runningJobs:number; conflicted:boolean;
  // 중앙 장부는 실제 자료를 검증한 판만 받는다. 대화·답변·도구 인수·파일 경로는 저장하지 않는다.
  seal?:{v:1; session:string; bytes:number; project:number|null; scope:string; inputs:string; waiting:number[]};
}
export interface Seat { id:string; attempt:string; expiresAt:number; place:Location }
export interface Transfer {
  id:string; from:Attempt; to:Attempt; request:MoveRequest; seat:Seat;
  stage:"reserved"|"fenced"|"stopped"|"starting"|"running"|"aborted";
  checkpoint?:Checkpoint; created:number;
  stopping?:true; releasePending?:true; sourceDone?:true;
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
}

export function samePlace(a:Location,b:Location) {
  return a.kind === "central" ? b.kind === "central" : b.kind === "node" && a.id === b.id;
}

function fits(a:Attempt, q:MoveRequest, c:Candidate) {
  return c.online && c.isolated && a.workspace===c.workspace && !samePlace(a.place,c.place) &&
    (!q.destination || samePlace(q.destination,c.place)) && (!q.os || q.os===c.os) &&
    c.harnesses.includes(a.harness) && q.tools.every(t=>c.tools.includes(t)) &&
    c.availableCpus >= (q.cpus ?? 0) && c.availableMb >= (q.memMb ?? 0);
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
  async function plan(id:string, nextAttempt:string, from:Attempt, request:MoveRequest) {
    if (!id || !nextAttempt || nextAttempt===from.attempt || !request.reason.trim() || !request.remaining.trim() ||
      (request.cpus!==undefined && !(Number.isFinite(request.cpus) && request.cpus>0)) ||
      (request.memMb!==undefined && !(Number.isSafeInteger(request.memMb) && request.memMb>0))) throw Error("invalid-move");
    const existing = await journal.load(id);
    if (existing) {
      if (!isDeepStrictEqual(existing.from,from)) throw Error("foreign-move");
      return existing;
    }
    if (await host.current(from)!=="active") return null;
    for (const candidate of await host.seats(from)) {
      if (!fits(from,request,candidate)) continue;
      const to:Attempt={...from,attempt:nextAttempt,place:candidate.place};
      if (!await host.allowed(from,to,request)) continue;
      const seat=await host.reserve(to,request);
      if (!seat) continue;
      const move:Transfer={id,from,to,request,seat,stage:"reserved",created:host.now()};
      if (await permitted(move) && await journal.insert(move)) return move;
      // 중복 요청이 이미 같은 예약으로 기록된 경우에만 해제하지 않는다.
      const winner=await journal.load(id);
      if (!winner || winner.seat.id!==seat.id || !samePlace(winner.to.place,to.place)) await host.release(seat);
      if (winner && !isDeepStrictEqual(winner.from,from)) throw Error("foreign-move");
      return winner;
    }
    return null;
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
      const abort=async () => {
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
        if (now==="cancelled" || !await host.allowed(m.from,m.to,m.request)) return abort();
        if (await change("running")) return "running";
        const live=await journal.load(m.id);
        if (live?.stopping || live?.stage==="aborted") {
          if (await host.stop(m.to)!=="gone") return "waiting-stop";
        }
        return "conflict";
      };
      if (m.stage==="running") return "running";
      if (m.stage==="aborted") return release(m);
      if (m.stopping) return abort();
      const state=await host.current(m.from);
      if (state==="unknown") return "waiting";
      if (m.stage==="reserved") {
        if (state==="cancelled" || !(await permitted(m))) {
          return abort();
        }
        const checkpoint=await host.checkpoint(m.from,m);
        if (!safeCheckpoint(m.from,checkpoint)) return "waiting-checkpoint";
        const latest=await host.current(m.from);
        if (latest==="unknown") return "waiting";
        if (latest==="cancelled" || !await permitted(m)) return abort();
        if (!await change("fenced",checkpoint)) return "conflict";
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
  return {plan,advance};
}
