# 基于多模态感知的校园 AI 心理健康服务平台

![版本](https://img.shields.io/badge/version-v4.2-informational)
![前端](https://img.shields.io/badge/Next.js-14-black)
![后端](https://img.shields.io/badge/Flask-3.0%20%2B%20SQLAlchemy%202.0-green)
![数据库](https://img.shields.io/badge/PostgreSQL-16.13%20%2B%20pgvector%200.2.5-blue)
![模型](https://img.shields.io/badge/LLM-DeepSeek%20API%20%7C%20BGE--M3%20%7C%20py--feat-blueviolet)

---

## 在线演示

- 演示网址：<https://118.31.104.229>
- 学生端体验账号：`19900000001`，密码：`19900000001`
- 教师端体验账号：`19911111111`，密码：`19911111111`

## 一、项目简介

校园心理健康工作长期存在**普查效率低、隐性情绪问题识别滞后、量表结果难以转译为可执行建议**三个瓶颈。本系统基于 SCL-90 标准化量表与视频面部情绪双通道采集，结合 DeepSeek 大模型服务、RAG 知识检索与 Agent 智能调度，在普通 Windows 电脑上完成部署运行，提供：

1. **文本量表通道**：SCL-90 在线测评（学生/教师/家长三人群场景化题库），后端按中国常模完成标准化计分、因子聚合、Z 分数分级与危机条目判定；随机森林模型可用时覆盖因子严重程度，缺失或异常时自动回退规则分级；
2. **视频面部情绪通道**：录制 10 秒面部视频，录制过程中浏览器端 MediaPipe FaceLandmarker 本地实时推理（约 10fps，展示六类情绪占比，视频帧只在本地处理、不上传预览帧，模型与 WASM 随仓库离线部署）；提交后由后端 py-feat 0.6.1 网关逐帧分析，输出八组面部动作单元强度与七类情绪概率（按六类基本情绪口径映射），生成通俗化状态报告；端侧识别失败时自动降级，不影响录制与上传；
3. **Agent 智能层**：大模型统一调用远程 DeepSeek 对话模型 API（OpenAI 兼容接口，无本地 GPU 依赖），自主调度 4 个工具（`rag_search` / `calculate_score` / `get_student_report` / `save_student_report`），结合本地 BGE-M3 嵌入服务（CPU，8001 端口，1024 维）+ PostgreSQL pgvector（HNSW 余弦）与 jieba 关键词双路召回、RRF 融合检索生成回答，SSE 流式推送；`server/mcp_server.py` 以 stdio 协议开放检索、计分与报告工具；
4. **教师端闭环**：班级报告工作台（KPI 下钻、风险四级分层）、未测名单提醒、AI 干预建议、教师跟进效果复盘、咨询预约、师生私密倾诉、AI 安全兜底管理，形成「筛查预警 → 干预跟进 → 效果复盘」闭环。

详细接口清单、数据库表结构、Agent/RAG 机制见 [app/README.md](app/README.md)。

## 二、技术架构

```
┌──────────────────────────────────────────────────────────────┐
│ 前端层  Next.js 14 + React 18 + TypeScript 5（:6006）          │
│   TailwindCSS ｜ TanStack Query ｜ Zustand ｜ ECharts 5       │
│   MediaPipe FaceLandmarker 端侧实时表情推理（本地 WASM/模型）   │
└───────────────────────────┬──────────────────────────────────┘
                            │ HTTP / SSE（同源代理，:6006）
┌───────────────────────────▼──────────────────────────────────┐
│ 后端层  Python 3.12 + Flask 3 + SQLAlchemy 2.0（:6007）        │
│   手写 Agent 调度循环 ｜ 4 工具 ｜ SSE 流式 ｜ MCP 服务         │
└───────┬───────────────────────────────┬──────────────────────┘
        │                ┌──────────────┴───────────────────────┐
┌───────▼─────────────┐  │ AI 服务层（本机 + 远程）               │
│ 数据存储层           │  │  大模型：DeepSeek 对话模型 API（远程）  │
│ PostgreSQL 16.13    │  │  嵌入：本地 BGE-M3 服务（CPU，:8001）   │
│ + pgvector 0.2.5    │  │  视频：本地 py-feat 0.6.1 网关（:8002） │
│ （HNSW 余弦，:5432） │  │  语音：火山引擎豆包语音 ASR（API，可选）│
└─────────────────────┘  └──────────────────────────────────────┘
```

| 层 | 技术选型 |
|---|---|
| 前端 | Next.js 14（App Router）、React 18、TypeScript 5、TailwindCSS 3、TanStack Query 5、Zustand 4、ECharts 5；端侧 MediaPipe FaceLandmarker 本地推理 |
| 后端 | Python 3.12、Flask 3、SQLAlchemy 2.0、psycopg 3.2 |
| 数据库 | PostgreSQL 16.13 + pgvector 0.2.5（业务数据与向量同库，HNSW 余弦索引） |
| 大模型 | DeepSeek 对话模型 API（远程调用，OpenAI 兼容接口，唯一文本生成引擎；无本地 GPU 依赖，支持 mock 离线演示） |
| 嵌入与检索 | 本地 BGE-M3 服务（CPU，8001 端口，1024 维）+ jieba 关键词双路召回、RRF 融合 |
| 视频分析 | 本地 py-feat 0.6.1 网关（8002 端口，torch、imageio-ffmpeg）+ MediaPipe 端侧实时六类表情识别（本地化模型，无 CDN） |
| 语音 | 火山引擎豆包语音录音文件识别（5MB 与 60 秒上限；可选，未配密钥自动隐藏入口） |
| 部署 | Windows 10/11（64 位）单机部署：Python 3.12 虚拟环境 + Node.js + PostgreSQL 16.13（pgvector 0.2.5），各服务以本机进程方式运行 |
| 运行环境 | 普通 Windows 10/11（64 位）台式机或笔记本：4 核及以上 x86 处理器、内存 8GB 及以上（推荐 16GB）、无需独立显卡、可用磁盘空间不低于 10GB；可访问 DeepSeek 接口，离线时本地测评与数据功能可用；测试环境 Edge、360 极速浏览器 |

## 三、部署指南

### 3.1 部署环境

**硬件环境**

| 项目 | 要求 |
|---|---|
| 运行设备 | 普通 Windows 台式机或笔记本，Windows 10 或 Windows 11（64 位） |
| 系统处理器 | 4 核及以上 x86 处理器 |
| 运行内存 | 8GB 及以上（推荐 16GB） |
| 图形处理器 | 无需独立显卡，大模型走 DeepSeek 远程接口；端侧使用 WebGL 或 WASM |
| 硬盘存储 | 可用空间不低于 10GB（含依赖与本地模型资源） |
| 网络环境 | 可访问 DeepSeek 接口；离线时本地测评与数据功能可用 |

**软件环境**

| 项目 | 要求 |
|---|---|
| 运行平台 | Windows 10 或 Windows 11（64 位） |
| 基础软件 | Python 3.12、Node.js 20 及以上、PostgreSQL 16.13、pgvector 0.2.5 扩展 |
| 前端技术栈 | Next.js 14、React 18、TypeScript 5、TailwindCSS 3、ECharts 5、TanStack Query 5、Zustand 4 |
| 后端技术栈 | Python 3.12、Flask 3、SQLAlchemy 2.0、psycopg 3.2 |
| 大模型服务 | DeepSeek 对话模型 API（远程调用，OpenAI 兼容接口） |
| 嵌入服务 | 本地 BGE-M3 服务（CPU，8001 端口，1024 维） |
| 视频分析服务 | Python 3.12、py-feat 0.6.1、torch、imageio-ffmpeg（8002 端口） |
| 语音识别服务 | 火山引擎豆包语音录音文件识别（5MB 与 60 秒上限，可选） |
| 测试环境 | Edge 浏览器、360 极速浏览器（Chromium 内核） |

### 3.2 仓库结构

```
XinXinXR/
├── app/          # 后端（server/）与前端（web/）源码、依赖清单、环境变量模板
├── models/       # 本地模型权重目录：BGE-M3、py-feat（不入库，需下载）
├── run/          # 本地启停脚本与 HTTPS 代理（可选）
└── data/         # 数据库数据目录（不入库）
```

系统本地模型仅需 **BGE-M3**（本地嵌入服务）与 **py-feat**（本地视频分析网关）两个；大模型（DeepSeek）与语音识别（火山引擎豆包语音）通过 API 调用，无需下载模型权重。

### 3.3 安装基础软件

1. **Python 3.12**（64 位）：安装时勾选 `Add python.exe to PATH`；
2. **Node.js 20 及以上**（64 位，自带 npm）；
3. **PostgreSQL 16.13**（64 位）及 **pgvector 0.2.5** 扩展：安装并启动 PostgreSQL 服务，确认扩展文件已放入 PostgreSQL 安装目录（`vector.dll` 位于 `lib/`，`vector.control` 与 SQL 文件位于 `share/extension/`），使 `CREATE EXTENSION vector` 可用；
4. **浏览器**：Edge 或 360 极速浏览器（Chromium 内核）。

初始化数据库角色与数据库（在 PostgreSQL 的 `psql` 中执行）：

```sql
CREATE ROLE psy LOGIN PASSWORD 'psy';
CREATE DATABASE psy OWNER psy;
\c psy
CREATE EXTENSION IF NOT EXISTS vector;
```

### 3.4 安装项目依赖

后端（在 `app` 目录下创建 Python 3.12 虚拟环境并安装依赖）：

```powershell
cd app
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
pip install FlagEmbedding torch py-feat==0.6.1
```

说明：`requirements.txt` 包含 Flask 3、Flask-SQLAlchemy、SQLAlchemy 2.0、psycopg 3.2、pgvector、jieba、mcp、scikit-learn 1.5.2、joblib、imageio、imageio-ffmpeg 等；`FlagEmbedding` 用于本地 BGE-M3 嵌入服务（`embed_service.py`）；`py-feat==0.6.1` 与 `torch` 用于本地视频分析网关（`pyfeat_gateway.py`）。py-feat 0.6.1 需搭配 `numpy<2`（或按 `np.mat` 兼容说明修改），建议在安装前执行 `pip install "numpy<2"`。

前端（在 `app\web` 目录下安装依赖）：

```powershell
cd app\web
npm install
```

### 3.5 下载本地模型

**BGE-M3 嵌入模型**：下载 `BAAI/bge-m3` 权重到仓库根目录 `models\bge-m3`（目录内应包含 `config.json`、`pytorch_model.bin`、`tokenizer.json` 等文件）：

```powershell
pip install huggingface_hub
huggingface-cli download BAAI/bge-m3 --local-dir models\bge-m3
```

**py-feat 视频分析模型**：`pip install py-feat==0.6.1` 已包含 `feat` 包内的表情与动作单元模型资源；首次加载时 torch 会下载 resnet18 骨干权重 `resnet18-f37072fd.pth` 到 `TORCH_HOME\hub\checkpoints\`，提前将 `TORCH_HOME` 指向 `models\pyfeat\torch_home` 即可（可联网自动下载，或离线时提前放入该权重文件）。

**端侧 MediaPipe 模型**：`face_landmarker.task` 模型与 WASM 文件已随仓库提供，位于 `app\web\public\mediapipe\`，无需额外下载。

### 3.6 配置环境变量

在 `app` 目录下由模板生成 `app\.env` 并填写实际配置（`app\.env` 已被 `.gitignore` 排除，不纳入版本仓库）：

```powershell
cd app
Copy-Item .env.example .env
```

| 变量 | 配置说明 |
|---|---|
| `DATABASE_URL` | `postgresql+psycopg://psy:psy@127.0.0.1:5432/psy` |
| `LLM_PROVIDER` | `remote`（调用 DeepSeek 对话模型 API）；`mock` 为离线演示态 |
| `REMOTE_BASE_URL` / `REMOTE_MODEL` | `https://api.deepseek.com/v1` / `deepseek-chat` |
| `REMOTE_API_KEY` | DeepSeek API 密钥（AI 聊天/报告解读必需） |
| `EMBEDDING_BASE_URL` / `EMBEDDING_API_KEY` / `EMBEDDING_MODEL` | `http://127.0.0.1:8001/v1` / `EMPTY` / `BGE-M3`（1024 维，本地 CPU 推理） |
| `PYFEAT_GATEWAY_URL` | `http://127.0.0.1:8002`（本地 py-feat 视频分析网关） |
| `VOLC_ASR_API_KEY` | 火山引擎豆包语音密钥（可选，留空自动隐藏语音按钮） |
| `HOST` / `PORT` | `127.0.0.1` / `6007`（Flask API 监听地址） |
| `UPLOAD_DIR` | `uploads`（相对 `app` 目录，用于视频临时文件） |
| `AI_ENABLED` | `1`（启用 AI 功能） |
| `SECRET_KEY` | 会话签名密钥；留空则首次启动自动生成随机密钥并落盘 `app/data/.secret_key` |
| `SESSION_COOKIE_SECURE` | 本地 `http://localhost` 访问设为 `0`；启用 HTTPS 后设为 `1` |

### 3.7 启动服务

按以下顺序在本机启动各服务（每个服务单独打开终端，均先 `cd app` 并激活 `.venv`）：

1. **PostgreSQL（:5432）**：在“服务”中确认 `postgresql-x64-16` 服务已启动（或用 `pg_ctl start` 启动）；
2. **本地 BGE-M3 嵌入服务（:8001）**：

```powershell
cd app
.\.venv\Scripts\Activate.ps1
$env:EMBED_MODEL_PATH = "..\models\bge-m3"
python embed_service.py
```

3. **本地 py-feat 视频分析网关（:8002）**：

```powershell
$env:TORCH_HOME = "..\models\pyfeat\torch_home"
python pyfeat_gateway.py
```

4. **Flask 后端（:6007）**：

```powershell
$env:HOST = "127.0.0.1"
$env:PORT = "6007"
python run_server.py
```

后端启动时自动执行 `CREATE EXTENSION IF NOT EXISTS vector` 与建表（首次启动自动完成，无需手工建表）。首次部署后，另开终端建立知识库向量索引（需 BGE-M3 嵌入服务已启动）：

```powershell
cd app
.\.venv\Scripts\Activate.ps1
flask --app server reindex-rag
```

5. **Next.js 前端（:6006）**：

```powershell
cd app\web
$env:BACKEND_URL = "http://127.0.0.1:6007"
npm run build
npx next start -p 6006
```

6. **访问系统**：浏览器打开 <http://localhost:6006>。本机 `localhost` 属于 HTTPS 安全上下文，可直接使用摄像头完成视频测评；局域网其他电脑访问视频测评功能时，应通过 HTTPS 访问（可配置 Nginx 或使用 `run\` 中的 HTTPS 代理与自签证书，端口 8443）。

端口速查：前端 6006 ｜ Flask API 6007 ｜ PostgreSQL 5432 ｜ 本地 BGE-M3 嵌入服务 8001 ｜ py-feat 网关 8002。

### 3.8 运行说明

- **视频测评摄像头**：本机通过 <http://localhost:6006> 访问；局域网其他电脑需通过 HTTPS 访问（如 <https://localhost:8443>）；
- **AI 聊天无响应**：确认 `app\.env` 中 `LLM_PROVIDER=remote`、`REMOTE_API_KEY` 与 `AI_ENABLED=1` 已正确配置，且本机可访问 DeepSeek 接口；
- **嵌入服务首次加载较慢**：BGE-M3 在 CPU 上加载需 1~5 分钟，8001 端口就绪前 RAG 检索不可用；
- **端口变更**：`BACKEND_URL` 在 `next build` 时固化进前端产物，修改后端端口后需重新执行 `npm run build`；
- **启动失败**：确认 PostgreSQL 服务已运行且 6006/6007/8001/8002 端口未被占用，并查看对应服务的终端日志。

## 四、团队信息

- 团队名称：芯心向荣
- 团队编号：44573
- 参赛赛事：2026 年第九届传智杯全国大学生数智创新与 AI 应用大赛
- 作品名称：基于多模态感知的校园 AI 心理健康服务平台

| 姓名 | 角色 |
|---|---|
| 徐斌宸 | 项目负责人 |
| 王博奕 | 团队成员 |
| 邓钰函 | 团队成员 |

## 五、联系方式

- 项目邮箱：2778603706@qq.com

## 六、隐私与合规声明

- 学生心理测评数据仅存本地数据库，`data/` 目录不入库、不外传；教师端大屏仅展示匿名聚合数据，高危名单默认脱敏，仅班主任可查看完整信息；
- 视频仅用于瞬时分析：浏览器端 MediaPipe 实时推理只在本地处理、不上传预览帧；原始视频仅作为后端 py-feat 精算的临时数据，分析完成后立即删除源文件及抽帧临时文件，数据库只存聚合指标；调用 DeepSeek 接口时仅发送最小必要文本化上下文，不传输原始视频、人脸帧与音频；向量检索与业务数据均在本机完成；
- 语音识别音频仅在内存中转发不落盘；未配置密钥时语音功能自动隐藏；
- AI 输出不做医学诊断、不推荐药物治疗；本系统输出仅供参考，不能替代专业心理诊断；出现危机条目时展示援助热线并触发高危预警。