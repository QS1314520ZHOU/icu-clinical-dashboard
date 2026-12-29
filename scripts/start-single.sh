#!/usr/bin/env bash
# dashboard 单独启动（仅开发/联调）：逻辑在 scripts/start-single.mjs
# 一份实现（.env.local 解析/Node 版本/构建/就绪探活），与 Windows
# start-single.ps1 口径一致。生产形态是单包 start.sh（两进程）。
# 用法：scripts/start-single.sh [--skip-install] [--skip-build]
set -euo pipefail
cd "$(dirname "$0")/.."
command -v node >/dev/null 2>&1 || { echo "未找到 node，请先安装 Node >= 22.24" >&2; exit 1; }
exec node scripts/start-single.mjs "$@"
