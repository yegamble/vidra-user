// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NotificationsBell } from "./NotificationsBell";

const mocks = vi.hoisted(() => ({ count: 0 }));

vi.mock("next/navigation", async () => (await import("@/lib/test-navigation")).navigationMock);
vi.mock("@/components/auth/AuthProvider", () => ({
  useSession: () => ({ status: "authed", user: { id: "u1", role: "user" } }),
}));
vi.mock("@/lib/unread-notification-count", async original => ({
  ...await original<typeof import("@/lib/unread-notification-count")>(),
  fetchUnreadNotificationCount: () => Promise.resolve(mocks.count),
}));

afterEach(cleanup);

describe("NotificationsBell accessible name", () => {
  it("contains the visible badge text, including the 99+ cap", async () => {
    mocks.count = 150;
    render(<NotificationsBell />);
    const bell = await screen.findByRole("button", { name: /^Notifications/ });
    await screen.findByText("99+");
    expect(bell.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: /99\+/ })).toBe(bell);
  });

  it("reads the plain count under the cap", async () => {
    mocks.count = 3;
    render(<NotificationsBell />);
    expect(await screen.findByRole("button", { name: /\b3\b/ })).toBeTruthy();
  });
});
