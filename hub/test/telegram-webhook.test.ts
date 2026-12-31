/**
 * Phase 12 Wave 2 — Telegram webhook tests.
 *
 * Covers the `POST /api/telegram/webhook/:secret` route end-to-end with all
 * DB / Telegram-API / dispatch dependencies mocked via `mock.module`. No
 * Postgres, no network.
 */
import { describe, test, expect, beforeAll, beforeEach, mock } from "bun:test";
import { Hono } from "hono";

const TEST_SECRET = "test-secret-must-be-at-least-16-chars";
const LINKED_CHAT = 555000111;
const UNLINKED_CHAT = 999000222;
const LINKED_USER_ID = "11111111-1111-1111-1111-111111111111";
const LINKED_EMAIL = "linked@example.com";

// Set env BEFORE config.ts loads.
process.env.TELEGRAM_BOT_TOKEN = "fake-bot-token";
process.env.TELEGRAM_WEBHOOK_SECRET = TEST_SECRET;
process.env.TELEGRAM_BOT_USERNAME = "remocode_test_bot";

// ── Mutable test state ─────────────────────────────────────────────────────

type DispatchKind =
  | "dispatched"
  | "no_session"
  | "cost_capped"
  | "session_busy"
  | "agent_offline"
  | "failed";

const state: {
  linkCodeUser: { id: string; expiresAt: Date | null } | null;
  user: { id: string; email: string; telegram_chat_id: number | null; telegram_default_session_id: string | null } | null;
  insertedLogs: any[];
  dedupeOnUpdateId: Set<number>;
  sentMessages: Array<{ chat: number | string; text: string }>;
  dispatchOutcome: DispatchKind;
  dispatchCalls: any[];
  // When set, the ws/registry mock returns a channel whose send() pushes here.
  channelSends: Array<{ sessionId: string; frame: string }> | null;
  // Recorded editMessageText calls (keyboard re-renders / approval verdicts).
  editTextCalls: Array<{ chatId: number | string; messageId: number; text: string }>;
} = {
  linkCodeUser: null,
  user: null,
  insertedLogs: [],
  dedupeOnUpdateId: new Set(),
  sentMessages: [],
  dispatchOutcome: "dispatched",
  dispatchCalls: [],
  channelSends: null,
  editTextCalls: [],
};

// Kill-switch writes seen by the sql mock, and browser broadcasts.
const haltState = { rows: [] as any[][], conflict: false, fail: false, broadcasts: [] as any[] };

// ── Mocks ──────────────────────────────────────────────────────────────────

const realDalTW = await import(`../src/db/dal.ts?real=${Date.now()}`);
mock.module("../src/db/dal.ts", () => ({
  ...realDalTW,
  getUserByTelegramChatId: async (chatId: number) => {
    if (state.user && state.user.telegram_chat_id === Number(chatId)) return state.user;
    return null;
  },
  findUserByLinkCode: async (_code: string) => state.linkCodeUser,
  setTelegramChatId: async (userId: string, chatId: number) => {
    if (state.user && state.user.id === userId) state.user.telegram_chat_id = Number(chatId);
    else state.user = { id: userId, email: LINKED_EMAIL, telegram_chat_id: Number(chatId), telegram_default_session_id: null };
    state.linkCodeUser = null;
  },
  setTelegramDefaultSession: async (userId: string, sid: string | null) => {
    if (state.user && state.user.id === userId) state.user.telegram_default_session_id = sid;
  },
  getSession: async (sessionId: string, _userId: string) => {
    // orchestrator-autolaunch self-heal: dispatchInbound verifies the pinned
    // default still exists. Return a row when it matches the user's pin so the
    // dispatch proceeds against it (instead of falling back to orchestrator).
    if (state.user?.telegram_default_session_id === sessionId) {
      return { id: sessionId, name: "test-repo", project_dir: "C:/repos/test-repo", hostname: "devbox", is_orchestrator: false };
    }
    return null;
  },
  logTelegramInbound: async (input: any) => {
    const uid = Number(input.update_id);
    if (state.dedupeOnUpdateId.has(uid)) return { inserted: false };
    state.dedupeOnUpdateId.add(uid);
    state.insertedLogs.push(input);
    return { inserted: true };
  },
  // Used transitively by handleStart's email lookup.
  // The commands module imports `sql` from db/postgres directly for that
  // lookup, which we mock below.
}));

