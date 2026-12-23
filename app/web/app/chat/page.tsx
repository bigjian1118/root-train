'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { AppShell } from '@/components/business/app-shell';
import { AuthGuard } from '@/components/business/auth-guard';
import { MarkdownText } from '@/components/business/markdown-text';
import { PicIcon } from '@/components/business/pic-icon';
import { VoiceInputButton } from '@/components/business/voice-input-button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ShieldAlert } from 'lucide-react';
import { useConfig } from '@/hooks/use-config';
import type { ChatMessage, Citation, Scenario } from '@/lib/types';
import { insertAtSelection } from '@/lib/utils';
import { useAuthStore } from '@/store/use-auth-store';

// 1:1 复刻旧版 static/chat.html + chat.css：全屏双栏（左渐变侧栏场景切换 + 右聊天区）；
// SSE 流式对话、工具状态提示、引用来源、教师拦截为已确认新增逻辑，保持不变。

// /api/config 不可用时仍要能对话，键名必须与后端 SCENARIOS 一致。
const FALLBACK_SCENARIOS: Scenario[] = [
  { key: 'primary_student', name: '小学生', desc: '用简单易懂的话陪你聊聊' },
  { key: 'junior_student', name: '中学生', desc: '学业与成长中的烦恼' },
  { key: 'college_student', name: '大学生', desc: '人际、情绪与未来规划' },
];

// 工具调用期间的状态条文案；未命中的工具统一显示通用提示。
const TOOL_LABELS: Record<string, string> = {
  rag_search: '正在检索知识库…',
  get_user_report: '正在查询测评记录…',
  save_report: '正在保存测评报告…',
  calculate_score: '正在计算因子分…',
};

const DEFAULT_SCENARIO = 'college_student';
// 与旧版 showToast 一致：提示 3.2s 后自动隐藏。
const TOAST_DURATION_MS = 3200;
// 浏览器可能把多个 SSE 事件合并到同一帧渲染，前端按字排队渲染，保证逐字显示效果。
const CHAR_RENDER_INTERVAL_MS = 16;

interface DeltaPayload {
  content?: string;
}

interface DonePayload {
  citations?: Citation[];
}

interface ErrorPayload {
  message?: string;
}

interface RiskAlertPayload {
  level?: string;
  title?: string;
  hotline?: string;
}

interface ToolCallPayload {
  name?: string;
}

