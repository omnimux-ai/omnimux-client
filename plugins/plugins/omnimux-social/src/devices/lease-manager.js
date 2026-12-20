import { SocialError } from '../errors.js'

/**
 * Shared exclusive per-device lease manager owned by the composite driver router.
 * Keeps #857 caller isolation and non-preemptible publish leases consistent across backends.
 */
export function createDeviceLeaseManager() {
  const leases = new Map()

  function getLease(deviceId) {
    return leases.get(deviceId) || null
  }

  function getAllLeases() {
    return Object.fromEntries([...leases.entries()])
  }

  function normalizeCallerRole(caller) {
    if (caller === 'agent') return 'agent'
    if (caller === 'automation') return 'automation'
    return 'ui'
  }

  function acquireLease({ deviceId, accountId, purpose = 'interactive', forceSwitch = false, allowDowngrade = false, caller = 'ui' } = {}) {
    if (!deviceId) throw new SocialError('invalid-input', 'deviceId is required for device lease')
    if (!accountId) throw new SocialError('invalid-input', 'accountId is required for device lease')
    const callerRole = normalizeCallerRole(caller)
    const cur = leases.get(deviceId)
    if (cur) {
      if (cur.purpose === 'publish' && cur.accountId !== accountId) {
        throw new SocialError(
          'device-busy',
          `设备正在执行账号 ${cur.accountId} 的发布任务，当前不可切换占用`,
          { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: false },
        )
      }
      if (callerRole === 'automation') {
        if (cur.purpose === 'publish') {
          throw new SocialError(
            'device-busy',
            `设备正在执行账号 ${cur.accountId} 的发布任务，当前不可执行自动化任务`,
            { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: false },
          )
        }
        if (cur.ownerCaller === 'ui') {
          throw new SocialError(
            'device-busy',
            `设备当前由账号 ${cur.accountId} 的用户界面交互占用，自动化任务不可抢占`,
            { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: false },
          )
        }
        if (cur.purpose === 'automation') {
          throw new SocialError(
            'device-busy',
            `设备正在执行账号 ${cur.accountId} 的自动化任务，不可并发占用`,
            { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: false },
          )
        }
      }
      if (callerRole === 'agent' && cur.purpose === 'automation') {
        throw new SocialError(
          'device-busy',
          `设备正在执行账号 ${cur.accountId} 的自动化任务，AI 不可抢占控制`,
          { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: false },
        )
      }
      if (cur.accountId !== accountId) {
        if (callerRole === 'agent' && cur.ownerCaller === 'ui') {
          throw new SocialError(
            'device-busy',
            `设备当前由账号 ${cur.accountId} 的用户界面交互占用，AI 不可切换占用`,
            { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: false },
          )
        }
        if (!forceSwitch) {
          throw new SocialError(
            'device-busy',
            `设备正被账号 ${cur.accountId} 占用，请确认是否切换接管该设备`,
            { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: true },
          )
        }
      } else if (cur.purpose === 'automation' && callerRole === 'ui' && !forceSwitch) {
        throw new SocialError(
          'device-busy',
          `设备正在执行账号 ${cur.accountId} 的自动化任务，请确认是否中断切换控制`,
          { deviceId, currentAccountId: cur.accountId, purpose: cur.purpose, canForceSwitch: true },
        )
      }
    }
    const nextPurpose =
      cur && cur.accountId === accountId && cur.purpose === 'publish' && !allowDowngrade
        ? 'publish'
        : purpose
    const nextOwnerCaller =
      cur && cur.accountId === accountId && cur.ownerCaller === 'ui'
        ? 'ui'
        : callerRole
    const next = {
      deviceId,
      accountId,
      purpose: nextPurpose,
      ownerCaller: nextOwnerCaller,
      acquiredAt: cur && cur.accountId === accountId && cur.purpose === nextPurpose ? cur.acquiredAt : new Date().toISOString(),
    }
    leases.set(deviceId, next)
    return next
  }

  function releaseLease({ deviceId, accountId, caller = 'ui', force = false } = {}) {
    if (!deviceId) return { released: false }
    const cur = leases.get(deviceId)
    if (!cur) return { released: false }
    const callerRole = normalizeCallerRole(caller)
    if (callerRole === 'agent') {
      if (!accountId || typeof accountId !== 'string' || !accountId.trim()) {
        throw new SocialError('invalid-input', 'accountId is required when releasing a device lease as an agent')
      }
      if (cur.purpose === 'publish') {
        throw new SocialError('device-busy', '设备正在执行发布任务，AI 不可提前释放发布租约')
      }
      if (cur.purpose === 'automation') {
        throw new SocialError('device-busy', '设备正在执行自动化任务，AI 不可提前释放自动化租约')
      }
      if (cur.ownerCaller === 'ui') {
        throw new SocialError('device-busy', '设备当前由用户界面持有，AI 不可释放用户租约')
      }
      if (cur.accountId !== accountId.trim()) {
        return { released: false, reason: 'held_by_other_account', holder: cur.accountId }
      }
    } else if (callerRole === 'automation') {
      if (!accountId || typeof accountId !== 'string' || !accountId.trim()) {
        throw new SocialError('invalid-input', 'accountId is required when releasing an automation device lease')
      }
      if (cur.purpose === 'publish') {
        throw new SocialError('device-busy', '设备正在执行发布任务，自动化不可释放发布租约')
      }
      if (cur.ownerCaller === 'ui') {
        throw new SocialError('device-busy', '设备当前由用户界面持有，自动化不可释放用户租约')
      }
      if (cur.purpose !== 'automation') {
        return { released: false, reason: 'not_automation_lease', holder: cur.accountId, purpose: cur.purpose }
      }
      if (cur.accountId !== accountId.trim()) {
        return { released: false, reason: 'held_by_other_account', holder: cur.accountId }
      }
    } else if (!force && accountId && cur.accountId !== accountId) {
      return { released: false, reason: 'held_by_other_account', holder: cur.accountId }
    }
    leases.delete(deviceId)
    return { released: true, previous: cur }
  }

  function releaseLeasesForAccount(accountId) {
    if (!accountId) return 0
    let count = 0
    for (const [deviceId, cur] of leases.entries()) {
      if (cur.accountId === accountId) {
        leases.delete(deviceId)
        count += 1
      }
    }
    return count
  }

  function assertCanDisconnect(deviceId, { caller = 'ui', force = false } = {}) {
    const cur = leases.get(deviceId)
    if (!cur) return
    const callerRole = normalizeCallerRole(caller)
    if (force && callerRole === 'ui') return
    if (cur.purpose === 'publish') {
      throw new SocialError('device-busy', `设备正在执行账号 ${cur.accountId} 的发布任务，当前不可断开连接`)
    }
    if (callerRole === 'agent' && cur.purpose === 'automation') {
      throw new SocialError('device-busy', '设备正在执行自动化任务，AI 不可断开设备连接')
    }
    if (callerRole === 'automation' && (cur.ownerCaller === 'ui' || cur.purpose === 'automation')) {
      throw new SocialError('device-busy', '设备当前被占用，自动化不可断开设备连接')
    }
    if (callerRole === 'agent' && cur.ownerCaller === 'ui') {
      throw new SocialError('device-busy', '设备当前由用户界面持有，AI 不可断开设备连接')
    }
  }

  function deleteLease(deviceId) {
    return leases.delete(deviceId)
  }

  function clearAll() {
    leases.clear()
  }

  return {
    getLease,
    getAllLeases,
    acquireLease,
    releaseLease,
    releaseLeasesForAccount,
    assertCanDisconnect,
    deleteLease,
    clearAll,
  }
}
