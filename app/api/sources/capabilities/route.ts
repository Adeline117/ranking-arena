/**
 * GET /api/sources/capabilities
 *
 * Capability matrix for all active arena sources (spec §6: "capability
 * matrix is data, not code"). The expensive RPC is held in a short,
 * authority-versioned server data cache; public responses are no-store so a
 * withdrawn metric cannot survive through edge SWR.
 */

import { NextRequest } from 'next/server'
import { withPublic } from '@/lib/api/middleware'
import { success as apiSuccess } from '@/lib/api/response'
import { getCachedSourceCapabilities } from '@/lib/data/serving/cached-capabilities'
import { METRIC_AUTHORITY_NO_STORE_HEADERS } from '@/lib/data/serving/cache-policy'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const handler = withPublic(
    async () => {
      // A failed read is logged in getSourceCapabilities and not cached; this
      // request answers "unknown" ({}) and the next one retries the RPC.
      const capabilities = await getCachedSourceCapabilities().catch(() => ({}))
      return apiSuccess(capabilities, 200, METRIC_AUTHORITY_NO_STORE_HEADERS)
    },
    { name: 'sources-capabilities', rateLimit: 'public' }
  )
  return handler(request)
}
