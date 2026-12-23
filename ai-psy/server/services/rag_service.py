# -*- coding: utf-8 -*-
"""RAG 服务：文章/内置知识切条、向量化入库与混合检索。

设计：所有切片统一存 rag_chunk 表，source_type + source_id 标识来源。
检索为双路召回 + RRF 融合 + 启发式重排：
  1) 向量通道：pgvector 余弦距离（语义相似，长句/口语强）；
  2) 关键词通道：jieba 分词后对 tokens 列做包含匹配（术语/量表名/号码强）；
  3) RRF（Reciprocal Rank Fusion）合并两路榜单，再用
     「向量分 + 关键词命中率」加权微调排序。
嵌入服务不可用时自动降级为纯关键词检索，检索能力不中断。
"""
import html as html_module
import re

from sqlalchemy import delete, select

from ..config import Config
from ..embedding import embed_query, embed_texts
from ..extensions import db
from ..models import Article, RagChunk, now_ms
from .knowledge_seed import KNOWLEDGE_ITEMS

# 先把段落/换行类标签转成换行，再统一去掉其余标签，保留可读的分段边界
_HTML_BLOCK_TAG_RE = re.compile(r"(?i)<(?:br|/p|/h[1-6]|/li|/div|/section)[^>]*>")
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_MIN_CHUNK_SIZE = 1

# RRF 平滑常数：业界经验值 60，避免头部名次差距被无限放大
_RRF_K = 60
# 每路召回候选数 = limit * 该系数，给融合与重排留调整空间
_CANDIDATE_FACTOR = 3
# 重排权重：语义分为主、词面命中为辅（与两路召回的可靠性一致）
_VECTOR_WEIGHT = 0.6
_KEYWORD_WEIGHT = 0.4

# jieba 导入失败（极端裁剪环境）时关键词通道自动关闭，仅走向量
try:
    import jieba  # noqa: N813
    _JIEBA_OK = True
except ImportError:
    jieba = None
    _JIEBA_OK = False

# 关键词过滤：单字（"的/了/吗"噪音大）与高频停用词不进关键词通道
_STOPWORDS = {
    "怎么", "如何", "什么", "为什么", "可以", "需要", "有没有", "是不是",
    "一个", "一些", "这个", "那个", "以及", "或者", "但是", "因为", "所以",
    "如果", "进行", "可能", "应该", "时候", "自己", "我们", "你们", "他们",
}


def _tokenize(text: str) -> str:
    """jieba 分词为空格串（存 tokens 列）；jieba 不可用时退回原文。"""
    if not _JIEBA_OK:
        return text or ""
    return " ".join(w for w in jieba.cut(text or "") if w.strip())


def _query_keywords(query: str) -> list[str]:
    """查询分词并过滤停用词/单字，去重保序；剩余为空时回退整串（保证有词可查）。"""
    if not _JIEBA_OK or not query:
        return []
    words = []
    for word in jieba.cut(query):
        word = word.strip()
        if len(word) < 2 or word in _STOPWORDS or word in words:
            continue
        words.append(word)
    return words[:8] or ([query.strip()] if query.strip() else [])


def chunk_text(text: str, size: int = Config.RAG_CHUNK_SIZE,
               overlap: int = Config.RAG_CHUNK_OVERLAP) -> list[str]:
    """按段落优先、超长段落按长度切条；空块自动丢弃。"""
    size = max(_MIN_CHUNK_SIZE, int(size))
    overlap = max(0, min(int(overlap), size - 1))
    normalized = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    paragraphs = [para.strip() for para in normalized.split("\n") if para.strip()]

    chunks: list[str] = []
    current = ""
    for paragraph in paragraphs:
        if len(paragraph) > size:
            if current:
                chunks.append(current)
                current = ""
            chunks.extend(_split_long_text(paragraph, size, overlap))
            continue
        if not current:
            current = paragraph
        elif len(current) + 1 + len(paragraph) <= size:
            current = f"{current}\n{paragraph}"
        else:
            chunks.append(current)
            current = paragraph
    if current:
        chunks.append(current)
    return [chunk for chunk in chunks if chunk.strip()]


