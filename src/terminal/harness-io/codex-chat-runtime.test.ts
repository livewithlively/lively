// codex 대화 런타임 계약 (#2055 P2) — 전송을 가짜로 갈아 끼워 **수명·경계·폴백**만 본다(프로세스 없음).
//  여기서 잡는 것: 세션당 1개 · 겹친 ensure 가 서버를 두 개 안 띄운다 · 멤버 경계 argv · 실패는 값으로(폴백 신호) ·
//  resume 실패를 새 스레드로 덮지 않는다 · release 는 프로세스를 내린다(락 반납).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  answerApproval, askApproval, CodexChatUnavailable, codexChatStatus, dropAllCodexChats, dropSession,
  ensureCodexChat, interruptCodexChat, managedAppServerEnv, onChatEvent, pendingApprovals, releaseCodexChat, sendCodexChat,
  sessionEnv,
} from "./codex-chat-runtime.js";
import type { AppServerTransport } from "./codex-app-server.js";
import { registerGatewayCapabilities } from "../../sessions/gateway-capabilities.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => {
  dropAllCodexChats();
  await fn(); pass++; console.log(`ok  ${name}`);
};

/** 서버 흉내 — initialize·thread/*·turn/* 에 즉답한다. 특정 메서드를 실패시킬 수 있다.
 *  turn/start 뒤에는 실제 서버처럼 **turn/started 알림**을 흘린다(런타임이 '도는 중'을 그걸로 안다). */
function fakeServer(o: { failOn?: string; failMessage?: string; closeOnSend?: boolean; noTurnNotify?: boolean } = {}) {
  const argvSeen: string[][] = [];
  const sentMethods: string[] = [];
  const threadConfigs: unknown[] = [];
  let closed = 0;
  const factory = (argv: string[]): AppServerTransport => {
    argvSeen.push(argv);
    let onLine: ((l: string) => void) | null = null;
    let onClose: ((r: string) => void) | null = null;
    return {
      send: (line) => {
        const m = JSON.parse(line);
        if (!m.method) return;
        sentMethods.push(m.method);
        if (m.method === "thread/start" || m.method === "thread/resume") threadConfigs.push(m.params.config);
        if (m.id === undefined) return;                       // 알림엔 답이 없다
        if (o.failOn && m.method === o.failOn) {
          setImmediate(() => onLine?.(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32600, message: o.failMessage ?? `${m.method} 거부` } })));
          return;
        }
        if (o.closeOnSend && m.method === "turn/start") { setImmediate(() => onClose?.("서버가 죽었다")); return; }
        const result =
          m.method === "thread/start" || m.method === "thread/resume" ? { thread: { id: m.params?.threadId ?? "T-new" } } :
          m.method === "turn/start" ? { turn: { id: "TU1" } } : {};
        setImmediate(() => {
          onLine?.(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
          // 실물과 같은 모양으로 — turn.id 가 있어야 멈춤·얹기가 성립한다(그 인자가 필수다).
          if (m.method === "turn/start" && !o.noTurnNotify) onLine?.(JSON.stringify({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "T-new", startedAtMs: 1, turn: { id: "TU1" } } }));
        });
      },
      onLine: (cb) => { onLine = cb; },
      onClose: (cb) => { onClose = cb; },
      close: () => { closed++; onClose?.("closed"); },
    };
  };
  return { factory, argvSeen, sentMethods, threadConfigs, closedCount: () => closed };
}

const base = (extra: Record<string, unknown> = {}) => ({ sessionId: "s1", cwd: "/work", osUser: null, ...extra }) as any;

await t("L1 ensure 는 세션당 서버 1개 — 두 번째는 재사용이다", async () => {
  const f = fakeServer();
  const a = await ensureCodexChat(base({ transportFactory: f.factory }));
  const b = await ensureCodexChat(base({ transportFactory: f.factory }));
  assert.equal(a.reused, false);
  assert.equal(b.reused, true);
  assert.equal(f.argvSeen.length, 1, "전송(=프로세스)은 한 번만 만들어져야 한다");
  assert.equal(a.threadId, b.threadId);
});