mock.module("../src/db/postgres.ts", () => ({
  sql: async (strings: TemplateStringsArray, ..._values: any[]) => {
    const text = strings.join("?");
    if (text.includes("INTO automation_kill_switch")) {
      if (haltState.fail) throw new Error("db down");
      haltState.rows.push(_values);
      return haltState.conflict ? [] : [{ id: "ks-1" }];
    }
    // Doctor's session SELECT — return a session row so check 3 passes when autoheal fires.
    if (text.includes("FROM sessions")) {
      if (state.user?.telegram_default_session_id) {
        return [{
          id: state.user.telegram_default_session_id,
          name: "test-repo",
          project_dir: "C:/repos/test-repo",
          hostname: "devbox",
          deleted_at: null,
        }];
      }
      return [];
    }
    // Default — email lookup in handleStart, prewarm queries, etc.
    if (state.user) return [{ email: state.user.email }];
    return [];
  },
}));

// Doctor + launch + prewarm dependencies (only really hit by autoheal tests).
mock.module("../src/db/supervisor-dal.ts", () => ({
  listSupervisorsForUser: async () => [{ id: "sup-1", hostname: "devbox", last_seen_at: new Date() }],
  createRun: async () => ({ id: "run-test" }),
}));
mock.module("../src/ws/supervisor-registry.ts", () => ({
  isSupervisorOnline: () => true,
  sendToSupervisor: () => {},
  updateSupervisorState: async () => {},
}));
mock.module("../src/ws/registry.ts", () => ({
  getChannel: (sessionId: string) =>
    state.channelSends ? { ws: { send: (s: string) => state.channelSends!.push({ sessionId, frame: s }) } } : undefined,
  broadcastToSubscribers: () => {},
  broadcastToUser: (userId: string, message: object) => { haltState.broadcasts.push({ userId, message }); },
}));
mock.module("../src/sessions/budget.ts", () => ({
  reserveSessionSlot: async () => ({ ok: true }),
}));
mock.module("../src/telegram/launch.ts", () => ({
  launchSessionForUser: async () => ({ ok: true, runId: "r1", supervisorId: "sup-1", hostname: "devbox", repoPath: "/r" }),
}));

// Telegram client — record sends, never network.
mock.module("../src/telegram/client.ts", () => ({
  sendMessage: async (chatId: number | string, text: string) => {
    state.sentMessages.push({ chat: chatId, text });
  },
  sendMessageWithKeyboard: async (chatId: number | string, text: string) => {
    state.sentMessages.push({ chat: chatId, text });
  },
  answerCallbackQuery: async () => {},
  editMessageText: async (chatId: number | string, messageId: number, text: string) => {
    state.editTextCalls.push({ chatId, messageId, text });
  },
  editMessageTextMd: async (chatId: number | string, messageId: number, text: string) => {
    state.editTextCalls.push({ chatId, messageId, text });
  },
  editMessageReplyMarkup: async () => {},
  getFile: async (fileId: string) => ({ file_id: fileId, file_path: "photos/file.jpg", file_size: 1024 }),
  downloadFile: async (_fp: string) => new ArrayBuffer(8),
  escapeMarkdownV2: (s: string) => s,
  splitForTelegram: (s: string) => [s],
  TelegramClientError: class extends Error {},
}));

// Dispatch — record calls, return configured outcome.
mock.module("../src/telegram/dispatch.ts", () => ({
  dispatchToSession: async (input: any) => {
    state.dispatchCalls.push(input);
    switch (state.dispatchOutcome) {
      case "dispatched":
        return { kind: "dispatched" };
      case "no_session":
        return { kind: "no_session" };
      case "cost_capped":
        return { kind: "cost_capped", resumesAtUtc: "2026-05-29T00:00:00.000Z" };
      case "session_busy":
        return { kind: "session_busy" };
      case "agent_offline":
        return { kind: "agent_offline" };
      case "failed":
        return { kind: "failed", reason: "test" };
    }
  },
  isOverCostCap: async () => false,
  nextUtcResetIso: () => "2026-05-29T00:00:00.000Z",
}));

// ── Helpers ────────────────────────────────────────────────────────────────

