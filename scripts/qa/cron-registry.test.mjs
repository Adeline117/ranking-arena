import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.cwd()

test('every cron route is registered in docs/CRON_REGISTRY.md, and nothing else is', () => {
  const routes = readdirSync(join(root, 'app/api/cron'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== '__tests__')
    .map((entry) => entry.name)
    .sort()
  const registry = readFileSync(join(root, 'docs/CRON_REGISTRY.md'), 'utf8')
  const registered = [...registry.matchAll(/^\| `([a-z0-9-]+)`\s*\|/gm)].map((m) => m[1]).sort()

  assert.deepEqual(registered, routes)
})
