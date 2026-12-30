import { describe, expect, it } from "vitest";

import {
  IDENTITY_VIEW,
  MAX_ZOOM,
  MIN_ZOOM,
  assignColorSlots,
  mapDocuments,
  nearestPoint,
  nestSections,
  panBy,
  project,
  visibleRows,
  wheelFactor,
  zoomAt,
} from "@/lib/explore";
import type { MapPoint } from "@/lib/types";

describe("nestSections", () => {
  it("nests flat heading paths, creating missing parents and summing totals", () => {
    const tree = nestSections([
      { path: ["Leave", "Parental leave"], parents: 2, children: 6 },
      { path: ["Leave"], parents: 1, children: 2 },
      { path: ["Leave", "Sick leave"], parents: 1, children: 3 },
      { path: ["Pay", "Bonus", "Timing"], parents: 1, children: 1 },
    ]);
    expect(tree.map((n) => n.name)).toEqual(["Leave", "Pay"]);
    const leave = tree[0];
    expect(leave.parents).toBe(1);
    expect(leave.totalParents).toBe(4);
    expect(leave.totalChildren).toBe(11);
    expect(leave.nodes.map((n) => n.name)).toEqual(["Parental leave", "Sick leave"]);
    const pay = tree[1];
    expect(pay.parents).toBe(0);
    expect(pay.totalParents).toBe(1);
    expect(pay.nodes[0].nodes[0].key).toBe("Pay › Bonus › Timing");
  });

  it("sums duplicate paths and buckets empty paths", () => {
    const tree = nestSections([
      { path: ["A"], parents: 1, children: 1 },
      { path: [" A "], parents: 2, children: 2 },
      { path: [], parents: 3, children: 4 },
    ]);
    expect(tree).toHaveLength(2);
    expect(tree[0].totalParents).toBe(3);
    expect(tree[1].name).toBe("(No heading)");
  });
});

describe("visibleRows", () => {
  const nodes = [{ id: "a", children: [{ id: "a1" }, { id: "a2", children: [{ id: "a2x" }] }] }, { id: "b" }];
  it("only walks into expanded nodes and records level and parent", () => {
    expect(visibleRows(nodes, new Set()).map((r) => r.node.id)).toEqual(["a", "b"]);
    const rows = visibleRows(nodes, new Set(["a", "a2"]));
    expect(rows.map((r) => [r.node.id, r.level, r.parentId])).toEqual([
      ["a", 1, null],
      ["a1", 2, "a"],
      ["a2", 2, "a"],
      ["a2x", 3, "a2"],
      ["b", 1, null],
    ]);
  });
});

describe("colour slots", () => {
  it("assigns three slots in list order and folds the rest into Other", () => {
    const slots = assignColorSlots([
      { document_id: "d1" },
      { document_id: "d2" },
      { document_id: "d1" },
      { document_id: "d3" },
      { document_id: "d4" },
    ]);
    expect([...slots.entries()]).toEqual([
      ["d1", 0],
      ["d2", 1],
      ["d3", 2],
      ["d4", -1],
    ]);
  });

  it("legend documents keep server order, count points and add unknown ones", () => {
    const p = (id: string, doc: string): MapPoint => ({
      id,
      document_id: doc,
      title: doc.toUpperCase(),
      version_no: 1,
      section: null,
      snippet: "",
      x: 0,
      y: 0,
      z: 0,
    });
    const docs = mapDocuments(
      [
        { document_id: "b", title: "B" },
        { document_id: "a", title: "A" },
      ],
      [p("1", "a"), p("2", "a"), p("3", "b"), p("4", "c")],
    );
    expect(docs).toEqual([
      { document_id: "b", title: "B", count: 1 },
      { document_id: "a", title: "A", count: 2 },
      { document_id: "c", title: "C", count: 1 },
    ]);
  });
});

describe("zoom and pan", () => {
  const size = { width: 400, height: 300 };

  it("projects the unit square into the padded plot with y up", () => {
    expect(project(0, 0, IDENTITY_VIEW, size)).toEqual([200, 150]);
    // unit = min(400, 300)/2 - 24 = 126
    expect(project(1, 1, IDENTITY_VIEW, size)).toEqual([326, 24]);
  });

  it("keeps the point under the cursor fixed while zooming", () => {
    const before = project(0.3, -0.4, IDENTITY_VIEW, size);
    const v = zoomAt(IDENTITY_VIEW, 2, before[0], before[1], size);
    const after = project(0.3, -0.4, v, size);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
    expect(v.k).toBe(2);
  });

  it("clamps the zoom", () => {
    expect(zoomAt(IDENTITY_VIEW, 1000, 0, 0, size).k).toBe(MAX_ZOOM);
    expect(zoomAt(IDENTITY_VIEW, 0.0001, 0, 0, size).k).toBe(MIN_ZOOM);
  });

  it("pans in screen pixels", () => {
    const v = panBy(IDENTITY_VIEW, 10, -5);
    expect(project(0, 0, v, size)).toEqual([210, 145]);
  });

  it("wheel up zooms in, wheel down zooms out", () => {
    expect(wheelFactor(-100)).toBeGreaterThan(1);
    expect(wheelFactor(100)).toBeLessThan(1);
    expect(wheelFactor(1, 1)).toBeCloseTo(wheelFactor(16));
  });
});

describe("nearestPoint", () => {
  const screen: [number, number][] = [
    [10, 10],
    [50, 50],
    [52, 50],
  ];
  it("finds the closest point within the radius", () => {
    expect(nearestPoint(screen, 53, 50)).toBe(2);
    expect(nearestPoint(screen, 12, 9)).toBe(0);
    expect(nearestPoint(screen, 200, 200)).toBe(-1);
  });
  it("respects the include filter", () => {
    expect(nearestPoint(screen, 53, 50, 16, (i) => i !== 2)).toBe(1);
  });
});
