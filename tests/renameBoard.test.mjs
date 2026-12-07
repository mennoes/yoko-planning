import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

// Nagebootste browseromgeving + database, zodat we de echte
// renameBoard-logica kunnen doorlopen zonder Supabase.
function load({ updateResult, columnRow = { columns: [] }, insertError = null, upsertError = null, online = { data: [], error: null }, legacyBoardTable = false }) {
  const source = readFileSync(new URL('../lib/boardsRegistry.ts', import.meta.url), 'utf8')
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText

  const store = new Map()
  const calls = { updates: [], upserts: [], inserts: [], checks: [], fetches: 0 }
  const localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  }
  const supabase = {
    from() {
      return {
        select(fields) { this.fields = fields; return this },
        eq() { return this },
        maybeSingle() { return Promise.resolve({ data: columnRow, error: null }) },
        order() {
          if (legacyBoardTable && this.fields.split(',').some(key => key.trim() === 'columns')) {
            return Promise.resolve({ data: null, error: { code: '42703', message: 'column boards.columns does not exist' } })
          }
          return Promise.resolve(typeof online === 'function' ? online() : online)
        },
        update(patch) {
          const chain = {
            eq(...filter) { calls.checks.push(filter); return chain },
            select() {
              calls.updates.push(patch)
              return Promise.resolve(Array.isArray(updateResult) ? (updateResult.shift() ?? { data: [], error: null }) : updateResult)
            },
          }
          return chain
        },
        upsert(row) { calls.upserts.push(row); return Promise.resolve({ error: upsertError }) },
        insert(row) { calls.inserts.push(row); return Promise.resolve({ error: insertError }) },
      }
    },
    auth: { getSession: async () => ({ data: { session: null } }) },
  }
  const exports = {}
  runInNewContext(js, {
    exports, module: { exports },
    require: name => ({
      './supabase': { supabase },
      './sync': { getCurrentUserId: async () => 'user-1' },
      './demoFixtures': { isOnDemoRoute: () => false, notifyDemoBlocked: () => {}, DEMO_BOARD_IDS: [] },
      './boards': {},
    })[name] ?? {},
    localStorage,
    window: { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, localStorage },
    CustomEvent: class { constructor(type, init) { this.type = type; Object.assign(this, init) } },
    console, Date, JSON, Math, Set, Map, Number, Promise, Array, Object, String, Boolean, Error, fetch: async () => { calls.fetches++; throw new Error('geen server') },
  })
  // Eén bord in de cache zetten via de publieke API.
  localStorage.setItem('yoko-boards-registry', JSON.stringify([
    { id: 'vlaanderen', name: 'Vlaanderen', emoji: '📋', color: '#ff7a00', columns: [] },
  ]))
  return { registry: exports, calls, localStorage, nameNow: () => JSON.parse(localStorage.getItem('yoko-boards-registry')).find(b => b.id === 'vlaanderen')?.name }
}

test('een succesvolle lege online agendalijst vervangt oude agenda’s zonder iets te schrijven', async () => {
  const { registry, calls } = load({})
  assert.equal(registry.getBoards()[0].id, 'vlaanderen')
  assert.equal(await registry.pullBoardsFromRemote(), true)
  assert.equal(registry.hasConfirmedBoardRegistry(), true)
  assert.equal(registry.getBoards().length, 0)
  assert.equal(calls.upserts.length + calls.updates.length, 0)
})

test('een mislukte online agendalijst bewaart de cache, ook als het antwoord leeg is', async () => {
  const { registry } = load({ online: { data: [], error: { message: 'offline' } } })
  assert.equal(await registry.pullBoardsFromRemote(), false)
  assert.equal(registry.hasConfirmedBoardRegistry(), false)
  assert.equal(registry.getBoards()[0].id, 'vlaanderen')
})

test('een volle telefoon leest U Studio rechtstreeks uit het productieschema zonder columns en behoudt de layout', async () => {
  const { registry, localStorage, calls } = load({
    legacyBoardTable: true,
    online: { data: [{ id: 'pnp', name: 'U Studio', position: 0 }, { id: 'nieuw', name: 'Nieuwe agenda', position: 1 }], error: null },
  })
  const stale = JSON.stringify([{ id: 'pnp', name: 'PnP', columns: [{ key: 'timeline', label: 'Tijdlijn' }] },
    { id: 'verwijderd', name: 'Verwijderde agenda', columns: [] }])
  localStorage.setItem('yoko-boards-registry', stale)
  localStorage.setItem = () => { throw new Error('QuotaExceededError') }
  assert.equal(registry.getBoards()[0].name, 'PnP')
  assert.equal(await registry.pullBoardsFromRemote(), true)
  assert.equal(registry.hasConfirmedBoardRegistry(), true)
  assert.deepEqual(Array.from(registry.getBoards(), b => b.name), ['U Studio', 'Nieuwe agenda'])
  assert.equal(registry.getBoardConfig('pnp').columns[0].label, 'Tijdlijn')
  assert.ok(registry.getBoardConfig('nieuw').columns.some(col => col.key === 'timeline'))
  assert.equal(localStorage.getItem('yoko-boards-registry'), stale)
  assert.equal(calls.updates.length + calls.inserts.length + calls.upserts.length, 0)
})