await t("★ L2 겹친 ensure 도 서버를 두 개 띄우지 않는다(둘째가 첫째의 writer 락에 걸린다)", async () => {
  const f = fakeServer();
  const [a, b] = await Promise.all([
    ensureCodexChat(base({ transportFactory: f.factory })),
    ensureCodexChat(base({ transportFactory: f.factory })),
  ]);
  assert.equal(f.argvSeen.length, 1);
  assert.equal(a.threadId, b.threadId);
});

await t("M1 전송 seam — 주입한 전송으로 붙고, 세션당 한 번만 만든다", async () => {
  const f = fakeServer();
  await ensureCodexChat(base({ osUser: "box_yoon", transportFactory: f.factory }));
  await ensureCodexChat(base({ osUser: "box_yoon", transportFactory: f.factory }));
  assert.equal(f.argvSeen.length, 1);
});

await t("N1 핸드셰이크·스레드 순서 — initialize → initialized → thread/start", async () => {
  const f = fakeServer();
  await ensureCodexChat(base({ transportFactory: f.factory }));
  assert.deepEqual(f.sentMethods.slice(0, 3), ["initialize", "initialized", "thread/start"]);
});

await t("N2 threadId 를 주면 resume 으로 이어 연다", async () => {
  const f = fakeServer();
  const r = await ensureCodexChat(base({ threadId: "T-old", transportFactory: f.factory }));
  assert.ok(f.sentMethods.includes("thread/resume"));
  assert.ok(!f.sentMethods.includes("thread/start"));
  assert.equal(r.threadId, "T-old");
});

await t("조직에서 개인 AI 커넥터를 막으면 app-server의 새 대화와 복원에 적용", async () => {
  registerGatewayCapabilities({ memberAiConnectorsPolicy: async () => "blocked" });
  try {
    const f = fakeServer();
    await ensureCodexChat(base({ transportFactory: f.factory }));
    await ensureCodexChat(base({ sessionId: "s-restored", threadId: "T-old", transportFactory: f.factory }));
    assert.deepEqual(f.threadConfigs, [{ "features.apps": false }, { "features.apps": false }]);
  } finally {
    registerGatewayCapabilities({ memberAiConnectorsPolicy: undefined });
  }
});

await t("★ N3 resume 이 거부되면(=TUI 가 쥐고 있다) 새 스레드로 덮지 않고 실패시킨다", async () => {
  const f = fakeServer({ failOn: "thread/resume" });
  await assert.rejects(
    ensureCodexChat(base({ threadId: "T-old", transportFactory: f.factory })),
    (e: unknown) => e instanceof CodexChatUnavailable && /thread\/resume 거부/.test((e as Error).message),
  );
  assert.ok(!f.sentMethods.includes("thread/start"), "새 대화를 몰래 파면 사람이 보던 대화와 달라진다");
  assert.equal(f.closedCount(), 1, "실패한 서버는 내린다(고아 프로세스 금지)");
  assert.equal(codexChatStatus("s1"), null);
});

// ── 이어 열기 실패의 두 갈래 (#2055 P3, 실측 2026-08-26 매니지드 e2e) ─────────────────────
//  같은 "resume 실패"라도 뜻이 정반대다:
//   · 남이 쥐고 있다 → 그 대화는 **살아 있다**. 새로 파면 사람이 보던 것과 다른 대화가 열린다.
//   · 파일이 비었다·없다 → 이어 붙일 대화가 애초에 없다. 여기서 막으면 그 세션은 **영영 아웃박스로만**
//     돌고 사람은 되돌릴 방법이 없다(실측: `rollout at …jsonl is empty` → 대화가 영영 안 열림).
//  이 갈림을 잘못 잡으면 한쪽은 대화 분열, 다른 쪽은 회복 불가다. 그래서 표로 못박는다.
await t("★ N4 대화 파일이 비었으면 새 대화로 시작한다 — 지킬 것이 없는데 막으면 회복이 안 된다", async () => {
  const f = fakeServer({ failOn: "thread/resume", failMessage: "rollout at /home/x/.codex/sessions/a.jsonl is empty" });
  const r = await ensureCodexChat(base({ threadId: "T-빈파일", transportFactory: f.factory }));
  assert.ok(f.sentMethods.includes("thread/start"), "새 대화를 연다");
  assert.equal(r.threadId, "T-new");
});

