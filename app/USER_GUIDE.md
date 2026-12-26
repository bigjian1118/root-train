# 「心晴」使用文档

> 校园 AI 心理健康测评系统（作品名称：基于多模态感知的校园 AI 心理健康服务平台）部署、使用与训练说明
> 配套文档：仓库根目录 `README.md`（项目介绍与从零部署）、`app/README.md`（系统详细说明）、`app/rf/README.md`（随机森林模块）

---

## 一、系统要求

| 项目 | 要求 |
|---|---|
| 运行平台 | Windows 10 或 Windows 11（64 位） |
| 处理器 / 内存 | 4 核及以上 x86 处理器；内存 8GB 及以上（推荐 16GB） |
| 图形处理器 | 无需独立显卡；端侧表情识别使用浏览器 WebGL / WASM |
| 磁盘空间 | 可用空间不低于 10GB（含依赖与本地模型资源） |
| 基础软件 | Python 3.12（64 位）、Node.js 20 及以上、PostgreSQL 16.13、pgvector 0.2.5 扩展 |
| 本地模型 | BGE-M3（嵌入服务，CPU，8001 端口）、py-feat 0.6.1（视频分析网关，CPU，8002 端口） |
| 在线 API | DeepSeek 对话模型 API（必需，文本生成）；火山引擎豆包语音 ASR（可选，未配置则隐藏语音入口） |
| 浏览器 | Edge、360 极速浏览器（Chromium 内核） |

---

## 二、首次部署（从零开始）

完整步骤见仓库根目录 `README.md` 第三章「部署指南」，要点如下。

### 1. 安装基础软件

1. **Python 3.12**（64 位）：安装时勾选 `Add python.exe to PATH`；
2. **Node.js 20 及以上**（64 位，自带 npm）；
3. **PostgreSQL 16.13**（64 位）及 **pgvector 0.2.5** 扩展：安装并启动 PostgreSQL 服务，将 `vector.dll` 放入 `lib/`、`vector.control` 与 SQL 文件放入 `share/extension/`；
4. 在 `psql` 中初始化角色与数据库：

```sql
CREATE ROLE psy LOGIN PASSWORD 'psy';
CREATE DATABASE psy OWNER psy;
\c psy
CREATE EXTENSION IF NOT EXISTS vector;
```

### 2. 安装项目依赖

后端（在 `app` 目录下）：

```powershell
cd app
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install "numpy<2"
pip install -r requirements.txt
pip install FlagEmbedding torch py-feat==0.6.1
```

前端（在 `app\web` 目录下）：

```powershell
cd app\web
npm install
```

### 3. 下载本地模型

仅需下载 **BGE-M3** 与 **py-feat** 两个本地模型（其余全部为 API 调用）：

```powershell
# BGE-M3：下载 BAAI/bge-m3 到仓库根目录 models\bge-m3
pip install huggingface_hub
huggingface-cli download BAAI/bge-m3 --local-dir ..\models\bge-m3
```

py-feat 0.6.1 已包含表情与动作单元模型资源；首次加载时 torch 会下载 resnet18 骨干权重 `resnet18-f37072fd.pth`，将 `TORCH_HOME` 指向仓库根目录 `models\pyfeat\torch_home` 即可（可联网自动下载，或离线时提前放入该权重文件）。

端侧 MediaPipe 的 `face_landmarker.task` 与 WASM 文件已随仓库提供，位于 `app\web\public\mediapipe\`。

### 4. 配置环境变量

在 `app` 目录下复制模板并填写：

```powershell
cd app
Copy-Item .env.example .env
```

在 `app\.env` 中至少确认以下配置：

| 变量 | 填写说明 |
|---|---|
| `DATABASE_URL` | `postgresql+psycopg://psy:psy@127.0.0.1:5432/psy` |
| `LLM_PROVIDER` | `remote`（调用 DeepSeek 对话模型 API）；离线演示可设 `mock` |
| `REMOTE_BASE_URL` / `REMOTE_MODEL` | `https://api.deepseek.com/v1` / `deepseek-chat` |
| `REMOTE_API_KEY` | DeepSeek API 密钥 |
| `EMBEDDING_BASE_URL` / `EMBEDDING_MODEL` / `EMBEDDING_DIM` | `http://127.0.0.1:8001/v1` / `BGE-M3` / `1024` |
| `PYFEAT_GATEWAY_URL` | `http://127.0.0.1:8002` |
| `VOLC_ASR_API_KEY` | 火山引擎豆包语音密钥（可选，留空自动隐藏语音按钮） |
| `PORT` / `HOST` | `6007` / `127.0.0.1` |
| `UPLOAD_DIR` | `uploads`（相对 `app` 目录，用于视频临时文件） |
| `SESSION_COOKIE_SECURE` | 本地 `http://localhost` 设 `0`；启用 HTTPS 后设 `1` |

