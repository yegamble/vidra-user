import { describe, expect, it } from "vitest";

import { deviceNumber } from "./device-number";

describe("deviceNumber", () => {
  it("is twelve groups of five digits, the same every time for the same two keys", async () => {
    const number = await deviceNumber("identity-A", "signing-A");
    expect(number).toMatch(/^\d{5}( \d{5}){11}$/);
    expect(await deviceNumber("identity-A", "signing-A")).toBe(number);
  });

  // Two people's apps, and two versions of this app, must show the same digits
  // for the same keys. A change to how the number is made must change this
  // value on purpose (and the label inside the digest with it).
  it("gives a known answer for known keys", async () => {
    expect(await deviceNumber("idk-self", "SGKSELFAAAABBBBCCCCDDDDEEEEFFFF00")).toBe(
      "62202 77623 11889 10883 17890 77683 47630 83240 73701 17329 52724 23404",
    );
  });

  // The identity key is the one sessions are made with. A number that covered
  // only the signing key would still match after that key was swapped.
  it("changes when EITHER key changes", async () => {
    const number = await deviceNumber("identity-A", "signing-A");
    expect(await deviceNumber("identity-B", "signing-A")).not.toBe(number);
    expect(await deviceNumber("identity-A", "signing-B")).not.toBe(number);
  });

  it("does not let one key's text stand in for the other's", async () => {
    expect(await deviceNumber("ab", "c")).not.toBe(await deviceNumber("a", "bc"));
    expect(await deviceNumber("x", "y")).not.toBe(await deviceNumber("y", "x"));
  });

  it("ignores whitespace around a key, which copying one can add", async () => {
    expect(await deviceNumber(" identity-A\n", "signing-A ")).toBe(await deviceNumber("identity-A", "signing-A"));
  });
});
