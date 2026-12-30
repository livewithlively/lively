export type Provider = "claude" | "chatgpt";
export type PersonalView = {
  on: boolean;
  phase?: string;
  email?: string;
  connected?: Partial<Record<Provider, boolean>>;
  code?: string;
  error?: string;
};
export function personalPanel(
  host: HTMLElement,
  request: (action: string, provider: Provider) => Promise<PersonalView>,
  connect: (provider: Provider) => Promise<void>,
  finish: () => void,
) {
  let selected: Provider = "claude",
    busy = false;
  const box = document.createElement("div");
  box.style.cssText =
    "position:absolute;inset:0;z-index:60;overflow:auto;background:#f5f9f8;color:#13342f;padding:clamp(14px,5vw,56px);font:15px/1.65 system-ui;word-break:keep-all";
  async function run(action: string) {
    if (busy) return;
    busy = true;
    const controls = box.querySelectorAll("button");
    controls.forEach((b) => (b.disabled = true));
    try {
      const v = await request(action, selected);
      if (!v.on) throw Error();
      if (action === "prepare" && !v.error) {
        await connect(selected);
        box.remove();
        return;
      }
      draw(v);
    } catch {
      const alert = box.querySelector("output");
      if (alert)
        alert.textContent =
          "연결 상태를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.";
    } finally {
      busy = false;
      controls.forEach((b) => (b.disabled = false));
    }
  }
  function draw(view: PersonalView) {
    const stage = view.phase || "idle";
    const ready = stage === "active",
      wait = stage === "waiting",
      linked = view.connected?.claude || view.connected?.chatgpt;
    if (!view.connected?.[selected] && linked)
      selected = view.connected?.claude ? "claude" : "chatgpt";
    const step = ready ? 3 : linked || wait || stage === "confirming" ? 2 : 1;
    const card = document.createElement("section");
    card.style.cssText =
      "max-width:520px;margin:3vh auto;background:white;padding:clamp(18px,4vw,36px);border:1px solid #d9e6e2;border-radius:20px;box-shadow:0 12px 40px #15352e08";
    box.replaceChildren(card);
    function row(tag: string, s: string, css = "") {
      const node = document.createElement(tag);
      node.textContent = s;
      node.style.cssText = css;
      card.append(node);
      return node;
    }
    function button(label: string, click: () => void, light = false) {
      const b = row(
        "button",
        label,
        "display:block;width:100%;margin-top:12px;cursor:pointer;padding:13px;border:1px solid #bdd7d0;border-radius:10px;font:600 15px system-ui;" +
          (light
            ? "background:white;color:#28524a"
            : "background:#06493e;color:white"),
      ) as HTMLButtonElement;
      b.type = "button";
      b.onclick = click;
      return b;
    }
    row("b", "개인용 리브　" + step + " / 3", "color:#00745f");
    row(
      "div",
      "",
      "background:linear-gradient(to right,#22c99e " +
        (step * 100) / 3 +
        "%,#e6efed 0);height:4px;border-radius:4px;margin:12px 0 26px",
    );
    const title = (s: string) =>
      row(
        "h2",
        s,
        "font:bold 25px/1.4 system-ui;letter-spacing:-.04em;margin:0 0 12px",
      );
    if (ready) {
      title("리브와 대화할 수 있어요.");
      row(
        "p",
        "확인 코드를 보낸 슬랙 채널에 질문을 남겨 주세요. 리브가 개인 라이블리에 정리된 자료를 찾아 같은 글에 답해요.",
      );
      row("p", "자료를 처음 가져오는 동안에는 검색 결과가 적을 수 있어요.");
      button("시작하기", () => {
        box.remove();
        finish();
      });
    } else if (stage === "blocked") {
      title("대화 전달을 중단했어요.");
      row(
        "p",
        "전용 채널의 참여자나 소속이 달라졌어요. 연결을 해제하고 새 초대를 받아 주세요.",
      );
    } else if (wait || stage === "confirming") {
      title("슬랙에서 본인을 확인해 주세요.");
      row(
        "p",
        "가입 이메일로 받은 Slack Connect 초대를 수락하세요. 승인이 필요하면 회사 관리자가 승인할 때까지 기다려 주세요.",
      );
      row(
        "p",
        "아래 코드를 복사해 방금 참여한 리브 전용 채널에 메시지로 보내세요. 코드는 10분 동안 한 번만 쓸 수 있어요.",
      );
      if (view.code) {
        row(
          "code",
          view.code,
          "display:block;padding:14px;background:#e6faf4;overflow-wrap:anywhere;user-select:all",
        );
        button(
          "코드 복사",
          () =>
            void navigator.clipboard
              .writeText(view.code!)
              .then(() => {
                notice.textContent = "코드를 복사했어요.";
              })
              .catch(() => {
                notice.textContent = "위 코드를 직접 선택해 복사해 주세요.";
              }),
          true,
        );
      }
      if (wait)
        button(
          view.code ? "코드 다시 받기" : "확인 코드 받기",
          () => void run("code"),
          !!view.code,
        );
      button("보냈어요. 연결 확인하기", () => void run("status"));
    } else if (stage === "creating") {
      title("초대를 준비하고 있어요.");
      button("진행 상태 확인", () => void run("status"));
    } else if (linked) {
      title("리브와 대화할 채널을 만들어요.");
      row(
        "p",
        "라이블리 슬랙에 비공개 채널을 만들고 " +
          (view.email || "가입 이메일") +
          " 주소로 초대를 보내요. 회사 슬랙에서 질문과 답변을 볼 수 있고 회사 정책에 따라 관리자 승인이 필요할 수 있어요.",
      );
      if (stage === "unavailable" || stage === "failed")
        row(
          "p",
          stage === "failed"
            ? "초대를 보내지 못했어요. 받은 메일을 먼저 확인해 주세요."
            : "현재 라이블리에서 슬랙 초대를 보낼 준비가 되지 않았어요.",
        );
      button(
        stage === "unavailable" ? "상태 다시 확인" : "동의하고 초대 받기",
        () => void run(stage === "unavailable" ? "status" : "invite"),
      );
    } else {
      title("사용할 AI 계정을 골라 주세요.");
      row(
        "p",
        "계정에 로그인한 다음 슬랙을 연결하고 가져올 채널과 기간을 선택하세요. 허용한 대화를 개인 라이블리에 저장하고 새 대화를 주기적으로 가져와 업무 지식으로 정리해요.",
      );
      row(
        "p",
        "회사에서 허용한 자료만 선택해 주세요. ChatGPT를 선택하면 이 공간에서 ChatGPT를 통한 자료 수집을 허용해요.",
      );
      for (const p of ["claude", "chatgpt"] as const)
        button(
          (p === "claude" ? "Claude" : "ChatGPT") + "로 동의하고 연결",
          () => {
            selected = p;
            void run("prepare");
          },
          p === "chatgpt",
        );
      button("이미 연결했어요. 다시 확인하기", () => void run("status"), true);
    }
    const notice = row(
      "output",
      view.error || "",
      "display:block;color:#9b4228;margin-top:12px",
    );
    notice.setAttribute("aria-live", "polite");
    if (
      ["active", "blocked", "waiting", "failed", "confirming"].includes(stage)
    )
      button(
        "대화 전달 해제",
        () => {
          if (
            window.confirm(
              "리브의 질문 수신과 답변 전송을 중단합니다. 기존 슬랙 채널과 저장한 자료, 자료 수집 설정은 유지됩니다.",
            )
          )
            void run("disconnect");
        },
        true,
      );
    if (!ready)
      button(
        "나중에 설정하기",
        () => {
          box.remove();
          finish();
        },
        true,
      );
    host.append(box);
    box.scrollTop = 0;
  }
  return draw;
}
