// #6686. 파일 하나의 길이와 지문. 노드 묶음에도 실리므로 다른 모듈을 끌어오지 않는다.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";

export interface FileDigest { bytes:number; sha256:string }

function valid(ok:unknown): asserts ok {
  if (!ok) throw Error("incomplete-transfer-artifact");
}

/**
 * 두 번 잰 것이 같은 볼륨인가. 윈도우 11 24H2부터 일부 Node(libuv 1.49~1.50, 예: 22.12~22.17, 24.0)는 경로로 잰 볼륨 번호를 0으로 준다. 연 파일로 잰
 * 번호와 견주면 늘 다르다고 나와 그 컴퓨터의 세션은 하나도 확정되지 않는다. 0이면 모르는 것으로 보고 파일 번호, 크기, 시각으로 가린다.
 */
export const sameVolume=(a:{dev:bigint},b:{dev:bigint}):boolean=>a.dev===b.dev || a.dev===0n || b.dev===0n;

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
