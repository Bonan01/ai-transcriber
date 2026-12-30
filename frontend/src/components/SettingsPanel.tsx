"use client";

import React, { useEffect, useState, useCallback, useRef } from "react";
import { Icon } from "./icons";
import { KNOWN_MODELS, ModelInfo, CudaInfo, AccentColor, ThemeMode, AccuracyMode, WHISPER_LANGUAGES } from "@/lib/types";
import { api } from "@/lib/api";
import { ConfirmModal } from "./ConfirmModal";
import { computeTypeOptions } from "@/lib/hardware";

type SettingsTab = "processing" | "appearance";

interface Props {
  modelSize: string; setModelSize: (v: string) => void;
  language: string; setLanguage: (v: string) => void;
  temperature: number; setTemperature: (v: number) => void;
  device: string; setDevice: (v: string) => void;
  computeType: string; setComputeType: (v: string) => void;
  numWorkers: number; setNumWorkers: (v: number) => void;
  hfToken: string; setHfToken: (v: string) => void;
  theme: ThemeMode; setTheme: (v: ThemeMode) => void;
  accent: AccentColor; setAccent: (v: AccentColor) => void;
  vadFilter: boolean; setVadFilter: (v: boolean) => void;
  vadThreshold: number; setVadThreshold: (v: number) => void;
  diarizationEnabled: boolean; setDiarizationEnabled: (v: boolean) => void;
  tracksToSpeakers: boolean; setTracksToSpeakers: (v: boolean) => void;
  reviewEnabled: boolean; setReviewEnabled: (v: boolean) => void;
  accuracyMode: AccuracyMode; setAccuracyMode: (v: AccuracyMode) => void;
  speakerCount: number; setSpeakerCount: (v: number) => void;
  isVisible: boolean;
  onClose: () => void;
}

