// «멤버 토큰 수집기 토글» 팩토리(#2247) — 슬랙(slack-connect.ts)·구글(google-connect.ts)이 각자 들고 있던 같은 80줄을 하나로.
//
//  한 앱의 «모아 두기»가 하는 일은 늘 같다: 수집기 인스턴스 1행을 upsert 하고 config.token_source 로 **켠 사람의 금고**를
//  가리킨다. 토큰은 복사되지 않는다. 앱마다 다른 것은 프리셋·자격 kind·범위 필드뿐이라 그 셋을 표로 받고 나머지는 여기서 한다.
//  불변식(슬랙·노션·구글에서 굳은 규약):
//   ① (#5999 로 바뀜) 수집기는 **인증 하나에 하나**다(perMember) — 구성원마다 제 수집기를 갖고, 켜기·끄기·상태는 부른 사람의 것만 본다.
//      종전에는 앱마다 하나를 두고 켤 때마다 호출자의 연결로 갈아끼웠다. 구성원 토큰은 그 사람이 보는 범위만 읽으므로 그러면
//      다른 사람만 보는 그릇이 빠지고(덜 모임) 메일은 모으는 메일함이 통째로 바뀌었다. 누가 어느 그릇을 읽을지는 수집 단위 표가
//      정한다(org/collect/unit-readers.ts — 겹치는 그릇은 한 수집기만 읽는다). 전임자가 나가 멈춘 수집기는 «끊김» 으로 판정돼
//      그 그릇을 볼 수 있는 다른 사람의 수집기가 이어받는다. 구조 엔티티로 들어오는 앱(ClickUp)만 종전대로 하나다.
//   ② 끄기 = enabled:false. 삭제가 아니다 — 커서·자료가 남고 다시 켜면 이어받는다.
//   ③ 자격이 없으면 켜지 않고 needs_connect 로 말한다(400 이 아니라 200 — 화면이 «먼저 토큰을 저장하세요» 로 안내한다).
//   ④ 범위가 필요한 앱(피그마: 파일 링크/팀 id)은 범위 없이는 켜지 않고 needs_scope 로 말한다 — 안 그러면 크론이 붙어
//      매 주기 «수집할 파일이 없습니다» 실패 로그만 쌓인다(노션 needs_connect 와 같은 모양의 «아직 못 켬» 응답).
import { announceCollectEnabled } from "../org/collect/announce.js";
import { z } from "zod";
import type { Capability } from "./types.js";
import { canManageWorkspace } from "./principal.js";
import { HttpError } from "./rest-util.js";
import { findMemberCollector, listCollectors, unitManagedOnSave, upsertCollector, type CollectorView } from "../org/store/collectors.js";
export { findMemberCollector, unitManagedOnSave };
import { getMemberSecret, listMemberSecretsPublic, memberOwner } from "../org/credentials/member-secret-store.js";
import { isCheckedToken, standingOf, type TokenCheck, type TokenStanding } from "../org/credentials/token-check.js";
import { recheckDueTokens } from "../org/credentials/token-recheck.js";
import { resetConnectorConfigCache } from "../connectors/config.js";

