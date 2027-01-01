// 개인용 채널 목록은 사용자가 확인한 이름·공개 범위·채널의 조합으로만 쓴다.
import type { UnitRow } from "./unit-store.js";
import type { CollectProvider } from "./run-provider.js";

export type Room = { id: number; name: string; private: boolean; instance: string; ref: string };
export function eligibleRoom(u: { ref: string; kind?: string | null; name?: string | null }) {
  return (u.kind === "channel" || u.kind === "private_channel") && /^[CG][A-Z0-9]{6,}$/.test(u.ref) &&
    !!u.name?.trim() && !/^#?liv-[a-f0-9]{8}$/i.test(u.name.trim());
}

export function roomChoices(rows: UnitRow[], member: string, provider: CollectProvider, since: Date): Room[] {
  return rows.filter(u =>
    u.app === "slack" && u.route === "member_ai" && u.state !== "excluded" && eligibleRoom(u) &&
    (u.visibility !== "me" || u.owner_member === member) &&
    u.members.some(m => m.member_id === member && m.verified && m.active && m.ai &&
      m.seen_via.includes(provider) && Date.parse(m.seen_at) >= since.getTime()))
    .map(u => ({ id: u.id, name: u.name!, private: u.kind === "private_channel", instance: u.instance, ref: u.ref }));
}

export function validSelection(input: unknown, shown: Room[], current: Room[]): input is number[] {
  if (!Array.isArray(input) || !input.length || input.length > shown.length || new Set(input).size !== input.length) return false;
  const before = new Map(shown.map(x => [x.id, x])), now = new Map(current.map(x => [x.id, x]));
  return input.every(id => {
    const a = before.get(id), b = now.get(id);
    return Number.isSafeInteger(id) && id > 0 && a && b && a.ref === b.ref && a.instance === b.instance &&
      a.name === b.name && a.private === b.private;
  });
}

/** 두 AI에서 같은 채널을 확인해도 지금 동의한 계정만 배정한다. */
export function personalCandidates(u: UnitRow, provider: CollectProvider): UnitRow {
  return { ...u, members: u.members.map(m => ({ ...m,
    ai: m.ai && m.seen_via.includes(provider) && m.member_id === u.owner_member && u.visibility === "me" && m.verified,
    seen_via: m.seen_via.filter(p => p === provider),
  })) };
}
