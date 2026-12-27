import { expect, test, type Page } from "@playwright/test";

import {
  encryptedEnvelopes,
  e2eeDevices,
  inboxFor,
  inboxTotalFor,
  messagesStatus,
  myE2EEDevices,
  postEncryptedEnvelope,
  registerUser,
  uniqueId,
} from "./fixtures";

// REAL-CRYPTO backed proof (WRITE-ONLY — not part of `npm run ci`; run with the
// backend-backed profile against a live vidra-core + PostgreSQL and the real
// @matrix-org/olm WASM served from /olm). Two browser contexts (A and B) each
// with their own Olm account + IndexedDB exchange a genuinely encrypted DM:
//   1. A and B automatically prepare their devices — real key upload.
//   2. A sends an encrypted message; B reads the PLAINTEXT after a reload.
//   3. The server holds ONLY ciphertext: B's own envelope fetch shows the blob is
//      not the plaintext, and a THIRD account's list-messages is 404.
//   4. A disappearing (short-TTL) envelope vanishes from B's reads after its TTL.
//   5. A second browser for B imports the durable message via a transfer code.
//   6. A third browser for B recovers the message on sign-in without a code.
// Along the way B's inbox is read through the API with B's token: empty while A
// only holds the message as a draft, one unread encrypted row once it is sent.
//
// Run (see .ralph/AGENT.md): stand up the core stack, build the frontend against
// it (so /olm is served), then `E2E_API_URL=http://localhost:8080 npm run e2e:backed`.

const PASSWORD = "supersecret-e2e";

async function login(page: Page, email: string, returnTo?: string) {
  await page.goto(returnTo ? `/login?return_to=${encodeURIComponent(returnTo)}` : "/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Open account menu" })).toBeVisible();
}

