'use client';

// 端侧实时表情分析（MediaPipe FaceLandmarker + blendshapes）：
// 视频帧全程留在浏览器内推理，不产生任何网络请求，与后端 py-feat 精算构成端云双通道。
// 资源本地化在 public/mediapipe/（便携离线要求，禁用 CDN）。
import { useCallback, useEffect, useRef, useState } from 'react';

import type { FaceLandmarker, FaceLandmarkerResult } from '@mediapipe/tasks-vision';

// WASM/模型相对 public 根路径；FilesetResolver 会按目录拼装文件
const WASM_BASE_URL = '/mediapipe/wasm';
const MODEL_URL = '/mediapipe/models/face_landmarker.task';
// 端侧推理节流：约 10fps 足够情绪趋势展示，避免抢占录制编码器 CPU
const MIN_INTERVAL_MS = 100;
// 平静的固定基线：先让 5 种情绪参与比较，再与基线一起归一化，避免 1-peak 公式让平静恒胜
const NEUTRAL_FLOOR = 0.15;
// EMA 平滑系数：新值权重 0.35，抑制单帧抖动导致柱状图闪烁
const EMA_ALPHA = 0.35;
// 变化小于该阈值时不触发 setState，减少无意义重渲染
const CHANGE_EPSILON = 0.005;

export type EmotionScore = { key: string; label: string; score: number };

// blendshape -> 六大基础情绪的加权映射（经验权重，与 py-feat 的 AU 思路一致）
const EMOTION_RULES: { key: string; label: string; weights: Record<string, number> }[] = [
  { key: 'happy', label: '开心', weights: { mouthSmile_L: 1, mouthSmile_R: 1, mouthLaugh_L: 0.5, mouthLaugh_R: 0.5, cheekSquint_L: 0.4, cheekSquint_R: 0.4 } },
  { key: 'sad', label: '低落', weights: { mouthFrown_L: 1, mouthFrown_R: 1, browInnerUp: 0.5, mouthShrugLower: 0.4 } },
  { key: 'angry', label: '烦躁', weights: { mouthPress_L: 0.8, mouthPress_R: 0.8, noseSneer_L: 0.8, noseSneer_R: 0.8, browDown_L: 0.6, browDown_R: 0.6, eyeSquint_L: 0.4, eyeSquint_R: 0.4 } },
  { key: 'fearful', label: '紧张', weights: { eyeWide_L: 0.8, eyeWide_R: 0.8, browOuterUp_L: 0.6, browOuterUp_R: 0.6, mouthShrugLower: 0.6 } },
  { key: 'surprised', label: '惊讶', weights: { browInnerUp: 0.8, browOuterUp_L: 0.6, browOuterUp_R: 0.6, eyeWide_L: 0.8, eyeWide_R: 0.8, jawOpen: 0.6 } },
];

/** 单帧 blendshapes -> 六维情绪分：5 种情绪原始分 + 平静固定基线，最后按总和归一化。 */
function toEmotions(result: FaceLandmarkerResult): EmotionScore[] | null {
  const shapes = result.faceBlendshapes?.[0]?.categories;
  if (!shapes || shapes.length === 0) {
    return null;
  }
  const lookup = new Map(shapes.map((item) => [item.categoryName, item.score]));
  const rawScores = EMOTION_RULES.map((rule) => {
    let sum = 0;
    let totalWeight = 0;
    for (const [name, weight] of Object.entries(rule.weights)) {
      sum += (lookup.get(name) ?? 0) * weight;
      totalWeight += weight;
    }
    return { key: rule.key, label: rule.label, score: totalWeight ? sum / totalWeight : 0 };
  });
  rawScores.push({ key: 'neutral', label: '平静', score: NEUTRAL_FLOOR });
  const total = rawScores.reduce((sum, item) => sum + item.score, 0);
  return rawScores.map((item) => ({
    ...item,
    score: total > 0 ? item.score / total : 0,
  }));
}

