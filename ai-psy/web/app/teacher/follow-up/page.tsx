'use client';

import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, RefreshCw, Search, Users, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

import { AppShell } from '@/components/business/app-shell';
import { AuthGuard } from '@/components/business/auth-guard';
import { BackButton } from '@/components/business/back-button';
import { EmptyState } from '@/components/business/empty-state';
import {
  FactorCompareChart, RiskFlowChart, TypeEffectChart,
} from '@/components/business/follow-up-charts';
import { LoadingSkeleton } from '@/components/business/loading-skeleton';
import { getJson } from '@/lib/api';
import {
  buildFactorCompare, buildRiskFlow, buildTypeEffect, CASE_STATUS_LABELS, computeKpis,
  EFFECT_LABELS, EFFECT_WEIGHT, effectRating, INTERVENTION_TYPE_LABELS, metricRisk,
  RISK_LABELS, scoreDelta, type EffectRating,
} from '@/lib/follow-up';
import { RISK_WEIGHT, type RiskLevel } from '@/lib/teacher-dashboard';
import type { FollowUpItem, FollowUpsResponse, InterventionStatus } from '@/lib/types';

import styles from './follow-up.module.css';

const STATE_KEY = 'follow-up-state:teacher-follow-up';
const ALL = '__all__';
const RANGE_OPTIONS = [
  { value: '7', label: '近 7 天' },
  { value: '30', label: '近 30 天' },
  { value: '90', label: '近 90 天' },
  { value: 'all', label: '全部时间' },
];

type SortKey = 'updated_at' | 'score' | 'effect' | 'risk';

interface SavedState {
  classFilter?: string;
  days?: string;
  dateFrom?: string;
  dateTo?: string;
  riskFilter?: string;
  statusFilter?: string;
  effectFilter?: string;
  sortKey?: SortKey;
  sortDesc?: boolean;
}

function readSavedState(): SavedState {
  if (typeof window === 'undefined') {
    return {};
  }
  try {
    return JSON.parse(sessionStorage.getItem(STATE_KEY) ?? '{}') as SavedState;
  } catch {
    return {};
  }
}

function startOfDay(value: string): number | null {
  if (!value) {
    return null;
  }
  const ts = Math.floor(new Date(`${value}T00:00:00`).getTime() / 1000);
  return Number.isFinite(ts) ? ts : null;
}

function endOfDay(value: string): number | null {
  if (!value) {
    return null;
  }
  const ts = Math.floor(new Date(`${value}T23:59:59`).getTime() / 1000);
  return Number.isFinite(ts) ? ts : null;
}

function formatPercent(value: number | null): string {
  return value == null ? '—' : `${Math.round(value * 100)}%`;
}

function riskWeight(item: FollowUpItem, which: 'baseline' | 'latest'): number {
  const level = metricRisk(which === 'baseline' ? item.baseline : item.latest);
  return level ? RISK_WEIGHT[level] : -1;
}

function KpiCard({
  label, value, unit, hint, tone,
}: {
  label: string;
  value: string;
  unit?: string;
  hint: string;
  tone: 'mint' | 'orange' | 'blue';
}) {
  return (
    <article className={`${styles.kpi} ${styles[`kpi_${tone}`]}`}>
      <span className={styles.kpiLabel}>{label}</span>
      <strong className={styles.kpiValue}>
        {value}
        {unit ? <em>{unit}</em> : null}
      </strong>
      <span className={styles.kpiHint}>{hint}</span>
    </article>
  );
}

function EffectChip({ rating }: { rating: EffectRating }) {
  const tone: Record<EffectRating, string> = {
    significant: styles.chipMint,
    mild: styles.chipMintSoft,
    none: styles.chipGray,
    worse: styles.chipOrange,
    unreviewed: styles.chipBlue,
  };
  return <span className={`${styles.chip} ${tone[rating]}`}>{EFFECT_LABELS[rating]}</span>;
}

