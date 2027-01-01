// #702 전역 실행취소(Cmd+Z) — org_content_audit(before/after 스냅샷)를 단일 소스로 '내 마지막 웹 변경'을 되돌린다.
//  아키텍처: 프론트 243곳 뮤테이션을 개별 배선하지 않고, 이미 모든 콘텐츠 쓰기가 남기는 감사 스냅샷을 역적용.
//  - 대상: actor=나 AND channel='web'(내가 UI 에서 한 액션) AND 아래 핸들러 행렬이 아는 (entity, op)만.
//  - 되돌리기 = '그 시점 상태(before)를 다시 쓴다' — 기존 스토어 fn 을 그대로 호출하므로 감사·외부푸시(ClickUp)·
//    임베딩 등 부수효과가 정상 경로와 동일하게 따라간다(리버트 행 자체도 감사에 남아 투명).
//  - 재실행(redo) = 같은 감사 행의 after 를 다시 쓴다(reapply). 프론트가 탭 세션에서 undo/redo 스택을 관리.
//  - 리버트 ctx.source='undo' → channel='unknown' 이라 픽커(channel='web')에서 자연 제외 — Z 연타가 자기 리버트를
//    다시 되돌리며 핑퐁하지 않고 그 다음 옛 작업으로 걸어간다.
//  한계(v1): 태그·체크리스트·댓글·시간추적·커스텀필드값·정렬(reorder)은 비감사라 대상 아님.
//    (#1563 해소) knowledge link_category 는 교체(replace) 시맨틱이라 이전 카테고리가 스냅샷에 없어 제외돼
//    있었으나, 스토어가 교체 직전 매핑을 before 에 싣게 되면서 되돌릴 수 있게 됐다(행렬에 추가).
import { z } from "zod";
import { HttpError } from "./rest-util.js";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import type { WriteCtx } from "../v6/content-audit.js";
import { listContentAudit, type ContentAuditRow } from "../org/store.js";
import { anyInjectedDoc } from "../org/store/sections.js";
import { isAdmin } from "./principal.js";
import { permits } from "../auth/permissions.js";
import { INJECTED_DOC_ADMIN_ONLY } from "./knowledge/shared.js";
import {
  updateProject, updateProjectStatus, setProjectFolder, restoreProject, deleteProject, deleteTaskNode,
  updateTask, updateTaskStatus, setProjectMembers, setProjectRepos,
  linkProjectKnowledge, unlinkProjectKnowledge, linkProjectEdge, unlinkProjectEdge,
} from "../v6/project-store.js";
import {
  upsertKnowledge, restoreKnowledge, deleteKnowledge, setKnowledgeLifecycle, setKnowledgeWiki, setKnowledgeSearchable,
  setKnowledgePropsUi, moveKnowledge, linkKnowledgeCategory, unlinkKnowledgeCategory,
  linkKnowledge, unlinkKnowledge, linkKnowledgeSource, unlinkKnowledgeSource,
} from "../v6/knowledge-store.js";
import { updateCategory, setCategoryView, restoreCategory, deleteCategory } from "../v6/category-store.js";
import { updateProjectList } from "../v6/list-store.js";
import { updateProjectFolder } from "../v6/folder-store.js";

type Dir = "before" | "after";
type Row = ContentAuditRow;
const rec = (v: unknown): Record<string, any> => (v && typeof v === "object" ? (v as Record<string, any>) : {});

// ── 핸들러 행렬 — apply(row, dir): '그 방향의 상태를 다시 쓴다'. dir='before'=실행취소, 'after'=다시실행. ──
//  각 항목은 검증된 감사 페이로드 형태에만 의존한다(모르는 op 는 행렬에 없음 = 픽커가 건너뜀).
type UndoCtx = CapabilityCtx & WriteCtx;
type Apply = (row: Row, dir: Dir, ctx: UndoCtx) => Promise<void>;

// 프로젝트 행 스냅샷(전체 행)에서 update 계열이 만지는 편집 필드만 뽑는다 — 미변경 필드도 같은 값 재기록(no-op).
const projPatch = (s: Record<string, any>) => ({
  name: s.name, description: s.description ?? null, priority: s.priority ?? null,
  assignee: s.assignee ?? null, start_date: s.start_date ?? null, due_date: s.due_date ?? null,
});
const isTaskLevel = (s: Record<string, any>) => s.level === "task" || s.level === "subtask";

