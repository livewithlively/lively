// #6686. 실제 실행기의 예약·중지·기동을 중앙 복원 절차와 연결한다.
// 실행기가 설치되고 파일 동기화와 외부 쓰기 차단을 갖춘 환경에서만 명시적으로 바인딩한다.
import { isDeepStrictEqual } from "node:util";
import { bindTransferBackend, type TransferBackend } from "./transfer-control.js";
import { captureTurnCheckpoint, restoreTurnCheckpoint, type ProjectVersion, type TurnReceipt, type VerifiedTurn } from "./transfer-checkpoint.js";
import { measureTransferFile, projectRevision } from "./transfer-artifacts.js";
import { transferJournal } from "./turn-transfer-store.js";
import { confirmedAt } from "./execution-lease.js";
import type { Transfer } from "./turn-transfer.js";

export async function measureTurnReceipt(input:Omit<TurnReceipt,"files"|"transcript"> &
    {project:number|null; root:string; transcriptPath:string}):Promise<TurnReceipt> {
  const {root,transcriptPath,project,...state}=input;
  const transcript=await measureTransferFile(transcriptPath);
  const digest=await projectRevision(root);
  return {...state,transcript,files:{project,digest}};
}

export interface PortableExecution extends Omit<TransferBackend,"checkpoint"|"start"> {
  // 입력·작업을 멈추고 원본을 고정한 실행기가 측정한다. 등록 실행의 audience는 org_agent_run의
  // 해당 JSONB에, account는 그 구간이 고른 계정(org_agent_run_segment.account 의 account)에 versionOf를 적용한 값이다. 실행 세션과 하네스 대화 번호는 다르다.
  boundary(move:Transfer):Promise<TurnReceipt|null>;
  // 목적지에서 실제로 장착할 격리된 파일 트리를 고정하고 같은 방식으로 다시 잰다.
  destinationFiles(move:Transfer):Promise<ProjectVersion|null>;
  // 원래 대화 번호로 재개한다. 이전 권한은 싣지 않는다. 예약·취소·시도 번호는 실행기가 원자적으로 확인한다.
  resume(move:Transfer,turn:VerifiedTurn):ReturnType<TransferBackend["start"]>;
}

export function portableTransferBackend(driver:PortableExecution):TransferBackend {
  return {
    now:()=>driver.now(), current:a=>driver.current(a), allowed:(a,b,q)=>driver.allowed(a,b,q),
    seats:a=>driver.seats(a), reserve:(a,q)=>driver.reserve(a,q), valid:s=>driver.valid(s),
    release:s=>driver.release(s), stop:a=>driver.stop(a), status:a=>driver.status(a),
    operation:driver.operation?.bind(driver), returned:driver.returned?.bind(driver),
    settle:driver.settle?.bind(driver), unseal:driver.unseal?.bind(driver), finished:driver.finished?.bind(driver),
    resolve:s=>driver.resolve(s), relayAvailable:(a,q)=>driver.relayAvailable(a,q),
    resizeAvailable:(a,q)=>driver.resizeAvailable(a,q),
    async checkpoint(a,m) {
      if (!isDeepStrictEqual(a,m.from) || m.stage!=="reserved") return null;
      if (m.lost) {
        // 원본에는 묻지 않는다. 마지막 확정 지점의 파일을 새 자리에 먼저 맞추고, 대조는 실행권을 거두는 트랜잭션이 한다.
        const p=await confirmedAt(a,m.lost.confirmed);
        const files=p && await driver.destinationFiles({...m,checkpoint:p});
        return p && files?.digest===p.files ? p : null;
      }
      const receipt=await driver.boundary(m);
      if (!receipt || !isDeepStrictEqual(await driver.resolve(receipt.session),a)) return null;
      // 원본을 닫기 전에도 확인한다. 목적지에 일부만 동기화된 상태로 실행권을 잃지 않게 한다.
      if (!isDeepStrictEqual(await driver.destinationFiles(m),receipt.files)) return null;
      return captureTurnCheckpoint(m,receipt);
    },
    async start(m,p) {
      if (!isDeepStrictEqual(p,m.checkpoint) || m.stopping || m.stage!=="starting") return "refused";
      const files=await driver.destinationFiles(m);
      // 파일 확인 중 취소·정책 회수가 있었는지 먼저 묻는다. 비동기 판정 중 입력·승인이
      // 달라질 수 있으므로 판정까지 끝낸 다음에 중앙 원본을 마지막으로 읽는다.
      if (!files || await driver.current(m.from)!=="active" || !await driver.allowed(m.from,m.to,m.request) ||
          !await driver.valid(m.seat)) return "refused";
      const verified=await restoreTurnCheckpoint(m,files);
      if (!verified || !isDeepStrictEqual(await transferJournal().load(m.id),m) ||
          m.seat.expiresAt<=driver.now()) return "refused";
      return driver.resume(m,verified);
    },
  };
}

export function bindPortableTransferBackend(resolve:(workspace:string)=>PortableExecution|null) {
  bindTransferBackend(workspace=>{
    const driver=resolve(workspace);
    return driver ? portableTransferBackend(driver) : null;
  });
}
