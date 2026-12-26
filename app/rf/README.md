# 随机森林模块（rf/）· 统一说明文档

「规则蒸馏」方案：用线上规则（SCL-90 中国常模 Z 分数分级 / 情绪投票+微笑修正）对**合成数据**打伪标签，
训练 scikit-learn RandomForestClassifier；推理时**模型为主、规则兜底**（混合模式）。
运行环境为后端虚拟环境 `app/.venv`（与 Flask 同环境），CPU 训练数分钟。

## 目录文件说明

| 文件 | 功能 |
|---|---|
| `predictor.py` | 推理封装 + 共用定义：规则纯函数、特征构造（训练/推理共用防漂移）、模型惰性单例加载与回退 |
| `train_text.py` | SCL-90 十因子严重程度模型训练（5 类分级，10 个分类器） |
| `train_video.py` | 视频主导情绪分类模型训练（7 类 = 6 基本情绪 + unknown，单分类器） |
| `train_rf.sh` | 一键训练脚本（Git Bash / WSL 可用）：依次训练文本+视频并输出产物清单 |
| `settings.py` | 模型输出目录解析，默认 `app/models/rf`，可用 `RF_MODEL_DIR` 覆盖 |

## 一、环境依赖

- Python 3.12（后端虚拟环境 `app/.venv`，CPU 即可，无需 GPU）
- 依赖包：`scikit-learn==1.5.2`、`joblib`、`numpy`（已包含在后端依赖中）

```powershell
cd app
.\.venv\Scripts\Activate.ps1
python -c "import sklearn, joblib, numpy; print(sklearn.__version__)"
```

## 二、数据准备（合成数据，无外部数据集文件）

两个训练任务的数据均在脚本内合成、由规则自动打伪标签，**不读取任何数据集文件**：

**文本任务（train_text.py）**
- 采样：默认 20000 份 90 题模拟答卷（混合分布：50% 均匀 1-5 / 30% 偏低 / 20% 偏高），环境变量 `RF_TEXT_SAMPLES` 覆盖；
- 标签：每因子按中国常模 Z 分数规则 `rule_factor_severity` 分级 → 0 正常 / 1 轻度 / 2 中度 / 3 重度 / 4 极重；
- 特征（14 维，`predictor.text_feature`）：该因子各题原始分（升序，不足 13 题补 0）+ 因子均分；
- 因子映射与常模：`predictor.FACTOR_MAP` / `predictor.CHINA_NORM`（金华等 1986，与前端题库口径一致）。

**视频任务（train_video.py）**
- 采样：默认 30000 条聚合级 metrics（情绪 Dirichlet + AU Beta 分布，对齐 py-feat 真实输出），环境变量 `RF_VIDEO_SAMPLES` 覆盖；
- 标签：`rule_dominant_emotion`（帧级投票 + 微笑修正 AU12≥0.3 且 AU06≥0.2 → happiness）→ 7 类；
- 特征（23 维，`predictor.video_feature`）：8 个关注 AU 的 mean + 8 个 max（AU01/04/06/12/15/20/25/45）+ 6 情绪 mean + face_activity。

## 三、快速开始

在 `app` 目录下激活虚拟环境后以模块方式运行（否则 `from rf import ...` 失败）：

```powershell
cd app
.\.venv\Scripts\Activate.ps1
$env:RF_TEXT_SAMPLES = "20000"
$env:RF_VIDEO_SAMPLES = "30000"
python -m rf.train_text
python -m rf.train_video
```

## 四、模型参数详解

两个训练脚本的 RandomForestClassifier 显式配置**完全相同**（固化于源码，无 CLI 入口）：

| 参数 | 值 | 说明 |
|---|---|---|
| `n_estimators` | 200 | 决策树数量 |
| `class_weight` | "balanced_subsample" | 按袋采样类别频率自动加权（伪标签类别不均衡） |
| `random_state` | 42 | 随机种子（采样与森林均可复现） |
| `n_jobs` | -1 | 全核并行 |
| `max_depth` / `min_samples_split` / `max_features` | 未显式设置 | sklearn 默认（不限深度 / 2 / 1.0） |

可调项（环境变量）：

| 变量 | 默认 | 作用 |
|---|---|---|
| `RF_TEXT_SAMPLES` | 20000 | 文本任务采样答卷份数（每因子各 20000 行） |
| `RF_VIDEO_SAMPLES` | 30000 | 视频任务合成样本条数 |
| `RF_MODEL_DIR` | `app/models/rf` | 模型输出目录 |

质量门槛（不达标**不写模型文件**，防止劣质模型上线）：

| 任务 | 门槛 | 未达标处理 |
|---|---|---|
| 文本 | 每因子训练准确率 ≥ 99.5% | 打印警告、跳过该因子；全部达标才更新 meta.json |
| 视频 | 整体准确率 ≥ 95% | 打印提示、不写 emotion_rf.joblib |

## 五、训练与评估

- 训练评估：控制台输出 accuracy_score + classification_report（逐因子 / 整体）；
- 质量门槛不达标不写模型文件，训练日志即最终评估口径。

## 六、模型导出

- 输出目录：`rf.settings.RF_MODEL_DIR`，默认 `app/models/rf`（已加入 `.gitignore`，不入库）；
- 持久化：`joblib.dump`（协议兼容 sklearn 版本校验）；
- 命名规则（固定文件名，重训即覆盖）：

```
app/models/rf/
├── scl90_躯体化.joblib … scl90_其他.joblib   # 10 个因子分类器（中文因子名）
├── emotion_rf.joblib                          # 视频主导情绪分类器
└── meta.json                                  # sklearn_version / 特征维度 / 类别 / trained_at_*
```

- `meta.json` 版本契约：记录训练时 `sklearn_version`，推理加载校验**主次版本一致**，不一致自动回退规则。

## 七、业务对接

推理入口全部走 `rf/predictor.py`（惰性单例：首次调用加载、进程内缓存；任一文件缺失/异常 → 置不可用、静默回退规则，不向业务层抛异常）：

| 调用方 | 接口 | 场景 |
|---|---|---|
| POST `/api/test/submit` | `predictor.text_feature` + `predict_factor_severity` | SCL-90 十因子严重程度：模型为主、Z 分数规则兜底，结果标记严重程度来源（rf/规则） |
| POST `/api/face/analyze` | `predictor.video_feature` + `predict_emotion` | 主导情绪判定，异常回退投票规则 |

重训后生效：重启 Flask 进程（模型仅进程首次调用时加载）。

## 八、常见问题

| 症状 | 原因 | 处理 |
|---|---|---|
| `ModuleNotFoundError: No module named 'rf'` | 未在 `app` 目录运行，或直接 `python rf/train_text.py` | `cd app` 后执行 `python -m rf.train_text` |
| 后端日志「未找到模型文件…使用规则判定」 | 未训练或模型目录不对 | 按第三章训练后重启 Flask |
| 「sklearn 版本与训练时不一致，回退规则判定」 | 推理环境 sklearn 版本 ≠ meta.json 记录 | 对齐版本或重训刷新 meta.json |
| 准确率低于门槛、未写模型 | 样本量不足 | 调大 `RF_TEXT_SAMPLES` / `RF_VIDEO_SAMPLES` 重训 |
| 报告「严重程度来源」全是「规则」 | 模型未加载成功 | 重训 + 重启 Flask 后重新提交测评验证 |