import { isExpiredLocalGrant, profileGrantsPro } from '../local-grant-expiry'

const NOW = Date.parse('2026-12-13T00:00:00Z')
const PAST = '2026-12-01T00:00:00Z'
const FUTURE = '2027-01-01T00:00:00Z'

describe('isExpiredLocalGrant', () => {
  it('is true for a labelled grant whose period has ended', () => {
    expect(isExpiredLocalGrant({ plan: 'referral_grant', current_period_end: PAST }, NOW)).toBe(
      true
    )
  })

  it('is true for a legacy unlabelled grant with no Stripe identity', () => {
    expect(isExpiredLocalGrant({ plan: null, current_period_end: PAST }, NOW)).toBe(true)
  })

  it('is false while the grant period is still running', () => {
    expect(isExpiredLocalGrant({ plan: 'referral_grant', current_period_end: FUTURE }, NOW)).toBe(
      false
    )
  })

  it('never expires a Stripe subscription, even past its period end', () => {
    expect(
      isExpiredLocalGrant(
        { plan: 'monthly', stripe_subscription_id: 'sub_1', current_period_end: PAST },
        NOW
      )
    ).toBe(false)
    // A paid row that lost its subscription id but still has a customer.
    expect(
      isExpiredLocalGrant(
        { plan: null, stripe_customer_id: 'cus_1', current_period_end: PAST },
        NOW
      )
    ).toBe(false)
  })

  it('never expires a lifetime row or a grant with no end date', () => {
    expect(isExpiredLocalGrant({ plan: 'lifetime', current_period_end: PAST }, NOW)).toBe(false)
    expect(isExpiredLocalGrant({ plan: 'referral_grant', current_period_end: null }, NOW)).toBe(
      false
    )
    expect(isExpiredLocalGrant(null, NOW)).toBe(false)
  })
})

describe('profileGrantsPro', () => {
  it('counts the profile flag when no grant has expired', () => {
    expect(profileGrantsPro({ subscription_tier: 'pro' }, { afterExpiredLocalGrant: false })).toBe(
      true
    )
    expect(profileGrantsPro({ subscription_tier: 'free' }, { afterExpiredLocalGrant: false })).toBe(
      false
    )
  })

  it('ignores the leftover profile flag after an expired grant, except for lifetime', () => {
    expect(profileGrantsPro({ subscription_tier: 'pro' }, { afterExpiredLocalGrant: true })).toBe(
      false
    )
    expect(
      profileGrantsPro(
        { subscription_tier: 'pro', pro_plan: 'lifetime' },
        { afterExpiredLocalGrant: true }
      )
    ).toBe(true)
  })
})
