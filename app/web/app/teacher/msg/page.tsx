'use client';

import { useQuery } from '@tanstack/react-query';
import { RefreshCw, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';

import { AppShell } from '@/components/business/app-shell';
import { AuthGuard } from '@/components/business/auth-guard';
import { LoadingSkeleton } from '@/components/business/loading-skeleton';
import { PicIcon } from '@/components/business/pic-icon';
import { Badge } from '@/components/ui/badge';
import { getJson } from '@/lib/api';
import type { Conversation } from '@/lib/types';

function pickArray<T>(raw: unknown, key: string): T[] {
  if (Array.isArray(raw)) {
    return raw as T[];
  }
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    if (Array.isArray(record[key])) {
      return record[key] as T[];
    }
    if (Array.isArray(record.items)) {
      return record.items as T[];
    }
    if (Array.isArray(record.data)) {
      return record.data as T[];
    }
  }
  return [];
}

function readUnreadTotal(raw: unknown): number {
  if (typeof raw === 'number') {
    return raw;
  }
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    if (typeof record.total === 'number') {
      return record.total;
    }
    if (typeof record.unread === 'number') {
      return record.unread;
    }
    if (typeof record.count === 'number') {
      return record.count;
    }
  }
  return 0;
}

/** 兼容后端返回秒级 epoch 与 ISO 字符串两种时间格式。 */
function formatConversationTime(value?: number | string): string {
  if (value == null || value === '') {
    return '—';
  }
  const date =
    typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  // 旧版 teacher_msg_list.js fmtTime 口径：当天显示 HH:MM，其余显示「月/日」
  if (sameDay) {
    const hh = `0${date.getHours()}`.slice(-2);
    const mm = `0${date.getMinutes()}`.slice(-2);
    return `${hh}:${mm}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

const CLASS_ALL = '__all__';

type ReadFilter = 'all' | 'unread' | 'read';

function unreadCountOf(conversation: Conversation): number {
  return conversation.unread ?? conversation.unread_count ?? 0;
}

function MsgListContent() {
  const router = useRouter();
  const [keyword, setKeyword] = useState('');
  const [classFilter, setClassFilter] = useState(CLASS_ALL);
  const [readFilter, setReadFilter] = useState<ReadFilter>('all');

  const conversationsQuery = useQuery({
    queryKey: ['teacher', 'msg', 'conversations'],
    queryFn: async () =>
      pickArray<Conversation>(
        await getJson<unknown>('/api/teacher/msg/conversations'),
        'conversations',
      ),
  });

  const unreadQuery = useQuery({
    queryKey: ['teacher', 'msg', 'unread'],
    queryFn: () => getJson<unknown>('/api/msg/unread'),
  });

  const conversations = useMemo(() => conversationsQuery.data ?? [], [conversationsQuery.data]);
  const unreadTotal = readUnreadTotal(unreadQuery.data);
  const loadError = conversationsQuery.isError || unreadQuery.isError;

  // 班级筛选项取自当前会话列表中出现的班级，避免额外请求班级接口
  const classOptions = useMemo(() => {
    const classes = new Set<string>();
    conversations.forEach((conversation) => {
      if (conversation.student_class) {
        classes.add(conversation.student_class);
      }
    });
    return Array.from(classes).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [conversations]);

  // 搜索与筛选只作用于已加载列表，不影响未读总数徽章与刷新逻辑
  const filteredConversations = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return conversations.filter((conversation) => {
      const unreadCount = unreadCountOf(conversation);
      if (readFilter === 'unread' && unreadCount <= 0) {
        return false;
      }
      if (readFilter === 'read' && unreadCount > 0) {
        return false;
      }
      if (classFilter !== CLASS_ALL && (conversation.student_class || '') !== classFilter) {
        return false;
      }
      if (!kw) {
        return true;
      }
      return (
        (conversation.student_name || '').toLowerCase().includes(kw)
        || (conversation.student_class || '').toLowerCase().includes(kw)
        || (conversation.last_message || '').toLowerCase().includes(kw)
      );
    });
  }, [conversations, keyword, classFilter, readFilter]);

  return (
    <AppShell bare>
      {/* 旧版 .page 全屏容器 + .topbar（左 head-nav、右 head-note）1:1 复刻 */}
      <div className="ui-msgs-page min-h-screen px-[24px] pb-[60px] pt-[20px]">
        <div className="ui-msgs-topbar">
          <span className="ui-msgs-headnav">
            <button type="button" className="ui-msgs-back" onClick={() => router.back()}>
              ← 返回上一页
            </button>
            <Link href="/" className="ui-msgs-back-link">
              返回首页
            </Link>
          </span>
          {/* 新版新增能力保留：未读总数徽章 + 手动刷新，排在旧版 head-note 右侧 */}
          <span className="inline-flex items-center gap-[10px]">
            <span className="ui-tmsg-head-note">🔒 仅你和这位学生可见，永久保存</span>
            {unreadTotal > 0 ? (
              <Badge variant="destructive" className="h-7 px-3">
                {unreadTotal} 条未读
              </Badge>
            ) : (
              <Badge variant="success" className="h-7 px-3">
                已全部读
              </Badge>
            )}
            <button
              type="button"
              className="ui-msgs-back"
              onClick={() => {
                void conversationsQuery.refetch();
                void unreadQuery.refetch();
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </button>
          </span>
        </div>
        <h1 className="ui-msgs-h1">
          <PicIcon name="nav_teacher_msg" className="ui-title-icon" color="#17abe3" size={26} />
          学生倾诉留言
        </h1>
        <p className="ui-msgs-sub">
          学生向你发起的一对一倾诉，新留言高亮提醒，请及时回应疏导。
        </p>

        {!conversationsQuery.isLoading && !loadError && conversations.length > 0 ? (
          <div className="ui-tmsg-toolbar">
            <div className="ui-tmsg-search">
              <Search size={14} />
              <input
                type="text"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="搜索学生姓名 / 班级 / 留言内容"
                aria-label="搜索学生倾诉会话"
              />
              {keyword ? (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => setKeyword('')}
                >
                  <X size={14} />
                </button>
              ) : null}
            </div>
            <select
              className="ui-tmsg-select"
              value={classFilter}
              onChange={(event) => setClassFilter(event.target.value)}
              aria-label="按班级筛选"
            >
              <option value={CLASS_ALL}>全部班级</option>
              {classOptions.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
            <select
              className="ui-tmsg-select"
              value={readFilter}
              onChange={(event) => setReadFilter(event.target.value as ReadFilter)}
              aria-label="按阅读状态筛选"
            >
              <option value="all">全部状态</option>
              <option value="unread">有未读</option>
              <option value="read">已读</option>
            </select>
            <span className="ui-tmsg-count">
              显示 {filteredConversations.length} / {conversations.length} 个会话
            </span>
          </div>
        ) : null}

        <div className="ui-msgs-conv-list">
          {conversationsQuery.isLoading ? <LoadingSkeleton rows={3} /> : null}
          {!conversationsQuery.isLoading && loadError ? (
            <p className="ui-msgs-empty-tip">加载失败，请检查网络。</p>
          ) : null}
          {!conversationsQuery.isLoading && !loadError && conversations.length === 0 ? (
            <p className="ui-msgs-empty-tip">暂没有学生给你留言。</p>
          ) : null}
          {!conversationsQuery.isLoading && !loadError
            && conversations.length > 0 && filteredConversations.length === 0 ? (
              <p className="ui-msgs-empty-tip">未找到匹配的倾诉会话，请调整搜索或筛选条件。</p>
            ) : null}
          {filteredConversations.map((conversation) => {
            const unreadCount = unreadCountOf(conversation);
            const hasNew = unreadCount > 0;
            const lastTime =
              conversation.last_time ??
              conversation.updated_timestamp ??
              conversation.create_timestamp;
            return (
              <Link
                key={conversation.id}
                href={`/teacher/msg/chat?conversationId=${encodeURIComponent(conversation.id)}`}
                className={hasNew ? 'ui-msgs-conv-item has-new' : 'ui-msgs-conv-item'}
              >
                <span className="ui-msgs-conv-avatar">🧑‍🎓</span>
                <div className="ui-msgs-conv-main">
                  <div className="ui-msgs-conv-row">
                    <span className="ui-msgs-conv-name">
                      {conversation.student_name || '学生'}
                    </span>
                    <span className="ui-tmsg-class-tag">{conversation.student_class || ''}</span>
                    <span className="ui-msgs-conv-time">{formatConversationTime(lastTime)}</span>
                  </div>
                  <div className="ui-msgs-conv-preview">
                    {hasNew ? '🟡 新留言 · ' : ''}
                    {conversation.last_message || '学生发来了一条留言'}
                  </div>
                </div>
                {hasNew ? (
                  <span className="ui-msgs-unread-badge">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </div>
      </div>
    </AppShell>
  );
}

export default function TeacherMsgListPage() {
  return (
    <AuthGuard role="teacher">
      <MsgListContent />
    </AuthGuard>
  );
}
