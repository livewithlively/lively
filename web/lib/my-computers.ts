// my-computers.ts — 설정 «내 컴퓨터» 의 컴퓨터 목록과 «사용량» 의 **판정**(#5965). DOM 을 모른다(표로 테스트한다).
//
//  원준 2026-12-09 구성안(내컴퓨터_설정화면_구성안.html)에서 정한 것:
//   · 탭은 «내 컴퓨터», 지금 쓰는 컴퓨터는 Mac 이든 Windows 든 «이 PC». 화면에서 «노드» 라는 말은 쓰지 않는다.
//   · 이 계정으로 연결한 컴퓨터가 모두 보이고, 이름을 바꾸고, 연결을 끊는다(웹에서도). 목록에서 지우기는 두지 않는다 —
//     지워도 그 컴퓨터의 앱이 로그인돼 있으면 다시 켤 때 돌아와서 막는 효과가 없다.
//   · 사용량(app.lvly.io/usage)을 설정 창으로 옮긴다. 판정은 계정 서버의 것 그대로(control/src/tenant-usage.ts).

export type AwakeMode = 'ac' | 'always' | 'off';
export interface AwakeSetting {
  mode: AwakeMode; failed: boolean;
  /** #6555 — 내장 배터리 · 덮개가 있나. null = 모름(옛 연결 프로그램 · 아직 재는 중) — 노트북처럼 다 보여 준다. */
  battery: boolean | null; lid: boolean | null;
  /** 윈도우의 최신 대기(S0)를 쓰나 — 쓰면 우리 억제가 통하지 않을 수 있다. null = 모름(맥 · 옛 연결 프로그램). */
  standby: boolean | null;
}
export function awakeSetting(raw: unknown): AwakeSetting | null {
  const s = raw as { mode?: unknown; active?: unknown; hardware?: unknown } | null;
  if (!s || (s.mode !== 'ac' && s.mode !== 'always' && s.mode !== 'off')) return null;
  const hw = s.hardware && typeof s.hardware === 'object' ? s.hardware as { battery?: unknown; lid?: unknown; standby?: unknown } : null;
  const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
  return { mode: s.mode, failed: s.mode !== 'off' && s.active !== true, battery: bool(hw?.battery), lid: bool(hw?.lid), standby: bool(hw?.standby) };
}

/** 선택지 하나 — value 는 연결 프로그램에 보내는 모드. */
export interface AwakeOption { value: AwakeMode; text: string }
/**
 * 잠자기 설정의 선택지(#6555, 원준 2026-12-18). 이름표 없이 선택지가 상태를 말한다 — «잠자기 방지: 잠자기 방지» 가 되지 않게.
 *  · 배터리가 없다고 확인된 컴퓨터(데스크톱): 잠자기 방지 / 잠자기 허용. 늘 전원에 꽂혀 있어 «충전 중일 때만» 과 «항상» 이 같다.
 *  · 그 밖(노트북 · 모름): 충전 중일 때만 / 항상 / 허용.
 *  selected = 지금 모드를 보일 값. 데스크톱의 «항상»(예전에 고른 값)은 «잠자기 방지» 로 보인다 — 하는 일이 같다.
 */
export function awakeOptions(a: Pick<AwakeSetting, 'mode' | 'battery'>): { options: AwakeOption[]; selected: AwakeMode } {
  if (a.battery === false) {
    return {
      options: [{ value: 'ac', text: '잠자기 방지' }, { value: 'off', text: '잠자기 허용' }],
      selected: a.mode === 'off' ? 'off' : 'ac',
    };
  }
  return {
    options: [
      { value: 'ac', text: '충전 중일 때만 잠자기 방지' },
      { value: 'always', text: '항상 잠자기 방지' },
      { value: 'off', text: '잠자기 허용' },
    ],
    selected: a.mode,
  };
}

