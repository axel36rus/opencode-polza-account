import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

const RPC_ID = "opencode-polza-account"
const REFRESH_MS = 60_000
const POLL_MS = 1_000
const POLL_LIMIT_MS = 6 * 60_000
const DASHBOARD_URL = "https://polza.ai/dashboard"

type Account = {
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

type Attempt = {
  attemptID: string
  url: string
  instructions: string
  notice?: string
  mode: string
  paste: boolean
  expiresAt: number
}

type ConnectState = Attempt & {
  stage: "waiting" | "paste" | "completing"
  error?: string
  pollStartedAt: number
}

type KeyState =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "ok" }
  | { kind: "error"; message: string }

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Store = ctx.GetService("Store")
  const Popover = ctx.GetService("Popover")
  const Layout = ctx.GetService("Layout")
  const I18n = ctx.GetService("I18n")
  const System = ctx.GetService("System")

  const cache = Store.Value<Account>("account", { connected: false })
  const changed = ctx.CreateSignal()
  const keyEditor = ctx.CreateEditor("")
  const pasteEditor = ctx.CreateEditor("")

  let connect: ConnectState | undefined
  let connectError: string | undefined
  let keyState: KeyState = { kind: "idle" }
  let pollTimer: number | undefined
  let refreshing = false

  const version = () => `${changed.Version()}:${cache.Version()}`
  const t = (key: string, args?: Record<string, any>) => I18n.T(key, args)

  function localeTag(): string {
    try {
      return I18n.Locale().tag || "ru-RU"
    } catch {
      return "ru-RU"
    }
  }

  function formatMoney(amount: number, currency = "RUB"): string {
    try {
      return new Intl.NumberFormat(localeTag(), {
        style: "currency",
        currency: currency || "RUB",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(amount)
    } catch {
      return `${amount.toFixed(2)} ${currency || "RUB"}`
    }
  }

  function formatTime(ms: number | undefined): string {
    if (!ms) return "—"
    try {
      return I18n.Date(ms, "time")
    } catch {
      return new Date(ms).toLocaleTimeString()
    }
  }

  function stopPolling() {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer)
      pollTimer = undefined
    }
  }

  function outputOf<T>(res: { ok: boolean; json?: any; error?: string }): T | undefined {
    if (!res.ok || !res.json || typeof res.json !== "object") return undefined
    return res.json.output as T | undefined
  }

  async function refresh(fresh = false) {
    if (refreshing) return
    refreshing = true
    try {
      const res = await Server.RpcAsync<{ output?: Account }>(RPC_ID, "account", fresh ? { fresh: true } : {})
      const account = outputOf<Account>(res)
      if (account) {
        cache.Set(account)
      } else {
        const previous = cache.Get()
        if (previous.connected && res.error) cache.Set({ ...previous, error: res.error })
      }
    } catch {
    } finally {
      refreshing = false
      changed.Fire()
    }
  }

  function startPolling(attemptID: string) {
    stopPolling()
    pollTimer = setInterval(() => {
      void pollOnce(attemptID)
    }, POLL_MS)
  }

  async function pollOnce(attemptID: string) {
    if (!connect || connect.attemptID !== attemptID) {
      stopPolling()
      return
    }
    if (Date.now() - connect.pollStartedAt > POLL_LIMIT_MS) {
      stopPolling()
      connectError = t("oauthExpired")
      connect = undefined
      changed.Fire()
      return
    }
    let res: { ok: boolean; json?: any; error?: string }
    try {
      res = await Server.RpcAsync(RPC_ID, "connectStatus", { attemptID })
    } catch {
      return
    }
    if (!connect || connect.attemptID !== attemptID) return
    const data = outputOf<{ status: string; message?: string }>(res)
    if (!data) return
    const status = data.status
    if (status === "complete") {
      stopPolling()
      connect = undefined
      connectError = undefined
      pasteEditor.SetText("")
      await refresh(true)
      return
    }
    if (status === "failed" || status === "expired") {
      stopPolling()
      connectError = data.message ?? (status === "expired" ? t("oauthExpired") : t("oauthFailed"))
      connect = undefined
      changed.Fire()
    }
  }

  async function startOAuth() {
    if (connect) return
    connectError = undefined
    changed.Fire()
    let res: { ok: boolean; json?: any; error?: string }
    try {
      res = await Server.RpcAsync(RPC_ID, "connectStart", {})
    } catch (error) {
      connectError = error instanceof Error ? error.message : String(error)
      changed.Fire()
      return
    }
    const attempt = outputOf<Attempt>(res)
    if (!attempt) {
      connectError = res.error ?? t("oauthStartFailed")
      changed.Fire()
      return
    }
    connect = { ...attempt, stage: "waiting", pollStartedAt: Date.now() }
    changed.Fire()
    System.OpenExternal(attempt.url)
    startPolling(attempt.attemptID)
  }

  async function cancelOAuth() {
    const current = connect
    if (!current) return
    stopPolling()
    connect = undefined
    connectError = undefined
    changed.Fire()
    try {
      await Server.RpcAsync(RPC_ID, "connectCancel", { attemptID: current.attemptID })
    } catch {}
  }

  async function completeOAuthWithPaste() {
    const current = connect
    if (!current || current.stage === "completing") return
    const redirect = pasteEditor.Text().trim()
    if (!redirect) {
      current.error = t("pasteRequired")
      changed.Fire()
      return
    }
    current.stage = "completing"
    current.error = undefined
    changed.Fire()
    let res: { ok: boolean; json?: any; error?: string }
    try {
      res = await Server.RpcAsync(RPC_ID, "connectComplete", {
        attemptID: current.attemptID,
        code: redirect,
      })
    } catch (error) {
      current.stage = "paste"
      current.error = error instanceof Error ? error.message : String(error)
      changed.Fire()
      return
    }
    if (!connect || connect.attemptID !== current.attemptID) return
    const data = outputOf<{ ok: boolean; message?: string }>(res)
    if (data?.ok) {
      current.stage = "waiting"
      current.error = undefined
      pasteEditor.SetText("")
      if (pollTimer === undefined) startPolling(current.attemptID)
      changed.Fire()
      return
    }
    current.stage = "paste"
    current.error = data?.message ?? res.error ?? t("oauthFailed")
    changed.Fire()
  }

  async function saveKey() {
    const key = keyEditor.Text().trim()
    if (!key) {
      keyState = { kind: "error", message: t("keyRequired") }
      changed.Fire()
      return
    }
    keyState = { kind: "busy" }
    changed.Fire()
    let res: { ok: boolean; json?: any; error?: string }
    try {
      res = await Server.RpcAsync(RPC_ID, "connectKey", { key })
    } catch (error) {
      keyState = { kind: "error", message: error instanceof Error ? error.message : String(error) }
      changed.Fire()
      return
    }
    const data = outputOf<{ ok: boolean; message?: string }>(res)
    if (data?.ok) {
      keyEditor.SetText("")
      keyState = { kind: "ok" }
      await refresh(true)
      return
    }
    keyState = { kind: "error", message: data?.message ?? res.error ?? t("keyFailed") }
    changed.Fire()
  }

  function displayName(account: Account): string {
    const user = account.user
    if (user?.name) return user.name
    if (user?.email) return user.email
    if (user?.id) return t("accountId", { id: user.id })
    return t("accountFallback")
  }

  function popoverContent(view: View) {
    const account = cache.Get()
    const rows: ui.Node[] = []

    if (!account.connected) {
      rows.push(ui.text(t("notConnected"), { color: "text-weak", size: 12 }))
      rows.push(
        ui.row({ gap: 6, wrap: true }, [
          ui.button({
            key: "popover-connect",
            text: t("connectOAuth"),
            variant: "primary",
            size: "small",
            onPress: view.Handler(() => void startOAuth()),
          }),
          ui.button({
            key: "popover-settings",
            text: t("settings"),
            variant: "neutral",
            size: "small",
            onPress: view.Handler(() => {
              Popover.Close()
              Layout.OpenSettings("account")
            }),
          }),
        ]),
      )
      rows.push(ui.text(t("notConnectedHint"), { color: "text-weaker", size: 11, wrap: true }))
      if (connect) rows.push(ui.text(connect.instructions, { color: "text-weak", size: 12, wrap: true }))
      if (connectError) rows.push(ui.text(connectError, { color: "status-danger", size: 12, wrap: true }))
      return ui.col({ w: "full", gap: 8 }, rows)
    }

    rows.push(ui.text(displayName(account), { weight: "semibold", size: 14, truncate: true }))
    if (account.user?.email && account.user?.name) {
      rows.push(ui.text(account.user.email, { color: "text-weak", size: 12, truncate: true }))
    }

    if (account.balance) {
      rows.push(
        ui.row({ gap: 6, align: "center", justify: "between", w: "full" }, [
          ui.text(t("balance"), { color: "text-weak", size: 12 }),
          ui.text(formatMoney(account.balance.amount, account.balance.currency), {
            weight: "semibold",
            size: 16,
            tabular: true,
          }),
        ]),
      )
      if (account.balance.available !== undefined && account.balance.available !== account.balance.amount) {
        rows.push(
          ui.row({ gap: 6, align: "center", justify: "between", w: "full" }, [
            ui.text(t("available"), { color: "text-weak", size: 12 }),
            ui.text(formatMoney(account.balance.available, account.balance.currency), { size: 12, tabular: true }),
          ]),
        )
      }
    }

    const key = account.key
    if (key && (key.hasLimit || key.usage !== undefined)) {
      rows.push(ui.divider({}))
      if (key.hasLimit && key.limit !== undefined) {
        rows.push(
          ui.text(
            t("keyLimit", {
              remaining: formatMoney(key.limitRemaining ?? key.limit),
              limit: formatMoney(key.limit),
            }),
            { color: "text-weak", size: 12, wrap: true },
          ),
        )
      } else if (key.usage !== undefined) {
        rows.push(ui.text(t("keyUsage", { usage: formatMoney(key.usage) }), { color: "text-weak", size: 12 }))
      }
    }

    if (account.error) rows.push(ui.text(account.error, { color: "status-danger", size: 12, wrap: true }))
    if (account.error) {
      rows.push(
        ui.button({
          key: "popover-reconnect",
          text: t("reconnect"),
          variant: "primary",
          size: "small",
          onPress: view.Handler(() => {
            Popover.Close()
            Layout.OpenSettings("account")
          }),
        }),
      )
    }
    rows.push(ui.text(t("updated", { time: formatTime(account.updatedAt) }), { color: "text-weaker", size: 11 }))
    rows.push(ui.divider({}))
    rows.push(
      ui.row({ gap: 6, wrap: true }, [
        ui.button({
          key: "popover-refresh",
          text: t("refresh"),
          variant: "neutral",
          size: "small",
          onPress: view.Handler(() => void refresh(true)),
        }),
        ui.button({
          key: "popover-dashboard",
          text: t("openDashboard"),
          variant: "ghost",
          size: "small",
          onPress: view.Handler(() => System.OpenExternal(DASHBOARD_URL)),
        }),
        ui.button({
          key: "popover-settings",
          text: t("settings"),
          variant: "ghost",
          size: "small",
          onPress: view.Handler(() => {
            Popover.Close()
            Layout.OpenSettings("account")
          }),
        }),
      ]),
    )
    return ui.col({ w: "full", gap: 6 }, rows)
  }

  function footerContent(view: View) {
    const account = cache.Get()
    const money = !account.connected
      ? t("connectShort")
      : account.balance
        ? formatMoney(account.balance.amount, account.balance.currency)
        : account.error
          ? t("statusError")
          : "…"
    const price: ui.Node[] = []
    if (account.error) price.push(ui.badge({ text: "!", variant: "danger" }))
    price.push(
      ui.text(money, {
        size: 12,
        tabular: account.connected,
        color: account.error ? "status-danger" : account.connected ? "text-base" : "text-weak",
        noWrap: true,
      }),
    )
    return ui.row(
      {
        key: "polza-account-pill",
        px: 8,
        py: 6,
        gap: 6,
        align: "center",
        justify: "between",
        cursor: "pointer",
        role: "button",
        label: "Polza.ai",
        focusable: true,
        onPress: view.Handler(() => {
          void refresh(true)
          Popover.Toggle({
            id: "account",
            anchorKey: "polza-account-pill",
            triggerKey: "polza-account-pill",
            side: "bottom",
            align: "end",
          })
        }),
      },
      [ui.text("Polza.ai", { size: 12, color: "text-weak", noWrap: true }), ui.row({ gap: 4, align: "center" }, price)],
    )
  }

  function oauthSection(view: View): ui.Node {
    const rows: ui.Node[] = []
    rows.push(ui.text(t("oauthTitle"), { weight: "semibold", size: 13 }))
    rows.push(ui.text(t("oauthHint"), { color: "text-weak", size: 12, wrap: true }))

    if (connect) {
      rows.push(ui.text(connect.instructions, { size: 12, wrap: true }))
      if (connect.notice) rows.push(ui.text(connect.notice, { color: "text-weak", size: 12, wrap: true }))
      rows.push(ui.text(t("waitingBrowser"), { color: "text-weak", size: 12 }))
      rows.push(
        ui.row({ gap: 6, wrap: true }, [
          ui.button({
            key: "oauth-open-again",
            text: t("openBrowserAgain"),
            variant: "neutral",
            size: "small",
            onPress: view.Handler(() => System.OpenExternal(connect!.url)),
          }),
          ui.button({
            key: "oauth-cancel",
            text: t("cancel"),
            variant: "ghost",
            size: "small",
            onPress: view.Handler(() => void cancelOAuth()),
          }),
        ]),
      )
      if (connect.paste) {
        rows.push(ui.divider({}))
        rows.push(ui.text(t("pasteHint"), { color: "text-weak", size: 12, wrap: true }))
        rows.push(
          ui.field({
            key: "oauth-paste",
            editor: pasteEditor,
            placeholder: "http://127.0.0.1:.../callback?code=...&state=...",
            w: "full",
            mono: true,
            disabled: connect.stage === "completing",
          }),
        )
        rows.push(
          ui.button({
            key: "oauth-complete",
            text: connect.stage === "completing" ? t("completing") : t("completeLogin"),
            variant: "primary",
            size: "small",
            loading: connect.stage === "completing",
            onPress: view.Handler(() => void completeOAuthWithPaste()),
          }),
        )
      }
      if (connect.error) rows.push(ui.text(connect.error, { color: "status-danger", size: 12, wrap: true }))
    } else {
      rows.push(
        ui.row({ gap: 6, wrap: true, align: "center" }, [
          ui.button({
            key: "oauth-start",
            text: t("connectOAuth"),
            variant: "primary",
            size: "small",
            onPress: view.Handler(() => void startOAuth()),
          }),
          ui.text(t("orNativeConnect"), { color: "text-weaker", size: 12 }),
        ]),
      )
    }
    if (connectError) rows.push(ui.text(connectError, { color: "status-danger", size: 12, wrap: true }))
    return ui.col({ w: "full", gap: 8 }, rows)
  }

  function keySection(view: View): ui.Node {
    const rows: ui.Node[] = []
    rows.push(ui.text(t("apiKeyTitle"), { weight: "semibold", size: 13 }))
    rows.push(ui.text(t("apiKeyHint"), { color: "text-weak", size: 12, wrap: true }))
    rows.push(
      ui.field({
        key: "api-key",
        editor: keyEditor,
        placeholder: t("apiKeyPlaceholder"),
        w: "full",
        secure: true,
        disabled: keyState.kind === "busy",
      }),
    )
    rows.push(
      ui.button({
        key: "api-key-save",
        text: keyState.kind === "busy" ? t("checking") : t("saveKey"),
        variant: "neutral",
        size: "small",
        loading: keyState.kind === "busy",
        disabled: keyState.kind === "busy",
        onPress: view.Handler(() => void saveKey()),
      }),
    )
    if (keyState.kind === "ok") rows.push(ui.text(t("keySaved"), { color: "status-success", size: 12 }))
    if (keyState.kind === "error") rows.push(ui.text(keyState.message, { color: "status-danger", size: 12, wrap: true }))
    return ui.col({ w: "full", gap: 8 }, rows)
  }

  function settingsContent(view: View) {
    const account = cache.Get()
    const rows: ui.Node[] = []

    rows.push(ui.text(t("title"), { weight: "semibold", size: 16 }))
    rows.push(ui.text(t("settingsDescription"), { color: "text-weak", size: 12, wrap: true }))
    rows.push(ui.divider({}))

    if (account.connected) {
      rows.push(ui.text(t("connectedTitle"), { weight: "semibold", size: 13 }))
      rows.push(ui.text(displayName(account), { size: 13, wrap: true }))
      if (account.balance) {
        rows.push(
          ui.text(`${t("balance")}: ${formatMoney(account.balance.amount, account.balance.currency)}`, { size: 13 }),
        )
      }
      if (account.key?.hasLimit && account.key.limit !== undefined) {
        rows.push(
          ui.text(
            t("keyLimit", {
              remaining: formatMoney(account.key.limitRemaining ?? account.key.limit),
              limit: formatMoney(account.key.limit),
            }),
            { size: 12, color: "text-weak" },
          ),
        )
      }
      if (account.error) rows.push(ui.text(account.error, { color: "status-danger", size: 12, wrap: true }))
      rows.push(ui.text(t("updated", { time: formatTime(account.updatedAt) }), { color: "text-weaker", size: 11 }))
      rows.push(
        ui.row({ gap: 6, wrap: true }, [
          ui.button({
            key: "settings-refresh",
            text: t("refresh"),
            variant: "neutral",
            size: "small",
            onPress: view.Handler(() => void refresh(true)),
          }),
          ui.button({
            key: "settings-dashboard",
            text: t("openDashboard"),
            variant: "ghost",
            size: "small",
            onPress: view.Handler(() => System.OpenExternal(DASHBOARD_URL)),
          }),
        ]),
      )
      rows.push(ui.divider({}))
      rows.push(ui.text(t("reconnectTitle"), { weight: "semibold", size: 13 }))
      rows.push(ui.text(t("reconnectHint"), { color: "text-weak", size: 12, wrap: true }))
      rows.push(oauthSection(view))
      rows.push(ui.divider({}))
      rows.push(keySection(view))
      rows.push(ui.divider({}))
      rows.push(ui.text(t("logoutTitle"), { weight: "semibold", size: 13 }))
      rows.push(ui.text(t("logoutHint"), { color: "text-weak", size: 12, wrap: true }))
      rows.push(
        ui.button({
          key: "settings-open-providers",
          text: t("openProviders"),
          variant: "neutral",
          size: "small",
          onPress: view.Handler(() => Layout.OpenSettings("providers")),
        }),
      )
    } else {
      rows.push(ui.text(t("notConnected"), { color: "text-weak", size: 13 }))
      rows.push(ui.divider({}))
      rows.push(oauthSection(view))
      rows.push(ui.divider({}))
      rows.push(keySection(view))
    }
    rows.push(ui.text(t("storageHint"), { color: "text-weaker", size: 11, wrap: true }))
    return ui.col({ w: "full", maxW: 640, gap: 10, pad: 4 }, rows)
  }

  ctx.AddSlot({
    id: "titlebar",
    at: "titlebar.end",
    order: 100,
    render: (view) => view.Memo("polza-titlebar", version(), () => footerContent(view)),
  })

  ctx.AddPopover({
    id: "account",
    title: "Polza.ai",
    width: 320,
    render: (view) => view.Memo("polza-popover", version(), () => popoverContent(view)),
  })

  ctx.AddSettingsPage({
    id: "account",
    title: "Polza.ai",
    description: t("settingsDescription"),
    entries: [
      { id: "polza-account-connect", title: t("connectedTitle"), description: t("settingsDescription") },
    ],
    render: (view) =>
      view.Memo(
        "polza-settings",
        `${version()}:${keyEditor.Version()}:${pasteEditor.Version()}`,
        () => settingsContent(view),
      ),
  })

  ctx.AddSetting({
    id: "polza-account",
    title: "Polza.ai",
    description: t("settingsDescription"),
    render: (view) =>
      ui.button({
        key: "setting-open",
        text: t("settings"),
        variant: "neutral",
        size: "small",
        onPress: view.Handler(() => Layout.OpenSettings("account")),
      }),
  })

  ctx.AddCommand({
    id: "refresh",
    title: "Polza: Обновить аккаунт",
    description: t("settingsDescription"),
    group: "Polza.ai",
    run: () => {
      void refresh(true)
    },
  })

  ctx.AddCommand({
    id: "settings",
    title: "Polza: Настройки аккаунта",
    group: "Polza.ai",
    run: () => Layout.OpenSettings("account"),
  })

  ctx.AddCommand({
    id: "connect",
    title: "Polza: Войти через Polza.ai",
    group: "Polza.ai",
    run: () => {
      Layout.OpenSettings("account")
      void startOAuth()
    },
  })

  const timer = setInterval(() => {
    void refresh(false)
  }, REFRESH_MS)

  try {
    Server.OnEvent("credential.", { allServers: true }).Connect(() => {
      void refresh(true)
    })
    Server.OnEvent("integration.", { allServers: true }).Connect(() => {
      void refresh(false)
    })
    Server.Connected.Connect((online) => {
      if (online) void refresh(false)
    })
  } catch {}

  ctx.Disposing.Connect(() => {
    clearInterval(timer)
    stopPolling()
  })

  void refresh(false)
})
