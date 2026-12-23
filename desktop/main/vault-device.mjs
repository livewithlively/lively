// 암호 관리(#5918) — **이 컴퓨터의 열쇠**와 잠긴 값을 열어 넣는 판정. 메인 프로세스만 쓴다(웹 UI · 페이지는 열쇠를 만지지 못한다).
//
//  열쇠 둘: 값 받기(X25519) · 서명(Ed25519). 개인 열쇠는 Electron safeStorage(맥 = 키체인의 «lively-desktop Safe Storage» 열쇠)로 잠가
//   userData/vault-device.json 에 둔다 — 같은 컴퓨터의 AI 가 파일을 읽어도 키체인 허락 없이는 못 연다.
//  게이트웨이는 값을 이 기기의 X25519 공개 열쇠로 잠가 보낸다(apps/builtin/passwords/server/seal.ts) — 같은 규칙으로 연다(scripts/vault-seal-parity.test.mjs).
//  상자 안의 hosts · field · exp 만 믿는다(중계를 지나며 바뀔 수 없다). 넣기 전에 탭의 **실제 주소**(webContents.getURL)를 본다.
import {
  createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, sign as edSign,
} from "node:crypto";

export const VAULT_KEY_FILE = "vault-device.json";
// 개발 실행(패키지 아닌 `electron .` · 시험 · 화면 캡처)은 진짜 키체인을 쓰지 않는다(#6087).
//  맥 키체인 항목 이름은 데이터 폴더가 아니라 **앱 이름**으로 정해진다(«lively-desktop Safe Storage») — `--user-data-dir` 로 폴더를 갈라도
//   설치한 앱과 같은 항목을 읽으려 든다. 개발용 Electron 은 그 항목을 만든 앱(서명된 Lively)이 아니라서 macOS 가 로그인 키체인 암호를 묻고,
//   safeStorage 는 답이 올 때까지 메인 스레드를 세운다(2026-12-09 실측: 잠긴 화면 뒤에서 이틀 반 멈춰 있다가 잠금을 풀자 사람에게 떴다).
//   거기서 «항상 허용» 을 누르면 개발용 바이너리로 도는 어떤 스크립트든 설치한 앱의 열쇠를 묻지 않고 연다.
//  그래서 패키지가 아니면 Chromium 의 모의 키체인을 쓴다 — 키체인을 읽지도 만들지도 않는다(Electron 43.3.0 실측).
//   모의 열쇠로는 설치한 앱이 잠근 파일을 못 연다 → createVaultKeys · createLocalVault 는 못 열면 덮어쓰지 않고 멈춘다(그대로 둔다).
//  맥만이다 — 스위치가 맥 것이고, 윈도우(DPAPI)는 앱마다 가르는 항목 · 묻는 창이 없다.
export const MOCK_KEYCHAIN_SWITCH = "use-mock-keychain";
/** 이 실행이 걸어야 할 키체인 스위치(없으면 null). 앱이 준비되기 **전에** 걸어야 먹는다. */
export function keychainSwitchFor({ packaged, platform }) {
  return platform === "darwin" && packaged !== true ? MOCK_KEYCHAIN_SWITCH : null;
}
export const SEAL_INFO = "lively-vault-fill-v1";
//  믿는 컴퓨터끼리의 우편(desktop/main/vault-pair.mjs sealMail · mailMessage 와 같은 머리).
export const MAIL_INFO = "lively-vault-mail-v1";
export const VAULT_FIELDS = ["username", "password", "otp"];
export const FIELD_LABEL = { username: "아이디", password: "비밀번호", otp: "일회용 번호" };

const RAW_RE = /^[A-Za-z0-9_-]{43}$/;
const unb64u = (s) => Buffer.from(String(s), "base64url");

/** 서명 공개 열쇠 → 열쇠 번호(서버 keyIdOf 와 같은 식). */
export function keyIdOf(signPub) {
  return createHash("sha256").update(unb64u(signPub)).digest("hex").slice(0, 24);
}
/** 요청 서명 글 — 서버 requestMessage 와 같은 꼴. */
export function requestMessage(method, path, ts, bodySha) {
  return ["lively-vault-req-v1", String(method).toUpperCase(), String(path), String(ts), String(bodySha)].join("\n");
}
/** 등록 글 — 서버 registerMessage 와 같은 꼴. */
export function registerMessage(memberId, ts, encPub, signPub) {
  return ["lively-vault-register-v1", String(memberId), String(ts), encPub, signPub].join("\n");
}

/**
 * 열쇠 상자. 저장 · 잠금은 주입받는다(운영: fs + safeStorage · 시험: 메모리).
 *  @param {{ read: () => string|null, write: (s: string) => void, encrypt: (s: string) => Buffer, decrypt: (b: Buffer) => string, available: () => boolean }} io
 */
