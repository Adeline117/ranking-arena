#!/usr/bin/env node

/**
 * Archive the zero-reference legacy tables before they are dropped (#735).
 *
 *   BACKUP_PASSPHRASE=… DATABASE_URL=… node scripts/maintenance/archive-legacy-tables.mjs export --out <dir>
 *   BACKUP_PASSPHRASE=… node scripts/maintenance/archive-legacy-tables.mjs verify --manifest <dir>/manifest.json
 *   R2_ACCOUNT_ID=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… BACKUP_R2_BUCKET=arena-backups-private \
 *     node scripts/maintenance/archive-legacy-tables.mjs upload --manifest <dir>/manifest.json
 *   (same R2 env) node scripts/maintenance/archive-legacy-tables.mjs verify-remote --manifest <dir>/manifest.json
 *
 * export: one `pg_dump --format=custom` per relation (schema + data; the
 *   partitioned trader_position_history with its tph_* children through
 *   --table-and-children), streamed through AES-256-GCM (the critical-tier
 *   format: plaintext never touches disk), then each file is decrypted again
 *   and read by `pg_restore --list` to prove the GCM tag and the TABLE DATA
 *   entry, and its sha256 goes into manifest.json together with the catalog
 *   facts (relkind, estimated rows, bytes) read in the same session.
 * verify: re-runs the local decrypt + pg_restore --list proof and the sha256.
 * upload: only to the private bucket arena-backups-private (the public CDN
 *   bucket and any anonymously readable bucket are refused before any byte is
 *   sent), under legacy-table-archive/<stamp>/, then streams every object back
 *   and compares its sha256 with the manifest. The manifest is uploaded last.
 * verify-remote: the same read-back comparison, on its own.
 *
 * DATABASE_URL must be a session connection (port 5432). Needs pg_dump and
 * pg_restore 17 (PG_BIN=/opt/homebrew/opt/postgresql@17/bin) and free local
 * disk of about half the relations' size (custom format is compressed); the
 * export refuses when the output directory has less than the total relation
 * size free.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import {
  decryptFileToStream,
  encryptStreamToFile,
  assertPassphrase,
} from './backup-critical-tier.mjs'
import { preparePostgresConnection } from './backup-restore-contract.mjs'
import { cleanPostgresConnectionEnv, libpqEnvFromConnectionUrl } from './postgres-cli-env.mjs'

export const ARCHIVE_CONTRACT = 'arena.legacy-table-archive@1'
export const ARCHIVE_BUCKET = 'arena-backups-private'
export const ARCHIVE_PREFIX = 'legacy-table-archive'

/**
 * Relations archived (and later dropped by the #735 migration). `children`
 * dumps a partitioned table with its partitions; materialized views are
 * archived for their definition (their rows are derived).
 */
export const LEGACY_ARCHIVE_RELATIONS = Object.freeze([
  { name: 'public.trader_position_history', kind: 'p', children: true, data: true },
  { name: 'public.mv_token_trader_daily_90d', kind: 'm', children: false, data: false },
  { name: 'public.mv_popular_tokens_90d', kind: 'm', children: false, data: false },
  { name: 'public.rank_history', kind: 'r', children: false, data: true },
  { name: 'public.leaderboard_snapshots', kind: 'r', children: false, data: true },
  { name: 'public.leaderboard_history', kind: 'r', children: false, data: true },
  { name: 'public.refresh_jobs', kind: 'r', children: false, data: true },
  { name: 'public.score_backtest_snapshots', kind: 'r', children: false, data: true },
])

export function dumpFileName(relation) {
  return `${relation.name.replace('.', '__')}.dump.enc`
}

export function buildPgDumpArgs(relation) {
  return [
    '--format=custom',
    '--compress=6',
    '--no-owner',
    '--no-privileges',
    relation.children ? `--table-and-children=${relation.name}` : `--table=${relation.name}`,
  ]
}

/** `pg_restore --list` "TABLE DATA <schema> <table>" entries. */
export function tableDataEntries(listing) {
  const entries = new Set()
  for (const line of listing.split('\n')) {
    const match = /^\d+; \d+ \d+ TABLE DATA (\S+) (\S+) /.exec(line)
    if (match) entries.add(`${match[1]}.${match[2]}`)
  }
  return entries
}

/**
 * A dump proves its relation when the listing has its TABLE DATA (tables), or
 * at least one child partition's TABLE DATA (partitioned parent), or its
 * MATERIALIZED VIEW definition (views archived without data).
 */
