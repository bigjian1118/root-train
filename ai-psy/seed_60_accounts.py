# -*- coding: utf-8 -*-
"""演示数据重建：6 名教师 + 68 名学生 + 5 个班级 + 每人 5 次双通道测评。

运行方式（项目根目录）：
    runtime\\venv\\Scripts\\python.exe app\\seed_60_accounts.py          # 交互确认
    runtime\\venv\\Scripts\\python.exe app\\seed_60_accounts.py --force  # 跳过确认

说明：
  1. 本脚本会清空教师、学生、班级绑定、测评报告、跟进单、预约、倾诉等业务数据后重建；
     安全词表、文章、活动素材等公共内容表保持不变。执行前需输入 YES 确认，避免误覆盖。
  2. 王老师同时绑定 11/22/33/44/55 五个班，是 68 名学生的共同心理老师。
  3. 每名学生生成 5 次文本 SCL-90 + 5 次视频表情 + 5 份 AI 综合报告，
     文本因子均分在所属风险档内随机，视频情绪与 AU 指标同样随机扰动。
  4. 最近一次测评固定为：4 名高危、3 名中危，其余为低危/正常；
     跟进单的 baseline 取第 4 次测评、latest 取第 5 次测评，便于查看干预效果。
  5. 账号密码与现有约定一致：手机号即密码；备用账号为 88 + 学号/工号。
"""
import json
import random
import sys
from datetime import datetime, timedelta
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from flask import Flask  # noqa: E402
from sqlalchemy import text  # noqa: E402

from server.config import Config  # noqa: E402
from server.extensions import db  # noqa: E402
from server.models import (  # noqa: E402
    AiAnalysisReport, Appointment, Conversation, CounselingSlot, InterventionCase,
    Message, Scl90TextReport, Student, Teacher, TeacherClass, VideoFaceReport,
)
from server.scoring import (  # noqa: E402
    CHINA_NORM, CRISIS_QUESTIONS, FACTOR_MAP, compute_scores, factor_averages,
)
from server.security import build_password_hash  # noqa: E402

# 复用现有种子脚本里的公共素材与预约/倾诉生成逻辑，避免两套演示数据写法分叉
from seed_test_data import (  # noqa: E402
    AU_KEYS, BASE_DAY, SEVERITY_AU, SEVERITY_DOMINANT, SEVERITY_EMOTIONS,
    _build_composite_content, _seed_appointments, _seed_conversations,
    _seed_counseling_slots, to_ms,
)

RNG = random.Random(20261206)
BACKUP_ACCOUNT_PREFIX = "88"

CLASS_NAMES = ["11班", "22班", "33班", "44班", "55班"]
CLASS_SIZES = [14, 14, 13, 13, 14]

# 最新一次测评的风险编排：4 高危、3 中危，其余低危/正常
HIGH_INDEXES = {0, 14, 28, 41}
MEDIUM_INDEXES = {5, 18, 32}

# 5 次测评：第 4 次作为跟进 baseline（7 天前），第 5 次作为 latest（1 天前）
SESSION_DAYS = [-70, -56, -35, -7, -1]
CASE_CREATED_DAYS = -4

# 68 个不重复姓名，覆盖五个班级
STUDENT_NAMES = [
    "王子涵", "李子轩", "张雨桐", "刘思远", "陈嘉怡", "杨浩然", "黄若曦",
    "赵明轩", "周诗涵", "吴俊杰", "徐欣怡", "孙宇航", "马梦瑶", "朱晨曦",
    "胡一鸣", "郭佳宁", "何雨欣", "高子墨", "林诗琪", "罗天宇", "郑心怡",
    "梁博文", "谢雨萱", "宋佳琪", "唐子豪", "许若彤", "韩泽宇", "冯欣妍",
    "邓皓轩", "曹雨琪", "彭俊熙", "曾梓涵", "肖一凡", "田佳怡", "董浩宇",
    "袁梦琪", "潘子睿", "于欣怡", "蒋昊然", "蔡雨桐", "余思琪", "杜明杰",
    "叶梓萱", "程俊豪", "苏婉清", "魏子涵", "吕嘉豪", "丁雨欣", "任浩宇",
    "沈梦瑶", "姚子轩", "卢欣怡", "姜宇航", "崔佳琪",
    "周子涵", "林浩然", "陈雨桐", "刘欣怡", "黄俊杰", "赵梦瑶", "孙嘉怡",
    "李晨曦", "周宇航", "吴思远", "徐佳宁", "马诗琪", "朱一鸣", "胡雨欣",
]

