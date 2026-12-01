import { describe, expect, it } from "vitest";
import type { BusinessList, TodoSection } from "../src/api";
import { menuDirection, placesOf } from "../src/pages/Today";
import { type DragSource, resolveDrop } from "../src/sortable";

const item = (over: Partial<Extract<DragSource, { kind: "item" }>> = {}): DragSource => ({ kind: "item", id: "a", vertical: "personal", listId: "home", index: 0, ...over });
const section = (over: Partial<Extract<DragSource, { kind: "section" }>> = {}): DragSource => ({ kind: "section", id: "s1", vertical: "dms", parentId: null, index: 0, ...over });

describe("resolveDrop: dragging a to-do", () => {
  it("places it before or after a row, counting from the list with it taken out", () => {
    // Home: [a, b, c]. a after c → index 2 (b, c, a).
    expect(resolveDrop(item(), { kind: "item", id: "c", vertical: "personal", listId: "home", index: 2, edge: "after" })).toEqual({
      type: "item",
      id: "a",
      to: { listId: "home", vertical: "personal", index: 2 },
    });
    // c before a → index 0.
    expect(resolveDrop(item({ id: "c", index: 2 }), { kind: "item", id: "a", vertical: "personal", listId: "home", index: 0, edge: "before" })).toMatchObject({ to: { index: 0 } });
    // Where it already is: nothing to do.
    expect(resolveDrop(item(), { kind: "item", id: "b", vertical: "personal", listId: "home", index: 1, edge: "before" })).toBeNull();
    expect(resolveDrop(item(), { kind: "item", id: "a", vertical: "personal", listId: "home", index: 0, edge: "after" })).toBeNull();
  });

  it("moves it into another section, business or day", () => {
    expect(resolveDrop(item(), { kind: "item", id: "x", vertical: "dms", listId: null, index: 3, edge: "before" })).toEqual({ type: "item", id: "a", to: { listId: null, vertical: "dms", index: 3 } });
    expect(resolveDrop(item(), { kind: "section", id: "garden", vertical: "personal", parentId: null, index: 1, edge: "into" })).toEqual({
      type: "item",
      id: "a",
      to: { listId: "garden", vertical: "personal" },
    });
    expect(resolveDrop(item(), { kind: "section", id: "home", vertical: "personal", parentId: null, index: 0, edge: "into" })).toBeNull();
    expect(resolveDrop(item(), { kind: "business", vertical: "dms" })).toEqual({ type: "item", id: "a", to: { listId: null, vertical: "dms" } });
    expect(resolveDrop(item({ index: null }), { kind: "focus" })).toEqual({ type: "due-today", id: "a" });
  });
});

describe("resolveDrop: dragging a section", () => {
  it("puts it inside another, or before or after one, within its business", () => {
    expect(resolveDrop(section(), { kind: "section", id: "s2", vertical: "dms", parentId: null, index: 1, edge: "into" })).toEqual({ type: "section", id: "s1", to: { parentId: "s2" } });
    expect(resolveDrop(section(), { kind: "section", id: "s3", vertical: "dms", parentId: null, index: 2, edge: "after" })).toEqual({ type: "section", id: "s1", to: { parentId: null, index: 2 } });
    expect(resolveDrop(section({ parentId: "s2", index: 0 }), { kind: "section", id: "s3", vertical: "dms", parentId: null, index: 2, edge: "before" })).toEqual({
      type: "section",
      id: "s1",
      to: { parentId: null, index: 2 },
    });
    // Onto the business: to the top level (when it isn't there already).
    expect(resolveDrop(section({ parentId: "s2" }), { kind: "business", vertical: "dms" })).toEqual({ type: "section", id: "s1", to: { parentId: null } });
    expect(resolveDrop(section(), { kind: "business", vertical: "dms" })).toBeNull();
  });

  it("refuses another business, itself, rows and Focus", () => {
    expect(resolveDrop(section(), { kind: "section", id: "p1", vertical: "personal", parentId: null, index: 0, edge: "into" })).toBeNull();
    expect(resolveDrop(section(), { kind: "section", id: "s1", vertical: "dms", parentId: null, index: 0, edge: "into" })).toBeNull();
    expect(resolveDrop(section(), { kind: "item", id: "x", vertical: "dms", listId: null, index: 0, edge: "before" })).toBeNull();
    expect(resolveDrop(section(), { kind: "focus" })).toBeNull();
    expect(resolveDrop(section({ parentId: "s2" }), { kind: "section", id: "s2", vertical: "dms", parentId: null, index: 0, edge: "into" })).toBeNull();
  });
});

describe("placesOf", () => {
  const sec = (id: string, name: string, sections: TodoSection[] = []): TodoSection => ({
    id, vertical: "dms", name, parentId: null, path: name, position: 0, openCount: 0, doneCount: 0, items: [], sections,
  });
  it("lists the top of each business's list, then its sections in tree order", () => {
    const lists: BusinessList[] = [{ vertical: "dms", items: [], sections: [sec("a", "Accounting", [sec("v", "VAT")]), sec("s", "Sales")] }];
    expect(placesOf(lists, ["personal", "dms"]).map((p) => [p.vertical, p.listId, p.label, p.depth])).toEqual([
      ["personal", null, "Top of the list", 0],
      ["dms", null, "Top of the list", 0],
      ["dms", "a", "Accounting", 0],
      ["dms", "v", "VAT", 1],
      ["dms", "s", "Sales", 0],
    ]);
  });
});

describe("menuDirection", () => {
  // A phone: top bar to 56, tab bar and lesson player from 680.
  const band = { top: 56, bottom: 680 };
  it("opens down when the menu fits above the bars at the bottom", () => {
    expect(menuDirection({ top: 200, bottom: 232 }, 180, band)).toEqual({ dir: "down", maxHeight: 440 });
  });
  it("opens up when the bars at the bottom would cover it", () => {
    expect(menuDirection({ top: 600, bottom: 632 }, 180, band)).toEqual({ dir: "up", maxHeight: 536 });
  });
  it("takes the roomier side, capped, when it fits on neither", () => {
    expect(menuDirection({ top: 300, bottom: 332 }, 400, { top: 56, bottom: 600 })).toEqual({ dir: "down", maxHeight: 260 });
    expect(menuDirection({ top: 400, bottom: 432 }, 400, { top: 56, bottom: 600 })).toEqual({ dir: "up", maxHeight: 336 });
  });
});
