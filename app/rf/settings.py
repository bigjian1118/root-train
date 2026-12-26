# -*- coding: utf-8 -*-
"""
随机森林模型目录解析（训练脚本与推理共用）。

默认输出到 app/models/rf（已加入 .gitignore，不入库），也可通过环境变量
RF_MODEL_DIR 指定其他可写目录。
"""
import os

_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # app 目录
DEFAULT_MODEL_DIR = os.path.join(_PROJECT_ROOT, "models", "rf")

RF_MODEL_DIR = os.environ.get("RF_MODEL_DIR") or DEFAULT_MODEL_DIR