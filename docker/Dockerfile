FROM golang:1.22-alpine AS agent-builder
WORKDIR /app

COPY agent/go.mod agent/go.sum ./
RUN go mod download
COPY agent/ ./

RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /go-agent .


FROM alpine:3.20 AS luals-fetcher
ARG LUALS_VERSION=3.19.2
ARG LUALS_SHA256=93ad326b10f6c00911dd8c450fa098332dbd8f9f45d1052f5636a2d54479b947
RUN apk add --no-cache curl \
    && curl -fsSL -o /tmp/luals.tar.gz "https://github.com/LuaLS/lua-language-server/releases/download/${LUALS_VERSION}/lua-language-server-${LUALS_VERSION}-linux-x64.tar.gz" \
    && printf '%s  /tmp/luals.tar.gz\n' "${LUALS_SHA256}" > /tmp/luals.sha256 \
    && sha256sum -c /tmp/luals.sha256 \
    && mkdir /luals \
    && tar -xzf /tmp/luals.tar.gz -C /luals


FROM alpine:3.20 AS glua-defs-fetcher
ARG GLUA_DEFS_COMMIT=b0150ff772839a0365cdd986b8e788cdc20f1a89
# the Facepunch wiki moved to gmodwiki.com
RUN apk add --no-cache git \
    && git init --quiet /glua-api-snippets \
    && git -C /glua-api-snippets fetch --depth 1 https://github.com/luttje/glua-api-snippets.git "${GLUA_DEFS_COMMIT}" \
    && git -C /glua-api-snippets checkout --quiet FETCH_HEAD \
    && find /glua-api-snippets/library -type f -name "*.lua" -exec sed -i "s|wiki\.facepunch\.com/gmod/|gmodwiki.com/|g" {} +


FROM ghcr.io/cfc-servers/steamcmd:latest

ARG GMOD_BRANCH=live
ARG GAME_VERSION=unknown
ARG GLUA_DEV_TAG=unknown

USER root
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends --no-install-suggests screen && rm -rf /var/lib/apt/lists/*

ARG home=/home/steam
ARG gmodroot=$home/gmodserver
ARG server=$home/gmodserver/garrysmod
ARG lsp_workspace=$gmodroot/glua-dev-workspace

# Note: install commands are intentionally duplicated because it fails sometimes when only running them once?...
# ref: https://github.com/CFC-Servers/GLuaTest/pull/108
USER steam
RUN if [ "$GMOD_BRANCH" = "x86-64" ]; then \
    echo "Downloading x86-64 branch"; \
    ./steamcmd.sh +force_install_dir $gmodroot +login anonymous +app_update 4020 -beta x86-64 validate +quit; \
    ./steamcmd.sh +force_install_dir $gmodroot +login anonymous +app_update 4020 -beta x86-64 validate +quit; \
elif [ "$GMOD_BRANCH" = "dev" ]; then \
    echo "Downloading dev branch"; \
    ./steamcmd.sh +force_install_dir $gmodroot +login anonymous +app_update 4020 -beta dev validate +quit; \
    ./steamcmd.sh +force_install_dir $gmodroot +login anonymous +app_update 4020 -beta dev validate +quit; \
elif [ "$GMOD_BRANCH" = "prerelease" ]; then \
    echo "Downloading prerelease branch"; \
    ./steamcmd.sh +force_install_dir $gmodroot +login anonymous +app_update 4020 -beta prerelease validate +quit; \
    ./steamcmd.sh +force_install_dir $gmodroot +login anonymous +app_update 4020 -beta prerelease validate +quit; \
else \
    echo "Downloading live branch"; \
    ./steamcmd.sh +force_install_dir $gmodroot +login anonymous +app_update 4020 validate +quit; \
    ./steamcmd.sh +force_install_dir $gmodroot +login anonymous +app_update 4020 validate +quit; \
fi

COPY harness.lua $server/lua/autorun/harness.lua

USER root

# Copies
COPY base_server.cfg $server/cfg/test.cfg
COPY --from=agent-builder /go-agent /usr/local/bin/gluadev-agent

COPY --chmod=755 "entrypoint.sh" "/entrypoint.sh"
RUN chown --recursive steam:steam "/entrypoint.sh"

USER steam
RUN mkdir -v "$home/metadata" && \
    echo "${GAME_VERSION}" > "$home/metadata/game_version.txt" && \
    echo "${GMOD_BRANCH}" > "$home/metadata/game_branch.txt" && \
    echo "${GLUA_DEV_TAG}" > "$home/metadata/container_tag.txt"

COPY --from=luals-fetcher --chown=steam:steam /luals $home/luals
COPY --from=glua-defs-fetcher --chown=steam:steam /glua-api-snippets/library $lsp_workspace/library
COPY --chown=steam:steam luarc.json $lsp_workspace/.luarc.json

ENV LSP_BIN=$home/luals/bin/lua-language-server
ENV GMOD_BRANCH=${GMOD_BRANCH}

EXPOSE 8080
ENTRYPOINT ["/entrypoint.sh"]
