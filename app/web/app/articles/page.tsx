'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import { AppShell } from '@/components/business/app-shell';
import { AuthGuard } from '@/components/business/auth-guard';
import { useScrollRestore } from '@/components/business/detail-page-shell';
import { PicIcon } from '@/components/business/pic-icon';
import { getJson } from '@/lib/api';
import {
  ARTICLE_CATEGORIES, FALLBACK_ARTICLE_CATEGORY,
} from '@/lib/article-categories';
import type { Article, ArticlesResponse } from '@/lib/types';

// 1:1 复刻旧版 static/articles.html + articles.css + articles.js：
// 全屏容器、单列卡片、上一页/下一页分页（pageSize=6，单页隐藏分页）；
// 列表页码记忆与滚动位置恢复为已确认新增特性，保持不变。

// 与旧版 articles.js 一致：每页 6 篇
const PAGE_SIZE = 6;
const LIST_STATE_KEY = 'list-state:articles';
// 与旧版 back-top 一致：滚动超过 420px 显示
const BACK_TOP_THRESHOLD = 420;

// 后端新版返回 {articles,total,...}，任务约定为 {items,...}，两种都兼容。
type ArticleListPayload = Partial<ArticlesResponse> & { items?: Article[]; articles?: Article[] };

function articleListOf(payload?: ArticleListPayload): Article[] {
  if (!payload) {
    return [];
  }
  return payload.items ?? payload.articles ?? [];
}

