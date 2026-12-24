// #6686. 파일 하나의 길이와 지문. 노드 묶음에도 실리므로 다른 모듈을 끌어오지 않는다.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";

export interface FileDigest { bytes:number; sha256:string }

/** 재지 못했다. kind는 일반 파일이 아닌 것, changed는 재는 사이 바뀐 것이다. 남의 컴퓨터에서 난 일은 이 말로만 가릴 수 있다. */
function valid(ok:unknown,why:"kind"|"changed"): asserts ok {
  if (!ok) throw Error("file-"+why);
}

/**
 * 두 번 잰 것이 같은 볼륨인가. 윈도우에서는 견주지 않는다. libuv 1.49~1.50(Node 22.12~22.16, 23.1~23.11, 24.0~24.1)은 윈도우 11 24H2부터 있는 빠른 길로 경로를 잴 때
 * 구조체의 칸을 잘못 읽어, 볼륨 번호 대신 파일 번호의 윗부분을 준다. NTFS에서는 늘 0이고 ReFS에서는 다른 값일 수 있다. 연 파일로 잰 번호와 견주면 늘 다르다고
 * 나와 그 컴퓨터의 세션은 하나도 확정되지 않는다. 바뀐 파일은 파일 번호, 크기, 시각으로 가린다.
 */
export const sameVolume=(a:{dev:bigint|number},b:{dev:bigint|number},platform:string=process.platform):boolean=>platform==="win32" || a.dev===b.dev;

// 링크를 따라가지 않고, 연 파일 하나를 연 때의 길이까지 잰다. 그 사이 고쳐졌거나 그 이름이 다른 파일을 가리키면 버린다. 이름은 연 파일을 쥔 채 마지막에 본다.
// 쥐고 있는 동안에는 그 파일의 번호를 다른 파일이 다시 쓰지 못한다. 열기 전에 본 번호는 지운 파일의 번호를 곧바로 다시 쓰는 곳에서 같아 보일 수 있다.
// grows면 뒤로 덧붙는 것은 괜찮다. 돌고 있는 하위 에이전트의 기록이 그렇다. 잰 만큼의 내용은 받는 쪽이 지문으로 다시 본다. upto면 앞에서 그만큼만 잰다.
// 같은 파일에 이름이 여럿인 것(하드 링크)은 묻지 않는다. 재는 쪽과 쓰는 쪽이 같은 계정이라 막아 주는 것이 없고, 그런 파일이 하나라도 있으면 그 대화가 영영 저장되지 않는다.
export async function measureTransferFile(path:string,o:{grows?:boolean;upto?:number}={}):Promise<FileDigest> {
  valid((await lstat(path)).isFile(),"kind");
  const file=await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before=await file.stat({bigint:true}), size=Math.min(Number(before.size),o.upto ?? Infinity), hash=createHash("sha256");
    valid(before.isFile() && Number.isSafeInteger(size),"kind");
    let bytes=0;
    if (size) for await (const b of file.createReadStream({autoClose:false,start:0,end:size-1})) { bytes+=b.length; hash.update(b); }
    const named=await lstat(path,{bigint:true}), after=await file.stat({bigint:true});
    valid(bytes===size && named.isFile() && sameVolume(before,named) && named.ino===before.ino && (o.grows ? after.size>=before.size :
      after.size===before.size && after.ctimeNs===before.ctimeNs && after.mtimeNs===before.mtimeNs),"changed");
    return {bytes,sha256:hash.digest("hex")};
  } finally { await file.close(); }
}
