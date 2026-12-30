// 파일 글 뽑기(#6921) — 구글 드라이브 · 원드라이브 · 드롭박스가 함께 쓴다. 무엇을 뽑고 무엇을 남길지의 규칙이 앱마다 갈리지 않게 한 곳에 둔다.
//  · 글 파일(text/* · json) → 원문 / 오피스 문서(docx · pptx · xlsx · hwpx) · 한글(hwp) → 글만 뽑기
//  · PDF · 이미지 → [BINARY] 스텁(내려받지 않는다 — 정리할 때 source_artifact 로 받아 본다) / 그 밖(압축 · 영상 …) → 메타만
//  · 크기 상한: 내려받기 30MB · 저장하는 글 100만 자. 넘으면 글만 비우고 메타는 남긴다.
import { extractOoxml, ooxmlKindFromMime, ooxmlKindFromName, printableRatio, type OoxmlKind } from "../ooxml.js";
import { extractHwp } from "../hwp.js";

export const MAX_BODY_CHARS = 1_000_000;
export const MAX_BINARY_BYTES = 30_000_000;
export const BODY_TIMEOUT_MS_DEFAULT = 120_000;
/** 통합 정리 프롬프트가 이 표시를 보고 source_artifact 로 원본을 받는다(slack 과 공용 계약). */
export const BINARY_MARKER = "[BINARY]";
/** 이보다 읽을 수 있는 글자 비율이 낮으면 깨진 추출로 본다. */
const MIN_PRINTABLE = 0.6;

export type BodyKind = "text" | "ooxml" | "hwp" | "vision" | "none";

const EXT_MIME: Readonly<Record<string, string>> = {
  txt: "text/plain", md: "text/markdown", markdown: "text/markdown", csv: "text/csv", tsv: "text/tab-separated-values", html: "text/html", htm: "text/html",
  xml: "text/xml", yml: "text/yaml", yaml: "text/yaml", log: "text/plain", rtf: "application/rtf", json: "application/json", pdf: "application/pdf",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic", bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff", svg: "image/svg+xml",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  hwpx: "application/hwp+zip", hwp: "application/x-hwp", zip: "application/zip", mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav",
};
const VAGUE = new Set(["", "application/octet-stream", "binary/octet-stream"]);
const extOf = (name: string): string => /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";

/** 앱이 종류를 안 주거나 뭉뚱그려 주면(드롭박스는 늘) 파일 이름의 확장자로 정한다. */
export function mimeOf(name: string, mime?: string | null): string {
  const m = String(mime ?? "").split(";")[0].trim().toLowerCase();
  return VAGUE.has(m) ? EXT_MIME[extOf(name)] ?? "application/octet-stream" : m;
}

export function bodyKindOf(name: string, mime: string): BodyKind {
  if (ooxmlKindFromMime(mime) ?? (VAGUE.has(mime) ? ooxmlKindFromName(name) : undefined)) return "ooxml";
  if (extOf(name) === "hwp" || mime === "application/x-hwp" || mime === "application/haansofthwp") return "hwp";
  if (mime.startsWith("text/") || mime === "application/json") return "text";
  if (mime === "application/pdf" || mime.startsWith("image/")) return "vision";
  return "none";
}

/** Content-Length 가 상한을 넘으면 받지 않고 닫는다(헤더가 없으면 받은 뒤 바이트로 다시 본다). */
async function tooLarge(res: Response, cap: number): Promise<boolean> {
  const cl = Number(res.headers.get("content-length"));
  if (!Number.isFinite(cl) || cl <= cap) return false;
  await res.body?.cancel().catch(() => {});
  return true;
}

/** 글 응답 → 저장할 글. */
export async function textOf(res: Response): Promise<string | undefined> {
  const text = await res.text();
  return text ? text.slice(0, MAX_BODY_CHARS) : undefined;
}

/** 오피스 · 한글 문서 응답 → 글. 크거나 깨졌으면 undefined(메타는 남는다). where 는 경고 문장의 앞머리. */
export async function documentTextOf(res: Response, kind: OoxmlKind | "hwp", where: string): Promise<string | undefined> {
  if (await tooLarge(res, MAX_BINARY_BYTES)) { console.warn(`${where}: 문서가 큼(Content-Length > ${MAX_BINARY_BYTES}) — 본문 생략, 메타 보존`); return undefined; }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > MAX_BINARY_BYTES) { console.warn(`${where}: 문서가 큼(${buf.byteLength}B > ${MAX_BINARY_BYTES}) — 본문 생략, 메타 보존`); return undefined; }
  try {
    const text = kind === "hwp" ? extractHwp(buf) : extractOoxml(kind, buf);
    return !text || printableRatio(text) < MIN_PRINTABLE ? undefined : text.slice(0, MAX_BODY_CHARS);
  } catch (e) {
    console.warn(`${where}: 문서 글 추출 실패(본문 생략, 메타 보존): ${(e as Error).message}`);
    return undefined;
  }
}

/** 이름·종류로 갈라 글을 뽑는다. download 는 내려받을 때만 부른다. 내려받기 실패(4xx)는 undefined. */
export async function fileBody(o: {
  name: string; mime: string; size?: number; where: string; download: () => Promise<Response>; stub: () => string;
}): Promise<string | undefined> {
  const kind = bodyKindOf(o.name, o.mime);
  if (kind === "none") return undefined;
  if (kind === "vision") return o.stub();
  if (o.size !== undefined && o.size > MAX_BINARY_BYTES) { console.warn(`${o.where}: 파일이 큼(${o.size}B > ${MAX_BINARY_BYTES}) — 본문 생략, 메타 보존`); return undefined; }
  const res = await o.download();
  if (!res.ok) {
    await res.text().catch(() => "");
    console.warn(`${o.where}: 내려받기 실패(본문 생략, 메타 보존) ${o.mime}: ${res.status}`);
    return undefined;
  }
  if (kind === "text") return await tooLarge(res, MAX_BINARY_BYTES) ? undefined : textOf(res);
  return documentTextOf(res, kind === "hwp" ? "hwp" : (ooxmlKindFromMime(o.mime) ?? ooxmlKindFromName(o.name))!, o.where);
}

/**
 * [BINARY] 스텁 — 원본을 저장하지 않고 이름 · 종류 · 크기 · 주소만 남긴다.
 *  ⚠ 칸 이름과 순서는 통합 정리 프롬프트 · slack 커넥터와의 계약이다(gdrive.test 가 잠근다).
 */
export function binaryStub(f: { name: string; mime: string; size?: string | number | null; url: string; owner?: string | null; modified?: string | null }): string {
  const parts = [`${BINARY_MARKER} filename=${f.name}`, `mime=${f.mime || "application/octet-stream"}`];
  if (f.size) parts.push(`size=${f.size}`);
  parts.push(`url=${f.url}`);
  if (f.owner) parts.push(`owner=${f.owner}`);
  if (f.modified) parts.push(`modified=${f.modified}`);
  return parts.join(" ") + `\n바이너리 파일(내용 미추출). 볼 가치가 있으면 source_artifact(source_id)로 원본을 받아 판단하고, `
    + `노이즈(밈·UI캡처 등)면 fetch 없이 skip 하세요.`;
}
