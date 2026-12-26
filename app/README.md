# 心晴 · 校园 AI 心理健康测评系统

> 面向校园场景的 AI 心理测评系统 —— SCL-90 量表 + 视频面部状态双通道采集，
> 以「Flask Agent 编排 + RAG 知识检索 + SSE 流式输出」完成测评解读、心理陪伴与教师干预闭环。

![版本](https://img.shields.io/badge/version-v4.2-informational)
![前端](https://img.shields.io/badge/Next.js-14-black)
![后端](https://img.shields.io/badge/Flask-3.0%20%2B%20SQLAlchemy%202.0-green)
![数据库](https://img.shields.io/badge/PostgreSQL-16.13%20%2B%20pgvector%200.2.5-blue)
![模型](https://img.shields.io/badge/LLM-DeepSeek%20API%20%7C%20BGE--M3%20%7C%20py--feat-blueviolet)

---

## 项目简介

校园心理健康工作长期存在三个瓶颈：**普查效率低**、**隐性情绪问题识别滞后**、**专业量表结果难以转译为可执行建议**。

本系统以「双通道采集 + Agent 智能分析」为核心：

1. **文本量表通道**：SCL-90 在线测评（学生/教师/家长三人群场景化题库），后端完成标准化计分、因子聚合、Z 分数分级、危机条目判定与随机森林辅助分级；
2. **视频状态通道**：学生录制 10 秒面部视频，浏览器端 MediaPipe FaceLandmarker 本地实时推理（约 10fps，预览帧不上传），提交后由本地 py-feat 0.6.1 网关（8002 端口）逐帧分析，输出八组面部动作单元强度与情绪概率，形成通俗化状态报告；
3. **Agent 智能层**：大模型统一调用远程 DeepSeek 对话模型 API（OpenAI 兼容接口），自主调度 4 个工具（`rag_search` / `calculate_score` / `get_student_report` / `save_student_report`），结合本地 BGE-M3 嵌入服务（CPU，8001 端口，1024 维）+ PostgreSQL pgvector 知识检索生成回答，SSE 流式推送前端；
4. **教师端**：班级测评总览（KPI 下钻、较上次对比、未测名单导出与提醒）、风险预警、AI 干预建议、教师跟进效果复盘、咨询预约、师生私密倾诉、科普文章与素材库，形成「筛查预警 → 干预跟进 → 效果复盘」闭环。

---

## 架构说明

### 分层结构

```
┌──────────────────────────────────────────────────────────────┐
│ 前端层  Next.js 14 + React 18 + TypeScript（:6006）            │
│   TailwindCSS ｜ TanStack Query ｜ Zustand ｜ ECharts / SVG    │
│   MediaPipe FaceLandmarker 端侧实时表情推理（本地 WASM/模型）   │
│   EventSource ← /api/chat/stream（SSE 打字机）                 │
└──────────────────────────┬───────────────────────────────────┘
                           │ HTTP / SSE（Next rewrites 同源代理）
┌──────────────────────────▼───────────────────────────────────┐
│ 后端层  Python 3.12 + Flask 3 + SQLAlchemy 2.0（:6007）         │
│   api/        鉴权、测评、报告、教师、聊天、预约、私信、素材、    │
│               账号注销、安全兜底、语音识别                        │
│   agent.py    手写 Agent 调度循环（非 LangGraph）              │
│   tools.py    rag_search / get_student_report /               │
│               save_student_report / calculate_score           │
│   services/   rag_service、face_service、deletion_service 等   │
└───────┬───────────────────────────────────┬──────────────────┘
        │ SQLAlchemy 2.0                    │ OpenAI 兼容协议
┌───────▼──────────────────────┐  ┌─────────▼───────────────────┐
│ 数据库层 PostgreSQL 16.13     │  │ AI 服务层（本机 + 远程）      │
│   pgvector 0.2.5 扩展         │  │  DeepSeek 对话模型 API（远程） │
│   业务表 + rag_chunk 向量表    │  │  BGE-M3 本地嵌入服务 :8001    │
│   HNSW 余弦索引               │  │  py-feat 本地网关 :8002       │
│   pg_dump 可整库备份           │  │  火山引擎豆包语音 ASR（可选）  │
└──────────────────────────────┘  └─────────────────────────────┘
```

### 数据流（一次 AI 对话）

```
前端 EventSource
  → GET /api/chat/stream?scenario&content&history
  → Agent 决策轮（大模型非流式，自主决定是否调用工具）
      ├─ rag_search：文本 → BGE-M3 embed → pgvector 余弦检索 → 返回片段
      ├─ get_student_report / save_student_report / calculate_score：SQLAlchemy 读写 PostgreSQL
      └─ 工具结果回填 messages，进入下一轮
  → 最终回答大模型流式生成
  → SSE：meta / tool_call / tool_result / delta / done
  → 前端逐字渲染；测评分数交给 ECharts 雷达图/柱状图
```

### 关键设计约束

- **RAG 与 Agent 是流程，不是模型**；BGE-M3（向量化）与大模型（生成）是两个独立服务，分别调用、互不混用；
- **Agent 循环手写**：决策轮 + 工具执行 + 结果回填，最多 `AGENT_MAX_TOOL_ROUNDS`（默认 4）轮，便于答辩讲解；
- **本地仅两个模型**：嵌入模型 BGE-M3（CPU，8001）与视频分析 py-feat 0.6.1（CPU，8002），权重置于仓库根目录 `models/`（不入库，需下载）；
- **大模型统一走 API**：文本生成全部调用远程 DeepSeek 对话模型 API，无本地 GPU 依赖；离线演示可设 `LLM_PROVIDER=mock`；
- **接口契约不变**：所有 `/api/*` 路径、请求/响应字段与旧版保持一致，前端已统一类型定义。

---

## 技术栈

| 层 | 组件 |
|---|---|
| 前端 | Next.js 14（App Router）、React 18、TypeScript 5、TailwindCSS 3、TanStack Query 5、Zustand 4、ECharts 5；端侧 MediaPipe FaceLandmarker 本地推理 |
| 后端 | Python 3.12、Flask 3、SQLAlchemy 2.0、Flask-SQLAlchemy、psycopg 3.2 |
| 数据库 | PostgreSQL 16.13 + pgvector 0.2.5（业务数据与向量同库，HNSW 余弦索引） |
| 大模型 | DeepSeek 对话模型 API（远程调用，OpenAI 兼容接口，唯一文本生成引擎；支持 mock 离线演示） |
| 嵌入与检索 | 本地 BGE-M3 服务（CPU，8001 端口，1024 维）+ jieba 关键词双路召回、RRF 融合 |
| 视频分析 | 本地 py-feat 0.6.1 网关（8002 端口，torch、imageio-ffmpeg）+ MediaPipe 端侧实时六类表情识别 |
| 语音 | 火山引擎豆包语音录音文件识别（5MB 与 60 秒上限；可选，未配密钥自动隐藏入口） |
| 算法 | scikit-learn 随机森林（因子严重程度 / 视频主导情绪，模型为主、规则兜底） |
| 部署 | Windows 10/11（64 位）单机部署：Python 3.12 虚拟环境 + Node.js 20+ + PostgreSQL 16.13（pgvector 0.2.5），各服务以本机进程方式运行 |

---

## 目录结构

```
app/
├── server/                      # Flask 后端（Flask 应用工厂 + SQLAlchemy 2.0）
│   ├── __init__.py              # create_app：注册蓝图、建表、健康检查、CLI
│   ├── config.py                # 环境变量配置（数据库 / 大模型 / 嵌入 / 视频 / RAG / Agent）
│   ├── extensions.py            # db = SQLAlchemy()
│   ├── models.py                # 业务表 + rag_chunk(pgvector)
│   ├── security.py              # PBKDF2、session、角色守卫、ID 生成
│   ├── scoring.py               # SCL-90 计分 + 常模分级 + RF 混合分级
│   ├── prompt.py                # 三人群提示词、报告/干预/Agent 提示词
│   ├── llm.py                   # 远程 DeepSeek OpenAI 兼容客户端（mock 兜底）
│   ├── embedding.py             # BGE-M3 嵌入客户端（独立模型）
│   ├── sse.py                   # SSE 事件封装
│   ├── agent.py                 # 手写 Agent 调度循环
│   ├── tools.py                 # 4 个工具函数 + OpenAI function schema
│   ├── api/                     # 蓝图：auth / config / test / report / teacher
│   │                            #       chat / article / appointment / message
│   │                            #       material / face / safety / voice / account
│   └── services/
│       ├── rag_service.py       # 切条、索引、pgvector 检索、全量重建
│       ├── knowledge_seed.py    # 内置科普/危机指引知识条目
│       ├── face_service.py      # 视频分析通道（pyfeat 本地网关 / mock）
│       ├── deletion_service.py  # 账号注销：即时永久注销与审计留痕
│       └── article_seed.py      # 文章种子数据
├── web/                         # Next.js 前端（浅蓝+青绿玻璃拟态设计体系）
│   ├── app/                     # 学生端 / 教师端 / 注册结果页路由
│   ├── components/ui/           # 基础 UI 组件
│   ├── components/business/     # AppShell、AuthGuard、BackButton、班级工作台、报告面板等
│   ├── lib/                     # api.ts、types.ts、scoring.ts、follow-up.ts、question-bank.ts
│   ├── store/use-auth-store.ts  # Zustand 登录态
│   └── public/                  # 三人群 SCL-90 题库、MediaPipe WASM 与 face_landmarker.task 模型
├── rf/                          # 随机森林：训练脚本、推理封装、规则兜底
├── embed_service.py             # 本地 BGE-M3 嵌入服务（:8001）
├── pyfeat_gateway.py            # py-feat 视频分析网关（:8002）
├── run_server.py                # Flask 启动入口（:6007）
├── reset_data.py                # 清空业务数据（保留内置文章，演示前重置）
├── mcp_client_config.example.json  # MCP 客户端接入示例
├── requirements.txt             # 后端依赖清单
├── .env.example                 # 后端环境变量模板
├── README.md                    # 本文件（系统详细说明）
└── USER_GUIDE.md                # 部署、使用与模型训练指南
```

---

## 核心接口清单

> 全部接口均为 `/api/*`，除登录/注册外要求登录态（Cookie session）；教师/学生角色由后端守卫。

### 鉴权与配置

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/auth/register` | 注册：**手机号 + 密码**（手机号大陆 11 位，学生/教师全局唯一）；入参 `phone + password + confirm_password`；系统仍自动分配账号作备用登录（8 位纯数字，`ACCOUNT_PREFIX`/`ACCOUNT_DIGITS` 可配）；返回 `{ok, account, phone, user_id, user}` |
| POST | `/api/auth/login` | 登录，入参 `identifier`（手机号或系统账号）/兼容旧字段 `account` + `password`，返回 `{ok, user}`；已注销账号返回 403 |
| POST | `/api/auth/logout` | 退出登录 |
| GET | `/api/auth/me` | 当前登录用户 |
| GET/POST | `/api/auth/profile`、`/api/auth/profile/update` | 个人资料查询/更新 |
| GET | `/api/config` | 三人群场景配置 |
| GET | `/api/health` | 健康检查 |

### 账号注销（即时永久模式，学生/教师通用）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/account/deletion/eligibility` | 注销准入校验，逐条返回阻断原因与处理路径（学生：未完成预约；教师：待审批预约/开放时段） |
| POST | `/api/account/deletion/immediate` | 即时永久注销：入参 `{password, confirm_text}`，指定确认文案全等 + 密码双重校验通过后**立即执行**；无冷静期、不可撤销 |

执行逻辑（单事务，任一步失败整体回滚）：交互数据物理删除；测评报告去标识化留存（心理档案合规）；教师公共素材保留并匿名化创建者、班级关联解除、进行中预约自动取消；账号锁定 + 注销流水号 + IP/校验方式审计留痕。条件更新命中 1 行才执行清除，重复调用幂等。

### 测评与报告

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/test/submit` | 提交 90 题答案，计分 + AI 解读 + 归档 |
| GET | `/api/student/reports` | 学生文字测评列表 |
| GET/DELETE | `/api/student/report/<id>` | 报告详情 / 删除 |
| GET | `/api/face/reports` | 视频状态报告列表 |
| GET/DELETE | `/api/face/report/<id>` | 视频报告详情 / 删除 |
| GET | `/api/ai/analyses` | AI 综合分析历史 |
| POST | `/api/ai/analysis` | 文本+视频联合分析 |
| POST | `/api/ai/intervention` | 面向班主任的干预建议 |

### Agent 对话与 RAG

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/chat/stream?scenario=&content=&history=` | **SSE**（EventSource 专用），事件 `meta/tool_call/tool_result/delta/done/error` |
| POST | `/api/chat/stream` | **SSE**（fetch 流式客户端） |
| POST | `/api/chat` | 兼容旧契约，一次性返回 `{reply}` |

### 业务管理

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/teacher/classes`、`/api/teacher/reports` | 班级列表 / 班级报告 |
| GET | `/api/teacher/report/<id>`、`/api/teacher/student/<sid>/face-reports` | 报告详情 / 学生视频报告 |
| GET/POST/PUT/DELETE | `/api/teacher/articles`、`/api/teacher/articles/<id>` | 科普文章 CRUD（写后自动重建 RAG 索引） |
| GET/POST | `/api/articles`、`/api/articles/<id>` | 学生端文章列表/详情 |
| GET/POST/DELETE | `/api/student/appointment/*` | 时段查询、预约、取消 |
| GET/POST/PUT/DELETE | `/api/teacher/appointment/*`、`/api/teacher/appointments` | 时段管理、预约审批（confirm/reject/complete） |
| GET/POST | `/api/student/msg/*`、`/api/teacher/msg/*`、`/api/msg/unread` | 师生私信与会话 |
| GET/POST | `/api/teacher/materials*` | 素材列表、详情、下载、上传 |
| POST | `/api/face/analyze` | 视频面部状态分析（multipart，分析后删除源文件） |

### 教师报告、未测名单与跟进

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/teacher/dashboard-stats` | 班级看板 KPI（含高危环比、较上次对比） |
| GET | `/api/teacher/unmeasured`、POST `/api/teacher/unmeasured/remind` | 未测名单 / 一键提醒（提醒流水去重） |
| GET | `/api/teacher/student/<sid>/reports`、`/factor-history` | 学生历史报告 / 因子轨迹 |
| GET/POST/PATCH | `/api/teacher/intervention-cases` | 跟进单查询（支持 `student_id`）、建单、更新（含 `intervention_type`） |
| GET | `/api/teacher/follow-ups` | 跟进效果聚合：跟进单 + 干预前/后报告 + `has_review` |
| POST | `/api/teacher/report/<report_id>/notify` | 高危学生一键提醒 |
| POST | `/api/teacher/class-briefing` | AI 班级简报（无 AI 时本地兜底） |

### AI 安全兜底

| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST/PUT/DELETE | `/api/safety/keywords`、`/api/safety/keywords/<id>` | 危机词表管理 |
| GET | `/api/safety/alerts`、`/api/safety/alerts/<id>` | 高危预警记录（按任教班级过滤） |

---

## 数据库表结构

PostgreSQL 16.13，启动时自动 `CREATE EXTENSION vector` 并 `db.create_all()`。

| 表 | 主键 | 关键字段 |
|---|---|---|
| `teacher` | teacher_id | name、class、job_number、account、password、login_timestamp、**account_status**（active/deleted）、deleted_at、delete_serial、delete_reason |
| `teacher_class` | seq_id | teacher_id、class_id（多班级关联） |
| `student` | student_id | name、class、student_no、account、password、latest_text_report_id、latest_video_report_id、**account_status**（active/deleted）、deleted_at、delete_serial、delete_reason |
| `scl90_text_report` | seq_id / report_id | student_id、crowd_tag、total_score、pos_item_count、risk_signal、10 因子列、gsi、psdi、item_answers |
| `video_face_report` | seq_id / video_report_id | student_id、au_json、emotion_json、landmark_json、prominent_dimension |
| `ai_analysis_report` | seq_id | student_no、student_class、text_report_id、video_report_id、ai_content |
| `counseling_slots` | id | teacher_id、date、time_slot、max_capacity、current_count、status |
| `appointments` | id | slot_id、student_id、teacher_id、reason、status、reply、teacher_time |
| `articles` | id | title、summary、content、source、author、is_active |
| `activity_material` | material_id | title、category、brief、file_blob(BYTEA)、file_name、uploader |
| `conversation` | id | student_id、teacher_id、updated_timestamp（唯一 pair） |
| `message` | id | conversation_id、sender_id、sender_role、content、is_read |
| `rag_chunk` | id | source_type、source_id、title、chunk_index、content、**embedding vector(1024)**（HNSW 余弦索引） |
| `account_deletion_request` | seq_id | user_id、role、status(completed 审计流水)、requested_at、completed_at、**deletion_serial**（注销流水号）、ip、verify_method |
| `assessment_reminder` | id | teacher_id、student_id、class_name、created_at（未测提醒流水，按教师+学生+时间去重） |
| `intervention_case` | case_id | student_id、student_name、class_name、teacher_id、risk_level、status、note、next_follow_up_at、history、**intervention_type** |
| `safety_keyword` | id | keyword、level、source、created_at |
| `crisis_alert` | id | student_id、name、class、level、matched_keywords、excerpt、source、created_at |

---

## 部署与运行

完整从零部署步骤（安装 Python 3.12、Node.js 20+、PostgreSQL 16.13 + pgvector 0.2.5，创建虚拟环境、下载本地模型、配置环境变量、依次启动各服务）见仓库根目录 `README.md` 第三章，以及 `app/USER_GUIDE.md`。

### 服务端口速查

| 服务 | 端口 | 说明 |
|---|---|---|
| PostgreSQL + pgvector | 5432 | 业务库与向量库 |
| BGE-M3 嵌入服务 | 8001 | `python embed_service.py`，本地 CPU 推理 |
| py-feat 网关 | 8002 | `python pyfeat_gateway.py`，本地 CPU 推理 |
| Flask 后端 | 6007 | `python run_server.py` |
| Next.js 前端 | 6006 | `npx next start -p 6006` |
| HTTPS 代理（可选） | 8443 | 局域网摄像头访问，`run/https_proxy.js` |

### 本地开发（mock 模式）

```powershell
# 后端（在 app 目录下）
.\.venv\Scripts\Activate.ps1
$env:LLM_PROVIDER = "mock"
python run_server.py                # :6007

# 前端（另开终端，在 app\web 目录下）
npm install
$env:BACKEND_URL = "http://127.0.0.1:6007"
npm run dev                         # :3000
```

首次部署后建立知识库向量索引（需 BGE-M3 嵌入服务已启动）：

```powershell
cd app
.\.venv\Scripts\Activate.ps1
flask --app server reindex-rag
```

### 全库备份（业务数据 + 向量）

```powershell
pg_dump -h 127.0.0.1 -U psy -d psy -Fc -f "psy_$(Get-Date -Format yyyyMMdd_HHmmss).dump"
pg_restore -h 127.0.0.1 -U psy -d psy --clean --if-exists "psy_xxx.dump"
```

---

## 配置说明（app/.env）

复制 `app/.env.example` 为 `app/.env` 后填写实际配置（`app/.env` 已被 `.gitignore` 排除，不入库）。

| 变量 | 默认 | 说明 |
|---|---|---|
| `DATABASE_URL` | `postgresql+psycopg://psy:psy@127.0.0.1:5432/psy` | 数据库连接 |
| `HOST` / `PORT` | `127.0.0.1` / `6007` | Flask API 监听地址与端口 |
| `LLM_PROVIDER` | `remote` | `remote`（DeepSeek API）/ `mock`（离线演示） |
| `REMOTE_BASE_URL` / `REMOTE_MODEL` | `https://api.deepseek.com/v1` / `deepseek-chat` | DeepSeek 对话模型 API 地址与模型名 |
| `REMOTE_API_KEY` | 空 | DeepSeek API 密钥（AI 聊天/报告解读必需） |
| `LLM_TEMPERATURE` / `LLM_MAX_TOKENS` | `0.5` / `2048` | 生成参数 |
| `LLM_THINKING` / `LLM_REASONING_EFFORT` | `disabled` / `medium` | DeepSeek 思考模式与推理强度（可选） |
| `AI_ENABLED` | `1` | AI 功能总开关 |
| `EMBEDDING_BASE_URL` / `EMBEDDING_MODEL` / `EMBEDDING_DIM` | `http://127.0.0.1:8001/v1` / `BGE-M3` / `1024` | 本地 BGE-M3 嵌入服务（CPU，1024 维） |
| `EMBEDDING_API_KEY` / `EMBEDDING_TIMEOUT` | `EMPTY` / `60` | 嵌入服务鉴权占位与超时 |
| `PYFEAT_GATEWAY_URL` | `http://127.0.0.1:8002` | 本地 py-feat 视频分析网关 |
| `UPLOAD_DIR` | `uploads` | 视频临时目录（相对 `app` 目录，分析后立即删除） |
| `VOLC_ASR_API_KEY` / `VOLC_ASR_APP_KEY` / `VOLC_ASR_ACCESS_KEY` | 空 | 火山引擎豆包语音录音文件识别密钥（可选，二选一） |
| `ASR_*` | 见 `.env.example` | 语音识别接口地址、超时与 5MB / 60 秒上限 |
| `SECRET_KEY` | 空（自动生成并落盘 `app/data/.secret_key`） | 会话签名密钥 |
| `SESSION_COOKIE_SECURE` | `0` | 本地 `http` 设 `0`；启用 HTTPS 后设 `1` |
| `MCP_ACCESS_TOKEN` | 空 | MCP 报告工具访问令牌（可选） |
| `RAG_AUTO_INDEX` / `RAG_TOP_K` / `RAG_CHUNK_SIZE` / `RAG_CHUNK_OVERLAP` | `1` / `3` / `400` / `60` | 启动自动索引开关与检索切条参数 |
| `AGENT_MAX_TOOL_ROUNDS` | `4` | Agent 最大工具轮次 |
| `ACCOUNT_PREFIX` / `ACCOUNT_DIGITS` | 空 / `8` | 注册自动分配账号的前缀与位数 |
| `MAX_TEACHER_CLASSES` | `0` | 教师可绑定班级数上限（0 不限制） |

---

## Agent 与 RAG 说明

| 工具 | 作用 | 依赖 |
|---|---|---|
| `rag_search(query, top_k)` | 知识库向量检索 | BGE-M3 + pgvector |
| `get_student_report()` | 查询当前用户最新测评 / 视频 / AI 报告摘要 | SQLAlchemy |
| `save_student_report(report_type, content, ...)` | 保存 AI 生成报告 | SQLAlchemy |
| `calculate_score(answers)` | SCL-90 计分 + 危机判定 + RF 分级 | scoring.py |

- 决策轮采用**非流式** function calling，确定工具调用后执行并回填；
- 最终回答采用**流式**生成，通过 SSE `delta` 事件逐字下发；
- 工具调用过程以 `tool_call` / `tool_result` 事件暴露给前端，便于展示「正在检索知识库」状态；
- RAG 数据来源：科普文章（增删改自动重建索引）+ 内置危机指引知识条目。

---

## 隐私与安全

- 视频仅用于瞬时分析：浏览器端 MediaPipe 实时推理只在本地处理、不上传预览帧；原始视频仅作为后端 py-feat 精算的临时数据，分析结束 `finally` 删除源文件与抽帧临时目录；数据库只存聚合指标与生成报告；
- 调用 DeepSeek 接口时仅发送最小必要文本化上下文，不传输原始视频、人脸帧与音频；向量检索与业务数据均在本机完成；
- 语音识别音频仅在内存中转发不落盘；未配置密钥时语音功能自动隐藏；
- AI 报告与对话均附「仅供参考、不能替代专业诊断」免责声明，出现危机条目时展示援助热线；
- 学生数据仅本人与所任班级教师可见；所有接口服务端校验角色与会话归属；
- 教师跟进单、未测提醒仅教师本人可见；`/api/teacher/follow-ups` 按任教班级过滤，跨班查询返回 403；
- **账号注销合规**：即时永久注销（确认文案+密码双重校验，无冷静期、不可撤销）；交互数据删除，测评报告去标识化留存（校园心理档案要求），注销流水号 + IP + 校验方式可审计。

---

## 更新日志

### v4.2（教师端数据闭环与体验统一）

- **班级报告工作台**：KPI / 环形图图例 / 因子排行 / 班级柱条下钻联动，明细表同步筛选并保留「已筛选条件」；新增「较上次测评」对比、新升高危标签、高危环比；AI 班级简报支持打印/PDF；
- **未测名单与提醒**：新增未测名单接口、CSV 导出、一键提醒，提醒流水按教师+学生去重；
- **教师跟进**：新增 `/teacher/follow-up` 列表与学生详情，6 个效果 KPI、干预前后因子对比、风险流向、建议类型效果、跟进时间线与建单；新增 `intervention_case.intervention_type` 与聚合接口 `/api/teacher/follow-ups`，打通「筛查预警 → 干预跟进 → 效果复盘」；
- **导航与状态**：统一 `BackButton`（有历史原路返回，直达/新标签页走 fallback），工作台筛选、下钻、滚动位置返回后恢复；学生/教师报告侧栏 fixed 垂直居中；
- **视觉修复**：登录页改为全屏动态视频背景 + 右侧登录卡；个人信息页标签宽度自适应，修复「系统账号（备用登录）」换行。

### v4.1（合规与功能增强）

- **注册/登录规则**：注册使用「手机号 + 密码」（手机号大陆 11 位、学生/教师全局唯一），系统自动分配账号保留为备用登录；登录支持手机号或系统账号 + 密码，存量无手机号账号仍可登录；手机号为登录凭据，个人中心只读；密码 6-20 位复杂度前后端双重校验、两次输入确认、掩码独立显隐；注册成功跳转独立结果页展示手机号并支持复制；
- **账号注销（即时永久模式）**：准入校验（逐条阻断原因+处理路径）→ 风险告知勾选 → 指定确认文案 + 密码双重校验 → 立即执行永久注销；无冷静期、不可撤销；学生端入口在个人中心、教师端入口在工作台页底，共用同一组件；注销含数据分级处理（交互数据删除 / 报告去标识化留存 / 教师素材匿名化保留 / 班级关联解除）与 IP、流水号审计留痕；
- **前端视觉体系**：浅蓝+青绿+淡金、玻璃拟态卡片、渐变胶囊按钮、SSE 打字机与工具调用可视化统一风格；
- 答题页对齐旧版交互：一题一页、选中自动跳题、提交定位未答题；报告页两栏布局与因子横条。

### v4.0（架构重构）

- 前端由原生 HTML/JS 重写为 Next.js 14 + TypeScript + shadcn/ui + TanStack Query + Zustand + ECharts，接入 SSE 打字机对话；
- 后端由单文件 Flask + SQLite 重构为 Flask 应用工厂 + SQLAlchemy 2.0 分层包（api / services / tools / agent）；
- 数据库迁移至 PostgreSQL 16.13 + pgvector 0.2.5，新增 `rag_chunk` 向量表与 HNSW 索引，支持 `pg_dump` 整库备份；
- 新增手写 Agent 调度循环与 4 个工具，新增 BGE-M3 独立嵌入服务与 RAG 检索；
- 部署改为 Windows 单机进程直启（PostgreSQL + 本地 BGE-M3 + 本地 py-feat + Flask + Next），大模型统一调用远程 DeepSeek 对话模型 API。

### v3.1（历史版本）

- SCL-90 双通道测评、py-feat 视频分析、随机森林分级、教师端完整业务闭环（旧版单文件实现已在 v4.0 中移除，业务逻辑已迁移至 `server/` 分层实现）。