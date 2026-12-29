// #6704. 등록 에이전트의 실행을 한 자리에서 다른 자리로 옮기는 실제 절차. 순서와 실행권은 사람 세션(box-driver.ts)과 같은 장부가 정한다.
// 대화와 파일은 판이 저장 지점에 이미 두었다(run-saves.ts). 여기서는 어느 지점에서 이을지, 앞 작업이 끝났는지, 새 구간을 어디에 띄울지만 다룬다.
import { itemsPool, one, withTx } from "../db/client.js";
import type { Placement } from "./executor.js";
import { addInput, dropSegment, lockConversation } from "./store.js";
import { banLease, confirmedAt, lastConfirmed, leaseOf, leaseSpent } from "./execution-lease.js";
import { arrived, jobOfAttempt, leaving, mayRun, nodeOf, runAttempt, runSeat, type RunSeat } from "./run-place.js";
import { carriedPoint, restoreTalk } from "./run-saves.js";
import type { Runtime } from "./runtime.js";
import type { TransferBackend } from "./transfer-control.js";
import { filesByDigest } from "./transfer-files.js";
import { NO_TALK } from "./transfer-checkpoint.js";
import { foldedText, leftOf, movedRunText, recoveredText } from "./transfer-texts.js";
import { lastTransfer, moveNote, noteMove, replayedEffects } from "./turn-transfer-store.js";
import type { Attempt, Candidate, Location, MoveRequest } from "./turn-transfer.js";

export interface RunDeps {
  now():number;
  online(place:Location):boolean;
  /** 쓰지 않아 꺼 둔 격리 실행이면 켠다. 켜지지 않으면 false다. */
  wake(place:Location):Promise<boolean>;
  candidates(s:RunSeat,a:Attempt):Promise<Candidate[]>;
  allowed(s:RunSeat,place:Location,need:MoveRequest):Promise<boolean>;
  name(place:Location):Promise<string>;
  /** 노드에서 그 시도의 판을 끝낸다. 닿지 못하면 null이다. */
  stopOnNode(node:string,q:{session:string;run:string;attempt:string}):Promise<"gone"|"still"|"unknown"|null>;
  /** 중앙의 작업 컨테이너를 끝낸다. 이미 없다는 확답이면 조용히 돌아오고, 그 밖의 실패는 던진다. */
  kill(session:string):Promise<void>;
  /** 작업의 행을 닫는다. 닫힌 작업의 판은 뜨지도, 알리지도 못한다. 아직 뜨지 않은 작업만이면 fresh다. 닫은 것이 있으면 true. */
  close(job:number,fresh?:boolean):Promise<boolean>;
  carry:Runtime["carry"];
  /** 그 대화에서 띄울 차례인 구간을 띄운다. */
  next(conversation:number):Promise<void>;
}
const HOLD_MS=15*60_000, PREPARE_MS=10*60_000, TICK_LOST_SEC=60;

