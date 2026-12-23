// 우리 서버가 되묻는 것에 답한다(#6128) — 찾기, 읽기, 원본 파일, 저장 전 확인.
//  볼 수 없는 것과 없는 것은 같은 답이다. 보여 준 지식은 적어 둔다 — 고치고 잇는 것은 보여 준 지식에만 된다.
import { hybridSearchKnowledge, readSourceFile } from "../core.js";
import { LIMITS, type Answer, type Ask, type DocOut, type HitOut } from "./contract.js";
import { cards, problemsOf, type Scope } from "./documents.js";

async function search(queries: readonly string[], limit: number, b: Scope): Promise<HitOut[]> {
  //  감추거나 볼 수 없어 빠질 것을 생각해 넉넉히 찾는다. 찾을 말마다 번갈아 뽑는다 — 첫 말의 결과로만 채워지지 않게.
  const lists = await Promise.all(queries.map((q) => hybridSearchKnowledge(q, { limit: limit * 3 }, b.viewer)));
  const found = new Map<string, string>();
  for (let i = 0; i < limit * 3; i++) for (const l of lists) if (l[i] && !found.has(l[i].name)) found.set(l[i].name, l[i].snippet ?? "");
  const seen = await cards([...found.keys()], b);
  return [...found].filter(([name]) => seen.has(name)).slice(0, limit).map(([name, snippet]) => {
    const { title, type, category, updated } = seen.get(name)!;
    return { name, title, type, category, updated, snippet: snippet.slice(0, LIMITS.snippet) };
  });
}

async function read(names: readonly string[], b: Scope): Promise<DocOut[]> {
  const seen = await cards(names, b);
  let room: number = LIMITS.docs;
  return names.map((name) => {
    const c = seen.get(name);
    if (!c) return { name, missing: true };
    const body = c.body.slice(0, Math.min(LIMITS.doc, room)); room -= body.length;
    return { name, title: c.title, type: c.type, category: c.category, version: c.version, can: c.can, body, cut: body.length < c.body.length };
  });
}

export async function answer(asks: readonly Ask[], b: Scope): Promise<Answer[]> {
  const out: Answer[] = [];
  let room: number = LIMITS.files;
  for (const a of asks) {
    if (a.kind === "search") { const hits = await search(a.queries, a.limit, b); for (const h of hits) b.offered.add(h.name); out.push({ id: a.id, hits }); }
    else if (a.kind === "read") { const docs = await read(a.names, b); for (const d of docs) if (!("missing" in d)) b.offered.add(d.name); out.push({ id: a.id, docs }); }
    else if (a.kind === "check") { const checks = []; for (const it of a.items) checks.push({ problems: await problemsOf(it, b) }); out.push({ id: a.id, checks }); }
    else if (a.kind === "file") {
      const f = a.source === null ? null : await readSourceFile(a.source, { bytes: room, image: LIMITS.image });
      if (f) { room -= f.data.length; out.push({ id: a.id, file: { mime: f.mime, bytes: f.data.length, data: f.data.toString("base64") } }); } else out.push({ id: a.id, missing: true });
    } else out.push({ id: a.id, unsupported: true });
  }
  return out;
}
