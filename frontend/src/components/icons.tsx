import React from "react";

export const Icon = ({ name, size = 16, className = '', strokeWidth = 1.75 }: { name: string, size?: number, className?: string, strokeWidth?: number }) => {
  const p = { 
    width: size, 
    height: size, 
    viewBox: '0 0 24 24', 
    fill: 'none',
    stroke: 'currentColor', 
    strokeWidth, 
    strokeLinecap: 'round' as const, 
    strokeLinejoin: 'round' as const,
    className 
  };
  
  switch (name) {
    case 'upload-cloud': return (<svg {...p}><path d="M12 13v8"/><path d="m8 17 4-4 4 4"/><path d="M20 16.5A5 5 0 0 0 17 8h-1.26A8 8 0 1 0 4 16"/></svg>);
    case 'queue':        return (<svg {...p}><path d="M21 6H3"/><path d="M15 12H3"/><path d="M17 18H3"/></svg>);
    case 'play':         return (<svg {...p}><polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none"/></svg>);
    case 'pause':        return (<svg {...p}><rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none"/></svg>);
    case 'trash':        return (<svg {...p}><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6 18 20a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>);
    case 'x':            return (<svg {...p}><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>);
    case 'settings':     return (<svg {...p}><line x1="4" y1="6" x2="14" y2="6"/><line x1="18" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="10" y2="12"/><line x1="14" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="16" y2="18"/><line x1="20" y1="18" x2="20" y2="18"/><circle cx="16" cy="6" r="2" fill="var(--bg-1)"/><circle cx="12" cy="12" r="2" fill="var(--bg-1)"/><circle cx="18" cy="18" r="2" fill="var(--bg-1)"/></svg>);
    case 'chevron-down': return (<svg {...p}><path d="m6 9 6 6 6-6"/></svg>);
    case 'download':     return (<svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>);
    case 'refresh':      return (<svg {...p}><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>);
    case 'file-audio':   return (<svg {...p}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M10 18v-6l4 1.5v3"/><circle cx="10" cy="18" r="1.2"/><circle cx="14" cy="16.5" r="1.2"/></svg>);
    case 'file-doc':     return (<svg {...p}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>);
    case 'mic':          return (<svg {...p}><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><line x1="12" y1="18" x2="12" y2="22"/></svg>);
    case 'sun':          return (<svg {...p}><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>);
    case 'moon':         return (<svg {...p}><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>);
    case 'monitor':      return (<svg {...p}><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/></svg>);
    case 'check':        return (<svg {...p}><path d="M20 6 9 17l-5-5"/></svg>);
    case 'external':     return (<svg {...p}><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>);
    case 'cpu':          return (<svg {...p}><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/></svg>);
    case 'circle':       return (<svg {...p}><circle cx="12" cy="12" r="9"/></svg>);
    case 'edit':         return (<svg {...p}><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>);
    case 'speaker':      return (<svg {...p}><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>);
    case 'clock':        return (<svg {...p}><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>);
    case 'logo':         return (<svg {...p} strokeWidth={1.5}><rect x="3" y="3" width="18" height="18" rx="4" stroke="var(--accent)"/><path d="M8 14 V10 M8 14 L11 10 V14 M14 10 L17 14 M14 14 L17 10" stroke="var(--accent)"/></svg>);
    // New icons
    case 'search':       return (<svg {...p}><circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/></svg>);
    case 'copy':         return (<svg {...p}><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>);
    case 'volume':       return (<svg {...p}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>);
    case 'volume-x':     return (<svg {...p}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>);
    case 'skip-back':    return (<svg {...p}><polygon points="19 20 9 12 19 4 19 20"/><line x1="5" y1="19" x2="5" y2="5"/></svg>);
    case 'skip-forward': return (<svg {...p}><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" y1="5" x2="19" y2="19"/></svg>);
    case 'bar-chart':    return (<svg {...p}><line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/><line x1="6" y1="20" x2="6" y2="16"/></svg>);
    case 'tag':          return (<svg {...p}><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>);
    case 'layers':       return (<svg {...p}><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>);
    case 'shield':       return (<svg {...p}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>);
    case 'zap':          return (<svg {...p}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>);
    case 'info':         return (<svg {...p}><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>);
    case 'close-circle': return (<svg {...p}><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>);
    case 'filter':       return (<svg {...p}><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>);
    case 'window-minimize': return (<svg {...p}><path d="M5 12h14"/></svg>);
    case 'window-maximize': return (<svg {...p}><rect x="5" y="5" width="14" height="14" rx="1"/></svg>);
    case 'window-restore': return (<svg {...p}><path d="M9 5h10v10"/><rect x="5" y="9" width="10" height="10" rx="1"/></svg>);
    default: return null;
  }
};