export function runDriver(d:RunDeps):TransferBackend {
  const at=(place:Location)=>place.kind==="central" || d.online(place), ready=async(place:Location)=>at(place) || await d.wake(place);
  return {
    now:d.now, resolve:runAttempt, mayRun, startsOnAccept:()=>true,
    async current(a) { const s=await runSeat(a.run).catch(()=>undefined); return s===undefined ? "unknown" : s?.live ? "active" : "cancelled"; },
    async allowed(from,to,need) { const s=await runSeat(from.run); return !!s && from.identity===to.identity && await d.allowed(s,to.place,need); },
    async seats(a) { const s=await runSeat(a.run); return s ? d.candidates(s,a) : []; },
    relayAvailable:async()=>false, resizeAvailable:async()=>false,
    // 작업의 메모리는 작업 대기열이 띄울 때 잡는다(agent-jobs/service dispatch). 끝내 못 잡으면 다른 자리로 돌린다.
    reserve:async to=>await ready(to.place) ? {id:"run-"+to.attempt,attempt:to.attempt,place:to.place,expiresAt:d.now()+HOLD_MS} : null,
    valid:async s=>ready(s.place), release:async()=>undefined,
    // 답을 기다리는 실행은 앞 작업이 마지막 지점까지 두고 끝났다. 도는 실행은 그 작업이 끝을 알릴 때 떠난다.
    async idle(a) { const s=await runSeat(a.run); return !!s?.waiting && !s.open; },
    async pendingWork(a) { return (await runSeat(a.run))?.open===true; },
    async checkpoint(a,m) {
      if (m.lost) return typeof m.lost.confirmed==="number" ? confirmedAt(a,m.lost.confirmed) : null;
      const s=await runSeat(a.run), p=(await lastConfirmed(a))?.checkpoint ?? null;
      if (p?.seal?.last && p.seal.session===s?.session) return p;
      if (s?.waiting && s.attempt!==a.attempt) return carriedPoint(a); // 기다리는 동안 자리만 옮겨 와 아직 아무것도 하지 않았다
      await noteMove(m.id,{held:{code:"unsaved"}});
      return null;
    },
    async returned(m) { const l=await leaseOf(m.from.run); return !!l && l.attempt===m.from.attempt && !l.revoked && !l.expired; },
    async stop(a) {
      const j=await jobOfAttempt(a.run,a.attempt);
      if (!j?.job) return "gone";
      // 뜨지 않은 작업은 행을 닫으면 다시 뜰 수 없다. 늦게 깨어난 컴퓨터가 띄워도 첫 말에서 거절된다.
      if (!j.booted && await d.close(j.job,true)) return "gone";
      // 받는 자리의 판은 중앙이 도착을 확정해 주어야 하네스를 띄운다(run-saves의 readyAt). 접기로 적은 다음이면 더는 확정되지 않으므로, 닿지 않아도 기다리지 않는다.
      const m=await lastTransfer(a.run);
      if (m?.to.attempt===a.attempt && m.stage!=="running" && m.stopping) {
        await d.close(j.job);
        if (a.place.kind==="node") void d.stopOnNode(a.place.id,{session:j.session,run:a.run,attempt:a.attempt}).catch(()=>undefined); else await d.kill(j.session).catch(()=>undefined);
        return "gone";
      }
      if (a.place.kind==="node") {
        if (await one(itemsPool,"SELECT 1 FROM org_execution_transfer WHERE run_ref=$1 AND to_attempt=$2 AND stage<>'running'",[a.run,a.attempt])) await banLease(a);
        const r=await d.stopOnNode(a.place.id,{session:j.session,run:a.run,attempt:a.attempt});
        if (r!=="gone" && !await leaseSpent(a)) return r ?? "unknown";
      } else { try { await d.kill(j.session); } catch { return "unknown"; } }
      await d.close(j.job);
      return "gone";
    },
    async status(to) {
      const j=await jobOfAttempt(to.run,to.attempt), m=j && await lastTransfer(to.run);
      if (!j || !m) return "gone";
      if (j.job && await arrived(m,j.job)) return "running";
      return !j.open || j.ended ? "gone" : "unknown";
    },
    async start(m,p) {
      const s=await runSeat(m.from.run), [from,to]=await Promise.all([jobOfAttempt(m.from.run,m.from.attempt),jobOfAttempt(m.to.run,m.to.attempt)]);
      if (!s?.live) return "refused";
      if (s.waiting) return "running"; // 답을 기다리는 실행은 할 일이 없다. 자리만 바꾸고, 답이 오면 그 자리에서 띄운다.
      if (!from) return "refused";
      // 앞서 이 자리에 띄운 작업이 파일을 받지 못하고 끝났다. 구간을 닫아야 새로 띄울 수 있다.
      if (to?.open && to.ended) await withTx(async c=>{ await lockConversation(c,s.conversation); await dropSegment(c,s.id,to.segment); });
      await restoreTalk(from.job,p);
      const [a,b]=await Promise.all([d.name(m.from.place),d.name(m.to.place)]), result=(await one(itemsPool,"SELECT result FROM org_agent_job WHERE id=$1",[from.job]))?.result as {answers?:unknown;text?:unknown}|null;
      const answers=!p.seal?.last ? [] : Array.isArray(result?.answers) ? result.answers.map(String) : typeof result?.text==="string" && result.text ? [result.text] : [];
      const left=leftOf((await filesByDigest(m.from.run,p.files))?.manifest?.skipped ?? []);
      const say=m.lost ? recoveredText({from:a,to:b,at:(await lastConfirmed(m.from))?.at ?? m.lost.at,replay:0,effects:await replayedEffects(m.id),left}) : movedRunText(m,{from:a,to:b,left});
      const place:Placement={node:nodeOf(m.to.place),attempt:m.to.attempt,say};
      await d.carry(s.id,{from:from.segment,outcome:{status:"moved",touched:p.transcript!==NO_TALK,...(answers.length ? {answers} : {})},read:p.seal?.read ?? [],at:place,
        text:m.lost ? `${a} 컴퓨터의 연결이 끊겨 ${b}에서 이어서 하고 있어요` : `${b}에서 이어서 하고 있어요`,
        // 여기까지 오는 사이 다른 확인이 이 이동을 접고 다른 자리로 돌렸을 수 있다. 그때 띄우면 새 자리의 구간을 밀어낸다.
        still:async c=>{ const now=await lastTransfer(s.run,c); return now?.id===m.id && now.stage==="starting" && !now.stopping; }});
      return "unknown"; // 작업이 줄을 서고 판이 떠서 파일을 받을 때까지 묻는다(run-saves의 readyAt이 알려 온다).
    },
    // 자리가 나기를 기다리거나 큰 폴더를 받는 중이면 다른 자리로 돌리지 않는다. 받는 동안에도 판은 박동한다. 거기서 한 번이라도 실패했으면 더 봐주지 않는다.
    async preparing(m) {
      const r=await one(itemsPool,`SELECT count(*) FILTER (WHERE j.ended_at IS NOT NULL)::int AS failed,count(*) FILTER (WHERE j.ended_at IS NULL AND
          COALESCE(j.last_tick_at,j.started_at,now())>now()-make_interval(secs=>$3))::int AS alive
        FROM org_agent_run_segment s JOIN org_agent_job j ON j.run_segment=s.id WHERE s.run_id=$1 AND s.moved->>'attempt'=$2`,[Number(m.to.run.slice(1)),m.to.attempt,TICK_LOST_SEC]);
      const s=await runSeat(m.from.run);
      return at(m.to.place) && !!s && await d.allowed(s,m.to.place,m.request) && r?.failed===0 && r.alive>0 && d.now()-m.created<PREPARE_MS;
    },
    // 떠나지 못하고 접었다. 에이전트가 청한 것이면 남은 일을 두고 턴을 마치려던 참이다. 지금 자리에서 이어 가도록 다음 말로 넣는다.
    async folded(m) {
      const held=(await moveNote(m.id))?.held ?? null, s=await runSeat(m.from.run);
      if (m.request.chosen) return noteMove(m.id,{failed:held ?? {code:"expired"}});
      if (s?.live) await withTx(async c=>{ await lockConversation(c,s.conversation); await addInput(c,s.id,"followup",foldedText(m,held)); });
    },
    // 옮기는 사이 답이 왔으면 띄울 차례가 밀려 있다. 이어 갈 말은 새 구간의 첫 말에 이미 실었다.
    async finished(m) {
      await noteMove(m.id,{told:true});
      const s=await runSeat(m.from.run);
      if (s && !s.open) await d.next(s.conversation);
    },
  };
}
export { leaving };
