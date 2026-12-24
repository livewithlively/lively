// 미리보기를 쓸 수 있는 워크스페이스 — 미리보기는 이 서버의 프로그램과 폴더를 쓴다(빌드 · 전용 서버 · 작업 폴더의 화면 파일).
//  매니지드는 워크스페이스 여럿이 서버 하나를 함께 쓰므로, 그 서버를 운영하는 워크스페이스만 쓴다(#4038). 직접 설치한 곳은 모두 쓴다.
//  운영하는 워크스페이스는 이름(slug)으로 안다. 이름은 관리 평면이 서명한 머리로 오고, 겹치지 않게 내주며 바꾸는 길이 없다.
import { HttpError } from "../http-error.js";
import { currentTenant, managedMode } from "../org/tenant-context.js";
import { platformKeyWorkspace } from "../v6/recall-v2-platform-key.js";

export function previewHere(): boolean {
  if (!managedMode()) return true;
  const ours = platformKeyWorkspace();
  return !!ours && currentTenant()?.slug === ours;
}

/** 저장하거나 명령을 돌리기 전에 부른다. */
export function assertPreviewHere(): void {
  if (!previewHere()) throw new HttpError(409, "미리보기는 직접 설치한 라이블리에서만 쓸 수 있습니다. 이 서비스는 워크스페이스 여럿이 서버 하나를 함께 써서 꺼 두었습니다.");
}
