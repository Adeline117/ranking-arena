#!/usr/bin/env node
// 把阶段 3 的脚本输出汇编进诊断报告（不连数据库）。
// 读 scripts/audit/text-diagnosis.md 模板，把 {{名字}} 占位符换成由 out/*.json、out/*.md 生成的表，
// 写到 docs/audit/Arena_audit_diagnosis_v1.md。报告里的数字表都由这里生成，不手抄。
import { readFileSync, writeFileSync } from 'fs'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { mdTable } from './_db.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const J = (f) => JSON.parse(readFileSync(resolve(here, 'out', f), 'utf8'))
const M = (f) => readFileSync(resolve(here, 'out', f), 'utf8')
const s70 = J('70-diag-samples.json')
const s71 = J('71-diag-bitget-entries.json')

const item = (raw, code) =>
  (raw?.itemVoList || []).find((x) => x.showColumnCode === code)?.comparedValue
// 每个来源：原始返回里的 ROI 字段、PnL 字段、其余要展示的字段
const RAW = {
  bitget_spot: (r) => ({
    ROI: `profit_rate=${item(r, 'profit_rate')}`,
    PnL: `total_profit=${item(r, 'total_profit')}`,
    其他: `aum=${item(r, 'aum')} total_follow_profit=${item(r, 'total_follow_profit')} followCount=${r.followCount} topSymbols=${(r.topSymbols || []).length}个`,
  }),
  bitget_futures: (r) => ({
    ROI: `profit_rate=${item(r, 'profit_rate')}`,
    PnL: `total_income=${item(r, 'total_income')}`,
    其他: `max_retracement=${item(r, 'max_retracement')} winning_rate=${item(r, 'winning_rate')} total_follow_profit=${item(r, 'total_follow_profit')} portfolioId=${r.portfolioId ? '有' : '无'}`,
  }),
  htx_spot: (r) => ({
    ROI: `profitRate90=${r.profitRate90}`,
    PnL: `profit90=${r.profit90}`,
    其他: `aum=${r.aum} mdd=${r.mdd} winRate=${r.winRate} copyUserNum=${r.copyUserNum} copyProfit=${r.copyProfit} profitList非0点=${(r.profitList || []).filter((v) => Number(v) !== 0).length}/${(r.profitList || []).length}`,
  }),
  htx_futures: (r) => RAW.htx_spot(r),
  xt: (r) => ({
    ROI: `incomeRate=${r.incomeRate}`,
    PnL: `income=${r.income}`,
    其他: `winRate=${r.winRate} maxRetraction=${r.maxRetraction} tradeDays=${r.tradeDays} followerCount=${r.followerCount} followerProfit=${r.followerProfit} chart非0点=${(r.chart || []).filter((c) => Number(c.amount) !== 0).length}/${(r.chart || []).length}`,
  }),
  toobit_futures: (r) => ({
    ROI: `leaderAvgProfitRatio=${r.leaderAvgProfitRatio}`,
    PnL: `pnl=${r.pnl}`,
    其他: `leaderOrderCount=${r.leaderOrderCount} leaderProfitOrderRatio=${r.leaderProfitOrderRatio} currentFollowerCount=${r.currentFollowerCount} followTotalProfit=${r.followTotalProfit} totalLeadAmount=${r.totalLeadAmount} 日序列非0点=${(r.leaderTradeProfit || []).filter((c) => Number(c.value) !== 0).length}/${(r.leaderTradeProfit || []).length}`,
  }),
  bitunix: (r) => ({
    ROI: `roi=${r.roi}`,
    PnL: `pl=${r.pl}`,
    其他: `winCount=${r.winCount} winRate=${r.winRate} mdd=${r.mdd} aum=${Number(r.aum).toFixed(2)} currentFollow=${r.currentFollow} 日序列非0点=${(r.dailyWinRate || []).filter((c) => Number(c.amount) !== 0).length}/${(r.dailyWinRate || []).length}`,
  }),
  bybit_mt5: (r) => ({
    ROI: `roeE4=${r.roeE4}`,
    PnL: `masterPnlE8=${r.masterPnlE8}`,
    其他: `tradingDays=${r.tradingDays} aumE8=${r.aumE8} maxDrawDownE4=${r.maxDrawDownE4} winRateE4=${r.winRateE4} followersPnlE8=${r.followersPnlE8}`,
  }),
  phemex: (r) => ({
    ROI: `pnlRate90d=${r.pnlRate90d}`,
    PnL: `pnl90d=${r.pnl90d}`,
    其他: `mdd90d=${r.mdd90d} pnlRate30d=${r.pnlRate30d} pnl30d=${r.pnl30d} totalPnlRate=${r.totalPnlRate} totalPnl=${r.totalPnl} totalBalance=${Number(r.totalBalance).toFixed(2)}`,
  }),
}
function sampleTable(kind) {
  let md = ''
  for (const g of s70.groups.filter((x) => x.kind === kind)) {
    md += `**${g.source}**（登记名 ${g.registry_slug}；抓取 snapshot ${g.snapshot?.id}，${g.snapshot?.scraped_at}）\n\n`
    md += mdTable(
      g.people.map((p) => {
        const raw = p.entry
          ? RAW[g.source](p.entry.raw)
          : { ROI: '抓取里没有', PnL: '—', 其他: '—' }
        return {
          交易员: p.board.source_trader_id,
          '原始 ROI 字段': raw.ROI,
          '原始 PnL 字段': raw.PnL,
          原始返回里的其他字段: raw.其他,
          '榜单 ROI%': p.board.roi,
          '榜单 PnL': p.board.pnl,
          榜内名次: p.board.rank,
          'Arena Score': p.board.arena_score,
          主页笔数: p.stats?.total_positions ?? '—',
        }
      })
    )
    md += '\n'
  }
  return md
}
function named56() {
  const rows = []
  for (const p of s71.people.filter((x) => x.kind.startsWith('抽查名单'))) {
    for (const e of [...p.entries].sort((a, b) => a.timeframe - b.timeframe)) {
      const r = RAW.bitget_futures(e.raw)
      rows.push({
        行: p.kind,
        交易员: p.source_trader_id,
        窗口: `${e.timeframe}D`,
        抓取时间: e.scraped_at,
        '原始 ROI 字段': r.ROI,
        '原始 PnL 字段': r.PnL,
        其他: r.其他,
      })
    }
  }
  return mdTable(rows)
}
// 从 md 输出里按三级标题取一段
function section(file, startsWith) {
  const parts = M(file).split(/\n(?=### )/)
  const hit = parts.find((p) => p.startsWith('### ' + startsWith))
  if (!hit) throw new Error(`${file} 里找不到 ${startsWith}`)
  return hit.replace(/^### .*\n+/, '').trim() + '\n'
}
const body = (file) =>
  M(file)
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .join('\n') + '\n'

const T = {
  zero_samples: sampleTable('both_zero'),
  zero_raw_all: body('78-diag-zero-raw.md'),
  zero_position: mdTable(s70.position) + '\n' + mdTable(s70.position_total),
  full_match: body('77-diag-full-match.md'),
  roi_samples: sampleTable('roi_below_-100'),
  sign_samples: sampleTable('sign_mismatch'),
  named56: named56(),
  pnl_window: body('79-diag-pnl-window.md'),
  score_mdd: section('72-score-missing-inputs.md', 'A.'),
  score_sharpe: section('72-score-missing-inputs.md', 'B.'),
  score_trades: section('72-score-missing-inputs.md', 'D.'),
  score_flags: section('72-score-missing-inputs.md', 'F.'),
  score_by_source: section('72-score-missing-inputs.md', 'G.'),
  fail_state: section('73-failures-1216.md', 'A.'),
  fail_hour: section('73-failures-1216.md', 'B.'),
  fail_source: section('73-failures-1216.md', 'C.'),
  fail_around: section('73-failures-1216.md', 'E.'),
  logs_1216: '```\n' + M('74-1216-logs.txt').trim() + '\n```\n',
  backup_db:
    '```json\n' +
    JSON.stringify({ ...J('75-backup-evidence.json'), archive_command: '（省略）' }, null, 1) +
    '\n```\n',
  ledger: '```json\n' + M('76-migration-ledger.json').trim() + '\n```\n',
}
let out = readFileSync(resolve(here, 'text-diagnosis.md'), 'utf8')
out = out.replace(/\{\{(\w+)\}\}/g, (m, k) => {
  if (!(k in T)) throw new Error('未知占位符 ' + k)
  return T[k]
})
const dest = resolve(here, '../../docs/audit/Arena_audit_diagnosis_v1.md')
writeFileSync(dest, out)
console.log('写入', dest, out.split('\n').length, '行')
