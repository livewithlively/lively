// 개인용 리브 온보딩 장면 PN1~PN15 만 돈다(#6584) — 하네스는 connect-hub-runtime.test.mjs 하나를 같이 쓴다. 사양은 그 파일의 PN 절에 있다.
process.env.HUB_PART = "personal";
await import("./connect-hub-runtime.test.mjs");
