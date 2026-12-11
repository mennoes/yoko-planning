import test from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {BASE_URL,findChromium,openPage,reasonToSkip,boardFixture} from './harness.mjs'

test('Home vindt exports via Dropbox, toont team en project en speelt alleen de gekozen story af', {skip:await reasonToSkip() ?? false}, async()=>{
  const b=await chromium.launch({executablePath:findChromium()})
  try {
    const board=boardFixture()
    board[0].items[0].name='Marineland Documentaire'
    const page=await openPage(b,{board})
    // Generate a tiny real video locally: no customer media or Dropbox keys in CI.
    const clip = Buffer.from(await page.evaluate(async () => {
      const canvas=document.createElement('canvas'); canvas.width=64; canvas.height=48
      const ctx=canvas.getContext('2d')
      const stream=canvas.captureStream(12)
      const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'})
      const chunks=[]
      const done=new Promise(resolve=>{recorder.onstop=resolve})
      recorder.ondataavailable=e=>chunks.push(e.data)
      recorder.start()
      for (let i=0;i<6;i++) {ctx.fillStyle=i%2?'red':'blue';ctx.fillRect(0,0,64,48);await new Promise(r=>setTimeout(r,85))}
      recorder.stop();await done;stream.getTracks().forEach(t=>t.stop())
      return [...new Uint8Array(await new Blob(chunks).arrayBuffer())]
    }))
    await page.addInitScript(()=>sessionStorage.setItem('yoko-render-auth',JSON.stringify({viewer:'menno',token:'test-only',expires:Date.now()+3600000})))
    let streams=0
    await page.route('https://api.dropboxapi.com/2/files/**',async route=>{
      const request=route.request()
      if(request.method()==='OPTIONS') return route.fulfill({status:204,headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*'}})
      const isSearch=request.url().endsWith('/search_v2')
      if(!isSearch) streams++
      const files=['version-02.mp4','version-01.mp4'].map((name,i)=>({metadata:{metadata:{'.tag':'file',id:'id:'+i,name,path_display:'/Marineland Documentaire/03 Exports/'+name,server_modified:new Date(Date.now()-i*86400000).toISOString()}}}))
      return route.fulfill({json:isSearch?{matches:request.postDataJSON().query==='mp4'?files:[],has_more:false}:{link:BASE_URL+'/__test-preview/'+encodeURIComponent(request.postDataJSON().path)}})
    })
    await page.route('**/__test-preview/**',r=>r.fulfill(r.request().url().endsWith('%3A0')
      ? {contentType:'video/webm',body:clip} : {status:415,body:''}))
    await page.goto(BASE_URL)
    const stories=page.getByRole('region',{name:'Studio stories'})
    await stories.getByRole('link',{name:'version-02.mp4'}).waitFor()
    await stories.getByText('Team: Menno').waitFor()
    await stories.locator('video').evaluate(async el=>{el.muted=true;await el.play()})
    await page.waitForFunction(()=>document.querySelector('section[aria-label="Studio stories"] video')?.currentTime>0)
    await stories.getByRole('button',{name:'Volgende story'}).click()
    await stories.getByRole('link',{name:'version-01.mp4'}).waitFor()
    await stories.getByRole('link',{name:'Bekijk de export in Dropbox'}).waitFor()
    assert.ok(streams>=2)
    await page.setViewportSize({width:390,height:844})
    assert.ok(await stories.evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth))
    await stories.getByRole('button',{name:'Marineland Documentaire'}).click()
    await page.getByTestId('item-detail-summary').waitFor()
  }finally{await b.close()}
})