export type FaceEmotionState = {
  /** 端侧模型是否就绪（就绪前页面显示加载提示） */
  ready: boolean;
  initError: string;
  emotions: EmotionScore[];
  /** 是否检测到人脸 */
  hasFace: boolean;
};

/**
 * 绑定一个 <video> 元素做端侧表情循环：videoRef 的 srcObject 有流即自动分析。
 * 组件卸载 / 流释放后循环自然停止。
 */
export function useFaceEmotion(videoRef: React.RefObject<HTMLVideoElement | null>): FaceEmotionState {
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState('');
  const [emotions, setEmotions] = useState<EmotionScore[]>([]);
  const [hasFace, setHasFace] = useState(false);

  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const runningRef = useRef(false);
  const lastTsRef = useRef(0);
  const lastRunRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const smoothedRef = useRef<EmotionScore[] | null>(null);
  const hasFaceRef = useRef(false);

  // 模型只初始化一次；失败后不再重试（避免每次开摄像头都卡 3 秒）
  useEffect(() => {
    let disposed = false;
    (async () => {
      try {
        const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
        const fileset = await FilesetResolver.forVisionTasks(WASM_BASE_URL);
        const createWith = (delegate: 'GPU' | 'CPU') =>
          FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_URL, delegate },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: true,
            outputFacialTransformationMatrixes: false,
          });
        let landmarker: FaceLandmarker;
        try {
          landmarker = await createWith('GPU');
        } catch {
          // 无可用 WebGPU/Shader Model 的浏览器回退 CPU（帧率略低但功能等价）
          landmarker = await createWith('CPU');
        }
        if (disposed) {
          landmarker.close();
          return;
        }
        landmarkerRef.current = landmarker;
        setReady(true);
      } catch {
        if (!disposed) {
          setInitError('端侧表情模型加载失败，不影响后端视频分析');
        }
      }
    })();
    return () => {
      disposed = true;
    };
  }, []);

  const tick = useCallback(() => {
    rafRef.current = window.requestAnimationFrame(tick);
    const video = videoRef.current;
    const landmarker = landmarkerRef.current;
    if (!video || !landmarker || video.readyState < 2 || !runningRef.current) {
      return;
    }
    const now = performance.now();
    if (now - lastRunRef.current < MIN_INTERVAL_MS) {
      return;
    }
    lastRunRef.current = now;
    // 时间戳必须单调递增，否则 tasks-vision 抛 "timestamp must be monotonic"
    const ts = Math.max(now, lastTsRef.current + 1);
    lastTsRef.current = ts;
    try {
      const result = landmarker.detectForVideo(video, ts);
      const scores = toEmotions(result);
      if (scores) {
        const prev = smoothedRef.current;
        const next = prev
          ? scores.map((item, index) => ({
              ...item,
              score: prev[index].score * (1 - EMA_ALPHA) + item.score * EMA_ALPHA,
            }))
          : scores;
        smoothedRef.current = next;
        const changed = !prev
          || next.some((item, index) => Math.abs(item.score - prev[index].score) >= CHANGE_EPSILON);
        if (changed) {
          setEmotions(next);
        }
        if (!hasFaceRef.current) {
          hasFaceRef.current = true;
          setHasFace(true);
        }
      } else {
        smoothedRef.current = null;
        if (hasFaceRef.current) {
          hasFaceRef.current = false;
          setHasFace(false);
        }
      }
    } catch {
      // 单帧失败直接跳过，不打断循环
    }
  }, [videoRef]);

  // 摄像头开/关驱动分析循环的启停
  useEffect(() => {
    runningRef.current = ready && !initError;
    if (runningRef.current && rafRef.current === null) {
      rafRef.current = window.requestAnimationFrame(tick);
    }
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [ready, initError, tick]);

  return { ready: ready && !initError, initError, emotions, hasFace };
}
