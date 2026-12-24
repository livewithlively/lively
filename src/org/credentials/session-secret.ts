// 비밀값(#6811)의 금고 칸 — 본인 금고(member_secret) · owner=member:<id> · kind=session_secret · scope_key=이름 · meta={type}.
//
//  예약 종류라 금고의 일반 길(me_credential_* · org_credential_* · 외부 도구 인증 · 앱 자격)로는 쓰지도 읽지도 못하고 이 파일의 함수만 닿는다
//   (member-secret-rules.ts RESERVED_KINDS). 이름 · 크기 규칙은 session-secret-rules.ts.
//  값이 나가는 길은 leaseSessionSecrets 하나이고, 부르는 곳도 샌드박스 도우미에게 답하는 입구 하나다(capabilities/delivery/session-secrets.ts).
import { secretsEnabled } from "./secret-box.js";
import { SESSION_SECRET_KIND } from "./member-secret-rules.js";
import { memberAwsRoles } from "../../net/aws/aws-resolve.js";
import {
  memberOwner, setReservedSecret, getReservedSecrets, getReservedSecretPublic, listReservedSecretsPublic, deleteReservedSecret,
} from "./member-secret-store.js";
import {
  SESSION_SECRET_LIMIT, isSessionSecretName, sessionSecretAuto, sessionSecretNameProblem, sessionSecretType, sessionSecretValueProblem, type SessionSecretType,
} from "./session-secret-rules.js";

/** 스스로 거절한 것 — 문장을 사람에게 그대로 보여도 된다(값은 싣지 않는다). */
export class SessionSecretError extends Error {
  constructor(readonly code: "bad-input" | "limit" | "vault-off", message: string) { super(message); this.name = "SessionSecretError"; }
}

/** 화면과 AI 가 보는 한 줄. auto=false 는 세션에 저절로 들어가지 않는 이름이다(AI 계정과 겹친다). */
export interface SessionSecretView { name: string; type: SessionSecretType; auto: boolean; updated_at: string | Date | null }

const typeOf = (meta: Record<string, unknown> | null | undefined): SessionSecretType => (meta?.type === "file" ? "file" : "env");

export async function listSessionSecrets(memberId: string): Promise<SessionSecretView[]> {
  return (await listReservedSecretsPublic(memberOwner(memberId), SESSION_SECRET_KIND)).filter((r) => r.has_secret)
    .map((r) => ({ name: r.scope_key, type: typeOf(r.meta), auto: sessionSecretAuto(r.scope_key), updated_at: r.updated_at ?? null }));
}

/** 세션을 띄울 때 넣을 것이 있나 — 저절로 넣는 비밀값이나 회사 AWS 역할의 프로필(#6813). 없으면 세션의 실행 명령을 건드리지 않는다. */
export const hasSessionSecrets = async (memberId: string): Promise<boolean> =>
  (await listSessionSecrets(memberId)).some((s) => s.auto) || (await memberAwsRoles(memberId)).length > 0;

/** 이미 저장한 이름인가 — 입력칸이 «바꿉니다» 를 말하고, 다른 자리에서 채워졌는지 볼 때 쓴다. */
export const sessionSecretSlot = (memberId: string, name: string) => getReservedSecretPublic(memberOwner(memberId), SESSION_SECRET_KIND, name);

/** 저장한다. 같은 이름이 있으면 값과 종류를 바꾼다. add 면 바꾸지 않고 거절한다(있던 값은 되돌릴 수 없다). */
export async function saveSessionSecret(memberId: string, input: { name: unknown; type?: unknown; value: unknown; add?: unknown }, actor: string): Promise<SessionSecretView> {
  const bad = sessionSecretNameProblem(input.name);
  if (bad) throw new SessionSecretError("bad-input", bad);
  const name = input.name as string, type = sessionSecretType(input.type);
  if (!type) throw new SessionSecretError("bad-input", "종류는 env(환경변수)나 file(파일)입니다");
  const wrong = sessionSecretValueProblem(type, input.value);
  if (wrong) throw new SessionSecretError("bad-input", wrong);
  if (!secretsEnabled()) throw new SessionSecretError("vault-off", "이 서버에 암호화 키(CONNECTOR_SECRET_KEY)가 없어 비밀값을 보관할 수 없습니다. 관리자에게 알려 주세요.");
  const mine = await listSessionSecrets(memberId), taken = mine.some((s) => s.name === name);
  if (taken && input.add === true) throw new SessionSecretError("bad-input", "이미 있는 이름입니다. 목록에서 수정해 주세요.");
  if (mine.length >= SESSION_SECRET_LIMIT && !taken) throw new SessionSecretError("limit", `비밀값은 ${SESSION_SECRET_LIMIT}개까지 저장합니다. 안 쓰는 것을 지워 주세요.`);
  const row = await setReservedSecret(memberOwner(memberId), SESSION_SECRET_KIND, name, input.value as string, actor, { type });
  return { name, type, auto: sessionSecretAuto(name), updated_at: row.updated_at ?? null };
}

export const deleteSessionSecret = async (memberId: string, name: string): Promise<boolean> =>
  isSessionSecretName(name) && deleteReservedSecret(memberOwner(memberId), SESSION_SECRET_KIND, name);

/** 값까지 — 그 사람의 샌드박스 도우미에게만 준다. unreadable 은 값을 풀지 못한 이름이다(암호화 키가 바뀌었다 · 다시 저장해야 한다). */
export async function leaseSessionSecrets(memberId: string): Promise<{ secrets: Array<{ name: string; type: SessionSecretType; auto: boolean; value: string }>; unreadable: string[] }> {
  const rows = await getReservedSecrets(memberOwner(memberId), SESSION_SECRET_KIND);
  return {
    secrets: rows.flatMap((r) => (r.secret === null ? [] : [{ name: r.scope_key, type: typeOf(r.meta), auto: sessionSecretAuto(r.scope_key), value: r.secret }])),
    unreadable: rows.filter((r) => r.secret === null).map((r) => r.scope_key),
  };
}
