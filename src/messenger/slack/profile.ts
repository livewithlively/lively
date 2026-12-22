// 답한 에이전트의 워크스페이스 프로필. 슬랙에 구성원 주소나 인증 정보를 보내지 않는다.
import crypto from "node:crypto";
import type { RequestHandler } from "express";
import { currentWorkspaceId } from "../../agent-runtime/ports.js";
import { registryModeActive } from "../../org/tenancy/state.js";
import { itemsPool } from "../../db/client.js";
import { fileUrlKey } from "../../files/file-url-token.js";
import { gatewayUrl } from "../../gateway-url.js";
import type { ReplyProfile } from "../adapter.js";

const PHOTO_MS = 24 * 3600_000;
const path = "/api/messenger/agent-photo";
export const photoRoute = path + "/:run/:expires/:proof";

export function raster(data: unknown): { mime: string; bytes: Buffer } | null {
  if (typeof data !== "string" || data.length > 360_000) return null;
  const m = data.match(/^data:image\/(png|jpeg|webp);base64,([\w+/]+=*)$/);
  if (!m) return null;
  const bytes = Buffer.from(m[2]!, "base64");
  const magic = bytes.subarray(0, 12).toString("hex");
  const format = magic.startsWith("89504e470d0a1a0a") ? "png" : magic.startsWith("ffd8ff") ? "jpeg" : /^52494646.{8}57454250/.test(magic) ? "webp" : "";
  return format === m[1] ? { mime: "image/" + format, bytes } : null;
}

async function bound(run: string, installation?: string) {
  if (!/^r[1-9]\d{0,14}$/.test(run)) return null;
  // 실행 정책이 확정한 agent만 쓴다. 요청자의 계정이나 실행 신원(identity)은 사람일 수도 있다.
  const q = await itemsPool.query(`SELECT r.agent->>'name' AS name, a.id, m.avatar, d.id IS NOT NULL AS is_default
    FROM org_agent_run r JOIN org_agent_conversation c ON c.id=r.conversation_id
    JOIN org_messenger_run msg ON msg.run_id=$1 AND msg.installation_id=c.installation_id AND msg.conversation_key=c.conversation_key
    JOIN agent a ON a.key=r.agent->>'key'
    LEFT JOIN agent_default d ON d.id=1 AND d.agent_id=a.id
    LEFT JOIN org_member m ON m.id=a.member_id AND ($4::boolean OR m.tenant_id=a.tenant_id) AND m.kind='agent' AND m.state='active'
    WHERE r.id=$2 AND ($3::text IS NULL OR c.installation_id=$3)`, [run, run.slice(1), installation ?? null, registryModeActive()]);
  return q.rows[0] as { name: string; id: string; avatar: string | null; is_default: boolean } | undefined;
}

// 서명은 한 워크스페이스·실행·사진에만 유효하다. 사진이 바뀌면 이전 주소로 새 사진을 볼 수 없다.
function proof(key: Buffer, run: string, expires: number, id: string, bytes: Buffer): Buffer {
  return crypto.createHmac("sha256", key).update(JSON.stringify(["slack-agent-photo-v1", currentWorkspaceId(), run, expires, id])).update(bytes).digest();
}
export async function replyProfile(install: string, run: string): Promise<ReplyProfile | null> {
  const a = await bound(run, install);
  const name = a?.name?.replace(/[^\p{L}\p{M}\p{N} ._·-]/gu, "").trim().slice(0, 80);
  if (!a || !name) return null;
  const photo = raster(a.avatar);
  if (!photo && a.is_default && /^(리브|liv|리브 Liv)$/i.test(name)) return null;
  const key = photo && fileUrlKey();
  const base = key && await gatewayUrl().catch(() => null);
  if (!photo || !key || !base || !base.startsWith("https://")) return { name };
  const expires = Date.now() + PHOTO_MS;
  const sig = proof(key, run, expires, a.id, photo.bytes).toString("base64url");
  return { name, image: `${base.replace(/\/+$/, "")}${path}/${run}/${expires}/${sig}` };
}

export const agentPhoto: RequestHandler = async (req, res) => {
  const no = () => { res.status(404).end(); };
  const run = String(req.params.run), expires = Number(req.params.expires), sig = String(req.params.proof);
  const key = fileUrlKey();
  if (!key || !Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + PHOTO_MS || !/^[\w-]{43}$/.test(sig)) return no();
  try {
    const a = await bound(run);
    const photo = raster(a?.avatar);
    if (!a || !photo || !crypto.timingSafeEqual(proof(key, run, expires, a.id, photo.bytes), Buffer.from(sig, "base64url"))) return no();
    res.set({ "Content-Type": photo.mime, "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" }).send(photo.bytes);
  } catch { no(); }
};
