/**
 * Step trace ID observability checks — no Claude, no Tavily, no Resend.
 * Run: node scripts/test-step-trace.mjs
 */

import {
  createStepTraceId,
  logEvent,
  logStepEvent,
  withStepTrace,
} from "../lib/logger.js";
import {
  assertSendAllowed,
  SendBlockedError,
} from "../lib/guardrails/sendApproval.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const captured = [];
const originalLog = console.log;

console.log = (...args) => {
  captured.push(args.join(" "));
};

function resetCapture() {
  captured.length = 0;
}

function parseCaptured() {
  return captured.map((line) => JSON.parse(line));
}

function expect(label, condition, detail = "") {
  if (condition) {
    console.log = originalLog;
    console.log(`  ✅ ${label}`);
    console.log = (...args) => captured.push(args.join(" "));
  } else {
    console.log = originalLog;
    console.error(`  ❌ ${label}${detail ? ` — ${detail}` : ""}`);
    console.log = (...args) => captured.push(args.join(" "));
    process.exitCode = 1;
  }
}

function hasCoreFields(entry) {
  return (
    typeof entry.timestamp === "string" &&
    "campaignId" in entry &&
    "stepTraceId" in entry &&
    typeof entry.agent === "string" &&
    "action" in entry &&
    typeof entry.status === "string" &&
    "durationMs" in entry &&
    entry.timestamp.length > 0
  );
}

/** Mirrors agent4 sendEmail trace structure without importing Resend/agent module. */
async function simulateSendEmailTrace(email, logContext = {}) {
  const { campaignId = null } = logContext;
  const AGENT = "agent4_outreach";

  return withStepTrace(
    {
      campaignId,
      agent: AGENT,
      action: "send_email",
      leadId: email.leadId,
      message: `Sending to ${email.companyName}`,
      completedMessage: (result) => `Send result: ${result.status}`,
    },
    async (stepTraceId) => {
      try {
        assertSendAllowed(email, {
          campaignId,
          stepTraceId,
          agent: AGENT,
          leadId: email.leadId,
        });
      } catch (error) {
        if (error instanceof SendBlockedError) {
          return { status: "blocked", sentAt: null };
        }
        throw error;
      }

      await withStepTrace(
        {
          campaignId,
          agent: AGENT,
          action: "demo_send",
          leadId: email.leadId,
          message: `Demo mode — simulated send to ${email.to}`,
        },
        async () => ({ simulated: true })
      );

      return { status: "sent", sentAt: new Date().toISOString() };
    }
  );
}

console.log = originalLog;
console.log("\ncreateStepTraceId");
const id1 = createStepTraceId();
const id2 = createStepTraceId();
expect("returns valid UUID v4", UUID_RE.test(id1) && UUID_RE.test(id2));
expect("generates unique IDs", id1 !== id2);

console.log("\nlogEvent — payload shape");
resetCapture();
console.log = (...args) => captured.push(args.join(" "));
logEvent({
  campaignId: "camp_test",
  stepTraceId: id1,
  agent: "test_agent",
  action: "unit_check",
  status: "completed",
  durationMs: 42,
  message: "hello",
});
console.log = originalLog;
const [single] = parseCaptured();
expect("includes campaignId, stepTraceId, agent, action, durationMs, status, timestamp", hasCoreFields(single));
expect("preserves campaignId", single.campaignId === "camp_test");
expect("preserves action", single.action === "unit_check");
expect("durationMs is number", typeof single.durationMs === "number");

