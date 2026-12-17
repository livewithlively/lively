// 멤버 노드 에이전트에서만 설정한다. tmux 서버의 오래된 PATH와 무관하게 새 프로세스에만 전달한다.
let selected: string | undefined;
export function selectNodeCodex(bin: string | undefined) { selected = bin; }
export function nodeCodexBin(): string { return selected ?? "codex"; }
