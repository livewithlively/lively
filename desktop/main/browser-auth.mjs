// 계정이 여럿인 보안 키는 선택을 돌려주지 않으면 Electron이 요청을 취소한다.
// 창 주인과 요청 프레임이 유효할 때만 시스템 대화상자에 표시한다.
// 계정 식별자는 웹 화면, 로그, 선택지 문구에 넣지 않는다.
function accountLabel(account, index) {
  const name = String(account.name || account.displayName || "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, " ").trim().slice(0, 100);
  return name ? `${index + 1}. ${name}` : `계정 ${index + 1}`;
}

export function createPasskeyChooser(ownerOf, show) {
  const pending = new WeakSet();
  return async (_event, details, callback) => {
    let selected;
    let busy;
    try {
      const { frame, accounts, relyingPartyId } = details;
      if (!frame || !accounts?.length || !relyingPartyId) return;
      const owner = ownerOf(frame, true);
      if (!owner?.isFocused() || pending.has(owner)) return;
      pending.add(owner);
      busy = owner;
      const { response } = await show(owner, {
        type: "question", message: `${relyingPartyId}에 로그인할 패스키를 선택하세요.`,
        buttons: [...accounts.map(accountLabel), "취소"],
        defaultId: accounts.length, cancelId: accounts.length, noLink: true,
      });
      if (!owner.isDestroyed() && details.frame === frame && ownerOf(frame) === owner) {
        selected = accounts[response]?.credentialId;
      }
    } catch { /* 이동하거나 닫힌 창의 요청은 취소한다. */ }
    finally {
      if (busy) pending.delete(busy);
      callback(selected);
    }
  };
}

// 로그인 주소의 임시 코드나 상태를 브라우저 사이에 옮기지 않는다.
// 사용자가 직접 고른 경우에만 해당 사이트 첫 화면에서 새로 시작한다.
export function siteHome(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password ? u.origin + "/" : null;
  } catch { return null; }
}
