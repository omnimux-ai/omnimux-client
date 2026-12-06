/**
 * Build grouped, searchable DropdownSelect options for Bot model pickers.
 * Hides uninstalled local CLIs (`isLocalCli && localInstalled === false`)
 * unless the Bot is currently bound to that ref.
 */
export function buildModelOptions(models, currentModel, t) {
  const defaultLabel = t('modelDefault')
  const opts = [{
    value: '',
    label: defaultLabel,
    searchText: `${defaultLabel} default`,
  }]
  const seen = new Set([''])

  const cloudGroup = t('modelGroupCloud')
  const localGroup = t('modelGroupLocalCli')
  const profileGroup = t('modelGroupProfiles')

  for (const item of models ?? []) {
    if (!item?.ref || seen.has(item.ref)) continue
    const refStr = String(item.ref)
    const isLocal = Boolean(item.isLocalCli === true || item.isLocal === true || refStr.startsWith('local-'))
    const isCurrent = Boolean(currentModel && refStr === currentModel)
    if (isLocal && item.localInstalled === false && !isCurrent) continue
    seen.add(refStr)

    const baseName = item.name || item.label || item.id || refStr
    const isProfile = isLocal && String(item.provider ?? refStr).includes('@')
    const group = isLocal ? (isProfile ? profileGroup : localGroup) : cloudGroup

    const metaParts = []
    if (item.providerName && item.providerName !== baseName) metaParts.push(item.providerName)
    if (item.selectable === false && item.needsKey) metaParts.push(t('modelNeedsKey'))
    else if (isLocal && item.localInstalled === false) metaParts.push(t('localCliMissing'))

    opts.push({
      value: refStr,
      label: baseName,
      group,
      ...(metaParts.length > 0 ? { meta: metaParts.join(' / ') } : {}),
      searchText: [item.label, baseName, item.providerName, item.provider, refStr].filter(Boolean).join(' '),
      disabled: item.selectable === false,
    })
  }

  if (currentModel && !seen.has(currentModel)) {
    const isLocal = String(currentModel).startsWith('local-')
    opts.push({
      value: currentModel,
      label: currentModel,
      group: isLocal ? localGroup : cloudGroup,
      meta: isLocal ? t('localCliMissing') : undefined,
      searchText: currentModel,
    })
  }

  return opts
}
