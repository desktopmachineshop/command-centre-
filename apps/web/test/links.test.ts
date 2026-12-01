import { describe, expect, it } from "vitest";
import { linksIn, shortHost, splitLinks } from "../src/links";

describe("splitLinks", () => {
  it("finds the address in a to-do and leaves the words around it", () => {
    const text = "Check in online for EI205. Site: https://webcheckin.aerlingus.com/html/checkIn Booking ref 25WJDW.";
    expect(splitLinks(text)).toEqual([
      { kind: "text", text: "Check in online for EI205. Site: " },
      { kind: "link", text: "https://webcheckin.aerlingus.com/html/checkIn", href: "https://webcheckin.aerlingus.com/html/checkIn" },
      { kind: "text", text: " Booking ref 25WJDW." },
    ]);
  });

  it("drops sentence punctuation after an address but keeps a bracket that belongs to it", () => {
    expect(linksIn("See https://example.com/a.")).toEqual(["https://example.com/a"]);
    expect(linksIn("(https://example.com/a)")).toEqual(["https://example.com/a"]);
    expect(linksIn("https://en.wikipedia.org/wiki/Foo_(bar)")).toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"]);
  });

  it("treats www. addresses as https, lists each address once, and leaves plain words alone", () => {
    expect(linksIn("www.ryanair.com and https://a.com then https://a.com")).toEqual(["https://www.ryanair.com", "https://a.com"]);
    expect(splitLinks("Buy milk")).toEqual([{ kind: "text", text: "Buy milk" }]);
    expect(linksIn("email dave@example.com")).toEqual([]);
  });

  it("names a link by its host", () => {
    expect(shortHost("https://www.aerlingus.com/x")).toBe("aerlingus.com");
  });
});
