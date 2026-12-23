'use client';

import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { AppShell } from '@/components/business/app-shell';
import { AuthGuard } from '@/components/business/auth-guard';
import { PicIcon } from '@/components/business/pic-icon';
import { VoiceInputButton } from '@/components/business/voice-input-button';
import { useConfig } from '@/hooks/use-config';
import { ApiError, del, getJson, postJson } from '@/lib/api';
import type { Appointment, Slot } from '@/lib/types';
import { formatTimestamp, insertAtSelection } from '@/lib/utils';

// 1:1 复刻旧版 static/appointment.html + appointment.css + appointment.js：
// 扁平时段卡、五态中文徽章、白底预约弹窗（事由选填、错误红字内联）、查看详情弹窗、原生确认取消；
// 余量以后端 current_count 计算、取消接口 404/405 回退 DELETE 为已确认新增逻辑，保持不变。

// 预约状态中文标签与配色（与旧版 STATUS_CN/STATUS_CLS 一致）
const STATUS_META: Record<string, { label: string; cls: string }> = {
  pending: { label: '⏳ 待审核', cls: 'ui-st-pending' },
  confirmed: { label: '✅ 已通过', cls: 'ui-st-confirmed' },
  rejected: { label: '❌ 已驳回', cls: 'ui-st-rejected' },
  cancelled: { label: '🚫 学生取消', cls: 'ui-st-cancelled' },
  done: { label: '🎉 已完成', cls: 'ui-st-done' },
};

function statusMeta(status: string) {
  return STATUS_META[status] ?? { label: status, cls: '' };
}

/** 旧接口返回数组，新接口返回 {slots}/{appointments}，两种形态都要兼容。 */
function normalizeList<T>(payload: unknown, key: string): T[] {
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const value = (payload as Record<string, unknown>)[key];
    return Array.isArray(value) ? (value as T[]) : [];
  }
  return [];
}

function remainingOf(slot: Slot): number {
  // 余量以后端 current_count 计算为准，remaining 字段仅作兜底。
  return Math.max(slot.max_capacity - slot.current_count, 0);
}

// 教师审批结果行文案（与旧版 openDetail 一致）
function approvalText(status: string): string {
  if (status === 'rejected') {
    return '❌ 已驳回';
  }
  if (status === 'confirmed' || status === 'done') {
    return '✅ 已通过';
  }
  if (status === 'pending') {
    return '⏳ 等待教师审批';
  }
  return '🚫 学生取消';
}

