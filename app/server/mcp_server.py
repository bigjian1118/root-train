# -*- coding: utf-8 -*-
"""MCP Server：把知识库检索、SCL-90 计分能力以标准 MCP 协议对外暴露。

启动方式（stdio 传输，由 MCP 客户端如 Claude Desktop / Cursor / MCP Inspector 拉起）：
    cd app && ..\\runtime\\venv\\Scripts\\python.exe -m server.mcp_server

设计要点：
- 工具 schema 与执行逻辑全部复用 tools.py（单一事实来源），MCP 层只做协议适配；
- 仅暴露无登录依赖的工具（rag_search / calculate_score）：
  get_user_report / save_report 绑定学生身份，MCP 通道无鉴权，暴露会泄露隐私，故不注册；
- 独立进程内自建 Flask app context 访问同一个 PostgreSQL，与 Web 服务互不影响；
- 关闭素材 AI 后台 worker（MATERIAL_AI_WORKER=0），避免与主服务重复消费。
"""
import os
import sys
from contextlib import redirect_stdout

# Windows 控制台默认 GBK：进程启动/退出时的任何中文输出会以非法字节混入 stdio
# 协议流导致客户端 UTF-8 解码失败，这里统一强制 stdout/stderr 为 UTF-8
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

# 必须在 create_app 之前设置：MCP 进程只当检索服务，不跑后台任务线程
os.environ.setdefault("MATERIAL_AI_WORKER", "0")

from mcp.server.mcpserver import MCPServer  # noqa: E402

from . import create_app  # noqa: E402
from .tools import execute_tool  # noqa: E402

# stdio 传输下 stdout 专用于 MCP JSON-RPC 协议，应用层任何 print（建表提示等）
# 都会污染协议流：启动阶段整体重定向到 stderr
_real_stdout = sys.stdout
sys.stdout = sys.stderr
try:
    app = create_app()
finally:
    sys.stdout = _real_stdout

server = MCPServer(
    "xinqing-knowledge",
    instructions=(
        "XinXinXR心理健康知识库 MCP 服务：提供校园心理文章混合检索（向量+关键词）"
        "与 SCL-90 量表计分能力。"
    ),
)


@server.tool(
    name="rag_search",
    description=(
        "检索校园心理健康知识库（科普文章、调适方法、危机指引）。"
        "双路召回：语义向量 + jieba 关键词，RRF 融合重排，返回最相关的若干片段。"
    ),
)
def rag_search(query: str, top_k: int = 3) -> dict:
    """MCP 版知识库检索：参数校验交给 schema，异常收敛在 execute_tool 内。"""
    with app.app_context(), redirect_stdout(sys.stderr):
        return execute_tool("rag_search", {"query": query, "top_k": top_k}, None)


@server.tool(
    name="calculate_score",
    description=(
        "按 SCL-90 规则计算总分、阳性项目数、10 个因子均分与严重程度分级，"
        "并叠加随机森林分级（模型可用时）。"
    ),
)
def calculate_score(answers: dict[str, int]) -> dict:
    """MCP 版 SCL-90 计分：answers 为 {题号: 1-5 分}。"""
    with app.app_context(), redirect_stdout(sys.stderr):
        return execute_tool("calculate_score", {"answers": answers}, None)


@server.tool(
    name="get_student_report",
    description=(
        "按学号 + 手机号校验身份后，查询该学生最新的文本测评、视频报告摘要与 AI 综合报告片段。"
        "手机号必须与该学生登记信息一致，否则拒绝返回。"
    ),
)
def get_student_report(student_no: str, phone: str, access_token: str = "") -> dict:
    """MCP 版报告查询：MCP 无登录态，按配置校验令牌 + 学号 + 手机号。"""
    with app.app_context(), redirect_stdout(sys.stderr):
        return execute_tool(
            "mcp_get_report",
            {
                "student_no": student_no,
                "phone": phone,
                "access_token": access_token,
            },
            None,
        )


@server.tool(
    name="save_student_report",
    description=(
        "按学号 + 手机号校验身份后，为指定学生保存一条 AI 综合报告。"
        "report_type 取值：text_report / video_report / analysis。"
    ),
)
def save_student_report(
    student_no: str,
    phone: str,
    report_type: str,
    content: str,
    text_report_id: str = "",
    video_report_id: str = "",
    access_token: str = "",
) -> dict:
    """MCP 版报告保存：按配置校验令牌 + 学号 + 手机号。"""
    with app.app_context(), redirect_stdout(sys.stderr):
        return execute_tool(
            "mcp_save_report",
            {
                "student_no": student_no,
                "phone": phone,
                "access_token": access_token,
                "report_type": report_type,
                "content": content,
                "text_report_id": text_report_id or None,
                "video_report_id": video_report_id or None,
            },
            None,
        )


def main() -> None:
    server.run(transport="stdio")


if __name__ == "__main__":
    main()
