#!/usr/bin/env bash
# =====================================================================
# 随机森林一键训练脚本（规则蒸馏：SCL-90 十因子严重程度 + 视频主导情绪）
# 用法（Git Bash / WSL）：
#   bash app/rf/train_rf.sh
# Windows PowerShell 可直接按 rf/README.md 第三章逐条执行 python -m rf.train_*
# =====================================================================
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR/.."

# 优先使用 app/.venv 中的 Python，未找到时回退系统 python
if [ -x ".venv/Scripts/python.exe" ]; then
  PY=".venv/Scripts/python.exe"
elif [ -x ".venv/bin/python" ]; then
  PY=".venv/bin/python"
else
  PY="python"
fi

TEXT_SAMPLES="${RF_TEXT_SAMPLES:-20000}"
VIDEO_SAMPLES="${RF_VIDEO_SAMPLES:-30000}"

if ! "$PY" -c "import sklearn, joblib, numpy" 2>/dev/null; then
  echo "[提示] 检测到缺少训练依赖，自动补装：scikit-learn joblib numpy"
  "$PY" -m pip install scikit-learn==1.5.2 joblib numpy
fi
"$PY" -c "import sklearn, numpy; print(f'[OK] scikit-learn {sklearn.__version__} / numpy {numpy.__version__}')"

for f in rf/train_text.py rf/train_video.py rf/predictor.py; do
  [ -f "$f" ] || { echo "[错误] 缺少 $f，请在 app 目录下运行本脚本"; exit 1; }
done

export RF_TEXT_SAMPLES="$TEXT_SAMPLES"
export RF_VIDEO_SAMPLES="$VIDEO_SAMPLES"

echo ""
echo "===== [1/2] 训练文本模型：SCL-90 十因子严重程度（样本 ${TEXT_SAMPLES} 份/因子）====="
"$PY" -m rf.train_text

echo ""
echo "===== [2/2] 训练视频模型：主导情绪 7 类（样本 ${VIDEO_SAMPLES} 条）====="
"$PY" -m rf.train_video

MODEL_DIR=$("$PY" -c "from rf.settings import RF_MODEL_DIR; print(RF_MODEL_DIR)")
echo ""
echo "训练完成。模型输出目录：$MODEL_DIR"
echo "后续：重启 Flask 进程生效；提交一次 SCL-90 测评后检查报告中的严重程度来源。"
echo "更多说明见 rf/README.md。"