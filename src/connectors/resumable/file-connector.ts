// 파일 앱 수집기 공통 몸통(#6921) — 원드라이브 · 드롭박스가 함께 쓴다. 새 파일 앱은 FileApp 하나만 채우면 된다.
//  공통: 바뀐 것만 이어 읽기 · 지운 것 반영 · 글 뽑기와 크기 상한 · 폴더 범위 · 못 받은 파일 다시 받기 · 진행 로그 · 원본 내려받기.
//  앱별: 계정이 누구인가 · 바뀐 것 목록 한 쪽 · 파일 하나의 정보 · 내려받기(FileApp).
//
//  이어 읽기 표식은 커서의 state 칸에 산다(sync-cursor.planCursorWrite): { account, scope, cursor, retry }
//   · account — 다른 계정으로 다시 연결했으면 표식이 남의 것이다 → 처음부터.
//   · scope   — 폴더 범위를 바꿨으면 새 폴더의 옛 파일을 읽어야 한다 → 처음부터.
//   · cursor  — 앱이 준 «여기까지» 표식. 앱이 못 쓴다고 하면(CursorExpired) 처음부터 다시 읽는다.
//   · retry   — 일시 오류로 못 받은 파일과 시도 횟수. RETRY_MAX 번을 넘기면 글 없이 메타만 남긴다.
import { Readable } from "node:stream";
import type { BackfillOpts, Connector, PostSyncCtx, RawItem } from "../types.js";
import { resolveConnectorConfig } from "../config.js";
import { makeProgressLogger } from "../progress-log.js";
import { binaryStub, BODY_TIMEOUT_MS_DEFAULT, fileBody, mimeOf } from "./file-body.js";
import { removeByIds, removeMissing, sourceGoneRows, type GoneRows } from "./remote-gone.js";
import { TransientError } from "./http.js";

/** 앱이 이어 읽기 표식을 더는 받지 않는다(오래됨 · 서버가 다시 시작하라고 함) — 처음부터 다시 읽는다. */
export class CursorExpired extends Error { override name = "CursorExpired"; }

export interface RemoteFile {
  /** 계정 안에서 안정적인 id — 이름을 바꾸거나 옮겨도 그대로인 것. */
  id: string;
  name: string;
  /** 루트부터의 폴더 경로("/" · "/기획/2026"). 범위 판정과 자료의 위치 표시에 쓴다. */
  folderPath: string;
  /** 폴더의 좌표 — 수집 단위(누가 보나)의 열쇠라 비울 수 없다. */
  folderRef: string;
  mime?: string | null;
  size?: number;
  modified?: string;
  url: string;
  owner?: { id?: string; name?: string; email?: string } | null;
  /** 앱이 준 원본(내려받기 주소 같은 비밀은 뺀 것). */
  raw: unknown;
}
export type FileChange =
  | { type: "file"; file: RemoteFile }
  /** 지웠다 — id 를 아는 앱은 id, 경로만 주는 앱은 path(그 경로와 그 아래 전부). isFolder 면 그 폴더에 남은 파일을 하나씩 확인한다. */
  | { type: "gone"; id?: string; path?: string; isFolder?: boolean };
export interface ChangePage { changes: FileChange[]; /** 다음 쪽 또는 다음 실행이 이어 읽을 표식. */ cursor: string; more: boolean }

export interface FileApp {
  system: string;
  /** 사람에게 보이는 이름 — 루트 폴더의 채널 이름이기도 하다. */
  label: string;
  account(): Promise<{ id: string }>;
  /** cursor=null 이면 처음부터(지금 있는 것 전부). */
  page(cursor: string | null): Promise<ChangePage>;
  /** 파일 하나의 지금 정보 — 없으면 null(지워졌거나 볼 수 없다). */
  get(id: string): Promise<RemoteFile | null>;
  download(file: RemoteFile, signal?: AbortSignal): Promise<Response>;
  /** 한 경로에 파일이 하나뿐이고 바뀐 파일의 경로가 늘 정확한 앱 — 같은 경로에 다른 id 가 왔으면 옛 것은 없어진 것이다. */
  pathIsIdentity?: boolean;
}

/** 파일 하나의 글 — 수집기와 AI 도구(connected_file_read)가 같은 글을 본다. */
export function remoteFileBody(app: FileApp, f: RemoteFile, signal?: AbortSignal): Promise<string | undefined> {
  const mime = mimeOf(f.name, f.mime);
  return fileBody({
    name: f.name, mime, size: f.size, where: `${app.system}: ${f.id}`,
    download: () => app.download(f, signal),
    stub: () => binaryStub({ name: f.name, mime, size: f.size, url: f.url, owner: f.owner?.email, modified: f.modified }),
  });
}

