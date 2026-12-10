// DB 소스 비밀번호의 라이블리 금고 칸 (#5999) — auth_ref `lively:<소스 이름>` 이 가리키는 값이 사는 자리.
//
//  왜: 종전 참조 셋(환경변수 · gcp-sm · aws-sm)은 게이트웨이 환경변수나 클라우드 시크릿을 만질 수 있는 사람만 쓴다. 우리가 운영하는
//   워크스페이스의 고객은 둘 다 못 만진다 — 비밀번호를 라이블리가 맡아야 DB 를 스스로 등록할 수 있다.
//  칸: 금고(member_secret) · owner=조직(gateway) · kind=db_source_password · scope_key=소스 이름. 값은 secret-box 로 암호화돼 있다.
//  이 kind 는 **예약**이다(member-secret-rules.ts RESERVED_KINDS) — 금고의 일반 길(me_credential_* · org_credential_* · 동적 도구 ·
//   MCP 대리 · 앱 자격)로는 쓰지도 읽지도 못하고, 이 파일의 함수만 닿는다. 이 파일을 부르는 곳도 셋뿐이다:
//    · 넣기   — 세션 요청의 안전 입력칸(asks/kinds/secret.ts — session_ask_secret { db_source }). 값은 사람이 넣고 AI 는 보지 못한다.
//    · 읽기   — 접속 조립(secret-store.ts readDbSecret → sources.ts · mysql-engine.ts). 값은 DB 접속에만 쓰인다.
//    · 지우기 — 소스 지우기(capabilities/delivery/db-sources.ts org_db_source_remove).
//  ⚠ 값은 이 파일 밖으로 readDbSourcePassword 의 반환값으로만 나간다. 오류 문장 · 로그에 싣지 않는다.
//  ⚠ 넣고 지운 뒤 «기억한 값 · 연결 풀 비우기» 는 부르는 쪽이 한다(forgetDbSecret · invalidatePool) — 여기서 pool.ts 를 끌어오면
//   secret-store → 이 파일 → pool → secret-store 로 import 가 돈다.
import { secretsEnabled } from "../org/credentials/secret-box.js";
import {
  GATEWAY_OWNER, setReservedSecret, getReservedSecret, getReservedSecretPublic, listReservedSecretsPublic, deleteReservedSecret,
} from "../org/credentials/member-secret-store.js";
import { DB_SOURCE_PASSWORD_KIND } from "../org/credentials/member-secret-rules.js";
import { DB_SOURCE_NAME_RE } from "./secret-ref.js";

export { DB_SOURCE_PASSWORD_KIND };

/** 비밀번호 값의 상한 — DB 비밀번호는 길어야 백여 자다(RDS 128자). 넉넉히 잡되 붙여 넣은 파일 통째는 막는다. */
export const DB_SOURCE_PASSWORD_MAX = 1024;

/** 금고에서 읽은 결과 — 까닭을 갈라 돌려준다(secret-store 가 DbSecretError 로 옮긴다). */
export type DbSourcePasswordRead =
  /** host — 이 비밀번호를 받을 때 사람이 카드에서 본 접속 호스트(sourceHostOf 꼴). 접속은 이 호스트로만 한다. 옛 칸이면 null. */
  | { ok: true; password: string; host: string | null }
  | { ok: false; why: "empty" | "vault-off" | "undecryptable" };

/**
 * 이 모듈이 스스로 거절한 것 — 부르는 쪽이 사람에게 그대로 보여도 되는 문장이다(값은 싣지 않는다). 그 밖의 오류(DB 에 닿지 못함 등)는
 *  이 클래스가 아니라서, 부르는 쪽이 «사람이 고칠 수 있는 입력 오류» 와 «서버 쪽 고장» 을 가를 수 있다.
 */
export class DbSourcePasswordError extends Error {
  constructor(readonly code: "bad-name" | "empty" | "too-long" | "vault-off" | "no-host", message: string) {
    super(message);
    this.name = "DbSourcePasswordError";
  }
}

function assertName(name: string): void {
  if (typeof name !== "string" || !DB_SOURCE_NAME_RE.test(name)) {
    throw new DbSourcePasswordError("bad-name", "DB 소스 이름 형식 오류(영문 · 숫자 · 한글 · _ · - 100자 이하)");
  }
}

/** 금고가 켜져 있나(암호화 키) — 꺼져 있으면 넣을 수도 읽을 수도 없다. */
export function dbSourceVaultReady(): boolean {
  return secretsEnabled();
}

