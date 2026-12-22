// 이름을 바꿔도 같은 얼굴을 쓴다. 외부로 이름·식별자나 사진을 보내지 않고 PNG를 만든다.
import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import { registryModeActive } from "../../org/tenancy/state.js";
import { itemsPool } from "../../db/client.js";

const colors = [0x166f83, 0xb44527, 0x7152bf, 0x167654, 0xc13873, 0x3852b9, 0xb6660c, 0x805334, 0x2466ad, 0x97458c];
export function agentAvatar(key: string): string {
  const seed = createHash("sha256").update(key).digest();
  const bg = colors[seed[0]! % colors.length]!, accent = [0xffda70, 0x8df0cb, 0xf4adff, 0xffad83][seed[1]! % 4]!;
  const ink = 0x152338, white = 0xfffbef;
  const wide = 32 + seed[2]! % 6, gap = 12 + seed[3]! % 6, r = 10 + seed[4]! % 14;
  const hat = seed[5]! % 3, eyes = seed[6]! % 3, smile = seed[7]! % 2;
  const png = new PNG({ width: 128, height: 128 });
  function pixel(x: number, y: number) {
    const box = (cx: number, cy: number, w: number, h: number, radius: number) =>
      Math.max(0, Math.abs(x-cx)-w+radius)**2 + Math.max(0, Math.abs(y-cy)-h+radius)**2 <= radius**2;
    if (box(0, 130, 40, 28, 24)) return box(0, 109, 16, 7, 6) ? accent : white;
    if (box(0, 69, wide, 30, r)) {
      if (!box(0, 68, wide-6, 20, Math.min(r, 16))) return white;
      const dx = x-gap;
      if (eyes === 0 ? box(gap, 65, 4, 7, 4) :
          eyes === 1 ? dx*dx+(y-65)**2 <= 31 : Math.abs(dx) <= 6 && Math.abs(y-62-Math.abs(dx)*0.8)<3) return accent;
      if (x < 7 && Math.abs(y-(smile ? 78-x*x/12 : 77)) < 2) return white;
      return ink;
    }
    if (box(wide+2, 70, 6, 12, 5)) return accent;
    if (hat === 0 && (x*x + (y-24)**2 <= 49 || (x <= 2 && y > 24 && y <= 39))) return accent;
    if (hat === 1 && box(10, 35, 10, 11, 9)) return accent;
    if (hat === 2 && y > 24 && y < 53 && Math.abs(x-22) < (y-24)*0.6) return accent;
    return bg;
  }
  for (let i = 0; i < 128*128; i++) {
    const c = pixel(Math.abs((i % 128)-63.5), Math.floor(i/128));
    png.data.writeUInt32BE(c * 256 + 255, 4*i);
  }
  return "data:image/png;base64," + PNG.sync.write(png).toString("base64");
}

// 수동 사진과 별도로 지정한 이니셜·색은 보존한다. 생성 중 업로드한 사진도 덮지 않는다.
export async function fillAgentAvatar(key: string, member: string) {
  await itemsPool.query(`UPDATE org_member SET avatar=$2, version=version+1, updated_at=now()
    WHERE id=$1 AND kind='agent' AND nullif(avatar,'') IS NULL AND avatar_char IS NULL AND avatar_color IS NULL
      AND EXISTS (SELECT 1 FROM agent WHERE key=$3 AND member_id=$1 AND ($4::boolean OR agent.tenant_id=org_member.tenant_id))`, [member, agentAvatar(key), key, registryModeActive()]);
}