test("two real Olm devices exchange an encrypted DM; the server holds only ciphertext; disappearing messages expire", async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);

  // Register both participants and a third uninvolved account C.
  const b = await registerUser(request, "bob");
  const a = await registerUser(request, "ada");
  const c = await registerUser(request, "carol");
  const plaintext = `secret-${uniqueId()}`;

  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  // --- A: sign in, start an ENCRYPTED conversation with B by username from the
  // inbox composer; A's device is prepared automatically.
  await login(pageA, a.email);
  await pageA.getByRole("link", { name: "Messages" }).first().click();
  await pageA.getByRole("button", { name: "New message" }).click();
  const dialog = pageA.getByRole("dialog", { name: "New message" });
  await dialog.getByLabel("Username").fill(b.username);
  await dialog.getByLabel("Message").fill(plaintext);
  await dialog.getByLabel("End-to-end encrypted", { exact: true }).check();
  const started = pageA.waitForResponse(
    (r) =>
      /\/api\/v1\/conversations$/.test(r.url()) &&
      r.request().method() === "POST" &&
      r.ok(),
  );
  // B has never signed in on a browser, so B has no device and nothing can be
  // delivered yet: the one Send button keeps the message as this thread's draft.
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  const startResponse = await started;
  expect(startResponse.request().postDataJSON()).toEqual({
    recipient_username: b.username,
    encrypted: true,
  });
  await expect(pageA).toHaveURL(/\/messages\/[0-9a-f-]+\?to=/);
  const conversationId = pageA.url().match(/\/messages\/([0-9a-f-]+)/)![1];

  await expect(pageA.getByText("End-to-end encrypted")).toBeVisible();
  await expect(pageA.getByLabel("Write an encrypted message")).toHaveValue(plaintext);
  await expect(pageA.getByText(/Waiting for the other person/)).toBeVisible();
  await expect(pageA.getByRole("button", { name: "Set up this device" })).toHaveCount(0);

  // --- Nothing has been sent, so nothing may reach B: a message A is still
  // holding must not put a conversation in B's inbox. B's own inbox (an API read
  // with B's token; B is new and has not signed in anywhere yet) has no row for
  // it — no rows at all — and the total its pager counts against is zero too.
  expect(await inboxFor(request, b.token)).toEqual([]);
  expect(await inboxTotalFor(request, b.token)).toBe(0);

  // --- B: sign in and open the conversation. Automatic preparation publishes B's
  // keys so A can claim one without asking B to configure encryption.
  // B opens the thread by its id alone — no inbox row, no `?to=` hint and no
  // message yet — which is how a notification link or a reload arrives. The
  // server names the other participant, so the composer below must still appear.
  await login(pageB, b.email);
  await pageB.goto(`/messages/${conversationId}`);
  await expect(pageB).toHaveURL(/\/messages\//);
  await expect(pageB.getByText("End-to-end encrypted")).toBeVisible();
  await expect(pageB.getByLabel("Write an encrypted message")).toBeVisible();
  await expect.poll(async () => (await myE2EEDevices(request, a.token)).length).toBe(1);
  await expect.poll(async () => (await myE2EEDevices(request, b.token)).length).toBe(1);

  // B's thread is open in B's browser, whose 10s poll marks what it finds as
  // read. Hold that one request back until B's inbox has been read below, so the
  // unread count there is the server's answer to the send rather than a race
  // against B's own tab. The hold is lifted before B's browser is used again.
  const bMarksRead = `**/api/v1/conversations/${conversationId}/read`;
  await pageB.route(bMarksRead, (route) => route.abort());

  // --- A: send an encrypted message (claims B's OTK, fans out).
  const sent = pageA.waitForResponse(
    (r) =>
      /\/api\/v1\/conversations\/[^/]+\/messages$/.test(r.url()) &&
      r.request().method() === "POST" &&
      r.ok(),
  );
  await pageA.getByRole("button", { name: "Send" }).click();
  await sent;
  await expect(pageA.getByText(plaintext, { exact: true })).toBeVisible();

  // --- Delivered: B's own inbox (API read with B's token) now holds exactly one
  // row — this conversation, flagged encrypted, with the one message unread —
  // and a total of one.
  const delivered = await inboxFor(request, b.token);
  expect(delivered.map((row) => row.id)).toEqual([conversationId]);
  expect(delivered[0].encrypted).toBe(true);
  expect(delivered[0].unread_count).toBe(1);
  expect(await inboxTotalFor(request, b.token)).toBe(1);
  await pageB.unroute(bMarksRead);

  // --- A: reload → A still sees what A sent. The server hands the sender back no
  // envelopes (nothing is addressed to the sending device), so this can only come
  // from A's own device-local sent-message store.
  await pageA.reload();
  await expect(pageA.getByText(plaintext)).toBeVisible();

  // --- B: reload the thread → the message decrypts to PLAINTEXT on B's device.
  await pageB.reload();
  await expect(pageB.getByText(plaintext)).toBeVisible();

  // --- Server holds only ciphertext: B's own envelope fetch shows the stored blob
  // is NOT the plaintext.
  const envelopes = await encryptedEnvelopes(request, conversationId, b.token);
  expect(envelopes.length).toBeGreaterThan(0);
  for (const env of envelopes) {
    expect(env.ciphertext).not.toContain(plaintext);
  }

  // --- A THIRD account cannot even list the conversation's messages (404).
  expect(await messagesStatus(request, conversationId, c.token)).toBe(404);

  // --- Disappearing message: seed a short-TTL envelope to B's device (the UI
  // timer floor is 1h, so a 30s expiry is posted directly), then prove it vanishes
  // from B's reads after the TTL.
  const [aDevice] = await myE2EEDevices(request, a.token);
  const [bDevice] = await e2eeDevices(request, b.id, a.token);
  const status = await postEncryptedEnvelope(request, conversationId, a.token, {
    senderDeviceId: aDevice.id,
    recipientDeviceId: bDevice.id,
    ciphertext: `opaque-${uniqueId()}`,
    expiresInSeconds: 30,
  });
  expect(status).toBe(201);

  const beforeExpiry = await encryptedEnvelopes(request, conversationId, b.token);
  expect(beforeExpiry.some((e) => e.expires_at)).toBe(true);

  // Wait past the TTL, then confirm the expiring envelope is gone from B's reads.
  await new Promise((r) => setTimeout(r, 32_000));
  const afterExpiry = await encryptedEnvelopes(request, conversationId, b.token);
  expect(afterExpiry.some((e) => e.expires_at)).toBe(false);
  // A reload no longer shows the expired message (the durable one still decrypts).
  await pageB.reload();
  await expect(pageB.getByText(plaintext)).toBeVisible();

  // B's second browser joins after delivery, with its own Olm keys and no
  // local history. Import the original message without A sending it again.
  const ctxB2 = await browser.newContext();
  try {
    const pageB2 = await ctxB2.newPage();
    // Exercise the manual fallback with just automatic sync unavailable.
    await pageB2.route("**/api/v1/e2ee/history-sync", (route) => route.abort());
    await login(pageB2, b.email);
    const thread = `/messages/${conversationId}`;
    await pageB2.goto(thread);
    const transfer = pageB2.getByRole("link", { name: "Transfer message history" });
    await expect(transfer).toBeVisible();
    await expect.poll(async () => (await myE2EEDevices(request, b.token)).length).toBe(2);
    const restored = pageB2.getByText(plaintext, { exact: true });
    await expect(restored).toHaveCount(0);
    await transfer.click();
    await expect(pageB2).toHaveURL(/\/settings\/devices$/);

    await pageB.goto("/settings/devices");
    const upload = pageB.waitForResponse((response) =>
      response.url().endsWith("/api/v1/e2ee/history-transfers") && response.request().method() === "POST",
    );
    await pageB.getByRole("button", { name: "Create transfer code" }).click();
    const response = await upload;
    expect(response.ok()).toBe(true);
    const code = (await pageB.locator('code[aria-label="Transfer code"]').innerText()).trim();
    expect(code).not.toBe("");
    const payload = response.request().postDataJSON();
    expect(Object.keys(payload).sort()).toEqual(["ciphertext", "device_id", "verifier"]);
    expect(payload.ciphertext).toMatch(/\S/);
    expect(JSON.stringify(payload)).not.toContain(plaintext);
    expect(JSON.stringify(payload)).not.toContain(code);

    await pageB2.getByLabel("Code from your other device").fill(code);
    await pageB2.getByRole("button", { name: "Import history" }).click();
    await expect(pageB2.getByText(/History imported/)).toBeVisible();
    await pageB2.goto(thread);
    await expect(restored).toBeVisible();
    await pageB2.reload();
    await expect(restored).toHaveCount(1);
    await expect(restored).toBeVisible();
    const durable = (await encryptedEnvelopes(request, conversationId, b.token)).filter((env) => !env.expires_at);
    expect(durable).toHaveLength(1);
    expect(durable[0].id).toBe(envelopes[0].id);
  } finally {
    await ctxB2.close();
  }

  // B's original browser remains signed in on Settings. B3 opens directly
  // into the conversation on login, with neither a transfer code nor a resend.
  const ctxB3 = await browser.newContext();
  try {
    const pageB3 = await ctxB3.newPage();
    await login(pageB3, b.email, `/messages/${conversationId}`);
    await expect.poll(async () => (await myE2EEDevices(request, b.token)).length).toBe(3);
    const restored = pageB3.getByText(plaintext, { exact: true });
    await expect(restored).toBeVisible({ timeout: 60_000 });
    await expect(restored).toHaveCount(1);
    // A second background import must not mask a failure to persist the first.
    await pageB3.route("**/api/v1/e2ee/history-sync", (route) => route.abort());
    await pageB3.reload();
    await expect(restored).toHaveCount(1);
    await expect(restored).toBeVisible();
    const durable = (await encryptedEnvelopes(request, conversationId, b.token)).filter((env) => !env.expires_at);
    expect(durable.map((env) => env.id)).toEqual([envelopes[0].id]);
  } finally {
    await ctxB3.close();
  }

  await ctxA.close();
  await ctxB.close();
});
