import assert from "node:assert/strict"
import { buildPolzaModels, fetchPolzaModels } from "../src/catalog"
import { polzaOAuthMethod } from "../src/integration"

const RATE = 81.904
const raw = await fetchPolzaModels()
assert.ok(raw.length >= 200, `expected many chat models, got ${raw.length}`)

const models = buildPolzaModels(raw, RATE)
assert.equal(models.length, raw.length)
for (const model of models) {
  assert.ok(model.id.length > 0 && model.name.length > 0, "id/name")
  assert.ok(Number.isFinite(model.cost[0]?.input) && model.cost[0]!.input >= 0, "cost input")
  assert.ok(Number.isFinite(model.cost[0]?.output) && model.cost[0]!.output >= 0, "cost output")
  assert.ok(model.limit.context > 0 && model.limit.output > 0, "limits")
  assert.ok(model.capabilities.input.includes("text"), "text input")
  assert.ok(model.capabilities.output.includes("text"), "text output")
}

const deepseek = models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1214")!
const deepseekRaw = raw.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1214")!
assert.ok(deepseek, "deepseek model present")
assert.ok(deepseek.variants.some((v) => v.id === "high" && (v.body as any)?.reasoning?.effort === "high"))
assert.ok(deepseek.variants.some((v) => v.id === "none"))
assert.ok(!deepseek.variants.some((v) => (v.body as any)?.reasoning?.effort === undefined && (v.body as any)?.reasoning?.enabled !== false))
assert.ok(deepseek.capabilities.tools, "deepseek tools")
assert.ok(deepseek.capabilities.input.includes("image"), "deepseek image input")
assert.ok(Math.abs(deepseek.cost[0]!.input - Number(deepseekRaw.top_provider?.pricing?.prompt_per_million) / RATE) < 1e-6, "deepseek cost converted")
assert.ok(Math.abs(deepseek.cost[0]!.cache.read - Number(deepseekRaw.top_provider?.pricing?.input_cache_read_per_million) / RATE) < 1e-6, "deepseek cache read converted")

const glm = models.find((m) => m.id === "z-ai/glm-5.4")!
assert.ok(glm, "glm model present")
assert.deepEqual(glm.variants.map((v) => v.id).sort(), ["high", "low", "max"])
assert.ok(!glm.variants.some((v) => v.id === "none"), "glm toggle is rejected")

const astra = models.find((m) => m.id === "openai/gpt-6.3-astra")!
assert.ok(astra, "astra model present")
assert.equal(astra.limit.output, 32768, "missing max_completion_tokens falls back to 32k")

const image = models.find((m) => m.id === "google/gemini-helium")!
assert.ok(image.capabilities.input.includes("image"), "gemini image input")

const oauth = polzaOAuthMethod()
const auth = (await oauth.authorize({})) as Extract<Awaited<ReturnType<typeof oauth.authorize>>, { mode: "auto" }>
assert.equal(auth.mode, "auto")
const authUrl = new URL(auth.url)
const callbackUrl = authUrl.searchParams.get("callback_url")!
const state = authUrl.searchParams.get("state")!
assert.ok(callbackUrl.startsWith("http://127.0.0.1:") && callbackUrl.endsWith("/callback"), "loopback callback")
assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256")
assert.ok((authUrl.searchParams.get("code_challenge") ?? "").length >= 43)

await assert.rejects(auth.submit(`https://evil.example/callback?code=fake&state=${encodeURIComponent(state)}`), /localhost|127\.0\.0\.1/i)
await assert.rejects(auth.submit(`http://127.0.0.1:1/callback?code=fake&state=wrong`), /state/i)

const wrong = await fetch(`${callbackUrl}?code=stray&state=wrong`)
assert.equal(wrong.status, 400)
assert.equal(wrong.headers.get("x-content-type-options"), "nosniff")
assert.equal(wrong.headers.get("x-frame-options"), "DENY")

const right = await fetch(`${callbackUrl}?code=fake-code&state=${encodeURIComponent(state)}`)
assert.equal(right.status, 200)
await assert.rejects(auth.callback, "fake code must fail the token exchange")

await assert.rejects(fetch(callbackUrl.replace("/callback", "/callback?state=late&code=late")), "listener closed")

console.log(`selfcheck ok: ${models.length} models, oauth loopback flow ok`)
