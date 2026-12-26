# -*- coding: utf-8 -*-
"""增量填充脚本（保留现有数据）：为 21 张表补充 2026-12-26 ~ 2027-02-03 区间的数据。

设计要点：
  1. 只新增、不删除、不改写既有业务数据；仅回写 student 的 latest_*_report_id 指针；
  2. 全部使用现有 6 教师 / 68 学生 / 13 教师班级关系，不新增账号；
  3. 时间戳统一 BIGINT 毫秒（CST），新增时间均落在 2026-12-26 00:00 ~ 2027-02-03 23:59 之间；
  4. 分数走 server.scoring.compute_scores，视频/综合报告文案复用 seed_test_data 的生成函数；
  5. RAG 切片调用真实 BGE-M3 嵌入服务生成 1024 维向量；
  6. 可重复执行：有唯一键的表用 ON CONFLICT DO NOTHING，其余表插入前做存在性检查。

用法（项目根目录）：
    .venv\\Scripts\\python.exe app\\seed_fill_2027.py --dry-run   # 事务内执行后回滚，仅核对条数
    .venv\\Scripts\\python.exe app\\seed_fill_2027.py             # 正式写入
"""
from __future__ import annotations

import argparse
import html as html_module
import json
import os
import random
import re
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(APP_DIR / ".env")

import psycopg  # noqa: E402

import seed_test_data as seed  # noqa: E402
from server.embedding import embed_texts  # noqa: E402
from server.scoring import compute_scores, factor_averages  # noqa: E402
from server.services.rag_service import _tokenize, chunk_text  # noqa: E402

CST = timezone(timedelta(hours=8))
WINDOW_START = datetime(2026, 12, 26, 0, 0, 0, tzinfo=CST)
WINDOW_END = datetime(2027, 2, 3, 23, 59, 0, tzinfo=CST)

RNG = random.Random(20270203)


def dt(y: int, m: int, d: int, h: int = 10, mi: int = 0, s: int = 0) -> datetime:
    return datetime(y, m, d, h, mi, s, tzinfo=CST)


def ms(moment: datetime) -> int:
    return int(moment.timestamp() * 1000)


def clamp(moment: datetime) -> datetime:
    if moment < WINDOW_START + timedelta(hours=9):
        return WINDOW_START + timedelta(hours=9)
    if moment > WINDOW_END:
        return WINDOW_END
    return moment


def uid(key: str) -> str:
    return uuid.uuid5(uuid.NAMESPACE_URL, f"xinqing-fill2027|{key}").hex


def insert_rows(cur, table: str, cols: list[str], rows: list[tuple], conflict: str | None = None) -> int:
    if not rows:
        return 0
    ph = "(" + ",".join(["%s"] * len(cols)) + ")"
    sql = f"INSERT INTO {table} ({','.join(cols)}) VALUES {ph}"
    if conflict:
        sql += f" ON CONFLICT {conflict}"
    written = 0
    for row in rows:
        cur.execute(sql, row)
        written += cur.rowcount
    return written


def table_exists(cur, table: str, where: str, params: tuple) -> bool:
    cur.execute(f"SELECT 1 FROM {table} WHERE {where} LIMIT 1", params)
    return cur.fetchone() is not None


# ------------------------------------------------------------------ 基础数据
def load_base(cur):
    cur.execute("SELECT teacher_id, name, class, phone, job_number FROM teacher ORDER BY teacher_id")
    teachers = [
        {"teacher_id": r[0], "name": r[1], "class": r[2], "phone": r[3], "job_number": r[4], "idx": i + 1}
        for i, r in enumerate(cur.fetchall())
    ]
    cur.execute("SELECT teacher_id, class_id FROM teacher_class ORDER BY teacher_id, class_id")
    class_teachers: dict[str, list[dict]] = {}
    tmap = {t["teacher_id"]: t for t in teachers}
    for tid, cls in cur.fetchall():
        class_teachers.setdefault(cls, []).append(tmap[tid])

    cur.execute(
        "SELECT student_id, name, class, student_no, phone FROM student ORDER BY student_no"
    )
    students = [
        {"student_id": r[0], "name": r[1], "class": r[2], "student_no": r[3], "phone": r[4], "idx": i}
        for i, r in enumerate(cur.fetchall())
    ]
    return teachers, class_teachers, students


# ------------------------------------------------------------------ 1. 测评三表
def next_session_no(cur, student_no: str, suffix: str) -> int:
    cur.execute(
        "SELECT report_id FROM scl90_text_report WHERE report_id LIKE %s "
        "AND COALESCE(request_key,'') NOT LIKE 'fill2027-%%'",
        (f"R{student_no}%{suffix}",),
    )
    max_no = 0
    pat = re.compile(rf"^R{student_no}(\d+){suffix}$")
    for (rid,) in cur.fetchall():
        m = pat.match(rid or "")
        if m:
            max_no = max(max_no, int(m.group(1)))
    cur.execute(
        "SELECT video_report_id FROM video_face_report WHERE video_report_id LIKE %s "
        "AND COALESCE(request_key,'') NOT LIKE 'fill2027-%%'",
        (f"R{student_no}%V",),
    )
    for (rid,) in cur.fetchall():
        m = pat.match(rid or "")
        if m:
            max_no = max(max_no, int(m.group(1)))
    return max_no


def severity_for(i: int, s: int) -> str:
    if i % 31 == 0:
        return "crisis"
    if i % 13 == 0:
        return "moderate" if (s != 2 or i % 26 == 0) else "mild"
    if i % 3 == 0:
        return "mild"
    return "normal" if s == 2 else ("mild" if (i + s) % 2 else "normal")


