'use client';

import * as echarts from 'echarts';
import { useEffect, useRef } from 'react';

import { buildFactorCompareOption, type FactorCompareItem } from './factor-compare-option';

interface FactorCompareChartProps {
  items: FactorCompareItem[];
  /** 固定高度；传入 fill 时忽略 */
  height?: number | string;
  /** 撑满父容器剩余高度，用于工作台三栏自适应 */
  fill?: boolean;
}

/** 因子均分 vs 全国常模横向对比条形图（ECharts），适配窄高卡片。 */
export function FactorCompareChart({ items, height = 300, fill = false }: FactorCompareChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReturnType<typeof echarts.init> | null>(null);

  useEffect(() => {
    if (!containerRef.current) {
      return;
    }
    const chart = echarts.init(containerRef.current);
    chartRef.current = chart;
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  // 只依赖数据签名：父组件每次渲染都会生成新数组，避免重复 setOption
  const signature = JSON.stringify(items);
  useEffect(() => {
    const chart = chartRef.current;
    const data = JSON.parse(signature) as FactorCompareItem[];
    if (!chart || data.length === 0) {
      return;
    }
    chart.setOption(buildFactorCompareOption(data), true);
  }, [signature]);

  return (
    <div style={{ position: 'relative', width: '100%', height: fill ? '100%' : height, flex: fill ? 1 : undefined, minHeight: fill ? 0 : undefined }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%', borderRadius: 8, overflow: 'hidden' }} />
      {items.length === 0 ? (
        <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', fontSize: 13, color: '#7B8D9E' }}>
          暂无因子数据
        </div>
      ) : null}
    </div>
  );
}
