import type { Job, PointViewport, Position } from "../model";

interface Block {
  route: number;
  lat: Float64Array;
  lon: Float64Array;
  records: Uint32Array;
  west: number;
  east: number;
  south: number;
  north: number;
}

// Spatial lookups use original samples, not vertices retained for drawing lines.
export class MapSpatialIndex {
  private blocks: Block[] = [];
  count = 0;

  add(
    route: number,
    lat: Float64Array,
    lon: Float64Array,
    records: Uint32Array,
  ) {
    const own = <T extends Float64Array | Uint32Array>(a: T) =>
      a.byteLength === a.buffer.byteLength ? a : (a.slice() as T);
    const block = {
      route,
      lat: own(lat),
      lon: own(lon),
      records: own(records),
      west: Infinity,
      east: -Infinity,
      south: Infinity,
      north: -Infinity,
    };
    for (let i = 0; i < lat.length; i++) {
      block.west = Math.min(block.west, lon[i]);
      block.east = Math.max(block.east, lon[i]);
      block.south = Math.min(block.south, lat[i]);
      block.north = Math.max(block.north, lat[i]);
    }
    this.count += lat.length;
    this.blocks.push(block);
  }

  async nearest(
    route: number,
    lat: number,
    lon: number,
    job: Job,
  ): Promise<Position | null> {
    let best: Position | null = null;
    let distance = Infinity;
    const scale = Math.cos((lat * Math.PI) / 180);
    for (const b of this.blocks) {
      await job.yield();
      if (b.route !== route) continue;
      const dy = Math.max(0, b.south - lat, lat - b.north);
      const dx = Math.max(0, b.west - lon, lon - b.east);
      if (dy * dy + (dx * scale) ** 2 > distance) continue;
      for (let i = 0; i < b.records.length; i++) {
        const next = (b.lat[i] - lat) ** 2 + ((b.lon[i] - lon) * scale) ** 2;
        if (next < distance) {
          distance = next;
          best = { lat: b.lat[i], lon: b.lon[i], record: b.records[i] };
        }
      }
    }
    return best;
  }

  async viewport(
    v: PointViewport,
    hidden: number[],
    job: Job,
  ): Promise<Position[][]> {
    const tracks: Position[][] = [];
    const skip = new Set(hidden);
    const occupied = new Set<number>();
    const cols = Math.min(256, Math.max(1, v.columns));
    const rows = Math.min(128, Math.max(1, v.rows));
    if (v.east <= v.west || v.north <= v.south) return tracks;
    for (const b of this.blocks) {
      await job.yield();
      if (
        skip.has(b.route) ||
        b.west > v.east ||
        b.east < v.west ||
        b.north < v.south ||
        b.south > v.north
      )
        continue;
      const points = (tracks[b.route] ??= []);
      for (let i = 0; i < b.records.length; i++) {
        const lat = b.lat[i],
          lon = b.lon[i];
        if (lat < v.south || lat > v.north || lon < v.west || lon > v.east)
          continue;
        const x = Math.min(
          cols - 1,
          Math.floor(((lon - v.west) / (v.east - v.west)) * cols),
        );
        const y = Math.min(
          rows - 1,
          Math.floor(((lat - v.south) / (v.north - v.south)) * rows),
        );
        const key = y * cols + x;
        if (occupied.has(key)) continue;
        occupied.add(key);
        points.push({ lat, lon, record: b.records[i] });
      }
    }
    return tracks;
  }
}
