/**
 * Choose ink for stored board/group hex colors.
 *
 * White is the visual default for coloured planning bars. We only switch to
 * black when white really becomes too weak (yellow, lime, light grey, etc.).
 * Comparing the two ratios directly made saturated red pick black even though
 * white is comfortably readable and much calmer in the planning overview.
 */
export function planningBarInk(color: string): '#000' | '#fff' {
  const hex = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1]
  if (!hex) return '#fff'
  const rgb = hex.length === 3 ? [...hex].map(n => n + n) : hex.match(/../g)!
  const [r, g, b] = rgb.map(n => {
    const channel = parseInt(n, 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const whiteContrast = 1.05 / (luminance + 0.05)

  // De compacte balklabels hebben daarnaast een donkere tekstschaduw. Met
  // 2.75:1 blijft wit helder op rood, paars en blauw; echt lichte kleuren
  // schakelen naar zwart voordat wit wegvalt.
  return whiteContrast < 2.75 ? '#000' : '#fff'
}
