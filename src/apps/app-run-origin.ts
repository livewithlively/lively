import type { LivelyUser } from "../context.js";
import { itemsPool } from "../db/client.js";
import { HttpError } from "../http-error.js";

type Caller = Pick<LivelyUser, "userId" | "appId" | "appJobId" | "appCallId" | "run">;

/** 서버가 확인한 실행 번호로 사건의 원인만 잇는다. 이전 실행의 권한이나 세션은 전달하지 않는다. */
export async function appRunOrigin(user: Caller):Promise<string | undefined> {
  if (user.run?.run) return user.run.run;
  const id=user.appJobId ?? user.appCallId;
  if (id == null) return undefined;
  if (!Number.isSafeInteger(id) || id<1 || !user.appId || !user.userId || (user.appJobId!=null && user.appCallId!=null)) throw unverified();
  // 두 표 모두 발신 앱과 실제 구성원을 함께 검증한다. 열 이름과 표 이름은 요청에서 받지 않는다.
  const table=user.appJobId!=null ? "org_app_job" : "org_app_call";
  const read=(field:string)=>itemsPool.query(`SELECT ${field} AS origin_run FROM ${table}
    WHERE id=$1 AND app_id=$2 AND requester=$3`,[id,user.appId,user.userId]);
  // 구판이 시작한 작업은 최초 실행 번호가 없다. 그때도 앱과 요청자의 일치 여부는 확인한다.
  const result=await read("origin_run").catch((err:unknown)=>{
    if ((err as {code?:string})?.code!=="42703") throw err;
    return read("NULL::text");
  });
  const row=result.rows[0];
  if (!row) throw unverified();
  return row.origin_run ?? undefined;
}

function unverified() {
  return new HttpError(403,"요청을 시작한 앱과 작업을 확인할 수 없습니다.");
}