export interface MemberCollectSpec {
  /** REST 경로·capability 이름의 축 — org_<system>_collect(_set) · /api/ui/org/<system>/collect. */
  system: string;
  /** org_collector.preset_key. */
  preset: string;
  /** org_collector.instance_key — 커서 네임스페이스. 토글이 만드는 인스턴스 하나(perMember 면 사람마다 `<instance>:<구성원 id>`). */
  instance: string;
  /**
   * true 면 수집기가 **사람마다 하나**다(인증 하나에 수집기 하나 — #5999 로 구성원 토큰 앱의 기본). 상태·켜기·끄기는
   *  모두 **부른 사람의 수집기**를 본다. 같은 그릇을 둘이 모아도 자료는 외부 좌표로 한 건이 된다.
   *  false 는 워크스페이스에 하나(켠 사람의 연결로 갈아끼운다) — 구조 엔티티로 들어오는 ClickUp 만 남았다.
   */
  perMember?: boolean;
  /**
   * (#5999) 단위 관리 수집기로 만든다 — 무엇을 읽을지는 수집 단위 표의 담당 판정이 정하고, 넣는 자료는 단위의 공개범위대로 열린다
   *  (org_collector.unit_managed). perMember 인 자료(source) 앱에 준다. 주인별 잠금을 제 커넥터가 하는 Zotero 는 주지 않는다.
   */
  unitManaged?: boolean;
  /** 켠 사람의 금고에서 찾을 자격 kind(예 figma_token). scope_key 는 ''(단일 대상 kind). */
  credKind: string;
  /** true 면 scope_key 를 가리지 않고 그 kind 슬롯이 하나라도 있으면 연결로 본다(github_pat: 호스트 키 PAT 또는 '' 키 OAuth 묶음). */
  credAnyScope?: boolean;
  /** 범위가 비어 있을 때 채울 기본값(예 [GitHub 연결]에서 고른 저장소). 이것도 비면 needs_scope. */
  defaultScope?: () => Promise<Record<string, string>>;
  /** 켤 때 함께 저장할 설정(예 GitLab host = 그 사람 토큰의 호스트). 입력 scope 가 우선한다. */
  extraConfig?: (actor: string) => Promise<Record<string, string>>;
  /** 자격이 없을 때 **여기서 동의를 시작**한다(토글이 곧 연결 — 노션·구글 규약). needs_connect 응답에 authorization_url 이 실린다. */
  connectStart?: (actor: string) => Promise<{ authorization_url: string }>;
  /** 상태에 얹을 앱 고유 사실(예 Linear: 라이블리 앱 client 등록 여부 app_ready). 화면이 «다음에 뭘 누를지» 정하는 데 쓴다. */
  extraState?: () => Promise<Record<string, unknown>>;
  /** 앱 이름(응답 문장). */
  appLabel: string;
  /** 수집기 label 기본값. */
  label: string;
  /** 수집기 note(관리탭에서 «왜 생겼나»를 읽게). */
  note: string;
  /** 사람이 자격을 저장하는 화면 — needs_connect 문장. */
  connectHint: string;
  /** 범위를 담는 config 키들(프리셋 필드에 있어야 저장된다). 이 중 하나라도 비어 있지 않아야 켠다(requireScope). */
  scopeKeys?: string[];
  /** true 면 범위 없이는 켜지 않는다(needs_scope). */
  requireScope?: boolean;
  /** needs_scope 문장. */
  scopeHint?: string;
  /** 켤 때 실제로 저장할 범위를 검사한다. 오류 메시지가 있으면 설정을 쓰지 않는다. */
  scopeError?: (scope: Record<string, unknown>) => string | null;
  /**
   * #2243 3차 — 범위가 아니라 «어떻게 모을지»인 config 키(무엇을 include_prs · 언제부터 backfill_since).
   * scopeKeys 와 나눠 두는 이유: scopeSatisfied 는 scopeKeys 만 본다(requireScope 인 앱 — 지금은 피그마뿐).
   * #2232 — github·gitlab 은 «비면 전체»가 기본이 됐다(커넥터가 열거). 피그마만 API 가 팀 목록을 안 줘 범위가 필수다.
   */
  optionKeys?: string[];
  /** 토글 설명에 붙는 한 줄(무엇이 어디로 가는지). */
  outcome: string;
}

export interface MemberCollectState {
  enabled: boolean;
  collector_id: number | null;
  /** 켜져 있으면 누구의 연결로 도는지. */
  member: string | null;
  /** 그 사람의 자격이 아직 금고에 있고 앱이 거절하지 않았는지(null = 켜져 있지 않음). */
  member_connected: boolean | null;
  /** 호출자 본인이 쓸 수 있는 자격을 저장해 뒀는가 — 켜기 버튼의 활성 조건. 앱이 거절했거나 아직 확인하지 못한 토큰은 세지 않는다(#6921). */
  me_connected: boolean;
  /** (#6921) 저장은 돼 있는데 연결로 세지 않는 까닭 — rejected=앱이 거절했다 · unchecked=아직 확인하지 못했다. 그 밖에는 null. */
  me_token_check: TokenCheck | null;
  /** 지금 저장된 범위(scopeKeys 의 값). */
  scope: Record<string, string>;
  /** 범위가 필요한데 비어 있다(켜기 전·후 모두 의미 있음). */
  needs_scope: boolean;
  /**
   * #2243 3차 — 얼마나 자주 다시 읽는지(초). 종전엔 관리탭에만 있어 앱 상세는 «30분»을 글로만 말했다.
   * DB(org_collector.sync_interval_sec)·크론(collector-<id>)은 원래 수집기별이었고, 막혀 있던 건 이 멤버 창구뿐이다.
   */
  sync_interval_sec: number | null;
  /** 마지막으로 실제 읽은 때 — «켰는데 뭐가 되고 있는지 모르겠다»에 답하는 값. */
  last_run: { status: string; started_at: string; finished_at: string | null } | null;
}

