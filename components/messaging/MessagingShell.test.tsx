// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/messages" }));
// The rail is the surface that would fire the 403s; stub it so its absence is
// the assertion rather than a network side effect.
vi.mock("./ConversationRail", () => ({
  ConversationRail: () => <div data-testid="rail" />,
}));
vi.mock("@/lib/api", () => ({
  getInstanceCached: vi.fn(() => new Promise(() => {})),
  invalidateInstanceCache: vi.fn(),
}));

import { setInstanceFeaturesForTests } from "@/lib/instance-features";

import { MessagingShell } from "./MessagingShell";

function features(overrides: Record<string, unknown> = {}) {
  return { uploads: true, comments: true, ...overrides } as never;
}

afterEach(() => {
  cleanup();
  setInstanceFeaturesForTests(null);
});

describe("MessagingShell", () => {
  it("keeps the panes usable when in-flow ads and the footer consume the available height", () => {
    setInstanceFeaturesForTests(features({ messaging: true }));
    const css = readFileSync(path.resolve(__dirname, "../../app/globals.css"), "utf8");
    render(
      <>
        <style>{css}</style>
        <div id="main-content">
          <aside style={{ height: "80vh" }} />
          <MessagingShell><div data-testid="thread" /></MessagingShell>
          <footer>Site information</footer>
        </div>
      </>,
    );
    const shell = screen.getByRole("main");
    const panes = screen.getByTestId("thread").closest("[data-messaging-panes]")!;
    // jsdom does not perform layout. Check the computed policy on the real
    // structure; the browser test checks the resulting usable space.
    expect(getComputedStyle(shell.parentElement!).overflowY).toBe("auto");
    expect(parseFloat(getComputedStyle(panes).minHeight)).toBeGreaterThanOrEqual(400);
    expect(getComputedStyle(panes).contain).toBe("size");
  });

  it("says so, and mounts no rail, when the instance discloses messaging: false", () => {
    setInstanceFeaturesForTests(features({ messaging: false }));
    render(
      <MessagingShell>
        <div data-testid="thread" />
      </MessagingShell>,
    );
    expect(screen.queryByTestId("rail")).toBeNull();
    expect(screen.queryByTestId("thread")).toBeNull();
    expect(screen.getByText("Messaging is turned off")).toBeTruthy();
  });

  // Counter-tests: disclosed on, and not disclosed at all, both behave as today.
  it("renders the rail and the thread pane when messaging is disclosed available", () => {
    setInstanceFeaturesForTests(features({ messaging: true }));
    render(
      <MessagingShell>
        <div data-testid="thread" />
      </MessagingShell>,
    );
    expect(screen.getByTestId("rail")).toBeTruthy();
    expect(screen.getByTestId("thread")).toBeTruthy();
  });

  it("renders the rail when the field is absent (a core that predates it)", () => {
    setInstanceFeaturesForTests(features());
    render(
      <MessagingShell>
        <div data-testid="thread" />
      </MessagingShell>,
    );
    expect(screen.getByTestId("rail")).toBeTruthy();
  });
});
