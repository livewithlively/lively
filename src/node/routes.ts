// 분산 노드(#869) — REST(/api/ui/nodes*). 노드 등록·토큰 회전·활성/비활성·삭제 + 현황.
// 등록에 관리자 수동 승인은 없다(§8-7 ⑵ — 토큰 보유=신뢰). 대신:
//  - member 노드: 본인 것만 만들 수 있다(owner=본인 고정 — 남의 PC 를 자기 노드로 등록 불가).
//  - worker 노드: admin 만(조직 공용 실행기라 관리 표면).
//  - 공유 지정(shared, #1540): admin 만. 등록은 누구나 해도 **조직 전체에 여는 것은 관리자 결정**이다
//    (소유자 본인도 못 켠다 — 각자 켤 수 있으면 '기본은 본인 것'이 무력해진다).
// 평문 토큰은 생성/회전 응답 1회만 반환(저장은 해시). 응답에 설치 한 줄을 같이 준다.
import type express from "express";
import { spawn } from "node:child_process";
import path from "node:path";
import { sessionOrBearer } from "../auth/http-auth.js";
import type { BearerVerifier } from "../auth/bearer.js";
import type { LivelyUser } from "../context.js";
import { wrap, HttpError } from "../http/rest-util.js";
import { isAwakeMode, type KeepAwakeStatus } from "./keep-awake.js";
import { touchNode, authNodeTokenDetailed, createNode, deleteNode, getNode, listNodes, revokeNodeToken, rotateNodeToken, setNodeEnabled, setNodeName, setNodeShared, setNodeStopRule, setNodeTaskSlots, loadRecentLinkEvents, type OrgNode } from "./store.js";
import { TASK_SLOTS_MAX, defaultTaskSlots, parseTaskSlots } from "./task-slots.js";   // #6830
import { effectiveNodeStopRule, mergeNodeStopRuleOverride, nodeStopRuleNote, parseNodeStopRuleOverride, type NodeStopRuleEffective, type NodeStopRuleOverride } from "../sessions/node-stop-rule-policy.js";   // #5043
import { effectiveSessionReclaimPolicy, normalizeSessionReclaimPolicy, type SessionReclaimPolicy } from "../sessions/session-reclaim-policy.js";
import { getRuntimeConfig } from "../org/store.js";
import { diagnoseLink, type LinkDiagnosis, type LinkEvent } from "./sleep-pattern.js";   // #1849 — 링크 이력으로 원인 추정
import { linkDiagMessage, linkDiagSummary, keepAwakeLine, staleAgentNote } from "./link-advice.js";     // #1849 — 그 판정을 사람의 말로 · #2127 낡은 인스턴스
import { nodeOpenTo, visibleCodexVersion, shareChangeVerdict, normalizeNodeName, NODE_NAME_MAX } from "./node-access.js";
import { liveNodes, nodeCodexVersion, isSelfNode, logNodeAuthDenial, looksLikeGatewayBox, forgetNode, nodeOnline, nodeSupports, nodeDeclaresSessionHost, schedulableRemotes, nodeRpc } from "./registry.js";
import { selfNodeMessage } from "./self-node.js";   // #2592 — «이 노드는 게이트웨이 자신» 을 말하는 문장의 단일 출처
import { nodeHarnesses, agentIsLatest } from "./protocol.js";
import { enrollGuest, guestOf, mintGuestKitToken, reportGuest, revokeGuestKitTokens, warmGuest } from "./guest.js";   // #6707 고객 기기의 격리 실행 환경
import { currentTenant } from "../org/tenant-context.js";
import { PRIMARY_TENANT_ID } from "../org/tenancy/registry.js";
import { userSlug } from "../terminal/profiles.js";
import { AGENT_BUNDLE, AGENT_BUNDLE_ROOT, servedAgentVersion, agentBundleExists } from "./agent-bundle.js";
import { logger } from "../log.js";


const userOf = (req: express.Request): LivelyUser => (req.auth?.extra ?? {}) as unknown as LivelyUser;
const idOf = (u: LivelyUser): string => u.userId || u.email || "";
const isAdmin = (u: LivelyUser): boolean => !!u.scopes?.includes("admin");

function installHint(id: string): string {
  // 정본(단일 번들 상시화): `lively` 설치 + `lively login`(멤버 인증) 후 이 PC 를 노드로 상시 연결.
  //  `lively node` 는 멤버 로그인으로 self-register(게이트웨이 주소는 ~/.lively/gateway-url) 하므로,
  //  응답의 노드 토큰(token)은 구 deploy/node/install.sh(헤드리스 토큰 주입) 경로에서만 쓴다.
  //  ⚠ 그래서 이 문자열엔 게이트웨이 base 가 안 들어간다 — 종전엔 base 를 구해 넘겼는데 여기서 쓰지 않아
  //   노드 등록·회전마다 org 프로필을 읽고 버리기만 했다(게다가 gateway-url.ts 단일 소스를 우회한 자체
  //   정규화라 '/mcp' 를 못 벗었다). 다시 필요해지면 gatewayUrlForRequest(단일 소스)를 쓸 것 — 여기서
  //   정규화를 재구현하지 말 것.
  return `lively node --daemon --id ${id}`;
}

/**
 * #2592 — 요청 본문에서 «내 tmux 세션 id» 프로브를 꺼낸다(등록·프리플라이트 공용).
 *
 * 형식을 여기서 좁히는 이유: 이 값은 곧바로 게이트웨이 자기 세션 목록과 대조되는 재료라, 길이·타입이
 *  통제되지 않으면 큰 배열 하나로 판정 비용을 밀어 넣을 수 있다. 세션 id 형식(box-*)만·상한 200개만 받는다.
 *  없거나 형식 밖이면 빈 배열 = 판정 불가(양성일 때만 참 — sharesGatewayTmux 계약).
 */
