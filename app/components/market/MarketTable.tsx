'use client'

import { useState, useMemo, useRef, useEffect, useCallback, memo, CSSProperties } from 'react'
import { tokens } from '@/lib/design-tokens'
import { useLanguage } from '@/app/components/Providers/LanguageProvider'

export interface Column<T> {
  key: string
  label: string
  sortable?: boolean
  align?: 'left' | 'right' | 'center'
  width?: string
  render?: (row: T, index: number) => React.ReactNode
  getValue?: (row: T) => number | string | null
}

interface MarketTableProps<T> {
  columns: Column<T>[]
  data: T[]
  loading?: boolean
  defaultSortKey?: string
  defaultSortDir?: 'asc' | 'desc'
  rowKey: (row: T) => string
  onRowClick?: (row: T) => void
  /**
   * 表格最小宽度(px)。容器比它窄时外层横向滚动并显示右侧渐隐提示,
   * 而不是把固定布局的列压扁、裁掉价格/涨跌列(#823)。
   */
  minWidth?: number
  /** 窄屏:单元格左右内边距收到 8px,给三列留出完整显示空间(#875)。 */
  dense?: boolean
}

function MarketTableInner<T>({
  columns,
  data,
  loading,
  defaultSortKey,
  defaultSortDir = 'desc',
  rowKey,
  onRowClick,
  minWidth,
  dense = false,
}: MarketTableProps<T>) {
  const { t } = useLanguage()
  const [sortKey, setSortKey] = useState(defaultSortKey || '')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(defaultSortDir)

  const sorted = useMemo(() => {
    if (!sortKey) return data
    const col = columns.find((c) => c.key === sortKey)
    if (!col) return data
    const getValue = col.getValue || ((row: T) => (row as Record<string, unknown>)[sortKey])
    return [...data].sort((a, b) => {
      const va = getValue(a)
      const vb = getValue(b)
      if (va == null && vb == null) return 0
      if (va == null) return 1
      if (vb == null) return -1
      const cmp =
        typeof va === 'number' && typeof vb === 'number'
          ? va - vb
          : String(va).localeCompare(String(vb))
      return sortDir === 'asc' ? cmp : -cmp
    })
  }, [data, sortKey, sortDir, columns])

  // 横向可滚动时在右缘显示渐隐提示,滚到底后隐藏(#823)。
  const scrollRef = useRef<HTMLDivElement>(null)
  const [canScrollRight, setCanScrollRight] = useState(false)
  const updateScrollHint = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
  }, [])
  useEffect(() => {
    if (!minWidth) return
    updateScrollHint()
    window.addEventListener('resize', updateScrollHint)
    return () => window.removeEventListener('resize', updateScrollHint)
  }, [minWidth, updateScrollHint, sorted.length])

  const handleSort = (key: string) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDir('desc')
    }
  }

  const headerStyle: CSSProperties = {
    position: 'sticky',
    top: 0,
    zIndex: 2,
    background: tokens.colors.bg.secondary,
    borderBottom: `1px solid ${tokens.colors.border.primary}`,
  }

  const cellPadding = `${tokens.spacing[2]} ${dense ? tokens.spacing[2] : tokens.spacing[3]}`

  const thStyle = (col: Column<T>): CSSProperties => ({
    padding: cellPadding,
    textAlign: col.align || 'right',
    fontSize: tokens.typography.fontSize.xs,
    fontWeight: tokens.typography.fontWeight.medium,
    color: tokens.colors.text.secondary,
    cursor: col.sortable ? 'pointer' : 'default',
    userSelect: 'none',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    width: col.width,
  })

  if (loading) {
    return (
      <div
        style={{
          padding: tokens.spacing[8],
          textAlign: 'center',
          color: tokens.colors.text.secondary,
        }}
      >
        <div className="skeleton" style={{ height: 400, borderRadius: tokens.radius.md }} />
      </div>
    )
  }

  return (
    <div
      style={{
        borderRadius: tokens.radius.lg,
        border: `1px solid ${tokens.colors.border.primary}`,
        background: tokens.colors.bg.secondary,
        overflow: 'hidden',
        maxWidth: '100%',
        position: 'relative',
      }}
    >
      {minWidth && canScrollRight && (
        <div
          aria-hidden="true"
          data-testid="market-table-scroll-hint"
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            width: 28,
            zIndex: 3,
            pointerEvents: 'none',
            background: `linear-gradient(to right, transparent, ${tokens.colors.bg.secondary})`,
          }}
        />
      )}
      <div
        ref={scrollRef}
        onScroll={minWidth ? updateScrollHint : undefined}
        style={{ overflowX: 'auto', maxWidth: '100%' }}
      >
        <table
          // market-table: 退出全局手机端 table{display:block} 规则,见 globals.css(#875)。
          className="market-table"
          style={{
            width: '100%',
            minWidth,
            borderCollapse: 'collapse',
            fontSize: tokens.typography.fontSize.sm,
            tableLayout: 'fixed',
          }}
        >
          <thead>
            <tr style={headerStyle}>
              {columns.map((col) => (
                <th
                  key={col.key}
                  scope="col"
                  aria-sort={
                    col.sortable
                      ? sortKey === col.key
                        ? sortDir === 'asc'
                          ? 'ascending'
                          : 'descending'
                        : 'none'
                      : undefined
                  }
                  tabIndex={col.sortable ? 0 : undefined}
                  style={thStyle(col)}
                  onClick={() => col.sortable && handleSort(col.key)}
                  onKeyDown={(e) => {
                    if (col.sortable && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault()
                      handleSort(col.key)
                    }
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {col.label}
                    {col.sortable && (
                      // eslint-disable-next-line no-restricted-syntax -- off-scale by design
                      <span style={{ opacity: sortKey === col.key ? 1 : 0.3, fontSize: 10 }}>
                        {sortKey === col.key
                          ? sortDir === 'asc'
                            ? '\u25B2'
                            : '\u25BC'
                          : '\u25B2\u25BC'}
                      </span>
                    )}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length}
                  style={{
                    padding: `${tokens.spacing[10]} ${tokens.spacing[4]}`,
                    textAlign: 'center',
                    color: tokens.colors.text.tertiary,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <svg
                      width="32"
                      height="32"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      style={{ opacity: 0.4 }}
                    >
                      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                      <line x1="3" y1="9" x2="21" y2="9" />
                      <line x1="9" y1="21" x2="9" y2="9" />
                    </svg>
                    <span style={{ fontSize: 13 }}>{t('noDataGeneric')}</span>
                  </div>
                </td>
              </tr>
            ) : (
              sorted.map((row, i) => (
                <tr
                  key={rowKey(row)}
                  onClick={() => onRowClick?.(row)}
                  style={{
                    background: i % 2 === 0 ? 'transparent' : tokens.colors.bg.tertiary,
                    cursor: onRowClick ? 'pointer' : 'default',
                    transition: tokens.transition.fast,
                  }}
                  onMouseEnter={(e) => {
                    ;(e.currentTarget as HTMLElement).style.background = tokens.colors.bg.hover
                  }}
                  onMouseLeave={(e) => {
                    ;(e.currentTarget as HTMLElement).style.background =
                      i % 2 === 0 ? 'transparent' : tokens.colors.bg.tertiary
                  }}
                >
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      style={{
                        padding: cellPadding,
                        textAlign: col.align || 'right',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        borderBottom: `1px solid ${tokens.colors.border.primary}`,
                      }}
                    >
                      {col.render
                        ? col.render(row, i)
                        : (((row as Record<string, unknown>)[col.key] as React.ReactNode) ?? '—')}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

const MarketTable = memo(MarketTableInner) as typeof MarketTableInner
export default MarketTable
