// codex 훅 신뢰를 세션이 뜨기 **전에** 심는다 (#4135 후속) — 판정·조립은 codex-hook-trust.ts(순수), 여기는 배선.
//
//  ── 왜 세션 만들기 전인가 ──
//  «Hooks need review» 는 codex 가 **시작할 때** 띄운다. 세션 안에서 도는 훅으로는 그 창을 앞지를 수 없다
//  (그 창을 통과 못 하면 훅 자체가 안 돈다 — 닭과 달걀). 그래서 폴더 신뢰(ensureFolderTrusted)와 같은 자리,
//  같은 파일 접근 seam(TrustIo)으로 여기서 한다.
//
//  ── 왜 매번 안 묻나 ──
//  묻는 값은 app-server 한 번 띄우기다(실측 ~2초). 훅 묶음이 그대로면 답도 그대로이므로, 관리 블록의 지문을
//  `<CODEX_HOME>/.lively-hook-trust` 에 남기고 같으면 건너뛴다 — 킷이 훅을 바꾼 세션에서만 한 번 돈다.
//
//  ⚠ 비치명이다 — 실패해도 세션은 뜬다(그때는 종전대로 사람이 그 창에 답한다).
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import type { TrustIo } from "./harness-trust.js";
import { hookBlockFingerprint, planCodexHookTrustPatch, type CodexHookRow } from "./codex-hook-trust.js";

/** 지문 파일 — 이 묶음은 이미 물어봤다는 표식. 사람이 읽을 일이 없어 홈 아래 점 파일로 둔다. */
export const HOOK_TRUST_STAMP = ".lively-hook-trust";

/**
 * `hooks/list` 를 한 번 부르는 셸 한 줄 (순수) — app-server 는 **줄바꿈 구분 JSON**을 stdin 으로 받는다.
 *
 *  ⚠ `initialize` 뒤에 `initialized` 알림을 보내야 다른 메서드가 열린다(codex-app-server.ts 계약).
 *   그래서 한 번에 다 쏟지 않고 사이를 띄운다 — 그러지 않으면 아무 답도 안 온다(실측 2026-09-25).
 *  ⚠ 마지막 sleep 뒤 stdin 이 닫히면 서버가 끝난다(실측). 그래서 따로 죽일 필요가 없다.
 */
function messages() {
  const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "lively", title: "Lively", version: "1" } } });
  const ready = JSON.stringify({ jsonrpc: "2.0", method: "initialized", params: {} });
  const list = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "hooks/list", params: {} });
  return { init, ready, list };
}

// Windows에는 /bin/sh가 없다. 실제 세션과 같은 실행 파일로 초기화 응답 뒤에 목록을 요청한다.
export function nativeHooksList(codexHome: string, argv: string[]): Promise<string> {
  const { init, ready, list } = messages();
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { cwd: codexHome, windowsHide: true,
      env: { ...process.env, CODEX_HOME: codexHome }, stdio: ["pipe", "pipe", "ignore"] });
    let buffer = "", done = false;
    const finish = (s: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin.end();
      child.kill();
      resolve(s);
    };
    const timer = setTimeout(() => finish(""), 20_000);
    child.on("error", () => finish("")).on("close", () => finish(""));
    child.stdin.on("error", () => finish(""));
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      buffer += d;
      if (buffer.length > 8 * 1024 * 1024) return finish("");
      for (let i; !done && (i = buffer.indexOf("\n")) >= 0;) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m?.id === 1 && m.result) child.stdin.write(ready + "\n" + list + "\n");
        if (m?.id === 2) finish(line);
      }
    });
    child.stdin.write(init + "\n");
  });
}

export function hooksListCmd(codexHome: string, bin = "codex"): string {
  const { init, ready, list } = messages();
  const q = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;
  //  #5332 — 답을 기다리는 창을 3초 → 7초. 0.166.0 은 hooks/list 에 약 4.3초 걸려 답한다(실측) — 3초면 표준입력이 먼저 닫혀 서버가 답 없이
  //   끝나고, 빈손을 «물어봤다» 로 적어 «Hooks need review» 가 세션마다 돌아왔다. 이 조회는 훅 묶음이 바뀐 첫 세션에만 돈다(지문).
  return `(printf '%s\\n' ${q(init)}; sleep 1; printf '%s\\n%s\\n' ${q(ready)} ${q(list)}; sleep 7) | CODEX_HOME=${q(codexHome)} ${bin} app-server 2>/dev/null`;
}

/**
 * `hooks/list` 응답(줄바꿈 구분 JSON)에서 훅 줄만 추린다 (순수).
 *  모양(실측 0.157.0): `{"id":2,"result":{"data":[{"cwd":"…","hooks":[{key,currentHash,sourcePath,command,trustStatus,…}]}]}}`
 *  ⚠ 못 읽는 줄은 **조용히 버린다** — 서버는 알림(승인·상태)도 같은 통로로 흘린다.
 */
