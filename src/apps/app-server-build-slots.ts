import { WorkSlots } from "../util/work-slots.js";

/** 로컬 빌드가 박스에 남긴 컨테이너를 모두 거둔 뒤에만 다음 빌드를 시작한다. */
export class BuildSlots extends WorkSlots {
  constructor() { super("빌드"); }
}
