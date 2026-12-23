/** 教师跟进效果计算：纯函数，无副作用；风险等级复用报告页同一个 riskLevel。 */
import { RISK_WEIGHT, type RiskLevel, riskLevel } from '@/lib/teacher-dashboard';
import type {
  FollowUpItem, FollowUpReportMetric, InterventionStatus, InterventionType, TextReportSummary,
} from '@/lib/types';

export type EffectRating = 'significant' | 'mild' | 'none' | 'worse' | 'unreviewed';

export const CASE_STATUS_LABELS: Record<InterventionStatus, string> = {
  pending: '待跟进',
  contacted: '已联系',
  referred: '已转介',
  closed: '已结案',
};

export const RISK_LABELS: Record<RiskLevel, string> = {
  high: '高危',
  medium: '中危',
  low: '低危',
  normal: '正常',
};

export const INTERVENTION_TYPE_LABELS: Record<InterventionType, string> = {
  individual: '个体咨询',
  group: '团体辅导',
  family: '家校沟通',
  self: '自主调适',
};

export const EFFECT_LABELS: Record<EffectRating, string> = {
  significant: '显著改善',
  mild: '轻度改善',
  none: '无变化',
  worse: '加重',
  unreviewed: '未复评',
};

/** 效果评级排序权重（越大越需要关注） */
export const EFFECT_WEIGHT: Record<EffectRating, number> = {
  worse: 4, unreviewed: 3, none: 2, mild: 1, significant: 0,
};

/** 把干预前/后报告转换成 riskLevel 可识别的文本报告结构。 */
export function metricRisk(metric: FollowUpReportMetric | null): RiskLevel | null {
  if (!metric) {
    return null;
  }
  const report: TextReportSummary = {
    student_id: '',
    student_name: '',
    total_score: metric.total_score,
    crisis: metric.crisis,
    factor_avgs: metric.factor_avgs,
  };
  return riskLevel(report);
}

/** 总分变化：latest - baseline（负数为改善）。 */
export function scoreDelta(item: FollowUpItem): number | null {
  const before = item.baseline?.total_score;
  const after = item.latest?.total_score;
  if (before == null || after == null) {
    return null;
  }
  return after - before;
}

/**
 * 效果评级：风险等级优先，同级再看总分分差。
 * 阈值集中在此，修改会直接改变 KPI 与明细评级，需同步验收。
 */
export function effectRating(item: FollowUpItem): EffectRating {
  if (!item.has_review || !item.baseline || !item.latest) {
    return 'unreviewed';
  }
  const before = metricRisk(item.baseline);
  const after = metricRisk(item.latest);
  if (!before || !after) {
    return 'unreviewed';
  }
  const drop = RISK_WEIGHT[before] - RISK_WEIGHT[after];
  if (drop < 0) {
    return 'worse';
  }
  if (drop >= 2) {
    return 'significant';
  }
  if (drop === 1) {
    return 'mild';
  }
  const delta = (item.latest.total_score ?? 0) - (item.baseline.total_score ?? 0);
  if (delta >= 1) {
    return 'worse';
  }
  if (delta <= -20) {
    return 'significant';
  }
  if (delta <= -1) {
    return 'mild';
  }
  return 'none';
}

export interface FollowUpKpis {
  followedStudents: number;
  handledRate: number | null;
  downgradeRate: number | null;
  avgImprovement: number | null;
  reviewRate: number | null;
  persistentHighRate: number | null;
}

/** 6 个效果 KPI：分母为 0 时返回 null，由页面显示「—」而不是伪造 0。 */
export function computeKpis(items: FollowUpItem[]): FollowUpKpis {
  const total = items.length;
  const students = new Set(items.map((item) => item.student_id));
  const handled = items.filter((item) => item.status !== 'pending').length;
  const reviewed = items.filter(
    (item) => item.has_review && item.baseline && item.latest,
  );
  let downgraded = 0;
  let persistentHigh = 0;
  let improvementSum = 0;
  let improvementCount = 0;
  reviewed.forEach((item) => {
    const before = metricRisk(item.baseline);
    const after = metricRisk(item.latest);
    if (!before || !after) {
      return;
    }
    if (RISK_WEIGHT[after] < RISK_WEIGHT[before]) {
      downgraded += 1;
    }
    if (before === 'high' && after === 'high') {
      persistentHigh += 1;
    }
    const beforeScore = item.baseline?.total_score;
    const afterScore = item.latest?.total_score;
    if (beforeScore != null && afterScore != null) {
      improvementSum += beforeScore - afterScore;
      improvementCount += 1;
    }
  });
  return {
    followedStudents: students.size,
    handledRate: total ? handled / total : null,
    downgradeRate: reviewed.length ? downgraded / reviewed.length : null,
    avgImprovement: improvementCount ? improvementSum / improvementCount : null,
    reviewRate: total ? reviewed.length / total : null,
    persistentHighRate: reviewed.length ? persistentHigh / reviewed.length : null,
  };
}

