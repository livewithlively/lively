// 암호 관리(#5918) — AI 가 쓰는 두 툴. AI 는 **값을 보지 않는다**: 칸의 이름 · 사이트 · 규칙만 보고, 넣기는 이름으로 부탁한다.
//
//  · vault_list — 내가(이 토큰의 구성원이) 쓸 수 있는 칸: 이름 · 사이트 · 들어 있는 칸 종류 · AI 규칙. 아이디도 보여 주지 않는다.
//  · browser_fill_secret — 칸 하나의 값(아이디 · 비밀번호 · 지금의 일회용 번호)을 브라우저 탭의 입력칸에 넣는다.
//     값은 서버에서 곧바로 그 사람의 기기 열쇠로 잠가(vault/seal.ts) 브라우저 중계로 보낸다. 데스크톱 앱 메인만 열고,
//     메인이 ① 그 탭의 실제 주소가 칸의 사이트(https)인지 ② «매번 묻기» 면 사람이 [넣기]를 눌렀는지 ③ 입력칸이 그 종류인지 본 뒤 직접 친다.
//     결과에는 값이 없다. 넣은 탭은 페이지가 바뀔 때까지 eval · console 이 막히고 읽기는 값 없이 된다(web/v2/browser-host.ts).
//  · vault_save_ask — 이 사이트의 로그인이 없을 때 사람에게 «저장할까요?» 를 묻는다. 사람이 데스크톱 앱이 직접 띄운 창에 값을 넣고 [저장]하면
//     값은 그 컴퓨터의 키체인에만 저장된다(desktop/main/vault-local.mjs). AI 에게 오는 것은 메타 · 서버가 만든 «어디에 저장됐나» 문장뿐이다.
//  개인 로그인의 값은 서버에 가지 않는다(원준 2026-12-06 «우리 서버에 개인 비번 안오는 방식 · 너도 못봐야함») — store=device 칸은
//   넣기도 그 컴퓨터가 제 파일에서 값을 골라 친다(서버는 칸 번호 · 칸 종류 · 서버 쪽 권한만 보낸다).
//  칸을 만들고 고치는 길은 AI 에게 없다(사람 화면 · vault/routes.ts · 데스크톱 저장 창). ai_policy=never 칸은 이 툴로 쓸 수 없다.
//  두 툴은 암호 관리가 켜진 워크스페이스에만 있다(vault/enabled.ts · 기본 꺼짐) — 꺼진 곳에서는 도구 목록에 없고 불러도 404 다.
//  org_vault_set — 그 스위치를 바꾸는 관리자 창구(REST 만 · 세션의 도구 목록에는 싣지 않는다).
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { APP_PRINCIPAL_REFUSAL, browserRelay, isAppPrincipal, relayKey, type HostSummary } from "../browser/relay.js";
import { computerField, run as browserRun } from "./browser.js";
import { currentTenant } from "../org/tenant-context.js";
import { MAX_ITEMS, AI_POLICY_LABEL, FIELD_LABEL, VAULT_FIELDS, urlAllowed, type VaultField } from "../vault/plan.js";
import { sealFill, type FillPayload } from "../vault/seal.js";
import { deviceByKey, finishUse, getItem, itemValue, listDevices, listItems, logUse, ownerKeysOf, putDeviceItem, touchItem, type VaultItem } from "../vault/store.js";
import { localMetaVerdict, parseLocalMeta, whereSentence } from "../vault/local.js";
import { setVaultEnabled, VAULT_APP_ID, VAULT_MCP_TOOL_NAMES, VAULT_OFF, vaultEnabled } from "../vault/enabled.js";
import { addToolGate } from "../mcp/mcp-surface.js";
import { logger } from "../log.js";

const FILL_TTL_MS = 60_000;

/** 꺼진 워크스페이스에서는 이 기능이 없는 것과 같다(404). */
async function requireVaultOn(): Promise<void> {
  if (!(await vaultEnabled())) throw new HttpError(404, VAULT_OFF, { body: { code: "not_enabled" } });
}