def build_reports(cur, students, class_teachers):
    text_rows, video_rows, ai_rows, pointers = [], [], [], []
    session_dates = [
        (datetime(2027, 1, 4, tzinfo=CST), 10),   # 1/4 ~ 1/13
        (datetime(2027, 1, 15, tzinfo=CST), 8),   # 1/15 ~ 1/22
        (datetime(2027, 1, 27, tzinfo=CST), 7),   # 1/27 ~ 2/2
    ]
    for stu in students:
        i = stu["idx"]
        no = stu["student_no"]
        base_seq = next_session_no(cur, no, "T")
        ct = class_teachers.get(stu["class"]) or []
        teacher = ct[i % len(ct)] if ct else None
        latest_text = latest_video = None
        for s in range(3):
            seq = base_seq + 1 + s
            day0, span = session_dates[s]
            day = day0 + timedelta(days=i % span)
            hour = 9 + ((i * 3 + s * 5) % 8)
            minute = (i * 11 + s * 17) % 60
            moment = day.replace(hour=hour, minute=minute, second=RNG.randint(0, 59))
            moment = clamp(moment - timedelta(minutes=15))
            severity = severity_for(i, s)

            text_id = f"R{no}{seq:02d}T"
            video_id = f"R{no}{seq:02d}V"

            answers = seed._build_answers(severity)
            result = compute_scores(answers)
            factor_cols = factor_averages(result)
            max_factor = max((v for v in factor_cols.values() if v is not None), default=None)
            submit_ts = ms(moment)
            text_rows.append((
                text_id, stu["student_id"], stu["name"], stu["class"], "大学生",
                result["总分"], result["阳性项目数"], 90 - result["阳性项目数"],
                1 if result["危机信号"] else 0,
                factor_cols.get("somatization"), factor_cols.get("ocd"),
                factor_cols.get("interpersonal_sensitivity"), factor_cols.get("depression"),
                factor_cols.get("anxiety"), factor_cols.get("hostility"),
                factor_cols.get("phobic_anxiety"), factor_cols.get("paranoid_ideation"),
                factor_cols.get("psychoticism"), factor_cols.get("additional"),
                max_factor, result["总均分"], result["阳性症状均分"],
                submit_ts, json.dumps({str(k): v for k, v in answers.items()}, ensure_ascii=False),
                "completed", None, f"fill2027-text-{no}-{seq}", submit_ts + 30000,
                "pending", None, None,
            ))

            video = seed._build_video(severity, moment)
            video_moment = moment + timedelta(minutes=5)
            video_ts = ms(video_moment)
            video_rows.append((
                video_id, stu["student_id"], video["au_json"], video["emotion_json"],
                video["landmark_json"], video["prominent_dimension"], video_ts,
                "completed", None, f"fill2027-video-{no}-{seq}", video_ts + 180000,
            ))

            ai_ts = video_ts + 200000
            ai_rows.append((
                stu["name"], stu["class"], no, stu["phone"], stu["student_id"],
                teacher["teacher_id"] if teacher else None, text_id, video_id,
                seed._build_composite_content(stu["name"], severity, result, video["prominent_dimension"]),
                ai_ts, "completed", None, f"fill2027-composite-{no}-{seq}", ai_ts + 90000,
                0 if s == 2 else 1,
            ))
            latest_text, latest_video = text_id, video_id
        pointers.append((latest_text, latest_video, stu["student_id"]))

    # 以 request_key 判重，保证脚本可重复执行
    cur.execute("SELECT request_key FROM ai_analysis_report WHERE request_key IS NOT NULL")
    existing_ai = {r[0] for r in cur.fetchall()}
    ai_rows = [r for r in ai_rows if r[12] not in existing_ai]
    cur.execute("SELECT request_key FROM scl90_text_report WHERE request_key IS NOT NULL")
    existing_t = {r[0] for r in cur.fetchall()}
    text_rows = [r for r in text_rows if r[26] not in existing_t]

    written = {
        "scl90_text_report": insert_rows(
            cur, "scl90_text_report",
            ["report_id", "student_id", "student_name", "student_class", "crowd_tag",
             "total_score", "pos_item_count", "neg_item_count", "risk_signal",
             "somatization", "ocd", "interpersonal_sensitivity", "depression", "anxiety",
             "hostility", "phobic_anxiety", "paranoid_ideation", "psychoticism", "additional",
             "max_factor_score", "gsi", "psdi", "submit_timestamp", "item_answers",
             "status", "error_message", "request_key", "finished_at",
             "notify_status", "notified_at", "notified_by"],
            text_rows, conflict="(report_id) DO NOTHING"),
        "video_face_report": insert_rows(
            cur, "video_face_report",
            ["video_report_id", "student_id", "au_json", "emotion_json", "landmark_json",
             "prominent_dimension", "create_timestamp", "status", "error_message",
             "request_key", "finished_at"],
            video_rows, conflict="(video_report_id) DO NOTHING"),
        "ai_analysis_report": insert_rows(
            cur, "ai_analysis_report",
            ["student_name", "student_class", "student_no", "phone", "student_id",
             "teacher_id", "text_report_id", "video_report_id", "ai_content",
             "create_timestamp", "status", "error_message", "request_key", "finished_at",
             "teacher_read"],
            ai_rows),
    }
    # 回写学生最新报告指针（指向本次新增的最后一批）
    for latest_text, latest_video, sid in pointers:
        cur.execute(
            "UPDATE student SET latest_text_report_id=%s, latest_video_report_id=%s WHERE student_id=%s",
            (latest_text, latest_video, sid),
        )
    return written


# ------------------------------------------------------------------ 2. 排班与预约
SLOT_TIME_RANGES = seed.SLOT_TIME_RANGES
APPT_STATUSES_EARLY = ("done", "accepted", "rejected", "canceled", "pending")
APPT_STATUSES_LATE = ("pending", "accepted", "canceled", "rejected", "pending")


