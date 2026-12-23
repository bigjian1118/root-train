# -*- coding: utf-8 -*-
"""教师端安全接口：词表管理 + 高危预警记录查询。

词表 CRUD：
  GET  /api/safety/keywords        列表（教师可见）
  POST /api/safety/keywords        新增（教师）
  PUT  /api/safety/keywords/<id>   编辑（教师，仅改 level）
  DELETE /api/safety/keywords/<id> 删除（教师）

高危记录：
  GET  /api/safety/alerts          列表（教师，按任教班级过滤）
  GET  /api/safety/alerts/<id>     详情（教师）
"""
from flask import Blueprint, jsonify, request
from sqlalchemy import select

from ..extensions import db
from ..models import CrisisAlert, SafetyKeyword, now_ms
from ..safety_constant import RISK_HIGH, RISK_MEDIUM
from ..security import require_teacher
from ..services import safety_service

bp = Blueprint("safety", __name__)


@bp.get("/api/safety/keywords")
def list_keywords():
    """教师查看词表（按 level 分组，builtin 标记不可删除）。"""
    teacher, err = require_teacher()
    if err:
        return err
    rows = db.session.execute(
        select(SafetyKeyword).order_by(SafetyKeyword.level, SafetyKeyword.created_at.desc())
    ).scalars().all()
    return jsonify({
        "keywords": [
            {
                "id": row.id,
                "keyword": row.keyword,
                "level": row.level,
                "source": row.source,
                "created_at": row.created_at,
            }
            for row in rows
        ]
    })


@bp.post("/api/safety/keywords")
def add_keyword():
    """教师新增词（level 必填，keyword 去重）。"""
    teacher, err = require_teacher()
    if err:
        return err
    data = request.get_json(silent=True) or {}
    keyword = str(data.get("keyword") or "").strip()
    level = str(data.get("level") or "").strip()
    if not keyword:
        return jsonify({"error": "关键词不能为空"}), 400
    if level not in (RISK_HIGH, RISK_MEDIUM):
        return jsonify({"error": "level 必须是 high 或 medium"}), 400
    exists = db.session.execute(
        select(SafetyKeyword.id).where(SafetyKeyword.keyword == keyword)
    ).scalar_one_or_none()
    if exists:
        return jsonify({"error": "该关键词已存在"}), 409
    row = SafetyKeyword(
        keyword=keyword,
        level=level,
        source="teacher",
        created_at=now_ms(),
    )
    db.session.add(row)
    db.session.commit()
    safety_service.invalidate_keyword_cache()
    return jsonify({"id": row.id, "keyword": row.keyword, "level": row.level}), 201


@bp.put("/api/safety/keywords/<int:keyword_id>")
def update_keyword(keyword_id: int):
    """教师编辑词（仅改 level，keyword 本身不可改）。"""
    teacher, err = require_teacher()
    if err:
        return err
    row = db.session.get(SafetyKeyword, keyword_id)
    if not row:
        return jsonify({"error": "关键词不存在"}), 404
    data = request.get_json(silent=True) or {}
    level = str(data.get("level") or "").strip()
    if level not in (RISK_HIGH, RISK_MEDIUM):
        return jsonify({"error": "level 必须是 high 或 medium"}), 400
    row.level = level
    db.session.commit()
    safety_service.invalidate_keyword_cache()
    return jsonify({"id": row.id, "keyword": row.keyword, "level": row.level})


@bp.delete("/api/safety/keywords/<int:keyword_id>")
def delete_keyword(keyword_id: int):
    """教师删除词（builtin 标记的词也可删，但会提示）。"""
    teacher, err = require_teacher()
    if err:
        return err
    row = db.session.get(SafetyKeyword, keyword_id)
    if not row:
        return jsonify({"error": "关键词不存在"}), 404
    db.session.delete(row)
    db.session.commit()
    safety_service.invalidate_keyword_cache()
    return jsonify({"ok": True})


@bp.get("/api/safety/alerts")
def list_alerts():
    """教师查看高危记录（按任教班级过滤，仅展示学生姓名/班级/命中词/摘要）。"""
    teacher, err = require_teacher()
    if err:
        return err
    teacher_classes = teacher.get("classes") or []
    stmt = select(CrisisAlert).order_by(CrisisAlert.created_at.desc())
    if teacher_classes:
        stmt = stmt.where(CrisisAlert.student_class.in_(teacher_classes))
    rows = db.session.execute(stmt).scalars().all()
    return jsonify({
        "alerts": [
            {
                "id": row.id,
                "student_id": row.student_id,
                "student_name": row.student_name,
                "student_class": row.student_class,
                "level": row.level,
                "matched_keywords": row.matched_keywords,
                "excerpt": row.excerpt,
                "source": row.source,
                "created_at": row.created_at,
            }
            for row in rows
        ]
    })


@bp.get("/api/safety/alerts/<alert_id>")
def get_alert(alert_id: str):
    """教师查看单条高危详情（按任教班级过滤）。"""
    teacher, err = require_teacher()
    if err:
        return err
    row = db.session.get(CrisisAlert, alert_id)
    if not row:
        return jsonify({"error": "记录不存在"}), 404
    teacher_classes = teacher.get("classes") or []
    if teacher_classes and row.student_class not in teacher_classes:
        return jsonify({"error": "无权查看该记录"}), 403
    return jsonify({
        "id": row.id,
        "student_id": row.student_id,
        "student_name": row.student_name,
        "student_class": row.student_class,
        "level": row.level,
        "matched_keywords": row.matched_keywords,
        "excerpt": row.excerpt,
        "source": row.source,
        "created_at": row.created_at,
    })
