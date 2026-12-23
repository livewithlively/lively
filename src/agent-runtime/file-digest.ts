// #6686. 파일 하나의 길이와 지문. 노드 묶음에도 실리므로 다른 모듈을 끌어오지 않는다.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";

export interface FileDigest { bytes:number; sha256:string }

function valid(ok:unknown): asserts ok {
  if (!ok) throw Error("incomplete-transfer-artifact");
}

/**
 * 두 번 잰 것이 같은 볼륨인가. 윈도우에서는 견주지 않는다. libuv 1.49~1.50(Node 22.12~22.16, 23.1~23.11, 24.0~24.1)은 윈도우 11 24H2부터 있는 빠른 길로 경로를 잴 때
 * 구조체의 칸을 잘못 읽어, 볼륨 번호 대신 파일 번호의 윗부분을 준다. NTFS에서는 늘 0이고 ReFS에서는 다른 값일 수 있다. 연 파일로 잰 번호와 견주면 늘 다르다고
 * 나와 그 컴퓨터의 세션은 하나도 확정되지 않는다. 바뀐 파일은 파일 번호, 크기, 시각으로 가린다.
 */
export const sameVolume=(a:{dev:bigint|number},b:{dev:bigint|number},platform:string=process.platform):boolean=>platform==="win32" || a.dev===b.dev;

// 파일명 변경, 읽는 중 내용 변경, 링크를 통한 경계 이탈이 하나라도 있으면 전체를 보류한다.
export async function measureTransferFile(path:string):Promise<FileDigest> {
  const before=await lstat(path,{bigint:true});
  valid(before.isFile() && before.nlink===1n && before.size<=BigInt(Number.MAX_SAFE_INTEGER));
  const file=await open(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const same=(s:typeof before)=>s.isFile() && sameVolume(before,s) && before.ino===s.ino &&
      before.size===s.size && before.ctimeNs===s.ctimeNs && before.mtimeNs===s.mtimeNs;
    valid(same(await file.stat({bigint:true})));
    const hash=createHash("sha256");
    let bytes=0;
    for await (const b of file.createReadStream({autoClose:false})) {
      bytes+=b.length;
      valid(bytes<=Number(before.size));
      hash.update(b);
    }
    valid(bytes===Number(before.size) && same(await file.stat({bigint:true})) && same(await lstat(path,{bigint:true})));
    return {bytes,sha256:hash.digest("hex")};
  } finally { await file.close(); }
}
