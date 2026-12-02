import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { SocialError } from '../errors.js'

const ARGON2_PARAMS = Object.freeze({
  memoryKiB: 262_144,
  iterations: 3,
  parallelism: 1,
  dkLen: 32,
})

const WORKER_FILE = fileURLToPath(new URL('./argon2-worker.js', import.meta.url))
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')
const SEAL_INFO = 'fury-seal-v1'
const HKDF_DOMAIN_PROFILE = 'fury-profile-v1'
const HKDF_DOMAIN_OSCRYPT = 'fury-oscrypt-v1'
const HKDF_DOMAIN_FINGERPRINT = 'fury-oscrypt-id-v1'
const VERIFY_CODE_PREFIX = 'fury verify code v1\0'
const SHARED_BUNDLE_PREFIX = 'fury:ork1:'

function rotl32(v, c) {
  return ((v << c) | (v >>> (32 - c))) >>> 0
}

function quarterRound(s, a, b, c, d) {
  s[a] = (s[a] + s[b]) >>> 0
  s[d] = rotl32(s[d] ^ s[a], 16)
  s[c] = (s[c] + s[d]) >>> 0
  s[b] = rotl32(s[b] ^ s[c], 12)
  s[a] = (s[a] + s[b]) >>> 0
  s[d] = rotl32(s[d] ^ s[a], 8)
  s[c] = (s[c] + s[d]) >>> 0
  s[b] = rotl32(s[b] ^ s[c], 7)
}

/**
 * HChaCha20 key derivation per draft-irtf-cfrg-xchacha §2.2.
 * @param {Buffer} key32
 * @param {Buffer} nonce16
 * @returns {Buffer}
 */
export function hchacha20(key32, nonce16) {
  const s = new Uint32Array(16)
  s[0] = 0x61707865
  s[1] = 0x3320646e
  s[2] = 0x79622d32
  s[3] = 0x6b206574
  for (let i = 0; i < 8; i += 1) s[4 + i] = key32.readUInt32LE(i * 4)
  for (let i = 0; i < 4; i += 1) s[12 + i] = nonce16.readUInt32LE(i * 4)

  for (let i = 0; i < 10; i += 1) {
    quarterRound(s, 0, 4, 8, 12)
    quarterRound(s, 1, 5, 9, 13)
    quarterRound(s, 2, 6, 10, 14)
    quarterRound(s, 3, 7, 11, 15)
    quarterRound(s, 0, 5, 10, 15)
    quarterRound(s, 1, 6, 11, 12)
    quarterRound(s, 2, 7, 8, 13)
    quarterRound(s, 3, 4, 9, 14)
  }

  const out = Buffer.allocUnsafe(32)
  for (let i = 0; i < 4; i += 1) out.writeUInt32LE(s[i], i * 4)
  for (let i = 0; i < 4; i += 1) out.writeUInt32LE(s[12 + i], (4 + i) * 4)
  s.fill(0)
  return out
}

/**
 * XChaCha20-Poly1305 AEAD wrap: `nonce[24] || ciphertext || tag[16]`.
 * @param {Buffer | Uint8Array} key32
 * @param {Buffer | Uint8Array} plaintext
 * @returns {Buffer}
 */
export function wrap(key32, plaintext) {
  const k = Buffer.from(key32)
  if (k.length !== 32) {
    throw new SocialError('invalid-input', 'XChaCha20-Poly1305 key must be 32 bytes')
  }
  const nonce24 = crypto.randomBytes(24)
  const sub = hchacha20(k, nonce24.subarray(0, 16))
  const chachaNonce = Buffer.concat([Buffer.alloc(4, 0), nonce24.subarray(16, 24)])
  try {
    const cipher = crypto.createCipheriv('chacha20-poly1305', sub, chachaNonce, { authTagLength: 16 })
    const ct = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([nonce24, ct, tag])
  } finally {
    sub.fill(0)
  }
}

/**
 * XChaCha20-Poly1305 AEAD unwrap: `nonce[24] || ciphertext || tag[16]`.
 * @param {Buffer | Uint8Array} key32
 * @param {Buffer | Uint8Array} blob
 * @returns {Buffer}
 */
