import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const board = readFileSync(new URL('../components/BoardTable.tsx', import.meta.url), 'utf8')

test('the Home item popup makes its source agenda immediately visible', () => {
  assert.match(board, />Agenda<\/span>/)
  assert.match(board, /<Link href=\{agendaHref\}[\s\S]*?\{boardName\}<span aria-hidden/)
  assert.match(board, /const locatieDelen = \[groupName, parentName\]/)
})

test('the item popup groups planning separately from team and hours', () => {
  assert.match(board, /<DetailField label="Est Time">[\s\S]*?<DetailField label="Timeline">[\s\S]*?<DetailField label="Deadline">/)
  assert.match(board, /const primaryPropertyKeys = new Set\(\['ownerIds', 'status', 'timeline', 'deadline', 'estHours', 'dagen'\]\)/)
  assert.match(board, /detail\.fields[\s\S]*?Teamleden[\s\S]*?daysColumn/)
  assert.match(board, /data-testid="item-detail-summary"/)
  assert.match(board, /data-testid="item-team-hours"/)
  assert.match(board, /Team &amp; uren/)
  assert.match(board, /detail\.pair[\s\S]*?<DetailField label="Status">[\s\S]*?<PersonalCompletionSection/)
  assert.match(board, /Meer gegevens \(\{secondaryPropertyCols\.length\}\)/)
  assert.match(board, /\{secondaryPropertyCols\.map\(propertyCard\)\}/)
})

test('the item popup uses a compact owner distribution and one comments section', () => {
  assert.match(board, /data-testid="compact-owner-distribution"/)
  assert.match(board, /size=\{isMobile \? 116 : 156\}/)
  assert.match(board, /Verdeling opgeteld uit de subitems/)
  assert.match(board, /<ItemComments .*notes=\{item.notes\}/)
  assert.doesNotMatch(board, /item-description-|descriptionDraft/)
})

test('a main item exposes its subitems with owners, dates, status and hours', () => {
  assert.match(board, /data-testid="item-detail-subitems"/)
  assert.match(board, /const detailSubitems = parentItemId \? \[\] : visibleRecurringSubitems/)
  assert.match(board, /data-subitem-id=\{sub\.id\}/)
  assert.match(board, /<UserAvatar memberId=\{ownerId\} size=\{27\}/)
  assert.match(board, /fmtRange\(sub\.startDate, sub\.endDate\)/)
  assert.match(board, /updateDetailSubitem\(sub\.id, \{ status \}\)/)
})

test('a subitem can open its main item and return without leaving the drawer', () => {
  assert.match(board, /const \[showParent, setShowParent\] = useState\(false\)/)
  assert.match(board, /Bekijk hoofditem: \$\{parent\?\.name \?\? 'Hoofditem'\}/)
  assert.match(board, /Terug naar \$\{sub\.name\}/)
  assert.match(board, /data-testid="detail-parent-navigation"/)
  assert.match(board, /minHeight: isMobile \? 40 : 42/)
})

test('the mobile item popup keeps its first screen compact', () => {
  assert.match(board, /<CelSchaalCtx\.Provider value=\{isMobile \? 0\.9 : 1\}>/)
  assert.match(board, /width: isMobile \? '100vw'/)
  assert.match(board, /padding: isMobile \? '9px 10px 14px'/)
  assert.match(board, /className=\{detail\.schedule\}/)
})