export const RETRY_MAX = 5;
interface FileState { account: string; scope: string; cursor: string; retry?: Record<string, number> }
export const normPath = (p: string): string => ("/" + p.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")).normalize("NFC").toLowerCase();

/** 폴더 범위(설정 folders — 줄바꿈 · 쉼표 구분 경로). 비면 전부. */
export function parseFolders(raw: string | undefined): string[] {
  return [...new Set(String(raw ?? "").split(/[\n,]/).map((s) => s.trim()).filter(Boolean).map(normPath))].filter((p) => p !== "/").sort();
}
const under = (path: string, root: string): boolean => path === root || path.startsWith(root + "/");
export function inFolders(folderPath: string, folders: readonly string[]): boolean {
  return !folders.length || folders.some((f) => under(normPath(folderPath), f));
}

export function readState(raw: unknown, account: string, scope: string): FileState | null {
  const s = (raw ?? {}) as Partial<FileState>;
  return s.account === account && s.scope === scope && typeof s.cursor === "string" && s.cursor ? (s as FileState) : null;
}

export function toRawItem(app: Pick<FileApp, "system" | "label">, account: string, f: RemoteFile, body: string | undefined): RawItem {
  const at = f.modified;
  const path = `${f.folderPath === "/" ? "" : f.folderPath}/${f.name}`;
  return {
    type: "doc",
    provenance: { category: "collab_tool", system: app.system, instance: account, external_id: f.id, external_url: f.url },
    actor: f.owner && (f.owner.id || f.owner.email || f.owner.name)
      ? { external_id: f.owner.email || f.owner.id, display_name: f.owner.name, email: f.owner.email } : undefined,
    title: f.name,
    body,
    occurred_at: at, updated_at: at,
    container_ref: f.folderRef,
    container_name: f.folderPath === "/" ? app.label : f.folderPath.split("/").pop(),
    path,
    fields: { mimeType: mimeOf(f.name, f.mime), size: f.size, path, path_key: normPath(path) },
    raw: f.raw,
  };
}

/** 한 실행이 본 것 — 목록을 끝까지 읽은 뒤 postSync 가 쓴다. */
interface Run {
  account: string; scope: string; full: boolean; cursor: string | null;
  /** 이번에 «있다» 고 본 파일 → 그 경로(범위 밖 포함). */
  seen: Map<string, string>;
  goneIds: Set<string>; gonePaths: Set<string>; goneFolders: Set<string>;
  retry: Record<string, number>;
}

export interface FileConnectorDeps { rows?: (ctx: PostSyncCtx, account: string) => GoneRows; bodyTimeoutMs?: number; config?: () => Promise<Record<string, string | undefined>> }

export function makeFileConnector(app: FileApp, deps: FileConnectorDeps = {}): Connector {
  let run: Run | null = null;
  const timeout = deps.bodyTimeoutMs ?? BODY_TIMEOUT_MS_DEFAULT;

  async function bodyOf(f: RemoteFile): Promise<string | undefined> {
    const signal = AbortSignal.timeout(timeout);
    try {
      return await remoteFileBody(app, f, signal);
    } catch (e) {
      if (signal.aborted) throw new TransientError(`본문 받기 시간 초과(${timeout}ms)`);
      //  받는 도중 끊긴 것도 다시 하면 된다. 그 밖(자격이 끊김 등)은 실행을 멈춰야 하는 실패라 그대로 올린다.
      if (e instanceof TypeError) throw new TransientError(`본문 받기 끊김: ${e.message}`);
      throw e;
    }
  }

  async function* backfill(opts?: BackfillOpts): AsyncIterable<RawItem> {
    run = null;
    const cfg = await (deps.config ?? (() => resolveConnectorConfig(app.system)))();
    const folders = parseFolders(cfg.folders);
    const account = (await app.account()).id;
    const scope = folders.join("\n");
    const prev = readState(opts?.resume, account, scope);
    const fresh = (full: boolean): Run => ({ account, scope, full, cursor: null, seen: new Map(), goneIds: new Set(), gonePaths: new Set(), goneFolders: new Set(), retry: {} });
    const r = fresh(!prev);
    const tries = prev?.retry ?? {};
    const progress = makeProgressLogger();
    let done = 0;

    const item = async (f: RemoteFile): Promise<RawItem | null> => {
      delete r.retry[f.id];
      if (!inFolders(f.folderPath, folders)) return null;
      progress(`${app.system}: ${++done}번째 파일`);
      try { return toRawItem(app, account, f, await bodyOf(f)); }
      catch (e) {
        if (!(e instanceof TransientError)) throw e;
        const n = (tries[f.id] ?? 0) + 1;
        if (n >= RETRY_MAX) {
          console.warn(`${app.system}: 본문을 ${n}번 받지 못해 메타만 남깁니다 ${f.id}: ${e.message}`);
          return toRawItem(app, account, f, undefined);
        }
        //  빈 글로 덮지 않는다 — 전에 받아 둔 글이 있으면 그대로 두고 다음 실행이 다시 받는다.
        console.warn(`${app.system}: 본문을 받지 못해 다음 실행에 다시 받습니다(${n}/${RETRY_MAX}) ${f.id}: ${e.message}`);
        r.retry[f.id] = n;
        return null;
      }
    };

    let cursor = prev?.cursor ?? null;
    for (let pages = 1; ; pages++) {
      let p: ChangePage;
      try { p = await app.page(cursor); }
      catch (e) {
        if (!(e instanceof CursorExpired) || cursor === null) throw e;
        console.warn(`${app.system}: 이어 읽기 표식이 만료돼 처음부터 다시 읽습니다`);
        Object.assign(r, fresh(true)); cursor = null;
        continue;
      }
      progress(`${app.system}: ${pages}쪽 ${p.changes.length}건`, true);
      for (const c of p.changes) {
        if (c.type === "file") {
          r.goneIds.delete(c.file.id);
          r.seen.set(c.file.id, normPath(`${c.file.folderPath}/${c.file.name}`));
          const it = await item(c.file);
          if (it) yield it;
          continue;
        }
        //  뒤에 온 것이 이긴다 — 같은 목록 안에서 있다가 지워졌으면 지워진 것이다.
        if (c.id) { r.goneIds.add(c.id); r.seen.delete(c.id); delete r.retry[c.id]; if (c.isFolder) r.goneFolders.add(c.id); }
        if (c.path) {
          const key = normPath(c.path);
          r.gonePaths.add(key);
          for (const [id, path] of r.seen) if (under(path, key)) { r.seen.delete(id); delete r.retry[id]; }
        }
      }
      cursor = p.cursor;
      if (!p.more) break;
      if (pages >= 100_000) throw new Error(`${app.label} 목록이 끝나지 않습니다`);
    }
    //  지난 실행에서 못 받은 파일 — 이번 목록에 다시 나오지 않은 것만.
    for (const [id, n] of Object.entries(tries)) {
      if (r.full || r.seen.has(id) || r.goneIds.has(id)) continue;
      r.retry[id] = n;
      const f = await app.get(id).catch((e) => { if (e instanceof TransientError) return undefined; throw e; });
      if (f === undefined) continue;
      if (f === null) { delete r.retry[id]; r.goneIds.add(id); continue; }
      const it = await item(f);
      if (it) yield it;
    }
    r.cursor = cursor;
    run = r;   // 끝까지 읽었을 때만 — 도중에 멈춘 실행의 목록으로 지우거나 표식을 옮기지 않는다
  }

  return {
    name: app.system,
    backfill,
    async prepareSync(cursor, o) {
      const st = (cursor as { state?: unknown } | null)?.state;
      return !o?.full && st && typeof st === "object" ? { resume: st as Record<string, unknown> } : {};
    },
    async postSync(ctx) {
      const r = run;
      if (!r?.cursor) return {};
      const rows = (deps.rows ?? ((c, a) => sourceGoneRows(c.pool, app.system, a)))(ctx, r.account);
      const keep = new Set(r.seen.keys());
      let removed = 0;
      if (r.full) removed = await removeMissing(rows, keep);
      else {
        if (app.pathIsIdentity && r.seen.size) {
          for (const x of await rows.find("fields->>'path_key' = ANY($3::text[])", [[...r.seen.values()]])) if (!keep.has(x.external_id)) r.goneIds.add(x.external_id);
        }
        for (const path of r.gonePaths) {
          for (const x of await rows.find("fields->>'path_key' = $3 OR starts_with(fields->>'path_key', $3 || '/')", [path])) if (!keep.has(x.external_id)) r.goneIds.add(x.external_id);
        }
        //  폴더를 지웠다는 말만으로 그 안의 파일을 지우지 않는다(앱 문서: 옮겨졌을 수 있다) — 남은 것을 하나씩 물어 없을 때만.
        for (const folder of r.goneFolders) {
          for (const x of await rows.find("fields->>'container_ref' = $3", [folder])) {
            if (!keep.has(x.external_id) && !r.goneIds.has(x.external_id) && (await app.get(x.external_id)) === null) r.goneIds.add(x.external_id);
          }
        }
        removed = await removeByIds(rows, r.goneIds, keep);
      }
      if (removed) console.log(`${app.system}: 원본에서 지워진 자료 ${removed}건을 자료함에서 지웠습니다`);
      const state: FileState = { account: r.account, scope: r.scope, cursor: r.cursor, ...(Object.keys(r.retry).length ? { retry: r.retry } : {}) };
      return { state: state as unknown as Record<string, unknown> };
    },
    async fetchArtifact(externalId) {
      const f = await app.get(externalId);
      if (!f) return null;
      const res = await app.download(f);
      if (res.status === 404 || res.status === 409) { await res.body?.cancel().catch(() => {}); return null; }
      if (!res.ok || !res.body) { await res.text().catch(() => ""); throw new Error(`${app.label} 파일 내려받기 HTTP ${res.status}`); }
      const len = Number(res.headers.get("content-length"));
      return {
        stream: Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
        mime: mimeOf(f.name, f.mime), filename: f.name, size: Number.isFinite(len) && len > 0 ? len : f.size,
      };
    },
  };
}
