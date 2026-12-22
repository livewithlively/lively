FROM node:22-bookworm-slim
ARG CLAUDE_VERSION=2.1.353
ARG CODEX_VERSION=0.179.0
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends ca-certificates procps tmux python3 git >/dev/null && rm -rf /var/lib/apt/lists/*
RUN npm install -g --silent "@anthropic-ai/claude-code@${CLAUDE_VERSION}" "@openai/codex@${CODEX_VERSION}" && claude --version && codex --version
RUN useradd -m -u 2000 probe
USER probe
WORKDIR /home/probe
