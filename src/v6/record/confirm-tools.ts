// 본인에게 확인을 받고 하는 일(#6666) — 지우기 · 되살리기 · 누가 보는지 바꾸기. 본인과의 1:1 대화에서만 하고, 확인 하나로 그 일 하나를 한 번 한다.
//
//   누가 정하나   본인과의 1:1 이면 그 사람이 확인 단추로, 앞에 사람이 없는 실행(정기 업무 · 신호 · 깨우기 · 앱의 부탁)이면 책임자가 판정함에서(#6818). 뒤의 것은 통째로 되돌릴 수 있는 일이면 묻지 않는다(undo).
//   왜 묻나      사람의 AI 는 이런 일을 할 때 그 자리에서 사람이 확인한다. 메신저의 에이전트에게는 그 자리가 없다 — 확인 단추가 그 자리다.
//   무엇을 보이나  서버가 지금의 자료에서 읽은 이름과, 되돌릴 수 있는지 · 함께 일어나는 일이다. 에이전트가 적은 글은 싣지 않는다 — 읽은 글의 지시에 속았어도 사람은 실제로 일어날 일을 본다.
//   어디까지     지우기 · 되살리기 · 누가 보는지 바꾸기, 되돌릴 수 없는 설정과 앱의 일(confirm-settings). 볼 사람을 정해 둔 글(지우면 되살릴 수 없다)은 사람이 화면에서 한다.
//   무엇에 묶나   도구 × 입력 전부(key). 입력이 하나라도 다르면 다른 일이라 다시 묻는다.
//  여기는 «무엇을 묻나» 만 안다. 누가 언제 물을 수 있는지는 ceiling · run-gate, 저장은 access, 실제로 해도 되는지는 그 도구의 처리기가 정한다(여기서 미리 보는 것은 눌러도 안 될 일을 묻지 않으려는 것이다).
import crypto from "node:crypto";
import { itemsPool } from "../../db/client.js";
import type { LivelyUser } from "../../context.js";
import { activeMemberIdsAmong, getMember } from "../../org/store/members.js";
import { josa, nameText } from "./access-spec.js";
import { SETTINGS_HIDDEN, SETTINGS_ONLY } from "./confirm-settings.js";
import { inputMisfit } from "./tool-input.js";
import { axisOn } from "../visibility-axes.js";

export type ConfirmAct = "delete" | "restore" | "share";
/** 단추 글자 — 누르면 무엇이 일어나는지를 그대로 적는다. */
export const CONFIRM_LABEL: Readonly<Record<ConfirmAct, string>> = { delete: "지우기", restore: "되살리기", share: "바꾸기" };
export const CANCEL_LABEL = "취소", REFUSE_LABEL = "거절";

export interface ConfirmCard { /** 묻는 한 문장 */ title: string; /** 되돌릴 수 있는지 · 함께 일어나는 일 */ detail: string; /** 목록에 남는 이름 */ what: string; /** 글로 다 적지 못한 대상의 지문(어느 줄들인가) — 사람이 본 뒤에 달라졌는지 견준다 */ mark?: string }
export interface ConfirmNeed {
  /** 도구의 입력까지 묶은 열쇠 — 권한 요청의 «대상» 칸에 적힌다. */
  key: string;
  act: ConfirmAct;
  /** 묻는 일의 입력 — 책임자가 나중에 정하면 이대로 한다. */
  input: Args;
  /** 통째로 되돌릴 수 있는 일 — 앞에 사람이 없는 실행은 묻지 않고 한다. */
  undo: boolean;
  /** 지금의 자료로 카드를 쓴다. 할 수 없는 일이면 그 까닭(글)이다. as 는 이 일을 할 신원이다 — 그 신원에게 보이는 것만 적는다. */
  card: (as: LivelyUser) => Promise<ConfirmCard | string>;
}

export type Args = Record<string, unknown>;
export interface Rule {
  /** 이 입력이 확인을 받을 일인가. 이름은 «고치기» 인데 공개범위 칸이 함께 있는 도구는 그 칸이 있을 때만이다(아니면 null — 보통의 고치기다). */
  act: (a: Args) => ConfirmAct | null;
  /** 이 일에 함께 올 수 있는 칸 — 카드가 말하지 않는 것이 함께 바뀌지 않게 나머지는 받지 않는다. */
  keys: readonly string[];
  undo?: true;
  card: (a: Args, as: LivelyUser) => Promise<ConfirmCard | string>;
}

export const NOT_FOUND = "그 대상을 찾지 못했습니다";
const NOT_IN_TRASH = "휴지통에서 그 대상을 찾지 못했습니다";
/** 그 사람에게 보이지 않는(또는 없는) 대상이라는 답인가. */
export const unseen = (card: unknown): boolean => card === NOT_FOUND || card === NOT_IN_TRASH;
const row = async (sql: string, params: unknown[]): Promise<Record<string, unknown> | undefined> => (await itemsPool.query(sql, params)).rows[0] as Record<string, unknown> | undefined;
const num = (v: unknown): number => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const byId = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });
/** 사람 목록 — 겹친 것을 빼고 늘 같은 차례로. 차례가 달라도 같은 일이고, 카드의 글도 같아야 한다. */
const ids = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map((x) => String(x ?? "").trim()).filter(Boolean))].sort(byId) : []);
const join = (xs: ReadonlyArray<string | false | null | undefined>): string => xs.filter(Boolean).join(" ");
const eul = (label: string): string => `${label}${josa(label, "을", "를")}`;

