'use client';

import { useEffect, useState } from 'react';

import { csvDateStamp, downloadCsv } from '@/lib/csv';
import type { UnmeasuredStudent } from '@/lib/types';

import styles from './class-dashboard.module.css';

interface UnmeasuredDialogProps {
  open: boolean;
  loading: boolean;
  error: string | null;
  students: UnmeasuredStudent[];
  /** 当前范围应测人数（不含已注销） */
  studentTotal: number;
  /** 应测人数中已完成文本测评的人数 */
  tested: number;
  /** 当前班级筛选值，空表示全部绑定班级 */
  classLabel: string | null;
  onClose: () => void;
  onRetry: () => void;
  /** 批量提醒请求中 */
  reminding: boolean;
  /** 返回 true 表示发送成功，弹窗会清空选中 */
  onRemind: (studentIds: string[]) => Promise<boolean>;
}

/** 未测名单弹窗：只展示与导出，不修改任何学生或报告数据。 */
export function UnmeasuredDialog({
  open, loading, error, students, studentTotal, tested, classLabel,
  onClose, onRetry, reminding, onRemind,
}: UnmeasuredDialogProps) {
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // 名单或班级变化后旧选中项可能已不在列表里，直接清空避免误提醒
  useEffect(() => {
    setSelected(new Set());
  }, [students, open]);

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

  const scope = classLabel || '全部绑定班级';
  const nowSeconds = Math.floor(Date.now() / 1000);
  const isRecent = (student: UnmeasuredStudent) =>
    Boolean(student.last_reminded_at && nowSeconds - student.last_reminded_at < 86400);
  const eligible = students.filter((student) => !isRecent(student));
  const allSelected = eligible.length > 0
    && eligible.every((student) => selected.has(student.student_id));

  const toggleAll = () => {
    setSelected(allSelected
      ? new Set()
      : new Set(eligible.map((student) => student.student_id)));
  };

  const toggleOne = (studentId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(studentId)) {
        next.delete(studentId);
      } else {
        next.add(studentId);
      }
      return next;
    });
  };

  const handleRemind = async () => {
    if (!selected.size || reminding) {
      return;
    }
    const success = await onRemind(Array.from(selected));
    if (success) {
      setSelected(new Set());
    }
  };

  const exportList = () => {
    const rows: (string | number)[][] = [
      ['学号', '姓名', '班级'],
      ...students.map((student) => [
        student.student_no || '—',
        student.student_name,
        student.class,
      ]),
    ];
    downloadCsv(`未测名单_${scope}_${csvDateStamp()}.csv`, rows);
  };

  return (
    <div className={styles.dialogMask} onClick={onClose} role="presentation">
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="unmeasured-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className={styles.dialogHead}>
          <div>
            <div className={styles.dialogTitle} id="unmeasured-title">未测名单</div>
            <div className={styles.dialogSub}>
              {scope} · 共 <b>{loading ? '—' : students.length}</b> 人未完成文本测评
            </div>
          </div>
          <button type="button" className={styles.dialogClose} onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>

        <div className={styles.dialogBody}>
          {loading ? (
            <div className={styles.dialogEmpty}>正在加载未测名单…</div>
          ) : error ? (
            <div className={styles.dialogEmpty}>
              {error}
              <button type="button" className={`${styles.btn} ${styles.btnGhost}`} onClick={onRetry}>
                重试
              </button>
            </div>
          ) : students.length ? (
            <table className={styles.dialogTable}>
              <thead>
                <tr>
                  <th className={styles.checkCell}>
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      disabled={!eligible.length}
                      aria-label="全选未提醒学生"
                    />
                  </th>
                  <th>学号</th>
                  <th>姓名</th>
                  <th>班级</th>
                  <th>提醒</th>
                </tr>
              </thead>
              <tbody>
                {students.map((student) => {
                  const recent = isRecent(student);
                  return (
                    <tr key={student.student_id}>
                      <td className={styles.checkCell}>
                        <input
                          type="checkbox"
                          checked={selected.has(student.student_id)}
                          onChange={() => toggleOne(student.student_id)}
                          disabled={recent}
                          aria-label={`选择 ${student.student_name}`}
                          title={recent ? '24 小时内已提醒' : '选择该学生'}
                        />
                      </td>
                      <td className={styles.cellMuted}>{student.student_no || '—'}</td>
                      <td className={styles.cellStrong}>{student.student_name}</td>
                      <td>{student.class}</td>
                      <td className={styles.cellMuted}>
                        {recent ? '24h 内已提醒' : '未提醒'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className={styles.dialogEmpty}>当前范围没有未测学生</div>
          )}
        </div>

        <div className={styles.dialogFoot}>
          <span className={styles.dialogCount}>
            {loading
              ? '统计中…'
              : `已测 ${tested} / 应测 ${studentTotal} 人${selected.size ? ` · 已选 ${selected.size} 人` : ''}`}
          </span>
          <button
            type="button"
            className={styles.btn}
            disabled={!selected.size || reminding}
            onClick={() => void handleRemind()}
          >
            {reminding ? '提醒中…' : `提醒选中（${selected.size}）`}
          </button>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnGhost}`}
            disabled={loading || Boolean(error) || !students.length}
            onClick={exportList}
          >
            导出名单
          </button>
          <button type="button" className={styles.btn} onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
