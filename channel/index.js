/**
 * The chat-backend registry.
 *
 * `config.channel` names both the backend and the Cordis service it probes, so
 * adding a backend is: put `channel/<id>.js` next to this file, export `probe`
 * and `create`, and add one entry here. Nothing else in the plugin should know a
 * backend by name.
 *
 * See `channel/contract.js` for the shape a backend must satisfy.
 */
import { createDshImChannel, probeDshIm } from './dsh-im.js'

/** @type {Readonly<Record<string, {probe: Function, create: Function}>>} */
export const BACKENDS = Object.freeze({
  dshIm: Object.freeze({ probe: probeDshIm, create: createDshImChannel }),
})

/**
 * The backend for one `channel` config value, or `null` when this build does not
 * know it (an unknown value must degrade to "no delivery", never to a crash).
 * @param {string} [name]
 */
export function backendFor(name) {
  if (typeof name !== 'string' || name === '') return null
  return Object.hasOwn(BACKENDS, name) ? BACKENDS[name] : null
}