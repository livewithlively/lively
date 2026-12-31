// 웹 브라우저가 제공하는 처리기다. 공동 모듈은 이 앱이 선언한 기능만 등록한다.
import type { Install } from "../registration.js";
import { browserCapabilities } from "../../../capabilities/browser.js";
import { browserCaptureCapabilities } from "../../../capabilities/browser-capture.js";

export function install({ add }: Install) {
  add(960, browserCapabilities);
  add(970, browserCaptureCapabilities);
}
