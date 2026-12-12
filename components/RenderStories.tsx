'use client'
import { useState, useEffect, useMemo, useRef, useLayoutEffect } from 'react'
import { useTeam } from './TeamContext'
import { UserAvatar } from './UserAvatar'
import { folderVersions, recentExports, renderToken, streamUrl } from '@/lib/dropboxStoriesClient'
import { studio } from '@/lib/studioClient'
import { scheduleStories } from '@/lib/storySchedule'
import { supabase } from '@/lib/supabase'
import { exportStories, storyCarousel, videoKey, shortRenderLabel, type ExportFile, type RenderStory, type StudioProject } from '@/lib/renderStories'
import { storyPreviewCache } from '@/lib/storyPreviewCache'
import { StoryPreview, StorySpinner } from './StoryPreview'
import { addRenderComment, applaudPost, loadCommentsFor, onCommentsUpdate, type CommentReply } from '@/lib/commentsStore'
import { useRouter } from 'next/navigation'
import css from './renderStories.module.css'
import { getBoardConfig } from '@/lib/boardsRegistry'
import { latestExports, renderFamily } from '@/lib/renderStories'

export function RenderStories({ linked, projects, viewer, open }: { linked: RenderStory[]; projects: StudioProject[]; viewer: string
  open: (s: {board: string; itemId: string; subId?: string}) => void }) {
  const { allMembers } = useTeam()
  const router = useRouter()
  const [clipKey, selectClip] = useState('')
  const [version,setVersion]=useState('')
  const [hidden,setHidden]=useState<Record<string,number>>({})
  const [hiding,setHiding]=useState(false)
  const [applause, setApplause] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [actionError, setActionError] = useState('')
  const [manual, setFiles] = useState<ExportFile[] | null>(null)
  const [checked,setChecked]=useState(false)
  const [automatic,setAutomatic]=useState(false)
  const [extra,setExtra]=useState<(ExportFile & {proof:string})[] | null>(null)
  const proofs=useRef(new Map<string,string>())
  const files=useMemo(()=>automatic?[...(manual??[]),...(extra??[])]:manual??[],[manual,extra,automatic])
  const [older,setOlder]=useState<ExportFile[]>([])
  const [token, setToken] = useState<string | null>(null)
  const [statusError,setStatusError]=useState(false)
  const [feedError,setFeedError]=useState(false)
  const [scanError,setScanError]=useState(false)
  const notice=statusError?'Studioverhalen niet opgehaald.':feedError?'Dropbox is nu niet bereikbaar.':
    automatic && scanError?'Nieuwe projectmappen niet gecontroleerd.':''
  const [selected, select] = useState<string | null>(null)
  const [reload, retry] = useState(0)
  const [preparedFor, setPreparedFor] = useState('')
  const [allowWarm,setAllowWarm] = useState(false)
  useEffect(()=>{
    const connection=(navigator as Navigator & {connection?:EventTarget & {saveData?:boolean;effectiveType?:string}}).connection
    const check=()=>setAllowWarm(!document.hidden && !connection?.saveData && !['2g','slow-2g'].includes(connection?.effectiveType || ''))
    check(); document.addEventListener('visibilitychange',check); connection?.addEventListener('change',check)
    return ()=>{document.removeEventListener('visibilitychange',check);connection?.removeEventListener('change',check)}
  },[])
  const [admin,setAdmin]=useState(false)
  const manualProofs=useRef(new Map<string,string>())
  const cache=useMemo(()=>token ? storyPreviewCache(async(key,signal)=>{
    if(!supabase)return streamUrl(token,key,signal)
    const automatic=proofs.current.has(key)
    const proof=proofs.current.get(key)??manualProofs.current.get(key)
    try{return (await studio('stream',{id:key,proof},signal)).link}
    catch(error){
      if(!(error instanceof Error) || error.message!=='missing' || !proof || signal.aborted)throw error
      // Playback proofs last one hour. Re-authorize from the shared snapshot.
      const {files}=await studio(automatic?'discover':'feed',{},signal)
      const fresh=files.find(f=>f.id===key)
      if(!fresh)throw error
      return (await studio('stream',{id:key,proof:fresh.proof},signal)).link
    }
  }) : null,[token,reload])
  useEffect(()=>()=>cache?.clear(),[cache])
  useEffect(() => {
    if(!supabase){setToken(renderToken(viewer));setChecked(true);return}
    const ac=new AbortController()
    async function check(){
      if(document.hidden)return
      try{
        const status=await studio('status',{},ac.signal)
        if(ac.signal.aborted)return
        setAdmin(status.admin)
        setHidden(prev=>{
          const next={...prev}
          for(const [id,time] of Object.entries(status.hidden))next[id]=Math.max(time,next[id]??0)
          return next
        })
        setAutomatic(status.automatic)
        if(!status.automatic){setExtra(null);proofs.current.clear()}
        setChecked(true)
        setToken(status.connected?'studio':null)
        if(!status.connected){setFiles([]);setOlder([])}
        setStatusError(false)
      }catch{if(!ac.signal.aborted)setStatusError(true)}
    }
    const stop=scheduleStories(check)
    return ()=>{ac.abort();stop()}
  }, [viewer,reload])
  const feedSession=supabase ? viewer : token
  useEffect(() => {
    // Fetch approved media alongside the status check, not one round trip later.
    if (!feedSession) return
    const ac = new AbortController()
    let running = false
    async function update() {
      if (running || document.hidden) return
      running = true
      try {
        const feed=supabase ? await studio('feed',{},ac.signal) : null
        if(ac.signal.aborted)return
        if(feed)manualProofs.current=new Map(feed.files.map(f=>[f.id,f.proof]))
        const found = feed ? feed.files : await recentExports(feedSession!, ac.signal, first=>{
          if (!ac.signal.aborted && first.length) setFiles(previous=>previous?.length?previous:first)
        })
        if (!ac.signal.aborted) { setFiles(found); setFeedError(false) }
      } catch (e) {
        if (ac.signal.aborted) return
        if (e instanceof Error && e.message === 'unlinked') { setFiles([]); setOlder([]); setToken(null) }
        else setFeedError(true)
      } finally { running = false }
    }
    const stop=scheduleStories(update)
    return () => { ac.abort(); stop() }
  }, [feedSession, reload])
  useEffect(()=>{
    // The endpoint checks opt-in itself. Start alongside status and feed;
    // never wait for the status round trip to begin loading newer projects.
    if(!supabase || !viewer)return
    const ac=new AbortController()
    let running=false
    async function update(){
      if(document.hidden || running)return
      running=true
      try{
        const result=await studio('discover',{},ac.signal)
        if(ac.signal.aborted)return
        proofs.current=new Map(result.files.map(f=>[f.id,f.proof]))
        setExtra(result.files)
        setScanError(false)
      }catch{if(!ac.signal.aborted)setScanError(true)}
      finally{running=false}
    }
    const stop=scheduleStories(update)
    window.addEventListener('studio-export-approved',update)
    return ()=>{ac.abort();stop();window.removeEventListener('studio-export-approved',update)}
  },[viewer,reload])
  const [menu,setMenu]=useState('')
  const [lookup,setLookup]=useState('')
  const picker=useRef<HTMLDivElement>(null)
  const {posts,versions} = useMemo(() => {
    const current=latestExports(token ? [...older,...files] : files)
    return storyCarousel(supabase && !checked ? [] : [...exportStories(current, projects), ...linked],hidden)
  }, [files, older, token, projects, linked,hidden,checked])
  const i = Math.max(0, posts.findIndex(s => s.key === selected))
  const post = posts[i]
  const n = Math.max(0, post?.renders.findIndex(r => r.key === clipKey) ?? 0)
  const latest = post?.renders[n]
  const options=latest?versions.get(videoKey(latest))??[]:[]
  const story=options.find(r=>r.key===version)??latest
  // Keep the visible clip when later search pages (or a refresh) arrive.
  const postKey = post?.key
  const storyKey = story?.key
  const menuOpen = !!storyKey && menu===storyKey
  const family = story ? renderFamily(story.title) : null
  const source = files.find(f=>f.id===story?.fileId) ?? older.find(f=>f.id===story?.fileId)
  useEffect(()=>{
    if (!menuOpen) return
    const close=(e:PointerEvent)=>{if(!picker.current?.contains(e.target as Node)) setMenu('')}
    document.addEventListener('pointerdown',close)
    return ()=>document.removeEventListener('pointerdown',close)
  },[menuOpen])
  useEffect(()=>{
    if (!menuOpen || !token || !source || family===null) return
    if(proofs.current.has(source.id)||manualProofs.current.has(source.id)){setLookup('');return}
    const ac=new AbortController()
    setLookup('Versies zoeken…')
    const versions=supabase ? studio('versions',{id:source.id},ac.signal).then(r=>r.files) : folderVersions(token,source,ac.signal)
    versions.then(results=>{
      if (ac.signal.aborted) return
      const matches=results.filter(f=>renderFamily(f.name)===family && f.id!==source.id)
      setOlder(previous=>Array.from(new Map([...previous,...matches].map(f=>[f.id,f])).values()))
      setLookup('')
    }).catch(()=>{if(!ac.signal.aborted)setLookup('Oudere versies niet opgehaald.')})
    return ()=>ac.abort()
  },[menuOpen,token,source,family])
  const feedbackKey = 'studio-render:' + JSON.stringify([postKey,storyKey,story?.attached])
  const [expanded,setExpanded] = useState('')
  const showFeedback = expanded === feedbackKey
  const [drafts,setDrafts] = useState<Record<string,string>>({})
  const draft = drafts[feedbackKey] ?? ''
  const [posting,setPosting] = useState(false)
  const [failedPost,setFailedPost] = useState('')
  const [feedback,setFeedback] = useState<CommentReply[]>([])
  useEffect(()=>{
    const refresh = () => setFeedback(loadCommentsFor(feedbackKey).flatMap(c=>c.thread)
      .sort((a,b)=>b.createdAt.localeCompare(a.createdAt)))
    refresh()
    return onCommentsUpdate(refresh)
  },[feedbackKey])
  // Until the viewer navigates, follow the newest result, including late Dropbox batches.
  const context = post ? 'studio-story:' + post.key : ''
  useEffect(() => {
    const refresh = () => setApplause(loadCommentsFor(context).flatMap(c => c.thread[0]?.authorId || []))
    refresh()
    return onCommentsUpdate(refresh)
  }, [context])
  const today = new Date().toLocaleDateString('sv-SE')
  const from = new Date(Date.now() - 7 * 86400000).toLocaleDateString('sv-SE')
  const working = useMemo(() => projects.filter(p => p.done ? p.end && p.end >= from && p.end <= today
    : p.start && p.start <= today && p.end && p.end >= today)
    .sort((a,b) => Number(a.done) - Number(b.done) || (b.start ?? '').localeCompare(a.start ?? '')).slice(0,8), [projects, today, from])
  const j = Math.max(0, working.findIndex(p => JSON.stringify([p.board,p.itemId]) === selected))
  const loading=!story && !notice && (!checked || (token && (manual===null || (automatic && extra===null))))
  const fallback = !story && !loading && !notice ? working[j] : undefined
  const id = story?.fileId
  const strip=useRef<HTMLDivElement>(null)
  const dragStart=useRef<{y:number;top:number}|null>(null)
  const dragged=useRef(false)
  const slides=useMemo(()=>posts.map(p=>({render:p===post?story:p.renders[0],project:p.key})),[posts,post,story])
  // Keep the incoming player mounted across the wrap, even with two projects.
  const [turn,setTurn]=useState(0)
  const loop=slides.length>1
  const frames=loop ? [-1,0,1].map(d=>slides[(i+d+slides.length)%slides.length]) : slides
  const slot=loop?1:0
  useLayoutEffect(()=>{
    const row=strip.current
    if(!row || !loop)return
    const center=()=> (row.children[1] as HTMLElement).offsetTop
    row.style.scrollSnapType=''
    row.scrollTop=center()
    let timer:number|undefined
    let touching=false
    function settle(){
      if(!row || touching || dragStart.current)return
      const step=center()
      if(!step)return
      const delta=Math.sign(Math.round(row.scrollTop/step)-1)
      row.style.scrollSnapType=''
      if(!delta)return
      setTurn(t=>t+delta)
      setActionError('');setMenu('');setVersion('');selectClip('')
      select(slides[(i+delta+slides.length)%slides.length].project)
    }
    const later=()=>{clearTimeout(timer);timer=window.setTimeout(settle,160)}
    const start=()=>{touching=true}
    const end=()=>{touching=false;later()}
    row.addEventListener('scrollend',settle)
    if(!('onscrollend' in window)){
      row.addEventListener('scroll',later)
      row.addEventListener('touchstart',start)
      row.addEventListener('touchend',end)
      row.addEventListener('touchcancel',end)
    }
    return ()=>{
      clearTimeout(timer)
      row.removeEventListener('scrollend',settle)
      row.removeEventListener('scroll',later)
      row.removeEventListener('touchstart',start)
      row.removeEventListener('touchend',end)
      row.removeEventListener('touchcancel',end)
    }
  },[i,loop,slides])
  function glide(delta:number){
    const row=strip.current
    if(!row || !loop)return
    const top=(row.children[1+delta] as HTMLElement).offsetTop
    row.scrollTo({top,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
    if(Math.abs(row.scrollTop-top)<1)row.dispatchEvent(new Event('scrollend'))
  }
  const adjacent=frames[slot+1]?.render
  const nextClip=post?.renders[n+1]
  const warm=allowWarm && preparedFor===storyKey
  useEffect(()=>{
    // Let the visible player get its first frame before competing for bandwidth.
    if(warm && adjacent?.fileId)void cache?.get(adjacent.fileId,adjacent.attached).catch(()=>{})
    if(warm && nextClip?.fileId)void cache?.get(nextClip.fileId,nextClip.attached).catch(()=>{})
  },[warm,adjacent,nextClip,cache])
  const dots = useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const row = dots.current
    const current = row?.querySelector<HTMLButtonElement>('[aria-current="true"]')
    if (row && current) row.scrollLeft = current.offsetLeft + (current.offsetWidth-row.clientWidth)/2
  },[storyKey,post?.renders.length])
  const projectRail=useRef<HTMLDivElement>(null)
  const swipe=useRef<{x:number;y:number}|null>(null)
  const choices=posts.length ? posts.map(p=>({key:p.key,name:p.renders[0].project}))
    : fallback ? working.map(p=>({key:JSON.stringify([p.board,p.itemId]),name:p.project})) : []
  const activeIndex=post ? i : j
  const activeKey=choices[activeIndex]?.key
  useLayoutEffect(()=>{
    const rail=projectRail.current
    if(!rail)return
    const reveal=()=>{
      const current=rail.querySelector<HTMLButtonElement>('[aria-current="true"]')
      if(current)rail.scrollLeft=current.offsetLeft+(current.offsetWidth-rail.clientWidth)/2
    }
    reveal()
    const observer=new ResizeObserver(reveal)
    observer.observe(rail)
    return ()=>observer.disconnect()
  },[activeKey,activeIndex,choices.length])
  function chooseProject(index:number){
    const target=choices[(index+choices.length)%choices.length]
    if(target.key===activeKey && n===0 && !version)return
    setVersion('')
    setActionError('');setMenu('');selectClip('');select(target.key)
  }
  // The vertical strip has one frame per project. The title and team row
  // also support horizontal shortcuts without blocking page scrolling.
  const projectSwipe={
    onTouchStart(e:React.TouchEvent){
      const t=e.touches[0]
      swipe.current=e.touches.length===1 && choices.length>1 &&
        !(e.target as Element).closest('textarea,form,[role="group"]')
        ? {x:t.clientX,y:t.clientY}:null
    },
    onTouchCancel(){swipe.current=null},
    onTouchEnd(e:React.TouchEvent){
      const start=swipe.current
      swipe.current=null
      const t=e.changedTouches[0]
      if(!start || !t)return
      const dx=t.clientX-start.x
      if(Math.abs(dx)>=32 && Math.abs(dx)>1.5*Math.abs(t.clientY-start.y)){
        if(e.cancelable)e.preventDefault()
        chooseProject(activeIndex+(dx<0?1:-1))
      }
    },
  }
  function projectArrow(delta:number){
    return <button aria-label={delta<0?'Vorig project':'Volgend project'} onClick={()=>chooseProject(activeIndex+delta)}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={delta<0?'M10 3L5 8l5 5':'M6 3l5 5-5 5'}/>
      </svg>
    </button>
  }
  function moveClip(delta: number) {
    setVersion('')
    if (post) {
      select(post.key)
      selectClip(post.renders[(n + delta + post.renders.length) % post.renders.length].key)
    }
    setActionError('')
  }
  async function removeVideo(){
    if(!latest || hiding || !window.confirm('Weet je zeker dat je “'+latest.title+'” en alle eerdere versies voor iedereen uit Stories wilt halen? De bestanden blijven in Dropbox.'))return
    const key=videoKey(latest)
    setHiding(true);setActionError('')
    try{
      const {until}=await studio('hideVideo',{key})
      setHidden(prev=>({...prev,[key]:until}))
      setMenu('');setVersion('');selectClip('')
    }catch{setActionError('Video niet verborgen. Probeer opnieuw.')}
    finally{setHiding(false)}
  }
  function makeSocial() {
    if (!story) return
    try {
      const projectLink = new URL('/projects/' + encodeURIComponent(story.board), location.origin)
      projectLink.searchParams.set('focus',story.itemId)
      // Private home links retain each viewer's Dropbox permissions. Never
      // persist a temporary playback URL or copy a shared-link access token.
      const fileLink = story.fileId && story.link.startsWith('https://www.dropbox.com/home/') ? '\n' + story.link : ''
      sessionStorage.setItem('yoko-social-draft',JSON.stringify({title:'Social: ' + story.project,
        body:story.title + fileLink + (story.standalone?'':'\nProject: ' + projectLink.href)}))
      router.push('/ideas#maak-social')
    } catch { setActionError('Het concept kon niet worden geopend. Probeer het opnieuw.') }
  }
  const names = story?.owners.map(id => allMembers.find(m => m.id === id)?.name || id).join(' · ')
  if(loading)return <section className={css.card} aria-label="Studio stories" aria-busy="true">
    <header className={css.pending}><h2>Studio stories</h2></header>
    <div className={css.stage}><StorySpinner /></div>
    <div className={css.pendingCaption} aria-hidden="true"/>
  </section>
  return <section className={css.card} aria-label="Studio stories" aria-roledescription="carrousel">
    {choices.length>1 && <div className={css.nav} role="group" aria-label="Projecten">
      {projectArrow(-1)}
      <div className={css.rail} ref={projectRail}>
        {choices.map(({key,name},index)=>{
          const label=name.match(/S\d+\s*E\d+\s*\((.+)\)$/i)?.[1] || name
          return <button key={key} aria-label={'Bekijk project: '+name} title={name}
            aria-current={index===activeIndex} onClick={()=>chooseProject(index)}>
            {label}
          </button>
        })}
      </div>
      {projectArrow(1)}
    </div>}
    <header {...projectSwipe}>
      {story ? <div className={css.heading} aria-live="polite">
        <div className={css.titleRow}>
          {story.standalone ? <strong className={css.project} style={{cursor:'default'}}>{story.project}</strong> :
            <button className={css.project} title={story.project} onClick={() => open(story)}>{story.project} ↗</button>}
          <div className={css.picker} ref={picker} onKeyDown={e=>{
            if(e.key==='Escape'){setMenu('');picker.current?.querySelector('button')?.focus()}
          }} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setMenu('')}}>
            <button className={css.file} title={story.title} aria-label={'Versies: '+story.title} aria-expanded={menuOpen}
              onClick={()=>{setLookup('');setMenu(menuOpen?'':story.key)}}>{shortRenderLabel(story.title)}</button>
            {menuOpen && <div className={css.versions} role="group" aria-label="Versies en renders">
              <small>{story.standalone?'Losse export':getBoardConfig(story.board)?.name || story.board}
                {story.attached>0 && (!id || source?.renderedAt) && ' · '+(id?'Export':'Gekoppeld')+' '+new Date(story.attached).toLocaleDateString('nl-NL',{day:'numeric',month:'short'})}</small>
              {options.map(r=><button key={r.key} aria-current={r===story} onClick={()=>{
                setMenu('');select(post.key);selectClip(latest.key);setVersion(r===latest?'':r.key);picker.current?.querySelector('button')?.focus()
              }}>{r===story?'✓ ':''}{r.title}</button>)}
              {lookup && <small>{lookup}</small>}
              <a href={story.link} target="_blank" rel="noreferrer">Open in Dropbox ↗</a>
            </div>}
          </div>
          {admin && token && story.kind==='video' && <button className={css.hideVideo} type="button" disabled={hiding}
            aria-label="Video uit stories halen" title="Video uit stories halen" onClick={removeVideo}>×</button>}
        </div>
        {!story.standalone && <button className={css.status} data-status={story.status?.startsWith('Working on')?'Working on':story.status || (story.done?'Done':'')}
            title={(story.status || (story.done?'Done':'Geen status'))+' · Open item om de status te wijzigen'} onClick={()=>open(story)}>
            {story.status?.startsWith('Working on')?'Working on':story.status || (story.done?'Done':'Geen status')}
          </button>}
      </div> : <h2>Studio stories</h2>}

    </header>
    {story ? <>
      <div className={css.stage} data-loop={loop}>
        <div className={css.strip} ref={strip}
          onPointerDown={e=>{
            dragged.current=false
            if(!loop || e.pointerType!=='mouse' || e.button!==0 || (e.target as Element).closest('input,a,button:not(.'+css.play+')'))return
            dragStart.current={y:e.clientY,top:e.currentTarget.scrollTop}
            ;(e.target as Element).setPointerCapture(e.pointerId)
          }}
          onDragStart={e=>{if(dragStart.current!==null)e.preventDefault()}}
          onPointerMove={e=>{
            const start=dragStart.current
            if(!start || e.pointerType!=='mouse' || Math.abs(start.y-e.clientY)<4 && !dragged.current)return
            dragged.current=true
            e.currentTarget.style.scrollSnapType='none'
            e.currentTarget.scrollTop=start.top+start.y-e.clientY
          }}
          onPointerCancel={e=>{
            if(!dragStart.current)return
            dragStart.current=null
            glide(0)
          }}
          onPointerUp={e=>{
            const start=dragStart.current
            dragStart.current=null
            if(!start || !dragged.current)return
            glide(Math.abs(start.y-e.clientY)<32?0:Math.sign(start.y-e.clientY))
          }}
          onClickCapture={e=>{if(dragged.current && e.detail){e.stopPropagation();dragged.current=false}}}
          onKeyDown={e=>{
          if(e.target instanceof HTMLInputElement)return
          if(e.key==='ArrowDown' || e.key==='ArrowUp'){
            e.preventDefault();glide(e.key==='ArrowDown'?1:-1)
          }
        }}>
          {frames.map(({render,project},index)=>{
            const active=index===slot
            const clips=active && warm && nextClip?.kind==='video' ? [render,nextClip] : [render]
            return <div key={JSON.stringify([project,reload,turn+index-slot])} className={css.slide} aria-hidden={!active}>
              {(active || warm) && clips.map((clip,k)=>
                <StoryPreview key={JSON.stringify([clip.key,clip.attached])} story={clip} active={active && k===0}
                  standby={k>0} peek={warm && (index===slot+1 || k>0)} cache={cache} onReady={setPreparedFor}
                  onEnd={()=>{if(!menuOpen && !showFeedback && n+1<post.renders.length)moveClip(1)}}/>)}
            </div>
          })}
        </div>
        {loop && adjacent && <button className={css.peekNext} type="button" title={adjacent.project}
          aria-label={'Volgend project: '+adjacent.project} onClick={()=>glide(1)}>
          <span>↓ {adjacent.project}</span>
        </button>}
        {post.renders.length > 1 && <div className={css.clipButtons}>
          {[-1,1].map(delta=><button key={delta} type="button"
            aria-label={delta<0?'Vorige video':'Volgende video'} onClick={()=>moveClip(delta)}>
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{transform:delta<0?'rotate(180deg)':undefined}}>
              <path d="M9 5l7 7-7 7"/>
            </svg>
          </button>)}
        </div>}
      </div>
      {post.renders.length > 1 && <div className={css.clipNav} role="group" aria-label="Renders">
        <div ref={dots} className={css.dots}>
          {post.renders.map((render,index)=><button key={render.key} type="button"
            aria-label={`Render ${index+1} van ${post.renders.length}`} aria-current={index===n}
            title={render.title} onClick={()=>moveClip(index-n)} />)}
        </div>
      </div>}
      <div className={css.caption} aria-live="polite" {...projectSwipe}>
        <div className={css.credits}>
          {names && <div className={css.people} title={names}>{story.owners.slice(0,3).map(id => <UserAvatar key={id} memberId={id} size={24} />)}<span>Team: {names}</span></div>}
          {story.attached>0 && (!id || source?.renderedAt) && <time dateTime={new Date(story.attached).toISOString()}>
            {id?'Export':'Gekoppeld'} {new Date(story.attached).toLocaleDateString('nl-NL',{day:'numeric',month:'short'})}
          </time>}
        </div>
        <div className={css.actions}>
          <button disabled={sending || applause.includes(viewer)} aria-label={'Applaus voor ' + story.project}
            title={applause.map(id=>allMembers.find(m=>m.id===id)?.name || id).join(', ') || 'Geef het team applaus'}
            onClick={async () => { setSending(true); setActionError('')
              try { await applaudPost(context,viewer,allMembers.find(m=>m.id===viewer)?.name || viewer) }
              catch { setActionError('Je applaus is niet opgeslagen. Probeer het opnieuw.') }
              finally { setSending(false) }
            }}>👏 {applause.length || null}</button>
          <button title="Feedback" aria-label={feedback.length?'Feedback · '+feedback.length:'Feedback'} aria-expanded={showFeedback} onClick={()=>setExpanded(showFeedback?'':feedbackKey)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-6 4v-4a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2Z"/></svg>
            {feedback.length || null}
          </button>
          <button aria-label="Maak social" title="Maak social" onClick={makeSocial}>Social ↗</button>
        </div>
        {showFeedback && <div className={css.feedback}>
          <form onSubmit={async e=>{
            e.preventDefault()
            if (!draft.trim() || posting) return
            setPosting(true); setFailedPost('')
            try {
              await addRenderComment(feedbackKey,{memberId:viewer,name:allMembers.find(m=>m.id===viewer)?.name || viewer},draft)
              setDrafts(prev=>({...prev,[feedbackKey]:''}))
            } catch { setFailedPost(feedbackKey) }
            finally { setPosting(false) }
          }}>
            <textarea rows={2} placeholder="Feedback op deze render…" aria-label="Feedback op deze render"
              value={draft} disabled={posting} onChange={e=>{const value=e.target.value;setDrafts(prev=>({...prev,[feedbackKey]:value}))}} />
            <button disabled={posting || !draft.trim()}>Plaats</button>
          </form>
          {failedPost===feedbackKey && <small role="alert">Niet geplaatst. Probeer het opnieuw.</small>}
          {feedback.length>0 && <ul>{feedback.map(reply=><li key={reply.id}>
            <strong>{reply.author}</strong> {reply.body}
          </li>)}</ul>}
        </div>}
      </div>
    </> : fallback ? <div className={css.projectStory}>
      <small>{fallback.done ? 'Recent afgerond' : 'Nu in productie'} · {fallback.board}</small>
      <button className={css.project} onClick={() => open(fallback)}>{fallback.project} ↗</button>
      <div className={css.people}>{fallback.owners.slice(0,3).map(id => <UserAvatar key={id} memberId={id} size={32} />)}
        <span>{fallback.owners.map(id => allMembers.find(m => m.id === id)?.name || id).join(' · ') || 'Nog niet toegewezen'}</span></div>
      <small>Uit de planning · geen renderpreview</small>
    </div> : <div className={css.empty}><strong>Laatste exports</strong><p>{token ? 'Nog geen recente exports gevonden die eenduidig bij een planningitem horen.' : 'Hier verschijnen de nieuwste renders uit de projectmappen, met het team dat eraan werkt.'}</p></div>}
    {(notice || (admin && !token)) && <footer>
      {notice && <button onClick={() => {setStatusError(false);setFeedError(false);setScanError(false);setPreparedFor('');retry(n => n + 1)}}>Opnieuw</button>}
      {admin && !token && <a href="/dropbox/stories">Dropbox koppelen voor de studio</a>}
    </footer>}{(notice || actionError) && <small role="status">{actionError || notice}</small>}
  </section>
}
