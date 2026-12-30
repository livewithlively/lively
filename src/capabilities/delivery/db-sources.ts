// delivery ▸ db-sources — DB 데이터소스 레지스트리 + 테이블/컬럼 정책 오버레이(admin 권한).
import type { Capability } from "../types.js";
import { z } from "zod";
import { HttpError, parsePosInt } from "../rest-util.js";
import type { LivelyUser } from "../../context.js";
import { MEANING } from "../../org/delivery/meaning.js";
import { assertNoHardSecrets } from "../../org/ingest/redact.js";
import {
  getRuntimeConfig, listDbSources, getDbSource, upsertDbSource, removeDbSource, upsertTablePolicy, removeTablePolicy, upsertColumnMask,
  removeColumnMask, type DbSourceInput, type DbSourceRow
} from "../../org/store.js";
import { hostOfUrl, isHostBlocked, secretRefVerdict, inspectConnString, inspectMysqlUrl, sourceHostOf } from "../../db/source-guard.js";
import { managedMode } from "../../org/tenancy/state.js";
import { parseSecretRef, livelyRefOf, SECRET_REF_FORMS, SECRET_REF_MAX } from "../../db/secret-ref.js";
import { forgetDbSecret } from "../../db/secret-store.js";
import { listDbSourcePasswordNames, deleteDbSourcePassword, dbSourceVaultReady } from "../../db/source-password.js";
import { logger } from "../../log.js";
import { invalidatePool } from "../../db/pool.js";
import { listTableNames, listColumnsMeta } from "../../db/catalog.js";
import { getSourceConfig, isBuiltinSelfSource, refreshSources, listSourceConfigs } from "../../db/sources.js";
import { optionalAppGate } from "../../apps/optional-package-gate.js";
import { listDbSourceGrants, setDbSourceGrants, clearDbSourceGrants, ALL_DB_SOURCES } from "../../org/store/db-source-grants.js";
import { activeMemberIdsAmong } from "../../org/store/members.js";
import { existingTeamIds } from "../../v6/team-store.js";
import { refreshPolicy, getSourcePolicy, getMaskStyleMap } from "../../db/policy.js";
import { isSystemDeniedTable } from "../../db/firewall.js";
import { purgeDbSourceItems, realignDbSources, stopDbCollector } from "../../org/collect/db-collect.js";
import { actorOf, restOnly, slug, str } from "./shared.js";

// DB 소스 응답 마스킹 — url 원문은 노출하지 않는다(host·user·db명·잠재 시크릿). host 만 파생 노출,
//  auth_ref 는 이름(시크릿 값 아님)만. 편집 시 url 은 변경할 때만 재입력(빈칸=미변경).
export const maskDbSource = (s: DbSourceRow): Record<string, unknown> => ({
  name: s.name, driver: s.driver, host: s.url ? (hostOfUrl(s.url) ?? null) : null,
  auth_mode: s.auth_mode, auth_ref: s.auth_ref, rls: s.rls, max_rows: s.max_rows, timeout_ms: s.timeout_ms,
  note: s.note, enabled: s.enabled, table_default: s.table_default, sort: s.sort, version: s.version, updated_at: s.updated_at, updated_by: s.updated_by,
});

/**
 * 비밀번호가 라이블리 금고에 들어 있는 소스 이름들(#5999 — 값 아님). 못 읽으면 null(«모른다») — 목록 화면이 이것 때문에 통째로 죽지 않게.
 *  등록되지 않은 이름이 섞여 있을 수 있다(소스 행만 다른 길로 지워진 경우) — 그런 이름은 vaultPasswordsWithoutSource 로 따로 낸다.
 */
async function vaultPasswordNames(): Promise<Set<string> | null> {
  try { return new Set(await listDbSourcePasswordNames()); }
  catch (e) { logger.warn({ err: (e as Error)?.message }, "DB 소스 금고 칸 목록을 읽지 못했다 — password_in_vault 를 null 로 낸다"); return null; }
}

/**
 * 소스 목록 응답 — maskDbSource 에 password_in_vault 를 더한다: 그 소스의 비밀번호가 라이블리 금고에 들어 있나(true · false · null = 모름).
 *  auth_ref 가 lively:<이름> 이 아니어도 칸이 있으면 true 다(금고에는 있는데 쓰지 않는 중) — «받았나» 와 «쓰나» 는 auth_ref 와 함께 읽는다.
 */
export async function maskDbSourcesWithVault(rows: DbSourceRow[], names?: Set<string> | null): Promise<Array<Record<string, unknown>>> {
  const inVault = names === undefined ? await vaultPasswordNames() : names;
  return rows.map((s) => ({ ...maskDbSource(s), password_in_vault: inVault ? inVault.has(s.name) : null }));
}

