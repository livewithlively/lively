// 프로젝트가 제공하는 처리기다. 공동 모듈은 이 앱이 선언한 기능만 등록한다.
import type { Install } from "../registration.js";
import { deliveryCapabilities } from "../../../capabilities/delivery.js";
import { activityCapabilities } from "../../../capabilities/activity.js";
import { projectV6Capabilities } from "../../../capabilities/projects-v6.js";
import { listV6Capabilities } from "../../../capabilities/lists-v6.js";
import { statusTemplateV6Capabilities } from "../../../capabilities/status-templates-v6.js";
import { appProjectFilesCapabilities } from "../../../capabilities/app-project-files.js";
import { folderV6Capabilities } from "../../../capabilities/folders-v6.js";
import { viewV6Capabilities } from "../../../capabilities/views-v6.js";
import { taskDetailV6Capabilities } from "../../../capabilities/task-detail-v6.js";
import { taskReviewCapabilities } from "../../../capabilities/product-review.js";
import { taskFieldV6Capabilities } from "../../../capabilities/task-field-v6.js";
import { visAxesCapabilities } from "../../../capabilities/vis-axes.js";
import { sessionProjectCapabilities } from "../../../capabilities/session-project.js";
import { projectSessionCapabilities } from "../../../capabilities/project-sessions.js";
import { sessionTaskCapabilities } from "../../../capabilities/session-task.js";
import { appInstanceCapabilities } from "../../../capabilities/app-instances.js";

export function install({ add }: Install) {
  add(70, deliveryCapabilities);
  add(80, activityCapabilities);
  add(130, projectV6Capabilities);
  add(140, listV6Capabilities);
  add(150, statusTemplateV6Capabilities);
  add(210, folderV6Capabilities);
  add(230, viewV6Capabilities);
  add(240, taskDetailV6Capabilities);
  add(241, taskReviewCapabilities);
  add(260, taskFieldV6Capabilities);
  add(280, visAxesCapabilities);
  add(350, sessionProjectCapabilities);
  add(390, sessionTaskCapabilities);
  add(391, projectSessionCapabilities);
  add(670, appInstanceCapabilities);
  add(830, appProjectFilesCapabilities);
}
