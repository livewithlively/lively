// 계정 서버가 확인한 워크스페이스 입장 · 로그인 뒤 어느 곳을 열지 — 판정 본문은 공유 클라이언트 코어에 있다(#6197).
//  휴대폰 앱이 같은 판정을 쓴다(kit/client-core/account.mjs 머리말). 이 파일은 main.mjs · 시험이 쓰던 이름 그대로 다시 내보낸다.
import { accountCore } from "./client-core.mjs";

export const {
  workspaceEnterRequest, workspaceExchange, accountHomeNavigation, accountLoginNavigation, pickWorkspace, parseLastWorkspace,
} = accountCore;
