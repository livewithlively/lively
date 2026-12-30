// 연결한 파일 앱의 파일 하나를 글로 읽기(#6921) — 찾기 · 폴더 보기는 http_proxy 도구(onedrive_* · dropbox_*)가 하고, 글을 뽑는 일은 수집기의 부품으로 한다.
//  그래서 AI 가 바로 읽은 글과 자료함에 들어온 글이 같다. 부른 사람의 연결만 쓴다(워크스페이스 공용 자격으로 떨어지지 않는다).
import { z } from "zod";
import type { Capability } from "./types.js";
import { HttpError } from "./rest-util.js";
import { oneDriveApp } from "../connectors/onedrive.js";
import { dropboxApp } from "../connectors/dropbox.js";
import { NotConnected } from "../connectors/config.js";
import { remoteFileBody, type FileApp } from "../connectors/resumable/file-connector.js";
import { memberFileAppToken } from "../connectors/resumable/member-token.js";
import { FILE_APPS, type FileAppId } from "../org/credentials/file-app-oauth.js";
import { scrubPii } from "../org/ingest/pii-scrub.js";
import { memberToolsAllowed, toolsOffMessage } from "../org/store/connect-pref.js";

const APPS: Readonly<Record<FileAppId, (token: () => Promise<string>) => FileApp>> = { onedrive: (t) => oneDriveApp(t), dropbox: (t) => dropboxApp(t) };
const PAGE_CHARS = 60_000;
const READ_TIMEOUT_MS = 60_000;

/** 파일 하나 → 글 한 쪽. 앱을 넘겨받아 가짜 응답으로도 돈다. mask 는 쪽을 나누기 **전에** 건다 — 경계에 걸친 번호가 빠져나가지 않게. */
export async function readRemoteFile(app: FileApp, id: string, offset = 0, mask: (text: string) => string = (t) => t): Promise<Record<string, unknown>> {
  const f = await app.get(id);
  if (!f) throw new HttpError(404, `${app.label}에서 이 파일을 찾지 못했습니다. 지워졌거나 볼 권한이 없습니다.`);
  const body = mask(await remoteFileBody(app, f, AbortSignal.timeout(READ_TIMEOUT_MS)) ?? "");
  const text = body.slice(offset, offset + PAGE_CHARS);
  const next = offset + text.length;
  return {
    id: f.id, name: f.name, folder: f.folderPath, url: f.url, size: f.size ?? null, modified: f.modified ?? null, text, total_chars: body.length,
    ...(next < body.length ? { next_offset: next } : {}),
    ...(body ? {} : { note: "글을 뽑을 수 없는 종류이거나 너무 큰 파일입니다." }),
  };
}

const input = {
  app: z.enum(Object.keys(APPS) as [FileAppId, ...FileAppId[]]).describe("onedrive · dropbox"),
  id: z.string().min(1).max(500).describe("파일 id — 찾기나 폴더 보기 결과의 id"),
  offset: z.number().int().min(0).optional().describe("이어 읽을 위치 — 앞 응답의 next_offset"),
};

export const connectedFileCapabilities: Capability[] = [{
  name: "connected_file_read", title: "연결한 파일 앱의 파일 읽기",
  description:
    "내가 연결한 원드라이브 · 드롭박스의 파일 하나를 글로 읽는다 — 글 파일과 Word · Excel · PowerPoint · 한글 문서. PDF 와 그림은 이름과 주소만 온다. " +
    "id 는 onedrive_search · onedrive_folder_list · dropbox_search · dropbox_folder_list 의 결과에서 얻는다. 길면 next_offset 으로 이어 읽는다. " +
    "내 연결만 쓰고 파일을 바꾸지 않는다. REST 등가: GET /api/ui/me/connected-file.",
  scope: null, input,
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/me/connected-file"], parse: (req) => {
    const q = req.query as Record<string, string | undefined>;
    return { app: q.app, id: q.id, ...(q.offset ? { offset: Number(q.offset) } : {}) };
  } }] },
  handler: async (raw, user) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const i = z.object(input).safeParse(raw);
    if (!i.success) throw new HttpError(400, "app 과 id 를 확인하세요");
    const { app, id, offset } = i.data, me = user.userId;
    if (!(await memberToolsAllowed(me, app))) throw new HttpError(403, toolsOffMessage(FILE_APPS[app].label));
    try {
      return await readRemoteFile(APPS[app](() => memberFileAppToken(app, me)), id, offset, (t) => scrubPii(t).text);   // 구글 드라이브 읽기(google_drive_file_read)와 같은 가림
    } catch (e) {
      if (e instanceof NotConnected) throw new HttpError(409, e.message);
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, (e as Error).message);
    }
  },
}];
