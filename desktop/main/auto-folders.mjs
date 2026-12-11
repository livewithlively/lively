// 자동으로 가져올 폴더(#6065) — 사람이 고른 이 컴퓨터의 폴더를, 앱이 켜져 있는 동안 지켜보다가 새로 생기거나 바뀐 파일을 화면에 알린다.
//  올리기는 웹 화면(web/v2/bg-upload.ts)이 한다 — 여기서는 목록 · 훑기 · 읽기만 한다. 배선(IPC · 선택창 · 지켜보기)은 main.mjs.
//
//  ⚠ 경로는 **페이지가 정하지 못한다**. 폴더는 메인이 띄운 네이티브 선택창에서 사람이 고른 것만 목록에 오르고,
//   훑기 · 읽기 · 빼기는 그 워크스페이스 목록에 지금 올라 있는 경로에만 한다. 읽기의 rel 은 그 폴더 안으로만 풀린다
//   (`..` · 절대 경로 · 숨김 칸 · 심볼릭 링크로 바깥 나가기 거절 — realpath 로 다시 본다). 웹 UI 의 XSS 한 방이 이 컴퓨터의
//   아무 파일이나 읽는 통로가 되면 안 된다.
//  ⚠ Electron 을 모른다(node 만) — 시험이 진짜 임시 폴더로 돈다.
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync } from "node:fs";
import { lstat, readdir, realpath, open } from "node:fs/promises";
import path from "node:path";

export const AUTO_FOLDERS_FILENAME = "auto-folders.json";
export const SCAN_MAX_FILES = 5000;          // 이보다 많으면 잘라서 truncated — 한 번에 수만 건을 화면에 넘기지 않는다
export const SCAN_MAX_DIRS = 20_000;         // 파일은 적은데 폴더만 깊은 나무(빌드 산출물 등)에서 끝없이 돌지 않게
export const READ_MAX_BYTES = 200 * 1024 * 1024;
export const FOLDERS_PER_WS = 20;
export const WS_MAX = 50;
const PATH_MAX = 4096;
const REL_MAX = 1024;

/** 화면이 주는 워크스페이스 열쇠 — 이 꼴이 아니면 거절(파일 속 키 · 로그에 아무 글이나 들어가지 않게). */
const WS_KEY = /^[A-Za-z0-9._:-]{1,80}$/;
export function wsKeyOf(v) { return typeof v === "string" && WS_KEY.test(v) ? v : null; }

//  훑지 않는 이름 — 시스템 · 도구가 만드는 것(올려 봐야 쓸모없고, .git 아래는 지켜보기 소음의 대부분이다). 숨김(점으로 시작)은 통째로.
const IGNORE_NAMES = new Set(["node_modules", "$recycle.bin", "system volume information", "thumbs.db", "desktop.ini", ".ds_store", ".git"]);
export function ignoredName(name) {
  if (typeof name !== "string" || !name) return true;
  if (name.startsWith(".")) return true;
  if (name.startsWith("~$")) return true;            // 오피스가 열어 둔 문서의 잠금 파일
  return IGNORE_NAMES.has(name.toLowerCase());
}

/** 사람이 볼 이름 — 경로의 마지막 칸(윈도우 · 맥 구분자 둘 다). 드라이브 뿌리(C:\)면 그 글자. */
export function folderName(p) {
  const s = String(p || "").replace(/[\\/]+$/, "");
  const parts = s.split(/[\\/]/);
  return parts[parts.length - 1] || s || String(p || "");
}

/** 목록에 둘 수 있는 경로 — 절대 경로 · 글자 수 상한 · 제어 문자 없음. 정규화된 꼴(끝 구분자 없음)로. */
export function folderPathOf(v) {
  if (typeof v !== "string" || !v || v.length > PATH_MAX || /[\u0000-\u001f]/.test(v)) return null;
  if (!path.isAbsolute(v)) return null;
  const n = path.normalize(v);
  return n === path.parse(n).root ? n : n.replace(/[\\/]+$/, "");   // 뿌리(/ · C:\)는 그대로 — C: 로 깎으면 «그 드라이브의 지금 폴더» 가 된다
}

