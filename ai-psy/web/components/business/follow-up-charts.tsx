'use client';

import type { FactorCompareDatum, RiskFlowDatum, TypeEffectDatum } from '@/lib/follow-up';
import { RISK_LABELS } from '@/lib/follow-up';

import styles from './follow-up-charts.module.css';

/** 干预前后核心因子对比：横向分组柱，展示均分变化。 */
export function FactorCompareChart({ data }: { data: FactorCompareDatum[] }) {
  const max = Math.max(1, ...data.flatMap((item) => [item.before, item.after]));
  return (
    <section className={styles.chart}>
      <header className={styles.chartHead}>
        <h3 className={styles.chartTitle}>干预前后核心因子对比</h3>
        <div className={styles.legend}>
          <span><i className={styles.dotBefore} />干预前</span>
          <span><i className={styles.dotAfter} />干预后</span>
        </div>
      </header>
      {data.length === 0 ? (
        <p className={styles.empty}>暂无同时具备干预前、后报告的学生</p>
      ) : data.map((item) => (
        <div key={item.name} className={styles.row}>
          <span className={styles.rowLabel}>{item.name}</span>
          <div className={styles.bars}>
            <div className={styles.barLine}>
              <div className={styles.before} style={{ width: `${(item.before / max) * 100}%` }} />
              <span className={styles.value}>{item.before.toFixed(2)}</span>
            </div>
            <div className={styles.barLine}>
              <div className={styles.after} style={{ width: `${(item.after / max) * 100}%` }} />
              <span className={styles.value}>{item.after.toFixed(2)}</span>
            </div>
          </div>
        </div>
      ))}
    </section>
  );
}

const FLOW_SEGMENTS = [
  { key: 'down', label: '降级', className: styles.segDown },
  { key: 'same', label: '持平', className: styles.segSame },
  { key: 'up', label: '升级', className: styles.segUp },
  { key: 'unreviewed', label: '未复评', className: styles.segUnreviewed },
] as const;

/** 风险等级变化分布：按干预前等级分组，堆叠展示干预后流向。 */
export function RiskFlowChart({ data }: { data: RiskFlowDatum[] }) {
  const total = data.reduce(
    (sum, row) => sum + row.down + row.same + row.up + row.unreviewed, 0,
  );
  return (
    <section className={styles.chart}>
      <header className={styles.chartHead}>
        <h3 className={styles.chartTitle}>风险等级变化分布</h3>
        <div className={styles.legend}>
          {FLOW_SEGMENTS.map((segment) => (
            <span key={segment.key}><i className={segment.className} />{segment.label}</span>
          ))}
        </div>
      </header>
      {total === 0 ? (
        <p className={styles.empty}>暂无干预前报告，无法统计风险流向</p>
      ) : data.map((row) => {
        const rowTotal = row.down + row.same + row.up + row.unreviewed;
        return (
          <div key={row.level} className={styles.flowRow}>
            <div className={styles.flowHead}>
              <span>{RISK_LABELS[row.level]}</span>
              <span>{rowTotal} 人</span>
            </div>
            <div className={styles.stack}>
              {rowTotal === 0 ? null : FLOW_SEGMENTS.map((segment) => {
                const value = row[segment.key];
                return value > 0 ? (
                  <i
                    key={segment.key}
                    className={segment.className}
                    style={{ width: `${(value / rowTotal) * 100}%` }}
                    title={`${segment.label} ${value} 人`}
                  />
                ) : null;
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}

/** AI 建议类型效果对比：各类型改善率，样本数不足时也能看出分布。 */
export function TypeEffectChart({ data }: { data: TypeEffectDatum[] }) {
  return (
    <section className={styles.chart}>
      <header className={styles.chartHead}>
        <h3 className={styles.chartTitle}>AI 建议类型效果对比</h3>
        <span className={styles.chartHint}>仅统计已填写类型且有复评的跟进单</span>
      </header>
      {data.length === 0 ? (
        <p className={styles.empty}>暂无已分类且有复评的跟进单</p>
      ) : data.map((item) => (
        <div key={item.type} className={styles.row}>
          <span className={styles.rowLabel}>{item.label}</span>
          <div className={styles.bars}>
            <div className={styles.barLine}>
              <div
                className={styles.after}
                style={{ width: `${(item.rate ?? 0) * 100}%`, minWidth: 4 }}
              />
              <span className={styles.value}>
                {item.rate == null ? '—' : `${Math.round(item.rate * 100)}%`}
              </span>
            </div>
            <span className={styles.chartHint}>改善 {item.improved} / {item.total} 人</span>
          </div>
        </div>
      ))}
    </section>
  );
}
