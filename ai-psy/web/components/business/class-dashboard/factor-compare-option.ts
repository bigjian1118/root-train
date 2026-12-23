import type { EChartsOption } from 'echarts';

/**
 * 因子对比图配色与尺寸：与页面浅蓝 + 浅绿 + 浅金主题对齐。
 * 换肤或微调尺寸只需改这里，option 结构无需改动。
 */
export const FACTOR_COMPARE_THEME = {
  background: 'transparent',
  normBar: '#88D0B0',
  normOpacity: 0.85,
  aboveNormBar: '#E8C872',
  belowNormBar: '#6AA9E0',
  gridLine: '#E7EFF7',
  gridOpacity: 0.9,
  textPrimary: '#33475B',
  textSecondary: '#7A8FA6',
  threshold: '#9AAEC2',
  thresholdOpacity: 0.55,
  thresholdValue: 2,
  axisMax: 2.5,
  axisInterval: 0.5,
  padding: 12,
  normBarWidth: 14,
  avgBarWidth: 8,
} as const;

export interface FactorCompareItem {
  name: string;
  /** 班级均分 */
  avg: number;
  /** 全国常模 */
  norm: number;
}

/**
 * 生成「班级各因子均分 vs 全国常模」横向对比条形图 option。
 * - 卡片自带标题与说明，因此不设置 title / 底部说明，只保留精简图例；
 * - 数据按班级均分降序，配合 yAxis.inverse 让高分项排在最上方。
 */
export function buildFactorCompareOption(items: FactorCompareItem[]): EChartsOption {
  const T = FACTOR_COMPARE_THEME;
  const sorted = [...items].sort((a, b) => b.avg - a.avg);
  const categories = sorted.map((item) => item.name);
  // 高于常模用浅金，低于/等于常模用浅蓝；数值标签颜色跟随对应条形
  const averages = sorted.map((item) => {
    const color = item.avg > item.norm ? T.aboveNormBar : T.belowNormBar;
    return { value: item.avg, itemStyle: { color, borderRadius: 3 }, label: { color } };
  });
  const norms = sorted.map((item) => item.norm);

  return {
    backgroundColor: T.background,
    animationDuration: 600,
    // 顶部为图例预留空间，左右各 12px 内边距
    grid: { left: T.padding, right: T.padding + 6, top: 32, bottom: 4, containLabel: true },
    legend: {
      top: 2,
      right: T.padding,
      icon: 'roundRect',
      itemWidth: 12,
      itemHeight: 8,
      itemGap: 12,
      itemStyle: { borderWidth: 0 },
      textStyle: { color: T.textSecondary, fontSize: 10.5 },
      data: ['班级均分', '常模基准'],
    },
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
      max: T.axisMax,
      interval: T.axisInterval,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: T.textSecondary, fontSize: 10 },
      // 网格线为极浅灰蓝虚线，位于条形底层
      splitLine: { lineStyle: { color: T.gridLine, opacity: T.gridOpacity, type: 'dashed' } },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: categories,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: T.textPrimary, fontSize: 10.5, margin: 8 },
    },
    series: [
      {
        name: '常模基准',
        type: 'bar',
        barWidth: T.normBarWidth,
        barGap: '-100%',
        itemStyle: { color: T.normBar, opacity: T.normOpacity, borderRadius: 3 },
        data: norms,
        z: 1,
      },
      {
        name: '班级均分',
        type: 'bar',
        barWidth: T.avgBarWidth,
        barGap: '-100%',
        data: averages,
        z: 2,
        label: {
          show: true,
          position: 'right',
          fontSize: 9.5,
          formatter: (params: { value?: unknown }) => Number(params.value ?? 0).toFixed(2),
        },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: T.threshold, type: 'dashed', opacity: T.thresholdOpacity },
          label: { formatter: '筛查临界值', fontSize: 9, color: T.threshold, position: 'end' },
          data: [{ xAxis: T.thresholdValue }],
        },
      },
    ],
  };
}