// ── 목록(워크스페이스마다) ─────────────────────────────────────────────────────
//  모양: { [ws]: [{ path, name }] }. 파일이 깨졌거나 꼴이 아닌 칸은 버린다(목록을 통째로 잃지 않는다).
export function parseFolders(text) {
  let raw;
  try { raw = JSON.parse(String(text || "")); } catch { return {}; }
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [ws, list] of Object.entries(raw)) {
    if (!wsKeyOf(ws) || !Array.isArray(list) || Object.keys(out).length >= WS_MAX) continue;
    const seen = new Set();
    const items = [];
    for (const it of list) {
      const p = folderPathOf(it && it.path);
      if (!p || seen.has(p) || items.length >= FOLDERS_PER_WS) continue;
      seen.add(p);
      items.push({ path: p, name: typeof it.name === "string" && it.name ? it.name.slice(0, 255) : folderName(p) });
    }
    if (items.length) out[ws] = items;
  }
  return out;
}
export const serializeFolders = (map) => JSON.stringify(map, null, 2) + "\n";

export function foldersOf(map, ws) {
  const k = wsKeyOf(ws);
  return k && Array.isArray(map[k]) ? map[k].map((f) => ({ path: f.path, name: f.name })) : [];
}
/** 그 워크스페이스 목록에 **지금** 올라 있는 칸 — 없으면 null. 훑기 · 읽기 · 빼기는 이것만 믿는다(페이지가 준 경로를 믿지 않는다). */
export function registeredFolder(map, ws, p) {
  const k = wsKeyOf(ws);
  if (!k || typeof p !== "string" || !Array.isArray(map[k])) return null;
  return map[k].find((f) => f.path === p) || null;
}
/** 더한다 — 이미 있으면 그 칸을 그대로 돌려준다(중복 없음). 상한이면 full. 원본은 건드리지 않는다. */
export function addFolder(map, ws, p) {
  const k = wsKeyOf(ws), fp = folderPathOf(p);
  if (!k || !fp) return { map, entry: null, added: false };
  const list = Array.isArray(map[k]) ? map[k] : [];
  const have = list.find((f) => f.path === fp);
  if (have) return { map, entry: { ...have }, added: false };
  if (list.length >= FOLDERS_PER_WS || (!map[k] && Object.keys(map).length >= WS_MAX)) return { map, entry: null, added: false, full: true };
  const entry = { path: fp, name: folderName(fp) };
  return { map: { ...map, [k]: [...list, entry] }, entry: { ...entry }, added: true };
}
export function removeFolder(map, ws, p) {
  const k = wsKeyOf(ws);
  if (!k || !registeredFolder(map, k, p)) return { map, removed: false };
  const list = map[k].filter((f) => f.path !== p);
  const next = { ...map };
  if (list.length) next[k] = list; else delete next[k];
  return { map: next, removed: true };
}
/** 지켜볼 폴더 → 그 폴더를 올린 워크스페이스들. 같은 폴더를 두 워크스페이스가 올렸어도 지켜보기는 하나다. */
export function watchPlan(map) {
  const out = new Map();
  for (const [ws, list] of Object.entries(map || {})) {
    for (const f of Array.isArray(list) ? list : []) {
      if (!out.has(f.path)) out.set(f.path, []);
      if (!out.get(f.path).includes(ws)) out.get(f.path).push(ws);
    }
  }
  return out;
}

export function loadFoldersFile(file) {
  try { return parseFolders(readFileSync(file, "utf8")); } catch { return {}; }
}
/** 원자적으로 적는다 — 임시 파일에 다 쓴 뒤 바꿔 끼운다(쓰다 죽어도 반쪽 JSON 이 남지 않는다). */
export function saveFoldersFile(file, map) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(tmp, serializeFolders(map));
    renameSync(tmp, file);
    return true;
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* 없음 */ }
    return false;
  }
}

// ── 훑기 · 읽기 ───────────────────────────────────────────────────────────────
/**
 * 화면이 준 rel → 칸 목록. `/` 로만 나눈다(훑기가 그렇게 만든다). 절대 경로 · 빈 칸 · `.` · `..` · 숨김 · 훑지 않는 이름이
 *  하나라도 있으면 null — 훑기가 내놓지 않는 파일은 읽지도 않는다. 윈도우는 `\` · `:`(드라이브 · 대체 스트림)도 거절한다 —
 *  그 둘이 거기선 구분자 · 다른 자리다(맥 · 리눅스에선 파일 이름의 글자일 뿐이라 막지 않는다).
 */
