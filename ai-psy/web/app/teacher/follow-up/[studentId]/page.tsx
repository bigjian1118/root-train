'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';

import { AppShell } from '@/components/business/app-shell';
import { AuthGuard } from '@/components/business/auth-guard';
import { BackButton } from '@/components/business/back-button';
import { EmptyState } from '@/components/business/empty-state';
import { FactorCompareChart } from '@/components/business/follow-up-charts';
import { LoadingSkeleton } from '@/components/business/loading-skeleton';
import { VoiceInputButton } from '@/components/business/voice-input-button';
import { useConfig } from '@/hooks/use-config';
import { useToast } from '@/components/ui/toast';
import { ApiError, apiFetch, getJson, postJson } from '@/lib/api';
import {
  CASE_STATUS_LABELS, INTERVENTION_TYPE_LABELS, RISK_LABELS,
} from '@/lib/follow-up';
import type { FactorCompareDatum } from '@/lib/follow-up';
import { riskLevel, type RiskLevel } from '@/lib/teacher-dashboard';
import { formatTimestamp, insertAtSelection } from '@/lib/utils';
import type {
  InterventionCase, InterventionCasesResponse, InterventionStatus, InterventionType,
  ReportsResponse, TextReportSummary,
} from '@/lib/types';

import styles from '../follow-up.module.css';

/** 多轮测评总分趋势：与报告页一致的轻量 SVG 折线。 */
function ScoreTrend({ reports }: { reports: TextReportSummary[] }) {
  const points = reports
    .slice()
    .reverse()
    .filter((report) => report.total_score != null);
  if (points.length < 2) {
    return <p className={styles.muted}>至少 2 次测评后显示趋势</p>;
  }
  const W = 520;
  const H = 150;
  const pad = 24;
  const values = points.map((point) => point.total_score as number);
  const min = Math.min(...values, 90);
  const max = Math.max(...values, 150);
  const stepX = (W - pad * 2) / (points.length - 1);
  const coords = values.map((value, index) => ({
    x: pad + index * stepX,
    y: pad + (1 - (value - min) / Math.max(1, max - min)) * (H - pad * 2),
  }));
  const line = coords.map((point, index) => (
    `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)},${point.y.toFixed(1)}`
  )).join(' ');
  const area = `${line} L${coords[coords.length - 1].x.toFixed(1)},${H - pad} `
    + `L${coords[0].x.toFixed(1)},${H - pad} Z`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.trendSvg} role="img" aria-label="总分趋势">
      <defs>
        <linearGradient id="followUpTrend" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(58,155,216,0.28)" />
          <stop offset="100%" stopColor="rgba(58,155,216,0.02)" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#followUpTrend)" />
      <path d={line} fill="none" stroke="#3a9bd8" strokeWidth="2.4" strokeLinecap="round" />
      {coords.map((point, index) => (
        <circle key={index} cx={point.x} cy={point.y} r="3.4" fill="#3a9bd8" />
      ))}
    </svg>
  );
}

