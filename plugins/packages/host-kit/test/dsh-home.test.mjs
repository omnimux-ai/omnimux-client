import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { resolveDshHome } from '../src/dsh-home.js'

describe('@omnimux/host-kit dsh-home', () => {
  it('prefers explicit homeDir, then env.DSH_HOME, then ~/.dsh', () => {
    assert.equal(resolveDshHome(' /custom/home ', { DSH_HOME: '/env/home' }), '/custom/home')
    assert.equal(resolveDshHome(undefined, { DSH_HOME: ' /env/home ' }), '/env/home')
    assert.equal(resolveDshHome('   ', { DSH_HOME: '  ' }), join(homedir(), '.dsh'))
    assert.equal(resolveDshHome(undefined, {}), join(homedir(), '.dsh'))
  })
})
