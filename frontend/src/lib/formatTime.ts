/**
 * Format seconds to time string.
 * @param seconds - time in seconds
 * @param subtitle - if true, format as HH:MM:SS,mmm (SRT) or with custom ms separator
 * @param msSep - millisecond separator (',' for SRT, '.' for VTT)
 */
export function formatTime(seconds: number, subtitle = false, msSep: ',' | '.' = ','): string {
  if (!isFinite(seconds) || seconds < 0) return subtitle ? `00:00:00${msSep}000` : '0:00';
  const totalMilliseconds = Math.round(seconds * 1000);
  const h = Math.floor(totalMilliseconds / 3_600_000);
  const m = Math.floor((totalMilliseconds % 3_600_000) / 60_000);
  const s = Math.floor((totalMilliseconds % 60_000) / 1000);
  const ms = totalMilliseconds % 1000;

  if (subtitle) {
    const hh = String(h).padStart(2, '0');
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    const mmm = String(ms).padStart(3, '0');
    return `${hh}:${mm}:${ss}${msSep}${mmm}`;
  }

  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}