function FollowUpForm({
  studentId, caseItem, currentRisk, onSaved, asrEnabled,
}: {
  studentId: string;
  caseItem?: InterventionCase;
  currentRisk: RiskLevel | null;
  onSaved: () => void;
  asrEnabled: boolean;
}) {
  const { toast } = useToast();
  const [status, setStatus] = useState<InterventionStatus>(caseItem?.status ?? 'contacted');
  const [interventionType, setInterventionType] = useState<InterventionType>(
    caseItem?.intervention_type ?? 'self',
  );
  const [note, setNote] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const noteRef = useRef<HTMLTextAreaElement | null>(null);

  const mutation = useMutation({
    mutationFn: async () => {
      const followUpAt = followUpDate
        ? Math.floor(new Date(`${followUpDate}T00:00:00`).getTime() / 1000)
        : 0;
      if (caseItem) {
        return apiFetch<{ ok: boolean }>(
          `/api/teacher/intervention-cases/${encodeURIComponent(caseItem.id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({
              status,
              note: note.trim(),
              intervention_type: interventionType,
              next_follow_up_at: followUpAt,
            }),
          },
        );
      }
      return postJson<{ ok: boolean }>('/api/teacher/intervention-cases', {
        student_id: studentId,
        risk_level: currentRisk && currentRisk !== 'normal' ? currentRisk : 'low',
        note: note.trim(),
        intervention_type: interventionType,
        next_follow_up_at: followUpAt,
      });
    },
    onSuccess: () => {
      toast({ title: caseItem ? '跟进记录已保存' : '已创建跟进单', variant: 'success' });
      setNote('');
      setFollowUpDate('');
      onSaved();
    },
    onError: (error: unknown) => {
      toast({
        title: error instanceof ApiError ? error.message : '保存失败，请稍后重试',
        variant: 'destructive',
      });
    },
  });

  return (
    <section className={styles.card}>
      <header className={styles.cardHead}>
        <h2 className={styles.cardTitle}>{caseItem ? '新增跟进记录' : '创建跟进单'}</h2>
      </header>
      <div className={styles.formGrid}>
        <label className={styles.formField}>
          <span>跟进状态</span>
          <select value={status} onChange={(event) => setStatus(event.target.value as InterventionStatus)}>
            {(Object.keys(CASE_STATUS_LABELS) as InterventionStatus[]).map((value) => (
              <option key={value} value={value}>{CASE_STATUS_LABELS[value]}</option>
            ))}
          </select>
        </label>
        <label className={styles.formField}>
          <span>干预类型</span>
          <select
            value={interventionType}
            onChange={(event) => setInterventionType(event.target.value as InterventionType)}
          >
            {(Object.keys(INTERVENTION_TYPE_LABELS) as InterventionType[]).map((value) => (
              <option key={value} value={value}>{INTERVENTION_TYPE_LABELS[value]}</option>
            ))}
          </select>
        </label>
        <label className={styles.formField}>
          <span>下次回访</span>
          <input type="date" value={followUpDate} onChange={(event) => setFollowUpDate(event.target.value)} />
        </label>
      </div>
      <div className={styles.formField}>
        <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          跟进备注
          {asrEnabled ? (
            <VoiceInputButton
              onText={(text) => {
                const el = noteRef.current;
                const { next, cursor } = insertAtSelection(
                  note, text, el?.selectionStart ?? null, el?.selectionEnd ?? null,
                );
                setNote(next);
                window.requestAnimationFrame(() => {
                  el?.focus();
                  el?.setSelectionRange(cursor, cursor);
                });
              }}
              title="语音转写跟进备注"
            />
          ) : null}
        </span>
        <textarea
          ref={noteRef}
          rows={4}
          value={note}
          placeholder="记录本次沟通情况、学生反馈与下一步计划"
          onChange={(event) => setNote(event.target.value)}
        />
      </div>
      <div className={styles.formActions}>
        <button
          type="button"
          className={styles.primaryBtn}
          disabled={mutation.isPending}
          onClick={() => {
            if (!note.trim()) {
              toast({ title: '请填写跟进备注', variant: 'destructive' });
              return;
            }
            mutation.mutate();
          }}
        >
          {mutation.isPending ? '保存中…' : '保存记录'}
        </button>
      </div>
    </section>
  );
}

function StudentFollowUpContent() {
  const params = useParams<{ studentId: string }>();
  const studentId = decodeURIComponent(params.studentId ?? '');
  const queryClient = useQueryClient();
  const configQuery = useConfig();

  const casesQuery = useQuery({
    queryKey: ['intervention-cases', studentId],
    queryFn: () => getJson<InterventionCasesResponse>(
      `/api/teacher/intervention-cases?student_id=${encodeURIComponent(studentId)}`,
    ),
  });
  const reportsQuery = useQuery({
    queryKey: ['student-reports', studentId],
    queryFn: () => getJson<ReportsResponse>(
      `/api/teacher/student/${encodeURIComponent(studentId)}/reports`,
    ),
  });

  const cases = useMemo(() => casesQuery.data?.cases ?? [], [casesQuery.data]);
  const reports = useMemo(() => reportsQuery.data?.reports ?? [], [reportsQuery.data]);
  const currentReport = reports[0];
  const activeCase = cases.find((item) => item.status !== 'closed') ?? cases[0];

  const { beforeReport, afterReport } = useMemo(() => {
    if (!reports.length) {
      return { beforeReport: undefined, afterReport: undefined };
    }
    if (!activeCase) {
      return {
        beforeReport: reports[reports.length - 1],
        afterReport: reports.length > 1 ? reports[0] : undefined,
      };
    }
    const before = reports
      .filter((report) => (report.created_at ?? 0) <= activeCase.created_at)
      .slice(-1)[0];
    const after = reports.find((report) => (report.created_at ?? 0) > activeCase.created_at);
    return { beforeReport: before, afterReport: after };
  }, [reports, activeCase]);

  const factorData: FactorCompareDatum[] = useMemo(() => {
    if (!beforeReport || !afterReport) {
      return [];
    }
    return Object.keys(beforeReport.factor_avgs ?? {})
      .map((name) => ({
        name,
        before: beforeReport.factor_avgs?.[name] ?? 0,
        after: afterReport.factor_avgs?.[name] ?? 0,
      }))
      .sort((a, b) => Math.abs(b.before - b.after) - Math.abs(a.before - a.after))
      .slice(0, 6);
  }, [beforeReport, afterReport]);

  const currentRisk = currentReport ? riskLevel(currentReport) : null;
  const studentName = reports[0]?.student_name ?? cases[0]?.student_name ?? '学生跟进';
  const className = reports[0]?.class ?? reports[0]?.student_class ?? cases[0]?.class ?? '';
  const forbidden = [casesQuery.error, reportsQuery.error].some(
    (error) => error instanceof ApiError && error.status === 403,
  );

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['intervention-cases', studentId] });
    queryClient.invalidateQueries({ queryKey: ['student-reports', studentId] });
  };

  return (
    <AppShell role="teacher" pageClassName={styles.page} hideHeadNav>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <BackButton fallbackHref="/teacher/follow-up" />
          <div>
            <h1 className={styles.title}>{studentName}</h1>
            <p className={styles.subtitle}>
              {className ? `${className} · ` : ''}
              当前风险 {currentRisk ? RISK_LABELS[currentRisk] : '—'}
            </p>
          </div>
        </div>
        <div className={styles.linkRow}>
          <Link href={`/teacher/intervention?student=${encodeURIComponent(studentId)}`}>
            查看原 AI 建议
          </Link>
          {currentReport?.id || currentReport?.report_id ? (
            <Link href={`/teacher/report/detail/${currentReport.id ?? currentReport.report_id}`}>
              查看测评报告
            </Link>
          ) : null}
        </div>
      </header>

      {forbidden ? (
        <div className={styles.error}>
          <AlertTriangle size={18} />
          <span>无权查看该学生数据</span>
        </div>
      ) : casesQuery.isLoading || reportsQuery.isLoading ? (
        <LoadingSkeleton />
      ) : casesQuery.isError || reportsQuery.isError ? (
        <div className={styles.error}>
          <AlertTriangle size={18} />
          <span>跟进数据加载失败，请稍后重试</span>
          <button type="button" onClick={refresh}>重新加载</button>
        </div>
      ) : (
        <div className={styles.detailGrid}>
          <div className={styles.detailColumn}>
            <section className={styles.card}>
              <header className={styles.cardHead}>
                <h2 className={styles.cardTitle}>多轮测评总分趋势</h2>
                <span className={styles.muted}>
                  复评状态：{afterReport ? '已完成复评' : '等待学生再次测评'}
                </span>
              </header>
              <ScoreTrend reports={reports} />
            </section>

            <FactorCompareChart data={factorData} />
          </div>

          <div className={styles.detailColumn}>
            <FollowUpForm
              key={activeCase?.id ?? 'new'}
              studentId={studentId}
              caseItem={activeCase}
              currentRisk={currentRisk}
              onSaved={refresh}
              asrEnabled={Boolean(configQuery.data?.asr_enabled)}
            />

            <section className={styles.card}>
              <header className={styles.cardHead}>
                <h2 className={styles.cardTitle}>跟进记录</h2>
              </header>
              {cases.length === 0 ? (
                <EmptyState
                  title="暂无跟进单"
                  description="在上方填写跟进备注即可为该学生创建第一张跟进单。"
                />
              ) : (
                <div className={styles.timeline}>
                  {cases.map((item) => (
                    <article key={item.id} className={styles.timelineItem}>
                      <span className={styles.timelineDot} />
                      <div className={styles.timelineBody}>
                        <header className={styles.timelineHead}>
                          <strong>{CASE_STATUS_LABELS[item.status]}</strong>
                          <span>{formatTimestamp(item.created_at)}</span>
                        </header>
                        <p>{item.note || '暂无备注'}</p>
                        <span className={styles.muted}>
                          {item.intervention_type
                            ? INTERVENTION_TYPE_LABELS[item.intervention_type]
                            : '未分类'}
                          {item.next_follow_up_at
                            ? ` · 下次回访 ${formatTimestamp(item.next_follow_up_at)}`
                            : ''}
                        </span>
                        {item.history.length > 0 ? (
                          <ul className={styles.historyList}>
                            {item.history.slice(-5).map((log, index) => (
                              <li key={`${item.id}-${index}`}>
                                <span>{formatTimestamp(log.at)}</span>
                                <em>{CASE_STATUS_LABELS[log.status]}</em>
                                {log.note ? <span>{log.note}</span> : null}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </AppShell>
  );
}

export default function StudentFollowUpPage() {
  return (
    <AuthGuard role="teacher">
      <StudentFollowUpContent />
    </AuthGuard>
  );
}