export function createVaultKeys(io) {
  let k = null;
  function load() {
    if (k) return k;
    if (!io.available()) throw new Error("이 컴퓨터의 키체인을 쓸 수 없어 암호 관리 열쇠를 만들 수 없습니다.");
    const raw = io.read();
    if (raw) {
      let j;
      try { j = JSON.parse(raw); } catch { j = null; }
      if (!j || j.v !== 1 || !RAW_RE.test(j.enc_pub || "") || !RAW_RE.test(j.sign_pub || "")) throw new Error("암호 관리 열쇠 파일이 깨졌습니다 — [암호 관리] ▸ [연결된 컴퓨터]에서 이 컴퓨터 연결을 끊고 다시 연결하세요.");
      //  ⚠ 못 열면 새로 만들지 않는다 — 키체인이 잠시 잠겼을 뿐인데 열쇠를 갈아엎으면 등록이 통째로 끊긴다.
      const encD = io.decrypt(Buffer.from(j.enc_priv, "base64"));
      const signD = io.decrypt(Buffer.from(j.sign_priv, "base64"));
      k = {
        encPub: j.enc_pub, signPub: j.sign_pub,
        enc: createPrivateKey({ key: { kty: "OKP", crv: "X25519", x: j.enc_pub, d: encD }, format: "jwk" }),
        sign: createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", x: j.sign_pub, d: signD }, format: "jwk" }),
      };
      return k;
    }
    const e = generateKeyPairSync("x25519").privateKey.export({ format: "jwk" });
    const s = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
    io.write(JSON.stringify({
      v: 1, enc_pub: e.x, sign_pub: s.x,
      enc_priv: io.encrypt(String(e.d)).toString("base64"), sign_priv: io.encrypt(String(s.d)).toString("base64"),
      created_at: new Date().toISOString(),
    }));
    k = {
      encPub: e.x, signPub: s.x,
      enc: createPrivateKey({ key: e, format: "jwk" }), sign: createPrivateKey({ key: s, format: "jwk" }),
    };
    return k;
  }
  const signText = (text) => edSign(null, Buffer.from(text, "utf8"), load().sign).toString("base64url");
  return {
    identity() { const x = load(); return { key_id: keyIdOf(x.signPub), enc_pub: x.encPub, sign_pub: x.signPub }; },
    /** 정해진 두 꼴에만 서명한다 — 화면이 아무 글이나 서명받지 못하게. */
    signRequest({ method, path, ts, body_sha }) {
      if (!/^(GET|POST)$/i.test(String(method)) || !/^\/api\/ui\/vault\//.test(String(path)) || !/^[0-9a-f]{64}$/.test(String(body_sha))) throw new Error("서명할 수 없는 요청입니다.");
      return signText(requestMessage(method, path, Number(ts), body_sha));
    },
    /** 이 컴퓨터에 둔 로그인의 메타(값 없음)에 서명한다 — 메인이 저장 · 고치기 · 지우기를 끝낸 뒤 **스스로** 부른다(화면이 부르는 길은 없다).
     *  글은 vault-local.mjs localMetaMessage 가 만든 것만 — 첫 줄이 정해진 머리여야 한다. */
    signLocalMeta(message) {
      if (!String(message).startsWith("lively-vault-local-v1\n")) throw new Error("서명할 수 없는 글입니다.");
      return signText(String(message));
    },
    /** 믿는 컴퓨터에게 보내는 우편의 서명 — vault-pair.mjs mailMessage 꼴(첫 줄이 우편 머리)만. 메인이 스스로 부른다(화면이 부르는 길은 없다). */
    signMail(message) {
      if (!String(message).startsWith(`${MAIL_INFO}\n`)) throw new Error("서명할 수 없는 글입니다.");
      return signText(String(message));
    },
    /** 이 컴퓨터 앞으로 잠긴 우편을 연다(서명 확인은 vault-pair.mjs openMail 이 먼저 한다). */
    openMail(box, aad) {
      const x = load();
      if (!box || box.v !== 1 || !RAW_RE.test(box.epk || "")) throw new Error("우편의 모양이 맞지 않습니다.");
      const shared = diffieHellman({ privateKey: x.enc, publicKey: publicOf({ kty: "OKP", crv: "X25519", x: box.epk }) });
      const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([unb64u(box.epk), unb64u(x.encPub)]), MAIL_INFO, 32));
      const iv = unb64u(box.iv), tag = unb64u(box.tag);
      if (iv.length !== 12 || tag.length !== 16) throw new Error("우편의 모양이 맞지 않습니다.");
      const d = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
      d.setAAD(Buffer.from(String(aad), "utf8"));
      d.setAuthTag(tag);
      return Buffer.concat([d.update(unb64u(box.ct)), d.final()]);
    },
    signRegister({ member, ts }) {
      if (!/^[A-Za-z0-9._@-]{1,128}$/.test(String(member))) throw new Error("서명할 수 없는 등록입니다.");
      const x = load();
      return signText(registerMessage(member, Number(ts), x.encPub, x.signPub));
    },
    /** 이 기기 앞으로 잠긴 상자를 연다. 만료 · 모양이 틀리면 던진다. */
    open(box, now = Date.now()) {
      const x = load();
      if (!box || box.v !== 1 || !RAW_RE.test(box.epk || "")) throw new Error("잠긴 값의 모양이 맞지 않습니다.");
      const epk = { kty: "OKP", crv: "X25519", x: box.epk };
      const shared = diffieHellman({ privateKey: x.enc, publicKey: publicOf(epk) });
      const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([unb64u(box.epk), unb64u(x.encPub)]), SEAL_INFO, 32));
      const iv = unb64u(box.iv), tag = unb64u(box.tag);
      //  꼬리표는 16바이트만 — Node 는 짧은 꼬리표도 받아 위조가 싸진다(격리 리뷰 2026-12-05 5번).
      if (iv.length !== 12 || tag.length !== 16) throw new Error("잠긴 값의 모양이 맞지 않습니다.");
      const d = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
      d.setAAD(Buffer.from(`${SEAL_INFO}:${keyIdOf(x.signPub)}`, "utf8"));
      d.setAuthTag(tag);
      const p = JSON.parse(Buffer.concat([d.update(unb64u(box.ct)), d.final()]).toString("utf8"));
      if (!p || p.v !== 1 || typeof p.value !== "string" || !VAULT_FIELDS.includes(p.field) || !Array.isArray(p.hosts) || !p.hosts.length) throw new Error("잠긴 값의 내용이 맞지 않습니다.");
      if (!(Number(p.exp) > now)) throw new Error("값의 유효 시간이 지났습니다 — 다시 부탁하세요.");
      return p;
    },
  };
}

