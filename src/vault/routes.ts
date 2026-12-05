// 암호 관리(#5918) — 사람 화면(web/v2/passwords.ts)이 부르는 길. 모든 길이 사람 문(gate.ts requireVaultHuman)을 지난다.
//
//  · GET  /api/ui/vault/state                  내 칸 · 팀 칸(아이디까지 — 비밀번호 · 씨앗은 없다) · 내 기기 · 속한 팀
//  · POST /api/ui/vault/items                  칸 만들기 { scope: me | team:<id>, title, hosts, username?, password?, otp?, note?, ai_policy? }
//  · POST /api/ui/vault/items/:id              칸 고치기(준 것만) · /delete 지우기 · /reveal { field } 값 보기(일회용 번호는 지금 번호)
//  · GET  /api/ui/vault/uses?item=<id>         AI 가 쓴 기록(볼 수 있는 칸들 — 값은 없다)
//  · POST /api/ui/vault/devices                이 기기 등록 { label, enc_pub, sign_pub, ts, proof } · /devices/:id/revoke 끊기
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
import { normalizeItemInput, ownerOfScope, VAULT_FIELDS, type VaultField } from "./plan.js";
import { keyIdOf, registerMessage, validPublicKey, verifySig } from "./seal.js";
import {
  addDevice, createItem, deleteItem, getItem, itemValue, listDevices, listItems, listUses, otpPeriod, ownerKeysOf, revokeDevice, updateItem,
} from "./store.js";

const MAX_DEVICES = 10;
const MAX_ITEMS = 2000;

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
    const withUser = await Promise.all(items.map(async (it) => ({
      ...it, username: it.fields.includes("username") ? await itemValue(it.id, "username").catch(() => null) : null,
    })));
    const devices = (await listDevices(h.member)).map(({ enc_pub: _e, sign_pub: _s, ...d }) => d);
    return { me: h.member, via: h.via, this_device: h.device?.key_id ?? null, teams, items: withUser, devices };
  }));

  app.post("/api/ui/vault/items", ...mw, send(async (req) => {
    const h = await human(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { owners, teams } = await ownerKeysOf(h.member);
    const owner = ownerOfScope(body.scope, h.member, teams.map((t) => t.id));
    if ((await listItems(owners)).length >= MAX_ITEMS) throw new HttpError(409, `칸은 ${MAX_ITEMS}개까지입니다`);
    const p = normalizeItemInput(body, true);
    return { item: await createItem(owner, p, h.member) };
  }));

  app.post("/api/ui/vault/items/:id", ...mw, send(async (req) => {
    const h = await human(req);
    const it = await visibleItem(h.member, String(req.params.id));
    const p = normalizeItemInput(req.body ?? {}, false);
    const after = { username: it.fields.includes("username"), password: it.fields.includes("password"), otp: it.fields.includes("otp") };
    for (const f of VAULT_FIELDS) if (p[f] !== undefined) after[f] = p[f] !== null;
    if (!after.username && !after.password && !after.otp) throw new HttpError(400, "아이디 · 비밀번호 · 일회용 번호 씨앗을 모두 비울 수는 없습니다 — 칸을 지우려면 [지우기]");
    return { item: await updateItem(it.id, p, h.member) };
  }));

  app.post("/api/ui/vault/items/:id/delete", ...mw, send(async (req) => {
    const h = await human(req);
    const it = await visibleItem(h.member, String(req.params.id));
    return { ok: await deleteItem(it.id) };
  }));

  app.post("/api/ui/vault/items/:id/reveal", ...mw, send(async (req) => {
    const h = await human(req);
    const it = await visibleItem(h.member, String(req.params.id));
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

  app.post("/api/ui/vault/devices/:id/revoke", ...mw, send(async (req) => {
    const h = await human(req);
    if (!(await revokeDevice(h.member, String(req.params.id), h.member))) throw new HttpError(404, "그런 기기가 없습니다");
    return { ok: true };
  }));
}
