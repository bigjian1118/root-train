# -*- coding: utf-8 -*-
"""教师端接口：班级报告、AI 综合分析、AI 干预建议。"""
import json
import time

from flask import Blueprint, jsonify, request
from sqlalchemy import and_, func, or_, select

from ..ai_guard import ai_unavailable
from ..extensions import db
from ..llm import LLMError, chat
from ..models import (
    AiAnalysisReport, AssessmentReminder, Conversation, InterventionCase, Message,
    Scl90TextReport, Student, TeacherClass, VideoFaceReport, now_ms,
)
from ..prompt import (
    ANALYSIS_PROMPT, CLASS_BRIEFING_PROMPT, INTERVENTION_PROMPT,
    crowd_tag_to_scenario, scenario_display_name,
)
from ..scoring import FACTOR_EN_MAP, scores_from_report_row
from ..security import make_business_id, require_login, require_teacher
from ..services.analysis_tasks import ETA_SECONDS as ANALYSIS_ETA_SECONDS, retry_composite

bp = Blueprint("teacher", __name__)

# 未测提醒去重窗口：同一教师 24 小时内不重复提醒同一学生
REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000
REMINDER_TEXT = (
    "【心理测评提醒】请在本周内完成心理测评，完成后可在「测评报告」查看个人结果。"
    "如遇到困难，可直接回复本消息。"
)
CASE_STATUSES = {"pending", "contacted", "referred", "closed"}
CASE_RISK_LEVELS = {"high", "medium", "low"}
# 干预类型：个体咨询 / 团体辅导 / 家校沟通 / 自主调适
CASE_INTERVENTION_TYPES = {"individual", "group", "family", "self"}


def _teacher_classes(teacher_id: str) -> list[str]:
    rows = db.session.execute(
        select(TeacherClass.class_id)
        .where(TeacherClass.teacher_id == teacher_id)
        .order_by(TeacherClass.create_timestamp.asc())
    ).scalars().all()
    return list(rows)