test('hernoemen schrijft rechtstreeks naar de boards-tabel en controleert de opgeslagen naam', async () => {
  const { registry, calls, nameNow } = load({ updateResult: { data: [{ id: 'vlaanderen', name: 'Vlaanderen 2' }], error: null } })
  assert.equal(await registry.renameBoard('vlaanderen', 'Vlaanderen 2'), null)
  assert.equal(calls.updates.length, 1)
  assert.equal(calls.updates[0].name, 'Vlaanderen 2')
  // Alleen de naam — kolommen en kleur van een collega blijven intact.
  assert.deepEqual(Object.keys(calls.updates[0]).sort(), ['name', 'updated_at'])
  assert.equal(nameNow(), 'Vlaanderen 2')
})

test('een elders verwijderde agenda wordt door hernoemen op een oude telefoon niet opnieuw aangemaakt', async () => {
  const { registry, calls, nameNow } = load({ updateResult: { data: [], error: null } })
  assert.match(await registry.renameBoard('vlaanderen', 'Vlaanderen 2'), /niet meer online/)
  assert.equal(calls.upserts.length, 0)
  assert.equal(nameNow(), undefined)
})

test('mislukt alles, dan komt de oude naam terug mét reden', async () => {
  const { registry, nameNow } = load({
    updateResult: { data: null, error: { message: 'permission denied for table boards' } },
  })
  const reason = await registry.renameBoard('vlaanderen', 'Vlaanderen 2')
  assert.match(reason ?? '', /permission denied|geweigerd|server/i)
  assert.equal(nameNow(), 'Vlaanderen')
})

