// Central type definitions for the entire application

export type TranscriptionStatus =
  | "idle"
  | "queued"
  | "loading_model"
  | "transcribing"
  | "diarizing"
  | "reviewing"
  | "done"
  | "error";

export const ACTIVE_STATUSES: TranscriptionStatus[] = [
  "queued",
  "loading_model",
  "transcribing",
  "diarizing",
  "reviewing",
];

export const isActiveStatus = (s: TranscriptionStatus): boolean =>
  ACTIVE_STATUSES.includes(s);

export interface Segment {
  id?: string;
  start: number;
  end: number;
  text: string;
  speaker?: string;
  track?: number;
}

export interface RecognitionReview {
  id: string;
  track: number;
  speaker: string;
  start: number;
  end: number;
  listen_start: number;
  listen_end: number;
  reasons: string[];
  original: Segment[];
  alternative: Segment[];
  comparison: "different" | "matched" | "unavailable";
  status: "pending" | "matched" | "kept" | "accepted" | "edited";
  applied_segments?: Segment[];
  notice?: string;
}

export interface RecognitionLibrary {
  terms: { id: string; text: string; created_at: string }[];
  corrections: { id: string; original: string; confirmed: string; source: string; speaker: string; start: number; end: number; suggestions: string[]; created_at: string }[];
}

export interface AudioTrack {
  index: number;
  title: string;
  codec: string;
  channels: number;
  start: number;
  duration: number | null;
}

export interface TrackSpeaker {
  index: number;
  speaker: string;
}

export interface PreparedMedia {
  media_id: string;
  tracks: AudioTrack[];
  cache_id?: string;
  audio_size?: number;
  source_size?: number;
  audio_path?: string;
  managed?: boolean;
  reused?: boolean;
}

export type PreparationState = "waiting" | "inspecting" | "extracting" | "verifying" | "ready" | "error" | "cancelled";
export interface MediaPreparation extends Partial<PreparedMedia> {
  preparation_id: string;
  filename: string;
  size: number;
  state: PreparationState;
  progress: number | null;
  error?: string;
}

export interface QueuedFile {
  /** Remount the editor only when a previously inaccessible draft is recovered. */
  draftVersion?: number;
  /** Last explicit user edit, used to protect edits while history is loading. */
  updatedAt?: number;
  previousResult?: TranscriptResultBackup;
  reviews?: RecognitionReview[];
  reviewEnabled?: boolean;
  localId: string;
  backendId?: string;
  file: File;
  status: TranscriptionStatus;
  message: string;
  warning?: string;
  resultText: string;
  segments: Segment[];
  mediaId?: string;
  cacheId?: string;
  audioSize?: number;
  sourceSize?: number;
  audioPath?: string;
  preparation?: MediaPreparation;
  audioTracks?: AudioTrack[];
  trackSpeakers?: TrackSpeaker[];
  inspecting?: boolean;
  inspectionError?: string;
  progress?: number | null;
  progressStage?: string | null;
  /** Audio duration in seconds (set from backend info event) */
  duration?: number;
  /** Detected language code (e.g. "en", "ru") */
  detectedLanguage?: string;
  /** Processing start timestamp (ms) for speed calculation */
  processingStartedAt?: number;
  /** Processing end timestamp (ms) for speed calculation */
  processingEndedAt?: number;
}

export interface ModelInfo {
  id: string;
  name: string;
  downloaded: boolean;
  size_mb: number;
  download_progress?: number | null;
  download_status?: string | null;
  download_error?: string | null;
}

export interface CudaInfo {
  has_cuda: boolean;
  has_cublas_pip: boolean;
  has_diarization: boolean;
  can_install_cuda: boolean;
  is_frozen: boolean;
}

export interface ProgressData {
  file_id: string;
  filename?: string;
  event?: "status" | "info" | "segment" | "snapshot";
  status?: TranscriptionStatus;
  message?: string;
  segment?: string;
  start?: number;
  end?: number;
  duration?: number;
  detected_language?: string;
  speaker?: string;
  track?: number;
  progress?: number | null;
  progress_stage?: string | null;
  media_id?: string;
  audio_tracks?: AudioTrack[];
  track_speakers?: TrackSpeaker[];
  result?: {
    reviews?: RecognitionReview[];
    review_enabled?: boolean;
    text: string;
    segments: Segment[];
    language: string;
    duration?: number;
    warning?: string;
    audio_tracks?: AudioTrack[];
    track_speakers?: TrackSpeaker[];
  };
}

export interface HistoryRecord {
  updatedAt?: number;
  previousResult?: TranscriptResultBackup;
  cacheId?: string;
  audioSize?: number;
  sourceSize?: number;
  audioPath?: string;
  status?: "idle" | "done";
  reviews?: RecognitionReview[];
  reviewEnabled?: boolean;
  localId: string;
  backendId?: string;
  name: string;
  resultText: string;
  segments: Segment[];
  audioTracks?: AudioTrack[];
  trackSpeakers?: TrackSpeaker[];
  warning?: string;
  duration?: number;
  detectedLanguage?: string;
  processingStartedAt?: number;
  processingEndedAt?: number;
}

export type TranscriptResultBackup = Pick<QueuedFile, "resultText" | "segments" | "reviews" | "reviewEnabled"
  | "trackSpeakers" | "warning" | "duration" | "detectedLanguage" | "processingStartedAt" | "processingEndedAt" | "updatedAt">;

export type AccentColor = "blue" | "emerald" | "purple" | "rose" | "amber" | "cyan";
export type ThemeMode = "dark" | "light" | "system";
export type AccuracyMode = "standard" | "high";