function boxProbe(b: Record<string, unknown>): string[] {
  const raw = Array.isArray(b.boxSessions) ? b.boxSessions : [];
  const out: string[] = [];
  for (const v of raw) {
    const id = String(v ?? "").trim();
    if (/^box-[A-Za-z0-9._-]{1,120}$/.test(id)) out.push(id);
    if (out.length >= 200) break;
  }
  return out;
}

// 번들 위치·지문은 node/agent-bundle.ts 단일 출처(#1713 — registry 도 같은 값을 써야 노드에게 알려줄 수 있다).

// 화면이 쓰는 노드 뷰 — DB 행 + 라이브 상태 + **판정**(최신인가·무엇을 띄울 수 있나).
//  agent_latest 3상(true/false/null)의 근거는 protocol.agentIsLatest 참조 — 거기서 검증한다.
interface NodeView extends Omit<OrgNode, "token_hash"> {
  online: boolean; sessions: number; agent_latest: boolean | null; agent_ver_latest: string | null;
  harnesses: string[];   // #1713 — 이 노드에서 열 수 있는 하네스(정규화 — 미보고면 기준선)
  // #1849 — 최근 24시간 연결 이력으로 본 추정 원인(잠자기 등)과 그 근거 수치. 화면은 이걸로
  //  "연결돼 있지 않습니다" 에서 멈추지 않고 **왜 그런지·무엇을 하면 되는지**까지 말한다.
  link_diag: LinkDiagnosis;
  /** 잠자기로 추정될 때 화면에 그대로 띄울 한 문장(근거+조치). 판정이 없으면 null — 모르면 말하지 않는다. */
  link_note: string | null;
  /** 같은 판정의 한 줄 요약 — 목록처럼 폭이 좁은 자리용(전문은 툴팁·오류 메시지에서 쓴다). */
  link_note_short: string | null;
  /** 억제가 걸려 있나를 사람의 말로. 상태가 정상이어도 노드 화면이 "무엇이 안 막히는지"를 알려 준다. */
  keep_awake_note: string;
  /** #2108 — 이 노드가 **게이트웨이 자신이 도는 박스**인가(같은 tmux 를 쓰는 것을 확답으로 관측했을 때만 true). */
  self: boolean;
  /** self 일 때 화면에 그대로 띄울 한 문장(무엇인지 + 어떻게 하면 되는지). 아니면 null. */
  self_note: string | null;
  /**
   * #2127·#2128 — 온라인인데 그 PC 의 노드 프로그램이 **낡은 채로 굳어 있는** 것으로 보이나(근거+조치 한 문장).
   *  아니면 null. 실측에서 이 상태가 며칠간 무신호로 지속돼 하네스 검출이 통째로 실패했다 — 그 침묵을 메우는 자리다.
   */
  stale_note: string | null;
  /** #6830 — 한꺼번에 맡는 위탁의 수를 정하지 않았을 때 따르는 값(정한 값은 task_slots). */
  task_slots_default: number;
  /** #5043 — 이 컴퓨터에 직접 정한 하네스 종료 규칙 값(거른 것 — 칸이 없으면 워크스페이스 기본값을 따른다). */
  stop_rule: ReturnType<typeof parseNodeStopRuleOverride>;
  /** #5043 — 실제로 적용되는 값과 출처. 워크스페이스 정책을 못 읽은 응답(토큰 회전 등)에선 null. */
  stop_rule_effective: NodeStopRuleEffective | null;
  /** #5043 — 워크스페이스 기본값(비운 칸이 따르는 값 — 화면이 입력칸 자리표시로 보여 준다). 못 읽었으면 null. */
  stop_rule_workspace: NodeStopRuleEffective | null;
  /** #5043 — 규칙이 켜졌는데 이 컴퓨터는 판정하지 않는 까닭(윈도우 · 옛 연결 프로그램 · 중앙 자리). 화면이 «켬» 대신 보여 준다. 없으면 null. */
  stop_rule_note: string | null;
}
/** #5043 — 워크스페이스의 하네스 종료 규칙 기본값(정비와 같은 캐시로 읽는다 — 화면과 실제가 갈리지 않게). 못 읽으면 null(화면은 값을 비운다). */
async function loadNodeStopPolicy(): Promise<SessionReclaimPolicy | null> {
  return effectiveSessionReclaimPolicy(async () => normalizeSessionReclaimPolicy((await getRuntimeConfig()).session_reclaim_policy))
    .catch(() => null);
}
/** #5043 — 이 컴퓨터의 하네스 종료 규칙 칸 셋(직접 정한 값 · 실제 값 · 기본값)과 «적용 안 됨» 까닭. 정책을 못 읽었으면 값 칸은 null. */
function stopRuleView(n: OrgNode, own: NodeStopRuleOverride | null, policy: SessionReclaimPolicy | null): Pick<NodeView,
  "stop_rule" | "stop_rule_effective" | "stop_rule_workspace" | "stop_rule_note"> {
  const effective = policy ? effectiveNodeStopRule(policy, own, !!n.guest) : null;
  return {
    stop_rule: own,
    stop_rule_effective: effective,
    stop_rule_workspace: policy ? effectiveNodeStopRule(policy, null, !!n.guest) : null,
    stop_rule_note: nodeStopRuleNote({
      ruleEnabled: !!effective?.enabled && n.enabled, platform: n.platform, self: isSelfNode(n.id),
      sessionHost: nodeDeclaresSessionHost(n.id),
      online: nodeOnline(n.id), supportsStep: nodeSupports(n.id, "stopStep"),
    }),
  };
}
function toView(
  n: OrgNode,
  live: Map<string, { online: boolean; sessions: number }>,
  linkEvents?: Map<string, LinkEvent[]>,
  now: number = Date.now(),
  stopPolicy: SessionReclaimPolicy | null = null,
): NodeView {
  const { token_hash: _hash, stop_rule: stopRaw, ...rest } = n; // 토큰 해시는 응답에 싣지 않는다(상관추적은 토큰탭에서)
  const stopRule = parseNodeStopRuleOverride(stopRaw);
  const lv = live.get(n.id);
  const served = servedAgentVersion();
  const diag = diagnoseLink(linkEvents?.get(n.id) ?? [], now);   // #1849
  return {
    ...rest, online: lv?.online ?? false, sessions: lv?.sessions ?? 0, task_slots_default: defaultTaskSlots(n.kind),
    agent_ver_latest: served,
    agent_latest: agentIsLatest(n.agent_ver, served),
    // #1713 — 이 노드에서 열 수 있는 하네스(미보고 = 구 번들 → 기준선). 노드 화면이 그대로 보여준다.
    harnesses: nodeHarnesses(n.agent_harnesses),
    // #1849 — 이력이 없으면(방금 등록·기록 이전) 빈 판정이 나온다. 그건 '정상'이 아니라 '모름'이고,
    //  cycles=0 으로 드러나므로 화면이 억지 결론을 내지 않는다.
    link_diag: diag,
    link_note: linkDiagMessage(diag, { platform: n.platform, keepAwake: n.keep_awake }),
    link_note_short: linkDiagSummary(diag),
    keep_awake_note: keepAwakeLine(n.keep_awake, n.platform),
    stale_note: staleAgentNote({
      online: lv?.online ?? false, keepAwake: n.keep_awake, agentLatest: agentIsLatest(n.agent_ver, served),
    }),
    // #2108 — 이 노드가 게이트웨이 자신인가(같은 tmux 를 쓰는 것을 확답으로 관측). 관리 화면에선 **숨기지 않는다**
    //  — 데몬이 돌고 있다는 사실 자체를 관리자가 봐야 내릴지 말지 정할 수 있다. 다만 세션 생성 대상에선 빠진다.
    self: isSelfNode(n.id),
    //  #2592 — 이제는 «빠진다»가 아니라 **연결 자체를 거부한다**. 배지가 그 사실을 말해야 관리자가
    //   "왜 이 노드는 계속 오프라인인가" 를 헤매지 않는다.
    self_note: isSelfNode(n.id)
      ? `${selfNodeMessage()} 그래서 이 노드의 연결은 거부되고 있습니다(세션은 '중앙 컴퓨터(기본)' 로 정상 동작합니다).`
      : null,
    ...stopRuleView(n, stopRule, stopPolicy),
  };
}