export function assertDumpCovers(relation, listing, childNames = []) {
  const [schema, table] = relation.name.split('.')
  const data = tableDataEntries(listing)
  if (relation.kind === 'm') {
    if (!new RegExp(`MATERIALIZED VIEW ${schema} ${table} `).test(listing)) {
      throw new Error(`${relation.name}: dump has no materialized view definition`)
    }
    return
  }
  if (relation.kind === 'p') {
    const missing = childNames.filter((child) => !data.has(child))
    if (childNames.length === 0 || missing.length > 0) {
      throw new Error(
        `${relation.name}: dump misses partition data ${missing.join(', ') || '(none listed)'}`
      )
    }
    return
  }
  if (!data.has(relation.name)) throw new Error(`${relation.name}: dump has no TABLE DATA entry`)
}

export function assertArchiveBucket(env) {
  const bucket = String(env.BACKUP_R2_BUCKET ?? '').trim()
  if (bucket !== ARCHIVE_BUCKET) {
    throw new Error(
      `legacy table archives go only to ${ARCHIVE_BUCKET} (BACKUP_R2_BUCKET=${bucket || 'unset'})`
    )
  }
  const cdn = String(env.R2_BUCKET ?? '').trim()
  if (cdn && cdn === bucket)
    throw new Error('BACKUP_R2_BUCKET must differ from the public CDN bucket')
  return bucket
}

function pgBinary(name) {
  return process.env.PG_BIN ? join(process.env.PG_BIN, name) : name
}

function waitForExit(child, label) {
  return new Promise((resolveExit, rejectExit) => {
    let stderr = ''
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000)
    })
    child.once('error', rejectExit)
    child.once('close', (code) => {
      if (code === 0) resolveExit()
      else rejectExit(new Error(`${label} exited with ${code}: ${stderr.trim()}`))
    })
  })
}

async function sha256Stream(stream) {
  const hash = createHash('sha256')
  await pipeline(stream, hash)
  return hash.digest('hex')
}

export const sha256File = (path) => sha256Stream(createReadStream(path))

/** Decrypt to the end (authenticates the GCM tag) while pg_restore --list reads the TOC. */
export async function listEncryptedDump(path, passphrase) {
  const restore = spawn(pgBinary('pg_restore'), ['--list'], { stdio: ['pipe', 'pipe', 'pipe'] })
  let listing = ''
  restore.stdout.on('data', (chunk) => {
    listing += chunk
  })
  const exited = waitForExit(restore, 'pg_restore --list')
  let readerGone = false
  restore.stdin.on('error', () => {
    readerGone = true
  })
  restore.stdin.on('close', () => {
    readerGone = true
  })
  const forward = new Writable({
    write(chunk, _encoding, callback) {
      if (readerGone || restore.stdin.destroyed) return callback()
      restore.stdin.write(chunk, () => callback())
    },
    final(callback) {
      if (!readerGone && !restore.stdin.destroyed) restore.stdin.end()
      callback()
    },
  })
  await decryptFileToStream(path, forward, passphrase)
  await exited
  return listing
}

const CATALOG_SQL = `SELECT c.oid::regclass::text AS name, c.relkind::text AS kind,
       c.reltuples::bigint AS estimated_rows,
       pg_catalog.pg_total_relation_size(c.oid) +
         COALESCE((SELECT pg_catalog.sum(pg_catalog.pg_total_relation_size(i.inhrelid))
                     FROM pg_catalog.pg_inherits AS i WHERE i.inhparent = c.oid), 0) AS bytes,
       COALESCE((SELECT pg_catalog.array_agg(i.inhrelid::regclass::text ORDER BY 1)
                   FROM pg_catalog.pg_inherits AS i WHERE i.inhparent = c.oid), '{}') AS children
  FROM pg_catalog.pg_class AS c
 WHERE c.oid = pg_catalog.to_regclass($1)`

async function readCatalog(databaseUrl) {
  const { default: pg } = await import('pg')
  const client = new pg.Client({
    connectionString: databaseUrl,
    application_name: 'archive-legacy-tables',
  })
  await client.connect()
  try {
    await client.query(`SET default_transaction_read_only = on`)
    await client.query(`SET statement_timeout = '30s'`)
    const facts = []
    for (const relation of LEGACY_ARCHIVE_RELATIONS) {
      const { rows } = await client.query(CATALOG_SQL, [relation.name])
      if (rows.length === 0) throw new Error(`${relation.name} does not exist`)
      const row = rows[0]
      if (row.kind !== relation.kind) {
        throw new Error(`${relation.name} is relkind ${row.kind}, expected ${relation.kind}`)
      }
      facts.push({
        ...relation,
        estimated_rows: Number(row.estimated_rows),
        bytes: Number(row.bytes),
        children: relation.children ? row.children.map((child) => child.replace(/^"|"$/g, '')) : [],
      })
    }
    return facts
  } finally {
    await client.end()
  }
}