/** 화면이 고르게 하는 주기 — 초. 관리탭 드롭다운(300~86400)과 같은 눈금에 10분 아래를 하나 더 뒀다. */
export const COLLECT_INTERVALS = [600, 1800, 3600, 10800, 86400] as const;
/** 서버가 받아 주는 범위 — DB CHECK(60~604800)보다 좁게 잡는다(사람이 고르는 값이라). */
export function normalizeInterval(v: unknown): number | null {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return null;
  return COLLECT_INTERVALS.includes(n as (typeof COLLECT_INTERVALS)[number]) ? n : null;
}

/** 범위가 찼는가 — 순수. scopeKeys 가 없거나 requireScope 가 아니면 늘 참. */
export function scopeSatisfied(spec: Pick<MemberCollectSpec, "scopeKeys" | "requireScope">, config: Record<string, unknown>): boolean {
  if (!spec.requireScope || !spec.scopeKeys?.length) return true;
  return spec.scopeKeys.some((k) => String(config[k] ?? "").trim().length > 0);
}

/** 토글 한 번이 할 행동 — 순수(테스트가 표를 돈다). */
export type MemberCollectAction = "disable" | "needs_connect" | "needs_scope" | "enable";
export function memberCollectPlan(i: { enabled: boolean; meConnected: boolean; scopeOk: boolean }): MemberCollectAction {
  if (!i.enabled) return "disable";
  if (!i.meConnected) return "needs_connect";
  if (!i.scopeOk) return "needs_scope";
  return "enable";
}

function tokenSourceMember(c: CollectorView | undefined): string | null {
  const ts = c?.config?.token_source ?? "";
  return ts.startsWith("member:") ? ts.slice("member:".length) : null;
}
/** 화면이 되돌려 보낼 수 있는 config 키 전부 — 범위 + 옵션. */
function memberKeys(spec: Pick<MemberCollectSpec, "scopeKeys" | "optionKeys">): string[] {
  return [...(spec.scopeKeys ?? []), ...(spec.optionKeys ?? [])];
}
function pickScope(spec: MemberCollectSpec, config: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of memberKeys(spec)) { const v = config?.[k]; if (typeof v === "string" && v) out[k] = v; }
  return out;
}
/** 입력 scope 를 문자열 맵으로 — 배열은 줄바꿈으로 합친다(칸마다 공백·줄바꿈으로 나눠 읽고, 폴더 경로에는 공백이 들어간다). */
export function normalizeScopeInput(spec: Pick<MemberCollectSpec, "scopeKeys" | "optionKeys">, raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const k of memberKeys(spec)) {
    const v = (raw as Record<string, unknown>)[k];
    if (v === undefined || v === null) continue;
    out[k] = Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).join("\n") : String(v).trim();
  }
  return out;
}

/** 그 사람의 수집기 인스턴스 키 — perMember 면 사람마다, 아니면 하나. 순수. */
export function memberInstanceKey(spec: Pick<MemberCollectSpec, "instance" | "perMember">, memberId: string): string {
  return spec.perMember ? `${spec.instance}:${memberId}` : spec.instance;
}

