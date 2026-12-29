// 암호 관리 — 계정에 붙인 사람 이름. 순수 규칙(화면 없이 잰다 — scripts/vault-sites.test.mjs).
//  원준 2026-12-28 «사람들 이름 좀 붙일 수 있고 … 아바타». 구성원이면 member:<id> 로 담아 얼굴과 이름을 프로필에서 그때그때 읽는다
//   (이름 글자를 복사해 두면 프로필이 바뀔 때 낡는다). 구성원이 아닌 사람 · «회사 공용» 같은 말은 name:<글자> 로 담는다.
//  서버(server/plan.ts normalizePeople)가 같은 꼴만 받는다.

export type PersonRef = { kind: 'member'; id: string } | { kind: 'name'; name: string };
export const MAX_PEOPLE = 8;
export const MAX_NAME = 40;

export function parsePerson(v: string): PersonRef | null {
  if (v.startsWith('member:') && v.length > 7) return { kind: 'member', id: v.slice(7) };
  if (v.startsWith('name:') && v.length > 5) return { kind: 'name', name: v.slice(5) };
  return null;
}

/** 입력한 글자를 붙일 값으로 — 구성원 한 사람의 이름과 똑같으면 그 사람이다(그래야 얼굴이 나온다). 같은 이름이 둘이면 고르게 두고 글자로 붙이지 않는다. */
export function personFromText(text: string, members: ReadonlyArray<{ id: string; name: string }>): { value: string | null; why?: 'empty' | 'twins' } {
  const t = text.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  if (!t) return { value: null, why: 'empty' };
  const same = members.filter((m) => m.name.trim().toLowerCase() === t.toLowerCase());
  if (same.length === 1) return { value: `member:${same[0].id}` };
  if (same.length > 1) return { value: null, why: 'twins' };
  return { value: `name:${t}` };
}

/** 켜고 끄기 — 이미 붙어 있으면 뗀다. 가득 찼으면 그대로. */
export function togglePerson(list: readonly string[], v: string): string[] {
  if (list.includes(v)) return list.filter((x) => x !== v);
  return list.length >= MAX_PEOPLE ? [...list] : [...list, v];
}