### 5. 启动服务

按以下顺序在各终端启动（也可以在依赖、模型、`.env` 就绪后直接运行 `run\启动.bat`）：

```powershell
# 终端 1：本地 BGE-M3 嵌入服务（:8001）
cd app
.\.venv\Scripts\Activate.ps1
python embed_service.py

# 终端 2：本地 py-feat 视频分析网关（:8002）
cd app
.\.venv\Scripts\Activate.ps1
$env:TORCH_HOME = "..\models\pyfeat\torch_home"
python pyfeat_gateway.py

# 终端 3：Flask 后端（:6007）
cd app
.\.venv\Scripts\Activate.ps1
python run_server.py

# 终端 4：Next.js 前端（:6006）
cd app\web
$env:BACKEND_URL = "http://127.0.0.1:6007"
npm run build
npx next start -p 6006
```

首次部署后建立知识库向量索引（需 BGE-M3 服务已启动）：

```powershell
cd app
.\.venv\Scripts\Activate.ps1
flask --app server reindex-rag
```

### 6. 验证

```powershell
curl.exe http://127.0.0.1:6007/api/health      # Flask 正常
curl.exe http://127.0.0.1:6007/api/config      # 返回三人群配置 JSON
curl.exe http://127.0.0.1:8001/v1/models       # 嵌入服务正常（返回 BGE-M3）
curl.exe http://127.0.0.1:8002/health          # 视频网关正常（detector_loaded 首次分析后为 true）
```

浏览器访问 <http://localhost:6006>，注册账号（手机号 + 密码）即可使用。局域网其他电脑访问视频测评需走 HTTPS（可在 `run` 目录生成自签证书后运行 `https_proxy.js`，端口 8443）。

---

## 三、日常启动、停止与数据重置

### 一键脚本（依赖与模型已按第二章准备完毕）

| 脚本 | 作用 |
|---|---|
| `run\启动.bat` | 使用 `app\.venv` 与系统 Node.js 依次启动 `embed_service.py`（8001）、`pyfeat_gateway.py`（8002）、`run_server.py`（6007）、前端（6006）；必要时自动构建前端 |
| `run\停止.bat` | 停止 8001 / 8002 / 6006 / 6007 / 8443 端口上的本系统进程；不停系统 PostgreSQL 服务 |
| `run\make_cert.py` + `run\https_proxy.js` | 生成自签证书并启动 8443 HTTPS 代理（局域网摄像头访问可选） |

### 清空业务数据（演示前重置，可选）

在 `app` 目录下激活虚拟环境后执行：

```powershell
cd app
.\.venv\Scripts\Activate.ps1
python reset_data.py          # 打印各表行数，输入 YES 确认后执行
python reset_data.py --force  # 跳过确认，一键执行
```

- **清空**：学生/教师账号、任教班级绑定与审计日志、SCL90/视频/AI 报告、预约与可约时段、素材与 AI 方案任务、师生倾诉会话与消息、账号注销流水、教师自建文章，以及素材等非内置 RAG 切片；
- **保留**：`articles` 表中 id 以 `seed-` 开头的系统内置文章、内置文章切片与 `source_type=knowledge` 的内置知识切片；
- 不修改表结构、不重建数据库，全部删除在同一事务内完成，任一表失败自动回滚；执行前建议先备份数据库；
- 清空后如需恢复素材 AI 召回的向量索引，可执行 `flask --app server reindex-rag`。

