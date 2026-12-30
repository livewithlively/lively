// 모델을 버전에 묶지 않는다(#6830) — 코드와 설정에는 버전을 뺀 이름(계열 — gpt-sol)을 적고, 실행할 때 그 자리의 AI 도구가 «지금 쓸 수 있다» 고 답한 목록에서 고른다.
//  까닭: 회사는 모델을 말없이 없앤다. OpenAI 가 2026-12-02 에 gpt-5.6-sol 을 빼자, 그 이름을 기본값으로 적어 둔 무인 작업이 모두 실패했다.
//  claude 는 별칭(sonnet)을 스스로 가장 새 버전으로 푼다. codex 에는 그런 이름이 없다(실측 2026-12-30, 0.180.0 — `--model gpt-sol` 은 «not supported» 로 끝난다).
//  ⚠ import 하지 않는다. 함수를 글로 바꿔(MODEL_LINE_JS) 샌드박스와 격리된 자리의 node 에서도 돌리기 때문이다. 함수 안에 이름 붙은 함수를 두지 않는 것도 같다(묶을 때 도우미 이름이 끼어든다).

/** 쓸 수 있는 모델을 찍는 명령. 여기 없는 도구는 적힌 이름을 그대로 쓴다. */
export const MODEL_LIST: Readonly<Record<string, readonly string[]>> = {
  codex: ["debug", "models"],   // 서버에 묻는다(0.9초). 닿지 못하면 도구에 든 목록을 준다
  antigravity: ["models"], grok: ["models"], opencode: ["models"],
};

/** 이름을 계열과 버전으로 가른다 — gpt-6.2-sol 은 gpt-sol 과 [6, 2]. 날짜(20250929)는 버전으로 보지 않는다. */
export function splitModel(name: string): { line: string; version: number[] } {
  const line: string[] = [], version: number[] = [];
  for (const part of name.split("-")) {
    if (/^v?\d{1,3}(\.\d+)*$/.test(part)) version.push(...part.replace("v", "").split(".").map(Number));
    else line.push(part);
  }
  return { line: line.join("-"), version };
}

/**
 * 쓸 모델 — 목록에 있으면 그대로, 없으면 같은 계열에서 버전이 가장 높은 것.
 *  같은 계열이 하나도 없으면 버전이 든 이름은 그대로 준다(도구가 까닭을 말한다). 계열 이름은 빈 글이다 — 모델을 정하지 않고 도구의 기본값으로 돈다.
 */
export function newestModel(want: string, names: readonly string[]): string {
  if (names.includes(want)) return want;
  const { line, version } = splitModel(want);
  let best = version.length ? want : "", top: number[] | null = null;
  for (const name of names) {
    const m = splitModel(name);
    if (m.line !== line) continue;
    let d = top ? 0 : 1;   // 숫자로 견준다(6.10 이 6.9 보다 높다). 없는 자리는 0 이고, 같으면 목록에서 앞선 것이다
    for (let i = 0; top && !d && i < Math.max(top.length, m.version.length); i++) d = (m.version[i] ?? 0) - (top[i] ?? 0);
    if (d > 0) { best = name; top = m.version; }
  }
  return best;
}

/**
 * 목록을 찍은 글에서 이름만 — 글이면 줄의 첫 낱말(앞의 * 나 - 는 뺀다)이고, codex 는 JSON 이다(숨긴 모델은 뺀다).
 *  쓰다 만 JSON 은 글로 읽지 않는다: 그 안의 설명에 적힌 이름을 고르게 된다.
 */
export function modelNames(out: string): string[] {
  const text = out.replace(/\x1b\[[\d;]*m/g, "").trim();
  if (text[0] !== "{") return [...text.matchAll(/^[ \t]*(?:[*-][ \t]+)?([a-z][\w.]*(?:[-/][\w.:]*\w)+)(?=\s|$)/gim)].map((m) => m[1]!);
  try {
    return (JSON.parse(text).models as Array<{ slug?: unknown; visibility?: unknown } | null>)
      .flatMap((m) => (m?.visibility === "list" && typeof m.slug === "string" && /^[a-z][\w./-]*$/i.test(m.slug) ? [m.slug] : []));
  } catch { return []; }
}

/** 그 자리의 도구에게 쓸 수 있는 모델을 묻는다. 도구가 없거나 답하지 않으면 빈 목록이다 — 묻는 일이 하려던 일을 막지 않는다. */
export function listModels(
  cp: Pick<typeof import("node:child_process"), "spawnSync">, bin: readonly string[], args: readonly string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): string[] {
  const r = cp.spawnSync(bin[0]!, [...bin.slice(1), ...args], { ...opts, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL", maxBuffer: 1 << 26, windowsHide: true });
  return r.status === 0 ? modelNames(r.stdout) : [];
}

/** 위의 함수를 다른 프로세스에 싣는 글 — 값이 { newestModel, listModels } 인 식이다. */
export const MODEL_LINE_JS = `(()=>{${splitModel};${modelNames};return{newestModel:${newestModel},listModels:${listModels}}})()`;
