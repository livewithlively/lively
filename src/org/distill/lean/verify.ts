//  2단계가 낸 건을 서버가 다시 본다(#6126) — 순수. 시험 모드에서도 돈다(저장이 붙었을 때 거절될 건을 미리 보인다).
//
//  헤드리스 판에서는 knowledge_save 가 이 일을 했다(없는 대상 · 안 맞는 edit · 겹친 이름은 오류로 돌아가 모델이 고쳤다).
//   여기서는 모델이 저장을 부르지 않으므로 서버가 건마다 같은 것을 본다. 고쳐 받기(다시 묻기)는 «후보 밖 갱신 대상» 하나뿐이고
//   (run.ts), 나머지는 문제로 적어 둔다.
import { KNOWLEDGE_TYPES, type Stage2Item } from "./schema.js";

export type IssueCode =
  | "target_missing"        // append · edit · link_only 인데 대상 이름이 없다
  | "target_not_candidate"  // 대상이 후보 목록 밖이다(본문을 안 보고 갱신하려 했다)
  | "target_unknown"        // 그 이름의 지식이 없다
  | "edit_empty" | "edit_not_found" | "edit_ambiguous"
  | "body_empty" | "name_invalid" | "name_exists" | "title_empty" | "type_invalid" | "category_unknown"
  | "derived_from_empty" | "derived_from_outside";

export interface ItemIssue { code: IssueCode; message: string }

export interface VerifyCtx {
  /** 이 단위의 자료 id. */
  unitSourceIds: readonly number[];
  /** 2단계에 보여 준 후보 이름. */
  candidateNames: ReadonlySet<string>;
  /** 이름 → 본문 전문(후보 · 다시 물을 때 읽어 온 지식). 없는 지식이면 null, 아직 안 읽었으면 undefined. */
  bodyOf: (name: string) => string | null | undefined;
  /** 그 이름의 지식이 이미 있나(create 의 이름 겹침). */
  nameExists: (name: string) => boolean;
  /** 있는 카테고리 key. */
  categoryKeys: ReadonlySet<string>;
}

//  저장 경로의 이름 규칙(v6/knowledge-common.ts slugify)을 그대로 지나는 꼴 — 어긋나면 저장 때 이름이 바뀌어 [[링크]] 와 어긋난다.
const NAME_RE = /^[a-z0-9가-힣]+(?:-[a-z0-9가-힣]+)*$/;
const nameOk = (n: string): boolean => n.length >= 2 && n.length <= 64 && NAME_RE.test(n);

function countOf(hay: string, needle: string): number {
  if (!needle) return 0;
  let n = 0, i = 0;
  for (;;) { const j = hay.indexOf(needle, i); if (j < 0) return n; n++; i = j + needle.length; }
}

/** (순수) 건 하나의 문제 목록. 비어 있으면 저장할 수 있는 건이다. */
export function verifyItem(it: Stage2Item, c: VerifyCtx): ItemIssue[] {
  const out: ItemIssue[] = [];
  const push = (code: IssueCode, message: string): void => { out.push({ code, message }); };
  if (it.action === "skip") return out;

  const outside = it.derived_from.filter((id) => !c.unitSourceIds.includes(id));
  if (outside.length) push("derived_from_outside", `이 단위의 자료가 아닌 id: ${outside.join(",")}`);
  if (!it.derived_from.some((id) => c.unitSourceIds.includes(id))) push("derived_from_empty", "근거 자료 id 가 없다 — 저장하면 자료와 지식이 이어지지 않는다");

  if (it.action === "create") {
    if (!nameOk(it.name)) push("name_invalid", `name '${it.name}' 은 지식 이름 꼴이 아니다(영문 소문자 · 숫자 · 하이픈 · 64자 이내)`);
    else if (c.nameExists(it.name)) push("name_exists", `'${it.name}' 은 이미 있는 지식이다 — 새 지식이면 다른 name, 같은 주제면 갱신이어야 한다`);
    if (!it.title) push("title_empty", "제목이 비었다");
    if (!it.body_md.trim()) push("body_empty", "본문이 비었다");
    if (!KNOWLEDGE_TYPES.includes(it.type)) push("type_invalid", `type '${it.type}' 은 없는 유형이다`);
  } else {
    if (!it.target_name) { push("target_missing", "갱신 대상 이름이 없다"); return out; }
    const body = c.bodyOf(it.target_name);
    if (body === null) { push("target_unknown", `'${it.target_name}' 이라는 지식이 없다`); return out; }
    if (!c.candidateNames.has(it.target_name)) push("target_not_candidate", `'${it.target_name}' 은 후보로 준 지식이 아니다 — 본문을 보지 않고 갱신하려 했다`);
    if (it.action === "append" && !it.body_md.trim()) push("body_empty", "덧붙일 절이 비었다");
    if (it.action === "edit") {
      if (!it.edits.length) push("edit_empty", "고칠 곳(edits)이 없다");
      if (typeof body === "string") {
        for (const e of it.edits) {
          const n = countOf(body, e.old);
          if (n === 0) push("edit_not_found", `고칠 문장이 대상 본문에 없다: «${e.old.slice(0, 60)}»`);
          else if (n > 1) push("edit_ambiguous", `고칠 문장이 대상 본문에 ${n}번 있다: «${e.old.slice(0, 60)}»`);
        }
      }
    }
  }
  if (it.category && !c.categoryKeys.has(it.category)) push("category_unknown", `category '${it.category}' 는 없는 카테고리다`);
  return out;
}

/** (순수) 후보 밖 대상을 고른 건이 있나 — 있으면 그 이름들(다시 묻기의 재료). 없는 지식(target_unknown)은 다시 묻지 않는다. */
export function offCandidateTargets(items: readonly Stage2Item[], candidateNames: ReadonlySet<string>): string[] {
  const names = items.filter((it) => it.action !== "create" && it.action !== "skip" && it.target_name && !candidateNames.has(it.target_name)).map((it) => it.target_name);
  return [...new Set(names)];
}

/** (순수) 본문에 덧붙이거나 고친 뒤의 글 — 형식 판정에 넣을 «저장되면 이렇게 된다». edit 가 안 맞으면 원문 그대로다(문제는 verifyItem 이 적는다). */
export function applyDraft(it: Stage2Item, before: string): string {
  if (it.action === "append") return `${before.replace(/\s+$/, "")}\n\n${it.body_md.trim()}\n`;
  if (it.action === "edit") {
    let out = before;
    for (const e of it.edits) { if (countOf(out, e.old) === 1) out = out.replace(e.old, () => e.new); }
    return out;
  }
  return before;
}
