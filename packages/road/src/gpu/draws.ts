import { BufferAttribute, BufferGeometry, Mesh, type Material, type Object3D } from "three/webgpu";
import { float, instanceIndex, select, storage, uniform } from "three/tsl";
import type { Node } from "three/webgpu";
import { DRAWS, drawIndex, verticesOf, type Buffers, type Draw } from "./buffers.js";

// The meshes of a Roads: one per indirect draw, sharing a material per kind of surface, each pulling its instances from
// its list and its vertices from the pools. What differs between the meshes of a material, the draw and its list, the
// shaders read from per-object uniforms, so each material compiles one pipeline.

interface DrawOf {
  draw: number;
  start: number;
  quads: number;
}

const draws = new WeakMap<Object3D, DrawOf>();
function of(object: Object3D | null): DrawOf {
  const draw = object && draws.get(object);
  if (!draw) throw new Error("Roads: a road material draws only the meshes of a Roads");
  return draw;
}

/** Which draw the mesh being drawn is (see DRAWS). */
const drawNode = uniform(0, "uint").onObjectUpdate(({ object }) => of(object).draw);
/** Where the mesh's list starts. */
const startNode = uniform(0, "uint").onObjectUpdate(({ object }) => of(object).start);
/** Quads along a segment for the mesh's bucket. */
export const quadsNode = uniform(1).onObjectUpdate(({ object }) => of(object).quads);

/** The list entry of the instance being drawn. */
export function entryNode(buffers: Buffers): Node<"uint"> {
  const lists = storage(buffers.lists, "uint", 0).setName("roadLists").toReadOnly();
  return lists.element(startNode.add(instanceIndex)).toVar();
}

/** Whether the mesh being drawn is any of `names`. */
export const isDraw = (...names: Draw[]): Node<"bool"> => names.map((name) => drawNode.equal(drawIndex(name))).reduce((any, is) => any.or(is));

/**
 * A quad's corner from the vertex index, two triangles facing up when `along` runs along a way and `across` to its
 * right: 0 (0,0), 1 (0,1), 2 (1,0), then 3 (1,0), 4 (0,1), 5 (1,1).
 */
export function corner(vertex: Node<"uint">): { along: Node<"float">; across: Node<"float"> } {
  const c = vertex.mod(6);
  return {
    along: select(c.equal(2).or(c.equal(3)).or(c.equal(5)), float(1), float(0)),
    across: select(c.equal(1).or(c.equal(4)).or(c.equal(5)), float(1), float(0)),
  };
}

/** A mesh for each of `names`, with `material`, each drawing from its list through the indirect arguments. */
export function drawMeshes(buffers: Buffers, names: readonly Draw[], material: Material): Mesh[] {
  return names.map((name) => {
    const index = drawIndex(name);
    const draw = DRAWS[index];
    if (!draw) throw new Error(`Roads: no draw ${name}`);
    const vertices = verticesOf(draw);
    // Vertices come from the pools: the attributes only give the pipeline its layout and three its counts.
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(vertices * 3), 3));
    geometry.setAttribute("normal", new BufferAttribute(new Float32Array(vertices * 3), 3));
    geometry.setIndirect(buffers.args, index * 16);
    const mesh = new Mesh(geometry, material);
    mesh.name = `road ${name}`;
    mesh.frustumCulled = false;
    draws.set(mesh, { draw: index, start: buffers.starts[index] ?? 0, quads: draw.quads });
    return mesh;
  });
}
