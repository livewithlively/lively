/** 이 슬랙 팀에서 우리 앱(리브)과의 1:1 대화를 여는 주소. 슬랙 앱으로 열지 브라우저로 볼지는 슬랙의 화면이 정한다. 앱이나 팀을 모르면 null. */
export function slackChatUrl(appId: string | null | undefined, teamId: string | null | undefined): string | null {
  return appId && teamId ? `https://slack.com/app_redirect?${new URLSearchParams({ app: appId, team: teamId })}` : null;
}