/**
 * 그 소스의 비밀번호를 금고에 넣는다(있으면 바꾼다). 금고가 꺼져 있으면 던진다 — 평문으로 두는 길은 없다.
 *  값은 앞뒤 공백을 걷어 저장한다(금고 공통 — 붙여 넣을 때 딸려 오는 줄바꿈 때문에). 공백으로 시작하거나 끝나는 비밀번호는 쓸 수 없다.
 *  ★ host — **사람이 카드에서 본 접속 호스트**(source-guard.sourceHostOf 꼴). 값과 한 행에 함께 적는다. 접속할 때 그 소스의 지금 호스트가
 *   이것과 다르면 이 비밀번호를 쓰지 않는다(secret-store.assertBoundHost) — «주소를 확인했다 → 저장했다» 같은 시점의 순서에 기대지 않고
 *   값 자체에 갈 곳을 묶는다(격리 리뷰 2026-12-10: 확인과 저장 사이에 주소가 바뀌거나, 다른 벌이 옛 값을 기억하고 있어도 새지 않게).
 */
export async function saveDbSourcePassword(name: string, password: string, actor: string, host: string): Promise<void> {
  assertName(name);
  if (typeof host !== "string" || !host.trim()) throw new DbSourcePasswordError("no-host", "이 비밀번호가 쓰일 접속 호스트를 알 수 없습니다 — 소스를 먼저 등록하세요");
  if (typeof password !== "string" || !password.trim()) throw new DbSourcePasswordError("empty", "비밀번호가 비어 있습니다");
  if (password.length > DB_SOURCE_PASSWORD_MAX) throw new DbSourcePasswordError("too-long", `비밀번호가 너무 깁니다(${DB_SOURCE_PASSWORD_MAX}자 이하)`);
  if (!secretsEnabled()) {
    throw new DbSourcePasswordError("vault-off", "시크릿 암호화 키(CONNECTOR_SECRET_KEY) 미설정 — DB 소스 비밀번호를 금고에 보관할 수 없습니다");
  }
  await setReservedSecret(GATEWAY_OWNER, DB_SOURCE_PASSWORD_KIND, name, password, actor, { host: host.trim().toLowerCase() });
}

/**
 * 그 소스의 비밀번호를 읽는다 — 접속 조립 전용. 칸이 비었는지 · 금고가 꺼졌는지 · 값을 못 푸는지(암호화 키가 바뀜)를 갈라 돌려준다.
 *  DB 에 닿지 못하면 그대로 던진다(부르는 쪽이 일시 오류로 다룬다).
 */
export async function readDbSourcePassword(name: string): Promise<DbSourcePasswordRead> {
  assertName(name);
  if (!secretsEnabled()) return { ok: false, why: "vault-off" };
  const row = await getReservedSecret(GATEWAY_OWNER, DB_SOURCE_PASSWORD_KIND, name);
  if (!row?.has_secret) return { ok: false, why: "empty" };
  // 값은 있는데 못 풀었다 — 암호화 키(CONNECTOR_SECRET_KEY)가 바뀌었거나 암호문이 깨졌다. 다시 넣어야 한다.
  if (row.secret === null || row.secret === "") return { ok: false, why: "undecryptable" };
  const host = typeof row.meta.host === "string" && row.meta.host.trim() ? row.meta.host.trim().toLowerCase() : null;
  return { ok: true, password: row.secret, host };
}

/** 그 소스의 금고 칸 공개 정보(값 없음) — 비밀번호가 들어 있나 · 언제 넣었나. 칸이 없으면 null. */
export async function dbSourcePasswordSlot(name: string): Promise<{ has_secret: boolean; updated_at: string | null; updated_by: string | null } | null> {
  assertName(name);
  const r = await getReservedSecretPublic(GATEWAY_OWNER, DB_SOURCE_PASSWORD_KIND, name);
  return r ? { has_secret: r.has_secret, updated_at: r.updated_at, updated_by: r.updated_by } : null;
}

/** 비밀번호가 금고에 들어 있는 소스 이름들(값 없음) — 등록되지 않은 이름의 칸이 섞여 있을 수 있다(소스 행만 다른 길로 지워진 경우). */
export async function listDbSourcePasswordNames(): Promise<string[]> {
  return (await listReservedSecretsPublic(GATEWAY_OWNER, DB_SOURCE_PASSWORD_KIND)).filter((r) => r.has_secret).map((r) => r.scope_key);
}

/** 그 소스의 금고 칸을 지운다 — 지웠으면 true. */
export async function deleteDbSourcePassword(name: string): Promise<boolean> {
  assertName(name);
  return deleteReservedSecret(GATEWAY_OWNER, DB_SOURCE_PASSWORD_KIND, name);
}
