'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Loader2, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { AppShell } from '@/components/business/app-shell';
import { AuthGuard } from '@/components/business/auth-guard';
import { BackButton } from '@/components/business/back-button';
import { EmptyState } from '@/components/business/empty-state';
import { LoadingSkeleton } from '@/components/business/loading-skeleton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { del, getJson, postJson, putJson } from '@/lib/api';
import { formatTimestamp } from '@/lib/utils';

// 教师端安全页：危机词表管理（增删改） + 聊天高危预警记录（便于定位学生跟进）。
// 记录仅教师个体视图可见，公共大屏禁止展示本页数据（隐私红线）。

interface SafetyKeyword {
  id: number;
  keyword: string;
  level: 'high' | 'medium';
  source: 'builtin' | 'teacher';
  created_at: number;
}

interface CrisisAlert {
  id: string;
  student_id: string;
  student_name: string;
  student_class: string;
  level: string;
  matched_keywords: string;
  excerpt: string | null;
  source: string;
  created_at: number;
}

const LEVEL_LABEL: Record<string, string> = { high: '高危', medium: '关注' };

function KeywordManager() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState('');
  const [level, setLevel] = useState<'high' | 'medium'>('high');

  const listQuery = useQuery({
    queryKey: ['safety-keywords'],
    queryFn: () => getJson<{ keywords: SafetyKeyword[] }>('/api/safety/keywords'),
  });

  const addMutation = useMutation({
    mutationFn: () => postJson('/api/safety/keywords', { keyword: keyword.trim(), level }),
    onSuccess: () => {
      setKeyword('');
      queryClient.invalidateQueries({ queryKey: ['safety-keywords'] });
      toast({ title: '已添加关键词', variant: 'success' });
    },
    onError: (error: Error) => toast({ title: error.message, variant: 'destructive' }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => del(`/api/safety/keywords/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['safety-keywords'] });
      toast({ title: '已删除关键词', variant: 'success' });
    },
    onError: (error: Error) => toast({ title: error.message, variant: 'destructive' }),
  });

  const toggleMutation = useMutation({
    mutationFn: (row: SafetyKeyword) =>
      putJson(`/api/safety/keywords/${row.id}`, {
        level: row.level === 'high' ? 'medium' : 'high',
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['safety-keywords'] }),
    onError: (error: Error) => toast({ title: error.message, variant: 'destructive' }),
  });

  const keywords = listQuery.data?.keywords ?? [];
  const highWords = keywords.filter((item) => item.level === 'high');
  const mediumWords = keywords.filter((item) => item.level === 'medium');

  const renderGroup = (title: string, rows: SafetyKeyword[]) => (
    <div>
      <p className="mb-2 text-sm font-medium text-slate-600">{title}</p>
      <div className="flex flex-wrap gap-2">
        {rows.map((row) => (
          <span
            key={row.id}
            className="inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm"
            style={{
              borderColor: row.level === 'high' ? '#fca5a5' : '#fcd34d',
              background: row.level === 'high' ? '#fef2f2' : '#fffbeb',
            }}
          >
            {row.keyword}
            {row.source === 'builtin' ? (
              <span className="text-xs text-slate-400">默认</span>
            ) : null}
            <button
              type="button"
              title="切换 高危/关注 级别"
              className="text-xs text-slate-500 hover:text-slate-800"
              onClick={() => toggleMutation.mutate(row)}
            >
              ⇄
            </button>
            <button
              type="button"
              title="删除"
              className="text-red-400 hover:text-red-600"
              onClick={() => deleteMutation.mutate(row.id)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
        {rows.length === 0 ? <span className="text-sm text-slate-400">暂无</span> : null}
      </div>
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheck className="h-4 w-4" />
          危机词表管理
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="h-9 flex-1 min-w-40 rounded-md border px-3 text-sm"
            placeholder="输入新关键词，如：不想见人"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
          <select
            className="h-9 rounded-md border px-2 text-sm"
            value={level}
            onChange={(event) => setLevel(event.target.value as 'high' | 'medium')}
          >
            <option value="high">高危（弹窗+记录）</option>
            <option value="medium">关注（仅提示 AI）</option>
          </select>
          <Button
            type="button"
            size="sm"
            disabled={!keyword.trim() || addMutation.isPending}
            onClick={() => addMutation.mutate()}
          >
            {addMutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Plus className="h-4 w-4" />
            )}
            添加
          </Button>
        </div>
        {listQuery.isLoading ? (
          <LoadingSkeleton rows={2} />
        ) : (
          <div className="space-y-4">
            {renderGroup('高危词（命中即强警示并记录学生）', highWords)}
            {renderGroup('关注词（命中仅引导 AI 加强求助建议）', mediumWords)}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AlertList() {
  const listQuery = useQuery({
    queryKey: ['safety-alerts'],
    queryFn: () => getJson<{ alerts: CrisisAlert[] }>('/api/safety/alerts'),
  });
  const alerts = listQuery.data?.alerts ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <AlertTriangle className="h-4 w-4 text-red-600" />
          高危预警记录
          {alerts.length > 0 ? (
            <Badge variant="destructive" className="ml-1">
              {alerts.length}
            </Badge>
          ) : null}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {listQuery.isLoading ? (
          <LoadingSkeleton rows={3} />
        ) : alerts.length === 0 ? (
          <EmptyState
            title="暂无高危预警"
            description="学生在 AI 聊天中出现危机表达时会自动记录在这里。"
          />
        ) : (
          // 固定高度滚动容器：预警记录超过约 420px 后上下滑动
          <div className="max-h-[420px] space-y-3 overflow-y-auto overscroll-contain pr-1">
            {alerts.map((alert) => (
              <div
                key={alert.id}
                className="rounded-lg border border-red-200 bg-red-50/60 p-3 text-sm"
              >
                <div className="mb-1 flex flex-wrap items-center gap-2 font-medium">
                  <span className="text-red-700">{alert.student_name}</span>
                  <span className="text-slate-500">{alert.student_class}</span>
                  <Badge variant="destructive">{LEVEL_LABEL[alert.level] ?? alert.level}</Badge>
                  <span className="ml-auto text-xs text-slate-400">
                    {formatTimestamp(alert.created_at)}
                  </span>
                </div>
                <p className="mb-1 text-xs text-slate-500">
                  命中词：{alert.matched_keywords || '—'}
                </p>
                {alert.excerpt ? (
                  <p className="line-clamp-2 text-slate-700">「{alert.excerpt}」</p>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SafetyContent() {
  return (
    <AppShell role="teacher" bare>
      {/* 全屏容器：仅取消 4xl 宽度限制，字号与间距维持原配置 */}
      <div className="min-h-screen w-full space-y-6 p-6">
        <div className="flex items-start gap-2">
          <BackButton fallbackHref="/profile" className="mt-0.5" />
          <div>
            <h1 className="text-xl font-semibold text-slate-800">AI 安全兜底管理</h1>
            <p className="mt-1 text-sm text-slate-500">
              维护危机信号词表并查看学生聊天中的高危记录，记录仅教师个体视图可见。
            </p>
          </div>
        </div>
        <KeywordManager />
        <AlertList />
      </div>
    </AppShell>
  );
}

export default function SafetyPage() {
  return (
    <AuthGuard role="teacher">
      <SafetyContent />
    </AuthGuard>
  );
}
