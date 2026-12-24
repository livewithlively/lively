// 자료 미러의 «내용 변경» 판정 — 슬랙 메시지의 표기 차이만 있는 재수집은 변경으로 세지 않는다.
//  updated_at 은 증류 재판정 신호라, 수집 API 마다 다른 멘션·이스케이프 표기가 '변경'으로 세지면 이미 처리한 자료가 다시 처리된다.
//  관측: 가짜 client 로 upsert SQL(RETURNING id)의 13번째 파라미터(인덱스 12)를 읽는다.
//  실행: npm run build && node dist/v6/mirror/mirror-source-change-key.test.js  (DB 불요)
import test from "node:test";
import assert from "node:assert/strict";
import { historyBackfill, type SlackConversation } from "../../connectors/slack.js";
import type { RawItem } from "../../connectors/types.js";
import { mirrorSourceV6 } from "./mirror-source.js";

type Row = { title: string; body: string };

async function changedFlag(system: string, existing: Row | null, next: Row, type = "message"): Promise<boolean> {
  let flag: unknown;
  let upserts = 0;
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (/RETURNING id/.test(sql)) {
        upserts++;
        flag = params?.[12];
        return { rows: [{ id: 7 }] };
      }
      if (/SELECT\s+id,\s*title,\s*body_md\s+FROM\s+source/i.test(sql)) {
        return { rows: existing ? [{ id: 7, title: existing.title, body_md: existing.body }] : [] };
      }
      return { rows: [] };
    },
  };
  await mirrorSourceV6(client as never, {
    type,
    provenance: { category: "messenger", system, instance: "T1", external_id: "C1:1.0" },
    title: next.title,
    body: next.body,
  } as never, system, "C1:1.0");
  assert.equal(upserts, 1, "배선: upsert 가 한 번 나가야 한다");
  assert.equal(typeof flag, "boolean", `배선: 13번째 파라미터가 불리언이어야 한다 — ${String(flag)}`);
  return flag as boolean;
}

const BASE: Row = { title: "배포 공지", body: "오늘 배포합니다" };

test("S1 slack 표기 차이만 있으면 변경 아님 — 멘션·그룹·채널·이스케이프, 양방향", async () => {
  const pairs: Array<[string, string]> = [
    ["<@U123|alice> 확인 부탁", "<@U123> 확인 부탁"],
    ["<!subteam^S1|@dev> 공유", "<!subteam^S1> 공유"],
    ["<#C9|general> 에 올림", "<#C9> 에 올림"],
    ["A & B 비교 <b>", "A &amp; B 비교 &lt;b&gt;"],
    ["<https://example.com/?a=1&b=2|링크>", "<https://example.com/?a=1&amp;b=2|링크>"],
  ];
  for (const [a, b] of pairs) {
    for (const [oldText, newText] of [[a, b], [b, a]]) {
      assert.equal(
        await changedFlag("slack", { title: BASE.title, body: oldText }, { title: BASE.title, body: newText }),
        false,
        `본문 표기 차이가 변경으로 셈: ${oldText} → ${newText}`,
      );
    }
  }
});

test("S1 동일 글자 재수집은 변경 아님", async () => {
  assert.equal(await changedFlag("slack", BASE, { ...BASE }), false);
});

test("S2 slack 이어도 실제 글자가 바뀌면 변경 — 본문 단어·숫자·멘션 곁 문장", async () => {
  assert.equal(await changedFlag("slack", BASE, { title: BASE.title, body: "내일 배포합니다" }), true, "본문 단어");
  assert.equal(
    await changedFlag("slack", { title: BASE.title, body: "총 3건 처리" }, { title: BASE.title, body: "총 4건 처리" }),
    true,
    "숫자",
  );
  assert.equal(
    await changedFlag("slack", { title: BASE.title, body: "<@U123|alice> 확인 부탁" }, { title: BASE.title, body: "<@U123> 확인 완료" }),
    true,
    "멘션 표기 차이가 있어도 문장이 바뀜",
  );
});

test("S3 slack 링크 표시 문자열이 바뀌면 변경 — 링크 라벨은 접지 않는다", async () => {
  assert.equal(
    await changedFlag(
      "slack",
      { title: BASE.title, body: "<https://example.com/a|이전 문서>" },
      { title: BASE.title, body: "<https://example.com/a|새 문서>" },
    ),
    true,
  );
});

test("S4 slack 이 아닌 출처는 글자 그대로 비교 — & 대 &amp; 도 변경", async () => {
  assert.equal(
    await changedFlag("gmail", { title: BASE.title, body: "A & B" }, { title: BASE.title, body: "A &amp; B" }),
    true,
    "본문",
  );
  assert.equal(
    await changedFlag("gmail", { title: "A & B", body: BASE.body }, { title: "A &amp; B", body: BASE.body }),
    true,
    "제목",
  );
  assert.equal(
    await changedFlag("gmail", { title: BASE.title, body: "<@U123|alice> 안녕" }, { title: BASE.title, body: "<@U123> 안녕" }),
    true,
    "멘션 꼴도 접지 않음",
  );
  assert.equal(await changedFlag("gmail", BASE, { ...BASE }), false, "같은 글자는 변경 아님");
});

