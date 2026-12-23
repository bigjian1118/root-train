# -*- coding: utf-8 -*-
"""历史增量脚本：为 4 班数据追加 55 班（当前完整演示数据请直接用 seed_60_accounts.py）。

注意：seed_60_accounts.py 已包含 55 班（68 名学生）；若 55 班已存在，本脚本会直接中止，不会重复写入。
增量新增 55 班：仅追加数据，不删除现有 54 名学生和 270 份报告。

本次范围：
  1. 新增 55 班 14 名学生，全部归王老师；
  2. 每名学生 5 次文本 SCL-90 + 5 次视频表情 + 5 份 AI 综合报告；
  3. 为部分学生生成跟进单、预约、倾诉会话；
  4. 保留现有 11/22/33/44 班全部数据。

运行方式（项目根目录，PostgreSQL 已启动）：
    runtime\\venv\\Scripts\\python.exe app\\seed_add_class55.py
"""
import json
import sys
from datetime import timedelta
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from flask import Flask  # noqa: E402
from sqlalchemy import select, text  # noqa: E402

from server.config import Config  # noqa: E402
from server.extensions import db  # noqa: E402
from server.models import (  # noqa: E402
    CounselingSlot, InterventionCase, Student, Teacher, TeacherClass,
)
from server.security import build_password_hash  # noqa: E402
from seed_60_accounts import (  # noqa: E402
    CASE_CREATED_DAYS, CASE_NOTES, CASE_STATUSES, CASE_TYPES,
    RNG, level_of, seed_reports,
)
from seed_test_data import (  # noqa: E402
    APPOINTMENT_STATUS_CYCLE, BASE_DAY, _add_appointment, _pick_slot,
    _seed_conversations, to_ms,
)

CLASS_NAME = "55班"
STUDENT_START_NO = 20260055
STUDENT_START_PHONE = 19900000055
WANG_PHONE = "19911111111"
FOLLOW_UP_RANDOM_COUNT = 3
APPOINTMENT_COUNT = 5

# 14 个新姓名，避免与现有 54 个姓名重复
NEW_STUDENT_NAMES = [
    "周子涵", "林浩然", "陈雨桐", "刘欣怡", "黄俊杰", "赵梦瑶", "孙嘉怡",
    "李晨曦", "周宇航", "吴思远", "徐佳宁", "马诗琪", "朱一鸣", "胡雨欣",
]


def _abort(message: str) -> None:
    print(f"[ABORT] {message}")
    raise SystemExit(1)


