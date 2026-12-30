// 옛 주소와 도구는 그대로 유지하고, 각 앱이 등록한 복구 범위와 복원 절차를 호출한다.
//  scope='memory'(공유 평면). 복원은 ⚠ 사람(웹)만 — 에이전트(MCP)는 403(파괴/되돌리기는 사람 큐레이션).
import { z } from "zod";
import { HttpError } from "./rest-util.js";
import type { Capability } from "./types.js";
import { listDeleted, countDeleted, getDeleteSnapshot, purgeDeleted, isDeletedNow, previewOf, deletedTaskRootId, TRASH_ENTITIES, type DeletedRow, type TrashEntity } from "../v6/trash-store.js";
import { auditOrgContent } from "../v6/content-audit.js";
import { canSeeSource, countTrashedFileSources } from "../v6/source-store.js";
import { deletionImpact, recoveries, recoveryPreview } from "../apps/recovery.js";
import { withPointerMask } from "./knowledge/shared.js";

import { canSeeKnowledge, canSeeProjectRow, canSeeProjectRowVis, projectVisFor, type ProjectVis, type Viewer } from "../v6/visibility.js";
import { isAdmin } from "./principal.js";
import { permits } from "../auth/permissions.js";
import { INJECTED_DOC_ADMIN_ONLY } from "./knowledge/shared.js";
import { personalRootMember } from "../ingest/local-file-core.js";   // 순수 — 목록(source_trash_list)과 같은 «내 개인 폴더» 판정

const ENTITIES = TRASH_ENTITIES;   // knowledge · project · category · source(#3778) — 목록·복원·미리보기·파기가 같은 집합을 본다
const entityOf = (raw: unknown, allowed: readonly string[] = ENTITIES): string => {
  const entity = String(raw ?? "");
  if (!allowed.includes(entity)) throw new HttpError(400, `entity 는 ${allowed.join("|")}`);
  return entity;
};

// 삭제 스냅샷의 공개범위 판정 — 지식은 스냅샷의 visibility 로, 프로젝트는 스냅샷의 list_id 로.
//  ⚠ 인자를 `any[]` 로 두지 마라 — 처음 이 게이트는 스토어가 돌려주지 않는 필드(`before`·`entity_key`)를
//  읽어 **전체가 no-op** 이었다(모든 판정이 undefined 로 떨어져 전부 통과). `DeletedRow[]` 로 받으면
//  같은 실수가 컴파일 에러가 된다.
async function filterVisibleDeleted(entries: DeletedRow[], viewer: Viewer): Promise<DeletedRow[]> {
  if (viewer === null || !entries?.length) return entries;
  const pv = await projectVisFor(viewer);
  const memo = new Map<string, Promise<number | null> | Promise<boolean>>();
  const out: DeletedRow[] = [];
  for (const e of entries) {
    if (e.entity === "knowledge" || e.entity === "source") {
      // 삭제된 지식·자료는 본체 행이 없어 canSee* 가 판정할 근거를 잃는다 → 스냅샷의 visibility 로 본다(grant 는 CASCADE 로 이미 없다).
      if (e.visibility === "members") continue;
      out.push(e); continue;
    }
    if (e.entity === "project") {
      if (!(await deletedProjectRowVisible(e, pv, memo))) continue;
      out.push(e); continue;
    }
    out.push(e);   // 카테고리 — 조직 공용 분류축이라 종전대로(콘텐츠 본문이 아니다)
  }
  return out;
}

/**
 * 지운 project 테이블 행(프로젝트 · 태스크 · 서브태스크)의 스냅샷이 이 뷰어에게 보이나 — 목록 · 복원 · 미리보기 · 완전 삭제가
 *  함께 쓰는 **한 판정**이다(개수는 trash-store.countDeleted 가 같은 조건을 SQL 로 센다).
 *   · 프로젝트 행 — 제 스냅샷의 list_id 와 비공개(초안 · 초대제) 여부로. 지운 비공개 프로젝트는 만든 사람에게만
 *     (팀원 행은 삭제와 함께 사라져 근거가 없다 — #5522 · #5598).
 *   · 태스크 · 서브태스크 행(#5598) — 제 스냅샷에는 list_id · draft · invite_only 가 없다(늘 비어 있다). 그대로 판정하면
 *     **남의 닫힌 프로젝트에서 지운 태스크의 제목이 전원의 휴지통에 서고, 아무나 되살릴 수 있다.** 그래서 뿌리 프로젝트
 *     (살아 있는 행)를 찾아 그 프로젝트를 볼 수 있는 사람에게만 보인다. 뿌리를 못 찾으면(뿌리도 지워졌다 · 부모 태스크가
 *     함께 지워졌다) 그 태스크를 만든 사람에게만 — 모르면 닫는다.
 */