export function relSegments(rel, platform = process.platform) {
  if (typeof rel !== "string" || !rel || rel.length > REL_MAX || /[\u0000-\u001f]/.test(rel)) return null;
  if (platform === "win32" && /[\\:]/.test(rel)) return null;
  if (rel.startsWith("/")) return null;
  const segs = rel.split("/");
  for (const s of segs) if (!s || s === "." || s === ".." || ignoredName(s)) return null;
  return segs;
}
/** target 이 root 안인가(같아도 아니다 — 파일이어야 한다). 윈도우는 path.relative 가 대소문자를 무시한다. */
export function insideRoot(root, target) {
  const r = path.relative(root, target);
  return !!r && r !== ".." && !r.startsWith(".." + path.sep) && !path.isAbsolute(r);
}

/**
 * 폴더를 훑는다 — 파일마다 { rel(`/` 구분), size, mtime(ms 정수) }. 심볼릭 링크는 따라가지 않고 목록에도 넣지 않는다.
 *  못 읽는 하위 폴더는 건너뛴다. 뿌리가 폴더가 아니면(지워짐 · 빠진 드라이브) null.
 * @returns {Promise<{ files: Array<{rel:string,size:number,mtime:number}>, truncated: boolean } | null>}
 */
export async function scanFolder(root, { maxFiles = SCAN_MAX_FILES, maxDirs = SCAN_MAX_DIRS } = {}) {
  try { if (!(await lstat(root)).isDirectory()) return null; } catch { return null; }
  const files = [];
  const queue = [""];
  let dirs = 0, truncated = false;
  while (queue.length) {
    const relDir = queue.shift();
    if (++dirs > maxDirs) { truncated = true; break; }
    let ents;
    try { ents = await readdir(relDir ? path.join(root, ...relDir.split("/")) : root, { withFileTypes: true }); } catch { continue; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));   // 같은 폴더면 언제나 같은 차례 — 잘릴 때도 같은 것이 잘린다
    for (const d of ents) {
      if (ignoredName(d.name) || d.isSymbolicLink()) continue;
      const rel = relDir ? `${relDir}/${d.name}` : d.name;
      if (d.isDirectory()) { queue.push(rel); continue; }
      if (!d.isFile()) continue;
      if (files.length >= maxFiles) { truncated = true; break; }
      try {
        const st = await lstat(path.join(root, ...rel.split("/")));
        if (st.isFile()) files.push({ rel, size: st.size, mtime: Math.floor(st.mtimeMs) });
      } catch { /* 그 사이 지워졌다 */ }
    }
    if (truncated) break;
  }
  return { files, truncated };
}

/**
 * 폴더 안의 파일 하나를 읽는다 — rel 이 그 안으로 풀리고(realpath 로 다시 본다 — 중간 폴더가 링크여도 바깥으로 못 나간다),
 *  보통 파일이고, 상한 이하일 때만. 그 밖은 전부 null(이유를 화면에 주지 않는다 — 바깥 파일의 있고 없음도 새지 않게).
 * @returns {Promise<ArrayBuffer|null>}
 */
export async function readFolderFile(root, rel, { maxBytes = READ_MAX_BYTES } = {}) {
  const segs = relSegments(rel);
  if (!segs) return null;
  let fh;
  try {
    const target = path.join(root, ...segs);
    if (!(await lstat(target)).isFile()) return null;   // 링크 자체는 lstat 이 파일로 보지 않는다
    const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)]);
    if (!insideRoot(realRoot, realTarget)) return null;
    fh = await open(realTarget, "r");
    const st = await fh.stat();
    if (!st.isFile() || st.size > maxBytes) return null;
    const buf = await fh.readFile();
    if (buf.length > maxBytes) return null;               // 재는 사이 커졌다
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  } catch { return null; }
  finally { if (fh) await fh.close().catch(() => { /* 이미 닫혔다 */ }); }
}

/** 지켜보기 사건의 파일 이름이 훑기 밖(숨김 · .git · 잠금 파일)이면 알리지 않는다 — 소음의 대부분이다. 이름을 모르면 알린다. */
export function changeMatters(filename) {
  if (typeof filename !== "string" || !filename) return true;
  return !filename.split(/[\\/]/).some((s) => s && ignoredName(s));
}