/** 그 자료가 이 사람에게 보이면 이름표(«지식 «…»» · «프로젝트 «…»»), 아니면 null. */
async function seen(resource: string, as: Pick<LivelyUser, "userId">): Promise<string | null> {
  const r = await (await import("./access.js")).resourceSeenBy(resource, as.userId);
  return r.ok ? r.label : null;
}
const NAMES_MAX = 10;
/** 사람들의 이름 — 카드에서 누가 보게 되는지를 이름으로 읽게. 모르는 사람이 섞였으면 그 id 를 bad 로 돌려준다. */
async function people(list: readonly string[]): Promise<{ text: string; bad: string[] }> {
  const live = new Set(list.length ? await activeMemberIdsAmong([...list]) : []), here = [...list].filter((x) => live.has(x)).sort(byId), bad = list.filter((x) => !live.has(x));
  const names = await Promise.all(here.slice(0, NAMES_MAX).map(async (id) => { const m = await getMember(id); return nameText((m?.use_nickname && m.nickname) || m?.display_name || id, 40); }));
  const rest = here.length - names.length;
  return { text: `${names.join(", ")}${rest > 0 ? ` 외 ${rest}명` : ""}`, bad };
}
const unknownPeople = (bad: readonly string[]): string => `구성원이 아니거나 떠난 사람이 있습니다: ${bad.map((x) => nameText(x, 40)).join(", ")}. org_members 로 id 를 확인해 다시 부릅니다`;
/** 들어오는 사람 · 빠지는 사람을 말로. */
async function changes(prev: readonly string[], next: readonly string[]): Promise<{ text: string } | { why: string }> {
  const add = next.filter((x) => !prev.includes(x)), cut = prev.filter((x) => !next.includes(x));
  if (!add.length && !cut.length) return { why: "이미 그대로입니다. 바꿀 것이 없습니다" };
  const a = await people(add), c = await people(cut);
  if (a.bad.length) return { why: unknownPeople(a.bad) };
  const gone = c.bad.length ? `${c.text ? ", " : ""}떠난 구성원 ${c.bad.length}명` : "";
  return { text: join([add.length ? `넣는 사람: ${a.text}.` : "", cut.length ? `빼는 사람: ${c.text}${gone}.` : ""]) };
}

const LOCKED = "볼 사람을 정해 둔 글은 지우면 되살릴 수 없어 여기서 지우지 않습니다. 본인이 라이블리 화면에서 직접 지웁니다";