/** 물음표 설명의 선택지 한 줄 — 화면의 선택지와 같은 이름 · 하는 일 · 지금 설정인가. */
export interface AwakeHelpItem { value: AwakeMode; title: string; text: string; current: boolean }
/** 물음표를 눌렀을 때의 설명 — 왜(intro) · 선택지마다 한 줄(items) · 그 기기만의 주의(notes). */
export interface AwakeHelp { intro: string; items: AwakeHelpItem[]; notes: string[] }
/**
 * 물음표 설명(#6555, 원준 2026-12-18 «지금 상태만이 아니라 다른 선택지도 설명해야 처음 보는 사람이 고를 수 있다»).
 *  · 맨 위는 이 설정이 왜 있나(종전엔 섹션 설명 줄에 있던 문장).
 *  · 가운데는 이 기기에서 고를 수 있는 선택지 전부(데스크톱 둘 · 노트북 · 모름 셋) — 지금 설정에 표시.
 *  · 끝은 그 기기에만 해당하는 주의와 **할 일**. 덮개가 없다고 확인된 기기엔 덮개 얘기를 하지 않는다.
 *    윈도우 최신 대기(S0)는 우리 억제가 통하지 않을 수 있어, 그 PC(모르면 «일부 PC»)에만 Windows 전원 설정을 안내한다
 *    (원준 2026-12-18 «오류가 날 수 있다는 걸 알면 조치를 적어 줘야지»).
 */
export const STANDBY_FIX = '연결이 자주 끊기면 Windows 설정의 전원 항목에서 전원에 연결됐을 때 절전 모드로 전환하는 시간을 [안 함]으로 바꿔 주세요.';
export function awakeHelp(a: Pick<AwakeSetting, 'mode' | 'battery' | 'lid'> & { standby?: boolean | null }, platform: string | null): AwakeHelp {
  const { options, selected } = awakeOptions(a);
  const text: Record<AwakeMode, string> = {
    ac: a.battery === false ? '화면이 꺼져도 잠들지 않습니다.' : '전원에 연결돼 있으면 화면이 꺼져도 잠들지 않습니다.',
    always: '배터리를 쓸 때도 잠들지 않습니다. 배터리가 더 빨리 닳습니다.',
    off: '컴퓨터의 절전 설정을 따릅니다. 잠들면 라이블리에서 깨울 수 없습니다.',
  };
  const notes: string[] = [];
  const lid = a.lid !== false;
  if (platform === 'darwin') {
    if (lid) notes.push('맥북은 덮개를 닫으면 잠들 수 있으니 열어 두세요.');
  } else if (platform === 'win32') {
    if (lid) notes.push('노트북은 덮개를 열어 두세요.');
    if (a.standby === true) notes.push('이 PC는 Windows 절전 방식 때문에 라이블리가 잠자기를 막지 못할 수 있습니다. ' + STANDBY_FIX);
    else if (a.standby !== false) notes.push('일부 Windows PC는 절전 방식 때문에 라이블리가 잠자기를 막지 못할 수 있습니다. ' + STANDBY_FIX);
  }
  return {
    intro: '다른 기기에서 접속하려면 컴퓨터가 잠들지 않게 설정하세요.',
    items: options.map((o) => ({ value: o.value, title: o.text, text: text[o.value], current: o.value === selected })),
    notes,
  };
}

