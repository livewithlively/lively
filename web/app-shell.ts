// app-shell.ts — 기본 앱이 쓰는 셸 기능(#6759). 앱은 `@lively/shell` 이라는 이름으로만 가져온다.
//  로그인한 사람의 요청 · 켜진 기능 · 지금 워크스페이스처럼 셸 안에 있어야 뜻이 있는 것이다. 커스텀 앱은 액자 안에서 돌아 이 이름을 쓰지 못한다(window.lively 를 쓴다).
//  화면 부품은 여기가 아니라 app-kit.ts(`@lively/ui`)에 둔다. 앱을 옮기며 필요한 것을 한 줄씩 늘린다.
export { openCategoryForm } from './category-form.js';
export { distillerToday, fetchRecentRuns, machineRuns, machineSum, recentLine, type RunsByMachine } from './context-machine-runs.js';   // 카드 안의 최근 실행
export type { AutoRun } from './context-runs.js';
export { stageJobCard } from './context-stage-job.js';   // 단계 공용 「언제 도나」 카드(#1618)
export { applyDesktopUpdate, desktopUpdateState } from './desktop-update.js';
export { declaresServer } from './lib/app-screen.js';
export {
  accountName, ACCOUNTS, type AccountsView, assignNote, BRAND, countText, type Provider, runAccountText, troubleText,
} from './lib/ai-account-pane-view.js';
export { loadPeopleAvatars, onPeopleChanged, peopleFaces, personDisplayName, personFace } from './lib/avatar.js';
export {
  BUILDER_PROJECT_NAME, builderRoute, builderSeeRoute, builderSessionLabel, builderSessionName, builderSessionWhat, builderSideKey, builderTabTitle, type BuilderWhere, draftStageShort,
  draftStageText, draftTitle, findTrySession, isAppInProgress, isBuilderSession, isBuildingSession, isEditSessionLabel, parseBuilderHash, parseBuilderRoute, trySessionLabel,
} from './lib/builder-flow.js';
export { isDistillerDetailPath } from './lib/distiller-path.js';
export { buildFilePreview } from './lib/file-preview.js';   // 파일 원문 — 자료 보기(#/f) · 홈 모달과 같은 코드
export { api, apiUrl, currentWorkspace, TOKEN_KEY } from './lib/net.js';
export { padTileId } from './lib/pad-hidden.js';
export { PAST_PERIODS, type PastPeriod, type PastScope, type PastSessLike, groupPastByProject, isDismissedSess, pastNames, selectPast, standsInPast } from './lib/past-sess.js';
export { personSelect } from './lib/person-select.js';
export { NO_PROJECT_NAME } from './lib/proj-none.js';
export { restorePath } from './lib/restore-force.js';
export { fileLinkHash } from './lib/sharelink.js';
export { featureOn, hasScope, state } from './lib/state.js';
export { isWrapNote, josa, plainNote, PROBE_JS, systemNote, verJ, verName, versionNote } from './lib/studio-flow.js';
export { STUDIO_KEY, studioRecBuildingFor } from './lib/studio-rec.js';
export type { TrashExtraCounts } from './lib/trash-badge.js';
export { authDownload, authUploadProgress } from './projects/files-upload.js';
export {
  confirmSessionPurge, confirmSessionPurgeLocal, confirmSessionPurgeMany, confirmSessionTrash, eulReul, purgedToast, purgeSessionRecord, sessionNames, sessionTrashOp,
  setTrashConfirmSkipped, trashConfirmSkipped, trashProjectsFlow,
} from './session-actions.js';
export type { SessionChatHandle } from './session-chat.js';
export { mountAdminPanel } from './v2/admin-app.js';   // #6702 관리 패널 하나를 앱 화면으로(자동화 · 미리보기)
export { runAi } from './v2/ai-connected.js';
export { type DismissedSession, getAppInstance, listDismissedSessions, restoreDismissedSessions } from './v2/app-instance.js';
export { appStateOf } from './v2/app-session.js';
export { type AppUiFrame, ensureReviewProbe, markReviewProbe, mountAppUiFrame, reloadAppFrames } from './v2/app-ui.js';
export { fetchAppVersions, revertApp } from './v2/app-versions.js';
export { openAppById, readPadHidden, togglePadHidden } from './v2/apps.js';
export { takeCreated } from './v2/created-cache.js';
export { type AppIconSpec, appIconSpecOf, installedAppFace, registerAppIcon } from './v2/glass-icon.js';
export { onAppEvent } from './v2/live-sync.js';
export { openNodePick, pickRunNode } from './v2/node-pick.js';
export { mountPanes } from './v2/panes.js';
export { isCreatingQuickSession, spawnSession } from './v2/quick-session.js';
export { markReviewOpen, readReviewOpen } from './v2/review-resume.js';
export { effortChoices, effortKo, findHarness, flagChoices, prettyModel, refreshNodes, runCatalog, runNodes, type RunPick } from './v2/run-picker.js';
export { type NodeChoice, nodeOptions, nodeWhere, prefOption, quietWant, resolveNodeChoice, type RunNode, runPrefs, type RunWant, sessionDefaults } from './v2/run-prefs.js';
export { attachAppToSession, preferSessAppTab, refreshSessionApps, SHOW_SESSAPP_EVT } from './v2/session-app-pane.js';
export { canChangePlace, placeId, placeRows, runPlaceLine, type SessionPlace } from './v2/session-place.js';
export { deviceStore } from './v2/shell-prefs.js';
export { sessText } from './v2/side.js';
export { invalidateTrashCounts, setTrashCounts } from './v2/trash-counts.js';
export {
  isArchivedProj, isLiveSess, isLooseTrashedSess, isTrashedProj, isTrashedSess, mergeSessions, type Proj, projName, renderSession, type Sess, type V2Data,
} from './v2/views.js';