export interface AppSettings {
  reviewEnabled: boolean;
  modelSize: string;
  language: string;
  temperature: number;
  device: string;
  computeType: string;
  numWorkers: number;
  theme: ThemeMode;
  accent: AccentColor;
  vadFilter: boolean;
  vadThreshold: number;
  diarizationEnabled: boolean;
  tracksToSpeakers: boolean;
  accuracyMode: AccuracyMode;
  speakerCount: number;
}

export const KNOWN_MODELS = [
  { id: "small",    name: "Small (Balanced)" },
  { id: "medium",   name: "Medium (Slow, high accuracy)" },
  { id: "large-v2", name: "Large v2 (Slow, high accuracy)" },
  { id: "large-v3", name: "Large v3 (Slowest, best accuracy)" },
];

// Full Whisper language list (99 languages)
export const WHISPER_LANGUAGES: { value: string; label: string }[] = [
  { value: "auto",  label: "Auto-detect" },
  { value: "en",    label: "English" },
  { value: "ru",    label: "Russian" },
  { value: "zh",    label: "Chinese" },
  { value: "de",    label: "German" },
  { value: "es",    label: "Spanish" },
  { value: "fr",    label: "French" },
  { value: "it",    label: "Italian" },
  { value: "ja",    label: "Japanese" },
  { value: "ko",    label: "Korean" },
  { value: "pt",    label: "Portuguese" },
  { value: "ar",    label: "Arabic" },
  { value: "tr",    label: "Turkish" },
  { value: "pl",    label: "Polish" },
  { value: "nl",    label: "Dutch" },
  { value: "sv",    label: "Swedish" },
  { value: "cs",    label: "Czech" },
  { value: "ro",    label: "Romanian" },
  { value: "hu",    label: "Hungarian" },
  { value: "uk",    label: "Ukrainian" },
  { value: "fi",    label: "Finnish" },
  { value: "da",    label: "Danish" },
  { value: "no",    label: "Norwegian" },
  { value: "sk",    label: "Slovak" },
  { value: "bg",    label: "Bulgarian" },
  { value: "hr",    label: "Croatian" },
  { value: "vi",    label: "Vietnamese" },
  { value: "th",    label: "Thai" },
  { value: "id",    label: "Indonesian" },
  { value: "ms",    label: "Malay" },
  { value: "el",    label: "Greek" },
  { value: "he",    label: "Hebrew" },
  { value: "fa",    label: "Persian" },
  { value: "hi",    label: "Hindi" },
  { value: "bn",    label: "Bengali" },
  { value: "ur",    label: "Urdu" },
  { value: "ta",    label: "Tamil" },
  { value: "te",    label: "Telugu" },
  { value: "ml",    label: "Malayalam" },
  { value: "kn",    label: "Kannada" },
  { value: "mr",    label: "Marathi" },
  { value: "gu",    label: "Gujarati" },
  { value: "pa",    label: "Punjabi" },
  { value: "si",    label: "Sinhala" },
  { value: "ne",    label: "Nepali" },
  { value: "km",    label: "Khmer" },
  { value: "lo",    label: "Lao" },
  { value: "my",    label: "Myanmar" },
  { value: "ka",    label: "Georgian" },
  { value: "am",    label: "Amharic" },
  { value: "az",    label: "Azerbaijani" },
  { value: "kk",    label: "Kazakh" },
  { value: "uz",    label: "Uzbek" },
  { value: "hy",    label: "Armenian" },
  { value: "be",    label: "Belarusian" },
  { value: "lt",    label: "Lithuanian" },
  { value: "lv",    label: "Latvian" },
  { value: "et",    label: "Estonian" },
  { value: "sl",    label: "Slovenian" },
  { value: "mk",    label: "Macedonian" },
  { value: "sq",    label: "Albanian" },
  { value: "sr",    label: "Serbian" },
  { value: "bs",    label: "Bosnian" },
  { value: "ca",    label: "Catalan" },
  { value: "gl",    label: "Galician" },
  { value: "eu",    label: "Basque" },
  { value: "cy",    label: "Welsh" },
  { value: "is",    label: "Icelandic" },
  { value: "ga",    label: "Irish" },
  { value: "mt",    label: "Maltese" },
  { value: "af",    label: "Afrikaans" },
  { value: "sw",    label: "Swahili" },
  { value: "yo",    label: "Yoruba" },
  { value: "ha",    label: "Hausa" },
  { value: "ig",    label: "Igbo" },
  { value: "so",    label: "Somali" },
  { value: "rw",    label: "Kinyarwanda" },
  { value: "mg",    label: "Malagasy" },
  { value: "sn",    label: "Shona" },
  { value: "ny",    label: "Chichewa" },
  { value: "zu",    label: "Zulu" },
  { value: "xh",    label: "Xhosa" },
  { value: "ht",    label: "Haitian Creole" },
  { value: "tl",    label: "Filipino" },
  { value: "jv",    label: "Javanese" },
  { value: "su",    label: "Sundanese" },
  { value: "mn",    label: "Mongolian" },
  { value: "tt",    label: "Tatar" },
  { value: "ky",    label: "Kyrgyz" },
  { value: "tg",    label: "Tajik" },
  { value: "tk",    label: "Turkmen" },
  { value: "ps",    label: "Pashto" },
  { value: "sd",    label: "Sindhi" },
  { value: "lb",    label: "Luxembourgish" },
  { value: "mi",    label: "Maori" },
  { value: "sa",    label: "Sanskrit" },
  { value: "la",    label: "Latin" },
  { value: "fo",    label: "Faroese" },
  { value: "ln",    label: "Lingala" },
  { value: "yi",    label: "Yiddish" },
  { value: "oc",    label: "Occitan" },
  { value: "br",    label: "Breton" },
];
