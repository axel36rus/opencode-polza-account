import { Model, Provider } from "@opencode/plugin"

export const PROVIDER_ID = "polza"
export const API_BASE_URL = "https://polza.ai/api/v1"
export const MODELS_URL = `${API_BASE_URL}/models?type=chat&include_providers=true&include_capabilities=true`
export const CBR_URL = "https://www.cbr-xml-daily.ru/daily_json.js"
export const DEFAULT_USD_RUB = 81.9

const EFFORT_ID = /^[A-Za-z0-9._-]{1,32}$/

export type PolzaCapability = {
  status?: string
  values?: string[]
  verified_at?: string | null
}

export type PolzaPricing = {
  prompt_per_million?: string | number
  completion_per_million?: string | number
  input_cache_read_per_million?: string | number
  input_cache_write_per_million?: string | number
  currency?: string
}

export type PolzaModel = {
  id: string
  name?: string
  type?: string
  created?: number
  context_length?: number | null
  max_completion_tokens?: number | null
  supported_parameters?: string[]
  architecture?: {
    input_modalities?: string[]
    output_modalities?: string[]
  }
  top_provider?: {
    context_length?: number | null
    max_completion_tokens?: number | null
    pricing?: PolzaPricing
    supported_parameters?: string[]
    capabilities?: Record<string, PolzaCapability | undefined>
  }
}

function finitePositive(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}

function finiteNonNegative(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

function capabilityStatus(cap: PolzaCapability | undefined): string | undefined {
  return typeof cap?.status === "string" ? cap.status : undefined
}

function inputModalities(model: PolzaModel, params: Set<string>): string[] {
  const result = new Set<string>()
  for (const raw of model.architecture?.input_modalities ?? []) {
    const value = String(raw).toLowerCase()
    if (value === "text" || value === "image" || value === "audio" || value === "video") result.add(value)
    if (value === "file" || value === "pdf") result.add("pdf")
  }
  const caps = model.top_provider?.capabilities
  if (capabilityStatus(caps?.input_image) === "supported") result.add("image")
  if (capabilityStatus(caps?.input_pdf) === "supported" || params.has("pdf")) result.add("pdf")
  if (result.size === 0) result.add("text")
  return Array.from(result)
}

function variants(model: PolzaModel, params: Set<string>): Model.Info["variants"] {
  const caps = model.top_provider?.capabilities
  const effort = caps?.reasoning_effort
  const toggle = caps?.reasoning_toggle
  const result: { id: string; effort?: string; off?: boolean }[] = []

  if (capabilityStatus(effort) === "supported") {
    const values = Array.isArray(effort?.values) ? effort!.values! : []
    for (const value of values) {
      const id = String(value)
      if (!EFFORT_ID.test(id) || result.some((item) => item.id === id)) continue
      result.push({ id, effort: id })
    }
    if (capabilityStatus(toggle) === "supported" && !result.some((item) => item.id === "none")) {
      result.push({ id: "none", off: true })
    }
  } else if (capabilityStatus(toggle) === "supported") {
    result.push({ id: "none", off: true })
  }

  if (result.length === 0) return []
  return result.map((item) => ({
    id: Model.VariantID.make(item.id),
    body: item.off ? { reasoning: { enabled: false } } : { reasoning: { effort: item.effort } },
  })) as Model.Info["variants"]
}

function cost(model: PolzaModel, usdRub: number): Model.Info["cost"] {
  const pricing = model.top_provider?.pricing ?? {}
  const rate = usdRub > 0 ? usdRub : DEFAULT_USD_RUB
  const usd = (value: unknown) => (finiteNonNegative(value) ?? 0) / rate
  return [
    {
      input: usd(pricing.prompt_per_million),
      output: usd(pricing.completion_per_million),
      cache: {
        read: usd(pricing.input_cache_read_per_million),
        write: usd(pricing.input_cache_write_per_million),
      },
    },
  ] as unknown as Model.Info["cost"]
}

export function buildPolzaModels(raw: PolzaModel[], usdRub: number): Model.Info[] {
  const providerID = Provider.ID.make(PROVIDER_ID)
  const models: Model.Info[] = []

  for (const item of raw) {
    if (!item || typeof item.id !== "string" || item.id.trim() === "") continue
    if (item.type && item.type !== "chat") continue

    const id = item.id.trim()
    const params = new Set([...(item.supported_parameters ?? []), ...(item.top_provider?.supported_parameters ?? [])])
    const caps = item.top_provider?.capabilities
    const toolsCap = capabilityStatus(caps?.tools)
    const tools = toolsCap === undefined ? params.has("tools") : toolsCap === "supported"
    const context = finitePositive(item.context_length) ?? finitePositive(item.top_provider?.context_length) ?? 128_000
    const output =
      finitePositive(item.max_completion_tokens) ??
      finitePositive(item.top_provider?.max_completion_tokens) ??
      Math.min(context, 32_768)
    const created = finiteNonNegative(item.created) ?? 0

    const base = Model.Info.default(providerID, Model.ID.make(id))
    const model = {
      ...base,
      id: Model.ID.make(id),
      modelID: Model.ID.make(id),
      name: (item.name && item.name.trim()) || id,
      family: id.includes("/") ? id.slice(0, id.indexOf("/")) : undefined,
      time: { released: created > 0 ? created * 1000 : 0 },
      capabilities: {
        tools,
        input: inputModalities(item, params),
        output: ["text"],
        temperature: params.has("temperature"),
      },
      variants: variants(item, params),
      cost: cost(item, usdRub),
      limit: { context: Math.round(context), output: Math.round(output) },
      status: "active",
      enabled: true,
    } as unknown as Model.Info
    models.push(model)
  }

  return models
}

export async function fetchPolzaModels(): Promise<PolzaModel[]> {
  const response = await fetch(MODELS_URL, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error(`Polza models request failed: HTTP ${response.status}`)
  const body = (await response.json()) as { data?: PolzaModel[] }
  if (!Array.isArray(body?.data)) throw new Error("Polza models response has no data array")
  return body.data
}

export async function fetchUsdRub(): Promise<number | undefined> {
  try {
    const response = await fetch(CBR_URL, { signal: AbortSignal.timeout(10_000) })
    if (!response.ok) return undefined
    const body = (await response.json()) as { Valute?: { USD?: { Value?: unknown } } }
    return finitePositive(body?.Valute?.USD?.Value)
  } catch {
    return undefined
  }
}

export async function resolveUsdRub(option: unknown): Promise<number> {
  const fixed = finitePositive(option)
  if (fixed !== undefined) return fixed
  return (await fetchUsdRub()) ?? DEFAULT_USD_RUB
}
