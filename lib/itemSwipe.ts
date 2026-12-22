// Touch events keep their original target throughout the swipe. Unlike
// pointer capture they don't change hands between the grip and its header.
export function bindItemSwipe(header: HTMLElement, close: () => void) {
  const sheet = header.parentElement!
  const listeners = new AbortController()
  const options = { signal: listeners.signal, capture: true }
  let start: { x: number; y: number; time: number } | null = null
  let dragging = false
  let closing = false
  let animation: Animation | undefined

  function begin(target: EventTarget | null, point: Touch | PointerEvent, time: number) {
    if (closing || !(target instanceof Element)) return
    dragging = false
    start = null
    if (target.closest('input, textarea, select, [contenteditable=true], [role=slider], canvas, svg')) return
    if (!header.contains(target)) {
      // Only take a fresh downward gesture at the very top. Never take
      // over a scroll that started further down in the comments.
      for (let node: Element | null = target; node && node !== sheet; node = node.parentElement) {
        if (node.scrollTop > 1) return
      }
    }
    animation?.cancel()
    start = { x: point.clientX, y: point.clientY, time }
  }

  function move(point: Touch | PointerEvent, event: Event) {
    if (!start) return
    const dy = point.clientY - start.y
    if (!dragging) {
      const dx = Math.abs(point.clientX - start.x)
      if (Math.max(dx, Math.abs(dy)) < 3) return
      if (dy <= dx || !event.cancelable) { start = null; return }
      dragging = true
    }
    if (event.cancelable) event.preventDefault()
    sheet.style.transform = `translateY(${Math.max(0, dy)}px)`
  }

  function finish(point?: Touch | PointerEvent, time = 0) {
    const origin = start
    start = null
    if (!origin || !dragging) return
    const distance = point ? point.clientY - origin.y : 0
    closing = distance >= 56 || (distance >= 26 && distance > (time - origin.time) * 0.4)
    const from = sheet.style.transform
    sheet.style.transform = ''
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (closing) close()
      return
    }
    animation = sheet.animate([{ transform: from }, { transform: closing ? 'translateY(100%)' : 'translateY(0)' }],
      { duration: closing ? 170 : 140, easing: 'ease-out', fill: closing ? 'forwards' : 'none' })
    if (closing) animation.onfinish = close
  }

  sheet.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) return finish()
    begin(e.target, e.touches[0], e.timeStamp)
  }, options)
  sheet.addEventListener('touchmove', e => {
    if (e.touches.length === 1) move(e.touches[0], e)
  }, { ...options, passive: false })
  sheet.addEventListener('touchend', e => finish(e.changedTouches[0], e.timeStamp), options)
  sheet.addEventListener('touchcancel', () => finish(), options)

  // Mouse/pen on narrow screens. Ignore the parallel pointer events a
  // touchscreen sends, including pointercancel when native scrolling begins.
  sheet.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' || !e.isPrimary || e.button !== 0) return
    dragging = false
    if (!(e.target instanceof Element) || !header.contains(e.target)) return
    begin(e.target, e, e.timeStamp)
    if (start && e.target instanceof Element) e.target.setPointerCapture(e.pointerId)
  }, options)
  header.addEventListener('pointermove', e => { if (e.pointerType !== 'touch') move(e, e) }, options)
  header.addEventListener('pointerup', e => { if (e.pointerType !== 'touch') finish(e, e.timeStamp) }, options)
  header.addEventListener('pointercancel', e => { if (e.pointerType !== 'touch') finish() }, options)
  sheet.addEventListener('click', e => {
    if (dragging && e.detail) { e.preventDefault(); e.stopPropagation() }
  }, options)
  return () => {
    listeners.abort()
    animation?.cancel()
    sheet.style.transform = ''
  }
}
