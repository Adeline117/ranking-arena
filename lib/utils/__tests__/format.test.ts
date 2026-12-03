/**
 * 格式化工具测试
 */

import {
  formatNumber,
  formatPercent,
  formatCurrency,
  formatCompact,
  formatDrawdown,
  formatPercentOneDecimal,
  normalizeDrawdownMagnitude,
  truncate,
  capitalize,
} from '../format'

describe('format utilities', () => {
  describe('formatNumber', () => {
    it('应该格式化整数', () => {
      expect(formatNumber(1000)).toBe('1,000')
      expect(formatNumber(1000000)).toBe('1,000,000')
    })

    it('应该格式化小数', () => {
      const result = formatNumber(1234.56, 2)
      expect(result).toBe('1,234.56')
    })

    it('应该处理负数', () => {
      expect(formatNumber(-1000)).toBe('-1,000')
    })

    it('应该处理零', () => {
      expect(formatNumber(0)).toBe('0')
    })

    it('应该处理字符串数字', () => {
      expect(formatNumber('1234')).toBe('1,234')
    })

    it('应该处理 NaN', () => {
      expect(formatNumber(NaN)).toBe('—')
      expect(formatNumber('not a number')).toBe('—')
    })
  })

  describe('formatPercent', () => {
    it('应该格式化百分比', () => {
      expect(formatPercent(0.1234)).toBe('+12.34%')
    })

    it('应该处理负百分比', () => {
      const result = formatPercent(-0.1234)
      expect(result).toBe('-12.34%')
    })

    it('应该处理零', () => {
      expect(formatPercent(0)).toBe('0.00%')
    })

    it('应该处理 100%', () => {
      expect(formatPercent(1)).toBe('+100.00%')
    })

    it('应该支持自定义小数位数', () => {
      expect(formatPercent(0.1234, 1)).toBe('+12.3%')
    })

    it('应该支持不乘以 100 的模式', () => {
      expect(formatPercent(12.34, 2, false)).toBe('+12.34%')
    })
  })

  describe('formatCurrency', () => {
    it('应该格式化货币', () => {
      const result = formatCurrency(1234.56)
      expect(result).toBe('$1,234.56')
    })

    it('应该支持自定义货币符号', () => {
      const result = formatCurrency(1234.56, '¥')
      expect(result).toBe('¥1,234.56')
    })

    it('应该处理负数', () => {
      const result = formatCurrency(-1234.56)
      expect(result).toBe('$-1,234.56')
    })

    it('应该处理大数字', () => {
      const result = formatCurrency(1000000)
      expect(result).toBe('$1,000,000.00')
    })

    it('应该处理 NaN', () => {
      expect(formatCurrency(NaN)).toBe('—')
    })
  })

  describe('formatCompact', () => {
    it('应该格式化千位数', () => {
      expect(formatCompact(1500)).toBe('1.50K')
    })

    it('应该格式化百万位数', () => {
      expect(formatCompact(1500000)).toBe('1.50M')
    })

    it('应该格式化十亿位数', () => {
      expect(formatCompact(1500000000)).toBe('1.50B')
    })

    it('应该处理小数字', () => {
      expect(formatCompact(100)).toBe('100.00')
    })

    it('应该处理负数', () => {
      expect(formatCompact(-1500)).toBe('-1.50K')
    })

    it('应该支持自定义小数位数', () => {
      expect(formatCompact(1234, 2)).toBe('1.23K')
    })

    it('应该处理 NaN', () => {
      expect(formatCompact(NaN)).toBe('—')
    })
  })

  describe('formatPercentOneDecimal (#875 non-ROI percentage rule)', () => {
    it('always shows one decimal, including whole values', () => {
      expect(formatPercentOneDecimal(2)).toBe('2.0%')
      expect(formatPercentOneDecimal(23)).toBe('23.0%')
      expect(formatPercentOneDecimal(64)).toBe('64.0%')
      expect(formatPercentOneDecimal(2.1)).toBe('2.1%')
      expect(formatPercentOneDecimal(58.3)).toBe('58.3%')
      expect(formatPercentOneDecimal(58.349)).toBe('58.3%')
    })

    it('keeps a measured zero distinct from a tiny non-zero value', () => {
      expect(formatPercentOneDecimal(0)).toBe('0.0%')
      expect(formatPercentOneDecimal(-0)).toBe('0.0%')
      expect(formatPercentOneDecimal(0.0001)).toBe('<0.1%')
      expect(formatPercentOneDecimal(0.049)).toBe('<0.1%')
    })

    it('rounds at the 0.05 and 99.95 boundaries', () => {
      expect(formatPercentOneDecimal(0.05)).toBe('0.1%')
      expect(formatPercentOneDecimal(0.1)).toBe('0.1%')
      expect(formatPercentOneDecimal(99.94)).toBe('99.9%')
      expect(formatPercentOneDecimal(99.95)).toBe('100.0%')
      expect(formatPercentOneDecimal(100)).toBe('100.0%')
    })

    it('keeps the minus of a negative value and never adds a plus', () => {
      expect(formatPercentOneDecimal(-12.34)).toBe('-12.3%')
      // The tiny form bounds the magnitude and is never signed.
      expect(formatPercentOneDecimal(-0.01)).toBe('<0.1%')
      expect(formatPercentOneDecimal(12.34)).toBe('12.3%')
    })

    it('shows missing and non-finite values as unknown', () => {
      expect(formatPercentOneDecimal(null)).toBe('—')
      expect(formatPercentOneDecimal(undefined)).toBe('—')
      expect(formatPercentOneDecimal(Number.NaN)).toBe('—')
      expect(formatPercentOneDecimal(Number.POSITIVE_INFINITY)).toBe('—')
    })
  })

  describe('formatDrawdown', () => {
    it('normalizes upstream signs into a bounded comparison magnitude', () => {
      expect(normalizeDrawdownMagnitude(0)).toBe(0)
      expect(normalizeDrawdownMagnitude(-12.34)).toBe(12.34)
      expect(normalizeDrawdownMagnitude(100)).toBe(100)
      expect(normalizeDrawdownMagnitude(null)).toBeNull()
      expect(normalizeDrawdownMagnitude(Number.NaN)).toBeNull()
      expect(normalizeDrawdownMagnitude(Number.POSITIVE_INFINITY)).toBeNull()
      expect(normalizeDrawdownMagnitude(-100.001)).toBeNull()
    })

    it('distinguishes measured zero, tiny non-zero risk, and unknown values', () => {
      expect(formatDrawdown(0)).toBe('0.0%')
      expect(formatDrawdown(-0)).toBe('0.0%')
      // #875: the tiny form is a bound on the magnitude and is the one
      // non-zero drawdown written without a minus.
      expect(formatDrawdown(0.001)).toBe('< 0.1%')
      expect(formatDrawdown(-0.049)).toBe('< 0.1%')
      // 0.05 and above round to a displayable 0.1.
      expect(formatDrawdown(0.05)).toBe('-0.1%')
      expect(formatDrawdown(-0.099)).toBe('-0.1%')
      expect(formatDrawdown(null)).toBe('—')
      expect(formatDrawdown(undefined)).toBe('—')
      expect(formatDrawdown(Number.NaN)).toBe('—')
      expect(formatDrawdown(Number.POSITIVE_INFINITY)).toBe('—')
    })

    it('normalizes signs, rounds once, and rejects impossible magnitudes', () => {
      expect(formatDrawdown(0.1)).toBe('-0.1%')
      expect(formatDrawdown(12.34)).toBe('-12.3%')
      expect(formatDrawdown(-12.34)).toBe('-12.3%')
      expect(formatDrawdown(100)).toBe('-100.0%')
      expect(formatDrawdown(100.001)).toBe('—')
      expect(formatDrawdown(-100.001)).toBe('—')
    })
  })

  describe('truncate', () => {
    it('应该截断超长文本', () => {
      expect(truncate('Hello World', 8)).toBe('Hello...')
    })

    it('应该保留短于限制的文本', () => {
      expect(truncate('Hi', 10)).toBe('Hi')
    })

    it('应该支持自定义后缀', () => {
      expect(truncate('Hello World', 8, '…')).toBe('Hello W…')
    })

    it('应该处理空字符串', () => {
      expect(truncate('', 10)).toBe('')
    })

    it('应该处理 null 和 undefined', () => {
      expect(truncate(null as unknown as string, 10)).toBe('')
      expect(truncate(undefined as unknown as string, 10)).toBe('')
    })
  })

  describe('capitalize', () => {
    it('应该首字母大写', () => {
      expect(capitalize('hello')).toBe('Hello')
    })

    it('应该处理全大写', () => {
      expect(capitalize('HELLO')).toBe('Hello')
    })

    it('应该处理单字符', () => {
      expect(capitalize('h')).toBe('H')
    })

    it('应该处理空字符串', () => {
      expect(capitalize('')).toBe('')
    })
  })
})
