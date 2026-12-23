'use client';

import { useEffect } from 'react';

import { MarkdownText } from '@/components/business/markdown-text';
import type { ClassBriefingResponse } from '@/lib/types';

import styles from './class-dashboard.module.css';

interface ClassBriefingDialogProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  data: ClassBriefingResponse | null;
  onClose: () => void;
  onRetry: () => void;
}

/** AI 班级简报：只展示聚合结论，导出走浏览器打印，不额外落库。 */
export function ClassBriefingDialog({
  open, loading, error, data, onClose, onRetry,
}: ClassBriefingDialogProps) {
  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div className={styles.dialogMask} onClick={onClose} role="presentation">
      <div
        className={`${styles.dialog} ${styles.briefingDialog} briefing-print-area`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="class-briefing-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.dialogHead}>
          <div>
            <div className={styles.dialogTitle} id="class-briefing-title">AI 班级心理简报</div>
            <div className={styles.dialogSub}>
              {data ? `${data.class} · ${data.range}` : '按当前筛选口径生成，仅含聚合数据'}
            </div>
          </div>
          <button
            type="button"
            className={`${styles.dialogClose} briefing-no-print`}
            onClick={onClose}
            aria-label="关闭"
          >
            ×
          </button>
        </div>

        <div className={`${styles.dialogBody} ${styles.briefingBody} briefing-print-body`}>
          {loading ? (
            <div className={styles.dialogEmpty}>正在汇总班级数据并生成简报…</div>
          ) : error ? (
            <div className={styles.dialogEmpty}>
              {error}
              <button type="button" className={`${styles.btn} ${styles.btnGhost}`} onClick={onRetry}>
                重试
              </button>
            </div>
          ) : data ? (
            <MarkdownText content={data.content} />
          ) : (
            <div className={styles.dialogEmpty}>暂未生成简报，请点击重试。</div>
          )}
        </div>

        <div className={`${styles.dialogFoot} briefing-no-print`}>
          <span className={styles.dialogCount}>
            {data ? (data.source === 'ai' ? 'AI 生成 · 仅供参考' : '规则兜底 · AI 暂不可用') : '等待生成'}
          </span>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnGhost}`}
            disabled={loading || !data}
            onClick={() => window.print()}
          >
            导出 PDF
          </button>
          <button type="button" className={styles.btn} onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
