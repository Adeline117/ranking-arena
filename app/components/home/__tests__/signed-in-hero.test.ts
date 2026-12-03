import { readFileSync } from 'fs'
import { join } from 'path'
import { AUTH_STORAGE_KEY } from '@/lib/auth/session-operation'
import {
  SIGNED_IN_ATTRIBUTE,
  SIGNED_IN_HERO_BOOTSTRAP_SCRIPT,
  applySignedInHero,
} from '../signed-in-hero'

const root = document.documentElement
const runBootstrap = () => new Function(SIGNED_IN_HERO_BOOTSTRAP_SCRIPT)()
const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8')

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

  it('reads the same storage key the auth client writes', () => {
    expect(SIGNED_IN_HERO_BOOTSTRAP_SCRIPT).toContain(JSON.stringify(AUTH_STORAGE_KEY))
  })

  it('is wired without a server-side auth read: inline hint + CSS rule, hero stays static', () => {
    const page = read('app/page.tsx')
    expect(page).toContain('SIGNED_IN_HERO_BOOTSTRAP_SCRIPT')
    expect(page.indexOf('SIGNED_IN_HERO_BOOTSTRAP_SCRIPT }}')).toBeLessThan(
      page.indexOf('id="ssr-hero-shell"')
    )
    expect(read('app/globals.css')).toContain(`html[${SIGNED_IN_ATTRIBUTE}] #ssr-hero-shell`)
    const hero = read('app/components/home/HomeHeroSSR.tsx')
    expect(hero).not.toMatch(/from 'next\/headers'/)
    expect(hero).not.toMatch(/^'use client'/m)
    expect(page).not.toMatch(/from 'next\/headers'/)
  })
})
