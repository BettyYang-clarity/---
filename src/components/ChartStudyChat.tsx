import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Loader2,
  MessageCircle,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  AIChatMessage,
  ClientProfile,
  HolisticChartSummaryPayload,
  HoroscopeScope,
} from '../types/holistic';
import { SCOPE_LABELS } from '../engines/holisticPayload';
import { SafeMarkdown } from './SafeMarkdown';

export type StudySystemType = 'ziwei' | 'bazi' | 'tarot';
export type StudyLearningStyle = 'teach' | 'client_script';

interface ChartStudyChatProps {
  system: StudySystemType;
  client: ClientProfile;
  activeScope: HoroscopeScope;
  payload: HolisticChartSummaryPayload;
  selectedContextLabel?: string;
  selectedContextDetail?: string;
  quickPrompts: string[];
}

const SYSTEM_TITLES: Record<
  StudySystemType,
  { title: string; subtitle: string; accent: string }
> = {
  ziwei: {
    title: '紫微斗數｜單盤學習與追問助手',
    subtitle: '專注解析此盤宮位、三方四正、空宮借星與勸學齋四化飛星邏輯',
    accent: 'text-[#152924]',
  },
  bazi: {
    title: '子平八字｜單盤學習與追問助手',
    subtitle: '專注解析此盤日主強弱、喜用神、原局刑沖合害、十神與神煞判讀',
    accent: 'text-[#2B5B4C]',
  },
  tarot: {
    title: '生日塔羅密碼｜單盤學習與追問助手',
    subtitle: '專注解析此盤人格／靈魂／陰影導師牌與流年、流月牌的心理原型',
    accent: 'text-[#8C6830]',
  },
};

