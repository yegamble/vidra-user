// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { forgetPositions, rememberPosition, tabPosition, retainViewer } from "./tab-position";

afterEach(() => {
  forgetPositions();
});

it("defers to newer server progress after starting from a timestamped link", () => {
  rememberPosition("viewer", "video", 3.5, null, 3);
  expect(tabPosition("viewer", "video", 3)).toBe(3.5);
  expect(tabPosition("viewer", "video", 80)).toBeNull();
});

it("isolates accounts and forgets on change, item removal, clear and eviction", () => {
  rememberPosition("a", "1", 2, 0);
  expect(tabPosition("b", "1")).toBeNull();
  retainViewer("b");
  expect(tabPosition("a", "1")).toBeNull();
  rememberPosition("b", "1", 3, 0);
  rememberPosition("b", "2", 4, 0);
  forgetPositions("1");
  expect(tabPosition("b", "1")).toBeNull();
  expect(tabPosition("b", "2")).toBe(4);
  for (let n = 3; n <= 22; n++) rememberPosition("b", String(n), n, 0);
  expect(tabPosition("b", "2")).toBeNull();
  rememberPosition("b", "1", 3, 0);
  forgetPositions();
  expect(tabPosition("b", "1")).toBeNull();
});
