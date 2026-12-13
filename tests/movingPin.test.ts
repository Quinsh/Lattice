import assert from "node:assert/strict";
import { it } from "node:test";
import { SpaceSimulation, type PhysicsCardNode } from "../src/engine/physics2d.ts";

function card(id: string, x: number, pinned = false): PhysicsCardNode {
  return { id, x, y: 0, width: 70, height: 36, pinned, hasSavedPosition: true };
}
const west = card("west", -1000, true);
const east = card("east", 1000, true);
const held = { ...west, x: -975, y: 10 };
const rows = [held, east, card("a", -892), card("b", 890), card("unrelated", 0)];

it("reassesses every note and moves only the isolated pin's full-precision winners", () => {
  for (const mode of ["instant", "space"] as const) {
    const inspected: string[] = [];
    const pinCandidates = {
      get(id: string) {
        inspected.push(id);
        if (id === "unrelated") return [];
        const [first, second] = id === "a" ? [west, east] : [east, west];
        return [
          { id: first.id, similarity: .6 + Number.EPSILON, rawCosine: .6 },
          { id: second.id, similarity: .6, rawCosine: .8 },
        ];
      },
    };
    const sim = new SpaceSimulation(rows, [{ source: "a", target: "b", similarity: .9 }],
      { mode, pinOrigin: west, pinCandidates });
    const positions = () => sim.settleAll().map(n => [n.x, n.y]);
    assert.deepEqual(positions(), [[-975,10], [1000,0], [-867,10], [890,0], [0,0]]);
    assert.deepEqual(inspected, ["a", "b", "unrelated"]);
    if (mode === "space") {
      sim.nodes[0].x = -1050;
      sim.settled = false;
      assert.deepEqual(positions(), [[-1050,10], [1000,0], [-942,10], [890,0], [0,0]]);
    }
  }
});

it("uses ordinary gravity when another card is in the path or a peer can pull across the gap", () => {
  const edges = [{source:"west", target:"a", similarity:.7}, {source:"east", target:"b", similarity:.7}];
  for (const blocked of [false, true]) {
    const nodes = blocked ? [{...held, x: 500}, ...rows.slice(1)] : rows;
    const links = blocked ? edges : [...edges, { source: "a", target: "unrelated", similarity: .65 }];
    const normal = new SpaceSimulation(nodes, links).settleAll();
    const moved = new SpaceSimulation(nodes, links, { pinOrigin: west }).settleAll();
    assert.deepEqual(moved, normal);
  }
});

it("falls back before a lopsided group crosses the halfway point to another pin", () => {
  for (const moving of [true, false]) {
    const follower = card("outer", moving ? -570 : 570);
    const nodes = [{ ...west, x: 300 }, east, follower];
    const links = [{ source: moving ? west.id : east.id, target: follower.id, similarity: .74 }];
    const normal = new SpaceSimulation(nodes, links).settleAll();
    const moved = new SpaceSimulation(nodes, links, { pinOrigin: west }).settleAll();
    assert.deepEqual(moved, normal);
    assert.ok(moving ? moved[2].x < 650 : moved[2].x > 650);
  }
});
