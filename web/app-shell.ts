// app-shell.ts — 기본 앱이 쓰는 셸 기능(#6759). 앱은 `@lively/shell` 이라는 이름으로만 가져온다.
//  로그인한 사람의 요청 · 켜진 기능 · 지금 워크스페이스처럼 셸 안에 있어야 뜻이 있는 것이다. 커스텀 앱은 액자 안에서 돌아 이 이름을 쓰지 못한다(window.lively 를 쓴다).
//  화면 부품은 여기가 아니라 app-kit.ts(`@lively/ui`)에 둔다. 앱을 옮기며 필요한 것을 한 줄씩 늘린다.
import './asks/kinds.js';   // syncAskCards 가 그리는 요청 카드의 종류(고르기 · 값 넣기 · 파일)를 등록한다
export { CRED_KINDS, openGitCredentialManager, svcTokenForm } from './admin-credentials.js';
export { dbSourceEditor } from './admin-db-sources.js';
export { feedTargetsEditor, projectOutboundEditor } from './admin-outbound.js';
export { reposPanel } from './admin-repos.js';
export { loadAdmin } from './admin-rerender.js';
export { markEmbedded } from './admin-widgets.js';
export { AI_LOGIN_PHASE, type AiLoginNext, aiLoginPanel, type AiLoginPanel, type AiLoginPhaseDetail, aiLoginShape } from './ai-login-panel.js';
export { type Ask, listAsks, refreshAsks, watchAsks } from './asks/api.js';
export { syncAskCards } from './asks/registry.js';
export { COLLECT_KINDS, collectorPeriod, collectorSettingsHref, intervalName, kindOn, SINCE_OPTS, sinceValue } from './collector-settings.js';
export { openRunPreview, type RunSimulation } from './run-preview.js';
export { confirmDeletion, inspectDeletion, confirmRestore, recoveryError, recoveryText, type DeletionPreview } from './deletion-preview.js';
export { openRunSettings } from './run-settings.js';
export { openSessionRuns } from './session-runs.js';
export { productOn, productTabTitle } from './lib/product-routes.js';
export { keepWorkInPlan, selectedWork } from './lib/project-navigation.js';
export { openCategoryForm } from './category-form.js';
export { knInvalidateTreeCaches } from './wiki-data.js';
export { distillerToday, fetchRecentRuns, machineRuns, machineSum, recentLine, type RunsByMachine } from './context-machine-runs.js';   // 카드 안의 최근 실행
export type { AutoRun } from './context-runs.js';
export { stageJobCard } from './context-stage-job.js';   // 단계 공용 「언제 도나」 카드(#1618)
export { applyDesktopUpdate, desktopUpdateState } from './desktop-update.js';
export { aiLogoutConfirm, showAiLogout } from './lib/ai-account-view.js';
export { HEADLESS_INLINE } from './lib/ai-login-inline.js';
export { AI_BRAND, AI_LOGO, AI_ORDER } from './lib/ai-logos.js';
export { laterUpload, readGateUpload, readPrior } from './lib/app-gate-rules.js';
export { declaresServer } from './lib/app-screen.js';
export {
  accountName, ACCOUNTS, type AccountsView, assignNote, BRAND, countText, type Provider, runAccountText, troubleText,
} from './lib/ai-account-pane-view.js';
export { loadPeopleAvatars, onPeopleChanged, peopleFaces, personDisplayName, personFace } from './lib/avatar.js';
export {
  BUILDER_PROJECT_NAME, builderRoute, builderSeeRoute, builderSessionLabel, builderSessionName, builderSessionWhat, builderSideKey, builderTabTitle, type BuilderWhere, draftStageShort,
  draftStageText, draftTitle, findTrySession, isAppInProgress, isBuilderSession, isBuildingSession, isEditSessionLabel, parseBuilderHash, parseBuilderRoute, trySessionLabel,
} from './lib/builder-flow.js';
export { appKeyOfConnector, appLabel, CLAUDE_COLLECT_APP_KEYS, CLAUDE_CONNECTOR_STATUS_LABEL, CLAUDE_CONNECTORS_URL, NOT_WORK_APPS, scanErrorText } from './lib/claude-connectors.js';
export { computerKind } from './lib/computer-kind.js';
export { boundElsewhere, type ComputerState, readComputerState } from './lib/computer-rules.js';
export {
  aiBrand, aiOffConfirm, aiOffToast, aiRouteHarness, aiRouteProvider, chatgptScanErrorText, chatgptSkipText, chatgptWhat, type ConnectAppIn, connectHeadWord, directConnect,
  disconnectPlan, isChatgptRoute, looksLikePrivateKey, looksLoopbackAddress, memberOffRoute, readSlackOff, type RegistrationIn, regValues, routeBlurb, routeChoiceView,
  routeCollects, type RouteIn, routeLinked, routeName, routeOrder, routeSoonNote, routeStateText, type RowBucket, rowSummary, rowView, type SlackOff, slackOffConfirm,
  slackOffDetail, slackOffNote, slackOffToast, tokenCheckOf, withLoginFirst,
} from './lib/connect-routes-view.js';
export { catalogSoon, CODE_HOSTS, codeHostOf, reposAt, SETUP_OPTIONAL, SETUP_STEPS, TAKE_KEY, teamLandingOn } from './lib/connect-shared.js';
export { isDistillerDetailPath } from './lib/distiller-path.js';
export { buildFilePreview } from './lib/file-preview.js';   // 파일 원문 — 자료 보기(#/f) · 홈 모달과 같은 코드
export { isHelperSession, onUnheardHandoff, pickHelper, rememberHelperSession } from './lib/helper-sessions.js';
export { CENTRAL_DEVICE, deviceLogin, firstImportDevice, type ImportDevice, readImportDevices, visibleImportDevices } from './lib/import-devices.js';
export { wsKey, api, apiUrl, currentWorkspace, TOKEN_KEY } from './lib/net.js';
export { newestModel } from './lib/model-menu.js';
export { padTileId } from './lib/pad-hidden.js';
export { PAST_PERIODS, type PastPeriod, type PastScope, type PastSessLike, groupPastByProject, isDismissedSess, pastNames, selectPast, standsInPast } from './lib/past-sess.js';
export { personSelect } from './lib/person-select.js';
export { NO_PROJECT_NAME } from './lib/proj-none.js';
export { relayReturnOf } from './lib/relay-return.js';
export { canForceRestore, restorePath } from './lib/restore-force.js';
export { copyFileLink, fileLinkUrl, shareLinkIcon, fileLinkHash } from './lib/sharelink.js';
export { type ShownWatch, watchShown } from './lib/shown.js';
export { visAxisOn, featureOn, hasScope, navOn, state } from './lib/state.js';
export { isWrapNote, josa, plainNote, PROBE_JS, systemNote, verJ, verName, versionNote } from './lib/studio-flow.js';
export { STUDIO_KEY, studioRecBuildingFor } from './lib/studio-rec.js';
export type { TrashExtraCounts } from './lib/trash-badge.js';
export { headlessLoginPanel, isLoginFlowAi, myAiAccountsGrid } from './me-ai.js';
export { LOGIN_SERVICES, partition, slackChannelPolicyCard, type SvcView } from './me-logins.js';
export { authDownload, authUploadProgress, upDirSupported, upDropZone, upFromInput, type UpItem } from './projects/files-upload.js';
export { openRepoChoices } from './repository-picker.js';
export {
  confirmSessionPurge, confirmSessionPurgeLocal, confirmSessionPurgeMany, confirmSessionTrash, eulReul, purgedToast, purgeSessionRecord, sessionNames, sessionTrashOp,
  setTrashConfirmSkipped, trashConfirmSkipped, trashProjectsFlow,
} from './session-actions.js';
export type { SessionChatHandle } from './session-chat.js';
export { mountAdminPanel } from './v2/admin-app.js';   // #6702 관리 패널 하나를 앱 화면으로(자동화 · 미리보기)
export { runAi } from './v2/ai-connected.js';
export { type DismissedSession, getAppInstance, listDismissedSessions, restoreDismissedSessions } from './v2/app-instance.js';
export { changeAppEnabled, confirmAppChange } from './app-impact.js';
export { appPropertiesButton, openAppProperties } from './v2/app-properties.js';
export { appStateOf } from './v2/app-session.js';
export { type AppUiFrame, ensureReviewProbe, markReviewProbe, mountAppUiFrame, reloadAppFrames } from './v2/app-ui.js';
export { fetchAppVersions, revertApp } from './v2/app-versions.js';
export { embedUrl, openAppById, readPadHidden, togglePadHidden } from './v2/apps.js';
export { type AutoFolder, autoFolders } from './v2/auto-folders.js';
export { bgUploadFiles, bgUploadForget, bgUploadLeaveOnce, bgUploadOnChange, bgUploadState } from './v2/bg-upload.js';
export { type HandoffReason, handoffReasonOf, handoffWhyText, isAuthPage } from './v2/browser-host-kit.js';
export { blankTab, destroyTab, ensureTab, forgetUrl, getTab, type HandoffReply, onTabEvent, primeTab, sessionOfKey, storedUrls, tabsOfSession } from './v2/browser-tabs.js';
export { aiObj, backPlace, type CentralLogin, type ImportLoginTarget, LOGIN_AUTO, loginDoneCopy, readCentralLogin, showLoginDone, takeLoginPress } from './v2/central-login.js';
export { takeCreated } from './v2/created-cache.js';
export { bindCtx, requestOpenRoute } from './v2/ctx-registry.js';
export { desktopDownloader, desktopOs } from './v2/desktop-download.js';
export { devicePanel, logoutOnDevice } from './v2/device-ai-panel.js';
export { type AppIconSpec, appIconSpecOf, installedAppFace, registerAppIcon } from './v2/glass-icon.js';
export { hubUploadAdd, hubUploadForget, hubUploadLine, hubUploadLoad, hubUploadNow, hubUploadOnChange } from './v2/hub-upload.js';
export { onAppEvent } from './v2/live-sync.js';
export { computerBridge } from './v2/me-computer.js';
export { openMeModal } from './v2/me-modal.js';
export { canChooseAgent, openAgentConversation, pickTaskRun } from './v2/session-start.js';
export { openNodePick, pickRunNode } from './v2/node-pick.js';
export { type AiAccountRow, type AiList, type AiListHooks, aiRowOn, mountAiList, visibleAiRows } from './v2/onboarding-ai.js';
export { outlookAdminConsentBox } from './v2/outlook-admin.js';
export { ownAiStepsHtml, wireOwnAiSteps } from './v2/own-ai-steps.js';
export { liveWebPart, type Part } from './v2/panes-parts.js';
export { mountPanes } from './v2/panes.js';
export { isCreatingQuickSession, rememberFirstPrompt, spawnSession } from './v2/quick-session.js';
export { setRailImportBadge } from './v2/rail.js';
export { markReviewOpen, readReviewOpen } from './v2/review-resume.js';
export { effortChoices, effortKo, findHarness, flagChoices, prettyModel, refreshNodes, runCatalog, runNodes, type RunPick } from './v2/run-picker.js';
export { NODE_CENTRAL, type NodeChoice, nodeOptions, nodeWhere, prefNode, prefOption, quietWant, resolveNodeChoice, type RunNode, runPrefs, type RunWant, sessionDefaults } from './v2/run-prefs.js';
export { attachAppToSession, preferSessAppTab, refreshSessionApps, SHOW_SESSAPP_EVT } from './v2/session-app-pane.js';
export { canChangePlace, placeId, placeRows, runPlaceLine, type SessionPlace } from './v2/session-place.js';
export { startSetupWatch } from './v2/setup-watch.js';
export { skipShareGuideAuto } from './v2/share-guide.js';
export { deviceStore } from './v2/shell-prefs.js';
export { sessText } from './v2/side.js';
export { managedWorkspaces } from './v2/switcher.js';
export { invalidateTrashCounts, setTrashCounts } from './v2/trash-counts.js';
export {
  findSessIn, isArchivedProj, isLiveSess, isLooseTrashedSess, isTrashedProj, isTrashedSess, mergeSessions, type Proj, projName, renderSession, type Sess, type V2Data,
} from './v2/views.js';
export { clearWelcomeDeferred, markWelcomeSeen, OB_DONE_KEY, onboardingDone } from './v2/welcome-state.js';
export { activityDetailView, activityHasDetail } from './activity-view.js';
export { isTrySessionRow } from './lib/builder-flow.js';
export { personName } from './lib/person-name.js';
export { openSessionWindow } from './lib/session-open.js';
export {
  WIKI_GROUP_BYS, WIKI_TYPE_LABEL, groupWikiDocs, peekBody, pickNewDocs, pinGuest, type WikiDocLike,
  type WikiGroupBy, type WikiScope, visibleDocs, weekNewCount, wikiScopeOf,
} from './lib/wiki-list.js';
export {
  PJV_PRIORITY, PJV_PRIORITY_ORDER, UP_CONFIRM, avatarColor, compactPicker, companyTimelineSection,
  fileSortApply, fileSortBtn, fileSortLoad, fileSortSave, fmtFileDateFull, memberPicker, openListForm,
  openProjectSessionForm, openProjectV2Form, pjvFolderIsArchive, pjvFolderIsSpace, pjvOpenProjectModal,
  renderProjectV2Detail, renderProjectsV2, upControl, upPrecheckOverwrite, upProgress, upSend, upToast,
} from './projects.js';
export { pjvTaskMenuRows } from './projects/detail-task-actions.js';
export { projectMenuRows } from './projects/proj-menu.js';
export {
  archiveProjectFlow, confirmForceRestore, confirmSessionEnd, endedToast, notTrashed, retireSession,
  retireSessions, retiredToastText, trashProjectFlow,
} from './session-actions.js';
export { SESS_STATES, SESS_STATE_KEYS, sessIsDead, sessRank, sessStateKey } from './session-status.js';
export { pjvOpenTaskModal, pjvRenderTaskRoute } from './taskmodal.js';
export { openGridPicker, openSessPrompts, openSessionSelectPicker, openTermCreateForm, startTerminalTour } from './terminal.js';
export { openInAside } from './v2/aside-slot.js';
export { wikiDocMenu } from './wiki-doc-menu.js';