export function unwrap(key32, blob) {
  const k = Buffer.from(key32)
  const data = Buffer.from(blob)
  if (k.length !== 32) {
    throw new SocialError('invalid-input', 'XChaCha20-Poly1305 key must be 32 bytes')
  }
  if (data.length < 40) {
    throw new SocialError('invalid-input', 'Encrypted payload too short')
  }
  const nonce24 = data.subarray(0, 24)
  const tag = data.subarray(data.length - 16)
  const ct = data.subarray(24, data.length - 16)
  const sub = hchacha20(k, nonce24.subarray(0, 16))
  const chachaNonce = Buffer.concat([Buffer.alloc(4, 0), nonce24.subarray(16, 24)])
  try {
    const decipher = crypto.createDecipheriv('chacha20-poly1305', sub, chachaNonce, { authTagLength: 16 })
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ct), decipher.final()])
  } catch (err) {
    throw new SocialError('unauthorized', `Decryption failed: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    sub.fill(0)
  }
}

/**
 * Derive 32-byte User Key (UK) via Argon2id.
 */
export async function deriveUserKey(password, salt, opts = {}) {
  const passBuf = typeof password === 'string' ? Buffer.from(password, 'utf8') : Buffer.from(password)
  const saltBuf = typeof salt === 'string' ? Buffer.from(salt, 'base64') : Buffer.from(salt)
  try {
    if (saltBuf.length < 8) {
      throw new SocialError('invalid-input', 'Argon2id salt must be at least 8 bytes')
    }
    const memoryKiB = opts.memoryKiB ?? ARGON2_PARAMS.memoryKiB
    const iterations = opts.iterations ?? ARGON2_PARAMS.iterations
    const parallelism = opts.parallelism ?? ARGON2_PARAMS.parallelism
    const dkLen = opts.dkLen ?? ARGON2_PARAMS.dkLen

    if (!opts.forceWorker && typeof crypto.argon2 === 'function') {
      return await new Promise((resolve, reject) => {
        crypto.argon2(
          'argon2id',
          {
            message: passBuf,
            nonce: saltBuf,
            parallelism,
            tagLength: dkLen,
            memory: memoryKiB,
            passes: iterations,
          },
          (err, derivedKey) => {
            if (err) {
              reject(new SocialError('team-error', `Native Argon2id failed: ${err.message}`))
              return
            }
            resolve(Buffer.from(derivedKey))
          },
        )
      })
    }

    return await new Promise((resolve, reject) => {
      const worker = new Worker(WORKER_FILE, {
        workerData: {
          password: passBuf,
          salt: saltBuf,
          memoryKiB,
          iterations,
          parallelism,
          dkLen,
        },
      })
      let settled = false
      worker.once('message', (msg) => {
        if (settled) return
        settled = true
        if (msg?.ok && msg.key) resolve(Buffer.from(msg.key))
        else reject(new SocialError('team-error', `Argon2id worker failed: ${msg?.error || 'unknown error'}`))
      })
      worker.once('error', (err) => {
        if (settled) return
        settled = true
        reject(new SocialError('team-error', `Argon2id worker error: ${err.message}`))
      })
      worker.once('exit', (code) => {
        if (settled) return
        settled = true
        reject(new SocialError('team-error', `Argon2id worker exited unexpectedly with code ${code}`))
      })
    })
  } finally {
    passBuf.fill(0)
  }
}

function x25519PrivateKeyObj(sk32) {
  const sk = Buffer.isBuffer(sk32) ? sk32 : Buffer.from(sk32)
  if (sk.length !== 32) throw new SocialError('invalid-input', 'X25519 private key must be 32 bytes')
  return crypto.createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, sk]), format: 'der', type: 'pkcs8' })
}

function x25519PublicKeyObj(pk32) {
  const pk = Buffer.isBuffer(pk32) ? pk32 : Buffer.from(pk32)
  if (pk.length !== 32) throw new SocialError('invalid-input', 'X25519 public key must be 32 bytes')
  return crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, pk]), format: 'der', type: 'spki' })
}

export function newKeypair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('x25519')
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' })
  const spki = publicKey.export({ format: 'der', type: 'spki' })
  return {
    secretKey: Buffer.from(pkcs8.subarray(pkcs8.length - 32)),
    publicKey: Buffer.from(spki.subarray(spki.length - 32)),
  }
}

export function publicFromSecret(secretKey32) {
  const priv = x25519PrivateKeyObj(secretKey32)
  const spki = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' })
  return Buffer.from(spki.subarray(spki.length - 32))
}

function x25519SharedSecret(secretKey32, peerPublicKey32) {
  let shared
  try {
    shared = crypto.diffieHellman({
      privateKey: x25519PrivateKeyObj(secretKey32),
      publicKey: x25519PublicKeyObj(peerPublicKey32),
    })
  } catch (err) {
    throw new SocialError('unauthorized', `Rejected invalid X25519 peer public key: ${err instanceof Error ? err.message : String(err)}`)
  }
  let nonZero = 0
  for (let i = 0; i < shared.length; i += 1) nonZero |= shared[i]
  if (nonZero === 0) throw new SocialError('unauthorized', 'Rejected all-zero X25519 shared secret')
  return shared
}

function hkdfSha256(ikm, salt, info, length) {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, length))
}

export function sealTo(recipientPublicKey32, plaintext) {
  const recipPub = Buffer.from(recipientPublicKey32)
  const eph = newKeypair()
  let shared = null
  let symKey = null
  try {
    shared = x25519SharedSecret(eph.secretKey, recipPub)
    const salt = Buffer.concat([eph.publicKey, recipPub])
    symKey = hkdfSha256(shared, salt, Buffer.from(SEAL_INFO, 'utf8'), 32)
    const wrapped = wrap(symKey, plaintext)
    return Buffer.concat([eph.publicKey, wrapped])
  } finally {
    eph.secretKey.fill(0)
    if (shared) shared.fill(0)
    if (symKey) symKey.fill(0)
  }
}

export function openSealed(recipientSecretKey32, blob) {
  const data = Buffer.from(blob)
  if (data.length < 72) throw new SocialError('invalid-input', 'Sealed ciphertext is too short')
  const ephPub = data.subarray(0, 32)
  const body = data.subarray(32)
  const recipPub = publicFromSecret(recipientSecretKey32)
  const shared = x25519SharedSecret(recipientSecretKey32, ephPub)
  const salt = Buffer.concat([ephPub, recipPub])
  const symKey = hkdfSha256(shared, salt, Buffer.from(SEAL_INFO, 'utf8'), 32)
  try {
    return unwrap(symKey, body)
  } finally {
    shared.fill(0)
    symKey.fill(0)
  }
}

export function subkey(rootKey32, label, id) {
  return hkdfSha256(Buffer.from(rootKey32), Buffer.alloc(0), Buffer.from(`${label}\0${id}`, 'utf8'), 32)
}

export function profileKey(ork32, profileId) {
  return subkey(ork32, HKDF_DOMAIN_PROFILE, profileId)
}

export function osCryptKey(profileKey32, profileId) {
  return subkey(profileKey32, HKDF_DOMAIN_OSCRYPT, profileId)
}

export function keyFingerprint(key32) {
  return hkdfSha256(Buffer.from(key32), Buffer.alloc(0), Buffer.from(HKDF_DOMAIN_FINGERPRINT, 'utf8'), 8).toString('hex')
}

export function verifyCode(publicKey) {
  const pk = typeof publicKey === 'string' ? Buffer.from(publicKey, 'base64') : Buffer.from(publicKey)
  if (pk.length !== 32) throw new SocialError('invalid-input', 'Public key must be 32 bytes for verifyCode')
  const digest = crypto.createHash('sha256').update(Buffer.from(VERIFY_CODE_PREFIX, 'utf8')).update(pk).digest()
  const num = Number(digest.readBigUInt64BE(0) % 100_000_000n)
  return `${String(num).padStart(8, '0').slice(0, 4)}-${String(num).padStart(8, '0').slice(4)}`
}

export async function enrol(password, opts = {}) {
  const salt = crypto.randomBytes(16)
  const userKey = await deriveUserKey(password, salt, opts.kdfOpts)
  const kp = newKeypair()
  try {
    const wrappedPrivateKey = wrap(userKey, kp.secretKey)
    const result = {
      kdfSaltB64: salt.toString('base64'),
      publicKeyB64: kp.publicKey.toString('base64'),
      wrappedPrivateKeyB64: wrappedPrivateKey.toString('base64'),
      verifyCode: verifyCode(kp.publicKey),
      secretKey: Buffer.from(kp.secretKey),
      orgKey: null,
      wrappedOrkB64: null,
    }
    if (opts.createOrgKey) {
      const ork = crypto.randomBytes(32)
      result.orgKey = ork
      result.wrappedOrkB64 = sealTo(kp.publicKey, ork).toString('base64')
    }
    return result
  } finally {
    userKey.fill(0)
    kp.secretKey.fill(0)
  }
}

export async function unlockOrgKey(params) {
  const userKey = await deriveUserKey(params.password, Buffer.from(params.kdfSaltB64, 'base64'), params.kdfOpts)
  try {
    const secretKey = unwrap(userKey, Buffer.from(params.wrappedPrivateKeyB64, 'base64'))
    const publicKey = publicFromSecret(secretKey)
    let orgKey = null
    if (params.wrappedOrkB64) {
      orgKey = openSealed(secretKey, Buffer.from(params.wrappedOrkB64, 'base64'))
      if (orgKey.length !== 32) throw new SocialError('team-error', 'Unsealed Org Root Key has unexpected byte length')
    }
    return {
      secretKey,
      publicKey,
      publicKeyB64: publicKey.toString('base64'),
      verifyCode: verifyCode(publicKey),
      orgKey,
    }
  } finally {
    userKey.fill(0)
  }
}

export function wrapForMember(orgKey32, memberPublicKeyB64) {
  return sealTo(Buffer.from(memberPublicKeyB64, 'base64'), orgKey32).toString('base64')
}

export function sealProxyCredentials(orgKey32, credentialsObj) {
  const dek = crypto.randomBytes(32)
  try {
    const credentialsEnc = wrap(dek, Buffer.from(JSON.stringify(credentialsObj), 'utf8'))
    const wrappedDek = wrap(orgKey32, dek)
    return {
      wrappedDekB64: wrappedDek.toString('base64'),
      credentialsEncB64: credentialsEnc.toString('base64'),
    }
  } finally {
    dek.fill(0)
  }
}

export function openProxyCredentials(orgKey32, wrappedDekB64, credentialsEncB64) {
  const dek = unwrap(orgKey32, Buffer.from(wrappedDekB64, 'base64'))
  try {
    const raw = unwrap(dek, Buffer.from(credentialsEncB64, 'base64'))
    return JSON.parse(raw.toString('utf8'))
  } finally {
    dek.fill(0)
  }
}

export function rewrapDataKey(oldOrk32, newOrk32, wrappedKeyB64) {
  const rawKey = unwrap(oldOrk32, Buffer.from(wrappedKeyB64, 'base64'))
  try {
    return wrap(newOrk32, rawKey).toString('base64')
  } finally {
    rawKey.fill(0)
  }
}

export function rewrapBundleKey(oldOrk32, newOrk32, bundleKeyStr) {
  if (typeof bundleKeyStr !== 'string' || !bundleKeyStr.startsWith(SHARED_BUNDLE_PREFIX)) {
    throw new SocialError('invalid-input', `Bundle key must start with "${SHARED_BUNDLE_PREFIX}"`)
  }
  const rewrapped = rewrapDataKey(oldOrk32, newOrk32, bundleKeyStr.slice(SHARED_BUNDLE_PREFIX.length))
  return `${SHARED_BUNDLE_PREFIX}${rewrapped}`
}

export function deriveLaunchKeys(params) {
  const pKey = profileKey(params.orgKey, params.profileId)
  const cKey = params.wrappedCookieKeyB64
    ? unwrap(params.orgKey, Buffer.from(params.wrappedCookieKeyB64, 'base64'))
    : osCryptKey(pKey, params.profileId)
  const result = {
    profileKeyHex: pKey.toString('hex'),
    cookieKeyHex: cKey.toString('hex'),
    cookieKeyFingerprint: keyFingerprint(cKey),
  }
  pKey.fill(0)
  cKey.fill(0)
  return result
}

export function wrapCookieKey(orgKey32, profileId, explicitCookieKey) {
  const cKey = explicitCookieKey
    ? Buffer.from(explicitCookieKey)
    : (() => {
        const pKey = profileKey(orgKey32, profileId)
        try {
          return osCryptKey(pKey, profileId)
        } finally {
          pKey.fill(0)
        }
      })()
  try {
    return wrap(orgKey32, cKey).toString('base64')
  } finally {
    cKey.fill(0)
  }
}

export function generateOrgKey() {
  return crypto.randomBytes(32)
}