const UNDO_REASON = "라이블리에서 직전 변경을 실행 취소했습니다";

const PROJECT_OPS: Record<string, Apply> = {
  set_status: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    const id = Number(r.entity_key);
    // 되돌리기로 다시 닫히면 외부 PM 에 닫힘 근거 코멘트가 나간다 — 까닭이 비지 않게 적어 둔다.
    const why = { ...ctx, reason: UNDO_REASON };
    if (isTaskLevel(s)) await updateTaskStatus(id, String(s.status), why);
    else await updateProjectStatus(id, String(s.status), why, s.status_raw ?? null);
  },
  update: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    const id = Number(r.entity_key);
    if (isTaskLevel(s)) await updateTask(id, { ...projPatch(s), status: s.status }, { ...ctx, reason: UNDO_REASON });
    else await updateProject(id, projPatch(s), ctx);
  },
  set_folder: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    if (s.folder == null) throw new Error("이 폴더 경로 변경은 되돌릴 수 없습니다(이전 경로 없음)");
    await setProjectFolder(Number(r.entity_key), String(s.folder), ctx);
  },
  delete: async (r, d, ctx) => {
    if (d === "before") await restoreProject(rec(r.before), ctx);
    else if (isTaskLevel(rec(r.before))) await deleteTaskNode(Number(r.entity_key), ctx);
    else await deleteProject(Number(r.entity_key), ctx);
  },
  insert: async (r, d, ctx) => {
    if (d === "after") await restoreProject(rec(r.after), ctx);
    else if (isTaskLevel(rec(r.after))) await deleteTaskNode(Number(r.entity_key), ctx);
    else await deleteProject(Number(r.entity_key), ctx);
  },
  restore: async (r, d, ctx) => {
    if (d === "after") await restoreProject(rec(r.after), ctx);
    else if (isTaskLevel(rec(r.after))) await deleteTaskNode(Number(r.entity_key), ctx);
    else await deleteProject(Number(r.entity_key), ctx);
  },
  set_members: async (r, d, ctx) => {
    const ids = (d === "before" ? r.before : r.after);
    if (!Array.isArray(ids)) throw new Error("팀원 스냅샷 형식이 달라 되돌릴 수 없습니다");
    await setProjectMembers(Number(r.entity_key), ids.map(String), ctx);
  },
  set_repos: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    await setProjectRepos(Number(r.entity_key), Array.isArray(s.repos) ? s.repos.map(String) : [], ctx);
  },
  link_knowledge: async (r, d, ctx) => {
    const t = rec(r.after ?? r.before);
    if (d === "before") await unlinkProjectKnowledge(Number(r.entity_key), String(t.name), String(t.relation), ctx);
    else await linkProjectKnowledge(Number(r.entity_key), String(t.name), String(t.relation), ctx);
  },
  unlink_knowledge: async (r, d, ctx) => {
    const t = rec(r.before ?? r.after);
    if (d === "before") await linkProjectKnowledge(Number(r.entity_key), String(t.name), String(t.relation), ctx);
    else await unlinkProjectKnowledge(Number(r.entity_key), String(t.name), String(t.relation), ctx);
  },
  link_project: async (r, d, ctx) => {
    const t = rec(r.after ?? r.before);
    if (d === "before") await unlinkProjectEdge(Number(r.entity_key), Number(t.to), String(t.relation), ctx);
    else await linkProjectEdge(Number(r.entity_key), Number(t.to), String(t.relation), ctx);
  },
  unlink_project: async (r, d, ctx) => {
    const t = rec(r.before ?? r.after);
    if (d === "before") await linkProjectEdge(Number(r.entity_key), Number(t.to), String(t.relation), ctx);
    else await unlinkProjectEdge(Number(r.entity_key), Number(t.to), String(t.relation), ctx);
  },
};

