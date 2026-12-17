#!/usr/bin/env node
// 把各脚本输出（out/*.md）和说明文字（text-*.md）拼成 docs/audit/Arena_audit_data_v1.md。不连数据库。
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const here = dirname(fileURLToPath(import.meta.url))
const r = (p) => readFileSync(resolve(here, p), 'utf8').trimEnd() + '\n'
const parts = [
  r('text-header.md'),
  r('out/10-stability.md'),
  r('text-2.1-notes.md'),
  r('out/20-completeness.md'),
  r('text-2.2-notes.md'),
  r('out/25-sanity.md').replace(
    '## 2.2 补充：展示行可疑值计数',
    '## 2.2 补充：展示行可疑值计数（额外加的一项）'
  ),
  r('text-2.2b-notes.md'),
  r('text-2.3.md'),
  r('out/30-claims.md').replace('## 2.3 认领相关数据量', '### 计数表'),
  r('out/40-sample.md'),
  r('text-2.4-notes.md'),
]
const outDir = resolve(here, '../../docs/audit')
mkdirSync(outDir, { recursive: true })
writeFileSync(resolve(outDir, 'Arena_audit_data_v1.md'), parts.join('\n'))
console.log('written docs/audit/Arena_audit_data_v1.md')
