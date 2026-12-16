import { z } from 'zod'

/**
 * Result of the check_dm_permission RPC (jsonb). Every branch of the SQL
 * function returns `allowed`; `reason` is NULL on the capped-but-allowed path.
 */
const dmPermissionSchema = z.object({
  allowed: z.boolean(),
  reason: z.string().nullish(),
  is_mutual: z.boolean().nullish(),
  sent_count: z.number().int().nonnegative().nullish(),
})

export type DmPermission = z.infer<typeof dmPermissionSchema>

/** Parsed permission, or null when the RPC returned anything else (fail closed). */
export function parseDmPermission(value: unknown): DmPermission | null {
  const parsed = dmPermissionSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
