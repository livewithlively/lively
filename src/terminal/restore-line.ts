// 한 세션을 되살리는 일이 서는 줄 (#3891 · #6444 · #6827).
//
// 사람이 부른 복원, 초대 편집, 혼자 사라진 세션의 자동 다시 열기가 같은 줄을 쓴다. 따로 서면 사라진 순간 열려 있던 화면이 부른 복원과
// 자동 다시 열기가 함께 돌아 같은 대화가 둘로 뜬다. 뒤에 선 쪽은 앞이 끝난 다음 처음부터 다시 판정한다(restore-adopt createKeyedSerializer 머리말).
import { currentTenant } from "../org/tenant-context.js";
import { createKeyedSerializer } from "./restore-adopt.js";

/** 줄은 프로세스에 하나다. 부르는 쪽마다 새로 만들면 아무것도 막지 못한다. */
export const restoreSerial = createKeyedSerializer();
export const restoreKey = (sessionId: string): string => `${currentTenant()?.id ?? ""}|${sessionId}`;
