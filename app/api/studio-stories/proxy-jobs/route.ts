import { createHash, timingSafeEqual } from 'node:crypto'
import { proxyJobs, readConnection } from '@/lib/studioDropbox'

export const maxDuration=60

// The dedicated machine secret only authorizes the list of approved video
// paths and content hashes. It cannot stream media or change planner data.
export async function POST(request:Request){
  const expected=process.env.STORY_WORKER_SHA256?.trim()
  const token=request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
  if(!token || !expected || !/^[a-f0-9]{64}$/.test(expected) ||
    !timingSafeEqual(createHash('sha256').update(token).digest(),Buffer.from(expected,'hex')))
    return new Response(null,{status:404})
  try {
    const connection=await readConnection()
    const jobs=connection ? await proxyJobs(connection,request.signal) : []
    return Response.json({jobs},{headers:{'Cache-Control':'private, no-store'}})
  } catch { return new Response(null,{status:503}) }
}
