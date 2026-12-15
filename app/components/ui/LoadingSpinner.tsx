import { tokens } from '@/lib/design-tokens'
import { t } from '@/lib/i18n'

interface LoadingSpinnerProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'
  color?: string
  className?: string
  style?: React.CSSProperties
}

const sizeMap = {
  xs: 12,
  sm: 16,
  md: 24,
  lg: 32,
  xl: 48,
}

const strokeWidthMap = {
  xs: 2,
  sm: 2.5,
  md: 3,
  lg: 3.5,
  xl: 4,
}

/**
 * 统一的加载指示器组件
 * 支持多种尺寸和自定义颜色
 */
export function LoadingSpinner({ size = 'md', color, className, style }: LoadingSpinnerProps) {
  const dimension = sizeMap[size]
  const strokeWidth = strokeWidthMap[size]
  const radius = (dimension - strokeWidth) / 2
  const circumference = 2 * Math.PI * radius

  return (
    <svg
      width={dimension}
      height={dimension}
      viewBox={`0 0 ${dimension} ${dimension}`}
      fill="none"
      role="status"
      aria-label={t('loadingSpinnerDefault')}
      className={className}
      style={{
        animation: 'spinner-rotate 1s linear infinite',
        ...style,
      }}
    >
      {/* 背景圆 */}
      <circle
        cx={dimension / 2}
        cy={dimension / 2}
        r={radius}
        stroke={color || tokens.colors.border.primary}
        strokeWidth={strokeWidth}
        opacity={0.25}
      />
      {/* 旋转的弧 */}
      <circle
        cx={dimension / 2}
        cy={dimension / 2}
        r={radius}
        stroke={color || tokens.colors.accent.primary}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * 0.75}
        style={{
          transformOrigin: 'center',
        }}
      />
      <style>{`
        @keyframes spinner-rotate {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
    </svg>
  )
}

/**
 * 按钮内置加载指示器
 */
export function ButtonSpinner({ size = 'sm' }: { size?: 'xs' | 'sm' | 'md' }) {
  return <LoadingSpinner size={size} color="currentColor" />
}

export default LoadingSpinner
