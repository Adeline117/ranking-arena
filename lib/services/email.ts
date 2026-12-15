/**
 * Email Service using Resend
 *
 * Sends transactional emails (trader alerts, weekly digests).
 * Gracefully degrades if RESEND_API_KEY is not configured.
 */

import { Resend } from 'resend'
import { createLogger } from '@/lib/utils/logger'

const logger = createLogger('email-service')

let resendInstance: Resend | null = null

function getResend(): Resend | null {
  if (!process.env.RESEND_API_KEY) {
    return null
  }
  if (!resendInstance) {
    resendInstance = new Resend(process.env.RESEND_API_KEY)
  }
  return resendInstance
}

const FROM_EMAIL = process.env.RESEND_FROM_EMAIL || 'Arena <noreply@arenafi.org>'

export async function sendEmail(options: {
  to: string
  subject: string
  html: string
  /** Provider-level retry deduplication; Resend retains keys for 24 hours. */
  idempotencyKey?: string
}): Promise<boolean> {
  // Strategy 1: Resend (primary)
  const resend = getResend()
  if (resend) {
    try {
      await resend.emails.send(
        {
          from: FROM_EMAIL,
          to: options.to,
          subject: options.subject,
          html: options.html,
        },
        options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined
      )
      logger.info('Email sent via Resend', { to: options.to, subject: options.subject })
      return true
    } catch (error) {
      logger.error('Resend send failed', { error, to: options.to })
      return false
    }
  }

  // No provider configured — log content so nothing is silently lost
  logger.warn(`[EMAIL NOT SENT] No provider. To: ${options.to} | Subject: ${options.subject}`)
  logger.info(
    `[EMAIL CONTENT] ${options.html
      .replace(/<[^>]*>/g, ' ')
      .replace(/\\s+/g, ' ')
      .slice(0, 300)}...`
  )
  return false
}
