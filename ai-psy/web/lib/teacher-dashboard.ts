/**
 * 教师端「班级概览」大屏聚合计算：纯函数、无业务副作用。
 * 文本侧聚合直接基于 /api/teacher/reports 返回的 factor_avgs 现算，
 * 视频/应测人数来自 /api/teacher/dashboard-stats。
 */
import { CHINA_NORM, ruleSeverity } from '@/lib/scoring';
import type { DashboardStatsResponse, TextReportSummary } from '@/lib/types';

export type RiskLevel = 'high' | 'medium' | 'low' | 'normal';

// 排序权重：列表按风险从高到低排，避免各页面重复定义。
export const RISK_WEIGHT: Record<RiskLevel, number> = {
  high: 3, medium: 2, low: 1, normal: 0,
};

// 因子固定展示顺序（与后端 FACTOR_EN_MAP / 旧版 teacher_reports.js 一致）。
export const FACTOR_ORDER = [
  '躯体化', '强迫症状', '人际关系敏感', '抑郁', '焦虑',
  '敌对', '恐怖', '偏执', '精神病性', '其他',
];

// SCL-90 总分分界（分）：与常模口径一致，160 起为阳性筛查线。
const TOTAL_SCORE_HIGH = 250;
const TOTAL_SCORE_MEDIUM = 200;
const TOTAL_SCORE_LOW = 160;
// 最大因子 Z 分界：与后端 scoring.rule_severity 的重度/中度/轻度对齐。
const FACTOR_Z_HIGH = 2.0;
const FACTOR_Z_MEDIUM = 1.0;
const FACTOR_Z_LOW = 0.5;
// 「本周新增」统计窗口（秒）
const WEEK_SECONDS = 7 * 86400;

export function isCrisis(report: TextReportSummary): boolean {
  return Boolean(report.crisis || report.risk_signal);
}

/** 最大因子 Z 值（相对常模），无有效因子时返回 null。 */
function maxFactorZ(report: TextReportSummary): number | null {
  let maxZ: number | null = null;
  FACTOR_ORDER.forEach((name) => {
    const value = report.factor_avgs?.[name];
    if (value == null) {
      return;
    }
    const [norm, std] = CHINA_NORM[name] ?? [1.5, 0.5];
    if (!std) {
      return;
    }
    const z = (value - norm) / std;
    maxZ = maxZ == null ? z : Math.max(maxZ, z);
  });
  return maxZ;
}

/**
 * 四级风险分层：危机信号强制高危，其余按「总分分界 + 最大因子 Z」就高判定。
 * 阈值变更会直接改变教师端所有风险人数，修改前需同步前端常量与后端分档口径。
 */
export function riskLevel(report: TextReportSummary): RiskLevel {
  if (isCrisis(report)) {
    return 'high';
  }
  const total = report.total_score;
  const z = maxFactorZ(report);
  if ((total != null && total >= TOTAL_SCORE_HIGH)
    || (z != null && z >= FACTOR_Z_HIGH)) {
    return 'high';
  }
  if ((total != null && total >= TOTAL_SCORE_MEDIUM)
    || (z != null && z >= FACTOR_Z_MEDIUM)) {
    return 'medium';
  }
  if ((total != null && total >= TOTAL_SCORE_LOW)
    || (z != null && z >= FACTOR_Z_LOW)) {
    return 'low';
  }
  return 'normal';
}

/** 报告唯一键：兼容新版 id 与旧版 report_id。 */
function reportKey(report: TextReportSummary): string {
  return report.id ?? report.report_id ?? `${report.student_id}-${report.created_at ?? ''}`;
}

/** 时间戳统一转秒：后端历史数据可能混用秒/毫秒。 */
function toEpochSeconds(value?: number | null): number {
  const raw = value ?? 0;
  return raw > 1e12 ? Math.floor(raw / 1000) : raw;
}

/**
 * 计算每生「本次 vs 上次」对比。
 * - previous 取 allReports 中紧邻当前报告的上一条，而不是全量第二新，
 *   这样日期/关键字筛选后仍能对到正确的上一次。
 * - 只有存在上次报告且两次总分都不为空时才计算分差。
 */
