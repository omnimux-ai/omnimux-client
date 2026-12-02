import {
  IconPlusOutline16,
  IconDownloadOutline16,
  Button,
} from 'dsh-ui-kit'
import { IconFolderOutline16 } from '../icons/stage.js'

export function PublishActionRow({ t, onNew, onToggleBatch, onExport, onManageAccounts }) {
  return (
    <section className="omnimux-publish-action-row">
      <Button
        variant="primary"
        size="default"
        leadingIcon={<IconPlusOutline16 />}
        onClick={onNew}
      >
        {t('action.new')}
      </Button>
      <Button
        variant="outline"
        size="default"
        leadingIcon={<IconFolderOutline16 />}
        onClick={onToggleBatch}
      >
        {t('action.batch')}
      </Button>
      <Button
        variant="outline"
        size="default"
        leadingIcon={<IconDownloadOutline16 />}
        onClick={onExport}
      >
        {t('action.export')}
      </Button>
      {typeof onManageAccounts === 'function' ? (
        <Button
          variant="outline"
          size="default"
          onClick={onManageAccounts}
        >
          {t('action.manageAccounts')}
        </Button>
      ) : null}
    </section>
  )
}
