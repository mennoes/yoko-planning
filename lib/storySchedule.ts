const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const times = [9 * 60, 13 * 60, 17 * 60 + 30]
function minuteOfDay(ms: number) {
  const [h,m] = clock.format(ms).split(':').map(Number)
  return h * 60 + m
}

export function nextStoryRefresh(now = Date.now()) {
  const minute = minuteOfDay(now)
  const target = times.find(t => t > minute) ?? (1440 + times[0])
  const next = (Math.floor(now / 60000) + target - minute) * 60000
  // An overnight interval can cross a daylight-saving boundary.
  return next + (target % 1440 - minuteOfDay(next)) * 60000
}

// Load once on mount. A sleeping tab catches up just once, not on every focus.
export function scheduleStories(update: () => void) {
  let due = 0
  let timer: number | undefined
  function check() {
    if (document.hidden) return
    clearTimeout(timer)
    const now = Date.now()
    const refresh = now >= due
    if (refresh) due = nextStoryRefresh(now)
    timer = window.setTimeout(check, Math.max(1, due - now))
    if (refresh) update()
  }
  check()
  document.addEventListener('visibilitychange', check)
  return () => {
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', check)
  }
}
