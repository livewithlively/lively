// 암호 관리(#5918) — 다른 컴퓨터 승인 · 믿는 컴퓨터끼리의 동기화를 이 컴퓨터(메인 프로세스)에서 하는 일. 창 · IPC 는 main.mjs 가 한다.
//  원준 2026-12-06 «다른 컴퓨터 접근 … 계정은 ㅇㅇ 코드 보고 확인 가능한 방식으로» · «우리 서버에 개인 비번 안오는 방식으로» · «너도 못봐야함».
//
//  나르기는 게이트웨이 화면이 한다(서버 /api/ui/vault/pair · /mail). 이 파일은 번호 · CPace 계산 · 꾸러미와 우편 잠그기/열기만 —
//   번호는 이 컴퓨터의 앱 창에만 보이고(A) · 앱 창에만 들어온다(B). 화면 · 서버 · AI 는 번호도 값도 보지 못한다.
//
//  A(원래 컴퓨터): approve → (새 컴퓨터가 번호를 넣으면) answer — 확인값이 맞을 때만 꾸러미를 잠가 내준다. 틀리면 한 번 센다(한 시간 5번이면 멈춤).
//  B(새 컴퓨터):   enter(사람이 넣은 번호) → receive(꾸러미를 열어 칸 · 지운 표 · 믿는 컴퓨터를 넣는다).
//  동기화:         sync(받은 우편 열기 · 나중 것만 적용 · 보낼 바뀜 잠그기) → sent(보낸 뒤 보낼 바뀜 지우기).
import { randomUUID } from "node:crypto";
import { PairError, PAIR_TTL_MS, channelInfo, cpace, createFailCounter, newCode, normalizeCode, openBundle, openMail, sealBundle, sealMail } from "./vault-pair.mjs";
import { peerOf } from "./vault-local.mjs";

const PAIR_ID_RE = /^vp_[0-9a-f-]{36}$/;
const MAIL_ID_RE = /^vm_[0-9a-f-]{36}$/;
const MAX_INBOX = 200;
//  열지 못한 채 남겨 두는 우편(아직 모르는 컴퓨터가 보낸 것 · 시계가 앞선 것)은 이만큼 지나면 치운다 — 우편함 앞자리를 영영 막지 않게.
export const MAIL_KEEP_MS = 7 * 24 * 3600_000;
const MAX_BUNDLE_ITEMS = 2000;

/**
 * @param {{ keys: ReturnType<import("./vault-device.mjs").createVaultKeys>, local: ReturnType<import("./vault-local.mjs").createLocalVault>,
 *           label: () => string, fails?: ReturnType<typeof createFailCounter>, now?: () => number }} deps
 */
