// 사람 얼굴 규칙(#5918) — 워크스페이스 화면(web/lib/avatar.ts)과 **같은 규칙**을 서버에서도 한 벌로.
//
//  왜: 앱(워크스페이스 앱)이 사람을 그릴 때 저마다 색 목록을 두거나 이름 해시로 색을 고르면 워크스페이스와 다른 얼굴이 된다
//   (실측 2026-12-04 원준: 「스크럼·회고」 앱이 원준을 빨강 — 워크스페이스는 파랑 — 으로, 윤상민을 «상» — 워크스페이스는 «윤» — 으로 그렸다).
//   그래서 앱에는 **다 계산한 얼굴**(사진 · 또는 글자 + 색)을 준다. 앱은 그대로 칠하기만 한다.
//  규칙(web/lib/avatar.ts profileAvatar · paintFace 와 같다 — 시험 scripts/face-parity.test.mjs 가 둘을 맞춰 본다):
//   · 올린 사진(avatar data URL)이 있으면 사진.
//   · 없으면 글자 = 프로필 글자(avatar_char) · 없으면 표시 이름 첫 글자(한글이면 한 자 · 두 낱말이면 머리글자 둘 · 아니면 앞 두 자, 대문자).
//   · 색 = 프로필 색(avatar_color, #rrggbb 만) · 없으면 구성원 id 를 접은 색 hsl(h, 50%, 60%).

/** 표시 이름 → 얼굴 글자(프로필 글자가 없을 때). */
export function faceInitials(name: unknown): string {
  const s = String(name ?? "").trim();
  if (!s) return "?";
  if (/[가-힣]/.test(s[0] as string)) return s.slice(0, 1);
  const parts = s.split(/\s+/);
  if (parts.length >= 2 && parts[1]?.[0]) return ((parts[0] as string)[0]! + parts[1][0]).toUpperCase();
  return s.slice(0, 2).toUpperCase();
}

/** 씨앗(구성원 id) → 얼굴 색(프로필 색이 없을 때). */
export function faceColor(seed: unknown): string {
  const s = String(seed ?? "");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
  return "hsl(" + h + ", 50%, 60%)";
}

export interface FaceSource {
  id: string;
  display_name?: string | null;
  avatar?: string | null;
  avatar_char?: string | null;
  avatar_color?: string | null;
  kind?: "agent";
  active?: boolean;
}

/** 앱에 주는 얼굴 — 사진이 있으면 image, 없으면 char + color 로 칠한다(모양은 동그라미). */
export interface Face {
  id: string;
  name: string;
  image: string | null;
  char: string;
  color: string;
  kind?: "agent";
  /** 에이전트만 싣는다 — 멈췄거나 물러났으면 false. 새로 일을 맡길 수 없다. */
  active?: boolean;
}

export function faceOf(m: FaceSource): Face {
  const name = String(m.display_name || m.id || "");
  const ch = m.avatar_char != null ? String(m.avatar_char).trim() : "";
  const color = m.avatar_color && /^#[0-9a-fA-F]{6}$/.test(m.avatar_color) ? m.avatar_color : faceColor(m.id || name);
  return {
    id: String(m.id),
    name,
    image: m.avatar ? String(m.avatar) : null,
    char: ch || faceInitials(name),
    color,
    ...(m.kind === "agent" ? { kind: "agent" as const, active: m.active !== false } : {}),
  };
}
