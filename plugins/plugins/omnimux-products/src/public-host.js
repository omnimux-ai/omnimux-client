import {
  isAllowedConnectPort,
  isAllowedPublicPort,
  isPrivateHostname,
  isSyntheticProxyIpv4,
  normalizeHostname,
} from '../lib/host-kit.js'

export {
  isAllowedConnectPort,
  isAllowedPublicPort,
  isSyntheticProxyIpv4,
  normalizeHostname,
}

/**
 * Should this host be refused as a fetch target?
 *
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isPrivateHost(hostname) {
  return isPrivateHostname(hostname, { allowPublicIpv6Literal: true })
}