export interface MyComputer {
  awake: ReturnType<typeof awakeSetting>;
  id: string; name: string; platform: string | null;
  /** false = 연결을 끊었다(서버가 막는다 — 다시 허용할 때까지 그 컴퓨터로 작업을 열 수 없다) */
  enabled: boolean;
  online: boolean;
  lastSeen: string | null;
  /** #6707 이 컴퓨터가 어떤 컴퓨터 안의 격리 실행이면 그 상태. 보통 컴퓨터는 null. */
  guest: { state: string; os: string | null; at: string | null } | null;
  /** 격리 실행이 들어 있는 컴퓨터(그 컴퓨터도 직접 연결돼 있을 때만). */
  hostNode: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

function guestCell(raw: unknown): MyComputer['guest'] {
  const g = raw && typeof raw === 'object' ? raw as { state?: unknown; os?: unknown; at?: unknown } : null;
  const state = str(g?.state);
  return state ? { state, os: str(g?.os), at: str(g?.at) } : null;
}

/** GET /api/ui/nodes?mine=1 의 답 → 목록. 모양이 아니면 빈 목록. id 없는 줄은 버린다. 이름이 없으면 id 로 부른다. */
export function readMyComputers(raw: unknown): MyComputer[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown }).nodes) ? (raw as { nodes: unknown[] }).nodes : [];
  const out: MyComputer[] = [];
  for (const x of list) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const id = str(o.id);
    if (!id) continue;
    out.push({
      id, name: str(o.name) ?? id, platform: str(o.platform), awake: awakeSetting(o.keep_awake),
      //  enabled 가 빠진 줄(구 서버)은 끊었다고 말하지 않는다 — 거짓 «연결 끊음» 이 더 나쁘다.
      enabled: o.enabled !== false, online: o.online === true, lastSeen: str(o.last_seen),
      guest: guestCell(o.guest), hostNode: str(o.host_node),
    });
  }
  return out;
}

/** 운영체제 이름 — 에이전트가 보내는 process.platform 값. 모르면 null(줄에 적지 않는다). */
export function platformLabel(p: string | null): string | null {
  if (p === 'darwin') return 'macOS';
  if (p === 'win32') return 'Windows';
  if (p === 'linux') return 'Linux';
  return null;
}

