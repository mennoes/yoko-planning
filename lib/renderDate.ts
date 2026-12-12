// ISO BMFF: the movie header starts with creation time, then modification
// time. Walk box boundaries, jumping over mdat rather than reading frames.
export async function movieCreated(read:(offset:number)=>Promise<Buffer>):Promise<string|null>{
  let offset=0,base=0,limit=Number.MAX_SAFE_INTEGER
  let data=await read(0)
  let inMovie=false,reads=1
  for(let boxes=0;boxes<64 && offset+8<=limit;boxes++){
    if(offset-base+32>data.length && offset!==base){
      if(++reads>4)return null
      base=offset
      data=await read(offset)
    }
    const i=offset-base
    if(i+8>data.length)return null
    let size=data.readUInt32BE(i)
    const type=data.toString('ascii',i+4,i+8)
    const header=size===1?16:8
    if(i+header>data.length)return null
    if(size===1)size=Number(data.readBigUInt64BE(i+8))
    if(size<header || !Number.isSafeInteger(offset+size) || offset+size>limit)return null
    if(type==='moov' && !inMovie){
      limit=offset+size
      inMovie=true
      offset+=header
    }else if(type==='mvhd' && inMovie){
      const version=data[i+header]
      const required=header+(version===1?12:8)
      if(version>1 || required>size || i+required>data.length)return null
      const pos=i+header+4
      const seconds=version===1?Number(data.readBigUInt64BE(pos)):data.readUInt32BE(pos)
      const ms=(seconds-2082844800)*1000
      return ms>0 && ms<=Date.now()+300000 ? new Date(ms).toISOString() : null
    }else offset+=size
  }
  return null
}

export async function readMovieDate(token:string,rev:string,signal:AbortSignal){
  return movieCreated(async offset=>{
    const response=await fetch('https://content.dropboxapi.com/2/files/download',{
      method:'POST',signal,cache:'no-store',headers:{
        Authorization:'Bearer '+token,'Dropbox-API-Arg':JSON.stringify({path:'rev:'+rev}),
        Range:'bytes='+offset+'-'+(offset+4095),'Accept-Encoding':'identity',
      },
    })
    if(response.status!==206 || !response.headers.get('content-range')?.startsWith('bytes '+offset+'-')){
      await response.body?.cancel()
      throw Error('Dropbox metadata range unavailable')
    }
    return Buffer.from(await response.arrayBuffer())
  })
}