async function deletedProjectRowVisible(
  s: Pick<DeletedRow, "level" | "parent_id" | "list_id" | "draft" | "invite_only" | "created_by">, pv: ProjectVis,
  /** 한 목록 안에서 같은 부모 · 같은 뿌리를 다시 묻지 않게(태스크 수백 건이 한 프로젝트에서 지워져 있는 것이 보통이다). */
  memo?: Map<string, Promise<number | null> | Promise<boolean>>,
): Promise<boolean> {
  if (pv.lists === null && pv.privateViewer === null) return true;   // 필터 없음(특권 · 축 꺼짐 · 전체 긴급 열람)
  if (s.level === "task" || s.level === "subtask") {
    const once = <T>(key: string, make: () => Promise<T>): Promise<T> => {
      if (!memo) return make();
      let p = memo.get(key) as Promise<T> | undefined;
      if (!p) { p = make(); memo.set(key, p as never); }
      return p;
    };
    const rootId = await once(`root:${s.level}:${s.parent_id}`, () => deletedTaskRootId(s.level, s.parent_id));
    if (rootId === null) return pv.privateViewer !== null && s.created_by === pv.privateViewer;
    return once(`see:${rootId}`, () => canSeeProjectRowVis(rootId, pv));
  }
  if (s.list_id != null && pv.lists && !pv.lists.has(s.list_id)) return false;
  if ((s.draft || s.invite_only) && pv.privateViewer !== null && s.created_by !== pv.privateViewer) return false;
  return true;
}

// 복원 게이트 — 목록(filterVisibleDeleted)과 **같은 근거**를 쓴다. 목록에서 숨긴 것을 복원으로 꺼낼 수
//  있으면 그 숨김은 장식이다. 여기선 스냅샷 전문을 이미 손에 들고 있으므로 그걸 그대로 본다.
export async function canRestore(before: Record<string, unknown>, entity: string, viewer: Viewer): Promise<boolean> {
  if (viewer === null) return true;   // 특권(내부·긴급 열람)
  if (entity === "knowledge" || entity === "source") return before.visibility !== "members";
  if (entity === "project") {
    return deletedProjectRowVisible({
      level: (before.level as string | null) ?? null,
      parent_id: before.parent_id == null ? null : Number(before.parent_id),
      list_id: before.list_id == null ? null : Number(before.list_id),
      draft: before.draft === true, invite_only: before.invite_only === true,
      created_by: (before.created_by as string | null) ?? null,
    }, await projectVisFor(viewer));
  }
  return true;   // 카테고리 — 조직 공용 분류축
}

const deleteImpact: Capability = {
  name:"content_delete_impact",
  title:"삭제 영향 확인",
  description:"현재 항목을 지우면 함께 지워지거나 연결이 풀리는 항목의 종류와 개수를 확인한다.",
  scope:"memory",
  input:{entity_type:z.enum(ENTITIES),entity_key:z.string().min(1)},
  expose:{mcp:true,rest:[{method:"GET",paths:["/api/ui/deleted/impact"],parse:req=>({
    entity_type:entityOf(req.query?.entity_type),entity_key:String(req.query?.entity_key??""),
  })}]},
  handler:async(input:any,_user:any,ctx:any)=>{
    const entity=entityOf(input.entity_type) as TrashEntity;
    const key=String(input.entity_key??"");
    if(!key || (entity!=="knowledge" && (!/^[1-9][0-9]*$/.test(key) || Number(key)>2147483647)))
      throw new HttpError(400,"삭제할 항목을 선택해 주세요.");
    const viewer:Viewer=ctx?.viewer??null;
    const visible=entity==="knowledge" ? await canSeeKnowledge(key,viewer)
      : entity==="project" ? await canSeeProjectRow(Number(key),viewer)
      : entity==="source" ? await canSeeSource(Number(key),viewer) : true;
    if(!visible) throw new HttpError(404,"삭제할 항목을 찾을 수 없습니다.");
    return deletionImpact(entity,key);
  },
};