test("S5 기존 행이 없으면 새 자료라 변경", async () => {
  assert.equal(await changedFlag("slack", null, BASE), true);
  assert.equal(await changedFlag("gmail", null, BASE), true);
});

test("S6 표기 차이와 실제 문장 변경이 함께 있으면 변경", async () => {
  assert.equal(
    await changedFlag(
      "slack",
      { title: BASE.title, body: "<@U123|alice> A & B 는 오늘" },
      { title: BASE.title, body: "<@U123> A &amp; B 는 내일" },
    ),
    true,
  );
});

test("S7 slack 메시지 제목은 본문에서 잘라 만든 값이라 자른 자리만 다르면 변경 아님 — 첫 줄이 바뀌면 변경", async () => {
  // 슬랙 메시지 제목은 본문 첫 줄을 80자에서 자른 값(79자 + …)이다. 표기가 길면 같은 메시지가 더 앞에서 잘리거나 혼자만 잘린다.
  const derive = (s: string) => (s.length > 80 ? `${s.slice(0, 79)}…` : s);
  const pair = (oldBody: string, newBody: string) =>
    changedFlag("slack", { title: derive(oldBody), body: oldBody }, { title: derive(newBody), body: newBody });
  const tail = (n: number) => "가".repeat(n);
  assert.equal(await pair(`<@U123|alice-in-wonderland> ${tail(100)}`, `<@U123> ${tail(100)}`), false, "둘 다 잘림");
  assert.equal(await pair(`<@U123|alice-in-wonderland> ${tail(65)}`, `<@U123> ${tail(65)}`), false, "한쪽만 잘림");
  assert.equal(await pair(`${tail(70)} <@U123|alice> 확인`, `${tail(70)} <@U123> 확인`), false, "멘션 라벨 안에서 잘림");
  assert.equal(await pair(`${tail(74)} A &amp; B`, `${tail(74)} A & B`), false, "이스케이프 안에서 잘림");
  assert.equal(await pair(`<@U123> 가${tail(99)}`, `<@U123> 나${tail(99)}`), true, "첫 줄 앞부분이 실제로 바뀜");
});

test("S8 접지 않는 특수 토큰 — 채널 전체 알림과 메일 링크의 라벨", async () => {
  assert.equal(
    await changedFlag("slack", { title: BASE.title, body: "<!here> 공지" }, { title: BASE.title, body: "<!channel> 공지" }),
    true,
    "알림 대상이 바뀜",
  );
  assert.equal(
    await changedFlag(
      "slack",
      { title: BASE.title, body: "<mailto:a@example.com|담당 A>" },
      { title: BASE.title, body: "<mailto:a@example.com|담당 B>" },
    ),
    true,
    "메일 링크 라벨이 바뀜",
  );
});

test("S9 제목이 따로 있는 slack 파일(note)은 글자 그대로 비교 — 제목만·이스케이프도 변경", async () => {
  assert.equal(
    await changedFlag("slack", { title: "보고서…", body: "[BINARY] a.pdf" }, { title: "보고서 최종…", body: "[BINARY] a.pdf" }, "note"),
    true,
    "제목만",
  );
  assert.equal(
    await changedFlag("slack", { title: "a.txt", body: "A &amp; B" }, { title: "a.txt", body: "A & B" }, "note"),
    true,
    "본문 이스케이프",
  );
  assert.equal(
    await changedFlag("slack", { title: "a.txt", body: "<@U123|alice> 안녕" }, { title: "a.txt", body: "<@U123> 안녕" }, "note"),
    true,
    "멘션 꼴",
  );
});

//  내용을 뽑지 않은 슬랙 파일의 본문 — connectors/slack.ts buildBinaryStub 과 같은 모양. null 이면 그 칸이 없다.
interface Stub { name?: string; mime?: string; size?: number; url?: string | null; channel?: string | null; by?: string | null; guide?: string }
const stub = (o: Stub = {}): string => {
  const { name = "IR 덱 최종.pdf", mime = "application/pdf", size = 5953288, url = "https://acme.slack.com/files/U111/F1/ir.pdf", channel = "C1", by = "앨리스", guide = "바이너리 파일(내용 미추출)." } = o;
  return ["[BINARY]", `filename=${name}`, `mime=${mime}`, `size=${size}`, ...(url ? [`url=${url}`] : []), ...(channel ? [`channel=${channel}`] : []), ...(by ? [`uploader=${by}`] : [])].join(" ") + `\n${guide}`;
};
const file = (a: string, b: string, titles: [string, string] = ["IR 덱 최종.pdf", "IR 덱 최종.pdf"], system = "slack"): Promise<boolean> =>
  changedFlag(system, { title: titles[0], body: a }, { title: titles[1], body: b }, "note");