// env(.env)로만 정의된 DB 소스 — 관리탭이 DB 등록분과 나란히 보여주는 '코드/환경 출처' 목록. 접속문자열은 host 만.
export async function envSourcesPayload(dbNames: Set<string>): Promise<Array<{ name: string; host: string | null; rls: unknown }>> {
  await refreshSources();
  return listSourceConfigs().filter((s) => s.origin === "env" && !dbNames.has(s.name))
    .map((s) => ({ name: s.name, host: s.url ? (hostOfUrl(s.url) ?? null) : null, rls: s.rls }));
}

/** 소스 이름 또는 «모든 소스»('*') — 그 밖에는 슬러그여야 한다. */
function sourceOrAll(v: unknown): string {
  return String(v ?? "").trim() === ALL_DB_SOURCES ? ALL_DB_SOURCES : slug(v, "name");
}

export const dbSourcesCapabilities: Capability[] = [
  // ════════ DB 데이터소스 레지스트리 (admin 권한) ════════
  // db_query/db_schema 가 읽는 외부 운영 DB. 시크릿 미저장: url=비번 없는 접속문자열, 인증은 auth_mode+auth_ref(참조).
  restOnly("org_db_sources", "DB 데이터소스 목록",
    "관리탭 [DB 데이터소스] — 등록된 DB 소스 목록. 접속 url(비번 가능)은 host 만, auth_ref 는 참조(이름)만 노출. " +
    "allowedSecretRefs=auth_ref 가 가리킬 수 있는 비밀번호 참조 허용 목록(환경변수 이름 · gcp-sm: · aws-sm: — 값 아님. lively:<소스 이름> 은 이 목록 없이 쓴다). " +
    "소스마다 password_in_vault = 그 소스의 비밀번호가 라이블리 금고에 들어 있나(true · false · null=모름 — 값은 어디에도 없다). auth_ref 가 lively:<이름> 인 소스는 이것이 true 여야 접속된다. " +
    "vaultReady = 금고가 켜져 있나(꺼져 있으면 lively: 참조를 쓸 수 없다). vaultPasswordsWithoutSource = 비밀번호는 받았는데 아직 등록되지 않은 소스 이름들(다음에 org_db_source_upsert 로 등록 — 잘못 받은 이름이면 org_db_source_remove 로 지운다). " +
    "envSources = .env 로만 정의된 소스(#1169 — DB 등록분과 나란히 봐야 '어느 소스가 어디서 왔나'가 보인다. host 만).",
    [{ method: "GET", paths: ["/api/ui/org/db-sources"], parse: () => ({}) }],
    async (_input: Record<string, unknown>, user: LivelyUser) => {
      const all = await listDbSources();
      const cfg = await getRuntimeConfig();
      const inVault = await vaultPasswordNames();
      const registered = new Set(all.map((s) => s.name));
      return {
        sources: await maskDbSourcesWithVault(all, inVault), allowedSecretRefs: cfg.allowed_db_secret_refs,
        vaultReady: dbSourceVaultReady(),
        vaultPasswordsWithoutSource: inVault ? [...inVault].filter((n) => !registered.has(n)).sort() : [],
        envSources: await envSourcesPayload(registered), meaning: MEANING["db-source"],
      };
    }),
  restOnly("org_db_source_upsert", "DB 데이터소스 추가·수정",
    "db_query 가 읽을 외부 데이터소스를 저장한다(admin). url 은 비번 없는 접속문자열, 인증은 auth_mode + auth_ref(참조 — 시크릿 값 금지). 1차 password 만. " +
    "auth_ref 는 게이트웨이 환경변수 이름이거나 시크릿 저장소 참조다 — gcp-sm:<프로젝트>/<시크릿>[#버전](GCP Secret Manager, 게이트웨이 VM 의 서비스 계정으로 읽는다) · " +
    "aws-sm:<리전>/<시크릿 이름>[#버전] 또는 aws-sm:<시크릿 ARN>(AWS Secrets Manager, 게이트웨이의 AWS 기본 자격으로 읽는다). " +
    "게이트웨이 환경변수도 클라우드 시크릿도 만질 수 없으면(우리가 운영하는 워크스페이스) lively:<소스 이름> 을 쓴다 — 비밀번호를 라이블리 금고의 그 소스 전용 칸에 둔다. " +
    "값은 session_ask_secret { db_source: \"<소스 이름>\" } 로 사람이 안전 입력칸에 넣고(AI 는 값을 보지 못한다). **순서는 등록 먼저**다 — 여기서 auth_ref: \"lively:<소스 이름>\" 으로 등록한 뒤 비밀번호를 요청한다(카드가 접속 호스트를 사람에게 보여 준다). " +
    "이미 비밀번호가 든 소스의 접속 호스트를 바꾸면 금고의 값이 비워지고 응답에 password_cleared:true 가 온다 — 다시 요청해야 한다. " +
    "lively: 의 이름은 **그 소스 자신의 name 과 같아야** 하고(다르면 400), allowed_db_secret_refs 에 적지 않아도 된다. 응답의 source.password_in_vault 가 false 면 아직 비밀번호를 받지 않은 것이다. " +
    "저장소 참조는 재시작 없이 저장 즉시 반영되고, 값을 5분 기억하며, 교체로 인증이 실패하면 다시 읽어 한 번 더 붙는다. " +
    "시크릿 값이 {\"username\":…,\"password\":…} JSON 이면 password 를 쓰고, url 에 사용자 이름이 없을 때만 username 을 쓴다. 저장 즉시 반영(연결 풀 재생성).",
    [{ method: "POST", paths: ["/api/ui/org/db-source"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const cfg = await getRuntimeConfig(); // host·auth_ref 화이트리스트 검증 공용(운영자 통제 경계)
      const name = slug(input.name, "name");
      // driver — 미전송 시 기존 소스 값 유지(수정 시 mysql 소스가 postgres 로 뒤집히지 않게, #715).
      const existing = await getDbSource(name);
      let driver: "postgres" | "mysql";
      if (input.driver === undefined) {
        driver = existing?.driver === "mysql" ? "mysql" : "postgres";
      } else {
        const d = str(input.driver, "driver", 20);
        if (d !== "postgres" && d !== "mysql") throw new HttpError(400, "driver 는 postgres|mysql (#715)");
        driver = d;
      }
      const authMode = input.auth_mode === undefined ? "password" : str(input.auth_mode, "auth_mode", 12);
      if (!["password", "iam", "mtls", "vault"].includes(authMode)) throw new HttpError(400, "auth_mode 는 password|iam|mtls|vault");
      if (authMode !== "password") throw new HttpError(400, `${authMode} 방식은 아직 지원하지 않습니다. 비밀번호(password) 방식을 선택해 주세요.`);

      // url — 비번 인라인 hard-block + SSRF(외부 host 만 — 사설/메타데이터 IP 차단).
      let url: string | null | undefined;
      if (input.url !== undefined) {
        if (input.url === null || input.url === "") url = null;
        else {
          url = str(input.url, "url", 1000).trim();
          assertNoHardSecrets(url, "url");
          let host: string;
          if (driver === "mysql") {
            // mysql url(#715) — 엄격 화이트리스트 검사(스킴·비번 금지·database 필수·파라미터는 ssl 만).
            const mi = inspectMysqlUrl(url);
            if (!mi.ok || !mi.host) throw new HttpError(400, `mysql url 불량: ${mi.error ?? "host 없음"}`);
            host = mi.host;
          } else {
            // pg 파서 기준 검사(검증=접속 일치) — new URL 이 못 보는 ?host=/?password=/?hostaddr= 쿼리파라미터 우회 차단.
            const ins = inspectConnString(url);
            if (ins.hasPassword) throw new HttpError(400, "접속 주소에 비밀번호를 넣지 마세요. 비밀번호는 비밀번호 참조(auth_ref) 칸에 따로 지정해 주세요.");
            if (ins.hasHostAddr) throw new HttpError(400, "url 에 hostaddr 파라미터는 허용되지 않습니다");
            if (!ins.host) throw new HttpError(400, "url 이 올바른 접속문자열이 아닙니다(host 없음)");
            host = ins.host;
          }
          if (await isHostBlocked(host, cfg.allowed_db_hosts)) throw new HttpError(400, `사내망이나 서버 내부 주소에는 연결할 수 없습니다: ${host}. 연결해야 한다면 [허용 DB host]에 먼저 추가해 주세요.`);
        }
      }
      // auth_ref — 참조 꼴(환경변수 이름 · gcp-sm: · aws-sm:, #1764 secret-ref.ts · lively:<소스 이름>, #5999) + 화이트리스트(인프라 시크릿 차단).
      //  lively: 는 화이트리스트 대신 «이름이 이 소스의 이름» 으로 판정한다(source-guard.secretRefVerdict — 접속 때도 같은 판정).
      //  어느 꼴도 아닌 값(실수로 붙여 넣은 비밀번호일 수 있다)은 오류 문장에 되싣지 않는다 — 응답 · 로그에 남지 않게.
      let authRef: string | null | undefined;
      if (input.auth_ref !== undefined) {
        if (input.auth_ref === null || input.auth_ref === "") authRef = null;
        else {
          authRef = str(input.auth_ref, "auth_ref", SECRET_REF_MAX).trim();
          const pr = parseSecretRef(authRef);
          if (!pr.ok) throw new HttpError(400, `auth_ref — ${pr.error}`);
          const verdict = secretRefVerdict(name, authRef, cfg.allowed_db_secret_refs);
          if (!verdict.ok && verdict.reason === "name-mismatch") {
            throw new HttpError(400, `${authRef}은(는) 다른 데이터베이스의 비밀번호입니다. ${name}에는 ${livelyRefOf(name)}만 쓸 수 있습니다.`);
          }
          if (!verdict.ok && verdict.reason === "bad-ref") throw new HttpError(400, "비밀번호 참조(auth_ref)는 lively:소스이름 형식으로 입력해 주세요.");
          if (!verdict.ok) {
            throw new HttpError(400, managedMode()
              ? `이 라이블리에서는 서버의 환경변수나 시크릿 저장소를 비밀번호로 쓸 수 없습니다. auth_ref 를 ${livelyRefOf(name)} 로 적고 비밀번호는 안전 입력칸에 넣어 주세요.`
              : `비밀번호 참조 ${authRef}이(가) 허용 목록에 없습니다. [허용 비밀번호 참조]에 먼저 추가해 주세요.`);
          }
          // 금고가 꺼진 배포에서는 lively: 를 받지 않는다 — 받아 두면 접속할 때마다 실패하는 소스가 «등록됨» 으로 보인다.
          if (verdict.vault && !dbSourceVaultReady()) {
            throw new HttpError(400, "이 서버에는 암호화 키(CONNECTOR_SECRET_KEY)가 설정되지 않아 lively: 참조를 쓸 수 없습니다. 관리자에게 서버 설정을 요청하거나 다른 참조 방식을 써 주세요.");
          }
        }
      }
      let rls: string | null | undefined;
      if (input.rls !== undefined) rls = (input.rls === null || input.rls === "") ? null : str(input.rls, "rls", 200).trim();
      // mysql 은 RLS(GUC set_config) 등가가 없다(#715) — 유효값(rls 미전송이면 기존값)이 남으면 명시적으로 거부.
      if (driver === "mysql") {
        const effectiveRls = rls !== undefined ? rls : (existing?.rls ?? null);
        if (effectiveRls) throw new HttpError(400, "MySQL은 행수준 격리(RLS)를 지원하지 않습니다. RLS 칸을 비워 주세요.");
      }
      // 선택 양의정수(미지정=undefined 유지 · null/""=지움) — 정수 판정·문구는 rest-util 의 parsePosInt 로 수렴(#1313 R46).
      const posIntOpt = (v: unknown, label: string): number | null | undefined => {
        if (v === undefined) return undefined;
        if (v === null || v === "") return null;
        return parsePosInt(v, label);
      };
      let tableDefault: "allow" | "deny" | undefined;
      if (input.table_default !== undefined) {
        const td = str(input.table_default, "table_default", 8);
        if (td !== "allow" && td !== "deny") throw new HttpError(400, "table_default 는 allow|deny");
        tableDefault = td;
      }
      const payload: DbSourceInput = {
        name, driver, auth_mode: authMode as DbSourceInput["auth_mode"], url, auth_ref: authRef, rls,
        max_rows: posIntOpt(input.max_rows, "max_rows"),
        timeout_ms: posIntOpt(input.timeout_ms, "timeout_ms"),
        note: input.note == null ? undefined : str(input.note, "note", 500),
        enabled: input.enabled === undefined ? undefined : Boolean(input.enabled),
        table_default: tableDefault,
        sort: input.sort === undefined ? undefined : Number(input.sort) || 0,
      };
      //  ★ (#5999) 금고의 비밀번호는 **사람이 카드에서 본 접속 호스트**에 묶여 있다 — 그 호스트가 바뀌면(또는 그 이름의 소스가 새로 생기면)
      //   금고의 값을 비운다. 안 비우면 관리 권한의 AI 가 주소만 바꿔 저장된 비밀번호를 다른 곳으로 보낼 수 있다. 사람은 새 주소를 카드에서
      //   보고 다시 넣는다(주소 오타를 고칠 때도 다시 넣어야 한다 — 그 비용을 받아들인 결정이다).
      //   (새지 않게 막는 것 자체는 값에 묶인 호스트다 — secret-store.assertBoundHost. 여기서 비우는 것은 «받았나» 표시와 금고를 사실에 맞추는 정리다.)
      const oldHost = existing ? sourceHostOf(existing.driver, existing.url) : null;
      const newHost = url === undefined ? oldHost : sourceHostOf(driver, url);
      let passwordCleared = false;
      if (!existing || oldHost !== newHost) {
        passwordCleared = await deleteDbSourcePassword(name).catch((e) => {
          //  못 지웠으면 저장하지 않는다 — 옛 비밀번호가 새 주소로 실려 가는 것보다 등록이 실패하는 쪽이 낫다.
          throw new HttpError(503, `저장해 둔 옛 비밀번호를 지우지 못해 변경 내용을 저장하지 않았습니다. 잠시 뒤 다시 시도해 주세요. (${(e as Error)?.name ?? "오류"})`);
        });
        if (passwordCleared) forgetDbSecret(livelyRefOf(name));
      }
      const src = await upsertDbSource(payload, actorOf(user), "web");
      // 다시 저장하면 기억한 시크릿 값도 버린다 — 시크릿을 바꾸고 «저장» 을 누르면 다음 접속이 새로 읽는다(#1764).
      forgetDbSecret(existing?.auth_ref);
      forgetDbSecret(src.auth_ref);
      invalidatePool(name);
      await refreshSources(true); // 무재시작 반영
      if (existing && existing.table_default !== "deny" && src.table_default === "deny") await purgeDbSourceItems(name, null, actorOf(user));   // #6921
      //  password_cleared — 접속 주소가 바뀌어(또는 새 소스라) 금고의 옛 비밀번호를 비웠다. 다시 받아야 한다(session_ask_secret { db_source }).
      return { source: (await maskDbSourcesWithVault([src]))[0], ...(passwordCleared ? { password_cleared: true } : {}) };
    }, {
      name: z.string().describe("소스 이름(슬러그) — db_query 가 이 이름으로 참조"),
      driver: z.enum(["postgres", "mysql"]).optional().describe("미전송 시 기존 소스 값 유지(수정 때 mysql 이 postgres 로 뒤집히지 않게, #715). 신규 기본 postgres"),
      url: z.string().nullable().optional().describe("**비번 없는** 접속문자열. 인라인 비번(?password=)·hostaddr 금지, 외부 host 만(사설/메타데이터 IP 차단)"),
      auth_mode: z.enum(["password", "iam", "mtls", "vault"]).optional().describe("기본 password — 현재 password 만 지원(iam/mtls/vault 는 후속)"),
      auth_ref: z.string().nullable().optional().describe(`비밀번호 **참조**(값 금지) — ${SECRET_REF_FORMS}. lively: 밖의 꼴은 allowed_db_secret_refs 허용목록에 문자열 그대로 있어야 한다. lively:<소스 이름> 은 이 소스의 name 과 같아야 하고 허용목록이 필요 없다(값은 session_ask_secret { db_source } 로 받는다)`),
      rls: z.string().nullable().optional().describe("행수준 격리 GUC 설정. mysql 은 등가가 없어 지원 안 함(#715)"),
      max_rows: z.number().int().positive().nullable().optional().describe("조회 최대 행수(양의 정수)"),
      timeout_ms: z.number().int().positive().nullable().optional().describe("조회 타임아웃 ms(양의 정수)"),
      table_default: z.enum(["allow", "deny"]).optional().describe("테이블 정책 기본자세 — 개별 정책이 없는 테이블에 적용"),
      note: z.string().optional().describe("메모"),
      enabled: z.boolean().optional().describe("활성 여부"),
      sort: z.number().optional().describe("정렬 순서"),
    }),
  // ── DB 소스 지정(#5799) — 이 소스를 조회할 수 있는 사람 · 팀. 기본 불가: 역할을 받은 구성원은 여기 적혀야 조회한다. ──
  restOnly("org_db_source_access", "DB 소스 조회 대상 보기",
    "DB 소스마다 조회할 수 있게 지정된 구성원 · 팀을 준다(name 을 주면 그 소스만 · source '*' 는 «모든 소스» 지정 — 그 사람 · 팀은 앞으로 등록될 소스까지 전부 조회한다). 역할을 받은 구성원은 «DB» 조회 권한과 이 지정이 **둘 다** 있어야 "
    + "그 소스를 조회한다(기본 불가 — 소스를 등록한 관리자도 지정돼야 본다). 역할이 없는 옛 구성원은 이 지정과 무관하게 db scope 로 전 소스를 조회한다. 바꾸기는 org_db_source_access_set.",
    [{ method: "GET", paths: ["/api/ui/org/db-source/access"], parse: (req) => ({ name: req.query?.name == null ? undefined : String(req.query.name) }) }],
    async (input: Record<string, unknown>) => {
      const name = input.name == null || input.name === "" ? undefined : sourceOrAll(input.name);
      const rows = await listDbSourceGrants(name);
      const by = new Map<string, { source: string; members: string[]; teams: number[] }>();
      if (name) by.set(name, { source: name, members: [], teams: [] });
      for (const r of rows) {
        const e = by.get(r.source) ?? { source: r.source, members: [], teams: [] };
        if (r.subject_kind === "member") e.members.push(r.subject_id); else e.teams.push(Number(r.subject_id));
        by.set(r.source, e);
      }
      return { access: [...by.values()] };
    }, {
      name: z.string().optional().describe("DB 소스 이름 — 생략하면 지정이 있는 소스 전부"),
    }),
  restOnly("org_db_source_access_set", "DB 소스 조회 대상 바꾸기",
    "한 DB 소스를 조회할 수 있는 구성원 · 팀을 **통째로** 바꾼다(빠진 대상은 지워지고 새 대상이 더해진다 · 둘 다 빈 배열이면 아무도 조회하지 못한다). "
    + "팀으로 지정하면 그 팀의 구성원 변경이 곧 접근권한 변경이라, 팀 편집이 관리자 전용이 된다.",
    [{ method: "POST", paths: ["/api/ui/org/db-source/access"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const name = sourceOrAll(input.name);
      await refreshSources(true);
      const source = getSourceConfig(name);
      if (name !== ALL_DB_SOURCES && !source) throw new HttpError(404, `DB 소스 없음: ${name}`);
      const arr = (v: unknown, what: string): unknown[] => {
        if (v === undefined || v === null) return [];
        if (!Array.isArray(v)) throw new HttpError(400, `${what} 는 배열이어야 합니다`);
        return v;
      };
      const members = [...new Set(arr(input.members, "members").map((m) => str(m, "members[]", 200).trim()).filter(Boolean))];
      const teams = [...new Set(arr(input.teams, "teams").map((t) => parsePosInt(t, "teams[]")))];
      const known = new Set(await activeMemberIdsAmong(members));
      const unknownMembers = members.filter((m) => !known.has(m));
      if (unknownMembers.length) throw new HttpError(400, `활성 구성원이 아닙니다: ${unknownMembers.join(", ")}`);
      const knownTeams = new Set(await existingTeamIds(teams));
      const unknownTeams = teams.filter((t) => !knownTeams.has(t));
      if (unknownTeams.length) throw new HttpError(400, `없는 팀입니다: ${unknownTeams.join(", ")}`);
      // 모든 소스(*)에는 앞으로 등록될 외부 소스도 포함된다.
      const allowNew = (source && isBuiltinSelfSource(source)) || await optionalAppGate.connectOn();
      const rows = await setDbSourceGrants(name, [
        ...members.map((id) => ({ kind: "member" as const, id })),
        ...teams.map((id) => ({ kind: "team" as const, id: String(id) })),
      ], actorOf(user), allowNew ? "replace" : "revoke-only");
      await realignDbSources(name);   // #6921 — 이미 모은 자료도 바뀐 대상만 보게
      return {
        source: name,
        members: rows.filter((r) => r.subject_kind === "member").map((r) => r.subject_id),
        teams: rows.filter((r) => r.subject_kind === "team").map((r) => Number(r.subject_id)),
      };
    }, {
      name: z.string().describe("DB 소스 이름(db_sources · org_db_sources 의 name). '*' = 모든 소스(지금 있는 것과 앞으로 등록될 것 전부)"),
      members: z.array(z.string()).optional().describe("조회할 수 있는 구성원 id 목록(전체 교체 · 생략 = 빈 목록)"),
      teams: z.array(z.number().int().positive()).optional().describe("조회할 수 있는 팀 id 목록(전체 교체 · 생략 = 빈 목록) — 소속 팀 · 권한 그룹 모두"),
    }),
  restOnly("org_db_source_remove", "DB 데이터소스 제거",
    "DB 데이터소스를 제거한다(db_query 즉시 반영 — 연결 풀 재생성). 라이블리 금고에 든 그 소스의 비밀번호(lively:<소스 이름>)도 함께 지운다 — " +
    "등록된 적 없는 이름이어도 금고 칸이 있으면 지운다(비밀번호만 받아 두고 등록하지 않은 이름 정리). 응답의 password_removed 가 그 여부다.",
    [{ method: "POST", paths: ["/api/ui/org/db-source/remove"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const name = slug(input.name, "name");
      const before = await getDbSource(name);
      await stopDbCollector(name, actorOf(user));
      await removeDbSource(name, actorOf(user), "web");
      await clearDbSourceGrants(name);   // #5799 — 같은 이름으로 다시 등록한 소스가 옛 조회 대상을 물려받지 않게
      forgetDbSecret(before?.auth_ref); // 지운 소스의 기억한 시크릿도 버린다(#1764)
      // 금고의 그 소스 칸도 지운다(#5999) — 남겨 두면 같은 이름으로 다시 등록한 소스(다른 호스트일 수 있다)가 옛 비밀번호를 물려받는다.
      //  auth_ref 가 lively: 가 아니었어도 칸이 있으면 지운다. 소스 행이 없어도 지운다 — 비밀번호만 받고 등록하지 않은 이름을 치우는 길이 이것뿐이다.
      const passwordRemoved = await deleteDbSourcePassword(name);
      forgetDbSecret(livelyRefOf(name));
      invalidatePool(name);
      await refreshSources(true);
      return { ok: true, password_removed: passwordRemoved };
    }, {
      name: z.string().describe("제거할 DB 소스 이름 — db_query 즉시 반영(풀 회수)"),
    }),

  // ── db_query 테이블 정책 · 컬럼 마스킹 (admin, #186) — 라이브 스키마 위 오버레이 편집 ──
  restOnly("org_db_source_schema", "DB 소스 스키마 오버레이(테이블 정책·컬럼 마스킹)",
    "라이브 스키마(information_schema) 위에 저장 정책을 얹어 돌려준다 — 테이블별 effective allow/deny·마스킹 컬럼 수, table 지정 시 컬럼별 마스킹 스타일. 웹 편집 UI 용.",
    [{ method: "GET", paths: ["/api/ui/org/db-source/schema"],
       parse: (req) => ({ source: req.query?.source ? String(req.query.source) : undefined, table: req.query?.table ? String(req.query.table) : undefined }) }],
    async (input: Record<string, unknown>, _user: LivelyUser) => {
      const src = slug(input.source, "source");
      await refreshSources();
      await refreshPolicy();
      const source = getSourceConfig(src);
      if (!source) throw new HttpError(404, `db source '${src}' 없음(먼저 등록·활성화)`);
      if (!isBuiltinSelfSource(source)) await optionalAppGate.assertConnect();
      const policy = getSourcePolicy(src);
      const masks = getMaskStyleMap(src);
      // 카탈로그 조회는 엔진 공통 모듈(db/catalog.ts) — pg='public' / mysql=소스 스키마(DATABASE()) (#715).
      const names = await listTableNames(src);
      const tables = names.map((name) => {
        // 게이트웨이 내부 테이블(B18 절대 deny) — 웹 정책 무관하게 항상 차단. 편집 불가로 정직하게 표시.
        if (isSystemDeniedTable(name)) return { name, mode: "deny", explicit: true, system: true, maskedCount: 0 };
        const explicit = policy.tableMode.get(name.toLowerCase());
        const maskedCount = [...masks.keys()].filter((k) => k.startsWith(name.toLowerCase() + ".")).length;
        return { name, mode: explicit ?? policy.tableDefault, explicit: explicit !== undefined, system: false, maskedCount };
      });
      let columns: Array<Record<string, unknown>> | undefined;
      if (input.table !== undefined && input.table !== "") {
        const table = str(input.table, "table", 200);
        const cols = await listColumnsMeta(src, table);
        columns = cols.map((r) => ({
          column_name: r.column_name, data_type: r.data_type,
          masked: masks.get(`${table.toLowerCase()}.${r.column_name.toLowerCase()}`) ?? null,
        }));
      }
      return { source: src, table_default: policy.tableDefault, tables, columns, meaning: MEANING["db-source"] };
    }, {
      source: z.string().describe("DB 소스 이름(등록·활성화돼 있어야 한다)"),
      table: z.string().optional().describe("지정하면 그 테이블의 컬럼별 마스킹 스타일까지 반환"),
    }),
  restOnly("org_db_table_policy_set", "테이블 조회 정책 저장/삭제",
    "db_query 소스의 테이블별 조회 허용/차단(allow|deny)을 저장한다. remove=true 면 정책행 삭제(기본자세로 복귀). 즉시 반영.",
    [{ method: "POST", paths: ["/api/ui/org/db-source/table-policy"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const source = slug(input.source, "source");
      const table = str(input.table, "table", 200).trim();
      if (!table) throw new HttpError(400, "table 필수");
      if (isSystemDeniedTable(table)) throw new HttpError(400, "라이블리 내부 테이블은 항상 조회할 수 없게 막혀 있어 여기서 설정할 수 없습니다.");
      if (input.remove) {
        await removeTablePolicy(source, table, actorOf(user));
      } else {
        const mode = str(input.mode, "mode", 8);
        if (mode !== "allow" && mode !== "deny") throw new HttpError(400, "mode 는 allow|deny");
        await upsertTablePolicy({ source, table_name: table, mode, note: input.note == null ? undefined : str(input.note, "note", 500) }, actorOf(user));
      }
      await refreshPolicy(true);
      //  #6921 — 막힌 표(정책을 지워 소스의 기본값으로 막히는 때도)의 자료는 다음 수집을 기다리지 않고 비운다.
      await refreshSources(true);
      const now = getSourcePolicy(source);
      if ((now.tableMode.get(table.toLowerCase()) ?? now.tableDefault) === "deny") await purgeDbSourceItems(source, table, actorOf(user));
      return { ok: true };
    }, {
      source: z.string().describe("DB 소스 이름"),
      table: z.string().describe("테이블 이름. 게이트웨이 내부 테이블은 항상 차단(시스템)이라 정책 대상이 아니다"),
      mode: z.enum(["allow", "deny"]).optional().describe("조회 허용/차단. remove=true 가 아니면 필수"),
      remove: z.boolean().optional().describe("true=정책행 삭제(소스의 기본자세 table_default 로 복귀)"),
      note: z.string().optional().describe("메모"),
    }),
  restOnly("org_db_column_mask_set", "컬럼 마스킹 정책 저장/삭제",
    "db_query 소스의 컬럼 마스킹(full|partial|email|hash|null|age)을 저장한다. age 는 생년월일 컬럼용 — 결과는 출생월·이번 달을 각각 1일로 묶은 만나이 정수이고, SQL 에서는 TIMESTAMPDIFF(YEAR, DATE_FORMAT(<컬럼>, '%Y-%m-01'), <월 첫날 기준일>) 파생만 허용된다(MySQL 소스만 — 다른 소스에서는 그대로 투영만 된다). ⚠ 기준일은 질의가 고르므로 기준 월을 바꿔 가며 물으면 출생 연·월까지는 알아낼 수 있다(일은 알 수 없다) — 출생 연·월도 가려야 하는 컬럼이면 full·null 을 쓴다. remove=true 면 마스킹 해제. 게이트웨이가 결정론적으로 집행(고객 DB 무수정). 즉시 반영.",
    [{ method: "POST", paths: ["/api/ui/org/db-source/column-mask"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const source = slug(input.source, "source");
      const table = str(input.table, "table", 200).trim();
      const column = str(input.column, "column", 200).trim();
      if (!table || !column) throw new HttpError(400, "table·column 필수");
      if (isSystemDeniedTable(table)) throw new HttpError(400, "라이블리 내부 테이블은 항상 조회할 수 없게 막혀 있어 여기서 설정할 수 없습니다.");
      if (input.remove) {
        await removeColumnMask(source, table, column, actorOf(user));
      } else {
        const style = str(input.style, "style", 12);
        if (!["full", "partial", "email", "hash", "null", "age"].includes(style)) throw new HttpError(400, "style 는 full|partial|email|hash|null|age");
        await upsertColumnMask({ source, table_name: table, column_name: column, style: style as "full" | "partial" | "email" | "hash" | "null" | "age", note: input.note == null ? undefined : str(input.note, "note", 500) }, actorOf(user));
      }
      await refreshPolicy(true);
      if (!input.remove) await purgeDbSourceItems(source, table, actorOf(user));   // #6921 — 가리기 전에 모은 값을 비운다
      return { ok: true };
    }, {
      source: z.string().describe("DB 소스 이름"),
      table: z.string().describe("테이블 이름. 게이트웨이 내부 테이블은 항상 차단(시스템)이라 마스킹 대상이 아니다"),
      column: z.string().describe("컬럼 이름"),
      style: z.enum(["full", "partial", "email", "hash", "null", "age"]).optional().describe("마스킹 방식. remove=true 가 아니면 필수. 게이트웨이가 결정론적으로 집행(고객 DB 무수정)"),
      remove: z.boolean().optional().describe("true=마스킹 해제"),
      note: z.string().optional().describe("메모"),
    }),
];
