// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Avatar } from "./Avatar";

afterEach(cleanup);

// Every avatar used to load eagerly, including the dozens far below the fold in
// comment lists and grids. Lazy + async is the default; only the one avatar
// that is always above the fold opts back in.
describe("Avatar image loading hints", () => {
  it("lazy-loads and decodes asynchronously by default", () => {
    const { container } = render(<Avatar src="/a.png" name="Ada" />);
    const img = container.querySelector("img");
    expect(img?.getAttribute("loading")).toBe("lazy");
    expect(img?.getAttribute("decoding")).toBe("async");
  });

  it("eager flips loading to eager and keeps async decoding", () => {
    const { container } = render(<Avatar src="/a.png" name="Ada" eager />);
    const img = container.querySelector("img");
    expect(img?.getAttribute("loading")).toBe("eager");
    expect(img?.getAttribute("decoding")).toBe("async");
  });
});
