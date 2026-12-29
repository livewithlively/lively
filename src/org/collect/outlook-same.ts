// (#6921) 같은 아웃룩 메일인가 — 저장 단계만 쓴다(직접 수집 러너의 묶음에는 들어가지 않는다 — outlook-parse 와 따로 둔 까닭).
import type { RawItem } from "../../items/store.js";
import { redactString } from "../ingest/redact.js";

/** 같은 메일인지 견주는 칸 — 저장된 자료와 같은 가림(redactString)을 거친 값이다. */
export interface MailMark { id: string; mid: string; from: string; title: string; at: number }
export function mailMark(it: Pick<RawItem, "provenance" | "title" | "occurred_at" | "actor" | "fields">): MailMark {
  const mid = (it.fields as Record<string, unknown> | undefined)?.internetMessageId;
  return {
    id: it.provenance.external_id, mid: redactString(String(mid ?? "")), from: redactString(it.actor?.email ?? "").toLowerCase(),
    title: redactString(it.title ?? ""), at: Date.parse(it.occurred_at ?? ""),
  };
}

/** 나에게 보낸 메일의 두 통(보낸 편지함 · 받은 편지함)은 시각이 조금 다르다. */
const SELF_COPY_MS = 120_000;
/** internetMessageId 는 **보내는 쪽이 정하는 값**이라 그것만으로 같은 메일로 보지 않는다 — 보낸 사람 · 제목 · 받은 시각(초)까지 같아야 한다. */
function sameMail(a: MailMark, b: MailMark, mailbox: string): boolean {
  if (!a.mid || !a.from || a.mid !== b.mid || a.from !== b.from || a.title !== b.title) return false;
  const gap = Math.abs(a.at - b.at);
  return gap < 1000 || (a.from === mailbox && gap <= SELF_COPY_MS);
}

/** 한 판의 메일들 → 저장된 같은 메일(stored)의 좌표를 쓰고, 판 안에서 같은 메일은 한 통으로. 나머지는 제 id 그대로다. */
export function settleMailIds<T extends RawItem>(items: readonly T[], stored: readonly MailMark[], mailbox: string): T[] {
  const known = [...stored];
  const out = new Map<string, T>();
  for (const it of items) {
    const m = mailMark(it);
    const id = known.some((k) => k.id === m.id) ? m.id : known.find((k) => sameMail(k, m, mailbox))?.id ?? m.id;
    if (id === m.id) known.push(m);
    if (!out.has(id)) out.set(id, { ...it, provenance: { ...it.provenance, external_id: id } });
  }
  return [...out.values()];
}
