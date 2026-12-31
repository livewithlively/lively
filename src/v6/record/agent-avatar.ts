// 이름을 바꿔도 같은 얼굴을 쓴다. 외부로 이름·식별자나 사진을 보내지 않고 PNG를 만든다.
import { dataStores } from "../../db/data-stores.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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

// 홈페이지 팀 대화의 프로필 원본(lvly-cloud web/team/index.html의 --liv-face)을 쓴다. 이름이나 key가 겹쳐도 agent_default로 지정된 한 명에게만 쓴다.
// 관리자가 기본 담당으로 고른 다른 에이전트는 자기 사진을 쓴다.
let livFace: string | undefined;
function homepageAvatar(): string {
  return livFace ??= "data:image/webp;base64," + readFileSync(new URL("../../../public/media/liv-avatar.webp", import.meta.url), "base64");
}

// 정기 점검에서는 이미 적용한 워크스페이스마다 사진을 다시 만들고 전송하지 않는다.
export async function refreshDefaultAvatar(key: string) {
  const { rows: [row] } = await itemsPool.query(`SELECT a.member_id
    FROM agent_default d JOIN agent a ON d.agent_id=a.id AND d.tenant_id=a.tenant_id
    JOIN org_member m ON a.member_id=m.id AND ($2::boolean OR a.tenant_id=m.tenant_id)
    WHERE d.id=1 AND d.source<>'chosen' AND a.key=$1 AND m.kind='agent' AND m.avatar_char IS NULL AND m.avatar_color IS NULL
      AND (nullif(m.avatar,'') IS NULL OR m.avatar LIKE 'data:image/png;base64,%')`, [key, registryModeActive()]);
  if (row) await fillAgentAvatar(key, row.member_id);
}

// 예전 자동 생성 사진과 빈 칸만 바꾼다. 사용자가 지정한 사진·이니셜·색은 쓰는 순간에 다시 확인한다.
export async function fillAgentAvatar(key: string, member: string) {
  await dataStores.identity(itemsPool).query(`UPDATE org_member m
    SET avatar=CASE WHEN d.id IS NOT NULL THEN $5 ELSE $2 END, version=m.version+1, updated_at=now()
    FROM agent a LEFT JOIN agent_default d ON d.id=1 AND d.source<>'chosen' AND d.agent_id=a.id AND d.tenant_id=a.tenant_id
    WHERE m.id=$1 AND a.key=$3 AND a.member_id=m.id AND ($4::boolean OR a.tenant_id=m.tenant_id)
      AND m.kind='agent' AND m.avatar_char IS NULL AND m.avatar_color IS NULL
      AND (nullif(m.avatar,'') IS NULL OR (d.id IS NOT NULL AND m.avatar=$2))`,
    [member, agentAvatar(key), key, registryModeActive(), homepageAvatar()]);
}
