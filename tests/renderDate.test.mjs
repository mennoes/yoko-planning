import test from 'node:test'
import assert from 'node:assert/strict'
import {movieCreated} from '../lib/renderDate.ts'

for(const version of [0,1])test('MP4 creation date, not modification time, mvhd v'+version,async()=>{
  const bytes=Buffer.alloc(64)
  bytes.writeUInt32BE(64,0); bytes.write('moov',4)
  bytes.writeUInt32BE(56,8); bytes.write('mvhd',12)
  bytes[16]=version
  const date='2026-06-16T14:22:10.000Z'
  const seconds=Date.parse(date)/1000+2082844800
  bytes.writeUInt32BE(seconds,version?24:20)
  bytes.writeUInt32BE(seconds+86400,version?32:24)
  const head=Buffer.alloc(4096)
  head.writeUInt32BE(5000000,0);head.write('mdat',4)
  const read=async offset=>{if(!offset)return head;assert.equal(offset,5000000);return bytes}
  assert.equal(await movieCreated(read),date)
  bytes.writeUInt32BE(0,version?24:20)
  assert.equal(await movieCreated(read),null)
})
