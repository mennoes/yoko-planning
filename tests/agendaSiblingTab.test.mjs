import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { revertBoardChange } from '../lib/boardUndo.ts'

// Exercise the real page listener and the callback from a stale React render,
// independently of the ordering of browser storage events and pending actions.
const source = readFileSync(new URL('../app/projects/[slug]/page.tsx', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX,
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const board = [{ id: 'g', items: [{ id: 'a', status: '', subitems: [{ id: 's1' }, { id: 's2' }] }, { id: 'b' }] }]
function page() {
  let groups = structuredClone(board), index = 0, listen = true
  const win = new EventTarget(), effects = [], states = [], exports = {}
  const modules = {
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }) },
    react: {
      useState: initial => { const i = index++
        if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
        return [states[i], next => { states[i] = next }]
      },
      useEffect: fn => { if (listen) effects.push(fn) },
    },
    'next/navigation': { useParams: () => ({ slug: 'yoko' }) },
    '@/lib/useBoardTitle': { useBoardTitle: () => ({ title: 'Yoko' }) },
    '@/lib/boardsRegistry': { getBoardConfig: () => ({ name: 'Yoko' }), onBoardsRegistryUpdate: () => () => {} },
    '@/lib/boardStore': { loadGroups: () => structuredClone(groups) },
    '@/lib/autoStatus': { saveTimelineEdit: (_, next) => { groups = structuredClone(next) } },
    '@/components/BoardTable': { default: 'table' }, '@/lib/boardUndo': { revertBoardChange },
  }
  runInNewContext(code, { exports, window: win, require: name => modules[name] })
  const render = () => { index = 0; const element = exports.default(); return element.type(element.props).props }
  render(); listen = false; effects.forEach(effect => effect())
  return { render, sibling: (g, key, dispatch = true) => {
    groups = structuredClone(g)
    if (dispatch) win.dispatchEvent(Object.assign(new Event('storage'), { key }))
  } }
}

test('open agenda follows a sibling tab write, even when both share the same remote baseline', () => {
  const p = page(), newer = structuredClone(board)
  newer[0].items[0].status = 'Done'
  p.sibling(newer, 'yoko-board-yoko')
  assert.equal(p.render().groups[0].items[0].status, 'Done')
})

test('edit before queued storage event preserves sibling Done, timeline, deleted row and new subitem', () => {
  const p = page(), rendered = p.render(), newer = structuredClone(board)
  const item = newer[0].items[0]
  item.status = 'Done'; item.startDate = '2026-12-07'
  item.subitems.push({ id: 's3' }); newer[0].items.pop()
  p.sibling(newer, 'yoko-board-yoko', false)
  const next = structuredClone(rendered.groups)
  next[0].items[0].notes = 'Mijn notitie'; next[0].items[0].subitems.reverse()
  rendered.onChange(next)
  assert.deepEqual(p.render().groups, [{id: 'g', items: [{id: 'a', status: 'Done', startDate: '2026-12-07',
    notes: 'Mijn notitie', subitems: [{ id: 's2' }, { id: 's1' }, { id: 's3' }] }] }])
})
