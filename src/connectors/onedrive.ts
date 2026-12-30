// 원드라이브 커넥터(#6921) — Microsoft Graph v1.0 의 파일을 자료(doc)로 가져온다. 공통 규칙은 resumable/file-connector.ts, 여기는 Graph 의 차이만.
//  · 목록 · 바뀐 것 · 지운 것: GET /me/drive/root/delta (@odata.nextLink → … → @odata.deltaLink). 표식은 그 주소 자체다.
//  · 표식이 죽으면 410 — 처음부터 다시 읽는다. · 내려받기: GET /me/drive/items/{id}/content (302 → 서명 주소).
//  · 인증: 켠 사람의 [원드라이브 연결](금고 onedrive_oauth) — 요청마다 다시 해소한다. 권한은 Files.Read(읽기) 하나.
//  ⚠ delta 는 parentReference.path 를 주지 않는다(공식 문서) — 폴더를 id 로 따라가 경로를 만든다.
//  ⚠ 응답에는 로그인 없이 받는 서명 주소(@microsoft.graph.downloadUrl)가 실려 온다 — `@` 로 시작하는 칸은 저장하지 않는다.
import { apiFetch, apiJson, HttpStatusError, httpError } from "./resumable/http.js";
import { CursorExpired, makeFileConnector, type FileApp, type FileChange, type FileConnectorDeps, type RemoteFile } from "./resumable/file-connector.js";
import { boundCollectorSource } from "./resumable/member-token.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const LABEL = "원드라이브";

export interface DriveItem {
  id: string; name?: string; size?: number; webUrl?: string;
  createdDateTime?: string; lastModifiedDateTime?: string;
  createdBy?: { user?: { id?: string; displayName?: string; email?: string } };
  parentReference?: { id?: string; driveId?: string; path?: string };
  file?: { mimeType?: string }; folder?: unknown; root?: unknown; deleted?: unknown; remoteItem?: unknown; package?: unknown;
  [k: string]: unknown;
}
interface DeltaPage { value?: DriveItem[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string }

/** 저장할 원본 — 서명 주소가 든 `@…` 칸을 뺀다. */
export function publicFields(item: DriveItem): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).filter(([k]) => !k.startsWith("@")));
}
/** `/drive/root:/기획/2026` → `/기획/2026`. */
export function pathAfterRoot(path: string | undefined): string {
  const i = (path ?? "").indexOf("root:");
  if (i < 0) return "/";
  const p = path!.slice(i + 5);
  try { return decodeURIComponent(p) || "/"; } catch { return p || "/"; }
}
/** 표식은 주소다 — Graph 의 것만 따라간다(토큰이 다른 곳으로 가지 않게). */
export function graphUrl(cursor: string): string {
  const u = new URL(cursor);
  if (u.protocol !== "https:" || u.host !== "graph.microsoft.com") throw new CursorExpired("Graph 주소가 아닌 표식");
  return u.toString();
}

export function oneDriveApp(token: () => Promise<string>, backoffMs?: number): FileApp {
  const o = { label: LABEL, token, backoffMs };
  const itemUrl = (id: string, tail = ""): string => `${GRAPH}/me/drive/items/${encodeURIComponent(id)}${tail}`;
  /** 폴더 id → 경로. 이번 실행에서 본 폴더와 물어본 폴더. */
  let folders = new Map<string, { name: string; parent?: string; root?: boolean } | { path: string }>();

  async function getItem(id: string): Promise<DriveItem | null> {
    const res = await apiFetch(itemUrl(id), o);
    if (res.status === 404) { await res.text().catch(() => ""); return null; }
    if (!res.ok) throw await httpError(res, LABEL);
    return (await res.json()) as DriveItem;
  }
  async function pathOf(id: string | undefined, depth = 0): Promise<string> {
    if (!id || depth > 200) return "/";
    const hit = folders.get(id);
    if (hit && "path" in hit) return hit.path;
    if (hit) {
      if (hit.root) return "/";
      const up = await pathOf(hit.parent, depth + 1);
      return `${up === "/" ? "" : up}/${hit.name}`;
    }
    const it = await getItem(id);
    const up = it?.root || !it ? "" : pathAfterRoot(it.parentReference?.path);
    const path = it && !it.root ? `${up === "/" ? "" : up}/${it.name ?? ""}` : "/";
    folders.set(id, { path });
    return path;
  }
  const remote = (it: DriveItem, folderPath: string): RemoteFile => {
    const u = it.createdBy?.user;
    return {
      id: it.id, name: it.name ?? it.id, folderPath, folderRef: it.parentReference?.id || "root",
      mime: it.file?.mimeType, size: it.size, modified: it.lastModifiedDateTime ?? it.createdDateTime,
      url: it.webUrl ?? "https://onedrive.live.com/", owner: u ? { id: u.id, name: u.displayName, email: u.email } : null, raw: publicFields(it),
    };
  };

  return {
    system: "onedrive", label: LABEL,
    async account() {
      const d = await apiJson<{ id?: string }>(`${GRAPH}/me/drive?$select=id`, o);
      if (!d.id) throw new Error("원드라이브 드라이브 번호를 받지 못했습니다");
      return { id: d.id };
    },
    async page(cursor) {
      if (cursor === null) folders = new Map();
      const res = await apiFetch(cursor === null ? `${GRAPH}/me/drive/root/delta?$top=200` : graphUrl(cursor), o);
      if (res.status === 410) { await res.text().catch(() => ""); throw new CursorExpired("410"); }
      if (!res.ok) throw await httpError(res, LABEL);
      const j = (await res.json()) as DeltaPage;
      const items = j.value ?? [];
      //  폴더를 먼저 적어 둔다 — 한 쪽 안에서 폴더와 그 안의 파일이 함께 바뀌면 새 이름으로 경로를 만든다.
      for (const it of items) if ((it.folder || it.root) && !it.deleted) folders.set(it.id, { name: it.name ?? "", parent: it.parentReference?.id, root: !!it.root });
      const changes: FileChange[] = [];
      for (const it of items) {
        if (it.deleted) changes.push({ type: "gone", id: it.id, isFolder: !!it.folder });
        else if (it.file && !it.remoteItem && !it.package) changes.push({ type: "file", file: remote(it, await pathOf(it.parentReference?.id)) });
      }
      const next = j["@odata.nextLink"], done = j["@odata.deltaLink"];
      if (!next && !done) throw new Error("원드라이브 목록이 끝나지 않았는데 다음 주소가 없습니다");
      return { changes, cursor: (next ?? done)!, more: !!next };
    },
    async get(id) {
      try {
        const it = await getItem(id);
        return it?.file && !it.deleted ? remote(it, pathAfterRoot(it.parentReference?.path)) : null;
      } catch (e) { if (e instanceof HttpStatusError && e.status === 400) return null; throw e; }   // 이 계정의 id 가 아니다
    },
    download: (f, signal) => apiFetch(itemUrl(f.id, "/content"), { ...o, signal }),
  };
}

export const makeOneDriveConnector = (token: () => Promise<string>, deps?: FileConnectorDeps & { backoffMs?: number }) => makeFileConnector(oneDriveApp(token, deps?.backoffMs), deps);
export const onedriveConnector = makeOneDriveConnector(() => boundCollectorSource("onedrive"));
