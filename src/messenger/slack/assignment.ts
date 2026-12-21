// 슬랙에서 리브를 부른 뒤 글 첫머리에 지정한 담당자만 읽는다. 사용자 멘션, 링크, 인용, 앞 대화는 이름으로 풀지 않는다.
import { itemsPool } from "../../db/client.js";

type Agent = { key: string; name: string; is_default: boolean };
export type Assignment = { key: string; text: string } | { problem: string } | null;

export function namedAgent(raw: string, bot: string | null, agents: Agent[]): Assignment {
  const leading = raw.trim().match(/^<@([A-Z0-9]+)(?:\|[^>]*)?>[\s,:]*/);
  const text = (leading && leading[1] === bot ? raw.trim().slice(leading[0].length) : raw.trim()).normalize("NFC");
  if (!text || /^[<>`]/.test(text)) return null;
  const bracket = text.match(/^\[([^\]\n]{1,100})\](?=\s|[:,]|$)/);
  const hits: { key: string; rest: string; length: number }[] = [];
  for (const a of agents) {
    for (const name of [a.key, a.name, ...(a.is_default ? ["리브", "liv"] : [])]) {
      const alias = name.trim().normalize("NFC");
      if (!alias || /[<>\n]/.test(alias)) continue;
      const head = bracket ? bracket[1]! : text.slice(0, alias.length);
      if (head.toLowerCase() !== alias.toLowerCase()) continue;
      const rest = text.slice(bracket ? bracket[0].length : head.length);
      const delim = rest.match(/^(?:(?:에게|한테|님께|에게서|아|야)(?=[\s,:]|$))?[\s,:]+/);
      if (!delim && rest) continue;
      hits.push({ key: a.key, rest: rest.slice(delim?.[0].length ?? 0).trim(), length: head.length });
    }
  }
  hits.sort((a, b) => b.length - a.length);
  const hit = hits[0];
  if (!hit) return bracket ? { problem: "그 에이전트를 찾지 못했어요. 등록된 에이전트 이름이나 식별자를 적어 주세요." } : null;
  if (hits.some(h => h.length === hit.length && h.key !== hit.key)) return { problem: "이름이 같은 에이전트가 있어요. [에이전트 식별자] 뒤에 요청을 적어 주세요." };
  if (!hit.rest) return { problem: "에이전트 이름 뒤에 맡길 일을 적어 주세요." };
  return { key: hit.key, text: hit.rest };
}

export async function assignSlack(bot: string | null, raw: string, prior: { install: string; key: string; thread: string; sender: string; member: string } | null): Promise<Assignment> {
  const rows = await itemsPool.query(`SELECT a.key, a.name, d.id IS NOT NULL AS is_default FROM agent a
    LEFT JOIN agent_default d ON d.agent_id=a.id AND d.id=1`);
  const picked = namedAgent(raw, bot, rows.rows as Agent[]);
  if (picked || !prior) return picked;
  // 같은 스레드에서 같은 구성원이 이어 말할 때만, 실제로 권한 확인을 마친 마지막 담당자에게 다시 요청한다.
  const last = await itemsPool.query(`SELECT r.agent->>'key' AS key FROM org_messenger_run m
    JOIN org_agent_conversation c ON c.installation_id=m.installation_id AND c.conversation_key=m.conversation_key
    JOIN org_agent_run r ON r.conversation_id=c.id AND m.run_id='r'||r.id
    WHERE m.installation_id=$1 AND m.conversation_key=$2 AND m.thread=$3 AND m.requester=$4 AND r.requester_member=$5
    ORDER BY m.id DESC LIMIT 1`, [prior.install, prior.key, prior.thread, prior.sender, prior.member]);
  const key = last.rows[0]?.key;
  return key ? { key, text: raw } : null;
}