async function post(app: Hono, path: string, body: any): Promise<Response> {
  return app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function mkUpdate(opts: { update_id: number; chatId: number; text?: string; photo?: any[]; document?: any }) {
  return {
    update_id: opts.update_id,
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: opts.chatId },
      from: { id: opts.chatId },
      ...(opts.text !== undefined ? { text: opts.text } : {}),
      ...(opts.photo ? { photo: opts.photo } : {}),
      ...(opts.document ? { document: opts.document } : {}),
    },
  };
}

let app: Hono;
let _resetReplayBuffer: () => void = () => {};

beforeAll(async () => {
  const mod = await import("../src/api/telegram-webhook.ts");
  const doctorMod = await import("../src/telegram/doctor.ts");
  _resetReplayBuffer = doctorMod._resetReplayBufferForTests;
  app = new Hono();
  app.route("/api/telegram", mod.telegramWebhookRoutes);
});

beforeEach(() => {
  _resetReplayBuffer();
  state.linkCodeUser = null;
  state.user = null;
  state.insertedLogs = [];
  state.dedupeOnUpdateId = new Set();
  state.sentMessages = [];
  state.dispatchOutcome = "dispatched";
  state.dispatchCalls = [];
  state.channelSends = null;
  state.editTextCalls = [];
});

// ── Tests ──────────────────────────────────────────────────────────────────

describe("auth", () => {
  test("401 with empty body on secret mismatch", async () => {
    const res = await post(app, "/api/telegram/webhook/wrong-secret-value", mkUpdate({ update_id: 1, chatId: UNLINKED_CHAT, text: "hi" }));
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("");
    // Critical: NO audit row on auth fail (avoid table-fill DoS).
    expect(state.insertedLogs.length).toBe(0);
  });

  test("503 when feature disabled (token unset)", async () => {
    // Re-import config with the env var stripped, then re-import the route.
    const oldToken = process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_BOT_TOKEN;
    // We can't easily re-import config since it's cached. Instead, stub it.
    mock.module("../src/config.ts", () => ({
      config: { telegram: { botToken: "", webhookSecret: TEST_SECRET, botUsername: "" } },
    }));
    // Re-import the route module so it picks up the new config binding.
    const mod = (await import("../src/api/telegram-webhook.ts?disabled" as string)) as typeof import("../src/api/telegram-webhook.ts");
    const a = new Hono();
    a.route("/api/telegram", mod.telegramWebhookRoutes);
    const res = await post(a, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 9001, chatId: UNLINKED_CHAT, text: "hi" }));
    expect(res.status).toBe(503);
    // Restore.
    process.env.TELEGRAM_BOT_TOKEN = oldToken;
    mock.module("../src/config.ts", () => ({
      config: { telegram: { botToken: "fake-bot-token", webhookSecret: TEST_SECRET, botUsername: "" } },
    }));
  });
});

describe("/start link flow", () => {
  test("valid code links chat_id and replies with email", async () => {
    state.linkCodeUser = { id: LINKED_USER_ID, expiresAt: new Date(Date.now() + 5 * 60 * 1000) };
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 100, chatId: UNLINKED_CHAT, text: "/start ABC12345" }));
    expect(res.status).toBe(200);
    expect(state.user?.telegram_chat_id).toBe(UNLINKED_CHAT);
    expect(state.sentMessages[0]?.text).toContain("Linked to");
  });

  test("expired code rejected with friendly message", async () => {
    state.linkCodeUser = { id: LINKED_USER_ID, expiresAt: new Date(Date.now() - 1000) };
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 101, chatId: UNLINKED_CHAT, text: "/start STALE123" }));
    expect(res.status).toBe(200);
    expect(state.user).toBeNull();
    expect(state.sentMessages[0]?.text.toLowerCase()).toContain("expired");
  });

  test("invalid code rejected with friendly message", async () => {
    state.linkCodeUser = null;
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 102, chatId: UNLINKED_CHAT, text: "/start XXXXXXXX" }));
    expect(res.status).toBe(200);
    expect(state.sentMessages[0]?.text.toLowerCase()).toContain("invalid or expired");
  });
});