def _scl90_row_public(row: Scl90TextReport) -> dict:
    """报告行 -> 前端契约列表项（字段名与旧 text_reports 一致）。"""
    factor_avgs = {cn: getattr(row, col) for cn, col in FACTOR_EN_MAP.items()}
    top_factor, best = "", None
    for cn, value in factor_avgs.items():
        if value is not None and (best is None or value > best):
            top_factor, best = cn, value
    return {
        "id": row.report_id,
        "student_id": row.student_id,
        "student_name": row.student_name,
        "class": row.student_class,
        "scenario": crowd_tag_to_scenario(row.crowd_tag),
        "total_score": row.total_score,
        "positive_count": row.pos_item_count,
        "crisis": row.risk_signal or 0,
        "top_factor": top_factor,
        "factor_avgs": factor_avgs,
        "created_at": (row.submit_timestamp // 1000) if row.submit_timestamp else None,
        # 高危通知状态：教师端班级概览大屏的"通知班主任"按钮使用
        "notify_status": row.notify_status or "pending",
    }


def _load_ai_content(text_report_id: str | None = None,
                     video_report_id: str | None = None) -> str:
    if text_report_id:
        # 仅取纯文本报告的解读（video_report_id 为空），避免命中综合分析
        stmt = select(AiAnalysisReport.ai_content).where(
            AiAnalysisReport.text_report_id == text_report_id,
            AiAnalysisReport.video_report_id.is_(None),
        )
    elif video_report_id:
        # 仅取纯视频报告的解读（text_report_id 为空），避免命中综合分析
        stmt = select(AiAnalysisReport.ai_content).where(
            AiAnalysisReport.video_report_id == video_report_id,
            AiAnalysisReport.text_report_id.is_(None),
        )
    else:
        return ""
    value = db.session.execute(
        stmt.order_by(AiAnalysisReport.create_timestamp.desc()).limit(1)
    ).scalar_one_or_none()
    return value or ""


def _save_ai_content(user: dict, ai_content: str,
                     text_report_id: str | None = None,
                     video_report_id: str | None = None) -> AiAnalysisReport | None:
    """AI 正文归档：学生场景补齐学号/手机号冗余，教师替学生生成时 owner 为学生。"""
    if not user or not ai_content:
        return None
    no_val, phone, clazz = None, None, user.get("class", "")
    if user.get("role") == "student":
        student = db.session.execute(
            select(Student).where(Student.student_id == user.get("id", ""))
        ).scalar_one_or_none()
        if student:
            no_val, phone, clazz = student.student_no, student.phone, student.class_ or clazz
    row = AiAnalysisReport(
        student_name=user.get("name", "匿名用户"),
        student_class=clazz,
        student_no=no_val,
        phone=phone,
        student_id=user.get("id") or None,
        text_report_id=text_report_id,
        video_report_id=video_report_id,
        ai_content=ai_content,
        create_timestamp=now_ms(),
        status="completed",
    )
    db.session.add(row)
    return row


# 综合报告同一份正文内含学生版 / 教师版两段，学生端只返回学生版，避免专业指标透传
_STUDENT_SECTION = "## 学生版"
_TEACHER_SECTION = "## 教师版"


def _split_dual_content(content: str) -> tuple[str, str]:
    """把综合报告正文拆成（学生版, 教师版）。缺少标记时视为同一份内容。"""
    if not content:
        return "", ""
    student_idx = content.find(_STUDENT_SECTION)
    teacher_idx = content.find(_TEACHER_SECTION)
    if student_idx < 0 and teacher_idx < 0:
        return content, content
    if student_idx >= 0 and teacher_idx > student_idx:
        student_part = content[student_idx + len(_STUDENT_SECTION):teacher_idx].strip()
        teacher_part = content[teacher_idx + len(_TEACHER_SECTION):].strip()
        return student_part, teacher_part
    if student_idx >= 0:
        return content[student_idx + len(_STUDENT_SECTION):].strip(), content.strip()
    return content[teacher_idx + len(_TEACHER_SECTION):].strip(), content.strip()


def _content_for_role(content: str, role: str) -> str:
    """学生只下发通俗版正文；教师下发完整正文。"""
    if role != "student":
        return content or ""
    student_part, _ = _split_dual_content(content or "")
    return student_part


def _analysis_public(row: AiAnalysisReport, viewer_role: str = "teacher") -> dict:
    """综合分析行 -> 对外 JSON（不泄露学号/手机号）。"""
    return {
        "id": row.seq_id,
        "student_id": row.student_id or "",
        "student_name": row.student_name,
        "class": row.student_class or "",
        "text_report_id": row.text_report_id or "",
        "video_report_id": row.video_report_id or "",
        "ai_content": _content_for_role(row.ai_content or "", viewer_role),
        "status": row.status or "completed",
        "error_message": row.error_message or "",
        "created_at": (row.create_timestamp // 1000) if row.create_timestamp else None,
        "finished_at": (row.finished_at // 1000) if row.finished_at else None,
        "teacher_read": int(row.teacher_read or 0),
    }


def _analysis_status_public(row: AiAnalysisReport) -> dict:
    """状态轮询专用轻量结构：不含正文，降低轮询开销。"""
    return {
        "id": row.seq_id,
        "student_id": row.student_id or "",
        "student_name": row.student_name,
        "class": row.student_class or "",
        "text_report_id": row.text_report_id or "",
        "video_report_id": row.video_report_id or "",
        "status": row.status or "completed",
        "error_message": row.error_message or "",
        "created_at": (row.create_timestamp // 1000) if row.create_timestamp else None,
        "finished_at": (row.finished_at // 1000) if row.finished_at else None,
        "teacher_read": int(row.teacher_read or 0),
        "eta_seconds": ANALYSIS_ETA_SECONDS if (row.status or "") == "processing" else 0,
    }


def _student_scope_conditions(student: Student) -> list:
    """学生归属条件：优先显式 student_id，兼容存量仅写学号/姓名+班级的数据。"""
    conditions = [AiAnalysisReport.student_id == student.student_id]
    if student.student_no:
        conditions.append(AiAnalysisReport.student_no == student.student_no)
    else:
        conditions.append(and_(
            or_(AiAnalysisReport.student_no.is_(None), AiAnalysisReport.student_no == ""),
            AiAnalysisReport.student_name == student.name,
            AiAnalysisReport.student_class == student.class_,
        ))
    return conditions


def _owns_analysis(row: AiAnalysisReport, student: Student) -> bool:
    if row.student_id:
        return row.student_id == student.student_id
    if student.student_no:
        return row.student_no == student.student_no
    return (
        row.student_name == student.name
        and (row.student_class or "") == (student.class_ or "")
    )


def _teacher_scope_conditions(teacher_id: str, classes: list[str]) -> list:
    """教师可见范围：任教班级，或报告明确归属当前教师（学生转班后仍可见）。"""
    return [
        AiAnalysisReport.student_class.in_(classes),
        AiAnalysisReport.teacher_id == teacher_id,
    ]


def _teacher_can_access(row: AiAnalysisReport, teacher_id: str,
                        classes: list[str]) -> bool:
    return (row.student_class or "") in classes or row.teacher_id == teacher_id


def _find_student(student_id: str) -> Student | None:
    return db.session.execute(
        select(Student).where(Student.student_id == student_id)
    ).scalar_one_or_none()


def _latest_reports(student_id: str) -> tuple[Scl90TextReport | None, VideoFaceReport | None]:
    text_row = db.session.execute(
        select(Scl90TextReport)
        .where(Scl90TextReport.student_id == student_id)
        .order_by(Scl90TextReport.submit_timestamp.desc()).limit(1)
    ).scalar_one_or_none()
    video_row = db.session.execute(
        select(VideoFaceReport)
        .where(VideoFaceReport.student_id == student_id)
        .order_by(VideoFaceReport.create_timestamp.desc()).limit(1)
    ).scalar_one_or_none()
    return text_row, video_row


def _video_metrics(video_row: VideoFaceReport) -> dict:
    metrics = {}
    for raw in (video_row.au_json, video_row.emotion_json):
        if not raw:
            continue
        try:
            metrics.update(json.loads(raw))
        except (ValueError, TypeError):
            pass
    return metrics


def _prompt_inputs(text_row: Scl90TextReport | None,
                   video_row: VideoFaceReport | None) -> tuple[str, str]:
    scl90_json = (
        json.dumps(scores_from_report_row(text_row), ensure_ascii=False, indent=2)
        if text_row else "（无 SCL-90 测评数据）"
    )
    face_json = (
        json.dumps(_video_metrics(video_row), ensure_ascii=False, indent=2)
        if video_row else "（无视频表情分析数据）"
    )
    return scl90_json, face_json


def _analyses_for_student(student: Student) -> list[AiAnalysisReport]:
    """按学生查综合分析历史：显式 student_id 优先，兼容存量学号/姓名+班级。"""
    return db.session.execute(
        select(AiAnalysisReport)
        .where(or_(*_student_scope_conditions(student)))
        .order_by(AiAnalysisReport.create_timestamp.desc())
    ).scalars().all()


def _split_intervention(text: str) -> tuple[str, str]:
    """按【状态分析】/【干预方案】固定标记拆两段；缺标记时整体归入方案段。"""
    status_mark, plan_mark = "【状态分析】", "【干预方案】"
    status_index, plan_index = text.find(status_mark), text.find(plan_mark)
    if status_index != -1 and plan_index != -1 and plan_index > status_index:
        return (
            text[status_index + len(status_mark):plan_index].strip(),
            text[plan_index + len(plan_mark):].strip(),
        )
    return "", text.strip()


@bp.get("/api/teacher/classes")
def teacher_classes():
    user, err = require_teacher()
    if err:
        return err
    return jsonify({"classes": _teacher_classes(user["id"])})


@bp.get("/api/teacher/unmeasured")
def teacher_unmeasured():
    """未测名单：任教班级中没有任何文本测评报告的在读学生。

    口径与班级概览的文本完成率保持一致：按学生当前所在班级统计，
    已注销账号不进入名单；转班学生的历史报告不计入新班级的已测人数。
    """
    user, err = require_teacher()
    if err:
        return err
    authorized = _teacher_classes(user["id"])
    selected = (request.args.get("class") or "").strip()
    if selected:
        if selected not in authorized:
            return jsonify({"error": "无权查看该班级数据"}), 403
        target_classes = [selected]
    else:
        target_classes = authorized
    if not target_classes:
        return jsonify({
            "class": "", "classes": [], "students": [],
            "total": 0, "student_total": 0, "tested": 0,
        })

    # 在读学生：与 dashboard-stats 一致，account_status 为 NULL 的历史数据按正常账号处理
    students = db.session.execute(
        select(Student.student_id, Student.name, Student.student_no, Student.class_)
        .where(
            Student.class_.in_(target_classes),
            or_(Student.account_status.is_(None), Student.account_status != "deleted"),
        )
        .order_by(Student.class_.asc(), Student.name.asc())
    ).all()

    # 已测学生：只要在目标班级提交过文本报告即视为已测，与概览文本完成率同口径
    tested_ids = set(db.session.execute(
        select(Scl90TextReport.student_id)
        .where(Scl90TextReport.student_class.in_(target_classes))
        .distinct()
    ).scalars().all())
    active_ids = {row.student_id for row in students}
    tested_active = tested_ids & active_ids

    unmeasured_rows = [row for row in students if row.student_id not in tested_active]
    unmeasured_ids = [row.student_id for row in unmeasured_rows]
    remind_rows = db.session.execute(
        select(AssessmentReminder.student_id, func.max(AssessmentReminder.created_at))
        .where(
            AssessmentReminder.teacher_id == user["id"],
            AssessmentReminder.student_id.in_(unmeasured_ids),
        )
        .group_by(AssessmentReminder.student_id)
    ).all() if unmeasured_ids else []
    remind_map = {student_id: timestamp // 1000 for student_id, timestamp in remind_rows}

    unmeasured = [{
        "student_id": row.student_id,
        "student_name": row.name,
        "student_no": row.student_no or "",
        "class": row.class_,
        "last_reminded_at": remind_map.get(row.student_id, 0),
    } for row in unmeasured_rows]

    return jsonify({
        "class": selected or ", ".join(target_classes),
        "classes": target_classes,
        "students": unmeasured,
        "total": len(unmeasured),
        "student_total": len(students),
        "tested": len(tested_active),
    })


@bp.post("/api/teacher/unmeasured/remind")
def remind_unmeasured():
    """批量提醒未测学生：校验班级范围、24 小时去重，并通过师生会话留痕。"""
    user, err = require_teacher()
    if err:
        return err
    data = request.get_json(silent=True) or {}
    raw_ids = data.get("student_ids") or []
    if not isinstance(raw_ids, list) or not raw_ids:
        return jsonify({"error": "请选择要提醒的学生"}), 400
    student_ids = list(dict.fromkeys(
        str(item).strip() for item in raw_ids if str(item).strip()
    ))[:200]
    if not student_ids:
        return jsonify({"error": "请选择要提醒的学生"}), 400

    authorized = _teacher_classes(user["id"])
    selected = str(data.get("class") or "").strip()
    if selected and selected not in authorized:
        return jsonify({"error": "无权操作该班级学生"}), 403
    target_classes = [selected] if selected else authorized
    if not target_classes:
        return jsonify({"error": "当前账号还没有绑定班级"}), 400

    students = db.session.execute(
        select(Student.student_id, Student.name, Student.class_)
        .where(
            Student.student_id.in_(student_ids),
            Student.class_.in_(target_classes),
            or_(Student.account_status.is_(None), Student.account_status != "deleted"),
        )
    ).all()
    if not students:
        return jsonify({"error": "所选学生不在当前班级范围"}), 403

    tested_ids = set(db.session.execute(
        select(Scl90TextReport.student_id)
        .where(
            Scl90TextReport.student_class.in_(target_classes),
            Scl90TextReport.student_id.in_(student_ids),
        )
        .distinct()
    ).scalars().all())
    eligible = [row for row in students if row.student_id not in tested_ids]
    if not eligible:
        return jsonify({"ok": True, "sent": 0, "skipped": len(students), "sent_ids": []})

    now = now_ms()
    recent_rows = db.session.execute(
        select(AssessmentReminder.student_id, func.max(AssessmentReminder.created_at))
        .where(
            AssessmentReminder.teacher_id == user["id"],
            AssessmentReminder.student_id.in_([row.student_id for row in eligible]),
        )
        .group_by(AssessmentReminder.student_id)
    ).all()
    recent = {
        student_id: timestamp for student_id, timestamp in recent_rows
        if now - timestamp < REMINDER_COOLDOWN_MS
    }

    sent_ids: list[str] = []
    teacher_name = user.get("name") or "班主任"
    for row in eligible:
        if row.student_id in recent:
            continue
        conv = db.session.scalar(
            select(Conversation).where(
                Conversation.student_id == row.student_id,
                Conversation.teacher_id == user["id"],
            )
        )
        if not conv:
            conv = Conversation(
                id=make_business_id(),
                student_id=row.student_id,
                teacher_id=user["id"],
                student_name=row.name,
                teacher_name=teacher_name,
                updated_timestamp=now,
                create_timestamp=now,
            )
            db.session.add(conv)
        db.session.add(Message(
            id=make_business_id(),
            conversation_id=conv.id,
            sender_id=user["id"],
            sender_role="teacher",
            content=REMINDER_TEXT,
            is_read=0,
            create_timestamp=now,
        ))
        db.session.add(AssessmentReminder(
            teacher_id=user["id"],
            student_id=row.student_id,
            class_name=row.class_,
            created_at=now,
        ))
        conv.updated_timestamp = now
        sent_ids.append(row.student_id)

    db.session.commit()
    return jsonify({
        "ok": True,
        "sent": len(sent_ids),
        "skipped": len(students) - len(sent_ids),
        "sent_ids": sent_ids,
    })


@bp.get("/api/teacher/reports")
def teacher_reports():
    user, err = require_teacher()
    if err:
        return err
    authorized = _teacher_classes(user["id"])
    if not authorized:
        return jsonify({"class": "", "classes": [], "reports": []})

    selected = (request.args.get("class") or "").strip()
    if selected:
        if selected not in authorized:
            return jsonify({"error": "无权查看该班级数据"}), 403
        target_classes = [selected]
    else:
        target_classes = authorized

    rows = db.session.execute(
        select(Scl90TextReport)
        .where(Scl90TextReport.student_class.in_(target_classes))
        .order_by(Scl90TextReport.submit_timestamp.desc())
    ).scalars().all()
    return jsonify({
        "class": selected or ", ".join(target_classes),
        "classes": target_classes,
        "reports": [_scl90_row_public(row) for row in rows],
    })


@bp.get("/api/teacher/report/<report_id>")
def teacher_report_detail(report_id: str):
    """教师查看报告详情：仅限本人任教班级，防止遍历 report_id 读取全校心理档案。"""
    user, err = require_teacher()
    if err:
        return err
    row = db.session.execute(
        select(Scl90TextReport).where(Scl90TextReport.report_id == report_id)
    ).scalar_one_or_none()
    if not row:
        return jsonify({"error": "报告不存在"}), 404
    if row.student_class not in _teacher_classes(user["id"]):
        return jsonify({"error": "无权查看该班级的报告"}), 403
    scenario = crowd_tag_to_scenario(row.crowd_tag)
    return jsonify({
        "id": row.report_id,
        "student_id": row.student_id,
        "student_name": row.student_name,
        "class": row.student_class,
        "scenario": scenario,
        "scenario_name": scenario_display_name(scenario),
        "scores": scores_from_report_row(row),
        "report": _load_ai_content(text_report_id=row.report_id),
        "submitted_at": row.submit_timestamp,
    })


# py-feat 六分类情绪中的负向项，用于概览页"视频消极占比"口径
_NEGATIVE_EMOTIONS = ("anger", "disgust", "fear", "sadness")


@bp.get("/api/teacher/dashboard-stats")
def teacher_dashboard_stats():
    """班级概览大屏数据：应测人数 + 视频通道聚合。

    文本侧聚合（KPI/因子/分布/趋势）由前端基于 /api/teacher/reports 现算，
    此处只补 reports 接口没有的两类数据：在读人数、视频情绪指标。
    """
    user, err = require_teacher()
    if err:
        return err
    authorized = _teacher_classes(user["id"])
    selected = (request.args.get("class") or "").strip()
    if selected:
        if selected not in authorized:
            return jsonify({"error": "无权查看该班级数据"}), 403
        target_classes = [selected]
    else:
        target_classes = authorized
    if not target_classes:
        return jsonify({"classes": [], "videos": []})

    try:
        days = int(request.args.get("days") or 0)
    except ValueError:
        days = 0
    since_ms = now_ms() - days * 86400 * 1000 if days > 0 else None

    students = db.session.execute(
        select(Student.student_id, Student.class_, Student.account_status)
        .where(Student.class_.in_(target_classes))
    ).all()
    active_ids = {sid for sid, _, status in students if status != "deleted"}
    sid_class = {sid: cls for sid, cls, status in students if status != "deleted"}
    totals = {}
    for _, cls, status in students:
        if status != "deleted":
            totals[cls] = totals.get(cls, 0) + 1

    video_rows = db.session.execute(
        select(VideoFaceReport)
        .where(VideoFaceReport.student_id.in_(sid_class.keys() or [""]))
        .order_by(VideoFaceReport.create_timestamp.asc())
    ).scalars().all()

    videos = []
    done_ids = {}   # 班级 -> 已完成视频的学生集合（去重）
    neg_sum, neg_cnt = {}, {}
    for row in video_rows:
        if (row.create_timestamp or 0) < (since_ms or 0):
            continue
        cls = sid_class.get(row.student_id)
        if not cls:
            continue
        metrics = _video_metrics(row)
        emotions = metrics.get("emotions") or {}
        negative_pct = round(
            sum(float(emotions.get(k) or 0) for k in _NEGATIVE_EMOTIONS) * 100, 1)
        videos.append({
            "student_id": row.student_id,
            "class": cls,
            "created_at": (row.create_timestamp // 1000) if row.create_timestamp else None,
            "negative_pct": negative_pct,
            "dominant_emotion": metrics.get("dominant_emotion", ""),
            "status": row.status or "completed",
        })
        if (row.status or "completed") == "completed":
            done_ids.setdefault(cls, set()).add(row.student_id)
            neg_sum[cls] = neg_sum.get(cls, 0.0) + negative_pct
            neg_cnt[cls] = neg_cnt.get(cls, 0) + 1

    classes = [{
        "name": cls,
        "student_total": totals.get(cls, 0),
        "video_done": len(done_ids.get(cls, ())),
        "video_negative_pct": round(neg_sum[cls] / neg_cnt[cls], 1) if neg_cnt.get(cls) else None,
    } for cls in target_classes]
    return jsonify({"classes": classes, "videos": videos})


@bp.post("/api/teacher/report/<report_id>/notify")
def teacher_report_notify(report_id: str):
    """标记高危报告已通知班主任：仅任教班级教师可操作，重复调用幂等。"""
    user, err = require_teacher()
    if err:
        return err
    row = db.session.execute(
        select(Scl90TextReport).where(Scl90TextReport.report_id == report_id)
    ).scalar_one_or_none()
    if not row:
        return jsonify({"error": "报告不存在"}), 404
    if row.student_class not in _teacher_classes(user["id"]):
        return jsonify({"error": "无权操作该班级的报告"}), 403
    if row.notify_status != "notified":
        row.notify_status = "notified"
        row.notified_at = now_ms()
        row.notified_by = user["id"]
        db.session.commit()
    return jsonify({
        "ok": True,
        "notify_status": row.notify_status,
        "notified_at": row.notified_at,
    })


@bp.get("/api/teacher/student/<sid>/reports")
def teacher_student_reports(sid: str):
    """返回该学生所有 SCL-90 报告列表（按时间降序），供教师端报告页左栏历史记录使用。"""
    user, err = require_teacher()
    if err:
        return err
    authorized = _teacher_classes(user["id"])
    student = db.session.get(Student, sid)
    if not student:
        return jsonify({"error": "学生不存在"}), 404
    if student.class_ not in authorized:
        return jsonify({"error": "无权查看该学生数据"}), 403

    rows = db.session.execute(
        select(Scl90TextReport)
        .where(Scl90TextReport.student_id == sid)
        .order_by(Scl90TextReport.submit_timestamp.desc())
    ).scalars().all()

    return jsonify({
        "student_id": sid,
        "student_name": student.name,
        "reports": [_scl90_row_public(row) for row in rows],
    })


@bp.get("/api/teacher/student/<sid>/factor-history")
def teacher_student_factor_history(sid: str):
    """返回该学生所有 SCL-90 报告的因子分（按时间升序），供折线图展示。"""
    user, err = require_teacher()
    if err:
        return err
    authorized = _teacher_classes(user["id"])
    student = db.session.get(Student, sid)
    if not student:
        return jsonify({"error": "学生不存在"}), 404
    if student.class_ not in authorized:
        return jsonify({"error": "无权查看该学生数据"}), 403

    rows = db.session.execute(
        select(Scl90TextReport)
        .where(Scl90TextReport.student_id == sid)
        .order_by(Scl90TextReport.submit_timestamp.asc())
    ).scalars().all()

    factor_cols = [
        ("躯体化", "somatization"),
        ("强迫症状", "ocd"),
        ("人际关系敏感", "interpersonal_sensitivity"),
        ("抑郁", "depression"),
        ("焦虑", "anxiety"),
        ("敌对", "hostility"),
        ("恐怖", "phobic_anxiety"),
        ("偏执", "paranoid_ideation"),
        ("精神病性", "psychoticism"),
        ("其他", "additional"),
    ]
    history = []
    for row in rows:
        item = {
            "submit_time": row.submit_timestamp,
            "total_score": row.total_score,
            "factors": {cn: getattr(row, col) for cn, col in factor_cols},
        }
        history.append(item)

    return jsonify({
        "student_id": sid,
        "student_name": student.name,
        "factor_names": [cn for cn, _ in factor_cols],
        "history": history,
    })


@bp.post("/api/ai/analysis")
def create_analysis():
    """取该生最新 SCL-90 + 最新视频报告联合生成综合分析。"""
    err = ai_unavailable()
    if err:
        return err
    user, err = require_login()
    if err:
        return err
    data = request.get_json(silent=True) or {}
    role = user.get("role")
    target_sid = user["id"]
    if role == "teacher":
        target_sid = str(data.get("student_id", "")).strip()
        if not target_sid:
            return jsonify({"error": "请指定学生 student_id"}), 400

    student = _find_student(target_sid)
    if not student:
        return jsonify({"error": "学生不存在"}), 404
    if role == "teacher" and student.class_ not in _teacher_classes(user["id"]):
        return jsonify({"error": "无权为该学生生成综合分析"}), 403

    text_row, video_row = _latest_reports(target_sid)
    if not text_row and not video_row:
        return jsonify(
            {"error": "该学生还没有任何测评数据，请先完成 SCL-90 测评或视频检测"}
        ), 400
    scl90_json, face_json = _prompt_inputs(text_row, video_row)
    prompt = ANALYSIS_PROMPT.format(
        student_name=student.name, scl90_json=scl90_json, face_json=face_json
    )
    try:
        content = chat(
            [{"role": "system", "content": "你是一位温暖专业的心理健康顾问。"},
             {"role": "user", "content": prompt}],
            temperature=0.5, max_tokens=1536,
        )
    except LLMError as exc:
        return jsonify({"error": f"AI 综合分析生成失败：{exc}"}), 502

    owner = {"id": target_sid, "name": student.name,
             "class": student.class_, "role": "student"}
    row = _save_ai_content(
        owner, content,
        text_report_id=text_row.report_id if text_row else None,
        video_report_id=video_row.video_report_id if video_row else None,
    )
    db.session.commit()
    return jsonify({"ok": True, "analysis": _analysis_public(row, role)})


@bp.get("/api/ai/analyses")
def list_analyses():
    user, err = require_login()
    if err:
        return err
    if user.get("role") == "student":
        student = _find_student(user["id"])
        if not student:
            return jsonify({"analyses": []})
        rows = _analyses_for_student(student)
    else:
        authorized = _teacher_classes(user["id"])
        if not authorized:
            return jsonify({"analyses": []})
        sid = (request.args.get("student_id") or "").strip()
        if sid:
            student = _find_student(sid)
            if not student or student.class_ not in authorized:
                return jsonify({"error": "无权查看该学生的综合分析"}), 403
            rows = _analyses_for_student(student)
        else:
            rows = db.session.execute(
                select(AiAnalysisReport)
                .where(AiAnalysisReport.student_class.in_(authorized))
                .order_by(AiAnalysisReport.create_timestamp.desc())
            ).scalars().all()
    role = user.get("role", "teacher")
    return jsonify({"analyses": [_analysis_public(row, role) for row in rows]})


def _risk_flags(text_report_ids: list[str]) -> dict[str, bool]:
    """批量取文本报告的危机标记，避免列表逐行查询。"""
    if not text_report_ids:
        return {}
    rows = db.session.execute(
        select(Scl90TextReport.report_id, Scl90TextReport.risk_signal)
        .where(Scl90TextReport.report_id.in_(text_report_ids))
    ).all()
    return {report_id: bool(flag) for report_id, flag in rows}


@bp.get("/api/ai/status")
def ai_analysis_status():
    """综合报告轻量状态查询：支持按报告ID / 学生ID 轮询，不含正文。"""
    user, err = require_login()
    if err:
        return err
    role = user.get("role")
    raw_id = (request.args.get("report_id") or "").strip()
    student_arg = (request.args.get("student_id") or "").strip()

    stmt = select(AiAnalysisReport).where(
        AiAnalysisReport.text_report_id.is_not(None),
        AiAnalysisReport.video_report_id.is_not(None),
    )
    if raw_id:
        try:
            seq_id = int(raw_id)
        except ValueError:
            return jsonify({"error": "report_id 不合法"}), 400
        stmt = stmt.where(AiAnalysisReport.seq_id == seq_id)

    if role == "student":
        student = _find_student(user["id"])
        if student is None:
            return jsonify({"items": []})
        stmt = stmt.where(or_(*_student_scope_conditions(student)))
    else:
        authorized = _teacher_classes(user["id"])
        if not authorized:
            return jsonify({"items": []})
        if student_arg:
            student = _find_student(student_arg)
            if student is None:
                return jsonify({"error": "学生不存在"}), 404
            if (student.class_ or "") not in authorized:
                return jsonify({"error": "无权查看该学生数据"}), 403
            stmt = stmt.where(or_(*_student_scope_conditions(student)))
        else:
            stmt = stmt.where(or_(*_teacher_scope_conditions(user["id"], authorized)))

    rows = db.session.execute(
        stmt.order_by(AiAnalysisReport.create_timestamp.desc()).limit(20)
    ).scalars().all()
    return jsonify({"items": [_analysis_status_public(row) for row in rows]})


@bp.get("/api/ai/analysis/<int:report_id>")
def get_analysis(report_id: int):
    """综合报告详情：学生仅本人、教师仅本班。"""
    user, err = require_login()
    if err:
        return err
    row = db.session.get(AiAnalysisReport, report_id)
    if row is None:
        return jsonify({"error": "综合报告不存在"}), 404

    role = user.get("role", "teacher")
    if role == "student":
        student = _find_student(user["id"])
        if student is None or not _owns_analysis(row, student):
            return jsonify({"error": "无权查看该报告"}), 403
    elif not _teacher_can_access(row, user["id"], _teacher_classes(user["id"])):
        return jsonify({"error": "无权查看该报告"}), 403
    return jsonify({"analysis": _analysis_public(row, role)})


@bp.post("/api/ai/analysis/retry")
def retry_analysis():
    """失败重跑：复用原归档行，不产生重复数据。"""
    user, err = require_login()
    if err:
        return err
    data = request.get_json(silent=True) or {}
    try:
        seq_id = int(data.get("report_id"))
    except (TypeError, ValueError):
        return jsonify({"error": "report_id 不合法"}), 400

    row = db.session.get(AiAnalysisReport, seq_id)
    if row is None:
        return jsonify({"error": "综合报告不存在"}), 404
    if not (row.text_report_id and row.video_report_id):
        return jsonify({"error": "仅综合报告支持重新生成"}), 400

    role = user.get("role", "teacher")
    if role == "student":
        student = _find_student(user["id"])
        if student is None or not _owns_analysis(row, student):
            return jsonify({"error": "无权操作该报告"}), 403
    elif not _teacher_can_access(row, user["id"], _teacher_classes(user["id"])):
        return jsonify({"error": "无权操作该报告"}), 403

    if row.status == "completed" and row.ai_content:
        return jsonify({"ok": True, "status": "completed", "id": seq_id})
    retry_composite(seq_id)
    return jsonify({"ok": True, "status": "processing", "id": seq_id})


@bp.get("/api/teacher/ai/composites")
def teacher_ai_composites():
    """教师端综合报告列表：仅本班，返回状态与未读数（不含正文）。"""
    user, err = require_teacher()
    if err:
        return err
    authorized = _teacher_classes(user["id"])
    if not authorized:
        return jsonify({"reports": [], "unread": 0})

    class_arg = (request.args.get("class") or "").strip()
    if class_arg and class_arg not in authorized:
        return jsonify({"error": "无权查看该班级"}), 403
    scope = [class_arg] if class_arg else authorized

    rows = db.session.execute(
        select(AiAnalysisReport)
        .where(
            or_(*_teacher_scope_conditions(user["id"], scope)),
            AiAnalysisReport.text_report_id.is_not(None),
            AiAnalysisReport.video_report_id.is_not(None),
        )
        .order_by(AiAnalysisReport.create_timestamp.desc())
        .limit(200)
    ).scalars().all()

    risk_map = _risk_flags([row.text_report_id for row in rows if row.text_report_id])
    items = []
    unread = 0
    for row in rows:
        item = _analysis_status_public(row)
        item["risk"] = bool(risk_map.get(row.text_report_id or ""))
        items.append(item)
        if item["status"] == "completed" and not item["teacher_read"]:
            unread += 1
    return jsonify({"reports": items, "unread": unread})


@bp.get("/api/teacher/ai/unread-count")
def teacher_ai_unread_count():
    """教师端红点计数：本班已完成且未读的综合报告数。"""
    user, err = require_teacher()
    if err:
        return err
    authorized = _teacher_classes(user["id"])
    if not authorized:
        return jsonify({"count": 0})
    count = db.session.execute(
        select(func.count()).select_from(AiAnalysisReport).where(
            or_(*_teacher_scope_conditions(user["id"], authorized)),
            AiAnalysisReport.text_report_id.is_not(None),
            AiAnalysisReport.video_report_id.is_not(None),
            AiAnalysisReport.status == "completed",
            AiAnalysisReport.teacher_read == 0,
        )
    ).scalar_one()
    return jsonify({"count": int(count or 0)})


@bp.post("/api/teacher/ai/read")
def teacher_ai_mark_read():
    """教师查看学生详情后清除红点：按报告ID或学生ID批量置为已读。"""
    user, err = require_teacher()
    if err:
        return err
    authorized = _teacher_classes(user["id"])
    if not authorized:
        return jsonify({"error": "无权操作"}), 403

    data = request.get_json(silent=True) or {}
    raw_id = data.get("report_id")
    student_id = str(data.get("student_id") or "").strip()

    stmt = select(AiAnalysisReport).where(
        or_(*_teacher_scope_conditions(user["id"], authorized)),
        AiAnalysisReport.text_report_id.is_not(None),
        AiAnalysisReport.video_report_id.is_not(None),
    )
    if raw_id is not None:
        try:
            stmt = stmt.where(AiAnalysisReport.seq_id == int(raw_id))
        except (TypeError, ValueError):
            return jsonify({"error": "report_id 不合法"}), 400
    elif student_id:
        stmt = stmt.where(AiAnalysisReport.student_id == student_id)
    else:
        return jsonify({"error": "请指定 report_id 或 student_id"}), 400

    rows = db.session.execute(stmt).scalars().all()
    for row in rows:
        row.teacher_read = 1
    db.session.commit()
    return jsonify({"ok": True, "updated": len(rows)})


@bp.post("/api/ai/intervention")
def create_intervention():
    """教师端干预建议：只读最新两类报告生成，不写归档表。"""
    err = ai_unavailable()
    if err:
        return err
    user, err = require_login()
    if err:
        return err
    if user.get("role") != "teacher":
        return jsonify({"error": "仅教师账号可使用 AI 干预建议"}), 403
    data = request.get_json(silent=True) or {}
    target_sid = str(data.get("student_id", "")).strip()
    if not target_sid:
        return jsonify({"error": "请指定学生 student_id"}), 400

    student = _find_student(target_sid)
    if not student:
        return jsonify({"error": "学生不存在"}), 404
    if student.class_ not in _teacher_classes(user["id"]):
        return jsonify({"error": "无权为该学生生成干预建议"}), 403

    text_row, video_row = _latest_reports(target_sid)
    if not text_row and not video_row:
        return jsonify({"error": "该学生还没有任何测评数据，无法生成干预建议"}), 400
    scl90_json, face_json = _prompt_inputs(text_row, video_row)
    prompt = INTERVENTION_PROMPT.format(
        student_name=student.name, scl90_json=scl90_json, face_json=face_json
    )
    try:
        content = chat(
            [{"role": "system",
              "content": "你是资深学校心理健康教育指导教师，为班主任提供客观研判与可落地的干预建议。"},
             {"role": "user", "content": prompt}],
            temperature=0.5, max_tokens=1536,
        )
    except LLMError as exc:
        return jsonify({"error": f"AI 干预建议生成失败：{exc}"}), 502

    status_text, plan_text = _split_intervention(content)
    return jsonify({
        "ok": True,
        "student_name": student.name,
        "class": student.class_ or "",
        "status": status_text,
        "plan": plan_text,
        "generated_at": int(time.time()),
    })


def _case_history(row: InterventionCase) -> list[dict]:
    """解析跟进轨迹；历史数据损坏时返回空数组，不影响主流程。"""
    try:
        history = json.loads(row.history or "[]")
    except (TypeError, ValueError):
        return []
    return history if isinstance(history, list) else []


def _case_history_public(row: InterventionCase) -> list[dict]:
    """对外输出轨迹：兼容历史秒级数据，统一转为秒（与 created_at/updated_at 口径一致）。"""
    result = []
    for item in _case_history(row):
        if not isinstance(item, dict):
            continue
        entry = dict(item)
        at = entry.get("at")
        if isinstance(at, (int, float)) and at > 1_000_000_000_000:
            entry["at"] = int(at // 1000)
        result.append(entry)
    return result


def _case_dict(row: InterventionCase) -> dict:
    return {
        "id": row.case_id,
        "student_id": row.student_id,
        "student_name": row.student_name,
        "class": row.class_name,
        "risk_level": row.risk_level,
        "status": row.status,
        "note": row.note or "",
        "next_follow_up_at": row.next_follow_up_at or 0,
        "history": _case_history_public(row),
        "intervention_type": row.intervention_type,
        "created_at": row.created_at // 1000,
        "updated_at": row.updated_at // 1000,
    }


def _case_note(value) -> str:
    return str(value or "").strip()[:2000]


def _case_follow_up(value) -> int | None:
    """跟进日期统一存秒；非法值按“不设置”处理。"""
    try:
        timestamp = int(value)
    except (TypeError, ValueError):
        return None
    return timestamp if timestamp > 0 else None


@bp.get("/api/teacher/intervention-cases")
def list_intervention_cases():
    """教师跟进台账：只看自己名下、且班级仍在任教范围内的跟进单。"""
    user, err = require_teacher()
    if err:
        return err
    authorized = _teacher_classes(user["id"])
    if not authorized:
        return jsonify({"cases": []})
    selected = (request.args.get("class") or "").strip()
    if selected and selected not in authorized:
        return jsonify({"error": "无权查看该班级数据"}), 403
    conditions = [
        InterventionCase.teacher_id == user["id"],
        InterventionCase.class_name.in_([selected] if selected else authorized),
    ]
    # 学生跟进详情页按学生取跟进单；先校验班级权限，避免越权探测
    student_id = (request.args.get("student_id") or "").strip()
    if student_id:
        student = db.session.get(Student, student_id)
        if not student or student.class_ not in authorized:
            return jsonify({"error": "该学生不在你的任教班级"}), 403
        conditions.append(InterventionCase.student_id == student_id)
    rows = db.session.scalars(
        select(InterventionCase)
        .where(*conditions)
        .order_by(InterventionCase.updated_at.desc())
        .limit(200)
    ).all()
    return jsonify({"cases": [_case_dict(row) for row in rows]})


def _report_metric(row: Scl90TextReport | None) -> dict | None:
    """干预前/后报告的轻量指标：交给前端 riskLevel 计算，保证与报告页同口径。"""
    if not row:
        return None
    return {
        "report_id": row.report_id,
        "total_score": row.total_score,
        "factor_avgs": {cn: getattr(row, col) for cn, col in FACTOR_EN_MAP.items()},
        "crisis": row.risk_signal or 0,
        "submitted_at": (row.submit_timestamp // 1000) if row.submit_timestamp else None,
    }


def _query_seconds(value) -> int | None:
    try:
        timestamp = int(value)
    except (TypeError, ValueError):
        return None
    return timestamp if timestamp > 0 else None


@bp.get("/api/teacher/follow-ups")
def list_teacher_follow_ups():
    """教师跟进效果聚合：跟进单 + 干预前/后报告，供 KPI、图表与明细一次算完。"""
    user, err = require_teacher()
    if err:
        return err
    authorized = _teacher_classes(user["id"])
    if not authorized:
        return jsonify({"items": []})

    selected = (request.args.get("class") or "").strip()
    if selected and selected not in authorized:
        return jsonify({"error": "无权查看该班级数据"}), 403
    status = (request.args.get("status") or "").strip()
    if status and status not in CASE_STATUSES:
        return jsonify({"error": "跟进状态不合法"}), 400

    conditions = [
        InterventionCase.teacher_id == user["id"],
        InterventionCase.class_name.in_([selected] if selected else authorized),
    ]
    if status:
        conditions.append(InterventionCase.status == status)
    from_ts = _query_seconds(request.args.get("from"))
    to_ts = _query_seconds(request.args.get("to"))
    if from_ts:
        conditions.append(InterventionCase.updated_at >= from_ts * 1000)
    if to_ts:
        conditions.append(InterventionCase.updated_at <= to_ts * 1000)

    rows = db.session.scalars(
        select(InterventionCase)
        .where(*conditions)
        .order_by(InterventionCase.updated_at.desc())
        .limit(200)
    ).all()
    if not rows:
        return jsonify({"items": []})

    # 一次取回涉及学生的全部文本报告，按时间升序分组，避免逐单查询造成 N+1
    student_ids = {row.student_id for row in rows}
    reports = db.session.scalars(
        select(Scl90TextReport)
        .where(Scl90TextReport.student_id.in_(student_ids))
        .order_by(Scl90TextReport.student_id.asc(), Scl90TextReport.submit_timestamp.asc())
    ).all()
    grouped: dict[str, list[Scl90TextReport]] = {}
    for report in reports:
        grouped.setdefault(report.student_id, []).append(report)

    items = []
    for row in rows:
        baseline = None
        latest = None
        for report in grouped.get(row.student_id, []):
            if (report.submit_timestamp or 0) <= row.created_at:
                baseline = report
            else:
                latest = report
        items.append({
            **_case_dict(row),
            "baseline": _report_metric(baseline),
            "latest": _report_metric(latest),
            "has_review": latest is not None,
        })
    return jsonify({"items": items})


@bp.post("/api/teacher/intervention-cases")
def create_intervention_case():
    """为班级学生建立跟进单；同一教师同一学生只保留一个未结案跟进。"""
    user, err = require_teacher()
    if err:
        return err
    data = request.get_json(silent=True) or {}
    student_id = str(data.get("student_id") or "").strip()
    if not student_id:
        return jsonify({"error": "请选择学生"}), 400
    student = db.session.get(Student, student_id)
    authorized = _teacher_classes(user["id"])
    if not student or student.class_ not in authorized:
        return jsonify({"error": "该学生不在你的任教班级"}), 403
    if student.account_status == "deleted":
        return jsonify({"error": "该学生账号已注销"}), 400

    risk_level = str(data.get("risk_level") or "high").strip()
    if risk_level not in CASE_RISK_LEVELS:
        return jsonify({"error": "风险等级不合法"}), 400
    intervention_type = str(data.get("intervention_type") or "").strip() or None
    if intervention_type and intervention_type not in CASE_INTERVENTION_TYPES:
        return jsonify({"error": "干预类型不合法"}), 400

    existing = db.session.scalar(
        select(InterventionCase).where(
            InterventionCase.teacher_id == user["id"],
            InterventionCase.student_id == student_id,
            InterventionCase.status != "closed",
        )
    )
    if existing:
        return jsonify({"error": "该学生已有未结案跟进", "case": _case_dict(existing)}), 409

    now = now_ms()
    note = _case_note(data.get("note"))
    row = InterventionCase(
        case_id=make_business_id(),
        student_id=student.student_id,
        student_name=student.name,
        class_name=student.class_,
        teacher_id=user["id"],
        risk_level=risk_level,
        status="pending",
        note=note,
        next_follow_up_at=_case_follow_up(data.get("next_follow_up_at")),
        intervention_type=intervention_type,
        # 数据库时间戳统一存毫秒；接口输出时再由 _case_history_public 转为秒
        history=json.dumps([{
            "status": "pending", "note": note, "at": now,
        }], ensure_ascii=False),
        created_at=now,
        updated_at=now,
    )
    db.session.add(row)
    db.session.commit()
    return jsonify({"ok": True, "case": _case_dict(row)}), 201


@bp.patch("/api/teacher/intervention-cases/<case_id>")
def update_intervention_case(case_id: str):
    """更新跟进状态、备注与下次回访时间，并把本次变化写入轨迹。"""
    user, err = require_teacher()
    if err:
        return err
    row = db.session.scalar(
        select(InterventionCase).where(
            InterventionCase.case_id == case_id,
            InterventionCase.teacher_id == user["id"],
        )
    )
    if not row:
        return jsonify({"error": "跟进单不存在"}), 404

    data = request.get_json(silent=True) or {}
    status = str(data.get("status") or row.status).strip()
    if status not in CASE_STATUSES:
        return jsonify({"error": "跟进状态不合法"}), 400
    note = _case_note(data["note"]) if "note" in data else (row.note or "")
    follow_up = (
        _case_follow_up(data.get("next_follow_up_at"))
        if "next_follow_up_at" in data else row.next_follow_up_at
    )
    intervention_type = row.intervention_type
    if "intervention_type" in data:
        intervention_type = str(data.get("intervention_type") or "").strip() or None
        if intervention_type and intervention_type not in CASE_INTERVENTION_TYPES:
            return jsonify({"error": "干预类型不合法"}), 400

    changed = (
        status != row.status
        or note != (row.note or "")
        or follow_up != row.next_follow_up_at
        or intervention_type != row.intervention_type
    )
    if changed:
        now = now_ms()
        history = _case_history(row)
        history.append({"status": status, "note": note, "at": now})
        row.status = status
        row.note = note
        row.next_follow_up_at = follow_up
        row.intervention_type = intervention_type
        row.history = json.dumps(history, ensure_ascii=False)
        row.updated_at = now
        db.session.commit()
    return jsonify({"ok": True, "case": _case_dict(row)})


def _briefing_number(value, lo: float = 0.0, hi: float = 1_000_000.0) -> float:
    """把前端传来的统计值收敛到安全区间，避免异常数据进入提示词。"""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return lo
    return max(lo, min(hi, number))


def _rule_based_briefing(scope: str, range_label: str, stats: dict, factors: list[dict]) -> str:
    """LLM 不可用时的确定性简报：只复述聚合数字，保证离线演示可用。"""
    total = int(stats["total_students"])
    tested = int(stats["tested"])
    pct = stats["text_pct"]
    high, medium, low, normal = (
        int(stats["high"]), int(stats["medium"]), int(stats["low"]), int(stats["normal"]),
    )
    delta = int(stats["high_delta"])
    new_high, downgraded = int(stats["new_high"]), int(stats["downgraded"])
    factor_text = "、".join(
        f"{item['name']}（均值 {item['avg']}）" for item in factors[:3]
    ) or "暂无明显聚集的异常因子"

    if total == 0:
        overview = f"{range_label}，{scope}暂无可统计的应测学生。"
    else:
        overview = f"{range_label}，{scope}应测 {total} 人，已完成文本测评 {tested} 人，完成率 {pct}%。"

    risk = (
        f"高危 {high} 人、中危 {medium} 人、低危 {low} 人、正常 {normal} 人。"
        if tested else "当前范围暂无有效测评数据，风险结构待补测后更新。"
    )

    if new_high == 0 and downgraded == 0:
        change = "与上一次可对比报告相比，高危人数基本持平。"
    elif delta == 0:
        change = f"新升高危 {new_high} 人，高危降级 {downgraded} 人，净变化为 0 人。"
    else:
        direction = "增加" if delta > 0 else "减少"
        change = f"新升高危 {new_high} 人，高危降级 {downgraded} 人，高危净{direction} {abs(delta)} 人。"

    actions = []
    if total > tested:
        actions.append(f"优先完成 {total - tested} 名未测学生的补测，避免风险遗漏。")
    if high > 0:
        actions.append("对高危学生按学校心理危机干预流程逐一核实、记录并安排后续跟进。")
    if medium > 0:
        actions.append("对中危学生安排重点访谈，结合近期学习与生活事件持续观察。")
    actions.append(f"围绕重点因子（{factor_text}）开展主题班会或团体辅导。")
    actions.append("与家长沟通时只反馈支持建议，避免给学生贴标签。")

    lines = [
        "## 总体完成情况", overview,
        "## 风险结构", risk,
        "## 变化与重点", f"{change} 当前重点因子：{factor_text}。",
        "## 建议动作", *[f"- {item}" for item in actions],
        "本简报由 AI 基于聚合数据生成，仅供教师工作参考，不替代专业诊断。",
    ]
    return "\n\n".join(lines)


@bp.post("/api/teacher/class-briefing")
def class_briefing():
    """班级心理简报：按当前筛选口径生成聚合简报，不返回学生姓名。

    前端把已计算好的聚合数据传入，保证简报与工作台当前筛选完全一致；
    这里只做权限校验、数值收敛和文本生成，不写库。
    """
    user, err = require_teacher()
    if err:
        return err
    data = request.get_json(silent=True) or {}
    selected = str(data.get("class") or "").strip()
    if selected and selected not in _teacher_classes(user["id"]):
        return jsonify({"error": "无权查看该班级数据"}), 403

    scope = selected or "全部绑定班级"
    range_label = str(data.get("range_label") or "当前筛选范围").strip()[:40] or "当前筛选范围"
    raw = data.get("stats") or {}
    stats = {
        "total_students": int(_briefing_number(raw.get("total_students"), 0, 100000)),
        "tested": int(_briefing_number(raw.get("tested"), 0, 100000)),
        "text_pct": round(_briefing_number(raw.get("text_pct"), 0, 100), 1),
        "high": int(_briefing_number(raw.get("high"), 0, 100000)),
        "medium": int(_briefing_number(raw.get("medium"), 0, 100000)),
        "low": int(_briefing_number(raw.get("low"), 0, 100000)),
        "normal": int(_briefing_number(raw.get("normal"), 0, 100000)),
        "video_done": int(_briefing_number(raw.get("video_done"), 0, 100000)),
        "video_pct": round(_briefing_number(raw.get("video_pct"), 0, 100), 1),
        "new_high": int(_briefing_number(raw.get("new_high"), 0, 100000)),
        "downgraded": int(_briefing_number(raw.get("downgraded"), 0, 100000)),
        "high_delta": int(_briefing_number(raw.get("high_delta"), -100000, 100000)),
    }
    factors = []
    for item in (data.get("top_factors") or [])[:5]:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()[:20]
        if not name:
            continue
        factors.append({
            "name": name,
            "avg": round(_briefing_number(item.get("avg"), 0, 5), 2),
            "over": int(_briefing_number(item.get("over"), 0, 100000)),
        })

    payload = {"scope": scope, "range": range_label, "stats": stats, "top_factors": factors}
    content, source = "", "rule"
    try:
        content = chat(
            [{"role": "system",
              "content": "你是学校心理健康教育指导中心的资深分析师，只根据给定聚合数据写简报。"},
             {"role": "user",
              "content": CLASS_BRIEFING_PROMPT.format(
                  payload_json=json.dumps(payload, ensure_ascii=False)
              )}],
            temperature=0.4, max_tokens=1200,
        )
        if content.strip():
            source = "ai"
    except Exception:
        content = ""

    if not content.strip():
        content = _rule_based_briefing(scope, range_label, stats, factors)
        source = "rule"

    return jsonify({
        "ok": True,
        "class": scope,
        "range": range_label,
        "content": content,
        "source": source,
        "generated_at": int(time.time()),
    })


@bp.get("/api/teacher/class-options")
def class_options():
    """系统内全部有效班级（任教班级自主修改的选项源）。

    无班级主表：有效班级 = 学生在读班级 ∪ 历史教师绑定班级；
    按名称年级前缀（如「初一(2)班」→ 初一）尽力分组，识别不了的归入「其他」。
    max_classes 为可选上限（0 表示不限制），与后端保存校验同源。
    """
    _, err = require_teacher()
    if err:
        return err
    from ..security import MAX_TEACHER_CLASSES
    from ..services.class_group import grouped_valid_classes

    payload = grouped_valid_classes()
    payload["max_classes"] = MAX_TEACHER_CLASSES
    return jsonify(payload)
