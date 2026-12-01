/** Choose the higher-contrast ink for stored board/group hex colors. */
export function planningBarInk(color: string): '#000' | '#fff' {
  const hex = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1]
  if (!hex) return '#fff'
  const rgb = hex.length === 3 ? [...hex].map(n => n + n) : hex.match(/../g)!
  const [r, g, b] = rgb.map(n => {
    const channel = parseInt(n, 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b >= Math.sqrt(0.05 * 1.05) - 0.05 ? '#000' : '#fff'
}