// 지식 행 스냅샷 → upsertKnowledge 입력(본문·메타 재기록; 카테고리는 미전송=보존, lifecycle 은 update 경로에서 불변).
//  export(#1546): 지식 이력 패널의 '이 버전으로 되돌리기'가 같은 매핑을 쓴다 — 스냅샷을 upsert 입력으로 옮기는
//  규칙이 두 벌이면 한쪽만 facet 을 빠뜨려도 조용히 그 필드가 지워진다(is_wiki·type 유실이 그 사고).
export const knowledgeUpsertInput = (s: Record<string, any>) => ({
  name: String(s.name), title: s.title ?? undefined, body_md: String(s.body_md ?? ""),
  injection: s.injection ?? undefined, provenance: s.provenance ?? undefined,
  //  supersedes — 칸이 있으면 null 도 그대로(비움). ?? undefined 로 바꾸면 «보존» 이 돼 되돌리기로 값을 지울 수 없다.
  supersedes: "supersedes" in s ? s.supersedes : undefined, summary: s.summary ?? null, sort: s.sort ?? undefined,
  is_wiki: s.is_wiki ?? undefined, type: s.type ?? undefined, is_folder: s.is_folder ?? undefined,
  parent_name: s.parent_name ?? null, confidence: s.confidence ?? undefined, source: s.source ?? undefined,
  // #5169 — 이 칸이 생기기 전 스냅샷엔 없다(undefined = 지금 값 보존 — resolveUpsertFacets).
  searchable: typeof s.searchable === "boolean" ? s.searchable : undefined,
});