await t("★ N5 남이 쥐고 있으면 **여전히** 덮지 않는다 — 그 대화는 살아 있다", async () => {
  const f = fakeServer({ failOn: "thread/resume", failMessage: "thread-store conflict: T-old already has an active writer" });
  await assert.rejects(ensureCodexChat(base({ threadId: "T-old", transportFactory: f.factory })), CodexChatUnavailable);
  assert.ok(!f.sentMethods.includes("thread/start"), "새 대화를 몰래 파면 사람이 보던 대화와 달라진다");
});

await t("N6 모르는 실패는 보수적으로 — 덮지 않는다(좁게 잡는다)", async () => {
  const f = fakeServer({ failOn: "thread/resume", failMessage: "웬일인지 모르겠다" });
  await assert.rejects(ensureCodexChat(base({ threadId: "T-old", transportFactory: f.factory })), CodexChatUnavailable);
  assert.ok(!f.sentMethods.includes("thread/start"));
});

await t("O1 send 는 준비를 겸한다 — ensure 를 따로 안 불러도 된다", async () => {
  const f = fakeServer();
  const r = await sendCodexChat(base({ text: "안녕", transportFactory: f.factory }));
  assert.equal(r.threadId, "T-new");
  assert.ok(f.sentMethods.includes("turn/start"));
});

await t("O2 빈 메시지는 보내지 않는다", async () => {
  const f = fakeServer();
  await assert.rejects(sendCodexChat(base({ text: "   ", transportFactory: f.factory })), CodexChatUnavailable);
  assert.equal(f.argvSeen.length, 0, "빈 메시지로 프로세스를 띄우지 않는다");
});

await t("★ P1 보내는 중 서버가 죽으면 폴백 신호를 던지고 런타임을 버린다(다음 호출이 새로 띄운다)", async () => {
  const f = fakeServer({ closeOnSend: true });
  await assert.rejects(
    sendCodexChat(base({ text: "안녕", transportFactory: f.factory })),
    (e: unknown) => e instanceof CodexChatUnavailable && /서버가 죽었다/.test((e as Error).message),
  );
  assert.equal(codexChatStatus("s1"), null, "죽은 런타임은 남지 않는다");
  const f2 = fakeServer();
  await sendCodexChat(base({ text: "다시", transportFactory: f2.factory }));
  assert.equal(f2.argvSeen.length, 1, "다음 호출은 새로 띄운다");
});

await t("★ O3 도는 중에 온 말은 새 턴이 아니라 **얹는다**(turn/steer) — 두 턴이 겹치지 않게", async () => {
  const f = fakeServer();
  await sendCodexChat(base({ text: "먼저 이걸", transportFactory: f.factory }));
  await new Promise((r) => setImmediate(r));                 // turn/started 알림이 도착할 틈
  const r = await sendCodexChat(base({ text: "아, 그거 말고 이거요", transportFactory: f.factory }));
  assert.equal(r.steered, true, "화면이 '하던 작업에 얹었어요'로 말할 수 있어야 한다");
  assert.equal(f.sentMethods.filter((m) => m === "turn/start").length, 1, "새 턴을 또 열지 않는다");
  assert.ok(f.sentMethods.includes("turn/steer"));
});

await t("O4 턴이 끝난 뒤에 온 말은 새 턴이다(얹을 턴이 없다)", async () => {
  const f = fakeServer({ noTurnNotify: true });              // turn/started 가 안 오면 '도는 중'이 아니다
  await sendCodexChat(base({ text: "하나", transportFactory: f.factory }));
  const r = await sendCodexChat(base({ text: "둘", transportFactory: f.factory }));
  assert.equal(r.steered, undefined);
  assert.equal(f.sentMethods.filter((m) => m === "turn/start").length, 2);
  assert.ok(!f.sentMethods.includes("turn/steer"));
});

