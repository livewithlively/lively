// MCP 수집 드라이버(#5999) — 게이트웨이가 대리하는 **벤더 원격 MCP 서버**(노션·리니어·깃랩 …)의 도구를 불러 자료를 모은다.
//
//  ── 왜 ──
//  벤더 MCP 연결(동적 등록 OAuth)은 구성원이 [연결] 두 번 누르면 끝나는 가장 쉬운 인증인데, 그 토큰은 벤더의 MCP 서버에서만
//  통해서(일반 API 에는 못 쓴다) 지금까지 «AI 도구 전용» 이었다. 수집에는 같은 앱을 한 번 더 연결해야 했다(라이블리 앱 · 개인 토큰).
//  이 드라이버는 그 MCP 토큰으로 **도구를 직접 불러**(모델 없이) 읽는다 — 구성원 AI 계정 수집(claude -p 가 도구를 부른다)에서
//  모델을 뺀 것과 같다. AI 토큰을 쓰지 않고 주기 제한도 없다.
//
//  ── 모양 ──
//  범용 HTTP 드라이버(http-driver.ts)와 같은 결이다 — 무엇을 부르고 결과를 어떻게 읽는지를 **설정(driver_config)** 으로 준다:
//   · list — 목록 도구 하나(인자 · 쪽 넘기기 · 항목 경로). 증분이면 인자에 {since} 를 쓴다.
//   · read — (선택) 항목마다 본문 도구를 한 번 더 부른다. 인자에 {item.<경로>} 로 목록 항목의 값을 넣는다.
//   · map  — 항목 → 자료 필드 매핑(mapping.ts — HTTP 드라이버와 같은 문법).
//  누구의 연결로 부르나: 수집기 설정의 token_source = member:<구성원 id>. 그 사람이 그 MCP 서버에 연결해 둔 토큰으로 돈다
//  (갱신은 게이트웨이의 대리 호출 경로가 한다 — mcp-proxy.callProxyTool).
//
//  ── 한계(정직하게) ──
//  · MCP 도구는 에이전트가 찾아보라고 만든 것이라 «이 시각 이후 바뀐 것» 조회가 없을 수 있다. 그런 서버는 증분이 안 되고
//    판마다 목록을 처음부터 훑는다(자료는 좌표로 합쳐져 행이 늘지는 않는다). 쪽 상한(maxPages)이 비용의 울타리다.
//  · 결과가 JSON 이 아니라 사람 읽는 글이면 itemsPath·map 으로 못 푼다 — 그 서버는 커스텀 파서(parser_script)가 필요하다.
//  · 벤더별 설정(어느 도구 · 어느 경로)은 그 서버의 실제 응답을 재서 정한다. 재지 않은 설정을 프리셋으로 굳히지 않는다.
import type { BackfillOpts, Connector, RawItem } from "../types.js";
import { extractAll, extractOne, asText, mapToRawItem, type FieldMap } from "./mapping.js";
import { runCustomParser } from "./parser-sandbox.js";
import { logger } from "../../log.js";

/** 한 번의 실행이 목록을 넘길 수 있는 쪽 수 상한 — 설정 실수로 끝없이 도는 것을 막는다. */
const MAX_PAGES = 500;
/** 한 번의 실행이 본문 도구를 부를 수 있는 횟수 상한. */
const MAX_READS = 5000;

export interface McpToolCall {
  /** 부를 도구 이름(상류 서버의 이름 그대로). */
  tool: string;
  /** 인자 — 문자열 값에 치환이 먹는다: {since} {cursor} {config.<key>} {item.<경로>}. 치환 결과가 빈 값이면 그 인자를 뺀다. */
  args?: Record<string, unknown>;
}
export interface McpDriverConfig {
  /** 게이트웨이가 대리하는 MCP 서버 이름(org_mcp_server · mode=proxy — 예 notion · linear · gitlab). */
  server: string;
  list: McpToolCall & {
    /** 결과에서 항목 목록을 집는 경로(예 "$.results" · "$.results[]" 둘 다 된다). 비우면 결과 자체가 배열이라고 본다. */
    itemsPath?: string;
    /** 다음 쪽 — 결과에서 다음 커서를 집는 경로. 값이 비면 끝. 인자에는 {cursor} 로 넣는다. */
    nextPath?: string;
    maxPages?: number;
  };
  /** (선택) 항목마다 본문을 읽는 도구. 결과는 항목의 `_read` 아래에 붙는다(map 에서 "$._read.…" 로 집는다). */
  read?: McpToolCall & { maxReads?: number };
  map?: FieldMap;
  itemType?: RawItem["type"];
  category?: string;
  /** 증분 — 켜면 인자의 {since} 에 마지막 관측 시각(ISO)이 들어간다. 꺼져 있으면 판마다 처음부터 훑는다. */
  incremental?: boolean;
  /** 커스텀 파서(선택) — 목록을 뽑은 뒤 · 매핑 전에 항목 배열을 다시 만든다(격리 자식 프로세스 — parser-sandbox.ts). */
  parserScript?: string;
}

