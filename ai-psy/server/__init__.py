# -*- coding: utf-8 -*-
"""Flask 应用工厂：只暴露 /api/* 接口，页面由 Next.js 前端提供。"""
import os
import time

from flask import Flask, jsonify, request
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from .config import Config
from .extensions import db


def create_app(config_object: type[Config] = Config) -> Flask:
    app = Flask(__name__)
    app.config.from_object(config_object)
    app.json.ensure_ascii = False

    # 监测日志：默认级别只显示 WARNING 及以上，放开到 INFO 使 [face] 等
    # 分段耗时/失败原因日志能进入 api.log（便携版 启动.bat 重定向收集）
    import logging

    app.logger.setLevel(logging.INFO)

    db.init_app(app)

    _register_cors(app)
    _register_blueprints(app)
    _register_error_handlers(app)
    _register_cli(app)
    _init_database(app)
    _start_material_ai_worker(app)
    _init_report_task_worker(app)
    _init_analysis_task_worker(app)
    return app


def _init_analysis_task_worker(app: Flask) -> None:
    """AI 综合报告异步任务线程池：与报告任务池隔离，互不阻塞。"""
    from .services.analysis_tasks import init_analysis_worker

    init_analysis_worker(app)


def _init_report_task_worker(app: Flask) -> None:
    """报告异步任务线程池：注入 app，任务线程靠它创建独立 app_context。"""
    from .services.report_tasks import init_report_worker

    init_report_worker(app)


def _start_material_ai_worker(app: Flask) -> None:
    """AI 方案生成：启动任务工作线程 + 存量素材异步补建向量索引。"""
    if os.environ.get("MATERIAL_AI_WORKER", "1") != "1":
        return
    import threading

    from .services.material_ai_service import start_material_ai_worker

    start_material_ai_worker(app)

    def backfill() -> None:
        # 嵌入服务可能晚于 Flask 就绪，失败时下一轮启动再补，不阻塞主进程
        if not Config.AI_ENABLED:
            # 无卡模式：嵌入服务未启动，跳过存量素材补建向量索引
            return
        from .services.material_parser import reindex_all_materials

        with app.app_context():
            try:
                count = reindex_all_materials()
                if count:
                    app.logger.info("[material-ai] 存量素材补索引 %s 个切片", count)
            except Exception as exc:
                app.logger.warning("[material-ai] 存量素材补索引跳过：%s", exc)

    threading.Thread(target=backfill, name="material-backfill", daemon=True).start()


def _register_blueprints(app: Flask) -> None:
    """按业务域注册蓝图（路由路径与旧 Flask 完全一致）。"""
    from .api import (
        account_api, appointment_api, article_api, asr_api, auth, chat_api, config_api,
        face_api, material_api, material_ai_api, message_api,
        report_api, safety_api, teacher_api, test_api,
    )

    for module in (auth, config_api, test_api, report_api, teacher_api, chat_api,
                   article_api, appointment_api, message_api, material_api, face_api,
                   account_api, material_ai_api, safety_api, asr_api):
        app.register_blueprint(module.bp)


def _register_cors(app: Flask) -> None:
    """允许 Next.js 开发端口跨域携带 Cookie（生产同源经反向代理，可不触发）。"""
    origins = {o.strip() for o in app.config["CORS_ORIGINS"] if o.strip()}

    @app.after_request
    def add_cors_headers(response):
        origin = request.headers.get("Origin")
        if origin in origins:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Credentials"] = "true"
            response.headers["Access-Control-Allow-Headers"] = "Content-Type"
            response.headers["Access-Control-Allow-Methods"] = "GET,POST,PUT,DELETE,OPTIONS"
        return response

    @app.route("/api/<path:_any>", methods=["OPTIONS"])
    def cors_preflight(_any):
        return ("", 204)


def _register_error_handlers(app: Flask) -> None:
    @app.errorhandler(413)
    def too_large(_exc):
        # 各接口上限不同（全局 50MB / 素材上传 100MB），文案不写死具体数值
        return jsonify({"error": "上传文件过大，请压缩后重试"}), 413

    @app.errorhandler(404)
    def not_found(_exc):
        return jsonify({"error": "接口不存在"}), 404

    @app.errorhandler(500)
    def server_error(exc):
        app.logger.exception("服务端异常：%s", exc)
        return jsonify({"error": "服务器内部错误"}), 500