TEACHERS = [
    {"name": "王老师", "phone": "19911111111", "job_number": "100001",
     "classes": ["11班", "22班", "33班", "44班", "55班"]},
    {"name": "李老师", "phone": "19922222222", "job_number": "100002",
     "classes": ["11班", "22班"]},
    {"name": "张老师", "phone": "19933333333", "job_number": "100003",
     "classes": ["22班", "33班"]},
    {"name": "刘老师", "phone": "19944444444", "job_number": "100004",
     "classes": ["33班", "44班"]},
    {"name": "陈老师", "phone": "19955555555", "job_number": "100005",
     "classes": ["44班"]},
    {"name": "赵老师", "phone": "19966666666", "job_number": "100006",
     "classes": ["11班"]},
]

CASE_NOTES = [
    "已与学生完成一次 20 分钟面谈，情绪较初次沟通时平稳。",
    "已联系家长，约定减少晚间课外任务，保证 23:00 前入睡。",
    "建议参加本周团体辅导，学生已同意并留下联系方式。",
    "复测前安排一次简短回访，重点确认睡眠与食欲变化。",
    "学生主动预约了心理中心，转为每周一次个体咨询。",
]
CASE_TYPES = ["individual", "group", "family", "self"]
CASE_STATUSES = ["pending", "contacted", "referred", "closed"]


def level_of(result: dict) -> str:
    """与前端 riskLevel 完全一致的四级分层，用于校验生成的数据档位。"""
    total = result["总分"]
    max_z = max((item["标准差倍数"] for item in result["因子分"].values()), default=0)
    if result["危机信号"] or total >= 250 or max_z >= 2.0:
        return "high"
    if total >= 200 or max_z >= 1.0:
        return "medium"
    if total >= 160 or max_z >= 0.5:
        return "low"
    return "normal"


def _answers_for_avg(items: list[int], target: float) -> dict[int, int]:
    """把单个因子的目标均分拆成 1~5 的整数作答，保持总分接近 target。"""
    total_target = max(len(items), min(len(items) * 5, round(target * len(items))))
    scores = [1] * len(items)
    remaining = total_target - len(items)
    capacity = [4] * len(items)
    while remaining > 0:
        candidates = [index for index, cap in enumerate(capacity) if cap > 0]
        index = RNG.choice(candidates)
        add = RNG.randint(1, min(capacity[index], remaining))
        scores[index] += add
        capacity[index] -= add
        remaining -= add
    return dict(zip(items, scores))


def build_random_answers(severity: str) -> dict[int, int]:
    """按档位随机生成 90 题作答；不同因子均分随机，但整体风险档位可控。"""
    answers: dict[int, int] = {}
    for factor, items in FACTOR_MAP.items():
        norm_mean, norm_std = CHINA_NORM[factor]
        if severity == "normal":
            target = RNG.uniform(1.05, 1.35)
        elif severity == "mild":
            target = min(RNG.uniform(1.7, 2.0), norm_mean + 0.9 * norm_std)
        elif severity == "moderate":
            target = min(RNG.uniform(2.25, 2.55), norm_mean + 1.85 * norm_std)
        else:
            target = RNG.uniform(2.8, 3.7)
        answers.update(_answers_for_avg(items, target))

    if severity == "crisis":
        for index, qid in enumerate(CRISIS_QUESTIONS):
            answers[qid] = 4 if index % 2 == 0 else RNG.choice([4, 5])
    else:
        # 非危机档位不允许命中危机题，避免误判为高危
        for qid in CRISIS_QUESTIONS:
            answers[qid] = min(answers[qid], 3)
    return answers


