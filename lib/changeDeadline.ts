import type { BoardGroup } from './boards'
export const weekendDeadlineMessage = 'Deze deadline valt in het weekend. Kies zelf een werkdag; de deadline is niet gewijzigd.'
export function isWeekendDeadline(iso?: string | null): boolean {
  if (!iso) return false
  const weekday = new Date(iso + 'T12:00:00Z').getUTCDay()
  return weekday === 0 || weekday === 6
}
export function changeDeadline(groups: BoardGroup[], itemId:string, subitemId:string|undefined, deadline:string|null):BoardGroup[] {
  if (isWeekendDeadline(deadline)) return groups
  return groups.map(group=>({...group,items:group.items.map(item=>{
    if(item.id!==itemId)return item
    if(subitemId)return {...item,subitems:item.subitems?.map(sub=>sub.id===subitemId?{...sub,deadline,...(sub.source==='google'||item.source==='google'?{deadlineOverride:true}:{})}:sub)}
    return {...item,deadline,...(item.source==='google'?{deadlineOverride:true}:{})}
  })}))
}
