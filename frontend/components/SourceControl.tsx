"use client";

import { Button } from "@/components/ui/button";

export type SourceMode =
  | { mode: "simulated"; deviceId: string }
  | { mode: "esp32"; deviceId: string };

interface Props {
  current: SourceMode;
  onChange: (s: SourceMode) => void;
}

export default function SourceControl({ current, onChange }: Props) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-mono text-muted-foreground mr-1">
        Acquisition Source:
      </span>
      <Button
        size="sm"
        variant={current.mode === "simulated" ? "default" : "outline"}
        onClick={() =>
          onChange({
            mode: "simulated",
            deviceId:
              current.mode === "simulated"
                ? current.deviceId
                : "neuroband_sim_01",
          })
        }
      >
        Simulated Classroom
      </Button>
      <Button
        size="sm"
        variant={current.mode === "esp32" ? "default" : "outline"}
        onClick={() =>
          onChange({
            mode: "esp32",
            deviceId:
              current.mode === "esp32" ? current.deviceId : "neuroband_01",
          })
        }
      >
        Live ESP32
      </Button>
    </div>
  );
}
