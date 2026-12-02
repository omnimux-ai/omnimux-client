import { Button, ModalDialog } from 'dsh-ui-kit'

/**
 * Local 3-way confirmation dialog shown when leaving Composer with unsaved edits.
 * @param {{
 *   t: (key: string, vars?: Record<string, unknown>) => string,
 *   open: boolean,
 *   saving?: boolean,
 *   onContinue: () => void,
 *   onDiscard: () => void,
 *   onSaveAndBack: () => void,
 * }} props
 */
export function UnsavedChangesDialog({
  t,
  open,
  saving = false,
  uploading = false,
  onContinue,
  onDiscard,
  onSaveAndBack,
}) {
  return (
    <ModalDialog
      open={open}
      onClose={() => { if (!saving) onContinue() }}
      title={t('form.unsaved.title')}
      closeLabel={t('close')}
      size="sm"
      footer={(
        <>
          <Button variant="outline" disabled={saving} onClick={onContinue}>
            {t('form.unsaved.continue')}
          </Button>
          <Button variant="ghost" disabled={saving} onClick={onDiscard}>
            {t('form.unsaved.discard')}
          </Button>
          <Button variant="primary" loading={saving} disabled={saving || uploading} onClick={onSaveAndBack}>
            {t('form.unsaved.saveAndBack')}
          </Button>
        </>
      )}
    >
      <p className="omnimux-publish-modal-text">{t('form.unsaved.body')}</p>
    </ModalDialog>
  )
}
