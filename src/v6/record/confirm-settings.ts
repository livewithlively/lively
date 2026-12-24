// 되돌릴 수 없는 설정 · 앱의 일(#6818) — 확인을 받고 하는 일(confirm-tools)의 두 번째 묶음. 규칙의 뜻과 흐름은 그 파일에 있고, 여기는 «무엇을 묻나» 만 적는다.
//   들어오는 것   지우면 휴지통에 남지 않는 설정 · 앱의 데이터, 바깥이나 모두에게 내보내는 것, AI 가 쓴 글을 사람이 검토하는 규칙.
//   들어오지 않는 것  켜고 끄기 · 다시 이을 수 있는 관계처럼 되돌리면 그만인 것. 구성원처럼 바로 한다.
//  이름은 지금의 자료에서 읽는다. 에이전트가 적은 글(설명 · 이유)은 싣지 않는다. 비밀 값이 든 칸은 규칙을 두지 않는다 — 판정함에 그 값이 남는다(agent-tools LEFT_OUT).
import { itemsPool } from "../../db/client.js";
import type { LivelyUser } from "../../context.js";
import { ASK_DETAIL_MAX } from "../../agent-runtime/contract.js";
import { josa, nameText } from "./access-spec.js";
import type { Args, ConfirmCard, Rule } from "./confirm-tools.js";

const NOT_FOUND = "그 대상을 찾지 못했습니다";   // confirm-tools 의 것과 같은 글(서로 불러 도는 것을 피한다 — 시험이 맞춘다)
const one = async (sql: string, params: unknown[]): Promise<Record<string, unknown> | undefined> => (await itemsPool.query(sql, params)).rows[0] as Record<string, unknown> | undefined;
const id = (v: unknown): number => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const text = (v: unknown): string => String(v ?? "").trim();
const eul = (label: string): string => `${label}${josa(label, "을", "를")}`;
const named = (kind: string, name: unknown): string => `${kind} «${nameText(text(name), 120)}»`;