export function buildStudentTrends(
  allReports: TextReportSummary[],
  currentReports: TextReportSummary[],
): {
  byStudent: Record<string, StudentTrend>;
  newHigh: number;
  downgraded: number;
  compared: number;
} {
  const groups = new Map<string, TextReportSummary[]>();
  allReports.forEach((report) => {
    if (!report.student_id) {
      return;
    }
    const list = groups.get(report.student_id) ?? [];
    list.push(report);
    groups.set(report.student_id, list);
  });
  groups.forEach((list) => {
    list.sort((a, b) => toEpochSeconds(b.created_at) - toEpochSeconds(a.created_at));
  });

  const byStudent: Record<string, StudentTrend> = {};
  let newHigh = 0;
  let downgraded = 0;
  let compared = 0;

  currentReports.forEach((current) => {
    const list = groups.get(current.student_id) ?? [];
    const currentKey = reportKey(current);
    const currentIndex = list.findIndex((report) => reportKey(report) === currentKey);
    const previous = currentIndex >= 0
      ? list[currentIndex + 1] ?? null
      : (list.length > 0 && reportKey(list[0]) !== currentKey ? list[0] : list[1] ?? null);

    const currentLevel = riskLevel(current);
    if (!previous) {
      byStudent[current.student_id] = {
        previousScore: null,
        scoreDelta: null,
        previousLevel: null,
        isNewHigh: false,
        isHighDowngraded: false,
      };
      return;
    }

    const previousLevel = riskLevel(previous);
    const scoreDelta = current.total_score != null && previous.total_score != null
      ? current.total_score - previous.total_score
      : null;
    const isNewHigh = currentLevel === 'high' && previousLevel !== 'high';
    const isHighDowngraded = previousLevel === 'high' && currentLevel !== 'high';

    if (isNewHigh) newHigh += 1;
    if (isHighDowngraded) downgraded += 1;
    compared += 1;

    byStudent[current.student_id] = {
      previousScore: previous.total_score ?? null,
      scoreDelta,
      previousLevel,
      isNewHigh,
      isHighDowngraded,
    };
  });

  return { byStudent, newHigh, downgraded, compared };
}

/** 测评场景中文名：与旧版 teacher_reports.js 一字不差，列表页与概览表共用。 */
const SCENARIO_LABELS: Record<string, string> = {
  primary_student: '小学生',
  junior_student: '中学生',
  college_student: '大学生',
  teacher: '教师（旧版）',
};

export function scenarioName(key?: string): string {
  if (!key) {
    return '—';
  }
  return SCENARIO_LABELS[key] || key;
}

export interface FactorRankRow {
  name: string;
  avg: number;
  norm: number;
  z: number;
  sev: string;
  over: number;
}

export interface ClassRow {
  name: string;
  total: number;
  tested: number;
  ratePct: number;
  videoDone: number;
  posPct: number;
  high: number;
  medium: number;
  low: number;
  avgScore: number;
}

/** 单个学生「本次 vs 上次」对比结果；无上一次报告时全部为空。 */
export interface StudentTrend {
  previousScore: number | null;
  /** 本次总分 − 上次总分：负数代表改善 */
  scoreDelta: number | null;
  previousLevel: RiskLevel | null;
  /** 本次升为高危（上次不是高危，且存在上次报告） */
  isNewHigh: boolean;
  /** 上次高危、本次降级 */
  isHighDowngraded: boolean;
}

export interface DashboardModel {
  kpi: {
    totalStudents: number;
    tested: number;
    textPct: number;
    videoDone: number;
    videoPct: number;
    high: number;
    medium: number;
    low: number;
    normal: number;
    /** 本次新升高危人数（仅统计有上次报告的学生） */
    newHigh: number;
    /** 高危降级人数 */
    downgraded: number;
    /** 高危净变化 = newHigh − downgraded */
    highDelta: number;
    /** 参与环比的学生数（有上次报告） */
    compared: number;
  };
  /** 首屏「今日工作台」：驱动当日动作的待办型指标 */
  workbench: {
    pendingNotify: number;
    todayAppointments: number;
    weeklyHigh: number;
    crisis: number;
  };
  factorRank: FactorRankRow[];
  factorAvgs: { name: string; avg: number; norm: number }[];
  classRows: ClassRow[];
  scoreDist: { label: string; count: number }[];
  /** 学生趋势，按 student_id 索引；无上次报告时 scoreDelta 为 null */
  trends: Record<string, StudentTrend>;
  crisisStudents: TextReportSummary[];
  riskStudents: TextReportSummary[];
}