const deletedList: Capability = {
  name: "deleted_list",
  title: "삭제됨(휴지통)",
  description:
    "삭제된 항목(지식/프로젝트/카테고리/자료)을 최신 삭제순으로 조회한다 — 감사로그(org_content_audit) 기반으로 " +
    "각 항목의 마지막 작업이 'delete' 인 것만(이후 복원/재생성된 건 제외). entity 로 한 종류만 볼 수 있다. 복원은 content_restore.",
  scope: "memory",
  input: {
    limit: z.number().int().min(1).max(500).optional(),
    offset: z.number().int().min(0).optional().describe("페이지 오프셋(기본 0) — 최신 삭제 N건 너머 옛 항목 순회(#709)"),
    entity: z.enum(ENTITIES).optional().describe("이 종류만(knowledge|project|category|source). 생략하면 전부"),
    include_mirrors: z.boolean().optional().describe("수집해 온 자료(슬랙·깃허브 등 원본이 밖에 있는 것)의 삭제 스냅샷도 싣는다. 기본 false — 다시 수집되고 되살리면 충돌하는 줄이라 휴지통에 세우지 않는다"),
  },
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/deleted"],
      parse: (req) => ({
        limit: req.query?.limit ? Number(req.query.limit) : undefined,
        offset: req.query?.offset ? Number(req.query.offset) : undefined,
        entity: req.query?.entity ? entityOf(req.query.entity) : undefined,
        include_mirrors: String(req.query?.include_mirrors ?? "") === "1" || String(req.query?.include_mirrors ?? "") === "true" ? true : undefined,
      }) }],
  },
  handler: async (input: any, user: any, ctx: any) => {
    const entries = await listDeleted(input.limit, input.offset, (input.entity as TrashEntity | undefined) ?? null, !!input.include_mirrors);
    // 휴지통 항목은 **삭제 시점의 전문 스냅샷**(before)을 그대로 들고 있다(#1291) — 잠긴 리스트의 프로젝트나
    //  대상 제한 지식이 여기로 새면, 지우기만 하면 누구나 읽을 수 있게 된다.
    //  스냅샷만으로 공개범위를 판정할 수 없는 항목(카테고리 등 컨테이너가 없는 것)은 **비특권에게 숨긴다** —
    //  근거가 없을 땐 닫는 쪽이 안전하다. admin(특권)은 종전대로 전부 본다(복원은 관리 행위다).
    // v2: admin 도 우회하지 않는다. 다만 휴지통은 '무엇이 지워졌나'를 아는 게 운영의 핵심이라
    //  admin 에겐 **행은 보이되 스냅샷 본문을 지운 형태**로 준다(메타만). 내용이 필요하면 긴급 열람.
    const visible = await filterVisibleDeleted(entries, ctx?.viewer ?? null);
    if (!isAdmin(user)) return { entries: visible };
    const shownKeys = new Set(visible.map((e) => `${e.entity}:${e.key}`));
    const withMeta = entries.map((e) => shownKeys.has(`${e.entity}:${e.key}`)
      ? e
      : { ...e, locked: true, note: "공개범위 제한 — 복원·열람은 긴급 열람으로만" });
    return { entries: withMeta };
  },
};

// 개수만(#3778) — 사이드바 「휴지통 N」이 자료·지식·옛 길로 지운 프로젝트까지 세게 한다. 종전 배지는 화면이 이미 아는 것
//  (통째로 버린 프로젝트 + 따로 버린 세션)만 세어, 지식 43건이 든 휴지통이 «0» 으로 보였다. 목록과 같은 게이트로 센다:
//  볼 수 없는 것은 개수로도 말하지 않는다(잠긴 줄은 화면도 세우지 않는다 — apps/builtin/trash/ui/tabs.ts).
const trashCounts: Capability = {
  name: "trash_counts",
  title: "휴지통 개수",
  description: "휴지통에 든 것의 개수 — 지식·프로젝트(옛 길로 지운 것)·자료(본문만 남은 것)·파일(보관 중). 목록(deleted_list·source_trash_list)과 같은 공개범위로 센다. 화면 배지용.",
  scope: "memory",
  input: {},
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/deleted/counts"], parse: () => ({}) }] },
  handler: async (_input: any, _user: any, ctx: any) => {
    const viewer: Viewer = ctx?.viewer ?? null;
    const pv = viewer === null ? null : await projectVisFor(viewer);
    const [c, files] = await Promise.all([
      countDeleted({ gate: viewer !== null, visibleListIds: pv?.lists ? [...pv.lists] : null, privateViewer: pv?.privateViewer ?? null }),
      countTrashedFileSources(ctx?.viewer, undefined, personalRootMember(_user ?? {})),
    ]);
    return { ...c, files };
  },
};