function memberOf(user: LivelyUser): string {
  if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
  if (isAppPrincipal(user)) throw new HttpError(403, APP_PRINCIPAL_REFUSAL);
  return user.userId;
}

/** 칸 고르기 — id 그대로, 아니면 이름(대소문자 무시)이 하나로 맞을 때. */
export function pickItem(items: readonly VaultItem[], ref: string): VaultItem {
  const s = ref.trim();
  const byId = items.find((i) => i.id === s);
  if (byId) return byId;
  const byName = items.filter((i) => i.title.toLowerCase() === s.toLowerCase());
  if (byName.length === 1) return byName[0] as VaultItem;
  if (byName.length > 1) throw new HttpError(409, `이름이 «${s}» 인 칸이 ${byName.length}개입니다 — vault_list 의 id 로 짚으세요: ${byName.map((i) => i.id).join(", ")}`);
  throw new HttpError(404, `«${s}» 칸이 없습니다 — vault_list 로 쓸 수 있는 칸을 보세요. 없으면 사람에게 암호 관리에 넣어 달라고 하세요.`);
}

/**
 * (#6211) 이 로그인을 명령이 갈 컴퓨터(target)에서 넣을 수 있나 — 못 넣으면 AI 에게 줄 안내. 판정 못 하면(옛 화면 · 고를 컴퓨터 없음) null.
 *  · 컴퓨터에만 있는 로그인(store=device): target 의 열쇠가 그 로그인을 가진 컴퓨터(holders) 중 하나여야 한다.
 *  · 서버 로그인(공유 그룹 · 옛 개인): target 이 [연결된 컴퓨터] 중 하나여야 한다(서버가 그 컴퓨터 앞으로 잠가 보낸다).
 */
export function fillPlace(
  item: Pick<VaultItem, "title" | "store" | "holders">, target: HostSummary | null, activeKeys: string[], browsers: HostSummary[], labelOf: Map<string, string>,
): { reason: string; message: string } | null {
  if (!target?.vault_key) return null;
  const may = item.store === "device" ? item.holders.filter((k) => activeKeys.includes(k)) : activeKeys;
  if (!may.length) return null;   // 가진 컴퓨터가 모두 끊겼다 — 뒤의 device_gone · no_device 가 알린다
  if (may.includes(target.vault_key)) return null;
  const live = browsers.filter((h) => h.vault_key && may.includes(h.vault_key) && h.computer !== target.computer);
  const where = item.store === "device"
    ? `«${item.title}» 은(는) ${may.map((k) => `«${labelOf.get(k) ?? k.slice(0, 8)}»`).join(" · ") || "다른"} 컴퓨터에만 저장돼 있습니다`
    : `«${target.name}» 은(는) [암호 관리]에 연결되지 않은 컴퓨터라 «${item.title}» 을(를) 넣을 수 없습니다`;
  if (live.length) {
    return { reason: "other_computer", message: `${where} — 지금 이 세션은 «${target.name}» 브라우저를 씁니다. computer: "${live[0].name}" 로 그 컴퓨터를 골라 로그인 화면을 연 뒤(browser_navigate) 다시 넣으세요(사이트 로그인도 그 컴퓨터 것을 씁니다).` };
  }
  return { reason: "computer_off", message: `${where} — 그 컴퓨터의 데스크톱 앱이 지금 연결돼 있지 않습니다. 사람에게 그 컴퓨터의 앱을 켜 달라고 하거나, «${target.name}» 의 [암호 관리]에서 다른 컴퓨터의 로그인을 가져오게(다른 컴퓨터 승인) 부탁하세요. 그 전에는 browser_handoff.` };
}

