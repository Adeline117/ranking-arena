#!/usr/bin/env node
// 只读：列出 arena / public 两个 schema 的表（估算行数）、视图，供后续脚本对照真实结构。
import { withReadOnly, saveOut, mdTable } from './_db.mjs'

await withReadOnly(async (q) => {
  const tables = await q(`
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
           c.reltuples::bigint AS est_rows
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('arena','public') AND c.relkind IN ('r','p','v','m')
       AND NOT c.relispartition
     ORDER BY 1, 2`)
  saveOut('00-catalog.json', tables)
  console.log(mdTable(tables))
})
