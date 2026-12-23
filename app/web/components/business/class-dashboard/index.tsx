'use client';

/**
 * 教师端「班级测评概览」浅色工作台。
 * 纯展示组件：聚合计算在 lib/teacher-dashboard.ts，数据获取在 reports 页面。
 */
import Link from 'next/link';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

import { PicIcon, type PicIconName } from '@/components/business/pic-icon';
import { csvDateStamp, downloadCsv } from '@/lib/csv';
import type { DashboardModel } from '@/lib/teacher-dashboard';
import { isCrisis, riskLevel, scenarioName } from '@/lib/teacher-dashboard';
import type { TeacherCompositeItem, TextReportSummary } from '@/lib/types';
import { formatTimestamp } from '@/lib/utils';

import styles from './class-dashboard.module.css';
import { ScoreHistogram, SingleBarChart } from './charts';
import { FactorCompareChart } from './factor-compare-chart';
import { FactorRankChart } from './factor-rank-chart';

export { UnmeasuredDialog } from './unmeasured-dialog';
export { ClassBriefingDialog } from './class-briefing-dialog';

const LEVEL_LABEL = {
  high: '高危', medium: '中危', low: '低危', normal: '正常',
} as const;

// 四级风险统一配色：环形图、图例、分数文字共用
const LEVEL_COLOR = {
  high: '#EEA27B', medium: '#E8C872', low: '#6AA9E0', normal: '#88D0B0',
} as const;

// 高危名单自动滚动：约 30px/秒，悬停/滚轮/按下后暂停 3 秒
const RISK_AUTO_SCROLL_SPEED = 0.5;
const RISK_AUTO_SCROLL_PAUSE_MS = 3000;
// 底部两张班级图最多展示的班级数
const RANK_LIMIT = 5;

// 下钻筛选：只作用于中部明细表，不影响 KPI、图表与风险名单
type LevelFilter = 'high' | 'medium' | 'low';

// 下钻条件持久化：从详情页返回工作台后恢复等级/因子筛选
const DRILL_STATE_KEY = 'drill-state:teacher-reports';

function readDrillState(): { levelFilter: LevelFilter | null; factorFilter: string | null } {
  if (typeof window === 'undefined') {
    return { levelFilter: null, factorFilter: null };
  }
  try {
    const parsed = JSON.parse(sessionStorage.getItem(DRILL_STATE_KEY) ?? '{}') as {
      levelFilter?: LevelFilter | null;
      factorFilter?: string | null;
    };
    return {
      levelFilter: parsed.levelFilter ?? null,
      factorFilter: parsed.factorFilter ?? null,
    };
  } catch {
    return { levelFilter: null, factorFilter: null };
  }
}

type IconName =
  | 'chart' | 'grid' | 'clipboard' | 'rank' | 'bell' | 'users' | 'checkUsers'
  | 'file' | 'video' | 'alert' | 'warning' | 'shield' | 'calendar' | 'trend' | 'pie';