def build_answers(severity: str) -> tuple[dict[int, int], dict]:
    """重复采样直到落入目标风险档，返回作答与计分结果。"""
    expected = {"normal": "normal", "mild": "low", "moderate": "medium", "crisis": "high"}[severity]
    for _ in range(120):
        answers = build_random_answers(severity)
        result = compute_scores(answers)
        if level_of(result) == expected:
            return answers, result
    # 极端情况下退回现有种子脚本的确定性算法，保证脚本不失败
    from seed_test_data import _build_answers
    answers = _build_answers(severity)
    return answers, compute_scores(answers)


def build_random_video(severity: str) -> dict:
    """在现有视频指标模板上加入随机扰动，保持主导情绪与档位一致。"""
    emotions = {
        key: max(0.01, value + RNG.uniform(-0.04, 0.04))
        for key, value in SEVERITY_EMOTIONS[severity].items()
    }
    total = sum(emotions.values())
    emotions = {key: round(value / total, 4) for key, value in emotions.items()}
    dominant = max(emotions, key=emotions.get) if severity != "crisis" \
        else SEVERITY_DOMINANT[severity]

    au = {}
    for key, base in zip(AU_KEYS, SEVERITY_AU[severity]):
        mean = min(1.0, max(0.01, base + RNG.uniform(-0.07, 0.07)))
        au[key] = {"mean": round(mean, 3), "max": round(min(1.0, mean * 1.35), 3)}

    activity = {"normal": 0.92, "mild": 0.80, "moderate": 0.63, "crisis": 0.45}[severity]
    au_json = json.dumps({
        "au": au,
        "total_frames": 450,
        "face_frames": {"normal": 442, "mild": 436, "moderate": 428, "crisis": 418}[severity],
        "face_activity": round(activity + RNG.uniform(-0.04, 0.04), 3),
        "physiology": {
            "heart_rate": {"normal": 72, "mild": 78, "moderate": 86, "crisis": 94}[severity]
                          + RNG.randint(-3, 3),
            "hrv_ms": {"normal": 58, "mild": 49, "moderate": 40, "crisis": 31}[severity]
                      + RNG.randint(-4, 4),
            "spo2": {"normal": 98, "mild": 97, "moderate": 97, "crisis": 96}[severity],
            "stress_index": {"normal": 32, "mild": 48, "moderate": 66, "crisis": 82}[severity]
                            + RNG.randint(-4, 4),
        },
    }, ensure_ascii=False)
    emotion_json = json.dumps({
        "emotions": emotions,
        "dominant_emotion": dominant,
        "dominant_emotion_source": "model",
        "smile_detected": severity == "normal",
        "trend": [
            {"second": step, "dominant": dominant,
             "confidence": round(max(0.35, emotions[dominant] - step * 0.01), 3)}
            for step in range(6)
        ],
    }, ensure_ascii=False)
    return {
        "au_json": au_json,
        "emotion_json": emotion_json,
        "landmark_json": json.dumps({"points": 468, "sample_frames": 12}, ensure_ascii=False),
        "prominent_dimension": dominant,
    }


