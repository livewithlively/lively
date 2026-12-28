// #6706 — 세션이 도는 컴퓨터: 서버의 답을 고르는 창의 줄과 머리줄 아래 한 줄로 옮기는 표(web/v2/session-place.ts).
//
//  규칙 표:
//   · 줄(placeRows) — 지금 자리(고를 수 없음) → 바꿀 수 있는 컴퓨터 → 중앙 → 못 고르는 컴퓨터. 못 고르는 줄마다 까닭 한 마디.
//   · 한 줄(placeLine) — 바꾸는 중이거나 그 컴퓨터가 끊겼을 때만. [취소] 는 떠나기 전(reserved)에만, [중앙에서 이어가기] 는 쉬던 세션에만.
//   · 서버의 코드는 아는 것이든 모르는 것이든 화면에 글자 그대로 나오지 않는다.
//   · 이 화면의 «옮기기» 는 프로젝트 옮기기다 — 여기 말에는 쓰지 않는다. 노드 · 줄표 · 꺾쇠도 없다.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const P = await import(join(root, "public/app/v2/session-place.js"));
let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`ok  ${name}`); };
const eq = (got, want, name) => { assert.deepEqual(got, want, `${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); pass++; console.log(`ok  ${name}`); };

const CENTRAL = { kind: "central" }, MAC = { kind: "node", id: "n-mac" }, PC = { kind: "node", id: "n-pc" };
const choice = (place, name, o = {}) => ({ place, name, here: false, fit: true, why: null, os: "linux", isolated: false, cpus: 1024, memMb: 1048576, ...o });
const no = (why) => ({ fit: false, why });
const here = { here: true, fit: false, why: "here" };
const at = (place, name, o = {}) => ({ place, name, attempt: "a1", choices: [], move: null, last: null, guard: null, ...o });
const said = [];                                             // 화면에 나온 모든 글 — 끝에서 코드 · 금지 낱말을 한 번에 본다
const line = (v, soon) => { const l = P.placeLine(v, soon); if (l) said.push(l.head, l.text); return l; };
const rowsOf = (choices, o) => { const r = P.placeRows(at(CENTRAL, "중앙 컴퓨터", { choices, ...o })); said.push(...r.flatMap((x) => [x.name, x.tag])); return r; };

// ── A. 고르는 창의 줄 ─────────────────────────────────────────────────────
{
  const rows = rowsOf([choice(CENTRAL, "중앙 컴퓨터", here), choice({ kind: "node", id: "n-off" }, "옛 노트북", no("offline")), choice(MAC, "맥북"), choice(PC, "사무실 PC", { cpus: 8, memMb: 16384 })]);
  eq(rows.map((r) => [r.v, r.name, r.tag, r.ok, r.off]), [
    ["", "중앙 컴퓨터", "지금 이 세션이 있는 컴퓨터", false, true],
    ["n-mac", "🖥 맥북", "켜짐", true, false],
    ["n-pc", "🖥 사무실 PC", "CPU 8개 · 메모리 16GB", true, false],
    ["n-off", "🖥 옛 노트북", "꺼져 있음", false, true],
  ], "A1 지금 자리 → 바꿀 수 있는 컴퓨터 → 못 고르는 컴퓨터 · 잰 사양만 적는다");
}
{
  //  #6707 고객 컴퓨터의 격리 실행 — 쓰지 않아 꺼 둔 것은 고를 수 있고, 준비되지 않은 것은 까닭을 말한다.
  const guest = (id, why) => choice({ kind: "node", id }, "내 맥 (격리)", why ? no(why) : { asleep: true });
  eq(rowsOf([choice(CENTRAL, "중앙 컴퓨터", here), guest("g1"), guest("g2", "preparing"), guest("g3", "needs-consent"), guest("g4", "needs-reboot")]).slice(1).map((r) => [r.v, r.tag, r.ok]),
    [["g1", "쉬는 중 · 고르면 켜집니다", true], ["g2", "실행 공간 준비 중", false], ["g3", "실행 공간 준비 전", false], ["g4", "컴퓨터 다시 시작 필요", false]], "A1-2 격리 실행의 상태");
  //  켜는 동안의 줄 — 가는 쪽이든 떠나는 쪽이든 꺼져 있으면 켜야 한다. 켤 것이 없으면 줄이 없다.
  const view = (...choices) => ({ choices }), asleep = { asleep: true }, G = { kind: "node", id: "g1" };
  const wakes = (v, to) => { const l = P.wakeLine(v, to); if (l) said.push(l.head, l.text); return l?.text ?? null; };
  eq([wakes(view(choice(CENTRAL, "중앙 컴퓨터", here), choice(G, "내 맥 (격리)", asleep)), "g1"), wakes(view(choice(CENTRAL, "중앙 컴퓨터"), choice(G, "내 맥 (격리)", { ...here, ...asleep })), ""),
    wakes(view(choice(CENTRAL, "중앙 컴퓨터", here), choice(MAC, "맥북"), choice(G, "내 맥 (격리)", asleep)), MAC.id), wakes(null, "")],
  ["켜지는 대로 내 맥 (격리)에서 이어 갑니다.", "켜지는 대로 중앙 컴퓨터에서 이어 갑니다.", null, null], "A1-2 켜는 동안의 줄");
  eq(rowsOf([choice(CENTRAL, "중앙 컴퓨터", { fit: true, why: null }), choice({ kind: "node", id: "g1" }, "내 맥 (격리)", { ...here, asleep: true })])[0].tag, "지금 이 세션이 있는 컴퓨터 · 쉬는 중", "A1-2 꺼 둔 것을 끊겼다고 하지 않는다");
}
eq(rowsOf([choice(CENTRAL, "중앙 컴퓨터", no("compute")), choice(MAC, "맥북", here)]).at(-1).tag, "이번 주 컴퓨팅 크레딧 소진", "A1-3 새로 열 수 없는 중앙은 까닭을 말한다");
eq(rowsOf([choice(CENTRAL, "중앙 컴퓨터"), choice(PC, "사무실 PC"), choice(MAC, "맥북", here)]).map((r) => [r.v, r.tag]),
  [["n-mac", "지금 이 세션이 있는 컴퓨터"], ["n-pc", "켜짐"], ["", "서버"]], "A2 다른 컴퓨터에서 도는 세션 — 중앙은 다른 컴퓨터 다음");
eq(rowsOf([choice(MAC, "맥북", here)], { place: MAC, name: "맥북", guard: { automatic: true, overdue: true, waiting: null } })[0].tag,
  "지금 이 세션이 있는 컴퓨터 · 연결 끊김", "A3 지금 컴퓨터가 끊겼으면 그 사실도 적는다");
for (const [why, tag] of [
  ["offline", "꺼져 있음"], ["connecting", "연결 중"], ["update", "라이블리 앱 업데이트 필요"], ["harness", "이 AI 가 없음"], ["login", "AI 로그인 필요"],
  ["harness-unsupported", "이 AI 는 아직 지원하지 않음"], ["too-long", "대화가 너무 김"], ["cpus", "CPU 부족"], ["memory", "메모리 부족"], ["tools", "필요한 도구가 없음"],
  ["os", "운영체제가 다름"], ["not-isolated", "분리된 실행 공간이 없음"],
  ["brand-new-reason", "지금은 고를 수 없음"], ["constructor", "지금은 고를 수 없음"], [null, "지금은 고를 수 없음"],
]) {
  const r = rowsOf([choice(MAC, "맥북", no(why))])[0];
  ok(r.off && !r.ok && r.tag === tag, `A4 못 고르는 까닭 ${why} → ${r.tag}`);
}
eq(rowsOf([choice(MAC, "맥북", { memMb: 1536 }), choice(PC, "사무실 PC", { cpus: 4 })]).map((r) => r.tag), ["메모리 1.5GB", "CPU 4개"], "A5 하나만 쟀으면 그것만");
eq(rowsOf([choice(MAC, "laibeulliui-Macmini.local")])[0].name, "🖥 laibeulliui-Macmini", "A6 이름은 설정 창과 같은 자로 다듬는다");

// ── B. [바꾸기] 와 창 아래 글 ─────────────────────────────────────────────
const two = [choice(CENTRAL, "중앙 컴퓨터", here), choice(MAC, "맥북")];
const go = (o = {}) => ({ id: "m1", stage: "reserved", to: MAC, toName: "맥북", lost: false, since: 0, held: null, ...o });
eq([null, at(CENTRAL, "", { choices: two }), at(CENTRAL, "", { choices: [two[0]] }), at(CENTRAL, "", { choices: [two[0], choice(MAC, "맥북", no("offline"))] }), at(CENTRAL, "", { choices: two, move: go() })].map(P.canChangePlace),
  [false, true, false, true, false], "B1 다른 컴퓨터가 있을 때만 선다 · 꺼져 있어도 선다(왜 못 고르는지 말한다) · 바꾸는 중엔 안 선다");
{
  const lost = at(MAC, "맥북", { choices: [choice(MAC, "맥북", here), choice(CENTRAL, "중앙 컴퓨터")], guard: { automatic: true, overdue: true, waiting: "idle" } });
  const notes = [at(CENTRAL, "", { choices: two }), lost, at(CENTRAL, "", { choices: [two[0], choice(MAC, "맥북", no("offline"))] })].map(P.placeNote);
  said.push(...notes);
  const unsaved = (u, o = {}) => P.placeNote(at(MAC, "맥북", { choices: [choice(MAC, "맥북", here), choice(CENTRAL, "중앙 컴퓨터")], guard: { automatic: true, overdue: false, waiting: null, unsaved: u, ...o } })), noGit = { code: "files", detail: { code: "no-git" } };
  eq([unsaved(noGit), unsaved({ code: "too-long" }), unsaved({ code: "changed" }) === notes[0], unsaved(noGit, { overdue: true }) === notes[1]], [
    "지금 컴퓨터에 git이 없어 저장소를 옮길 수 없습니다. git을 설치하거나 분리된 공간에서 세션을 열어 주세요. 최근에 한 일은 중앙 컴퓨터에 저장되지 않아서, 지금 컴퓨터가 끊기면 이어갈 수 없습니다.",
    "대화가 너무 길어 컴퓨터를 바꿀 수 없습니다. 최근에 한 일은 중앙 컴퓨터에 저장되지 않아서, 지금 컴퓨터가 끊기면 이어갈 수 없습니다.", true, true], "B3 저장되지 않는 세션이면 까닭을 먼저 말한다 · 곧 풀릴 까닭이거나 이미 끊겼으면 평소의 글");
  said.push(unsaved(noGit), unsaved({ code: "side-files-too-large" }));
  ok(/함께 옮깁니다/.test(notes[0]) && /다르게 고친 파일은 덮어쓰지 않고 새 폴더에/.test(notes[0]) && /남습니다/.test(notes[0]) && /마지막으로 저장된 곳부터/.test(notes[1]) && /바꿀 수 있는 컴퓨터가 없습니다/.test(notes[2]), "B2 무엇이 함께 가고 무엇이 남나 · 끊긴 컴퓨터는 저장된 곳부터 · 고를 것이 없으면 그렇게");
}

// 떠나지 못하고 접힌 것 — 까닭과 다시 고르는 법을 말한다. 옮기는 중이면 그 줄이 먼저다.
{
  const failed = (detail) => ({ failed: { id: "m9", to: MAC, toName: "맥북", detail } }), text = (d) => { const l = P.foldedLine(at(CENTRAL, "", { choices: two, ...failed(d) })); said.push(l.head, l.text); return [l.head, l.text, l.act]; };
  const AGAIN = " 다시 고르면 처음부터 다시 옮깁니다.", files = (code, path, there) => ({ code: "files", detail: { code, ...(path ? { path } : {}) }, ...(there ? { there } : {}) });
  for (const [d, t] of [
    [{ code: "too-long" }, "대화가 너무 길어 저장할 수 없습니다."],
    [files("too-large"), "프로젝트 폴더가 너무 커서 컴퓨터를 바꿀 수 없습니다." + AGAIN],
    [{ code: "jobs", detail: { jobs: ["node dev.js"] } }, "AI가 켜 둔 작업(node dev.js)이 끝나지 않았습니다." + AGAIN],
    [{ code: "booked" }, "AI가 예약해 둔 일이 남아 있습니다." + AGAIN],
    [{ code: "expired" }, AGAIN.trim()],
    //  #6895 — 어느 컴퓨터에서 무엇이 안 됐는지 말한다. 더 해 보지 않으므로 «다시 시도하고 있다» 거나 «끝내면 이어 간다» 고 하지 않는다.
    [files("broken-repo", "app/api"), "app/api 저장소의 git 정보가 망가져 컴퓨터를 바꿀 수 없습니다. AI에게 이 저장소를 고쳐 달라고 해 주세요." + AGAIN],
    [files("git-failed", "app"), "app 저장소를 git으로 읽지 못했습니다." + AGAIN],
    [files("git-failed"), "프로젝트 폴더에 있는 저장소를 git으로 읽지 못했습니다." + AGAIN],
    [files("git-operation", "app"), "app 저장소에서 병합이나 리베이스를 하던 중입니다." + AGAIN],
    [files("changed-while-reading", "app"), "파일을 읽는 사이 내용이 바뀌어 보내지 못했습니다." + AGAIN],
    [files("network"), "프로젝트 폴더의 파일을 보내지 못했습니다." + AGAIN],
    [files("network", "", true), "맥북에서 파일을 받지 못했습니다." + AGAIN],
    [files("no-git", "", true), "맥북에 git이 없어 저장소를 옮길 수 없습니다. git을 설치하거나 분리된 공간에서 세션을 열어 주세요." + AGAIN],
    [{ code: "unreachable" }, "중앙 컴퓨터에서 응답이 없었습니다." + AGAIN],
    [{ code: "no-room", there: true }, "맥북에 메모리가 부족했습니다." + AGAIN],
  ]) eq(text(d), ["컴퓨터를 바꾸지 못했습니다.", t, "close"], `B3 떠나지 못하고 접힌 까닭 · ${d.detail?.code ?? d.code}${d.there ? " · 받는 쪽" : ""}`);
  eq(P.foldedLine(at(CENTRAL, "", { choices: two, failed: { id: "m9", respec: true, to: CENTRAL, toName: "", detail: { code: "jobs" } } })), { head: "사양을 바꾸지 못했습니다.", text: "AI가 켜 둔 작업이 끝나지 않았습니다. 다시 고르면 처음부터 다시 옮깁니다.", act: "close" }, "B3-1 사양을 바꾸지 못했다");
  eq([P.foldedLine(null), P.foldedLine(at(CENTRAL, "", { choices: two })), P.foldedLine(at(CENTRAL, "", { choices: two, move: go(), ...failed({}) }))], [null, null, null], "B3-2 평소와 옮기는 중에는 없다");
}

// ── C. 한 줄 — 떠나기 전 ─────────────────────────────────────────────────
eq([null, at(CENTRAL, "중앙 컴퓨터"), at(MAC, "맥북"), at(MAC, "맥북", { guard: { automatic: true, overdue: false, waiting: null } })].map((v) => line(v)), [null, null, null, null], "C1 평소엔 아무 줄도 없다");
const WAIT = "컴퓨터를 바꾸려고 기다리고 있습니다.", MOVE = "컴퓨터를 바꾸고 있습니다.";
const from = (o) => at(CENTRAL, "중앙 컴퓨터", { move: go(o) });
const BESIDE = " 맥북에 있는 것은 그대로 두고, 이 대화의 파일은 새 폴더에 저장할 수 있습니다.";
for (const [held, text] of [
  [null, "AI가 답을 마치면 맥북에서 이어 갑니다."],
  [{ code: "changed" }, "AI가 답을 마치면 맥북에서 이어 갑니다."],
  [{ code: "not-settled" }, "AI가 답을 마치면 맥북에서 이어 갑니다."],
  [{ code: "not-settled", detail: { code: "turn" } }, "AI가 답을 마치면 맥북에서 이어 갑니다."],
  [{ code: "not-settled", detail: { code: "effects" } }, "끝났는지 확인하지 못한 작업이 있습니다. AI가 답을 한 번 마치면 맥북에서 이어 갑니다."],
  [{ code: "jobs", detail: { jobs: ["/bin/zsh(pgid 900)", "node(pgid 12)", "node(pgid 13)", "sleep(pgid 5)"] } }, "AI가 켜 둔 작업(zsh, node 외 1개)이 끝나면 맥북에서 이어 갑니다."],
  [{ code: "jobs", detail: { jobs: ["npm run dev"] } }, "AI가 켜 둔 작업(npm run dev)이 끝나면 맥북에서 이어 갑니다."],
  [{ code: "jobs", detail: { jobs: [] } }, "AI가 켜 둔 작업이 끝나면 맥북에서 이어 갑니다."],
  [{ code: "jobs" }, "AI가 켜 둔 작업이 끝나면 맥북에서 이어 갑니다."],
  [{ code: "booked" }, "AI가 예약해 둔 일이 있습니다. 그 일을 마치거나 예약을 없애면 맥북에서 이어 갑니다."],
  [{ code: "unreachable" }, "지금은 중앙 컴퓨터에서 응답이 없습니다."],
  [{ code: "too-long" }, "대화가 너무 길어 컴퓨터를 바꿀 수 없습니다."],
  [{ code: "files", detail: { code: "network" } }, "프로젝트 폴더의 파일을 보내지 못해 다시 시도하고 있습니다."],
  [{ code: "files", detail: { code: "git-failed", path: "app" } }, "app 저장소를 git으로 읽지 못해 다시 시도하고 있습니다."],
  [{ code: "files", detail: { code: "changed-while-reading" } }, "파일을 읽는 사이 내용이 바뀌어 보내지 못해 다시 시도하고 있습니다."],
  [{ code: "files", detail: { code: "unsafe-path", path: "app/a:b.txt" } }, "다른 컴퓨터에서 만들 수 없는 이름의 파일이 있습니다: app/a:b.txt. 이름을 바꿔 주세요."],
  [{ code: "files", detail: { code: "timeout" }, there: true }, "맥북에서 파일을 받지 못해 다시 시도하고 있습니다."],
  [{ code: "files", detail: { code: "no-git" }, there: true }, "맥북에 git이 없어 저장소를 옮길 수 없습니다. git을 설치하거나 분리된 공간에서 세션을 열어 주세요."],
  [{ code: "destination", there: true }, "준비가 끝나면 맥북에서 이어 갑니다."],
  [{ code: "files", detail: { code: "too-large", path: "모델/data" } }, "모델/data 저장소가 너무 커서 컴퓨터를 바꿀 수 없습니다."],
  [{ code: "files", detail: { code: "too-large" } }, "프로젝트 폴더가 너무 커서 컴퓨터를 바꿀 수 없습니다."],
  [{ code: "files", detail: { code: "too-many-files" } }, "프로젝트 폴더에 파일이 너무 많아 컴퓨터를 바꿀 수 없습니다."],
  [{ code: "files", detail: { code: "git-operation" } }, "병합이나 리베이스를 하던 저장소가 있습니다. 그 일을 끝내면 이어 갑니다."],
  [{ code: "files", detail: { code: "conflict", conflicts: ["web/a.ts"] } }, "두 컴퓨터에서 다르게 바뀐 파일이 있습니다: web/a.ts."],
  [{ code: "file-conflict", detail: { conflicts: ["web/a.ts", "web/b.ts", "c.md", "d.md"] } }, "두 컴퓨터에서 다르게 바뀐 파일이 있습니다: web/a.ts, web/b.ts 외 2개."],
  [{ code: "log-mismatch", detail: "x" }, "준비가 끝나면 맥북에서 이어 갑니다."],
]) {
  const beside = held?.code === "file-conflict";
  eq(line(from({ held })), { head: WAIT, text: text + (beside ? BESIDE : ""), act: "cancel", ...(beside ? { beside: true } : {}) }, `C2 떠나기 전 · ${held ? held.code : "까닭 없음"} → ${text}`);
}
eq(line(from({ held: { code: "file-conflict", detail: { conflicts: ["a"] } }, beside: true })), { head: WAIT, text: "두 컴퓨터에서 다르게 바뀐 파일이 있습니다: a.", act: "cancel" }, "C3 새 폴더에 담기로 한 뒤에는 다시 묻지 않는다");

//  #6895 — 예약 단계라도 지금 컴퓨터의 입력을 막았으면 바꾸는 중이다. 떠나기 전이라 취소는 된다.
const THERE = " 지금 보낸 말도 거기서 답합니다.";
eq(line(from({ sealed: true })), { head: MOVE, text: "곧 맥북에서 이어 갑니다." + THERE, act: "cancel" }, "C4 입력을 막은 예약 → 기다린다고 하지 않는다 · 취소는 된다");
eq([undefined, true].map((there) => line(from({ sealed: true, held: { code: "files", detail: { code: "network" }, there } }))), ["프로젝트 폴더의 파일을 보내지 못해", "맥북에서 파일을 받지 못해"].map((t) => ({ head: MOVE, text: t + " 다시 시도하고 있습니다.", act: "cancel" })), "C4-1 막힌 까닭이 있으면 그것부터 말한다 · 어느 컴퓨터의 일인지 가른다");
eq(line(from({ sealed: true, held: { code: "changed" } })), { head: MOVE, text: "조금 더 걸리고 있습니다. 끝나면 맥북에서 이어 갑니다.", act: "cancel" }, "C4-3 입력을 막은 채 곧 다시 해 볼 까닭이면 답을 기다린다고 하지 않는다");
eq(line(from({ sealed: false })).head, WAIT, "C4-2 막지 않았으면 기다리는 것이다");
{
  const v = at(CENTRAL, "중앙 컴퓨터", { choices: two }), picked = (node) => { const l = P.pickedLine(v, node); if (l) said.push(l.head, l.text); return l; };
  eq([picked("n-mac"), picked("n-gone"), P.pickedLine(null, "")], [{ head: MOVE, text: "곧 맥북에서 이어 갑니다." + THERE, act: null }, null, null], "C5 막 골랐다 — 서버의 답이 오기 전에도 같은 말 · 모르는 컴퓨터면 없다");
  const bubble = (v) => { const t = P.movingSaid(v); said.push(t); return t; };
  eq([bubble(null), bubble(from({ sealed: true })), bubble(from({ to: CENTRAL, toName: "중앙 컴퓨터", stage: "starting" }))],
    ["컴퓨터를 바꾸고 있습니다. 끝나면 이 말을 전달합니다.", "컴퓨터를 바꾸고 있습니다. 끝나면 이 말을 전달합니다.", "세션을 다시 열고 있습니다. 열리면 이 말을 전달합니다."], "C6 그동안 보낸 말풍선 아래의 글");
}

// ── D. 한 줄 — 떠난 뒤 ───────────────────────────────────────────────────
const BACK = " 계속 안 되면 중앙 컴퓨터에서 이어 갑니다.";
for (const stage of ["fenced", "stopped", "starting", "later-stage"]) eq(line(from({ stage })), { head: MOVE, text: "곧 맥북에서 이어 갑니다." + THERE, act: null }, `D1 ${stage} — 이제 취소할 수 없다`);
for (const [held, text] of [
  [{ code: "file-conflict", detail: { code: "conflict", conflicts: ["web/a.ts", "web/b.ts", "c.md"] } }, "두 컴퓨터에서 다르게 바뀐 파일이 있습니다: web/a.ts, web/b.ts 외 1개." + BACK],
  [{ code: "files", detail: { code: "timeout" } }, "맥북에서 파일을 받지 못해 다시 시도하고 있습니다." + BACK],
  [{ code: "files", detail: { code: "repo-access", path: "app" } }, "app를 받을 git 권한이 없습니다. 프로필에서 git 계정을 연결해 주세요." + BACK],
  [{ code: "unreachable", detail: "ECONNRESET" }, "맥북에서 응답이 없어 다시 시도하고 있습니다." + BACK],
  [{ code: "no-room", detail: { reason: "node-memory" } }, "맥북에 메모리가 부족해 기다리고 있습니다." + BACK],
  ...["start-create", "start-transcript", "start-anything-new", "harness-exited", "place-transcript"].map((code) => [{ code, detail: "boom" }, "맥북에서 세션을 열지 못해 다시 시도하고 있습니다." + BACK]),
  [{ code: "side-missing", detail: { name: "x" } }, "조금 더 걸리고 있습니다. 끝나면 맥북에서 이어 갑니다."],
]) {
  const beside = held.code === "file-conflict";
  eq(line(from({ stage: "stopped", held })), { head: MOVE, text: text + (beside ? BESIDE : ""), act: null, ...(beside ? { beside: true } : {}) }, `D2 떠난 뒤 · ${held.code} → ${text}`);
}
eq(line(at(MAC, "맥북", { move: go({ stage: "starting", to: CENTRAL, toName: "중앙 컴퓨터", held: { code: "start-create" } }) })).text,
  "중앙 컴퓨터에서 세션을 열지 못해 다시 시도하고 있습니다. 계속 안 되면 원래 컴퓨터에서 이어 갑니다.", "D3 중앙으로 가다 막히면 돌아갈 곳은 원래 컴퓨터다");
eq([line(from({ to: CENTRAL, toName: "중앙 컴퓨터" })).head, line(from({ to: CENTRAL, toName: "중앙 컴퓨터", stage: "starting" })).head],
  ["세션을 다시 열려고 기다리고 있습니다.", "세션을 다시 열고 있습니다."], "D4 같은 컴퓨터에서 새로 여는 것을 컴퓨터를 바꾼다고 하지 않는다");
eq(line(from({ to: CENTRAL, toName: "중앙 컴퓨터", stage: "starting" })).text, "곧 중앙 컴퓨터에서 이어 갑니다. 지금 보낸 말은 다시 연 뒤에 답합니다.", "D4-1 그때 보낸 말도 다른 데서 답한다고 하지 않는다");
ok(line(from({ stage: "stopped", held: { code: "file-conflict", detail: { conflicts: ["a/".repeat(80) + "z.ts"] } } })).text.length < 200, "D5 아주 긴 경로는 줄인다");

// ── E. 한 줄 — 쓰던 컴퓨터가 끊겼다 ───────────────────────────────────────
const CUT = "맥북 연결이 끊겼습니다.";
const cut = (waiting, automatic = true) => at(MAC, "맥북", { guard: { automatic, overdue: true, waiting } });
for (const [v, text, act] of [
  [cut(null), "곧 중앙 컴퓨터에서 이어 갑니다.", null],
  [cut(null, false), "다시 연결되면 이어 갑니다.", null],
  [cut("idle"), "다시 연결되면 그대로 이어집니다.", "central"],
  [cut("unconfirmed"), "중앙 컴퓨터에 저장된 내용이 없어서, 다시 연결돼야 이어갈 수 있습니다.", null],
  [cut("behind"), "최근에 한 일은 중앙 컴퓨터에 저장되지 않았습니다. 다시 연결되면 그대로 이어집니다. 지금 이어 가면 저장된 곳부터 다시 합니다.", "central"],
  [cut("unavailable"), "지금은 중앙 컴퓨터에서 이어갈 수 없습니다. 다시 연결되면 그대로 이어집니다.", null],
  [cut("login"), "중앙 컴퓨터에 AI 로그인이 없어 이어가지 못합니다. 로그인하거나 다시 연결되면 이어집니다.", "central"],
  [cut("some-new-wait"), "다시 연결되면 이어 갑니다.", null],
]) eq(line(v), { head: CUT, text, act }, `E1 끊김 · ${v.guard.waiting}${v.guard.automatic ? "" : " · 자동 아님"} → ${text}`);
const lost = (o) => at(MAC, "맥북", { move: go({ lost: true, to: CENTRAL, toName: "중앙 컴퓨터", ...o }) });
eq(line(lost({})), { head: CUT, text: "중앙 컴퓨터에서 이어받고 있습니다.", act: null }, "E2 중앙이 이어받는 중 — 예약 단계여도 취소를 권하지 않는다");
//  #6909 — 컴퓨터는 붙어 있는데 세션만 멈춰 중앙이 이어받는다. 연결이 끊겼다고 말하면 거짓이다.
eq(line(lost({ up: true })).head, "맥북에서 세션이 멈췄습니다.", "E2-1 붙어 있는 컴퓨터를 끊겼다고 하지 않는다");
eq([[false, 0, 1], [true, 1000, 1000], [true, 1000, 1000 + P.OFF_QUIET_MS - 1], [true, 1000, 1000 + P.OFF_QUIET_MS]].map((a) => P.offSettled(...a)), [true, false, false, true], "E2-2 잠깐 끊긴 것은 말하지 않는다 · 처음부터 꺼져 있었으면 곧바로 말한다");
eq(["연결할 수 없음", "연결이 끊겼습니다. 다시 연결하는 중… (3회째)", "재연결 중…", "연결 확인 중…", "서버가 준비 중입니다. 준비되면 자동으로 연결됩니다", "이 세션이 있는 컴퓨터에 연결되지 않습니다. 다시 연결하는 중…"].map(P.phoneTermErr),
  ["연결할 수 없음", "연결 끊김 · 다시 연결 중", "다시 연결 중", "연결 확인 중…", "서버 준비 중", "연결 끊김 · 다시 연결 중"], "E2-3 폰 머리줄은 그만둔 재연결을 하는 중이라고 하지 않는다");
eq(line(lost({ stage: "starting", held: { code: "start-create" } })).text, "중앙 컴퓨터에서 세션을 열지 못해 다시 시도하고 있습니다.", "E3 이어받다 막혔다 — 끊긴 컴퓨터로 돌아간다고 말하지 않는다");
//  #6895 — 떠날 컴퓨터가 끊긴 채로 골랐다. 받을 컴퓨터 탓으로 읽히게 하지 않고, 언제 어디서부터 이어지는지 말한다.
for (const [guard, sealed, text] of [
  [{ automatic: true, overdue: false, waiting: null }, true, "잠시 뒤에도 연결되지 않으면 마지막으로 저장된 곳부터 사무실 PC에서 이어 갑니다." + THERE],
  [{ automatic: true, overdue: true, waiting: "idle" }, true, "잠시 뒤에도 연결되지 않으면 마지막으로 저장된 곳부터 사무실 PC에서 이어 갑니다." + THERE],
  [{ automatic: true, overdue: true, waiting: "behind" }, false, "최근에 한 일이 중앙 컴퓨터에 저장되지 않아서, 다시 연결되면 사무실 PC에서 이어 갑니다. 저장된 곳부터 바로 이어 가려면 취소한 뒤 다시 골라 주세요."],
  [{ automatic: true, overdue: true, waiting: "unconfirmed" }, false, "중앙 컴퓨터에 저장된 내용이 없어서, 다시 연결되면 사무실 PC에서 이어 갑니다."],
  [null, false, "다시 연결되면 사무실 PC에서 이어 갑니다."],
]) eq(line(at(MAC, "맥북", { guard, move: go({ to: PC, toName: "사무실 PC", held: { code: "cut-off" }, sealed }) })), { head: sealed ? MOVE : WAIT, text: CUT + " " + text, act: "cancel" }, `E4 끊긴 컴퓨터에서 골랐다 · ${guard ? guard.waiting ?? "곧 이어받는다" : "맡긴 임대 없음"}`);
eq(line(at(MAC, "맥북", { guard: { automatic: true, overdue: true, waiting: "idle" }, move: go({ lost: true, to: PC, toName: "사무실 PC" }) })).text, "사무실 PC에서 이어받고 있습니다.", "E5 고른 컴퓨터가 이어받는 중이다");
eq([cut(null), cut(null, false), cut("idle"), lost({}), at(CENTRAL, ""), null].map(P.takeoverDue), [true, false, false, false, false, false], "E6 곧 이어받나 — 까닭이 적혀 있지 않은 자동 복구만");

// ── F. 끝났을 때 · 자리 견주기 · 409 ─────────────────────────────────────
const done = (v, asked) => { const s = P.placeDone(v, asked); if (s) said.push(s); return s; };
const last = (from, fromName, lost = false) => ({ id: "m1", from, fromName, lost, at: 0 });
eq(done(at(MAC, "맥북", { last: last(CENTRAL, "중앙 컴퓨터") }), go()), "맥북에서 이어 갑니다.", "F1 고른 컴퓨터에서 떴다");
eq(done(at(CENTRAL, "중앙 컴퓨터", { last: last(MAC, "맥북", true) }), go({ lost: true, to: CENTRAL })), "맥북 연결이 끊겨 중앙 컴퓨터에서 이어 갑니다.", "F2 중앙이 이어받았다");
eq(done(at(CENTRAL, "중앙 컴퓨터", { last: { ...last(MAC, "맥북", true), up: true } }), go({ lost: true, to: CENTRAL })), "맥북에서 세션이 멈춰 중앙 컴퓨터에서 이어 갑니다.", "F2-1 붙어 있는 컴퓨터에서 멈춘 것");
eq(done(at(CENTRAL, "중앙 컴퓨터", { last: last(CENTRAL, "중앙 컴퓨터") }), go()), "맥북에서 열지 못해 중앙 컴퓨터에서 이어 갑니다.", "F3 고른 컴퓨터에서 못 열고 돌아왔다");
eq(done(at(CENTRAL, "중앙 컴퓨터", { last: last(CENTRAL, "중앙 컴퓨터") }), go({ to: CENTRAL })), "", "F4 같은 자리에서 새로 연 것뿐이면 알리지 않는다");
const boxes = [choice(CENTRAL, "중앙 컴퓨터"), choice(MAC, "맥북")];
eq([[at(CENTRAL, "", { choices: boxes }), ""], [at(MAC, "", { choices: boxes }), "n-mac"], [at(MAC, "", { choices: boxes }), ""], [at(CENTRAL, "", { choices: boxes }), "n-mac"], [at(CENTRAL, "", { choices: boxes }), "gateway-self"]].map(([v, row]) => P.placeElsewhere(v, row)),
  [false, false, true, true, false], "F5 행이 늦었을 때만 다른 자리 — 게이트웨이 박스가 노드로도 등록된 좌표는 같은 컴퓨터다");
const err = (status, body) => Object.assign(new Error("x"), { status, body });
eq([err(409, { moving: true }), err(409, { moving: "true" }), err(409, {}), err(500, { moving: true }), err(409, null), new Error("x"), null, "409"].map(P.moveInProgress),
  [true, false, false, false, false, false, false, false], "F6 «바꾸는 중» 은 서버가 참으로 말한 409 만이다");

// ── R. 등록 에이전트의 실행 ─────────────────────────────────────────────────
const runLine = (v) => { const l = P.runPlaceLine(v); said.push(l.text); return l; };
const going = (o = {}) => ({ id: "m1", stage: "reserved", to: CENTRAL, toName: "중앙 컴퓨터", lost: false, held: null, ...o });
eq(runLine(at(MAC, "맥북")), { text: "실행 중인 컴퓨터: 맥북", act: null }, "R1 옮기는 일이 없어도 지금 자리를 말한다");
eq(runLine(at(MAC, "맥북", { failed: { to: CENTRAL, toName: "중앙 컴퓨터", detail: { code: "root-repo" } } })).text, "실행 중인 컴퓨터: 맥북 · 작업 폴더 자체가 git 저장소라 컴퓨터를 바꿀 수 없습니다.", "R1b 접힌 까닭을 말한다");
eq(runLine(at(MAC, "맥북", { failed: { to: CENTRAL, toName: "중앙 컴퓨터", detail: { code: "처음 보는 코드" } } })).text, "실행 중인 컴퓨터: 맥북 · 작업 폴더의 파일을 보내지 못해 컴퓨터를 바꾸지 못했습니다.", "R1c 모르는 코드는 그대로 내보내지 않는다");
eq(runLine(at(MAC, "맥북", { guard: { automatic: true, overdue: false, waiting: null }, move: going({ held: { code: "cut-off" } }) })).text, "맥북 연결이 끊겼습니다. 잠시 뒤에도 연결되지 않으면 마지막으로 저장된 곳부터 중앙 컴퓨터에서 이어 갑니다." + THERE, "R1d 끊긴 컴퓨터의 실행을 도구가 끝나면 이어 간다고 하지 않는다");
eq(runLine(at(MAC, "맥북", { move: going() })), { text: "실행 중인 도구가 끝나면 중앙 컴퓨터에서 계속합니다.", act: "cancel" }, "R2 떠나기 전에는 취소할 수 있다");
eq(runLine(at(MAC, "맥북", { move: going({ held: { code: "unsaved" } }) })).text, "답을 받으면 중앙 컴퓨터에서 계속합니다.", "R3 답을 기다리는 실행은 답이 온 다음이다");
eq(runLine(at(MAC, "맥북", { move: going({ stage: "starting" }) })).act, null, "R4 떠난 다음에는 취소할 수 없다");
ok(/^맥북 연결이 끊겼습니다\. 중앙 컴퓨터/.test(runLine(at(MAC, "맥북", { move: going({ stage: "starting", lost: true }) })).text), "R5 끊겨서 이어받는 중이면 까닭을 먼저 말한다");
eq(P.placeRows(at(MAC, "맥북", { choices: [choice(MAC, "맥북", here), choice(CENTRAL, "중앙 컴퓨터", no("no-seat"))] }), "지금 도는 자리").map((r) => r.tag), ["지금 도는 자리", "에이전트를 실행할 수 없음"], "R6 고르는 창은 세션과 같다");

// ── G. 말 ─────────────────────────────────────────────────────────────────
const raw = said.filter((s) => /(^|[^\w.])(offline|connecting|update|harness|login|cpus|memory|tools|os|isolated|jobs|booked|sealed|changed|settled|files|conflict|unreachable|start|exited|transcript|idle|unconfirmed|unavailable|mismatch|missing|new|network|timeout|pgid)([^\w.]|$)/.test(s));
eq(raw, [], "G1 서버의 코드가 화면 글에 없다(모르는 코드도)");
eq(said.filter((s) => /옮기|옮겨|노드|게이트웨이|[«»—→]|undefined|null|NaN/.test(s)), [], "G2 옮기기 · 노드 · 게이트웨이 · 줄표 · 꺾쇠 없음");
ok(said.length > 80, "G3 위 두 줄이 실제로 글을 보았다");

console.log(`\n${pass} passed`);
