// delivery ▸ session-secrets — 비밀값(#6811): 사람이 이름과 값을 저장하면 그 사람의 모든 샌드박스 세션에 환경변수나 파일로 들어간다.
//  규칙은 org/credentials/session-secret-rules.ts, 금고 칸은 session-secret.ts, 세션에 넣는 쪽은 kit/cli/lively-env.mjs.
//
//  값이 지나는 길은 둘뿐이다:
//   · 들어오는 길 — 사람의 화면(me_session_secret_set)과 입력칸(session_ask_secret { env } — asks/kinds/secret.ts). 세션이 제 열쇠로 직접 넣지는
//     못한다(isHumanSurface). 한 샌드박스에서 도는 것이 그 사람의 다른 모든 샌드박스에 환경변수를 심는 길이 되기 때문이다.
//   · 나가는 길 — 샌드박스의 도우미(me_session_secret_lease). git 토큰 리스와 같은 판정이다(secretLeaseDenial). REST 전용이고 AI 의 도구가 아니다.
//  목록과 지우기만 MCP 로도 연다. 둘 다 값을 다루지 않는다.
import type { Capability } from "../types.js";
import { z } from "zod";
import { HttpError } from "../rest-util.js";
import type { LivelyUser } from "../../context.js";
import { deleteSessionSecret, leaseSessionSecrets, listSessionSecrets, saveSessionSecret, SessionSecretError } from "../../org/credentials/session-secret.js";
import { secretLeaseDenial } from "../../org/credentials/git-credential-lease.js";
import { memberAwsRoles } from "../../net/aws/aws-resolve.js";
import { isHumanSurface } from "../record-identity.js";
import { logger } from "../../log.js";
import { actorOf, restRead } from "./shared.js";

const me = (user: LivelyUser): string => {
  if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
  return user.userId;
};

export const sessionSecretCapabilities: Capability[] = [
  restRead("me_session_secrets", "내 비밀값 목록",
    "내가 저장한 비밀값의 이름과 종류(env=환경변수 · file=파일)를 반환한다. 값은 반환하지 않는다. 비밀값은 내가 여는 모든 샌드박스 세션에 저절로 들어가고, "
    + "이미 떠 있는 세션에서는 `lively env -- <명령>` 으로 부른 명령에 들어간다. auto=false 는 AI 계정과 겹쳐 저절로 넣지 않는 이름이다. 새 값은 session_ask_secret { env } 로 사람에게 받는다.",
    [{ method: "GET", paths: ["/api/ui/me/session-secrets"], parse: () => ({}) }],
    async (_input: unknown, user: LivelyUser) => ({ secrets: await listSessionSecrets(me(user)) }), true),
  restRead("me_session_secret_set", "내 비밀값 저장",
    "내 비밀값을 저장한다. 같은 이름이 있으면 값과 종류를 바꾼다. 사람이 화면에서만 한다.",
    [{ method: "POST", paths: ["/api/ui/me/session-secret"], parse: (req) => req.body ?? {} }],
    async (input: { name?: unknown; type?: unknown; value?: unknown; add?: unknown }, user: LivelyUser, ctx) => {
      const id = me(user);
      if (!(await isHumanSurface(user, ctx))) {
        throw new HttpError(403, "비밀값은 사람이 화면에서 저장합니다. 세션에서는 session_ask_secret 으로 입력칸을 띄워 주세요.", { body: { code: "human_only" } });
      }
      try {
        const secret = await saveSessionSecret(id, { name: input.name, type: input.type, value: input.value, add: input.add }, actorOf(user));
        logger.info({ audit: "session_secret_set", user: id, name: secret.name, type: secret.type }, "비밀값 저장");
        return { secret };
      } catch (e) {
        if (e instanceof SessionSecretError) throw new HttpError(e.code === "vault-off" ? 503 : 400, e.message);
        throw e;
      }
    }, false, {
      name: z.string().describe("환경변수 이름(영문 · 숫자 · _ · 64자까지)"),
      type: z.enum(["env", "file"]).optional().describe("env(기본)=환경변수의 값 · file=값을 파일로 두고 환경변수에는 그 경로"),
      value: z.string().describe("저장할 값"),
      add: z.boolean().optional().describe("true 면 새 이름만 받는다. 이미 있는 이름이면 바꾸지 않고 거절한다"),
    }),
  restRead("me_session_secret_delete", "내 비밀값 삭제",
    "내 비밀값 하나를 지운다. 새로 여는 세션과 `lively env -- <명령>` 에는 바로 들어가지 않는다. 이미 떠 있는 세션의 환경변수는 그 세션이 끝날 때까지 남는다.",
    [{ method: "POST", paths: ["/api/ui/me/session-secret/delete"], parse: (req) => req.body ?? {} }],
    async (input: { name?: unknown }, user: LivelyUser) => {
      const id = me(user), name = typeof input.name === "string" ? input.name.trim() : "";
      const deleted = await deleteSessionSecret(id, name);   // 이름의 규칙은 보지 않는다. 저장한 뒤에 막은 이름도 지울 수 있어야 한다
      if (deleted) logger.info({ audit: "session_secret_delete", user: id, name }, "비밀값 삭제");
      return { deleted };
    }, true, { name: z.string().describe("지울 비밀값의 이름") }),
  //  응답이 곧 시크릿이다. 내준 사실(누가 · 어느 이름 · 어느 열쇠로)만 감사 로그로 남긴다. POST 인 까닭과 mutates:false 의 까닭은 git 토큰 리스와 같다.
  {
    name: "me_session_secret_lease", title: "내 비밀값 받기(샌드박스 전용)",
    description: "내 비밀값을 값까지 돌려준다. 샌드박스의 도우미가 세션을 띄울 때와 `lively env -- <명령>` 을 부를 때 쓴다. 회수할 수 있는 접속 열쇠(DB 토큰)로만 부른다. "
      + "aws 는 내가 쓸 수 있는 회사 AWS 역할의 구분 이름과 리전이다(자격은 me_aws_credentials 가 낸다).",
    scope: null, mutates: false, input: {},
    expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/me/session-secret/lease"], parse: () => ({}) }] },
    handler: async (_input: unknown, user: LivelyUser, ctx) => {
      const denied = secretLeaseDenial(user, "비밀값");
      if (denied) throw new HttpError(user?.userId ? 403 : 401, denied);
      const lease = await leaseSessionSecrets(user.userId);
      if (lease.secrets.length) {
        logger.info({ audit: "session_secret_lease", user: user.userId, names: lease.secrets.map((s) => s.name), token: ctx?.tokenHashPrefix ?? null, ip: ctx?.ip ?? null }, "비밀값 리스");
      }
      return { ...lease, aws: await memberAwsRoles(user.userId) };
    },
  },
];