const KNOWLEDGE_OPS: Record<string, Apply> = {
  update: async (r, d, ctx) => { await upsertKnowledge(knowledgeUpsertInput(rec(d === "before" ? r.before : r.after)), ctx); },
  set_lifecycle: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    //  스냅샷의 후속으로 다시 전환한다 — 그 사이 후속이 지워졌거나 active 가 아니면 400 을 그대로 낸다(포인터 없이 되살리지 않는다).
    const supersededBy = s.lifecycle === "superseded" && "superseded_by" in s ? (s.superseded_by as string | null) : undefined;
    //  스냅샷 자체가 포인터 없는 superseded 면(이 칸 이전·배포 중 옛 버전이 만든 옛 행 — 칸이 없는 옛 스냅샷 포함) 그 상태 그대로
    //   포인터 없이 되살린다. 막으면 옛 행을 보관하거나 후속을 붙인 전환을 되돌릴 길이 없다(400). 칸이 없는 스냅샷에 지금 포인터가
    //   있으면 종전처럼 그 포인터를 둔다(supersededBy=undefined 는 «지금 포인터 유지»).
    const allowNoPointer = s.lifecycle === "superseded" && !s.superseded_by;
    await setKnowledgeLifecycle(String(r.entity_key), String(s.lifecycle), ctx, { supersededBy, allowNoPointer });
  },
  set_wiki: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    await setKnowledgeWiki(String(r.entity_key), !!s.is_wiki, ctx);
  },
  set_searchable: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    await setKnowledgeSearchable(String(r.entity_key), s.searchable !== false, ctx);   // #5169 — 칸 없는 옛 스냅샷은 기본값(검색 대상)
  },
  set_props_ui: async (r, d, ctx) => {
    // 전체 교체 — 스냅샷에 없는 키는 null(제거)로 명시해 병합 시맨틱에서도 정확 복원.
    const ui = rec(rec(d === "before" ? r.before : r.after).props_ui);
    await setKnowledgePropsUi(String(r.entity_key), {
      show: (ui.show as string[] | undefined) ?? null, hide: (ui.hide as string[] | undefined) ?? null,
      full_width: (ui.full_width as boolean | undefined) ?? null,
      icon: (ui.icon as string | undefined) ?? null, cover: (ui.cover as string | undefined) ?? null,
    }, ctx);
  },
  move: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    await moveKnowledge(String(r.entity_key), s.parent_name ?? null, typeof s.sort === "number" ? s.sort : undefined, ctx);
  },
  delete: async (r, d, ctx) => {
    if (d === "before") await restoreKnowledge(rec(r.before), ctx);
    else await deleteKnowledge(String(r.entity_key), ctx);
  },
  insert: async (r, d, ctx) => {
    if (d === "after") await restoreKnowledge(rec(r.after), ctx);
    else await deleteKnowledge(String(r.entity_key), ctx);
  },
  restore: async (r, d, ctx) => {
    if (d === "after") await restoreKnowledge(rec(r.after), ctx);
    else await deleteKnowledge(String(r.entity_key), ctx);
  },
  unlink_category: async (r, d, ctx) => {
    const t = rec(r.before ?? r.after);
    if (d === "before") await linkKnowledgeCategory(String(r.entity_key), Number(t.category_id), "confirmed", ctx);
    else await unlinkKnowledgeCategory(String(r.entity_key), Number(t.category_id), ctx);
  },
  link_knowledge: async (r, d, ctx) => {
    const t = rec(r.after ?? r.before);
    if (d === "before") await unlinkKnowledge(String(r.entity_key), String(t.to_name), String(t.relation), ctx);
    else await linkKnowledge(String(r.entity_key), String(t.to_name), String(t.relation), ctx);
  },
  unlink_knowledge: async (r, d, ctx) => {
    const t = rec(r.before ?? r.after);
    if (d === "before") await linkKnowledge(String(r.entity_key), String(t.to_name), String(t.relation), ctx);
    else await unlinkKnowledge(String(r.entity_key), String(t.to_name), String(t.relation), ctx);
  },
  //  #4824 — 되돌리기가 연결을 되살릴 때는 «지금 보는 사람이 줄면 거절» 을 받지 않는다(allowNarrow): 원래 있던 연결이고,
  //   그 연결의 내용은 이미 지식에 들어 있다. 거절하면 잠긴 자료의 내용이 넓게 남는다 — 좁히는 쪽이 맞다.
  link_source: async (r, d, ctx) => {
    const t = rec(r.after ?? r.before);
    if (d === "before") await unlinkKnowledgeSource(String(r.entity_key), Number(t.source_id), String(t.relation), ctx);
    else await linkKnowledgeSource(String(r.entity_key), Number(t.source_id), String(t.relation), ctx, { allowNarrow: true, viewer: undefined });   // 되돌리기 — 알림을 답에 안 싣는다
  },
  unlink_source: async (r, d, ctx) => {
    const t = rec(r.before ?? r.after);
    if (d === "before") await linkKnowledgeSource(String(r.entity_key), Number(t.source_id), String(t.relation), ctx, { allowNarrow: true, viewer: undefined });   // 되돌리기 — 알림을 답에 안 싣는다
    else await unlinkKnowledgeSource(String(r.entity_key), Number(t.source_id), String(t.relation), ctx);
  },
  // link_category(#1563) — 스토어가 교체 직전 매핑을 before 에 실으면서 되돌릴 수 있게 됐다.
  //  한쪽이 비면(before=null: 그 전엔 분류가 없었다 / after 는 항상 있다) 반대편 분류를 떼는 것이 그 방향의 복원이다.
  //  ⚠ #1563 배포 **이전**에 쌓인 행은 before 가 정보 부재로 null 이라, 그걸 되돌리면 '이전 분류로 복원'이
  //   아니라 '분류 해제'가 된다. 파괴적이진 않지만(미분류 인박스로 가고 다시 붙일 수 있다) 구분할 방법이 없다.
  link_category: async (r, d, ctx) => {
    const target = rec(d === "before" ? r.before : r.after);
    const other = rec(d === "before" ? r.after : r.before);
    if (target.category_id != null) {
      await linkKnowledgeCategory(String(r.entity_key), Number(target.category_id), String(target.state ?? "confirmed"), ctx);
    } else if (other.category_id != null) {
      await unlinkKnowledgeCategory(String(r.entity_key), Number(other.category_id), ctx);
    }
  },
};

const CATEGORY_OPS: Record<string, Apply> = {
  update: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    await updateCategory(Number(s.id), {
      name: s.name ?? undefined, description: s.description ?? undefined,
      should: s.should ?? undefined, cross_cutting: s.cross_cutting ?? undefined,
    }, ctx);
  },
  set_view: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    await setCategoryView(Number(s.id), { view_mode: s.view_mode ?? undefined, entry_name: s.entry_name ?? null }, ctx);
  },
  delete: async (r, d, ctx) => {
    if (d === "before") await restoreCategory(rec(r.before), ctx);
    else await deleteCategory(Number(rec(r.before).id), ctx);
  },
};

