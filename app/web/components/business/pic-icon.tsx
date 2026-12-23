import type { CSSProperties } from 'react';

/**
 * 本地图标：用 CSS mask 取图形轮廓，颜色由 currentColor / color 控制。
 * 仅收录已放入 public/pic 的图标；未收录的图标继续沿用原有 SVG、lucide 或 emoji。
 */
const PIC_ICON_FILES = {
  data_bell: 'icon_data_bell.svg',
  data_calendar: 'icon_data_calendar.svg',
  data_calendar_blue: 'icon_data_calendar_blue.svg',
  data_chart: 'icon_data_chart.svg',
  data_check_users: 'icon_data_check_users.svg',
  data_clipboard: 'icon_data_clipboard.svg',
  data_grid: 'icon_data_grid.svg',
  data_pie: 'icon_data_pie.svg',
  data_rank: 'icon_data_rank.svg',
  data_shield: 'icon_data_shield.svg',
  data_trend: 'icon_data_trend.svg',
  data_users: 'icon_data_users.svg',
  data_warning: 'icon_data_warning.svg',
  file_text: 'icon_file_text.svg',
  report_video: 'icon_report_video.svg',
  // ---- 2026-12-21 新增批次：情绪/品牌类为多色图形，不走 mask，勿登记 ----
  nav_home: 'icon_nav_home.svg',
  nav_test_text: 'icon_nav_test_text.svg',
  nav_scl90: 'icon_nav_scl90.svg',
  nav_ai_report: 'icon_nav_ai_report.svg',
  nav_articles: 'icon_nav_articles.svg',
  nav_msg: 'icon_nav_msg.svg',
  nav_profile: 'icon_nav_profile.svg',
  nav_password: 'icon_nav_password.svg',
  nav_logout: 'icon_nav_logout.svg',
  nav_followup: 'icon_nav_followup.svg',
  nav_teacher_msg: 'icon_nav_teacher_msg.svg',
  action_search: 'icon_action_search.svg',
  action_filter: 'icon_action_filter.svg',
  action_clear: 'icon_action_clear.svg',
  action_refresh: 'icon_action_refresh.svg',
  action_export: 'icon_action_export.svg',
  action_download: 'icon_action_download.svg',
  action_upload: 'icon_action_upload.svg',
  action_add: 'icon_action_add.svg',
  action_edit: 'icon_action_edit.svg',
  action_delete: 'icon_action_delete.svg',
  action_save: 'icon_action_save.svg',
  action_send: 'icon_action_send.svg',
  action_copy: 'icon_action_copy.svg',
  action_back: 'icon_action_back.svg',
  action_detail: 'icon_action_detail.svg',
  action_pager_next: 'icon_action_pager_next.svg',
  state_success: 'icon_state_success.svg',
  state_warning: 'icon_state_warning.svg',
  state_error: 'icon_state_error.svg',
  state_info: 'icon_state_info.svg',
  state_loading: 'icon_state_loading.svg',
  state_unread: 'icon_state_unread.svg',
  state_empty: 'icon_state_empty.svg',
  state_network_error: 'icon_state_network_error.svg',
  privacy_lock: 'icon_privacy_lock.svg',
  privacy_eye: 'icon_privacy_eye.svg',
  privacy_eye_off: 'icon_privacy_eye_off.svg',
  privacy_shield: 'icon_privacy_shield.svg',
  privacy_phone: 'icon_privacy_phone.svg',
} as const;

export type PicIconName = keyof typeof PIC_ICON_FILES;

interface PicIconProps {
  name: PicIconName;
  className?: string;
  /** 不传时继承外层颜色；传入后固定为该颜色 */
  color?: string;
  /** 不传时由外层 CSS 控制尺寸 */
  size?: number;
}

export function PicIcon({ name, className, color, size }: PicIconProps) {
  const src = `/pic/${PIC_ICON_FILES[name]}`;
  const style: CSSProperties = {
    display: 'inline-block',
    flex: 'none',
    verticalAlign: 'middle',
    lineHeight: 0,
    backgroundColor: color ?? 'currentColor',
    WebkitMaskImage: `url("${src}")`,
    WebkitMaskRepeat: 'no-repeat',
    WebkitMaskPosition: 'center',
    WebkitMaskSize: 'contain',
    maskImage: `url("${src}")`,
    maskRepeat: 'no-repeat',
    maskPosition: 'center',
    maskSize: 'contain',
  };
  if (color) {
    style.color = color;
  }
  if (size) {
    style.width = size;
    style.height = size;
  }
  return <span className={className} aria-hidden="true" style={style} />;
}
