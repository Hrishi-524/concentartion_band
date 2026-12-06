export interface EEGFrame {
  timestamp: number;
  theta: number;
  alpha: number;
  beta: number;
  theta_raw: number;
  alpha_raw: number;
  beta_raw: number;
  ratio_focus: number;
  ratio_engage: number;
  variance: number;
  signal_std: number;
  focus_score: number;
  focus_score_raw: number;
  artifact: boolean;
  artifact_reason?: string;
  ml_state?: string;
  ml_confidence?: number;
  device_id?: string;
  source_type?: string;
  sequence?: number;
  is_simulated?: boolean;
  is_replay?: boolean;
  waveform?: number[];
  playback_speed?: number;
  recording?: string;
}

export interface StudentData {
  focus_score: number;
  focus_score_raw: number;
  theta: number;
  alpha: number;
  beta: number;
  theta_raw: number;
  alpha_raw: number;
  beta_raw: number;
  ratio_focus: number;
  ratio_engage: number;
  variance: number;
  signal_std: number;
  ml_state?: string;
  ml_confidence?: number;
  artifact: boolean;
  artifact_reason?: string;
  timestamp: number;
  device_id?: string;
  source_type?: string;
  is_simulated?: boolean;
  is_replay?: boolean;
}

export interface ClassSnapshot {
  ts: number;
  avgFocus: number;
  avgTheta: number;
  avgAlpha: number;
  avgBeta: number;
  count: number;
}

export interface DeviceStats {
  device_id: string;
  source_type: string;
  is_simulated: boolean;
  is_replay: boolean;
  active: boolean;
  queue_depth: number;
  max_queue_size: number;
  accepted_samples: number;
  dropped_samples: number;
  last_sequence: number | null;
  sequence_gaps: number;
  out_of_order_packets: number;
  session_resets: number;
  discontinuities_total?: number;
  last_timestamp_ms: number | null;
  last_seen_at: number;
}

export interface ActiveRecording {
  device_id: string;
  filepath: string;
  filename: string;
  samples_written: number;
  started_at: number;
}

export interface RecordingSummary {
  filename: string;
  participant_id: string;
  kind: "recorded" | "derived_synthetic" | "generated_synthetic";
  is_simulated: boolean;
  sample_count: number;
  sample_rate: number;
  duration_sec: number;
  created_at: string;
  provenance: Record<string, unknown> | null;
}

export interface RecordingAnalysis {
  filename: string;
  kind: "recorded" | "derived_synthetic" | "generated_synthetic";
  is_simulated: boolean;
  sample_count: number;
  sample_rate: number;
  duration_sec: number;
  provenance: Record<string, unknown> | null;
  summary: {
    total_windows: number;
    clean_windows: number;
    artifact_windows: number;
    mean_focus: number;
    mean_theta: number;
    mean_alpha: number;
    mean_beta: number;
    signal_mean: number;
    signal_std: number;
    signal_min: number;
    signal_max: number;
  };
  waveform: { t: number; v: number }[];
  frames: {
    t: number;
    artifact: boolean;
    artifact_reason?: string;
    focus_score: number;
    focus_score_raw: number;
    theta: number;
    alpha: number;
    beta: number;
    ratio_focus?: number;
    ratio_engage?: number;
    variance?: number;
    ml_state?: string;
    ml_confidence?: number;
  }[];
}

export interface SimulatedParticipant {
  device_id: string;
  participant_id: string;
  seed: number;
  source_type: string;
  is_simulated: boolean;
  samples_generated: number;
  sequence: number;
  focus_score: number | null;
  artifact: boolean;
}

export interface ClassroomSimStatus {
  state: "idle" | "running" | "paused" | "completed";
  student_count: number;
  configured_student_count: number;
  sample_rate: number;
  duration_sec: number | null;
  elapsed_sec: number;
  seed: number;
  total_samples_generated: number;
  participants: SimulatedParticipant[];
}
