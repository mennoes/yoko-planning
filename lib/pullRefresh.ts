export const threshold = 62

// The planner scrolls inside main, not the browser viewport. A pull belongs
// to the page only if every scrollable layer starts at its upper edge.
export function bindPullRefresh(main: HTMLElement, progress: (px: number) => void, refresh: () => void) {
  let origin: { x: number; y: number } | undefined
  let distance = 0
  function cancel() {
    origin = undefined
    if (distance) progress(0)
    distance = 0
  }
  function start(e: TouchEvent) {
    cancel()
    if (e.touches.length !== 1 || main.scrollTop > 1 || !(e.target instanceof Element)) return
    if (e.target.closest('input,textarea,select,[contenteditable=true],[role=dialog],dialog,[role=slider]')) return
    for (let node: Element | null = e.target; node && node !== main; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.position === 'fixed' || style.touchAction === 'none') return
      if (node.scrollTop > 1 && /auto|scroll/.test(style.overflowY)) return
    }
    origin = { x: e.touches[0].clientX, y: e.touches[0].clientY }
  }
  function move(e: TouchEvent) {
    if (!origin) return
    if (e.touches.length !== 1 || main.scrollTop > 1 || e.defaultPrevented) return cancel()
    const dx = Math.abs(e.touches[0].clientX - origin.x)
    const dy = e.touches[0].clientY - origin.y
    if (!distance && Math.max(dx, Math.abs(dy)) < 3) return
    if (dy <= dx) return cancel()
    if (e.cancelable) e.preventDefault()
    distance = Math.min(dy, threshold)
    progress(distance)
  }
  function end(e: TouchEvent) {
    const reload = distance >= threshold && main.scrollTop <= 1 && e.touches.length === 0
    cancel()
    if (reload) refresh()
  }
  const controller = new AbortController()
  const options = { signal: controller.signal, capture: true }
  main.addEventListener('touchstart', start, { ...options, passive: true })
  main.addEventListener('touchmove', move, { ...options, passive: false })
  main.addEventListener('touchend', end, options)
  main.addEventListener('touchcancel', cancel, options)
  return () => controller.abort()
}
