import { describe, it, expect } from "@jest/globals";
import {
  assertSendAllowed,
  checkSendAllowed,
  SendBlockedError,
} from "@/lib/guardrails/sendApproval.js";

const baseEmail = {
  leadId: "lead_1",
  companyName: "Acme Corp",
  to: "info@acme.example",
  subject: "Quick idea",
  body: "Hello there",
  followUpDate: null,
};

function simulateSendGate(email) {
  try {
    assertSendAllowed(email);
    return { status: "sent", sentAt: new Date().toISOString() };
  } catch (err) {
    if (err instanceof SendBlockedError) {
      return { status: "blocked", sentAt: null, blockReason: err.message };
    }
    throw err;
  }
}

describe("sendApproval", () => {
  describe("assertSendAllowed — allow cases", () => {
    it("allows normal email without flag", () => {
      expect(() => assertSendAllowed({ ...baseEmail })).not.toThrow();
    });

    it("allows flagged email with humanApproved", () => {
      expect(() =>
        assertSendAllowed({ ...baseEmail, needsHumanReview: true, humanApproved: true })
      ).not.toThrow();
    });

    it("allows flagged email with reviewStatus approved", () => {
      expect(() =>
        assertSendAllowed({
          ...baseEmail,
          needsHumanReview: true,
          reviewStatus: "approved",
        })
      ).not.toThrow();
    });

    it("allows when needsHumanReview is explicitly false", () => {
      expect(() =>
        assertSendAllowed({ ...baseEmail, needsHumanReview: false, reviewStatus: "pending" })
      ).not.toThrow();
    });
  });

  describe("assertSendAllowed — block cases", () => {
    it("blocks flagged email without approval fields", () => {
      expect(() =>
        assertSendAllowed({ ...baseEmail, needsHumanReview: true })
      ).toThrow(SendBlockedError);
    });

    it("blocks flagged email with reviewStatus pending", () => {
      expect(() =>
        assertSendAllowed({
          ...baseEmail,
          needsHumanReview: true,
          reviewStatus: "pending",
        })
      ).toThrow(SendBlockedError);
    });

    it("blocks flagged email with reviewStatus skipped", () => {
      expect(() =>
        assertSendAllowed({
          ...baseEmail,
          needsHumanReview: true,
          reviewStatus: "skipped",
        })
      ).toThrow(SendBlockedError);
    });

    it("blocks flagged email with humanApproved false", () => {
      expect(() =>
        assertSendAllowed({
          ...baseEmail,
          needsHumanReview: true,
          humanApproved: false,
          reviewStatus: "pending",
        })
      ).toThrow(SendBlockedError);
    });
  });

  describe("checkSendAllowed", () => {
    it("returns reason for blocked email", () => {
      const blocked = checkSendAllowed({ ...baseEmail, needsHumanReview: true });
      expect(blocked.allowed).toBe(false);
      expect(blocked.reason).toContain("needsHumanReview");
    });
  });

  describe("send gate simulation", () => {
    it("returns blocked status for flagged pending email", () => {
      const result = simulateSendGate({
        ...baseEmail,
        needsHumanReview: true,
        reviewStatus: "pending",
      });
      expect(result.status).toBe("blocked");
      expect(result.sentAt).toBeNull();
    });

    it("returns sent status after explicit approval", () => {
      const result = simulateSendGate({
        ...baseEmail,
        needsHumanReview: true,
        humanApproved: true,
      });
      expect(result.status).toBe("sent");
      expect(result.sentAt).toBeTruthy();
    });
  });
});
