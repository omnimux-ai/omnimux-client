export const NS = "omnimux-bots"

import { zh as coreZh, en as coreEn } from './locales/core.js'
import { zh as tasksAndHandoffsZh, en as tasksAndHandoffsEn } from './locales/tasksAndHandoffs.js'
import { zh as groupsAndRoomsZh, en as groupsAndRoomsEn } from './locales/groupsAndRooms.js'
import { zh as memoryAndPrivacyZh, en as memoryAndPrivacyEn } from './locales/memoryAndPrivacy.js'
import { zh as localAgentsZh, en as localAgentsEn } from './locales/localAgents.js'

export const zh = {
  ...coreZh,
  ...tasksAndHandoffsZh,
  ...groupsAndRoomsZh,
  ...memoryAndPrivacyZh,
  ...localAgentsZh,
}

export const en = {
  ...coreEn,
  ...tasksAndHandoffsEn,
  ...groupsAndRoomsEn,
  ...memoryAndPrivacyEn,
  ...localAgentsEn,
}
