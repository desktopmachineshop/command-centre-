import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("never positions a map pin itself: MapLibre does, and an override shifts it off its place", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const pinRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => sel!.split(",").some((s) => /\.map-(pin|fan-disc)(?!.*::)/.test(s)));
  expect(pinRules.length).toBeGreaterThan(5);
  for (const [, sel, body] of pinRules) expect(body, sel!.trim()).not.toMatch(/(^|[;\s])position\s*:/);
});
