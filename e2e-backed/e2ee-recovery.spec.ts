import { expect, test, type Page } from "@playwright/test";
import { encryptedEnvelopes, registerUser, uniqueId } from "./fixtures";

async function login(page: Page, email: string, path: string) {
  await page.goto(`/login?return_to=${encodeURIComponent(path)}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("supersecret-e2e");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Open account menu" })).toBeVisible();
}

test("a new browser recovers earlier and offline messages after the original browser closes", async ({
  browser, page: sender, request,
}) => {
  test.setTimeout(120_000);
  const a = await registerUser(request, "alice");
  const b = await registerUser(request, "ben");
  const earlier = `earlier-${uniqueId()}`;
  const offline = `offline-${uniqueId()}`;
  const passcode = `separate messaging passcode ${uniqueId()}`;

  await login(sender, a.email, "/messages");
  await sender.getByRole("button", { name: "New message" }).click();
  const dialog = sender.getByRole("dialog", { name: "New message" });
  await dialog.getByLabel("Username").fill(b.username);
  await dialog.getByLabel("Message").fill(earlier);
  await dialog.getByLabel("End-to-end encrypted", { exact: true }).check();
  // The recipient has no device yet, so Send keeps this as the thread's draft.
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(sender).toHaveURL(/\/messages\/[0-9a-f-]+\?to=/);
  const thread = new URL(sender.url()).pathname;
  const conversationId = thread.split("/").at(-1)!;
  const composer = sender.getByLabel("Write an encrypted message");
  await expect(composer).toHaveValue(earlier);
  await sender.reload();
  await expect(composer).toHaveValue(earlier);
  const timer = sender.getByLabel("Disappearing messages timer");
  await timer.selectOption("1h");
  await composer.fill(earlier + "\n  edited");
  await sender.reload();
  await expect(composer).toHaveValue(earlier + "\n  edited");
  await expect(timer).toHaveValue("1h");
  await timer.selectOption("off");
  await composer.fill(earlier);

  // Set up directly from the very first draft. It must not be submitted,
  // discarded or included in the initial backup.
  const invite = sender.getByRole("button", { name: "Create a passcode" });
  await invite.click();
  const setup = sender.getByRole("dialog", { name: "Encrypted message backup" });
  const senderPasscode = `sender recovery ${uniqueId()}`;
  await setup.getByLabel("Messaging passcode", { exact: true }).fill(senderPasscode);
  await setup.getByLabel("Confirm messaging passcode").fill(senderPasscode);
  await setup.getByRole("button", { name: "Create encrypted backup" }).click();
  await expect(setup.getByText("Backup created. 0 messages saved.")).toBeVisible();
  await setup.getByRole("button", { name: "Done" }).click();
  await expect(invite).toHaveCount(0);
  await expect(composer).toHaveValue(earlier);
  expect(new URL(sender.url()).pathname).toBe(thread);

  async function send(text: string) {
    const sent = sender.waitForResponse(r => r.request().method() === "POST" &&
      r.url().endsWith(`/api/v1/conversations/${conversationId}/messages`));
    await sender.getByRole("button", { name: "Send", exact: true }).click();
    const response = await sent;
    expect(response.ok()).toBe(true);
    expect(response.request().postData()).not.toContain(text);
    await expect(sender.getByText(text, { exact: true })).toBeVisible();
  }

  const original = await browser.newContext();
  try {
    const receiver = await original.newPage();
    await login(receiver, b.email, thread);
    await expect(receiver.getByLabel("Write an encrypted message")).toBeVisible();
    await send(earlier);
    await expect(composer).toHaveValue("");
    await sender.reload();
    await expect(composer).toHaveValue("");
    await receiver.reload();
    await expect(receiver.getByText(earlier, { exact: true })).toBeVisible();
    await receiver.getByRole("button", { name: "Not now" }).click();
    await expect(receiver.getByRole("button", { name: "Create a passcode" })).toHaveCount(0);
    await expect(receiver.getByText(earlier, { exact: true })).toBeVisible();

    await receiver.goto("/settings/devices");
    await receiver.getByLabel("Messaging passcode", { exact: true }).fill(passcode);
    await receiver.getByLabel("Confirm messaging passcode").fill(passcode);
    const created = receiver.waitForResponse(r => r.url().endsWith("/api/v1/e2ee/recovery") &&
      r.request().method() === "POST" && r.request().postDataJSON().action === "create");
    await receiver.getByRole("button", { name: "Create encrypted backup" }).click();
    const response = await created;
    expect(response.ok()).toBe(true);
    const payload = response.request().postDataJSON();
    expect(payload).toMatchObject({
      public_key: expect.stringMatching(/\S/), wrapped_key: expect.stringMatching(/\S/), archive: expect.stringMatching(/\S/),
    });
    for (const secret of [passcode, earlier, offline]) expect(JSON.stringify(payload)).not.toContain(secret);
    await expect(receiver.getByText("Backup created. 1 message saved.")).toBeVisible();
  } finally {
    await original.close();
  }

  await composer.fill(offline);
  await send(offline);
  await sender.close();
  const ids = async () => (await encryptedEnvelopes(request, conversationId, b.token)).map(e => e.id).sort();
  const delivered = await ids();
  expect(delivered).toHaveLength(2);

  const fresh = await browser.newContext();
  try {
    const page = await fresh.newPage();
    await login(page, b.email, thread);
    const field = page.getByLabel("Messaging passcode", { exact: true });
    const restore = page.getByRole("button", { name: "Restore messages" });
    const messages = [earlier, offline].map(text => page.getByText(text, { exact: true }));
    await field.fill(passcode + "wrong");
    await restore.click();
    await expect(page.getByText(/Couldn’t restore your messages/)).toBeVisible();
    await expect(field).toHaveValue("");
    for (const message of messages) await expect(message).toHaveCount(0);

    await field.fill(passcode);
    await restore.click();
    for (const message of messages) await expect(message).toBeVisible();
    await page.reload();
    for (const message of messages) {
      await expect(message).toHaveCount(1);
      await expect(message).toBeVisible();
    }
    expect(await ids()).toEqual(delivered);
  } finally {
    await fresh.close();
  }
});