function AppointmentContent() {
  const queryClient = useQueryClient();
  const configQuery = useConfig();

  const [bookingSlot, setBookingSlot] = useState<Slot | null>(null);
  const [reason, setReason] = useState('');
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);
  const [bookMsg, setBookMsg] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [detailTarget, setDetailTarget] = useState<Appointment | null>(null);
  const [slotDateFrom, setSlotDateFrom] = useState('');
  const [slotDateTo, setSlotDateTo] = useState('');
  const [apptStatusFilter, setApptStatusFilter] = useState('');
  const [apptDateFrom, setApptDateFrom] = useState('');
  const [apptDateTo, setApptDateTo] = useState('');

  const slotsQuery = useQuery({
    queryKey: ['student', 'appointment-slots'],
    queryFn: () => getJson<Slot[] | { slots: Slot[] }>('/api/student/appointment/slots'),
  });
  const appointmentsQuery = useQuery({
    queryKey: ['student', 'appointments'],
    queryFn: () =>
      getJson<Appointment[] | { appointments: Appointment[] }>('/api/student/appointments'),
  });

  const slots = useMemo(
    () => normalizeList<Slot>(slotsQuery.data, 'slots'),
    [slotsQuery.data],
  );
  const appointments = useMemo(
    () => normalizeList<Appointment>(appointmentsQuery.data, 'appointments'),
    [appointmentsQuery.data],
  );

  // 可预约时段按日期区间过滤（date 为 YYYY-MM-DD 字符串，可直接字典序比较）
  const hasSlotDateFilter = Boolean(slotDateFrom || slotDateTo);
  const filteredSlots = useMemo(() => slots.filter((slot) => {
    if (slotDateFrom && slot.date < slotDateFrom) {
      return false;
    }
    if (slotDateTo && slot.date > slotDateTo) {
      return false;
    }
    return true;
  }), [slots, slotDateFrom, slotDateTo]);

  // 我的预约按状态 + 日期区间过滤，清除按钮一键重置全部条件
  const hasApptFilter = Boolean(apptStatusFilter || apptDateFrom || apptDateTo);
  const filteredAppointments = useMemo(() => appointments.filter((appointment) => {
    if (apptStatusFilter && appointment.status !== apptStatusFilter) {
      return false;
    }
    if (apptDateFrom && appointment.date < apptDateFrom) {
      return false;
    }
    if (apptDateTo && appointment.date > apptDateTo) {
      return false;
    }
    return true;
  }), [appointments, apptStatusFilter, apptDateFrom, apptDateTo]);

  const clearSlotDateFilter = () => {
    setSlotDateFrom('');
    setSlotDateTo('');
  };

  const clearApptFilter = () => {
    setApptStatusFilter('');
    setApptDateFrom('');
    setApptDateTo('');
  };

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['student', 'appointment-slots'] });
    void queryClient.invalidateQueries({ queryKey: ['student', 'appointments'] });
  };

  const openBooking = (slot: Slot) => {
    setBookingSlot(slot);
    setReason('');
    setBookMsg('');
  };

  const closeBooking = () => {
    if (submitting) {
      return;
    }
    setBookingSlot(null);
  };

  const handleBook = async () => {
    if (!bookingSlot) {
      return;
    }
    setSubmitting(true);
    setBookMsg('');
    try {
      await postJson<{ ok: boolean }>('/api/student/appointment', {
        slot_id: bookingSlot.id,
        reason: reason.trim(),
      });
      setBookingSlot(null);
      refreshAll();
    } catch (caught) {
      // 旧版口径：错误红字显示在弹窗内，不关闭弹窗
      setBookMsg(caught instanceof ApiError ? caught.message : '网络错误，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async (appointment: Appointment) => {
    // 旧版口径：原生 confirm 确认后才发起取消
    if (!window.confirm('确定取消这条预约吗？')) {
      return;
    }
    try {
      // 后端实际只暴露 DELETE /api/student/appointment/<id>；
      // 先按任务约定的 /cancel 尝试，路由不存在时回退到 DELETE。
      try {
        await postJson<{ ok: boolean }>(
          `/api/student/appointment/${encodeURIComponent(appointment.id)}/cancel`,
        );
      } catch (caught) {
        if (caught instanceof ApiError && (caught.status === 404 || caught.status === 405)) {
          await del<{ ok: boolean }>(
            `/api/student/appointment/${encodeURIComponent(appointment.id)}`,
          );
        } else {
          throw caught;
        }
      }
      refreshAll();
    } catch (caught) {
      window.alert(caught instanceof ApiError ? caught.message : '取消失败');
    }
  };

  return (
    <AppShell
      role="student"
      pageClassName="min-h-screen px-[24px] pb-[60px] pt-[20px]"
      headNavClassName="mb-[12px] flex flex-wrap items-center gap-[10px]"
    >
      <h1 className="ui-page-title">
        <PicIcon name="data_calendar" className="ui-title-icon" color="#1296db" size={28} />
        心理咨询预约
      </h1>
      <p className="ui-page-sub" style={{ marginBottom: 24 }}>
        选择一位咨询师的可约时段，填写预约事由提交；待对方确认后即预约成功。
      </p>

      <h2 className="ui-sec-title">可预约时段</h2>
      <div className="ui-ap-filter">
        <label className="ui-ap-filter-field">
          <span>起始日期</span>
          <input
            type="date"
            value={slotDateFrom}
            onChange={(event) => setSlotDateFrom(event.target.value)}
            aria-label="可预约时段起始日期"
          />
        </label>
        <label className="ui-ap-filter-field">
          <span>截止日期</span>
          <input
            type="date"
            value={slotDateTo}
            onChange={(event) => setSlotDateTo(event.target.value)}
            aria-label="可预约时段截止日期"
          />
        </label>
        <button
          type="button"
          className="ui-ap-filter-clear"
          onClick={clearSlotDateFilter}
          disabled={!hasSlotDateFilter}
        >
          清除
        </button>
        <span className="ui-ap-filter-count">
          显示 {filteredSlots.length} / {slots.length} 个时段
        </span>
      </div>
      <div className="ui-slot-list">
        {slotsQuery.isLoading ? <div className="ui-loading">加载中…</div> : null}
        {slotsQuery.isError ? (
          <p className="ui-empty-tip">加载时段失败，请稍后重试。</p>
        ) : null}
        {!slotsQuery.isLoading && !slotsQuery.isError && slots.length === 0 ? (
          <p className="ui-empty-tip">暂时没有可预约的时段，请稍后再来。</p>
        ) : null}
        {!slotsQuery.isLoading && !slotsQuery.isError
          && slots.length > 0 && filteredSlots.length === 0 ? (
            <p className="ui-empty-tip">
              当前日期筛选下没有可预约的时段，请调整日期或点击「清除」。
            </p>
          ) : null}
        {filteredSlots.map((slot) => {
          const remaining = remainingOf(slot);
          const full = remaining <= 0;
          return (
            <div key={slot.id} className="ui-slot-card">
              <div className="ui-slot-info">
                <span className="ui-slot-teacher">👩‍🏫 {slot.teacher_name}</span>
                <span className="ui-slot-time">
                  📅 {slot.date} {slot.time_slot}
                </span>
                <span>
                  剩余 {remaining}/{slot.max_capacity} 个名额
                </span>
                {slot.note ? <span className="ui-slot-note">💬 {slot.note}</span> : null}
              </div>
              <button
                type="button"
                className="ui-btn-book"
                disabled={full}
                onClick={() => openBooking(slot)}
              >
                {full ? '已满员' : '预约'}
              </button>
            </div>
          );
        })}
      </div>

      <h2 className="ui-sec-title">我的预约</h2>
      <div className="ui-ap-filter">
        <label className="ui-ap-filter-field">
          <span>预约状态</span>
          <select
            value={apptStatusFilter}
            onChange={(event) => setApptStatusFilter(event.target.value)}
            aria-label="按预约状态筛选"
          >
            <option value="">全部状态</option>
            {Object.keys(STATUS_META).map((status) => (
              <option key={status} value={status}>{STATUS_META[status].label}</option>
            ))}
          </select>
        </label>
        <label className="ui-ap-filter-field">
          <span>起始日期</span>
          <input
            type="date"
            value={apptDateFrom}
            onChange={(event) => setApptDateFrom(event.target.value)}
            aria-label="我的预约起始日期"
          />
        </label>
        <label className="ui-ap-filter-field">
          <span>截止日期</span>
          <input
            type="date"
            value={apptDateTo}
            onChange={(event) => setApptDateTo(event.target.value)}
            aria-label="我的预约截止日期"
          />
        </label>
        <button
          type="button"
          className="ui-ap-filter-clear"
          onClick={clearApptFilter}
          disabled={!hasApptFilter}
        >
          清除
        </button>
        <span className="ui-ap-filter-count">
          显示 {filteredAppointments.length} / {appointments.length} 条
        </span>
      </div>
      <div className="ui-appt-list">
        {appointmentsQuery.isLoading ? <div className="ui-loading">加载中…</div> : null}
        {appointmentsQuery.isError ? (
          <p className="ui-empty-tip">加载预约失败，请稍后重试。</p>
        ) : null}
        {!appointmentsQuery.isLoading && !appointmentsQuery.isError && appointments.length === 0 ? (
          <p className="ui-empty-tip">你还没有预约记录。</p>
        ) : null}
        {!appointmentsQuery.isLoading && !appointmentsQuery.isError
          && appointments.length > 0 && filteredAppointments.length === 0 ? (
            <p className="ui-empty-tip">
              没有符合筛选条件的预约记录，请调整条件或点击「清除」。
            </p>
          ) : null}
        {filteredAppointments.map((appointment) => {
          const meta = statusMeta(appointment.status);
          return (
            <div key={appointment.id} className="ui-appt-item">
              <div className="ui-appt-main">
                <span className="ui-appt-who">👩‍🏫 {appointment.teacher_name}</span>
                <span className="ui-appt-time">
                  📅 {appointment.date} {appointment.time_slot}
                </span>
                <span className={`ui-status ${meta.cls}`}>{meta.label}</span>
              </div>
              {appointment.reason ? <p className="ui-appt-reason">事由：{appointment.reason}</p> : null}
              {appointment.reply ? (
                <p className="ui-appt-reply">教师回复：{appointment.reply}</p>
              ) : null}
              <div className="ui-appt-ops">
                <button
                  type="button"
                  className="ui-btn-detail"
                  onClick={() => setDetailTarget(appointment)}
                >
                  查看详情
                </button>
                {appointment.status === 'pending' ? (
                  <button
                    type="button"
                    className="ui-btn-cancel-link"
                    onClick={() => void handleCancel(appointment)}
                  >
                    取消预约
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {/* 预约弹窗（旧版 .modal 结构与文案） */}
      {bookingSlot ? (
        <div
          className="ui-modal-mask"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              closeBooking();
            }
          }}
        >
          <div className="ui-modal">
            <h3>预约心理咨询</h3>
            <p className="ui-modal-slot">
              📅 {bookingSlot.date} {bookingSlot.time_slot} · {bookingSlot.teacher_name}
            </p>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <label style={{ margin: 0 }}>预约事由（选填）</label>
              {configQuery.data?.asr_enabled ? (
                <VoiceInputButton
                  onText={(text) => {
                    const el = reasonRef.current;
                    const { next, cursor } = insertAtSelection(
                      reason, text, el?.selectionStart ?? null, el?.selectionEnd ?? null,
                    );
                    setReason(next);
                    window.requestAnimationFrame(() => {
                      el?.focus();
                      el?.setSelectionRange(cursor, cursor);
                    });
                  }}
                  title="语音填写预约事由"
                />
              ) : null}
            </div>
            <textarea
              ref={reasonRef}
              value={reason}
              placeholder="简单说说你想聊些什么…"
              onChange={(event) => setReason(event.target.value)}
            />
            <div className="ui-modal-ops">
              <button type="button" className="ui-btn-cancel" onClick={closeBooking}>
                取消
              </button>
              <button
                type="button"
                className="ui-btn-ok"
                disabled={submitting}
                onClick={() => void handleBook()}
              >
                确认提交
              </button>
            </div>
            {bookMsg ? <p className="ui-modal-msg">{bookMsg}</p> : null}
          </div>
        </div>
      ) : null}

      {/* 预约详情弹窗：查看教师审批结果 / 驳回备注 */}
      {detailTarget ? (
        <div
          className="ui-modal-mask"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setDetailTarget(null);
            }
          }}
        >
          <div className="ui-modal">
            <h3>预约详情</h3>
            <div className="ui-detail-row">
              <span className="ui-detail-label">教师</span>
              <span>{detailTarget.teacher_name}</span>
            </div>
            <div className="ui-detail-row">
              <span className="ui-detail-label">预约时间</span>
              <span>
                {detailTarget.date} {detailTarget.time_slot}
              </span>
            </div>
            <div className="ui-detail-row">
              <span className="ui-detail-label">当前状态</span>
              <span>
                <span className={`ui-status ${statusMeta(detailTarget.status).cls}`}>
                  {statusMeta(detailTarget.status).label}
                </span>
              </span>
            </div>
            <div className="ui-detail-row">
              <span className="ui-detail-label">提交时间</span>
              <span>{formatTimestamp(detailTarget.created_at)}</span>
            </div>
            <div className="ui-detail-row">
              <span className="ui-detail-label">预约事由</span>
              <span>{detailTarget.reason || '未填写'}</span>
            </div>
            <div className="ui-detail-row">
              <span className="ui-detail-label">教师审批结果</span>
              <span>{approvalText(detailTarget.status)}</span>
            </div>
            <div className="ui-detail-row">
              <span className="ui-detail-label">教师备注</span>
              <span>{detailTarget.reply || '暂无备注'}</span>
            </div>
            <div className="ui-modal-ops">
              <button type="button" className="ui-btn-ok" onClick={() => setDetailTarget(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </AppShell>
  );
}

export default function AppointmentPage() {
  return (
    <AuthGuard role="student">
      <AppointmentContent />
    </AuthGuard>
  );
}
