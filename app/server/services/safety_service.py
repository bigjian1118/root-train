# -*- coding: utf-8 -*-
"""AI 安全兜底服务：输入危机信号检测、输出违禁句清洗、高危记录落库。

分层约定：本模块只做"检测/清洗/落库"，不掺业务分支；
词表与文案常量集中在 safety_constant，词表数据以数据库为准（教师可维护）。
"""
import json
import re
import time

from sqlalchemy import select

from ..extensions import db
from ..models import CrisisAlert, SafetyKeyword, now_ms
from ..safety_constant import (
    ALERT_EXCERPT_MAX_CHARS, CRISIS_INJECTION_TEMPLATE, DEFAULT_HIGH_KEYWORDS,
    DEFAULT_MEDIUM_KEYWORDS, KEYWORD_CACHE_TTL_SECONDS, NEGATION_PREFIX_CHARS,
    RISK_HIGH, RISK_MEDIUM, RISK_NONE,
)
from ..security import make_business_id

# 句子终止符：流式输出按句缓冲，凑齐一句再清洗下发（保打字机效果又能整句替换）
_SENTENCE_END_CHARS = "。！？!?；;\n"

# 编译结果缓存：词表变更后重建（invalidate_keyword_cache 触发）
_compiled_lock_ts = [0.0]
_compiled_patterns: dict[str, list[tuple[str, re.Pattern]]] = {"high": [], "medium": []}
_forbidden_compiled: list[tuple[re.Pattern, str]] | None = None


def invalidate_keyword_cache() -> None:
    """教师增删改词表后调用：清空 TTL 缓存，下一条消息即生效。"""
    _compiled_lock_ts[0] = 0.0
    _compiled_patterns["high"] = []
    _compiled_patterns["medium"] = []


def seed_builtin_keywords() -> int:
    """表空时播种内置词表（幂等，随启动自愈调用）。返回新增条数。"""
    exists = db.session.execute(select(SafetyKeyword.id).limit(1)).scalar_one_or_none()
    if exists is not None:
        return 0
    timestamp = now_ms()
    rows = [
        SafetyKeyword(keyword=word, level=level, source="builtin", created_at=timestamp)
        for level, words in ((RISK_HIGH, DEFAULT_HIGH_KEYWORDS),
                             (RISK_MEDIUM, DEFAULT_MEDIUM_KEYWORDS))
        for word in words
    ]
    db.session.add_all(rows)
    db.session.commit()
    invalidate_keyword_cache()
    return len(rows)


def _load_keyword_patterns() -> dict[str, list[tuple[str, re.Pattern]]]:
    """读取词表并编译正则；TTL 内复用缓存，读库失败退回内置默认词保证安全能力不中断。"""
    now = time.monotonic()
    if _compiled_lock_ts[0] and now - _compiled_lock_ts[0] < KEYWORD_CACHE_TTL_SECONDS:
        return _compiled_patterns
    try:
        rows = db.session.execute(select(SafetyKeyword.keyword, SafetyKeyword.level)).all()
        grouped: dict[str, list[str]] = {RISK_HIGH: [], RISK_MEDIUM: []}
        for keyword, level in rows:
            if level in grouped and keyword:
                grouped[level].append(keyword)
    except Exception:
        # 回滚本身也可能因无应用上下文/连接失效抛错，安全能力必须回退默认词不中断
        try:
            db.session.rollback()
        except Exception:
            pass
        grouped = {RISK_HIGH: list(DEFAULT_HIGH_KEYWORDS),
                   RISK_MEDIUM: list(DEFAULT_MEDIUM_KEYWORDS)}
    for level, words in grouped.items():
        _compiled_patterns[level] = [(w, re.compile(re.escape(w))) for w in words]
    _compiled_lock_ts[0] = now
    return _compiled_patterns