describe("unlinked chat silent drop + dedupe", () => {
  test("plain text from unlinked chat → 200 silent + audit row", async () => {
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 200, chatId: UNLINKED_CHAT, text: "hello bot" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("silent_drop_unlinked");
    expect(state.sentMessages.length).toBe(0); // no reply
    expect(state.insertedLogs.length).toBe(1); // audit row written
  });

  test("duplicate (chat_id, update_id) → 200 silent, dispatched once", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_abc" };
    const u = mkUpdate({ update_id: 300, chatId: LINKED_CHAT, text: "hello" });
    const r1 = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, u);
    expect(r1.status).toBe(200);
    expect(state.dispatchCalls.length).toBe(1);
    const r2 = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, u);
    expect(r2.status).toBe(200);
    const body2 = (await r2.json()) as any;
    expect(body2.deduped).toBe(true);
    expect(state.dispatchCalls.length).toBe(1); // NOT incremented
  });
});

describe("linked command dispatch", () => {
  beforeEach(() => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_abc" };
  });

  test("/help replies with command reference", async () => {
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 400, chatId: LINKED_CHAT, text: "/help" }));
    expect(res.status).toBe(200);
    expect(state.sentMessages[0]?.text).toContain("/list");
    expect(state.sentMessages[0]?.text).toContain("/session");
  });

  test("/start from already-linked chat → polite no-op", async () => {
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 401, chatId: LINKED_CHAT, text: "/start XYZ" }));
    expect(res.status).toBe(200);
    expect(state.sentMessages[0]?.text).toContain("already linked");
  });

  test("unknown command from linked chat → 'Unknown command'", async () => {
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 402, chatId: LINKED_CHAT, text: "/wat" }));
    expect(res.status).toBe(200);
    expect(state.sentMessages[0]?.text.toLowerCase()).toContain("unknown command");
  });
});

describe("linked plain-text dispatch", () => {
  test("text from linked user with default session → dispatchToSession called", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_abc" };
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 500, chatId: LINKED_CHAT, text: "ship it" }));
    expect(res.status).toBe(200);
    expect(state.dispatchCalls.length).toBe(1);
    expect(state.dispatchCalls[0].text).toBe("ship it");
    expect(state.dispatchCalls[0].sessionId).toBe("sess_abc");
  });

  test("text from linked user with NO default session → friendly nudge, no dispatch", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: null };
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 501, chatId: LINKED_CHAT, text: "hi" }));
    expect(res.status).toBe(200);
    // dispatchInbound gates on default_session_id BEFORE calling dispatchToSession.
    expect(state.dispatchCalls.length).toBe(0);
    expect(state.sentMessages[0]?.text.toLowerCase()).toContain("no default session");
  });

  test("cost-cap exceeded → throttle reply, no further dispatch follow-up", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_abc" };
    state.dispatchOutcome = "cost_capped";
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 502, chatId: LINKED_CHAT, text: "expensive" }));
    expect(res.status).toBe(200);
    expect(state.dispatchCalls.length).toBe(1);
    expect(state.sentMessages[0]?.text.toLowerCase()).toContain("daily cost cap");
  });

  test("agent_offline triggers autoheal opener — NOT 'supervisor is offline'", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_abc" };
    state.dispatchOutcome = "agent_offline";
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 600, chatId: LINKED_CHAT, text: "wake up" }));
    expect(res.status).toBe(200);
    // The legacy preamble is suppressed.
    expect(state.sentMessages.find((m) => m.text.toLowerCase().includes("your supervisor is offline"))).toBeUndefined();
    // The new opener is sent (first message from runDoctor with autoheal=true).
    expect(state.sentMessages.find((m) => m.text.includes("Hold on") && m.text.includes("diagnosing"))).toBeDefined();
  });

  test("session_busy → polite busy reply", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_abc" };
    state.dispatchOutcome = "session_busy";
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 503, chatId: LINKED_CHAT, text: "queue me" }));
    expect(res.status).toBe(200);
    expect(state.sentMessages[0]?.text.toLowerCase()).toContain("busy");
  });
});

// ── Callback-query (inline keyboard) flows ──────────────────────────────────

function mkCallback(opts: { update_id: number; chatId: number; data: string; messageId?: number }) {
  return {
    update_id: opts.update_id,
    callback_query: {
      id: `cb-${opts.update_id}`,
      from: { id: opts.chatId },
      message: { message_id: opts.messageId ?? 50, chat: { id: opts.chatId } },
      data: opts.data,
    },
  };
}