const LIST_OPS: Record<string, Apply> = {
  update: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    await updateProjectList(Number(r.entity_key), { name: s.name, color: s.color ?? null, sort: s.sort }, ctx);
  },
};

const FOLDER_OPS: Record<string, Apply> = {
  update: async (r, d, ctx) => {
    const s = rec(d === "before" ? r.before : r.after);
    await updateProjectFolder(Number(r.entity_key), { name: s.name, color: s.color ?? null, sort: s.sort }, ctx);
  },
};

const MATRIX: Record<string, Record<string, Apply>> = {
  project: PROJECT_OPS, knowledge: KNOWLEDGE_OPS, category: CATEGORY_OPS,
  project_list: LIST_OPS, project_folder: FOLDER_OPS,
};

// ── 한국어 라벨 — 토스트에 '무엇을 되돌렸나'를 사람이 읽게. ──
const OP_LABEL: Record<string, string> = {
  set_status: "상태 변경", update: "수정", set_folder: "폴더 경로 변경", delete: "삭제", insert: "생성",
  restore: "복원", set_members: "팀원 변경", set_repos: "레포 연결 변경",
  link_knowledge: "지식 연결", unlink_knowledge: "지식 연결 해제", link_project: "프로젝트 연결",
  unlink_project: "프로젝트 연결 해제", set_lifecycle: "수명 상태 변경", set_wiki: "WIKI 핀 토글", set_searchable: "검색 제외 토글",
  set_props_ui: "속성 표시 설정", move: "이동", unlink_category: "카테고리 해제",
  link_source: "자료 연결", unlink_source: "자료 연결 해제", set_view: "보기 설정",
};
function entityLabel(r: Row): string {
  if (r.entity === "knowledge") return "지식";
  if (r.entity === "category") return "카테고리";
  if (r.entity === "project_list") return "리스트";
  if (r.entity === "project_folder") return "폴더";
  const lv = rec(r.before).level ?? rec(r.after).level;
  return lv === "task" || lv === "subtask" ? "작업" : "프로젝트";
}
function rowLabel(r: Row): string {
  const b = rec(r.before), a = rec(r.after);
  const name = b.name ?? a.name ?? b.title ?? a.title ?? r.entity_key ?? "";
  return `${entityLabel(r)} '${String(name).slice(0, 40)}' ${OP_LABEL[r.op] ?? r.op}`;
}

function applier(r: Row): Apply | undefined {
  return MATRIX[r.entity]?.[r.op];
}
// 카테고리 되돌리기는 context 권한(content_restore 와 동일 정합) — 없으면 그 행은 건너뛴다.
function scopeOk(r: Row, user: LivelyUser): boolean {
  if (r.entity !== "category") return true;
  //  #5799 — 새 권한이 실린 주체에게는 분류체계도 «맥락» 이다(trash.ts 의 카테고리 복원과 같은 판정).
  return permits(user, "context", { perm: "content", level: "write" });
}

// #5801 — 세션 주입 문구(injection='always' 행)에 닿는 되돌리기 · 다시 실행은 관리자만. 이 op 은 감사 스냅샷을 스토어에 바로
//  다시 쓰므로 지식 쓰기 게이트(knowledge/shared.ts)를 지나지 않는다. 두 가지를 본다: ① 지금 그 이름의 행이 주입 문구인가
//  ② 다시 쓸 스냅샷이 주입 문구였나(지운 주입 문구를 되살리거나, 일반 지식을 주입 문구로 바꿔 쓰는 길 — 격리 리뷰 B1 · B2).
//  구성원이 권한을 좁히기 전에 남긴 편집 기록이 그 재료가 된다.
async function touchesInjectedDoc(r: Row): Promise<boolean> {
  if (r.entity !== "knowledge") return false;
  if (rec(r.before).injection === "always" || rec(r.after).injection === "always") return true;
  return anyInjectedDoc([String(r.entity_key ?? "")]);
}