export type McpCallFn = (server: string, tool: string, args: Record<string, unknown>, callerId: string | null)
  => Promise<{ content: unknown[]; isError: boolean }>;

/** (순수) 인자 치환 — 문자열 값의 {이름} 을 채운다. 통째로 치환 하나뿐인 값이 비면 그 키를 뺀다(빈 커서를 보내지 않게). */
export function fillArgs(
  args: Record<string, unknown> | undefined,
  vars: { since?: string; cursor?: string; item?: unknown },
  cfg: Record<string, string | undefined>,
): Record<string, unknown> {
  const sub = (key: string): string | undefined => {
    if (key === "since") return vars.since;
    if (key === "cursor") return vars.cursor;
    if (key.startsWith("config.")) return cfg[key.slice(7)];
    if (key.startsWith("item.")) return asText(extractOne(vars.item, `$.${key.slice(5)}`));
    return undefined;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const whole = /^\{([a-zA-Z0-9_.]+)\}$/.exec(v);
      if (whole) return sub(whole[1]);                      // 통째 치환 — 비면 undefined(키를 뺀다)
      return v.replace(/\{([a-zA-Z0-9_.]+)\}/g, (_m, k: string) => sub(k) ?? "");
    }
    if (Array.isArray(v)) return v.map(walk).filter((x) => x !== undefined);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        const y = walk(x);
        if (y !== undefined && y !== "") out[k] = y;
      }
      return out;
    }
    return v;
  };
  return (walk(args ?? {}) ?? {}) as Record<string, unknown>;
}

/**
 * (순수) MCP 도구 결과 → 값. 글 블록(type=text)을 이어 붙여 JSON 이면 그 값, 아니면 { text }.
 *  블록이 여럿이고 각각 JSON 이면 배열로 돌려준다(서버마다 항목을 블록 하나씩 주기도 한다).
 */