def build_slots_and_appointments(cur, teachers, class_teachers, students):
    slot_rows, appt_rows = [], []
    slot_meta = {}
    slot_dates = []
    d = datetime(2026, 12, 28, tzinfo=CST)
    while d <= datetime(2027, 2, 2, tzinfo=CST):
        slot_dates.append(d)
        d += timedelta(days=3)

    cur.execute("SELECT id, teacher_id FROM counseling_slots WHERE created_at < %s", (ms(WINDOW_START),))
    existing_slot_ids = {r[0] for r in cur.fetchall()}
    cur.execute("SELECT student_id, count(*) FROM appointments WHERE id NOT LIKE 'AP2027%%' GROUP BY 1")
    appt_seq = {r[0]: r[1] for r in cur.fetchall()}

    for t in teachers:
        existing_seq = 0
        for sid in existing_slot_ids:
            if sid.startswith(f"SL{t['idx']:02d}") and sid[4:].isdigit():
                existing_seq = max(existing_seq, int(sid[4:]))
        for di, day in enumerate(slot_dates):
            seq = existing_seq + 1 + di
            slot_id = f"SL{t['idx']:02d}{seq:02d}"
            start, end = SLOT_TIME_RANGES[((seq - 1) + (t["idx"] - 1)) % len(SLOT_TIME_RANGES)]
            created = clamp(day - timedelta(days=5) + timedelta(hours=9, minutes=(di * 7) % 50))
            slot_rows.append((
                slot_id, t["teacher_id"], t["name"], day.strftime("%Y-%m-%d"),
                f"{start}-{end}", start, end, 4, 0, "心理中心一对一咨询", "open", ms(created),
            ))
            slot_meta[slot_id] = {
                "teacher": t, "date": day, "time_slot": f"{start}-{end}",
                "created": created, "active": 0,
            }

    # 为新增时段生成预约：学生须在对应教师任教班级内
    new_ids = [r[0] for r in slot_rows]

    for slot_id in new_ids:
        meta = slot_meta[slot_id]
        t = meta["teacher"]
        pool = [s for s in students if s["class"] in t["class"].split("、")]
        if not pool:
            continue
        k = RNG.choices([0, 1, 2], weights=[25, 45, 30])[0]
        chosen = RNG.sample(pool, min(k, len(pool), 2))
        for stu in chosen:
            if meta["active"] >= 4:
                break
            if meta["date"] <= datetime(2027, 1, 20, tzinfo=CST):
                status = RNG.choice(APPT_STATUSES_EARLY)
            else:
                status = RNG.choice(APPT_STATUSES_LATE)
            if status in ("pending", "accepted") and meta["active"] >= 4:
                status = "rejected"
            created = meta["created"] - timedelta(days=RNG.randint(1, 4), hours=RNG.randint(0, 6))
            created = clamp(created)
            if created > meta["date"] - timedelta(hours=2):
                created = clamp(meta["date"] - timedelta(days=1, hours=5))
            teacher_time = None
            if status in ("accepted", "rejected", "done"):
                tt = created + timedelta(hours=RNG.randint(2, 12), minutes=RNG.randint(0, 50))
                if tt > meta["date"] + timedelta(days=1):
                    tt = meta["date"] + timedelta(hours=18)
                teacher_time = ms(clamp(tt))
            reply = seed.APPOINTMENT_REPLIES.get(status)
            seq = appt_seq.get(stu["student_id"], 0) + 1
            appt_seq[stu["student_id"]] = seq
            appt_rows.append((
                f"AP2027{stu['student_no'][-4:]}{seq:02d}", slot_id, t["teacher_id"], t["name"],
                stu["student_id"], stu["name"], stu["class"], meta["date"].strftime("%Y-%m-%d"),
                meta["time_slot"], RNG.choice(seed.APPOINTMENT_REASONS), status, reply,
                teacher_time, ms(created),
            ))
            if status in ("pending", "accepted"):
                meta["active"] += 1

    written = {
        "counseling_slots": insert_rows(
            cur, "counseling_slots",
            ["id", "teacher_id", "teacher_name", "date", "time_slot", "start_time", "end_time",
             "max_capacity", "current_count", "note", "status", "created_at"],
            slot_rows, conflict="(id) DO NOTHING"),
        "appointments": insert_rows(
            cur, "appointments",
            ["id", "slot_id", "teacher_id", "teacher_name", "student_id", "student_name",
             "student_class", "date", "time_slot", "reason", "status", "reply",
             "teacher_time", "created_at"],
            appt_rows, conflict="(id) DO NOTHING"),
    }
    for slot_id, meta in slot_meta.items():
        cur.execute(
            "UPDATE counseling_slots SET current_count=%s WHERE id=%s",
            (meta["active"], slot_id),
        )
    return written


