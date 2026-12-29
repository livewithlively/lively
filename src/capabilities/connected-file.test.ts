// connected_file_read (#6921) — 파일 하나를 글로 돌려주는 부분. 앱은 가짜로 세운다(네트워크 · DB 없음).
//  표: 글 파일 → 전문 · 긴 글 → 나눠서 next_offset 으로 이어 붙이면 원문 · 없는 파일 → 404 · 그림 → 이름과 주소만 · 뽑을 수 없는 종류 → 안내 · 가림은 쪽을 나누기 전에 한다.
import assert from "node:assert/strict";
import { readRemoteFile } from "./connected-file.js";
import type { FileApp, RemoteFile } from "../connectors/resumable/file-connector.js";
import { registry } from "./index.js";

const app = (files: Record<string, { name: string; text?: string }>): FileApp => ({
  system: "onedrive", label: "원드라이브", account: async () => ({ id: "a" }), page: async () => { throw new Error("안 부른다"); },
  get: async (id) => (files[id] ? { id, name: files[id]!.name, folderPath: "/기획", url: "https://x.example/" + id, size: 10 } as RemoteFile : null),
  download: async (f) => new Response(files[f.id]!.text ?? ""),
});

const long = "가나다라".repeat(20_000);
const a = app({ t: { name: "메모.txt", text: "회의 결정" }, l: { name: "긴글.md", text: long }, p: { name: "사진.png" }, z: { name: "묶음.zip" } });

const t = await readRemoteFile(a, "t");
assert.equal(t.text, "회의 결정"); assert.equal(t.next_offset, undefined); assert.equal(t.folder, "/기획");

let got = "", at: number | undefined = 0, rounds = 0;
while (at !== undefined) { const r = await readRemoteFile(a, "l", at); got += r.text as string; at = r.next_offset as number | undefined; rounds++; }
assert.equal(got, long); assert.equal(rounds, 2);

await assert.rejects(readRemoteFile(a, "없음"), (e: unknown) => (e as { status?: number }).status === 404);
assert.match(String((await readRemoteFile(a, "p")).text), /^\[BINARY\] filename=사진\.png/);
const z = await readRemoteFile(a, "z"); assert.equal(z.text, ""); assert.ok(z.note);

const masked = await readRemoteFile(app({ m: { name: "경계.txt", text: "가".repeat(59_998) + "SECRET" } }), "m", 0, (x) => x.replace("SECRET", "***"));
assert.ok(String(masked.text).endsWith("가**"), "쪽을 나눈 뒤 가리면 경계에 걸친 값이 그대로 나간다");

const cap = registry.get("connected_file_read")!;
assert.equal(cap.expose.mcp, true);
await assert.rejects(cap.handler({ app: "onedrive", id: "x" }, undefined as never), (e: unknown) => (e as { status?: number }).status === 401);
await assert.rejects(cap.handler({ app: "gdrive", id: "x" }, { userId: "u" } as never), (e: unknown) => (e as { status?: number }).status === 400);
console.log("ok connected_file_read");