const contentRestore: Capability = {
  name: "content_restore",
  title: "삭제 복원",
  description:
    "삭제된 항목을 감사 스냅샷(마지막 delete 의 before)으로 재적재한다. entity=knowledge|project|category|source, " +
    "key=name(지식)|key(분류)|id(프로젝트/자료). 본문과 함께 보관된 과업·댓글·분류·인용 관계도 복원한다. " +
    "연결 기록이 없는 이전 삭제분은 본문만 복구한다. 새 항목과 충돌하면 전체를 취소한다. " +
    "⚠ 사람이 정한다 — AI 가 스스로 부르면 403. 에이전트가 메신저의 1:1 대화에서 부르면 부탁한 사람에게 확인 단추가 가고, 정해 둔 업무에서 부르면 책임자의 판정함에 남는다. 허락하면 되살아난다. 카테고리 복원은 context 권한이 필요하다.",
  scope: "memory",
  input: { entity: z.enum(ENTITIES), key: z.string().min(1) },
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/deleted/restore"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const entity = entityOf(b.entity);
        const key = String(b.key ?? "").trim();
        if (!key) throw new HttpError(400, "key 가 필요합니다");
        return { entity, key };
      } }],
  },
  handler: async (input: any, user: any, ctx: any) => {
    // 비가역 큐레이션 — 에이전트(MCP) 금지. deny pattern 은 domain_delete 와 동형. 본인이 확인한 호출(#6666)은 사람이 정한 것이다.
    if (ctx?.source === "mcp" && !ctx.confirmed) {
      throw new HttpError(403, "복원은 사람(웹)만 가능합니다 — 에이전트는 거부됩니다(큐레이션)");
    }
    // 카테고리는 context scope 자원 — memory 만으론 복원 불가(엔티티별 권한 정합).
    //  #5799 — 새 권한이 실린 주체에게는 분류체계도 «맥락» 이라 이 기능의 관문(맥락 고치기)과 같은 판정이 된다.
    if (input.entity === "category" && !permits(user, "context", { perm: "content", level: "write" })) {
      throw new HttpError(403, "카테고리 복원은 context 권한이 필요합니다");
    }
    const before = await getDeleteSnapshot(input.entity, input.key);
    if (!before) throw new HttpError(404, `복원할 삭제 스냅샷이 없습니다(entity=${input.entity}, key=${input.key})`);
    // #1291 — **삭제는 잠금을 푸는 문이 아니다.** 게이트가 없으면 "지우고 되살리기"가 세탁 경로가 된다:
    //  잠긴 지식을 복원하면 응답에 body_md 가 실려 오고, grant 테이블은 CASCADE 로 이미 비었으므로
    //  복원된 행은 DDL 기본값(open)으로 되살아난다. 목록에서 안 보이는 것을 복원할 수는 없어야 한다.
    if (!(await canRestore(before, input.entity, ctx?.viewer ?? null))) {
      throw new HttpError(404, `복원할 삭제 스냅샷이 없습니다(entity=${input.entity}, key=${input.key})`);
    }
    // #5801 — 지운 세션 주입 문구를 되살리면 다시 모든 AI 세션에 주입된다. 저장 · 삭제와 같은 문(관리자)을 지난다.
    if (input.entity === "knowledge" && (before as Record<string, unknown>).injection === "always" && !isAdmin(user)) {
      throw new HttpError(403, INJECTED_DOC_ADMIN_ONLY);
    }
    const writeCtx = { actor: ctx?.actor ?? user?.userId ?? null, source: ctx?.source ?? "web" };
    const item = await recoveries[input.entity as TrashEntity].restore(before,writeCtx);
    return { restored: true, entity: input.entity, key: input.key, item };
  },
};

// ── 미리보기(#3778) — 휴지통에서 «지우기 전에 내용을 본다»(지식 읽기 칸·자료 본문 머리). ──
//  복원과 **같은 게이트**를 지난다: 볼 수 없는 것은 되살릴 수도, 읽을 수도 없다. 목록(deleted_list)이 본문을 안 싣는 이유(#1291)가
//  여기서 뒤집히지 않게 — 한 건씩, 게이트 뒤에서만, 상한을 두고 준다. 화면 전용(MCP 비노출): 에이전트가 지운 글을 훑는 길을 열지 않는다.
const contentSnapshot: Capability = {
  name: "content_snapshot",
  title: "삭제 항목 미리보기",
  description: "휴지통(삭제됨) 항목 한 건의 제목·본문 머리를 돌려준다(복원과 같은 공개범위 게이트). 화면 전용.",
  scope: "memory",
  input: { entity: z.enum(ENTITIES), key: z.string().min(1) },
  expose: {
    mcp: false,
    rest: [{ method: "GET", paths: ["/api/ui/deleted/snapshot"],
      parse: (req) => {
        const key = String(req.query?.key ?? "").trim();
        if (!key) throw new HttpError(400, "key 가 필요합니다");
        return { entity: entityOf(req.query?.entity), key };
      } }],
  },
  handler: async (input: any, _user: any, ctx: any) => {
    //  이중 잠금 — MCP 표면엔 세우지 않지만(mcp:false), 복원·파기와 같은 문을 핸들러에도 건다(한쪽이 풀려도 다른 쪽이 막는다).
    if (ctx?.source === "mcp") throw new HttpError(403, "삭제 항목 미리보기는 사람(웹)만 가능합니다");
    const before = await getDeleteSnapshot(input.entity, input.key);
    if (!before || !(await canRestore(before, input.entity, ctx?.viewer ?? null)) || !(await isDeletedNow(input.entity, input.key))) {
      throw new HttpError(404, `휴지통에 없는 항목입니다(entity=${input.entity}, key=${input.key})`);
    }
    const recovery = await recoveryPreview(input.entity, input.key, before);
    return { preview: { ...previewOf(input.entity, input.key, before),...recovery } };
  },
};