// ── vault_list ─────────────────────────────────────────────────────────────
const listInput = {
  site: z.string().max(300).optional().describe("이 사이트(주소 또는 호스트)에 넣을 수 있는 칸만 — 예 https://github.com/login"),
};
const vaultList: Capability = {
  name: "vault_list",
  title: "암호 관리 칸 목록",
  description:
    "내가 쓸 수 있는 암호 관리 칸(사이트 로그인)의 이름 · 사이트 · 들어 있는 칸(아이디 · 비밀번호 · 일회용 번호) · AI 규칙을 본다. 값(아이디 포함)은 보이지 않는다. " +
    "로그인 화면에서 값을 넣으려면 browser_read 로 입력칸 ref 를 받은 뒤 browser_fill_secret 에 칸 이름(또는 id)과 field 를 준다. " +
    "규칙 «쓰지 않음» 칸은 AI 가 쓸 수 없다 — browser_handoff 로 사람에게 넘긴다. " +
    "그 사이트의 칸이 없으면 vault_save_ask 로 사람에게 저장할지 묻는다(사람이 데스크톱 앱 창에 직접 넣는다 — 값은 AI 와 서버에 오지 않는다).",
  scope: "memory",
  mutates: false,
  input: listInput,
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/vault-ai/list"], parse: (req) => ({ site: typeof req.query.site === "string" ? req.query.site : undefined }) }] },
  handler: async (input: z.infer<z.ZodObject<typeof listInput>>, user: LivelyUser) => {
    await requireVaultOn();
    const member = memberOf(user);
    const { owners, teams, groups } = await ownerKeysOf(member);
    let items = await listItems(owners);
    const site = String(input.site || "").trim();
    if (site) {
      const url = /^https?:\/\//i.test(site) ? site : `https://${site.replace(/\/.*$/, "")}/`;
      items = items.filter((i) => urlAllowed(url.replace(/^http:/i, "https:"), i.hosts));
    }
    //  누구와 함께 쓰나 — 공유 그룹 이름 · 옛 팀 공유 칸은 팀 이름.
    const shareName = new Map<string, string>([...groups.map((g) => [`group:${g.id}`, `공유 그룹 «${g.name}»`] as [string, string]), ...teams.map((t) => [`team:${t.id}`, `팀 ${t.name}(예전 팀 공유)`] as [string, string])]);
    const all = await listDevices(member);
    const devices = all.filter((d) => !d.revoked_at).length;
    const labelOf = new Map(all.map((d) => [d.key_id, d.label]));
    //  (#6211) 컴퓨터에만 있는 로그인은 그 컴퓨터 브라우저에서만 넣는다 — 그 컴퓨터의 데스크톱 앱이 지금 연결돼 있는지, browser_* 의 computer 에 줄 이름이 무엇인지 함께 준다.
    const browsers = browserRelay.hostsFor(relayKey(currentTenant()?.slug, member));
    const onComputers = (keys: string[]) => keys.map((k) => {
      const live = browsers.find((h) => h.vault_key === k);
      return { computer: live?.name ?? labelOf.get(k) ?? k.slice(0, 8), connected: !!live };
    });
    return {
      items: items.map((i) => ({
        id: i.id, title: i.title, hosts: i.hosts, fields: i.fields, ai: i.ai_policy, ai_label: AI_POLICY_LABEL[i.ai_policy],
        shared: i.owner.startsWith("member:") ? "나" : shareName.get(i.owner) ?? i.owner,
        stored: i.store === "device" ? `${i.holders.map((k) => labelOf.get(k)).filter(Boolean).join(" · ") || "어느"} 컴퓨터에만(그 컴퓨터 브라우저에서만 넣는다)` : "라이블리 서버",
        ...(i.store === "device" ? { on_computers: onComputers(i.holders) } : {}),
      })),
      devices,
      note: devices === 0
        ? "값을 받을 기기가 아직 없습니다 — 사람이 데스크톱 앱의 [암호 관리] ▸ [연결된 컴퓨터]에서 이 컴퓨터를 연결해야 browser_fill_secret 이 됩니다. " +
          "사람이 «데스크톱 앱에 저장해 뒀다» 고 하는데 목록이 비어 있으면, 그 컴퓨터가 연결 전이라 목록에 아직 안 올라간 것입니다 — 그 컴퓨터의 데스크톱 앱이 켜져 있으면 앱이 화면을 새로 실을 때 저절로 연결하고 올립니다([암호 관리]를 한 번 열어도 됩니다)."
        : items.length === 0 && site
          ? "이 사이트의 로그인이 없습니다 — vault_save_ask 로 사람에게 저장할지 물어보세요(사람이 데스크톱 앱 창에 직접 넣습니다). 사람이 원하지 않으면 browser_handoff."
          : "값은 보이지 않습니다. browser_fill_secret { item, field, ref } 로 넣으세요. on_computers 가 있는 로그인은 그 컴퓨터 브라우저에서만 넣습니다 — 다른 컴퓨터를 쓰고 있으면 computer 로 그 컴퓨터를 고른 뒤 로그인 화면을 여세요.",
    };
  },
};

