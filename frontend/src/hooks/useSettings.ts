"use client";
import { useState, useEffect } from "react";
import { AppSettings, ThemeMode, AccentColor, AccuracyMode, KNOWN_MODELS } from "@/lib/types";
import { compatibleComputeType } from "@/lib/hardware";

const STORAGE_KEY = "ai_transcriber_settings";
const SESSION_HF_KEY = "ai_transcriber_hf_token"; // sessionStorage only — never localStorage

const VALID_ACCENTS: AccentColor[] = ["blue", "emerald", "purple", "rose", "amber", "cyan"];
const VALID_THEMES: ThemeMode[] = ["dark", "light", "system"];
const VALID_ACCURACY_MODES: AccuracyMode[] = ["standard", "high"];

// --- Type guards ---
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

function loadSettings(): Partial<AppSettings> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    return parsed as Partial<AppSettings>;
  } catch {
    return {};
  }
}

function loadHfToken(): string {
  try { return sessionStorage.getItem(SESSION_HF_KEY) ?? ""; }
  catch { return ""; }
}

/** Resolve "system" theme to actual dark/light based on OS preference */
function resolveTheme(theme: ThemeMode): "dark" | "light" {
  if (theme === "system") {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return theme;
}

export function useSettings() {
  const saved = loadSettings();
  const savedModel = isStr(saved.modelSize) && KNOWN_MODELS.some(model => model.id === saved.modelSize)
    ? saved.modelSize
    : "medium";

  const [modelSize,     setModelSize]     = useState<string>(savedModel);
  const [language,      setLanguage]      = useState<string>(   isStr(saved.language)     ? saved.language     : "auto");
  const [temperature,   setTemperature]   = useState<number>(   isNum(saved.temperature)  ? saved.temperature  : 0.0);
  const [device,        updateDevice]     = useState<string>(   isStr(saved.device)       ? saved.device       : "auto");
  const [computeType,   setComputeType]   = useState<string>(compatibleComputeType(device, isStr(saved.computeType) ? saved.computeType : "auto"));
  const setDevice = (value: string) => {
    updateDevice(value);
    setComputeType(current => compatibleComputeType(value, current));
  };
  const [numWorkers,    setNumWorkers]     = useState<number>(   isNum(saved.numWorkers)   ? saved.numWorkers   : 1);
  const [theme,         setTheme]         = useState<ThemeMode>(VALID_THEMES.includes(saved.theme as ThemeMode) ? saved.theme as ThemeMode : "dark");
  const [accent,        setAccent]        = useState<AccentColor>(VALID_ACCENTS.includes(saved.accent as AccentColor) ? saved.accent as AccentColor : "blue");
  const [vadFilter,     setVadFilter]     = useState<boolean>(  isBool(saved.vadFilter)   ? saved.vadFilter    : true);
  const [vadThreshold,  setVadThreshold]  = useState<number>(   isNum(saved.vadThreshold) ? saved.vadThreshold : 0.5);
  const [diarizationEnabled, setDiarizationEnabled] = useState<boolean>(isBool(saved.diarizationEnabled) ? saved.diarizationEnabled : false);
  const [tracksToSpeakers, setTracksToSpeakers] = useState<boolean>(isBool(saved.tracksToSpeakers) ? saved.tracksToSpeakers : false);
  const [reviewEnabled, setReviewEnabled] = useState<boolean>(isBool(saved.reviewEnabled) ? saved.reviewEnabled : true);
  const [accuracyMode, setAccuracyMode] = useState<AccuracyMode>(VALID_ACCURACY_MODES.includes(saved.accuracyMode as AccuracyMode) ? saved.accuracyMode as AccuracyMode : "standard");
  const [speakerCount, setSpeakerCount] = useState<number>(isNum(saved.speakerCount) && Number.isInteger(saved.speakerCount) && saved.speakerCount >= 0 && saved.speakerCount <= 6 ? saved.speakerCount : 0);

  // HF token lives only in sessionStorage (not persisted between browser sessions)
  const [hfToken, setHfToken] = useState<string>(loadHfToken);

  // Persist settings (excluding hfToken)
  useEffect(() => {
    const s: AppSettings = { modelSize, language, temperature, device, computeType, numWorkers, theme, accent, vadFilter, vadThreshold, diarizationEnabled, tracksToSpeakers, reviewEnabled, accuracyMode, speakerCount };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch { /* Keep the current session usable when storage is unavailable. */ }
  }, [modelSize, language, temperature, device, computeType, numWorkers, theme, accent, vadFilter, vadThreshold, diarizationEnabled, tracksToSpeakers, reviewEnabled, accuracyMode, speakerCount]);

  // Persist HF token in sessionStorage only
  useEffect(() => {
    try { sessionStorage.setItem(SESSION_HF_KEY, hfToken); } catch { /* ignore */ }
  }, [hfToken]);

  // Apply theme/accent to <html>
  useEffect(() => {
    const root = document.documentElement;
    const resolved = resolveTheme(theme);

    // Remove all theme/accent classes
    root.classList.remove("theme-light", "theme-dark", "light", "dark", ...VALID_ACCENTS.map(a => `accent-${a}`));

    if (resolved === "light") {
      root.classList.add("theme-light", "light");
    } else {
      root.classList.add("theme-dark", "dark");
    }
    root.classList.add(`accent-${accent}`);

    // For "system" theme: listen for OS changes
    if (theme === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: light)");
      const handler = (e: MediaQueryListEvent) => {
        root.classList.remove("theme-light", "theme-dark", "light", "dark");
        if (e.matches) root.classList.add("theme-light", "light");
        else root.classList.add("theme-dark", "dark");
      };
      mq.addEventListener("change", handler);
      return () => mq.removeEventListener("change", handler);
    }
  }, [theme, accent]);

  return {
    modelSize, setModelSize,
    language, setLanguage,
    temperature, setTemperature,
    device, setDevice,
    computeType, setComputeType,
    numWorkers, setNumWorkers,
    theme, setTheme,
    accent, setAccent,
    hfToken, setHfToken,
    vadFilter, setVadFilter,
    vadThreshold, setVadThreshold,
    diarizationEnabled, setDiarizationEnabled,
    tracksToSpeakers, setTracksToSpeakers,
    reviewEnabled, setReviewEnabled,
    accuracyMode, setAccuracyMode,
    speakerCount, setSpeakerCount,
  };
}