# ------------------------------------------------------------------ 3. 文章 + RAG 切片
ARTICLES = [
    {
        "date": (2026, 12, 27, 10, 20),
        "category": "睡眠与用机",
        "title": "寒假作息不“倒时差”：给假期生活留一点结构",
        "author": "心晴心理中心",
        "summary": "假期不是把作息彻底打乱，而是给生活留出弹性的结构。三个小方法帮你睡得好、过得不慌。",
        "content": (
            "<h2>假期作息为什么容易乱</h2><p>刚放假那几天，很多人会想把平时缺的觉一次补回来："
            "凌晨两三点睡，中午十二点起。几天下来，生物钟被打乱，白天反而更昏沉、更容易烦躁。"
            "规律不是束缚，而是让身体知道什么时候该清醒、什么时候该休息。</p>"
            "<h2>三个可执行的小方法</h2><p><strong>一、固定起床时间，而不是固定睡觉时间。</strong>"
            "假期可以把起床时间比上学时晚半小时到一小时，但尽量每天一致，周末也别超过一小时偏差。</p>"
            "<p><strong>二、给每天安排两件“有边界”的事。</strong>比如上午十点前完成一次散步或运动，"
            "晚上八点后不再吃夜宵。有边界的事情会让一天有节奏，减少“什么都没干”的空虚感。</p>"
            "<p><strong>三、睡前一小时给自己一个收尾仪式。</strong>把手机放到够不到的位置，"
            "用热水洗漱、简单拉伸、听几首轻音乐代替刷短视频，帮助大脑从兴奋切换到休息。</p>"
            "<h2>如果已经熬夜了怎么办</h2><p>不用因为一次熬夜就全盘否定自己。第二天照常起床，"
            "中午补觉不超过 30 分钟，下午三点后不喝咖啡和浓茶，晚上按原定时间上床，身体会慢慢回到节奏。</p>"
            "<p>如果连续两周以上入睡困难、早醒，或者白天困到影响正常生活，可以预约学校心理中心聊一聊，"
            "也可以到正规医院睡眠门诊做评估。</p>"
        ),
    },
    {
        "date": (2027, 1, 5, 9, 30),
        "category": "学习适应",
        "title": "期末考完啦：给紧绷的神经一个“降落”的过程",
        "author": "心晴心理中心",
        "summary": "考完不等于立刻轻松。允许自己有一段缓冲期，用三件小事慢慢把状态调回来。",
        "content": (
            "<h2>为什么考完反而空落落</h2><p>很多同学考完试并没有想象中轻松，反而会觉得空、累，"
            "甚至反复回想自己哪道题没写好。这是长时间紧绷之后的正常反应，就像飞机降落需要时间，"
            "神经也需要一个缓冲过程。</p>"
            "<h2>允许自己“慢两天”</h2><p>接下来的两三天，不必急着立新目标、报新课程。"
            "可以先把攒下来的睡眠补一补，把房间收拾干净，和室友或家人吃一顿认真准备的饭。"
            "身体先松下来，情绪才跟得上。</p>"
            "<h2>把复盘和自责分开</h2><p>想复盘考试没问题，但要给复盘设一个边界："
            "拿一张纸写下“哪些地方是我下次可以调整的”，写完就合上。"
            "把注意力放在可改进的方法上，而不是反复评价自己“太差了”。"
            "成绩还没出来之前，任何一种灾难化的猜测都只是猜测。</p>"
            "<h2>给假期一个温和的计划</h2><p>计划不用排满，每天保证一件让自己有成就感的小事、"
            "一件让身体动起来的事、一段和信任的人说话的时间就够了。"
            "如果考后持续情绪低落、失眠或食欲明显变化超过两周，请主动告诉老师或家人，"
            "也可以预约学校心理中心。</p>"
        ),
    },
    {
        "date": (2027, 1, 13, 15, 10),
        "category": "人际交往",
        "title": "寒假在家：和父母好好说话的三个练习",
        "author": "心晴心理中心",
        "summary": "距离近了，摩擦也容易变多。用“我信息”和明确的请求，让沟通少一点火药味。",
        "content": (
            "<h2>为什么一回家就容易吵</h2><p>在学校时，很多生活习惯是你自己说了算；"
            "回到家，作息、手机、学习安排都容易被关心，也容易被评价。"
            "父母的唠叨背后往往是担心，但担心说出口常常变成指责，双方都很容易上火。</p>"
            "<h2>练习一：先说事实和感受</h2><p>把“你们根本不懂我”换成“刚才你们连续问了三遍成绩，"
            "我当时有点紧张，也不太想聊这个”。描述具体发生了什么、你是什么感受，"
            "比给对方贴标签更容易被听进去。</p>"
            "<h2>练习二：提出具体、可执行的请求</h2><p>“别管我了”很难执行，"
            "“成绩的事我想等成绩出来再一起看，这几天先别问，可以吗”就清晰得多。"
            "请求越具体，对方越知道该怎么配合。</p>"
            "<h2>练习三：给冲突设一个暂停键</h2><p>当两个人都开始提高音量时，可以先说"
            "“我现在有点上头，我们十分钟后再聊”，然后去倒杯水、走一走。"
            "暂停不是逃避，而是避免在情绪最高点说出伤人的话。</p>"
            "<p>如果家里的沟通让你长期感到压抑、害怕，或者遭遇了让你不舒服的对待，"
            "请及时联系信任的老师、辅导员或学校心理中心，你不需要一个人扛着。</p>"
        ),
    },
    {
        "date": (2027, 1, 21, 11, 0),
        "category": "情绪调适",
        "title": "情绪急救箱：难受突然袭来时，可以先做这四件事",
        "author": "心晴心理中心",
        "summary": "情绪像浪一样有起有落。学会在浪头打来时先稳住身体，再慢慢整理想法。",
        "content": (
            "<h2>先把身体稳住</h2><p>情绪强烈时，大脑很难进行理性思考，这时先照顾身体最有效。"
            "可以试试：双脚踩实地面，慢慢吸气 4 秒、停 2 秒、呼气 6 秒，重复 6 轮；"
            "或者用冷水洗把脸、握住一杯温水，让注意力回到当下的触感上。</p>"
            "<h2>给情绪起个名字</h2><p>在心里或纸上写下“我现在感到的是委屈、害怕，还是失望”。"
            "给情绪命名本身就能降低它的强度，也能帮你看清真正被触动的是什么需要。</p>"
            "<h2>把想法写下来，而不是在脑子里打转</h2><p>拿一张纸分成两栏："
            "左边写“现在的事实是什么”，右边写“我脑补出来的最坏结果是什么”。"
            "很多焦虑来自把猜测当成事实，写下来会更容易看清两者的差别。</p>"
            "<h2>找一个可以说话的人</h2><p>情绪过去之后，找一个你信任的人聊十分钟，"
            "哪怕只是说“我今天不太好”。如果低落、焦虑持续两周以上，或者出现伤害自己的念头，"
            "请立刻告诉老师、家人，或拨打心理援助热线 400-161-9995，也可以直接到学校心理中心求助。</p>"
        ),
    },
    {
        "date": (2027, 1, 29, 16, 40),
        "category": "自我成长",
        "title": "新学期要来了：用一份“温和的计划”代替焦虑",
        "author": "心晴心理中心",
        "summary": "计划不是用来给自己施压的。把目标拆小、留出弹性，才能走得更稳更久。",
        "content": (
            "<h2>计划为什么常常坚持不了</h2><p>很多计划失败，不是因为不够努力，"
            "而是因为一开始定得太满：每天六点起床、背两小时单词、跑步五公里。"
            "一旦某天没做到，就容易全盘放弃，还多了一份自责。</p>"
            "<h2>三个让计划更温和的原则</h2><p><strong>一、只定“最低完成线”。</strong>"
            "比如“每天背 20 个单词”比“每天背 100 个”更容易坚持，状态好时可以超额完成，"
            "状态差时也能守住底线。</p>"
            "<p><strong>二、一次只改一个习惯。</strong>同时改变作息、饮食和运动，往往哪个都顾不上。"
            "先挑一件最想改的，坚持两周，再考虑下一步。</p>"
            "<p><strong>三、提前写下“中断后的重启方式”。</strong>计划里留出“休息日”和“补救日”，"
            "没完成时不做自我批判，只问一句：“明天怎么调整容易一点？”</p>"
            "<h2>和情绪做朋友</h2><p>开学前有点忐忑很正常，它说明你在意接下来的生活。"
            "把担心的事写下来，分成“我能准备的”和“我控制不了的”两列，"
            "把力气用在第一列。如果焦虑已经影响到睡眠和食欲，记得找心理老师聊聊。</p>"
        ),
    },
]


