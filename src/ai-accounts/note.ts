// 실행에 적어 둔 «고른 계정과 까닭»(pick.AccountNote)을 사람이 볼 모양으로(#6745). 계정의 id · 이메일은 싣지 않는다 — 누구의 어느 AI 인지와 왜인지만.
import { sameLogin, type Account, type PassedCode, type Provider, type Why } from "./choose.js";
import type { AccountNote } from "./pick.js";

interface Seen { kind: Account["kind"]; provider: Provider; /** 주인의 이름. 주인이 없는 계정(워크스페이스에 바로 등록한 것 · API 키)이면 null. */ owner_name: string | null; name: string | null }
export interface NoteView extends Seen { why: Why; /** 앞 차례였지만 쓰지 못한 것 — 로그인한 적이 없는 것은 뺀다(차례에 없던 것과 같다). */ passed: Array<Seen & { code: PassedCode; until: string | null }> }

export interface NoteNames { owner(a: Account): string | null; name(a: Account): string | null }
export function noteView(raw: unknown, who: NoteNames): NoteView | null {
  const n = raw as AccountNote | null;
  if (!n || typeof n !== "object" || !n.account?.kind) return null;
  const seen = (a: Account): Seen => ({ kind: a.kind, provider: a.provider, owner_name: a.kind === "login" ? who.owner(a) : null, name: who.name(a) });
  return { ...seen(n.account), why: n.why, passed: (n.passed ?? []).filter((p) => p.code !== "none").map((p) => ({ ...seen(p.account), code: p.code, until: p.until ? new Date(p.until).toISOString() : null })) };
}
/** 적어 둔 것들에 나오는 계정의 주인과 이름을 한 번에 읽는다. */
export async function noteNames(notes: readonly unknown[]): Promise<NoteNames> {
  const [{ itemsPool, q }, store, { getMember }] = await Promise.all([import("../db/client.js"), import("./store.js"), import("../org/store/members.js")]);
  const all = (notes as Array<AccountNote | null>).flatMap((n) => (n?.account ? [n.account, ...(n.passed ?? []).map((p) => p.account)] : [])).filter((a) => a.kind === "login");
  const rows = all.length ? (await q(itemsPool, `SELECT kind, provider, id, owner_member AS owner, name FROM org_ai_account WHERE id = ANY($1::text[])`, [[...new Set(all.map((a) => a.id))]]).catch((e) => { if (store.missingTable(e)) return []; throw e; })) as unknown as Array<Account & { owner: string | null; name: string | null }> : [];
  const row = (a: Account) => rows.find((r) => sameLogin(r, a)), names = new Map<string, string>();
  for (const id of new Set(all.map((a) => row(a)?.owner ?? a.id))) { const m = await getMember(id); if (m) names.set(id, String((m.use_nickname && m.nickname) || m.display_name || m.id)); }
  return { owner: (a) => names.get(row(a)?.owner ?? a.id) ?? null, name: (a) => row(a)?.name ?? null };
}
