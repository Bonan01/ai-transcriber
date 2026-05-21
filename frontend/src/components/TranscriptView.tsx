"use client";

import React, { useState, useEffect, useRef } from "react";
import { Icon } from "./icons";
import { QueuedFile, isActiveStatus, Segment } from "@/lib/types";
import { formatTime } from "@/lib/formatTime";

declare global {
  interface Window {
    pywebview?: {
      api: { save_file: (content: string, filename: string) => Promise<boolean> };
    };
  }
}

interface Props {
  file: QueuedFile | undefined;
  onUpdateBlock: (localId: string, index: number, text: string) => void;
  onUpdateFullText: (localId: string, text: string) => void;
}

export function TranscriptView({ file, onUpdateBlock, onUpdateFullText }: Props) {
  const [exportOpen, setExportOpen] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);

  // Close export dropdown when clicking outside
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  if (!file) {
    return (
      <div className="h-full flex flex-col items-center justify-center text-center px-8 relative" style={{color:'var(--text-mut)'}}>
        <div className="absolute inset-0 pointer-events-none" style={{
          backgroundImage: 'radial-gradient(circle at center, var(--line) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
          maskImage: 'radial-gradient(circle at center, black 0%, transparent 60%)',
          opacity: .35
        }}/>
        <div className="relative z-10">
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4 mx-auto"
               style={{background:'var(--bg-2)', border:'1px solid var(--line)', color:'var(--text-dim)', boxShadow:'inset 0 1px 0 var(--line-2)'}}>
            <Icon name="file-doc" size={26}/>
          </div>
          <div className="text-[14px] font-medium" style={{color:'var(--text-dim)'}}>No file selected</div>
          <div className="text-[12px] mt-1" style={{color:'var(--text-mut)'}}>Select a file from the queue to view its transcription</div>
        </div>
      </div>
    );
  }

  const doExport = async (fmt: 'txt' | 'srt') => {
    setExportOpen(false);
    let content = "";
    if (fmt === 'srt') {
      content = file.segments.map((b, i) => {
        const t = b.speaker ? `[${b.speaker}]: ${b.text.trim()}` : b.text.trim();
        return `${i+1}\n${formatTime(b.start)} --> ${formatTime(b.end)}\n${t}\n`;
      }).join('\n');
    } else {
      if (file.segments.length > 0) {
        content = file.segments.map(b => (b.speaker ? `[${b.speaker}] ` : '') + b.text.trim()).join('\n\n');
      } else {
        content = file.resultText;
      }
    }

    // Save using pywebview if available (desktop app mode)
    if (window.pywebview?.api) {
      await window.pywebview.api.save_file(content, `${file.file.name}.${fmt}`);
      return;
    }

    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; 
    a.download = file.file.name.replace(/\.[^.]+$/, '') + '.' + fmt;
    a.click(); 
    URL.revokeObjectURL(url);
  };

  const copyToClipboard = () => {
    setExportOpen(false);
    let content = file.segments.length > 0 
      ? file.segments.map(b => (b.speaker ? `[${b.speaker}] ` : '') + b.text.trim()).join('\n\n')
      : file.resultText;
    navigator.clipboard.writeText(content);
  };

  const isActive = isActiveStatus(file.status);

  // Derive some meta info
  const lang = "Auto"; // Ideally from settings, or from progress payload if available
  const durationStr = file.segments.length > 0 ? formatTime(file.segments[file.segments.length - 1].end) : "—:—";

  return (
    <div className="flex flex-col h-full z-10 w-full overflow-hidden">
      {/* Header */}
      <div className="px-8 pt-7 pb-5 flex items-start justify-between gap-6 border-b relative shrink-0" style={{borderColor:'var(--line)'}}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1 text-[11px] mono uppercase tracking-wider" style={{color:'var(--text-mut)'}}>
            <Icon name="file-doc" size={12}/>
            <span>Transcription</span>
            <span className="opacity-40">/</span>
            <span style={{color:'var(--text-dim)'}}>{isActive ? file.message : 'ready to edit'}</span>
          </div>
          <h1 className="text-[22px] font-semibold tracking-tight truncate flex items-center gap-3" title={file.file.name}>
            {file.file.name}
          </h1>
          <div className="flex items-center gap-2 mt-2 text-[11.5px] mono flex-wrap" style={{color:'var(--text-dim)'}}>
            <span className="pill" style={{background:'var(--bg-3)', color:'var(--text-dim)'}}>
              <Icon name="clock" size={10}/> {durationStr}
            </span>
            <span className="pill" style={{background:'var(--bg-3)', color:'var(--text-dim)'}}>
              {file.segments.length} segments
            </span>
          </div>
        </div>

        {/* Export dropdown */}
        {file.status === 'done' && (
          <div ref={exportRef} className="relative shrink-0">
            <button
              onClick={() => setExportOpen(o => !o)}
              className="h-9 px-3.5 rounded-lg text-[12.5px] font-medium flex items-center gap-2 transition hover:bg-[var(--bg-3)]"
              style={{border:'1px solid var(--line)', background:'var(--bg-2)'}}
            >
              <Icon name="download" size={13}/>
              Export
              <Icon name="chevron-down" size={12} className="opacity-70"/>
            </button>
            {exportOpen && (
              <div className="menu-pop absolute right-0 top-[calc(100%+6px)] z-20 rounded-lg overflow-hidden min-w-[200px] p-1 shadow-2xl"
                   style={{background:'var(--bg-2)', border:'1px solid var(--line)'}}>
                {[
                  { fmt: 'txt' as const, label: 'Plain text',  ext: '.txt', kbd:'T' },
                  { fmt: 'srt' as const, label: 'Subtitles',   ext: '.srt', kbd:'S' },
                ].map(o => (
                  <button key={o.fmt} onClick={() => doExport(o.fmt)}
                    className="w-full flex items-center justify-between px-2.5 py-2 rounded-md text-left text-[12.5px] hover:bg-[var(--bg-3)] transition">
                    <span className="flex items-center gap-2.5">
                      <Icon name="file-doc" size={13} className="opacity-60"/>
                      <span className="font-medium">{o.label}</span>
                      <span className="mono text-[10.5px]" style={{color:'var(--text-mut)'}}>{o.ext}</span>
                    </span>
                    <span className="kbd">{o.kbd}</span>
                  </button>
                ))}
                <div className="sec-divider my-1"/>
                <button onClick={copyToClipboard}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-left text-[12px] hover:bg-[var(--bg-3)] transition"
                  style={{color:'var(--text-mut)'}}>
                  <Icon name="download" size={12}/>
                  <span>Copy to clipboard</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {isActive && (
        <div className="w-full h-1 shrink-0 overflow-hidden" style={{background:'var(--bg-3)'}}>
          <div className="h-full relative stripes" style={{width: '100%', background:'var(--accent)'}}>
            <div className="absolute inset-0 shimmer"></div>
          </div>
        </div>
      )}

      {/* Blocks or Full Text */}
      <div className="flex-1 min-h-0 overflow-y-auto px-8 py-6 custom-scrollbar">
        <div className="max-w-[820px] mx-auto flex flex-col gap-3">
          {file.segments.length > 0 ? (
            <>
              {file.segments.map((b, i) => (
                <div key={i} className="fade-up" style={{animationDelay: (Math.min(i, 20) * 40) + 'ms'}}>
                  <SpeakerBlock 
                    block={b} 
                    onChange={(t) => onUpdateBlock(file.localId, i, t)}
                    readOnly={isActive}
                  />
                </div>
              ))}
              <div className="text-center text-[11px] mono mt-4 mb-2" style={{color:'var(--text-mut)'}}>
                — end of transcript —
              </div>
            </>
          ) : (
            <textarea
              value={file.resultText}
              onChange={e => onUpdateFullText(file.localId, e.target.value)}
              placeholder={
                isActive
                  ? "Transcription will appear here..."
                  : file.status === "idle" ? "Press Start to begin transcription..." : "No segments found."
              }
              className="flex-1 w-full min-h-[400px] bg-transparent resize-none outline-none text-base leading-relaxed"
              style={{color:'var(--text)'}}
              readOnly={isActive}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function speakerColor(speakerLabel?: string) {
  if (!speakerLabel) return 'var(--text-mut)';
  // simple hash to color
  let hash = 0;
  for (let i = 0; i < speakerLabel.length; i++) {
    hash = speakerLabel.charCodeAt(i) + ((hash << 5) - hash);
  }
  const palette = ['#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#ef4444', '#ec4899'];
  return palette[Math.abs(hash) % palette.length];
}

function SpeakerBlock({ block, onChange, readOnly }: { block: Segment, onChange: (t: string) => void, readOnly: boolean }) {
  const [editing, setEditing] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  
  useEffect(() => {
    if (editing && taRef.current) {
      taRef.current.focus();
      taRef.current.style.height = 'auto';
      taRef.current.style.height = taRef.current.scrollHeight + 'px';
    }
  }, [editing]);

  const color = speakerColor(block.speaker);
  const timeStr = formatTime(block.start);

  return (
    <div className="sp-block rounded-xl p-4 group relative" style={{background:'var(--bg-2)', border:'1px solid var(--line)'}}>
      {block.speaker && (
        <div className="absolute left-0 top-3 bottom-3 w-[2px] rounded-r" style={{background: color, opacity:.6}}/>
      )}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          {block.speaker ? (
            <div className="w-6 h-6 rounded-full flex items-center justify-center"
                 style={{background: `color-mix(in oklch, ${color} 18%, transparent)`, color}}>
              <Icon name="speaker" size={12}/>
            </div>
          ) : (
            <Icon name="clock" size={12} className="text-white/40"/>
          )}
          <span className="text-[12.5px] font-semibold" style={{color: block.speaker ? color : 'var(--text-dim)'}}>
            {block.speaker || "Segment"}
          </span>
          <span className="text-[10.5px] mono flex items-center gap-1" style={{color:'var(--text-mut)'}}>
            <Icon name="clock" size={10}/>{timeStr}
          </span>
        </div>
        {!readOnly && (
          <button
            onClick={() => setEditing(e => !e)}
            className={`w-6 h-6 rounded-md flex items-center justify-center transition hover:bg-[var(--bg-3)] ${editing ? 'opacity-100 bg-[var(--bg-3)]' : 'opacity-0 group-hover:opacity-100'}`}
            style={{color:'var(--text-dim)'}}
            data-tip={editing ? 'Done' : 'Edit'}
          >
            <Icon name={editing ? 'check' : 'edit'} size={12}/>
          </button>
        )}
      </div>
      {editing ? (
        <textarea
          ref={taRef}
          value={block.text}
          onChange={(e) => { 
            onChange(e.target.value); 
            e.target.style.height='auto'; 
            e.target.style.height=e.target.scrollHeight+'px'; 
          }}
          onBlur={() => setEditing(false)}
          className="w-full bg-transparent text-[13.5px] leading-[1.65] resize-none outline-none"
          style={{color:'var(--text)'}}
        />
      ) : (
        <p
          onClick={() => { if (!readOnly) setEditing(true); }}
          className={`text-[13.5px] leading-[1.65] ${readOnly ? '' : 'cursor-text'}`}
          style={{color:'var(--text)', textWrap:'pretty'}}
        >
          {block.text}
        </p>
      )}
    </div>
  );
}