---

## 四、功能使用指南

### 4.1 学生端

| 功能 | 入口 | 操作说明 |
|---|---|---|
| 注册/登录 | `/login` | 注册需填写**手机号 + 密码**（手机号：大陆 11 位，学生/教师全局唯一；密码 6-20 位并含复杂度实时校验），另填姓名/学号（工号）/班级；系统仍自动分配账号作为备用登录方式。登录支持「手机号或系统账号 + 密码」 |
| 场景化心理测评 | `/test` | 选人群（小学/中学/大学）→ **一题一页**作答（选中自动跳下一题，可回看上题）→ 末题提交即出十因子分、常模 Z 分数与严重程度分级；危机条目独立阈值自动预警 |
| 视频面部情绪分析 | `/face` | 开摄像头 → 录制 10 秒视频 → 上传分析 → 情绪分布、AU 指标、心态曲线与四分级指标卡；**报告生成后原始视频即时删除** |
| 个人整合报告 | `/student/reports` | 文本 + 视频双通道同页呈现，左侧历史一键切换 |
| AI 聊天陪伴 | `/chat` | 多轮心理陪伴对话，危机话题自动引导转介 |
| 咨询预约 | `/appointment` | 查看教师可约时段 → 提交预约 → 教师审批后生效，可取消 |
| 师生倾诉 | `/msg` | 与绑定教师一对一私密留言，进入会话后自动标记已读 |
| 心理科普 | `/articles` | 内置文章 + 教师发布文章 |
| 个人中心 | `/profile` | 修改姓名等资料；手机号作为登录凭据只读展示；**账号安全**模块可发起即时永久注销：准入校验（未完成预约阻断）→ 风险告知勾选 → 输入指定确认文案 + 密码 → 立即执行，无冷静期、不可恢复；注销后跳转结果页 |

### 4.2 教师端

| 功能 | 入口 | 说明 |
|---|---|---|
| 班级测评管理 | `/teacher/reports` | 绑定班级（支持多班）、全部测评记录总览、危机信号学生置顶标红 |
| 学生报告专业视图 | 报告页教师视角 | KPI 卡、十因子条、情绪趋势、AU 全套专业指标 |
| AI 干预建议 | 学生报告页按钮 | 双通道数据交叉印证，实时生成「状态分析 + 分维度干预方案」，只读不改原始数据 |
| 预约审批 | `/teacher/appointment` | 时段增删、预约同意/拒绝 |
| 文章/素材管理 | `/teacher/articles`、`/teacher/materials` | 发布科普推文、上传班会/活动素材 |
| 倾诉回复 | `/teacher/msg` | 与学生私信 |
| 注销申请查看 | `/api/teacher/account-deletions` | 只读列表：可查看注销记录/流水号/IP/校验方式，不支持代他人注销 |
| 账号安全（注销入口） | 工作台页底 | 教师即时永久注销：阻断校验（待审批预约/开放时段）→ 双重确认 → 立即执行；名下素材保留并匿名化创建者，班级关联解除 |

---

## 五、随机森林模型训练（可选）

随机森林为可选增强：未训练或模型加载失败时，系统自动回退规则判定，不影响完整运行。训练仅需 CPU。

```powershell
cd app
.\.venv\Scripts\Activate.ps1
$env:RF_TEXT_SAMPLES = "20000"    # 文本任务合成答卷份数（可选，默认 20000）
$env:RF_VIDEO_SAMPLES = "30000"   # 视频任务合成样本条数（可选，默认 30000）
python -m rf.train_text
python -m rf.train_video
```

