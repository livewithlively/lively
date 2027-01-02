// [식별자]로 명시한 경우만 바로 지정한다. 자연어는 원문 그대로 대화 에이전트가 읽는다.
import { itemsPool } from "../../db/client.js";

type Agent = { key: string };
export type Assignment = { key: string; text: string } | { problem: string } | null;

export function namedAgent(raw: string, bot: string | null, agents: Agent[]): Assignment {
  const leading = raw.trim().match(/^<@([A-Z0-9]+)(?:\|[^>]*)?>[\s,:]*/);
  const text = (leading && leading[1] === bot ? raw.trim().slice(leading[0].length) : raw.trim()).normalize("NFC");
  const bracket = text.match(/^\[([^\]\n]{1,100})\](?=\s|[:,]|$)/);
  if (!bracket) return null;
  const key = bracket[1]!.toLowerCase();
  const a = agents.find(a => a.key.toLowerCase() === key);
  if (!a) return { problem: "그 에이전트를 찾지 못했어요. [에이전트 식별자] 뒤에 요청을 적어 주세요." };
  const rest = text.slice(bracket[0].length).replace(/^[\s,:]+/, "");
  return rest ? { key: a.key, text: rest } : { problem: "에이전트 이름 뒤에 맡길 일을 적어 주세요." };
}

export async function assignSlack(bot: string | null, raw: string, prior: { install: string; key: string; thread: string; sender: string; member: string } | null): Promise<Assignment> {
  const rows = raw.includes("[") ? (await itemsPool.query("SELECT key FROM agent")).rows : [];
  const picked = namedAgent(raw, bot, rows);
  if (picked || !prior) return picked;
  // 같은 스레드에서 같은 구성원이 이어 말할 때만, 실제로 권한 확인을 마친 마지막 담당자에게 다시 요청한다. 지명하지 않은 요청이었으면 지금의 기본 담당이 맡는다.
  const last = await itemsPool.query(`SELECT CASE WHEN r.asked_agent IS NOT NULL THEN r.agent->>'key' END AS key FROM org_messenger_run m
    JOIN org_agent_conversation c ON c.installation_id=m.installation_id AND c.conversation_key=m.conversation_key
    JOIN org_agent_run r ON r.conversation_id=c.id AND m.run_id='r'||r.id
    WHERE m.installation_id=$1 AND m.conversation_key=$2 AND m.thread=$3 AND m.requester=$4 AND r.requester_member=$5
    ORDER BY m.id DESC LIMIT 1`, [prior.install, prior.key, prior.thread, prior.sender, prior.member]);
  const key = last.rows[0]?.key;
  return key ? { key, text: raw } : null;
}
