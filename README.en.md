# opencode-polza-account

[Русский](README.md) | English

Polza.ai provider and account balance widget for **OpenCode Desktop 2.6.7+**.

The plugin adds Polza.ai to OpenCode as a regular provider with OAuth or API-key sign-in, a catalog of chat models with prices and reasoning variants, and a compact balance widget in the titlebar.

## Requirements

- OpenCode Desktop 2.6.7 or newer (GUI contract 1.22)
- An account at [polza.ai](https://polza.ai)

The provider and `/connect` integration also work in the OpenCode CLI/TUI; the balance widget is Desktop-only.

## Installation

### From npm (recommended)

```bash
opencode plugin add opencode-polza-account
```

### Manual

Add the package to the `plugins` array in the global config `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-polza-account"]
}
```

To use a local checkout, put its absolute path in the same array:

```jsonc
{
  "plugins": ["C:/path/to/opencode-polza-account"]
}
```

After installing, restart or reload OpenCode, then open **Settings → Extensions → Plugins → Polza.ai**, enable the plugin and allow the `server-rpc` capability (the GUI calls the plugin's server side through it). Only `server-rpc` is requested; the GUI has no network, process, shell or workspace-write access.

## Connecting an account

### OAuth

1. Open **Settings → Extensions → Plugins → Polza.ai → Configure** (or the `/connect` command → `Polza.ai`).
2. Click **Sign in with Polza.ai** and approve access in the browser.
3. Polza.ai redirects to a temporary `http://127.0.0.1:<port>/callback` address. The plugin exchanges the code for an API key and stores it in OpenCode's credential store.

If the browser cannot open the localhost callback, copy the full address from the browser's address bar and paste it into the **Complete sign-in** field on the plugin settings page.

OAuth returns a regular Polza.ai API key — one per app and organization. Signing in with OAuth again (on this or another device) replaces it: the old key stops working and the device that still has it shows “Ключ Polza.ai отклонён. Переподключите аккаунт.” (the key was rejected; reconnect the account). Revoke keys in the Polza.ai dashboard.

### Multiple devices

To use Polza.ai on several devices, create separate keys in the [Polza.ai dashboard → API keys](https://polza.ai/dashboard/api-keys) and connect each device with its own key via **Manual API key** (or `/connect` → `Polza.ai` → `Polza.ai API key`). Manual keys do not replace each other, so give each device its own. Use OAuth on only one device: signing in with OAuth on another device replaces the shared OAuth key.

### Manual API key

Create a key in [Polza.ai dashboard → API keys](https://polza.ai/dashboard/api-keys) and enter it on the plugin settings page (or via `/connect` → `Polza.ai` → `Polza.ai API key`). The field is available both for the first connection and for replacing the current one: the new key becomes active.

### Reconnect and sign out

- **Reconnect**: while an account is connected, the plugin settings page shows the **Reconnect account** section — sign in with OAuth again or enter a new API key. When the key fails, the popover shows a **Reconnect** button. The new key is saved as a separate active account; previous OpenCode accounts stay in the list until you remove them.
- **Sign out / remove key**: the plugin cannot delete keys from OpenCode's credential store. Open **Settings → Providers** (the plugin settings page has an **Open Providers** button), click **⋯** next to **Polza.ai** and choose **Remove**. In the CLI/TUI: `opencode auth logout polza`. After removal the plugin shows the sign-in options again.

MCP tokens are not needed and are not used.

## Usage

- **Titlebar widget**: the right side of the titlebar shows `Polza.ai` and the current balance. Click it to open a popover with account name/email, balance, key limit and usage, update time, and buttons **Refresh**, **Dashboard**, **Configure**; on a key error a **Reconnect** button is added.
- **Auto-refresh**: the balance refreshes every 60 seconds. Clicking the widget, completing sign-in, credential events and the command below refresh it immediately.
- **Settings page**: shows the connected account with reconnect and sign-out sections, or sign-in options.
- **Commands**:
  - `Polza: Обновить аккаунт` — refresh the account and balance now
  - `Polza: Настройки аккаунта` — open plugin settings
  - `Polza: Войти через Polza.ai` — open settings and start OAuth

## Models, prices and reasoning

The catalog is loaded from:

```text
https://polza.ai/api/v1/models?type=chat&include_providers=true&include_capabilities=true
```

The provider uses the OpenAI-compatible endpoint `https://polza.ai/api/v1`. The catalog maps context/output limits, tools, image/PDF input support, temperature support, prices and reasoning variants. It refreshes every 6 hours; if loading fails, it retries after 5 minutes.

Prices in the Polza catalog are in RUB per 1M tokens. OpenCode expects USD per 1M tokens, so the plugin converts them using the Central Bank of Russia rate from `https://www.cbr-xml-daily.ru/daily_json.js` (fallback `81.9`). To pin a rate:

```jsonc
{
  "plugins": [
    {
      "package": "opencode-polza-account",
      "options": { "usdRub": 82 }
    }
  ]
}
```

Long-context price tiers (`top_provider.pricing.overrides`) are not used; base prices are shown.

Reasoning variants are created from the catalog's `capabilities.reasoning_effort.values` and `reasoning_toggle` data. Polza.ai ignores top-level `reasoning_effort`, so the plugin sends the mode in the request body:

- level: `{ "reasoning": { "effort": "high" } }`
- disabled: `{ "reasoning": { "enabled": false } }`

Example IDs: `polza/deepseek/deepseek-v4.1-flash-1214#high`, `polza/anthropic/claude-sonnet-5.6#max`, `polza/qwen/qwen4-35b-a3b#none`.

## Security

- API keys stay in OpenCode's credential store. The plugin does not write them to its own files, plugin `Store`, logs, or GUI responses.
- The widget receives only account data: name/email, balance, key limits/usage and timestamps.
- Network requests go only to `polza.ai` and `www.cbr-xml-daily.ru` over HTTPS.
- Requests carrying the API key and the OAuth token exchange reject HTTP redirects.
- OAuth uses PKCE S256, a random `state` and a one-time loopback listener on `127.0.0.1` that closes after sign-in or after a 5-minute timeout. A callback with a wrong `state` is rejected without cancelling the pending sign-in.
- The GUI part requests only the `server-rpc` capability.

## Troubleshooting

- **Plugin or widget is not visible**: make sure the plugin is enabled in **Settings → Extensions → Plugins** and the `server-rpc` capability was accepted. Reopen settings or restart OpenCode after updating the plugin.
- **Browser does not return to localhost**: paste the full callback URL from the browser address bar into the plugin settings page.
- **“Key rejected; reconnect the account” after signing in on another device**: the OAuth key is one per organization and is replaced on every OAuth sign-in. Reconnect the account on this device or use separate API keys for different devices.
- **Cannot sign out**: remove the saved account in Settings → Providers (⋯ → Remove) or with `opencode auth logout polza`.
- **Old manual PolzaAI provider is still listed**: remove it from the `providers` section of `opencode.jsonc` and restart OpenCode.

## Development

```bash
npm install
npm run typecheck
npm run selfcheck
npm run check:integration
```

- `typecheck` checks the server and GUI TypeScript sources.
- `selfcheck` (requires Bun) validates model mapping, OAuth loopback flow, state checks and error cleanup.
- `check:integration` starts an isolated OpenCode 2.6.7 server on a private port with its own config, data directory and database; it does not touch a running OpenCode instance. It checks integration registration, provider/models, reasoning variants and RPC methods.

## Limitations

- The GUI widget requires OpenCode Desktop 2.6.7+ (experimental GUI API, contract 1.22); a future Desktop update may require plugin changes.
- The plugin does not use Polza.ai MCP features.
- User name and email appear only when allowed by the OAuth consent screen and are cached in OpenCode's plugin storage for the widget.
- Prices are approximate USD conversions at the CBR rate; long-context `overrides` are not included.

## License

MIT