export interface DashboardOptions {
  /** 今日预约数（由预约接口在页面侧聚合） */
  todayAppointments?: number;
  /** 未按学生去重的原始报告，用于「本周新增」按提交次数统计 */
  rawReports?: TextReportSummary[];
  /** 不受日期/关键字筛选影响的全部报告，用于「较上次」对比 */
  allReports?: TextReportSummary[];
  /** 秒级时间戳，默认取当前时间（便于测试注入） */
  now?: number;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/** 总分区间分布：分箱边界与四级风险阈值一致，≥250 即高危来源段。 */
const SCORE_BINS: [string, (score: number) => boolean][] = [
  ['<160', (s) => s < 160],
  ['160-199', (s) => s >= 160 && s < 200],
  ['200-249', (s) => s >= 200 && s < 250],
  ['250-299', (s) => s >= 250 && s < 300],
  ['≥300', (s) => s >= 300],
];

/**
 * @param latest 每生最新一条报告（latestPerStudent 结果，已按风险排序）
 * @param stats 应测人数与视频通道聚合
 * @param options 工作台口径参数（今日预约、原始报告、时间注入）
 */
export function buildDashboardModel(
  latest: TextReportSummary[],
  stats: DashboardStatsResponse | null,
  options: DashboardOptions = {},
): DashboardModel {
  const classStats = new Map((stats?.classes ?? []).map((row) => [row.name, row]));

  const totalStudents = (stats?.classes ?? []).reduce((sum, row) => sum + row.student_total, 0);
  const videoDone = (stats?.classes ?? []).reduce((sum, row) => sum + row.video_done, 0);
  const tested = new Set(latest.map((report) => report.student_id)).size;
  const high = latest.filter((report) => riskLevel(report) === 'high').length;
  const medium = latest.filter((report) => riskLevel(report) === 'medium').length;
  const low = latest.filter((report) => riskLevel(report) === 'low').length;
  const normal = Math.max(0, tested - high - medium - low);
  const trend = buildStudentTrends(options.allReports ?? latest, latest);

  // 因子均分（全体）与按班聚合
  const acc = new Map<string, { sum: number; n: number }>();
  const byClass = new Map<string, TextReportSummary[]>();
  latest.forEach((report) => {
    const avgs = report.factor_avgs ?? {};
    FACTOR_ORDER.forEach((name) => {
      const value = avgs[name];
      if (value == null) {
        return;
      }
      const item = acc.get(name) ?? { sum: 0, n: 0 };
      item.sum += value;
      item.n += 1;
      acc.set(name, item);
    });
    const key = report.class ?? report.student_class ?? '未知班级';
    byClass.set(key, [...(byClass.get(key) ?? []), report]);
  });

  const factorAvgs = FACTOR_ORDER.map((name) => {
    const item = acc.get(name);
    const [norm] = CHINA_NORM[name] ?? [1.5, 0.5];
    return { name, avg: item ? item.sum / item.n : 0, norm };
  });

  const factorRank = factorAvgs
    .filter((row) => row.avg > 0)
    .map((row) => {
      const [, std] = CHINA_NORM[row.name] ?? [1.5, 0.5];
      const z = (row.avg - row.norm) / std;
      const [sev] = ruleSeverity(z);
      const over = Array.from(byClass.values()).filter((reports) => {
        const vals = reports
          .map((report) => report.factor_avgs?.[row.name])
          .filter((value): value is number => value != null);
        if (!vals.length) {
          return false;
        }
        const classAvg = vals.reduce((a, b) => a + b, 0) / vals.length;
        return (classAvg - row.norm) / std >= 1;
      }).length;
      return { name: row.name, avg: row.avg, norm: row.norm, z, sev, over };
    })
    .sort((a, b) => b.z - a.z);

  const classRows: ClassRow[] = Array.from(byClass.entries()).map(([name, reports]) => {
    const stat = classStats.get(name);
    const total = stat?.student_total ?? reports.length;
    const scored = reports.filter((report) => report.total_score != null);
    const posCount = reports.filter(
      (report) => (report.positive_count ?? report.pos_item_count ?? 0) > 0,
    ).length;
    return {
      name,
      total,
      tested: reports.length,
      ratePct: total > 0 ? round1((reports.length / total) * 100) : 0,
      videoDone: stat?.video_done ?? 0,
      posPct: reports.length > 0 ? round1((posCount / reports.length) * 100) : 0,
      high: reports.filter((report) => riskLevel(report) === 'high').length,
      medium: reports.filter((report) => riskLevel(report) === 'medium').length,
      low: reports.filter((report) => riskLevel(report) === 'low').length,
      avgScore: scored.length
        ? Math.round(scored.reduce((sum, report) => sum + (report.total_score ?? 0), 0) / scored.length)
        : 0,
    };
  });

  const scoreCounts = SCORE_BINS.map(([label, match]) => ({
    label,
    count: latest.filter(
      (report) => report.total_score != null && match(report.total_score),
    ).length,
  }));

  const highReports = latest.filter((report) => riskLevel(report) === 'high');
  const crisisStudents = latest.filter(isCrisis);
  const since = (options.now ?? Math.floor(Date.now() / 1000)) - WEEK_SECONDS;
  const weeklySource = options.rawReports ?? latest;
  const weeklyHigh = weeklySource.filter(
    (report) => (report.created_at ?? 0) >= since && riskLevel(report) === 'high',
  ).length;

  return {
    kpi: {
      totalStudents,
      tested,
      textPct: totalStudents > 0 ? round1((tested / totalStudents) * 100) : 0,
      videoDone,
      videoPct: totalStudents > 0 ? round1((videoDone / totalStudents) * 100) : 0,
      high,
      medium,
      low,
      normal,
      newHigh: trend.newHigh,
      downgraded: trend.downgraded,
      highDelta: trend.newHigh - trend.downgraded,
      compared: trend.compared,
    },
    workbench: {
      pendingNotify: highReports.filter((report) => report.notify_status !== 'notified').length,
      todayAppointments: options.todayAppointments ?? 0,
      weeklyHigh,
      crisis: crisisStudents.length,
    },
    factorRank,
    factorAvgs,
    classRows,
    scoreDist: scoreCounts,
    trends: trend.byStudent,
    crisisStudents,
    riskStudents: latest.filter((report) => riskLevel(report) !== 'normal'),
  };
}
