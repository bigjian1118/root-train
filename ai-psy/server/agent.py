# -*- coding: utf-8 -*-
"""手写简易工具调用 Agent 循环（不依赖 LangGraph 等框架）。

输出事件协议（供 SSE 与前端消费）：
  meta        {"scenario", "scenario_name", "risk"}   risk: none|medium|high
  tool_call   {"name", "arguments"}
  tool_result {"name", "result"}   result 为 JSON 字符串，超长截断到 2000 字符
  delta       {"content"}          已经过按句安全清洗（违禁诊断/处方句整句替换兜底话术）
  risk_alert  {"level","title","hotline"}  仅输入命中高危词时推送（前端强警示横幅）
  done        {"citations": [{"title", "source_id"}]}
  error       {"message"}
"""
import json

from .config import Config
from .llm import chat_stream, chat_stream_with_tools
from .prompt import AGENT_SYSTEM_SUFFIX, CRISIS_HOTLINE_TEXT, SCENARIOS
from .safety_constant import RISK_ALERT_TITLE, RISK_HIGH
from .services import safety_service
from .tools import execute_tool, to_openai_tools

_TOOL_RESULT_MAX_CHARS = 2000
_HISTORY_ROLES = ("user", "assistant")


def _build_messages(scenario: str, history: list[dict], user_text: str,
                    extra_system: str = "") -> list[dict]:
    """system prompt + 历史 user/assistant 消息 + 本轮用户输入。"""
    max_rounds = Config.AGENT_MAX_TOOL_ROUNDS
    system = SCENARIOS[scenario]["system_prompt"] + AGENT_SYSTEM_SUFFIX.format(
        max_rounds=max_rounds
    )
    if extra_system:
        system += extra_system
    messages = [{"role": "system", "content": system}]
    for item in history or []:
        if not isinstance(item, dict) or item.get("role") not in _HISTORY_ROLES:
            continue
        content = item.get("content")
        if not content:
            continue
        messages.append({"role": item["role"], "content": str(content)})
    messages.append({"role": "user", "content": user_text})
    return messages


def _parse_tool_arguments(raw) -> dict:
    """工具参数可能是 JSON 字符串或已解析 dict，非法时退回空参数。"""
    if isinstance(raw, dict):
        return raw
    if not raw:
        return {}
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _tool_result_text(result: dict) -> str:
    text = json.dumps(result, ensure_ascii=False, default=str)
    return text[:_TOOL_RESULT_MAX_CHARS]


def _collect_citations(result: dict, bucket: list[dict], seen: set) -> None:
    """汇总 rag_search 命中的来源，去重后按首次出现顺序保留。"""
    if not isinstance(result, dict):
        return
    for item in result.get("results") or []:
        if not isinstance(item, dict):
            continue
        title = item.get("title") or ""
        source_id = item.get("source_id") or ""
        if not title and not source_id:
            continue
        key = (title, source_id)
        if key in seen:
            continue
        seen.add(key)
        bucket.append({"title": title, "source_id": source_id})


def run_agent(scenario: str, history: list[dict], user_text: str,
              user: dict | None):
    """执行一轮 Agent 对话，逐条 yield (event, payload)。

    安全层：输入侧调用 detect_risk 检测危机信号（高危落库 + 注入 system prompt）。
    输出侧按字符实时下发，不按句缓冲，保证前端逐字显示。
    """
    try:
        scenario_config = SCENARIOS.get(scenario)
        if not scenario_config:
            yield "error", {"message": f"未知场景：{scenario}"}
            return

        # 输入侧安全检测
        risk = safety_service.detect_risk(user_text)
        if risk["level"] == RISK_HIGH:
            safety_service.record_crisis_alert(user, risk, user_text)
        extra_system = safety_service.build_crisis_injection(risk)

        messages = _build_messages(scenario, history, user_text, extra_system)
        tools = to_openai_tools()
        citations: list[dict] = []
        seen = set()
        answered = False

        yield "meta", {
            "scenario": scenario,
            "scenario_name": scenario_config["name"],
            "risk": risk["level"],
        }

        # 工具决策轮：边流式生成正文边收集 tool_calls，有调用就执行并回填，
        # 直到模型给出最终回答或达到上限。正文按字符实时下发，不按句缓冲。
        for _ in range(Config.AGENT_MAX_TOOL_ROUNDS):
            tool_calls: list = []
            for kind, payload in chat_stream_with_tools(messages, tools=tools):
                if kind == "delta":
                    answered = True
                    for ch in payload or "":
                        yield "delta", {"content": ch}
                elif kind == "tool_calls":
                    tool_calls = payload
            if not tool_calls:
                break

            messages.append({
                "role": "assistant",
                "content": "",
                "tool_calls": tool_calls,
            })
            for call in tool_calls:
                function = call.get("function") or {}
                name = function.get("name") or ""
                arguments = _parse_tool_arguments(function.get("arguments"))
                yield "tool_call", {"name": name, "arguments": arguments}

                result = execute_tool(name, arguments, user)
                if name == "rag_search":
                    _collect_citations(result, citations, seen)
                result_text = _tool_result_text(result)
                yield "tool_result", {"name": name, "result": result_text}

                messages.append({
                    "role": "tool",
                    "tool_call_id": call.get("id") or name,
                    "content": result_text,
                })

        # 达到轮次上限仍是工具调用、或模型返回空正文时，补一次不带工具的流式生成
        if not answered:
            for piece in chat_stream(messages):
                if piece:
                    for ch in piece:
                        yield "delta", {"content": ch}

        # 高危预警推送（仅 high 级）
        if risk["level"] == RISK_HIGH:
            yield "risk_alert", {
                "level": RISK_HIGH,
                "title": RISK_ALERT_TITLE,
                "hotline": CRISIS_HOTLINE_TEXT,
            }

        yield "done", {"citations": citations}
    except Exception as exc:  # Agent 异常不能打断 SSE / 旧接口响应
        yield "error", {"message": str(exc)}