await t("★ O5 steer 를 못 쓰는 판이면 실패를 삼키지 않고 새 턴으로 보낸다(말이 사라지지 않는다)", async () => {
  const f = fakeServer({ failOn: "turn/steer" });
  await sendCodexChat(base({ text: "먼저", transportFactory: f.factory }));
  await new Promise((r) => setImmediate(r));
  const r = await sendCodexChat(base({ text: "덧붙임", transportFactory: f.factory }));
  assert.equal(r.steered, undefined);
  assert.equal(f.sentMethods.filter((m) => m === "turn/start").length, 2, "얹지 못했으면 새 턴으로라도 전한다");
});

await t("★ V5 alive 와 running 은 다르다 — 런타임이 있다고 '작업 중'이 아니다(조용한 세션이 영영 도는 것처럼 보인다)", async () => {
  const f = fakeServer({ noTurnNotify: true });
  await ensureCodexChat(base({ transportFactory: f.factory }));
  assert.equal(codexChatStatus("s1")?.alive, true);
  assert.equal(codexChatStatus("s1")?.running, false, "붙자마자 도는 중으로 보이면 입력칸까지 그 상태를 따라간다");
});

await t("★ V4 런타임이 사라지면 서 있던 승인도 거부로 닫는다 — 눌러도 아무 일 없는 버튼을 남기지 않는다", async () => {
  const f = fakeServer();
  await ensureCodexChat(base({ transportFactory: f.factory }));
  const decided: string[] = [];
  void askApproval("s1", "item/commandExecution/requestApproval", { command: "rm -rf /" }).then((d) => decided.push(d));
  await new Promise((r) => setImmediate(r));
  assert.equal(pendingApprovals("s1").length, 1);
  dropSession("s1");
  await new Promise((r) => setImmediate(r));
  assert.equal(pendingApprovals("s1").length, 0, "다음에 붙는 화면이 죽은 승인을 되살리면 안 된다");
  assert.deepEqual(decided, ["decline"], "주인이 없어진 약속은 허용이 아니라 거부로 닫는다");
});

await t("★ Q1 release 는 프로세스를 내려 스레드를 TUI 에 넘긴다 — 그 id 를 돌려준다", async () => {
  const f = fakeServer();
  await ensureCodexChat(base({ transportFactory: f.factory }));
  const r = releaseCodexChat("s1");
  assert.equal(r?.threadId, "T-new");
  assert.equal(f.closedCount(), 1, "unsubscribe 로는 락이 안 풀린다 — 프로세스를 내려야 한다");
  assert.equal(codexChatStatus("s1"), null);
  assert.equal(releaseCodexChat("s1"), null, "두 번 놓아도 안 터진다");
});

await t("Q2 interrupt 는 런타임이 없으면 조용히 false(호출자가 종전 Esc 경로로 간다)", async () => {
  assert.equal(await interruptCodexChat("없는세션"), false);
  const f = fakeServer();
  // ★ 도는 턴이 있어야 멈출 수 있다 — turn/interrupt 는 turnId 가 필수다(스키마). 턴 없이 부르면 false 다.
  await sendCodexChat(base({ text: "안녕", transportFactory: f.factory }));
  await new Promise((r) => setImmediate(r));                 // turn/started 알림이 도착할 틈
  assert.equal(await interruptCodexChat("s1"), true);
  assert.ok(f.sentMethods.includes("turn/interrupt"));
});

await t("★ Q2b 도는 턴이 없으면 멈춤은 false — 엉뚱한 턴을 끊지 않는다(호출자가 종전 경로로 간다)", async () => {
  const f = fakeServer({ noTurnNotify: true });
  await ensureCodexChat(base({ transportFactory: f.factory }));
  assert.equal(await interruptCodexChat("s1"), false);
  assert.ok(!f.sentMethods.includes("turn/interrupt"), "인자를 못 채운 요청은 아예 보내지 않는다");
});