describe("repo navigator — session-picker callbacks (Fix B)", () => {
  test("set_session callback sets the default + returns callback_session_set", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_abc" } as any;
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 600, chatId: LINKED_CHAT, data: "s:sess_abc" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_session_set");
    expect(state.user?.telegram_default_session_id).toBe("sess_abc");
  });

  test("paginate callback returns callback_paginate (re-render best-effort)", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_abc" } as any;
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 601, chatId: LINKED_CHAT, data: "p:20" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_paginate");
  });

  test("unknown callback_data returns callback_unknown (still answered)", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: null } as any;
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 602, chatId: LINKED_CHAT, data: "zzz:garbage" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_unknown");
  });
});

describe("inline approval callbacks (Fix C)", () => {
  test("approve forwards permission_response{approved:true} to the agent socket", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_perm" } as any;
    state.channelSends = [];
    const { rememberPendingPrompt, _resetPendingPromptsForTests } = await import("../src/telegram/approvals.ts");
    _resetPendingPromptsForTests();
    rememberPendingPrompt("sess_perm", "req-approve", {
      sessionId: "sess_perm", userId: LINKED_USER_ID, chatId: LINKED_CHAT, messageId: 50, toolName: "Bash", createdAtMs: Date.now(),
    });

    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 700, chatId: LINKED_CHAT, data: "pa:req-approve" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_permission_approved");

    expect(state.channelSends).toHaveLength(1);
    const frame = JSON.parse(state.channelSends![0]!.frame);
    expect(frame.type).toBe("permission_response");
    expect(frame.session_id).toBe("sess_perm");
    expect(frame.request_id).toBe("req-approve");
    expect(frame.approved).toBe(true);
    // Prompt is consumed (resolved exactly once).
    const { takePendingPrompt } = await import("../src/telegram/approvals.ts");
    expect(takePendingPrompt("req-approve", LINKED_USER_ID)).toBeNull();
  });

  test("deny forwards approved:false", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_perm" } as any;
    state.channelSends = [];
    const { rememberPendingPrompt } = await import("../src/telegram/approvals.ts");
    rememberPendingPrompt("sess_perm", "req-deny", {
      sessionId: "sess_perm", userId: LINKED_USER_ID, chatId: LINKED_CHAT, messageId: 50, toolName: "Write", createdAtMs: Date.now(),
    });
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 701, chatId: LINKED_CHAT, data: "pd:req-deny" }));
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_permission_denied");
    const frame = JSON.parse(state.channelSends![0]!.frame);
    expect(frame.approved).toBe(false);
  });

  test("stale/unknown request_id replies stale, sends nothing to the agent", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_perm" } as any;
    state.channelSends = [];
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 702, chatId: LINKED_CHAT, data: "pa:does-not-exist" }));
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_permission_stale");
    expect(state.channelSends).toHaveLength(0);
  });

  test("foreign user cannot resolve another user's prompt", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_perm" } as any;
    state.channelSends = [];
    const { rememberPendingPrompt } = await import("../src/telegram/approvals.ts");
    rememberPendingPrompt("sess_perm", "req-foreign", {
      sessionId: "sess_perm", userId: "SOME-OTHER-USER", chatId: LINKED_CHAT, messageId: 50, toolName: "Bash", createdAtMs: Date.now(),
    });
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 703, chatId: LINKED_CHAT, data: "pa:req-foreign" }));
    const body = (await res.json()) as any;
    // Authorization now lives inside takePendingPrompt: an unauthorized user
    // simply finds no entry bound to them → "stale". Still fails closed (no
    // permission_response forwarded), which is the security-relevant assertion.
    expect(body.outcome).toBe("callback_permission_stale");
    expect(state.channelSends).toHaveLength(0);
  });
});