export function createPairDesk({ keys, local, label, fails = createFailCounter(), now = () => Date.now() }) {
  const pairs = new Map();      // 승인 번호 → { role, who, peer, cp | k, at } — 메모리에만(앱을 끄면 처음부터)
  const outbox = new Map();     // 동기화 표 → { who, sent, at } — 화면이 우편을 서버에 올린 뒤 sent 로 돌려준다
  const sweep = () => {
    const t = now();
    for (const [id, p] of pairs) if (t - p.at > PAIR_TTL_MS) pairs.delete(id);
    for (const [id, o] of outbox) if (t - o.at > PAIR_TTL_MS) outbox.delete(id);
  };
  const pairId = (v) => { const id = String(v || ""); if (!PAIR_ID_RE.test(id)) throw new PairError("승인 번호가 맞지 않습니다."); return id; };
  const from = () => { const me = keys.identity(); return { key_id: me.key_id, signText: (s) => keys.signMail(s) }; };

  return {
    /** A — 승인 시작. 번호(앱 창에만 보인다)와 Y_a(서버로). 틀린 번호가 한 시간 5번이면 멈춘다. */
    approve({ pair_id, peer, who }) {
      sweep();
      const id = pairId(pair_id);
      if (fails.blocked(now())) throw new PairError("틀린 번호가 여러 번 들어와 한 시간 동안 이 컴퓨터의 승인을 멈췄습니다. 모르는 사람이 시도했을 수 있습니다.");
      const p = peerOf(peer);
      if (!p) throw new PairError("새 컴퓨터의 정보를 읽지 못했습니다. 새 컴퓨터에서 처음부터 다시 하세요.");
      const me = keys.identity();
      if (p.key_id === me.key_id) throw new PairError("이 컴퓨터 자신은 승인할 수 없습니다.");
      local.peers(who);   // 누구의 칸인지 · 파일을 열 수 있는지 먼저 본다(못 열면 던진다)
      const code = newCode();
      const cp = cpace("A", code, channelInfo(me, p), id);
      pairs.set(id, { role: "A", who, peer: p, cp, at: now() });
      return { code, y_a: cp.Y, peer: p };
    },
    /** A — 새 컴퓨터의 답. 확인값이 맞으면 꾸러미(이 사람 칸 전부 · 지운 표 · 믿는 컴퓨터)와 다른 믿는 컴퓨터들에게 «새 컴퓨터» 알림 우편. 한 번만. */
    answer({ pair_id, y_b, mac_b }) {
      const id = pairId(pair_id);
      const st = pairs.get(id);
      if (!st || st.role !== "A") throw new PairError("이 컴퓨터가 시작한 승인이 아닙니다. 처음부터 다시 하세요.");
      pairs.delete(id);
      let k = null;
      try { k = st.cp.finish(String(y_b || "")); } catch { k = null; }
      if (!k || !k.checkMacB(String(mac_b || ""))) { fails.add(now()); return { ok: false, wrong: true, peer: st.peer }; }
      const me = keys.identity();
      const b = local.bundle(st.who);
      if (b.items.length > MAX_BUNDLE_ITEMS) throw new PairError(`로그인이 ${MAX_BUNDLE_ITEMS}개를 넘어 한 번에 보낼 수 없습니다.`);
      const others = local.peers(st.who).filter((x) => x.key_id !== st.peer.key_id);
      const bundle = sealBundle(k.bundleKey, id, { v: 1, items: b.items, tombs: b.tombs, peers: [{ ...me, label: label() }, ...others] });
      local.addPeer(st.peer, st.who, me.key_id);
      //  다른 믿는 컴퓨터들에게 «새 컴퓨터» 알림 — 바로 올릴 것(announce)을 주되, 보낼 바뀜에도 남긴다: 올리다 실패하면 다음 동기화가 다시 보낸다
      //   (알림이 빠지면 그 컴퓨터들이 새 컴퓨터의 우편을 영영 열지 않는다 — 격리 리뷰 2026-12-06). 화면이 올린 뒤 sent(announce_token).
      const f = from();
      const announce = others.map((o) => sealMail(o, f, { op: "peer", peer: st.peer }));
      const mark = others.length ? local.markPeer(st.peer.key_id, st.who) : null;
      const announce_token = randomUUID();
      outbox.set(announce_token, { who: st.who, sent: mark ? [mark] : [], at: now() });
      return { ok: true, bundle, announce, announce_token, count: b.items.length, peer: st.peer };
    },
    /** B — 사람이 앱 창에 넣은 번호로 Y_b · 확인값. 승인 한 건에 한 번만. */
    enter({ pair_id, peer, y_a, code, who }) {
      sweep();
      const id = pairId(pair_id);
      if (pairs.has(id)) throw new PairError("이미 번호를 입력했습니다. 원래 컴퓨터가 확인할 때까지 기다리세요.");
      const p = peerOf(peer);
      if (!p) throw new PairError("원래 컴퓨터의 정보를 읽지 못했습니다. 처음부터 다시 하세요.");
      const me = keys.identity();
      if (p.key_id === me.key_id) throw new PairError("이 컴퓨터 자신에게서는 가져올 수 없습니다.");
      local.peers(who);
      const cp = cpace("B", normalizeCode(code), channelInfo(p, me), id);
      const k = cp.finish(String(y_a || ""));
      pairs.set(id, { role: "B", who, peer: p, k, at: now() });
      return { y_b: cp.Y, mac_b: k.macB() };
    },
    /** B — 꾸러미를 열어 넣는다: 원래 컴퓨터와 그 믿는 컴퓨터들 → 믿는 목록 · 칸(나중 것만) · 지운 표. 넣은 칸을 돌려준다(메타를 서버에 올리게). */
    receive({ pair_id, bundle }) {
      const id = pairId(pair_id);
      const st = pairs.get(id);
      if (!st || st.role !== "B") throw new PairError("이 컴퓨터에서 번호를 입력한 승인이 아닙니다. 처음부터 다시 하세요.");
      const obj = openBundle(st.k.bundleKey, id, bundle);
      pairs.delete(id);
      if (!obj || obj.v !== 1 || !Array.isArray(obj.items) || obj.items.length > MAX_BUNDLE_ITEMS) throw new PairError("받은 로그인을 읽지 못했습니다. 처음부터 다시 하세요.");
      const me = keys.identity();
      local.addPeer(st.peer, st.who, me.key_id);
      //  원래 컴퓨터가 믿는 다른 컴퓨터 — 꾸러미는 번호로 확인한 원래 컴퓨터가 잠근 것이라 그대로 믿는다(원래 컴퓨터 자신은 서버가 준 열쇠를 쓴다).
      for (const raw of Array.isArray(obj.peers) ? obj.peers.slice(0, 20) : []) {
        const p = peerOf(raw);
        if (p && p.key_id !== st.peer.key_id) { try { local.addPeer(p, st.who, me.key_id); } catch { /* 20대 넘음 */ } }
      }
      const items = [];
      let skipped = 0;
      for (const item of obj.items) {
        const r = local.applyRemote({ op: "put", item }, st.who, now());
        if (r.applied === "put") items.push(r.item); else skipped++;
      }
      for (const [tid, at] of Object.entries(obj.tombs && typeof obj.tombs === "object" ? obj.tombs : {}).slice(0, 5000)) local.applyRemote({ op: "del", id: tid, at: Number(at) }, st.who, now());
      return { items, skipped, peer: st.peer };
    },
    /** 승인을 그만둔다(창을 닫았다 · 서버가 끝냈다). */
    forget(pair_id) { pairs.delete(String(pair_id || "")); },
    /** 이 승인을 이 컴퓨터가 아직 들고 있나. */
    holding(pair_id) { return pairs.has(String(pair_id || "")); },

    /**
     * 동기화 한 번 — inbox = 서버가 준 [{ id, box }] · active = 이 사람의 연결된 컴퓨터(서버).
     *  ① 연결이 끊긴 컴퓨터는 믿는 목록에서 뺀다(내 열쇠가 그 목록에 있을 때만 — 빈 목록으로 다 지우지 못하게).
     *  ② 믿는 컴퓨터가 보낸 우편만 연다(서명 확인) — peer 알림은 그 컴퓨터를 믿는 목록에 더하고, 그 뒤 그 컴퓨터의 우편도 연다.
     *     모르는 컴퓨터(연결은 돼 있음)가 보낸 것은 남겨 둔다(알림이 늦게 올 수 있다) · 끊긴 컴퓨터 · 서명 틀림은 버린다.
     *     시계가 앞선 바뀜도 남겨 둔다. 남겨 둔 것은 서버 시각(m.at)으로 7일이 지나면 치운다.
     *  ③ 보낼 바뀜을 믿는 컴퓨터마다 잠근다 — 화면이 올린 뒤 sent(token) 으로 지운다.
     * @returns {{ done: string[], outbox: object[], token: string, applied: object[], removed: string[], peers_added: string[] }}
     */
    sync({ who, inbox, active }) {
      sweep();
      const me = keys.identity();
      const act = Array.isArray(active) && active.map(String).includes(me.key_id) ? active.map(String) : null;
      if (act) local.prunePeers(act, who);
      const opener = { key_id: me.key_id, openMail: (box, aad) => keys.openMail(box, aad) };
      const stale = (m) => { const t = Date.parse(String(m.at || "")); return Number.isFinite(t) && now() - t > MAIL_KEEP_MS; };
      const done = [], applied = [], removed = [], added = [];
      let rest = (Array.isArray(inbox) ? inbox : []).slice(0, MAX_INBOX).filter((m) => m && MAIL_ID_RE.test(String(m.id || "")) && m.box && typeof m.box === "object");
      for (let pass = 0; pass < 2 && rest.length; pass++) {
        const trusted = local.peers(who);
        const before = added.length;
        const next = [];
        for (const m of rest) {
          const sender = String(m.box.from || "");
          if (!trusted.some((p) => p.key_id === sender)) {
            if ((act && !act.includes(sender)) || stale(m)) done.push(m.id); else next.push(m);
            continue;
          }
          let payload = null;
          try { payload = openMail(opener, trusted, m.box); } catch { payload = null; }
          if (!payload || typeof payload !== "object") { done.push(m.id); continue; }
          if (payload.op === "peer") {
            done.push(m.id);
            const p = peerOf(payload.peer);
            if (p && (!act || act.includes(p.key_id))) { try { if (local.addPeer(p, who, me.key_id)) added.push(p.key_id); } catch { /* 20대 넘음 */ } }
            continue;
          }
          const r = local.applyRemote(payload, who, now());
          //  보낸 컴퓨터의 시계가 앞섰다 — 지우지 않고 남겨 두면 이 컴퓨터 시계가 따라온 뒤 적용된다(보낸 쪽은 이미 보낸 것으로 지웠다).
          if (r.why === "future" && !stale(m)) continue;
          done.push(m.id);
          if (r.applied === "put") applied.push(r.item); else if (r.applied === "del") removed.push(r.id);
        }
        rest = next;
        if (added.length === before) break;
      }
      const peers = local.peers(who);
      const ops = local.pendingOps(who);
      const f = from();
      const boxes = [];
      if (peers.length) for (const o of ops) if (o.op) for (const p of peers) {
        if (o.op.op === "peer" && o.op.peer.key_id === p.key_id) continue;   // 알림의 주인공에게는 알리지 않는다
        boxes.push(sealMail(p, f, o.op));
      }
      const token = randomUUID();
      outbox.set(token, { who, sent: ops.map(({ id, kind, mark }) => ({ id, kind, mark })), at: now() });
      return { done, outbox: boxes, token, applied, removed, peers_added: added };
    },
    /** 화면이 우편을 서버에 올렸다 — 그때 보낸 바뀜만 지운다(그 뒤 다시 바뀐 것은 남는다). */
    sent(token) {
      const o = outbox.get(String(token || ""));
      if (!o) return false;
      outbox.delete(String(token));
      local.clearPending(o.sent, o.who);
      return true;
    },
  };
}
