import test from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {BASE_URL,findChromium,openPage,reasonToSkip,boardFixture} from './harness.mjs'

test('Home vindt exports via Dropbox, toont team en project en speelt alleen de gekozen story af', {skip:await reasonToSkip() ?? false}, async()=>{
  const b=await chromium.launch({executablePath:findChromium()})
  try {
    const board=boardFixture()
    board[0].items[0].name='Marineland Documentaire'
    board[0].items[1].name='Poollicht'
    board[0].items[1].status='Done'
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
      for (let i=0;i<22;i++) {ctx.fillStyle=i%2?'red':'blue';ctx.fillRect(0,0,64,48);await new Promise(r=>setTimeout(r,85))}
      recorder.stop();await done;stream.getTracks().forEach(t=>t.stop())
      return [...new Uint8Array(await new Blob(chunks).arrayBuffer())]
    }))
    await page.addInitScript(()=>sessionStorage.setItem('yoko-render-auth',JSON.stringify({viewer:'menno',token:'test-only',expires:Date.now()+3600000})))
    const requests=[]
    let finishSearch
    const pendingImages=new Promise(resolve=>{finishSearch=resolve})
    await page.route('https://api.dropboxapi.com/2/files/**',async route=>{
      const request=route.request()
      if(request.method()==='OPTIONS') return route.fulfill({status:204,headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*'}})
      const isSearch=request.url().endsWith('/search_v2')
      if(request.url().endsWith('/list_folder')) return route.fulfill({json:{entries:[
        {'.tag':'file',id:'id:old',name:'version-00.mp4',path_display:'/Marineland Documentaire/03 Exports/version-00.mp4',server_modified:new Date(Date.now()-3*86400000).toISOString()},
        {'.tag':'file',id:'id:exclude',name:'trailer v1.mp4',path_display:'/Marineland Documentaire/03 Exports/trailer v1.mp4',server_modified:'2024-01-01T00:00:00Z'}
      ],has_more:false}})
      if(!isSearch) requests.push(request.postDataJSON().path)
      if(isSearch && request.postDataJSON().query==='png') await pendingImages
      const files=['version-02.mp4','version-01.mp4'].map((name,i)=>({metadata:{metadata:{'.tag':'file',id:'id:'+i,name,path_display:'/Marineland Documentaire/03 Exports/'+name,server_modified:new Date(Date.now()-i*86400000).toISOString()}}}))
      files.push({metadata:{metadata:{'.tag':'file',id:'id:pool',name:'pool.mp4',path_display:'/Poollicht/Exports/pool.mp4',server_modified:new Date(Date.now()-25*86400000).toISOString()}}})
      return route.fulfill({json:isSearch?{matches:request.postDataJSON().query==='mp4'?files:[],has_more:false}:{link:BASE_URL+'/__test-preview/'+encodeURIComponent(request.postDataJSON().path)}})
    })
    await page.route('**/__test-preview/**',r=>r.fulfill(/%3A(0|old)$/.test(r.request().url())
      ? {contentType:'video/webm',body:clip} : {status:415,body:''}))
    await page.goto(BASE_URL)
    const stories=page.getByRole('region',{name:'Studio stories'})
    await stories.getByRole('button',{name:'Versies: version-02.mp4'}).waitFor()
    assert.equal(await stories.getByRole('button',{name:'Versies: version-02.mp4'}).innerText(),'v02')
    const pos=await stories.getByRole('button',{name:'Versies: version-02.mp4'}).boundingBox()
    const title=await stories.getByRole('button',{name:'Marineland Documentaire ↗',exact:true}).boundingBox()
    assert.ok(pos.x >= title.x+title.width && pos.y < title.y+title.height)
    await stories.locator('header').getByRole('button',{name:'Working on'}).waitFor({timeout:4000})
    const stage=await stories.locator('video:not([hidden])').boundingBox()
    assert.ok(title.y+title.height<=stage.y)
    await stories.getByText('Team: Menno').waitFor()
    await page.waitForFunction(()=>{const v=document.querySelector('section[aria-label="Studio stories"] video');return v?.muted && v.videoWidth && v.currentTime>0})
    finishSearch() // playback must already be running without the PNG results
    await stories.getByText('Project 1 / 2').waitFor()
    await page.waitForFunction(()=>document.querySelector('section[aria-label="Studio stories"] video:not([hidden])')?.currentTime>0.3)
    assert.ok(requests.includes('id:1'),'de volgende render wordt al vóór het bladeren voorbereid')
    await stories.getByRole('button',{name:'Versies: version-01.mp4'}).waitFor()
    await stories.getByRole('button',{name:'Applaus voor Marineland Documentaire'}).click()
    assert.ok(await stories.getByRole('button',{name:'Applaus voor Marineland Documentaire'}).isDisabled())
    await stories.getByRole('button',{name:'Versies: version-01.mp4'}).waitFor()
    await stories.getByRole('link',{name:'Bekijk de export in Dropbox'}).waitFor()
    await stories.getByRole('button',{name:'Volgend project'}).click()
    await stories.getByRole('button',{name:'Versies: pool.mp4'}).waitFor()
    await stories.locator('header').getByRole('button',{name:'Done'}).waitFor({timeout:4000})
    assert.equal(await stories.getByRole('group',{name:'Renders'}).count(),0)
    await stories.getByRole('button',{name:'Vorig project'}).click()
    const first=stories.getByRole('button',{name:'Render 1 van 2'})
    const second=stories.getByRole('button',{name:'Render 2 van 2'})
    await first.waitFor()
    assert.equal(await first.getAttribute('aria-current'),'true')
    const dot=await first.boundingBox(), video=await stories.locator('video:not([hidden])').boundingBox()
    assert.ok(dot.y>=video.y+video.height-1)
    await stories.getByText('Video 1 van 2').waitFor()
    await stories.getByRole('button',{name:'Volgende video'}).click()
    await stories.getByText('Video 2 van 2').waitFor()
    await stories.getByRole('button',{name:'Vorige video'}).click()
    await stories.getByText('Video 1 van 2').waitFor()
    assert.equal(await stories.getByRole('button',{name:'Ververs'}).count(),0)
    await stories.getByRole('button',{name:'Feedback'}).click()
    await stories.getByRole('textbox').fill('Mooi ritme!')
    await stories.getByRole('button',{name:'Plaats'}).click()
    await stories.getByText('Menno Mooi ritme!').waitFor({timeout:3000})
    await second.click()
    assert.equal(await second.getAttribute('aria-current'),'true')
    await stories.getByRole('button',{name:'Feedback',exact:true}).click()
    assert.equal(await stories.getByText(/Mooi ritme/).count(),0)
    await first.click()
    await stories.getByRole('button',{name:'Feedback · 1'}).waitFor({timeout:3000})
    await stories.getByRole('button',{name:'Versies: version-02.mp4'}).waitFor()
    await stories.getByRole('button',{name:'Versies: version-02.mp4'}).click()
    const menu=stories.getByRole('group',{name:'Versies en renders'})
    await menu.getByRole('button',{name:'version-00.mp4'}).click({timeout:4000})
    await page.waitForFunction(()=>document.querySelector('section[aria-label="Studio stories"] video:not([hidden])')?.currentTime>0)
    await stories.getByRole('button',{name:'Versies: version-00.mp4'}).click()
    assert.equal(await menu.getByText('trailer v1.mp4').count(),0)
    await menu.getByRole('button',{name:'version-02.mp4'}).click()
    assert.equal(await stories.locator('video[controls]').count(),0)
    await stories.getByRole('button',{name:'Pauzeren'}).click()
    await stories.getByRole('button',{name:'Afspelen'}).waitFor({timeout:2000})
    await stories.getByRole('button',{name:'Geluid aan'}).click()
    await stories.getByRole('button',{name:'Geluid uit'}).waitFor({timeout:2000})
    await stories.getByRole('button',{name:'Afspelen'}).hover()
    await page.mouse.wheel(540,0)
    await stories.getByRole('button',{name:'Versies: version-01.mp4'}).waitFor({timeout:3000})
    await stories.getByRole('button',{name:'Vorige video'}).click()
    await stories.getByRole('button',{name:'Versies: version-02.mp4'}).waitFor({timeout:3000})
    await stories.getByRole('button',{name:'Maak social'}).click()
    const composer=page.locator('form').filter({has:page.getByPlaceholder('Wat is het idee?')})
    await composer.waitFor()
    assert.match(await composer.locator('textarea').inputValue(),/version-02\.mp4/)
    assert.equal(await composer.getByPlaceholder('Wat is het idee?').inputValue(),'Social: Marineland Documentaire')
    assert.equal(requests.filter(id=>id==='id:0').length,1,'terugbladeren hergebruikt de tijdelijke link')
    await page.goBack()
    await page.setViewportSize({width:390,height:844})
    await page.waitForFunction(()=>{const el=document.querySelector('section[aria-label="Studio stories"]');return el && el.getBoundingClientRect().right<=window.innerWidth})
    const nav=stories.getByRole('group',{name:'Renders'})
    await nav.waitFor({timeout:5000})
    assert.ok(await nav.evaluate(el=>el.scrollWidth<=el.clientWidth && [...el.querySelectorAll('button')].every(b=>b.offsetHeight>=40)))
    await stories.getByRole('button',{name:'Marineland Documentaire ↗',exact:true}).click()
    await page.getByTestId('item-detail-summary').waitFor()
  }finally{await b.close()}
})
