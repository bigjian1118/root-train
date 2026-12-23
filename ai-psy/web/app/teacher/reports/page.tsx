'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, RefreshCw, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import { AppShell } from '@/components/business/app-shell';
import { AuthGuard } from '@/components/business/auth-guard';
import { BackButton } from '@/components/business/back-button';
import {
  ClassBriefingDialog, ClassDashboard, UnmeasuredDialog,
} from '@/components/business/class-dashboard';
import { PicIcon } from '@/components/business/pic-icon';
import { useScrollRestore } from '@/components/business/detail-page-shell';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { ApiError, getJson, postJson } from '@/lib/api';
import {
  RISK_WEIGHT, buildDashboardModel, riskLevel, scenarioName,
} from '@/lib/teacher-dashboard';
import type {
  AppointmentsResponse, ClassBriefingResponse, ClassBriefingStats,
  DashboardStatsResponse, RemindUnmeasuredResponse, TeacherCompositesResponse,
  TextReportSummary, UnmeasuredResponse,
} from '@/lib/types';

import styles from './reports.module.css';

const ALL_CLASSES = '';

// 统计天数下拉选项（旧版 daySelect：默认近 7 天，0 表示全部）。
const DAY_OPTIONS = [
  { value: '7', label: '近 7 天' },
  { value: '14', label: '近 14 天' },
  { value: '30', label: '近 30 天' },
  { value: '0', label: '全部' },
];

const SECONDS_PER_DAY = 86400;

// AI 综合报告生成中的状态轮询间隔
const LIST_POLL_MS = 8000;

/** 后端列表/详情存在数组与 {reports}/{classes} 两种形态，统一取数组。 */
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

/** 每位学生只保留最新一条报告，用于列表展示与统计。 */
function latestPerStudent(reports: TextReportSummary[]): TextReportSummary[] {
  const best = new Map<string, TextReportSummary>();
  reports.forEach((report) => {
    const key = report.student_id || `${report.student_name}|${report.class ?? ''}`;
    const previous = best.get(key);
    if (!previous || (report.created_at ?? 0) >= (previous.created_at ?? 0)) {
      best.set(key, report);
    }
  });
  return Array.from(best.values()).sort((a, b) => {
    const riskDiff = RISK_WEIGHT[riskLevel(b)] - RISK_WEIGHT[riskLevel(a)];
    if (riskDiff !== 0) {
      return riskDiff;
    }
    return (b.created_at ?? 0) - (a.created_at ?? 0);
  });
}

/** 按所选天数过滤（0 表示全部），口径同旧版 byDays。 */
function filterByDays(list: TextReportSummary[], days: string): TextReportSummary[] {
  const num = parseInt(days, 10);
  if (!num) {
    return list;
  }
  const since = Date.now() / 1000 - num * SECONDS_PER_DAY;
  return list.filter((report) => (report.created_at ?? 0) >= since);
}

/** 本地日期键（YYYY-MM-DD），与预约接口的 date 字段口径一致。 */
function localDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 按起止日期过滤（可空；含止日 23:59:59），口径同旧版 byDateRange。 */
function filterByDateRange(
  list: TextReportSummary[],
  dateFrom: string,
  dateTo: string,
): TextReportSummary[] {
  const from = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() / 1000 : null;
  const to = dateTo ? new Date(`${dateTo}T23:59:59`).getTime() / 1000 : null;
  return list.filter((report) => {
    const ts = report.created_at ?? 0;
    if (from != null && ts < from) {
      return false;
    }
    if (to != null && ts > to) {
      return false;
    }
    return true;
  });
}

// 列表状态持久化键：跳详情页返回后恢复筛选条件与滚动位置。
const LIST_STATE_KEY = 'list-state:teacher-reports';

