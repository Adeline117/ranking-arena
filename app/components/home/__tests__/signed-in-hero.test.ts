import { AUTH_STORAGE_KEY } from '@/lib/auth/session-operation'
import {
  SIGNED_IN_ATTRIBUTE,
  SIGNED_IN_HERO_BOOTSTRAP_SCRIPT,
  applySignedInHero,
} from '../signed-in-hero'

const root = document.documentElement
const runBootstrap = () => new Function(SIGNED_IN_HERO_BOOTSTRAP_SCRIPT)()

describe('signed-in homepage hero (#847)', () => {
  beforeEach(() => {
    localStorage.clear()
    root.removeAttribute(SIGNED_IN_ATTRIBUTE)
  })

  it('leaves a signed-out visitor untouched, so the server-rendered hero never shifts', () => {
    runBootstrap()
    expect(root.hasAttribute(SIGNED_IN_ATTRIBUTE)).toBe(false)
  })

  it('marks a visitor with a stored session before the hero paints', () => {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ access_token: 'token' }))
    runBootstrap()
    expect(root.hasAttribute(SIGNED_IN_ATTRIBUTE)).toBe(true)
  })

  it.each(['not json', '{}', '{"access_token":""}', 'null'])(
    'ignores a malformed or empty stored session %p',
    (stored) => {
      localStorage.setItem(AUTH_STORAGE_KEY, stored)
      expect(runBootstrap).not.toThrow()
      expect(root.hasAttribute(SIGNED_IN_ATTRIBUTE)).toBe(false)
    }
  )

  it('follows the resolved auth state in both directions', () => {
    applySignedInHero(true)
    expect(root.hasAttribute(SIGNED_IN_ATTRIBUTE)).toBe(true)
    applySignedInHero(false)
    expect(root.hasAttribute(SIGNED_IN_ATTRIBUTE)).toBe(false)
  })
})
