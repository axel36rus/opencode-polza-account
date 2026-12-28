import { createHash, randomBytes } from "node:crypto"
import { createServer, type Server, type ServerResponse } from "node:http"
import type { Credential } from "@opencode/plugin"
import type { IntegrationOAuthMethodRegistration } from "@opencode/plugin/promise/integration"

export const INTEGRATION_ID = "polza"
export const OAUTH_METHOD_ID = "oauth"
export const AUTHORIZE_URL = "https://polza.ai/api/auth/authorize"
export const TOKEN_URL = "https://polza.ai/api/auth/token"
const APP_NAME = "OpenCode Polza.ai"
const CALLBACK_PATH = "/callback"
const ATTEMPT_TIMEOUT_MS = 5 * 60_000
const TOKEN_TIMEOUT_MS = 20_000

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function page(title: string, message: string): string {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:32rem;padding:2rem;text-align:center}h1{font-size:1.25rem}p{color:#aaa;line-height:1.5}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`
}

function respond(response: ServerResponse, status: number, html: string): void {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    Connection: "close",
  })
  response.end(html)
}

function listen(server: Server): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening)
      reject(error)
    }
    const onListening = () => {
      server.off("error", onError)
      const address = server.address()
      if (!address || typeof address === "string") {
        reject(new Error("OAuth callback listener did not bind to a TCP port"))
        return
      }
      resolve(address.port)
    }
    server.once("error", onError)
    server.once("listening", onListening)
    server.listen(0, "127.0.0.1")
  })
}

export function polzaOAuthMethod(): IntegrationOAuthMethodRegistration {
  return {
    integrationID: INTEGRATION_ID,
    method: {
      id: OAUTH_METHOD_ID,
      type: "oauth",
      label: "Войти через Polza.ai",
    },
    authorize: async () => {
      const verifier = randomBytes(32).toString("base64url")
      const challenge = createHash("sha256").update(verifier).digest("base64url")
      const state = randomBytes(24).toString("base64url")

      let settled = false
      let resolveCode!: (code: string) => void
      let rejectCode!: (error: Error) => void
      const codePromise = new Promise<string>((resolve, reject) => {
        resolveCode = resolve
        rejectCode = reject
      })
      void codePromise.catch(() => {})

      let timer: ReturnType<typeof setTimeout> | undefined
      let closed = false
      let callbackUrl = ""

      const close = () => {
        if (closed) return
        closed = true
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        try {
          server.closeAllConnections?.()
          server.close()
        } catch {}
      }

      const receive = (code: string) => {
        if (settled) return
        settled = true
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        resolveCode(code)
      }

      const fail = (message: string) => {
        if (settled) return
        settled = true
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        rejectCode(new Error(message))
      }

      const server = createServer((request, response) => {
        let url: URL
        try {
          url = new URL(request.url ?? "/", "http://127.0.0.1")
        } catch {
          respond(response, 400, page("Ошибка", "Некорректный запрос"))
          return
        }
        if (request.method !== "GET" || url.pathname !== CALLBACK_PATH) {
          response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" }).end("Not found")
          return
        }
        if (url.searchParams.get("state") !== state) {
          respond(response, 400, page("Вход не завершён", "Неверный параметр state. Начните вход заново."))
          return
        }
        const providerError = url.searchParams.get("error_description") || url.searchParams.get("error")
        if (providerError) {
          fail(providerError)
          respond(response, 400, page("Вход не завершён", providerError))
          return
        }
        const code = url.searchParams.get("code")
        if (!code) {
          const message = "Polza.ai не вернул код авторизации."
          fail("Missing authorization code")
          respond(response, 400, page("Вход не завершён", message))
          return
        }
        receive(code)
        respond(response, 200, page("Готово", "Можно закрыть вкладку и вернуться в OpenCode."))
      })

      let port: number
      try {
        port = await listen(server)
      } catch (error) {
        close()
        throw error
      }
      callbackUrl = `http://127.0.0.1:${port}${CALLBACK_PATH}`

      timer = setTimeout(() => {
        fail("Время ожидания входа истекло")
        close()
      }, ATTEMPT_TIMEOUT_MS)
      timer.unref?.()

      const params = new URLSearchParams({
        response_type: "code",
        callback_url: callbackUrl,
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
        app_name: APP_NAME,
      })

      const submit = async (redirect: string): Promise<void> => {
        let parsed: URL
        try {
          parsed = new URL(String(redirect).trim())
        } catch {
          throw new Error("Вставьте полный URL из адресной строки браузера")
        }
        if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || parsed.pathname !== CALLBACK_PATH) {
          throw new Error("Вставьте URL локального callback от Polza.ai (http://127.0.0.1:.../callback?...)")
        }
        if (parsed.searchParams.get("state") !== state) throw new Error("Invalid OAuth state")
        const providerError = parsed.searchParams.get("error_description") || parsed.searchParams.get("error")
        if (providerError) throw new Error(providerError)
        const code = parsed.searchParams.get("code")
        if (!code) throw new Error("В ссылке нет кода авторизации")
        receive(code)
      }

      const callback = codePromise
        .then(async (code) => {
          const response = await fetch(TOKEN_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({
              grant_type: "authorization_code",
              code,
              code_verifier: verifier,
              callback_url: callbackUrl,
            }),
            redirect: "error",
            signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
          })
          const body = (await response.json().catch(() => null)) as {
            key?: unknown
            user_id?: unknown
            error?: { message?: string }
          } | null
          if (
            !response.ok ||
            !body ||
            typeof body.key !== "string" ||
            body.key.length < 8 ||
            body.key.length > 4096
          ) {
            throw new Error(body?.error?.message || `Не удалось получить ключ Polza.ai (HTTP ${response.status})`)
          }
          const credential: Credential.OAuth = {
            type: "oauth",
            methodID: OAUTH_METHOD_ID as Credential.OAuth["methodID"],
            access: body.key,
            refresh: "",
            expires: 0,
            metadata: typeof body.user_id === "string" ? { userId: body.user_id } : {},
          }
          return credential
        })
        .finally(() => close())
      void callback.catch(() => {})

      return {
        mode: "auto" as const,
        url: `${AUTHORIZE_URL}?${params.toString()}`,
        instructions:
          "Подтвердите вход в браузере. Если браузер не может открыть localhost, скопируйте адрес из адресной строки и вставьте его в OpenCode.",
        expiresAt: Date.now() + ATTEMPT_TIMEOUT_MS,
        callback,
        submit,
      }
    },
  } as IntegrationOAuthMethodRegistration
}
