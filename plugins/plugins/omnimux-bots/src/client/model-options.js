/**
 * Build grouped, searchable DropdownSelect options for Bot model pickers.
 * Hides uninstalled local CLIs (`isLocalCli && localInstalled === false`)
 * unless the Bot is currently bound to that ref, and replaces noisy `CLI default`
 * placeholders with readable localized defaults / engine labels.
 */
export function buildModelOptions(models, currentModel, t) {
  const defaultLabel = t('modelDefault')
  const defaultModelMeta = t('localCliDefaultModel')
  const opts = [{
    value: '',
    label: defaultLabel,
    searchText: `${defaultLabel} default`,
  }]
  const seen = new Set([''])

  const cloudGroup = t('modelGroupCloud')
  const localGroup = t('modelGroupLocalCli')
  const profileGroup = t('modelGroupProfiles')

  const eligible = []
  const localCountByProvider = new Map()
  for (const item of models ?? []) {
    if (!item?.ref || seen.has(item.ref)) continue
    const refStr = String(item.ref)
    const isLocal = Boolean(item.isLocalCli === true || item.isLocal === true || refStr.startsWith('local-'))
    const isCurrent = Boolean(currentModel && refStr === currentModel)
    if (isLocal && item.localInstalled === false && !isCurrent) continue
    seen.add(refStr)
    const providerKey = String(item.provider ?? '')
    if (isLocal && providerKey) {
      localCountByProvider.set(providerKey, (localCountByProvider.get(providerKey) ?? 0) + 1)
    }
    eligible.push({ item, refStr, isLocal, providerKey })
  }

  for (const { item, refStr, isLocal, providerKey } of eligible) {
    const baseName = item.name || item.label || item.id || refStr
    const isProfile = isLocal && String(item.provider ?? refStr).includes('@')
    const group = isLocal ? (isProfile ? profileGroup : localGroup) : cloudGroup
    const isSingleLocalDefault = isLocal && item.id === 'default' && (localCountByProvider.get(providerKey) ?? 0) === 1
    const isMultiLocalDefault = isLocal && item.id === 'default' && (localCountByProvider.get(providerKey) ?? 0) > 1

    let label = baseName
    const metaParts = []
    if (isSingleLocalDefault) {
      label = item.providerName || item.provider || baseName
      metaParts.push(defaultModelMeta)
    } else if (isMultiLocalDefault) {
      label = defaultModelMeta
      if (item.providerName) metaParts.push(item.providerName)
    } else if (item.providerName && item.providerName !== baseName) {
      metaParts.push(item.providerName)
    }

    if (item.selectable === false && item.needsKey) metaParts.push(t('modelNeedsKey'))
    else if (isLocal && item.localInstalled === false) metaParts.push(t('localCliMissing'))
    else if (item.selectable === false && (item.unavailable === true || item.reason === 'unavailable')) {
      metaParts.push(t('presetBroken'))
    }

    opts.push({
      value: refStr,
      label,
      group,
      ...(metaParts.length > 0 ? { meta: metaParts.join(' / ') } : {}),
      searchText: [item.label, label, baseName, item.providerName, item.provider, refStr, isLocal && item.id === 'default' ? `${defaultModelMeta} default` : '']
        .filter(Boolean)
        .join(' '),
      disabled: item.selectable === false,
    })
  }

  if (currentModel && !seen.has(currentModel)) {
    const isLocal = String(currentModel).startsWith('local-')
    opts.push({
      value: currentModel,
      label: currentModel,
      group: isLocal ? localGroup : cloudGroup,
      meta: isLocal ? t('localCliMissing') : t('presetBroken'),
      searchText: currentModel,
    })
  }

  return opts
}

/**
 * Build searchable options for background auxiliary tasks.
 * Local CLI routes are excluded because background reviews, tidy passes, and
 * steward checks require a lightweight Model API route.
 */
export function buildAuxiliaryModelOptions(models, currentModel, t) {
  const unsetLabel = t('memAuxModelUseBot')
  const apiGroup = t('modelGroupCloud')
  const opts = [{
    value: '',
    label: unsetLabel,
    searchText: `${unsetLabel} default bot`,
  }]
  const seen = new Set([''])
  for (const item of models ?? []) {
    if (!item?.ref || seen.has(item.ref)) continue
    const refStr = String(item.ref)
    const isLocal = Boolean(item.isLocalCli === true || item.isLocal === true || refStr.startsWith('local-'))
    if (isLocal) continue
    seen.add(refStr)
    const baseName = item.name || item.label || item.id || refStr
    const metaParts = []
    if (item.providerName && item.providerName !== baseName) metaParts.push(item.providerName)
    if (item.selectable === false && item.needsKey) metaParts.push(t('modelNeedsKey'))
    else if (item.selectable === false && (item.unavailable === true || item.reason === 'unavailable')) {
      metaParts.push(t('presetBroken'))
    }
    opts.push({
      value: refStr,
      label: baseName,
      group: apiGroup,
      ...(metaParts.length > 0 ? { meta: metaParts.join(' / ') } : {}),
      searchText: [item.label, baseName, item.providerName, item.provider, refStr].filter(Boolean).join(' '),
      disabled: item.selectable === false,
    })
  }
  if (currentModel && !seen.has(currentModel) && !String(currentModel).startsWith('local-')) {
    opts.push({
      value: currentModel,
      label: currentModel,
      group: apiGroup,
      meta: t('presetBroken'),
      searchText: currentModel,
    })
  }
  return opts
}
