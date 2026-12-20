// #6631 — 처음 등록할 때의 노드 이름은 사람이 아는 이름(맥: 시스템 설정의 컴퓨터 이름)이다. 종전엔 os.hostname() 주소가 저장됐다.
import test from "node:test";
import assert from "node:assert/strict";
import { nodeDisplayName } from "./cmd-node.mjs";

test("D1 맥은 컴퓨터 이름을 쓴다(줄바꿈은 뗀다)", () => {
  assert.equal(nodeDisplayName({ platform: "darwin", host: "laibeulliui-Macmini.local", computerName: "라이블리의 Mac mini\n" }), "라이블리의 Mac mini");
});
test("D2 컴퓨터 이름을 못 읽으면 종전 호스트 이름", () => {
  assert.equal(nodeDisplayName({ platform: "darwin", host: "laibeulliui-Macmini.local", computerName: "" }), "laibeulliui-Macmini.local");
});
test("D3 맥이 아니면 호스트 이름(윈도우 컴퓨터 이름이 곧 호스트 이름이다)", () => {
  assert.equal(nodeDisplayName({ platform: "win32", host: "DESKTOP-H5VVTBV" }), "DESKTOP-H5VVTBV");
});
test("D4 제어 글자는 빼고 40자로 자른다(기기 관리 이름 칸과 같은 길이)", () => {
  assert.equal(nodeDisplayName({ platform: "darwin", host: "h", computerName: "a\u0007b" + "c".repeat(60) }).length, 40);
  assert.equal(nodeDisplayName({ platform: "darwin", host: "h", computerName: "a\u0007b" }), "ab");
});
