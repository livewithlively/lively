// http_proxy 도구 프리셋 검증 (#1655). 사양 = spec-1655 '도구 프리셋'.
//
//  이 테스트가 막는 것: 프리셋은 **손으로 쓴 데이터**라 오타가 조용히 프로덕션까지 간다. 특히 두 가지는
//  저장 시엔 아무 문제가 없다가 **호출 때마다** 죽는다:
//   ① 경로 자리표시 키가 input_schema 에 없거나 required 가 아님 → 매 호출 "경로 인자가 필요합니다"
//   ② url 호스트가 묶음 hosts 에 없음 → url_allowlist(deny-all 기본)에 못 올라가 전부 차단
//  그래서 '전 프리셋을 순회하며 자기검증을 태운다'가 이 파일의 본체다.
import assert from "node:assert/strict";
import {
  HTTP_TOOL_PRESETS, assertHttpToolPreset, httpToolPresetToInput, httpToolPresetHosts, httpToolViewFor,
  type HttpToolPresetGroup, type HttpToolPreset,
} from "./http-tool-presets.js";
import { urlTemplateKeys, urlPathTemplateKeys, buildProxyRequest } from "../../mcp/dynamic-tools.js";
import { channelToolKind } from "../channels/channel-guard.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };
const all: Array<[HttpToolPresetGroup, HttpToolPreset]> = HTTP_TOOL_PRESETS.flatMap((g) => g.tools.map((x) => [g, x] as [HttpToolPresetGroup, HttpToolPreset]));

t("프리셋이 비어 있지 않다(배선 단언 — 비면 아래 순회가 통째로 vacuous)", () => {
  assert.ok(all.length >= 8, `도구가 너무 적다(${all.length})`);
  assert.deepEqual(HTTP_TOOL_PRESETS.map((g) => g.key).sort(), ["clickup", "dropbox", "figma", "github", "gitlab", "google-calendar", "google-drive", "google-gmail", "onedrive", "outlook", "slack", "zotero"]);
});

t("전 프리셋이 자기검증을 통과한다(스키마 위생·scope·https·호스트·경로 인자)", () => {
  for (const [g, tool] of all) assertHttpToolPreset(g, tool);
});

t("도구 이름이 조직 안에서 유일하다", () => {
  const names = all.map(([, x]) => x.name);
  assert.equal(new Set(names).size, names.length, `이름 중복: ${names.filter((n, i) => names.indexOf(n) !== i)}`);
});

t("A 어댑터가 만드는 이름과 겹치지 않는다 — 전환기에 공존해야 한다", () => {
  // mcp-proxy 는 ext__<서버>__<툴> 로 등록한다. 그 네임스페이스를 쓰면 같은 이름이 두 번 등록될 수 있다.
  for (const [, tool] of all) assert.ok(!tool.name.startsWith("ext__"), `${tool.name} 이 프록시 네임스페이스를 침범한다`);
});

t("금고 슬롯이 A 어댑터와 같다 — 이미 연결한 멤버는 재로그인이 필요 없다", () => {
  const kinds = HTTP_TOOL_PRESETS.map((g) => g.auth_kind).sort();
  //  github·gitlab 은 OAuth 가 아니라 기존 **토큰 슬롯**(github_pat·gitlab_pat)을 쓴다 — 이미 토큰을 넣어 둔 사람이
  //  재입력 없이 즉시 도구를 얻는 게 이 묶음의 목적이라서다(#1881 G4). 나중에 OAuth 가 붙어도 같은 슬롯에 토큰 묶음을
  //  저장하면 oauth-proxy-auth 가 묶음/정적을 알아서 가른다.
  // figma 는 OAuth 가 아니라 PAT 슬롯(figma_token)이다 — A 어댑터에 대응 서버가 없으므로(레인 C) 승계할 연결도 없다.
  // microsoft_oauth(#4211) 는 A 어댑터가 없다 — 승계할 옛 연결이 없고 [Outlook 연결] 직결 슬롯 그대로다.
  // zotero_token 은 개인 API 키 슬롯이다 — Zotero 엔 원격 MCP 가 없어(A 어댑터 없음) 승계할 연결이 없다.
  // clickup_token(#6921) 도 개인 토큰 슬롯이다 — 수집이 쓰는 그 토큰이라 새로 넣을 것이 없다.
  assert.deepEqual(kinds, ["clickup_token", "dropbox_oauth", "figma_token", "github_pat", "gitlab_pat", "google_calendar_oauth", "google_drive_oauth", "google_gmail_oauth", "microsoft_oauth", "onedrive_oauth", "slack_oauth", "zotero_token"]);
  for (const [g] of all) assert.equal(httpToolPresetToInput(g, g.tools[0]).auth_scope_key, "", "scope_key 가 다르면 다른 금고 행을 본다");
});

