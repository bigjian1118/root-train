'use client';

// 全局路由错误边界：任意页面渲染期异常都落到这里，避免白屏整页崩溃；
// 提供"重试"（Next 注入的 reset 重新渲染该段）与"回首页"两条出路。
import { useEffect } from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // digest 可用于与后端日志对账，暂只留控制台输出
    console.error('[page-error]', error.digest, error.message);
  }, [error]);

  return (
    <div style={{ minHeight: '60vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, padding: 24, textAlign: 'center' }}>
      <div style={{ fontSize: 44 }}>🌧</div>
      <h2 style={{ fontSize: 20, margin: 0 }}>页面出了点小状况</h2>
      <p style={{ fontSize: 14, opacity: 0.75, maxWidth: 420, lineHeight: 1.7 }}>
        别担心，你的数据都在本地。可以点击下方按钮重试，或返回首页继续其他功能。
      </p>
      <div style={{ display: 'flex', gap: 12 }}>
        <button
          type="button"
          onClick={reset}
          style={{ padding: '8px 22px', borderRadius: 10, border: 'none', cursor: 'pointer', background: '#7c9ff5', color: '#fff', fontSize: 14 }}
        >
          重试
        </button>
        <a
          href="/"
          style={{ padding: '8px 22px', borderRadius: 10, border: '1px solid rgba(124,159,245,0.5)', color: '#5b7688', fontSize: 14, textDecoration: 'none' }}
        >
          返回首页
        </a>
      </div>
    </div>
  );
}
