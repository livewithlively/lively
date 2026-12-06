// 암호 관리(#5918) — 사람 화면(web/v2/passwords.ts)이 부르는 길. 모든 길이 사람 문(gate.ts requireVaultHuman)을 지난다.
//
//  · GET  /api/ui/vault/state                  내 칸 · 팀 칸(아이디까지 — 비밀번호 · 씨앗은 없다) · 내 기기 · 속한 팀
//  · POST /api/ui/vault/items                  칸 만들기 { scope: me | team:<id>, title, hosts, username?, password?, otp?, note?, ai_policy? }
//  · POST /api/ui/vault/items/:id              칸 고치기(준 것만) · /delete 지우기 · /reveal { field } 값 보기(일회용 번호는 지금 번호)
//  · GET  /api/ui/vault/uses?item=<id>         AI 가 쓴 기록(볼 수 있는 칸들 — 값은 없다)
//  · POST /api/ui/vault/devices                이 기기 등록 { label, enc_pub, sign_pub, ts, proof } · /devices/:id/revoke 끊기
//  · POST /api/ui/vault/local-items            이 컴퓨터에 둔 개인 로그인의 메타 { meta, sig } — 값은 없다. 그 컴퓨터의 서명일 때만(local.ts)
//
// 개인 로그인(scope me)은 서버에 값을 두지 않는다(원준 2026-12-06) — 데스크톱 앱이 제 컴퓨터에 저장하고 메타만 올린다.
//  그래서 /items 로 개인 칸을 새로 만드는 길은 막았다(personal_on_device). 팀 공용 칸은 종전대로 서버(secret-box)다.
//  컴퓨터 보관 칸은 reveal · 값 고치기가 없다(서버에 값이 없다) — 그 컴퓨터의 데스크톱 앱 창에서 보고 고친다. 지우기는 무덤표다.
//
// 왜 capability 가 아니라 라우트인가: 이 길들은 AI 표면에 두면 안 된다(사람만). MCP 에 없고, REST 어댑터의 공통 문(토큰이면 통과)을 타지 않는다.
//  AI 가 쓰는 것은 capabilities/vault.ts 의 vault_list · browser_fill_secret 둘뿐이다(값을 보지 않는다).
// 모든 길은 암호 관리가 켜진 워크스페이스에서만 열린다(vault/enabled.ts · 기본 꺼짐) — 꺼진 곳에서는 404 { code: not_enabled }.
import type express from "express";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../capabilities/rest-util.js";
import { logger } from "../log.js";
import { REGISTER_NEEDS_SESSION, requireVaultHuman } from "./gate.js";
import { VAULT_OFF, vaultEnabled } from "./enabled.js";
import { MAX_ITEMS, normalizeItemInput, ownerOfScope, VAULT_FIELDS, type VaultField } from "./plan.js";
import { keyIdOf, registerMessage, validPublicKey, verifySig } from "./seal.js";
import { localMetaVerdict, parseLocalMeta } from "./local.js";
import {
  addDevice, createItem, deleteItem, deviceByKey, getItem, itemValue, listDevices, listItems, listUses, otpPeriod, ownerKeysOf, putDeviceItem, revokeDevice,
  tombstoneItem, tombstonesFor, updateItem, type VaultItem,
} from "./store.js";

const MAX_DEVICES = 10;

/** 옛 개인 칸(서버 보관 · 2026-12-06 전에 만든 것)에 새 값을 넣는 길도 막는다 — 지우는 것(null)만 된다(격리 리뷰 2026-12-06 막음 1번). */
export const LEGACY_PERSONAL_VALUE =
  "라이블리 서버에 저장된 옛 개인 로그인에는 새 값을 넣지 않습니다 — 개인 비밀번호는 이제 각자 컴퓨터의 키체인에만 둡니다. 데스크톱 앱 [암호 관리]에서 이 로그인을 [이 컴퓨터에 다시 저장]한 뒤 옛 것을 지우세요.";
export const PERSONAL_ON_DEVICE =
  "개인 로그인은 라이블리 서버에 두지 않습니다 — 라이블리 데스크톱 앱의 [암호 관리]에서 [새 로그인]을 누르면 그 컴퓨터에만 저장합니다(값이 서버와 AI 에게 가지 않습니다). 팀 금고의 공용 로그인만 여기서 저장합니다.";
/** 컴퓨터 보관 칸 — 서버에는 값이 없다. */
const deviceItemRefusal = (it: VaultItem, label: string | null): HttpError =>
  new HttpError(400, `«${it.title}» 의 값은 ${label ? `${label} 컴퓨터` : "그 컴퓨터"}에만 있습니다 — 그 컴퓨터의 라이블리 데스크톱 앱 [암호 관리]에서 [보기 · 고치기]로 보고 고칩니다.`, { body: { code: "device_item" } });

type H = (req: express.Request, res: express.Response) => Promise<unknown>;

