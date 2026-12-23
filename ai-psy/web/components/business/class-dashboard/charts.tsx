'use client';

/**
 * 班级概览底部图表：完成率 / 阳性检出率 / 总分分布。
 * 手写 SVG、零依赖；配色与设计稿的浅蓝 + 浅绿 + 浅金一致。
 */

const C = {
  green: '#88D0B0',
  blue: '#6AA9E0',
  gold: '#E8C872',
  orange: '#EEA27B',
  ink: '#33475B',
  soft: '#7A8FA6',
  faint: '#9AAEC2',
  line: '#E7EFF7',
  grid: '#F3F8FB',
};

/** 单指标班级柱状图（百分比）：完成率、阳性检出率各用一张。 */
export function SingleBarChart({
  items,
  color,
  activeLabel,
  onItemClick,
}: {
  items: { label: string; value: number }[];
  color: string;
  /** 当前顶部班级筛选值，非当前班级柱条淡化显示 */
  activeLabel?: string | null;
  /** 点击柱条回调，用于同步顶部班级筛选 */
  onItemClick?: (label: string) => void;
}) {
  const width = 620;
  const base = 200;
  const top = 20;
  const left = 48;
  const right = 600;
  const max = 100;
  const y = (value: number) => base - (value / max) * (base - top);
  const slot = items.length > 0 ? (right - left) / items.length : 0;
  const barW = Math.min(42, slot * 0.55);
  const gradientId = `bar-${color.replace('#', '')}`;

  return (
    <svg viewBox={`0 0 ${width} 240`} style={{ width: '100%', height: 'auto' }}>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0%" stopColor={color} stopOpacity="0.55" />
          <stop offset="100%" stopColor={color} stopOpacity="1" />
        </linearGradient>
      </defs>
      {[0, 25, 50, 75, 100].map((tick) => (
        <g key={tick}>
          <line
            x1={left}
            y1={y(tick)}
            x2={right}
            y2={y(tick)}
            stroke={tick === 0 ? C.line : C.grid}
            strokeDasharray={tick === 0 ? undefined : '3 4'}
          />
          <text x={left - 8} y={y(tick) + 4} textAnchor="end" fontSize={11} fill={C.faint}>
            {tick}
          </text>
        </g>
      ))}
      {items.map((item, index) => {
        const cx = left + slot * index + slot / 2;
        return (
          <g
            key={item.label}
            role={onItemClick ? 'button' : undefined}
            tabIndex={onItemClick ? 0 : undefined}
            onClick={onItemClick ? () => onItemClick(item.label) : undefined}
            onKeyDown={onItemClick ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onItemClick(item.label);
              }
            } : undefined}
            style={{
              cursor: onItemClick ? 'pointer' : undefined,
              opacity: activeLabel && activeLabel !== item.label ? 0.45 : 1,
            }}
          >
            <title>{onItemClick ? `点击只查看${item.label}` : item.label}</title>
            <rect
              x={cx - barW / 2}
              y={y(item.value)}
              width={barW}
              height={Math.max(0, base - y(item.value))}
              rx={4}
              fill={`url(#${gradientId})`}
            />
            <text x={cx} y={y(item.value) - 6} textAnchor="middle" fontSize={11} fill={C.soft}>
              {item.value.toFixed(1)}%
            </text>
            <text x={cx} y={base + 17} textAnchor="middle" fontSize={11} fill={C.soft}>
              {item.label}
            </text>
          </g>
        );
      })}
      <line x1={left} y1={base} x2={right} y2={base} stroke={C.line} />
      <line x1={left} y1={top} x2={left} y2={base} stroke={C.line} />
      <text x={(left + right) / 2} y={228} textAnchor="middle" fontSize={11} fill={C.faint}>
        班级 · 纵轴 = 百分比
      </text>
    </svg>
  );
}

/** 总分区间分布：分箱边界与四级风险阈值一致，≥250 为高危来源段。 */
const SCORE_BIN_COLORS: Record<string, string> = {
  '<160': C.green,
  '160-199': '#8FC6E8',
  '200-249': C.gold,
  '250-299': C.orange,
  '≥300': '#E48F6A',
};

export function ScoreHistogram({ bins }: { bins: { label: string; count: number }[] }) {
  const width = 460;
  const base = 190;
  const top = 26;
  const left = 46;
  const right = 446;
  const maxCount = Math.max(50, ...bins.map((bin) => bin.count));
  const scale = (maxCount / 4) * 4; // 网格按 1/4 高度取整更稳
  const y = (value: number) => base - (value / scale) * (base - top);
  const slot = bins.length > 0 ? (right - left) / bins.length : 0;
  const barW = Math.min(66, slot * 0.85);
  const ticks = [0, 1, 2, 3, 4].map((step) => Math.round((scale / 4) * step));

  return (
    <svg viewBox={`0 0 ${width} 260`} style={{ width: '100%', height: 'auto' }}>
      <defs>
        {bins.map((bin, index) => (
          <linearGradient key={bin.label} id={`score-${index}`} x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor={SCORE_BIN_COLORS[bin.label] ?? C.blue} stopOpacity="0.55" />
            <stop offset="100%" stopColor={SCORE_BIN_COLORS[bin.label] ?? C.blue} stopOpacity="1" />
          </linearGradient>
        ))}
      </defs>
      {ticks.map((tick, index) => (
        <g key={tick}>
          <line
            x1={left}
            y1={y(tick)}
            x2={right}
            y2={y(tick)}
            stroke={index === 0 ? C.line : C.grid}
            strokeDasharray={index === 0 ? undefined : '3 4'}
          />
          <text x={left - 6} y={y(tick) + 4} textAnchor="end" fontSize={11} fill={C.faint}>
            {tick}
          </text>
        </g>
      ))}
      <line x1={left} y1={top} x2={left} y2={base} stroke={C.line} />
      {bins.map((bin, index) => {
        const cx = left + slot * index + slot / 2;
        return (
          <g key={bin.label}>
            <rect
              x={cx - barW / 2}
              y={y(bin.count)}
              width={barW}
              height={Math.max(0, base - y(bin.count))}
              rx={5}
              fill={`url(#score-${index})`}
            />
            <text x={cx} y={y(bin.count) - 6} textAnchor="middle" fontSize={11} fill={C.soft}>
              {bin.count}
            </text>
            <text x={cx} y={base + 17} textAnchor="middle" fontSize={11} fill={C.soft}>
              {bin.label}
            </text>
          </g>
        );
      })}
      <text x={(left + right) / 2} y={248} textAnchor="middle" fontSize={11} fill={C.faint}>
        总分区间（分）· 纵轴 = 人数
      </text>
    </svg>
  );
}