const contentUndo: Capability = {
  name: "content_undo",
  title: "실행 취소(Cmd+Z)",
  description:
    "내(현재 사용자)가 웹 UI 에서 한 마지막 콘텐츠 변경을 감사 스냅샷(org_content_audit before)으로 되돌린다. " +
    "skip=이 탭에서 이미 되돌린 감사 id 목록(그 다음 옛 작업으로 진행), reapply=특정 감사 행의 after 재적용(다시 실행). " +
    "대상: knowledge/project/category/list/folder 의 감사되는 op. ⚠ 사람(웹) 전용.",
  scope: "memory",
  input: {
    skip: z.array(z.number().int().positive()).max(200).optional(),
    reapply: z.number().int().positive().optional(),
  },
  expose: {
    mcp: false,
    rest: [{ method: "POST", paths: ["/api/ui/undo"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const skip = Array.isArray(b.skip) ? b.skip.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200) : [];
        const reapply = b.reapply != null ? Number(b.reapply) : undefined;
        if (reapply != null && (!Number.isInteger(reapply) || reapply <= 0)) throw new HttpError(400, "reapply 는 감사 id(양의 정수)");
        return { skip, reapply };
      } }],
  },
  handler: async (input: any, user: LivelyUser, ctx?: CapabilityCtx) => {
    if (ctx?.source === "mcp") throw new HttpError(403, "실행 취소는 사람(웹)만 가능합니다");
    const me = ctx?.actor ?? user?.userId ?? null;
    if (!me) throw new HttpError(401, "인증 필요");
    // channel 'unknown' → 픽커(channel=web)에서 리버트 행 자연 제외. 되돌리기도 사람이 바꾼 것이라 구독한 업무에 알린다(origin).
    const writeCtx: UndoCtx = { ...ctx, actor: me, source: "undo", origin: { user } };

    // ── 다시 실행(redo) — 프론트가 기억하는 '방금 되돌린 원본 감사 행'의 after 를 재적용. ──
    if (input.reapply != null) {
      // listContentAudit 에 id 단건 조회가 없어 내 최근 웹 작업에서 찾는다 — 감사 행은 append-only(불변)라 안전.
      //  ⚠ pg 드라이버가 bigint id 를 문자열로 반환 — Number 정규화 없이 === 비교하면 영원히 미스.
      const { rows: cand } = await listContentAudit({ actor: me, channel: "web", limit: 500 });
      const row = cand.find((x) => Number(x.id) === Number(input.reapply));
      if (!row) throw new HttpError(404, "다시 실행할 작업을 찾지 못했습니다(내 웹 작업 최근 500건 밖이거나 남의 작업)");
      const fn = applier(row);
      if (!fn || !scopeOk(row, user)) throw new HttpError(400, "이 작업은 다시 실행을 지원하지 않습니다");
      if (!isAdmin(user) && await touchesInjectedDoc(row)) throw new HttpError(403, INJECTED_DOC_ADMIN_ONLY);
      await fn(row, "after", writeCtx);
      return { ok: true, redone: { id: Number(row.id), entity: row.entity, key: row.entity_key, op: row.op, label: rowLabel(row) } };
    }

    // ── 실행 취소 — 내 최근 웹 변경(최신순)에서 첫 '되돌릴 수 있는' 행을 찾아 before 재적용. ──
    const skip = new Set<number>(((input.skip ?? []) as number[]).map(Number));
    const { rows } = await listContentAudit({ actor: me, channel: "web", limit: 100 });
    for (const row of rows) {
      if (skip.has(Number(row.id))) continue; // ⚠ pg bigint → 문자열: Number 정규화 필수
      if (row.source === "undo") continue; // 이중 안전망(채널 필터가 이미 제외)
      const fn = applier(row);
      if (!fn || !scopeOk(row, user)) continue;
      if (!isAdmin(user) && await touchesInjectedDoc(row)) continue;   // 권한 밖 작업은 건너뛰고 그다음 옛 작업으로(scopeOk 와 같은 규칙)
      await fn(row, "before", writeCtx);
      return { ok: true, undone: { id: Number(row.id), entity: row.entity, key: row.entity_key, op: row.op, label: rowLabel(row) } };
    }
    throw new HttpError(404, "되돌릴 내 작업이 없습니다");
  },
};

export const undoCapabilities: Capability[] = [contentUndo];
