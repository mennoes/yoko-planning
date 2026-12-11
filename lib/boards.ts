export type ColumnType = 'text' | 'number' | 'date' | 'daterange' | 'owners' | 'status' | 'url' | 'currency'

export type SubItem = {
  links?:       ItemLink[]
  id:           string
  notes?:       string
  // Bij item→subitem-nesting krijgt de sub een nieuw eigen id. De bron-id
  // blijft alleen als herkomst bewaard, zodat verwijderen van de oude
  // hoofditemrij nooit dit subitem kan raken.
  sourceItemId?: string
  name:         string
  ownerIds:     string[]
  // Alleen expliciet handmatig aangepaste Google-owners blijven staan.
  // Zonder deze vlag vervangt de volgende sync de lijst met de actuele
  // deelnemers van precies dit afspraakmoment.
  ownerIdsLocked?: boolean
  googleParticipantIds?: string[]
  googleCalendarMemberIds?: string[]
  status:       string
  startDate:    string | null
  endDate:      string | null
  deadline?:    string | null
  // HH:MM-strings — alleen ingevuld bij Google-events met dateTime; bij
  // all-day events of handmatige subitems blijft 't null.
  startTime?:   string | null
  endTime?:     string | null
  // Google Meet-link wanneer 't event er één heeft (video-meetings).
  meetLink?:    string | null
  // Bron-link: bewaard wanneer 'n Google-item handmatig genest wordt als
  // subitem, zodat 'Open in Google ↗' beschikbaar blijft.
  externalLink?: string | null
  source?:      'manual' | 'google'
  googleSeriesId?: string // server-side koppeling voor automatisch geneste meetings
  // Een handmatige drag/drop-locatie wint altijd van automatische
  // Google-routing. Dit veld reist mee wanneer een meeting wordt genest.
  googlePlacementLocked?: boolean
  // Expliciete gebruikerskeuze voor Google-sync. Met 'active' blijft een
  // eerder afgeronde afspraak heropend, ook wanneer de datum >3 dagen oud is.
  statusOverride?: 'active' | 'done'
  nameOverride?: boolean
  datesOverride?: boolean
  hoursOverride?: boolean
  estHours:     number
  echtGewerkt?: number
  ownerHours?: Record<string, number>
  ownerDayOffsets?: Record<string, number>
  ownerWorkPeriods?: Record<string, { start: number; span: number }>
  // Als een hoofditem zelf al subs had, bewaren we die reversibel. De zichtbare
  // sub toont het totaal; bij unnest worden de oorspronkelijke subs hersteld.
  nestedSource?: { estHours: number; subitems: SubItem[] }
}

export type ColumnDef = {
  key:   string
  label: string
  type:  ColumnType
  width: number
  /** Hidden columns keep their data and position, and can be shown again. */
  hidden?: boolean
}

export type JournalEntry = {
  id:        string
  ts:        string  // ISO datetime
  text:      string
  authorId?: string
  reactions?: Record<string, string[]>   // emoji → member_id[]
}

export type BoardItem = {
  id:             string
  name:           string
  /** Eigen planningskleur. Zonder waarde erft het item de groepskleur. */
  color?:         string
  ownerIds:       string[]
  status:         string
  startDate:      string | null
  endDate:        string | null
  deadline:       string | null
  estHours:       number
  dagen:          number
  notes?:         string
  contactpersoon?: string
  uitzenddag?:    string | null
  framelink?:     string
  nummers?:       number
  subitems?:      SubItem[]
  journal?:       JournalEntry[]
  source?:        'manual' | 'google'   // origin of this item
  statusOverride?: 'active' | 'done'
  nameOverride?:   boolean
  hoursOverride?:  boolean
  notesOverride?:  boolean
  deadlineOverride?: boolean
  externalLink?:  string                // link back to source (e.g. Google Calendar event)
  externalSyncedAt?: string             // gebruikt om de nieuwste Google-variant te kiezen
  // Alleen lezen: komt uit board_items.created_at. Wie een item maakte is
  // nooit opgeslagen, wanneer wél — en bij een item dat je niet herkent
  // is die datum het enige houvast dat er met terugwerkende kracht is.
  createdAt?:     string
  ownerHours?:    Record<string, number>  // per-owner hour overrides for shared items
  ownerDayOffsets?: Record<string, number>
  ownerWorkPeriods?: Record<string, { start: number; span: number }>
  googleParticipantIds?: string[]          // actuele accepted deelnemers uit Google; los van handmatige owners
  googleCalendarMemberIds?: string[]        // teamleden wier eigen gekoppelde agenda deze afspraak bevat
  googlePlacementLocked?: boolean           // user heeft agenda/groep/parent bewust gekozen
  links?:         ItemLink[]            // gekoppelde bestanden / externe URL's
  // Wanneer 't item subitems heeft volgt de timeline (startDate/endDate)
  // normaliter automatisch de vroegste/laatste actieve-subitem-datum
  // (BoardTable's effectiveItem-rollup). Zet de gebruiker zelf een datum
  // op het hoofditem, dan wint die vanaf dat moment — tot dit veld weer
  // wordt gereset (via de '↺ Auto'-knop in de UI).
  datesOverride?: boolean
  [key: string]:  unknown
}

export type ItemLink = {
  id:    string
  url:   string
  label?: string
}

export type BoardGroup = {
  id:         string
  name:       string
  color:      string
  collapsed?: boolean
  items:      BoardItem[]
}

export type BoardConfig = {
  id:      string
  name:    string
  emoji:   string
  color:   string
  columns: ColumnDef[]
}

// BOARD_CONFIGS is nu een Proxy bovenop de dynamische registry — bestaande
// code die `BOARD_CONFIGS['yoko']` doet blijft werken, maar nieuwe borden
// (toegevoegd via de + in de sidebar → boards-tabel) komen er automatisch
// bij zonder code-wijziging. Zie lib/boardsRegistry.ts voor de bron.
import { getBoardConfig, getBoards } from './boardsRegistry'
export const BOARD_CONFIGS = new Proxy({} as Record<string, BoardConfig>, {
  get(_t, prop: string) { return getBoardConfig(prop) ?? undefined },
  has(_t, prop: string) { return getBoardConfig(prop) != null },
  ownKeys() { return getBoards().map(b => b.id) },
  getOwnPropertyDescriptor(_t, prop: string) {
    const c = getBoardConfig(prop)
    return c ? { enumerable: true, configurable: true, value: c } : undefined
  },
})
