// 중앙 Claude 로그인 파일은 멤버 경계에서 읽고, 만료 시각과 상태만 돌려준다(#5999).
import * as fs from "node:fs";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { loginHomeOf } from "./ai-login-run.js";
import { profileConfigDir, userSlug } from "./profiles.js";
import { isolationInfraReady, memberExecConfigured, resolveMemberOsUser } from "./terminal-isolation.js";
import { memberNodeJson } from "./terminal-member-fs.js";

const MAX_CREDENTIAL_BYTES = 64 * 1024;

export interface ClaudeLoginExpiry {
  /** 로그인 때 저장한 갱신 기한의 최댓값. 접근 토큰이 갱신돼도 유지된다. */
  endsAt: number | null;
  /** 사용 가능한 접근 자격이 없으면 0, 시각을 모르면 null. */
  accessUntil: number | null;
  renewable: boolean;
  timeLimit: boolean;
}

// 같은 함수가 개인 프로필과 격리 홈에서 돈다. 중계에는 이 함수가 반환한 JSON만 실린다.
function readExpiryFile(file: string, io: typeof fs, limit: number): ClaudeLoginExpiry | null {
  try {
    const fd = io.openSync(file, io.constants.O_RDONLY | io.constants.O_NONBLOCK | io.constants.O_NOFOLLOW);
    try {
      const stat = io.fstatSync(fd);
      if (!stat.isFile() || stat.size > limit) return null;
      // 검사 뒤 같은 파일이 커져도 최대 한 바이트만 더 읽어 상한 초과를 구별한다.
      const bytes = Buffer.allocUnsafe(limit + 1);
      let size = 0;
      while (size < bytes.length) {
        const count = io.readSync(fd, bytes, size, bytes.length - size, null);
        if (!count) break;
        size += count;
      }
      if (size > limit) return null;
      const oauth = JSON.parse(bytes.toString("utf8", 0, size))?.claudeAiOauth;
      const time = (value: unknown): number | null =>
        typeof value === "number" && Number.isInteger(value) && value >= 1e12 && value < 1e13 ? value : null;
      const tokenPresent = (value: unknown): boolean => typeof value === "string" && /^\S+$/.test(value);
      const endsAt = time(oauth?.refreshTokenExpiresAt);
      const timeLimit = oauth?.loginEnded === "time_limit";
      if (endsAt === null && !timeLimit) return null;
      return {
        endsAt,
        accessUntil: tokenPresent(oauth.accessToken) ? time(oauth.expiresAt) : 0,
        renewable: tokenPresent(oauth.refreshToken),
        timeLimit,
      };
    } finally {
      io.closeSync(fd);
    }
  } catch {
    return null;
  }
}

const READ_EXPIRY = `
  const fs = require("node:fs");
  const file = JSON.parse(fs.readFileSync(0, "utf8"));
  process.stdout.write(JSON.stringify((${readExpiryFile.toString()})(file, fs, ${MAX_CREDENTIAL_BYTES})));
`;

export async function readMemberClaudeLoginExpiry(memberId: string): Promise<ClaudeLoginExpiry | null> {
  const user = { userId: memberId, email: "", scopes: [], projects: [] } as LivelyUser;
  const osUser = await resolveMemberOsUser(userSlug(user));
  if (osUser) {
    const file = path.join(loginHomeOf(osUser), ".claude", ".credentials.json");
    try {
      return await memberNodeJson<ClaudeLoginExpiry | null>(osUser, READ_EXPIRY, file, { timeoutMs: 8_000 });
    } catch {
      // 중계의 오류 출력은 홈 경로나 자격을 담을 수 있으므로 이 경계에서 버린다.
      throw new Error("구성원 로그인 상태를 중계로 읽지 못했습니다.");
    }
  }
  // 중앙 격리 계정이 없거나 공용 로그인인 배포의 자격은 이 구성원의 것으로 귀속할 수 없다.
  if (memberExecConfigured() || isolationInfraReady() || process.platform === "darwin" || process.env.LIVELY_MULTIPROFILE === "0") return null;
  return readExpiryFile(path.join(profileConfigDir(user), ".credentials.json"), fs, MAX_CREDENTIAL_BYTES);
}
