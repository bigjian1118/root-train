#!/usr/bin/env bash
# =====================================================================
# web_env（Next.js 前端环境）一键配置脚本
# 内容：创建 conda 环境(Node.js 20) + 安装 ai-psy/web 前端依赖
# 用法：bash setup_web_env.sh            # 无阶段参数，重复执行安全
# 幂等：web_env 已存在/依赖已装时自动跳过；中断可重跑。
# 可覆盖环境变量：CONDA_BASE / PROJ / NPM_REGISTRY
#   NPM_REGISTRY  留空用默认源；可设 https://registry.npmmirror.com
# 说明：start_all.sh 构建/启动前端前会 conda activate web_env，
#       本脚本就是为该环境准备；另两个 Python 环境见 setup_qwen_env.sh /
#       setup_pyfeat_env.sh。启动/验证见 ai-psy/README.md「快速开始」。
# =====================================================================
set -euo pipefail

CONDA_BASE="${CONDA_BASE:-}"
if [ -z "$CONDA_BASE" ]; then
  for _c in /root/miniconda-new /root/miniconda3; do
    [ -f "$_c/etc/profile.d/conda.sh" ] && CONDA_BASE="$_c" && break
  done
fi
[ -n "$CONDA_BASE" ] || { echo "[错误] 未找到 conda 安装路径"; exit 1; }
PROJ="${PROJ:-$HOME/ai-psy}"
NPM_REGISTRY="${NPM_REGISTRY:-}"      # 留空用默认源；可设 https://registry.npmmirror.com

log()  { echo -e "\n\033[1;36m[$(date +%H:%M:%S)] $*\033[0m"; }
fail() { echo -e "\033[1;31m[错误] $*\033[0m" >&2; exit 1; }

[ -f "$PROJ/web/package.json" ] || fail "未找到前端目录 $PROJ/web，请先按手册第 1 步上传 ai-psy/"
source "$CONDA_BASE/etc/profile.d/conda.sh"

# ---------- 1. 创建/复用 web_env（Node.js 20） ----------
if conda env list | grep -q "^web_env "; then
  log "web_env 已存在，跳过创建"
else
  log "创建 web_env (Node.js 20)"
  conda create -y -n web_env -c conda-forge nodejs=20
fi

conda activate web_env
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  log "web_env 内未检测到 node/npm，补装 Node.js 20"
  conda install -y -c conda-forge nodejs=20
fi
log "Node.js $(node -v) / npm $(npm -v)"

# ---------- 2. 安装前端依赖 ----------
npm_flag=(--no-audit --no-fund)
[ -n "$NPM_REGISTRY" ] && npm_flag+=(--registry "$NPM_REGISTRY")

log "安装前端依赖（$PROJ/web）"
( cd "$PROJ/web" && npm install "${npm_flag[@]}" )

[ -f "$PROJ/web/node_modules/next/dist/bin/next" ] \
  || fail "前端依赖安装不完整，请重跑：bash $0"
conda deactivate
log "web_env 配置完成，下一步：bash $PROJ/start_all.sh start"