export interface FactorCompareDatum {
  name: string;
  before: number;
  after: number;
}

/** 干预前后因子均分：仅统计两次报告都有的因子，按变化绝对值取前 N。 */
export function buildFactorCompare(items: FollowUpItem[], limit = 6): FactorCompareDatum[] {
  const sums = new Map<string, { before: number; after: number; count: number }>();
  items.forEach((item) => {
    if (!item.baseline || !item.latest) {
      return;
    }
    Object.keys(item.baseline.factor_avgs).forEach((name) => {
      const before = item.baseline?.factor_avgs[name];
      const after = item.latest?.factor_avgs[name];
      if (before == null || after == null) {
        return;
      }
      const acc = sums.get(name) ?? { before: 0, after: 0, count: 0 };
      acc.before += before;
      acc.after += after;
      acc.count += 1;
      sums.set(name, acc);
    });
  });
  return Array.from(sums.entries())
    .map(([name, acc]) => ({
      name,
      before: acc.before / acc.count,
      after: acc.after / acc.count,
    }))
    .sort((a, b) => Math.abs(b.before - b.after) - Math.abs(a.before - a.after))
    .slice(0, limit);
}

export interface RiskFlowDatum {
  level: RiskLevel;
  down: number;
  same: number;
  up: number;
  unreviewed: number;
}

/** 按干预前等级分组，统计干预后的流向。 */
export function buildRiskFlow(items: FollowUpItem[]): RiskFlowDatum[] {
  const rows: RiskFlowDatum[] = [
    { level: 'high', down: 0, same: 0, up: 0, unreviewed: 0 },
    { level: 'medium', down: 0, same: 0, up: 0, unreviewed: 0 },
    { level: 'low', down: 0, same: 0, up: 0, unreviewed: 0 },
  ];
  const byLevel = new Map(rows.map((row) => [row.level, row]));
  items.forEach((item) => {
    const before = metricRisk(item.baseline);
    if (!before) {
      return;
    }
    const row = byLevel.get(before);
    if (!row) {
      return;
    }
    const after = item.has_review ? metricRisk(item.latest) : null;
    if (!after) {
      row.unreviewed += 1;
      return;
    }
    if (RISK_WEIGHT[after] < RISK_WEIGHT[before]) {
      row.down += 1;
    } else if (RISK_WEIGHT[after] > RISK_WEIGHT[before]) {
      row.up += 1;
    } else {
      row.same += 1;
    }
  });
  return rows;
}

export interface TypeEffectDatum {
  type: InterventionType;
  label: string;
  total: number;
  improved: number;
  rate: number | null;
}

/** 各干预类型的改善率：仅统计已填写类型且有复评的跟进单。 */
export function buildTypeEffect(items: FollowUpItem[]): TypeEffectDatum[] {
  const buckets = new Map<InterventionType, { total: number; improved: number }>();
  items.forEach((item) => {
    const type = item.intervention_type;
    if (!type || !item.has_review || !item.baseline || !item.latest) {
      return;
    }
    const bucket = buckets.get(type) ?? { total: 0, improved: 0 };
    bucket.total += 1;
    const rating = effectRating(item);
    if (rating === 'significant' || rating === 'mild') {
      bucket.improved += 1;
    }
    buckets.set(type, bucket);
  });
  return (Object.keys(INTERVENTION_TYPE_LABELS) as InterventionType[])
    .filter((type) => buckets.has(type))
    .map((type) => {
      const bucket = buckets.get(type) as { total: number; improved: number };
      return {
        type,
        label: INTERVENTION_TYPE_LABELS[type],
        total: bucket.total,
        improved: bucket.improved,
        rate: bucket.total ? bucket.improved / bucket.total : null,
      };
    });
}
