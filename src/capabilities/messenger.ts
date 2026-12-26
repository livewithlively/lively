// 메신저 대화(#6668) — 관리 도구와 본인 확인. 다리 자체의 설정(대화 방식 켜기 · 끄기)은 org_bridge_set 의 conversation 칸이다(capabilities/bridge.ts).
//  대화 · 선택 · 중단은 메신저 안에서 하는 일이라 여기 도구가 없다. 다른 앱의 보내기는 앱 간 호출(messenger.send — messenger/send.ts)이다.
import { z } from "zod";
import type { Capability } from "./types.js";
import { HttpError, slug } from "./rest-util.js";
import type { LivelyUser } from "../context.js";
import { effectiveScopes } from "../auth/permissions.js";
import { getMember } from "../org/store/members.js";
import { BRIDGE_ID_RE, isSlackTransport } from "../org/bridge/plan.js";
import { listBridges } from "../org/bridge/store.js";
import { openInstallation } from "../messenger/installation.js";
import { linkAccount } from "../messenger/link.js";
import * as store from "../messenger/store.js";
import { completeSlackAgentInstall, installSlackAgentFor, slackAgentInstallable, startSlackAgentInstall } from "../messenger/slack/install.js";

const personOnly = (user: LivelyUser): string => {
  if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
  if (user.appId || user.toolCeiling != null) throw new HttpError(403, "사람이 직접 하는 일입니다 — 앱 · 에이전트의 토큰으로는 할 수 없습니다");
  return user.userId;
};
const body = (req: { body?: unknown }): Record<string, unknown> => (req.body ?? {}) as Record<string, unknown>;

const install: Capability = {
  name: "org_messenger_install", title: "슬랙에 리브 설치하기",
  description: "라이블리의 슬랙 앱(리브와 대화하는 앱)을 슬랙 워크스페이스에 설치하는 주소를 준다(admin). 사람이 그 주소를 열어 슬랙에서 허용하면 다리가 만들어지고 대화가 켜진다. "
    + "기본은 대화에 필요한 봇 권한만 받는다. 팀 온보딩에서 자료 수집도 함께 허용할 때만 with_data를 true로 준다. 라이블리의 슬랙 앱이 없는 배포(직접 설치한 서버)에서는 org_bridges 의 setup 대로 자기 슬랙 앱을 만들어 잇는다.",
  scope: "admin", input: { with_data: z.boolean().optional() },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/messenger/install"], parse: (req) => ({ with_data: body(req).with_data }) }] },
  handler: async (i: { with_data?: boolean }, user: LivelyUser) => ({ ...(await startSlackAgentInstall(personOnly(user), i.with_data === true)), how: "이 주소를 브라우저로 열어 설치할 슬랙 워크스페이스를 고르고 허용하세요. 10분 안에 마쳐야 합니다." }),
};
const complete: Capability = {
  name: "org_messenger_install_complete", title: "슬랙 앱 설치 마치기(계정 서버 전용)",
  description: "라이블리 계정 서버가 슬랙과 교환한 oauth.v2.access 응답을 이 게이트웨이의 서명 state 와 함께 넣는다. 봇 토큰을 이 워크스페이스의 금고에 넣고 다리를 만든다. 응답에 토큰은 없다. 사람이 직접 부를 일은 없다.",
  scope: "admin", input: { state: z.string().max(4000), access: z.record(z.unknown()), with_data: z.boolean().optional() },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/org/messenger/install-complete"], parse: (req) => ({ state: body(req).state, access: body(req).access, with_data: body(req).with_data }) }] },
  handler: async (i: { state?: unknown; access?: unknown; with_data?: boolean }) => {
    if (typeof i.state !== "string" || !i.access || typeof i.access !== "object") throw new HttpError(400, "state · access 가 필요합니다");
    return completeSlackAgentInstall(i.state, i.access, i.with_data === true);
  },
};
/** (#6783) 가입하면서 슬랙에 앱을 추가한 사람의 설치 — 그때는 워크스페이스가 없어 서명한 state 가 없다. 워크스페이스가 생긴 뒤 계정 서버가 구성원을 지목해 부른다. */
const installFor: Capability = {
  name: "org_messenger_install_for", title: "구성원의 슬랙 앱 설치 마치기(계정 서버 전용)",
  description: "라이블리 계정 서버가 슬랙과 교환한 oauth.v2.access 응답을, 설치한 구성원의 id 와 함께 넣는다. 그 구성원은 이 워크스페이스의 활성 관리자여야 한다. 하는 일과 답은 org_messenger_install_complete 와 같고, 같은 응답을 다시 넣어도 같은 다리다. 응답에 토큰은 없다. 사람이 직접 부를 일은 없다.",
  scope: "admin", input: { member: z.string().max(200), access: z.record(z.unknown()), with_data: z.boolean().optional() },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/org/messenger/install-for"], parse: (req) => ({ member: body(req).member, access: body(req).access, with_data: body(req).with_data }) }] },
  handler: async (i: { member?: unknown; access?: unknown; with_data?: boolean }) => {
    const id = slug(i.member, "member");
    if (!i.access || typeof i.access !== "object") throw new HttpError(400, "access 가 필요합니다");
    const m = await getMember(id);
    if (!m) throw new HttpError(404, `구성원을 찾을 수 없습니다: ${id}`);
    if (m.kind !== "human") throw new HttpError(400, "슬랙 앱은 사람 구성원의 이름으로만 설치합니다");
    if (m.state !== "active") throw new HttpError(400, "비활성 구성원의 이름으로는 설치할 수 없습니다");
    if (!effectiveScopes(m).includes("admin")) throw new HttpError(403, "슬랙 앱은 관리자만 설치할 수 있습니다");
    return installSlackAgentFor(m.id, i.access, i.with_data === true);
  },
};

