# -*- coding: utf-8 -*-
"""语音识别接口（火山引擎豆包语音-录音文件识别极速版）。

POST /api/voice/transcribe（multipart 字段 audio，wav/mp3/ogg/opus）
隐私约定：音频只在内存中转发给云端，不落盘、不入库。
"""
import os

from flask import Blueprint, current_app, jsonify, request

from .. import ratelimit
from ..config import Config
from ..security import require_login
from ..services import asr_service
from ..services.asr_service import AsrError

bp = Blueprint("asr", __name__)

_TRANSCRIBE_LIMIT_PER_MINUTE = 10
_ALLOWED_EXTENSIONS = {".wav": "wav", ".mp3": "mp3", ".ogg": "ogg", ".opus": "opus"}


@bp.post("/api/voice/transcribe")
def transcribe():
    """上传短音频并返回识别文本；未配置 ASR 时返回 503。"""
    user, err = require_login()
    if err:
        return err
    if not asr_service.is_configured():
        return jsonify({"error": "语音识别功能未配置"}), 503

    user_id = user.get("id", "")
    if not ratelimit.allow(f"asr:{user_id}", _TRANSCRIBE_LIMIT_PER_MINUTE, 60):
        return jsonify({"error": "语音识别太频繁，请稍后再试"}), 429

    audio = request.files.get("audio")
    if audio is None or audio.filename == "":
        return jsonify({"error": "未上传音频"}), 400
    ext = os.path.splitext(audio.filename)[1].lower()
    audio_format = _ALLOWED_EXTENSIONS.get(ext)
    if not audio_format:
        return jsonify({"error": "仅支持 wav / mp3 / ogg / opus 音频"}), 400

    audio_bytes = audio.stream.read(Config.ASR_MAX_BYTES + 1)
    if len(audio_bytes) > Config.ASR_MAX_BYTES:
        return jsonify({"error": "录音文件过大，请缩短录制时间"}), 413

    try:
        text = asr_service.transcribe(audio_bytes, audio_format)
    except AsrError as exc:
        current_app.logger.info("[asr] 识别失败：%s", exc)
        return jsonify({"error": str(exc)}), 502
    return jsonify({"text": text})
