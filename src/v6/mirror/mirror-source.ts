// 자료 미러(slack/gmail/discord message 등 → source) — #1313 R20 으로 connector-mirror.ts 에서 verbatim 이관.
import { dataStores } from "../../db/data-stores.js";
import type pg from "pg";
import { redactDeep, redactString } from "../../org/ingest/redact.js";
import { normalizeExternalInstance } from "../../org/ingest/external-identity.js";
import type { RawItem } from "../../items/store.js";
import { auditConnector, pgDeep, pgText } from "./mirror-common.js";
import { stampSourceAudience, stampSourceVisibility } from "../source-vis-policy.js";

/**
 * (#5999) 자료 미러 훅 — 단위 관리 수집기의 실행 프로세스(connectors/run-sync)가 건다. 수집기가 넣는 자료를 수집 단위에 잇고
 *  단위의 공개범위대로 여는 일을, 적재 경로(인입 정책 · 산출 정책 · 수집기 표식)를 그대로 둔 채 이 한 자리에서 한다.
 *  · before — 자료 행을 건드리기 **전**에 부른다(잠금 순서 단위 → 자료). 돌려준 값이 그대로 after 로 간다(null 이면 after 를 안 부른다).
 *  · after  — 자료가 들어간 뒤(같은 트랜잭션). 새 자료면 isInsert.
 *  ⚠ 프로세스 전역이다 — 장수 게이트웨이에서 걸지 마라(동시 요청이 서로의 훅을 덮는다). 수집기 실행은 프로세스가 따로다.
 */
export interface SourceMirrorHook {
  before(client: pg.PoolClient, it: RawItem, system: string): Promise<unknown>;
  after(client: pg.PoolClient, token: unknown, src: { id: number; isInsert: boolean }): Promise<void>;
}
let _hook: SourceMirrorHook | null = null;
export function setSourceMirrorHook(h: SourceMirrorHook | null): void { _hook = h; }

// system → source.kind 매핑(표준 kind 준수 — SOURCE_KINDS). 그 외는 'other'(raw 에 system 보존).
export function sourceKindOf(system: string): string {
  switch (system) {
    case "slack": return "slack";
    case "gmail": return "email";
    case "outlook": return "email";     // #4211 Outlook 메일 — Gmail 과 같은 자료 종류(메일 증류기·자료함 필터가 한 칸으로 본다)
    case "notion": return "notion_doc";
    case "clickup": return "clickup_doc";
    case "gdrive": return "drive_file"; // #541 Drive 파일 = raw 자료(source) → distill 대상
    case "discord": return "discord";   // #735 커넥터별 kind 충실화(종전 'other' 로 뭉뚱그려져 UI 필터 불가)
    case "local": return "local_file";  // #1881 내 컴퓨터 업로드(폴더·파일) — drive_file 과 섞이면 자료함 필터·증류기 match_kinds 가 갈린다
    case "figma": return "figma_comment"; // #1881 F5 디자인 코멘트 — 결정·피드백·QA 지적이 섞여 슬랙 메시지와 증류 기준이 다르다
    case "github": return "github_issue"; // #2247 이슈·PR 대화·릴리스 — 닫힘·머지가 결론 신호라 증류 기준이 따로 있다
    case "gitlab": return "gitlab_issue"; // #2247 이슈·MR 대화·릴리스 — GitHub 과 같은 증류기(issue-threads)가 잡는다
    case "linear": return "linear_issue"; // #2247 이슈·댓글·문서 — 같은 증류기(issue-threads)
    case "zotero": return "zotero_item";  // Zotero 논문 한 편(서지 + 주석 + 노트) · 독립 노트 — 증류 기준이 논문 단위라 따로 둔다
    case "database": return "database";   // #6921 표 구조와 고른 줄 — 증류 기준이 구조 문서 단위라 따로 둔다
    case "onedrive": return "onedrive_file";   // #6921 — 앱마다 종류를 둔다(자료함 필터 · 증류 업무의 match_kinds 가 앱별로 갈린다)
    case "dropbox": return "dropbox_file";     // #6921
    case "gcalendar": return "calendar_event"; // #6921 일정 하나
    default: return "other";
  }
}

