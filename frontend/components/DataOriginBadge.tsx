"use client";

import { Badge } from "@/components/ui/badge";

interface Props {
  sourceType?: string;
  isSimulated?: boolean;
  isReplay?: boolean;
  kind?: "recorded" | "derived_synthetic" | "generated_synthetic";
}

export default function DataOriginBadge({
  sourceType,
  isSimulated,
  isReplay,
  kind,
}: Props) {
  if (kind === "derived_synthetic") {
    return (
      <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-amber-400 font-mono text-[11px]">
        Derived Synthetic
      </Badge>
    );
  }
  if (kind === "generated_synthetic" || isSimulated || sourceType === "synthetic") {
    return (
      <Badge variant="outline" className="border-purple-500/40 bg-purple-500/10 text-purple-400 font-mono text-[11px]">
        Software Synthetic
      </Badge>
    );
  }
  if (isReplay || sourceType === "csv" || sourceType === "replay") {
    return (
      <Badge variant="outline" className="border-sky-500/40 bg-sky-500/10 text-sky-400 font-mono text-[11px]">
        Recorded Replay
      </Badge>
    );
  }
  if (sourceType === "serial") {
    return (
      <Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/10 text-emerald-400 font-mono text-[11px]">
        Real · USB Serial
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/10 text-emerald-400 font-mono text-[11px]">
      Real Hardware EEG
    </Badge>
  );
}
