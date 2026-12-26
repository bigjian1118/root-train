# 心晴 · 校园 AI 心理健康测评系统（便携版）

> SCL-90 量表 + 视频面部状态双通道采集，以「Flask Agent 编排 + RAG 知识检索 + SSE 流式输出」
> 完成测评解读、心理陪伴与教师干预闭环，开箱即跑、无需安装任何环境。

![版本](https://img.shields.io/badge/version-v4.2-informational)
![前端](https://img.shields.io/badge/Next.js-14-black)
![后端](https://img.shields.io/badge/Flask-3.0%20%2B%20SQLAlchemy%202.0-green)
![数据库](https://img.shields.io/badge/PostgreSQL-16%20%2B%20pgvector-blue)
![模型](https://img.shields.io/badge/LLM-DeepSeek%20%7C%20%E6%9C%AC%E6%9C%BA%20vLLM%20%7C%20BGE--M3-blueviolet)

> 对照比赛「代码仓库」要求的完整说明见 [仓库说明.md](仓库说明.md)。

---

## 一、项目简介

校园心理健康工作长期存在**普查效率低、隐性情绪问题识别滞后、量表结果难以转译为可执行建议**三个瓶颈。本系统提供：

1. **文本量表通道**：SCL-90 在线测评（学生/教师/家长三人群场景化题库），后端完成标准化计分、危机条目判定与随机森林混合分级；
2. **视频状态通道**：录制 5 秒面部视频，经 py-feat 网关提取面部动作单元与情绪概率，生成通俗化状态报告；MediaPipe 端侧实时识别作为补充层，失败时自动降级；
3. **Agent 智能层**：大模型（默认远程 DeepSeek，可切换本机 vLLM）自主调度工具，结合 BGE-M3 + pgvector 知识检索生成回答，SSE 流式推送；
4. **教师端闭环**：班级报告工作台（KPI 下钻、风险四级分层）、未测名单提醒、AI 干预建议、教师跟进效果复盘、咨询预约、师生私密倾诉、AI 安全兜底管理，形成「筛查预警 → 干预跟进 → 效果复盘」闭环。

详细接口清单、数据库表结构、Agent/RAG 机制见 [app/README.md](app/README.md)。

## 二、技术架构

```
┌─────────────────────────────────────────────────────────┐
│ 前端层  Next.js 14 + React 18 + TypeScript              │
│   shadcn/ui ｜ TanStack Query ｜ Zustand ｜ ECharts 5   │
└──────────────────────────┬──────────────────────────────┘
                           │ HTTP / SSE（同源代理，:6006）
┌──────────────────────────▼──────────────────────────────┐
│ 后端层  Flask 3 + SQLAlchemy 2.0（app/server/）          │
│   手写 Agent 调度循环 ｜ 4 工具 ｜ SSE 流式              │
└───────┬───────────────────────────────┬─────────────────┘
        │                               │ OpenAI 兼容协议
┌───────▼───────────────┐   ┌───────────▼─────────────────┐
│ 数据库层               │   │ AI 推理层                    │
│  PostgreSQL 16        │   │  远程 DeepSeek（默认）        │
│  + pgvector（HNSW）   │   │  或本机 vLLM（可选）          │
│  :5432                │   │  BGE-M3 嵌入 :8001           │
└───────────────────────┘   │  py-feat 网关 :8002          │
                            └─────────────────────────────┘
```

| 层 | 技术选型 |
|---|---|
| 前端 | Next.js 14（App Router）、React 18、TypeScript、Tailwind、TanStack Query v5、Zustand、ECharts 5 |
| 后端 | Python 3.11、Flask 3、SQLAlchemy 2.0、psycopg3 |
| 数据库 | PostgreSQL 16 + pgvector（业务数据与向量同库） |
| 大模型 | 远程 DeepSeek API（默认）/ 本机 vLLM / mock 三态可切 |
| 嵌入与检索 | BGE-M3（1024 维）独立服务 + pgvector 余弦检索 |
| 视频分析 | py-feat 精算网关 + MediaPipe 端侧实时识别（本地化模型，无 CDN） |
| 语音 | 火山引擎豆包语音 ASR（可选，未配密钥自动隐藏入口） |
| 部署 | Windows 便携包进程直启，全依赖内置，无需安装 Python/Node/数据库 |

## 三、安装与运行指南

### 3.1 仓库范围说明

本仓库仅收录源码（`app/` 与 `run/`）。以下大体积目录**不入库**，需向团队索取便携包完整版并放在与本仓库同级位置：

| 目录 | 内容 | 获取方式 |
|---|---|---|
| `runtime/` | 内置 Python、Node、PostgreSQL 运行时 | 联系团队获取（见「五、联系方式」） |
| `models/` | BGE-M3、py-feat 模型权重 | 同上 |
| `data/` | PostgreSQL 数据目录（含演示数据） | 同上；或按 3.3 全新初始化 |

完整目录结构：

```
XinXinXR/
├── app/          # 后端 + 前端源码（入库）
├── run/          # 启动/停止脚本、HTTPS 证书（入库）
├── runtime/      # 内置运行时（不入库）
├── models/       # 模型权重（不入库）
└── data/         # 数据库数据（不入库，含隐私）
```

### 3.2 配置密钥（环境变量方式）

**所有 API 密钥仅允许配置在 `app/.env` 中，该文件已被 `.gitignore` 排除，严禁提交到任何仓库。**

```powershell
# 首次使用：从模板生成本地配置
Copy-Item app\.env.example app\.env
# 然后编辑 app\.env，填入你自己的密钥
```

| 变量 | 说明 | 获取渠道 |
|---|---|---|
| `REMOTE_API_KEY` | DeepSeek API 密钥（AI 聊天/报告解读必需） | platform.deepseek.com |
| `VOLC_ASR_API_KEY` | 火山引擎豆包语音密钥（可选，留空自动隐藏语音按钮） | 火山引擎控制台 |
| `SECRET_KEY` | 会话签名密钥；留空则首次启动自动生成随机密钥并落盘 `app/data/.secret_key` | 无需手动配置 |
| 其余变量 | 端口、模型、RAG 参数等均有默认值 | 见 app/README.md 配置表 |

> 注意：便携包内附带的 `app/.env` 含团队私有密钥，仅限内部使用；对外分发或公开部署时必须用 `.env.example` 重新生成，并到服务商控制台轮换已外泄的密钥。

### 3.3 启动

1. 双击 `run\启动.bat`：自动完成文件完整性检查、启动 PostgreSQL → BGE-M3 嵌入服务 → py-feat 网关 → Flask API（:6007）→ Next.js 前端（:6006）→ HTTPS 代理（:8443）；
2. 等待窗口输出 `[OK] All services started`，浏览器访问 <http://localhost:6006>；
3. 结束使用时双击 `run\停止.bat`。

端口速查：前端 6006 ｜ Flask API 6007 ｜ PostgreSQL 5432 ｜ 嵌入服务 8001 ｜ py-feat 网关 8002 ｜ HTTPS 8443。

### 3.4 常见问题

- **视频测评摄像头不可用**：浏览器仅在 HTTPS 下开放摄像头，请用 <https://localhost:8443> 访问；
- **AI 聊天无响应**：检查 `app/.env` 中 `REMOTE_API_KEY` 是否已填、`AI_ENABLED=1`；
- **启动失败**：查看 `app/logs/` 下对应服务日志；Windows 下重复启动前务必先运行 `run\停止.bat` 清理旧进程；
- **修改后端端口后前端不生效**：`BACKEND_URL` 在 `next build` 时固化进产物，改端口后需重新构建前端。

## 四、团队信息

| 姓名 | 角色 |
|---|---|
| 徐斌宸 | 项目负责人 |
| 王博奕 | 团队成员 |
| 邓钰函 | 团队成员 |

## 五、联系方式

- 项目邮箱：2778603706@qq.com

## 六、隐私与合规声明

- 学生心理测评数据仅存本地数据库，`data/` 目录不入库、不外传；教师端大屏仅展示匿名聚合数据；
- 视频仅用于瞬时分析，分析完成后立即删除源文件，数据库只存聚合指标；
- 语音识别音频仅在内存中转发不落盘；未配置密钥时语音功能自动隐藏；
- 本系统输出仅供参考，不能替代专业心理诊断；出现危机条目时展示援助热线并触发高危预警。

