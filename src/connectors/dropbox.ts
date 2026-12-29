// 드롭박스 커넥터(#6921) — Dropbox API v2 의 파일을 자료(doc)로 가져온다. 공통 규칙은 resumable/file-connector.ts, 여기는 드롭박스의 차이만.
//  · 목록 · 바뀐 것 · 지운 것: files/list_folder(recursive) → files/list_folder/continue. 표식은 cursor, 죽으면 409 reset.
//  · 지운 것은 id 없이 **경로만** 온다 — 그 경로와 그 아래 전부가 없어진 것이다. 이름을 바꾸면 «옛 경로 지움 + 같은 id 새 경로» 로 온다.
//  · 파일 종류(mime)를 주지 않는다 — 확장자로 정한다. Paper 문서는 내려받기 대신 내보내기(files/export)로 마크다운을 받는다.
//  · 인증: 켠 사람의 [드롭박스 연결](금고 dropbox_oauth). 권한은 읽기 셋(account_info · files.metadata · files.content).
import { apiFetch, httpError } from "./resumable/http.js";
import { CursorExpired, makeFileConnector, type FileApp, type FileChange, type FileConnectorDeps, type RemoteFile } from "./resumable/file-connector.js";
import { mimeOf } from "./resumable/file-body.js";
import { boundCollectorSource } from "./resumable/member-token.js";

const API = "https://api.dropboxapi.com/2";
const CONTENT = "https://content.dropboxapi.com/2";
const LABEL = "드롭박스";

export interface DropboxEntry {
  ".tag"?: "file" | "folder" | "deleted";
  id?: string; name: string; path_lower?: string; path_display?: string;
  server_modified?: string; client_modified?: string; size?: number; is_downloadable?: boolean;
  export_info?: { export_as?: string; export_options?: string[] };
  [k: string]: unknown;
}

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";
/** 내려받을 수 없는 문서(Paper 등)를 어떤 꼴로 내보내나. 내보낼 수도 없으면 null. */
export function exportFormat(e: Pick<DropboxEntry, "is_downloadable" | "export_info">): { format?: string; mime: string } | null {
  if (e.is_downloadable !== false || !e.export_info) return null;
  if (e.export_info.export_options?.includes("markdown")) return { format: "markdown", mime: "text/markdown" };
  return e.export_info.export_as ? { mime: mimeOf(`x.${e.export_info.export_as}`) } : null;
}
export function dropboxFile(e: DropboxEntry): RemoteFile {
  const path = e.path_display ?? e.path_lower ?? `/${e.name}`;
  const folderPath = folderOf(path);
  return {
    id: e.id!, name: e.name, folderPath, folderRef: folderOf(e.path_lower ?? path.toLowerCase()),
    mime: exportFormat(e)?.mime, size: e.size, modified: e.server_modified ?? e.client_modified,
    url: `https://www.dropbox.com/home${folderPath === "/" ? "" : folderPath.split("/").map(encodeURIComponent).join("/")}?preview=${encodeURIComponent(e.name)}`,
    raw: e,
  };
}

export function dropboxApp(token: () => Promise<string>, backoffMs?: number): FileApp {
  const o = { label: LABEL, token, backoffMs };
  const rpc = (path: string, body: unknown): Promise<Response> =>
    apiFetch(`${API}/${path}`, { ...o, init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } });
  return {
    system: "dropbox", label: LABEL, pathIsIdentity: true,
    async account() {
      const res = await rpc("users/get_current_account", null);
      if (!res.ok) throw await httpError(res, LABEL);
      const id = ((await res.json()) as { account_id?: string }).account_id;
      if (!id) throw new Error("드롭박스 계정 번호를 받지 못했습니다");
      return { id };
    },
    async page(cursor) {
      const res = cursor === null
        ? await rpc("files/list_folder", { path: "", recursive: true, include_deleted: false, include_non_downloadable_files: true, limit: 2000 })
        : await rpc("files/list_folder/continue", { cursor });
      if (!res.ok) {
        const e = await httpError(res, LABEL);
        if (cursor !== null && res.status === 409 && /"reset/.test(e.body)) throw new CursorExpired("reset");
        throw e;
      }
      const j = (await res.json()) as { entries: DropboxEntry[]; cursor: string; has_more: boolean };
      const changes: FileChange[] = [];
      for (const e of j.entries) {
        if (e[".tag"] === "deleted") changes.push({ type: "gone", path: e.path_display ?? e.path_lower ?? `/${e.name}` });
        else if (e[".tag"] === "file" && e.id) changes.push({ type: "file", file: dropboxFile(e) });
      }
      return { changes, cursor: j.cursor, more: j.has_more };
    },
    async get(id) {
      const res = await rpc("files/get_metadata", { path: id });
      if (!res.ok) {
        const e = await httpError(res, LABEL);
        if (e.status === 409 && /not_found/.test(e.body)) return null;
        throw e;
      }
      const e = (await res.json()) as DropboxEntry;
      return e[".tag"] === "file" && e.id ? dropboxFile(e) : null;
    },
    download(f, signal) {
      const e = f.raw as DropboxEntry;
      const ex = exportFormat(e);
      const arg = ex ? { path: f.id, ...(ex.format ? { export_format: ex.format } : {}) } : { path: f.id };
      return apiFetch(`${CONTENT}/files/${ex ? "export" : "download"}`, { ...o, signal, init: { method: "POST", headers: { "dropbox-api-arg": JSON.stringify(arg) } } });
    },
  };
}

export const makeDropboxConnector = (token: () => Promise<string>, deps?: FileConnectorDeps & { backoffMs?: number }) => makeFileConnector(dropboxApp(token, deps?.backoffMs), deps);
export const dropboxConnector = makeDropboxConnector(() => boundCollectorSource("dropbox"));