/** 지난 시각 → «방금 · N분 전 · N시간 전 · N일 전». 못 읽으면 null. */
export function agoText(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const m = Math.max(0, Math.floor((now - t) / 60000));
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}시간 전`;
  return `${Math.floor(h / 24)}일 전`;
}

export type PcTone = 'ok' | 'off' | 'cut';
export interface PcRowView { pill: string; tone: PcTone; meta: string; isThis: boolean }
/**
 * 한 줄의 표시. 상태는 하나만 — 끊음이 먼저다(끊은 컴퓨터는 켜져 있어도 쓸 수 없다).
 *  이 PC 는 앱이 아는 연결(thisConnected)을 함께 본다 — 서버 목록은 몇 초 늦을 수 있다.
 *  meta = 운영체제 · (오프라인이면) 마지막 연결.
 */
export function pcRowView(c: MyComputer, o: { thisId: string | null; thisConnected?: boolean | null; now: number }): PcRowView {
  const isThis = !!o.thisId && c.id === o.thisId;
  if (c.guest) return guestRowView(c, o.now);
  const on = c.online || (isThis && o.thisConnected === true);
  const [pill, tone]: [string, PcTone] = !c.enabled ? ['연결 끊음', 'cut'] : on ? ['온라인', 'ok'] : ['오프라인', 'off'];
  const ago = tone === 'off' ? agoText(c.lastSeen, o.now) : null;
  const meta = [platformLabel(c.platform), ago ? `마지막 연결 ${ago}` : null].filter(Boolean).join(' · ');
  return { pill, tone, meta, isThis };
}

/** 앱은 1분마다 상태를 알린다. 이만큼 소식이 없으면 앱이 꺼진 것으로 본다(서버 node/guest.ts GUEST_FRESH_MS 와 같은 값). */
const GUEST_FRESH_MS = 150_000;
/** 격리 실행 줄. 쉬는 중은 꺼진 것이 아니다. 작업을 시작하면 켜진다. */
function guestRowView(c: MyComputer, now: number): PcRowView {
  const g = c.guest!, at = g.at ? Date.parse(g.at) : NaN, fresh = c.online || (Number.isFinite(at) && now - at < GUEST_FRESH_MS);
  const [pill, tone]: [string, PcTone] = !c.enabled ? ['연결 끊음', 'cut'] : c.online ? ['온라인', 'ok'] : !fresh ? ['오프라인', 'off']
    : g.state === 'idle' || g.state === 'ready' ? ['쉬는 중', 'ok'] : g.state === 'preparing' ? ['준비 중', 'off'] : g.state === 'unsupported' ? ['쓸 수 없음', 'off'] : g.state === 'off' ? ['꺼짐', 'off'] : ['준비 필요', 'off'];
  const os = platformLabel(g.os), ago = pill === '오프라인' ? agoText(c.lastSeen, now) : null;
  return { pill, tone, meta: [`${os ? `${os} 안의 ` : ''}분리된 공간`, ago ? `마지막 연결 ${ago}` : null].filter(Boolean).join(' · '), isThis: false };
}

/** 줄 순서 — 이 PC 가 맨 위, 그다음 연결된 것, 그다음 최근에 본 것. 같으면 이름 순. 격리 실행은 그것이 들어 있는 컴퓨터 바로 아래에 둔다. */
export function sortMyComputers(list: MyComputer[], thisId: string | null): MyComputer[] {
  const inside = (c: MyComputer) => !!c.guest && !!c.hostNode && c.hostNode !== c.id && list.some((h) => h.id === c.hostNode && !h.guest);
  return byRank(list.filter((c) => !inside(c)), thisId).flatMap((c) => [c, ...byRank(list.filter((g) => inside(g) && g.hostNode === c.id), thisId)]);
}
function byRank(list: MyComputer[], thisId: string | null): MyComputer[] {
  const rank = (c: MyComputer) => (thisId && c.id === thisId ? 0 : c.enabled && c.online ? 1 : c.enabled ? 2 : 3);
  const seen = (c: MyComputer) => (c.lastSeen ? Date.parse(c.lastSeen) || 0 : 0);
  return [...list].sort((a, b) => rank(a) - rank(b) || seen(b) - seen(a) || a.name.localeCompare(b.name, 'ko'));
}

// ── 사용량 ──────────────────────────────────────────────────────────────────

export interface UsageRow { key: string; label: string; used: number; limit: number; text: string; ratio: number | null; over: boolean; warn: boolean; enforced: boolean }
export interface UsageView {
  status: 'ok' | 'warn' | 'over';
  restricted: boolean;
  graceMs: number | null;
  weekStart: string;
  rows: UsageRow[];
  humanHours: number;
  embedMonth: number;
  workspaces: Array<{ name: string; folderBytes: number }>;
  plan: PlanView | null;
  /** 요금 화면 주소(#6267 — 계정 서버가 준다). https 가 아니면 null */
  plansUrl: string | null;
  plansAppUrl: string | null;
  distill: DistillUsageView | null;
}
/** 지금 이 워크스페이스의 플랜(#6266). 한도를 걸지도 예고하지도 않은 워크스페이스면 null — 화면은 종전대로 그린다. */
export interface PlanMeterView { used: number; limit: number | null; over: boolean; warn: boolean; /** used 중 CPU·메모리를 늘려 더 쓴 크레딧(#6705) */ extra?: number; /** 작은 사양이라 덜 쓴 크레딧 */ saved?: number }
export interface PlanView {
  label: string;
  /** 한도를 거는 중인가. false 면 startsAt 부터 건다 */
  enforced: boolean;
  startsAt: string | null;
  /** 결제로 산 기간의 끝(ISO). 없으면 null */
  paidUntil: string | null;
  resetsAt: string | null;
  compute: PlanMeterView;
  storage: PlanMeterView;
  /** 작은 사양의 메모리와, 그 안에서 도는 세션이 1시간에 쓰는 크레딧(#6705). 따로 세지 않는 계정 서버면 null */
  small: { memMb: number; perHour: number } | null;
  blockMessage: string | null;
  /** #6493 — 이번 주 AI 크레딧. 옛 계정 서버(칸 없음)면 null — 칸을 그리지 않는다 */
  ai: PlanMeterView | null;
  /** AI 크레딧을 다 써서 라이블리 AI 를 막는 동안의 문장(계정 서버가 준다). 막지 않으면 null */
  aiMessage: string | null;
}
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function readMeter(raw: unknown): PlanMeterView | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  return { used: num(m.used), limit: typeof m.limit === 'number' && Number.isFinite(m.limit) ? m.limit : null, over: m.over === true, warn: m.warn === true, ...(num(m.extra) > 0 ? { extra: num(m.extra) } : {}), ...(num(m.saved) > 0 ? { saved: num(m.saved) } : {}) };
}
/** 계정 서버의 plan 칸 → 화면 모양. 모양이 아니면 null. */
export function readPlan(raw: unknown): PlanView | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const compute = readMeter(p.compute), storage = readMeter(p.storage), label = str(p.label);
  if (!compute || !storage || !label) return null;
  const s = (p.small ?? {}) as Record<string, unknown>, memMb = num(s.mem_mb), perHour = num(s.per_hour);
  return {
    label, enforced: p.enforced === true, startsAt: str(p.starts_at) ?? null, paidUntil: str(p.paid_until) ?? null, resetsAt: str(p.resets_at) ?? null,
    compute, storage, small: memMb > 0 && perHour > 0 && perHour < 1 ? { memMb, perHour } : null, blockMessage: p.block_compute === true ? (str(p.block_message) ?? null) : null,
    ai: readMeter(p.ai), aiMessage: p.block_ai === true ? (str(p.ai_message) ?? null) : null,
  };
}
/** 플랜의 한도를 넘었나 — 사이드바의 빨간 점. 예고만 한 동안은 아니다. */
export function planOver(p: PlanView | null): boolean { return !!p && p.enforced && (p.compute.over || p.storage.over || !!p.ai?.over); }
/** «12월 21일(월) 0시» — 크레딧은 한국 시각으로 찬다. 보는 사람의 시간대로 바꾸지 않는다. */
export function kstHourText(iso: string | null): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms + 9 * 3600000);
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일(${'일월화수목금토'[d.getUTCDay()]}) ${d.getUTCHours()}시`;
}