export function registerNodeRoutes(app: express.Express, verifier: BearerVerifier): void {
  const auth = sessionOrBearer(verifier);

  // 목록 — 본인 소유(admin 은 전체). 라이브 연결 상태를 DB 행에 얹는다.
  //  usable=1(#905 C4): 프로젝트 세션을 **열 수 있는** 노드 = 내 노드 ∪ 공유 노드. 판정은 nodeOpenTo 로
  //  provision·세션생성 게이트와 **같은 술어**를 쓴다(#1540) — 목록과 게이트가 갈리면 골랐는데 403 이 나거나
  //  쓸 수 있는데 목록에 없다. 종전 기준은 kind==='worker' 였고, 그래서 '개방을 끄는 손잡이'가 없었다.
  //  기본(관리 목록)은 종전대로 본인 소유만 — 관리 액션(토글·삭제·토큰회전)은 각 라우트가 따로 게이트한다.
  app.get("/api/ui/nodes", auth, wrap(async (req, res) => {
    const u = userOf(req);
    const me = idOf(u);
    const usable = req.query.usable === "1" || req.query.usable === "true";
    //  mine=1(#5965 설정 «내 컴퓨터») — 관리자여도 **내 것만**. 그 화면은 «이 계정으로 연결한 내 컴퓨터» 를 말한다(남의 것은 관리 화면의 몫).
    const mine = req.query.mine === "1" || req.query.mine === "true";
    // #1849 — 전 노드 24시간 이력을 **한 번에** 읽는다(노드마다 왕복하면 그게 곧 목록 지연이 된다).
    //  실패해도 목록은 나와야 한다 — 진단은 부가 정보지 목록의 전제가 아니다.
    const linkEvents = await loadRecentLinkEvents().catch(() => new Map<string, LinkEvent[]>());
    // 두 목록은 **질문이 다르다**: usable=1 은 "이 노드를 쓸 수 있나"(게이트와 동일한 술어여야 한다), 기본은
    //  "내가 관리하는 노드"(admin 은 전체 — 토글·회전·삭제 대상). 그래서 usable 에는 admin 예외를 얹지 않는다:
    //  얹으면 관리자에게 남의 비공유 노드가 선택지로 보이고, 고르면 게이트가 403 을 던진다(목록≠게이트).
    const rows = (await listNodes()).filter((n) => usable
      ? (n.enabled && nodeOpenTo(n, me))
      : mine ? n.owner_member === me
      : (isAdmin(u) || n.owner_member === me));
    const stopPolicy = await loadNodeStopPolicy();   // #5043 — 컴퓨터마다 실제로 적용되는 하네스 종료 규칙 값
    // 비동기 조회를 끝낸 뒤 연결 상태와 적용 버전을 같은 시점에 읽는다.
    const live = new Map(liveNodes().map((n) => [n.id, { online: n.online, sessions: n.sessions }]));
    res.setHeader("Cache-Control", "no-store");
    res.json({ nodes: rows.map((n) => ({
      ...toView(n, live, linkEvents, Date.now(), stopPolicy),
      codex_version: visibleCodexVersion(n, me, isAdmin(u), nodeCodexVersion(n.id)),
    })) });
  }));

  // #6707 — 이 사람의 맥·윈도우에 있는 격리 실행 환경. 앱이 켤 때마다 등록하고(토큰은 매번 새로) 상태를 알린다.
  //  사람의 로그인으로만 받는다. 노드 토큰이나 앱 토큰으로는 기기를 만들 수 없다.
  const person = (req: express.Request): string => {
    const u = userOf(req), me = idOf(u);
    if (!me || u.appId || u.appServer || u.oauthClientId) throw new HttpError(403, "라이블리에 로그인한 뒤 다시 시도해 주세요");
    return me;
  };
  app.post("/api/ui/nodes/guest", auth, wrap(async (req, res) => {
    const me = person(req);
    const { node, token } = await enrollGuest(me, (req.body ?? {}) as Record<string, unknown>);
    const t = currentTenant();
    res.setHeader("Cache-Control", "no-store");
    res.json({ node: node.id, token, member: userSlug({ userId: me } as LivelyUser), workspace: { id: t?.id ?? PRIMARY_TENANT_ID, slug: t?.slug ?? "primary" } });
  }));
  app.post("/api/ui/nodes/:id/guest", auth, wrap(async (req, res) => {
    const id = String(req.params.id);
    await reportGuest(person(req), id, (req.body ?? {}) as Record<string, unknown>);
    res.json({ ok: true, online: nodeOnline(id) });   // 앱은 게스트의 노드가 실제로 붙은 것을 보고 나서야 준비됐다고 한다
  }));
  app.post("/api/ui/nodes/:id/guest/wake", auth, wrap(async (req, res) => { await warmGuest(person(req), String(req.params.id)); res.json({ ok: true }); }));

  // 등록 — member=본인, worker=admin. 평문 토큰은 이 응답 1회.
  //  shared(#1540)는 **admin 만** 등록 시점에 켤 수 있다(그 외엔 항상 비공유로 시작 → 등록한 사람 것).
  app.post("/api/ui/nodes", auth, wrap(async (req, res) => {
    const u = userOf(req);
    const me = idOf(u);
    if (!me) throw new HttpError(403, "사용자 신원이 없습니다");
    const b = (req.body ?? {}) as Record<string, unknown>;
    const kind = b.kind === "worker" ? "worker" : "member";
    if (kind === "worker" && !isAdmin(u)) throw new HttpError(403, "worker 노드 등록은 admin 권한이 필요합니다");
    // #2592 — **게이트웨이가 도는 그 박스는 노드로 등록되지 않는다.** 등록되면 그 순간부터 같은 tmux 가
    //  두 경로(중앙 즉답 / 노드 3초 스냅샷+릴레이)로 잡혀 접속·목록·발견 기록이 전부 샌다(#2108 은 «그 노드로
    //  새로 만들기»만 막았다). 판정 근거는 등록하는 쪽이 실어 보낸 자기 tmux 세션 id 와의 겹침 — #2108 과
    //  **같은 술어**라 오탐이 없고(원격 PC 의 세션 id 가 이 박스 tmux 에 있을 수 없다), 겹친 id 는 응답에 안 싣는다.
    // #2600 T2 — **선언된 세션 호스트**는 이 판정에서 면제된다. 그 노드는 게이트웨이와 같은 tmux 를 보는
    //  것이 정상이다(그게 존재 이유다) — «사고로 생긴 셀프 노드» 와 갈리는 유일한 근거가 이 선언이라,
    //  선언을 **관리자만** 할 수 있게 두고(아래 게이트) 판정 자체(#2592 의 겹침, 오탐 0)는 손대지 않는다.
    //  ⚠ 순서: 면제는 admin 게이트 **뒤**여야 한다. 앞에 두면 아무나 `sessionHost:true` 를 실어
    //   셀프 노드 방어를 스스로 끌 수 있다.
    const sessionHost = !!b.sessionHost;
    if (sessionHost && !isAdmin(u)) throw new HttpError(403, "세션 호스트 지정은 admin 권한이 필요합니다");
    if (!sessionHost && await looksLikeGatewayBox(boxProbe(b))) throw new HttpError(409, selfNodeMessage());
    if (b.shared && !isAdmin(u)) throw new HttpError(403, "공유 컴퓨터는 관리자만 등록할 수 있습니다.");
    const { node, token } = await createNode(
      { id: String(b.id ?? b.name ?? ""), name: String(b.name ?? b.id ?? ""), kind, owner: me, shared: !!b.shared, sessionHost },
      me,
    );
    logger.info({ node: node.id, kind, owner: me, shared: !!b.shared, sessionHost }, "노드 등록");
    res.setHeader("Cache-Control", "no-store");
    res.json({ node: toView(node, new Map()), token, install: installHint(node.id) });
  }));

  // 프리플라이트(#2592) — `lively node` 가 **등록을 건너뛰는 실행**(토큰 재사용)에서도 물어본다.
  //  응답은 불리언 하나 + 사람에게 할 말. 겹친 세션 id 는 싣지 않는다(#2108 규율 — 테넌트 간 노출 없음).
  app.post("/api/ui/nodes/self-check", auth, wrap(async (req, res) => {
    const self = await looksLikeGatewayBox(boxProbe((req.body ?? {}) as Record<string, unknown>));
    res.setHeader("Cache-Control", "no-store");
    res.json({ self, note: self ? selfNodeMessage() : null });
  }));

  const requireOwn = async (req: express.Request): Promise<OrgNode> => {
    const n = await getNode(String(req.params.id ?? ""));
    if (!n) throw new HttpError(404, "컴퓨터를 찾을 수 없습니다. 목록에서 지워졌을 수 있습니다.");
    const u = userOf(req);
    if (n.owner_member !== idOf(u) && !isAdmin(u)) throw new HttpError(403, "내가 연결한 컴퓨터의 설정만 바꿀 수 있습니다.");
    return n;
  };

  // 공유를 받았거나 관리자인 것만으로 다른 사람의 배터리 사용 조건을 바꿀 수 없다.
  app.post("/api/ui/nodes/:id/keep-awake", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    if (!n.owner_member || n.owner_member !== idOf(userOf(req))) throw new HttpError(403, "직접 연결한 컴퓨터만 설정할 수 있습니다.");
    const mode: unknown = req.body?.mode;
    if (!isAwakeMode(mode)) throw new HttpError(400, "절전 방지 방식을 선택해 주세요.");
    if (!n.enabled || !nodeOnline(n.id)) throw new HttpError(409, "컴퓨터를 연결한 뒤 다시 시도해 주세요.");
    if ((n.platform !== "darwin" && n.platform !== "win32") || !nodeSupports(n.id, "setKeepAwake")) {
      throw new HttpError(409, "이 컴퓨터의 연결 프로그램은 절전 설정을 지원하지 않습니다.");
    }
    const status = await nodeRpc<KeepAwakeStatus>(n.id, "setKeepAwake", { mode }).catch(() => null);
    if (!status || status.mode !== mode) throw new HttpError(502, "컴퓨터에서 변경 결과를 확인하지 못했습니다. 설정을 다시 열어 확인해 주세요.");
    await touchNode(n.id, { keepAwake: status });
    res.json({ keep_awake: status });
  }));

  // 토큰 회수(#2215) — **등록은 남기고 접속만 끊는다.** `lively logout` 이 부른다: 로그아웃했는데 그 PC 가
  //  옛 테넌트에 계속 붙어 있는 구멍을 막는 자리다. 회전(rotate)과 다르다 — 새 토큰을 주지 않는다.
  app.post("/api/ui/nodes/:id/revoke-token", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    const r = await revokeNodeToken(n.id, idOf(userOf(req)));
    logger.info({ node: n.id, actor: idOf(userOf(req)), revoked: r.revoked, outcome: r.outcome }, "노드 토큰 회수");
    res.setHeader("Cache-Control", "no-store");
    res.json(r);
  }));

  // 토큰 회전 — 구 토큰 revoke + 새 토큰 1회 반환(재설치/유출 대응).
  app.post("/api/ui/nodes/:id/rotate", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    const { node, token } = await rotateNodeToken(n.id, idOf(userOf(req)));
    res.setHeader("Cache-Control", "no-store");
    res.json({ node: toView(node, new Map()), token, install: installHint(node.id) });
  }));

  // 활성/비활성 — 비활성은 즉시 연결 차단(authNodeToken 이 enabled 를 본다 — 다음 재연결부터. 현 연결은 heartbeat 로 소멸).
  app.post("/api/ui/nodes/:id/enable", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    const enabled = !!((req.body ?? {}) as Record<string, unknown>).enabled;
    await setNodeEnabled(n.id, enabled);
    if (!enabled && guestOf(n.guest)) await revokeGuestKitTokens(n.id, idOf(userOf(req)));   // #6707 — 그 컴퓨터에 심은 세션 토큰도 거둔다
    res.json({ ok: true, id: n.id, enabled });
  }));

  // 이름 바꾸기(#5965 설정 «내 컴퓨터») — 주인 또는 관리자(연결 차단과 같은 문). 보이는 이름만 바꾸고 id 는 그대로다.
  app.post("/api/ui/nodes/:id/name", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    const name = normalizeNodeName(((req.body ?? {}) as Record<string, unknown>).name);
    if (!name) throw new HttpError(400, `이름은 1~${NODE_NAME_MAX}자로 적어 주세요.`);
    await setNodeName(n.id, name);
    logger.info({ node: n.id, by: idOf(userOf(req)) }, "노드 이름 변경");
    res.json({ ok: true, id: n.id, name });
  }));

  // #6830 — 한꺼번에 맡는 위탁의 수. 주인 또는 관리자. null 이면 기본값으로 되돌린다. 이미 도는 위탁은 멈추지 않고, 다음 배정부터 적용된다.
  app.post("/api/ui/nodes/:id/task-slots", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    const slots = parseTaskSlots(((req.body ?? {}) as Record<string, unknown>).slots);
    if (slots === undefined) throw new HttpError(400, `동시에 받는 작업 수는 0~${TASK_SLOTS_MAX} 사이의 정수로 적어 주세요. 비우면 기본값을 따릅니다.`);
    await setNodeTaskSlots(n.id, slots);
    logger.info({ node: n.id, by: idOf(userOf(req)), slots }, "노드가 한꺼번에 맡는 위탁 수 변경");
    res.json({ ok: true, id: n.id, task_slots: slots });
  }));

  // 공유 전환(#4004) — **자기 컴퓨터는 주인이 직접 켜고 끈다.** 관리자 여부는 켜기의 조건이 아니다.
  //
  //  판정 전부는 node-access.shareChangeVerdict 한 곳에 있다(표면마다 제 규칙을 두면 한쪽만 새는 불일치가
  //  난다 — #1540 규율). 사연·순서·왜 #1558 을 되여는지는 그 머리말에 적었다. 요약하면:
  //   · 켜기  = 주인 본인만(남의 노드는 관리자라도 400 — #1558 이 막은 경로는 그대로 닫혀 있다)
  //   · 끄기  = 주인 ∪ 관리자(좁히는 방향)
  //   · 권한 없는 사람은 규칙을 알기 전에 403
  //
  //  ⚠ id 가 그대로이므로 **열려 있던 세션이 끊기지 않는다** — 그게 이 라우트가 존재하는 이유다(지우고 공유용으로
  //   새로 등록하면 노드 id 가 바뀌어 org_session_state.node_id 가 옛 id 를 가리킨 채 남는다).
  app.post("/api/ui/nodes/:id/share", auth, wrap(async (req, res) => {
    const u = userOf(req);
    const me = idOf(u);
    const n = await getNode(String(req.params.id ?? ""));
    if (!n) throw new HttpError(404, "컴퓨터를 찾을 수 없습니다. 목록에서 지워졌을 수 있습니다.");
    const want = !!((req.body ?? {}) as Record<string, unknown>).shared;
    const verdict = shareChangeVerdict(n, me, isAdmin(u), want);
    if (!verdict.ok) throw new HttpError(verdict.status, verdict.message);
    await setNodeShared(n.id, verdict.shared);
    logger.info({ node: n.id, by: me, shared: verdict.shared }, verdict.shared ? "노드 공유 지정" : "노드 공유 해제");
    //  #6097 공유 → 개인 전이(node-pin.ts 규칙 3) — 그 노드를 지정한 잡 중 주인이 켜지 않은 것 · 주인 이름이 아닌 것을 끈다.
    //   실패해도 공유 해제는 이미 됐다 — 남은 잡은 울릴 때 판정(개인 노드 = 주인 이름만)이 error 로 막는다.
    let disabledJobs: string[] = [];
    if (!verdict.shared && n.shared === true) {
      const { disablePinnedJobsOnUnshare } = await import("../scheduler/node-pin-store.js");
      disabledJobs = await disablePinnedJobsOnUnshare(n.id, n.owner_member).catch((err) => {
        logger.warn({ err: (err as Error)?.message, node: n.id }, "공유 해제 — 노드 지정 잡 끄기 실패(울릴 때 판정이 막는다)");
        return [];
      });
    }
    res.json({ ok: true, id: n.id, shared: verdict.shared, ...(disabledJobs.length ? { disabled_jobs: disabledJobs } : {}) });
  }));

  // #5043 — 이 컴퓨터의 하네스 종료 규칙 값(켜기 · 완료 뒤 · 질의 뒤 · 상태 모름 안전망 — 분). 본문의 칸만 바뀌고(null = 워크스페이스
  //  기본값으로 되돌림) 안 보낸 칸은 그대로다. 주인 또는 관리자 — «연결 차단» 과 같은 문(requireOwn): 그 컴퓨터의 자원을 어떻게 쓸지는
  //  그 컴퓨터 주인이 정한다. 저장 뒤 실제 적용값을 돌려준다(화면이 그대로 그린다 — 다음 정비 판(1분 안)부터 적용된다).
  app.post("/api/ui/nodes/:id/stop-rule", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    const merged = mergeNodeStopRuleOverride(parseNodeStopRuleOverride(n.stop_rule), req.body ?? {});
    if (!merged.ok) throw new HttpError(400, merged.message);
    await setNodeStopRule(n.id, merged.value ? { ...merged.value } : null);
    const policy = await loadNodeStopPolicy();
    logger.info({ node: n.id, by: idOf(userOf(req)), stop_rule: merged.value }, "노드 하네스 종료 규칙 변경");
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, id: n.id, ...stopRuleView(n, merged.value, policy) });
  }));

  // ── 저장 공간(#6097) — 노드 작업(저장소 자동 정리 · 보고). 권한 술어는 scheduler/node-action-jobs 한 곳(자동화 목록 토글과 같다).
  //  requireOwn(주인 ∪ 관리자)로 문을 열고, 켜기·기준·정리는 그 안에서 다시 가른다(개인 노드 = 주인만 · 끄기는 관리자도).
  app.get("/api/ui/nodes/:id/storage", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    const { nodeStorageView } = await import("../scheduler/node-action-jobs.js");
    const { defaultThresholdsGb } = await import("./node-storage-view.js");
    const view = await nodeStorageView(n.id);
    const live = schedulableRemotes().find((x) => x.id === n.id);
    const disk = live?.res ? { total_mb: live.res.disk_total_mb ?? null, free_mb: live.res.disk_free_mb ?? null } : null;
    const u = userOf(req);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ...view, online: nodeOnline(n.id), disk,
      defaults: defaultThresholdsGb(disk?.total_mb != null ? disk.total_mb * 1048576 : null),
      can: {
        widen: n.shared === true ? (n.owner_member === idOf(u) || isAdmin(u)) : n.owner_member === idOf(u),
        narrow: n.owner_member === idOf(u) || isAdmin(u),
        read_paths: n.shared === true ? (n.owner_member === idOf(u) || isAdmin(u)) : n.owner_member === idOf(u),
      },
    });
  }));
  app.post("/api/ui/nodes/:id/storage/auto", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    const u = userOf(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const { setNodeEvictAuto } = await import("../scheduler/node-action-jobs.js");
    const thresholds: Record<string, unknown> = {};
    for (const k of ["pressure_free_gb", "target_free_gb", "idle_days"]) if (k in b) thresholds[k] = b[k];
    const job = await setNodeEvictAuto({
      nodeId: n.id, actor: idOf(u), admin: isAdmin(u),
      ...(typeof b.enabled === "boolean" ? { enable: b.enabled } : {}),
      ...(Object.keys(thresholds).length ? { thresholds } : {}),
    });
    logger.info({ node: n.id, by: idOf(u), enabled: job.enabled }, "노드 저장소 자동 정리 설정 변경");
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, job_id: job.id, enabled: job.enabled });
  }));
  app.post("/api/ui/nodes/:id/storage/run", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    const u = userOf(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const kind = b.kind === "preview" || b.kind === "apply_plan" || b.kind === "report" ? b.kind : null;
    if (!kind) throw new HttpError(400, "kind 는 preview · apply_plan · report 중 하나여야 합니다");
    const { runNodeActionNow } = await import("../scheduler/node-action-jobs.js");
    const r = await runNodeActionNow({ nodeId: n.id, actor: idOf(u), admin: isAdmin(u), kind, planTaskId: b.plan_task_id == null ? null : Number(b.plan_task_id) });
    logger.info({ node: n.id, by: idOf(u), kind, task: r.task_id }, "노드 작업 수동 실행");
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, ...r });
  }));
  app.get("/api/ui/nodes/:id/storage/artifact", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    const u = userOf(req);
    const name = String(req.query.name ?? "");
    const taskId = Number(req.query.task);
    if (!["plan", "evicted", "report"].includes(name)) throw new HttpError(400, "name 은 plan · evicted · report 중 하나입니다");
    if (!Number.isInteger(taskId) || taskId <= 0) throw new HttpError(400, "task 가 필요합니다");
    const { artifactReadAllowed } = await import("../scheduler/node-action-jobs.js");
    if (!artifactReadAllowed({ node: n, actor: idOf(u), admin: isAdmin(u), name })) {
      throw new HttpError(403, "정리 상세(프로젝트 경로)는 이 컴퓨터의 주인만 볼 수 있습니다");
    }
    const { getTask, ACTION_PROFILE } = await import("./task-store.js");
    const t = await getTask(taskId);
    if (!t || t.node_pref !== n.id || t.exec_profile !== ACTION_PROFILE) throw new HttpError(404, "이 컴퓨터의 작업이 아닙니다.");
    if (!nodeOnline(n.id)) throw new HttpError(409, "컴퓨터가 연결돼 있지 않습니다. 자세한 내용은 그 컴퓨터에 남아 있습니다.");
    if (!nodeSupports(n.id, "actionArtifact")) throw new HttpError(409, "이 컴퓨터의 라이블리가 옛 버전이라 자세한 내용을 볼 수 없습니다. 그 컴퓨터에서 라이블리를 업데이트해 주세요.");
    const action = String((t.flags as Record<string, unknown> | null)?.action ?? "");
    const r = await nodeRpc<{ content: unknown }>(n.id, "actionArtifact", { action, taskId, name } as never);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, task_id: taskId, name, content: r?.content ?? null });
  }));

  app.delete("/api/ui/nodes/:id", auth, wrap(async (req, res) => {
    const n = await requireOwn(req);
    if (guestOf(n.guest)) await revokeGuestKitTokens(n.id, idOf(userOf(req)));   // #6707
    const r = await deleteNode(n.id, idOf(userOf(req)));
    // DB 삭제 뒤엔 **이 프로세스의 스냅샷 캐시도** 지운다(#3558). 안 지우면 지운 노드가 재시작 전까지
    //  자기 세션들을 계속 소유해, 그 세션들의 대화·attach 가 전부 «노드 오프라인»(4462/503)으로 막힌다
    //  — 새로고침으로도 안 낫는다(좌표를 서버가 목록에 실어 준다). 사연·순서 계약은 forgetNode 머리말.
    //  `deleted:false`(그 사이 남이 지웠다) 여도 부른다 — 그때도 이 프로세스의 캐시엔 남아 있을 수 있고,
    //  없는 키를 지우는 것은 무해하다. 「지웠을 때만」으로 좁히면 그 창이 정확히 이 결함으로 되돌아온다.
    forgetNode(n.id);
    logger.info({ node: n.id }, "노드 삭제(토큰 회수)");
    //  #6097 — 그 노드를 지정한 잡 정리(노드 작업은 지우고 · LLM 잡은 끄고 · 대기 위탁 취소). deleteNode 는 org_cron 을 안 건드린다.
    const { cleanupJobsOfDeletedNode } = await import("../scheduler/node-pin-store.js");
    const jobs = await cleanupJobsOfDeletedNode(n.id).catch((err) => {
      logger.warn({ err: (err as Error)?.message, node: n.id }, "노드 삭제 — 노드 지정 잡 정리 실패(울릴 때 판정이 «노드 없음» 으로 막는다)");
      return null;
    });
    res.json({ ...r, ...(jobs ? { jobs } : {}) });
  }));

  // 자가 갱신용 번들 배달(#1713) — **노드 토큰**으로 받는다. 멤버 인증 경로(/api/ui/node-agent)는 사람이 설치할
  //  때 쓰고, 이건 이미 붙어 있는 노드가 스스로 최신 바이트를 가져갈 때 쓴다. 노드는 멤버 토큰이 없다.
  //  ⚠ 실측(#1713): launchd/systemd 는 `lively node` CLI 가 아니라 받아 둔 agent.mjs 를 **직접** 실행한다 →
  //   재시작해도 pull 이 없어 노드가 영원히 옛 번들로 돈다(라이브 4대 전부). 그래서 이 경로가 필요하다.
  //  내용은 코드일 뿐 비밀이 없다(멤버 경로와 같은 tar) — 노드 토큰 보유자에게 주는 데 위험이 없다.
  const nodeByToken = async (req: express.Request): Promise<OrgNode> => {
    const raw = String(req.headers.authorization ?? "");
    const tok = raw.startsWith("Bearer ") ? raw.slice(7).trim() : "";
    // 자가갱신 경로라 여기서 막히면 노드가 **영원히 옛 번들로 돈다**(#1713) — 사유를 로그에 남긴다(#2161).
    //  응답 본문에는 사유를 싣지 않는다: 인증을 통과하지 못한 요청자에게 라벨·노드 id 를 알려 줄 이유가 없다.
    const outcome = await authNodeTokenDetailed(tok);
    if (!outcome.ok) {
      logNodeAuthDenial(outcome, null);
      throw new HttpError(403, "노드 토큰이 유효하지 않습니다");
    }
    return outcome.node;
  };
  app.get("/node/agent-bundle", wrap(async (req, res) => {
    await nodeByToken(req);
    if (!agentBundleExists()) throw new HttpError(503, "노드 에이전트 번들이 아직 빌드되지 않았습니다(npm run build).");
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("X-Agent-Ver", servedAgentVersion() ?? "");   // 노드가 받은 바이트를 대조할 기준
    //  ★ HEAD 는 **지문만** 묻는 것이다 (#3720). 매니지드 세션 호스트는 자가 갱신이 구조적으로
    //   막혀 있어(코드 디렉터리가 root 소유 — #3711 판단) 노드의 root updater 가 대신 갱신하는데,
    //   그 updater 가 «갈아야 하나» 를 5분마다 이 헤더로 묻는다.
    //  ⚠ Express 는 HEAD 를 **GET 핸들러로** 처리하고 본문만 버린다(router/route.js). 그래서 여기서
    //   끊지 않으면 tar 가 매 틱 **26MB(node-pty prebuild)** 를 압축해 아무도 안 읽는 파이프에 버린다.
    //   노드가 늘면 그게 그대로 게이트웨이 CPU 가 된다. 답은 같고 비용만 사라진다.
    if (req.method === "HEAD") { res.end(); return; }
    const tar = spawn("tar", ["-czf", "-",
      "-C", path.dirname(AGENT_BUNDLE), path.basename(AGENT_BUNDLE),
      "-C", AGENT_BUNDLE_ROOT, "node_modules/node-pty",
    ], { stdio: ["ignore", "pipe", "ignore"] });
    tar.stdout.pipe(res);
    tar.on("error", () => { if (!res.headersSent) res.status(500).end(); });
  }));

  // #6707 — 고객 기기의 게스트가 구성원 홈에 심을 키트(node/guest-kit.ts). 중앙 세션의 홈에 심는 것과 같은 묶음(GET)과 그 사람의 토큰(POST)이다.
  //  게스트에만 준다. 보통 노드는 사람이 설치한 키트와 로그인을 쓴다.
  const guestByToken = async (req: express.Request): Promise<OrgNode> => {
    const n = await nodeByToken(req);
    if (!guestOf(n.guest)) throw new HttpError(403, "격리 실행 환경이 아닙니다");
    return n;
  };
  app.get("/node/guest-kit", wrap(async (req, res) => {
    await guestByToken(req);
    const { buildInstallBundle } = await import("../org/delivery/publish.js");
    const { SEED_HARNESSES } = await import("../terminal/member-kit-seed.js");
    const { buffer } = await buildInstallBundle(SEED_HARNESSES);
    res.setHeader("Content-Type", "application/gzip");
    res.end(buffer);
  }));
  app.post("/node/guest-kit", wrap(async (req, res) => {
    const token = await mintGuestKitToken(await guestByToken(req));
    res.setHeader("Cache-Control", "no-store");
    res.json({ token });
  }));

  // 노드 에이전트 번들 배달(#869) — `lively node` 가 받아 실행. agent.mjs(단일 esbuild 번들) + node-pty(네이티브,
  //  external 이라 실행환경에 필요). 인증된 멤버면 받는다(코드일 뿐 비밀 없음 — /install 과 동일 성격). tar.gz 스트림.
  app.get("/api/ui/node-agent", auth, wrap(async (req, res) => {
    if (!idOf(userOf(req))) throw new HttpError(403, "사용자 신원이 없습니다");
    // 버전 판정(servedAgentVersion)과 **같은 파일**이어야 한다 — 서빙본과 해시 대상이 갈리면 판정이 거짓이 된다.
    if (!agentBundleExists()) throw new HttpError(503, "노드 에이전트 번들이 아직 빌드되지 않았습니다(npm run build).");
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", 'attachment; filename="node-agent.tgz"');
    // dist/node-agent/agent.mjs → agent.mjs · node_modules/node-pty → node_modules/node-pty (전 플랫폼 prebuild 동봉)
    const tar = spawn("tar", [
      "-czf", "-",
      "-C", path.dirname(AGENT_BUNDLE), path.basename(AGENT_BUNDLE),
      "-C", AGENT_BUNDLE_ROOT, "node_modules/node-pty",
    ], { stdio: ["ignore", "pipe", "ignore"] });
    tar.stdout.pipe(res);
    tar.on("error", () => { if (!res.headersSent) res.status(500).end(); });
    res.on("close", () => { try { tar.kill(); } catch { /* noop */ } });
  }));
}