def seed_teachers() -> list[dict]:
    records = []
    for index, row in enumerate(TEACHERS):
        teacher_id = f"20260101{row['job_number']}"
        db.session.add(Teacher(
            teacher_id=teacher_id,
            name=row["name"],
            class_="、".join(row["classes"]),
            job_number=row["job_number"],
            account=f"{BACKUP_ACCOUNT_PREFIX}{row['job_number']}",
            password=build_password_hash(row["phone"]),
            phone=row["phone"],
            login_timestamp=to_ms(BASE_DAY - timedelta(days=3, minutes=index * 7)),
            account_status="active",
        ))
        for class_index, class_name in enumerate(row["classes"]):
            db.session.add(TeacherClass(
                teacher_id=teacher_id,
                class_id=class_name,
                create_timestamp=to_ms(BASE_DAY - timedelta(days=200, minutes=class_index)),
            ))
        records.append({**row, "teacher_id": teacher_id})
    return records


def seed_students() -> list[dict]:
    class_plan = []
    for class_name, size in zip(CLASS_NAMES, CLASS_SIZES):
        class_plan.extend([class_name] * size)

    records = []
    for index, name in enumerate(STUDENT_NAMES):
        student_no = str(20260001 + index)
        phone = str(19900000001 + index)
        student_id = f"20260101{student_no}"
        db.session.add(Student(
            student_id=student_id,
            name=name,
            class_=class_plan[index],
            student_no=student_no,
            account=f"{BACKUP_ACCOUNT_PREFIX}{student_no}",
            password=build_password_hash(phone),
            phone=phone,
            register_timestamp=to_ms(BASE_DAY - timedelta(days=300, minutes=index * 3)),
            account_status="active",
        ))
        records.append({
            "student_id": student_id,
            "name": name,
            "class": class_plan[index],
            "student_no": student_no,
            "phone": phone,
        })
    return records


def session_plan(student_index: int) -> list[str]:
    """返回 5 次测评的档位；最近一次严格满足 4 高危 + 3 中危。"""
    if student_index in HIGH_INDEXES:
        return ["normal", "mild", "moderate", "crisis", "crisis"]
    if student_index in MEDIUM_INDEXES:
        return ["normal", "mild", "moderate", "crisis", "moderate"]
    latest = RNG.choice(["normal", "mild"])
    return [RNG.choice(["normal", "mild"]) for _ in range(3)] + ["mild", latest]


def seed_reports(student: dict, student_index: int, teacher_id: str) -> dict:
    """生成 5 次文本 + 视频 + AI 报告，并回写最新报告指针。"""
    latest_text_id = latest_video_id = ""
    latest_result = None
    second_last_result = None

    for session_index, severity in enumerate(session_plan(student_index)):
        day_offset = SESSION_DAYS[session_index]
        if session_index < 3:
            day_offset += RNG.randint(-2, 2)
        moment = (BASE_DAY + timedelta(days=day_offset)).replace(
            hour=9 + RNG.randint(0, 8), minute=RNG.randint(0, 59), second=0, microsecond=0,
        )
        session_no = session_index + 1
        text_id = f"R{student['student_no']}{session_no:02d}T"
        video_id = f"R{student['student_no']}{session_no:02d}V"

        answers, result = build_answers(severity)
        factor_cols = factor_averages(result)
        max_factor = max((value for value in factor_cols.values() if value is not None), default=None)
        db.session.add(Scl90TextReport(
            report_id=text_id,
            student_id=student["student_id"],
            student_name=student["name"],
            student_class=student["class"],
            crowd_tag="大学生",
            total_score=result["总分"],
            pos_item_count=result["阳性项目数"],
            neg_item_count=90 - result["阳性项目数"],
            risk_signal=1 if result["危机信号"] else 0,
            max_factor_score=max_factor,
            gsi=result["总均分"],
            psdi=result["阳性症状均分"],
            submit_timestamp=to_ms(moment),
            item_answers=json.dumps({str(k): v for k, v in answers.items()}, ensure_ascii=False),
            status="completed",
            request_key=f"seed60-text-{student['student_no']}-{session_no}",
            finished_at=to_ms(moment + timedelta(seconds=30)),
            **factor_cols,
        ))

        video = build_random_video(severity)
        video_moment = moment + timedelta(minutes=5)
        db.session.add(VideoFaceReport(
            video_report_id=video_id,
            student_id=student["student_id"],
            au_json=video["au_json"],
            emotion_json=video["emotion_json"],
            landmark_json=video["landmark_json"],
            prominent_dimension=video["prominent_dimension"],
            create_timestamp=to_ms(video_moment),
            status="completed",
            request_key=f"seed60-video-{student['student_no']}-{session_no}",
            finished_at=to_ms(video_moment + timedelta(seconds=180)),
        ))

        db.session.add(AiAnalysisReport(
            student_name=student["name"],
            student_class=student["class"],
            student_no=student["student_no"],
            phone=student["phone"],
            student_id=student["student_id"],
            teacher_id=teacher_id,
            text_report_id=text_id,
            video_report_id=video_id,
            ai_content=_build_composite_content(
                student["name"], severity, result, video["prominent_dimension"]),
            create_timestamp=to_ms(video_moment + timedelta(seconds=200)),
            status="completed",
            request_key=f"seed60-composite-{student['student_no']}-{session_no}",
            finished_at=to_ms(video_moment + timedelta(seconds=290)),
            teacher_read=RNG.randint(0, 1),
        ))

        latest_text_id, latest_video_id = text_id, video_id
        second_last_result = latest_result
        latest_result = result

    student_row = db.session.get(Student, student["student_id"])
    student_row.latest_text_report_id = latest_text_id
    student_row.latest_video_report_id = latest_video_id
    return {
        "text": latest_text_id,
        "video": latest_video_id,
        "latest_result": latest_result,
        "baseline_result": second_last_result,
    }


