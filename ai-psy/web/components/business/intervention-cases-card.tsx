'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, Loader2, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch, getJson, postJson } from '@/lib/api';
import type {
  InterventionCase, InterventionCasesResponse, InterventionStatus,
} from '@/lib/types';
import { formatTimestamp } from '@/lib/utils';

type RiskLevel = 'high' | 'medium' | 'low';

interface InterventionCasesCardProps {
  /** 当前选中的学生；没有选中时只能查看台账 */
  studentId?: string;
  riskLevel?: RiskLevel;
  /** 当前班级筛选，空表示全部绑定班级 */
  classFilter?: string;
}

const STATUS_LABELS: Record<InterventionStatus, string> = {
  pending: '待跟进',
  contacted: '已联系',
  referred: '已转介',
  closed: '已结案',
};

const RISK_LABELS: Record<RiskLevel, string> = {
  high: '高危',
  medium: '中危',
  low: '低危',
};

function toDateInput(seconds: number): string {
  if (!seconds) {
    return '';
  }
  const date = new Date(seconds * 1000);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function fromDateInput(value: string): number {
  if (!value) {
    return 0;
  }
  return Math.floor(new Date(`${value}T00:00:00`).getTime() / 1000);
}

interface CaseRowProps {
  item: InterventionCase;
  onUpdate: (caseId: string, patch: Record<string, unknown>) => Promise<void>;
}

/** 单条跟进单：状态即时保存，备注与回访日期点保存后提交。 */
function CaseRow({ item, onUpdate }: CaseRowProps) {
  const [note, setNote] = useState(item.note);
  const [followUp, setFollowUp] = useState(toDateInput(item.next_follow_up_at));
  const [saving, setSaving] = useState(false);

  const save = async (patch: Record<string, unknown>) => {
    setSaving(true);
    try {
      await onUpdate(item.id, patch);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-xl border border-border/70 bg-white/70 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{item.student_name}</span>
        <Badge variant="secondary">{item.class}</Badge>
        <Badge variant={item.risk_level === 'high' ? 'destructive' : 'outline'}>
          {RISK_LABELS[item.risk_level]}
        </Badge>
        <select
          className="ml-auto h-8 rounded-md border border-input bg-background px-2 text-xs"
          value={item.status}
          disabled={saving}
          aria-label={`${item.student_name} 的跟进状态`}
          onChange={(event) => void save({ status: event.target.value })}
        >
          {(Object.keys(STATUS_LABELS) as InterventionStatus[]).map((status) => (
            <option key={status} value={status}>{STATUS_LABELS[status]}</option>
          ))}
        </select>
      </div>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          className="h-9 flex-1 rounded-md border border-input bg-background px-3 text-sm"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="跟进备注，如：已电话联系家长，约定周五面谈"
          maxLength={2000}
        />
        <input
          type="date"
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={followUp}
          onChange={(event) => setFollowUp(event.target.value)}
          aria-label="下次回访日期"
        />
        <Button
          size="sm"
          variant="outline"
          disabled={saving}
          onClick={() => void save({
            note,
            next_follow_up_at: fromDateInput(followUp),
          })}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          保存
        </Button>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
        <span>更新于 {formatTimestamp(item.updated_at)}</span>
        {item.next_follow_up_at ? (
          <span>下次回访 {toDateInput(item.next_follow_up_at)}</span>
        ) : null}
        {item.history.length ? (
          <details className="w-full">
            <summary className="cursor-pointer select-none">状态轨迹（{item.history.length}）</summary>
            <ul className="mt-1 space-y-0.5">
              {item.history.map((log, index) => (
                <li key={`${log.at}-${index}`}>
                  {formatTimestamp(log.at)} · {STATUS_LABELS[log.status] ?? log.status}
                  {log.note ? ` · ${log.note}` : ''}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </div>
  );
}

/** 干预跟进台账：把 AI 建议落到“谁、什么状态、何时回访”的可追踪闭环。 */
export function InterventionCasesCard({
  studentId, riskLevel, classFilter = '',
}: InterventionCasesCardProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [creating, setCreating] = useState(false);

  const casesQuery = useQuery({
    queryKey: ['teacher', 'intervention-cases', classFilter],
    queryFn: () => getJson<InterventionCasesResponse>(
      `/api/teacher/intervention-cases${classFilter ? `?class=${encodeURIComponent(classFilter)}` : ''}`,
    ),
  });

  const cases = casesQuery.data?.cases ?? [];
  const openCase = studentId
    ? cases.find((item) => item.student_id === studentId && item.status !== 'closed')
    : undefined;
  const canCreate = Boolean(studentId && riskLevel && !openCase);

  const refresh = () => queryClient.invalidateQueries({
    queryKey: ['teacher', 'intervention-cases', classFilter],
  });

  const createCase = async () => {
    if (!studentId || !riskLevel) {
      return;
    }
    setCreating(true);
    try {
      await postJson('/api/teacher/intervention-cases', {
        student_id: studentId,
        risk_level: riskLevel,
      });
      toast({ title: '已建立跟进单', variant: 'success' });
      await refresh();
    } catch (error) {
      toast({
        title: '建立跟进失败',
        description: error instanceof ApiError ? error.message : '请稍后重试',
        variant: 'destructive',
      });
      await refresh();
    } finally {
      setCreating(false);
    }
  };

  const updateCase = async (caseId: string, patch: Record<string, unknown>) => {
    try {
      await apiFetch<{ ok: boolean }>(
        `/api/teacher/intervention-cases/${encodeURIComponent(caseId)}`,
        { method: 'PATCH', body: JSON.stringify(patch) },
      );
      await refresh();
    } catch (error) {
      toast({
        title: '跟进单更新失败',
        description: error instanceof ApiError ? error.message : '请稍后重试',
        variant: 'destructive',
      });
    }
  };

  return (
    <Card className="mb-4">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <CalendarCheck className="h-4 w-4 text-primary" />
          干预跟进台账
          <span className="text-xs font-normal text-muted-foreground">
            {cases.length ? `共 ${cases.length} 条` : '暂无跟进单'}
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => void refresh()}
            disabled={casesQuery.isFetching}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${casesQuery.isFetching ? 'animate-spin' : ''}`} />
            刷新
          </Button>
          {studentId ? (
            <Button
              size="sm"
              onClick={() => void createCase()}
              disabled={!canCreate || creating}
              title={
                openCase ? '该学生已有未结案跟进'
                  : riskLevel ? '' : '仅高危/中危/低危学生可建立跟进'
              }
            >
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              {openCase ? '跟进中' : '建立跟进'}
            </Button>
          ) : null}
        </CardTitle>
      </CardHeader>
      {/* 固定高度滚动容器：台账超过约 480px 后上下滑动 */}
      <CardContent className="max-h-[480px] space-y-2 overflow-y-auto overscroll-contain pr-1">
        {casesQuery.isLoading ? (
          <p className="text-sm text-muted-foreground">正在加载跟进台账…</p>
        ) : casesQuery.isError ? (
          <p className="text-sm text-destructive">跟进台账加载失败，请点击刷新重试。</p>
        ) : cases.length ? (
          cases.map((item) => (
            <CaseRow
              key={`${item.id}-${item.updated_at}`}
              item={item}
              onUpdate={updateCase}
            />
          ))
        ) : (
          <p className="text-sm text-muted-foreground">
            暂无跟进单。选择高危或中危学生后，点击“建立跟进”开始闭环。
          </p>
        )}
      </CardContent>
    </Card>
  );
}
