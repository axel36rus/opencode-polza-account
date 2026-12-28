import { Integration, Model, Plugin, Provider } from "@opencode/plugin"
import { readAccount, validateApiKey } from "./account"
import { API_BASE_URL, PROVIDER_ID, buildPolzaModels, fetchPolzaModels, resolveUsdRub, type PolzaModel } from "./catalog"
import { INTEGRATION_ID, OAUTH_METHOD_ID, polzaOAuthMethod } from "./integration"
import { PolzaRpc } from "./rpc"

const MODEL_REFRESH_MS = 6 * 60 * 60_000
const MODEL_RETRY_MS = 5 * 60_000

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export default Plugin.define({
  id: "opencode-polza-account",
  async setup(ctx) {
    const providerID = Provider.ID.make(PROVIDER_ID)

    await ctx.integration.transform((editor) => {
      editor.update(INTEGRATION_ID, (integration) => {
        integration.name = "Polza.ai"
      })
      editor.method.update(polzaOAuthMethod())
      editor.method.update({
        integrationID: INTEGRATION_ID,
        method: { type: "key", label: "API-ключ Polza.ai" },
      })
    })

    const source: { models: Model.Info[] } = { models: [] }
    const providerInfo = {
      ...Provider.Info.empty(providerID),
      name: "Polza.ai",
      activation: "auto" as const,
      package: "@opencode/ai/providers/openai-compatible",
      integrationID: Integration.ID.make(INTEGRATION_ID),
      settings: { baseURL: API_BASE_URL },
      compatibility: { maxTokensField: "max_tokens" as const },
    } satisfies Provider.Info

    await ctx.provider.transform((editor) => {
      editor.add({ info: providerInfo, models: source.models })
    })

    let stopped = false
    let modelTimer: ReturnType<typeof setTimeout> | undefined
    let refreshing = false
    const fixedRate = (ctx.options as { usdRub?: unknown } | undefined)?.usdRub

    const refreshModels = async () => {
      if (refreshing || stopped) return
      refreshing = true
      try {
        const rate = await resolveUsdRub(fixedRate)
        const raw: PolzaModel[] = await fetchPolzaModels()
        source.models = buildPolzaModels(raw, rate)
        await ctx.provider.reload()
      } catch (error) {
        console.error(`[polza] failed to refresh models: ${messageOf(error)}`)
      } finally {
        refreshing = false
        if (!stopped) {
          modelTimer = setTimeout(() => void refreshModels(), source.models.length > 0 ? MODEL_REFRESH_MS : MODEL_RETRY_MS)
          modelTimer.unref?.()
        }
      }
    }
    void refreshModels()

    await ctx.rpc.register(PolzaRpc, {
      account: async (input) => {
        const fresh = Boolean((input as { fresh?: unknown } | undefined)?.fresh)
        return readAccount(ctx, fresh)
      },
      connectStart: async () => {
        const result = await ctx.integration.oauth.connect({
          integrationID: INTEGRATION_ID,
          methodID: OAUTH_METHOD_ID,
        })
        const attempt = result.data
        return {
          attemptID: attempt.attemptID,
          url: attempt.url,
          instructions: attempt.instructions,
          ...(attempt.notice ? { notice: attempt.notice } : {}),
          mode: attempt.mode,
          paste: Boolean(attempt.paste),
          expiresAt: attempt.time?.expires ?? 0,
        }
      },
      connectStatus: async (input) => {
        const attemptID = String((input as { attemptID?: unknown } | undefined)?.attemptID ?? "")
        try {
          const result = await ctx.integration.oauth.status({
            integrationID: INTEGRATION_ID,
            attemptID: attemptID as never,
          })
          const status = result.data
          return {
            status: status.status,
            ...(status.status === "failed" ? { message: status.message } : {}),
          }
        } catch (error) {
          return { status: "failed", message: messageOf(error) }
        }
      },
      connectComplete: async (input) => {
        const data = (input ?? {}) as { attemptID?: unknown; code?: unknown }
        const attemptID = String(data.attemptID ?? "")
        const code = typeof data.code === "string" && data.code.trim() !== "" ? data.code : undefined
        try {
          await ctx.integration.oauth.complete({
            integrationID: INTEGRATION_ID,
            attemptID: attemptID as never,
            ...(code ? { code } : {}),
          })
          return { ok: true }
        } catch (error) {
          return { ok: false, message: messageOf(error) }
        }
      },
      connectCancel: async (input) => {
        const attemptID = String((input as { attemptID?: unknown } | undefined)?.attemptID ?? "")
        try {
          await ctx.integration.oauth.cancel({
            integrationID: INTEGRATION_ID,
            attemptID: attemptID as never,
          })
          return { ok: true }
        } catch {
          return { ok: false }
        }
      },
      connectKey: async (input) => {
        const key = String((input as { key?: unknown } | undefined)?.key ?? "").trim()
        const check = await validateApiKey(key)
        if (!check.ok) return { ok: false, message: check.message ?? "Не удалось проверить ключ Polza.ai." }
        try {
          await ctx.integration.connect.key({ integrationID: INTEGRATION_ID, key })
          return { ok: true }
        } catch (error) {
          return { ok: false, message: messageOf(error) }
        }
      },
    })

    return () => {
      stopped = true
      if (modelTimer) clearTimeout(modelTimer)
    }
  },
})
