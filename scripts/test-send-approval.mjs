/**
 * Manual send-approval guardrail checks — no Claude, no Resend.
 * Run: node scripts/test-send-approval.mjs
 */

import {
  assertSendAllowed,
  checkSendAllowed,
  SendBlockedError,
} from "../lib/guardrails/sendApproval.js";

const baseEmail = {
  leadId: "lead_1",
  companyName: "Acme Corp",
  to: "info@acme.example",
  subject: "Quick idea",
  body: "Hello there",
  followUpDate: null,
};

function expectPass(label, fn) {
  try {
    fn();
    console.log(`  ✅ ${label}`);
  } catch (err) {
    console.error(`  ❌ ${label} — expected pass, got: ${err.message}`);
    process.exitCode = 1;
  }
}

function expectFail(label, fn) {
  try {
    fn();
    console.error(`  ❌ ${label} — expected block, but passed`);
    process.exitCode = 1;
  } catch (err) {
    if (err instanceof SendBlockedError) {
      console.log(`  ✅ ${label} — blocked`);
    } else {
      console.error(`  ❌ ${label} — wrong error: ${err.message}`);
      process.exitCode = 1;
    }
  }
}

console.log("\nassertSendAllowed — allow cases");
expectPass("normal email (no flag)", () => assertSendAllowed({ ...baseEmail }));
expectPass("flagged + humanApproved: true", () =>
  assertSendAllowed({ ...baseEmail, needsHumanReview: true, humanApproved: true })
);
expectPass("flagged + reviewStatus approved", () =>
  assertSendAllowed({
    ...baseEmail,
    needsHumanReview: true,
    reviewStatus: "approved",
  })
);
expectPass("needsHumanReview explicitly false", () =>
  assertSendAllowed({ ...baseEmail, needsHumanReview: false, reviewStatus: "pending" })
);

console.log("\nassertSendAllowed — block cases");
expectFail("flagged, no approval fields", () =>
  assertSendAllowed({ ...baseEmail, needsHumanReview: true })
);
expectFail("flagged + reviewStatus pending", () =>
  assertSendAllowed({
    ...baseEmail,
    needsHumanReview: true,
    reviewStatus: "pending",
  })
);
expectFail("flagged + reviewStatus skipped (not approved)", () =>
  assertSendAllowed({
    ...baseEmail,
    needsHumanReview: true,
    reviewStatus: "skipped",
  })
);
expectFail("flagged + humanApproved false", () =>
  assertSendAllowed({
    ...baseEmail,
    needsHumanReview: true,
    humanApproved: false,
    reviewStatus: "pending",
  })
);

console.log("\ncheckSendAllowed — non-throwing API");
const blocked = checkSendAllowed({ ...baseEmail, needsHumanReview: true });
if (!blocked.allowed && blocked.reason.includes("needsHumanReview")) {
  console.log("  ✅ checkSendAllowed returns reason for blocked email");
} else {
  console.error("  ❌ checkSendAllowed should report blocked");
  process.exitCode = 1;
}

console.log("\nsendEmail gate (same assertSendAllowed call as agent4, no Resend import)");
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

const blockedResult = simulateSendGate({
  ...baseEmail,
  needsHumanReview: true,
  reviewStatus: "pending",
});
if (blockedResult.status === "blocked" && !blockedResult.sentAt) {
  console.log("  ✅ flagged email returns status blocked, no sentAt");
} else {
  console.error("  ❌ expected blocked result, got:", blockedResult.status);
  process.exitCode = 1;
}

const approvedResult = simulateSendGate({
  ...baseEmail,
  needsHumanReview: true,
  humanApproved: true,
});
if (approvedResult.status === "sent" && approvedResult.sentAt) {
  console.log("  ✅ flagged + humanApproved passes gate (would proceed to Resend/demo)");
} else {
  console.error("  ❌ expected sent after explicit approval, got:", approvedResult.status);
  process.exitCode = 1;
}

console.log(process.exitCode ? "\nSome checks failed.\n" : "\nAll send-approval checks passed.\n");