function dumpEnv(databaseUrl) {
  const { connectionUrl, password } = preparePostgresConnection(databaseUrl, 'DATABASE_URL')
  const env = cleanPostgresConnectionEnv(process.env, {
    ...libpqEnvFromConnectionUrl(connectionUrl, 'DATABASE_URL'),
    ...(password === undefined ? {} : { PGPASSWORD: password }),
  })
  for (const name of ['DATABASE_URL', 'BACKUP_PASSPHRASE', 'R2_SECRET_ACCESS_KEY']) delete env[name]
  // Bound the dump's own statements; a dump of a frozen table takes no write lock.
  env.PGOPTIONS =
    '-c statement_timeout=0 -c lock_timeout=10s -c idle_in_transaction_session_timeout=0'
  return env
}

function qualifiedChildName(child) {
  return child.includes('.') ? child : `public.${child}`
}

export async function runExport({ databaseUrl, passphrase, outDir, now = new Date() }) {
  assertPassphrase(passphrase)
  if (!databaseUrl) throw new Error('DATABASE_URL is required (session connection, port 5432)')
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  const manifestPath = join(outDir, 'manifest.json')
  if (existsSync(manifestPath)) throw new Error(`refusing to overwrite ${manifestPath}`)

  const facts = await readCatalog(databaseUrl)
  const totalBytes = facts.reduce((sum, relation) => sum + relation.bytes, 0)
  const free = statfsSync(outDir)
  const freeBytes = Number(free.bavail) * Number(free.bsize)
  if (freeBytes < totalBytes) {
    throw new Error(
      `need ${totalBytes} bytes free in ${outDir} (relations' on-disk size), have ${freeBytes}`
    )
  }

  const env = dumpEnv(databaseUrl)
  const files = []
  for (const relation of facts) {
    const finalPath = join(outDir, dumpFileName(relation))
    const partialPath = `${finalPath}.partial`
    if (existsSync(finalPath)) throw new Error(`refusing to overwrite ${finalPath}`)
    const dump = spawn(pgBinary('pg_dump'), buildPgDumpArgs(relation), {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const exited = waitForExit(dump, `pg_dump ${relation.name}`)
    try {
      await Promise.all([encryptStreamToFile(dump.stdout, partialPath, passphrase), exited])
      const listing = await listEncryptedDump(partialPath, passphrase)
      assertDumpCovers(relation, listing, relation.children.map(qualifiedChildName))
      renameSync(partialPath, finalPath)
    } catch (error) {
      dump.kill('SIGKILL')
      if (existsSync(partialPath)) unlinkSync(partialPath)
      throw error
    }
    const entry = {
      relation: relation.name,
      relkind: relation.kind,
      children: relation.children,
      estimated_rows: relation.estimated_rows,
      relation_bytes: relation.bytes,
      file: basename(finalPath),
      file_bytes: statSync(finalPath).size,
      sha256: await sha256File(finalPath),
    }
    files.push(entry)
    console.log(`[archive] ${relation.name}: ${entry.file_bytes} bytes, sha256 ${entry.sha256}`)
  }

  const manifest = {
    contract: ARCHIVE_CONTRACT,
    created_at: now.toISOString(),
    stamp: now
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d+Z$/, 'Z'),
    encryption: 'AES-256-GCM, scrypt key (scripts/maintenance/backup-critical-tier.mjs format)',
    files,
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
  return {
    manifest: manifestPath,
    files: files.length,
    bytes: files.reduce((s, f) => s + f.file_bytes, 0),
  }
}

export function readManifest(manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest.contract !== ARCHIVE_CONTRACT) throw new Error('not a legacy table archive manifest')
  const expected = LEGACY_ARCHIVE_RELATIONS.map((relation) => relation.name).sort()
  const present = manifest.files.map((file) => file.relation).sort()
  if (JSON.stringify(expected) !== JSON.stringify(present)) {
    throw new Error(`manifest does not cover exactly the archived relations: ${present.join(', ')}`)
  }
  return manifest
}

export async function runVerify({ manifestPath, passphrase }) {
  assertPassphrase(passphrase)
  const manifest = readManifest(manifestPath)
  const dir = dirname(manifestPath)
  for (const file of manifest.files) {
    const path = join(dir, file.file)
    const digest = await sha256File(path)
    if (digest !== file.sha256)
      throw new Error(`${file.file}: sha256 ${digest} != manifest ${file.sha256}`)
    const relation = LEGACY_ARCHIVE_RELATIONS.find((entry) => entry.name === file.relation)
    assertDumpCovers(
      relation,
      await listEncryptedDump(path, passphrase),
      file.children.map(qualifiedChildName)
    )
  }
  return { verified: manifest.files.length }
}

export function objectKey(manifest, fileName) {
  return `${ARCHIVE_PREFIX}/${manifest.stamp}/${fileName}`
}

async function r2Client(env) {
  const { S3Client } = await import('@aws-sdk/client-s3')
  return new S3Client({
    region: 'auto',
    endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY },
  })
}