/** #6128 이번 주에 라이블리 AI 증류가 쓴 크레딧. 그 칸이 없으면(쓸 수 없는 워크스페이스 · 옛 계정 서버) null. */
export interface DistillUsageView { used: number; limit: number | null; /** false 면 세기만 하고 크레딧에서 빼지 않는다 */ priced: boolean }
function readDistill(raw: unknown): DistillUsageView | null {
  const d = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!d || typeof d.used !== 'number') return null;
  return { used: num(d.used), limit: typeof d.limit === 'number' && d.limit > 0 ? d.limit : null, priced: d.priced === true };
}

/** GET /api/ui/me/usage 의 답 → 화면이 쓸 모양. available:false(셀프호스트)나 모양이 아니면 null. */
export function readUsage(raw: unknown): UsageView | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o.available !== true || !Array.isArray(o.rows)) return null;
  const status = o.status === 'over' || o.status === 'warn' ? o.status : 'ok';
  const rows: UsageRow[] = [];
  for (const x of o.rows) {
    if (!x || typeof x !== 'object') continue;
    const r = x as Record<string, unknown>;
    if (!str(r.key)) continue;
    rows.push({
      key: String(r.key), label: str(r.label) ?? String(r.key), used: num(r.used), limit: num(r.limit), text: str(r.text) ?? '',
      ratio: typeof r.ratio === 'number' && Number.isFinite(r.ratio) ? r.ratio : null,
      over: r.over === true, warn: r.warn === true, enforced: r.enforced !== false,
    });
  }
  const ws = Array.isArray(o.workspaces) ? o.workspaces : [];
  return {
    status, restricted: status === 'over' && o.restricted === true,
    graceMs: status === 'over' && typeof o.grace_remaining_ms === 'number' && Number.isFinite(o.grace_remaining_ms) ? Math.max(0, o.grace_remaining_ms) : null,
    weekStart: str(o.week_start) ?? '',
    rows, humanHours: num(o.human_hours), embedMonth: num(o.embed_month_chunks),
    workspaces: ws.flatMap((w) => {
      const r = w && typeof w === 'object' ? (w as Record<string, unknown>) : null;
      return r && str(r.name) ? [{ name: String(r.name), folderBytes: num(r.folder_bytes) }] : [];
    }),
    plan: readPlan(o.plan), distill: readDistill(o.distill),
    plansUrl: /^https:\/\//.test(str(o.plans_url) ?? '') ? String(o.plans_url) : null,
    plansAppUrl: str(o.plans_app_url),
  };
}