def seed_follow_ups(students: list[dict], sessions: dict, teacher_id: str) -> int:
    """为 7 名中/高危 + 18 名随机学生生成 25 条跟进单，baseline 取第 4 次结果。"""
    others = [index for index in range(len(students))
              if index not in HIGH_INDEXES and index not in MEDIUM_INDEXES]
    RNG.shuffle(others)
    selected = sorted(HIGH_INDEXES | MEDIUM_INDEXES | set(others[:18]))

    created_at = to_ms(BASE_DAY + timedelta(days=CASE_CREATED_DAYS, hours=15))
    now = to_ms(BASE_DAY)
    count = 0
    for index in selected:
        student = students[index]
        baseline = sessions[student["student_no"]]["baseline_result"]
        risk = level_of(baseline)
        status = RNG.choice(CASE_STATUSES)
        updated_at = RNG.randint(created_at + 3600 * 1000, now)

        history = [{"status": "pending", "note": "系统根据最近一次高危/中危测评自动创建跟进单",
                    "at": created_at}]
        if status != "pending":
            history.append({
                "status": status,
                "note": RNG.choice(CASE_NOTES),
                "at": updated_at - 1800 * 1000,
            })
        if status == "closed":
            history.append({"status": "closed", "note": "阶段目标达成，转入常规关注",
                            "at": updated_at})

        db.session.add(InterventionCase(
            case_id=f"FC{student['student_no']}",
            student_id=student["student_id"],
            student_name=student["name"],
            class_name=student["class"],
            teacher_id=teacher_id,
            risk_level=risk,
            status=status,
            note=RNG.choice(CASE_NOTES),
            next_follow_up_at=(
                None if status == "closed"
                else to_ms(BASE_DAY + timedelta(days=RNG.randint(1, 7)))
            ),
            history=json.dumps(history, ensure_ascii=False),
            intervention_type=RNG.choice(CASE_TYPES),
            created_at=created_at,
            updated_at=updated_at,
        ))
        count += 1
    return count


def _confirm_overwrite() -> bool:
    """破坏性重建前的二次确认；--force 可跳过，非交互环境默认取消。"""
    if "--force" in sys.argv:
        return True
    print("[警告] 将清空教师/学生/报告/跟进/预约/会话等业务数据并重建（公共内容表保留）。")
    try:
        answer = input("输入 YES 继续（其它任意输入取消）：").strip()
    except EOFError:
        return False
    return answer.upper() == "YES"


