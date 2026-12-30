// 메일 첨부 이름 — 지메일 · 아웃룩이 같은 꼴로 남긴다(#6921). 실행: npm run build && node dist/connectors/mail-attachments.test.js
import assert from "node:assert/strict";
import { toRawItem as gmail } from "./gmail.js";
import { firstPageUrl, toRawItem as outlook } from "./outlook.js";
import { attachmentNames, withAttachmentLine } from "./mail-attachments.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };
const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64url");
const text = { mimeType: "text/plain", filename: "", body: { data: b64("견적서 붙입니다.") } };
const pdf = { mimeType: "application/pdf", filename: "견적서.pdf", body: { attachmentId: "A1" }, headers: [{ name: "Content-Disposition", value: 'attachment; filename="x"' }] };
const logo = { mimeType: "image/png", filename: "logo.png", body: { attachmentId: "A2" }, headers: [{ name: "Content-Disposition", value: "inline" }, { name: "Content-ID", value: "<logo>" }] };
type GmailParts = NonNullable<Parameters<typeof gmail>[0]["payload"]>["parts"];
const g = (parts: GmailParts) => gmail({ id: "m1", threadId: "m1", internalDate: "1790000000000", payload: { mimeType: "multipart/mixed", parts } }, { instance: "default" });

t("지메일 — 첨부 이름이 본문 끝과 칸에 남는다(안쪽 파트 포함)", () => {
  const it = g([{ mimeType: "multipart/alternative", parts: [text] }, { mimeType: "multipart/mixed", parts: [pdf] }]);
  assert.equal(it.body, "견적서 붙입니다.\n\n첨부파일: 견적서.pdf");
  assert.deepEqual(it.fields?.attachments, ["견적서.pdf"]);
});
t("지메일 — 본문에 박힌 그림은 첨부가 아니다 · 첨부가 없으면 본문 그대로", () => {
  const it = g([text, logo]);
  assert.equal(it.body, "견적서 붙입니다.");
  assert.equal("attachments" in (it.fields ?? {}), false);
});
t("지메일 — Content-ID 가 있어도 attachment 로 온 파일은 첨부다", () => {
  assert.deepEqual(g([text, { ...pdf, headers: [...pdf.headers, { name: "Content-ID", value: "<f>" }] }]).fields?.attachments, ["견적서.pdf"]);
});
t("아웃룩 — 같은 꼴로 남고 박힌 그림은 뺀다 · 내용은 부탁하지 않는다", () => {
  const it = outlook({ id: "o1", body: { contentType: "text", content: "공문 붙입니다." }, attachments: [{ name: "공문.pdf", isInline: false }, { name: "image001.png", isInline: true }] });
  assert.equal(it.body, "공문 붙입니다.\n\n첨부파일: 공문.pdf");
  assert.deepEqual(it.fields?.attachments, ["공문.pdf"]);
  const q = decodeURIComponent(firstPageUrl(undefined));
  assert.match(q, /\$expand=attachments\(\$select=[^)]*name/);
  assert.doesNotMatch(q, /contentBytes/);
});
t("이름 다듬기 — 빈 이름 · 줄바꿈 · 본문 없는 메일", () => {
  assert.deepEqual(attachmentNames(["a\n b.txt", "", null, "a b.txt"]), ["a b.txt", "a b.txt"]);
  assert.equal(withAttachmentLine(undefined, ["a.txt"]), "첨부파일: a.txt");
  assert.equal(withAttachmentLine(undefined, []), undefined);
});
console.log(`\nmail-attachments tests: ${pass} passed`);
