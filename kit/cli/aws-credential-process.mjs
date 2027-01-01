#!/usr/bin/env node
// 회사 AWS 역할로 일하는 자격(#746 · #6813) — 관리자가 등록한 역할을 게이트웨이가 내 이름으로 맡아 짧은 자격을 내주고, aws 명령과 SDK 가 그것을 쓴다.
//
//  · addProfiles — 샌드박스의 ~/.aws/config 에 그 역할을 쓰는 프로필(lively · 구분 이름이 있으면 lively-<이름>)을 적는다. 세션이 뜰 때 lively-env.mjs 가 부른다.
//    적는 것은 «어디에 물어보라» 뿐이고 자격은 파일에 남지 않는다.
//  · 직접 실행 — 그 프로필의 credential_process 다. AWS 가 자격이 필요해진 순간 `node …/aws-credential-process.mjs [구분 이름]` 으로 부른다.
//    표준 출력에는 AWS 가 정한 JSON 만 내고, 까닭은 표준 오류로 낸다.
//
//  쓰는 법: aws --profile lively sts get-caller-identity · AWS_PROFILE=lively terraform plan
import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { entrypointHostEffects } from "./host-effects.mjs";
import { ask, WHY } from "./lively-credential.mjs";

//  aws 명령과 boto3 는 남은 시간이 15분 안이면 요청마다 새로 받는다. 서버의 기본(15분)대로 받으면 파일을 천 개 올릴 때 천 번 묻는다.
const SECONDS = 1800;
//  설정 파일의 한 줄이자 셸의 낱말이 된다(SDK 에 따라 이 줄을 셸로 부른다). 다른 글자가 있으면 적지 않는다.
const SCOPE = /^[A-Za-z0-9._:-]*$/, REGION = /^[a-z0-9-]+$/, PATH = /^[\w./-]+$/;
//  파이썬은 이 파일을 그 셸의 글자 부호로 읽는다. 한글을 적으면 못 읽는 자리가 있다.
const NOTE = "# Lively added this for the company AWS role. Your edits are kept.\n";

//  프로필의 머리는 설정(~/.aws/config)에서는 [profile 이름], 열쇠 파일(~/.aws/credentials)에서는 [이름] 이다. 둘이 같은 이름이면 한 프로필로 섞인다.
const names = (text, word) => [...text.matchAll(new RegExp(`^[ \\t]*\\[[ \\t]*${word}["']?(.+?)["']?[ \\t]*\\]`, "gm"))].map((m) => m[1]);

/**
 * 이 홈의 AWS 설정에 없는 프로필만 덧붙인다. 이미 있는 이름은 사람의 것으로 보고 손대지 않는다(우리가 적은 뒤에 고친 것도 남는다).
 *  같은 이름이 둘이면 aws 명령이 설정 전체를 못 읽는다. 여러 세션이 함께 떠도 겹치지 않게, 이어 쓰지 않고 통째로 바꿔 놓는다.
 */
export function addProfiles(roles, home = homedir()) {
  const helper = join(home, ".lively", "lib", "aws-credential-process.mjs"), conf = join(home, ".aws", "config");
  let old = Buffer.alloc(0), real = conf, mode = 0o600, keys = "";
  try { old = readFileSync(conf); real = realpathSync(conf); mode = statSync(real).mode & 0o777; }
  catch (e) {
    if (e.code !== "ENOENT") throw e;
    //  끊긴 링크는 «없음» 이 아니다. 그 자리에 바꿔 놓으면 사람이 걸어 둔 링크가 사라진다.
    if (lstatSync(conf, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("~/.aws/config 가 가리키는 파일이 없습니다.");
  }
  try { keys = readFileSync(join(home, ".aws", "credentials"), "latin1"); } catch { /* 없거나 못 읽으면 설정만 본다 */ }
  const have = new Set([...names(old.toString("latin1"), "profile[ \\t]+"), ...names(keys, "")]);
  const add = roles.filter((r) => typeof r?.scope === "string" && SCOPE.test(r.scope) && typeof r.region === "string" && REGION.test(r.region))
    .map((r) => ({ ...r, name: r.scope ? `lively-${r.scope}` : "lively" })).filter((r) => !have.has(r.name));
  if (!add.length || !PATH.test(helper)) return;
  const gap = !old.length ? "" : old.at(-1) === 10 ? "\n" : "\n\n";
  const text = add.map((r) => `[profile ${r.name}]\ncredential_process = node ${[helper, r.scope].join(" ").trim()}\nregion = ${r.region}\n`).join("\n");
  const next = `${real}.${randomUUID()}`;
  mkdirSync(dirname(real), { recursive: true, mode: 0o700 });
  try { writeFileSync(next, Buffer.concat([old, Buffer.from(gap + NOTE + text)]), { mode, flag: "wx" }); chmodSync(next, mode); renameSync(next, real); }
  catch (e) { rmSync(next, { force: true }); throw e; }
}

const direct = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (direct) {
  const fail = (why) => { process.stderr.write(`라이블리: ${why}\n`); process.exitCode = 1; };
  const scope = (process.argv[2] || "").trim();
  //  앱의 열쇠에는 앱에 허락한 것만 열린다. 여기서 이 홈의 열쇠로 물으면 그 울타리를 넘는다.
  if (process.env.LIVELY_APP_ID) fail("이 앱의 도구만 쓰는 대화에서는 회사 AWS 역할을 쓸 수 없습니다. 일반 세션에서 실행해 주세요.");
  else {
    //  역할을 맡는 왕복(STS)까지 기다린다.
    const r = await ask("/api/ui/me/aws-credentials", { duration_seconds: SECONDS, ...(scope ? { scope_key: scope } : {}) }, { fetch: entrypointHostEffects().fetch, timeoutMs: 12000 });
    if (typeof r.credential_process_json === "string") process.stdout.write(`${r.credential_process_json}\n`);
    else fail(`회사 AWS 역할의 자격을 받지 못했습니다. ${r.error || WHY[r.reason] || WHY.unavailable}`);
  }
}
