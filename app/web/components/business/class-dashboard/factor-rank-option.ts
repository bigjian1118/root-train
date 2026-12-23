import type { EChartsOption } from 'echarts';

/** 因子异常排行配色：与页面浅绿 + 浅金 + 浅橙主题对齐。 */
export const FACTOR_RANK_THEME = {
  mild: '#88D0B0',
  moderate: '#E8C872',
  severe: '#EEA27B',
  textPrimary: '#33475B',
  textSecondary: '#7A8FA6',
  gridLine: '#E7EFF7',
  gridOpacity: 0.9,
  padding: 12,
  axisMax: 3,
} as const;

export interface FactorRankItem {
  name: string;
  /** 相对常模的标准差倍数 */
  z: number;
  /** 严重程度：轻度 / 中度 / 重度 / 极重 */
  sev: string;
}

/** 严重程度 → 条形颜色（轻度浅绿、中度浅金、重度/极重浅橙） */
function severityColor(sev: string): string {
  if (sev === '极重' || sev === '重度') {
    return FACTOR_RANK_THEME.severe;
  }
  if (sev === '中度') {
    return FACTOR_RANK_THEME.moderate;
  }
  return FACTOR_RANK_THEME.mild;
}

/**
 * 因子异常排行（横向条形图）。
 * - 按 Z 值降序，inverse 让最异常的因子排在最上方；
 * - 负 Z（低于常模）按 0 处理，柱长仅表达偏离程度。
 */
export function buildFactorRankOption(items: FactorRankItem[]): EChartsOption {
  const T = FACTOR_RANK_THEME;
  const sorted = [...items].sort((a, b) => b.z - a.z);
  const max = Math.max(T.axisMax, ...sorted.map((item) => Math.max(0, item.z)));

  return {
    animationDuration: 600,
    grid: { left: T.padding, right: T.padding + 20, top: 4, bottom: 4, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: '#ffffff',
      borderColor: T.gridLine,
      textStyle: { color: T.textPrimary, fontSize: 12 },
    },
    xAxis: {
      type: 'value',
      min: 0,
      max,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: T.textSecondary, fontSize: 10 },
      splitLine: { lineStyle: { color: T.gridLine, opacity: T.gridOpacity, type: 'dashed' } },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: sorted.map((item) => item.name),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: T.textPrimary, fontSize: 10.5, margin: 8 },
    },
    series: [
      {
        type: 'bar',
        barWidth: 10,
        label: {
          show: true,
          position: 'right',
          fontSize: 9.5,
          color: T.textSecondary,
          formatter: (params: { value?: unknown }) => Number(params.value ?? 0).toFixed(2),
        },
        data: sorted.map((item) => ({
          value: Math.max(0, item.z),
          itemStyle: { color: severityColor(item.sev), borderRadius: [0, 3, 3, 0] },
        })),
      },
    ],
  };
}
