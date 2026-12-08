#!/usr/bin/env bash
set -euo pipefail

# 启用 BuildKit 以支持 Dockerfile 中的 --mount=type=cache 缓存挂载
export DOCKER_BUILDKIT="${DOCKER_BUILDKIT:-1}"
export COMPOSE_DOCKER_CLI_BUILD="${COMPOSE_DOCKER_CLI_BUILD:-1}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$PROJECT_ROOT"

ACTION="up"
PULL_GIT=false
PULL_IMAGES=false
NO_CACHE=false
FOLLOW_LOGS=false

print_help() {
    cat <<'EOF'
Microsoft Rewards Script - Docker 自动打包与启动脚本（针对国内环境优化）

用法:
  bash scripts/docker/deploy.sh [动作] [选项]

动作 (默认: up):
  up            打包镜像并后台启动容器
  build         仅打包镜像，不启动容器
  down|stop     停止并移除容器（保留 config / sessions 数据）
  restart       不重新构建，直接重启容器
  logs          实时查看容器日志
  status        查看容器状态

选项:
  --pull                  构建前执行 git pull --ff-only 并拉取最新基础镜像
  --no-cache              不使用 Docker 构建缓存重新打包镜像
  --build-only            等同于动作 build（兼容旧参数）
  --restart               等同于动作 restart（兼容旧参数）
  -f, --logs              启动完成后持续输出容器日志
  --global                使用官方海外源（覆盖默认国内镜像加速）
  --base-image <镜像>     自定义 BASE_IMAGE（默认 Daocloud Node 24 镜像）
  --apt-mirror <域名>     自定义 Debian apt 镜像（默认 mirrors.aliyun.com）
  --npm-registry <地址>   自定义 npm 镜像（默认 https://registry.npmmirror.com）
  --playwright-host <地址> 自定义 Playwright/Chromium 下载镜像
  -h, --help              显示此帮助信息

示例:
  bash scripts/docker/deploy.sh
  bash scripts/docker/deploy.sh --pull -f
  bash scripts/docker/deploy.sh --global
EOF
}

log_info() {
    printf '[deploy] %s\n' "$*"
}

log_warn() {
    printf '[deploy][WARN] %s\n' "$*" >&2
}

log_err() {
    printf '[deploy][ERROR] %s\n' "$*" >&2
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        up|build|down|stop|restart|logs|status)
            ACTION="$1"
            ;;
        --pull)
            PULL_GIT=true
            PULL_IMAGES=true
            ;;
        --no-cache)
            NO_CACHE=true
            ;;
        --build-only)
            ACTION="build"
            ;;
        --restart)
            ACTION="restart"
            ;;
        -f|--logs)
            FOLLOW_LOGS=true
            ;;
        --global)
            export BASE_IMAGE="node:24-bookworm-slim"
            export APT_MIRROR=""
            export NPM_REGISTRY=""
            export PLAYWRIGHT_DOWNLOAD_HOST=""
            ;;
        --base-image)
            [ "$#" -lt 2 ] && { log_err "--base-image 需要提供参数值"; exit 1; }
            export BASE_IMAGE="$2"
            shift
            ;;
        --apt-mirror)
            [ "$#" -lt 2 ] && { log_err "--apt-mirror 需要提供参数值"; exit 1; }
            export APT_MIRROR="$2"
            shift
            ;;
        --npm-registry)
            [ "$#" -lt 2 ] && { log_err "--npm-registry 需要提供参数值"; exit 1; }
            export NPM_REGISTRY="$2"
            shift
            ;;
        --playwright-host)
            [ "$#" -lt 2 ] && { log_err "--playwright-host 需要提供参数值"; exit 1; }
            export PLAYWRIGHT_DOWNLOAD_HOST="$2"
            shift
            ;;
        -h|--help)
            print_help
            exit 0
            ;;
        *)
            log_err "未知选项: $1"
            print_help
            exit 1
            ;;
    esac
    shift
done

[ "$ACTION" = "stop" ] && ACTION="down"

if ! command -v docker >/dev/null 2>&1; then
    log_err "未检测到 docker，请先安装 Docker Engine。"
    exit 1
fi

if docker compose version >/dev/null 2>&1; then
    COMPOSE_CMD=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
    COMPOSE_CMD=(docker-compose)
else
    log_err "未检测到 docker compose (v2) 或 docker-compose。"
    exit 1
fi

