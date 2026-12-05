import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..', '..')
const DEFINITION = /DISCOVERABLE_GROUP_VISIBILITIES\s*=\s*\[/

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__' || name.startsWith('.')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sourceFiles(path, out)
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path)
  }
  return out
}

describe('discoverable group visibilities', () => {
  it('are defined once, in lib/groups/discoverable.ts', () => {
    const definers = [...sourceFiles(join(ROOT, 'app')), ...sourceFiles(join(ROOT, 'lib'))]
      .filter((file) => DEFINITION.test(readFileSync(file, 'utf8')))
      .map((file) => file.slice(ROOT.length + 1))
    expect(definers).toEqual(['lib/groups/discoverable.ts'])
  })
})