async function deleteKnowledgeCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const name = String(a.name ?? "").trim(), label = name ? await seen(`knowledge:${name}`, as) : null;
  const k = label ? await row(
    `SELECT visibility, injection, (SELECT count(*)::int FROM knowledge x WHERE x.superseded_by = k.name AND x.lifecycle = 'superseded') AS refs,
            (SELECT count(*)::int FROM knowledge c WHERE c.parent_name = k.name) AS kids FROM knowledge k WHERE k.name = $1`, [name]) : undefined;
  if (!label || !k) return NOT_FOUND;
  if (k.injection === "always") return "모든 세션에 늘 실리는 글이라 관리자가 라이블리 화면에서 지웁니다";
  if (k.visibility === "members") return LOCKED;
  if (Number(k.refs) > 0) return `이 지식을 후속으로 가리키는 지식이 ${k.refs}건 있어 지울 수 없습니다. 그 지식들의 후속을 먼저 바꿔야 합니다`;
  return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`,
    detail: join(["휴지통에서 되살릴 수 있어요. 카테고리나 프로젝트에 이어 둔 것은 돌아오지 않아요.", Number(k.kids) > 0 && `안에 든 글 ${k.kids}개는 지워지지 않아요.`]) };
}
async function deleteSourceCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), label = id ? await seen(`source:${id}`, as) : null;
  if (!label) return NOT_FOUND;
  if ((await row(`SELECT visibility FROM source WHERE id = $1`, [id]))?.visibility === "members") return LOCKED;
  return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`, detail: "휴지통에서 되살릴 수 있어요. 이 자료로 만든 지식은 지워지지 않아요." };
}
async function trashProjectCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), label = id ? await seen(`project:${id}`, as) : null;
  const p = label ? await row(`SELECT level, trashed_at FROM project WHERE id = $1`, [id]) : undefined;
  if (!label || !p) return NOT_FOUND;
  if (p.level !== "project") return "프로젝트가 아니라 태스크입니다. 태스크는 task_delete_v6 로 지웁니다";
  if (a.trashed === false) return p.trashed_at ? { title: `${eul(label)} 되살릴까요?`, what: `${label} 되살리기`, detail: "휴지통에 함께 들어간 작업 세션도 돌아와요." } : "휴지통에 없는 프로젝트입니다";
  if (p.trashed_at) return "이미 휴지통에 있는 프로젝트입니다";
  //  함께 가는 세션은 실제로 버릴 때와 같은 함수로 센다 — 카드와 결과가 어긋나지 않게.
  const { myProjectSessionIds } = await import("../../capabilities/projects-v6.js");
  const s = await myProjectSessionIds(as, as.userId, id);
  if (s.liveOthers > 0) return `다른 사람의 작업 세션 ${s.liveOthers}개가 이 프로젝트에서 돌고 있어 지금은 지울 수 없습니다`;
  return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`,
    detail: join(["휴지통으로 옮기고, 거기서 통째로 되살릴 수 있어요.", s.ids.length > 0 && `이 프로젝트에 있는 내 작업 세션 ${s.ids.length}개도 함께 가요${s.liveMine > 0 ? `. 지금 도는 ${s.liveMine}개는 멈춰요` : ""}.`]) };
}
async function deleteProjectCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), label = id ? await seen(`project:${id}`, as) : null;
  const p = label ? await row(`SELECT level, (SELECT count(*)::int FROM project t WHERE t.parent_id = p.id) AS tasks FROM project p WHERE id = $1`, [id]) : undefined;
  if (!label || !p) return NOT_FOUND;
  if (p.level !== "project") return "프로젝트가 아니라 태스크입니다. 태스크는 task_delete_v6 로 지웁니다";
  return { title: `${eul(label)} 완전히 지울까요?`, what: `${label} 완전히 지우기`,
    detail: join([Number(p.tasks) > 0 && `안에 든 태스크 ${p.tasks}개도 함께 지워져요.`, "되살리면 제목과 본문만 돌아와요. 통째로 되살릴 수 있게 지우려면 휴지통으로 옮기면 돼요."]) };
}
async function deleteTaskCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), label = id ? await seen(`project:${id}`, as) : null;
  const t = label ? await row(
    `WITH RECURSIVE kids AS (SELECT id FROM project WHERE parent_id = $1 UNION ALL SELECT p.id FROM project p JOIN kids k ON p.parent_id = k.id)
     SELECT level, external_id, (SELECT count(*)::int FROM kids) AS kids FROM project WHERE id = $1`, [id]) : undefined;
  if (!label || !t) return NOT_FOUND;
  if (t.level !== "task" && t.level !== "subtask") return "태스크가 아니라 프로젝트입니다. 프로젝트는 project_trash_v6 로 지웁니다";
  return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`,
    detail: join([Number(t.kids) > 0 && `하위 태스크 ${t.kids}개도 함께 지워져요.`, "휴지통에서 되살리면 이 태스크의 제목과 본문만 돌아와요. 하위 태스크, 댓글, 체크리스트는 돌아오지 않아요.", !!t.external_id && "연결된 바깥 앱의 원본도 함께 지워져요."]) };
}
async function restoreCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const entity = String(a.entity ?? ""), key = String(a.key ?? "").trim();
  if (!["knowledge", "source", "project"].includes(entity)) return "되살릴 수 있는 것은 지식 · 자료 · 프로젝트와 태스크입니다. 카테고리는 사람이 라이블리 화면에서 되살립니다";
  const [{ canRestore }, { getDeleteSnapshot, isDeletedNow }] = await Promise.all([import("../../capabilities/trash.js"), import("../trash-store.js")]);
  const was = key ? await getDeleteSnapshot(entity, key) : undefined;
  //  볼 수 없는 것은 «없는 것» 과 같은 말로 답한다 — 지운 글의 제목이 새지 않게(되살리기의 판정과 같은 함수다).
  if (!was || !(await isDeletedNow(entity, key)) || !(await canRestore(was, entity, as.userId))) return NOT_IN_TRASH;
  const kind = entity === "knowledge" ? "지식" : entity === "source" ? "자료" : was.level && was.level !== "project" ? "태스크" : "프로젝트";
  const label = `지운 ${kind} «${nameText(was.title || was.name || key, 120)}»`;
  return { title: `${eul(label)} 되살릴까요?`, what: `${label} 되살리기`, detail: "지울 때의 내용 그대로 돌아와요. 이어 둔 것은 돌아오지 않아요." };
}