t("메일·드라이브는 PII 스크럽이 켜져 있다", () => {
  for (const [g, tool] of all) {
    if (g.key === "google-drive" || g.key === "google-gmail" || ["outlook", "onedrive", "dropbox"].includes(g.key)) {
      assert.equal(tool.pii_scrub, true, `${tool.name} 의 pii_scrub 가 꺼져 있다 — 메일·드라이브는 PII 덩어리다`);
    }
  }
});

t("(#6921) 파일 앱 — 보낼 주소와 본문이 앱 규약 그대로다 · 검색어의 작은따옴표가 식을 깨지 않는다", () => {
  const build = (name: string, args: Record<string, unknown>) => {
    const [, tool] = all.find(([, x]) => x.name === name)!;
    const r = buildProxyRequest(tool.url, tool.method ?? "GET", args);
    return { url: r.url.toString(), body: r.body ? JSON.parse(r.body) as unknown : null };
  };
  assert.match(build("onedrive_search", { q: "o'brien 보고서" }).url, /\/me\/drive\/root\/search\(q='o''brien%20/);
  assert.match(build("onedrive_folder_list", { id: "root" }).url, /\/me\/drive\/items\/root\/children\?/);
  assert.deepEqual(build("dropbox_search", { query: "보고서" }), { url: "https://api.dropboxapi.com/2/files/search_v2", body: { query: "보고서" } });
  assert.deepEqual(build("dropbox_folder_list", { path: "", limit: 100 }).body, { path: "", limit: 100 });
});

t("전부 읽기 등급(L0)이고 호출 가능 scope 다", () => {
  for (const g of HTTP_TOOL_PRESETS) {
    assert.equal(g.level, "L0", `${g.key} 가 읽기 등급이 아니다`);
    assert.equal(g.scope, "items");
  }
});

t("슬랙(#1881): 발송 도구는 L2 로 심기고(per-user 필수·발송 fail-closed), 이름이 채널 정책 판정표와 맞는다", () => {
  const slack = HTTP_TOOL_PRESETS.find((g) => g.key === "slack")!;
  const byName = new Map(slack.tools.map((x) => [x.name, x] as const));
  for (const n of ["slack_send_message", "slack_schedule_message"]) {
    const tool = byName.get(n)!;
    const row = httpToolPresetToInput(slack, tool);
    assert.equal(row.level, "L2", `${n} 은 L2 여야 한다`);
    assert.equal(channelToolKind(n, row.level), "write", `${n} 이 정책에서 발송으로 안 잡힌다`);
  }
  for (const n of ["slack_search_channels", "slack_search_users", "slack_search_emojis"]) {
    const row = httpToolPresetToInput(slack, byName.get(n)!);
    assert.equal(channelToolKind(n, row.level), "meta", `${n} 은 메타(정책 밖)여야 한다`);
  }
  for (const n of ["slack_search_messages", "slack_read_channel", "slack_read_thread", "slack_read_file", "slack_read_message_emoji", "slack_list_channel_members"]) {
    const row = httpToolPresetToInput(slack, byName.get(n)!);
    assert.equal(row.level, "L0", `${n} 은 읽기 등급`);
    assert.equal(channelToolKind(n, row.level), "read", `${n} 은 열람(응답 필터 대상)`);
  }
  assert.ok(slack.hosts.includes("slack.com"));
  // 검색은 legacy search.messages 가 아니라 assistant.search.context 여야 한다(새 앱 토큰이 legacy 를 거부 — 2026-08-25 실측)
  const search = byName.get("slack_search_messages")!;
  assert.ok(search.url.endsWith("/assistant.search.context"), search.url);
  assert.equal(search.method, "POST");
});

t("인자 값은 감사로그에 남기지 않는다(#1082)", () => {
  for (const [g, tool] of all) assert.equal(httpToolPresetToInput(g, tool).log_args, false, `${tool.name} 이 인자 값을 남긴다`);
});

t("응답 크기 방어 — 목록 계열은 개수 상한이나 필드 제한을 URL 에 박아 둔다", () => {
  // 256KiB 상한이라 기본값 없이 내보내면 첫 호출부터 잘린다. input_schema 의 default 는 아무도 안 읽으므로 URL 에 있어야 한다.
  for (const [, tool] of all) {
    const q = new URL(tool.url.replace(/\{[A-Za-z_][A-Za-z0-9_]*\}/g, "x")).searchParams;
    // POST 도구(JSON body)는 URL query 와 body 를 섞으면 안 돼(slack invalid_args) 기본값을 URL 에 못 박는다 — GET 만 검사.
    const listish = /search|list|events/.test(tool.name) && (tool.method ?? "GET") === "GET";
    // 인자가 하나도 없는 도구(emoji.list 같은 고정 목록)는 쪽을 나눌 수 없어 예외 — 응답이 작은 것만 그렇게 둔다.
    const pageable = Object.keys((tool.input_schema.properties ?? {}) as object).length > 0;
    if (listish && pageable) {
      // 상류에 페이지 파라미터가 아예 없는 경우만 예외 — 침묵이 아니라 **사유를 적은 선언**이어야 통과한다(#1881 figma).
      if (tool.no_paging) {
        assert.ok(tool.no_paging.trim().length >= 20, `${tool.name} 의 no_paging 사유가 너무 짧다 — 왜 안전한지 적어야 한다`);
        continue;
      }
      // 상한을 뜻하는 파라미터 이름은 상류마다 다르다 — 구글 pageSize/maxResults·슬랙 limit/count·GitHub·GitLab per_page.
      //  가드가 보는 것은 '이름'이 아니라 '상한이 URL 에 박혀 있는가' 다.
      //  Microsoft Graph 는 OData 이름 `$top`(#4211 Outlook).
      const capped = ["pageSize", "maxResults", "fields", "limit", "count", "per_page", "$top"].some((k) => q.has(k));
      assert.ok(capped, `${tool.name} 에 개수·필드 상한이 없다`);
    }
  }
});

t("경로 자리표시가 있는 도구는 실제로 조립된다 — 인자를 주면 그 자리가 채워진다", () => {
  for (const [, tool] of all) {
    const keys = urlPathTemplateKeys(tool.url); // 쿼리 값 자리(#4211)는 경로에 안 들어간다 — 아래 Outlook 행이 따로 본다
    if (keys.length === 0) continue;
    const args = Object.fromEntries(keys.map((k) => [k, "ID-1"]));
    const { url } = buildProxyRequest(tool.url, tool.method ?? "GET", args);
    assert.ok(url.pathname.includes("ID-1"), `${tool.name}: 경로가 안 채워졌다(${url.pathname})`);
    assert.ok(!url.pathname.includes("{"), `${tool.name}: 자리표시가 남았다(${url.pathname})`);
    for (const k of keys) assert.equal(url.searchParams.get(k), null, `${tool.name}: 경로 키 ${k} 가 query 에도 실렸다`);
  }
});

t("URL 기본값은 인자가 덮어쓴다 — 안 주면 기본값이 산다", () => {
  const search = HTTP_TOOL_PRESETS.find((g) => g.key === "google-drive")!.tools.find((x) => x.name === "google_drive_search")!;
  assert.equal(buildProxyRequest(search.url, "GET", {}).url.searchParams.get("pageSize"), "20", "기본값이 사라졌다");
  assert.equal(buildProxyRequest(search.url, "GET", { pageSize: 3 }).url.searchParams.get("pageSize"), "3", "인자가 기본값을 못 덮었다");
});

t("허용 호스트 목록 — 이게 url_allowlist 에 들어가야 도구가 동작한다", () => {
  //  ⚠ 이 목록이 늘면 **매니지드 신규 테넌트의 url_allowlist 에도 함께 들어가야 한다** — 도구를 심어도 allowlist 가
  //   비어 있으면 전부 차단된다(슬랙 T10 #1993 이 잡은 함정). 여기 배열이 그 사실을 눈에 띄게 만드는 자리다.
  assert.deepEqual(httpToolPresetHosts(), ["api.clickup.com", "api.dropboxapi.com", "api.figma.com", "api.github.com", "api.zotero.org", "gitlab.com", "gmail.googleapis.com", "graph.microsoft.com", "slack.com", "www.googleapis.com"]);
});

t("자기검증이 실제로 잡는다 — 경로 인자가 required 가 아니면 거부", () => {
  const g = HTTP_TOOL_PRESETS[0];
  assert.throws(() => assertHttpToolPreset(g, {
    name: "x", title: "x", description: "x", pii_scrub: true,
    url: "https://www.googleapis.com/drive/v3/files/{fileId}",
    input_schema: { type: "object", properties: { fileId: { type: "string" } }, required: [] },
  }));
  assert.throws(() => assertHttpToolPreset(g, {
    name: "x", title: "x", description: "x", pii_scrub: true,
    url: "https://evil.example.com/x", input_schema: { type: "object", properties: {} },
  }), "묶음 hosts 밖 호스트를 통과시켰다");
  assert.throws(() => assertHttpToolPreset(g, {
    name: "x", title: "x", description: "x", pii_scrub: true,
    url: "http://www.googleapis.com/x", input_schema: { type: "object", properties: {} },
  }), "http 를 통과시켰다");
});

// ── #4211 Outlook(Microsoft Graph) — spec D 표 R1~R3 ─────────────────────────────────────────────────
const outlook = HTTP_TOOL_PRESETS.find((g) => g.key === "outlook")!;
const byOutlook = new Map(outlook.tools.map((x) => [x.name, x] as const));

t("R1 Outlook 묶음 — microsoft_oauth 슬롯·graph 호스트·전부 읽기(L0)·PII 스크럽", () => {
  assert.equal(outlook.auth_kind, "microsoft_oauth", "[Outlook 연결]이 저장하는 슬롯과 같아야 연결 즉시 도구가 돈다");
  assert.deepEqual(outlook.hosts, ["graph.microsoft.com"]);
  for (const tool of outlook.tools) {
    const row = httpToolPresetToInput(outlook, tool);
    assert.equal(row.level, "L0", `${tool.name} — 동의 범위가 읽기뿐인데 쓰기 등급이면 거짓말이다`);
    assert.equal(row.pii_scrub, true, `${tool.name} — 메일·일정은 PII 덩어리다`);
    assert.ok(tool.name.startsWith("outlook_"));
  }
  assert.deepEqual([...byOutlook.keys()].sort(), ["outlook_calendar_events", "outlook_mail_folders", "outlook_mail_list", "outlook_mail_message", "outlook_mail_search", "outlook_mail_thread"]);
});

t("R2 ★ 모든 인자가 URL 자리표시다 — 남는 인자가 있으면 URLSearchParams 가 쿼리를 다시 써 공백이 + 가 된다", () => {
  for (const tool of outlook.tools) {
    const props = Object.keys((tool.input_schema.properties ?? {}) as object).sort();
    assert.deepEqual([...urlTemplateKeys(tool.url)].sort(), props, `${tool.name}: 자리표시와 인자 목록이 다르다`);
    for (const k of props) assert.ok(/^[A-Za-z0-9_.-]{1,64}$/.test(k), `${tool.name}.${k} — 도구 인자 이름 규칙 밖(한 도구라도 어기면 세션 도구 전체가 거부된다)`);
  }
});

t("R3 조립 결과가 Graph 규칙에 맞는다 — $search 는 따옴표로 감싸고, 정렬은 같은 속성이 필터 앞에", () => {
  const u = (name: string, args: Record<string, unknown>): URL => buildProxyRequest(byOutlook.get(name)!.url, "GET", args).url;
  const s = u("outlook_mail_search", { q: "from:kim@contoso.com 견적" });
  assert.equal(s.searchParams.get("$search"), '"from:kim@contoso.com 견적"');
  assert.ok(!s.search.includes("+"), "공백이 + 로 나갔다");
  assert.ok(Number(s.searchParams.get("$top")) <= 50);
  assert.ok(!(s.searchParams.get("$select") ?? "").split(",").includes("body"), "목록에 본문을 실으면 256KiB 를 바로 넘는다");
  const l = u("outlook_mail_list", { folder: "inbox" });
  assert.equal(l.pathname, "/v1.0/me/mailFolders/inbox/messages");
  assert.equal(l.searchParams.get("$orderby"), "receivedDateTime desc");
  assert.equal(l.searchParams.get("$filter"), null, "$filter 없이 $orderby 만 — InefficientFilter 규칙 밖");
  const th = u("outlook_mail_thread", { conversationId: "AAQkAGI2=" });
  assert.equal(th.searchParams.get("$filter"), "conversationId eq 'AAQkAGI2='");
  assert.equal(th.searchParams.get("$orderby"), null, "conversationId 필터에 receivedDateTime 정렬을 붙이면 Graph 가 InefficientFilter 로 거부한다");
  const m = u("outlook_mail_message", { id: "AAk/+=" });
  assert.equal(m.pathname, "/v1.0/me/messages/AAk%2F%2B%3D", "id 의 / 가 경로를 쪼개면 다른 리소스를 때린다");
  assert.ok((m.searchParams.get("$select") ?? "").split(",").includes("body"));
  const c = u("outlook_calendar_events", { startDateTime: "2026-09-22T00:00:00+09:00", endDateTime: "2026-09-29T00:00:00+09:00" });
  assert.equal(c.pathname, "/v1.0/me/calendarView");
  assert.equal(c.searchParams.get("startDateTime"), "2026-09-22T00:00:00+09:00");
  assert.equal(c.searchParams.get("$orderby"), "start/dateTime");
  assert.equal(u("outlook_mail_folders", {}).pathname, "/v1.0/me/mailFolders");
});

// ── #6921 ClickUp ────────────────────────────────────────────────────────────────────────────
const clickup = HTTP_TOOL_PRESETS.find((g) => g.key === "clickup")!;
const cu = (name: string, args: Record<string, unknown>): URL => buildProxyRequest(clickup.tools.find((x) => x.name === name)!.url, "GET", args).url;

t("C1 ClickUp — 저장한 토큰 슬롯 · 전부 읽기 · 이름 접두 · 모든 인자가 URL 자리표시이거나 찾기 낱말이다", () => {
  assert.equal(clickup.auth_kind, "clickup_token");
  for (const tool of clickup.tools) {
    assert.equal(httpToolPresetToInput(clickup, tool).level, "L0", tool.name);
    assert.ok(tool.name.startsWith("clickup_"), "앱 이름 접두가 없으면 앱 상세와 개인 끄기가 이 도구를 못 찾는다");
    const props = Object.keys((tool.input_schema.properties ?? {}) as object).filter((k) => k !== tool.view?.search?.arg).sort();
    assert.deepEqual([...urlTemplateKeys(tool.url)].sort(), props, `${tool.name}: 자리표시와 인자가 다르다`);
  }
});

t("C2 ClickUp 조립 — 안 준 조건은 빠지고, 준 조건은 배열 이름([])으로 나간다", () => {
  const bare = cu("clickup_search_tasks", { teamId: "9018", page: 0 });
  assert.equal(bare.pathname, "/api/v2/team/9018/task");
  assert.equal(bare.searchParams.get("page"), "0");
  assert.equal(bare.searchParams.get("include_closed"), "true", "끝난 작업이 빠지면 «없다» 고 잘못 답한다");
  for (const k of ["space_ids[]", "list_ids[]", "assignees[]", "statuses[]"]) assert.equal(bare.searchParams.has(k), false, `${k} 가 빈 채로 나갔다`);
  const f = cu("clickup_search_tasks", { teamId: "9018", space_id: "7", status: "진행 중" });
  assert.deepEqual([f.searchParams.get("space_ids[]"), f.searchParams.get("statuses[]")], ["7", "진행 중"]);
  assert.equal(cu("clickup_get_task", { taskId: "abc" }).pathname, "/api/v2/task/abc");
});

t("C3 응답 추리기는 묶음의 주소 그대로인 도구에만 걸린다", () => {
  const tool = clickup.tools.find((x) => x.name === "clickup_search_tasks")!;
  assert.equal(httpToolViewFor(tool), tool.view);
  assert.equal(httpToolViewFor({ name: tool.name, url: "https://proxy.corp.example/x" }), null, "관리자가 주소를 바꾸면 응답 모양을 모른다");
  assert.equal(httpToolViewFor({ name: "clickup_get_task", url: clickup.tools.find((x) => x.name === "clickup_get_task")!.url }), null);
  assert.equal(httpToolViewFor({ name: "없는도구", url: tool.url }), null);
});

console.log(`\nhttp-tool-presets: ${pass} passed`);
