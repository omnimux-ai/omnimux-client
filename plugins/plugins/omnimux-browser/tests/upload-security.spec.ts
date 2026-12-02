import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_UPLOAD_BYTES, validateUploadPaths } from '../src/upload-security.ts'

describe('validateUploadPaths (host browser_upload security gate)', () => {
  const createdDirs: string[] = []

  function makeSandbox() {
    const root = mkdtempSync(join(tmpdir(), 'omnimux-upload-sec-'))
    createdDirs.push(root)
    const homeDir = join(root, 'home')
    const workDir = join(root, 'work')
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(workDir, { recursive: true })
    return { root, homeDir, workDir }
  }

  afterEach(() => {
    while (createdDirs.length > 0) {
      const dir = createdDirs.pop()!
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('accepts regular files under safe directories and returns canonical realpaths', () => {
    const { homeDir, workDir } = makeSandbox()
    const file = join(workDir, 'report.txt')
    writeFileSync(file, 'hello upload')
    const resolved = validateUploadPaths([file], { homeDir })
    expect(resolved).toEqual([realpathSync(file)])
  })

  it('rejects empty, invalid, relative, missing, directory, NUL-byte, and oversized inputs', () => {
    const { homeDir, workDir } = makeSandbox()
    expect(() => validateUploadPaths([], { homeDir })).toThrow(/at least one/i)
    expect(() => validateUploadPaths(['relative/file.txt'], { homeDir })).toThrow(/absolute/i)
    expect(() => validateUploadPaths([`${join(workDir, 'a')}\0.txt`], { homeDir })).toThrow(/invalid/i)
    expect(() => validateUploadPaths([join(workDir, 'missing.txt')], { homeDir })).toThrow(/does not exist/i)
    expect(() => validateUploadPaths([workDir], { homeDir })).toThrow(/not a regular file/i)

    const bigFile = join(workDir, 'oversized.bin')
    writeFileSync(bigFile, Buffer.alloc(64))
    expect(() => validateUploadPaths([bigFile], { homeDir, maxBytes: 32 })).toThrow(/upload limit/i)
    expect(MAX_UPLOAD_BYTES).toBe(50 * 1024 * 1024)
  })

  it('blocks sensitive directories (~/.ssh, ~/.aws, ~/.gnupg, ~/.config/gh, ~/.dsh, ~/.omnimux*, Library/Keychains, /etc, /var/run)', () => {
    const { homeDir } = makeSandbox()
    const homeTargets = [
      '.ssh/config',
      '.aws/credentials',
      '.gnupg/pubring.kbx',
      '.config/gh/hosts.yml',
      '.dsh/token.txt',
      '.omnimux/state.json',
      '.omnimux-dev/secret.txt',
      'Library/Keychains/login.keychain-db',
    ]
    for (const rel of homeTargets) {
      const full = join(homeDir, rel)
      mkdirSync(join(full, '..'), { recursive: true })
      writeFileSync(full, 'secret')
      expect(() => validateUploadPaths([full], { homeDir })).toThrow(/blocked by upload security policy/i)
    }

    expect(() => validateUploadPaths(['/etc/passwd'], { homeDir })).toThrow(/blocked by upload security policy/i)
    expect(() => validateUploadPaths(['/private/etc/hosts'], { homeDir })).toThrow(/blocked by upload security policy/i)
    expect(() => validateUploadPaths(['/var/run/docker.sock'], { homeDir })).toThrow(/blocked by upload security policy/i)
  })

  it('blocks sensitive secret filenames and extensions case-insensitively', () => {
    const { homeDir, workDir } = makeSandbox()
    const secretNames = [
      '.env',
      '.env.local',
      '.ENV.PRODUCTION',
      'id_rsa',
      'id_ed25519.pub',
      'id_ecdsa_work',
      'server.pem',
      'signing.KEY',
      'client.p12',
      'cert.pfx',
      'ext-bridge-token',
      '.netrc',
      '.npmrc',
      '.pypirc',
      'credentials.json',
    ]
    for (const name of secretNames) {
      const full = join(workDir, name)
      writeFileSync(full, 'secret')
      expect(() => validateUploadPaths([full], { homeDir })).toThrow(/blocked by upload security policy/i)
    }
  })

  it('blocks symlinks inside safe directories that resolve to sensitive files or directories', () => {
    const { homeDir, workDir } = makeSandbox()
    const targetSecret = join(workDir, '.env.secret')
    writeFileSync(targetSecret, 'TOKEN=abc')
    const linkFromSafeName = join(workDir, 'innocent.txt')
    symlinkSync(targetSecret, linkFromSafeName)

    expect(() => validateUploadPaths([linkFromSafeName], { homeDir })).toThrow(/targets a location blocked/i)

    const sshDir = join(homeDir, '.ssh')
    mkdirSync(sshDir, { recursive: true })
    const keyTarget = join(sshDir, 'authorized_keys')
    writeFileSync(keyTarget, 'ssh-ed25519 AAAA')
    const linkToSsh = join(workDir, 'notes.txt')
    symlinkSync(keyTarget, linkToSsh)

    expect(() => validateUploadPaths([linkToSsh], { homeDir })).toThrow(/targets a location blocked/i)
  })

  it('blocks symlinks when homeDir itself passes through a symlink (e.g. /var -> /private/var or symlinked /home)', () => {
    const { root, workDir } = makeSandbox()
    const realHome = join(root, 'real-home')
    const linkHome = join(root, 'link-home')
    mkdirSync(join(realHome, '.dsh'), { recursive: true })
    mkdirSync(join(realHome, '.omnimux-stage'), { recursive: true })
    mkdirSync(join(realHome, '.config/gh'), { recursive: true })
    symlinkSync(realHome, linkHome)

    const dshToken = join(realHome, '.dsh', 'token.txt')
    const omnimuxFile = join(realHome, '.omnimux-stage', 'cookie.json')
    const ghHosts = join(realHome, '.config/gh', 'hosts.yml')
    writeFileSync(dshToken, 'secret-token')
    writeFileSync(omnimuxFile, 'cookie')
    writeFileSync(ghHosts, 'oauth_token: xyz')

    const escapeViaSafeName = join(workDir, 'innocent-export.txt')
    symlinkSync(dshToken, escapeViaSafeName)

    expect(() => validateUploadPaths([escapeViaSafeName], { homeDir: linkHome })).toThrow(/blocked by upload security policy/i)
    expect(() => validateUploadPaths([omnimuxFile], { homeDir: linkHome })).toThrow(/blocked by upload security policy/i)
    expect(() => validateUploadPaths([ghHosts], { homeDir: linkHome })).toThrow(/blocked by upload security policy/i)
    expect(() => validateUploadPaths([join(linkHome, '.dsh', 'token.txt')], { homeDir: realHome })).toThrow(/blocked by upload security policy/i)
  })
})
