import assert from "node:assert/strict";
import test from "node:test";
import { isBlockedIp, urlHostAllowed } from "./ssrf.js";

test("SSRF allowlist는 호스트와 선택적 포트를 정확히 대조한다", () => {
  assert.equal(urlHostAllowed(new URL("https://api.example.com/v1"), ["api.example.com"]), true);
  assert.equal(urlHostAllowed(new URL("https://api.example.com:443/v1"), ["api.example.com:443"]), true);
  assert.equal(urlHostAllowed(new URL("https://api.example.com:8443/v1"), ["api.example.com:443"]), false);
  assert.equal(urlHostAllowed(new URL("https://api.example.com:8443/v1"), ["api.example.com"]), true);
});

test("점 접두사는 루트와 하위 도메인만 허용하고 유사 접미사는 거부한다", () => {
  assert.equal(urlHostAllowed(new URL("https://example.com"), [".example.com"]), true);
  assert.equal(urlHostAllowed(new URL("https://a.example.com"), [".example.com"]), true);
  assert.equal(urlHostAllowed(new URL("https://notexample.com"), [".example.com"]), false);
});

// ── 나가도 되는 주소인가 (#6677) — 글자만 넣어 판정을 본다. 어디에도 접속하지 않는다. ──
const blocked = (...ips: string[]): void => { for (const ip of ips) assert.equal(isBlockedIp(ip), true, `막아야 한다: ${ip}`); };
const open = (...ips: string[]): void => { for (const ip of ips) assert.equal(isBlockedIp(ip), false, `열어야 한다: ${ip}`); };

test("A1 IPv4 내부 대역은 처음과 끝까지 막는다", () => {
  blocked("0.0.0.0", "0.255.255.255", "10.0.0.0", "10.255.255.255", "127.0.0.1", "127.255.255.255",
    "172.16.0.0", "172.31.255.255", "192.168.0.0", "192.168.255.255", "169.254.0.0", "169.254.169.254", "169.254.255.255",
    "100.64.0.0", "100.127.255.255", "224.0.0.0", "255.255.255.255");
});
test("A2 그 대역 바로 바깥은 연다", () => {
  open("1.0.0.0", "9.255.255.255", "11.0.0.0", "126.255.255.255", "128.0.0.0", "172.15.255.255", "172.32.0.0",
    "192.167.255.255", "192.169.0.0", "169.253.255.255", "169.255.0.0", "100.63.255.255", "100.128.0.0", "223.255.255.255");
});
test("A3 루프백 IPv6 는 어떻게 적어도 막는다", () => {
  blocked("::1", "0:0:0:0:0:0:0:1", "0000:0000:0000:0000:0000:0000:0000:0001", "0::1", "::0:1");
});
test("A4 ★ IPv4 매핑 IPv6 — 점 표기 · 16진 · 전개형 · 대문자가 모두 같은 판정이다(안이 내부면 막는다)", () => {
  blocked("::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:7f00:1", "0:0:0:0:0:ffff:127.0.0.1", "::FFFF:7F00:1", "::ffff:7f00:0001",
    "::ffff:169.254.169.254", "::ffff:a9fe:a9fe", "::ffff:10.1.2.3", "::ffff:a01:203", "::ffff:c0a8:1", "::ffff:0:1");
});
test("A5 IPv4 매핑 IPv6 — 안이 공인이면 표기와 상관없이 연다", () => {
  open("::ffff:8.8.8.8", "::ffff:808:808", "0:0:0:0:0:ffff:808:808");
});
test("A6 ★ 링크로컬은 대역(fe80~febf) 전체를 막는다 · 바로 다음 사이트로컬도 막는다", () => {
  blocked("fe80::1", "fe90::1", "fea0::1", "febf::1", "febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "fec0::1", "feff::1");
});
test("A7 고유 로컬 · 멀티캐스트 · 미지정 · 옛 IPv4 호환 표기는 막는다", () => {
  blocked("fc00::1", "fdff:ffff::1", "ff02::1", "::", "0:0:0:0:0:0:0:0", "::7f00:1", "::127.0.0.1", "::ffff:0:7f00:1", "100::1");
});
test("A8 ★ NAT64 는 안의 IPv4 로 판정한다 · 로컬용 접두는 막는다", () => {
  blocked("64:ff9b::a9fe:a9fe", "64:ff9b::169.254.169.254", "64:ff9b::a00:1", "64:ff9b:0:0:0:0:7f00:1", "64:ff9b:1::a9fe:a9fe", "64:ff9b:1::808:808");
  open("64:ff9b::808:808", "64:ff9b::8.8.8.8");
});
test("A9 6to4 · Teredo 는 막는다", () => {
  blocked("2002:7f00:1::1", "2002:808:808::1", "2001::1", "2001:0:4136:e378::1", "2001:0000:4136:e378:8000:63bf:3fff:fdd2");
});
test("A10 공인 IPv6 는 연다 — 칸 하나가 ffff 여도 연다", () => {
  open("2606:4700::1111", "2001:4860:4860::8888", "2a00:1450:4001:81b::200e", "2606:4700:ffff::1", "3fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "2000::");
});
test("A11 IP 가 아니면 막는다 — 이름은 호출자가 먼저 풀어 넘긴다", () => {
  blocked("", "example.com", "localhost", "127.1", "0x7f000001", "2130706433", "1.2.3", "1.2.3.4.5", "::ffff:999.1.1.1", ":::1");
  assert.equal(isBlockedIp(undefined as unknown as string), true);
});
test("A12 대괄호가 붙은 IPv6 · 영역 표지가 붙은 주소도 같은 판정이다", () => {
  blocked("[::1]", "[::ffff:7f00:1]", "fe80::1%eth0", "::1%lo0");
  open("[2606:4700::1111]");
});