def strip_html(raw: str) -> str:
    text = re.sub(r"</?(h2|p|ul|li|div|br)[^>]*>", "\n", raw or "", flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = html_module.unescape(text)
    return "\n".join(line.strip() for line in text.splitlines() if line.strip())


def build_articles(cur):
    cur.execute("SELECT id FROM articles")
    existing = {r[0] for r in cur.fetchall()}
    article_rows, chunk_specs = [], []
    for art in ARTICLES:
        moment = dt(*art["date"])
        aid = f"art-{ms(moment)}"
        if aid in existing:
            continue
        created_ms = ms(moment)
        article_rows.append((
            aid, None, art["title"], art["summary"], art["category"], art["content"],
            "心晴科普", art["author"], 1, created_ms, None,
        ))
        plain = "\n".join(
            part.strip() for part in (art["title"], art["summary"], strip_html(art["content"])) if part.strip()
        )
        for idx, chunk in enumerate(chunk_text(plain)):
            chunk_specs.append({
                "source_id": aid, "title": art["title"], "chunk_index": idx,
                "content": chunk, "created_at": created_ms,
            })

    written = insert_rows(
        cur, "articles",
        ["id", "cover", "title", "summary", "category", "content", "source", "author",
         "is_active", "created_at", "updated_at"],
        article_rows, conflict="(id) DO NOTHING",
    )

    chunks_written = 0
    if chunk_specs:
        # 只为尚不存在的切片生成向量并写入
        fresh = []
        for spec in chunk_specs:
            if not table_exists(
                cur, "rag_chunk", "source_type='article' AND source_id=%s AND chunk_index=%s",
                (spec["source_id"], spec["chunk_index"]),
            ):
                fresh.append(spec)
        if fresh:
            vectors = embed_texts([c["content"] for c in fresh])
            for spec, vec in zip(fresh, vectors):
                cur.execute(
                    "INSERT INTO rag_chunk (source_type, source_id, title, chunk_index, content, "
                    "embedding, tokens, created_at) VALUES ('article',%s,%s,%s,%s,%s::vector,%s,%s)",
                    (spec["source_id"], spec["title"], spec["chunk_index"], spec["content"],
                     str(vec), _tokenize(f"{spec['title']}\n{spec['content']}"), spec["created_at"]),
                )
                chunks_written += 1
    written_map = {"articles": written, "rag_chunk": chunks_written}
    return written_map


# ------------------------------------------------------------------ 4. 素材 + AI 方案任务 + 关键词
MATERIALS = [
    {
        "date": dt(2027, 1, 4, 10, 15),
        "title": "期末考后心理调适主题班会方案",
        "category": "班会方案",
        "brief": "面向大学生的考后调适主题班会，含破冰、情绪表达与假期规划三个环节。",
        "file_name": "期末考后心理调适主题班会方案.md",
        "uploader_idx": 0,
    },
    {
        "date": dt(2027, 1, 9, 14, 30),
        "title": "寒假亲子沟通工作坊方案",
        "category": "团体活动方案",
        "brief": "通过角色互换和“我信息”练习，帮助大学生在假期与父母更平和地沟通。",
        "file_name": "寒假亲子沟通工作坊方案.md",
        "uploader_idx": 1,
    },
    {
        "date": dt(2027, 1, 16, 9, 40),
        "title": "开学适应力提升团体辅导方案",
        "category": "团体活动方案",
        "brief": "开学前两周开展的小组辅导，聚焦作息调整、目标拆解与同伴支持。",
        "file_name": "开学适应力提升团体辅导方案.md",
        "uploader_idx": 2,
    },
    {
        "date": dt(2027, 1, 24, 16, 0),
        "title": "情绪急救箱：班级心理委员培训方案",
        "category": "班会方案",
        "brief": "面向心理委员的基础培训，包含情绪识别、倾听技巧与转介流程。",
        "file_name": "情绪急救箱：班级心理委员培训方案.md",
        "uploader_idx": 3,
    },
]

MATERIAL_BODY = """# {title}

## 一、活动背景
{background}

## 二、活动目标
1. 帮助学生识别近期常见的情绪与压力信号；
2. 掌握 2—3 个可立即使用的自我调适方法；
3. 了解班级、心理老师与心理中心的求助渠道。

## 三、活动流程（45 分钟）
1. 暖场破冰（5 分钟）：用一个词形容最近的状态。
2. 主题导入（10 分钟）：结合案例讲解压力与情绪的关系。
3. 体验活动（15 分钟）：小组讨论 + 呼吸放松练习。
4. 分享总结（10 分钟）：每组说一条今天最想带走的收获。
5. 求助指引（5 分钟）：介绍预约方式与心理援助热线 400-161-9995。

## 四、注意事项
- 尊重分享边界，不强迫任何学生发言；
- 发现高危信号时，第一时间联系班主任或心理老师。
"""

MATERIAL_BACKGROUNDS = {
    "期末考后心理调适主题班会方案": "期末考试结束后，学生容易出现紧绷后的疲惫、空虚或对成绩的反复担忧，需要一次有结构的团体调适。",
    "寒假亲子沟通工作坊方案": "假期居家时间变长，亲子之间因作息、手机使用与学习安排产生的冲突增多，需要练习更有效的沟通方式。",
    "开学适应力提升团体辅导方案": "长假结束前，部分学生对返校后的作息、人际关系和学习节奏感到不安，提前做好心理准备有助于平稳过渡。",
    "情绪急救箱：班级心理委员培训方案": "班级心理委员是同伴支持的第一道防线，需要掌握基本的情绪识别、倾听陪伴与危机转介知识。",
}

AI_TASK_CONTENT = """一、方案主题

{title}

二、设计思路

围绕大学生的真实校园情境，以“体验—表达—行动”为主线，避免单向说教，让每位参与者都能带走一个可以马上用的小方法。

三、活动环节

1. 暖场导入（5 分钟）：用一个词形容近期状态，营造安全氛围。
2. 主题讲解（10 分钟）：结合常见案例说明情绪与压力的信号。
3. 小组体验（20 分钟）：分组完成情景演练，练习具体方法。
4. 分享与总结（8 分钟）：提炼可执行的行动清单。
5. 资源链接（2 分钟）：介绍心理中心预约方式与心理援助热线。

四、预期效果

参与学生能够识别自身状态，掌握至少一种调节方法，并了解遇到困难时可以向谁求助。
"""


def build_materials_and_tasks(cur, teachers):
    cur.execute("SELECT material_id FROM activity_material")
    existing_mats = {r[0] for r in cur.fetchall()}
    mat_rows = []
    mat_ids = {}
    for m in MATERIALS:
        mid = uid("material|" + m["title"])
        mat_ids[m["title"]] = mid
        if mid in existing_mats:
            continue
        body = MATERIAL_BODY.format(title=m["title"], background=MATERIAL_BACKGROUNDS[m["title"]])
        mat_rows.append((
            mid, m["title"], m["category"], m["brief"], body.encode("utf-8"), m["file_name"],
            "text/markdown", teachers[m["uploader_idx"]]["teacher_id"], ms(m["date"]),
            "upload", None,
        ))
    written = {
        "activity_material": insert_rows(
            cur, "activity_material",
            ["material_id", "title", "category", "brief", "file_blob", "file_name",
             "file_type", "uploader", "upload_time", "source", "tags"],
            mat_rows, conflict="(material_id) DO NOTHING"),
    }

    tasks = [
        ("班会方案", 0, "期末考后心理调适", "期末考后 大学生 情绪调适", "completed",
         "期末考后心理调适主题班会方案", dt(2027, 1, 4, 10, 30)),
        ("活动方案", 1, "寒假亲子沟通", "寒假 亲子沟通 工作坊", "completed",
         "寒假亲子沟通工作坊方案", dt(2027, 1, 9, 14, 45)),
        ("班会方案", 2, "开学适应力提升", "开学适应 团体辅导", "completed",
         "开学适应力提升团体辅导方案", dt(2027, 1, 16, 9, 55)),
        ("活动方案", 3, "情绪急救箱", "心理委员 培训 情绪识别", "completed",
         "情绪急救箱：班级心理委员培训方案", dt(2027, 1, 24, 16, 15)),
        ("班会方案", 4, "考前减压", "考前焦虑 减压 班会", "completed", None, dt(2027, 1, 28, 15, 20)),
        ("活动方案", 5, "朋辈心理互助", "朋辈互助 小组活动", "failed", None, dt(2027, 2, 1, 10, 5)),
    ]
    task_rows = []
    for i, (plan_type, ti, keywords, desc, status, saved_title, created) in enumerate(tasks):
        t = teachers[ti]
        task_id = uid(f"material_task|{i}|{created.isoformat()}")
        ref = []
        if saved_title and saved_title in mat_ids:
            ref = [{"material_id": mat_ids[saved_title], "title": saved_title,
                    "category": "班会方案" if "班会" in saved_title else "团体活动方案",
                    "score": round(0.86 - i * 0.03, 4), "via": "vector"}]
        updated = created + timedelta(seconds=35 + i * 11)
        is_failed = status == "failed"
        task_rows.append((
            task_id, t["teacher_id"], t["name"], plan_type, "大学生", "温暖治愈",
            keywords, desc, "standard", status, 0 if is_failed else 100,
            "模型响应超时，请稍后重试" if is_failed else None,
            None if is_failed else AI_TASK_CONTENT.format(title=f"{keywords}主题方案"),
            json.dumps(ref, ensure_ascii=False) if ref else None,
            len(ref), 1 if ref else 0, 0,
            mat_ids.get(saved_title) if saved_title else None,
            ms(created), ms(updated),
        ))
    written["material_ai_task"] = insert_rows(
        cur, "material_ai_task",
        ["task_id", "teacher_id", "teacher_name", "plan_type", "audience", "styles",
         "keywords", "description", "length_preset", "status", "progress", "error_message",
         "content", "referenced_materials", "recall_count", "low_match_confirmed",
         "retry_count", "saved_material_id", "created_at", "updated_at"],
        task_rows, conflict="(task_id) DO NOTHING",
    )

    new_keywords = [
        ("熬不下去", "high", dt(2027, 1, 6, 9, 12)),
        ("想伤害自己", "high", dt(2027, 1, 6, 9, 13)),
        ("没人在乎我", "medium", dt(2027, 1, 15, 14, 20)),
        ("活着好累", "medium", dt(2027, 1, 15, 14, 21)),
        ("睡不着好崩溃", "medium", dt(2027, 1, 23, 11, 8)),
    ]
    written["safety_keyword"] = insert_rows(
        cur, "safety_keyword", ["keyword", "level", "source", "created_at"],
        [(k, lv, "teacher", ms(moment)) for k, lv, moment in new_keywords],
        conflict="(keyword) DO NOTHING",
    )
    return written, mat_ids, tasks


# ------------------------------------------------------------------ 5. 倾诉会话与消息
def build_conversations(cur, teachers, class_teachers, students):
    tmap = {t["teacher_id"]: t for t in teachers}
    cur.execute("SELECT student_id, teacher_id, id FROM conversation")
    conv_db = cur.fetchall()
    marker_ids = [uid(f"msg|{row[2]}|0") for row in conv_db]
    cur.execute("SELECT id FROM message WHERE id = ANY(%s)", (marker_ids,))
    fill_markers = {r[0] for r in cur.fetchall()}
    # 排除本脚本上一次写入的会话，保证重复执行时选中的仍是同一批学生
    existing_pairs = {
        (sid, tid) for sid, tid, cid in conv_db if uid(f"msg|{cid}|0") not in fill_markers
    }

    conv_rows, msg_rows = [], []
    opener_i = 0
    for t in teachers:
        if t["idx"] == 1:
            continue  # 王老师已与全部 68 名学生有会话，跳过
        pool = [s for s in students if s["class"] in t["class"].split("、") and (s["student_id"], t["teacher_id"]) not in existing_pairs]
        picked = RNG.sample(pool, min(6, len(pool)))
        for stu in picked:
            conv_id = f"CV2026{stu['student_no'][-4:]}{t['idx']}"
            start_day = dt(2027, 1, 3) + timedelta(days=(opener_i * 3) % 28, hours=9 + (opener_i % 8), minutes=(opener_i * 13) % 60)
            start_day = clamp(start_day)
            n_msgs = RNG.randint(4, 6)
            template_idx = opener_i % len(seed.CONFIDE_OPENERS)
            script = [
                ("student", seed.CONFIDE_OPENERS[template_idx]),
                ("teacher", seed.CONFIDE_TEACHER_REPLIES[template_idx]),
                ("student", seed.CONFIDE_STUDENT_FOLLOWUPS[template_idx]),
                ("teacher", seed.CONFIDE_TEACHER_FOLLOWUPS[template_idx]),
                ("student", seed.CONFIDE_STUDENT_ENDINGS[opener_i % len(seed.CONFIDE_STUDENT_ENDINGS)]),
                ("teacher", seed.CONFIDE_TEACHER_ENDINGS[opener_i % len(seed.CONFIDE_TEACHER_ENDINGS)]),
            ][:n_msgs]
            moment = start_day
            first_ts = ms(moment)
            last_ts = first_ts
            for j, (role, content) in enumerate(script):
                if j > 0:
                    moment = clamp(moment + timedelta(minutes=RNG.randint(3, 45)))
                sender_id = stu["student_id"] if role == "student" else t["teacher_id"]
                is_read = 0 if j == len(script) - 1 else 1
                msg_rows.append((
                    uid(f"msg|{conv_id}|{j}"), conv_id, sender_id, role, content, is_read, ms(moment),
                ))
                last_ts = ms(moment)
            conv_rows.append((
                conv_id, stu["student_id"], t["teacher_id"], stu["name"], t["name"],
                last_ts, first_ts,
            ))
            opener_i += 1

    written = {
        "conversation": insert_rows(
            cur, "conversation",
            ["id", "student_id", "teacher_id", "student_name", "teacher_name",
             "updated_timestamp", "create_timestamp"],
            conv_rows, conflict="(id) DO NOTHING"),
        "message": insert_rows(
            cur, "message",
            ["id", "conversation_id", "sender_id", "sender_role", "content", "is_read", "create_timestamp"],
            msg_rows, conflict="(id) DO NOTHING"),
    }

    # 向已有会话追加 2 条新消息（延续到 1 月—2 月）
    new_conv_ids = [c[0] for c in conv_rows]
    cur.execute(
        "SELECT id, student_id, teacher_id, student_name, teacher_name, updated_timestamp "
        "FROM conversation WHERE id <> ALL(%s) ORDER BY updated_timestamp DESC LIMIT 14",
        (new_conv_ids,),
    )
    extra_targets = cur.fetchall()
    extra_msgs = []
    for k, (cid, sid, tid, sname, tname, last_ts) in enumerate(extra_targets):
        base_day = dt(2027, 1, 8) + timedelta(days=(k * 2) % 22, hours=10 + (k % 6), minutes=(k * 9) % 60)
        m1 = clamp(base_day)
        m2 = clamp(m1 + timedelta(minutes=RNG.randint(5, 30)))
        if ms(m2) <= (last_ts or 0):
            continue
        extra_msgs.append((
            uid(f"extra-msg|{cid}|1"), cid, sid, "student",
            seed.CONFIDE_STUDENT_FOLLOWUPS[(k + 2) % len(seed.CONFIDE_STUDENT_FOLLOWUPS)], 1, ms(m1),
        ))
        extra_msgs.append((
            uid(f"extra-msg|{cid}|2"), cid, tid, "teacher",
            seed.CONFIDE_TEACHER_FOLLOWUPS[(k + 1) % len(seed.CONFIDE_TEACHER_FOLLOWUPS)], 1, ms(m2),
        ))
    written["message"] += insert_rows(
        cur, "message",
        ["id", "conversation_id", "sender_id", "sender_role", "content", "is_read", "create_timestamp"],
        extra_msgs, conflict="(id) DO NOTHING",
    )
    for cid in {m[1] for m in extra_msgs}:
        latest = max(m[6] for m in extra_msgs if m[1] == cid)
        cur.execute("UPDATE conversation SET updated_timestamp=%s WHERE id=%s AND updated_timestamp < %s",
                    (latest, cid, latest))
    return written


# ------------------------------------------------------------------ 6. 干预跟进单
CASE_NOTES = {
    "pending": "已列入重点关注名单，将于本周内安排一对一谈心。",
    "contacted": "已与学生完成首次沟通，约定下周继续跟进近期睡眠情况。",
    "referred": "经沟通后已转介学校心理中心，安排专业老师进一步评估。",
    "closed": "学生状态明显好转，作息恢复规律，转入常规关注。",
}
CASE_NEXT = {
    "pending": "2027-01-12",
    "contacted": "2027-01-26",
    "referred": "2027-02-02",
}


def build_intervention_cases(cur, teachers, class_teachers, students):
    cur.execute("SELECT case_id FROM intervention_case")
    existing = {r[0] for r in cur.fetchall()}
    # 只以本次填充之前的编号（<= FC20260066）为基准，保证重跑生成同一批 case_id
    base_nos = []
    for cid in existing:
        if cid and cid.startswith("FC2026") and cid[6:].isdigit() and int(cid[6:]) <= 66:
            base_nos.append(int(cid[6:]))
    start_no = max(base_nos) if base_nos else 66

    status_cycle = ["pending", "contacted", "referred", "closed", "pending", "contacted",
                    "closed", "referred", "contacted", "closed", "pending", "closed"]
    types = ["individual", "group", "family", "self"]
    risks = ["high", "medium", "low"]
    rows = []
    for k in range(12):
        if k >= len(students):
            break
        stu = students[(k * 5 + 3) % len(students)]
        ct = class_teachers.get(stu["class"]) or teachers
        teacher = ct[k % len(ct)]
        status = status_cycle[k]
        risk = risks[k % 3]
        itype = types[k % 4]
        created = clamp(dt(2027, 1, 5) + timedelta(days=(k * 2) % 24, hours=9 + (k % 7), minutes=(k * 11) % 50))
        history = [{"status": "pending", "note": "系统根据最近一次高危/中危测评自动创建跟进单", "at": ms(created)}]
        updated = created
        if status in ("contacted", "referred", "closed"):
            updated = clamp(created + timedelta(days=RNG.randint(1, 3), hours=RNG.randint(1, 6)))
            history.append({"status": "contacted", "note": CASE_NOTES["contacted"], "at": ms(updated)})
        if status in ("referred", "closed"):
            updated = clamp(updated + timedelta(days=RNG.randint(1, 3), hours=RNG.randint(1, 5)))
            history.append({"status": status, "note": CASE_NOTES[status], "at": ms(updated)})
        if status == "pending":
            updated = created
        next_follow = None
        if status in CASE_NEXT:
            nf = datetime.strptime(CASE_NEXT[status], "%Y-%m-%d").replace(hour=10, tzinfo=CST)
            if ms(nf) <= ms(WINDOW_END):
                next_follow = ms(nf)
        case_id = f"FC2026{start_no + 1 + k:04d}"
        if case_id in existing:
            continue
        rows.append((
            case_id, stu["student_id"], stu["name"], stu["class"], teacher["teacher_id"],
            risk, status, CASE_NOTES[status], next_follow,
            json.dumps(history, ensure_ascii=False), itype, ms(created), ms(updated),
        ))
    return {
        "intervention_case": insert_rows(
            cur, "intervention_case",
            ["case_id", "student_id", "student_name", "class_name", "teacher_id",
             "risk_level", "status", "note", "next_follow_up_at", "history",
             "intervention_type", "created_at", "updated_at"],
            rows, conflict="(case_id) DO NOTHING"),
    }


# ------------------------------------------------------------------ 7. 其余空表
def build_misc(cur, teachers, class_teachers, students):
    written = {}

    # 7.1 教师任教班级变更审计
    change_logs = [
        (teachers[0], "11班、22班、33班、44班", "11班、22班、33班、44班、55班", dt(2027, 1, 6, 9, 5)),
        (teachers[1], "11班", "11班、22班", dt(2027, 1, 6, 9, 18)),
        (teachers[2], "33班", "22班、33班", dt(2027, 1, 7, 10, 2)),
        (teachers[3], "44班", "33班、44班", dt(2027, 1, 7, 10, 16)),
        (teachers[4], "33班、44班", "44班", dt(2027, 1, 12, 15, 30)),
        (teachers[5], "11班、22班", "11班", dt(2027, 1, 12, 15, 44)),
    ]
    rows = []
    for k, (t, before, after, moment) in enumerate(change_logs):
        if table_exists(cur, "teacher_class_change_log", "operator_id=%s AND created_at=%s",
                        (t["teacher_id"], ms(moment))):
            continue
        rows.append((t["teacher_id"], t["name"], before, after, f"192.168.1.{20 + k}", ms(moment)))
    written["teacher_class_change_log"] = insert_rows(
        cur, "teacher_class_change_log",
        ["operator_id", "operator_name", "before_classes", "after_classes", "ip", "created_at"],
        rows,
    )

    # 7.2 账号注销申请（冷静期撤销，账号仍为 active，保证与 student.account_status 一致）
    rows = []
    for k in range(4):
        stu = students[(k * 17 + 2) % len(students)]
        req = clamp(dt(2027, 1, 8) + timedelta(days=k * 4, hours=13 + k))
        deadline = req + timedelta(days=7)
        cancelled = clamp(req + timedelta(days=1 + k % 3, hours=2))
        if table_exists(cur, "account_deletion_request", "user_id=%s AND requested_at=%s",
                        (stu["student_id"], ms(req))):
            continue
        rows.append((
            stu["student_id"], "student", "cancelled", ms(req), ms(deadline), ms(cancelled),
            None, None, None, f"10.20.31.{40 + k}", "password",
        ))
    written["account_deletion_request"] = insert_rows(
        cur, "account_deletion_request",
        ["user_id", "role", "status", "requested_at", "deadline_at", "cancelled_at",
         "completed_at", "deletion_serial", "blocked_reason", "ip", "verify_method"],
        rows,
    )

    # 7.3 测评提醒流水
    rows = []
    for k in range(18):
        stu = students[(k * 3 + 1) % len(students)]
        ct = class_teachers.get(stu["class"]) or teachers
        teacher = ct[k % len(ct)]
        moment = clamp(dt(2027, 1, 11) + timedelta(days=(k * 2) % 20, hours=10 + (k % 6), minutes=(k * 7) % 55))
        if table_exists(cur, "assessment_reminder", "teacher_id=%s AND student_id=%s AND created_at=%s",
                        (teacher["teacher_id"], stu["student_id"], ms(moment))):
            continue
        rows.append((teacher["teacher_id"], stu["student_id"], stu["class"], ms(moment)))
    written["assessment_reminder"] = insert_rows(
        cur, "assessment_reminder", ["teacher_id", "student_id", "class_name", "created_at"], rows,
    )

    # 7.4 高危预警记录
    alerts = [
        ("不想活", "high", "最近真的觉得撑不下去了，有时候会想不想活了。", 1),
        ("崩溃", "medium", "考试一门接一门，感觉自己快崩溃了。", 4),
        ("活得很累", "medium", "每天都很努力却总觉得自己不够好，活得很累。", 9),
        ("撑不住", "medium", "这段时间事情太多了，感觉快撑不住了。", 15),
        ("绝望", "medium", "成绩出来的那一刻特别绝望，不知道该怎么办。", 22),
        ("想消失", "medium", "不想和任何人说话，只想找个地方消失几天。", 31),
        ("受够了", "medium", "真的受够了每天被比较，好想逃离这一切。", 47),
        ("不想活", "high", "和家人大吵一架之后，脑子里面全是不想活的念头。", 58),
    ]
    rows = []
    for k, (kw, level, excerpt, stu_i) in enumerate(alerts):
        stu = students[stu_i % len(students)]
        moment = clamp(dt(2027, 1, 9) + timedelta(days=(k * 3) % 23, hours=11 + (k % 7), minutes=(k * 13) % 55))
        rows.append((
            uid(f"crisis|{k}|{moment.isoformat()}"), stu["student_id"], stu["name"], stu["class"],
            level, kw, excerpt, "chat", ms(moment),
        ))
    written["crisis_alert"] = insert_rows(
        cur, "crisis_alert",
        ["id", "student_id", "student_name", "student_class", "level", "matched_keywords",
         "excerpt", "source", "created_at"],
        rows, conflict="(id) DO NOTHING",
    )

    # 7.5 旧版量表结果 assessment_result（当前代码未引用，按表结构补全）
    phq_levels = [(0, 4, "正常", "green"), (5, 9, "轻度", "yellow"), (10, 14, "中度", "orange"),
                  (15, 19, "中重度", "red"), (20, 27, "重度", "red")]
    gad_levels = [(0, 4, "正常", "green"), (5, 9, "轻度", "yellow"), (10, 14, "中度", "orange"),
                  (15, 21, "重度", "red")]
    phq_targets = [2, 6, 11, 4, 15, 8, 1, 19, 5, 3, 9, 13]
    gad_targets = [1, 5, 9, 3, 12, 6, 0, 14, 4, 2, 8, 10]
    rows = []
    for k in range(24):
        stu = students[(k * 7 + 4) % len(students)]
        is_phq = k % 2 == 0
        scale_id = "PHQ-9" if is_phq else "GAD-7"
        n_items = 9 if is_phq else 7
        max_score = 27 if is_phq else 21
        target = (phq_targets if is_phq else gad_targets)[k // 2]
        base, rem = divmod(target, n_items)
        answers = {str(q): base + (1 if q <= rem else 0) for q in range(1, n_items + 1)}
        total = sum(answers.values())
        table = phq_levels if is_phq else gad_levels
        level, band = next((lv, bd) for lo, hi, lv, bd in table if lo <= total <= hi)
        scores = {"items": answers, "total": total, "max": max_score,
                  "subscales": {"core": total - (answers.get("9", 0) if is_phq else answers.get("7", 0))}}
        moment = clamp(dt(2027, 1, 14) + timedelta(days=(k * 2) % 18, hours=9 + (k % 8), minutes=(k * 5) % 50))
        rows.append((
            uid(f"assessment_result|{k}"), stu["student_id"], stu["name"], stu["class"], scale_id,
            json.dumps(answers, ensure_ascii=False), json.dumps(scores, ensure_ascii=False),
            total, max_score, level, band, 1 if total >= 15 else 0, ms(moment),
        ))
    written["assessment_result"] = insert_rows(
        cur, "assessment_result",
        ["result_id", "student_id", "student_name", "student_class", "scale_id", "answers",
         "scores", "total_score", "max_score", "level", "band", "crisis", "created_at"],
        rows, conflict="(result_id) DO NOTHING",
    )
    return written


# ------------------------------------------------------------------ 主流程
def snapshot_counts(cur) -> dict[str, int]:
    cur.execute(
        "SELECT table_name FROM information_schema.tables "
        "WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name"
    )
    tables = [r[0] for r in cur.fetchall()]
    counts = {}
    for t in tables:
        cur.execute(f"SELECT count(*) FROM {t}")
        counts[t] = cur.fetchone()[0]
    return counts


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true", help="在事务内执行后回滚，仅校验")
    args = parser.parse_args()

    url = os.environ["DATABASE_URL"].replace("postgresql+psycopg://", "postgresql://")
    report = {}
    with psycopg.connect(url) as conn:
        with conn.cursor() as cur:
            before = snapshot_counts(cur)
            teachers, class_teachers, students = load_base(cur)
            print(f"[base] teachers={len(teachers)} students={len(students)} classes={sorted(class_teachers)}")

            report.update(build_reports(cur, students, class_teachers))
            report.update(build_slots_and_appointments(cur, teachers, class_teachers, students))
            report.update(build_articles(cur))
            mat_written, mat_ids, _ = build_materials_and_tasks(cur, teachers)
            report.update(mat_written)
            report.update(build_conversations(cur, teachers, class_teachers, students))
            report.update(build_intervention_cases(cur, teachers, class_teachers, students))
            report.update(build_misc(cur, teachers, class_teachers, students))

            # 时间边界自检（新增行均在窗口内）
            cur.execute(
                "SELECT count(*) FROM scl90_text_report WHERE request_key LIKE 'fill2027-%%' "
                "AND (submit_timestamp < %s OR submit_timestamp > %s)",
                (ms(WINDOW_START), ms(WINDOW_END)),
            )
            out_of_window = cur.fetchone()[0]
            after = snapshot_counts(cur)

        if args.dry_run:
            conn.rollback()
            print("[dry-run] 已回滚，未写入任何数据")
        else:
            conn.commit()
            print("[commit] 已提交")
        print(json.dumps({"written": report, "out_of_window_reports": out_of_window}, ensure_ascii=False, indent=2))
        print(f"{'table':<28}{'before':>8}{'after':>8}{'delta':>8}")
        for t in before:
            print(f"{t:<28}{before[t]:>8}{after[t]:>8}{after[t] - before[t]:>8}")


if __name__ == "__main__":
    main()