type Look = (a: Args) => Promise<{ name: string; more?: string } | null>;
/** 지우면 되살릴 수 없는 설정 하나 — 이름을 읽어 묻는다. 지금 없으면 «찾지 못했다» 다. */
const gone = (kind: string, keys: readonly string[], look: Look, detail: string): Rule => ({
  act: () => "delete", keys,
  card: async (a) => {
    const x = await look(a);
    if (!x) return NOT_FOUND;
    const label = named(kind, x.name);
    return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`, detail: [detail, x.more].filter(Boolean).join(" ") };
  },
});
const byIdName = (table: string, name: string): Look => async (a) => {
  const r = id(a.id) ? await one(`SELECT ${name} AS name FROM ${table} WHERE id = $1`, [id(a.id)]) : undefined;
  return r ? { name: text(r.name) } : null;
};
/** 번호가 먼저고, 없으면 key 로 찾는다 — 그 도구들의 차례와 같다. */
const byIdOrKey = (table: string): Look => async (a) => {
  const r = id(a.id) ? await one(`SELECT COALESCE(NULLIF(label, ''), key) AS name FROM ${table} WHERE id = $1`, [id(a.id)])
    : text(a.key) ? await one(`SELECT COALESCE(NULLIF(label, ''), key) AS name FROM ${table} WHERE key = $1`, [text(a.key)]) : undefined;
  return r ? { name: text(r.name) } : null;
};

const FOR_GOOD = "휴지통에 남지 않아 되살릴 수 없어요.";
async function feedName(a: Args): Promise<string | null> {
  const r = id(a.id) ? await one(`SELECT COALESCE(NULLIF(title, ''), target_id) AS name FROM feed_target WHERE id = $1`, [id(a.id)]) : undefined;
  return r ? text(r.name) : null;
}
/** 노션으로 내보내는 범위를 넓히나 — 이름을 고치거나 멈추는 것은 묻지 않는다. */
const publishes = (a: Args): "share" | null => (a.allCategories === true || a.state === "active" ? "share" : null);
async function categoryNames(v: unknown): Promise<string> {
  const ids = (Array.isArray(v) ? v : []).map(id).filter(Boolean);
  const names = ids.length ? (await itemsPool.query(`SELECT name FROM category WHERE id = ANY($1) ORDER BY id`, [ids])).rows.map((r: { name: string }) => nameText(r.name, 40)) : [];
  return names.length > 10 ? `${names.slice(0, 10).join(", ")} 외 ${names.length - 10}개` : names.join(", ");
}

// ── AI 가 쓴 글의 검토 규칙 — 에이전트가 제 글의 검토를 스스로 끄지 못하게 한다 ──
//  ★ 이 도구는 적지 않은 칸을 남겨 두지 않고 기본값으로 되돌린다(org/store/ingest) — 카드는 저장하는 쪽과 같은 함수로 «바꾼 뒤» 를 세고, 규칙이 하는 일을 빠짐없이 적는다.
const NEW_ONES: Readonly<Record<string, string>> = { auto: "바로 들어와요", confirm: "사람이 확인한 뒤 들어와요", drop: "들어오지 않아요" };
const EDITS: Readonly<Record<string, string>> = { auto: "바로 바뀌어요", review: "바뀐 뒤 사람이 검토해요", stage: "사람이 확인한 뒤 바뀌어요", drop: "바뀌지 않아요" };
const MATCHES: ReadonlyArray<[string, string]> = [["match_category", "카테고리"], ["match_system", "앱"], ["match_channel", "채널"], ["match_provenance", "출처"], ["match_sensitive", "민감 표시"], ["match_actor_kind", "쓴 쪽"], ["match_agent", "AI 도구"], ["match_type", "문서 종류"]];
const policyWhat = (r: Args): string => MATCHES.filter(([k]) => text(r[k])).map(([k, ko]) => `${ko} ${nameText(text(r[k]), 30)}`).join(", ") || "모든 지식";
/** 규칙 하나가 하는 일 전부 — 여기 없는 칸(메모)은 하는 일이 없다. */
const POLICY_PARTS: ReadonlyArray<[string, (r: Args) => string]> = [
  ["대상", policyWhat], ["새 지식", (r) => NEW_ONES[text(r.action)] ?? text(r.action)], ["고친 지식", (r) => EDITS[text(r.action_update)] ?? text(r.action_update)],
  ["다른 규칙과 겹치면", (r) => (r.is_exception === true ? "이 규칙대로만 해요" : "더 엄한 쪽을 따라요")], ["우선순위", (r) => String(Number(r.priority) || 0)],
  ["상태", (r) => (r.enabled === false ? "꺼짐" : "켜짐")], ["설정 화면의 스위치", (r) => (text(r.preset) ? "이어져 있어요" : "이어져 있지 않아요")]];
const policyDoes = (r: Args): string => POLICY_PARTS.slice(0, 5).map(([ko, of]) => `${ko}: ${of(r)}.`).join(" ");
const offNow = (r: Args): string => (r.enabled === false ? " 꺼져 있어요." : "");
const POLICY_COLS = `id, enabled, preset, note, action, action_update, is_exception, priority, ${MATCHES.map(([k]) => k).join(", ")}`;
async function policyCard(a: Args): Promise<ConfirmCard | string> {
  const cur = id(a.id) ? await one(`SELECT ${POLICY_COLS} FROM org_ingest_policy WHERE id = $1`, [id(a.id)]) : text(a.preset) ? await one(`SELECT ${POLICY_COLS} FROM org_ingest_policy WHERE preset = $1`, [text(a.preset)]) : undefined;
  if (id(a.id) && !cur) return NOT_FOUND;
  const { ingestPolicyValues } = await import("../../org/store/ingest.js");
  let next: Args;
  try { next = ingestPolicyValues(a) as unknown as Args; } catch (e) { return (e as Error).message; }   // 저장도 같은 말로 거절할 값
  const label = `지식 검토 규칙(${nameText(policyWhat(cur ?? next), 120)})`, act = cur ? "바꾸" : "만들", moved = cur ? POLICY_PARTS.filter(([, of]) => of(cur) !== of(next)) : [];
  if (cur && !moved.length) return "이미 그대로입니다. 바꿀 것이 없습니다";
  const detail = cur ? moved.map(([ko, of]) => `${ko}: ${of(cur)} → ${of(next)}.`).join(" ") : `${policyDoes(next)}${offNow(next)}`;
  return detail.length > ASK_DETAIL_MAX ? "정하는 것이 많아 확인 글에 다 적을 수 없습니다. 사람이 맥락 관리 화면에서 합니다" : { title: `${eul(label)} ${cur ? "바꿀까요" : "만들까요"}?`, what: `${label} ${act}기`, detail };
}

// ── 앱 — 데이터 줄을 지우거나, 모두에게 내보내거나, 앱을 지우는 일 ──
/** 이 신원에게 보이는 앱 — 안 보이면 없는 앱이다. */
async function appSeen(a: Args, as: LivelyUser): Promise<{ id: string; title: string; visibility: string; version: number | null; draftBy: string | null } | null> {
  const [{ getApp }, { canSeeApp, viewerOfUser }] = await Promise.all([import("../../org/store/apps.js"), import("../../apps/visibility.js")]);
  const app = text(a.app_id) ? await getApp(text(a.app_id)) : null;
  return app && canSeeApp(app, viewerOfUser(as)) ? { id: app.id, title: app.title || app.id, visibility: app.visibility, version: app.current_version_no ?? null, draftBy: app.draft_by ?? null } : null;
}
async function storeDeleteCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const app = await appSeen(a, as);
  if (!app) return NOT_FOUND;
  const { storeRowsToGo } = await import("../../capabilities/app-store.js"), rows = await storeRowsToGo(as, a);
  if (typeof rows === "string") return rows;
  if (!rows.n) return "지울 줄이 없습니다";
  const label = `${named("앱", app.title)}의 표 «${nameText(text(a.table), 60)}»에서 ${rows.n}줄`;
  return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`, mark: rows.mark, detail: "이 앱을 쓰는 모두의 데이터예요. 되살리려면 관리자가 최근 7일의 사본에서 앱 데이터를 통째로 되돌려야 해요." };
}
async function appVisibilityCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const app = await appSeen(a, as);
  if (!app) return NOT_FOUND;
  const label = named("앱", app.title);
  if (a.visibility === "me") return app.visibility === "me" ? "이미 책임자만 보는 앱입니다"
    : { title: `${eul(label)} 책임자만 보게 바꿀까요?`, what: `${label} 비공개로 바꾸기`, detail: "지금 쓰는 사람들에게서 앱이 사라져요. 데이터는 남고, 다시 공개할 수 있어요." };
  if (a.visibility !== "all") return "visibility 는 all · me 가운데 하나입니다";
  if (app.visibility === "all" && !app.draftBy) return "이미 모두가 쓰는 앱입니다";
  //  판 번호를 적는다 — 사람이 본 뒤에 새로 저장된 판이 대신 나가지 않게 한다(글이 달라져 새로 묻는다).
  return { title: `${label} ${app.version ?? 1}판을 워크스페이스의 모두에게 내보낼까요?`, what: `${label} 공개하기`, detail: "구성원 모두가 이 판을 써요. 미뤄 둔 표 변경(칸 지우기 등)도 함께 적용돼요." };
}
async function appRemoveCard(a: Args, as: LivelyUser): Promise<ConfirmCard | string> {
  const app = await appSeen(a, as);
  if (!app) return NOT_FOUND;
  if (app.visibility !== "me") return "공개한 앱이라 관리자가 앱 화면에서 지웁니다";
  const label = named("앱", app.title);
  return { title: `${eul(label)} 지울까요?`, what: `${label} 지우기`, detail: "판 기록과 동의가 사라지고 되살릴 수 없어요. 표의 데이터와 앱 폴더는 7일 동안만 보관돼요." };
}