// ── 완전 삭제(파기, #3778 ← #1851 에서 한 번 만들었다가 되돌린 것) — 휴지통 항목의 본문 스냅샷을 비운다(행은 남는다). 되돌릴 수 없다. ──
//  권한은 **복원할 수 있는 사람만**(canRestore 와 같은 근거 — 볼 수 없는 것을 지울 수도 없어야 한다). 에이전트(MCP) 금지. admin 특권 없음.
//  ⚠ 자식(프로젝트의 태스크 등)은 삭제 때 CASCADE 로 스냅샷 없이 사라졌으므로 여기서 비울 것이 없다(#1850 F3 — 남은 결함).
//  카테고리는 대상이 아니다 — 조직 공용 분류축의 파기는 이 화면의 일이 아니다.
const PURGE_ENTITIES = ["knowledge", "project", "source"] as const;
const contentPurge: Capability = {
  name: "content_purge",
  title: "삭제 항목 완전 삭제(파기)",
  description:
    "휴지통(삭제됨)에 있는 지식/프로젝트/자료의 감사 스냅샷 본문을 비워 되돌릴 수 없게 한다(행은 남아 '누가 언제 파기했나'만 남는다). " +
    "entity=knowledge|project|source, key=name(지식)|id(프로젝트·자료). 지금 삭제 상태가 아니면 409. ⚠ 사람(웹)만 — 에이전트(MCP)는 403.",
  scope: "memory",
  input: { entity: z.enum(PURGE_ENTITIES), key: z.string().min(1) },
  expose: {
    mcp: false,   // 화면 전용 — 파기 도구를 에이전트 표면에 세우지 않는다(핸들러의 403 은 REST 를 mcp 채널로 부르는 경우의 이중 잠금)
    rest: [{ method: "POST", paths: ["/api/ui/deleted/purge"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const key = String(b.key ?? "").trim();
        if (!key) throw new HttpError(400, "key 가 필요합니다");
        return { entity: entityOf(b.entity, PURGE_ENTITIES), key };
      } }],
  },
  handler: async (input: any, user: any, ctx: any) => {
    if (ctx?.source === "mcp") throw new HttpError(403, "완전 삭제는 사람(웹)만 가능합니다 — 에이전트는 거부됩니다");
    const before = await getDeleteSnapshot(input.entity, input.key);
    if (!before || !(await canRestore(before, input.entity, ctx?.viewer ?? null))) {
      throw new HttpError(404, `휴지통에 없는 항목입니다(entity=${input.entity}, key=${input.key})`);
    }
    if (!(await isDeletedNow(input.entity, input.key))) throw new HttpError(409, "지금 삭제 상태가 아닙니다 — 살아 있는 항목은 먼저 지워야 완전히 지울 수 있어요");
    // #5801 — 지운 세션 주입 문구의 스냅샷을 비우면 관리자가 되살릴 길과 이력이 사라진다. 복원과 같은 문(관리자).
    if (input.entity === "knowledge" && (before as Record<string, unknown>).injection === "always" && !isAdmin(user)) {
      throw new HttpError(403, INJECTED_DOC_ADMIN_ONLY);
    }
    const scrubbed = await purgeDeleted(input.entity, input.key);
    await auditOrgContent(input.entity, input.key, "purge", null, { scrubbed_rows: scrubbed },
      { actor: ctx?.actor ?? user?.userId ?? null, source: ctx?.source ?? "web" });
    return { purged: true, entity: input.entity, key: input.key, scrubbed_rows: scrubbed };
  },
};

export const trashCapabilities: Capability[] = [deletedList, trashCounts, deleteImpact, ...withPointerMask([contentRestore], "item"), contentSnapshot, contentPurge];
