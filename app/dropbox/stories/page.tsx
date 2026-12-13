'use client'
import {useEffect,useRef,useState} from 'react'
import Link from 'next/link'
import {connectDropbox,finishDropbox} from '@/lib/dropboxStoriesClient'
import {studio} from '@/lib/studioClient'

export default function StoriesCallback(){
  const started=useRef(false)
  const [admin,setAdmin]=useState(false)
  const [linked,setLinked]=useState(false)
  const [automatic,setAutomatic]=useState(false)
  const [allDropbox,setAllDropbox]=useState(true)
  const [roots,setRoots]=useState<string[]>([])
  const [ticket,setTicket]=useState('')
  const [folders,setFolders]=useState<string[]>([])
  const [selected,select]=useState<string[]>([])
  const [busy,setBusy]=useState('Toegang controleren…')
  const [error,setError]=useState('')
  useEffect(()=>{
    if(started.current)return
    started.current=true
    async function init(){
      const callback=location.search.includes('code=') || location.search.includes('error=')
      const code=callback?await finishDropbox():null
      const status=await studio('status')
      if(!status.admin){setError('Alleen een beheerder kan Dropbox koppelen.');return}
      setAdmin(true);setLinked(status.connected);setFolders(status.folders??[])
      setAutomatic(status.automatic);setRoots(status.roots??[])
      if(status.automatic)setAllDropbox(status.allDropbox)
      if(code){
        setBusy('Projecten en exportmappen zoeken…')
        const result=await studio('prepare',code)
        setFolders(result.folders);setTicket(result.ticket)
        select(result.folders.filter(f=>status.folders?.includes(f)))
      }
    }
    void init().catch(()=>setError('Koppelen niet gelukt. Open de instellingen opnieuw en probeer het nog eens.')).finally(()=>setBusy(''))
  },[])
  async function save(){
    setBusy('Opslaan…');setError('')
    try{
      await studio('activate',{ticket,folders:selected})
      location.replace('/')
    }catch{setBusy('');setError('Niet opgeslagen. Probeer opnieuw of start de koppeling opnieuw.')}
  }
  async function toggle(){
    setBusy('Opslaan…')
    try{await studio('automatic',{enabled:!automatic,allDropbox});setAutomatic(!automatic)}
    catch{setError('Niet opgeslagen.')}
    finally{setBusy('')}
  }
  async function disconnect(){
    if(!confirm('Dropbox voor alle gebruikers van de planner ontkoppelen?'))return
    setBusy('Ontkoppelen…')
    try{await studio('disconnect');location.replace('/')}
    catch{setError('Ontkoppelen mislukt.');setBusy('')}
  }
  const button={padding:'10px 14px',background:'var(--bg-hover)',border:'1px solid var(--border-light)',color:'inherit',cursor:'pointer',borderRadius:6}
  return <main style={{maxWidth:760,margin:'32px auto',padding:'20px',lineHeight:1.55,overflowWrap:'anywhere'}}>
    <Link href="/">← Home</Link>
    <h1 style={{fontWeight:750,fontSize:26,marginBlock:16}}>Dropbox voor de studio</h1>
    {busy && <p role="status">{busy}</p>}
    {error && <p role="alert">{error} <a href="/dropbox/stories">Opnieuw</a></p>}
    {admin && !busy && <>
      <p>Iedereen met een plannerlogin, ook stagiairs, kan de huidige en toekomstige video’s en afbeeldingen rechtstreeks in de gekozen mappen bekijken. Submappen worden niet meegenomen.</p>
      {ticket ? <>
        {automatic && <p>Na opnieuw koppelen moet je automatisch zoeken opnieuw aanzetten.</p>}
        <h2 style={{marginBlock:12,fontWeight:700}}>Welke exportmappen mag de studio zien?</h2>
        {!folders.length && <p>Geen passende exportmappen gevonden. Er is niets gewijzigd.</p>}
        {!!folders.length && <button style={button} onClick={()=>select(selected.length===folders.length?[]:folders)}>{selected.length===folders.length?'Selectie wissen':'Alles selecteren'}</button>}
        {folders.map(f=><label key={f} style={{display:'flex',gap:12,paddingBlock:10,borderBottom:'1px solid var(--border-light)'}}>
          <input type="checkbox" checked={selected.includes(f)} onChange={e=>select(e.target.checked?[...selected,f]:selected.filter(p=>p!==f))}/>{f}
        </label>)}
        <button style={{...button,marginTop:16,opacity:selected.length?1:.5}} disabled={!selected.length} onClick={save}>Deel {selected.length} {selected.length===1?'map':'mappen'} met de studio</button>
      </> : <>
        <p style={{marginBlock:16}}>Dropbox geeft de planner blijvende leestoegang om exports te vinden. Je kiest daarna de mappen. De planner kan niets wijzigen of verwijderen in Dropbox.</p>
        {linked && roots.length>0 && <section style={{marginBlock:20}}>
          <strong>Nieuwe projecten · {automatic?'automatisch':'handmatig'}</strong>
          <div><label><input type="checkbox" checked={allDropbox} disabled={automatic} onChange={e=>setAllDropbox(e.target.checked)}/> Hele gekoppelde Dropbox doorzoeken, ook nieuwe klanten</label></div>
          <p>Iedereen met een plannerlogin ziet bij automatisch zoeken ook media van de afgelopen 30 dagen in Exports, Renders en Outputs (inclusief submappen) bij een unieke projectmatch {allDropbox?'in de hele gekoppelde Dropbox':'onder: '+roots.join(', ')}.</p>
          <p>Zonder duidelijke match krijgt Menno een voorstel voor renders met een bevestigde renderdatum in de afgelopen 30 dagen, ook van vóór het inschakelen. Bewaar vertrouwelijk werk buiten deze mappen.</p>
          <button style={button} onClick={toggle}>Automatisch zoeken {automatic?'uitschakelen':'inschakelen'}</button>
        </section>}
        {linked && <><strong>Gekoppelde mappen</strong>{folders.map(f=><p key={f}>{f}</p>)}</>}
        <div style={{display:'flex',gap:10,flexWrap:'wrap',marginTop:18}}>
          <button style={button} onClick={()=>void connectDropbox('studio').catch(()=>setError('Dropbox openen mislukt.'))}>{linked?'Opnieuw koppelen en mappen kiezen':'Dropbox koppelen voor de studio'}</button>
          {linked && <button style={button} onClick={disconnect}>Ontkoppel studio</button>}
        </div>
      </>}
    </>}
  </main>
}
