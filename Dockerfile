# 国内环境优先镜像与 BuildKit 加速配置（参考 MiyoQian / openhongguo / Microsoft-Rewards-Script-4）：
# 1. 基础镜像默认走国内 Daocloud 加速源（可通过 --build-arg BASE_IMAGE=node:24-bookworm-slim 覆盖）
# 2. Debian apt 源替换为阿里云镜像（同时覆盖 debian.sources 与 security.debian.org）
# 3. npm 与 patchright Chromium 走淘宝/npmmirror 国内镜像
# 4. BuildKit 缓存挂载 (--mount=type=cache) 加速重复依赖安装
# 5. 无头容器仅安装 chromium-headless-shell (--only-shell)，并置于业务 dist/ 之前最大化命中缓存

ARG BASE_IMAGE=docker.m.daocloud.io/library/node:24-bookworm-slim
ARG APT_MIRROR=mirrors.aliyun.com
ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright
ARG CHROMIUM_INSTALL_FLAGS="--with-deps --only-shell"

FROM ${BASE_IMAGE} AS base

WORKDIR /usr/src/microsoft-rewards-script
ENV PLAYWRIGHT_BROWSERS_PATH=0

# Stage 1: Install production-only Node dependencies (cached on lockfile changes).
FROM base AS prod-deps

ARG NPM_REGISTRY
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    set -eu; \
    if [ -n "${NPM_REGISTRY}" ]; then \
        npm config set registry "${NPM_REGISTRY}"; \
    fi; \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# Stage 2: Build TypeScript sources and copy runtime assets in parallel with prod-deps.
FROM base AS builder

ARG NPM_REGISTRY
COPY package.json package-lock.json tsconfig.json ./
RUN --mount=type=cache,target=/root/.npm \
    set -eu; \
    if [ -n "${NPM_REGISTRY}" ]; then \
        npm config set registry "${NPM_REGISTRY}"; \
    fi; \
    npm ci --include=dev --ignore-scripts --no-audit --no-fund

COPY scripts/package.json ./scripts/package.json
COPY scripts/lib/ ./scripts/lib/
COPY scripts/main/ ./scripts/main/
COPY src/ ./src/
RUN npm run build \
    && find dist -type f \( -name '*.d.ts' -o -name '*.d.ts.map' \) -delete

# Stage 3: Minimal production runtime with cached headless Chromium & system deps.
FROM base AS runtime

ARG APT_MIRROR
ARG PLAYWRIGHT_DOWNLOAD_HOST
ARG CHROMIUM_INSTALL_FLAGS

ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    PLAYWRIGHT_BROWSERS_PATH=0 \
    FORCE_HEADLESS=1 \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning

# 替换 Debian 软件源为国内镜像（兼容 Bookworm debian.sources 与传统 sources.list）
RUN set -eu; \
    if [ -n "${APT_MIRROR}" ]; then \
        sed -i "s/deb.debian.org/${APT_MIRROR}/g; s/security.debian.org/${APT_MIRROR}/g" /etc/apt/sources.list.d/debian.sources 2>/dev/null || true; \
        sed -i "s/deb.debian.org/${APT_MIRROR}/g; s/security.debian.org/${APT_MIRROR}/g" /etc/apt/sources.list 2>/dev/null || true; \
    fi; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        cron tzdata ca-certificates procps util-linux tini; \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*

# Install production node_modules and headless Chromium BEFORE copying dist/ or scripts/
# so code-only changes reuse the heavy Chromium + apt layer cache.
COPY package.json package-lock.json ./
COPY --from=prod-deps /usr/src/microsoft-rewards-script/node_modules ./node_modules

RUN set -eu; \
    if [ -n "${PLAYWRIGHT_DOWNLOAD_HOST}" ]; then \
        export PLAYWRIGHT_DOWNLOAD_HOST="${PLAYWRIGHT_DOWNLOAD_HOST}"; \
    fi; \
    ./node_modules/.bin/patchright install ${CHROMIUM_INSTALL_FLAGS} chromium; \
    rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /tmp/* /var/tmp/*

# Copy compiled application and runtime scripts last for fast incremental rebuilds.
COPY --from=builder /usr/src/microsoft-rewards-script/dist ./dist
COPY --chmod=755 scripts/docker/run_daily.sh ./scripts/docker/run_daily.sh
COPY --chmod=755 scripts/docker/healthcheck.sh ./scripts/docker/healthcheck.sh
COPY scripts/lib/ ./scripts/lib/
COPY scripts/main/ ./scripts/main/
COPY --chmod=644 scripts/package.json ./scripts/package.json
COPY --chmod=644 src/crontab.template /etc/cron.d/microsoft-rewards-cron.template
COPY --chmod=755 scripts/docker/entrypoint.sh /usr/local/bin/entrypoint.sh

# 兼容 Windows CRLF 换行符并确保脚本可执行权限
RUN sed -i 's/\r$//' /usr/local/bin/entrypoint.sh ./scripts/docker/run_daily.sh ./scripts/docker/healthcheck.sh /etc/cron.d/microsoft-rewards-cron.template \
    && chmod 755 /usr/local/bin/entrypoint.sh ./scripts/docker/run_daily.sh ./scripts/docker/healthcheck.sh

EXPOSE 3020

HEALTHCHECK --interval=60s --timeout=5s --start-period=30s --retries=3 \
    CMD ["scripts/docker/healthcheck.sh"]

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