async function remoteSha256(client, bucket, key) {
  const { GetObjectCommand } = await import('@aws-sdk/client-s3')
  const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
  return sha256Stream(object.Body)
}

export async function runVerifyRemote({ manifestPath, env = process.env, client }) {
  const bucket = assertArchiveBucket(env)
  const manifest = readManifest(manifestPath)
  const s3 = client ?? (await r2Client(env))
  for (const file of manifest.files) {
    const digest = await remoteSha256(s3, bucket, objectKey(manifest, file.file))
    if (digest !== file.sha256) {
      throw new Error(`remote ${file.file}: sha256 ${digest} != manifest ${file.sha256}`)
    }
  }
  return { bucket, prefix: `${ARCHIVE_PREFIX}/${manifest.stamp}/`, verified: manifest.files.length }
}

export async function runUpload({ manifestPath, env = process.env }) {
  const bucket = assertArchiveBucket(env)
  const manifest = readManifest(manifestPath)
  const dir = dirname(manifestPath)
  const s3 = await r2Client(env)
  const { assertBackupBucketNotPublic } = await import('./backup-to-r2.mjs')
  await assertBackupBucketNotPublic({ client: s3, bucket, publicUrl: env.R2_PUBLIC_URL })
  const { Upload } = await import('@aws-sdk/lib-storage')
  const { HeadObjectCommand } = await import('@aws-sdk/client-s3')
  for (const file of manifest.files) {
    const path = join(dir, file.file)
    const local = await sha256File(path)
    if (local !== file.sha256) throw new Error(`${file.file}: local sha256 changed since export`)
    const key = objectKey(manifest, file.file)
    let exists = false
    try {
      await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
      exists = true
    } catch (error) {
      if (error?.$metadata?.httpStatusCode !== 404 && error?.name !== 'NotFound') throw error
    }
    if (exists) throw new Error(`refusing to overwrite s3://${bucket}/${key}`)
    await new Upload({
      client: s3,
      params: {
        Bucket: bucket,
        Key: key,
        Body: createReadStream(path),
        ContentType: 'application/octet-stream',
        ContentLength: file.file_bytes,
        Metadata: { sha256: file.sha256, contract: ARCHIVE_CONTRACT, relation: file.relation },
      },
      queueSize: 4,
      partSize: 64 * 1024 * 1024,
      leavePartsOnError: false,
    }).done()
    console.log(`[archive] uploaded ${key}`)
  }
  const verified = await runVerifyRemote({ manifestPath, env, client: s3 })
  const { PutObjectCommand } = await import('@aws-sdk/client-s3')
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey(manifest, 'manifest.json'),
      Body: readFileSync(manifestPath),
      ContentType: 'application/json',
    })
  )
  return verified
}

function option(rest, flag) {
  const index = rest.indexOf(flag)
  if (index === -1 || !rest[index + 1]) throw new Error(`${flag} <value> is required`)
  return resolve(rest[index + 1])
}

async function main(argv) {
  const [command, ...rest] = argv
  let result
  if (command === 'export') {
    result = await runExport({
      databaseUrl: process.env.DATABASE_URL,
      passphrase: process.env.BACKUP_PASSPHRASE,
      outDir: option(rest, '--out'),
    })
  } else if (command === 'verify') {
    result = await runVerify({
      manifestPath: option(rest, '--manifest'),
      passphrase: process.env.BACKUP_PASSPHRASE,
    })
  } else if (command === 'upload') {
    result = await runUpload({ manifestPath: option(rest, '--manifest') })
  } else if (command === 'verify-remote') {
    result = await runVerifyRemote({ manifestPath: option(rest, '--manifest') })
  } else {
    throw new Error(
      'usage: export --out <dir> | verify --manifest <file> | upload --manifest <file> | verify-remote --manifest <file>'
    )
  }
  console.log(JSON.stringify(result, null, 2))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`legacy table archive failed: ${error.message}`)
    process.exit(1)
  })
}