await t("Q3 세션이 끝나면 런타임도 내려간다(고아 프로세스 방지)", async () => {
  const f = fakeServer();
  await ensureCodexChat(base({ transportFactory: f.factory }));
  dropSession("s1");
  assert.equal(f.closedCount(), 1);
  assert.equal(codexChatStatus("s1"), null);
});

// ── 승인 문구 계약 (#2055) — 실측 2026-08-26, dev 실서버 ────────────────────────────────
//  `item/commandExecution/requestApproval` 의 params 실물:
//    { threadId, turnId, itemId, startedAtMs, environmentId:"local",
//      reason: "요청하신 /tmp/x.txt 파일을 생성하도록 허용하시겠습니까?",
//      command: "/bin/zsh -lc 'echo hi > /tmp/x.txt'", cwd: "…" }
//  ★ codex 가 **이미 사람에게 물을 문장(reason)을 써서 보낸다.** 그걸 버리고 우리 문구로 덮으면
//   '왜 지금 묻는지'라는 유일한 단서를 잃는다 — 명령줄만으로는 그게 왜 에스컬레이션인지 안 보인다
//   (같은 echo 라도 쓰는 자리에 따라 갈린다). 이 표는 그 규율이 뒤집히지 않게 잡는다.
await t("★ V1 승인 제목은 codex 가 쓴 reason 그대로 — 우리 문구로 덮지 않는다", async () => {
  const f = fakeServer();
  const seen: any[] = [];
  const off = onChatEvent("s1", (e) => { if (e.kind === "approval") seen.push(e); });
  await ensureCodexChat(base({ transportFactory: f.factory }));
  void askApproval("s1", "item/commandExecution/requestApproval", {
    reason: "요청하신 /tmp/x.txt 파일을 생성하도록 허용하시겠습니까?",
    command: "/bin/zsh -lc 'echo hi > /tmp/x.txt'",
    cwd: "/work",
  });
  await new Promise((r) => setImmediate(r));
  off();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].title, "요청하신 /tmp/x.txt 파일을 생성하도록 허용하시겠습니까?");
  assert.match(seen[0].detail, /echo hi > \/tmp\/x\.txt/, "무엇을 실행하려는지 **원문 그대로**여야 한다");
  assert.match(seen[0].detail, /작업 폴더: \/work/, "어느 폴더에서 도는지도 판단 재료다");
  assert.equal(seen[0].kindHint, "command");
});

await t("V2 reason 이 없으면 그때만 우리 문구를 세운다(빈 제목 금지)", async () => {
  const f = fakeServer();
  const seen: any[] = [];
  const off = onChatEvent("s1", (e) => { if (e.kind === "approval") seen.push(e); });
  await ensureCodexChat(base({ transportFactory: f.factory }));
  void askApproval("s1", "item/applyPatchApproval", { changes: { "a.ts": "…" } });
  await new Promise((r) => setImmediate(r));
  off();
  assert.equal(seen[0].title, "파일을 고칠까요?");
  assert.equal(seen[0].kindHint, "patch");
});

await t("★ V3 답을 안 하면 그 승인은 계속 서 있다 — 화면이 새로 붙어도 되살아난다(새로고침 구멍 방지)", async () => {
  const f = fakeServer();
  await ensureCodexChat(base({ transportFactory: f.factory }));
  void askApproval("s1", "item/commandExecution/requestApproval", { command: "rm -rf /" });
  await new Promise((r) => setImmediate(r));
  const waiting = pendingApprovals("s1");
  assert.equal(waiting.length, 1, "대기 중 승인은 목록으로 남아야 한다");
  assert.ok(answerApproval("s1", waiting[0].id, "decline"));
  assert.equal(pendingApprovals("s1").length, 0);
  assert.equal(answerApproval("s1", waiting[0].id, "accept"), false, "같은 승인에 두 번 답해도 안 터진다");
});

/** 제품 소스 원문 — 이 저장소 관례대로 dist 경로를 src 로 되돌려 읽는다(ai-login.test.ts 와 같은 방식). */
const SRC = (): string => {
  const src = readFileSync(new URL("./codex-chat-runtime.ts", import.meta.url).pathname.replace("/dist/", "/src/"), "utf8");
  assert.ok(src.length > 2000, "제품 소스를 실제로 읽었다(vacuous test 방지)");
  return src;
};