export function parseHooksList(stdout: string): CodexHookRow[] {
  const out: CodexHookRow[] = [];
  for (const line of String(stdout || "").split("\n")) {
    if (!line.trim()) continue;
    let m: any;
    try { m = JSON.parse(line); } catch { continue; }
    if (!m || m.id !== 2 || !m.result) continue;
    for (const g of Array.isArray(m.result.data) ? m.result.data : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        if (!h || typeof h.key !== "string") continue;
        out.push({
          key: String(h.key), currentHash: String(h.currentHash ?? ""), sourcePath: String(h.sourcePath ?? ""),
          command: String(h.command ?? ""), trustStatus: h.trustStatus ? String(h.trustStatus) : undefined,
        });
      }
    }
  }
  return out;
}

const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

/** #5332 — 빈손 조회를 다시 해 볼 횟수(같은 훅 묶음당). */
export const HOOK_TRUST_RETRIES = 3;
/** 표식 파일에서 이 지문의 재시도 횟수를 읽는다(순수) — `<지문> retry <n>` 이 아니면 0. */
export function hookTrustRetries(prev: string, fp: string): number {
  const m = /^(\S+) retry (\d+)\s*$/.exec(String(prev || "").trim());
  return m && m[1] === fp ? Number(m[2]) || 0 : 0;
}

/**
 * 우리가 심은 훅을 신뢰로 표시한다. **비치명** — 못 하면 false 를 돌려주고 세션은 그대로 뜬다.
 *
 * @param sh 그 멤버로 셸 한 줄을 돌려 stdout 을 주는 함수(격리면 중계, 아니면 로컬).
 * @returns 파일을 실제로 고쳤으면 true
 */
export async function ensureCodexHooksTrusted(o: {
  io: TrustIo; configFile: string; codexHome: string; sh: (cmd: string) => Promise<string>; bin?: string;
}): Promise<boolean> {
  try {
    const current = await o.io.read(o.configFile);
    if (!current || !current.trim()) return false;              // 설정이 아직 없다 — 심을 훅도 없다
    // 이전 파일 도우미에서 실패한 표식과 구별한다. 복원할 때 승인 표만 유실돼도 다시 확인한다.
    const fingerprint = (text: string) => sha(JSON.stringify(["v2", o.configFile, hookBlockFingerprint(text, sha),
      text.split(/\r?\n/).filter((l) => /^\s*(?:\[hooks\.state\.|trusted_hash\s*=)/.test(l))]));
    const fp = fingerprint(current);
    if (!/^\s*\[\[hooks\./m.test(current)) return false;                                      // 훅이 하나도 없다 — 물어볼 것이 없다
    const stamp = path.join(o.codexHome, HOOK_TRUST_STAMP);
    const prev = (await o.io.read(stamp).catch(() => null)) ?? "";
    if (prev.trim() === fp) return false;                       // 같은 묶음을 이미 물어봤다 — app-server 를 띄우지 않는다
    //  #5332 — 빈손(답이 없었다 — 시간 초과·서버 기동 실패)은 «물어봤다» 가 아니다. 지문 대신 재시도 표시를 남기고 다음 세션에서
    //   다시 묻는다 — 단 HOOK_TRUST_RETRIES 번까지(로그인 전 등 늘 빈손인 자리에서 세션마다 몇 초씩 물지 않게).
    const tried = hookTrustRetries(prev, fp);
    if (tried >= HOOK_TRUST_RETRIES) return false;
    const rows = parseHooksList(await o.sh(hooksListCmd(o.codexHome, o.bin)));
    if (!rows.length) { await o.io.write(stamp, `${fp} retry ${tried + 1}\n`); return false; }
    // 조회 중 다른 세션이 설정을 바꾸었으면 덮어쓰지 않는다. 설치기가 적은 관리 블록의 명령만 대상으로 한다.
    if (await o.io.read(o.configFile) !== current) return false;
    const block = /^# >>> lively-managed \(auto-generated by workflow-std\/adapters\/codex .*?>>>\r?\n([\s\S]*?)^# <<< lively-managed <<</m.exec(current)?.[1];
    const commands = new Set(block?.split(/\r?\n/).map((l) => l.trim()));
    const patch = planCodexHookTrustPatch(current, rows.filter((r) => commands.has("command = " + JSON.stringify(r.command))), o.configFile);
    if (patch.write) await o.io.write(o.configFile, patch.text);
    //  ⚠ 지문은 **물어본 사실**을 남기는 것이다 — 고칠 게 없었어도(이미 신뢰됨) 남긴다. 안 그러면 매번 다시 띄운다.
    await o.io.write(stamp, `${patch.write ? fingerprint(patch.text) : fp}\n`);
    return patch.write;
  } catch {
    return false;   // 신뢰를 못 심었다고 세션을 막지 않는다 — 그때는 종전대로 사람이 그 창에 답한다
  }
}
