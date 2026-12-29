#!/usr/bin/env bash
# dashboard 单独启动（仅开发/联调用）。
#
# 生产形态是 Java jar + dashboard 单部署包、一个对外
# 端口对外（见 docs/DEPLOYMENT.md），由 Java jar 启动，不用本脚本。
# 本脚本用于本地单独跑 dashboard：检查 Node、装依赖、构建 standalone
# 产物并单进程启动，配合本机 Java 后端（CLINICAL_API_KIND=sepsis-java
# 同源/本机地址）或演示模式联调。
#
# 用法：scripts/start-single.sh [--skip-install] [--skip-build]
# 端口：PORT 环境变量，默认 3000。
set -euo pipefail
cd "$(dirname "$0")/.."

SKIP_INSTALL=0
SKIP_BUILD=0
for arg in "$@"; do
  case "$arg" in
    --skip-install) SKIP_INSTALL=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    *) echo "未知参数：$arg（支持 --skip-install / --skip-build）" >&2; exit 2 ;;
  esac
done

# Node >= 22（engines 要求 >=22.24）
if ! command -v node >/dev/null 2>&1; then
  echo "未找到 node，请先安装 Node >= 22.24" >&2; exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "Node 版本过低：$(node -v)，需要 >= 22.24" >&2; exit 1
fi
echo "Node $(node -v)"

if [ ! -f .env.local ]; then
  echo "提示：未找到 .env.local，将以默认演示模式（DATA_MODE=demo）启动。"
  echo "      联调真实 Java 后端请复制 .env.example 为 .env.local 后填写"
  echo "      （DATA_MODE/CLINICAL_API_KIND=sepsis-java/CLINICAL_API_BASE_URL 等）。"
fi

if [ "$SKIP_INSTALL" -eq 0 ]; then
  npm ci
else
  echo "跳过 npm ci（--skip-install）"
fi

if [ "$SKIP_BUILD" -eq 0 ]; then
  npm run build
else
  echo "跳过构建（--skip-build），使用已有 .next 产物"
fi

# standalone 产物需手动带上静态资源与 public（Next 官方要求）
if [ -d .next/standalone ]; then
  mkdir -p .next/standalone/.next
  rm -rf .next/standalone/.next/static .next/standalone/public
  cp -r .next/static .next/standalone/.next/static
  [ -d public ] && cp -r public .next/standalone/public
else
  echo "未找到 .next/standalone，请先构建（去掉 --skip-build）" >&2; exit 1
fi

PORT="${PORT:-3000}"
export PORT
echo "启动 dashboard 单进程：http://localhost:${PORT}"
echo "健康检查：curl http://localhost:${PORT}/api/health"
echo "（生产部署用单包 start 脚本，本脚本仅开发/联调）"
exec npm run start:single
