import { useEffect, useRef, useState } from "react";
import type { EEGFrame } from "@/types/eeg";

export type { EEGFrame };

const MAX_POINTS = 120; // rolling spectral history (~30s at 4Hz)
const MAX_WAVEFORM_SAMPLES = 750; // 3.0s @ 250Hz

export function useEEGStream(url: string) {
  const [frames, setFrames] = useState<EEGFrame[]>([]);
  const [waveform, setWaveform] = useState<number[]>([]);
  const [sampleCount, setSampleCount] = useState(0);
  const [sessionStartMs, setSessionStartMs] = useState<number | null>(null);
  const [status, setStatus] = useState<
    "connecting" | "connected" | "disconnected"
  >("connecting");
  const wsRef = useRef<WebSocket | null>(null);
  const waveRef = useRef<number[]>([]);

  useEffect(() => {
    waveRef.current = [];
    setFrames([]);
    setWaveform([]);
    setSampleCount(0);
    setSessionStartMs(null);
    setStatus("connecting");

    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      setStatus("connected");
      setSessionStartMs(Date.now());
    };
    ws.onclose = () => setStatus("disconnected");
    ws.onerror = () => setStatus("disconnected");

    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "playback_complete" || msg.type === "error") {
          return;
        }
        const frame = msg as EEGFrame;

        if (Array.isArray(frame.waveform) && frame.waveform.length > 0) {
          const merged = waveRef.current.concat(frame.waveform);
          const trimmed =
            merged.length > MAX_WAVEFORM_SAMPLES
              ? merged.slice(-MAX_WAVEFORM_SAMPLES)
              : merged;
          waveRef.current = trimmed;
          setWaveform(trimmed);
          setSampleCount((prev) => prev + frame.waveform!.length);
        }

        setFrames((prev) => {
          const next = [...prev, frame];
          return next.length > MAX_POINTS ? next.slice(-MAX_POINTS) : next;
        });
      } catch (err) {
        console.error("[useEEGStream] parse error:", err);
      }
    };

    return () => {
      ws.close();
    };
  }, [url]);

  const latest = frames.at(-1) ?? null;

  return { frames, latest, waveform, sampleCount, sessionStartMs, status };
}