console.log("\nwithStepTrace — started/completed share stepTraceId");
resetCapture();
console.log = (...args) => captured.push(args.join(" "));
await withStepTrace(
  {
    campaignId: "camp_pipeline",
    agent: "test_agent",
    action: "mock_step",
    message: "starting mock",
    completedMessage: () => "mock done",
  },
  async () => {
    await new Promise((r) => setTimeout(r, 5));
    return { ok: true };
  }
);
console.log = originalLog;
const pair = parseCaptured();
expect("emits started + completed", pair.length === 2, `got ${pair.length} lines`);
if (pair.length === 2) {
  expect("same stepTraceId on pair", pair[0].stepTraceId === pair[1].stepTraceId);
  expect("started before completed", pair[0].status === "started" && pair[1].status === "completed");
  expect("completed has durationMs", typeof pair[1].durationMs === "number" && pair[1].durationMs >= 0);
  expect("both have action mock_step", pair[0].action === "mock_step" && pair[1].action === "mock_step");
}

console.log("\nwithStepTrace — error path");
resetCapture();
console.log = (...args) => captured.push(args.join(" "));
try {
  await withStepTrace(
    { campaignId: "camp_err", agent: "test_agent", action: "fail_step" },
    async () => {
      throw new Error("boom");
    }
  );
} catch {
  // expected
}
console.log = originalLog;
const errLines = parseCaptured();
expect("error log includes stepTraceId + action", errLines.length === 2);
if (errLines.length === 2) {
  expect("error status on failure", errLines[1].status === "error");
  expect("error shares trace with started", errLines[0].stepTraceId === errLines[1].stepTraceId);
}

console.log("\nlogStepEvent — auto stepTraceId");
resetCapture();
console.log = (...args) => captured.push(args.join(" "));
logStepEvent({
  campaignId: "camp_auto",
  agent: "test_agent",
  action: "one_shot",
  status: "blocked",
  message: "guardrail hit",
});
console.log = originalLog;
const [auto] = parseCaptured();
expect("auto-generates stepTraceId", UUID_RE.test(auto.stepTraceId));
expect("one_shot action preserved", auto.action === "one_shot");

console.log("\nsimulated sendEmail blocked path — nested traces");
resetCapture();
console.log = (...args) => captured.push(args.join(" "));
const blocked = await simulateSendEmailTrace(
  {
    leadId: "lead_blocked",
    companyName: "Blocked Co",
    to: "blocked@example.com",
    subject: "Hi",
    body: "Test",
    needsHumanReview: true,
    reviewStatus: "pending",
  },
  { campaignId: "camp_send_block" }
);
console.log = originalLog;
const sendLogs = parseCaptured();
expect("returns status blocked", blocked.status === "blocked");
expect("logs include guardrail_blocked send_approval event", sendLogs.some((l) => l.event === "guardrail_blocked" && l.guardrail === "send_approval"));
expect("outer send_email started/completed pair exists", (() => {
  const outer = sendLogs.filter((l) => l.action === "send_email");
  return outer.some((l) => l.status === "started") && outer.some((l) => l.status === "completed");
})());
expect("every log line has stepTraceId", sendLogs.every((l) => UUID_RE.test(l.stepTraceId)));
expect("blocked guard log tied to campaignId", sendLogs.some((l) => l.campaignId === "camp_send_block"));

console.log("\nsimulated sendEmail demo path — completed send");
resetCapture();
console.log = (...args) => captured.push(args.join(" "));
const sent = await simulateSendEmailTrace(
  {
    leadId: "lead_demo",
    companyName: "Demo Co",
    to: "demo@example.com",
    subject: "Hi",
    body: "Test",
    needsHumanReview: false,
  },
  { campaignId: "camp_send_demo" }
);
console.log = originalLog;
const demoLogs = parseCaptured();
expect("returns status sent in demo mode", sent.status === "sent");
expect("includes demo_send sub-step", demoLogs.some((l) => l.action === "demo_send"));
expect("demo_send has own stepTraceId distinct from send_email", (() => {
  const outer = demoLogs.find((l) => l.action === "send_email" && l.status === "started");
  const inner = demoLogs.find((l) => l.action === "demo_send" && l.status === "started");
  return outer && inner && outer.stepTraceId !== inner.stepTraceId;
})());

console.log = originalLog;
console.log(process.exitCode ? "\nSome step-trace checks failed.\n" : "\nAll step-trace checks passed.\n");