// ── 격리 리눅스 배포(#524)의 실행 자리 — 소스 계약으로 잡는다 ────────────────────────────
//  왜 소스인가: 이 분기는 box_ OS 유저·sudoers·box-spawn 이 깔린 리눅스 박스에서만 실제로 돈다.
//   맥·CI 에서는 재현할 수 없는데, **틀렸을 때 증상이 조용하다** — 대화창이 비고(다른 홈의 rollout 을
//   찾는다) 격리가 뚫린다(에이전트가 게이트웨이 권한으로 돈다). 그래서 «어느 자리에서 띄우는가» 를
//   본문 계약으로 못박는다. lvly-cloud 의 중계 계약 테스트와 같은 처방이다.
await t("★ 격리 배포는 **TCP 를 안 쓴다** — loopback 포트는 uid 를 안 가려 같은 박스의 남이 붙을 수 있다", async () => {
  const src = SRC();
  const connect = src.slice(src.indexOf("async function connect("), src.indexOf("로컬(비격리·dev)"));
  const iso = connect.slice(connect.indexOf("if (o.osUser)"));
  assert.ok(iso.length > 200, "격리 분기를 못 잘랐다");
  assert.ok(!/127\.0\.0\.1|sessionPort|ws:\/\//.test(iso), "격리 분기에 포트·loopback 이 없다");
  assert.ok(iso.includes("sessionSockName"), "유닉스 소켓 경로를 쓴다");
});

await t("★ 격리 배포는 감독자·다리를 **멤버 자리에서** 돌린다 — 게이트웨이 uid 로 돌면 격리가 뚫린다", async () => {
  const src = SRC();
  const connect = src.slice(src.indexOf("async function connect("), src.indexOf("로컬(비격리·dev)"));
  const iso = connect.slice(connect.indexOf("if (o.osUser)"));
  assert.ok(iso.includes("memberWriteFile(o.osUser"), "감독자를 멤버 소유로 심는다");
  assert.ok(iso.includes("memberShOut(o.osUser"), "멤버 자리에서 띄운다");
  assert.ok(iso.includes("memberSpawnArgv(o.osUser"), "다리도 멤버 자리에서 돈다");
  assert.ok(!iso.includes("spawnDetachedLocal"), "게이트웨이 로컬 spawn 으로 새지 않는다");
});

await t("★ rolloutPath 는 stdout 을 받는 통로를 쓴다 — memberSh 는 void 라 **항상 빈 경로**가 된다", async () => {
  const src = SRC();
  const fn = src.slice(src.indexOf("export async function rolloutPath"));
  assert.ok(fn.includes("memberShOut(osUser"), "memberShOut 으로 읽는다");
  assert.ok(!/\bmemberSh\(/.test(fn), "memberSh( 를 쓰지 않는다(출력을 버리는 통로다)");
});

await t("#5648 매니지드 app-server 는 세션 컨테이너 안 SQLite 자리를 받는다 — tmux -e 는 이 exec 에 안 닿는다", () => {
  const env = managedAppServerEnv("box-x-1");
  assert.equal(env.CODEX_SQLITE_HOME, "/tmp/lively-codex-sqlite", "공유 홈(9p) 밖 — 컨테이너마다 따로인 자리");
  assert.equal(env.LIVELY_SESSION_ID, "box-x-1", "세션 신원은 그대로 싣는다");
  assert.equal(sessionEnv("box-x-1").CODEX_SQLITE_HOME, undefined, "공유 sessionEnv(격리·로컬 분기)는 무변경");
  const src = SRC();
  const managed = src.slice(src.indexOf("if (sessionExecConfigured()) {"), src.indexOf("if (o.osUser) {"));
  assert.ok(managed.includes("managedAppServerEnv(o.sessionId)"), "매니지드 분기가 그 env 로 app-server 를 띄운다");
});

dropAllCodexChats();
console.log(`\n${pass} passed`);