async function projectAccessCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), label = id ? await seen(`project:${id}`, as) : null;
  const p = label ? await row(
    `SELECT p.level, p.created_by, to_jsonb(p)->>'invite_only' AS invite_only, to_jsonb(p)->>'draft' AS draft, l.name AS list_name, l.visibility AS list_vis
       FROM project p LEFT JOIN project_list l ON l.id = p.list_id WHERE p.id = $1`, [id]) : undefined;
  if (!label || !p) return NOT_FOUND;
  if (p.level !== "project") return "프로젝트에만 할 수 있습니다. 태스크는 프로젝트의 공개범위를 따릅니다";
  if (p.created_by !== as.userId) return "그 프로젝트를 만든 사람만 공개범위를 바꿀 수 있습니다";
  const closed = p.invite_only === "true", draft = p.draft === "true";
  if (a.access === "open") {
    if (!closed && !draft) return "이미 모두가 볼 수 있는 프로젝트입니다";
    const who = p.list_vis === "members" ? `리스트 «${nameText(p.list_name, 80)}»를 볼 수 있는 사람 모두가` : "워크스페이스의 모두가";
    return { title: `${eul(label)} ${who} 보게 바꿀까요?`, what: `${label} 공개하기`, detail: "나중에 다시 닫을 수 있지만, 그 사이에 본 것은 되돌릴 수 없어요." };
  }
  if (a.access !== "invite") return "access 는 open · invite 가운데 하나입니다";
  if (closed) return "이미 초대한 사람만 보는 프로젝트입니다";
  const { projectMemberIds } = await import("../project-store.js");
  const now = await people((await projectMemberIds(id)).filter((x) => x !== as.userId));
  return { title: `${eul(label)} 초대한 사람만 보게 바꿀까요?`, what: `${label} 비공개로 바꾸기`,
    detail: join([now.text ? `지금 팀원은 계속 봐요: ${now.text}.` : "지금은 나만 보게 돼요.", "이 프로젝트에서 일하던 사람은 팀원으로 들어와요. 언제든 다시 공개할 수 있어요."]) };
}
async function projectMembersCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), label = id ? await seen(`project:${id}`, as) : null;
  const p = label ? await row(`SELECT level, created_by, to_jsonb(p)->>'invite_only' AS invite_only, to_jsonb(p)->>'draft' AS draft FROM project p WHERE id = $1`, [id]) : undefined;
  if (!label || !p || p.level !== "project") return NOT_FOUND;
  const [{ projectMemberIds }, { memberEditRefusal }] = await Promise.all([import("../project-store.js"), import("../project-invite.js")]);
  const prev = await projectMemberIds(id), next = ids(a.members), closed = p.invite_only === "true" || p.draft === "true";
  const refusal = memberEditRefusal({ private: closed, owner: (p.created_by as string | null) ?? null, actor: as.userId, prev, next });
  if (refusal) return refusal;
  const d = await changes(prev, next);
  if ("why" in d) return d.why;
  return { title: `${label}의 팀원을 바꿀까요?`, what: `${label}의 팀원 바꾸기`, detail: join([d.text, closed && "이 프로젝트는 만든 사람과 팀원만 볼 수 있어요."]) };
}