// 슬랙 메시지는 수집 API 마다 같은 글을 다른 표기로 준다: search.messages 는 멘션에 표시 이름을 붙이고(`<@U123|이름>`)
//  링크 URL 의 & 를 그대로 두지만 conversations.history 는 `<@U123>`·`&amp;` 로 준다. 변경 판정에서만 이 차이를 접는다(저장값은 받은 그대로).
function slackMessageChangeKey(text: string): string {
  return text
    .replace(/<(@[^|>\s]*|#[^|>\s]*|!subteam\^[^|>\s]*)\|[^>]*>/g, "<$1>")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

// 내용을 뽑지 않은 슬랙 파일의 본문([BINARY] …, connectors/slack.ts buildBinaryStub)은 이름 · 종류 · 크기만 본다. 뒤에 적히는 주소 · 채널 · 올린 사람은
//  읽은 계정에 따라 다르다 — 슬랙은 파일 주소에 요청한 계정의 번호를 넣는다. 그대로 견주면 수집기 둘이 같은 파일을 읽을 때마다 «바뀐 것» 이 되어 증류가 끝없이 다시 판정한다(#6131).
function slackFileChangeKey(text: string): string {
  return text.startsWith("[BINARY]") ? text.split("\n", 1)[0].replace(/(?: url=\S+)?(?: channel=\S+)?(?: uploader=.*)?$/, "") : text;
}

// slack/gmail/discord message(및 미정제 raw) → source(자료) 멱등 upsert (#541). distill 이 여기서 지식을 증류(source→knowledge).
//  external 좌표(source_external_uidx) ON CONFLICT. 본문 실변경 시에만 audit(노이즈 게이트 — knowledge 미러와 동일).
//  🔴H1 redact — title/body/raw 평문 시크릿 마스킹. provenance=observed(외부 수집물). knowledge_search 에 자동 미포함(별 테이블).
export async function mirrorSourceV6(client: pg.PoolClient, it: RawItem, system: string, externalId: string,
  inserted?: (id: number) => void): Promise<boolean> {
  //  (#5999) 단위 관리 수집기의 실행이면 단위 행을 먼저 잡는다 — 자료 행보다 앞(잠금 순서 단위 → 자료).
  const hookToken = _hook ? await _hook.before(client, it, system) : null;
  const instance = normalizeExternalInstance(it.provenance.instance);
  const kind = sourceKindOf(system);
  //  pgText·pgDeep — Postgres 가 못 받는 글자(NUL·외톨이 서로게이트)를 걷는다(#5040, mirror-common).
  const title = it.title == null ? null : pgText(redactString(String(it.title)));
  const body = pgText(redactString(String(it.body ?? "")));
  const raw = it.raw == null ? null : pgDeep(redactDeep(it.raw));
  const author = `connector:${system}`;

  // #735 구조화 메타 보존 — 예전엔 message→source 미러가 it.fields·container_ref·actor 를 통째로 버려
  //  (knowledge 미러는 fields 를 보존하는데 source 미러만 누락) 채널명·작성자·스레드 같은 지식화 핵심 맥락이
  //  유실됐다. 여기서 커넥터가 채운 구조화 값을 source.fields(JSONB)에 접어 저장한다 — slack 특화가 아니라
  //  전 커넥터(gmail·notion·discord 등) 공통. body/title(raw 원문)은 건드리지 않는다.
  const baseFields = pgDeep(redactDeep(it.fields && typeof it.fields === "object" ? it.fields : {})) as Record<string, unknown>;
  const fields: Record<string, unknown> = { ...baseFields, _item_type: it.type };
  if (it.container_ref) fields.container_ref = it.container_ref;
  if (it.container_name) fields.container_name = pgText(redactString(String(it.container_name)));
  if (it.actor?.external_id) fields.author_external_id = it.actor.external_id;
  if (it.actor?.display_name) fields.author_name = pgText(redactString(String(it.actor.display_name)));
  if (it.actor?.email) fields.author_email = pgText(redactString(String(it.actor.email)));
  if (it.actor?.is_bot != null) fields.author_is_bot = it.actor.is_bot;

  // ── 감사 노이즈 게이트 — external 좌표로 기존 행을 읽어 본문/제목 비교. no-op 재싱크(last_synced_at-only)는 audit 생략. ──
  const prev = await client.query(
    `SELECT id, title, body_md FROM source WHERE external_system=$1 AND external_instance=$2 AND external_id=$3`,
    [system, instance, externalId],
  );
  const prevRow = prev.rows[0] as { id: number; title: string | null; body_md: string } | undefined;
  const isInsert = !prevRow;
  //  슬랙 메시지 제목은 본문 첫 줄을 잘라 만든 파생값이라(connectors/slack.ts deriveTitle · connector-parse.ts firstLineTitle)
  //   표기 길이에 따라 자른 자리만 달라진다 — 본문만 비교한다. 제목이 따로 있는 슬랙 파일(note)은 제목도 비교한다.
  const slackMessage = system === "slack" && it.type === "message";
  const keyOf = slackMessage ? slackMessageChangeKey : system === "slack" ? slackFileChangeKey : (text: string): string => text;
  const contentChanged = isInsert || (!slackMessage && (prevRow.title ?? null) !== (title ?? null)) || keyOf(prevRow.body_md ?? "") !== keyOf(body ?? "");

  const r = await dataStores.brain(client).query(
    `INSERT INTO source(
        kind, title, body_md, raw, fields, provenance,
        external_system, external_instance, external_id, external_url, parent_external_id,
        occurred_at, last_synced_at, author, updated_at, updated_by)
      VALUES($1,$2,$3,$4::jsonb,$11::jsonb,'observed',
             $5,$6,$7,$8,$12,
             $9, now(), $10, now(), $10)
     ON CONFLICT (tenant_id, external_system, external_instance, external_id) WHERE external_id IS NOT NULL
     DO UPDATE SET
        kind=EXCLUDED.kind, title=EXCLUDED.title, body_md=EXCLUDED.body_md, raw=EXCLUDED.raw,
        fields=EXCLUDED.fields, parent_external_id=EXCLUDED.parent_external_id,
        external_url=EXCLUDED.external_url, occurred_at=EXCLUDED.occurred_at,
        last_synced_at=now(),
        -- ⚠ updated_at 은 **내용이 바뀐 시각**이다 — "마지막 동기화 시각"은 last_synced_at 이 맡는다.
        --  무조건 now() 로 밀면 일일 full 스윕이 전 자료의 updated_at 을 갱신하고, 이걸 재판정 신호로 쓰는
        --  증류 인박스가 **매일 전량을 다시 증류한다**(#1289). 제목·본문이 실제로 달라졌을 때만 전진시킨다.
        updated_at=CASE WHEN $13::boolean THEN now() ELSE source.updated_at END,
        updated_by=EXCLUDED.updated_by
     RETURNING id`,
    [kind, title, body, raw == null ? null : JSON.stringify(raw),
     system, instance, externalId, it.provenance.external_url ?? null,
     it.occurred_at ?? null, author, JSON.stringify(fields), it.parent_external_id ?? null,
     contentChanged],
  );
  const id = (r.rows[0] as { id: number }).id;

  // 공개범위(#1291 v4) — 커넥터별 정책으로 **태어날 때** 정한다. 자료의 생산자는 사람이 아니라 커넥터라
  //  개별 잠금이 현실적이지 않다(슬랙만 1만건 규모). 채널 좌표는 fields 에 접힌 값을 그대로 쓴다.
  //  ⚠ INSERT 에만 — 재싱크마다 덮으면 사람이 손으로 조정한 공개범위가 매번 되돌아간다.
  if (isInsert) {
    await stampSourceVisibility(client, id, system,
      [it.container_ref, it.container_name, fields.container_ref as string, fields.container_name as string]);
    //  커넥터가 «이 사람 것»이라고 말한 자료(RawItem.audience)는 그 사람만 보게 — 정책 결과를 주인으로 바꿔 쓴다(stampSourceAudience).
    //   ⚠ 지금은 이 표시를 내는 커넥터가 없다(Zotero 개인 라이브러리는 #2202 에서 걷었다 — 연결 = 팀과 함께 쓰기).
    if (it.audience?.length) await stampSourceAudience(client, id, it.audience);
    inserted?.(Number(id));
  }
  //  (#5999) 단위에 잇고 단위의 공개범위대로 맞춘다 — 정책 도장 **뒤**라 단위 공개범위 ∩ 정책이 최종값이다.
  if (_hook && hookToken != null) await _hook.after(client, hookToken, { id, isInsert });

  if (contentChanged) {
    const beforeSnap = isInsert ? null : { id, title: prevRow!.title, body_md: prevRow!.body_md };
    const afterSnap = { id, kind, title, body_md: body, provenance: "observed", source: system, author };
    await auditConnector(client, "source", String(id), isInsert ? "insert" : "update", beforeSnap, afterSnap, author);
  }
  return true;
}