export function SettingsPanel({
  modelSize, setModelSize, language, setLanguage, temperature, setTemperature,
  device, setDevice, computeType, setComputeType, numWorkers, setNumWorkers,
  hfToken, setHfToken, theme, setTheme, accent, setAccent,
  vadFilter, setVadFilter, vadThreshold, setVadThreshold,
  diarizationEnabled, setDiarizationEnabled, accuracyMode, setAccuracyMode,
  tracksToSpeakers, setTracksToSpeakers, reviewEnabled, setReviewEnabled,
  speakerCount, setSpeakerCount,
  isVisible, onClose
}: Props) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [cudaInfo, setCudaInfo] = useState<CudaInfo>({
    has_cuda: false,
    has_cublas_pip: false,
    has_diarization: false,
    can_install_cuda: false,
    is_frozen: false,
  });
  const [appVersion, setAppVersion] = useState<string>("—");
  const [downloading, setDownloading] = useState<Record<string, boolean>>({});
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [downloadErrors, setDownloadErrors] = useState<Record<string, string>>({});
  const [systemMessage, setSystemMessage] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [checkingAccess, setCheckingAccess] = useState(false);
  const [accessMessage, setAccessMessage] = useState<{ message: string; error: boolean } | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>("processing");
  const [openInfo, setOpenInfo] = useState<string | null>(null);
  const accessRequest = useRef(0);
  const sseRefs = useRef<Record<string, EventSource>>({});

  const checkAccess = async () => {
    const request = ++accessRequest.current;
    setCheckingAccess(true);
    setAccessMessage(null);
    try {
      const result = await api.checkSpeakerAccess(hfToken.trim());
      if (request === accessRequest.current) setAccessMessage({ message: result.message, error: false });
    } catch (error) {
      if (request === accessRequest.current) setAccessMessage({ message: error instanceof Error ? error.message : 'Could not check model access.', error: true });
    } finally {
      if (request === accessRequest.current) setCheckingAccess(false);
    }
  };

  const refresh = useCallback(async () => {
    try {
      const [m, c, v] = await Promise.all([api.getModels(), api.getCudaInfo(), api.getVersion()]);
      const known = KNOWN_MODELS.map(km => {
        const found = m.find((x: ModelInfo) => x.id === km.id);
        return found || { ...km, downloaded: false, size_mb: 0 };
      });
      setModels(known);
      setDownloadErrors(previous => {
        const recovered = known.filter(model => ['done', 'error'].includes(model.download_status ?? '')
          && previous[model.id] === 'Download connection was interrupted');
        if (!recovered.length) return previous;
        const next = { ...previous };
        for (const model of recovered) delete next[model.id];
        return next;
      });
      setCudaInfo(c);
      setAppVersion(v.version);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    const timer = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(timer);
  }, [isVisible, refresh]);

  // Downloads outlive this page and its SSE connection. Keep observing a
  // backend-owned attempt after reload or a lost progress connection.
  const hasActiveDownloads = models.some(model => model.download_status === 'downloading')
    || Object.values(downloading).some(Boolean);
  useEffect(() => {
    if (!isVisible || !hasActiveDownloads) return;
    const timer = window.setInterval(() => { void refresh(); }, 2000);
    return () => window.clearInterval(timer);
  }, [isVisible, hasActiveDownloads, refresh]);

  // Cleanup SSE on unmount
  useEffect(() => {
    const refs = sseRefs.current;
    return () => { Object.values(refs).forEach(es => es.close()); };
  }, []);

  const handleRefreshClick = () => {
    setSpinning(true);
    refresh().finally(() => setTimeout(() => setSpinning(false), 500));
  };

  const startDownloadSSE = (id: string) => {
    if (sseRefs.current[id]) { sseRefs.current[id].close(); }
    const es = api.getDownloadProgressSSE(id);
    sseRefs.current[id] = es;
    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data) as { progress: number; status: string; msg?: string };
        setDownloadProgress(p => ({ ...p, [id]: data.progress }));
        if (data.status === 'done' || data.status === 'error') {
          setDownloadErrors(p => ({ ...p, [id]: data.status === 'error' ? data.msg || 'Download failed' : '' }));
          setDownloading(p => ({ ...p, [id]: false }));
          setDownloadProgress(p => ({ ...p, [id]: 0 }));
          es.close();
          delete sseRefs.current[id];
          refresh();
        }
      } catch { /* ignore */ }
    };
    es.onerror = () => {
      setDownloading(p => ({ ...p, [id]: false }));
      // The POST was accepted even if the progress stream never connected.
      // Keep polling until the server confirms completion, including when
      // the immediate refresh also fails during a temporary interruption.
      setModels(previous => previous.map(model => model.id === id
        ? { ...model, download_status: 'downloading', download_progress: 0 }
        : model));
      setDownloadErrors(p => ({ ...p, [id]: 'Download connection was interrupted' }));
      es.close();
      delete sseRefs.current[id];
      void refresh();
    };
  };

  const handleDownload = async (id: string) => {
    setDownloading(p => ({ ...p, [id]: true }));
    setDownloadProgress(p => ({ ...p, [id]: 0 }));
    setDownloadErrors(p => ({ ...p, [id]: '' }));
    try {
      await api.downloadModel(id);
      startDownloadSSE(id);
    } catch (error) {
      setDownloading(p => ({ ...p, [id]: false }));
      setDownloadErrors(p => ({ ...p, [id]: error instanceof Error ? error.message : 'Download failed' }));
    }
  };

  const handleDeleteConfirmed = async () => {
    if (!confirmId) return;
    const id = confirmId;
    setConfirmId(null);
    setDownloadErrors(p => ({ ...p, [id]: '' }));
    try { await api.deleteModel(id); await refresh(); }
    catch (error) {
      setDownloadErrors(p => ({ ...p, [id]: error instanceof Error ? error.message : 'Could not delete model files.' }));
    }
  };

  const handleInstallCuda = async () => {
    setSystemMessage('Installing CUDA libraries...');
    try {
      await api.installCuda();
      setSystemMessage('CUDA libraries installed. Restart the app.');
      await refresh();
    } catch (error) {
      setSystemMessage(error instanceof Error ? error.message : 'CUDA installation failed');
    }
  };

  const ACCENT_OPTIONS: { id: AccentColor; color: string }[] = [
    { id: 'blue',    color: '#3b82f6' },
    { id: 'emerald', color: '#10b981' },
    { id: 'purple',  color: '#8b5cf6' },
    { id: 'rose',    color: '#f43f5e' },
    { id: 'amber',   color: '#f59e0b' },
    { id: 'cyan',    color: '#06b6d4' },
  ];

  const infoControl = (id: string, text: string) => ({
    info: text,
    infoOpen: openInfo === id,
    onInfoToggle: () => setOpenInfo(current => current === id ? null : id),
  });

  return (
    <>
      {/* backdrop */}
      <div
        onClick={onClose}
        className="fixed inset-0 z-40 transition-opacity duration-300"
        style={{ background: 'rgba(0,0,0,0.5)', opacity: isVisible ? 1 : 0, pointerEvents: isVisible ? 'auto' : 'none' }}
      />
      {/* panel */}
      <aside
        className="fixed top-0 right-0 bottom-0 z-50 w-[440px] max-w-full flex flex-col"
        style={{
          background: 'var(--bg-1)',
          borderLeft: '1px solid var(--line)',
          transform: isVisible ? 'translateX(0)' : 'translateX(100%)',
          transition: 'transform 280ms cubic-bezier(.2,.8,.2,1)',
        }}
      >
        <div className="px-6 py-5 flex items-center justify-between border-b shrink-0" style={{borderColor:'var(--line)'}}>
          <div>
            <div className="text-[17px] font-semibold tracking-tight">Settings</div>
            <div className="text-[12.5px] mono" style={{color:'var(--text-mut)'}}>Transcription &amp; app preferences</div>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)] transition" style={{color:'var(--text-dim)'}}>
            <Icon name="x" size={16}/>
          </button>
        </div>

        <div role="tablist" aria-label="Settings categories" className="px-6 py-3 flex gap-2 border-b shrink-0" style={{borderColor:'var(--line)'}}>
          {([
            { id: "processing" as SettingsTab, label: "Transcription" },
            { id: "appearance" as SettingsTab, label: "Appearance" },
          ]).map(tab => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className="h-8 px-3 rounded-md text-[11.5px] mono uppercase tracking-[0.1em] font-semibold flex items-center justify-center transition"
              style={{
                background: activeTab === tab.id ? 'color-mix(in oklch, var(--accent) 10%, transparent)' : 'transparent',
                color: activeTab === tab.id ? 'var(--accent)' : 'var(--text-mut)',
                border: `1px solid ${activeTab === tab.id ? 'var(--accent)' : 'var(--line)'}`,
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 flex flex-col gap-7 custom-scrollbar">

          {activeTab === "processing" && (
            <>

          {/* Transcription */}
          <Section title="Transcription">
            <Row label="Model Size">
              <Select value={modelSize} onChange={setModelSize}
                options={KNOWN_MODELS.map(m => ({ value: m.id, label: m.name }))}/>
            </Row>
            <Row label="Language">
              <Select value={language} onChange={setLanguage} options={WHISPER_LANGUAGES}/>
            </Row>
            <Row label="Temperature" hint={accuracyMode === 'high' ? 'Auto' : temperature.toFixed(2)} disabled={accuracyMode === 'high'}>
              <input type="range" min="0" max="1" step="0.05"
                disabled={accuracyMode === 'high'}
                value={temperature} onChange={(e) => setTemperature(parseFloat(e.target.value))}/>
            </Row>
            <Row label="Processing mode" {...infoControl(
              "processing-mode",
              "More accurate retries uncertain or repetitive fragments with stronger decoding. It takes longer and cannot repair inaudible speech."
            )}>
              <select aria-label="Processing mode" value={accuracyMode}
                onChange={(e) => setAccuracyMode(e.target.value as AccuracyMode)}
                className="w-full h-9 px-3 rounded-md text-[13.5px] outline-none transition"
                style={{background:'var(--bg-2)', border:'1px solid var(--line)', color:'var(--text)'}}>
                <option value="standard">Standard</option>
                <option value="high">More accurate (slower)</option>
              </select>
            </Row>
          </Section>

          <Section title="Review">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px]">Review uncertain sections</span>
              <ToggleSwitch value={reviewEnabled} onChange={setReviewEnabled} label="Review uncertain sections" />
            </div>
            <p className="text-xs leading-relaxed mt-2" style={{color:'var(--text-mut)'}}>Check suspicious wording and timing with surrounding audio. Generates up to 20 second-pass comparisons per recording; takes extra time. You choose which version to keep. Applies to new transcriptions.</p>
          </Section>

          {/* Hardware */}
          <Section title="Hardware">
            <Row label="Hardware Device">
              <Select value={device} onChange={setDevice}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "cuda", label: "GPU (CUDA)" },
                  { value: "cpu",  label: "CPU" }
                ]}/>
            </Row>
            <Row label="Compute Type">
              <Select value={computeType} onChange={setComputeType}
                options={computeTypeOptions(device)}/>
            </Row>
            <Row label="CPU Threads" hint={numWorkers.toString()} disabled={device === 'cuda'}>
              <input type="range" min="1" max="8" step="1"
                disabled={device === 'cuda'}
                value={numWorkers} onChange={(e) => setNumWorkers(parseInt(e.target.value))}/>
            </Row>
          </Section>

          {/* VAD */}
          <Section title="Voice Activity Detection">
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <div className="text-[13.5px]" style={{color:'var(--text-dim)'}}>VAD Filter</div>
                  <InfoButton
                    label="VAD Filter"
                    open={openInfo === "vad-filter"}
                    onClick={() => setOpenInfo(current => current === "vad-filter" ? null : "vad-filter")}
                  />
                </div>
                <ToggleSwitch value={vadFilter} onChange={setVadFilter}/>
              </div>
              {openInfo === "vad-filter" && (
                <InfoNote>
                  {vadFilter
                    ? 'Skips silence to improve speed. Lower threshold keeps quieter speech; higher skips more audio. Start at 0.50 and try 0.35 if words are missing.'
                    : 'Off transcribes all audio, including quiet speech and pauses, but may be slower or hallucinate on silence.'}
                </InfoNote>
              )}
              {vadFilter && (
                <Row label="Speech threshold" hint={vadThreshold.toFixed(2)} {...infoControl(
                  "vad-threshold",
                  "Lower values keep quieter speech. Higher values remove more background noise and silence."
                )}>
                  <input type="range" min="0.1" max="0.9" step="0.05"
                    value={vadThreshold} onChange={(e) => setVadThreshold(parseFloat(e.target.value))}/>
                </Row>
              )}
            </div>
          </Section>

          {/* Speaker recognition */}
          <Section title="Audio Tracks">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px]">Speakers from audio tracks</span>
              <ToggleSwitch value={tracksToSpeakers} onChange={setTracksToSpeakers} label="Speakers from audio tracks" />
            </div>
            <p className="mt-2 text-[12px] leading-relaxed" style={{color:'var(--text-mut)'}}>
              For OBS recordings with one isolated voice per track. Select and name the speaker tracks above the transcript. No Hugging Face token needed.
            </p>
          </Section>

          <Section title="Speaker Recognition">
            {tracksToSpeakers && <p className="mb-3 text-[12px]" style={{color:'var(--text-mut)'}}>Voice recognition is inactive while speakers are assigned by audio track.</p>}
            <fieldset disabled={tracksToSpeakers} className="min-w-0" style={{opacity: tracksToSpeakers ? 0.45 : 1}}>
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-1.5">
                  <div className="text-[13.5px]" style={{color:'var(--text-dim)'}}>Recognize speakers</div>
                  <InfoButton
                    label="speaker recognition"
                    open={openInfo === "speaker-recognition"}
                    onClick={() => setOpenInfo(current => current === "speaker-recognition" ? null : "speaker-recognition")}
                  />
                </div>
                <ToggleSwitch
                  value={diarizationEnabled}
                  label="Recognize speakers"
                  onChange={setDiarizationEnabled}
                  disabled={!cudaInfo.has_diarization && !diarizationEnabled}
                />
              </div>
              {openInfo === "speaker-recognition" && (
                <InfoNote>Labels voices as Speaker 1, Speaker 2, and so on. Known speaker count usually prevents false extra voices.</InfoNote>
              )}
              {diarizationEnabled && (
                <Row label="Speakers" {...infoControl(
                  "speaker-count",
                  "Choose the exact number when you know it. Use Auto only when the number of voices is unknown."
                )}>
                  <select aria-label="Number of speakers" value={speakerCount}
                    onChange={(e) => setSpeakerCount(Number(e.target.value))}
                    className="w-full h-9 px-3 rounded-md text-[13.5px] outline-none transition"
                    style={{background:'var(--bg-2)', border:'1px solid var(--line)', color:'var(--text)'}}>
                    <option value={0}>Auto</option>
                    {[1, 2, 3, 4, 5, 6].map(count => <option key={count} value={count}>{count}</option>)}
                  </select>
                </Row>
              )}
              <div className="flex items-center gap-1.5">
                <label className="text-[12.5px] mono" style={{color:'var(--text-dim)'}}>Hugging Face access token</label>
                <InfoButton
                  label="Hugging Face access token"
                  open={openInfo === "hf-token"}
                  onClick={() => setOpenInfo(current => current === "hf-token" ? null : "hf-token")}
                />
              </div>
              {openInfo === "hf-token" && (
                <InfoNote>
                  Open Model access and accept the conditions, create a read token for the gated model, then paste it here. The token is session-only and audio stays local.
                </InfoNote>
              )}
              <input
                type="password"
                value={hfToken}
                onChange={(e) => {
                  accessRequest.current += 1;
                  setCheckingAccess(false);
                  setAccessMessage(null);
                  setHfToken(e.target.value);
                }}
                placeholder="hf_••••••••••••••••"
                disabled={!cudaInfo.has_diarization || !diarizationEnabled}
                className="w-full h-9 px-3 rounded-md text-[13.5px] mono outline-none transition"
                style={{background:'var(--bg-2)', border:'1px solid var(--line)', color:'var(--text)', opacity: cudaInfo.has_diarization && diarizationEnabled ? 1 : .55}}
              />
              <button type="button" onClick={checkAccess}
                disabled={!hfToken.trim() || checkingAccess || !diarizationEnabled}
                className="h-9 px-3 rounded-md text-[12.5px] font-medium border transition hover:bg-[var(--bg-3)] disabled:opacity-40 disabled:cursor-not-allowed"
                style={{borderColor:'var(--line)', color:'var(--text-dim)'}}>
                {checkingAccess ? 'Checking model access...' : 'Check model access'}
              </button>
              {accessMessage && (
                <div role={accessMessage.error ? 'alert' : 'status'} className="text-[12px] leading-relaxed px-3 py-2 rounded border"
                  style={{borderColor:'var(--line)', background:'var(--bg-2)', color:accessMessage.error ? 'var(--danger)' : 'var(--text-dim)'}}>
                  {accessMessage.message}
                </div>
              )}
              {!cudaInfo.has_diarization && (
                <div className="text-[12px] mono px-2 py-1.5 rounded" style={{background:'var(--bg-2)', color:'var(--text-mut)', border:'1px solid var(--line)'}}>
                  Speaker recognition components are not installed. Install requirements-diarization.txt or use a full desktop build.
                </div>
              )}
              {cudaInfo.has_diarization && diarizationEnabled && !hfToken.trim() && (
                <div className="text-[12px] mono px-2 py-1.5 rounded" style={{background:'color-mix(in oklch, var(--accent) 8%, transparent)', color:'var(--text-dim)', border:'1px solid color-mix(in oklch, var(--accent) 20%, transparent)'}}>
                  A token is required to access the Community-1 speaker model.
                </div>
              )}
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <a href="https://huggingface.co/pyannote/speaker-diarization-community-1" target="_blank" rel="noreferrer"
                     className="text-[12.5px] inline-flex items-center gap-1 mt-0.5 hover:underline" style={{color:'var(--accent)'}}>
                    Model access <Icon name="external" size={10}/>
                  </a>
                  <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noreferrer"
                     className="text-[12.5px] inline-flex items-center gap-1 mt-0.5 hover:underline" style={{color:'var(--accent)'}}>
                    Get token <Icon name="external" size={10}/>
                  </a>
                </div>
                <span className="text-[11.5px] mono flex items-center gap-1" style={{color:'var(--text-mut)'}}>
                  <Icon name="shield" size={10}/> session only
                </span>
              </div>
            </div>
            </fieldset>
          </Section>

            </>
          )}

          {/* Appearance */}
          {activeTab === "appearance" && (
            <Section title="Appearance">
            <Row label="Theme">
              <div className="flex gap-1 p-1 rounded-md" style={{background:'var(--bg-2)', border:'1px solid var(--line)'}}>
                {([
                  { value: "dark" as ThemeMode,   icon: 'moon',    label: 'Dark' },
                  { value: "light" as ThemeMode,  icon: 'sun',     label: 'Light' },
                  { value: "system" as ThemeMode, icon: 'monitor', label: 'System' },
                ]).map(t => (
                  <button key={t.value} onClick={() => setTheme(t.value)}
                    className="flex-1 h-7 px-2 rounded-[5px] text-[12px] font-medium capitalize flex items-center justify-center gap-1 transition"
                    style={{
                      background: theme === t.value ? 'var(--bg-3)' : 'transparent',
                      color: theme === t.value ? 'var(--text)' : 'var(--text-mut)',
                    }}>
                    <Icon name={t.icon} size={11}/> {t.label}
                  </button>
                ))}
              </div>
            </Row>
            <Row label="Accent color">
              <div className="flex gap-2.5 items-center flex-wrap">
                {ACCENT_OPTIONS.map(c => (
                  <button key={c.id} onClick={() => setAccent(c.id)}
                    aria-label={`${c.id} accent`}
                    aria-pressed={accent === c.id}
                    className="swatch w-7 h-7 rounded-full flex items-center justify-center"
                    style={{
                      background: c.color,
                      boxShadow: accent === c.id ? `0 0 0 2px var(--bg-1), 0 0 0 4px ${c.color}` : 'none',
                    }}>
                    {accent === c.id && <Icon name="check" size={12} className="text-white"/>}
                  </button>
                ))}
              </div>
            </Row>
            </Section>
          )}

          {activeTab === "processing" && (
            <>
          {/* Models */}
          <Section title="Models" collapsible>
            <div className="flex flex-col gap-1">
              {models.map(m => {
                const isDownloading = downloading[m.id] || m.download_status === 'downloading';
                const pct = downloading[m.id] ? downloadProgress[m.id] ?? 0 : m.download_progress ?? 0;
                const downloadError = downloadErrors[m.id] || (!isDownloading && m.download_status === 'error'
                  ? m.download_error || 'Download failed' : '');
                return (
                  <div key={m.id} data-testid={`model-${m.id}`} className="flex flex-col py-1.5 border-b border-transparent hover:border-[var(--line-2)] transition-colors px-1 -mx-1 rounded-md hover:bg-[var(--bg-2)]">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <div className="w-1.5 h-1.5 rounded-full" style={{background: m.downloaded ? '#10b981' : 'var(--text-mut)'}}/>
                        <span className="text-[13px] mono truncate max-w-[110px]" title={m.name}>{m.id}</span>
                        {m.size_mb > 0 && <span className="text-[12px] mono shrink-0" style={{color:'var(--text-mut)'}}>{m.size_mb >= 1024 ? (m.size_mb/1024).toFixed(1)+' GB' : m.size_mb+' MB'}</span>}
                      </div>
                      <div className="flex items-center gap-1">
                        {m.downloaded ? (
                          <>
                            <button onClick={() => handleDownload(m.id)} disabled={isDownloading} data-tip="Re-download" aria-label={`Re-download ${m.id}`}
                              className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)]" style={{color:'var(--text-dim)'}}>
                              {isDownloading ? <span className="spin inline-flex"><Icon name="refresh" size={12}/></span> : <Icon name="refresh" size={12}/>}
                            </button>
                            <button onClick={() => setConfirmId(m.id)} disabled={isDownloading} data-tip="Delete" aria-label={`Delete ${m.id}`}
                              className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)] hover:text-[var(--danger)]" style={{color:'var(--text-dim)'}}>
                              <Icon name="trash" size={12}/>
                            </button>
                          </>
                        ) : (
                          <button onClick={() => handleDownload(m.id)} disabled={isDownloading} data-tip="Download" aria-label={`Download ${m.id}`}
                            className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)]" style={{color:'var(--accent)'}}>
                            {isDownloading ? <span className="spin inline-flex"><Icon name="refresh" size={12}/></span> : <Icon name="download" size={12}/>}
                          </button>
                        )}
                      </div>
                    </div>
                    {/* Download progress bar */}
                    {isDownloading && (
                      <div className="mt-1.5 flex items-center gap-2">
                        <div role="progressbar" aria-label={`Downloading ${m.id}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct > 0 ? pct : undefined}
                          className="flex-1 h-[3px] rounded-full overflow-hidden" style={{background:'var(--bg-3)'}}>
                          {pct > 0 ? (
                            <div className="h-full rounded-full transition-all duration-500" style={{width:`${pct}%`, background:'var(--accent)'}}/>
                          ) : (
                            <div className="h-full rounded-full stripes relative" style={{width:'100%', background:'var(--accent)'}}>
                              <div className="absolute inset-0 shimmer"/>
                            </div>
                          )}
                        </div>
                        {pct > 0 && <span className="text-[11.5px] mono shrink-0" style={{color:'var(--text-mut)'}}>{pct}%</span>}
                      </div>
                    )}
                    {downloadError && (
                      <div className="mt-1.5 text-[11.5px] mono leading-relaxed" style={{color:'var(--danger)'}}>{downloadError}</div>
                    )}
                  </div>
                );
              })}
            </div>
          </Section>

          {/* System */}
          <Section title="System" collapsible right={
            <button onClick={handleRefreshClick} data-tip="Refresh" className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)]" style={{color:'var(--text-dim)'}}>
              <span className={spinning ? 'spin inline-flex' : 'inline-flex'}><Icon name="refresh" size={12}/></span>
            </button>
          }>
            <div className="flex flex-col gap-2.5">
              <SysRow k="App Version" v={`v${appVersion}`} />
              <SysRow k="CUDA Device" v={cudaInfo.has_cuda ? 'Detected' : 'Not detected'} bad={!cudaInfo.has_cuda} />
              <SysRow k="CUDA Runtime" v={cudaInfo.has_cublas_pip ? 'Available' : 'Not available'} bad={!cudaInfo.has_cublas_pip} />
              <SysRow k="Diarization" v={cudaInfo.has_diarization ? 'Available' : 'Optional'} />
              {!cudaInfo.has_cublas_pip && cudaInfo.can_install_cuda && (
                <button onClick={handleInstallCuda} className="mt-1 h-9 px-3 rounded-md text-[12px] font-medium flex items-center justify-center gap-2 transition hover:bg-[var(--bg-3)]"
                  style={{background:'var(--bg-2)', border:'1px solid var(--line)', color:'var(--text)'}}>
                  <Icon name="cpu" size={12}/>
                  Install CUDA Libraries
                </button>
              )}
              {systemMessage && (
                <div className="text-[11.5px] mono leading-relaxed" style={{color:'var(--text-mut)'}}>{systemMessage}</div>
              )}
            </div>
          </Section>
            </>
          )}

          <div className="text-center text-[12px] mono pt-2 pb-1" style={{color:'var(--text-mut)'}}>
            AiTranscriber · local-first · no telemetry
          </div>
        </div>
      </aside>

      <ConfirmModal
        isOpen={!!confirmId}
        title="Delete model?"
        message={`This will permanently remove the "${confirmId}" model files. You can re-download it later.`}
        confirmLabel="Delete"
        dangerous
        onConfirm={handleDeleteConfirmed}
        onCancel={() => setConfirmId(null)}
      />
    </>
  );
}

function Section({
  title,
  right,
  children,
  collapsible = false,
}: {
  title: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  collapsible?: boolean;
}) {
  const [open, setOpen] = useState(!collapsible);

  return (
    <section>
      <div className={`flex items-center justify-between ${collapsible ? 'min-h-7' : 'mb-3'}`}>
        {collapsible ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(current => !current)}
            className="group flex items-center gap-1.5 py-1 text-left rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <h3 className="text-[12px] mono uppercase tracking-[0.12em] font-semibold" style={{color:'var(--text-dim)'}}>{title}</h3>
            <span
              className={`inline-flex transition-transform duration-200 ${open ? '' : '-rotate-90'}`}
              style={{color:'var(--accent)'}}
            >
              <Icon name="chevron-down" size={11}/>
            </span>
          </button>
        ) : (
          <h3 className="text-[12px] mono uppercase tracking-[0.12em] font-semibold" style={{color:'var(--text-dim)'}}>{title}</h3>
        )}
        {right}
      </div>
      {collapsible ? (
        <div
          aria-hidden={!open}
          inert={!open}
          className="grid transition-[grid-template-rows,opacity,margin] duration-200 ease-out"
          style={{
            gridTemplateRows: open ? '1fr' : '0fr',
            opacity: open ? 1 : 0,
            marginTop: open ? '0.75rem' : 0,
            visibility: open ? 'visible' : 'hidden',
          }}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="flex flex-col gap-3.5">{children}</div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3.5">{children}</div>
      )}
    </section>
  );
}

function Row({
  label, hint, disabled, info, infoOpen = false, onInfoToggle, children,
}: {
  label: string;
  hint?: string;
  disabled?: boolean;
  info?: string;
  infoOpen?: boolean;
  onInfoToggle?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2" style={{opacity: disabled ? 0.5 : 1}}>
      <div className="grid grid-cols-[130px_1fr] items-center gap-4">
        <div className="text-[13.5px] flex items-center gap-1.5" style={{color:'var(--text-dim)'}}>
          <span>
            {label}
            {hint && <span className="ml-2 mono text-[12px]" style={{color:'var(--text-mut)'}}>{hint}</span>}
          </span>
          {info && onInfoToggle && (
            <InfoButton label={label} open={infoOpen} onClick={onInfoToggle}/>
          )}
        </div>
        <div>{children}</div>
      </div>
      {info && infoOpen && <InfoNote>{info}</InfoNote>}
    </div>
  );
}

function InfoButton({ label, open, onClick }: { label: string; open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Information about ${label}`}
      aria-expanded={open}
      onClick={onClick}
      className="w-[17px] h-[17px] rounded-full inline-flex items-center justify-center text-[10px] leading-none font-bold shrink-0 transition"
      style={{
        border: `1px solid ${open ? 'var(--accent)' : 'var(--line-2)'}`,
        background: open ? 'color-mix(in oklch, var(--accent) 12%, transparent)' : 'transparent',
        color: open ? 'var(--accent)' : 'var(--text-mut)',
      }}
    >
      i
    </button>
  );
}

