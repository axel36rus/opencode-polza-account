import { createHash } from "node:crypto"
import { INTEGRATION_ID } from "./integration"

const BALANCE_URL = "https://polza.ai/api/v2/balance"
const KEY_URL = "https://polza.ai/api/v1/key"
const USERINFO_URL = "https://polza.ai/api/auth/userinfo"
const REQUEST_TIMEOUT_MS = 15_000
const CACHE_TTL_MS = 5_000

export type AccountResult = {
  connected: boolean
  source?: string
  user?: { id?: string; name?: string; email?: string }
  balance?: { amount: number; available?: number; reserved?: number; spent?: number; currency: string }
  key?: {
    label?: string
    hasLimit?: boolean
    limit?: number
    limitRemaining?: number
    limitReset?: string
    usage?: number
    usageDaily?: number
    usageWeekly?: number
    usageMonthly?: number
  }
  updatedAt?: number
  error?: string
}

type MinimalContext = {
  integration: {
    connection: {
      active(id: string): Promise<any>
      resolve(connection: any): Promise<any>
    }
  }
}

let cache: { hash: string; at: number; result: AccountResult } | undefined

function numberOrUndefined(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN
  return Number.isFinite(n) ? n : undefined
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined
}

function tokenOf(credential: any): string | undefined {
  if (!credential) return undefined
  if (credential.type === "oauth" && typeof credential.access === "string" && credential.access !== "") return credential.access
  if (credential.type === "key" && typeof credential.key === "string" && credential.key !== "") return credential.key
  return undefined
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

async function getJson(
  url: string,
  token: string,
): Promise<{ ok: boolean; status: number; json: any; error?: string }> {
  let response: Response
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    return { ok: false, status: 0, json: null, error: error instanceof Error ? error.message : String(error) }
  }
  const json: any = await response.json().catch(() => null)
  if (response.ok) return { ok: true, status: response.status, json }
  const message =
    stringOrUndefined(json?.error?.message) ?? stringOrUndefined(json?.message) ?? `HTTP ${response.status}`
  return { ok: false, status: response.status, json, error: message }
}

function explanatoryError(status: number, message: string): string {
  if (status === 401) return "Ключ Polza.ai отклонён. Переподключите аккаунт."
  if (status === 402) return "Недостаточно средств на балансе Polza.ai."
  return message
}

export async function readAccount(ctx: MinimalContext, fresh = false): Promise<AccountResult> {
  let connection: any
  try {
    connection = await ctx.integration.connection.active(INTEGRATION_ID)
  } catch (error) {
    return { connected: false, error: error instanceof Error ? error.message : String(error) }
  }
  if (!connection) return { connected: false }

  const source = stringOrUndefined(connection.method) ?? "unknown"
  let credential: any
  try {
    credential = await ctx.integration.connection.resolve(connection)
  } catch (error) {
    return { connected: true, source, error: error instanceof Error ? error.message : String(error) }
  }
  const token = tokenOf(credential)
  if (!token) {
    return { connected: true, source, error: "Активное подключение Polza.ai не содержит API-ключа." }
  }

  const hash = hashToken(token)
  const now = Date.now()
  if (!fresh && cache && cache.hash === hash && now - cache.at < CACHE_TTL_MS) return cache.result

  const [balanceRes, keyRes, userRes] = await Promise.all([
    getJson(BALANCE_URL, token),
    getJson(KEY_URL, token),
    getJson(USERINFO_URL, token),
  ])

  if (!balanceRes.ok) {
    const result: AccountResult = {
      connected: true,
      source,
      error: explanatoryError(balanceRes.status, balanceRes.error ?? "Не удалось получить баланс Polza.ai."),
      updatedAt: now,
    }
    cache = { hash, at: now, result }
    return result
  }

  const balanceJson = balanceRes.json ?? {}
  const amount = numberOrUndefined(balanceJson.amount)
  if (amount === undefined) {
    const result: AccountResult = {
      connected: true,
      source,
      error: "Polza.ai вернул баланс в неожиданном формате.",
      updatedAt: now,
    }
    cache = { hash, at: now, result }
    return result
  }

  const result: AccountResult = {
    connected: true,
    source,
    balance: {
      amount,
      currency: stringOrUndefined(balanceJson.currency) ?? "RUB",
    },
    updatedAt: now,
  }

  const available = numberOrUndefined(balanceJson.available)
  const reserved = numberOrUndefined(balanceJson.reservedAmount)
  const spent = numberOrUndefined(balanceJson.spentAmount)
  if (available !== undefined) result.balance!.available = available
  if (reserved !== undefined) result.balance!.reserved = reserved
  if (spent !== undefined) result.balance!.spent = spent

  if (userRes.ok && userRes.json && typeof userRes.json === "object") {
    const user: { id?: string; name?: string; email?: string } = {}
    const id = stringOrUndefined(userRes.json.id)
    const name = stringOrUndefined(userRes.json.name)
    const email = stringOrUndefined(userRes.json.email)
    if (id) user.id = id
    if (name) user.name = name
    if (email) user.email = email
    if (Object.keys(user).length > 0) result.user = user
  }

  if (keyRes.ok && keyRes.json && typeof keyRes.json === "object") {
    const keyJson = keyRes.json
    const key: NonNullable<AccountResult["key"]> = {}
    const label = stringOrUndefined(keyJson.label)
    if (label) key.label = label
    const limit = numberOrUndefined(keyJson.limit)
    key.hasLimit = limit !== undefined
    if (limit !== undefined) key.limit = limit
    const remaining = numberOrUndefined(keyJson.limit_remaining)
    if (remaining !== undefined) key.limitRemaining = remaining
    const reset = stringOrUndefined(keyJson.limit_reset)
    if (reset) key.limitReset = reset
    for (const [field, sourceField] of [
      ["usage", "usage"],
      ["usageDaily", "usage_daily"],
      ["usageWeekly", "usage_weekly"],
      ["usageMonthly", "usage_monthly"],
    ] as const) {
      const value = numberOrUndefined(keyJson[sourceField])
      if (value !== undefined) key[field] = value
    }
    result.key = key
  }

  cache = { hash, at: now, result }
  return result
}

export async function validateApiKey(key: string): Promise<{ ok: boolean; message?: string }> {
  const token = key.trim()
  if (token.length < 8) return { ok: false, message: "Ключ слишком короткий." }
  const balanceRes = await getJson(BALANCE_URL, token)
  if (balanceRes.ok) return { ok: true }
  if (balanceRes.status === 401) return { ok: false, message: "Polza.ai отклонил этот ключ (401)." }
  return { ok: false, message: balanceRes.error ?? "Не удалось проверить ключ Polza.ai." }
}
