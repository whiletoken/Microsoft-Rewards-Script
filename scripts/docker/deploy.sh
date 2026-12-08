#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$PROJECT_ROOT"

PULL_GIT=false
NO_CACHE=false
BUILD_ONLY=false
FOLLOW_LOGS=false
RESTART_ONLY=false

print_help() {
    cat <<'EOF'
Microsoft Rewards Script - Docker 自动打包与启动脚本

用法:
  bash scripts/docker/deploy.sh [选项]

选项:
  --pull         构建前先执行 git pull --ff-only 更新代码
  --no-cache     不使用 Docker 构建缓存重新打包镜像
  --build-only   仅打包镜像，不启动容器
  --restart      不重新构建镜像，直接重建并重启容器
  --logs         启动完成后持续输出容器日志
  -h, --help     显示此帮助信息

示例:
  bash scripts/docker/deploy.sh
  bash scripts/docker/deploy.sh --pull --logs
  bash scripts/docker/deploy.sh --no-cache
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
        --pull)
            PULL_GIT=true
            ;;
        --no-cache)
            NO_CACHE=true
            ;;
        --build-only)
            BUILD_ONLY=true
            ;;
        --restart)
            RESTART_ONLY=true
            ;;
        --logs)
            FOLLOW_LOGS=true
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

if [ "$PULL_GIT" = true ]; then
    if [ -d "$PROJECT_ROOT/.git" ] && command -v git >/dev/null 2>&1; then
        log_info "正在拉取最新代码..."
        git pull --ff-only
    else
        log_warn "当前目录不是 Git 仓库或未安装 git，跳过 --pull。"
    fi
fi

# 1. 初始化持久化目录
mkdir -p "$PROJECT_ROOT/config" "$PROJECT_ROOT/sessions" "$PROJECT_ROOT/diagnostics"
chmod 700 "$PROJECT_ROOT/sessions" 2>/dev/null || true

# 2. 初始化 .env 文件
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

# 3. 打包镜像
if [ "$RESTART_ONLY" = false ]; then
    BUILD_ARGS=()
    if [ "$NO_CACHE" = true ]; then
        BUILD_ARGS+=(--no-cache)
    fi
    log_info "开始打包 Docker 镜像..."
    "${COMPOSE_CMD[@]}" build "${BUILD_ARGS[@]}"
    log_info "镜像打包完成。"
fi

if [ "$BUILD_ONLY" = true ]; then
    log_info "已按 --build-only 参数完成构建，跳过启动容器。"
    exit 0
fi

# 4. 启动 / 更新容器
log_info "正在启动容器..."
"${COMPOSE_CMD[@]}" up -d --remove-orphans

log_info "容器当前状态："
"${COMPOSE_CMD[@]}" ps

# 5. 输出 Web UI 访问地址与 API_TOKEN 提示
API_PORT_VAL=$(grep -E '^[[:space:]]*API_PORT=' "$PROJECT_ROOT/.env" | tail -n1 | cut -d= -f2- | tr -d "\"'[:space:]" || true)
API_PORT_VAL="${API_PORT_VAL:-3010}"

ENV_TOKEN=$(grep -E '^[[:space:]]*API_TOKEN=' "$PROJECT_ROOT/.env" | tail -n1 | cut -d= -f2- | tr -d "\"'[:space:]" || true)
TOKEN_FILE="$PROJECT_ROOT/config/.api_token"

if [ -z "$ENV_TOKEN" ]; then
    for _ in $(seq 1 10); do
        [ -s "$TOKEN_FILE" ] && break
        sleep 1
    done
fi

echo ""
log_info "部署完成！"
log_info "Web UI 地址: http://<服务器IP>:${API_PORT_VAL}/ui"
if [ -n "$ENV_TOKEN" ]; then
    log_info "Web UI 访问令牌 (来自 .env): ${ENV_TOKEN}"
elif [ -s "$TOKEN_FILE" ]; then
    AUTO_TOKEN=$(tr -d '[:space:]' < "$TOKEN_FILE")
    log_info "Web UI 访问令牌 (自动生成于 config/.api_token): ${AUTO_TOKEN}"
else
    log_info "请执行 '${COMPOSE_CMD[*]} logs' 查看容器日志中的 API_TOKEN。"
fi
log_info "查看实时日志: ${COMPOSE_CMD[*]} logs -f"

if [ "$FOLLOW_LOGS" = true ]; then
    exec "${COMPOSE_CMD[@]}" logs -f
fi
