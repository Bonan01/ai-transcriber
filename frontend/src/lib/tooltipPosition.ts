type Anchor = { left: number; right: number; top: number; bottom: number };
type Size = { width: number; height: number };

export function tooltipPosition(anchor: Anchor, tooltip: Size, viewport: Size) {
  const margin = 8;
  const gap = 8;
  const clamp = (value: number, maximum: number) => Math.max(margin, Math.min(value, maximum));
  const above = anchor.top - tooltip.height - gap;
  return {
    left: clamp((anchor.left + anchor.right - tooltip.width) / 2, viewport.width - tooltip.width - margin),
    top: clamp(above >= margin ? above : anchor.bottom + gap, viewport.height - tooltip.height - margin),
  };
}