describe("inline question callbacks (multiple-choice answers)", () => {
  test("option tap forwards question_response{answer:label} to the agent socket", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_q" } as any;
    state.channelSends = [];
    const { rememberQuestionOption, questionCallbackData, _resetQuestionPromptsForTests, takeQuestionOption } =
      await import("../src/telegram/question-approvals.ts");
    _resetQuestionPromptsForTests();
    const token = rememberQuestionOption({
      sessionId: "sess_q", requestId: "req-q", userId: LINKED_USER_ID, chatId: LINKED_CHAT, messageId: 50,
      label: "Postgres", question: "Which database?",
    });

    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 800, chatId: LINKED_CHAT, data: questionCallbackData(token) }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_question_answered");

    expect(state.channelSends).toHaveLength(1);
    const frame = JSON.parse(state.channelSends![0]!.frame);
    expect(frame.type).toBe("question_response");
    expect(frame.session_id).toBe("sess_q");
    expect(frame.request_id).toBe("req-q");
    expect(frame.answer).toBe("Postgres");
    // Resolved exactly once.
    expect(takeQuestionOption(token, LINKED_USER_ID)).toBeNull();
  });

  test("stale/unknown token replies stale, sends nothing to the agent", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_q" } as any;
    state.channelSends = [];
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 801, chatId: LINKED_CHAT, data: "qa:nope" }));
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_question_stale");
    expect(state.channelSends).toHaveLength(0);
  });

  test("foreign user cannot resolve another user's question option", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_q" } as any;
    state.channelSends = [];
    const { rememberQuestionOption, questionCallbackData } = await import("../src/telegram/question-approvals.ts");
    const token = rememberQuestionOption({
      sessionId: "sess_q", requestId: "req-q-foreign", userId: "SOME-OTHER-USER", chatId: LINKED_CHAT, messageId: 50,
      label: "A", question: "q",
    });
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 802, chatId: LINKED_CHAT, data: questionCallbackData(token) }));
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_question_stale");
    expect(state.channelSends).toHaveLength(0);
  });
});

describe("stop — inline 🛑 button + /stop command", () => {
  test("🛑 tap by owner forwards cancel{session_id} to the agent socket", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_stop" } as any;
    state.channelSends = [];
    const { rememberStoppable, _resetStoppableForTests, takeStoppable } = await import("../src/telegram/stop.ts");
    _resetStoppableForTests();
    rememberStoppable("sess_stop", LINKED_USER_ID, { chatId: LINKED_CHAT, messageId: 50 });

    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 800, chatId: LINKED_CHAT, data: "sx:sess_stop" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_stop_ok");

    expect(state.channelSends).toHaveLength(1);
    const frame = JSON.parse(state.channelSends![0]!.frame);
    expect(frame).toEqual({ type: "cancel", session_id: "sess_stop" });
    // Take-once — entry consumed.
    expect(takeStoppable("sess_stop", LINKED_USER_ID)).toBeNull();
  });

  test("second 🛑 tap re-sends cancel (idempotent) — no fragile registry gate", async () => {
    // The button is NOT gated on the in-memory stoppable registry (that registry
    // is wiped on every hub redeploy / cleared at turn-end, which silently killed
    // the button). Authz is requestStop's ownership check. So a re-tap by the
    // owner simply re-issues cancel — harmless/idempotent at the CLI.
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_stop2" } as any;
    state.channelSends = [];

    await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 810, chatId: LINKED_CHAT, data: "sx:sess_stop2" }));
    const res2 = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 811, chatId: LINKED_CHAT, data: "sx:sess_stop2" }));
    const body2 = (await res2.json()) as any;
    expect(body2.outcome).toBe("callback_stop_ok");
    expect(state.channelSends).toHaveLength(2); // owner re-stops; both taps forward cancel
  });

  test("fail-closed: 🛑 tap on a session the user does NOT own → denied, no cancel", async () => {
    // Ownership is enforced by requestStop → getSession(sessionId, userId): the
    // mock returns a row only when sessionId === the user's default. A foreign
    // sessionId on the wire resolves to null → not_authorized, no cancel sent.
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_mine" } as any;
    state.channelSends = [];

    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkCallback({ update_id: 820, chatId: LINKED_CHAT, data: "sx:sess_foreign" }));
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("callback_stop_denied");
    expect(state.channelSends).toHaveLength(0);
  });

  test("/stop with no active session replies 'No active session.'", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: null } as any;
    state.channelSends = [];
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 830, chatId: LINKED_CHAT, text: "/stop" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("cmd_stop_no_session");
    expect(state.sentMessages.map((m) => m.text).join("\n")).toContain("No active session.");
    expect(state.channelSends).toHaveLength(0);
  });

  test("/stop with a live default session forwards cancel", async () => {
    state.user = { id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: "sess_live" } as any;
    state.channelSends = [];
    const res = await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id: 831, chatId: LINKED_CHAT, text: "/stop" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.outcome).toBe("cmd_stop_ok");
    expect(state.channelSends).toHaveLength(1);
    expect(JSON.parse(state.channelSends![0]!.frame)).toEqual({ type: "cancel", session_id: "sess_live" });
  });
});