export function makeMemberTokenCollect(spec: MemberCollectSpec): Capability[] {
  const find = (all: CollectorView[], memberId: string): CollectorView | undefined =>
    spec.perMember
      ? findMemberCollector(all, spec.preset, spec.instance, memberId)
      : all.find((c) => c.preset_key === spec.preset && c.instance_key === spec.instance);
  //  (#6921) 토큰이 «있나» 만이 아니라 앱이 «받아 주나» 까지 본다. 개인 토큰이 아닌 자격(리니어 · 아웃룩의 로그인)은 종전대로 있나만 본다.
  const standing = async (memberId: string, recheck = false): Promise<TokenStanding> => {
    if (!spec.credAnyScope && !isCheckedToken(spec.credKind)) {
      const r = await getMemberSecret(memberOwner(memberId), spec.credKind, "").catch(() => null);
      return { held: !!r?.secret, check: null };
    }
    const rows = (await listMemberSecretsPublic(memberOwner(memberId)).catch(() => [])).filter((r) => spec.credAnyScope || !r.scope_key);
    if (recheck) void recheckDueTokens(rows, spec.credKind).catch(() => {});
    return standingOf(rows, spec.credKind);
  };
  const stateOf = async (callerId: string): Promise<MemberCollectState & Record<string, unknown>> => {
    const inst = find(await listCollectors(), callerId);
    const member = tokenSourceMember(inst);
    const scope = pickScope(spec, inst?.config);
    const extra = spec.extraState ? await spec.extraState().catch(() => ({})) : {};
    const mine = await standing(callerId, true);
    const runner = !inst?.enabled || !member ? null : member === callerId ? mine : await standing(member);
    return {
      ...extra,
      enabled: !!inst?.enabled, collector_id: inst?.id ?? null, member,
      member_connected: runner && runner.held && runner.check?.state !== "rejected",
      me_connected: mine.held && !mine.check, me_token_check: mine.check,
      scope, needs_scope: !scopeSatisfied(spec, inst?.config ?? {}),
      sync_interval_sec: inst?.sync_interval_sec ?? null,
      last_run: inst?.last_run
        ? { status: inst.last_run.status, started_at: inst.last_run.started_at, finished_at: inst.last_run.finished_at }
        : null,
    };
  };

  const get: Capability = {
    name: `org_${spec.system}_collect`, title: `${spec.appLabel} 자료 가져오기 상태`,
    description: `"자료 가져오기" 상태 — ${spec.appLabel} 수집기(켠 사람의 연결로 돈다)의 켜짐 여부·누구의 연결인지·내 자격 유무·범위. 토글은 org_${spec.system}_collect_set.`,
    scope: "memory", input: {},
    expose: { mcp: true, rest: [{ method: "GET", paths: [`/api/ui/org/${spec.system}/collect`], parse: () => ({}) }] },
    handler: async (_input, user) => {
      if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
      return stateOf(user.userId);
    },
  };

  const scopeDesc = spec.scopeKeys?.length ? ` scope 로 범위를 넣는다(${spec.scopeKeys.join("·")}).` : "";
  const set: Capability = {
    name: `org_${spec.system}_collect_set`, title: `${spec.appLabel} 자료 가져오기 켜기/끄기`,
    description:
      `"자료 가져오기" 토글(admin). enabled=true 면 호출자의 ${spec.appLabel} 자격(금고 ${spec.credKind})으로 수집기를 만들거나 켠다` +
      `(token_source=member:<나>, 토큰 복사 0). ${spec.outcome}${scopeDesc} 자격이 없으면 needs_connect, ` +
      (spec.requireScope ? "범위가 비어 있으면 needs_scope 로 답하고 켜지 않는다. " : "") +
      "false 면 끈다(삭제 아님 — 커서·자료 보존).",
    scope: "memory",
    input: {
      only_if_new: z.boolean().optional().describe("첫 연결에서만 켜기. 이미 있으면 꺼 둔 상태와 범위를 그대로 둔다"),
      enabled: z.boolean().describe("true=켜기(내 자격으로) · false=끄기"),
      scope: z.record(z.union([z.string(), z.array(z.string())])).optional().describe(
        spec.scopeKeys?.length ? `범위(${spec.scopeKeys.join(" | ")}) — 켜면서 함께 저장. 켜진 뒤 범위만 바꿀 때도 enabled:true 와 함께` : "이 앱은 범위 입력이 없다"),
      sync_interval_sec: z.number().int().optional().describe(
        `얼마나 자주 다시 읽을지(초). 고를 수 있는 값: ${COLLECT_INTERVALS.join(" | ")}. 생략하면 지금 주기를 유지한다`),
    },
    expose: { mcp: true, rest: [{ method: "POST", paths: [`/api/ui/org/${spec.system}/collect`], parse: (req) => req.body ?? {} }] },
    handler: async (input, user, ctx) => {
      if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
      const i = (input ?? {}) as { enabled?: unknown; only_if_new?: boolean; scope?: unknown; sync_interval_sec?: unknown };
      //  주기는 «켜기»와 무관하게 저장된다 — 값이 안 오면 undefined 로 두어 upsert 가 지금 값을 유지하게 한다.
      const interval = i.sync_interval_sec === undefined ? undefined : (normalizeInterval(i.sync_interval_sec) ?? undefined);
      const actor = user.userId;
      const source = ctx?.source ?? "web";
      const inst = find(await listCollectors(), actor);
      if (i.only_if_new) {
        if (!canManageWorkspace(user)) throw new HttpError(403, "수집 설정 권한이 필요합니다.");
        if (i.enabled !== true) throw new HttpError(400, "첫 연결에서는 수집을 켜는 요청만 가능합니다.");
        if (inst) return { ok: true, kept: true, enabled: inst.enabled, state: await stateOf(actor) };
      }
      let scopeIn = normalizeScopeInput(spec, i.scope);
      let merged: Record<string, unknown> = { ...(inst?.config ?? {}), ...scopeIn };
      // 범위가 비면 앱이 아는 기본값(예 [GitHub 연결]에서 고른 저장소)으로 채운다 — 그 선택이 곧 범위라 사람이 두 번 고르지 않는다.
      if (i.enabled === true && spec.defaultScope && !scopeSatisfied(spec, merged)) {
        const dflt = normalizeScopeInput(spec, await spec.defaultScope().catch(() => ({})));
        if (scopeSatisfied(spec, dflt)) { scopeIn = { ...dflt, ...scopeIn }; merged = { ...merged, ...scopeIn }; }
      }
      //  앱이 거절한 토큰으로는 켜지 않는다. 아직 확인하지 못한 토큰은 막지 않는다 — 확인만 안 되는 회사 서버에서도 종전처럼 켤 수 있어야 한다.
      const mine = await standing(actor);
      const plan = memberCollectPlan({
        enabled: i.enabled === true, meConnected: mine.held && mine.check?.state !== "rejected", scopeOk: scopeSatisfied(spec, merged),
      });

      if (plan === "disable") {
        //  꺼진 채로 범위·종류를 바꾸는 것도 저장한다 — 화면은 «켜기와 무관하게 저장된다»고 말하고 «저장했어요»를 띄운다.
        //   종전엔 끈 상태의 scope 를 버려, 그 말이 거짓이었다(리뷰 지적). 수집기가 아직 없으면 저장할 자리가 없다(켤 때 만든다).
        const hasScope = Object.keys(scopeIn).length > 0;
        if (inst?.enabled || (interval && inst) || (hasScope && inst)) {
          await upsertCollector({
            id: inst!.id, enabled: false, ...(interval ? { sync_interval_sec: interval } : {}), ...(hasScope ? { config: scopeIn } : {}),
          }, actor, source);
          resetConnectorConfigCache();
        }
        return { ok: true, enabled: false, state: await stateOf(actor) };
      }
      if (plan === "needs_connect") {
        if (spec.connectStart) {
          // 토글이 곧 연결(노션·구글 규약) — 동의 URL 을 함께 준다. 웹은 새 탭으로 열고 돌아오면 다시 켠다.
          try {
            const c = await spec.connectStart(actor);
            return { ok: false, needs_connect: true, authorization_url: c.authorization_url, message: spec.appLabel + " 화면에서 [허용]을 누르면 연결되고, 다시 켜면 모으기가 시작됩니다.", state: await stateOf(actor) };
          } catch (e) { throw new HttpError(409, (e as Error).message); }
        }
        if (mine.check) return { ok: false, needs_connect: true, message: mine.check.message, state: await stateOf(actor) };
        return { ok: false, needs_connect: true, message: `먼저 ${spec.connectHint} — 자료 가져오기은 그 자격으로 돕니다.`, state: await stateOf(actor) };
      }
      if (plan === "needs_scope") {
        // 범위 입력이 왔지만 아직 부족하면(비어 있는 값) 저장할 것도 없다 — 켜지 않고 무엇이 필요한지만 말한다.
        return { ok: false, needs_scope: true, message: spec.scopeHint ?? "모을 범위를 먼저 넣어 주세요.", state: await stateOf(actor) };
      }
      const scopeError = spec.scopeError?.(merged);
      if (scopeError) return { ok: false, needs_scope: true, message: scopeError, state: await stateOf(actor) };
      // enable — 항상 호출자의 자격으로. 범위 입력은 프리셋 필드에 있는 키만 저장된다(upsertCollector 계약).
      const extra = spec.extraConfig ? await spec.extraConfig(actor).catch(() => ({})) : {};
      await upsertCollector({
        id: inst?.id, preset_key: spec.preset, instance_key: memberInstanceKey(spec, actor),
        label: inst?.label ?? (spec.perMember ? `${spec.label} (${actor})` : spec.label), enabled: true,
        config: { ...extra, ...scopeIn, token_source: `member:${actor}` },
        note: inst?.note ?? spec.note,
        ...(interval ? { sync_interval_sec: interval } : {}),
        //  단위 관리 수집기로 만드는 것은 **새로 만들 때만**이다 — 이미 돌던 수집기는 다시 켜도 종전 방식 그대로 둔다
        //   (잘 돌던 워크스페이스의 수집 범위·공개범위가 배포만으로 바뀌면 안 된다 — 상민님 2026-12-10).
        ...unitManagedOnSave(inst, !!spec.unitManaged),
      }, actor, source);
      resetConnectorConfigCache();
      const distiller = await announceCollectEnabled(spec.preset, actor, source);
      return { ok: true, enabled: true, distiller, state: await stateOf(actor) };
    },
  };
  return [get, set];
}