test("S10 내용을 뽑지 않은 slack 파일은 이름·종류·크기가 같으면 변경 아님 — 주소·채널·올린 사람은 읽은 계정에 따라 다르다", async () => {
  const same: Array<[string, string, string]> = [
    ["주소 속 계정 번호", stub(), stub({ url: "https://acme.slack.com/files/U222/F1/ir.pdf" })],
    ["채널", stub(), stub({ channel: "C2" })],
    ["올린 사람 이름", stub(), stub({ by: "Alice" })],
    ["한쪽만 올린 사람을 앎", stub(), stub({ by: null })],
    ["한쪽만 주소와 채널이 있음", stub(), stub({ url: null, channel: null })],
    ["안내 문장", stub(), stub({ guide: "내용을 뽑지 않은 파일입니다." })],
    ["이름에 url= 과 channel= 이 든 파일의 주소", stub({ name: "a url=b channel=c.pdf" }), stub({ name: "a url=b channel=c.pdf", url: "https://acme.slack.com/files/U222/F1/ir.pdf" })],
    ["주소도 채널도 올린 사람도 없는 껍데기의 안내 문장", stub({ url: null, channel: null, by: null }), stub({ url: null, channel: null, by: null, guide: "내용을 뽑지 않은 파일입니다." })],
  ];
  for (const [what, a, b] of same) {
    assert.notEqual(a, b, `배선: 두 본문이 같다 — ${what}`);
    assert.equal(await file(a, b), false, what);
    assert.equal(await file(b, a), false, `${what} (반대로)`);
  }
});

test("S11 slack 파일이 실제로 달라지면 변경 — 이름·종류·크기·제목, 뽑은 글, 다른 출처", async () => {
  assert.equal(await file(stub(), stub({ size: 5953289 })), true, "크기");
  assert.equal(await file(stub({ name: "a url=b channel=c.pdf" }), stub({ name: "a url=b channel=c.pdf", size: 5953289 })), true, "이름에 url= 과 channel= 이 든 파일의 크기");
  assert.equal(await file(stub(), stub({ name: "IR 덱 최종2.pdf" })), true, "이름");
  assert.equal(await file(stub(), stub({ mime: "image/png" })), true, "종류");
  assert.equal(await file(stub(), stub(), ["초안", "최종"]), true, "제목");
  assert.equal(await file(stub(), "매출 목표는 3억이다"), true, "껍데기에서 뽑은 글로");
  assert.equal(await file("매출 목표는 3억이다", stub()), true, "뽑은 글에서 껍데기로");
  assert.equal(await file("설정 url=https://a.example channel=C1", "설정 url=https://b.example channel=C1"), true, "뽑은 글 속의 url=");
  assert.equal(await file("첫 줄\n둘째 줄", "첫 줄\n고친 줄"), true, "뽑은 글의 둘째 줄");
  assert.equal(await file(stub(), stub({ url: "https://drive.example/other" }), undefined, "gdrive"), true, "slack 이 아닌 출처는 글자 그대로");
});

/** 이 계정으로 같은 채널의 파일을 읽는다. 슬랙은 파일 주소에 올린 사람(U1)이 아니라 요청한 계정의 번호를 넣는다. */
async function readFileAs(me: string, token: string, mode: "user" | "bot", size = 100): Promise<RawItem> {
  const channels: SlackConversation[] = [{ id: "C1", name: "공지" }];
  const answers: Record<string, unknown> = {
    "auth.test": { ok: true, team_id: "T1", url: "https://acme.slack.com/" },
    "users.list": { ok: true, members: [{ id: "U1", name: "alice", profile: { display_name: "앨리스" } }] },
    "conversations.list": { ok: true, channels }, "users.conversations": { ok: true, channels },
    "conversations.history": { ok: true, messages: [] },
    "files.list": { ok: true, paging: { pages: 1 }, files: [{ id: "F1", name: "ir.pdf", title: "IR 덱", filetype: "pdf", mimetype: "application/pdf", size, user: "U1", channels: ["C1"],
      created: 1790000000, permalink: `https://acme.slack.com/files/${me}/F1/ir.pdf` }] },
  };
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const method = new URL(input instanceof Request ? input.url : String(input)).pathname.replace(/^\/api\//, "");
    return new Response(JSON.stringify(answers[method] ?? { ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    for await (const it of historyBackfill(token, {}, undefined, mode)) if (it.provenance.external_id === "file:F1") return it;
  } finally { globalThis.fetch = real; }
  throw new Error("배선: 파일이 수집되지 않았다");
}

test("S12 계정이 다른 수집기 둘이 같은 slack 파일을 번갈아 읽어도 변경 아님 — 크기가 달라지면 변경", async () => {
  const byMember = await readFileAs("U222", "xoxp-test", "user"), byBot = await readFileAs("UBOT", "xoxb-test", "bot");
  assert.notEqual(byMember.body, byBot.body, "배선: 두 계정이 읽은 본문이 달라야 이 시험에 뜻이 있다");
  for (const [a, b] of [[byMember, byBot], [byBot, byMember]]) assert.equal(await file(a.body!, b.body!, [a.title!, b.title!]), false);
  const bigger = await readFileAs("UBOT", "xoxb-test", "bot", 101);
  assert.equal(await file(byMember.body!, bigger.body!, [byMember.title!, bigger.title!]), true, "크기가 달라지면 변경");
});
