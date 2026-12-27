import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SocialError } from '../errors.js'
import { validateProfileOverrides } from './profile-overrides-guard.js'

const MAC_PERSONA = { id: 'mac-m2-1440', os: 'macOS' }
const WIN_PERSONA = { id: 'win-11-rtx', os: 'Windows' }
const ANDROID_PERSONA = { id: 'android-pixel', os: 'Android' }
const PERSONAS = [MAC_PERSONA, WIN_PERSONA, ANDROID_PERSONA]

describe('profile-overrides-guard validation and anti-detect warnings', () => {
  it('accepts safe allowlisted overrides and rejects unknown keys', () => {
    const res = validateProfileOverrides(
      {
        ui_locale: 'en-US',
        memory_gb: 8,
        cores: 8,
        canvas: 'real',
        geolocation: { latitude: 34.05, longitude: -118.24 },
        netinfo: { effectiveType: '4g', downlink: 1.55, rtt: 100, saveData: false },
        fonts_hidden: ['Comic Sans MS'],
      },
      { basePersona: MAC_PERSONA, personas: PERSONAS, hostPlatform: 'darwin' },
    )
    assert.equal(res.overrides.memory_gb, 8)
    assert.equal(res.overrides.canvas, 'real')
    assert.equal(res.warnings.length, 0)

    assert.throws(
      () => validateProfileOverrides({ webrtc: 'off' }, { basePersona: MAC_PERSONA }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
  })

  it('rejects odd cores, low-mem high-cores, fractional physical pixels, cross-OS GPU, and bad netinfo steps', () => {
    assert.throws(
      () => validateProfileOverrides({ cores: 7 }, { basePersona: MAC_PERSONA }),
      SocialError,
    )
    assert.throws(
      () => validateProfileOverrides({ memory_gb: 2, cores: 12 }, { basePersona: MAC_PERSONA }),
      SocialError,
    )
    assert.throws(
      () => validateProfileOverrides({ screen: { width: 1001, height: 600, device_pixel_ratio: 1.25 } }, { basePersona: WIN_PERSONA }),
      SocialError,
    )
    assert.throws(
      () => validateProfileOverrides({ screen: { width: 1920, height: 1080, device_pixel_ratio: 1.5 } }, { basePersona: MAC_PERSONA }),
      SocialError,
    )
    assert.throws(
      () => validateProfileOverrides({ screen: { width: 1080, height: 2400, device_pixel_ratio: 2 } }, { basePersona: ANDROID_PERSONA }),
      SocialError,
    )
    assert.throws(
      () => validateProfileOverrides({ gpu: 'win-11-rtx' }, { basePersona: MAC_PERSONA, personas: PERSONAS }),
      SocialError,
    )
    assert.throws(
      () => validateProfileOverrides({ netinfo: { downlink: 1.53 } }, { basePersona: MAC_PERSONA }),
      SocialError,
    )
    assert.throws(
      () => validateProfileOverrides({ netinfo: { rtt: 75 } }, { basePersona: MAC_PERSONA }),
      SocialError,
    )
  })

  it('emits cross_os_persona, high_device_memory, spoofed_desktop_screen, and canvas_noise_masking warnings', () => {
    const res = validateProfileOverrides(
      {
        memory_gb: 16,
        screen: { width: 1920, height: 1080, device_pixel_ratio: 2 },
        canvas: 'noise',
      },
      { basePersona: WIN_PERSONA, personas: PERSONAS, hostPlatform: 'darwin' },
    )
    const ids = new Map(res.warnings.map((w) => [w.id, w.level]))
    assert.equal(ids.get('cross_os_persona'), 'high')
    assert.equal(ids.get('high_device_memory'), 'warn')
    assert.equal(ids.get('spoofed_desktop_screen'), 'warn')
    assert.equal(ids.get('canvas_noise_masking'), 'info')
  })
})