if ! docker info >/dev/null 2>&1; then
    log_err "当前用户无权限访问 Docker daemon 或服务未启动（可尝试 sudo 或将用户加入 docker 组）。"
    exit 1
fi

ensure_host_dirs_and_env() {
    mkdir -p "$PROJECT_ROOT/config" "$PROJECT_ROOT/sessions" "$PROJECT_ROOT/diagnostics"
    chmod 700 "$PROJECT_ROOT/sessions" 2>/dev/null || true

    if [ ! -f "$PROJECT_ROOT/.env" ]; then
        if [ -f "$PROJECT_ROOT/env.example" ]; then
            cp "$PROJECT_ROOT/env.example" "$PROJECT_ROOT/.env"
            chmod 600 "$PROJECT_ROOT/.env" 2>/dev/null || true
            log_info "已从 env.example 创建 .env（账号可在启动后通过 Web UI 添加，也可直接编辑 .env）。"
        else
            touch "$PROJECT_ROOT/.env"
            chmod 600 "$PROJECT_ROOT/.env" 2>/dev/null || true
            log_warn "未找到 env.example，已创建空 .env。"
        fi
    fi
}

build_images() {
    if [ "$PULL_GIT" = true ]; then
        if [ -d "$PROJECT_ROOT/.git" ] && command -v git >/dev/null 2>&1; then
            log_info "正在拉取最新代码..."
            git pull --ff-only
        else
            log_warn "当前目录不是 Git 仓库或未安装 git，跳过 --pull。"
        fi
    fi

    local build_args=()
    [ "$NO_CACHE" = true ] && build_args+=(--no-cache)
    [ "$PULL_IMAGES" = true ] && build_args+=(--pull)

    log_info "开始打包 Docker 镜像 (BASE_IMAGE=${BASE_IMAGE:-docker.m.daocloud.io/library/node:24-bookworm-slim})..."
    "${COMPOSE_CMD[@]}" build "${build_args[@]}"
    log_info "镜像打包完成。"
}

print_access_info() {
    local api_port_val env_token token_file auto_token
    api_port_val=$(grep -E '^[[:space:]]*API_PORT=' "$PROJECT_ROOT/.env" | tail -n1 | cut -d= -f2- | tr -d "\"'[:space:]" || true)
    api_port_val="${api_port_val:-3020}"

    env_token=$(grep -E '^[[:space:]]*API_TOKEN=' "$PROJECT_ROOT/.env" | tail -n1 | cut -d= -f2- | tr -d "\"'[:space:]" || true)
    token_file="$PROJECT_ROOT/config/.api_token"

    if [ -z "$env_token" ]; then
        for _ in $(seq 1 10); do
            [ -s "$token_file" ] && break
            sleep 1
        done
    fi

    echo ""
    log_info "部署完成！"
    log_info "Web UI 地址: http://<服务器IP>:${api_port_val}/ui"
    if [ -n "$env_token" ]; then
        log_info "Web UI 访问令牌 (来自 .env): ${env_token}"
    elif [ -s "$token_file" ]; then
        auto_token=$(tr -d '[:space:]' < "$token_file")
        log_info "Web UI 访问令牌 (自动生成于 config/.api_token): ${auto_token}"
    else
        log_info "请执行 '${COMPOSE_CMD[*]} logs' 查看容器日志中的 API_TOKEN。"
    fi
    log_info "查看实时日志: ${COMPOSE_CMD[*]} logs -f"
}

case "$ACTION" in
    build)
        ensure_host_dirs_and_env
        build_images
        ;;
    up)
        ensure_host_dirs_and_env
        build_images
        log_info "正在启动容器..."
        "${COMPOSE_CMD[@]}" up -d --no-build --remove-orphans
        log_info "容器当前状态："
        "${COMPOSE_CMD[@]}" ps
        print_access_info
        if [ "$FOLLOW_LOGS" = true ]; then
            exec "${COMPOSE_CMD[@]}" logs -f --tail=100
        fi
        ;;
    down)
        log_info "正在停止并移除容器..."
        "${COMPOSE_CMD[@]}" down
        log_info "容器已停止（config / sessions 数据已保留）。"
        ;;
    restart)
        log_info "正在重启容器..."
        "${COMPOSE_CMD[@]}" restart
        "${COMPOSE_CMD[@]}" ps
        ;;
    logs)
        exec "${COMPOSE_CMD[@]}" logs -f --tail=100
        ;;
    status)
        "${COMPOSE_CMD[@]}" ps
        ;;
esac
