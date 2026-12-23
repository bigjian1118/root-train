'use client';

import { Mic, Square, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { useToast } from '@/components/ui/toast';

interface VoiceInputButtonProps {
  /** 识别成功后回调识别文本，由调用方决定追加或替换输入框内容 */
  onText: (text: string) => void;
  disabled?: boolean;
  className?: string;
  title?: string;
  /** 单次最长录音秒数，默认 60 秒 */
  maxSeconds?: number;
}

const TARGET_SAMPLE_RATE = 16000;
const DEFAULT_MAX_SECONDS = 60;

/** 把多段 PCM 合并成一段 */
function mergeChunks(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, item) => sum + item.length, 0);
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

/** 按比例降采样到 16k，满足 ASR 对 WAV 音频的要求 */
function downsample(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) {
    return samples;
  }
  const ratio = fromRate / toRate;
  const length = Math.floor(samples.length / ratio);
  const result = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.min(samples.length, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (let cursor = start; cursor < end; cursor += 1) {
      sum += samples[cursor];
    }
    result[index] = end > start ? sum / (end - start) : 0;
  }
  return result;
}

/** Float32 PCM -> 16bit 单声道 WAV Blob */
function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // 单声道
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(44 + index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

type VoiceState = 'idle' | 'recording' | 'transcribing';

/**
 * 点击开始/停止的语音输入按钮：录音 -> 16k WAV -> POST /api/voice/transcribe。
 * 音频只在内存中转发，不落盘；识别结果交给父组件填入输入框，用户可自行修改。
 */
export function VoiceInputButton({
  onText,
  disabled = false,
  className,
  title = '语音输入',
  maxSeconds = DEFAULT_MAX_SECONDS,
}: VoiceInputButtonProps) {
  const { toast } = useToast();
  const [state, setState] = useState<VoiceState>('idle');
  const [seconds, setSeconds] = useState(0);

  const chunksRef = useRef<Float32Array[]>([]);
  const sampleRateRef = useRef(TARGET_SAMPLE_RATE);
  const streamRef = useRef<MediaStream | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const timerRef = useRef<number | null>(null);
  const autoStopRef = useRef<number | null>(null);
  const stateRef = useRef<VoiceState>('idle');
  const abortRef = useRef<AbortController | null>(null);

  const updateState = (next: VoiceState) => {
    stateRef.current = next;
    setState(next);
  };

  const releaseAudio = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (autoStopRef.current !== null) {
      window.clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    processorRef.current?.disconnect();
    sourceRef.current?.disconnect();
    processorRef.current = null;
    sourceRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx) {
      void ctx.close().catch(() => undefined);
    }
  };

  useEffect(() => () => {
    releaseAudio();
    abortRef.current?.abort();
  }, []);

  const finishRecording = async () => {
    if (stateRef.current !== 'recording') {
      return;
    }
    updateState('transcribing');
    const sampleRate = sampleRateRef.current;
    const chunks = chunksRef.current;
    chunksRef.current = [];
    releaseAudio();

    const merged = mergeChunks(chunks);
    if (!merged.length) {
      updateState('idle');
      toast({ title: '没有录到声音', variant: 'destructive' });
      return;
    }
    const wav = encodeWav(downsample(merged, sampleRate, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const form = new FormData();
      form.append('audio', wav, 'voice.wav');
      const resp = await fetch('/api/voice/transcribe', {
        method: 'POST',
        body: form,
        credentials: 'include',
        signal: controller.signal,
      });
      const data = (await resp.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!resp.ok) {
        throw new Error(data.error || '语音识别失败');
      }
      const text = (data.text || '').trim();
      if (!text) {
        toast({ title: '没有识别到文字，请再试一次' });
      } else {
        onText(text);
      }
    } catch (caught) {
      // 主动取消不算失败，不弹错误提示
      if (caught instanceof DOMException && caught.name === 'AbortError') {
        toast({ title: '已取消语音识别' });
      } else {
        toast({
          title: '语音识别失败',
          description: caught instanceof Error ? caught.message : '请稍后重试',
          variant: 'destructive',
        });
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setSeconds(0);
      updateState('idle');
    }
  };

  const handleClick = async () => {
    if (state === 'transcribing') {
      abortRef.current?.abort();
      return;
    }
    if (state === 'recording') {
      void finishRecording();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      toast({ title: '当前浏览器不支持录音', variant: 'destructive' });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      const AudioCtor = window.AudioContext
        || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtor();
      await ctx.resume();
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      chunksRef.current = [];
      sampleRateRef.current = ctx.sampleRate;
      processor.onaudioprocess = (event) => {
        chunksRef.current.push(new Float32Array(event.inputBuffer.getChannelData(0)));
      };
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      streamRef.current = stream;
      sourceRef.current = source;
      processorRef.current = processor;
      audioCtxRef.current = ctx;

      setSeconds(0);
      updateState('recording');
      timerRef.current = window.setInterval(() => setSeconds((value) => value + 1), 1000);
      autoStopRef.current = window.setTimeout(() => void finishRecording(), maxSeconds * 1000);
    } catch (caught) {
      releaseAudio();
      const denied = caught instanceof DOMException && caught.name === 'NotAllowedError';
      toast({
        title: denied ? '麦克风权限被拒绝' : '无法开始录音',
        description: denied ? '请在浏览器地址栏允许使用麦克风' : '请检查麦克风设备',
        variant: 'destructive',
      });
    }
  };

  const busy = disabled;
  const isCancel = state === 'transcribing';
  return (
    <button
      type="button"
      className={className}
      onClick={() => void handleClick()}
      disabled={busy}
      title={isCancel ? '取消语音识别' : title}
      aria-label={isCancel ? '取消语音识别' : title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        border: state === 'recording' ? '1px solid #dc2626' : '1px solid rgba(58, 155, 216, 0.35)',
        background: state === 'recording' ? 'rgba(220, 38, 38, 0.08)' : 'rgba(255, 255, 255, 0.86)',
        color: state === 'recording' ? '#dc2626' : '#2f7fb5',
        borderRadius: 999,
        padding: '6px 12px',
        fontSize: 13,
        cursor: busy ? 'not-allowed' : 'pointer',
        opacity: busy ? 0.6 : 1,
        whiteSpace: 'nowrap',
      }}
    >
      {state === 'transcribing' ? (
        <Loader2 size={15} className="animate-spin" />
      ) : state === 'recording' ? (
        <Square size={14} />
      ) : (
        <Mic size={15} />
      )}
      {state === 'recording'
        ? `停止 ${seconds}s`
        : state === 'transcribing'
          ? '取消识别'
          : '语音输入'}
      {isCancel ? <X size={14} /> : null}
    </button>
  );
}
