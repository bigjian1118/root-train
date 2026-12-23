'use client';

import { ArrowLeft } from 'lucide-react';
import { useRouter } from 'next/navigation';

import { cn } from '@/lib/utils';

interface BackButtonProps {
  /** 无浏览器历史（新标签页/外链直达）时的兜底返回地址；不传则不渲染，用于默认入口页隐藏按钮 */
  fallbackHref?: string;
  label?: string;
  className?: string;
}

/**
 * 路由级页面统一返回按钮。
 * 优先 router.back() 保留上一页筛选/下钻/滚动状态；无历史时跳转 fallbackHref。
 * 点击逻辑放在事件处理器内，避免首帧 SSR 判断与真实历史不一致。
 */
export function BackButton({ fallbackHref, label = '返回', className }: BackButtonProps) {
  const router = useRouter();

  if (!fallbackHref) {
    return null;
  }

  const handleBack = () => {
    // Next.js 在 history.state.idx 记录站内导航序号；直达或新标签页时为 0/undefined
    const hasHistory = typeof window !== 'undefined' && (window.history.state?.idx ?? 0) > 0;
    if (hasHistory) {
      router.back();
      return;
    }
    router.replace(fallbackHref);
  };

  return (
    <button
      type="button"
      className={cn('ui-page-back', className)}
      aria-label={label}
      onClick={handleBack}
    >
      <ArrowLeft size={16} aria-hidden="true" />
      {label}
    </button>
  );
}