def _split_long_text(text: str, size: int, overlap: int) -> list[str]:
    """超长段落按 size 滑动切分，相邻片段保留 overlap 个字符。"""
    step = max(size - overlap, 1)
    pieces = []
    start = 0
    while start < len(text):
        pieces.append(text[start:start + size])
        if start + size >= len(text):
            break
        start += step
    return [piece.strip() for piece in pieces if piece.strip()]


def _article_plain_text(article: Article) -> str:
    """文章标题 + 摘要 + 去标签正文，作为索引文本。"""
    raw = article.content or ""
    raw = _HTML_BLOCK_TAG_RE.sub("\n", raw)
    raw = _HTML_TAG_RE.sub("", raw)
    raw = html_module.unescape(raw)
    parts = [article.title or "", article.summary or "", raw]
    return "\n".join(part.strip() for part in parts if part and part.strip())


def index_document(source_type: str, source_id: str, title: str, text: str) -> int:
    """重建单个来源的全部切片：删旧 -> 切条 -> 向量化 -> 批量写入，返回切片数。"""
    source_type = str(source_type)
    source_id = str(source_id)
    try:
        db.session.execute(
            delete(RagChunk).where(
                RagChunk.source_type == source_type,
                RagChunk.source_id == source_id,
            )
        )
        chunks = chunk_text(text)
        if not chunks:
            db.session.commit()
            return 0

        vectors = embed_texts(chunks)
        created_at = now_ms()
        db.session.add_all([
            RagChunk(
                source_type=source_type,
                source_id=source_id,
                title=title or source_id,
                chunk_index=index,
                content=chunk,
                embedding=vector,
                tokens=_tokenize(f"{title or ''}\n{chunk}"),
                created_at=created_at,
            )
            for index, (chunk, vector) in enumerate(zip(chunks, vectors))
        ])
        db.session.commit()
    except Exception:
        db.session.rollback()
        raise
    return len(chunks)


def index_article(article_id: str) -> int:
    """索引一篇上架文章；不存在或已下架时清理旧切片并返回 0。"""
    article = db.session.get(Article, article_id)
    if not article:
        return 0
    if article.is_active != 1:
        remove_article(article_id)
        return 0
    return index_document("article", article.id, article.title, _article_plain_text(article))


def remove_article(article_id: str) -> None:
    """删除文章对应的全部切片。"""
    db.session.execute(
        delete(RagChunk).where(
            RagChunk.source_type == "article",
            RagChunk.source_id == str(article_id),
        )
    )
    db.session.commit()


def _vector_candidates(vector, limit: int) -> list[dict]:
    """向量通道：余弦距离升序，score = 1 - distance。"""
    distance = RagChunk.embedding.cosine_distance(vector)
    rows = db.session.execute(
        select(
            RagChunk.id, RagChunk.title, RagChunk.content,
            RagChunk.source_type, RagChunk.source_id,
            distance.label("distance"),
        )
        .order_by(distance)
        .limit(limit)
    ).all()
    return [
        {
            "id": row.id, "title": row.title, "content": row.content,
            "source_type": row.source_type, "source_id": row.source_id,
            "vector_score": round(1 - float(row.distance), 4),
        }
        for row in rows
    ]


def _keyword_candidates(keywords: list[str], limit: int) -> list[dict]:
    """关键词通道：tokens 列多词 OR 召回，按命中词数排序。

    切片表数据量小（数百行），LIKE 全表扫描即可，无需 GIN/tsvector；
    命中词数在 Python 侧统计，避免 SQL 拼接复杂度。
    """
    if not keywords:
        return []
    conditions = [RagChunk.tokens.contains(word) for word in keywords]
    rows = db.session.execute(
        select(
            RagChunk.id, RagChunk.title, RagChunk.content,
            RagChunk.source_type, RagChunk.source_id, RagChunk.tokens,
        )
        .where(db.or_(*conditions))
        .limit(limit * 4)  # 多取一些再按命中数排序
    ).all()
    scored = []
    for row in rows:
        hit = [w for w in keywords if w in (row.tokens or "")]
        if not hit:
            continue
        scored.append({
            "id": row.id, "title": row.title, "content": row.content,
            "source_type": row.source_type, "source_id": row.source_id,
            "keyword_hits": hit,
            "keyword_score": round(len(hit) / len(keywords), 4),
        })
    scored.sort(key=lambda item: (-item["keyword_score"], item["id"]))
    return scored[:limit]