export function parseToolResult(content: readonly unknown[]): unknown {
  const texts = content
    .map((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text" ? (b as { text?: unknown }).text : undefined))
    .filter((t): t is string => typeof t === "string");
  if (!texts.length) return null;
  const tryJson = (s: string): { ok: true; v: unknown } | { ok: false } => {
    const t = s.trim();
    if (!t || !/^[[{"]/.test(t)) return { ok: false };
    try { return { ok: true, v: JSON.parse(t) }; } catch { return { ok: false }; }
  };
  if (texts.length === 1) { const one = tryJson(texts[0]); return one.ok ? one.v : { text: texts[0] }; }
  const each = texts.map(tryJson);
  if (each.every((e) => e.ok)) return each.map((e) => (e as { ok: true; v: unknown }).v);
  const joined = tryJson(texts.join(""));
  return joined.ok ? joined.v : { text: texts.join("\n") };
}

const errText = (content: readonly unknown[]): string =>
  content.map((b) => (b && typeof b === "object" ? String((b as { text?: unknown }).text ?? "") : "")).filter(Boolean).join(" ").slice(0, 500);

/** token_source = member:<id> → 그 구성원. 그 밖이면 null(이 드라이버는 구성원 연결로만 돈다). */
export function mcpCaller(settings: Record<string, string | undefined>): string | null {
  const ts = String(settings.token_source ?? "");
  return ts.startsWith("member:") && ts.length > "member:".length ? ts.slice("member:".length) : null;
}

async function defaultCall(server: string, tool: string, args: Record<string, unknown>, callerId: string | null) {
  //  동적 import — connectors 층이 mcp 층을 정적으로 물면 수집기 실행 프로세스가 게이트웨이 표면을 통째로 끌어온다.
  const { callProxyToolForCollect } = await import("../../mcp/mcp-proxy.js");
  return callProxyToolForCollect(server, tool, args, callerId);
}

export function makeMcpConnector(
  system: string, cfg: McpDriverConfig, settings: Record<string, string | undefined>, deps: { call?: McpCallFn } = {},
): Connector {
  const call = deps.call ?? defaultCall;
  const instance = settings.instance || undefined;
  const map = cfg.map ?? {};
  const maxPages = Math.min(MAX_PAGES, Math.max(1, Number(cfg.list?.maxPages ?? MAX_PAGES)));
  const maxReads = Math.min(MAX_READS, Math.max(1, Number(cfg.read?.maxReads ?? MAX_READS)));

  const invoke = async (c: McpToolCall, vars: { since?: string; cursor?: string; item?: unknown }, caller: string): Promise<unknown> => {
    let res: { content: unknown[]; isError: boolean };
    try { res = await call(cfg.server, c.tool, fillArgs(c.args, vars, settings), caller); }
    catch (e) {
      const msg = (e as Error)?.message ?? String(e);
      //  연결이 없거나 거절된 것은 «연결이 없습니다» 로 말한다 — 수집 단위 표가 이 수집기를 끊김으로 보고 다음 인증에 넘긴다
      //   (unit-plan.collectorAuthFailed).
      if (/OAuth 미연결|Unauthorized|\[HTTP 401\]|자격 없음/i.test(msg)) {
        throw new Error(`${caller} 의 ${cfg.server} MCP 연결이 없습니다 — [외부 앱 연결]에서 다시 연결하세요 (${msg.slice(0, 200)})`);
      }
      throw new Error(`${cfg.server} MCP ${c.tool} 호출 실패: ${msg.slice(0, 300)}`);
    }
    if (res.isError) {
      const body = errText(res.content);
      //  도구가 오류 답으로 인증 실패를 말하는 서버도 있다 — 던져진 예외와 같은 문장으로 맞춘다(끊김 판정).
      if (/\bunauthori[sz]ed\b|invalid[_ ]token|token (has )?expired|\b401\b/i.test(body)) {
        throw new Error(`${caller} 의 ${cfg.server} MCP 연결이 없습니다 — [외부 앱 연결]에서 다시 연결하세요 (${body.slice(0, 200)})`);
      }
      throw new Error(`${cfg.server} MCP ${c.tool} 오류: ${body || "(본문 없음)"}`);
    }
    return parseToolResult(res.content);
  };

  return {
    name: system,
    async *backfill(opts?: BackfillOpts): AsyncIterable<RawItem> {
      if (!cfg.server || !cfg.list?.tool) throw new Error(`MCP 수집 설정이 비었습니다 — server 와 list.tool 이 필요합니다(프리셋 '${system}')`);
      const caller = mcpCaller(settings);
      if (!caller) throw new Error(`${cfg.server} MCP 연결이 없습니다 — 수집기의 '토큰 출처' 를 member:<구성원 id> 로 지정하세요(그 사람의 MCP 연결로 읽습니다)`);
      const since = cfg.incremental && opts?.since ? opts.since : undefined;
      let cursor: string | undefined;
      let reads = 0, dropped = 0, total = 0;
      for (let page = 0; page < maxPages; page++) {
        const root = await invoke(cfg.list, { since, cursor }, caller);
        let rows = cfg.list.itemsPath ? extractAll(root, cfg.list.itemsPath) : (Array.isArray(root) ? root : root == null ? [] : [root]);
        //  경로가 배열 하나를 가리키면("$.results") 그 배열의 항목으로 푼다 — "$.results[]" 라고 적지 않아도 되게.
        if (rows.length === 1 && Array.isArray(rows[0])) rows = rows[0] as unknown[];
        if (cfg.parserScript) {
          const r = await runCustomParser(cfg.parserScript, rows);
          if (!r.ok) throw new Error(`커스텀 파서 실패 — ${r.error ?? "알 수 없는 오류"}`);
          rows = r.items;
        }
        for (const row of rows) {
          let item: unknown = row;
          if (cfg.read?.tool) {
            //  상한에 닿으면 **실패로 끝낸다**(리니어 커넥터의 한 실행 상한과 같은 규칙) — 조용히 멈추면 읽은 위치가 앞서 가
            //   못 읽은 항목(목록이 최신순이면 더 오래된 것)이 영영 빠진다. 받은 것은 적재되고 읽은 위치는 묶인다.
            if (reads >= maxReads) {
              throw new Error(`${cfg.server} MCP: 한 실행의 본문 읽기 상한(${maxReads}건)을 넘습니다 — 범위를 좁히거나 read.maxReads 를 올리세요`);
            }
            reads++;
            const detail = await invoke(cfg.read, { since, cursor, item: row }, caller);
            item = { ...(row && typeof row === "object" ? row as Record<string, unknown> : { value: row }), _read: detail };
          }
          const it = mapToRawItem(item, map, { system, instance, category: cfg.category, type: cfg.itemType });
          if (!it) { dropped++; continue; }
          total++;
          yield it;
        }
        const next = cfg.list.nextPath ? asText(extractOne(root, cfg.list.nextPath)) : undefined;
        if (!next || next === cursor) break;
        cursor = next;
      }
      if (dropped) logger.warn({ system, dropped, total }, "MCP 수집: 고유 id 를 못 집은 항목을 버렸다 — 매핑(map.external_id)을 확인하세요");
    },
  };
}