describe("/halt - account automation kill switch", () => {
  const linked = () => ({ id: LINKED_USER_ID, email: LINKED_EMAIL, telegram_chat_id: LINKED_CHAT, telegram_default_session_id: null }) as any;
  const send = async (update_id: number, text: string, chatId = LINKED_CHAT) =>
    (await (await post(app, `/api/telegram/webhook/${TEST_SECRET}`, mkUpdate({ update_id, chatId, text }))).json()) as any;
  const replies = () => state.sentMessages.map((m) => m.text).join("\n");

  beforeEach(() => {
    Object.assign(haltState, { rows: [], conflict: false, fail: false, broadcasts: [] });
    state.user = linked();
    state.sentMessages = [];
  });

  test("engages the sender's user scope only, tells browsers, and dispatches nothing", async () => {
    const before = state.dispatchCalls.length;
    expect((await send(840, "/halt")).outcome).toBe("cmd_halt_ok");
    expect(haltState.rows).toEqual([["user", LINKED_USER_ID, null, "Telegram /halt", LINKED_USER_ID]]);
    expect(haltState.broadcasts).toEqual([{ userId: LINKED_USER_ID, message: { type: "automation_switch_changed", scope: "user" } }]);
    expect(replies()).toContain("Automation is stopped for your account");
    expect(state.dispatchCalls.length).toBe(before);
  });

  test("an argument never widens or narrows the scope", async () => {
    await send(841, "/halt global");
    expect(haltState.rows[0]!.slice(0, 3)).toEqual(["user", LINKED_USER_ID, null]);
  });

  test("near misses still halt and never reach the session", async () => {
    const before = state.dispatchCalls.length;
    const near = ["/halt!", "/halt.", "/HALT", "/halt@remo_bot", "/halt@remo_bot now", "/ halt", "//halt", "\u200b/halt", "/\u200bhalt", "\uff0fhalt", "@remo_bot /halt"];
    for (const [i, t] of near.entries()) {
      expect((await send(850 + i, t)).outcome).toBe("cmd_halt_ok");
    }
    const u = mkUpdate({ update_id: 880, chatId: LINKED_CHAT, text: "" }) as any;
    delete u.message.text;
    Object.assign(u.message, { caption: "/halt", photo: [{ file_id: "f", file_unique_id: "f", width: 1, height: 1 }] });
    expect(((await (await post(app, `/api/telegram/webhook/${TEST_SECRET}`, u)).json()) as any).outcome).toBe("cmd_halt_ok");
    expect(haltState.rows).toHaveLength(near.length + 1);
    expect(state.dispatchCalls.length).toBe(before);
  });

  test("already stopped: says so and does not broadcast", async () => {
    haltState.conflict = true;
    expect((await send(842, "/halt")).outcome).toBe("cmd_halt_already");
    expect(haltState.broadcasts).toHaveLength(0);
    expect(replies()).toContain("already stopped");
  });

  test("a failed write never claims automation stopped", async () => {
    haltState.fail = true;
    expect((await send(843, "/halt")).outcome).toBe("cmd_halt_failed");
    expect(replies()).toContain("NOT stopped");
    expect(haltState.broadcasts).toHaveLength(0);
  });

  test("a code comment or a question about halting is not the stop command", async () => {
    const { parseCommand } = await import("../src/telegram/commands.ts");
    for (const t of ["// halt the polling loop when the tab is hidden", "// Halt on first error\nfor (;;) {}", "/ halt endpoint returns 500, can you fix it", "please halt"]) {
      expect(parseCommand(t).kind).not.toBe("halt");
    }
  });

  test("an unlinked chat cannot halt anything", async () => {
    expect((await send(844, "/halt", UNLINKED_CHAT)).outcome).toBe("silent_drop_unlinked");
    expect(haltState.rows).toHaveLength(0);
  });

  test("Telegram offers no resume", async () => {
    for (const [i, t] of ["/resume", "/release", "/unhalt"].entries()) {
      expect((await send(845 + i, t)).outcome).toBe("cmd_unknown");
    }
    expect(haltState.rows).toHaveLength(0);
  });
});