/** EventSource 的自定义事件统一是 MessageEvent，浏览器 error 事件没有 data。 */
function parseEventPayload<T>(event: Event): T | null {
  const raw = (event as MessageEvent).data;
  if (typeof raw !== 'string' || !raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function appendToLastAssistant(
  messages: ChatMessage[],
  updater: (message: ChatMessage) => ChatMessage,
): ChatMessage[] {
  const next = [...messages];
  for (let index = next.length - 1; index >= 0; index -= 1) {
    if (next[index].role === 'assistant') {
      next[index] = updater(next[index]);
      break;
    }
  }
  return next;
}

function MessageBubble({ message }: { message: ChatMessage }) {
  const isUser = message.role === 'user';
  return (
    <>
      <div className={isUser ? 'ui-msg user' : 'ui-msg'}>
        <div className="ui-msg-avatar" aria-hidden>
          {isUser ? '🙂' : '🌤'}
        </div>
        {isUser ? (
          <div className="ui-bubble">{message.content}</div>
        ) : message.content ? (
          <div className="ui-bubble md-out">
            <MarkdownText content={message.content} />
          </div>
        ) : (
          <div className="ui-bubble">
            <span className="ui-typing-dot" />
            <span className="ui-typing-dot" />
            <span className="ui-typing-dot" />
          </div>
        )}
      </div>
      {message.citations && message.citations.length > 0 ? (
        <div className="ui-cite-box" style={{ marginLeft: 48 }}>
          <p style={{ marginBottom: 4 }}>📖 引用来源</p>
          {message.citations.map((citation, index) => (
            <p key={`${citation.source_id}-${index}`}>· {citation.title || citation.source_id}</p>
          ))}
        </div>
      ) : null}
    </>
  );
}

function ChatContent() {
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const configQuery = useConfig();

  const [scenarioKey, setScenarioKey] = useState(DEFAULT_SCENARIO);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [toastText, setToastText] = useState('');
  const [riskAlert, setRiskAlert] = useState<RiskAlertPayload | null>(null);
  // 流式失败时的重发文本：非空即在消息列表尾部渲染"重试"卡片
  const [failedText, setFailedText] = useState('');
  const sourceRef = useRef<EventSource | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingCharsRef = useRef<string[]>([]);
  const drainTimerRef = useRef<number | null>(null);
  const pendingDoneRef = useRef(false);
  const pendingCitationsRef = useRef<Citation[]>([]);

  const scenarios = configQuery.data?.scenarios?.length
    ? configQuery.data.scenarios
    : FALLBACK_SCENARIOS;
  const currentScenario = scenarios.find((item) => item.key === scenarioKey) ?? scenarios[0];

  useEffect(() => {
    if (!toastText) {
      return;
    }
    const timer = window.setTimeout(() => setToastText(''), TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [toastText]);

  // 组件卸载或切换场景时必须关闭连接，否则后端生成器会一直挂起。
  useEffect(() => {
    return () => {
      sourceRef.current?.close();
      sourceRef.current = null;
      if (drainTimerRef.current !== null) {
        window.clearInterval(drainTimerRef.current);
        drainTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (list) {
      list.scrollTop = list.scrollHeight;
    }
  }, [messages, statusText]);

  const cancelDrain = () => {
    if (drainTimerRef.current !== null) {
      window.clearInterval(drainTimerRef.current);
      drainTimerRef.current = null;
    }
    pendingCharsRef.current = [];
    pendingDoneRef.current = false;
    pendingCitationsRef.current = [];
  };

  const finishRendering = () => {
    const citations = pendingCitationsRef.current;
    pendingDoneRef.current = false;
    pendingCitationsRef.current = [];
    if (citations.length > 0) {
      setMessages((prev) =>
        appendToLastAssistant(prev, (message) => ({ ...message, citations })),
      );
    }
    setStreaming(false);
    setStatusText('');
  };

  const ensureDrain = () => {
    if (drainTimerRef.current !== null) {
      return;
    }
    drainTimerRef.current = window.setInterval(() => {
      const ch = pendingCharsRef.current.shift();
      if (ch !== undefined) {
        setMessages((prev) =>
          appendToLastAssistant(prev, (message) => ({
            ...message,
            content: message.content + ch,
          })),
        );
      }
      if (pendingCharsRef.current.length === 0) {
        window.clearInterval(drainTimerRef.current as number);
        drainTimerRef.current = null;
        if (pendingDoneRef.current) {
          finishRendering();
        }
      }
    }, CHAR_RENDER_INTERVAL_MS);
  };

  const closeEventSource = () => {
    sourceRef.current?.close();
    sourceRef.current = null;
  };

  const closeStream = () => {
    closeEventSource();
    cancelDrain();
    setStreaming(false);
    setStatusText('');
  };

  /** 用户主动停止：断开 SSE，保留已生成的部分内容；空占位气泡移除。 */
  const handleStop = () => {
    closeStream();
    setMessages((prev) => {
      const next = [...prev];
      const last = next[next.length - 1];
      if (last && last.role === 'assistant' && !last.content) {
        next.pop();
      }
      return next;
    });
  };

  const sendText = (text: string) => {
    if (!text || streaming) {
      return;
    }

    setToastText('');
    setFailedText('');
    cancelDrain();
    // 重试发送历史文本时不清空用户正在编辑的输入框
    setInput((prev) => (prev.trim() === text ? '' : prev));
    setStreaming(true);
    setStatusText('正在思考…');

    // history 只传此前已完成的多轮对话，本轮内容走 content 参数，避免后端重复拼接。
    const history = messages
      .filter((message) => message.content && message.role !== 'system')
      .map((message) => ({ role: message.role, content: message.content }));

    setMessages((prev) => [
      ...prev,
      { role: 'user', content: text },
      { role: 'assistant', content: '' },
    ]);

    const query = new URLSearchParams({
      scenario: scenarioKey,
      content: text,
      history: JSON.stringify(history),
    });
    const source = new EventSource(`/api/chat/stream?${query.toString()}`);
    sourceRef.current = source;

    source.addEventListener('meta', () => setStatusText(''));
    source.addEventListener('tool_call', (event) => {
      const payload = parseEventPayload<ToolCallPayload>(event);
      const name = payload?.name ?? '';
      setStatusText(TOOL_LABELS[name] ?? '正在准备资料…');
    });
    source.addEventListener('tool_result', () => setStatusText('正在整理回答…'));
    source.addEventListener('delta', (event) => {
      const payload = parseEventPayload<DeltaPayload>(event);
      const piece = payload?.content ?? '';
      if (!piece) {
        return;
      }
      setStatusText('');
      pendingCharsRef.current.push(...Array.from(piece));
      ensureDrain();
    });
    source.addEventListener('done', (event) => {
      const payload = parseEventPayload<DonePayload>(event);
      // 先关闭 SSE，避免服务端结束后 EventSource 自动重连；队列中的字符继续逐字渲染。
      closeEventSource();
      pendingCitationsRef.current = payload?.citations ?? [];
      pendingDoneRef.current = true;
      if (pendingCharsRef.current.length === 0) {
        finishRendering();
      }
    });
    source.addEventListener('risk_alert', (event) => {
      const payload = parseEventPayload<RiskAlertPayload>(event);
      if (payload?.level === 'high') {
        setRiskAlert(payload);
      }
    });
    source.addEventListener('error', (event) => {
      const payload = parseEventPayload<ErrorPayload>(event);
      const message =
        payload?.message ?? '连接中断，可能是后端未启动或网络异常，请稍后重试。';
      setToastText(message);
      // 失败时移除空的 AI 占位气泡并记住原文，列表尾部出现"重试"卡片
      setMessages((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.role === 'assistant' && !last.content) {
          next.pop();
        }
        return next;
      });
      setFailedText(text);
      closeStream();
    });
  };

  const handleSend = () => sendText(input.trim());

  const handleClear = () => {
    closeStream();
    setMessages([]);
    setToastText('');
    setRiskAlert(null);
    setFailedText('');
  };

  if (user?.role === 'teacher') {
    return (
      <AppShell role="student">
        <Alert variant="warning">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>该功能仅向学生开放</AlertTitle>
          <AlertDescription>教师账号仅保留查看班级测试情况功能</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  return (
    <AppShell bare>
      <div className="ui-chat-layout">
        <aside className="ui-chat-sidebar">
          <div className="ui-chat-headnav">
            <button type="button" className="ui-chat-back" onClick={() => router.back()}>
              ← 返回上一页
            </button>
            <Link href="/" className="ui-chat-back-link">
              返回首页
            </Link>
          </div>
          <h1 className="ui-chat-brand">
            <PicIcon name="nav_ai_report" className="ui-title-icon" color="#f0dca0" size={22} />
            心语助手
          </h1>
          <p className="ui-chat-tip">选择你的身份场景，获得更贴合的陪伴</p>
          <div className="ui-scenario-list">
            {scenarios.map((scenario) => (
              <button
                key={scenario.key}
                type="button"
                className={
                  scenario.key === currentScenario?.key ? 'ui-scenario-btn active' : 'ui-scenario-btn'
                }
                onClick={() => setScenarioKey(scenario.key)}
              >
                {scenario.name}
                <small>{scenario.desc}</small>
              </button>
            ))}
          </div>
          <button type="button" className="ui-clear-btn" onClick={handleClear}>
            🗑 清空会话
          </button>
          {configQuery.data?.mock ? <div className="ui-mock-badge">MOCK 演示模式</div> : null}
        </aside>

        <main className="ui-chat-main">
          <div className="ui-chat-headbar">当前场景：{currentScenario?.name ?? '大学生'}</div>
          {/* 高危预警强警示横幅 */}
          {riskAlert && (
            <div
              style={{
                position: 'relative',
                background: 'linear-gradient(90deg, #dc2626 0%, #b91c1c 100%)',
                color: '#fff',
                padding: '16px 20px',
                margin: 0,
                fontWeight: 600,
                fontSize: 15,
                lineHeight: 1.6,
                boxShadow: '0 2px 8px rgba(220, 38, 38, 0.3)',
              }}
            >
              <div style={{ marginBottom: 8, fontSize: 16 }}>
                ⚠️ {riskAlert.title}
              </div>
              <div style={{ fontSize: 14, opacity: 0.95 }}>
                {riskAlert.hotline?.split('\n').map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setRiskAlert(null)}
                style={{
                  position: 'absolute',
                  top: 8,
                  right: 12,
                  background: 'transparent',
                  border: 'none',
                  color: '#fff',
                  fontSize: 20,
                  cursor: 'pointer',
                  opacity: 0.7,
                }}
                aria-label="关闭"
              >
                ×
              </button>
            </div>
          )}
          {/* 新增功能保持：AI 内容免责提示 */}
          <Alert variant="info" className="m-0 rounded-none border-x-0 border-t-0">
            <ShieldAlert className="h-4 w-4" />
            <AlertTitle>AI 生成内容仅供参考</AlertTitle>
            <AlertDescription>
              心语助手不能替代心理咨询或医疗诊断。若你出现持续的情绪困扰，请及时联系学校心理老师，
              或拨打全国心理援助热线 12356。
            </AlertDescription>
          </Alert>
          <div className="ui-msg-list" ref={listRef}>
            {messages.length === 0 ? (
              <div className="ui-msg">
                <div className="ui-msg-avatar">🌤</div>
                <div className="ui-bubble">
                  你好呀，我是心语助手。选择左侧的身份场景，就可以开始和我聊心事啦～
                </div>
              </div>
            ) : (
              messages.map((message, index) => (
                <MessageBubble key={`${message.role}-${index}`} message={message} />
              ))
            )}
            {statusText ? (
              <p className="ui-chat-tip" style={{ color: '#5b7688', marginLeft: 48 }}>
                {statusText}
              </p>
            ) : null}
            {/* 失败重试卡片：保留上次输入，一键重发 */}
            {failedText && !streaming ? (
              <div
                style={{
                  marginLeft: 48, marginTop: 8, padding: '10px 14px',
                  borderRadius: 12, border: '1px solid rgba(220,38,38,0.35)',
                  background: 'rgba(220,38,38,0.06)', fontSize: 13,
                }}
              >
                <div style={{ marginBottom: 8, color: '#b91c1c' }}>
                  ⚠️ 这条回复生成失败了：「{failedText.slice(0, 30)}{failedText.length > 30 ? '…' : ''}」
                </div>
                <button
                  type="button"
                  className="ui-send-btn"
                  style={{ padding: '6px 16px', fontSize: 13 }}
                  onClick={() => sendText(failedText)}
                >
                  🔄 重新发送
                </button>
                <button
                  type="button"
                  onClick={() => setFailedText('')}
                  style={{
                    marginLeft: 10, border: 'none', background: 'transparent',
                    cursor: 'pointer', fontSize: 13, color: '#5b7688', textDecoration: 'underline',
                  }}
                >
                  忽略
                </button>
              </div>
            ) : null}
          </div>
          <div className="ui-input-bar">
            {configQuery.data?.asr_enabled ? (
              <VoiceInputButton
                onText={(text) => {
                  const el = inputRef.current;
                  const { next, cursor } = insertAtSelection(
                    input, text, el?.selectionStart ?? null, el?.selectionEnd ?? null,
                  );
                  setInput(next);
                  window.requestAnimationFrame(() => {
                    el?.focus();
                    el?.setSelectionRange(cursor, cursor);
                  });
                }}
                disabled={streaming}
                title="语音输入"
              />
            ) : null}
            <textarea
              ref={inputRef}
              className="ui-chat-input"
              value={input}
              rows={1}
              placeholder="输入你想说的话，Enter 发送"
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                // Enter 发送，Shift+Enter 换行，与旧版交互保持一致。
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  handleSend();
                }
              }}
              disabled={streaming}
            />
            {streaming ? (
              // 流式期间发送键变"停止"：随时中断生成，保留已输出内容
              <button type="button" className="ui-send-btn" onClick={handleStop}>
                ⏹ 停止
              </button>
            ) : (
              <button
                type="button"
                className="ui-send-btn"
                onClick={handleSend}
                disabled={!input.trim()}
              >
                发送
              </button>
            )}
          </div>
        </main>
      </div>
      {toastText ? <div className="ui-toast">{toastText}</div> : null}
    </AppShell>
  );
}

export default function ChatPage() {
  return (
    <AuthGuard role="student">
      <ChatContent />
    </AuthGuard>
  );
}