export const ChartStudyChat: React.FC<ChartStudyChatProps> = ({
  system,
  client,
  activeScope,
  payload,
  selectedContextLabel,
  selectedContextDetail,
  quickPrompts,
}) => {
  const [isOpen, setIsOpen] = useState(true);
  const [learningStyle, setLearningStyle] =
    useState<StudyLearningStyle>('teach');
  const [messages, setMessages] = useState<AIChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const meta = SYSTEM_TITLES[system];

  // Reset conversation when switching client
  useEffect(() => {
    setMessages([]);
    setErrorMsg(null);
    setInput('');
  }, [client.id, system]);

  useEffect(() => {
    if (messages.length > 0 && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [messages.length, loading]);

  const sendQuestion = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || loading) return;

    const userMsg: AIChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: question,
      topicTag: learningStyle === 'teach' ? '老師教學' : '諮詢話術',
      timestamp: new Date().toLocaleTimeString('zh-TW', {
        hour: '2-digit',
        minute: '2-digit',
      }),
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setLoading(true);
    setErrorMsg(null);

    try {
      const res = await fetch('/api/reading/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chartSummary: payload,
          question,
          history: messages.map((m) => ({ role: m.role, content: m.content })),
          focusSystem: system,
          learningStyle,
          selectedElementContext: selectedContextDetail || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.reply) {
        setErrorMsg(data.error || '單盤學習助手暫時無法連線，請稍後再試。');
        return;
      }

      const assistantMsg: AIChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: String(data.reply),
        topicTag: learningStyle === 'teach' ? '教學拆解' : '話術示範',
        timestamp: new Date().toLocaleTimeString('zh-TW', {
          hour: '2-digit',
          minute: '2-digit',
        }),
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch {
      setErrorMsg('無法連線至後端 AI 服務，請確認網路或 API 金鑰設定。');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendQuestion(input);
  };

  return (
    <section className="rounded-lg border border-[#DDD6C7] bg-white">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#ECE6DA] bg-[#FAF8F3] px-5 py-3.5">
        <button
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          className="flex items-start gap-2.5 text-left"
        >
          <BookOpen className={`mt-0.5 h-4 w-4 shrink-0 ${meta.accent}`} />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-serif text-sm font-bold text-[#152924]">
                {meta.title}
              </h3>
              <span className="rounded bg-[#EFEBE2] px-1.5 py-0.5 text-[10.5px] font-medium text-[#52605B]">
                {SCOPE_LABELS[activeScope]}視角
              </span>
              {selectedContextLabel && (
                <span className="rounded border border-[#D4CCB9] bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-[#8C6830]">
                  焦點：{selectedContextLabel}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11.5px] text-[#6B7974]">{meta.subtitle}</p>
          </div>
        </button>

        <div className="flex items-center gap-2">
          {/* Mode Toggle: Teacher Mode vs Client Script Mode */}
          <div
            role="group"
            aria-label="選擇學習回覆模式"
            className="flex items-center rounded-md border border-[#D4CCB9] bg-white p-0.5 text-[11px]"
          >
            <button
              type="button"
              onClick={() => setLearningStyle('teach')}
              className={`rounded px-2 py-1 font-medium transition-colors whitespace-nowrap ${
                learningStyle === 'teach'
                  ? 'bg-[#152924] text-[#FAF8F3]'
                  : 'text-[#52605B] hover:text-[#152924]'
              }`}
            >
              老師教學模式
            </button>
            <button
              type="button"
              onClick={() => setLearningStyle('client_script')}
              className={`rounded px-2 py-1 font-medium transition-colors whitespace-nowrap ${
                learningStyle === 'client_script'
                  ? 'bg-[#8C6830] text-white'
                  : 'text-[#52605B] hover:text-[#152924]'
              }`}
            >
              諮詢話術模式
            </button>
          </div>

          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setMessages([]);
                setErrorMsg(null);
              }}
              title="清除本盤對話紀錄"
              className="inline-flex items-center gap-1 rounded border border-[#D4CCB9] bg-white px-2 py-1 text-[11px] text-[#64736D] transition-colors hover:bg-[#EFEAE0] hover:text-[#152924]"
            >
              <Trash2 className="h-3 w-3" />
              清除
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsOpen((v) => !v)}
            aria-label={isOpen ? '收合單盤學習助手' : '展開單盤學習助手'}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#D4CCB9] bg-white text-[#52605B] hover:bg-[#EFEAE0]"
          >
            {isOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {isOpen && (
        <div className="p-4 space-y-3.5">
          {/* Quick Study Prompts */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#6B7974]">
              <Sparkles className="h-3 w-3 text-[#8C6830]" />
              <span>點選下方學習提問立即拆解，或在下方自由發問：</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {quickPrompts.map((q) => (
                <button
                  key={q}
                  type="button"
                  disabled={loading}
                  onClick={() => void sendQuestion(q)}
                  className="rounded-md border border-[#DDD6C7] bg-[#FAF8F3] px-3 py-1.5 text-left text-xs text-[#25332E] transition-colors hover:border-[#8C6830] hover:bg-white disabled:opacity-50"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          {/* Chat Thread */}
          {messages.length > 0 && (
            <div className="max-h-[420px] space-y-3 overflow-y-auto rounded-md border border-[#ECE6DA] bg-[#FAF8F3]/60 p-3.5">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-[#7A8782]">
                    <span>
                      {msg.role === 'user' ? '你的提問' : '單盤導師解析'}
                    </span>
                    {msg.topicTag && (
                      <span className="rounded bg-[#EFEBE2] px-1.5 py-0.2 text-[#52605B]">
                        {msg.topicTag}
                      </span>
                    )}
                    <span className="font-mono">{msg.timestamp}</span>
                  </div>
                  <div
                    className={`max-w-[92%] rounded-lg px-3.5 py-2.5 text-xs leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-[#152924] text-[#FAF8F3]'
                        : 'border border-[#DDD6C7] bg-white text-[#1A2421]'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      <p className="whitespace-pre-wrap">{msg.content}</p>
                    ) : (
                      <SafeMarkdown content={msg.content} />
                    )}
                  </div>
                </div>
              ))}

              {loading && (
                <div className="flex items-center gap-2 text-xs text-[#64736D]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#8C6830]" />
                  <span>
                    正在依「{learningStyle === 'teach' ? '老師教學模式' : '諮詢話術模式'}」拆解此盤…
                  </span>
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-md border border-[#A63A2B]/30 bg-[#FDF6F5] px-3 py-2 text-xs text-[#A63A2B]">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Free Input Form */}
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <div className="relative flex-1">
              <MessageCircle className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8A948F]" />
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={loading}
                maxLength={1000}
                placeholder={
                  learningStyle === 'teach'
                    ? `針對「${client.name}」的這張盤提問（例：為什麼這顆星／這個十神要這樣解？）`
                    : `輸入想講給「${client.name}」聽的主題，讓 AI 示範白話諮詢話術…`
                }
                className="w-full rounded-md border border-[#D4CCB9] bg-[#FAF8F3] py-2 pl-9 pr-3 text-xs text-[#152924] placeholder:text-[#96A29D] focus:border-[#152924] focus:bg-white focus:outline-none disabled:opacity-60"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#152924] px-3.5 py-2 text-xs font-medium text-[#FAF8F3] transition-colors hover:bg-[#23433B] disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              發問
            </button>
          </form>
        </div>
      )}
    </section>
  );
};