function TeacherReportsContent() {
  const router = useRouter();
  const [savedState] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem(LIST_STATE_KEY) ?? '{}') as {
        classFilter?: string;
        keyword?: string;
        days?: string;
        dateFrom?: string;
        dateTo?: string;
      };
    } catch {
      return {};
    }
  });
  const [classFilter, setClassFilter] = useState(savedState.classFilter ?? ALL_CLASSES);
  const [keyword, setKeyword] = useState(savedState.keyword ?? '');
  const [days, setDays] = useState(savedState.days ?? '7');
  const [dateFrom, setDateFrom] = useState(savedState.dateFrom ?? '');
  const [dateTo, setDateTo] = useState(savedState.dateTo ?? '');
  const [unmeasuredOpen, setUnmeasuredOpen] = useState(false);
  const [briefingOpen, setBriefingOpen] = useState(false);
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [briefingError, setBriefingError] = useState<string | null>(null);
  const [briefingData, setBriefingData] = useState<ClassBriefingResponse | null>(null);
  const [reminding, setReminding] = useState(false);
  const queryClient = useQueryClient();
  const { toast } = useToast();

  useEffect(() => {
    sessionStorage.setItem(
      LIST_STATE_KEY,
      JSON.stringify({ classFilter, keyword, days, dateFrom, dateTo }),
    );
  }, [classFilter, keyword, days, dateFrom, dateTo]);
  useScrollRestore('scroll:teacher-reports');

  const classesQuery = useQuery({
    queryKey: ['teacher', 'classes'],
    queryFn: async () =>
      pickArray<string>(await getJson<unknown>('/api/teacher/classes'), 'classes'),
  });

  const reportsQuery = useQuery({
    queryKey: ['teacher', 'reports', classFilter],
    queryFn: async () => {
      const query = classFilter ? `?class=${encodeURIComponent(classFilter)}` : '';
      return pickArray<TextReportSummary>(
        await getJson<unknown>(`/api/teacher/reports${query}`),
        'reports',
      );
    },
  });

  const classes = classesQuery.data ?? [];
  const allReports = reportsQuery.data ?? [];

  // 概览大屏补充数据：应测人数 + 视频通道聚合
  const dashQuery = useQuery({
    queryKey: ['teacher', 'dashboard-stats', classFilter, days],
    queryFn: () => getJson<DashboardStatsResponse>(
      `/api/teacher/dashboard-stats?class=${encodeURIComponent(classFilter)}&days=${encodeURIComponent(days)}`,
    ),
  });

  // 未测名单按需加载：只有打开弹窗才请求，避免首屏多打一个接口
  const unmeasuredQuery = useQuery({
    queryKey: ['teacher', 'unmeasured', classFilter],
    queryFn: () => getJson<UnmeasuredResponse>(
      `/api/teacher/unmeasured${classFilter ? `?class=${encodeURIComponent(classFilter)}` : ''}`,
    ),
    enabled: unmeasuredOpen,
  });

  // AI 综合报告：与班级筛选联动；生成中的报告继续轮询，完成后自动出现状态
  const compositesQuery = useQuery({
    queryKey: ['teacher', 'ai-composites', classFilter],
    queryFn: () => getJson<TeacherCompositesResponse>(
      `/api/teacher/ai/composites${classFilter ? `?class=${encodeURIComponent(classFilter)}` : ''}`,
    ),
    refetchOnMount: 'always',
    refetchInterval: (query) => (
      (query.state.data?.reports ?? []).some((item) => item.status === 'processing')
        ? LIST_POLL_MS
        : false
    ),
  });

  // 今日预约：复用现有预约接口，只统计今日未完成/未取消/未驳回的预约
  const appointmentsQuery = useQuery({
    queryKey: ['teacher', 'appointments'],
    queryFn: () => getJson<AppointmentsResponse>('/api/teacher/appointments'),
  });
  const todayAppointments = useMemo(() => {
    const today = localDateKey();
    return (appointmentsQuery.data?.appointments ?? []).filter(
      (item) => item.date === today
        && item.status !== 'cancelled'
        && item.status !== 'done'
        && item.status !== 'rejected',
    ).length;
  }, [appointmentsQuery.data]);

  // 天数 + 起止日期 + 关键字联合筛选，统计/图表/列表全部联动（旧版 applyFilter 口径）。
  const filteredReports = useMemo(() => {
    const keywordLower = keyword.trim().toLowerCase();
    const list = filterByDateRange(filterByDays(allReports, days), dateFrom, dateTo);
    if (!keywordLower) {
      return list;
    }
    return list.filter(
      (report) =>
        report.student_name.toLowerCase().includes(keywordLower) ||
        report.student_id.toLowerCase().includes(keywordLower) ||
        scenarioName(report.scenario).toLowerCase().includes(keywordLower),
    );
  }, [allReports, days, dateFrom, dateTo, keyword]);

  const latestReports = useMemo(() => latestPerStudent(filteredReports), [filteredReports]);

  const dashboardModel = useMemo(
    () => buildDashboardModel(latestReports, dashQuery.data ?? null, {
      todayAppointments,
      // 本周新增按提交次数统计，且不受日期/关键字筛选影响（只跟随班级）
      rawReports: allReports,
      // 较上次对比需要完整历史，避免日期筛选后对上错误的报告
      allReports,
    }),
    [latestReports, dashQuery.data, todayAppointments, allReports],
  );

  // 班级简报沿用当前工作台的筛选口径，保证数字与图表一致
  const briefingRange = useMemo(() => {
    if (dateFrom || dateTo) {
      return `${dateFrom || '最早'} 至 ${dateTo || '今天'}`;
    }
    return DAY_OPTIONS.find((option) => option.value === days)?.label ?? '当前范围';
  }, [dateFrom, dateTo, days]);

  const generateBriefing = async () => {
    setBriefingLoading(true);
    setBriefingError(null);
    try {
      const kpi = dashboardModel.kpi;
      const stats: ClassBriefingStats = {
        total_students: kpi.totalStudents,
        tested: kpi.tested,
        text_pct: kpi.textPct,
        high: kpi.high,
        medium: kpi.medium,
        low: kpi.low,
        normal: kpi.normal,
        video_done: kpi.videoDone,
        video_pct: kpi.videoPct,
        new_high: kpi.newHigh,
        downgraded: kpi.downgraded,
        high_delta: kpi.highDelta,
      };
      const data = await postJson<ClassBriefingResponse>('/api/teacher/class-briefing', {
        class: classFilter,
        range_label: briefingRange,
        stats,
        top_factors: dashboardModel.factorRank.slice(0, 3).map((row) => ({
          name: row.name,
          avg: row.avg,
          over: row.over,
        })),
      });
      setBriefingData(data);
    } catch {
      setBriefingData(null);
      setBriefingError('班级简报生成失败，请稍后重试。');
    } finally {
      setBriefingLoading(false);
    }
  };

  const openBriefing = () => {
    setBriefingOpen(true);
    setBriefingData(null);
    void generateBriefing();
  };

  // 未测提醒：成功后刷新名单，让“24h 内已提醒”状态立即生效
  const remindUnmeasured = async (studentIds: string[]): Promise<boolean> => {
    setReminding(true);
    try {
      const data = await postJson<RemindUnmeasuredResponse>(
        '/api/teacher/unmeasured/remind',
        { class: classFilter, student_ids: studentIds },
      );
      toast({
        title: `已提醒 ${data.sent} 人`,
        description: data.skipped ? `${data.skipped} 人近期已提醒，已自动跳过` : undefined,
        variant: 'success',
      });
      await queryClient.invalidateQueries({ queryKey: ['teacher', 'unmeasured', classFilter] });
      return true;
    } catch (error) {
      toast({
        title: '提醒发送失败',
        description: error instanceof ApiError ? error.message : '请稍后重试',
        variant: 'destructive',
      });
      return false;
    } finally {
      setReminding(false);
    }
  };

  // 高危报告标记"已通知班主任"：成功后乐观更新列表缓存，两 Tab 状态同步
  const notifyReport = async (reportId: string) => {
    try {
      await postJson<{ ok: boolean }>(`/api/teacher/report/${encodeURIComponent(reportId)}/notify`);
      queryClient.setQueryData<TextReportSummary[]>(
        ['teacher', 'reports', classFilter],
        (old) => (old ?? []).map((report) => (
          (report.id ?? report.report_id) === reportId
            ? { ...report, notify_status: 'notified' }
            : report
        )),
      );
    } catch {
      // 通知失败保持按钮可重试，不弹全局错误打断大屏浏览
    }
  };

  const classLabel = classFilter || (classes.length ? `全部班级（${classes.length}）` : '全部班级');

  const loadError = classesQuery.isError || reportsQuery.isError;

  return (
    <AppShell
      role="teacher"
      pageClassName={styles.page}
      hideHeadNav
    >
      {/* 顶部通栏：品牌 + 筛选区 */}
      <header className={styles.topbar}>
        {/* 路由级返回入口：无历史时回退到教师个人中心；「返回首页」保留原 head-nav 能力 */}
        <div className={styles.topbarNav}>
          <BackButton fallbackHref="/profile" />
          <Link href="/" className="ui-back-link">
            返回首页
          </Link>
        </div>
        <div className={styles.brand}>
          <div className={styles.brandMark}>
            <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 1 0-7.8 7.8l8.8 8.6 8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" />
              <path d="M3.5 12h4l1.6-3 2.4 6 1.8-3h5.2" />
            </svg>
          </div>
          <div>
            <div className={styles.brandTitle}>心理健康测评数据工作台</div>
            <div className={styles.brandSub}>校园心理普查 · 教师端 · {classLabel}</div>
          </div>
        </div>

        <div className={styles.filters}>
          <label className={styles.filter}>
            <PicIcon name="data_calendar" size={14} color="#9aaec2" />
            统计天数
            <select
              className={styles.control}
              value={days}
              onChange={(event) => setDays(event.target.value)}
              aria-label="统计天数"
            >
              {DAY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <label className={styles.filter}>
            起
            <input
              type="date"
              className={`${styles.control} ${styles.dateControl}`}
              value={dateFrom}
              onChange={(event) => setDateFrom(event.target.value)}
              aria-label="起始日期"
            />
          </label>

          <label className={styles.filter}>
            止
            <input
              type="date"
              className={`${styles.control} ${styles.dateControl}`}
              value={dateTo}
              onChange={(event) => setDateTo(event.target.value)}
              aria-label="截止日期"
            />
          </label>

          <label className={styles.filter}>
            <PicIcon name="data_grid" size={14} color="#9aaec2" />
            <select
              className={styles.control}
              value={classFilter}
              onChange={(event) => setClassFilter(event.target.value)}
              aria-label="选择班级"
            >
              <option value={ALL_CLASSES}>全部绑定班级</option>
              {classes.map((className) => (
                <option key={className} value={className}>
                  {className}
                </option>
              ))}
            </select>
          </label>

          <label className={styles.search}>
            <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6" />
              <path d="m15 15 4.5 4.5" />
            </svg>
            <input
              className={styles.searchInput}
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="搜索学生姓名 / 场景…"
            />
          </label>

          <span className={styles.count}>报告总数 <b>{filteredReports.length}</b> 份</span>

          <Link href="/teacher/follow-up" className={styles.briefingBtn}>
            🌱 教师跟进
          </Link>

          <button
            type="button"
            className={styles.briefingBtn}
            onClick={openBriefing}
            disabled={briefingLoading}
          >
            <Sparkles className={styles.icon} />
            AI 班级简报
          </button>
        </div>
      </header>

      {/* 报告列表已并入概览：学生明细表位于概览中栏，筛选口径保持一致 */}
      {loadError ? (
        <Alert variant="destructive" className={styles.alert}>
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="flex items-center justify-between gap-3">
            {classesQuery.isError ? '班级列表' : '测评报告'}加载失败，请稍后重试。
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void classesQuery.refetch();
                void reportsQuery.refetch();
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重试
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <ClassDashboard
        model={dashboardModel}
        latest={latestReports}
        reportTotal={filteredReports.length}
        composites={compositesQuery.data?.reports ?? []}
        activeClass={classFilter === ALL_CLASSES ? null : classFilter}
        onClassSelect={(name) => setClassFilter((current) => (current === name ? ALL_CLASSES : name))}
        onShowUnmeasured={() => setUnmeasuredOpen(true)}
        onViewReport={(id) => router.push(`/teacher/report/detail/${encodeURIComponent(id)}`)}
        onNotify={(id) => void notifyReport(id)}
        onViewComposite={(id) => router.push(`/teacher/report/detail/${encodeURIComponent(id)}`)}
      />

      <UnmeasuredDialog
        open={unmeasuredOpen}
        loading={unmeasuredQuery.isLoading}
        error={unmeasuredQuery.isError ? '未测名单加载失败，请稍后重试。' : null}
        students={unmeasuredQuery.data?.students ?? []}
        studentTotal={unmeasuredQuery.data?.student_total ?? 0}
        tested={unmeasuredQuery.data?.tested ?? 0}
        classLabel={classFilter === ALL_CLASSES ? null : classFilter}
        onClose={() => setUnmeasuredOpen(false)}
        onRetry={() => void unmeasuredQuery.refetch()}
        reminding={reminding}
        onRemind={remindUnmeasured}
      />

      <ClassBriefingDialog
        open={briefingOpen}
        loading={briefingLoading}
        error={briefingError}
        data={briefingData}
        onClose={() => setBriefingOpen(false)}
        onRetry={() => void generateBriefing()}
      />
    </AppShell>
  );
}

export default function TeacherReportsPage() {
  return (
    <AuthGuard role="teacher">
      <TeacherReportsContent />
    </AuthGuard>
  );
}
