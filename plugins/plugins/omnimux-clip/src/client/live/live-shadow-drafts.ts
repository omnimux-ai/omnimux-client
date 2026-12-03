import { createShadowDraftManager } from '../../timeline/shadowDraft.js'
import { cloneProjectForEdit } from '../openreel/web/stores/project/clone-project-for-edit'

export const liveShadowDrafts = createShadowDraftManager({
  cloneProject: cloneProjectForEdit,
})

export function clearLiveShadowDrafts(projectId?: string) {
  if (typeof projectId === 'string' && projectId) {
    return liveShadowDrafts.clearForProject(projectId)
  }
  return liveShadowDrafts.clearAll()
}