function TeacherFollowUpContent() {
  const [saved] = useState(readSavedState);
  const [classFilter, setClassFilter] = useState(saved.classFilter ?? ALL);
  const [days, setDays] = useState(saved.days ?? 'all');
  const [dateFrom, setDateFrom] = useState(saved.dateFrom ?? '');
  const [dateTo, setDateTo] = useState(saved.dateTo ?? '');
  const [riskFilter, setRiskFilter] = useState(saved.riskFilter ?? ALL);
  const [statusFilter, setStatusFilter] = useState(saved.statusFilter ?? ALL);
  const [effectFilter, setEffectFilter] = useState(saved.effectFilter ?? ALL);
  const [sortKey, setSortKey] = useState<SortKey>(saved.sortKey ?? 'updated_at');
  const [sortDesc, setSortDesc] = useState(saved.sortDesc ?? true);
  const [studentKeyword, setStudentKeyword] = useState('');
  const [now] = useState(() => Math.floor(Date.now() / 1000));

  const classesQuery = useQuery({
    queryKey: ['teacher-classes'],
    queryFn: async () => {
      const data = await getJson<{ classes?: string[] }>('/api/teacher/classes');
      return data.classes ?? [];
    },
    staleTime: 60_000,
  });

  const timeRange = useMemo(() => {
    const from = startOfDay(dateFrom);
    const to = endOfDay(dateTo);
    if (from || to) {
      return { from, to };
    }
    if (days !== 'all') {
      return { from: now - Number(days) * 86400, to: null };
    }
    return { from: null, to: null };
  }, [dateFrom, dateTo, days, now]);

  const query = useQuery({
    queryKey: [
      'teacher-follow-ups', classFilter, statusFilter, timeRange.from, timeRange.to,
    ],
    queryFn: () => {
      const params = new URLSearchParams();
      if (classFilter !== ALL) {
        params.set('class', classFilter);
      }
      if (statusFilter !== ALL) {
        params.set('status', statusFilter);
      }
      if (timeRange.from) {
        params.set('from', String(timeRange.from));
      }
      if (timeRange.to) {
        params.set('to', String(timeRange.to));
      }
      const suffix = params.toString();
      return getJson<FollowUpsResponse>(`/api/teacher/follow-ups${suffix ? `?${suffix}` : ''}`);
    },
    staleTime: 15_000,
  });

  useEffect(() => {
    sessionStorage.setItem(STATE_KEY, JSON.stringify({
      classFilter, days, dateFrom, dateTo, riskFilter, statusFilter, effectFilter,
      sortKey, sortDesc,
    }));
  }, [
    classFilter, days, dateFrom, dateTo, riskFilter, statusFilter, effectFilter,
    sortKey, sortDesc,
  ]);

  const items = useMemo(() => query.data?.items ?? [], [query.data]);
  const filtered = useMemo(() => items.filter((item) => {
    if (riskFilter !== ALL && metricRisk(item.baseline) !== riskFilter) {
      return false;
    }
    if (effectFilter !== ALL && effectRating(item) !== effectFilter) {
      return false;
    }
    return true;
  }), [items, riskFilter, effectFilter]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    list.sort((a, b) => {
      let diff = 0;
      if (sortKey === 'score') {
        diff = (scoreDelta(a) ?? 0) - (scoreDelta(b) ?? 0);
      } else if (sortKey === 'effect') {
        diff = EFFECT_WEIGHT[effectRating(a)] - EFFECT_WEIGHT[effectRating(b)];
      } else if (sortKey === 'risk') {
        diff = riskWeight(a, 'latest') - riskWeight(b, 'latest');
      } else {
        diff = a.updated_at - b.updated_at;
      }
      return sortDesc ? -diff : diff;
    });
    return list;
  }, [filtered, sortKey, sortDesc]);

  // 学生搜索仅过滤列表本身，不影响上方 KPI 与图表统计口径
  const visibleStudents = useMemo(() => {
    const keyword = studentKeyword.trim().toLowerCase();
    if (!keyword) {
      return sorted;
    }
    return sorted.filter((item) => (
      item.student_name.toLowerCase().includes(keyword)
      || item.student_id.toLowerCase().includes(keyword)
      || (item.class || '').toLowerCase().includes(keyword)
    ));
  }, [sorted, studentKeyword]);

  const kpis = useMemo(() => computeKpis(filtered), [filtered]);
  const factorData = useMemo(() => buildFactorCompare(filtered), [filtered]);
  const flowData = useMemo(() => buildRiskFlow(filtered), [filtered]);
  const typeData = useMemo(() => buildTypeEffect(filtered), [filtered]);

  const changeSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDesc((value) => !value);
      return;
    }
    setSortKey(key);
    setSortDesc(true);
  };

  return (
    <AppShell role="teacher" pageClassName={styles.page} hideHeadNav>
      <header className={styles.header}>
        <div className={styles.titleRow}>
          <BackButton fallbackHref="/profile" />
          <div>
            <h1 className={styles.title}>教师跟进</h1>
            <p className={styles.subtitle}>追踪 AI 干预建议的落地效果，形成筛查、干预、复盘闭环</p>
          </div>
        </div>
        <button
          type="button"
          className={styles.refresh}
          onClick={() => query.refetch()}
          disabled={query.isFetching}
        >
          <RefreshCw size={14} className={query.isFetching ? styles.spin : undefined} />
          刷新
        </button>
      </header>

      <section className={styles.filters}>
        <label className={styles.field}>
          <span>班级</span>
          <select
            value={classFilter}
            onChange={(event) => { setClassFilter(event.target.value); }}
          >
            <option value={ALL}>全部班级</option>
            {(classesQuery.data ?? []).map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          <span>时间范围</span>
          <select
            value={days}
            onChange={(event) => { setDays(event.target.value); setDateFrom(''); setDateTo(''); }}
          >
            {RANGE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          <span>起始日期</span>
          <input
            type="date"
            value={dateFrom}
            onChange={(event) => { setDateFrom(event.target.value); }}
          />
        </label>
        <label className={styles.field}>
          <span>截止日期</span>
          <input
            type="date"
            value={dateTo}
            onChange={(event) => { setDateTo(event.target.value); }}
          />
        </label>
        <label className={styles.field}>
          <span>原风险等级</span>
          <select
            value={riskFilter}
            onChange={(event) => { setRiskFilter(event.target.value); }}
          >
            <option value={ALL}>全部</option>
            {(['high', 'medium', 'low'] as RiskLevel[]).map((level) => (
              <option key={level} value={level}>{RISK_LABELS[level]}</option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          <span>跟进状态</span>
          <select
            value={statusFilter}
            onChange={(event) => { setStatusFilter(event.target.value); }}
          >
            <option value={ALL}>全部</option>
            {(Object.keys(CASE_STATUS_LABELS) as InterventionStatus[]).map((status) => (
              <option key={status} value={status}>{CASE_STATUS_LABELS[status]}</option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          <span>效果评级</span>
          <select
            value={effectFilter}
            onChange={(event) => { setEffectFilter(event.target.value); }}
          >
            <option value={ALL}>全部</option>
            {(Object.keys(EFFECT_LABELS) as EffectRating[]).map((rating) => (
              <option key={rating} value={rating}>{EFFECT_LABELS[rating]}</option>
            ))}
          </select>
        </label>
      </section>

      {query.isLoading ? (
        <LoadingSkeleton />
      ) : query.isError ? (
        <div className={styles.error}>
          <AlertTriangle size={18} />
          <span>跟进数据加载失败，请稍后重试</span>
          <button type="button" onClick={() => query.refetch()}>重新加载</button>
        </div>
      ) : (
        <>
          <section className={styles.kpis}>
            <KpiCard
              label="已跟进学生" value={String(kpis.followedStudents)} unit="人"
              hint="当前筛选范围内去重学生数" tone="blue"
            />
            <KpiCard
              label="跟进处置率" value={formatPercent(kpis.handledRate)}
              hint="已联系 / 已转介 / 已结案占比" tone="mint"
            />
            <KpiCard
              label="风险降级率" value={formatPercent(kpis.downgradeRate)}
              hint="有复评学生中风险等级下降占比" tone="mint"
            />
            <KpiCard
              label="平均总分改善" value={kpis.avgImprovement == null ? '—' : `${kpis.avgImprovement >= 0 ? '+' : ''}${kpis.avgImprovement.toFixed(1)}`}
              unit="分" hint="仅统计有复评的跟进单" tone="blue"
            />
            <KpiCard
              label="复评完成率" value={formatPercent(kpis.reviewRate)}
              hint="跟进后完成再次测评的占比" tone="blue"
            />
            <KpiCard
              label="持续高危占比" value={formatPercent(kpis.persistentHighRate)}
              hint="干预前后均为高危的学生占比" tone="orange"
            />
          </section>

          <section className={styles.charts}>
            <FactorCompareChart data={factorData} />
            <RiskFlowChart data={flowData} />
            <TypeEffectChart data={typeData} />
          </section>

          {sorted.length === 0 ? (
            <EmptyState
              icon={<Users size={22} />}
              title="暂无跟进记录"
              description="可从班级报告的高危学生发起跟进，或调整上方筛选条件后再试。"
            />
          ) : (
            <section className={styles.tableCard}>
              <div className={styles.tableToolbar}>
                <span className={styles.tableTitle}>
                  学生跟进列表
                  <em>共 {visibleStudents.length} 人</em>
                </span>
                <div className={styles.tableSearch}>
                  <Search size={14} />
                  <input
                    type="text"
                    value={studentKeyword}
                    onChange={(event) => setStudentKeyword(event.target.value)}
                    placeholder="搜索学生姓名 / 学号 / 班级"
                    aria-label="搜索学生"
                  />
                  {studentKeyword ? (
                    <button
                      type="button"
                      aria-label="清空搜索"
                      onClick={() => setStudentKeyword('')}
                    >
                      <X size={14} />
                    </button>
                  ) : null}
                </div>
              </div>
              {visibleStudents.length === 0 ? (
                <div className={styles.tableEmpty}>
                  未找到匹配的学生，请调整关键词后重试。
                </div>
              ) : (
                <>
                  <div className={`${styles.tableWrap} ${styles.tableScroll}`}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>学生姓名</th>
                          <th>班级</th>
                          <th>原风险等级</th>
                          <th>当前风险等级</th>
                          <th>建议类型</th>
                          <th>跟进状态</th>
                          <th>
                            <button type="button" onClick={() => changeSort('score')}>
                              总分变化
                            </button>
                          </th>
                          <th>
                            <button type="button" onClick={() => changeSort('effect')}>
                              效果评级
                            </button>
                          </th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleStudents.map((item) => {
                          const before = metricRisk(item.baseline);
                          const after = metricRisk(item.latest);
                          const delta = scoreDelta(item);
                          const deltaClass = delta == null
                            ? styles.deltaFlat
                            : delta < 0 ? styles.deltaDown : delta > 0 ? styles.deltaUp : styles.deltaFlat;
                          return (
                            <tr key={item.id}>
                              <td>
                                <Link href={`/teacher/follow-up/${encodeURIComponent(item.student_id)}`}>
                                  {item.student_name}
                                </Link>
                              </td>
                              <td>{item.class}</td>
                              <td>{before ? RISK_LABELS[before] : '—'}</td>
                              <td>{after ? RISK_LABELS[after] : '—'}</td>
                              <td>
                                {item.intervention_type
                                  ? INTERVENTION_TYPE_LABELS[item.intervention_type]
                                  : '未分类'}
                              </td>
                              <td>
                                <span className={`${styles.chip} ${styles.chipBlue}`}>
                                  {CASE_STATUS_LABELS[item.status]}
                                </span>
                              </td>
                              <td>
                                <span className={deltaClass}>
                                  {delta == null ? '—' : `${delta > 0 ? '+' : ''}${delta}`}
                                </span>
                              </td>
                              <td><EffectChip rating={effectRating(item)} /></td>
                              <td className={styles.actions}>
                                <Link href={`/teacher/follow-up/${encodeURIComponent(item.student_id)}`}>
                                  查看详情
                                </Link>
                                <Link href={`/teacher/intervention?student=${encodeURIComponent(item.student_id)}`}>
                                  原AI建议
                                </Link>
                                <Link href={`/teacher/follow-up/${encodeURIComponent(item.student_id)}`}>
                                  新增记录
                                </Link>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <footer className={styles.pager}>
                    <span>共 {visibleStudents.length} 条 · 每屏约 15 人，可上下滑动查看</span>
                  </footer>
                </>
              )}
            </section>
          )}
        </>
      )}
    </AppShell>
  );
}

export default function TeacherFollowUpPage() {
  return (
    <AuthGuard role="teacher">
      <TeacherFollowUpContent />
    </AuthGuard>
  );
}