// ── browser_fill_secret ────────────────────────────────────────────────────
const fillInput = {
  item: z.string().min(1).max(200).describe("암호 관리 칸 — vault_list 의 id 또는 이름 그대로"),
  field: z.enum(VAULT_FIELDS).describe("넣을 칸 — username(아이디) · password(비밀번호) · otp(지금의 일회용 번호)"),
  ref: z.string().min(1).max(16).describe("browser_read 가 준 입력칸 ref"),
  tab: z.string().max(16).optional().describe("탭 번호(browser_tabs 가 주는 tab). 생략하면 이 세션이 지금 쓰는 탭"),
  computer: computerField,
};
type FillInput = z.infer<z.ZodObject<typeof fillInput>>;

const OUTCOMES = new Set(["filled", "declined", "refused", "failed"]);

const browserFillSecret: Capability = {
  name: "browser_fill_secret",
  title: "브라우저에 암호 관리 값 넣기",
  description:
    "암호 관리 칸의 아이디 · 비밀번호 · 일회용 번호를 브라우저 탭 입력칸에 넣는다. 값은 AI 에게 오지 않는다. 데스크톱 앱이 그 사람의 기기 안에서 직접 친다. " +
    "칸에 적힌 사이트(https)가 아닌 탭에는 넣지 않는다. 규칙이 «매번 묻기» 면 사람이 앱에서 [넣기]를 누를 때까지 기다린다. " +
    "순서: browser_read 로 아이디 · 비밀번호 칸과 [로그인] 버튼 ref 를 **먼저 받아 둔다** → field=username, field=password 로 넣는다 → 받아 둔 ref 로 browser_act click. " +
    "값을 넣은 탭은 페이지가 바뀔 때까지 browser_eval · browser_console · browser_screenshot 이 막히고, browser_read 는 입력칸 값 없이 읽힌다. " +
    "AI 가 browser_eval 을 돌린 탭에는 넣지 않는다 — 페이지를 다시 연(browser_navigate) 뒤에 넣는다.",
  scope: "memory",
  input: fillInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/browser/fill_secret"], parse: (req) => {
    const r = z.object(fillInput).safeParse(req.body ?? {});
    if (!r.success) throw new HttpError(400, "입력이 올바르지 않습니다 — " + r.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(본문)"}: ${i.message}`).join(" · "));
    return r.data as Record<string, unknown>;
  } }] },
  handler: async (input: FillInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    await requireVaultOn();
    const member = memberOf(user);
    const field = input.field as VaultField;
    const { owners } = await ownerKeysOf(member);
    const item = pickItem(await listItems(owners), input.item);
    const session = ctx?.session ?? null;
    const refuse = async (status: number, reason: string, msg: string): Promise<never> => {
      await logUse({ item_id: item.id, member_id: member, session_id: session, field, outcome: "refused", reason });
      throw new HttpError(status, msg);
    };
    if (!item.fields.includes(field)) throw new HttpError(400, `«${item.title}» 칸에는 ${FIELD_LABEL[field]}이(가) 없습니다 — 들어 있는 것: ${item.fields.map((f) => FIELD_LABEL[f]).join(" · ") || "없음"}`);
    if (item.ai_policy === "never") {
      await refuse(403, "policy_never", `사람이 «${item.title}» 칸을 AI 에게 막아 두었습니다(규칙: 안 됨) — browser_handoff 로 사람에게 직접 입력을 부탁하세요.`);
    }
    const devices = await listDevices(member, { active: true });
    if (!devices.length) {
      await refuse(409, "no_device", "값을 받을 기기가 없습니다 — 사람이 데스크톱 앱의 [암호 관리] ▸ [연결된 컴퓨터]에서 이 컴퓨터를 연결해야 합니다. 등록 전에는 browser_handoff 로 사람에게 입력을 부탁하세요.");
    }
    //  (#6211) 명령이 갈 컴퓨터를 먼저 본다 — 그 컴퓨터에서 넣을 수 없는 로그인이면 화면에 보내기 전에 «어느 컴퓨터에서» 를 알려 준다.
    //   모르면 판정하지 않고 종전대로 화면(데스크톱 앱)이 판정한다 — 옛 화면이라 열쇠 번호를 안 알렸거나, 고를 컴퓨터가 없거나,
    //   이 세션의 컴퓨터가 방금 끊겨 다시 붙기를 기다리는 중일 때(pick 이 null — 그 뒤 하나 남은 컴퓨터로 옮겨 가도 앱이 제 파일로 거절한다).
    const target = browserRelay.pick(relayKey(currentTenant()?.slug, member), session, input.computer ?? null);
    const verdict = fillPlace(item, target, devices.map((d) => d.key_id), browserRelay.hostsFor(relayKey(currentTenant()?.slug, member)), new Map(devices.map((d) => [d.key_id, d.label])));
    if (verdict) await refuse(409, verdict.reason, verdict.message);
    let relayArgs: Record<string, unknown>;
    let waitMs: number;
    if (item.store === "device") {
      //  값은 그 컴퓨터에만 있다 — 서버는 칸 번호 · 칸 종류 · 서버 쪽 권한만 보낸다. 컴퓨터가 제 파일의 사이트 · 권한(더 엄한 쪽)으로 판정해 친다.
      //  값을 가진 컴퓨터 중 연결된 것 — 처음 저장한 컴퓨터 + 다른 컴퓨터 승인으로 받은 컴퓨터. 세션의 앱이 그중 하나여야 넣는다(앱이 판정).
      const holders = item.holders.filter((k) => devices.some((d) => d.key_id === k));
      const holder = holders.length ? devices.find((d) => d.key_id === holders[0]) : undefined;
      if (!holder) {
        await refuse(409, "device_gone", `«${item.title}» 은(는) 연결이 끊긴 컴퓨터에 저장된 로그인입니다 — 그 컴퓨터를 다시 연결하거나, 사람이 이 컴퓨터에 새로 저장해야 합니다(vault_save_ask). 그 전에는 browser_handoff.`);
      }
      const use = await logUse({ item_id: item.id, member_id: member, session_id: session, field, outcome: "sent" });
      relayArgs = {
        item: item.title, field, ref: input.ref, ...(input.tab ? { tab: input.tab } : {}), hosts: item.hosts, policy: item.ai_policy, use,
        //  key = 옛 앱(한 컴퓨터만 보던 판)이 읽는 자리 · keys = 값을 가진 연결된 컴퓨터 전부(새 앱).
        local: { item: item.id, key: (holder as { key_id: string }).key_id, keys: holders, member, field, policy: item.ai_policy },
      };
      waitMs = 150_000;
    } else {
      const value = await itemValue(item.id, field);
      if (value === null) throw new HttpError(400, `«${item.title}» 칸의 ${FIELD_LABEL[field]}을(를) 만들지 못했습니다 — 사람에게 칸을 확인해 달라고 하세요`);
      const use = await logUse({ item_id: item.id, member_id: member, session_id: session, field, outcome: "sent" });
      const payload: FillPayload = {
        v: 1, value, field, hosts: item.hosts, item: item.title, policy: item.ai_policy === "always" ? "always" : "ask", use, exp: Date.now() + FILL_TTL_MS,
      };
      const sealed = Object.fromEntries(devices.map((d) => [d.key_id, sealFill(d, payload)]));
      relayArgs = { item: item.title, field, ref: input.ref, ...(input.tab ? { tab: input.tab } : {}), hosts: item.hosts, policy: payload.policy, use, sealed };
      waitMs = payload.policy === "ask" ? 150_000 : 40_000;
    }
    const use = Number(relayArgs.use);
    let out: Record<string, unknown>;
    try {
      out = (await browserRun(user, ctx, "fill_secret", { ...relayArgs, ...(input.computer ? { computer: input.computer } : {}) }, waitMs)) as Record<string, unknown>;
    } catch (e) {
      //  시간이 넘어도 기기는 아직 사람의 답을 기다리다 나중에 넣을 수 있다 — 기록에 그렇게 적는다(«안 넣었다» 로 단정하지 않는다).
      await finishUse(use, "failed", ("답을 받지 못했습니다(기기가 나중에 넣었을 수 있음) — " + String((e as Error)?.message || e)).slice(0, 300), null);
      throw e;
    }
    const outcome = OUTCOMES.has(String(out?.outcome)) ? String(out.outcome) as "filled" | "declined" | "refused" | "failed" : "failed";
    const reason = typeof out?.reason === "string" ? out.reason.slice(0, 300) : null;
    const host = typeof out?.host === "string" ? out.host.slice(0, 200) : null;
    await finishUse(use, outcome, reason, host);
    if (outcome === "filled") await touchItem(item.id);
    const base = { item: item.title, field, ref: input.ref, tab: out?.tab ?? null, outcome };
    if (outcome === "filled") {
      return { ...base, ok: true, note: "넣었습니다(값은 기기 안에서만 다뤘습니다). 이 탭은 페이지가 바뀔 때까지 eval · console · 화면 찍기가 막히고 읽기는 값 없이 됩니다 — 받아 둔 ref 로 [로그인]을 누르세요." };
    }
    if (outcome === "declined") return { ...base, ok: false, note: "사람이 [거절]했습니다 — 같은 값을 다시 부탁하지 말고 무엇을 하려던 건지 사람에게 물으세요." };
    return { ...base, ok: false, note: reason || "넣지 못했습니다" };
  },
};

