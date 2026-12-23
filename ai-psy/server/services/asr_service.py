# -*- coding: utf-8 -*-
"""火山引擎豆包语音-录音文件识别标准版（submit + query）封装。

接口：
  提交：POST https://openspeech.bytedance.com/api/v3/auc/bigmodel/submit
  查询：POST https://openspeech.bytedance.com/api/v3/auc/bigmodel/query
实测 audio.data 支持直接传 base64 音频，因此无需公网 URL，音频只放内存、不落盘。
"""
import base64
import time
import uuid

import requests

from ..config import Config


class AsrError(Exception):
    pass


# 常见业务错误码 -> 前端可读文案
_STATUS_MESSAGES = {
    "20000003": "没有识别到语音，请靠近麦克风再试一次",
    "45000001": "语音请求参数无效",
    "45000002": "上传的音频为空",
    "45000151": "音频格式不支持",
    "55000031": "语音服务繁忙，请稍后重试",
}

_PENDING_CODES = {"20000001", "20000002"}  # 任务处理中 / 任务未完成


def is_configured() -> bool:
    """新版控制台只配 API Key；旧版控制台需要 APP_KEY + ACCESS_KEY。"""
    if Config.VOLC_ASR_API_KEY:
        return True
    return bool(Config.VOLC_ASR_APP_KEY and Config.VOLC_ASR_ACCESS_KEY)


def _build_headers(request_id: str) -> dict:
    headers = {
        "Content-Type": "application/json",
        "X-Api-Resource-Id": Config.ASR_RESOURCE_ID,
        "X-Api-Request-Id": request_id,
        "X-Api-Sequence": "-1",
    }
    if Config.VOLC_ASR_API_KEY:
        headers["x-api-key"] = Config.VOLC_ASR_API_KEY
    else:
        headers["X-Api-App-Key"] = Config.VOLC_ASR_APP_KEY
        headers["X-Api-Access-Key"] = Config.VOLC_ASR_ACCESS_KEY
    return headers


def _status_error(resp: requests.Response) -> str | None:
    """非成功状态码转中文错误；成功或处理中返回 None。"""
    code = resp.headers.get("X-Api-Status-Code", "")
    if not code or code == "20000000" or code in _PENDING_CODES:
        return None
    return _STATUS_MESSAGES.get(
        code, resp.headers.get("X-Api-Message") or f"识别失败（{code}）"
    )


def _submit(audio_bytes: bytes, audio_format: str, request_id: str) -> None:
    payload = {
        "user": {"uid": Config.VOLC_ASR_APP_KEY or "xinqing"},
        "audio": {
            "format": audio_format,
            "data": base64.b64encode(audio_bytes).decode("ascii"),
        },
        "request": {
            "model_name": "bigmodel",
            "enable_itn": True,
            "enable_punc": True,
        },
    }
    try:
        resp = requests.post(
            Config.ASR_SUBMIT_URL,
            headers=_build_headers(request_id),
            json=payload,
            timeout=Config.ASR_TIMEOUT_SECONDS,
        )
    except requests.RequestException as exc:
        raise AsrError(f"语音识别服务连接失败：{exc}") from exc

    message = _status_error(resp)
    if message:
        raise AsrError(message)
    if resp.status_code != 200:
        raise AsrError(f"语音识别提交失败（HTTP {resp.status_code}）")


def _query(request_id: str) -> str:
    deadline = time.monotonic() + Config.ASR_POLL_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        try:
            resp = requests.post(
                Config.ASR_QUERY_URL,
                headers=_build_headers(request_id),
                json={},
                timeout=Config.ASR_TIMEOUT_SECONDS,
            )
        except requests.RequestException as exc:
            raise AsrError(f"语音识别服务连接失败：{exc}") from exc

        code = resp.headers.get("X-Api-Status-Code", "")
        if code in _PENDING_CODES:
            time.sleep(Config.ASR_POLL_INTERVAL_SECONDS)
            continue

        message = _status_error(resp)
        if message:
            raise AsrError(message)
        if resp.status_code != 200:
            raise AsrError(f"语音识别查询失败（HTTP {resp.status_code}）")

        try:
            body = resp.json()
        except ValueError as exc:
            raise AsrError("语音识别返回格式异常") from exc
        result = body.get("result") if isinstance(body, dict) else None
        text = (result or {}).get("text") if isinstance(result, dict) else ""
        return text.strip() if isinstance(text, str) else ""
    raise AsrError("语音识别超时，请稍后重试")


def transcribe(audio_bytes: bytes, audio_format: str = "wav") -> str:
    """提交音频并轮询识别结果；失败抛 AsrError，不落盘、不记录音频内容。"""
    if not is_configured():
        raise AsrError("语音识别未配置（缺少 VOLC_ASR_API_KEY 或 APP_KEY + ACCESS_KEY）")
    if not audio_bytes:
        raise AsrError("音频为空")
    if len(audio_bytes) > Config.ASR_MAX_BYTES:
        raise AsrError("录音文件过大，请缩短录制时间")

    request_id = str(uuid.uuid4())
    _submit(audio_bytes, audio_format, request_id)
    return _query(request_id)
