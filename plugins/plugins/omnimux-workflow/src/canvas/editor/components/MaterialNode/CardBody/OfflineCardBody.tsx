/**
 * OfflineCardBody — 媒体素材离线/丢失状态展示与重连组件
 */

import React from 'react';
import { Unlink } from 'lucide-react';
import { useT } from '../../../../i18n';
import type { MaterialType } from '../../../../types/materialNode';

export interface OfflineRecoveryAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

export interface OfflineCardBodyProps {
  materialType: MaterialType;
  hint?: string;
  recoveryAction?: OfflineRecoveryAction;
  onRelink: (materialType: MaterialType) => void;
}

export const OfflineCardBody: React.FC<OfflineCardBodyProps> = ({
  materialType,
  hint,
  recoveryAction,
  onRelink,
}) => {
  const t = useT();
  const relinkButton = (
    <button
      type="button"
      className="wf-media-offline__relink nodrag"
      onClick={() => onRelink(materialType)}
    >
      {t('node.relink')}
    </button>
  );

  return (
    <div className="wf-material-node__media wf-media-offline">
      <Unlink size={22} className="wf-media-offline__icon" />
      <div className="wf-media-offline__title">{t('node.offline')}</div>
      <div className="wf-media-offline__hint">{hint ?? t('node.offlineHint')}</div>
      {recoveryAction ? (
        <div className="wf-media-offline__actions">
          <button
            type="button"
            className="wf-media-offline__action--primary nodrag"
            disabled={recoveryAction.disabled}
            onClick={recoveryAction.onClick}
          >
            {recoveryAction.label}
          </button>
          {relinkButton}
        </div>
      ) : (
        relinkButton
      )}
    </div>
  );
};