function send(fn: H): express.RequestHandler {
  return (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    fn(req, res).then((out) => { if (!res.headersSent) res.json(out); }).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status >= 500) logger.error({ err: String((e as Error)?.stack || e) }, "[vault] 처리 실패");
      const code = e instanceof HttpError ? e.body?.code : undefined;
      if (!res.headersSent) res.status(status).json({ error: status >= 500 ? "암호 관리 처리에 실패했습니다" : (e as Error).message, ...(code ? { code } : {}) });
    });
  };
}

/** 컴퓨터 보관 칸의 컴퓨터 이름(끊긴 기기 포함). */
async function deviceLabelOf(member: string, it: VaultItem): Promise<string | null> {
  if (!it.device_key) return null;
  return (await listDevices(member)).find((d) => d.key_id === it.device_key)?.label ?? null;
}

/** 이 사람이 볼 수 있는 칸인가 — 아니면 없는 것과 같다(404). */
async function visibleItem(member: string, id: string) {
  const { owners } = await ownerKeysOf(member);
  const it = await getItem(id);
  if (!it || !owners.includes(it.owner)) throw new HttpError(404, "그런 칸이 없습니다");
  return it;
}

export function registerVaultRoutes(
  app: express.Express,
  mw: express.RequestHandler[],
  userOf: (req: express.Request) => LivelyUser | undefined,
): void {
  //  켜져 있는지를 사람 문보다 먼저 본다 — 꺼진 워크스페이스에서는 누가 와도 같은 404 다(이 기능이 없는 것과 같다).
  const human = async (req: express.Request) => {
    if (!(await vaultEnabled())) throw new HttpError(404, VAULT_OFF, { body: { code: "not_enabled" } });
    return requireVaultHuman(req, userOf(req));
  };

  app.get("/api/ui/vault/state", ...mw, send(async (req) => {
    const h = await human(req);
    const { owners, teams } = await ownerKeysOf(h.member);
    const items = await listItems(owners);
    const allDevices = await listDevices(h.member);
    const labelOf = new Map(allDevices.map((d) => [d.key_id, d.label]));
    //  아이디는 서버 칸만(팀 공용 · 옛 개인 칸) — 컴퓨터 보관 칸은 서버에 아이디도 없다.
    const withUser = await Promise.all(items.map(async (it) => ({
      ...it,
      username: it.store === "server" && it.fields.includes("username") ? await itemValue(it.id, "username").catch(() => null) : null,
      device_label: it.store === "device" && it.device_key ? labelOf.get(it.device_key) ?? null : null,
    })));
    const devices = allDevices.map(({ enc_pub: _e, sign_pub: _s, ...d }) => d);
    //  이 컴퓨터(서명한 기기)의 칸 중 다른 곳에서 지운 것 — 화면이 데스크톱 앱에 넘겨 그 컴퓨터의 파일에서도 지우게 한다.
    const tombstones = h.device ? await tombstonesFor(`member:${h.member}`, h.device.key_id) : [];
    return { me: h.member, via: h.via, this_device: h.device?.key_id ?? null, teams, items: withUser, devices, tombstones };
  }));

  app.post("/api/ui/vault/items", ...mw, send(async (req) => {
    const h = await human(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { owners, teams } = await ownerKeysOf(h.member);
    const owner = ownerOfScope(body.scope, h.member, teams.map((t) => t.id));
    if (owner === `member:${h.member}`) throw new HttpError(400, PERSONAL_ON_DEVICE, { body: { code: "personal_on_device" } });
    if ((await listItems(owners)).length >= MAX_ITEMS) throw new HttpError(409, `칸은 ${MAX_ITEMS}개까지입니다`);
    const p = normalizeItemInput(body, true);
    return { item: await createItem(owner, p, h.member) };
  }));

  app.post("/api/ui/vault/items/:id", ...mw, send(async (req) => {
    const h = await human(req);
    const it = await visibleItem(h.member, String(req.params.id));
    if (it.store === "device") throw deviceItemRefusal(it, await deviceLabelOf(h.member, it));
    const p = normalizeItemInput(req.body ?? {}, false);
    if (it.owner === `member:${h.member}` && VAULT_FIELDS.some((f) => typeof p[f] === "string")) {
      throw new HttpError(400, LEGACY_PERSONAL_VALUE, { body: { code: "personal_on_device" } });
    }
    const after = { username: it.fields.includes("username"), password: it.fields.includes("password"), otp: it.fields.includes("otp") };
    for (const f of VAULT_FIELDS) if (p[f] !== undefined) after[f] = p[f] !== null;
    if (!after.username && !after.password && !after.otp) throw new HttpError(400, "아이디 · 비밀번호 · 일회용 번호 씨앗을 모두 비울 수는 없습니다 — 칸을 지우려면 [지우기]");
    return { item: await updateItem(it.id, p, h.member) };
  }));

  app.post("/api/ui/vault/items/:id/delete", ...mw, send(async (req) => {
    const h = await human(req);
    const it = await visibleItem(h.member, String(req.params.id));
    return { ok: it.store === "device" ? await tombstoneItem(it.id, h.member) : await deleteItem(it.id) };
  }));

  app.post("/api/ui/vault/items/:id/reveal", ...mw, send(async (req) => {
    const h = await human(req);
    const it = await visibleItem(h.member, String(req.params.id));
    if (it.store === "device") throw deviceItemRefusal(it, await deviceLabelOf(h.member, it));
    const field = String((req.body as Record<string, unknown> | undefined)?.field || "") as VaultField;
    if (!VAULT_FIELDS.includes(field)) throw new HttpError(400, "field 는 username · password · otp 중 하나입니다");
    const value = await itemValue(it.id, field);
    if (value === null) throw new HttpError(404, "이 칸에는 그 값이 없습니다");
    if (field !== "otp") return { value };
    //  일회용 번호는 남은 초까지(화면이 바뀌는 때를 안다). 씨앗은 돌려주지 않는다.
    const period = await otpPeriod(it.id);
    return { value, seconds_left: period - Math.floor(Date.now() / 1000) % period };
  }));

  app.get("/api/ui/vault/uses", ...mw, send(async (req) => {
    const h = await human(req);
    const { owners } = await ownerKeysOf(h.member);
    const items = await listItems(owners);
    const only = typeof req.query.item === "string" ? req.query.item : "";
    const ids = items.map((i) => i.id).filter((id) => !only || id === only);
    return { uses: await listUses(ids, Number(req.query.limit) || 200) };
  }));

  app.post("/api/ui/vault/devices", ...mw, send(async (req) => {
    const h = await human(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const label = String(b.label ?? "").trim().slice(0, 80) || "데스크톱 앱";
    if (!validPublicKey("X25519", b.enc_pub) || !validPublicKey("Ed25519", b.sign_pub)) throw new HttpError(400, "기기 공개 열쇠의 모양이 맞지 않습니다");
    const ts = Number(b.ts);
    if (!(Math.abs(Date.now() - ts) <= 120_000)) throw new HttpError(400, "등록 요청이 오래됐습니다 — 다시 누르세요");
    //  이 기기가 그 서명 열쇠를 쥐고 있는가(남의 공개 열쇠를 제 것처럼 올리지 못하게).
    if (!verifySig(b.sign_pub, registerMessage(h.member, ts, b.enc_pub, b.sign_pub), String(b.proof ?? ""))) throw new HttpError(400, "기기 서명이 맞지 않습니다");
    const keyId = keyIdOf(b.sign_pub);
    const active = await listDevices(h.member, { active: true });
    const same = active.find((d) => d.key_id === keyId);
    if (same) return { device: { id: same.id, key_id: same.key_id, label: same.label }, existed: true };
    //  새 열쇠는 웹 로그인 세션에서만 — 기기 서명으로 들어온 요청(②)은 이미 등록된 그 열쇠만 다시 올릴 수 있다(gate.ts 머리말).
    if (h.via !== "session") throw new HttpError(403, REGISTER_NEEDS_SESSION);
    if (active.length >= MAX_DEVICES) throw new HttpError(409, `기기는 ${MAX_DEVICES}대까지입니다 — 안 쓰는 기기를 먼저 끊으세요`);
    const d = await addDevice({ member_id: h.member, key_id: keyId, label, enc_pub: b.enc_pub, sign_pub: b.sign_pub });
    return { device: { id: d.id, key_id: d.key_id, label: d.label }, existed: false };
  }));

  //  이 컴퓨터에 둔 개인 로그인의 메타 — 값은 없다. 서명이 이 사람의 끊기지 않은 그 컴퓨터 것이고 ±5분 안일 때만 만들고 고친다.
  app.post("/api/ui/vault/local-items", ...mw, send(async (req) => {
    const h = await human(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const m = parseLocalMeta(b.meta);
    const why = localMetaVerdict(m, b.sig, h.member, await deviceByKey(h.member, m.key_id));
    if (why) throw new HttpError(403, why);
    const owner = `member:${h.member}`;
    const existing = await getItem(m.id);
    if (!existing && (await listItems((await ownerKeysOf(h.member)).owners)).length >= MAX_ITEMS) throw new HttpError(409, `칸은 ${MAX_ITEMS}개까지입니다`);
    const r = await putDeviceItem(owner, m, h.member);
    if ("conflict" in r) throw new HttpError(409, r.conflict);
    return { item: r.item, created: r.created };
  }));

  app.post("/api/ui/vault/devices/:id/revoke", ...mw, send(async (req) => {
    const h = await human(req);
    if (!(await revokeDevice(h.member, String(req.params.id), h.member))) throw new HttpError(404, "그런 기기가 없습니다");
    return { ok: true };
  }));
}
