// Hoe een voorstel voor een item eruitziet, en hoe het een echt item
// wordt.
//
// Een voorstel is nog niets: het staat in het venster, je sleept de
// balkjes recht en pas een klik op Aanmaken zet het op het bord. Deze
// vorm wordt gevuld door lib/sjabloonPlan (stappen terugtellen vanaf een
// deadline) en lib/mailNaarStappen (een geplakte mail uitpluizen).

import type { BoardItem, SubItem } from './boards'

export type ItemSubitemPlan = {
  name: string
  startDate: string | null
  endDate: string | null
  estHours: number
  ownerIds: string[]
}

export type ItemPlan = {
  name: string
  /** De groep waar het item in hoort, als het model er een noemde die bestaat. */
  groupName: string | null
  startDate: string | null
  endDate: string | null
  estHours: number
  ownerIds: string[]
  notes: string | null
  subitems: ItemSubitemPlan[]
}

/** Het voorstel omzetten naar een echt item voor het bord. `maakId` geeft
 *  per aanroep een nieuw id; de app gebruikt daar z'n eigen teller voor. */
export function planToBoardItem(plan: ItemPlan, maakId: () => string): BoardItem {
  const subitems: SubItem[] = plan.subitems.map(sub => ({
    id: maakId(),
    name: sub.name,
    ownerIds: sub.ownerIds,
    status: '',
    startDate: sub.startDate,
    endDate: sub.endDate,
    estHours: sub.estHours,
  }))
  const eigenUren = subitems.length > 0 ? 0 : plan.estHours
  return {
    id: maakId(),
    name: plan.name,
    ownerIds: plan.ownerIds,
    status: '',
    startDate: plan.startDate,
    endDate: plan.endDate,
    deadline: null,
    estHours: eigenUren,
    dagen: Math.round((eigenUren / 8) * 10) / 10,
    ...(plan.notes ? { notes: plan.notes } : {}),
    ...(subitems.length > 0 ? { subitems } : {}),
  }
}
