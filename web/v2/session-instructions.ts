import { el } from '../core.js';
import { area, row } from '../settings-ui.js';

export interface SessionSettings { response?: string; notes?: string }
export interface SessionOptions {
  session_settings?: SessionSettings;
  request_settings?: { response?: string };
}

/** 생략은 상속이며 이미 설정한 값을 지우려는 경우 서버에 빈 문자열을 명시한다. */
export function instructionFields(previous: SessionOptions, request: boolean, changed?: (value: SessionSettings) => void) {
  const fields = previous.session_settings;
  const notify = () => changed?.({ response: response.value, notes: notes.value });
  const input = (name: string, text: string | undefined, limit: number) => {
    const field = area(text || '', notify, { label: name, rows: 2 });
    field.maxLength = limit;
    return field;
  };
  const response = input('답변 방식', fields?.response, 500);
  const notes = input('세션 메모', fields?.notes, 2000);
  const once = request ? input('이번 요청의 답변 방식', previous.request_settings?.response, 500) : null;
  const values = (): SessionOptions => {
    const session_settings = {
      ...(response.value.trim() ? { response: response.value.trim() } : {}),
      ...(notes.value.trim() ? { notes: notes.value.trim() } : {}),
    };
    return {
      ...(Object.keys(session_settings).length ? { session_settings } : {}),
      ...(once?.value.trim() ? { request_settings: { response: once.value.trim() } } : {}),
    };
  };
  const view = el('div', { class: 'st-bx' },
    row('답변 방식', { wide: true }, response),
    row('세션 메모', { wide: true }, notes),
    once ? row('이번 요청의 답변 방식', { wide: true }, once) : null);
  return { view, values };
}
