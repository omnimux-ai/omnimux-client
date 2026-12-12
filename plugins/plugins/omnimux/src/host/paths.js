import { resolveDshHome } from '../../lib/host-kit.js'

export function hubHomeDir() {
  return resolveDshHome()
}

export function hubProfileName() {
  const raw = process.env.OMNIMUX_PLUGIN_PROFILE
  return raw && raw.trim() !== '' ? raw : 'omnimux'
}