/** 리스트 · 폴더는 이 사람에게 보일 때만 이름을 안다. */
async function listSeen(id: number, viewer: string): Promise<{ name: string; visibility: string } | null> {
  const [{ visibleListIds, listVisible }, { getProjectListRow }] = await Promise.all([import("../visibility.js"), import("../list-store.js")]);
  const l = id && listVisible(await visibleListIds(viewer), id) ? await getProjectListRow(id) : undefined;
  return l ? { name: `리스트 «${nameText(l.name, 120)}»`, visibility: String(l.visibility) } : null;
}
const VIS: ReadonlySet<unknown> = new Set(["open", "members"]), BAD_VIS = "visibility 는 open · members 가운데 하나입니다";
const NEED_ME = "본인이 볼 사람에 들어 있지 않습니다. 이대로 바꾸면 본인도 볼 수 없으니, 본인을 넣은 뒤에 바꿉니다";
async function listAccessCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), l = await listSeen(id, as.userId);
  if (!l) return NOT_FOUND;
  if (!VIS.has(a.visibility)) return BAD_VIS;
  if (l.visibility === a.visibility) return "이미 그대로입니다. 바꿀 것이 없습니다";
  if (a.visibility === "open") return { title: `${eul(l.name)} 워크스페이스의 모두가 보게 바꿀까요?`, what: `${l.name} 공개하기`, detail: "안에 든 프로젝트도 함께 보여요. 그 사이에 본 것은 되돌릴 수 없어요." };
  const { getProjectListMemberIds } = await import("../list-store.js");
  const members = await getProjectListMemberIds(id);
  if (!members.includes(as.userId)) return NEED_ME;
  return { title: `${eul(l.name)} 멤버만 보게 바꿀까요?`, what: `${l.name} 멤버만 보게 바꾸기`, detail: `볼 수 있는 사람: ${(await people(members)).text}. 안에 든 프로젝트도 함께 가려져요. 언제든 다시 공개할 수 있어요.` };
}
async function listMembersCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), l = await listSeen(id, as.userId);
  if (!l) return NOT_FOUND;
  const { getProjectListMemberIds } = await import("../list-store.js"), next = ids(a.members);
  if (l.visibility === "members" && !next.includes(as.userId)) return NEED_ME;
  const d = await changes(await getProjectListMemberIds(id), next);
  if ("why" in d) return d.why;
  return { title: `${l.name}의 멤버를 바꿀까요?`, what: `${l.name}의 멤버 바꾸기`, detail: join([d.text, l.visibility === "members" && "이 리스트는 멤버만 볼 수 있어요."]) };
}
async function folderAccessCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const { listProjectFolders, getProjectFolderMembers } = await import("../folder-store.js"), id = num(a.id);
  const f = (await listProjectFolders(as.userId)).find((x) => Number(x.id) === id) as { name: string; visibility?: string } | undefined;
  if (!f) return NOT_FOUND;
  if (a.visibility !== undefined && !VIS.has(a.visibility)) return BAD_VIS;
  const label = `폴더 «${nameText(f.name, 120)}»`, prev = (await getProjectFolderMembers(id)).map((m) => m.member_id).sort();
  const vis = String(a.visibility ?? f.visibility ?? "open"), next = a.members === undefined ? prev : ids(a.members);
  if (vis === (f.visibility ?? "open") && J(prev) === J(next)) return "이미 그대로입니다. 바꿀 것이 없습니다";
  if (vis !== "members") return { title: `${eul(label)} 워크스페이스의 모두가 보게 바꿀까요?`, what: `${label} 공개하기`, detail: "안에 든 리스트와 프로젝트도 함께 보여요. 그 사이에 본 것은 되돌릴 수 없어요." };
  const who = await people(next);
  if (who.bad.length) return unknownPeople(who.bad);
  if (!next.includes(as.userId)) return NEED_ME;
  return { title: `${eul(label)} 정한 사람만 보게 바꿀까요?`, what: `${label} 볼 사람 정하기`, detail: `볼 수 있는 사람: ${who.text}. 안에 든 리스트와 프로젝트도 함께 가려져요. 언제든 다시 공개할 수 있어요.` };
}
async function sharedFolderCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const { isProjectManagedPath, normalizeSharedPath, pathAudience } = await import("../shared-folder-store.js");
  let path = "";
  try { path = normalizeSharedPath(String(a.path ?? "")); } catch { /* 공유 폴더 밖으로 나가는 길 — 없는 폴더다 */ }
  if (!path) return NOT_FOUND;
  if (a.root !== undefined && a.root !== "shared") return "공유 워크스페이스 폴더만 볼 사람을 정할 수 있습니다";
  if (isProjectManagedPath(path)) return "프로젝트 폴더는 그 프로젝트의 공개범위를 따릅니다. 프로젝트에서 바꿉니다";
  if (!(await pathAudience(path, as.userId))) return NOT_FOUND;
  if (!VIS.has(a.visibility)) return BAD_VIS;
  const label = `공유 폴더 «${nameText(path, 300)}»`;
  if (a.visibility !== "members") return { title: `${eul(label)} 워크스페이스의 모두가 보게 바꿀까요?`, what: `${label} 공개하기`, detail: "안에 든 파일도 함께 보여요. 그 사이에 본 것은 되돌릴 수 없어요." };
  const next = ids(a.members), who = await people(next);
  if (who.bad.length) return unknownPeople(who.bad);
  if (!next.includes(as.userId)) return NEED_ME;
  return { title: `${eul(label)} 정한 사람만 보게 바꿀까요?`, what: `${label} 볼 사람 정하기`, detail: `볼 수 있는 사람: ${who.text}. 안에 든 파일도 함께 가려져요. 언제든 다시 공개할 수 있어요.` };
}

async function listTeamsCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), l = await listSeen(id, as.userId);
  if (!l) return NOT_FOUND;
  const { getProjectListTeams, getProjectListMemberIds } = await import("../list-store.js"), next = [...new Set((Array.isArray(a.teams) ? a.teams : []).map(num))].sort((x, y) => x - y);
  const teams = (await itemsPool.query(`SELECT id, name FROM team WHERE id = ANY($1) ORDER BY id`, [next])).rows as Array<{ id: number; name: string }>;
  if (teams.length !== next.length) return "없는 팀이 있습니다. team_list 로 번호를 확인해 다시 부릅니다";
  if (J((await getProjectListTeams(id)).map((t) => Number(t.team_id)).sort((x, y) => x - y)) === J(next)) return "이미 그대로입니다. 바꿀 것이 없습니다";
  const locked = l.visibility === "members";
  if (locked && !(await getProjectListMemberIds(id)).includes(as.userId) && !(await row(`SELECT 1 AS ok FROM team_member WHERE member_id = $1 AND team_id = ANY($2)`, [as.userId, next]))) return NEED_ME;
  return { title: `${eul(l.name)} 볼 팀을 바꿀까요?`, what: `${l.name}의 볼 팀 바꾸기`,
    detail: join([`바꾼 뒤 볼 수 있는 팀: ${teams.map((t) => nameText(t.name, 40)).join(", ") || "없음"}.`, locked ? "팀원이 바뀌면 볼 수 있는 사람도 함께 바뀌어요." : "지금은 모두가 보는 리스트예요. 멤버만 보게 바꾸면 이 팀이 봐요."]) };
}

