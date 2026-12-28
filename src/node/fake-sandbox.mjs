// 시험 전용 — 중앙 샌드박스의 창구(op) 흉내(#6830). 유닛마다 상태를 지니고 진짜(lvly-cloud control/src/taskopexec.ts)와 같은 답을 한다. 판은 시험이 정한 글로 끝낸다.
//  진짜와 같은 것: 잘 끝나거나 멈춘 유닛은 사라지고 실패한 유닛은 비울 때까지 남는다 · 끝나면 종료 줄이 스트림에 붙는다 · 멈추라고 하면 종료 줄은 곧바로 붙지만 신호를 듣지 않는 것이 남으면 유닛은 강제로 끝날 때까지 «멈추는 중» 이고, 그 뒤 실패로 남는다 · 살아 있는 판은 치우지 않는다 · 유닛이 없는데 폴더가 있으면 잔재로 보고 새로 만든다.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const J = JSON.stringify;
export async function fakeSandbox({ sock, root }) {
  const units = new Map(), all = [], calls = [];
  const box = {
    /** 띄워 달라는 부탁에 — ok · busy · fail(거절) · drop(띄우고 답하지 않는다) · lost(띄우지도 답하지도 않는다). */
    mode: "ok",
    /** 띄우기가 아닌 부탁에 답하지 않는다. */
    deaf: false,
    /** 멈추라고 해도 유닛이 곧바로 사라지지 않는다(종료 줄은 적힌다) — die(u) 로 끝낸다. */
    slow: false,
    /** 거절할 때의 문장. */
    error: "유닛을 만들지 못했다",
    /** 부탁을 받고 띄우기 전에 · 띄운 뒤 답하기 전에 부른다. */
    before: null, onLaunch: null,
    calls, all,
    /** 그 위탁의 판들(띄운 차례). */
    of: (id) => all.filter((u) => u.task === Number(id)),
    last: (id) => box.of(id).at(-1),
    did: (what, u) => calls.filter((c) => c.op === what && (!u || c.unit === u.unit)),
    /** 남아 있는 유닛 — 살아 있거나, 실패한 채 비워지지 않았다. */
    left: () => [...units.keys()],
    say: (u, ...lines) => { if (fs.existsSync(u.dir)) fs.appendFileSync(path.join(u.dir, "stream.jsonl"), lines.map((x) => `${J(x)}\n`).join("")); },
    /** 판이 스스로 끝난다. at = 끝난 때(ms) · ret = 갱신한 로그인 파일 · result = systemd 의 판정. */
    exit: (u, lines = [], { code = 0, ret = null, err = "", at = null, result = code === 0 ? "success" : "exit-code" } = {}) => {
      box.say(u, ...lines); if (ret) fs.writeFileSync(path.join(u.dir, "ret"), ret); if (err) fs.writeFileSync(path.join(u.dir, "stderr.log"), err);
      gone(u, { exit_code: "exited", exit_status: String(code), result }, at); if (result !== "success") { u.state = "failed"; units.set(u.unit, u); }
    },
    /** 멈추라는 신호에 끝난다. 신호를 듣지 않아 멈추는 중이던 것은 강제로 끝나 실패로 남는다. */
    die: (u) => { if (u.state === "deactivating") u.state = "failed"; else gone(u, KILLED); },
    /** 종료 줄도 없이 사라진다(박스가 다시 떴다). */
    vanish: (u) => { u.state = null; units.delete(u.unit); },
    close: () => new Promise((ok) => srv.close(ok)),
  };
  const KILLED = { exit_code: "killed", exit_status: "TERM", result: "success" }, ended = (u, end) => box.say(u, { type: "lvly_task_end", nonce: u.nonce, ...end });
  const gone = (u, end, at = null) => { ended(u, end); if (at) fs.utimesSync(path.join(u.dir, "stream.jsonl"), new Date(at), new Date(at)); u.state = null; units.delete(u.unit); };
  const launch = (h, body) => {
    const unit = `lvly-task-${h.slug}-${h.task_id}-a${h.attempt}`, was = units.get(unit);
    if (was) return { ok: false, code: "exists", error: `이미 올라 있는 판이다: ${unit}`, unit, state: was.state, result: "" };
    let i = 0; const files = {}, creds = {}; for (const [to, list] of [[files, h.files], [creds, h.creds]]) for (const f of list) { to[f.name] = body.subarray(i, i + f.size).toString(); i += f.size; }
    const base = path.join(root, h.slug, `${h.task_id}-a${h.attempt}`), dir = path.join(base, "out"); fs.rmSync(base, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "meta.json"), J({ nonce: h.nonce })); fs.writeFileSync(path.join(dir, "stream.jsonl"), ""); fs.writeFileSync(path.join(dir, "stderr.log"), "");
    const u = { unit, task: Number(h.task_id), attempt: h.attempt, base, dir, nonce: h.nonce, harness: h.harness, env: h.env, limits: h.limits, files, creds, state: "active" }; units.set(unit, u); all.push(u);
    return { ok: true, unit, task_dir: base };
  };
  const reply = async (h, body) => {
    calls.push(h);
    if (h.op === "launch") {
      if (box.mode === "busy") return { ok: false, code: "busy", error: "context 판이 가득 찼다(4/4)" };
      if (box.mode === "fail") return { ok: false, code: "spawn_failed", error: box.error };
      if (box.mode === "lost") return null;
      await box.before?.(h);
      const r = launch(h, body); if (r.ok) await box.onLaunch?.(all.at(-1)); return box.mode === "drop" ? null : r;
    }
    if (box.deaf) return null;
    const u = units.get(h.unit);
    if (h.op === "status") return { ok: true, load: u ? "loaded" : "not-found", active: u?.state ?? "inactive", result: u?.state === "failed" ? "exit-code" : "success", exec_code: u?.state === "failed" ? "1" : "0", exec_status: u?.state === "failed" ? "1" : "0" };
    if (h.op === "stop") { if (!u) return { ok: true, unit: h.unit, already_gone: true }; if (u.state === "active" && !box.slow) box.die(u); else if (u.state === "active") { u.state = "deactivating"; ended(u, KILLED); } return { ok: true, unit: h.unit }; }
    if (h.op === "reap") { if (u && u.state !== "failed") return { ok: false, code: "active", error: "살아 있는 판은 치우지 않는다", unit: h.unit, state: u.state }; units.delete(h.unit); const x = all.findLast((y) => y.unit === h.unit); if (x) x.state = null; if (x && !h.keep_dir) fs.rmSync(x.base, { recursive: true, force: true }); return { ok: true, unit: h.unit }; }
    return { ok: true };
  };
  const srv = net.createServer({ allowHalfOpen: true }, (c) => {
    const parts = []; c.on("error", () => {}); c.on("data", (d) => parts.push(d));
    c.on("end", async () => { const b = Buffer.concat(parts), nl = b.indexOf(10), r = await reply(JSON.parse(b.subarray(0, nl)), b.subarray(nl + 1)); c.end(r ? `${J(r)}\n` : ""); });
  });
  await new Promise((ok) => srv.listen(sock, ok));
  return box;
}
