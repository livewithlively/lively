// 대시보드가 제공하는 처리기다. 공동 모듈은 이 앱이 선언한 기능만 등록한다.
import type { Install } from "../registration.js";
import { activityCapabilities } from "../../../capabilities/activity.js";
import { dashPrefsCapabilities } from "../../../capabilities/dash-prefs.js";

export function install({ add }: Install) {
  add(80, activityCapabilities);
  add(170, dashPrefsCapabilities);
}