// ── 작업 구조 지우기 — 휴지통이 없다 ──
const GONE = "휴지통에 남지 않아 되살릴 수 없어요.", OPENS = "정한 사람만 보던 자리라, 지우면 안에 든 것을 워크스페이스의 모두가 보게 돼요.";
async function deleteListCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), l = await listSeen(id, as.userId);
  if (!l) return NOT_FOUND;
  const all = a.cascade_projects === true, r = await row(
    `SELECT (SELECT count(*)::int FROM project WHERE list_id = $1 AND level = 'project' AND trashed_at IS NULL) AS projects, (SELECT count(*)::int FROM task_field WHERE list_id = $1) AS fields`, [id]);
  const n = Number(r?.projects ?? 0), locked = (await listLocks(id)).length > 0;
  return { title: `${eul(l.name)}${all && n > 0 ? " 안에 든 프로젝트까지" : ""} 지울까요?`, what: `${l.name} 지우기`, detail: join([
    n > 0 && (all ? `프로젝트 ${n}개는 휴지통으로 옮겨서 되살릴 수 있어요.` : "안에 든 프로젝트는 지워지지 않고 리스트 없이 남아요."), n > 0 && !all && locked && OPENS,
    Number(r?.fields) > 0 && "이 리스트에만 둔 필드와 적어 둔 값도 함께 지워져요.", `리스트는 ${GONE}`]) };
}
async function deleteFolderCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const id = num(a.id), label = id ? await folderName(id, as.userId) : null;
  if (!label) return NOT_FOUND;
  return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`, detail: join(["안에 든 폴더와 리스트는 지워지지 않고 폴더 밖으로 나와요.", (await folderLocks(id)).length > 0 && OPENS, `폴더는 ${GONE}`]) };
}
async function deleteFieldCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const f = num(a.id) ? await row(`SELECT f.name, f.project_id, f.list_id, p.folder = '__board_anchor__' AS board FROM task_field f JOIN project p ON p.id = f.project_id WHERE f.id = $1`, [num(a.id)]) : undefined;
  //  리스트 하나에만 둔 필드는 그 리스트가, 프로젝트의 필드는 그 프로젝트가 보일 때만. 프로젝트 목록의 칸(보드)은 모두의 것이다.
  const here = f && (f.list_id != null ? await listSeen(Number(f.list_id), as.userId) : f.board === true || (await seen(`project:${f.project_id}`, as)));
  if (!f || !here) return NOT_FOUND;
  const label = `필드 «${nameText(f.name, 120)}»`;
  return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`, detail: `이 필드에 적어 둔 값이 모두 함께 지워지고, ${GONE}` };
}
async function deleteTagCard(a: Args): Promise<ConfirmCard | string> {
  const t = num(a.id) ? await row(`SELECT name FROM task_tag WHERE id = $1`, [num(a.id)]) : undefined;
  if (!t) return NOT_FOUND;
  const label = `태그 «${nameText(t.name, 120)}»`;
  return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`, detail: `이 태그를 단 모든 태스크에서 떨어지고, ${GONE}` };
}
async function deleteStatusesCard(a: Args): Promise<ConfirmCard | string> {
  const t = num(a.id) ? await row(`SELECT name, is_default FROM project_status_template WHERE id = $1`, [num(a.id)]) : undefined;
  if (!t) return NOT_FOUND;
  const label = `상태 체계 «${nameText(t.name, 120)}»`;
  return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`, detail: `이 체계를 쓰던 리스트는 ${t.is_default === true ? "표준 3단계" : "기본 상태 체계"}를 써요. ${GONE}` };
}

// ── 옮기기 — 잠긴 자리를 드나들면 누가 보는지가 바뀐다 ──
interface Move { to: "list_id" | "folder_id" | "parent_id"; /** 지금 어디 있나 */ from: (id: number) => Promise<{ at: number | null } | null>; /** 그 자리에서 볼 사람을 정하는 잠금들 */ locks: (at: number | null) => Promise<string[]>;
  /** 옮길 것의 이름표(보이지 않으면 null) */ label: (id: number, viewer: string) => Promise<string | null>; /** 그 자리의 이름표(보이지 않으면 null) */ place: (at: number, viewer: string) => Promise<string | null> }