/** 앱 안에는 현재 워크스페이스의 계정 서버가 같은 대상을 가리킬 때만 요금표를 연다. */
export function appPlanPage(u: Pick<UsageView, 'plansUrl' | 'plansAppUrl'>, origin: string): string | null {
  if (!u.plansUrl || !u.plansAppUrl) return null;
  try {
    const page = new URL(u.plansAppUrl);
    const gateway = new URL(origin);
    const slug = gateway.hostname.split('.')[0];
    const ws = page.searchParams.get('ws');
    if (!/^[a-z0-9-]{1,63}$/.test(slug) || gateway.origin !== `https://${slug}.${page.host}`) return null;
    if (!ws || !/^[a-z0-9-]{1,63}$/.test(ws) || new URL(u.plansUrl).searchParams.get('ws') !== ws) return null;
    const expected = `https://${page.host}/plans?ws=${ws}`;
    return page.href === expected ? expected : null;
  } catch { return null; }
}

/** 막대의 채움(0~100). 넘었거나 비율을 모르는데 넘음이면 가득. */
export function barPct(r: Pick<UsageRow, 'ratio' | 'over'>): number {
  if (r.over) return 100;
  return r.ratio === null ? 0 : Math.max(0, Math.min(100, Math.round(r.ratio * 100)));
}

/** 남은 유예 → «N시간 N분» (한 시간 안이면 분만). */
export function graceText(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(m / 60), r = m % 60;
  return h ? (r ? `${h}시간 ${r}분` : `${h}시간`) : `${r}분`;
}

/**
 * 맨 위 알림 — 막는 칸(enforced)만 사유로 적는다(재기만 하는 칸을 «이것 때문에» 라고 하면 거짓이다 — 계정 서버 statusNotice 와 같은 규율).
 *  ok → null.
 */
export function usageNotice(u: UsageView): { tone: 'warn' | 'over'; title: string; body: string } | null {
  if (u.status === 'ok') return null;
  const hit = u.rows.filter((r) => r.enforced && (u.status === 'over' ? r.over : r.warn || r.over)).map((r) => r.label);
  const what = hit.length ? hit.join(', ') : '사용량';
  if (u.status === 'warn') {
    const worst = Math.max(0, ...u.rows.filter((r) => r.enforced && r.ratio !== null).map((r) => r.ratio as number));
    return { tone: 'warn', title: `${what} 한도의 ${Math.round(worst * 100)}%를 썼습니다.`, body: '한도를 넘으면 24시간 뒤부터 자동화(수집·증류)가 멈춥니다.' };
  }
  if (u.restricted) return { tone: 'over', title: `${what} 한도를 넘었습니다.`, body: '자동화(수집·증류)가 멈췄습니다. 열려 있는 세션과 화면은 그대로 씁니다.' };
  return { tone: 'over', title: `${what} 한도를 넘었습니다.`, body: `${u.graceMs !== null ? graceText(u.graceMs) + ' 뒤부터' : '곧'} 자동화(수집·증류)가 멈춥니다. 열려 있는 세션과 화면은 그대로 씁니다.` };
}

/** 바이트 → GB(소수 둘). */
export const gbText = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(2)}GB`;