/** 부르면 언제나 확인을 받는 도구. */
export const SETTINGS_ONLY: Readonly<Record<string, Rule>> = {
  cron_delete: gone("정기 작업", ["id"], async (a) => { const r = text(a.id) ? await one(`SELECT COALESCE(NULLIF(label, ''), id) AS name FROM org_cron WHERE id = $1`, [text(a.id)]) : undefined; return r ? { name: text(r.name) } : null; },
    `적어 둔 지시와 때도 함께 지워지고, ${FOR_GOOD} 잠시 멈추려면 끄면 돼요.`),
  category_group_remove: gone("카테고리 묶음", ["key", "reassign_to"], async (a) => {
    const [r, to] = await Promise.all([a.key, a.reassign_to].map((k) => (text(k) ? one(`SELECT name FROM category_group WHERE key = $1`, [text(k)]) : undefined)));
    return r ? { name: text(r.name), more: to ? `안에 든 카테고리는 ${named("묶음", to.name)}으로 옮겨요.` : "" } : null;
  }, `묶음만 지워지고 카테고리는 남아요. ${FOR_GOOD}`),
  feed_target_delete: gone("노션으로 내보내는 자리", ["id"], async (a) => { const n = await feedName(a); return n ? { name: n } : null; }, `이어 둔 카테고리도 함께 지워지고, ${FOR_GOOD} 노션에 이미 올라간 글은 남아요.`),
  org_alert_delete: { act: () => "delete", keys: [], card: async () => {
    const { loadAlertChannel } = await import("../../ops/alerts.js"), ch = await loadAlertChannel();
    return ch.configured ? { title: "서버 경보를 받는 주소를 지울까요?", what: "서버 경보 주소 지우기", detail: "디스크 부족이나 DB 중단 같은 경보가 더는 가지 않아요. 주소는 다시 볼 수 없어, 되돌리려면 새로 넣어야 해요." } : "등록된 경보 주소가 없습니다";
  } },
  org_collector_remove: gone("수집기", ["id"], byIdName("org_collector", "COALESCE(NULLIF(label, ''), key)"), `연결 정보와 자동 수집이 함께 지워지고, ${FOR_GOOD} 이미 모은 자료와 지식은 남아요.`),
  org_collector_preset_remove: gone("수집 프리셋", ["id"], byIdName("org_collector_preset", "COALESCE(NULLIF(label, ''), key)"), FOR_GOOD),
  org_connector_remove: gone("앱 연결", ["system"], async (a) => { const r = text(a.system) ? await one(`SELECT system AS name FROM org_connector WHERE system = $1`, [text(a.system)]) : undefined; return r ? { name: text(r.name) } : null; },
    `저장해 둔 토큰이 지워지고, ${FOR_GOOD} 이미 모은 자료는 남아요.`),
  org_ingest_policy_remove: gone("지식 검토 규칙", ["id"], async (a) => {
    const r = id(a.id) ? await one(`SELECT ${POLICY_COLS} FROM org_ingest_policy WHERE id = $1`, [id(a.id)]) : undefined;
    return r ? { name: policyWhat(r), more: `지금 규칙은 이래요. ${policyDoes(r)}${offNow(r)}` } : null;
  }, "지우면 이 규칙이 확인받게 하던 지식이 그대로 들어올 수 있어요."),
  org_ingest_policy_upsert: { act: () => "share", keys: ["id", "enabled", "action", "action_update", "is_exception", "preset", "priority", "note", ...MATCHES.map(([k]) => k)], card: policyCard },
  org_mcp_remove: gone("외부 도구 서버", ["name"], async (a) => { const r = text(a.name) ? await one(`SELECT name FROM org_mcp_server WHERE name = $1`, [text(a.name)]) : undefined; return r ? { name: text(r.name) } : null; },
    `구성원 모두의 AI에서 이 서버의 도구가 사라지고, ${FOR_GOOD} 잠시 멈추려면 끄면 돼요.`),
  org_notion_workspace_disconnect: gone("노션 연결", ["workspace_id"], async (a) => {
    const { notionCollectState } = await import("../../capabilities/notion-connect.js"), w = (await notionCollectState()).workspaces.find((x) => x.id === text(a.workspace_id));
    return w ? { name: w.name || w.id } : null;
  }, "저장해 둔 연결이 지워져 이 노션의 수집이 멈춰요. 다시 이으려면 사람이 노션에서 새로 허용해야 해요."),
  org_distill_duty_remove: gone("증류 업무", ["id", "key"], byIdOrKey("org_distiller"), `적어 둔 기준과 형식이 지워지고, ${FOR_GOOD} 만든 지식은 남아요.`),
  org_distill_duty_category_remove: gone("카테고리 붙이기 업무", ["id", "key"], byIdOrKey("org_classifier"), `적어 둔 기준이 지워지고, ${FOR_GOOD}`),
  org_manager_remove: gone("지식 관리 업무", ["id"], byIdName("org_manager", "COALESCE(NULLIF(label, ''), key)"), `지금까지 찾아 둔 것도 함께 지워지고, ${FOR_GOOD}`),
  store_delete: { act: () => "delete", keys: ["app_id", "table", "match"], card: storeDeleteCard },
  app_visibility_set: { act: () => "share", keys: ["app_id", "visibility"], card: appVisibilityCard },
  app_draft_remove: { act: () => "delete", keys: ["app_id"], card: appRemoveCard },
};
/** 이름은 «고치기» 인데 내보내거나 모두에게 켜는 칸이 있는 도구 — 그 칸이 있을 때만 확인을 받는다. */
export const SETTINGS_HIDDEN: Readonly<Record<string, Rule>> = {
  feed_target_create: { act: () => "share", keys: ["title", "parentPageId", "databaseId", "allCategories"], card: async (a) => ({
    title: "지식을 노션으로 내보내는 자리를 만들까요?", what: "노션으로 내보내는 자리 만들기",
    detail: `${a.allCategories === true ? "모든 정본 지식을" : "나중에 고르는 카테고리의 지식을"} 노션에 올려요. 그 노션을 볼 수 있는 사람은 모두 읽어요.` }) },
  feed_target_update: { act: publishes, keys: ["id", "state", "allCategories"], card: async (a) => {
    const n = await feedName(a);
    return n === null ? NOT_FOUND : { title: `${named("노션으로 내보내는 자리", n)}의 내보내기를 ${a.allCategories === true ? "모든 지식으로 넓힐까요?" : "켤까요?"}`, what: `${named("노션으로 내보내는 자리", n)} 내보내기`, detail: "그 노션을 볼 수 있는 사람은 모두 읽어요. 이미 올라간 글은 끈 뒤에도 노션에 남아요." };
  } },
  feed_target_set_categories: { act: (a) => (Array.isArray(a.categoryIds) && a.categoryIds.length ? "share" : null), keys: ["id", "categoryIds"], card: async (a) => {
    const n = await feedName(a), names = await categoryNames(a.categoryIds);
    return n === null ? NOT_FOUND : !names ? "그런 카테고리가 없습니다" : { title: `${named("노션으로 내보내는 자리", n)}에 올릴 카테고리를 바꿀까요?`, what: `${named("노션으로 내보내는 자리", n)}의 카테고리 바꾸기`, detail: `올릴 카테고리: ${names}. 그 노션을 볼 수 있는 사람은 모두 읽어요.` };
  } },
  org_mcp_upsert: { act: (a) => (a.enabled === true ? "share" : null), keys: ["name", "enabled"], card: async (a) => {
    const r = text(a.name) ? await one(`SELECT name, transport, enabled FROM org_mcp_server WHERE name = $1`, [text(a.name)]) : undefined;
    if (!r) return NOT_FOUND;
    if (r.enabled === true) return "이미 켜져 있습니다";
    const label = named("외부 도구 서버", r.name);
    return { title: `${eul(label)} 켤까요?`, what: `${label} 켜기`, detail: r.transport === "stdio" ? "구성원 모두의 컴퓨터에서 이 서버의 프로그램이 돌아요." : "구성원 모두의 AI가 이 서버의 도구를 써요." };
  } },
  org_app_tools_set_write: { act: (a) => (a.enabled === true ? "share" : null), keys: ["system", "enabled"], card: async (a) => {
    const label = named("앱", a.system);
    return { title: `${label}에 쓰는 도구를 켤까요?`, what: `${label} 쓰기 켜기`, detail: "구성원과 에이전트의 AI가 이 앱에 글을 보내거나 고칠 수 있게 돼요. 언제든 다시 끌 수 있어요." };
  } },
};