// 线性图标：统一 24 栅格、圆角描边，避免 emoji 与图片依赖
const ICON_PATHS: Record<IconName, ReactNode> = {
  chart: (
    <>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </>
  ),
  grid: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.4" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.4" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.4" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.4" />
    </>
  ),
  clipboard: (
    <>
      <rect x="5" y="4.5" width="14" height="16.5" rx="2" />
      <path d="M9 4.5V3h6v1.5M9 10h6M9 14h6" />
    </>
  ),
  rank: (
    <>
      <path d="M4 5h10M4 12h7M4 19h4" />
      <path d="m17 14 3-3 1 1-3 3-1.5.3z" />
    </>
  ),
  bell: (
    <>
      <path d="M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 2h-15z" />
      <path d="M10 20.5a2 2 0 0 0 4 0" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19.5c0-3 2.5-5.2 5.5-5.2s5.5 2.2 5.5 5.2" />
      <path d="M16 5.4a3.2 3.2 0 0 1 0 6.2" />
      <path d="M17.5 14.8c2 .6 3.5 2.4 3.5 4.7" />
    </>
  ),
  checkUsers: (
    <>
      <circle cx="10" cy="8" r="3.2" />
      <path d="M4 19.5c0-3 2.7-5.2 6-5.2 1 0 1.9.2 2.7.6" />
      <path d="m15.5 17.5 1.8 1.8 3.2-3.6" />
    </>
  ),
  file: (
    <>
      <path d="M6 3.5h7l5 5v12H6z" />
      <path d="M13 3.5v5h5" />
      <path d="M9 13h6M9 16.5h6" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="6" width="12" height="12" rx="2.5" />
      <path d="m15 10 5-2.5v9L15 14" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3.5 21 19.5H3z" />
      <path d="M12 9v4.5" />
      <circle cx="12" cy="16.8" r="0.6" fill="currentColor" stroke="none" />
    </>
  ),
  warning: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v5" />
      <circle cx="12" cy="16.3" r="0.6" fill="currentColor" stroke="none" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3 20 6v5.5c0 4.4-3.2 8.2-8 9.5-4.8-1.3-8-5.1-8-9.5V6z" />
      <path d="M9 12.2l2 2 4-4" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.5" y="5.5" width="17" height="15" rx="2.2" />
      <path d="M3.5 10h17M8 3.5v4M16 3.5v4" />
    </>
  ),
  trend: (
    <>
      <path d="m3 17 5-5 4 4 8-9" />
      <path d="M15 7h5v5" />
    </>
  ),
  pie: (
    <>
      <path d="M12 3a9 9 0 1 0 9 9h-9z" />
      <path d="M15 3.5A9 9 0 0 1 20.5 9H15z" />
    </>
  ),
};

// 已提供本地图标的映射；alert 暂未提供，继续使用内置 SVG
const PIC_ICONS: Partial<Record<IconName, PicIconName>> = {
  bell: 'data_bell',
  calendar: 'data_calendar',
  chart: 'data_chart',
  checkUsers: 'data_check_users',
  clipboard: 'data_clipboard',
  file: 'file_text',
  grid: 'data_grid',
  pie: 'data_pie',
  rank: 'data_rank',
  shield: 'data_shield',
  trend: 'data_trend',
  users: 'data_users',
  video: 'report_video',
  warning: 'data_warning',
};

