'use client';

import * as echarts from 'echarts';
import { useEffect, useRef } from 'react';

import { buildFactorRankOption, type FactorRankItem } from './factor-rank-option';

interface FactorRankChartProps {
  items: FactorRankItem[];
  /** 固定高度；传入 fill 时忽略 */
  height?: number | string;
  /** 撑满父容器剩余高度，用于工作台三栏自适应 */
  fill?: boolean;
  /** 点击因子柱条回调，用于按因子筛选明细 */
  onSelect?: (name: string) => void;
}

/** 因子异常排行横向条形图（ECharts），按 Z 降序、按严重程度着色。 */
export function FactorRankChart({ items, height = 340, fill = false, onSelect }: FactorRankChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<ReturnType<typeof echarts.init> | null>(null);
  const onSelectRef = useRef(onSelect);

  // 回调放 ref，避免点击处理函数被频繁重建
  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    if (!containerRef.current) {
      return;
    }
    const chart = echarts.init(containerRef.current);
    chartRef.current = chart;
    chart.on('click', (params) => {
      if (typeof params.name === 'string' && params.name) {
        onSelectRef.current?.(params.name);
      }
    });
    chart.on('mouseover', (params) => {
      chart.getZr().setCursorStyle(params.componentType === 'series' ? 'pointer' : 'default');
    });
    chart.on('mouseout', () => chart.getZr().setCursorStyle('default'));
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  // 只依赖数据签名，父组件重渲染时不重复 setOption
  const signature = JSON.stringify(items);
  useEffect(() => {
    const chart = chartRef.current;
    const data = JSON.parse(signature) as FactorRankItem[];
    if (!chart || data.length === 0) {
      return;
    }
    chart.setOption(buildFactorRankOption(data), true);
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