async function folderLocks(id: number | null): Promise<string[]> {
  if (id === null) return [];
  return ((await itemsPool.query(
    `WITH RECURSIVE up AS (SELECT id, parent_id, visibility, 1 AS depth FROM project_folder WHERE id = $1 UNION ALL SELECT f.id, f.parent_id, f.visibility, up.depth + 1 FROM project_folder f JOIN up ON f.id = up.parent_id WHERE up.depth < 20)
     SELECT id FROM up WHERE visibility = 'members' ORDER BY id`, [id])).rows as Array<{ id: number }>).map((x) => `폴더 ${x.id}`);
}
async function listLocks(id: number | null): Promise<string[]> {
  const l = id === null ? undefined : await row(`SELECT visibility, folder_id FROM project_list WHERE id = $1`, [id]);
  return l ? [...(l.visibility === "members" ? [`리스트 ${id}`] : []), ...await folderLocks(l.folder_id == null ? null : Number(l.folder_id))] : [];
}
const at = (r: Record<string, unknown> | undefined, k: string): { at: number | null } | null => (r ? { at: r[k] == null ? null : Number(r[k]) } : null);
export const folderName = async (id: number, viewer: string): Promise<string | null> => { const { listProjectFolders } = await import("../folder-store.js"), f = (await listProjectFolders(viewer)).find((x) => Number(x.id) === id); return f ? `폴더 «${nameText(f.name, 120)}»` : null; };
const listName = async (id: number, viewer: string): Promise<string | null> => (await listSeen(id, viewer))?.name ?? null;
const MOVES: Readonly<Record<string, Move>> = {
  project_set_list_v6: { to: "list_id", from: async (id) => at(await row(`SELECT list_id FROM project WHERE id = $1 AND level = 'project'`, [id]), "list_id"), locks: listLocks, label: (id, viewer) => seen(`project:${id}`, { userId: viewer }), place: listName },
  project_list_set_folder_v6: { to: "folder_id", from: async (id) => at(await row(`SELECT folder_id FROM project_list WHERE id = $1`, [id]), "folder_id"), locks: folderLocks, label: listName, place: folderName },
  project_folder_update_v6: { to: "parent_id", from: async (id) => at(await row(`SELECT parent_id FROM project_folder WHERE id = $1`, [id]), "parent_id"), locks: folderLocks, label: folderName, place: folderName },
};
async function moveCard(m: Move, id: number, to: number | null, as: LivelyUser): Promise<ConfirmCard | string> {
  const label = await m.label(id, as.userId), place = to === null ? "맨 바깥" : await m.place(to, as.userId);
  if (!label || !place) return NOT_FOUND;
  const locked = (await m.locks(to)).length > 0;
  return { title: `${eul(label)} 옮길까요?`, what: `${label} 옮기기`,
    detail: `옮길 자리: ${place}. ${locked ? "정한 사람만 보는 자리라, 옮기면 그 사람들만 봐요. 다시 옮기면 되돌아와요." : "지금은 정한 사람만 보는 자리에 있어요. 옮기면 워크스페이스의 모두가 보고, 그 사이에 본 것은 되돌릴 수 없어요."}` };
}

const always = (act: ConfirmAct) => (): ConfirmAct => act;
/** 부르면 언제나 확인을 받는 도구 — 확인 단추가 없던 동안 에이전트에게 막아 둔 것이다. */
const ONLY: Readonly<Record<string, Rule>> = {
  knowledge_delete: { act: always("delete"), keys: ["name"], card: deleteKnowledgeCard },
  source_delete: { act: always("delete"), keys: ["id"], card: deleteSourceCard },
  project_trash_v6: { act: (a) => (a.trashed === false ? "restore" : "delete"), keys: ["id", "trashed"], undo: true, card: trashProjectCard },
  project_delete_v6: { act: always("delete"), keys: ["id"], card: deleteProjectCard },
  task_delete_v6: { act: always("delete"), keys: ["id"], card: deleteTaskCard },
  content_restore: { act: always("restore"), keys: ["entity", "key"], card: restoreCard },
  project_set_access_v6: { act: always("share"), keys: ["id", "access"], card: projectAccessCard },
  project_set_members_v6: { act: always("share"), keys: ["id", "members"], card: projectMembersCard },
  project_list_set_members_v6: { act: always("share"), keys: ["id", "members"], card: listMembersCard },
  project_list_set_teams_v6: { act: always("share"), keys: ["id", "teams"], card: listTeamsCard },
  shared_folder_acl_set: { act: always("share"), keys: ["root", "path", "visibility", "members"], card: sharedFolderCard },
  project_list_delete_v6: { act: always("delete"), keys: ["id", "cascade_projects"], card: deleteListCard },
  project_folder_delete_v6: { act: always("delete"), keys: ["id"], card: deleteFolderCard },
  project_status_template_delete_v6: { act: always("delete"), keys: ["id"], card: deleteStatusesCard },
  task_field_delete_v6: { act: always("delete"), keys: ["id"], card: deleteFieldCard },
  task_tag_delete_v6: { act: always("delete"), keys: ["id"], card: deleteTagCard },
  ...SETTINGS_ONLY,
};
/** 이름은 «고치기» 인데 누가 보는지도 바꿀 수 있는 도구 — 그 칸이 있을 때만 확인을 받는다. */
const HIDDEN: Readonly<Record<string, Rule>> = {
  project_list_update_v6: { act: (a) => (a.visibility !== undefined ? "share" : null), keys: ["id", "visibility"], card: listAccessCard },
  project_folder_update_v6: { act: (a) => (a.visibility !== undefined || a.members !== undefined ? "share" : null), keys: ["id", "visibility", "members"], card: folderAccessCard },
  ...SETTINGS_HIDDEN,
};
export const CONFIRM_ONLY: ReadonlySet<string> = new Set(Object.keys(ONLY));
/**
 * 워크스페이스가 처음 만들어질 때 AI 도구에서 꺼 두는 것(org/schema/mcp-tools — 확인 없이 지우는 것을 막으려고). 확인 단추가 붙는 이 길에서는 그 까닭이 없어 연다.
 *  관리자가 직접 껐으면(고친 사람이 적혀 있으면) 그대로 꺼진 것이다.
 */
