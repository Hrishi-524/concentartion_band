"use client";

import { Badge } from "@/components/ui/badge";

interface Props {
  sourceType?: string;
  isSimulated?: boolean;
  isReplay?: boolean;
  kind?: "recorded" | "derived_synthetic" | "generated_synthetic";
}

/**
 * Small source indicator. Plain-language label; the precise provenance
 * classification is in the tooltip (and in Research Lab session details).
 */
export default function DataOriginBadge({ sourceType, isSimulated, isReplay, kind }: Props) {
  const origin =
    kind === "derived_synthetic"
      ? { label: "Derived dataset", detail: "Synthetic dataset derived from a recording", tone: "border-amber-500/40 text-amber-400" }
      : kind === "generated_synthetic" || isSimulated || sourceType === "synthetic"
      ? { label: "Practice session", detail: "Software-generated synthetic signal, not biological EEG", tone: "border-purple-500/40 text-purple-400" }
      : kind === "recorded"
      ? { label: "Device recording", detail: "Real hardware EEG recorded from a NeuroBand device", tone: "border-emerald-500/40 text-emerald-400" }
      : isReplay || sourceType === "csv" || sourceType === "replay"
      ? { label: "Replay", detail: "Replay of a saved recording", tone: "border-sky-500/40 text-sky-400" }
      : sourceType === "serial"
      ? { label: "Live device", detail: "Real hardware EEG over USB serial", tone: "border-emerald-500/40 text-emerald-400" }
      : { label: "Live device", detail: "Real hardware EEG (ESP32)", tone: "border-emerald-500/40 text-emerald-400" };

  return (
    <Badge variant="outline" title={origin.detail} className={`text-[11px] font-normal ${origin.tone}`}>
      {origin.label}
    </Badge>
  );
}
