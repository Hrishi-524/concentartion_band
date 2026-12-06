"use client";

import { memo, useEffect, useRef } from "react";

interface Props {
  samples: number[];
  artifact?: boolean;
  height?: number;
  label?: string;
}

export default memo(function WaveformCanvas({
  samples,
  artifact = false,
  height = 200,
  label = "Raw EEG Signal (ADC counts)",
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    if (width === 0) return;

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    // Subtle scientific oscilloscope grid
    ctx.strokeStyle = "rgba(148, 163, 184, 0.10)";
    ctx.lineWidth = 1;
    for (let g = 1; g < 4; g++) {
      const y = (height / 4) * g;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    for (let x = 0; x < width; x += width / 6) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    if (samples.length < 2) {
      ctx.fillStyle = "rgba(148, 163, 184, 0.65)";
      ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText("Waiting for EEG samples...", 16, height / 2);
      return;
    }

    // Auto-center around DC mean with minimum span to avoid amplifying flat noise
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < samples.length; i++) {
      if (samples[i] < min) min = samples[i];
      if (samples[i] > max) max = samples[i];
    }
    const span = Math.max(40, max - min);
    const pad = span * 0.12;
    const yMin = min - pad;
    const yMax = max + pad;

    ctx.strokeStyle = artifact ? "#ef4444" : "#38bdf8";
    ctx.lineWidth = 1.6;
    ctx.beginPath();

    const stepX = width / (samples.length - 1);
    for (let i = 0; i < samples.length; i++) {
      const x = i * stepX;
      const norm = (samples[i] - yMin) / (yMax - yMin);
      const y = height - norm * height;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Scale readout overlay
    ctx.fillStyle = "rgba(148, 163, 184, 0.8)";
    ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(
      `min ${min.toFixed(0)} · max ${max.toFixed(0)} · p-p ${(max - min).toFixed(0)}`,
      10,
      16
    );
  }, [samples, artifact, height]);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px] font-mono text-muted-foreground">
        <span>{label}</span>
        <span>{samples.length} samples ({(samples.length / 250).toFixed(1)}s @ 250 Hz)</span>
      </div>
      <canvas
        ref={canvasRef}
        style={{ width: "100%", height: `${height}px` }}
        className="block rounded-lg border border-border/70 bg-card/50"
      />
    </div>
  );
});