test('een mislukte hernoeming blijft in beeld staan bij het invoerveld', () => {
  const sidebar = readFileSync(new URL('../components/Sidebar.tsx', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  // Een toast is te makkelijk te missen: je ziet de naam terugspringen
  // zonder te weten waarom. De reden blijft nu onder het veld staan en
  // het veld blijft open met wat je typte.
  assert.match(sidebar, /const \[renameError, setRenameError\] = useState<\{ id: string; message: string \} \| null>\(null\)/)
  assert.match(sidebar, /setRenameError\(\{ id, message: reason \}\)\n\s+setEditingItemId\(id\)/)
  assert.match(sidebar, /role="alert"/)
  // Menu-items zonder agenda erachter zeggen dat meteen, in plaats van
  // stilletjes alleen lokaal te hernoemen.
  assert.match(sidebar, /Dit menu-item hoort niet bij een agenda\./)
})

test('een ontbrekende updated_at-kolom blokkeert het opslaan niet meer', () => {
  const registry = readFileSync(new URL('../lib/boardsRegistry.ts', import.meta.url), 'utf8')
  const route = readFileSync(new URL('../app/api/boards/rename/route.ts', import.meta.url), 'utf8')
  const migration = readFileSync(new URL('../supabase/0040_boards_updated_at.sql', import.meta.url), 'utf8')
  // Dit was de echte oorzaak: PostgREST weigert de hele schrijfactie als
  // de kolom niet bestaat ("Could not find the 'updated_at' column of
  // 'boards' in the schema cache"), dus ook de server-route faalde altijd.
  assert.match(registry, /function isMissingUpdatedAt/)
  assert.match(registry, /function withStamp/)
  assert.match(registry, /boardsUpdatedAtSupported = false/)
  // Hernoemen en upsert blijven werken; bijlezen schrijft of seedt niets.
  assert.equal((registry.match(/isMissingUpdatedAt\(/g) ?? []).length, 3)
  const read = registry.split('async function refreshBoardsFromRemote')[1].split('export async function createBoard')[0]
  assert.doesNotMatch(read, /\.(upsert|update|delete)\(/)
  assert.match(route, /error\.code === 'PGRST204' \|\| \/updated_at\/\.test\(error\.message \?\? ''\)/)
  assert.match(migration, /add column if not exists updated_at timestamptz/)
  assert.doesNotMatch(route, /profile_not_found/)
  assert.match(route, /authData\.user/)
})

test('een oude tab die kolommen bewerkt schrijft geen oude agendanaam terug', async () => {
  const columns = [{ key: 'timeline', label: 'Tijdlijn', type: 'daterange', width: 100 }]
  const online = { data: [{ id: 'vlaanderen', name: 'Nieuwe naam', columns }], error: null }
  const { registry, calls } = load({ updateResult: { data: [{ id: 'vlaanderen' }], error: null }, online })
  await registry.setBoardColumns('vlaanderen', columns)
  assert.equal(calls.upserts.length, 0)
  assert.equal(calls.updates.length, 1)
  assert.deepEqual(Object.keys(calls.updates[0]), ['columns'])
  assert.ok(calls.checks.some(([column, expected]) => column === 'columns' && expected === '[]'))
  assert.equal(registry.getBoards()[0].name, 'Nieuwe naam')
})

test('een gewijzigde online kolomindeling wordt niet overschreven vanuit oude cache', async () => {
  const columns = [{ key: 'deadline', label: 'Deadline', type: 'date', width: 100 }]
  const { registry, calls } = load({
    columnRow: { columns },
    online: { data: [{ id: 'vlaanderen', name: 'Anders', columns }], error: null },
  })
  await registry.setBoardColumns('vlaanderen', [{ key: 'label', label: 'Mijn kolom', type: 'text', width: 40 }])
  assert.equal(calls.updates.length + calls.upserts.length + calls.inserts.length, 0)
  assert.equal(registry.getBoards()[0].columns[0].key, 'deadline')
})

test('een nieuw bord met een intussen bezette slug kan het bestaande bord niet vervangen', async () => {
  const { registry, calls } = load({ insertError: { code: '23505', message: 'duplicate key' } })
  const board = { id: 'elders', name: 'Nieuwe agenda', columns: [], emoji: '📋', color: '#000' }
  assert.equal(await registry.createBoard(board, 4), false)
  assert.equal(calls.inserts.length, 1)
  assert.equal(calls.updates.length + calls.upserts.length, 0)
  assert.equal(registry.getBoardConfig('elders'), null)
})

test('een wijzigingssignaal tijdens een trage eerste pull wordt daarna opnieuw opgehaald', async () => {
  let release, started
  const inFlight = new Promise(resolve => { release = resolve })
  const firstStarted = new Promise(resolve => { started = resolve })
  let reads = 0
  const { registry } = load({ online: () => {
    if (++reads === 1) { started(); return inFlight }
    return { data: [{ id: 'vlaanderen', name: 'Nieuw' }], error: null }
  } })
  const pull = registry.pullBoardsFromRemote()
  await firstStarted
  const notified = registry.pullBoardsFromRemote(true)
  release({ data: [{ id: 'vlaanderen', name: 'Oud' }], error: null })
  assert.equal(await notified, true)
  await pull
  assert.equal(reads, 2)
  assert.equal(registry.getBoards()[0].name, 'Nieuw')
})

test('Omdenken toont Dagen ook op het productieschema zonder columns-veld', async () => {
  const { registry, calls } = load({ online: { data: [{ id: 'omdenken', name: 'Omdenken' }], error: null } })
  assert.equal(await registry.pullBoardsFromRemote(), true)
  assert.equal(registry.getBoardConfig('omdenken').columns.find(col => col.key === 'dagen')?.label, 'Dagen')
  assert.equal(calls.updates.length + calls.upserts.length + calls.inserts.length, 0)
})

test('een al bijgewerkte localStorage van de buur-tab is geen bewijs dat deze tab zelf bijgewerkt is', async () => {
  const row = { id: 'vlaanderen', name: 'Oud', emoji: '📋', color: '#888', columns: [] }
  const online = { data: [row], error: null }
  const { registry, localStorage } = load({ online })
  await registry.pullBoardsFromRemote()
  row.name = 'Nieuw'
  localStorage.setItem('yoko-boards-registry', JSON.stringify([row]))
  await registry.pullBoardsFromRemote()
  assert.equal(registry.getBoards()[0].name, 'Nieuw')
})

test('zonder updated_at-kolom slaat hij alsnog op, zonder tijdstempel', async () => {
  // Precies de melding uit de praktijk. De eerste poging bevat de kolom
  // en wordt geweigerd; de tweede gaat zonder en slaagt.
  const { registry, calls, nameNow } = load({
    updateResult: [
      { data: null, error: { code: 'PGRST204', message: "Could not find the 'updated_at' column of 'boards' in the schema cache" } },
      { data: [{ id: 'vlaanderen', name: 'Vlaanderen 2' }], error: null },
    ],
  })
  assert.equal(await registry.renameBoard('vlaanderen', 'Vlaanderen 2'), null)
  assert.equal(calls.updates.length, 2)
  assert.ok('updated_at' in calls.updates[0])
  assert.deepEqual(Object.keys(calls.updates[1]), ['name'])
  assert.equal(nameNow(), 'Vlaanderen 2')
})
