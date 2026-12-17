import { Box3, Group, StorageBufferAttribute, StorageInstancedBufferAttribute, type Object3DEventMap } from "three/webgpu";

/**
 * A range of a repeat's instances, as @drawcall/lod's `clusters` take it: those of one leaf tile, inside
 * `boundingBox` in the repeat's space, at scale 1. The u32 at `liveCount.index` of `liveCount.attribute`, which the GPU
 * writes, says how many from `start` are live; an empty box holds none.
 */
export interface RepeatCluster {
  start: number;
  count: number;
  boundingBox: Box3;
  minScale: number;
  maxScale: number;
  liveCount: { attribute: StorageBufferAttribute; index: number };
}

export interface RoadRepeatEventMap extends Object3DEventMap {
  /** `clusters` changed in place: tell a Lod drawing them with `clustersNeedUpdate`. */
  clusterschange: object;
}

/**
 * The instances of one repeat name, written by the GPU as the leaf tiles carrying them arrive, and cleared as they
 * leave: the shape three's InstancedMesh and @drawcall/lod take, `instanceMatrix` with unit-scale placements and
 * `instanceColor` of four floats per instance. Nothing comes back to the CPU. It moves to keep its instances near the
 * camera, so add what draws them as its child.
 */
export class RoadRepeat extends Group<RoadRepeatEventMap> {
  readonly instanceMatrix: StorageInstancedBufferAttribute;
  readonly instanceColor: StorageInstancedBufferAttribute;
  /** How many instances it holds at most: a block for each leaf tile placing them. */
  readonly count: number;
  /** A cluster for each leaf tile placing instances, sharing one u32 per cluster of live counts. */
  readonly clusters: RepeatCluster[];

  /** @internal */
  constructor(
    name: string,
    /** @internal Instances per leaf tile at most: each cluster's count. */
    readonly blockSize: number,
    blocks: number,
    /** @internal Radius around an instance's origin that its object fits in. */
    readonly extent: number,
  ) {
    super();
    this.name = name;
    this.count = blockSize * blocks;
    this.instanceMatrix = new StorageInstancedBufferAttribute(new Float32Array(Math.max(this.count, 1) * 16), 16);
    this.instanceColor = new StorageInstancedBufferAttribute(new Float32Array(Math.max(this.count, 1) * 4), 4);
    const attribute = new StorageBufferAttribute(new Uint32Array(Math.max(blocks, 1)), 1);
    this.clusters = Array.from({ length: blocks }, (_, index) => ({
      start: index * blockSize,
      count: blockSize,
      boundingBox: new Box3(),
      minScale: 1,
      maxScale: 1,
      liveCount: { attribute, index },
    }));
  }

  /** A repeat's instances are its Roads' to place: draw them with what you add to it rather than a clone of it. */
  override clone(): this {
    throw new Error(`RoadRepeat ${this.name}: a repeat is not cloned; add what draws its instances to it`);
  }

  override copy(): this {
    throw new Error(`RoadRepeat ${this.name}: a repeat is not copied; add what draws its instances to it`);
  }

  /** Free its GPU buffers. */
  dispose(): void {
    this.instanceMatrix.dispose();
    this.instanceColor.dispose();
    this.clusters[0]?.liveCount.attribute.dispose();
  }
}
