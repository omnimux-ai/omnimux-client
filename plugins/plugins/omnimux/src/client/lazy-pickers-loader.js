import { createElement, useEffect, useState } from 'react'

const PICKERS_SPEC = './client.pickers.js'

let cachedPickersModule = null
let pendingPickersPromise = null

export function getCachedPickersChunk() {
  return cachedPickersModule
}

export function loadPickersChunk() {
  if (cachedPickersModule) return Promise.resolve(cachedPickersModule)
  if (!pendingPickersPromise) {
    const loader = typeof __dshLoadChunk === 'function' ? __dshLoadChunk : null
    if (!loader) {
      return Promise.reject(new Error(`omnimux: lazy chunk loader unavailable for ${PICKERS_SPEC}`))
    }
    pendingPickersPromise = Promise.resolve()
      .then(() => loader(PICKERS_SPEC))
      .then((mod) => {
        cachedPickersModule = mod
        return mod
      })
      .catch((err) => {
        pendingPickersPromise = null
        throw err
      })
  }
  return pendingPickersPromise
}

export function makeLazyPickersView(exportName) {
  return function LazyPickersView(props) {
    const [mod, setMod] = useState(() => cachedPickersModule)
    useEffect(() => {
      if (mod) return undefined
      let cancelled = false
      loadPickersChunk()
        .then((loaded) => { if (!cancelled) setMod(loaded) })
        .catch(() => {})
      return () => { cancelled = true }
    }, [mod])
    const Comp = mod?.[exportName]
    return Comp ? createElement(Comp, props) : null
  }
}
