// Standalone macOS job. No Dropbox API token, Supabase key or paid encoder.
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createReadStream } from 'node:fs'
import { copyFile, constants, lstat, mkdtemp, mkdir, readdir, readFile, realpath, rename, rm, statfs, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const limit=1_000_000_000
const lifetime=30*86400000
const folder='Yoko Stories Proxies'
const valid=/^[a-f0-9]{64}$/
const hash=()=>createHash('sha256')

// Dropbox content hash: SHA-256 over the concatenated 4 MiB block digests.
export async function contentHash(path){
  const total=hash()
  let block=hash(), used=0
  for await (let chunk of createReadStream(path)){
    while(chunk.length){
      const size=Math.min(chunk.length,4194304-used)
      block.update(chunk.subarray(0,size))
      used+=size
      chunk=chunk.subarray(size)
      if(used===4194304){total.update(block.digest());block=hash();used=0}
    }
  }
  if(used)total.update(block.digest())
  return total.digest('hex')
}

export async function run(root,state,jobs){
  const base=await realpath(root)
  const out=join(base,folder)
  if((await realpath(out))!==out)throw Error('unsafe destination')
  const index=join(state,'created.json')
  const created=JSON.parse(await readFile(index,'utf8').catch(e=>{if(e.code==='ENOENT')return '{}';throw e}))
  async function save(){
    await writeFile(index+'.tmp',JSON.stringify(created),{mode:0o600})
    await rename(index+'.tmp',index)
  }
  for(const [id,entry] of Object.entries(created)){
    if(!valid.test(id) || !(entry.expires<=Date.now()))continue
    const path=join(out,id+'.mp4')
    const info=await lstat(path).catch(()=>null)
    if(info?.isFile() && info.size===entry.size && await contentHash(path)===entry.digest)await unlink(path)
    delete created[id]
    await save()
  }
  const names=new Set(await readdir(out))
  let bytes=0, made=0, failed=0
  for(const name of names)bytes+=(await lstat(join(out,name))).size
  for(const job of jobs){
    const name=job.hash+'.mp4'
    if(!valid.test(job.hash) || names.has(name) || !Number.isFinite(job.expires) || job.expires<=Date.now() ||
       !/^\/.*\.(mp4|m4v)$/i.test(job.path) || job.path.split('/').includes('..'))continue
    const src=resolve(base,'.'+job.path)
    if(!src.startsWith(base+'/') || src.startsWith(out+'/'))continue
    if(bytes>=limit || made>=30)break
    const work=await mkdtemp(join(tmpdir(),'yoko-preview-'))
    try{
      if(await realpath(src)!==src)continue
      const info=await lstat(src)
      const space=await statfs(base)
      if(!info.isFile() || info.size>2e9 || space.bavail*space.bsize<info.size+5e9)continue
      const input=join(work,'source'+src.slice(-4))
      const video=join(work,'preview.mp4')
      await copyFile(src,input,constants.COPYFILE_EXCL)
      if(await contentHash(input)!==job.hash)continue
      await promisify(execFile)('/usr/bin/avconvert',['-s',input,'-p','Preset640x480','-o',video],{timeout:600000})
      const {size}=await lstat(video)
      if(!size || size>=info.size || bytes+size>limit || job.expires<=Date.now())continue
      const digest=await contentHash(video)
      await copyFile(video,join(out,name),constants.COPYFILE_EXCL)
      bytes+=size
      names.add(name)
      created[job.hash]={size,digest,expires:Math.min(job.expires,Date.now()+lifetime)}
      await save()
      made++
    }catch{failed++}
    finally{await rm(work,{recursive:true,force:true})}
  }
  return {made,failed,bytes}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const state=join(homedir(),'Library/Application Support/Yoko Stories')
  const root=join(homedir(),'Library/CloudStorage/Dropbox')
  const secret=(await readFile(join(state,'worker.key'),'utf8')).trim()
  if(!valid.test(secret))throw Error('missing worker key')
  const res=await fetch('https://yoko-planning.vercel.app/api/studio-stories/proxy-jobs',{
    method:'POST',headers:{Authorization:'Bearer '+secret},redirect:'error',signal:AbortSignal.timeout(60000)
  })
  if(!res.ok)throw Error('queue unavailable')
  const {jobs}=await res.json()
  if(!Array.isArray(jobs))throw Error('invalid queue')
  await mkdir(join(root,folder),{recursive:true})
  console.log(await run(root,state,jobs))
}