function InfoNote({ children }: { children: React.ReactNode }) {
  return (
    <div role="note" className="text-[12px] mono px-2.5 py-2 rounded leading-relaxed"
      style={{background:'color-mix(in oklch, var(--accent) 8%, transparent)', color:'var(--text-dim)', border:'1px solid color-mix(in oklch, var(--accent) 20%, transparent)'}}>
      {children}
    </div>
  );
}

function Select({ value, onChange, options }: { value: string, onChange: (v: string) => void, options: {value: string, label: string}[] }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full h-9 px-3 rounded-md text-[13.5px] outline-none transition"
      style={{background:'var(--bg-2)', border:'1px solid var(--line)', color:'var(--text)'}}
    >
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

function SysRow({ k, v, bad }: { k: string, v: string, bad?: boolean }) {
  return (
    <div className="flex items-center justify-between text-[13px]">
      <span style={{color:'var(--text-mut)'}}>{k}</span>
      <span className="mono" style={{color: bad ? 'var(--danger)' : 'var(--text)'}}>{v}</span>
    </div>
  );
}

function ToggleSwitch({ value, onChange, disabled = false, label }: { value: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      onClick={() => onChange(!value)}
      disabled={disabled}
      className="relative w-10 h-5 rounded-full transition-colors duration-200 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
      style={{
        background: value ? 'var(--accent)' : 'var(--bg-3)',
        border: '1px solid ' + (value ? 'var(--accent)' : 'var(--line)'),
      }}
      role="switch"
      aria-checked={value}
      aria-label={label}
    >
      <span
        className="absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform duration-200"
        style={{ transform: value ? 'translateX(20px)' : 'translateX(0)' }}
      />
    </button>
  );
}
