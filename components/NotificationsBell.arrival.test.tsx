// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NotificationsBell } from "./NotificationsBell";
import { api } from "@/lib/api";
import { navigation } from "@/lib/test-navigation";
import { notifyConversationRead, onConversationRevisited } from "@/lib/messaging/thread-events";

vi.mock("next/navigation", async () => (await import("@/lib/test-navigation")).navigationMock);
vi.mock("next/link", () => ({
  // A real <a> that does not navigate: the App Router does nothing either when
  // the target is the page already showing, which is the case under test.
  default: ({ href, onClick, children, ...rest }: React.ComponentProps<"a">) => (
    <a href={href} onClick={(e) => { e.preventDefault(); onClick?.(e); }} {...rest}>{children}</a>
  ),
}));
vi.mock("@/components/auth/AuthProvider", () => ({
  useSession: () => ({ status: "authed", user: { id: "u1", role: "user" } }),
}));
vi.mock("@/lib/api", async original => ({
  ...await original<typeof import("@/lib/api")>(),
  api: { getUnreadNotificationCount: vi.fn(), getNotifications: vi.fn(), markNotificationRead: vi.fn(async () => undefined) },
}));
const unreadCount = vi.mocked(api.getUnreadNotificationCount);
const list = vi.mocked(api.getNotifications);
const messageNotification = {
  id: "n1", type: "message", read: false, created_at: "2026-09-05T00:00:00Z",
  actor: { id: "ana-id", username: "ana", display_name: "Ana" }, conversation_id: "conv-1",
};

beforeEach(() => {
  navigation.reset("/messages/conv-1");
  unreadCount.mockResolvedValue({ unread_count: 1 });
  list.mockResolvedValue({ notifications: [messageNotification], unread_count: 1, limit: 5, offset: 0 } as never);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("arriving from a notification", () => {
  it("closes the popover and wakes the thread when the notification is for the thread already open", async () => {
    const revisited = vi.fn();
    const off = onConversationRevisited("conv-1", revisited);
    render(<NotificationsBell />);
    const bell = await screen.findByRole("button", { name: /^Notifications/ });
    fireEvent.click(bell);
    fireEvent.click(await screen.findByRole("link", { name: /Ana/ }));
    // The route did not change, so nothing else would have closed it.
    await waitFor(() => expect(bell.getAttribute("aria-expanded")).toBe("false"));
    expect(screen.queryByRole("link", { name: /Ana/ })).toBeNull();
    expect(revisited).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(bell);
    off();
  });

  it("refreshes the badge when a thread is read, without waiting for a navigation", async () => {
    render(<NotificationsBell />);
    await screen.findByRole("button", { name: /\b1\b/ });
    unreadCount.mockResolvedValue({ unread_count: 0 });
    act(() => notifyConversationRead());
    await waitFor(() => expect(screen.queryByRole("button", { name: /\b1\b/ })).toBeNull());
  });

  it("refreshes the badge when the tab regains focus", async () => {
    render(<NotificationsBell />);
    await screen.findByRole("button", { name: /\b1\b/ });
    unreadCount.mockResolvedValue({ unread_count: 4 });
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(await screen.findByRole("button", { name: /\b4\b/ })).toBeTruthy();
  });
});