const bridgeOf = async (raw: unknown): Promise<NonNullable<Awaited<ReturnType<typeof openInstallation>>>> => {
  const id = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const inst = BRIDGE_ID_RE.test(id) ? await openInstallation(id) : null;
  if (inst) return inst;
  const on = (await listBridges()).filter((b) => b.enabled && isSlackTransport(b.transport)).map((b) => b.id).join(" · ") || "없음";
  throw new HttpError(id ? 404 : 400, `${id ? `켜진 슬랙 다리가 아닙니다: ${id}` : "bridge 에 슬랙 다리의 id 를 적으세요"}(켜진 슬랙 다리: ${on})`);
};
const contacts: Capability = {
  name: "org_messenger_contacts", title: "메신저 주소록",
  description: "다른 앱이 messenger.send 로 보낼 수 있는 곳(admin) — 채널은 여기 적힌 곳으로만 보낸다. 사람은 구성원 신원(외부 계정) · 같은 이메일로 찾으므로, 못 찾는 사람만 적는다. install_ready = 라이블리의 슬랙 앱으로 설치할 수 있는 배포인가.",
  scope: "admin", input: { bridge: z.string().max(40).describe("다리 id") },
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/org/messenger/contacts"], parse: (req) => ({ bridge: req.query?.bridge }) }] },
  handler: async (i: { bridge?: unknown }) => { const inst = await bridgeOf(i.bridge); return { bridge: inst.id, contacts: await store.listContacts(inst.id), install_ready: slackAgentInstallable() }; },
};
const contactSet: Capability = {
  name: "org_messenger_contact_set", title: "메신저 주소록 고치기",
  description: "주소록에 채널이나 사람을 넣거나 고친다(admin). address 를 null 로 주면 지운다. 채널은 봇이 들어가 있어야 보낼 수 있다.",
  scope: "admin",
  input: {
    bridge: z.string().max(40).describe("다리 id"), key: z.string().max(64).describe("부를 이름 — 채널의 짧은 이름(예: 제품) 또는 구성원 id"),
    address: z.string().max(32).nullable().describe("슬랙 채널 id(C… · G…) 또는 사용자 id(U… · W…). null 이면 지운다"), name: z.string().max(80).optional().describe("사람이 읽을 이름"),
  },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/messenger/contact"], parse: (req) => { const b = body(req); return { bridge: b.bridge, key: b.key, address: b.address, name: b.name }; } }] },
  handler: async (i: { bridge?: unknown; key?: unknown; address?: unknown; name?: unknown }, user: LivelyUser) => {
    const inst = await bridgeOf(i.bridge), key = typeof i.key === "string" ? i.key.trim() : "";
    if (!/^[A-Za-z0-9가-힣][A-Za-z0-9가-힣._-]{0,63}$/.test(key)) throw new HttpError(400, "key 는 64자까지의 이름입니다(영문 · 숫자 · 한글 · . _ -)");
    if (i.address === null) return { removed: await store.removeContact(inst.id, key), key };
    const address = typeof i.address === "string" ? i.address.trim() : "", kind = inst.adapter.addressKind(address);
    if (!kind) throw new HttpError(400, "address 는 슬랙 채널 id(C… · G…) 또는 사용자 id(U… · W…)입니다 — 이름(#채널)이 아니라 id 를 적으세요");
    await store.setContact(inst.id, { key, kind, address, name: typeof i.name === "string" && i.name.trim() ? i.name.trim().slice(0, 80) : null }, user.userId);
    return { ok: true, key, kind };
  },
};

const link: Capability = {
  name: "me_messenger_link", title: "내 메신저 계정 잇기",
  description: "메신저에서 받은 한 번짜리 확인 링크를 연 사람이 그 메신저 계정을 자기 라이블리 계정에 잇는다. confirm 없이 부르면 이을 수 있는지만 본다. 메신저가 확인한 이메일과 라이블리 이메일이 같으면 곧바로 이어지고, 다르면 여섯 자리 번호를 준다 — 그 번호를 그 메신저 계정으로 리브에게 보내야 이어진다. 다른 구성원의 메신저 계정은 잇지 않는다.",
  scope: null, input: { token: z.string().max(200), confirm: z.boolean().optional() },
  //  로그인만 있으면 된다 — 자기 계정을 잇는 일이다(핸들러가 사람의 토큰인지 본다). 사람이 브라우저에서 하는 확인이라 AI 가 대신 누르지 않게 MCP 에 올리지 않는다.
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/me/messenger-link"], parse: (req) => ({ token: body(req).token, confirm: body(req).confirm === true }) }] },
  handler: async (i: { token?: unknown; confirm?: boolean }, user: LivelyUser) => linkAccount(typeof i.token === "string" ? i.token : "", personOnly(user), i.confirm === true),
};

export const messengerCapabilities: Capability[] = [install, complete, installFor, contacts, contactSet, link];
