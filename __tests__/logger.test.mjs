import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import {
  createStepTraceId,
  logEvent,
  logStepEvent,
  withStepTrace,
} from "@/lib/logger.js";
import {
  assertSendAllowed,
  SendBlockedError,
} from "@/lib/guardrails/sendApproval.js";
import { captureConsoleLogs, UUID_RE } from "./helpers/testUtils.mjs";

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

describe("logger step traces", () => {
  let logs;

  beforeEach(() => {
    logs = captureConsoleLogs();
  });

  afterEach(() => {
    logs.restore();
  });

  describe("createStepTraceId", () => {
    it("returns valid UUID v4 values", () => {
      const id1 = createStepTraceId();
      const id2 = createStepTraceId();
      expect(UUID_RE.test(id1)).toBe(true);
      expect(UUID_RE.test(id2)).toBe(true);
      expect(id1).not.toBe(id2);
    });
  });

  describe("logEvent", () => {
    it("includes core structured fields", () => {
      const id = createStepTraceId();
      logEvent({
        campaignId: "camp_test",
        stepTraceId: id,
        agent: "test_agent",
        action: "unit_check",
        status: "completed",
        durationMs: 42,
        message: "hello",
      });

      const [entry] = logs.parse();
      expect(hasCoreFields(entry)).toBe(true);
      expect(entry.campaignId).toBe("camp_test");
      expect(entry.action).toBe("unit_check");
      expect(typeof entry.durationMs).toBe("number");
    });
  });

  describe("withStepTrace", () => {
    it("emits started/completed with the same stepTraceId", async () => {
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

      const pair = logs.parse();
      expect(pair).toHaveLength(2);
      expect(pair[0].stepTraceId).toBe(pair[1].stepTraceId);
      expect(pair[0].status).toBe("started");
      expect(pair[1].status).toBe("completed");
      expect(typeof pair[1].durationMs).toBe("number");
      expect(pair[0].action).toBe("mock_step");
    });

    it("emits error sharing the started stepTraceId", async () => {
      await expect(
        withStepTrace(
          { campaignId: "camp_err", agent: "test_agent", action: "fail_step" },
          async () => {
            throw new Error("boom");
          }
        )
      ).rejects.toThrow("boom");

      const errLines = logs.parse();
      expect(errLines).toHaveLength(2);
      expect(errLines[1].status).toBe("error");
      expect(errLines[0].stepTraceId).toBe(errLines[1].stepTraceId);
    });
  });

  describe("logStepEvent", () => {
    it("auto-generates stepTraceId", () => {
      logStepEvent({
        campaignId: "camp_auto",
        agent: "test_agent",
        action: "one_shot",
        status: "blocked",
        message: "guardrail hit",
      });

      const [entry] = logs.parse();
      expect(UUID_RE.test(entry.stepTraceId)).toBe(true);
      expect(entry.action).toBe("one_shot");
    });
  });

  describe("simulated sendEmail trace paths", () => {
    it("logs guardrail_blocked and completes blocked send step", async () => {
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

      const sendLogs = logs.parse();
      expect(blocked.status).toBe("blocked");
      expect(
        sendLogs.some(
          (l) => l.event === "guardrail_blocked" && l.guardrail === "send_approval"
        )
      ).toBe(true);

      const outer = sendLogs.filter((l) => l.action === "send_email");
      expect(outer.some((l) => l.status === "started")).toBe(true);
      expect(outer.some((l) => l.status === "completed")).toBe(true);
      expect(sendLogs.every((l) => UUID_RE.test(l.stepTraceId))).toBe(true);
      expect(sendLogs.some((l) => l.campaignId === "camp_send_block")).toBe(true);
    });

    it("logs nested demo_send with distinct stepTraceId", async () => {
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

      const demoLogs = logs.parse();
      expect(sent.status).toBe("sent");
      expect(demoLogs.some((l) => l.action === "demo_send")).toBe(true);

      const outer = demoLogs.find((l) => l.action === "send_email" && l.status === "started");
      const inner = demoLogs.find((l) => l.action === "demo_send" && l.status === "started");
      expect(outer && inner && outer.stepTraceId !== inner.stepTraceId).toBe(true);
    });
  });
});
