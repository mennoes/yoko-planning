'use client'
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { finishDropbox } from '@/lib/dropboxStoriesClient'

export default function StoriesCallback() {
  const started = useRef(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    void finishDropbox().then(() => location.replace('/')).catch(() => setFailed(true))
  }, [])
  return <main style={{ padding: 32 }}><h1>Dropbox verbinden</h1>
    <p>{failed ? 'De verbinding is niet gemaakt. Probeer het opnieuw vanaf Home.' : 'Je wordt teruggebracht naar de studio.'}</p>
    <Link href="/">Terug naar Home</Link></main>
}