def search(query: str, top_k: int = Config.RAG_TOP_K) -> list[dict]:
    """混合检索：向量 + 关键词双路召回 -> RRF 融合 -> 加权重排取 top_k。

    嵌入服务不可用时降级为纯关键词检索（不再向上抛错）；
    两路都无结果才抛 EmbeddingError，交由上层决定提示文案。
    返回结构与旧版一致（title/content/source_type/source_id/score），
    新增 matched_keywords 便于前端展示命中依据。
    """
    query = (query or "").strip()
    if not query:
        return []
    limit = max(1, int(top_k))
    candidates = limit * _CANDIDATE_FACTOR

    keywords = _query_keywords(query)
    vector_rows: list[dict] = []
    embed_error: Exception | None = None
    try:
        vector_rows = _vector_candidates(embed_query(query), candidates)
    except Exception as exc:
        embed_error = exc

    keyword_rows = _keyword_candidates(keywords, candidates)

    if embed_error is not None and not keyword_rows:
        raise embed_error

    # RRF 融合：score = Σ 1/(K + rank)，两路名次都参与
    fused: dict[int, dict] = {}
    for rank, row in enumerate(vector_rows):
        item = fused.setdefault(row["id"], {**row, "rrf": 0.0, "keyword_hits": []})
        item["rrf"] += 1.0 / (_RRF_K + rank + 1)
    for rank, row in enumerate(keyword_rows):
        item = fused.setdefault(row["id"], {
            **row, "rrf": 0.0, "vector_score": 0.0,
        })
        item["rrf"] += 1.0 / (_RRF_K + rank + 1)
        item["keyword_hits"] = row.get("keyword_hits") or []
        item["keyword_score"] = row.get("keyword_score", 0.0)

    # 启发式重排：RRF 主序，向量分与关键词命中率加权微调（打破并列、贴近真实相关性）
    results = []
    for item in fused.values():
        tune = (_VECTOR_WEIGHT * item.get("vector_score", 0.0)
                + _KEYWORD_WEIGHT * item.get("keyword_score", 0.0))
        results.append({
            "title": item["title"],
            "content": item["content"],
            "source_type": item["source_type"],
            "source_id": item["source_id"],
            "score": round(item["rrf"] + tune * 0.01, 6),
            "matched_keywords": item.get("keyword_hits") or [],
        })
    results.sort(key=lambda row: -row["score"])
    return results[:limit]


def backfill_tokens(batch: int = 200) -> int:
    """存量切片幂等回填分词列（仅处理 tokens IS NULL 的行）；返回回填条数。

    启动自愈调用：加列迁移后旧行 tokens 为空，关键词通道对它们失效，
    分批回填避免一次性占用过长事务。
    """
    if not _JIEBA_OK:
        return 0
    total = 0
    while True:
        rows = db.session.execute(
            select(RagChunk.id, RagChunk.title, RagChunk.content)
            .where(RagChunk.tokens.is_(None))
            .limit(batch)
        ).all()
        if not rows:
            break
        for row in rows:
            db.session.execute(
                RagChunk.__table__.update()
                .where(RagChunk.__table__.c.id == row.id)
                .values(tokens=_tokenize(f"{row.title or ''}\n{row.content or ''}"))
            )
        db.session.commit()
        total += len(rows)
    return total


def reindex_all() -> int:
    """清空切片后重建：全部上架文章 + 内置知识条目 + 全部素材，返回总切片数。

    素材切片与文章共用本表，全清重建必须一并恢复素材，否则 AI 方案生成召回会空转。
    """
    db.session.execute(delete(RagChunk))
    db.session.commit()

    total = 0
    articles = db.session.scalars(
        select(Article).where(Article.is_active == 1)
    ).all()
    for article in articles:
        total += index_document(
            "article", article.id, article.title, _article_plain_text(article)
        )
    for item in KNOWLEDGE_ITEMS:
        total += index_document(
            "knowledge", item["id"], item["title"], item["content"]
        )
    # 延迟导入避免循环依赖（material_parser 依赖 rag_service.index_document）
    from .material_parser import reindex_all_materials

    total += reindex_all_materials()
    return total