- 原理：规则蒸馏——用中国常模 Z 分数规则 / 情绪投票规则对合成数据打伪标签，训练 `RandomForestClassifier`（200 棵树，随机种子 42，完全可复现）；
- 质量门槛：文本每因子准确率 ≥99.5%、视频 ≥95%，不达标不写模型文件；
- 产物：默认写入 `app\models\rf\` 下的 `scl90_*.joblib`（10 个因子）+ `emotion_rf.joblib` + `meta.json`，可用环境变量 `RF_MODEL_DIR` 指定其他目录；
- 重训后重启 Flask 进程生效；详细说明见 `app/rf/README.md`。

---

## 六、目录结构

```
XinXinXR/
├── app/                         # 项目主目录（后端 + 前端源码）
│   ├── server/                  # Flask 后端：api/ services/ models/ Agent/RAG
│   ├── web/                     # Next.js 前端（App Router + ECharts）
│   ├── rf/                      # 随机森林训练与推理（rf/README.md）
│   ├── embed_service.py         # 本地 BGE-M3 嵌入服务（:8001）
│   ├── pyfeat_gateway.py        # py-feat 视频分析网关（:8002）
│   ├── run_server.py            # Flask 后端启动入口（:6007）
│   ├── reset_data.py            # 清空业务数据（保留内置文章）
│   ├── requirements.txt         # 后端依赖清单
│   ├── .env.example             # 环境变量模板
│   ├── README.md                # 系统详细说明
│   └── USER_GUIDE.md            # 本文档
├── run/                         # Windows 启停脚本、HTTPS 代理与证书脚本
├── models/                      # 本地模型权重：bge-m3、pyfeat（自行下载，不入库）
└── data/                        # 数据库数据目录（自行准备，不入库）
```

---

## 七、常见问题

| 现象 | 可能原因 | 处理 |
|---|---|---|
| 浏览器打开 6006 一直转圈或 502 | 前端未构建，或 Flask 6007 未启动 | 确认先启动 `run_server.py`（6007），再在 `app\web` 执行 `npm run build` 并 `npx next start -p 6006` |
| 修改后端端口后接口失效 | `BACKEND_URL` 在 `next build` 时固化 | 修改后重新执行 `npm run build` |
| 视频测评无法打开摄像头 | 非 `localhost` 的 HTTP 页面不属于 HTTPS 安全上下文 | 本机用 <http://localhost:6006>；局域网经 8443 HTTPS 代理访问 |
| 视频分析提示无法连接分析服务 | `pyfeat_gateway.py`（8002）未启动或仍在加载 | 查看 8002 终端日志，首次加载 Detector 约 30~60 秒，就绪后重试 |
| 视频分析报 py-feat 兼容错误 | py-feat 0.6.1 与 numpy 2.x 不兼容 | 执行 `pip install "numpy<2"` 后重启网关 |
| 嵌入服务启动慢或报连接失败 | BGE-M3 在 CPU 上首次加载需 1~5 分钟，或 `models\bge-m3` 路径不对 | 确认模型文件位于仓库根目录 `models\bge-m3`，等待 8001 就绪；校验 `curl.exe http://127.0.0.1:8001/v1/models` |
| `flask --app server reindex-rag` 报 8001 Connection refused | 嵌入服务尚未启动 | 先启动 `embed_service.py` 再重建索引 |
| AI 聊天无响应 | `.env` 中未配置 DeepSeek 密钥或 `LLM_PROVIDER=mock` | 确认 `LLM_PROVIDER=remote`、`REMOTE_API_KEY` 已填写且本机可访问 DeepSeek 接口 |
| 数据库连接失败 5432 Connection refused | PostgreSQL 服务未启动，或未创建角色/数据库 | 在“服务”中启动 `postgresql-x64-16`；按第二章 SQL 建角色、建库并启用 `vector` 扩展 |
| 报告“严重程度来源”全是“规则” | 随机森林模型未训练或加载失败 | 按第五章训练后重启 Flask；若仍回退，检查 `sklearn` 版本与 `meta.json` 记录是否一致 |
| 语音入口看不到 | 未配置火山引擎 ASR 密钥 | 属正常现象；需要语音输入时在 `.env` 填写 `VOLC_ASR_API_KEY`（或旧版 `APP_KEY` + `ACCESS_KEY`）后重启 Flask |
| 启动脚本提示端口被占用 | 8001/8002/6006/6007/8443 已有进程监听 | 先运行 `run\停止.bat`，或手动结束占用端口的进程后重试 |