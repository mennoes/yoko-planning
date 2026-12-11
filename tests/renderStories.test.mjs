import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'
const js = ts.transpileModule(readFileSync(new URL('../lib/renderStories.ts',import.meta.url),'utf8'),{ compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022} }).outputText
const exports = {}
runInNewContext(js,{exports,URL})
const project = {project:'Documentaire: Dolfijnen Marineland', board:'studio', itemId:'a',owners:['m'],done:false}
const file = {id:'id:test',path_display:'/Documentaire/04 Marineland/03 Exports/client/v01.mp4',name:'v01.mp4',server_modified:'2026-12-10T12:23:44Z'}
test('recente echte export in geneste exportmap hoort bij het unieke planningitem',()=>{
  const [s]=exports.exportStories([file],[project])
  assert.equal(s.itemId,'a'); assert.equal(s.attached,Date.parse(file.server_modified)); assert.equal(s.title,'v01.mp4')
  assert.equal(s.fileId,file.id); assert.equal(s.preview,'')
})
test('geen onzekere toeschrijving, bronbestanden of oude exportmappen',()=>{
  assert.equal(exports.exportStories([file],[project,{...project,itemId:'b'}]).length,0)
  for (const dir of ['Footage','03 Exports/old','Proxies/Exports']) assert.equal(exports.exportStories([{...file,path_display:file.path_display.replace('03 Exports',dir)}],[project]).length,0)
})
test('gekoppelde previews accepteren alleen Dropbox-bestanden en behouden de toegangssleutel',()=>{
  for(const u of ['https://dropbox.com.bad.example/s/a/b.mp4','https://dropbox.com/scl/fo/key/folder.mp4','http://dropbox.com/s/a/b.mp4','https://dropbox.com/s/a/doc.pdf']) assert.equal(exports.dropboxRender(u),null)
  const m=exports.dropboxRender('https://www.dropbox.com/scl/fi/abc/test.mov?rlkey=x&dl=0')
  assert.equal(m.kind,'video'); assert.match(m.preview,/rlkey=x&raw=1/)
})
