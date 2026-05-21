"use client";

import React, { useEffect, useState, useCallback } from "react";
import { Icon } from "./icons";
import { KNOWN_MODELS, ModelInfo, CudaInfo, AccentColor, ThemeMode } from "@/lib/types";
import { api } from "@/lib/api";
import { ConfirmModal } from "./ConfirmModal";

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
  isVisible: boolean;
  onClose: () => void;
}

export function SettingsPanel({
  modelSize, setModelSize, language, setLanguage, temperature, setTemperature,
  device, setDevice, computeType, setComputeType, numWorkers, setNumWorkers,
  hfToken, setHfToken, theme, setTheme, accent, setAccent, isVisible, onClose
}: Props) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [cudaInfo, setCudaInfo] = useState<CudaInfo>({ has_cuda: false, has_cublas_pip: false });
  const [appVersion, setAppVersion] = useState<string>("1.0.0");
  const [downloading, setDownloading] = useState<Record<string, boolean>>({});
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [spinning, setSpinning] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [m, c, v] = await Promise.all([
        api.getModels(),
        api.getCudaInfo(),
        api.getVersion()
      ]);
      // merge KNOWN_MODELS with downloaded state
      const known = KNOWN_MODELS.map(km => {
        const found = m.find((x: any) => x.id === km.id);
        return found || { ...km, downloaded: false, size_mb: 0 };
      });
      setModels(known);
      setCudaInfo(c);
      setAppVersion(v.version);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (isVisible) refresh();
  }, [isVisible, refresh]);

  const handleRefreshClick = () => {
    setSpinning(true);
    refresh().finally(() => setTimeout(() => setSpinning(false), 500));
  };

  const handleDownload = async (id: string) => {
    setDownloading(p => ({ ...p, [id]: true }));
    try {
      await api.downloadModel(id);
      refresh();
    } catch { /* ignore */ }
    setDownloading(p => ({ ...p, [id]: false }));
  };

  const handleDeleteConfirmed = async () => {
    if (!confirmId) return;
    const id = confirmId;
    setConfirmId(null);
    try {
      await api.deleteModel(id);
      refresh();
    } catch { /* ignore */ }
  };

  const handleInstallCuda = async () => {
    try {
      await api.installCuda();
      refresh();
    } catch { /* ignore */ }
  };

  return (
    <>
      {/* backdrop */}
      <div
        onClick={onClose}
        className="fixed inset-0 z-40 transition-opacity duration-300"
        style={{
          background: 'rgba(0,0,0,0.5)',
          opacity: isVisible ? 1 : 0,
          pointerEvents: isVisible ? 'auto' : 'none',
        }}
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
            <div className="text-[15px] font-semibold tracking-tight">Settings</div>
            <div className="text-[11px] mono" style={{color:'var(--text-mut)'}}>Transcription & app preferences</div>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)] transition" style={{color:'var(--text-dim)'}}>
            <Icon name="x" size={16}/>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 flex flex-col gap-7 custom-scrollbar">

          {/* Transcription */}
          <Section title="Transcription">
            <Row label="Model Size">
              <Select value={modelSize} onChange={setModelSize}
                options={KNOWN_MODELS.map(m => ({ value: m.id, label: m.name }))}/>
            </Row>
            <Row label="Language">
              <Select value={language} onChange={setLanguage}
                options={[
                  { value: "auto", label: "Auto-detect" },
                  { value: "en", label: "English" },
                  { value: "ru", label: "Russian" }
                ]}/>
            </Row>
            <Row label="Temperature" hint={temperature.toFixed(2)}>
              <input type="range" min="0" max="1" step="0.05"
                value={temperature} onChange={(e) => setTemperature(parseFloat(e.target.value))}/>
            </Row>
          </Section>

          {/* Hardware */}
          <Section title="Hardware">
            <Row label="Hardware Device">
              <Select value={device} onChange={setDevice}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "cuda", label: "GPU" },
                  { value: "cpu", label: "CPU" }
                ]}/>
            </Row>
            <Row label="Compute Type">
              <Select value={computeType} onChange={setComputeType}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "float16", label: "FP16" },
                  { value: "int8", label: "INT8" },
                  { value: "int8_float16", label: "INT8+FP16" }
                ]}/>
            </Row>
            <Row label="CPU Threads" hint={numWorkers.toString()} disabled={device === 'cuda'}>
              <input type="range" min="1" max="4" step="1"
                disabled={device === 'cuda'}
                value={numWorkers} onChange={(e) => setNumWorkers(parseInt(e.target.value))}/>
            </Row>
          </Section>

          {/* HuggingFace Token */}
          <Section title="HuggingFace">
            <div className="flex flex-col gap-1.5">
              <label className="text-[11.5px] mono" style={{color:'var(--text-dim)'}}>Access Token</label>
              <input
                type="password"
                value={hfToken}
                onChange={(e) => setHfToken(e.target.value)}
                placeholder="hf_••••••••••••••••"
                className="w-full h-9 px-3 rounded-md text-[12.5px] mono outline-none transition"
                style={{background:'var(--bg-2)', border:'1px solid var(--line)', color:'var(--text)'}}
              />
              <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noreferrer" className="text-[11.5px] inline-flex items-center gap-1 self-start mt-0.5 hover:underline" style={{color:'var(--accent)'}}>
                Get Token <Icon name="external" size={10}/>
              </a>
            </div>
          </Section>

          {/* Appearance */}
          <Section title="Appearance">
            <Row label="Theme">
              <div className="flex gap-1 p-1 rounded-md" style={{background:'var(--bg-2)', border:'1px solid var(--line)'}}>
                {(["light", "dark"] as ThemeMode[]).map(t => (
                  <button key={t} onClick={() => setTheme(t)}
                    className="flex-1 h-7 px-3 rounded-[5px] text-[11.5px] font-medium capitalize flex items-center justify-center gap-1.5 transition"
                    style={{
                      background: theme === t ? 'var(--bg-3)' : 'transparent',
                      color: theme === t ? 'var(--text)' : 'var(--text-mut)',
                    }}>
                    <Icon name={t === 'light' ? 'sun' : 'moon'} size={12}/>
                    {t}
                  </button>
                ))}
              </div>
            </Row>
            <Row label="Accent">
              <div className="flex gap-2.5 items-center">
                {[
                  { id:'blue',    color:'#3b82f6' },
                  { id:'emerald', color:'#10b981' },
                  { id:'purple',  color:'#8b5cf6' },
                ].map(c => (
                  <button key={c.id} onClick={() => setAccent(c.id as AccentColor)}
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

          {/* System */}
          <Section title="System" right={
            <button onClick={handleRefreshClick} data-tip="Refresh" className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)]" style={{color:'var(--text-dim)'}}>
              <span className={spinning ? 'spin inline-flex' : 'inline-flex'}><Icon name="refresh" size={12}/></span>
            </button>
          }>
            <div className="flex flex-col gap-2.5">
              <SysRow k="App Version" v={`v${appVersion}`} />
              <SysRow k="CUDA Detection" v={cudaInfo.has_cuda ? 'Detected' : 'Not detected'} bad={!cudaInfo.has_cuda} />
              {!cudaInfo.has_cuda && (
                <button onClick={handleInstallCuda} className="mt-1 h-9 px-3 rounded-md text-[12px] font-medium flex items-center justify-center gap-2 transition hover:bg-[var(--bg-3)]"
                  style={{background:'var(--bg-2)', border:'1px solid var(--line)', color:'var(--text)'}}>
                  <Icon name="cpu" size={12}/>
                  Install CUDA Libraries
                </button>
              )}
            </div>
          </Section>

          {/* Models */}
          <Section title="Models">
            <div className="flex flex-col gap-1">
              {models.map(m => (
                <div key={m.id} className="flex items-center justify-between py-1.5 border-b border-transparent hover:border-[var(--line-2)] transition-colors px-1 -mx-1 rounded-md hover:bg-[var(--bg-2)]">
                  <div className="flex items-center gap-2.5">
                    <div className="w-1.5 h-1.5 rounded-full" style={{background: m.downloaded ? '#10b981' : 'var(--text-mut)'}}/>
                    <span className="text-[12.5px] mono truncate max-w-[100px]" title={m.name}>{m.id}</span>
                    {m.size_mb > 0 && <span className="text-[11px] mono shrink-0" style={{color:'var(--text-mut)'}}>{(m.size_mb >= 1024 ? (m.size_mb/1024).toFixed(1)+' GB' : m.size_mb+' MB')}</span>}
                  </div>
                  <div className="flex items-center gap-1">
                    {m.downloaded ? (
                      <>
                        <button onClick={() => handleDownload(m.id)} disabled={downloading[m.id]} data-tip="Re-download" className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)]" style={{color:'var(--text-dim)'}}>
                          {downloading[m.id] ? <span className="spin inline-flex"><Icon name="refresh" size={12}/></span> : <Icon name="refresh" size={12}/>}
                        </button>
                        <button onClick={() => setConfirmId(m.id)} data-tip="Delete" className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)] hover:text-[var(--danger)]" style={{color:'var(--text-dim)'}}>
                          <Icon name="trash" size={12}/>
                        </button>
                      </>
                    ) : (
                      <button onClick={() => handleDownload(m.id)} disabled={downloading[m.id]} data-tip="Download" className="w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-3)]" style={{color:'var(--accent)'}}>
                        {downloading[m.id] ? <span className="spin inline-flex"><Icon name="refresh" size={12}/></span> : <Icon name="download" size={12}/>}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Section>

          <div className="text-center text-[10.5px] mono pt-2 pb-1" style={{color:'var(--text-mut)'}}>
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

function Section({ title, right, children }: { title: string, right?: React.ReactNode, children: React.ReactNode }) {
  return (
    <section>
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-[11px] mono uppercase tracking-[0.12em] font-semibold" style={{color:'var(--text-dim)'}}>{title}</h3>
        {right}
      </div>
      <div className="flex flex-col gap-3.5">{children}</div>
    </section>
  );
}

function Row({ label, hint, disabled, children }: { label: string, hint?: string, disabled?: boolean, children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] items-center gap-4" style={{opacity: disabled ? 0.5 : 1}}>
      <div className="text-[12.5px]" style={{color:'var(--text-dim)'}}>
        {label}
        {hint && <span className="ml-2 mono text-[11px]" style={{color:'var(--text-mut)'}}>{hint}</span>}
      </div>
      <div>{children}</div>
    </div>
  );
}

function Select({ value, onChange, options }: { value: string, onChange: (v: string) => void, options: {value: string, label: string}[] }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full h-9 px-3 rounded-md text-[12.5px] outline-none transition"
      style={{background:'var(--bg-2)', border:'1px solid var(--line)', color:'var(--text)'}}
    >
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

function SysRow({ k, v, bad }: { k: string, v: string, bad?: boolean }) {
  return (
    <div className="flex items-center justify-between text-[12px]">
      <span style={{color:'var(--text-mut)'}}>{k}</span>
      <span className="mono" style={{color: bad ? 'var(--danger)' : 'var(--text)'}}>{v}</span>
    </div>
  );
}
