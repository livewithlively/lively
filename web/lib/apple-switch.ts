// lib/apple-switch.ts: 아이폰에서는 켜고 끄기 단추를 애플 부품으로 그린다(#6920).
//  iOS 의 웹 엔진은 <input type="checkbox" switch> 를 애플의 켜고 끄기 부품으로 그린다(쥐면 유리가 되고, 옆으로 밀어 바꿀 수 있다).
//  체크 상자로 만든 단추는 그 속성만 붙이고, button · span 으로 만든 단추는 안에 그 부품을 하나 넣어 바깥 상태를 비추게 한다.
//  켜졌는지의 정본은 바깥 단추다(aria-checked · on). 누르면 부품의 클릭이 바깥 단추로 올라가 화면 코드가 그대로 돈다.
//  다른 브라우저에서는 91-controls.css 9) 의 그림이 같은 크기로 선다.
const HOST = '.st-sw,.v2a-sw,.sw,.pjh-sw>i,.aj-switch>i,.pjv-switch';
const BOX = 'input[type="checkbox"][role="switch"]';
const isOn = (host: Element): boolean => {
  const owner = host.closest('[role="switch"],[aria-pressed]');
  const said = owner?.getAttribute('aria-checked') ?? owner?.getAttribute('aria-pressed');
  return said != null ? said === 'true' : host.classList.contains('on');
};
export const appleSwitchAvailable = (win: Window & typeof globalThis): boolean => 'switch' in win.HTMLInputElement.prototype && win.CSS.supports('-webkit-touch-callout', 'none');

export function installAppleSwitches(doc: Document): void {
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  if (!win || !appleSwitchAvailable(win)) return;
  doc.documentElement.classList.add('lv-apple-switch');
  let pending = 0, quiet = false;
  //  코드로 checked 를 바꾸면 움직임이 없다. 부품을 눌러 준 것으로 해야 미끄러진다.
  const move = (box: HTMLInputElement, on: boolean): void => { if (box.checked === on) return; quiet = true; try { box.click(); } finally { quiet = false; } if (box.checked !== on) box.checked = on; };
  function paint(): void {
    pending = 0;
    for (const box of doc.querySelectorAll<HTMLInputElement>(BOX)) if (!box.hasAttribute('switch')) box.setAttribute('switch', '');
    for (const host of doc.querySelectorAll<HTMLElement>(HOST)) {
      if (host.closest('.pjv-draft-toggle')) continue;   // 단추 안의 작은 표시
      let box = host.querySelector<HTMLInputElement>(':scope > .lv-apple-sw');
      if (!box) {
        box = doc.createElement('input');
        box.type = 'checkbox'; box.className = 'lv-apple-sw'; box.tabIndex = -1; box.checked = isOn(host);
        box.setAttribute('switch', ''); box.setAttribute('aria-hidden', 'true');
        const mine = box;
        mine.addEventListener('click', (e) => {
          if (quiet) { e.stopPropagation(); return; }
          //  화면 코드가 받아들이지 않았으면(권한이 없거나 실패) 제자리로 돌아간다. 저장을 기다리며 잠긴 동안은 그대로 둔다.
          win!.setTimeout(schedule, 120);
        });
        for (const type of ['input', 'change']) mine.addEventListener(type, (e) => e.stopPropagation());
        host.append(box);
      }
      const locked = !!host.closest('button:disabled,[aria-disabled="true"]');
      if (box.disabled !== locked) box.disabled = locked;
      if (!locked) move(box, isOn(host));
    }
  }
  const schedule = (): void => { if (!pending) pending = win!.requestAnimationFrame(paint); };
  new win.MutationObserver(schedule).observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-checked', 'aria-pressed', 'disabled', 'class'] });
  paint();
}