function Icon({ name }: { name: IconName }) {
  const picName = PIC_ICONS[name];
  if (picName) {
    return <PicIcon name={picName} className={styles.icon} />;
  }
  return (
    <svg
      className={styles.icon}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

function Card({
  title,
  icon,
  hint,
  actions,
  children,
  style,
}: {
  title: string;
  icon: IconName;
  hint?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  style?: CSSProperties;
}) {
  return (
    <section className={styles.card} style={style}>
      <div className={styles.cardHead}>
        <Icon name={icon} />
        <span className={styles.cardTitle}>{title}</span>
        <div className={styles.cardTools}>
          {hint ? <span className={styles.cardHint}>{hint}</span> : null}
          {actions}
        </div>
      </div>
      {children}
    </section>
  );
}

function Pill({ level }: { level: keyof typeof LEVEL_LABEL }) {
  return <span className={`${styles.pill} ${styles[level]}`}>{LEVEL_LABEL[level]}</span>;
}

function Kpi({
  icon, num, label, color, soft, onClick, active = false,
}: {
  icon: IconName;
  num: string;
  label: ReactNode;
  color: string;
  soft: string;
  /** 点击后按该等级筛选明细；不传则不可点击 */
  onClick?: () => void;
  active?: boolean;
}) {
  const interactive = Boolean(onClick);
  return (
    <article
      className={`${styles.kpi} ${interactive ? styles.clickable : ''} ${active ? styles.kpiActive : ''}`}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-pressed={interactive ? active : undefined}
      title={interactive ? '点击筛选下方明细，再次点击取消' : undefined}
      onClick={onClick}
      onKeyDown={(event) => {
        if (!onClick) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick();
        }
      }}
    >
      <div
        className={`${styles.kpiIcon} ${icon === 'file' ? styles.kpiIconFile : ''}`}
        style={{ color, background: soft }}
      >
        <Icon name={icon} />
      </div>
      <div>
        <div className={styles.kpiNum}>{num}</div>
        <div className={styles.kpiLabel}>{label}</div>
      </div>
      <span className={styles.kpiAccent} style={{ background: color }} />
    </article>
  );
}

/** 今日工作台单项：数字 + 说明，颜色仅在有待办时点亮。 */
function WorkItem({
  icon, num, label, color,
}: {
  icon: IconName;
  num: number;
  label: string;
  color: string;
}) {
  return (
    <div className={styles.workItem}>
      <Icon name={icon} />
      <b className={styles.workNum} style={{ color: num > 0 ? color : '#7A8FA6' }}>{num}</b>
      <span className={styles.workLabel}>{label}</span>
    </div>
  );
}

interface ClassDashboardProps {
  model: DashboardModel;
  /** 每生最新报告（已按风险排序），页面中部学生报告明细表直接展示 */
  latest: TextReportSummary[];
  /** 当前筛选条件下的报告总份数（含同一学生多次提交） */
  reportTotal?: number;
  /** AI 综合报告列表（接口已按创建时间倒序），用于表内状态列 */
  composites: TeacherCompositeItem[];
  /** 当前顶部班级筛选值，用于高亮对应班级柱条 */
  activeClass?: string | null;
  /** 点击班级柱条时同步顶部班级筛选；不传则柱条不可点击 */
  onClassSelect?: (className: string) => void;
  /** 打开未测名单弹窗；不传则不显示入口 */
  onShowUnmeasured?: () => void;
  onViewReport: (reportId: string) => void;
  onNotify: (reportId: string) => void;
  onViewComposite: (reportId: string) => void;
}

export function ClassDashboard({
  model, latest, reportTotal, composites, activeClass, onClassSelect,
  onShowUnmeasured, onViewReport, onNotify, onViewComposite,
}: ClassDashboardProps) {
  const {
    kpi, workbench, factorRank, factorAvgs, classRows, scoreDist, trends,
    crisisStudents, riskStudents,
  } = model;
  const totalReports = reportTotal ?? latest.length;
  const pctOf = (count: number) => (kpi.tested > 0 ? (count / kpi.tested) * 100 : 0);
  const pHigh = pctOf(kpi.high);
  const pMedium = pctOf(kpi.medium);
  const pLow = pctOf(kpi.low);

  const [levelFilter, setLevelFilter] = useState<LevelFilter | null>(
    () => readDrillState().levelFilter,
  );
  const [factorFilter, setFactorFilter] = useState<string | null>(
    () => readDrillState().factorFilter,
  );
  const latestSignature = latest.map((report) => report.id ?? report.report_id ?? '').join('|');
  // 记录上一次数据签名：首轮数据到达时不清空，避免抹掉从会话恢复的下钻条件
  const lastSignatureRef = useRef('');

  // 顶部筛选条件变化后自动清空下钻，避免旧条件叠加出空表
  useEffect(() => {
    if (!lastSignatureRef.current) {
      lastSignatureRef.current = latestSignature;
      return;
    }
    if (lastSignatureRef.current === latestSignature) {
      return;
    }
    lastSignatureRef.current = latestSignature;
    setLevelFilter(null);
    setFactorFilter(null);
  }, [latestSignature]);

  // 下钻变化落盘，供从报告详情返回工作台后恢复
  useEffect(() => {
    sessionStorage.setItem(DRILL_STATE_KEY, JSON.stringify({ levelFilter, factorFilter }));
  }, [levelFilter, factorFilter]);

  const visibleReports = latest.filter((report) => {
    if (levelFilter && riskLevel(report) !== levelFilter) {
      return false;
    }
    if (factorFilter && (report.factor_avgs?.[factorFilter] ?? 0) < 2) {
      return false;
    }
    return true;
  });

  const toggleLevel = (level: LevelFilter) => {
    setLevelFilter((current) => (current === level ? null : level));
  };

  const clearDrill = () => {
    setLevelFilter(null);
    setFactorFilter(null);
  };

  // 导出当前下钻结果，而不是全部明细，保证「所见即所得」
  const exportVisibleCsv = () => {
    if (!visibleReports.length) {
      return;
    }
    const rows: (string | number)[][] = [
      ['学生姓名', '班级', '测评场景', '总分', '较上次', '阳性项目数', '危机信号', '状态', '提交时间'],
      ...visibleReports.map((report) => {
        const level = riskLevel(report);
        const trend = trends[report.student_id];
        const trendText = !trend
          ? '—'
          : trend.previousLevel == null
            ? '首次'
            : trend.scoreDelta == null
              ? '—'
              : trend.scoreDelta === 0
                ? '持平'
                : `${trend.scoreDelta > 0 ? '↑' : '↓'}${Math.abs(trend.scoreDelta)}`;
        const status = `${LEVEL_LABEL[level]}${trend?.isNewHigh ? '（新升）' : ''}`;
        return [
          report.student_name,
          report.class ?? report.student_class ?? '',
          scenarioName(report.scenario),
          report.total_score ?? '',
          trendText,
          report.positive_count ?? report.pos_item_count ?? '',
          isCrisis(report) ? '有' : '无',
          status,
          formatTimestamp(report.created_at),
        ];
      }),
    ];
    downloadCsv(`班级报告明细_${activeClass || '全部班级'}_${csvDateStamp()}.csv`, rows);
  };

  // 底部两张班级图按指标降序取前 5
  const topRateRows = [...classRows].sort((a, b) => b.ratePct - a.ratePct).slice(0, RANK_LIMIT);
  const topPosRows = [...classRows].sort((a, b) => b.posPct - a.posPct).slice(0, RANK_LIMIT);

  // 每位学生只展示最新一条综合报告（与接口倒序口径一致）
  const compositeByStudent = new Map<string, TeacherCompositeItem>();
  composites.forEach((item) => {
    if (item.student_id && !compositeByStudent.has(item.student_id)) {
      compositeByStudent.set(item.student_id, item);
    }
  });

  const renderCompositeCell = (report: TextReportSummary, reportKey: string) => {
    const item = compositeByStudent.get(report.student_id);
    if (!item) {
      return <span className={styles.cellMuted}>—</span>;
    }
    if (item.status === 'processing' || item.status === 'pending') {
      return <span className={`${styles.ai} ${styles.processing}`}>生成中</span>;
    }
    if (item.status === 'failed') {
      return <span className={`${styles.ai} ${styles.failed}`}>生成失败</span>;
    }
    return (
      <button
        type="button"
        className={`${styles.btn} ${styles.btnGhost}`}
        disabled={!reportKey}
        title={item.risk ? '该生文本报告存在高风险信号，请优先查看' : undefined}
        onClick={() => onViewComposite(reportKey)}
      >
        {item.risk ? <span style={{ color: '#C1663F', fontWeight: 600, marginRight: 4 }}>风险 ·</span> : null}
        查看
        {item.teacher_read ? null : <span className={styles.unreadDot} aria-label="有新综合报告" />}
      </button>
    );
  };

  // 高危/风险名单无人操作时持续自动滚动（悬停、滚轮、按下时暂停，滚到底后回到顶部）
  const riskListRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = riskListRef.current;
    if (!el) {
      return;
    }
    let frame = 0;
    let resumeAt = 0;
    const pause = () => { resumeAt = Date.now() + RISK_AUTO_SCROLL_PAUSE_MS; };
    const resume = () => { resumeAt = 0; };
    const tick = () => {
      if (Date.now() >= resumeAt && el.scrollHeight > el.clientHeight + 1) {
        if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) {
          el.scrollTop = 0;
        } else {
          el.scrollTop += RISK_AUTO_SCROLL_SPEED;
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    el.addEventListener('pointerenter', pause);
    el.addEventListener('pointerleave', resume);
    el.addEventListener('pointerdown', pause);
    el.addEventListener('wheel', pause, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('pointerenter', pause);
      el.removeEventListener('pointerleave', resume);
      el.removeEventListener('pointerdown', pause);
      el.removeEventListener('wheel', pause);
    };
  }, [riskStudents.length]);

  const donutBackground = kpi.tested > 0
    ? `conic-gradient(
        ${LEVEL_COLOR.high} 0 ${pHigh}%,
        ${LEVEL_COLOR.medium} ${pHigh}% ${pHigh + pMedium}%,
        ${LEVEL_COLOR.low} ${pHigh + pMedium}% ${pHigh + pMedium + pLow}%,
        ${LEVEL_COLOR.normal} ${pHigh + pMedium + pLow}% 100%
      )`
    : 'conic-gradient(#EAF2F8 0 100%)';

  // 高危环比只在存在可比学生时展示，避免首次测评全部显示「持平」
  const highDeltaClass = kpi.highDelta > 0
    ? styles.deltaUp
    : kpi.highDelta < 0 ? styles.deltaDown : styles.deltaFlat;
  const highDeltaText = kpi.compared === 0
    ? null
    : (
      <span className={`${styles.kpiDeltaRow} ${highDeltaClass}`}>
        较上次 {kpi.highDelta > 0 ? `+${kpi.highDelta}` : kpi.highDelta < 0 ? kpi.highDelta : '持平'}
      </span>
    );

  return (
    <div className={styles.root}>
      {/* 危机信号置顶条：最高优先级，仅有人时出现 */}
      {crisisStudents.length ? (
        <div className={styles.crisis} role="alert">
          <span className={styles.crisisTitle}>危机信号 {crisisStudents.length} 人</span>
          <span className={styles.crisisNames}>
            {crisisStudents
              .map((report) => `${report.student_name}（${report.class ?? report.student_class ?? '未知班级'}）`)
              .join('、')}
          </span>
        </div>
      ) : null}

      {/* 今日工作台：待办驱动，先于指标 */}
      <div className={styles.workbench}>
        <span className={styles.workbenchLabel}>今日工作台</span>
        <WorkItem icon="bell" num={workbench.pendingNotify} label="待通知高危" color="#C2623A" />
        <WorkItem icon="calendar" num={workbench.todayAppointments} label="今日预约" color="#3F7FB8" />
        <WorkItem icon="trend" num={workbench.weeklyHigh} label="本周新增高危" color="#C2623A" />
        <WorkItem icon="alert" num={workbench.crisis} label="危机信号" color="#E05A4F" />
      </div>

      {/* KPI：七宫格（四级风险 + 完成度） */}
      <div className={styles.kpiRow}>
        <Kpi icon="users" num={String(kpi.totalStudents || '—')} label="应测人数" color="#6AA9E0" soft="rgba(106,169,224,.1)" />
        <Kpi icon="checkUsers" num={String(kpi.tested)} label="已测总人数" color="#6AA9E0" soft="rgba(106,169,224,.1)" />
        <Kpi icon="file" num={`${kpi.textPct.toFixed(1)}%`} label="文本完成率" color="#6AA9E0" soft="rgba(106,169,224,.1)" />
        <Kpi icon="video" num={`${kpi.videoPct.toFixed(1)}%`} label="视频完成率" color="#88D0B0" soft="rgba(136,208,176,.12)" />
        <Kpi
          icon="alert" num={String(kpi.high)} label={<>高危人数{highDeltaText}</>} color={LEVEL_COLOR.high} soft="rgba(238,162,123,.13)"
          active={levelFilter === 'high'} onClick={() => toggleLevel('high')}
        />
        <Kpi
          icon="warning" num={String(kpi.medium)} label="中危人数" color="#C99A2E" soft="rgba(232,200,114,.16)"
          active={levelFilter === 'medium'} onClick={() => toggleLevel('medium')}
        />
        <Kpi
          icon="shield" num={String(kpi.low)} label="低危人数" color="#3F7FB8" soft="rgba(106,169,224,.12)"
          active={levelFilter === 'low'} onClick={() => toggleLevel('low')}
        />
      </div>

      {/* 三栏主体：24% / 52% / 24% */}
      <div className={styles.mainGrid}>
        <div className={styles.col}>
          <Card title="各因子均分与常模对比" icon="chart" hint="10 个 SCL-90 因子" style={{ flex: 1 }}>
            <div className={styles.chart}>
              <FactorCompareChart items={factorAvgs.filter((item) => item.avg > 0)} fill />
            </div>
            <p className={styles.note}>
              <strong>金色</strong>为高于常模的因子，提示群体性偏高方向；均分取所选班级已测学生的文本测评因子均值。
            </p>
          </Card>
          <Card title="总分区间分布" icon="grid" hint={<>已测 <b>{kpi.tested}</b> 人</>} style={{ flex: 1 }}>
            <ScoreHistogram bins={scoreDist} />
            <p className={styles.note}>
              <strong>≥250 分</strong>为高危名单来源段；160 分起进入阳性筛查关注区间。
            </p>
          </Card>
        </div>

        <div className={styles.col}>
          <Card
            title="学生测评报告明细"
            icon="clipboard"
            hint={<>共 <b>{totalReports}</b> 份 · 点击查看报告</>}
            actions={(
              <>
                <button
                  type="button"
                  className={`${styles.btn} ${styles.btnGhost}`}
                  disabled={!visibleReports.length}
                  title="导出当前筛选下的明细"
                  onClick={exportVisibleCsv}
                >
                  导出 CSV
                </button>
                {onShowUnmeasured ? (
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnGhost}`}
                    onClick={onShowUnmeasured}
                  >
                    未测名单
                  </button>
                ) : null}
              </>
            )}
            style={{ flex: 1 }}
          >
            {levelFilter || factorFilter ? (
              <div className={styles.drillBar}>
                <span className={styles.drillLabel}>已筛选</span>
                {levelFilter ? (
                  <button
                    type="button"
                    className={styles.chip}
                    title="取消等级筛选"
                    onClick={() => setLevelFilter(null)}
                  >
                    {LEVEL_LABEL[levelFilter]}
                    <span className={styles.chipX}>×</span>
                  </button>
                ) : null}
                {factorFilter ? (
                  <button
                    type="button"
                    className={styles.chip}
                    title="取消因子筛选"
                    onClick={() => setFactorFilter(null)}
                  >
                    {factorFilter} ≥2
                    <span className={styles.chipX}>×</span>
                  </button>
                ) : null}
                <span className={styles.drillCount}>{visibleReports.length} / {latest.length} 人</span>
                <button type="button" className={styles.clearBtn} onClick={clearDrill}>清除</button>
              </div>
            ) : null}
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th className={styles.th}>学生姓名</th>
                    <th className={styles.th}>班级</th>
                    <th className={styles.th}>测评场景</th>
                    <th className={styles.th}>总分</th>
                    <th className={styles.th}>较上次</th>
                    <th className={styles.th}>阳性项目数</th>
                    <th className={styles.th}>危机信号</th>
                    <th className={styles.th}>状态</th>
                    <th className={styles.th}>AI 综合报告</th>
                    <th className={styles.th}>提交时间</th>
                    <th className={styles.th}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleReports.map((report) => {
                    const level = riskLevel(report);
                    const id = report.id ?? report.report_id ?? '';
                    const positives = report.positive_count ?? report.pos_item_count;
                    const crisis = isCrisis(report);
                    const trend = trends[report.student_id];
                    const scoreColor = level === 'high'
                      ? LEVEL_COLOR.high
                      : level === 'medium' ? '#9A7A28' : level === 'low' ? '#3F7FB8' : '#33475B';
                    return (
                      <tr key={id || `${report.student_id}-${report.created_at}`}>
                        <td className={`${styles.td} ${styles.cellStrong}`}>{report.student_name}</td>
                        <td className={styles.td}>{report.class ?? report.student_class ?? '—'}</td>
                        <td className={`${styles.td} ${styles.cellMuted}`}>{scenarioName(report.scenario)}</td>
                        <td className={`${styles.td} ${styles.score}`} style={{ color: scoreColor }}>
                          {report.total_score ?? '—'}
                        </td>
                        <td className={styles.td}>
                          {!trend ? (
                            <span className={styles.cellMuted}>—</span>
                          ) : trend.previousLevel == null ? (
                            <span className={styles.cellMuted}>首次</span>
                          ) : trend.scoreDelta == null ? (
                            <span className={styles.cellMuted}>—</span>
                          ) : trend.scoreDelta === 0 ? (
                            <span className={styles.deltaFlat}>持平</span>
                          ) : (
                            <span
                              className={trend.scoreDelta < 0 ? styles.deltaDown : styles.deltaUp}
                              title={`上次总分 ${trend.previousScore ?? '—'}`}
                            >
                              {trend.scoreDelta < 0 ? '↓' : '↑'}{Math.abs(trend.scoreDelta)}
                            </span>
                          )}
                        </td>
                        <td className={styles.td}>{positives != null ? positives : '—'}</td>
                        <td className={styles.td}>
                          <span className={`${styles.dot} ${crisis ? styles.danger : styles.safe}`} />
                          <span className={crisis ? undefined : styles.cellMuted} style={crisis ? { color: '#C1663F', fontWeight: 600 } : undefined}>
                            {crisis ? '有' : '无'}
                          </span>
                        </td>
                        <td className={styles.td}>
                          <span className={styles.statusCell}>
                            <Pill level={level} />
                            {trend?.isNewHigh ? <span className={styles.newHighTag}>新升</span> : null}
                          </span>
                        </td>
                        <td className={styles.td}>{renderCompositeCell(report, id)}</td>
                        <td className={`${styles.td} ${styles.cellMuted}`}>{formatTimestamp(report.created_at)}</td>
                        <td className={styles.td}>
                          <button
                            type="button"
                            className={styles.btn}
                            disabled={!id}
                            onClick={() => onViewReport(id)}
                          >
                            查看报告
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {!visibleReports.length ? (
                    <tr>
                      <td className={`${styles.td} ${styles.empty}`} colSpan={11}>
                        {latest.length
                          ? '当前筛选条件下没有匹配学生，点击上方「清除」恢复全部'
                          : '所选范围内暂无学生提交测评报告'}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </Card>
        </div>

        <div className={styles.col}>
          <Card title="因子异常排行" icon="rank" hint="按 Z 值降序" style={{ flex: 1 }}>
            <div className={styles.chart}>
              <FactorRankChart
                items={factorRank.map(({ name, z, sev }) => ({ name, z, sev }))}
                fill
                onSelect={(name) => setFactorFilter((current) => (current === name ? null : name))}
              />
            </div>
            <div className={styles.legendRow}>
              <span><i className={styles.legendDot} style={{ background: LEVEL_COLOR.high }} />重度/极重</span>
              <span><i className={styles.legendDot} style={{ background: LEVEL_COLOR.medium }} />中度</span>
              <span><i className={styles.legendDot} style={{ background: LEVEL_COLOR.normal }} />轻度</span>
            </div>
            <p className={styles.note}>
              共 {factorRank.length} 个因子 · Z =（班级均分 − 常模）÷ 标准差，数值越大越异常。
            </p>
          </Card>

          <Card title="高危与风险学生" icon="bell" hint={<>共 <b>{riskStudents.length}</b> 人 · 含通知状态</>} style={{ flex: 1 }}>
            <div ref={riskListRef} className={styles.riskList}>
              {riskStudents.map((report) => {
                const level = riskLevel(report);
                const id = report.id ?? report.report_id ?? '';
                const done = report.notify_status === 'notified';
                return (
                  <div key={id} className={styles.riskItem}>
                    <div className={styles.riskMain}>
                      <div className={styles.riskName}>
                        {report.student_name}
                        {isCrisis(report) ? <span className={styles.tagCrisis}>危机</span> : null}
                      </div>
                      <div className={styles.riskMeta}>
                        {report.class ?? report.student_class ?? ''}
                        {' · '}总分 {report.total_score ?? '—'}
                        {report.top_factor ? ` · ${report.top_factor}` : ''}
                      </div>
                    </div>
                    <Pill level={level} />
                    {level === 'high' ? (
                      <>
                        <Link
                          href={`/teacher/follow-up/${encodeURIComponent(report.student_id)}`}
                          className={`${styles.btn} ${styles.btnGhost}`}
                        >
                          跟进
                        </Link>
                        <button
                          type="button"
                          className={`${styles.btn} ${done ? styles.btnDone : styles.btnGhost}`}
                          disabled={done || !id}
                          onClick={() => onNotify(id)}
                        >
                          {done ? '已通知' : '通知'}
                        </button>
                      </>
                    ) : null}
                  </div>
                );
              })}
              {!riskStudents.length ? (
                <p className={styles.empty}>所选范围内暂无高危/中危/低危学生</p>
              ) : null}
            </div>
          </Card>
        </div>
      </div>

      {/* 底部保留原有三张卡：下移，页面可纵向滚动 */}
      <div className={styles.bottomGrid}>
        <Card title="各班级完成率表" icon="trend" hint="前 5">
          <SingleBarChart
            items={topRateRows.map((row) => ({ label: row.name, value: row.ratePct }))}
            color="#6AA9E0"
            activeLabel={activeClass}
            onItemClick={onClassSelect}
          />
        </Card>

        <Card title="各班级阳性检出率表" icon="chart" hint="前 5">
          <SingleBarChart
            items={topPosRows.map((row) => ({ label: row.name, value: row.posPct }))}
            color="#E8C872"
            activeLabel={activeClass}
            onItemClick={onClassSelect}
          />
        </Card>

        <Card title="风险等级占比" icon="pie">
          <div className={styles.donutRow}>
            <div className={styles.donut} style={{ background: donutBackground }}>
              <div className={styles.donutCenter}>
                <div>
                  <b className={styles.donutNum}>{kpi.tested}</b>
                  <span className={styles.donutLabel}>已测</span>
                </div>
              </div>
            </div>
            <div className={styles.legend}>
              <div
                className={`${styles.legendItem} ${levelFilter === 'high' ? styles.legendItemActive : ''}`}
                role="button"
                tabIndex={0}
                title="点击筛选高危学生"
                onClick={() => toggleLevel('high')}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    toggleLevel('high');
                  }
                }}
              >
                <i className={styles.legendDot} style={{ background: LEVEL_COLOR.high }} />高危
                <b>{kpi.high} · {pHigh.toFixed(1)}%</b>
              </div>
              <div
                className={`${styles.legendItem} ${levelFilter === 'medium' ? styles.legendItemActive : ''}`}
                role="button"
                tabIndex={0}
                title="点击筛选中危学生"
                onClick={() => toggleLevel('medium')}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    toggleLevel('medium');
                  }
                }}
              >
                <i className={styles.legendDot} style={{ background: LEVEL_COLOR.medium }} />中危
                <b>{kpi.medium} · {pMedium.toFixed(1)}%</b>
              </div>
              <div
                className={`${styles.legendItem} ${levelFilter === 'low' ? styles.legendItemActive : ''}`}
                role="button"
                tabIndex={0}
                title="点击筛选低危学生"
                onClick={() => toggleLevel('low')}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    toggleLevel('low');
                  }
                }}
              >
                <i className={styles.legendDot} style={{ background: LEVEL_COLOR.low }} />低危
                <b>{kpi.low} · {pLow.toFixed(1)}%</b>
              </div>
              <div className={styles.legendItem}>
                <i className={styles.legendDot} style={{ background: LEVEL_COLOR.normal }} />正常
                <b>{kpi.normal} · {pctOf(kpi.normal).toFixed(1)}%</b>
              </div>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
