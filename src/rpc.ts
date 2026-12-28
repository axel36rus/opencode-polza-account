import { Rpc } from "@opencode/plugin"

const empty = { type: "object", properties: {}, additionalProperties: false } as const

const attemptID = { type: "string", minLength: 1, maxLength: 128 } as const
const code = { type: "string", maxLength: 8192 } as const
const apiKey = { type: "string", minLength: 1, maxLength: 512 } as const

export const PolzaRpc = Rpc.define({
  id: "opencode-polza-account",
  methods: {
    account: {
      input: {
        type: "object",
        properties: { fresh: { type: "boolean" } },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          connected: { type: "boolean" },
          source: { type: "string" },
          user: {
            type: "object",
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              email: { type: "string" },
            },
            additionalProperties: false,
          },
          balance: {
            type: "object",
            properties: {
              amount: { type: "number" },
              available: { type: "number" },
              reserved: { type: "number" },
              spent: { type: "number" },
              currency: { type: "string" },
            },
            required: ["amount", "currency"],
            additionalProperties: false,
          },
          key: {
            type: "object",
            properties: {
              label: { type: "string" },
              hasLimit: { type: "boolean" },
              limit: { type: "number" },
              limitRemaining: { type: "number" },
              limitReset: { type: "string" },
              usage: { type: "number" },
              usageDaily: { type: "number" },
              usageWeekly: { type: "number" },
              usageMonthly: { type: "number" },
            },
            additionalProperties: false,
          },
          updatedAt: { type: "number" },
          error: { type: "string" },
        },
        required: ["connected"],
        additionalProperties: false,
      },
    },
    connectStart: {
      input: empty,
      output: {
        type: "object",
        properties: {
          attemptID: attemptID,
          url: { type: "string" },
          instructions: { type: "string" },
          notice: { type: "string" },
          mode: { type: "string" },
          paste: { type: "boolean" },
          expiresAt: { type: "number" },
        },
        required: ["attemptID", "url", "instructions", "mode", "paste"],
        additionalProperties: false,
      },
    },
    connectStatus: {
      input: {
        type: "object",
        properties: { attemptID },
        required: ["attemptID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string" },
          message: { type: "string" },
        },
        required: ["status"],
        additionalProperties: false,
      },
    },
    connectComplete: {
      input: {
        type: "object",
        properties: { attemptID, code },
        required: ["attemptID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          message: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    connectCancel: {
      input: {
        type: "object",
        properties: { attemptID },
        required: ["attemptID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    },
    connectKey: {
      input: {
        type: "object",
        properties: { key: apiKey },
        required: ["key"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          message: { type: "string" },
        },
        required: ["ok"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