// ── vault_save_ask ─────────────────────────────────────────────────────────
const saveAskInput = {
  title: z.string().max(120).optional().describe("저장 창에 미리 채울 이름 — 예 «깃허브 회사 계정». 사람이 고칠 수 있다"),
  message: z.string().max(400).optional().describe("저장 창에 보일 한 줄 — 왜 저장을 부탁하는지. 예 «다음부터 제가 대신 로그인할 수 있게 저장해 둘까요?»"),
  tab: z.string().max(16).optional().describe("로그인 화면이 열린 탭(browser_tabs 의 tab). 생략하면 이 세션이 지금 쓰는 탭 — 그 탭의 실제 주소가 저장할 사이트가 된다"),
  wait_seconds: z.number().int().min(30).max(880).optional().describe("사람이 저장 창을 끝낼 때까지 기다릴 최대 초(기본 300)"),
  computer: computerField,
};
type SaveAskInput = z.infer<z.ZodObject<typeof saveAskInput>>;

const vaultSaveAsk: Capability = {
  name: "vault_save_ask",
  title: "암호 관리 — 사람에게 로그인 저장 부탁",
  description:
    "이 사이트의 로그인이 암호 관리에 없을 때(vault_list) 사람에게 «저장할까요?» 를 묻는다. 사람의 데스크톱 앱이 직접 저장 창을 띄우고, " +
    "사람이 아이디 · 비밀번호 · 2단계 인증 키 · AI 사용 권한을 넣고 [저장] 또는 [저장 안 함]을 고른다. " +
    "값은 그 컴퓨터의 키체인에만 저장된다 — AI 에게도 라이블리 서버에도 오지 않는다. 사이트는 탭의 실제 주소(https)로 정해진다(AI 가 고르지 않는다). " +
    "저장되면 칸 id 와 where(서버가 만든 «어디에 저장됐나» 문장)가 돌아온다 — where 를 사람에게 그대로 전하고, 이어서 browser_fill_secret { item: id, field, ref } 로 넣는다. " +
    "사람이 [저장 안 함]을 고르면 다시 묻지 말고 browser_handoff 로 직접 로그인을 부탁한다. " +
    "사람이 handoff 로 방금 로그인을 끝냈다면, 다음에 다시 치지 않게 이 도구로 저장할지 물어볼 수 있다. 세션 안에서만 부를 수 있다.",
  scope: "memory",
  input: saveAskInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/vault-ai/save-ask"], parse: (req) => {
    const r = z.object(saveAskInput).safeParse(req.body ?? {});
    if (!r.success) throw new HttpError(400, "입력이 올바르지 않습니다 — " + r.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(본문)"}: ${i.message}`).join(" · "));
    return r.data as Record<string, unknown>;
  } }] },
  handler: async (input: SaveAskInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    await requireVaultOn();
    const member = memberOf(user);
    if (!ctx?.session) throw new HttpError(400, "vault_save_ask 는 세션 안에서만 부를 수 있습니다 — 저장 창은 그 세션을 보는 사람의 데스크톱 앱에 뜹니다.");
    //  연결된 컴퓨터가 아직 없어도 묻는다(#6211) — 화면(web/v2/browser-host.ts opSaveLogin)이 저장 창을 띄우고, 사람이 [저장]한 **뒤에만**
    //   이 컴퓨터를 [연결된 컴퓨터]에 올린다(사람이 로그인한 화면의 세션으로만 — 서버 문은 그대로다). AI 의 부탁만으로는 연결하지 않는다.
    //   못 올리면 화면이 왜 못 했는지 돌려준다(값은 그 컴퓨터에 남는다).
    const devices = await listDevices(member, { active: true });
    const w = input.wait_seconds ?? 300;
    const out = (await browserRun(user, ctx, "save_login", {
      ...(input.title ? { title: input.title } : {}), ...(input.message ? { message: input.message } : {}), ...(input.tab ? { tab: input.tab } : {}), member,
      //  연결된(끊기지 않은) 컴퓨터의 열쇠 번호 — 화면이 «지금 이 컴퓨터가 그중 하나인가» 를 보고, 아니면 사람이 [저장]한 뒤 연결한다.
      keys: devices.map((d) => d.key_id),
      ...(input.computer ? { computer: input.computer } : {}),
    }, (w + 20) * 1_000)) as Record<string, unknown>;
    const outcome = String(out?.outcome || "failed");
    if (outcome === "declined") {
      return { outcome, ok: false, note: "사람이 저장하지 않았습니다 — 같은 부탁을 다시 하지 말고, 로그인이 필요하면 browser_handoff 로 사람에게 직접 입력을 부탁하세요." };
    }
    if (outcome !== "saved") return { outcome: outcome === "refused" ? "refused" : "failed", ok: false, note: typeof out?.reason === "string" ? out.reason.slice(0, 300) : "저장하지 못했습니다" };
    //  컴퓨터의 서명을 확인하고(AI · 화면이 꾸며 낸 결과가 아닌가) 메타를 등록한다 — 화면이 이미 올렸으면 같은 내용으로 고친다(멱등).
    const m = parseLocalMeta(out.meta);
    const dev = await deviceByKey(member, m.key_id);
    const why = localMetaVerdict(m, out.sig, member, dev);
    if (why) throw new HttpError(502, `저장 결과를 확인하지 못했습니다 — ${why}`);
    if (!(await getItem(m.id)) && (await listItems((await ownerKeysOf(member)).owners)).length >= MAX_ITEMS) throw new HttpError(409, `칸은 ${MAX_ITEMS}개까지입니다`);
    const r = await putDeviceItem(`member:${member}`, m, member);
    if ("conflict" in r) throw new HttpError(409, r.conflict);
    if (r.stale) throw new HttpError(409, "이 로그인은 서버에 더 나중에 고친 내용이 있어 이번 저장 내용을 목록에 올리지 못했습니다 — 사람에게 [암호 관리]에서 확인해 달라고 하세요(컴퓨터 시계가 맞는지도).");
    const it = r.item;
    return {
      outcome: "saved", ok: true,
      item: { id: it.id, title: it.title, hosts: it.hosts, fields: it.fields, ai: it.ai_policy, ai_label: AI_POLICY_LABEL[it.ai_policy] },
      where: whereSentence(it.title, (dev as { label: string }).label, AI_POLICY_LABEL[it.ai_policy], it.hosts),
      view: `#/passwords?item=${encodeURIComponent(it.id)}`,
      note: it.ai_policy === "never"
        ? "사람이 «쓰지 않음» 으로 저장했습니다 — AI 는 이 로그인을 넣을 수 없습니다. 로그인이 필요하면 browser_handoff."
        : `이제 browser_fill_secret { item: "${it.id}", field, ref } 로 넣으세요 — 값은 AI 에게 보이지 않습니다. where 를 사람에게 그대로 전하세요.`,
    };
  },
};

