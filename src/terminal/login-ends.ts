// 중앙 Claude 로그인 파일은 멤버 경계에서 읽고, 만료 시각과 상태만 돌려준다(#5999).
import * as fs from "node:fs";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { loginHomeOf } from "./ai-login-run.js";
import { profileConfigDir, userSlug } from "./profiles.js";
import { isolationInfraReady, memberExecConfigured, resolveMemberOsUser } from "./terminal-isolation.js";
import { memberNodeJson } from "./terminal-member-fs.js";

export interface ClaudeLoginExpiry {
  /** 로그인 때 저장한 갱신 기한의 최댓값. 접근 토큰이 갱신돼도 유지된다. */
  endsAt: number;
  /** 사용 가능한 접근 자격이 없으면 0, 시각을 모르면 null. */
  accessUntil: number | null;
  renewable: boolean;
  timeLimit: boolean;
}

// 같은 함수가 개인 프로필과 격리 홈에서 돈다. 중계에는 이 함수가 반환한 JSON만 실린다.
function readExpiryFile(file: string, io: typeof fs): ClaudeLoginExpiry | null {
  try {
    const fd = io.openSync(file, io.constants.O_RDONLY | io.constants.O_NONBLOCK | io.constants.O_NOFOLLOW);
    try {
      if (!io.fstatSync(fd).isFile()) return null;
      const oauth = JSON.parse(io.readFileSync(fd, "utf8"))?.claudeAiOauth;
      const time = (value: unknown): number | null =>
        typeof value === "number" && Number.isInteger(value) && value >= 1e12 && value < 1e13 ? value : null;
      const tokenPresent = (value: unknown): boolean => typeof value === "string" && /^\S+$/.test(value);
      const endsAt = time(oauth?.refreshTokenExpiresAt);
      if (endsAt === null) return null;
      return {
        endsAt,
        accessUntil: tokenPresent(oauth.accessToken) ? time(oauth.expiresAt) : 0,
        renewable: tokenPresent(oauth.refreshToken),
        timeLimit: oauth.loginEnded === "time_limit",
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
  process.stdout.write(JSON.stringify((${readExpiryFile.toString()})(file, fs)));
`;

export async function readMemberClaudeLoginExpiry(memberId: string): Promise<ClaudeLoginExpiry | null> {
  const user = { userId: memberId, email: "", scopes: [], projects: [] } as LivelyUser;
  const osUser = await resolveMemberOsUser(userSlug(user));
  if (osUser) {
    const file = path.join(loginHomeOf(osUser), ".claude", ".credentials.json");
    return memberNodeJson<ClaudeLoginExpiry | null>(osUser, READ_EXPIRY, file, { timeoutMs: 8_000 }).catch(() => null);
  }
  // 중앙 격리 계정이 없거나 공용 로그인인 배포의 자격은 이 구성원의 것으로 귀속할 수 없다.
  if (memberExecConfigured() || isolationInfraReady() || process.platform === "darwin" || process.env.LIVELY_MULTIPROFILE === "0") return null;
  return readExpiryFile(path.join(profileConfigDir(user), ".credentials.json"), fs);
}
