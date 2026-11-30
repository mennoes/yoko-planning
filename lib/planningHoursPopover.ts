type Anchor = { left: number; right: number; top: number; bottom: number }

export function positionHoursPopover(anchor: Anchor, width: number, height: number, vw: number, vh: number) {
  const inset = 8
  const gap = 8
  const clamp = (value: number, max: number) => Math.max(inset, Math.min(value, max - inset))
  const right = anchor.right + gap
  const left = anchor.left - gap - width
  if (right + width <= vw - inset || left >= inset) {
    return { left: right + width <= vw - inset ? right : left, top: clamp(anchor.top, vh - height) }
  }
  // On narrow layouts, keep the panel near the tapped number without covering it where possible.
  const below = anchor.bottom + gap
  const above = anchor.top - gap - height
  const preferBelow = below + height <= vh - inset || (above < inset && vh - anchor.bottom >= anchor.top)
  return { left: clamp(anchor.left, vw - width), top: clamp(preferBelow ? below : above, vh - height) }
}