function publicOf(jwk) { return createPublicKey({ key: jwk, format: "jwk" }); }

/** 호스트 규칙 — 서버 hostAllowed 와 같다(정확한 이름 · 앞 점은 그 이름과 그 아래). */
export function hostAllowed(host, hosts) {
  const h = String(host || "").toLowerCase().replace(/\.$/, "");
  return hosts.some((e) => (String(e).startsWith(".") ? h === String(e).slice(1) || h.endsWith(String(e)) : h === String(e)));
}

/** 이 탭 주소에 넣어도 되는가 — https 이고 상자 안의 사이트일 때만. */
export function fillUrlDecision(url, hosts) {
  let u;
  try { u = new URL(String(url)); } catch { return { ok: false, reason: "탭 주소를 읽지 못했습니다." }; }
  if (u.protocol !== "https:") return { ok: false, host: u.hostname, reason: `https 주소가 아닙니다(${u.protocol.replace(":", "")}) — 로그인 값은 https 사이트에만 넣습니다.` };
  if (u.port !== "") return { ok: false, host: u.host, reason: `기본 포트가 아닙니다(${u.host}) — 같은 호스트의 다른 서비스일 수 있어 넣지 않습니다.` };
  if (!hostAllowed(u.hostname, hosts)) return { ok: false, host: u.hostname, reason: `이 칸의 사이트가 아닙니다(${u.hostname}) — 칸에 적힌 사이트: ${hosts.join(", ")}` };
  return { ok: true, host: u.hostname };
}

/** 묻기 창의 글(사람이 읽는다). */
export function askDialogSpec(p, host) {
  return {
    type: "question", buttons: ["넣기", "거절"], defaultId: 1, cancelId: 1, noLink: true,
    message: `AI 가 «${String(p.item).slice(0, 80)}» 의 ${FIELD_LABEL[p.field]}을(를) 넣으려 합니다`,
    detail: `사이트: ${host}\n지금 보이는 이 탭의 입력칸에만 넣습니다. 값은 AI 에게 보이지 않습니다.\n(이 칸의 AI 규칙이 «매번 묻기» 입니다 — [암호 관리]에서 바꿀 수 있습니다.)`,
  };
}

/**
 * 격리된 세계(페이지 스크립트와 따로)에서 초점 칸을 확인하는 코드. 값을 읽지 않는다 — 종류 · 보임 · 길이가 있나만.
 *  phase "before": 넣을 칸인지 보고 안의 글을 골라 둔다(insertText 가 고른 글을 갈아 쓴다).
 *  phase "after": 같은 칸에 글이 들어갔는지(길이 > 0)만.
 */
export function elementCheckSource(field, phase) {
  const allowed = field === "password" ? ["password"] : field === "username" ? ["text", "email", "tel", ""] : ["text", "tel", "number", "password", ""];
  return `(() => {
  const el = document.activeElement;
  if (!el || el.tagName !== "INPUT") return { ok: false, reason: "입력칸에 초점이 없습니다 — browser_read 로 ref 를 다시 받으세요." };
  const t = String(el.getAttribute("type") || "").toLowerCase();
  if (${JSON.stringify(phase)} === "after") return { ok: el.value.length > 0 };
  if (el.disabled || el.readOnly) return { ok: false, reason: "잠긴 입력칸입니다." };
  if (!${JSON.stringify(allowed)}.includes(t)) return { ok: false, reason: "이 칸 종류(" + (t || "text") + ")에는 ${FIELD_LABEL[field]}을(를) 넣지 않습니다." };
  const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
  if (r.width < 4 || r.height < 4 || cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) < 0.05) return { ok: false, reason: "보이지 않는 입력칸에는 넣지 않습니다." };
  try { el.select(); } catch (e) { /* number 칸 등 */ }
  return { ok: true };
})()`;
}
