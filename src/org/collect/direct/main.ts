// 수집 러너의 입구(#5999) — scripts/build-collect-runner.mjs 가 이것을 한 파일(dist/collect-runner.mjs)로 묶는다. 불러오면 바로 돈다(다른 모듈이
//  import 하지 않는다). 약속: 일감 = 이 파일 옆의 job.json · 로그인 = $CREDENTIALS_DIRECTORY/login · 작업 폴더 = 지금 폴더 ·
//  하네스 = $LVLY_HARNESS_BIN · 출력 = 표준출력의 JSON 줄(job.ts). 요약을 냈으면 종료 코드는 0 이다 — 판의 결과는 요약이 말한다.
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDirect } from "./runner.js";

const read = (p: string): Promise<string | null> => fs.readFile(p, "utf8").catch(() => null);
const stop = new AbortController();
for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => stop.abort());

//  받는 쪽이 먼저 끊긴 것(EPIPE)은 write 의 오류로도 온다 — 사건으로 한 번 더 와서 정리 없이 죽지 않게.
process.stdout.on("error", () => undefined);

let sent = 0;
const creds = process.env.CREDENTIALS_DIRECTORY;
const summary = await runDirect({
  job: await read(path.join(path.dirname(fileURLToPath(import.meta.url)), "job.json")),
  login: creds ? await read(path.join(creds, "login")) : null,
  cwd: process.cwd(), bin: process.env.LVLY_HARNESS_BIN, signal: stop.signal,
  write: (line) => new Promise((ok, no) => process.stdout.write(`${line}\n`, (e) => { if (e) return no(e); sent++; ok(); })),
});
//  받는 쪽이 안 읽어 못 나간 줄이 남았으면 그 줄이 프로세스를 붙잡는다 — 요약을 못 낸 채로라도 끝낸다(받는 쪽은 «요약 없음» 으로 안다).
if (sent < summary.captures + 1) process.exit(1);
