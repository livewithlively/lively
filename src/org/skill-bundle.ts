// 스킬 폴더 하나(SKILL.md 와 딸린 파일)의 검사와 지문(#7117). 지문은 구성원 컴퓨터(kit/hooks/my-skills.mjs)와 같은 식으로 만든다.
import { createHash } from "node:crypto";
import { HttpError } from "../http-error.js";
import { assertNoHardSecrets } from "./ingest/redact.js";

export interface SkillFile { path: string; /** base64 */ data: string; /** 실행 권한 */ x?: true }
export const SKILL_MAX_FILES = 200;
export const SKILL_MAX_BYTES = 2_000_000;

//  kit/hooks/my-skills.mjs 의 SECRET_NAME 과 같은 식이다(컴퓨터에서 먼저 거르고 서버가 한 번 더 본다).
const SECRET_NAME = /^(?:\.env(?!\.(?:example|sample|template)$)(?:\..+)?|.+\.(?:pem|p12|pfx)|id_(?:rsa|dsa|ecdsa|ed25519))$/i;
/** 컴퓨터에 파일로 쓰는 경로라 폴더 밖으로 나가거나 운영체제가 받지 않는 이름은 거절한다. */
export function safeSkillPath(raw: unknown): string {
  const p = typeof raw === "string" ? raw.normalize("NFC") : "";
  const parts = p.split("/");
  if (!p || p.length > 240 || parts.length > 12 || parts.some((s) => !s || s === "." || s === ".." || /[\\:*?"<>|\u0000-\u001f]/.test(s) || /[. ]$/.test(s) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s)))
    throw new HttpError(400, "스킬에 쓸 수 없는 파일 이름이 있습니다.", { body: { code: "skill_path" } });
  return p;
}
const byPath = (a: { path: string }, b: { path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
/** 글 파일이면 글을, 아니면 null 을 돌려준다. */
export function skillText(f: SkillFile): string | null {
  const b = Buffer.from(f.data, "base64");
  return b.includes(0) ? null : b.toString("utf8");
}
export function skillHash(files: readonly SkillFile[]): string {
  const h = createHash("sha256");
  for (const f of [...files].sort(byPath)) h.update(f.path + "\0" + createHash("sha256").update(Buffer.from(f.data, "base64")).digest("hex") + "\n");
  return h.digest("hex");
}
export function parseSkillFiles(raw: unknown): SkillFile[] {
  if (!Array.isArray(raw) || !raw.length) throw new HttpError(400, "스킬 파일이 없습니다.");
  if (raw.length > SKILL_MAX_FILES) throw new HttpError(413, `스킬의 파일이 너무 많습니다. ${SKILL_MAX_FILES}개까지 저장할 수 있습니다.`, { body: { code: "skill_large" } });
  let bytes = 0;
  const seen = new Set<string>(), files: SkillFile[] = [];
  for (const r of raw as Array<Record<string, unknown>>) {
    const path = safeSkillPath(r?.path), data = typeof r?.data === "string" ? r.data : "";
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new HttpError(400, "스킬 파일의 내용을 읽지 못했습니다.");
    //  대소문자를 가리지 않는 컴퓨터(맥 · 윈도우)에서는 두 파일이 한 파일이 된다.
    if (seen.has(path.toLowerCase())) throw new HttpError(400, "스킬에 같은 이름의 파일이 두 개 있습니다.", { body: { code: "skill_path" } });
    seen.add(path.toLowerCase());
    bytes += Buffer.byteLength(data, "base64");
    if (bytes > SKILL_MAX_BYTES) throw new HttpError(413, "스킬이 너무 큽니다. 2MB까지 저장할 수 있습니다.", { body: { code: "skill_large" } });
    const f: SkillFile = { path, data, ...(r.x === true ? { x: true as const } : {}) };
    if (SECRET_NAME.test(path.split("/").pop()!)) throw new HttpError(400, "비밀번호나 키 파일이 들어 있어 저장하지 않았습니다.", { body: { code: "secret_in_content" } });
    const text = skillText(f);
    if (text !== null) assertNoHardSecrets(text, "body");
    files.push(f);
  }
  if (!files.some((f) => f.path === "SKILL.md")) throw new HttpError(400, "SKILL.md 파일이 없습니다.");
  return files.sort(byPath);
}
/** SKILL.md 머리의 설명. 여러 줄로 적은 글(> · |)도 한 줄로 잇는다. */
export function skillDescription(files: readonly SkillFile[]): string {
  const md = files.find((f) => f.path === "SKILL.md"), text = md ? skillText(md) ?? "" : "";
  const head = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]?.split(/\r?\n/) ?? [];
  const at = head.findIndex((l) => /^description[ \t]*:/.test(l));
  if (at < 0) return "";
  let v = head[at].replace(/^description[ \t]*:[ \t]*/, "").trim();
  const more: string[] = [];
  for (const l of head.slice(at + 1)) { if (/^\s+\S/.test(l)) more.push(l.trim()); else if (l.trim()) break; }
  v = [/^[>|][+-]?\d*$/.test(v) ? "" : v, ...more].filter(Boolean).join(" ");
  if (/^".*"$/.test(v)) { try { v = JSON.parse(v); } catch { v = v.slice(1, -1); } } else if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
  return v.slice(0, 2000);
}

/** SKILL.md 를 팀 스킬의 칸(설명 · 머리 · 본문)과 딸린 파일로 나눈다. 머리는 맨 바깥 줄의 값과 목록을 옮긴다. 옮길 수 없는 설정이 있으면 올리지 않는다. */
export function splitSkill(files: readonly SkillFile[]): { description: string; frontmatter: Record<string, unknown>; body: string; files: SkillFile[] } {
  const md = files.find((f) => f.path === "SKILL.md")!, text = skillText(md) ?? "";
  const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text), frontmatter: Record<string, unknown> = {};
  const head = m?.[1].split(/\r?\n/) ?? [], bare = (x: string) => x.trim().replace(/^(["'])(.*)\1$/, "$2");
  for (let i = 0; i < head.length; i++) {
    const kv = /^([A-Za-z][\w-]{0,63})[ \t]*:[ \t]*(.*)$/.exec(head[i]);
    //  metadata 는 만든 사람이 적는 참고 정보라 AI 가 읽지 않는다.
    if (!kv || kv[1] === "name" || kv[1] === "description" || kv[1] === "metadata") continue;
    const v = kv[2].trim(), more: string[] = [];
    while (i + 1 < head.length && !/^[A-Za-z][\w-]*[ \t]*:/.test(head[i + 1])) { const l = head[++i].trim(); if (l && !l.startsWith("#")) more.push(l); }
    if (more.length) {
      if (/^[>|][+-]?\d*$/.test(v)) frontmatter[kv[1]] = more.join(" ");
      else if (!v && more.every((l) => /^- +[^\s{[]/.test(l) && !/^- +[\w-]+:(?: |$)/.test(l))) frontmatter[kv[1]] = more.map((l) => bare(l.slice(1)));
      else throw new HttpError(400, `SKILL.md 의 ${kv[1]} 설정은 팀 스킬로 옮길 수 없습니다.`, { body: { code: "skill_head" } });
      continue;
    }
    if (!v) continue;
    frontmatter[kv[1]] = v === "true" ? true : v === "false" ? false : /^\[.*\]$/.test(v) ? v.slice(1, -1).split(",").map(bare).filter(Boolean) : bare(v);
  }
  return { description: skillDescription(files), frontmatter, body: m ? text.slice(m[0].length).replace(/^\s*\n/, "") : text, files: files.filter((f) => f !== md) };
}