def main() -> None:
    if not _confirm_overwrite():
        print("已取消，未做任何修改。")
        return

    app = Flask(__name__)
    app.config.from_object(Config)
    db.init_app(app)

    with app.app_context():
        db.create_all()
        db.session.execute(text(
            "TRUNCATE TABLE ai_analysis_report, video_face_report, scl90_text_report, "
            "intervention_case, assessment_reminder, crisis_alert, appointments, "
            "counseling_slots, message, conversation, account_deletion_request, "
            "teacher_class, student, teacher RESTART IDENTITY"
        ))
        db.session.commit()

        teachers = seed_teachers()
        db.session.flush()
        students = seed_students()
        db.session.flush()

        wang_id = teachers[0]["teacher_id"]
        sessions: dict[str, dict] = {}
        for index, student in enumerate(students):
            sessions[student["student_no"]] = seed_reports(student, index, wang_id)
        db.session.flush()

        case_count = seed_follow_ups(students, sessions, wang_id)
        slots_by_teacher = _seed_counseling_slots(teachers)
        appointment_count = _seed_appointments(teachers, students, slots_by_teacher)
        conversation_count, message_count = _seed_conversations(teachers, students)
        db.session.commit()

        counts = db.session.execute(text(
            "SELECT (SELECT count(*) FROM teacher), (SELECT count(*) FROM student), "
            "(SELECT count(*) FROM scl90_text_report), (SELECT count(*) FROM video_face_report), "
            "(SELECT count(*) FROM ai_analysis_report), (SELECT count(*) FROM intervention_case), "
            "(SELECT count(*) FROM appointments), (SELECT count(*) FROM conversation), "
            "(SELECT count(*) FROM message)"
        )).first()
        print("TEACHER=%s STUDENT=%s TEXT=%s VIDEO=%s AI=%s CASE=%s APPT=%s CONV=%s MSG=%s"
              % tuple(counts))

        class_rows = db.session.execute(text(
            'SELECT "class", count(*) FROM student GROUP BY "class" ORDER BY "class"'
        )).all()
        print("班级分布：", [tuple(row) for row in class_rows])

        wang_classes = db.session.execute(text(
            "SELECT class_id FROM teacher_class WHERE teacher_id = :tid ORDER BY class_id"
        ), {"tid": wang_id}).all()
        print("王老师绑定班级：", [row[0] for row in wang_classes])

        per_student = db.session.execute(text(
            "SELECT min(t), min(v) FROM ("
            " SELECT s.student_no,"
            "  (SELECT count(*) FROM scl90_text_report x WHERE x.student_id = s.student_id) AS t,"
            "  (SELECT count(*) FROM video_face_report y WHERE y.student_id = s.student_id) AS v"
            " FROM student s) z"
        )).first()
        print("每生最少文本/视频数：", tuple(per_student))

        level_count = {"high": 0, "medium": 0, "low": 0, "normal": 0}
        for student in students:
            level_count[level_of(sessions[student["student_no"]]["latest_result"])] += 1
        print("最新一次风险分布：", level_count)
        print("跟进单状态分布：", [tuple(row) for row in db.session.execute(text(
            "SELECT status, count(*) FROM intervention_case GROUP BY status ORDER BY status"
        )).all()])
        print("跟进单干预类型：", [tuple(row) for row in db.session.execute(text(
            "SELECT intervention_type, count(*) FROM intervention_case "
            "GROUP BY intervention_type ORDER BY intervention_type"
        )).all()])
        print("预约数/会话数/消息数：", appointment_count, conversation_count, message_count)
        print("随机种子：20261206；王老师账号 19911111111 / 19911111111")


if __name__ == "__main__":
    main()