def _init_database(app: Flask) -> None:
    """启动自愈：确保 pgvector 扩展与全部表存在（幂等）。"""
    if os.environ.get("SKIP_DB_INIT", "0") == "1":
        return
    with app.app_context():
        try:
            db.session.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
            db.session.commit()
            db.create_all()
            # create_all 不会给存量表补列：账号注销/素材 AI 新增字段需显式幂等迁移
            for table in ("student", "teacher"):
                db.session.execute(text(
                    f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS "
                    "account_status TEXT NOT NULL DEFAULT 'active'"))
                db.session.execute(text(
                    f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS deleted_at BIGINT"))
                db.session.execute(text(
                    f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS delete_reason TEXT"))
                db.session.execute(text(
                    f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS delete_serial TEXT"))
            db.session.execute(text(
                "ALTER TABLE account_deletion_request ADD COLUMN IF NOT EXISTS ip VARCHAR(64)"))
            db.session.execute(text(
                "ALTER TABLE account_deletion_request "
                "ADD COLUMN IF NOT EXISTS verify_method VARCHAR(16)"))
            db.session.execute(text(
                "ALTER TABLE activity_material ADD COLUMN IF NOT EXISTS "
                "source TEXT NOT NULL DEFAULT 'upload'"))
            db.session.execute(text(
                "ALTER TABLE activity_material ADD COLUMN IF NOT EXISTS tags TEXT"))
            # 文章分类：教师发布时选择预设或自定义类别，存量文章默认「未分类」
            db.session.execute(text(
                "ALTER TABLE articles ADD COLUMN IF NOT EXISTS "
                "category TEXT NOT NULL DEFAULT '未分类'"))
            # RAG 混合检索：关键词通道分词列（存量行随后由 backfill_tokens 幂等回填）
            db.session.execute(text(
                "ALTER TABLE rag_chunk ADD COLUMN IF NOT EXISTS tokens TEXT"))
            # 报告异步生成：状态 / 失败原因 / 幂等键 / 完成时间；存量行默认 completed
            for table in ("scl90_text_report", "video_face_report"):
                db.session.execute(text(
                    f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS "
                    "status TEXT NOT NULL DEFAULT 'completed'"))
                db.session.execute(text(
                    f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS error_message TEXT"))
                db.session.execute(text(
                    f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS request_key TEXT"))
                db.session.execute(text(
                    f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS finished_at BIGINT"))
                try:
                    db.session.execute(text(
                        f"CREATE UNIQUE INDEX IF NOT EXISTS uq_{table}_student_request "
                        f"ON {table} (student_id, request_key) WHERE request_key IS NOT NULL"))
                except SQLAlchemyError:
                    db.session.rollback()
                    app.logger.warning("[db] %s 幂等索引创建失败，将退化为应用层去重", table)
            # 高危报告通知班主任：状态 / 时间 / 操作教师；存量行默认 pending
            for statement in (
                "ALTER TABLE scl90_text_report ADD COLUMN IF NOT EXISTS "
                "notify_status TEXT NOT NULL DEFAULT 'pending'",
                "ALTER TABLE scl90_text_report ADD COLUMN IF NOT EXISTS notified_at BIGINT",
                "ALTER TABLE scl90_text_report ADD COLUMN IF NOT EXISTS notified_by TEXT",
            ):
                db.session.execute(text(statement))
            # 进程重启后，上次残留的 processing 任务已不可能恢复：统一标记失败，避免永久卡住
            for table in ("scl90_text_report", "video_face_report"):
                db.session.execute(text(
                    f"UPDATE {table} SET status='failed', request_key=NULL, "
                    "error_message='服务重启导致生成中断，请重新生成', "
                    f"finished_at={int(time.time() * 1000)} WHERE status='processing'"))
            # 教师跟进：干预类型（个体咨询/团体辅导/家校沟通/自主调适），存量单留空
            db.session.execute(text(
                "ALTER TABLE intervention_case ADD COLUMN IF NOT EXISTS "
                "intervention_type VARCHAR(16)"))
            # AI 综合报告：学生ID / 异步状态 / 失败原因 / 幂等键 / 完成时间 / 教师未读
            for statement in (
                "ALTER TABLE ai_analysis_report ADD COLUMN IF NOT EXISTS student_id TEXT",
                "ALTER TABLE ai_analysis_report ADD COLUMN IF NOT EXISTS teacher_id TEXT",
                "ALTER TABLE ai_analysis_report ADD COLUMN IF NOT EXISTS "
                "status TEXT NOT NULL DEFAULT 'completed'",
                "ALTER TABLE ai_analysis_report ADD COLUMN IF NOT EXISTS error_message TEXT",
                "ALTER TABLE ai_analysis_report ADD COLUMN IF NOT EXISTS request_key TEXT",
                "ALTER TABLE ai_analysis_report ADD COLUMN IF NOT EXISTS finished_at BIGINT",
                "ALTER TABLE ai_analysis_report ADD COLUMN IF NOT EXISTS "
                "teacher_read INTEGER NOT NULL DEFAULT 0",
            ):
                db.session.execute(text(statement))
            try:
                db.session.execute(text(
                    "CREATE INDEX IF NOT EXISTS ix_ai_analysis_report_student_id "
                    "ON ai_analysis_report (student_id)"))
                db.session.execute(text(
                    "CREATE INDEX IF NOT EXISTS ix_ai_analysis_report_teacher_id "
                    "ON ai_analysis_report (teacher_id)"))
                db.session.execute(text(
                    "CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_analysis_report_request "
                    "ON ai_analysis_report (request_key) WHERE request_key IS NOT NULL"))
            except SQLAlchemyError:
                db.session.rollback()
                app.logger.warning("[db] AI 综合报告幂等索引创建失败，将退化为应用层去重")
            # 教师端高频列表查询索引：跟进台账按教师+更新时间、按学生取报告时间线
            for statement in (
                "CREATE INDEX IF NOT EXISTS ix_intervention_case_teacher_updated "
                "ON intervention_case (teacher_id, updated_at DESC)",
                "CREATE INDEX IF NOT EXISTS ix_intervention_case_teacher_student "
                "ON intervention_case (teacher_id, student_id)",
                "CREATE INDEX IF NOT EXISTS ix_scl90_report_student_submit "
                "ON scl90_text_report (student_id, submit_timestamp DESC)",
                "CREATE INDEX IF NOT EXISTS ix_video_report_student_created "
                "ON video_face_report (student_id, create_timestamp DESC)",
            ):
                try:
                    db.session.execute(text(statement))
                    db.session.commit()
                except SQLAlchemyError:
                    db.session.rollback()
                    app.logger.warning("[db] 索引创建失败，跳过：%s", statement.split(" ON ")[-1])
            # 重启后无法续跑：标记失败但保留 request_key，避免同组合被重复自动触发
            db.session.execute(text(
                "UPDATE ai_analysis_report SET status='failed', "
                "error_message='服务重启导致生成中断，请重新生成', "
                f"finished_at={int(time.time() * 1000)} WHERE status='processing'"))
            db.session.commit()

            # 手机号是登录凭据：学生/教师各自唯一；用部分唯一索引兼容存量 NULL。
            # 存量存在重复非空手机号时索引会创建失败，这里只告警不阻塞启动，待人工清理后重试。
            for table in ("student", "teacher"):
                try:
                    db.session.execute(text(
                        f"CREATE UNIQUE INDEX IF NOT EXISTS uq_{table}_phone "
                        f"ON {table} (phone) WHERE phone IS NOT NULL"))
                    db.session.commit()
                except SQLAlchemyError:
                    db.session.rollback()
                    app.logger.warning(
                        "[db] %s 手机号唯一索引创建失败：存量存在重复手机号，请人工清理后重试",
                        table,
                    )

            from .services.seed_service import seed_builtin_articles
            from .services.safety_service import seed_builtin_keywords

            seed_builtin_articles()
            seed_builtin_keywords()

            # RAG 关键词通道存量回填：jieba 首次加载词典较慢，放后台线程不阻塞启动
            def backfill_rag_tokens() -> None:
                from .services.rag_service import backfill_tokens

                with app.app_context():
                    try:
                        count = backfill_tokens()
                        if count:
                            app.logger.info("[rag] 存量切片分词回填 %s 条", count)
                    except Exception as exc:
                        app.logger.warning("[rag] 分词回填跳过：%s", exc)

            import threading

            threading.Thread(target=backfill_rag_tokens,
                             name="rag-token-backfill", daemon=True).start()
        except Exception as exc:  # 数据库暂不可用时不阻塞进程启动（待库就绪后重试）
            app.logger.warning("[db] 初始化跳过：%s", exc)


def _register_cli(app: Flask) -> None:
    @app.cli.command("init-db")
    def init_db_command():
        """建表（含 pgvector 扩展）。"""
        with app.app_context():
            db.session.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
            db.session.commit()
            db.create_all()
        print("[OK] 数据库表已就绪")

    @app.cli.command("reindex-rag")
    def reindex_rag_command():
        """重建 RAG 向量索引（文章 + 内置科普条目）。"""
        from .services.rag_service import reindex_all
        from .services.seed_service import seed_builtin_articles

        with app.app_context():
            seed_builtin_articles()
            count = reindex_all()
        print(f"[OK] 已索引 {count} 个切片")

    @app.get("/api/health")
    def health():
        """健康检查：前端与编排探活。"""
        return jsonify({"ok": True, "service": "ai-psy-server"})
