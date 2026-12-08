[CmdletBinding()]
param(
    [switch]$Pull,
    [switch]$NoCache,
    [switch]$BuildOnly,
    [switch]$RestartOnly,
    [switch]$Logs,
    [switch]$Help
)

$ErrorActionPreference = 'Stop'

if ($Help) {
    Write-Host @"
Microsoft Rewards Script - Docker 自动打包与启动脚本 (Windows PowerShell)

用法:
  .\scripts\docker\deploy.ps1 [选项]

选项:
  -Pull         构建前先执行 git pull --ff-only 更新代码
  -NoCache      不使用 Docker 构建缓存重新打包镜像
  -BuildOnly    仅打包镜像，不启动容器
  -RestartOnly  不重新构建镜像，直接重建并重启容器
  -Logs         启动完成后持续输出容器日志
  -Help         显示此帮助信息
"@
    exit 0
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Resolve-Path (Join-Path $ScriptDir '..\..')
Set-Location $ProjectRoot

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Error '未检测到 docker，请先安装 Docker Desktop。'
    exit 1
}

docker compose version *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Error '未检测到 docker compose (v2)。'
    exit 1
}

docker info *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Error 'Docker daemon 未运行，请先启动 Docker Desktop。'
    exit 1
}

if ($Pull) {
    if ((Test-Path '.git') -and (Get-Command git -ErrorAction SilentlyContinue)) {
        Write-Host '[deploy] 正在拉取最新代码...'
        git pull --ff-only
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } else {
        Write-Warning '[deploy] 当前目录不是 Git 仓库或未安装 git，跳过 -Pull。'
    }
}

foreach ($dir in @('config', 'sessions', 'diagnostics')) {
    New-Item -ItemType Directory -Force -Path (Join-Path $ProjectRoot $dir) | Out-Null
}

$EnvPath = Join-Path $ProjectRoot '.env'
$ExamplePath = Join-Path $ProjectRoot 'env.example'
if (-not (Test-Path $EnvPath)) {
    if (Test-Path $ExamplePath) {
        Copy-Item $ExamplePath $EnvPath
        Write-Host '[deploy] 已从 env.example 创建 .env。'
    } else {
        New-Item -ItemType File -Path $EnvPath | Out-Null
        Write-Warning '[deploy] 未找到 env.example，已创建空 .env。'
    }
}

if (-not $RestartOnly) {
    Write-Host '[deploy] 开始打包 Docker 镜像...'
    if ($NoCache) {
        docker compose build --no-cache
    } else {
        docker compose build
    }
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Write-Host '[deploy] 镜像打包完成。'
}

if ($BuildOnly) {
    Write-Host '[deploy] 已按 -BuildOnly 参数完成构建，跳过启动容器。'
    exit 0
}

Write-Host '[deploy] 正在启动容器...'
docker compose up -d --remove-orphans
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

docker compose ps

$TokenFile = Join-Path $ProjectRoot 'config\.api_token'
if (Test-Path $TokenFile) {
    $AutoToken = (Get-Content $TokenFile -Raw).Trim()
    if ($AutoToken) {
        Write-Host "[deploy] Web UI 访问令牌 (config/.api_token): $AutoToken"
    }
}
Write-Host '[deploy] Web UI 地址: http://127.0.0.1:3010/ui'

if ($Logs) {
    docker compose logs -f
}