def main() -> None:
    app = Flask(__name__)
    app.config.from_object(Config)
    db.init_app(app)

    with app.app_context():
        wang = db.session.execute(
            select(Teacher).where(Teacher.phone == WANG_PHONE)
        ).scalar_one_or_none()
        if not wang:
            _abort("未找到王老师（19911111111），请先运行完整种子脚本。")

        existing_students = db.session.execute(
            select(Student).where(Student.class_ == CLASS_NAME)
        ).scalars().all()
        if existing_students:
            _abort(f"{CLASS_NAME} 已有 {len(existing_students)} 名学生，本次不重复写入。")

        existing_binding = db.session.execute(
            select(TeacherClass).where(
                TeacherClass.teacher_id == wang.teacher_id,
                TeacherClass.class_id == CLASS_NAME,
            )
        ).scalar_one_or_none()
        if existing_binding:
            _abort(f"王老师已绑定 {CLASS_NAME}，但班级学生为空，请先人工检查。")

        if len(NEW_STUDENT_NAMES) != 14:
            _abort("NEW_STUDENT_NAMES 必须是 14 个姓名。")

        existing_names = {
            row[0] for row in db.session.execute(select(Student.name)).all()
        }
        duplicate_names = existing_names.intersection(NEW_STUDENT_NAMES)
        if duplicate_names:
            _abort(f"新姓名与现有学生重复：{sorted(duplicate_names)}")

        existing_nos = {
            row[0] for row in db.session.execute(select(Student.student_no)).all()
        }
        existing_accounts = {
            row[0] for row in db.session.execute(select(Student.account)).all()
        }
        existing_phones = {
            row[0] for row in db.session.execute(select(Student.phone)).all()
        }

        try:
            # 1. 王老师班级绑定与 teacher.class 展示字段
            classes = [item for item in (wang.class_ or "").split("、") if item]
            if CLASS_NAME not in classes:
                classes.append(CLASS_NAME)
            wang.class_ = "、".join(classes)
            db.session.add(TeacherClass(
                teacher_id=wang.teacher_id,
                class_id=CLASS_NAME,
                create_timestamp=to_ms(BASE_DAY),
            ))

            # 2. 14 名学生
            students = []
            for index, name in enumerate(NEW_STUDENT_NAMES):
                student_no = str(STUDENT_START_NO + index)
                phone = str(STUDENT_START_PHONE + index)
                student_id = f"20260101{student_no}"
                account = f"88{student_no}"
                if student_no in existing_nos:
                    _abort(f"学号冲突：{student_no}")
                if account in existing_accounts:
                    _abort(f"备用账号冲突：{account}")
                if phone in existing_phones:
                    _abort(f"手机号冲突：{phone}")

                db.session.add(Student(
                    student_id=student_id,
                    name=name,
                    class_=CLASS_NAME,
                    student_no=student_no,
                    account=account,
                    password=build_password_hash(phone),
                    phone=phone,
                    register_timestamp=to_ms(
                        BASE_DAY - timedelta(days=280, minutes=index * 3)
                    ),
                    account_status="active",
                ))
                students.append({
                    "student_id": student_id,
                    "name": name,
                    "class": CLASS_NAME,
                    "student_no": student_no,
                    "phone": phone,
                })
            db.session.flush()

            # 3. 每人 5 次文本 + 视频 + AI 综合报告
            sessions = {}
            for index, student in enumerate(students):
                sessions[student["student_no"]] = seed_reports(
                    student, index, wang.teacher_id
                )
            db.session.flush()

            # 4. 跟进单：2 名最新高危/中危 + 3 名随机学生，共 5 条
            priority_indexes = [
                index for index, student in enumerate(students)
                if level_of(sessions[student["student_no"]]["latest_result"])
                in ("high", "medium")
            ]
            other_indexes = [
                index for index in range(len(students))
                if index not in priority_indexes
            ]
            RNG.shuffle(other_indexes)
            selected_indexes = sorted(
                set(priority_indexes + other_indexes[:FOLLOW_UP_RANDOM_COUNT])
            )

            created_at = to_ms(BASE_DAY + timedelta(days=CASE_CREATED_DAYS, hours=15))
            now = to_ms(BASE_DAY)
            for index in selected_indexes:
                student = students[index]
                baseline = sessions[student["student_no"]]["baseline_result"]
                risk = level_of(baseline)
                status = RNG.choice(CASE_STATUSES)
                updated_at = RNG.randint(created_at + 3600 * 1000, now)

                history = [{
                    "status": "pending",
                    "note": "系统根据最近一次高危/中危测评自动创建跟进单",
                    "at": created_at,
                }]
                if status != "pending":
                    history.append({
                        "status": status,
                        "note": RNG.choice(CASE_NOTES),
                        "at": updated_at - 1800 * 1000,
                    })
                if status == "closed":
                    history.append({
                        "status": "closed",
                        "note": "阶段目标达成，转入常规关注",
                        "at": updated_at,
                    })

                db.session.add(InterventionCase(
                    case_id=f"FC{student['student_no']}",
                    student_id=student["student_id"],
                    student_name=student["name"],
                    class_name=CLASS_NAME,
                    teacher_id=wang.teacher_id,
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

            # 5. 预约：复用王老师现有时段，给 5 名学生各 1 条
            slots = db.session.execute(
                select(CounselingSlot)
                .where(CounselingSlot.teacher_id == wang.teacher_id)
                .order_by(CounselingSlot.date, CounselingSlot.start_time)
            ).scalars().all()
            appointment_students = RNG.sample(
                students, min(APPOINTMENT_COUNT, len(students))
            )
            if slots:
                for index, student in enumerate(appointment_students):
                    status = APPOINTMENT_STATUS_CYCLE[index % len(APPOINTMENT_STATUS_CYCLE)]
                    slot = _pick_slot(slots, status, index)
                    _add_appointment(
                        student,
                        {"teacher_id": wang.teacher_id, "name": wang.name},
                        slot,
                        status,
                        1,
                        index,
                    )
            else:
                print("[WARN] 王老师没有可用的咨询时段，跳过预约数据。")

            # 6. 倾诉会话：14 名学生分别与王老师一条会话
            _seed_conversations(
                [{"teacher_id": wang.teacher_id, "name": wang.name}],
                students,
            )

            db.session.commit()
        except Exception:
            db.session.rollback()
            raise

        counts = db.session.execute(text(
            "SELECT (SELECT count(*) FROM student), "
            "(SELECT count(*) FROM scl90_text_report), "
            "(SELECT count(*) FROM video_face_report), "
            "(SELECT count(*) FROM ai_analysis_report), "
            "(SELECT count(*) FROM intervention_case), "
            "(SELECT count(*) FROM appointments), "
            "(SELECT count(*) FROM conversation), "
            "(SELECT count(*) FROM message)"
        )).first()
        print("STUDENT=%s TEXT=%s VIDEO=%s AI=%s CASE=%s APPT=%s CONV=%s MSG=%s"
              % tuple(counts))

        class_rows = db.session.execute(text(
            'SELECT "class", count(*) FROM student GROUP BY "class" ORDER BY "class"'
        )).all()
        print("班级分布：", [tuple(row) for row in class_rows])

        wang_classes = db.session.execute(text(
            "SELECT class_id FROM teacher_class WHERE teacher_id = :tid ORDER BY class_id"
        ), {"tid": wang.teacher_id}).all()
        print("王老师绑定班级：", [row[0] for row in wang_classes])

        per_student = db.session.execute(text(
            "SELECT min(t), min(v) FROM ("
            " SELECT s.student_no,"
            "  (SELECT count(*) FROM scl90_text_report x WHERE x.student_id = s.student_id) AS t,"
            "  (SELECT count(*) FROM video_face_report y WHERE y.student_id = s.student_id) AS v"
            ' FROM student s WHERE s."class" = :cls) z'
        ), {"cls": CLASS_NAME}).first()
        print("55班每生最少文本/视频数：", tuple(per_student))
        print("55班新增账号（手机号即密码）：")
        for student in students:
            print(f"  {student['name']}  {student['phone']}")


if __name__ == "__main__":
    main()