export const OFF_UNTIL_CONFIRMED: ReadonlySet<string> = new Set(["task_delete_v6", "task_field_delete_v6"]);

const J = JSON.stringify;
/**
 * 같은 일이면 같은 글 — 칸의 차례(안쪽까지)와 사람 목록의 차례 · 겹침은 뜻이 없다. 그 밖의 목록은 차례도 값의 종류도 뜻이 있어 그대로 둔다: 책임자가 허용하면 이 입력으로 한다.
 *  적어 두었다 꺼내면(jsonb) 안쪽 칸의 차례가 바뀐다 — 그래서 안쪽까지 고른다. ★ 값이 null 인 칸은 없는 칸이 아니다 — «해제한다» · «맨 위로 옮긴다» 는 뜻이라 처리기가 그대로 한다.
 */
function tidy(args: unknown): Args {
  const plain = (v: unknown): v is Args => !!v && typeof v === "object" && !Array.isArray(v);
  const put = (v: unknown, k = ""): unknown => (Array.isArray(v) ? (k === "members" ? ids(v) : v.map((x) => put(x)))
    : plain(v) ? Object.fromEntries(Object.keys(v).filter((x) => v[x] !== undefined).sort().map((x) => [x, put(v[x], x)])) : v);
  return plain(args) ? put(args) as Args : {};
}
/**
 * 이 호출이 본인의 확인을 받을 일인가 — 아니면 null. 글이면 받을 수 없는 입력이고, 그 까닭이다.
 *  입력을 읽지 못한 호출(args 없음)도 확인을 받을 일로 본다 — 카드가 대상을 찾지 못해 거절된다.
 */
export function confirmOf(tool: string, args: unknown): ConfirmNeed | string | null {
  const r = ONLY[tool] ?? HIDDEN[tool];
  if (!r) return null;
  const a = tidy(args), act = r.act(a);
  return act ? needOf(tool, r, a, act) : null;
}
/**
 * 옮기는 일이 누가 보는지를 바꾸나 — 잠긴 자리(정한 사람만 보는 리스트 · 폴더)에서 나오거나 들어가면 확인을 받을 일이다. 열린 자리끼리 · 같은 잠금 안에서 옮기는 것은 보통의 정리라 null.
 *  viewer 가 볼 수 없는 것을 옮기거나 볼 수 없는 자리로 옮기려는 것은 «찾지 못했다» 다 — 그 도구들이 늘 보임을 보지는 않는다(잠긴 것이 있다는 것은 말하지 않는다).
 *  보이지만 옮기는 대상의 종류가 아닌 것(프로젝트 자리에 태스크 번호)은 그 도구가 제 말로 거절한다.
 */
export async function moveNeeds(tool: string, args: unknown, viewer: string): Promise<ConfirmNeed | string | null> {
  const m = MOVES[tool], a = tidy(args);
  if (!m || a[m.to] === undefined || !(await axisOn("project"))) return null;
  const to = a[m.to] === null ? null : num(a[m.to]);
  if (!(await m.label(num(a.id), viewer)) || (to !== null && !(await m.place(to, viewer)))) return NOT_FOUND;
  const from = await m.from(num(a.id));
  if (!from || J(await m.locks(from.at)) === J(await m.locks(to))) return null;
  return needOf(tool, { act: () => "share", keys: ["id", m.to], card: (_a, as) => moveCard(m, num(a.id), to, as) }, a, "share");
}
/** 확인받을 일이면 그것, 아니면 null — 입력이 그 도구의 꼴인지 먼저 보고(tool-input), 입력만 보고 아는 것과 지금의 자리를 봐야 아는 것을 함께 잰다. */
export async function confirmFor(tool: string, args: unknown, viewer: string): Promise<ConfirmNeed | string | null> {
  if (!ONLY[tool] && !HIDDEN[tool] && !MOVES[tool]) return null;
  return await inputMisfit(tool, args) ?? confirmOf(tool, args) ?? await moveNeeds(tool, args, viewer);
}

function needOf(tool: string, r: Rule, a: Args, act: ConfirmAct): ConfirmNeed | string {
  const extra = Object.keys(a).filter((k) => !r.keys.includes(k));
  if (extra.length) return `누가 보는지를 바꾸는 일은 다른 것과 따로 합니다. ${extra.join(" · ")} 칸을 빼고 부른 뒤, 나머지는 따로 부릅니다`;
  return { act, input: a, undo: r.undo === true, key: `confirm:${act}:${crypto.createHash("sha256").update(J([tool, a])).digest("hex").slice(0, 32)}`, card: (as) => r.card(a, as) };
}

/** 권한 요청의 «대상» 칸이 확인 하나를 가리키면 무엇을 하는 확인인지, 아니면 null. */
export const confirmActOf = (resource: string): ConfirmAct | null => {
  const m = /^confirm:(delete|restore|share):[0-9a-f]{32}$/.exec(resource);
  return m ? m[1] as ConfirmAct : null;
};
