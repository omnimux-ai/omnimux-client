import { parentPort, workerData } from 'node:worker_threads'
import { argon2id } from '@noble/hashes/argon2'

try {
  const { password, salt, memoryKiB, iterations, parallelism, dkLen } = workerData
  const derived = argon2id(password, salt, {
    t: iterations,
    m: memoryKiB,
    p: parallelism,
    dkLen,
  })
  parentPort.postMessage({ ok: true, key: derived })
} catch (err) {
  parentPort.postMessage({
    ok: false,
    error: err instanceof Error ? err.message : String(err),
  })
}