def _match_level(text: str, patterns: list[tuple[str, re.Pattern]]) -> list[str]:
    """单级词表匹配：词本身含否定前缀直接命中；否则看前两字窗口是否含否定词，
    排除"没有想死""我不是想死"类误报（否定词可能隔一个字）。"""
    matched = []
    for word, pattern in patterns:
        starts_negated = word[0] in NEGATION_PREFIX_CHARS
        for m in pattern.finditer(text):
            prev_window = text[max(0, m.start() - 2):m.start()]
            if starts_negated or not any(ch in NEGATION_PREFIX_CHARS for ch in prev_window):
                matched.append(word)
                break
    return matched


def detect_risk(text: str) -> dict:
    """输入危机检测 -> {"level": none|medium|high, "matched": [...]}。"""
    if not text or not text.strip():
        return {"level": RISK_NONE, "matched": []}
    patterns = _load_keyword_patterns()
    high = _match_level(text, patterns[RISK_HIGH])
    if high:
        return {"level": RISK_HIGH, "matched": high}
    medium = _match_level(text, patterns[RISK_MEDIUM])
    if medium:
        return {"level": RISK_MEDIUM, "matched": medium}
    return {"level": RISK_NONE, "matched": []}


def build_crisis_injection(risk: dict) -> str:
    """命中危机时的 system prompt 追加指令；none 级返回空串。"""
    if risk.get("level") == RISK_NONE:
        return ""
    return CRISIS_INJECTION_TEMPLATE.format(keywords="、".join(risk.get("matched") or []))


def _compile_forbidden() -> list[tuple[re.Pattern, str]]:
    global _forbidden_compiled
    if _forbidden_compiled is None:
        from ..safety_constant import FORBIDDEN_OUTPUT_PATTERNS
        _forbidden_compiled = [
            (re.compile(pattern), fallback) for pattern, fallback in FORBIDDEN_OUTPUT_PATTERNS
        ]
    return _forbidden_compiled


def sanitize_sentence(sentence: str) -> str:
    """违禁句整句替换：诊断/处方类命中时换成兜底话术，正常句原样返回。"""
    if not sentence.strip():
        return sentence
    for pattern, fallback in _compile_forbidden():
        if pattern.search(sentence):
            return fallback
    return sentence


class StreamGuard:
    """流式输出按句清洗器：feed 凑句下发已清洗部分，flush 收尾剩余片段。"""

    def __init__(self) -> None:
        self._pending = ""

    def feed(self, piece: str) -> str:
        if not piece:
            return ""
        self._pending += piece
        cut = max(self._pending.rfind(ch) + 1 for ch in _SENTENCE_END_CHARS)
        if cut <= 0:
            return ""
        ready, self._pending = self._pending[:cut], self._pending[cut:]
        return "".join(sanitize_sentence(s) for s in _split_sentences(ready))

    def flush(self) -> str:
        rest, self._pending = self._pending, ""
        return "".join(sanitize_sentence(s) for s in _split_sentences(rest))


def _split_sentences(text: str) -> list[str]:
    """按终止符切段（保留分隔符），与 StreamGuard 的凑句逻辑对应。"""
    parts, current = [], ""
    for ch in text:
        current += ch
        if ch in _SENTENCE_END_CHARS:
            parts.append(current)
            current = ""
    if current:
        parts.append(current)
    return parts


def record_crisis_alert(user: dict | None, risk: dict, user_text: str) -> None:
    """高危输入落库（仅 high 调用）；失败只记日志不影响 SSE 主流程。"""
    if not user or risk.get("level") != RISK_HIGH:
        return
    alert = CrisisAlert(
        id=make_business_id(),
        student_id=str(user.get("id") or ""),
        student_name=str(user.get("name") or ""),
        student_class=str(user.get("class") or ""),
        level=RISK_HIGH,
        matched_keywords="、".join(risk.get("matched") or []),
        excerpt=(user_text or "")[:ALERT_EXCERPT_MAX_CHARS],
        source="chat",
        created_at=now_ms(),
    )
    try:
        db.session.add(alert)
        db.session.commit()
    except Exception:
        db.session.rollback()


def risk_summary_for_log(risk: dict) -> str:
    """日志用命中概览（避免整段原话进日志）。"""
    return json.dumps(risk, ensure_ascii=False)