// ── org_vault_set — 워크스페이스 스위치 ─────────────────────────────────────
const actorOf = (u: LivelyUser): string => u?.userId || u?.email || "unknown";

const vaultSet: Capability = {
  name: "org_vault_set",
  title: "암호 관리 켜기/끄기",
  description: "이 워크스페이스에서 암호 관리(사이트 로그인 칸 · 「암호 관리」 앱 · AI 도구 vault_list · browser_fill_secret · vault_save_ask)를 켜거나 끈다. 기본은 켜짐. "
    + "켜면 /api/ui/vault/* 가 열리고 앱 찾기 · [나] 창에 「암호 관리」 가 서고(화면을 새로 고친 뒤) 세션의 도구 목록에 두 도구가 실린다(새로 붙는 세션부터). "
    + "끄면 저장한 칸 · 기기 · 기록은 그대로 남고 길만 닫힌다. 관리자만 · 앱의 자격으로는 못 바꾼다. 지금 값은 GET /api/ui/me 의 vault.",
  scope: "admin",
  mutates: true,
  input: { enabled: z.boolean().describe("true = 켠다 · false = 끈다(저장한 칸은 남는다)") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/org/vault"], parse: (req) => req.body ?? {} }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    if (user?.appId) throw new HttpError(403, "앱의 자격으로는 암호 관리를 켜거나 끌 수 없습니다 — 관리자가 바꿉니다");
    if (typeof input?.enabled !== "boolean") throw new HttpError(400, "enabled 는 true · false 형식이어야 합니다");
    const out = await setVaultEnabled(input.enabled, actorOf(user), ctx?.source ?? "web", { tokenHashPrefix: ctx?.tokenHashPrefix ?? null, ip: ctx?.ip ?? null });
    //  켰으면 「암호 관리」 앱의 빌트인 패키지를 지금 깐다(부팅의 시딩은 꺼진 워크스페이스를 건너뛰었다). 못 깔아도 스위치는 켜진 채다 —
    //   화면은 앱 행 없이도 서고(web/v2/main.ts), 다음 부팅의 시딩이 다시 깐다.
    let app: "installed" | "unchanged" | "failed" | null = null;
    if (out.enabled) {
      try {
        const { seedBuiltinApps } = await import("../apps/seed.js");   // 부를 때 불러온다 — 등록부가 뜰 때 앱 설치 코어까지 끌어오지 않는다
        const r = await seedBuiltinApps(undefined, undefined, { only: [VAULT_APP_ID] });
        const { getApp } = await import("../org/store/apps.js");
        app = r.seeded.includes(VAULT_APP_ID) || r.updated.includes(VAULT_APP_ID) ? "installed" : (await getApp(VAULT_APP_ID)) ? "unchanged" : "failed";
      } catch (err) { logger.warn({ err }, "암호 관리 앱 패키지 설치 실패(스위치는 켜졌다 — 다음 부팅의 시딩이 다시 깐다)"); app = "failed"; }
    }
    return { ...out, app };
  },
};

export const vaultCapabilities: Capability[] = [vaultList, browserFillSecret, vaultSaveAsk, vaultSet];

//  세션에 싣는 두 도구는 암호 관리가 켜진 워크스페이스에만 있다 — 세션의 도구 목록과 보여 주는 목록(관리 화면의 도구 · 자동 승인)이 이 묶음을 읽는다(mcp/mcp-surface).
addToolGate(VAULT_MCP_TOOL_NAMES, vaultEnabled);
