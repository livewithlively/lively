// 암호 관리(#5918) — AI 가 쓰는 두 툴. AI 는 **값을 보지 않는다**: 칸의 이름 · 사이트 · 규칙만 보고, 넣기는 이름으로 부탁한다.
//
//  · vault_list — 내가(이 토큰의 구성원이) 쓸 수 있는 칸: 이름 · 사이트 · 들어 있는 칸 종류 · AI 규칙. 아이디도 보여 주지 않는다.
//  · browser_fill_secret — 칸 하나의 값(아이디 · 비밀번호 · 지금의 일회용 번호)을 브라우저 탭의 입력칸에 넣는다.
//     값은 서버에서 곧바로 그 사람의 기기 열쇠로 잠가(vault/seal.ts) 브라우저 중계로 보낸다. 데스크톱 앱 메인만 열고,
//     메인이 ① 그 탭의 실제 주소가 칸의 사이트(https)인지 ② «매번 묻기» 면 사람이 [넣기]를 눌렀는지 ③ 입력칸이 그 종류인지 본 뒤 직접 친다.
//     결과에는 값이 없다. 넣은 탭은 페이지가 바뀔 때까지 eval · console 이 막히고 읽기는 값 없이 된다(web/v2/browser-host.ts).
//  칸을 만들고 고치는 길은 AI 에게 없다(사람 화면 · vault/routes.ts). ai_policy=never 칸은 이 툴로 쓸 수 없다.
//  두 툴은 암호 관리가 켜진 워크스페이스에만 있다(vault/enabled.ts · 기본 꺼짐) — 꺼진 곳에서는 도구 목록에 없고 불러도 404 다.
//  org_vault_set — 그 스위치를 바꾸는 관리자 창구(REST 만 · 세션의 도구 목록에는 싣지 않는다).
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { APP_PRINCIPAL_REFUSAL, isAppPrincipal } from "../browser/relay.js";
import { run as browserRun } from "./browser.js";
import { AI_POLICY_LABEL, FIELD_LABEL, VAULT_FIELDS, urlAllowed, type VaultField } from "../vault/plan.js";
import { sealFill, type FillPayload } from "../vault/seal.js";
import { finishUse, itemValue, listDevices, listItems, logUse, ownerKeysOf, touchItem, type VaultItem } from "../vault/store.js";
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
    "규칙 «안 됨» 칸은 AI 가 쓸 수 없다 — browser_handoff 로 사람에게 넘긴다. 칸이 없으면 사람에게 [암호 관리]에 넣어 달라고 한다.",
  scope: "memory",
  mutates: false,
  input: listInput,
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/vault-ai/list"], parse: (req) => ({ site: typeof req.query.site === "string" ? req.query.site : undefined }) }] },
  handler: async (input: z.infer<z.ZodObject<typeof listInput>>, user: LivelyUser) => {
    await requireVaultOn();
    const member = memberOf(user);
    const { owners, teams } = await ownerKeysOf(member);
    let items = await listItems(owners);
    const site = String(input.site || "").trim();
    if (site) {
      const url = /^https?:\/\//i.test(site) ? site : `https://${site.replace(/\/.*$/, "")}/`;
      items = items.filter((i) => urlAllowed(url.replace(/^http:/i, "https:"), i.hosts));
    }
    const teamName = new Map(teams.map((t) => [`team:${t.id}`, t.name]));
    const devices = (await listDevices(member, { active: true })).length;
    return {
      items: items.map((i) => ({
        id: i.id, title: i.title, hosts: i.hosts, fields: i.fields, ai: i.ai_policy, ai_label: AI_POLICY_LABEL[i.ai_policy],
        shared: i.owner.startsWith("team:") ? `팀 ${teamName.get(i.owner) ?? i.owner}` : "나",
      })),
      devices,
      note: devices === 0
        ? "값을 받을 기기가 아직 없습니다 — 사람이 데스크톱 앱의 [암호 관리] ▸ [연결된 컴퓨터]에서 이 컴퓨터를 연결해야 browser_fill_secret 이 됩니다."
        : "값은 보이지 않습니다. browser_fill_secret { item, field, ref } 로 넣으세요.",
    };
  },
};

// ── browser_fill_secret ────────────────────────────────────────────────────
const fillInput = {
  item: z.string().min(1).max(200).describe("암호 관리 칸 — vault_list 의 id 또는 이름 그대로"),
  field: z.enum(VAULT_FIELDS).describe("넣을 칸 — username(아이디) · password(비밀번호) · otp(지금의 일회용 번호)"),
  ref: z.string().min(1).max(16).describe("browser_read 가 준 입력칸 ref"),
  tab: z.string().max(16).optional().describe("탭 번호(browser_tabs 가 주는 tab). 생략하면 이 세션이 지금 쓰는 탭"),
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
    const value = await itemValue(item.id, field);
    if (value === null) throw new HttpError(400, `«${item.title}» 칸의 ${FIELD_LABEL[field]}을(를) 만들지 못했습니다 — 사람에게 칸을 확인해 달라고 하세요`);
    const use = await logUse({ item_id: item.id, member_id: member, session_id: session, field, outcome: "sent" });
    const payload: FillPayload = {
      v: 1, value, field, hosts: item.hosts, item: item.title, policy: item.ai_policy === "always" ? "always" : "ask", use, exp: Date.now() + FILL_TTL_MS,
    };
    const sealed = Object.fromEntries(devices.map((d) => [d.key_id, sealFill(d, payload)]));
    let out: Record<string, unknown>;
    try {
      out = (await browserRun(user, ctx, "fill_secret", {
        item: item.title, field, ref: input.ref, ...(input.tab ? { tab: input.tab } : {}), hosts: item.hosts, policy: payload.policy, use, sealed,
      }, payload.policy === "ask" ? 150_000 : 40_000)) as Record<string, unknown>;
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

// ── org_vault_set — 워크스페이스 스위치 ─────────────────────────────────────
const actorOf = (u: LivelyUser): string => u?.userId || u?.email || "unknown";

const vaultSet: Capability = {
  name: "org_vault_set",
  title: "암호 관리 켜기/끄기",
  description: "이 워크스페이스에서 암호 관리(사이트 로그인 칸 · 「암호 관리」 앱 · AI 도구 vault_list · browser_fill_secret)를 켜거나 끈다. 기본은 꺼짐. "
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

export const vaultCapabilities: Capability[] = [vaultList, browserFillSecret, vaultSet];

//  세션에 싣는 두 도구는 암호 관리가 켜진 워크스페이스에만 있다 — 세션의 도구 목록과 보여 주는 목록(관리 화면의 도구 · 자동 승인)이 이 묶음을 읽는다(mcp/mcp-surface).
addToolGate(VAULT_MCP_TOOL_NAMES, vaultEnabled);
