// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SitePageMenu } from "./SitePageMenu";

afterEach(cleanup);
it("shows each menu destination in server order, using the custom label when set", () => {
  render(<SitePageMenu pages={[
    { slug: "privacy", title: "Privacy Policy", menu_label: "" },
    { slug: "compliance", title: "Compliance Notice", menu_label: "2257 Compliance" },
  ]} />);
  const links = within(screen.getByRole("navigation", { name: "Site information" })).getAllByRole("link");
  expect(links.map(link => [link.textContent, link.getAttribute("href")])).toEqual([
    ["Code of Conduct", "/about/instance/moderation"],
    ["Privacy Policy", "/p/privacy"],
    ["2257 Compliance", "/p/compliance"],
  ]);
});
it("leaves the shell alone when no menu entries have been published", () => {
  render(<SitePageMenu pages={[]} />);
  expect(screen.queryByRole("navigation")).toBeNull();
});

// One list, two placements, one on screen at a time. The expanded sidebar lists
// these links from sm up (Sidebar.test.tsx), and the stylesheet hides this row
// only while that copy is in the document, so a collapsed rail, theater mode, a
// route with no sidebar and every phone keep the row.
it("is the row the stylesheet hides while the sidebar's copy is on the page", () => {
  render(<SitePageMenu pages={[{ slug: "privacy", title: "Privacy Policy", menu_label: "" }]} />);
  expect(screen.getByRole("navigation", { name: "Site information" }).hasAttribute("data-site-page-row")).toBe(true);

  const css = readFileSync(path.resolve(__dirname, "../app/globals.css"), "utf8");
  // In rem, like the `sm` breakpoint the sidebar itself appears at: a pixel
  // breakpoint parts from it for a reader with a larger browser font, and
  // between the two the rail is hidden yet present, so no copy would show.
  expect(css).toMatch(
    /@media \(width >= 40rem\) \{\s*body:has\(\[data-rail-site-links\]\) \[data-site-page-row\] \{\s*display: none;\s*\}\s*\}/,
  );
  expect(css).not.toMatch(/@media \(min-width: 640px\) \{\s*body:has\(\[data-rail-site-links\]/);
});