// 时间戳 -> yyyy-MM-dd（与旧版 fmtDate 一致）
function fmtDate(ts?: number | null): string {
  if (!ts) {
    return '';
  }
  const d = new Date(ts * 1000);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

// 来源长名压缩为短标签（与旧版 shortSource 一致）
function shortSource(source?: string): string {
  if (!source || source.includes('权威校园心理科普')) {
    return '权威校园心理科普';
  }
  return source;
}

function ArticlesContent() {
  const router = useRouter();
  const [savedState] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem(LIST_STATE_KEY) ?? '{}') as { page?: number };
    } catch {
      return {};
    }
  });
  const [page, setPage] = useState(Math.max(1, savedState.page ?? 1));
  const [keyword, setKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [category, setCategory] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  // 首次挂载不触发防抖 effect，避免 sessionStorage 恢复的页码被重置为 1
  const skipKeywordResetRef = useRef(true);
  const [showBackTop, setShowBackTop] = useState(false);

  useScrollRestore('scroll:articles');

  useEffect(() => {
    if (skipKeywordResetRef.current) {
      skipKeywordResetRef.current = false;
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedKeyword(keyword.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [keyword]);

  // 搜索与分类均由后端过滤后分页，保证覆盖全部文章而非仅当前页
  const listQuery = useQuery({
    queryKey: ['articles', page, debouncedKeyword, category],
    queryFn: () => {
      const params = new URLSearchParams({
        page: String(page),
        page_size: String(PAGE_SIZE),
      });
      if (debouncedKeyword) {
        params.set('q', debouncedKeyword);
      }
      if (category) {
        params.set('category', category);
      }
      return getJson<ArticleListPayload>(`/api/articles?${params.toString()}`);
    },
  });

  useEffect(() => {
    sessionStorage.setItem(LIST_STATE_KEY, JSON.stringify({ page }));
  }, [page]);

  // 筛选项 = 预设分类 + 后端返回的已存在自定义分类（去重并保持预设顺序）
  const categoryOptions = useMemo(() => {
    const presets = ARTICLE_CATEGORIES as readonly string[];
    const extras = (listQuery.data?.categories ?? [])
      .filter((name) => name && !presets.includes(name))
      .sort((a, b) => a.localeCompare(b, 'zh-CN'));
    return [...presets, ...extras];
  }, [listQuery.data?.categories]);

  // 旧版 back-top：滚动超过阈值淡入，点击平滑回顶
  useEffect(() => {
    const onScroll = () => setShowBackTop(window.scrollY > BACK_TOP_THRESHOLD);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const articles = articleListOf(listQuery.data);
  const total = listQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const errorText = listQuery.isError ? '加载失败，请稍后重试。' : '';
  const filtering = Boolean(debouncedKeyword || category);

  const gotoPage = (next: number) => {
    setPage(next);
    window.scrollTo(0, 0);
  };

  const selectCategory = (next: string) => {
    setCategory(next);
    setPage(1);
  };

  return (
    <AppShell
      role="student"
      pageClassName="min-h-screen px-[24px] pb-[60px] pt-[20px]"
      headNavClassName="mb-[12px] flex flex-wrap items-center gap-[10px]"
    >
      <h1 className="ui-page-title">
        <PicIcon name="nav_articles" className="ui-title-icon" color="#1296db" size={28} />
        心理科普文章
      </h1>
      <p className="ui-page-sub" style={{ marginBottom: 26 }}>
        科学 · 正向 · 治愈 · 落地，陪你在成长路上照顾好自己
      </p>

      <div className="ui-art-toolbar">
        <div className="ui-arc-search">
          <input
            ref={searchRef}
            type="text"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索文章标题、简介或正文关键词，如：焦虑、睡眠、考试…"
            aria-label="搜索心理科普文章"
          />
          <button
            type="button"
            hidden={!keyword}
            aria-label="清空搜索"
            onClick={() => {
              setKeyword('');
              setDebouncedKeyword('');
              setPage(1);
              searchRef.current?.focus();
            }}
          >
            ✕
          </button>
        </div>
        <div className="ui-art-cats" role="group" aria-label="按文章类别筛选">
          <button
            type="button"
            className={category ? 'ui-art-cat' : 'ui-art-cat active'}
            onClick={() => selectCategory('')}
          >
            全部
          </button>
          {categoryOptions.map((name) => (
            <button
              key={name}
              type="button"
              className={category === name ? 'ui-art-cat active' : 'ui-art-cat'}
              onClick={() => selectCategory(name)}
            >
              {name}
            </button>
          ))}
          <span className="ui-art-count">共 {total} 篇</span>
        </div>
      </div>

      <div className="ui-art-list">
        {listQuery.isLoading ? <div className="ui-loading">加载中…</div> : null}
        {errorText ? <p className="ui-empty-tip">{errorText}</p> : null}
        {!listQuery.isLoading && !errorText && articles.length === 0 ? (
          <p className="ui-empty-tip">
            {filtering
              ? '未找到匹配的科普文章，请调整关键词或切换类别。'
              : '暂无科普文章，教师发布后即可阅读。'}
          </p>
        ) : null}
        {articles.map((article) => (
          <a
            key={article.id}
            className="ui-art-card"
            href={`#/article/${article.id}`}
            onClick={(event) => {
              event.preventDefault();
              router.push(`/articles/${encodeURIComponent(article.id)}`);
            }}
          >
            <div className="ui-art-info">
              <h3 className="ui-art-title">{article.title}</h3>
              <p className="ui-art-summary">{article.summary}</p>
              <span className="ui-art-tags">
                <em className="ui-art-cat-tag">
                  🏷 {article.category || FALLBACK_ARTICLE_CATEGORY}
                </em>
                <em className="ui-art-src">📌 {shortSource(article.source)}</em>
                <em className="ui-art-date">📅 {fmtDate(article.created_at)}</em>
              </span>
            </div>
          </a>
        ))}
      </div>

      {/* 旧版分页：单页时隐藏整行，首/末页隐藏对应按钮 */}
      {totalPages > 1 ? (
        <div className="ui-pager">
          <button
            type="button"
            className="ui-page-btn"
            hidden={page <= 1}
            onClick={() => gotoPage(page - 1)}
          >
            上一页
          </button>
          <span className="ui-page-info">
            第 {page} / {totalPages} 页
          </span>
          <button
            type="button"
            className="ui-page-btn"
            hidden={page >= totalPages}
            onClick={() => gotoPage(page + 1)}
          >
            下一页
          </button>
        </div>
      ) : null}

      <button
        type="button"
        aria-label="回到顶部"
        className={showBackTop ? 'ui-back-top show' : 'ui-back-top'}
        onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      >
        <span className="bt-arrow">▲</span>
        <span className="bt-tip">回到顶部</span>
      </button>
    </AppShell>
  );
}

export default function ArticlesPage() {
  return (
    <AuthGuard role="student">
      <ArticlesContent />
    </AuthGuard>
  );
}
