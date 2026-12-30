// Cutting the house with a section plane: which side is kept, and the solid faces left by the cut.
import * as THREE from 'three';

/** horizontal: height above the floor. front, left: distance from that outside wall face. */
export type SectionPlane = 'horizontal' | 'front' | 'left';

export interface Section {
  plane: SectionPlane;
  /** mm */
  distance: number;
  /** keep the other side of the cut */
  swap: boolean;
}

const MM = 0.001;
// The cut is moved by this much (m) so it never runs exactly along a face or a ridge.
const NUDGE = 0.00005;
const SAME = 0.00002;
const AXIS: Record<SectionPlane, 0 | 1 | 2> = { left: 0, front: 1, horizontal: 2 };

const cutAt = (s: Section) => s.distance * MM + NUDGE;

/** The plane three.js clips with. It keeps the part below a horizontal cut, and behind an upright one. */
export function clipPlane(s: Section): THREE.Plane {
  const keep = (s.plane === 'horizontal' ? -1 : 1) * (s.swap ? -1 : 1);
  const normal = new THREE.Vector3().setComponent(AXIS[s.plane], keep);
  return new THREE.Plane(normal, -keep * cutAt(s));
}

/** The short lines a cut makes through the triangles of a mesh, as points in the plane's own two axes. */
function pieces(g: THREE.BufferGeometry, axis: number, at: number): [THREE.Vector2, THREE.Vector2][] {
  const [u, v] = [0, 1, 2].filter((i) => i !== axis);
  const pos = g.getAttribute('position');
  const count = g.index ? g.index.count : pos.count;
  const corner = (i: number) => new THREE.Vector3().fromBufferAttribute(pos, g.index ? g.index.getX(i) : i);
  const found: [THREE.Vector2, THREE.Vector2][] = [];
  for (let i = 0; i < count; i += 3) {
    const tri = [corner(i), corner(i + 1), corner(i + 2)];
    const hits: THREE.Vector2[] = [];
    tri.forEach((a, k) => {
      const b = tri[(k + 1) % 3];
      const [da, db] = [a.getComponent(axis) - at, b.getComponent(axis) - at];
      if (da > 0 === db > 0) return;
      const p = a.clone().lerp(b, da / (da - db));
      hits.push(new THREE.Vector2(p.getComponent(u), p.getComponent(v)));
    });
    if (hits.length === 2 && hits[0].distanceTo(hits[1]) > SAME) found.push([hits[0], hits[1]]);
  }
  return found;
}

/** The closed outlines a cut makes through a solid mesh. */
function outlines(g: THREE.BufferGeometry, axis: number, at: number): THREE.Vector2[][] {
  let left = pieces(g, axis, at);
  // join the pieces end to end
  const loops: THREE.Vector2[][] = [];
  while (left.length) {
    const [first, ...rest] = left;
    left = rest;
    const loop = [first[0], first[1]];
    for (;;) {
      const end = loop[loop.length - 1];
      const i = left.findIndex(([p, q]) => p.distanceTo(end) < SAME || q.distanceTo(end) < SAME);
      if (i < 0) break;
      const [[p, q]] = left.splice(i, 1);
      loop.push(p.distanceTo(end) < SAME ? q : p);
    }
    if (loop.length > 3 && loop[0].distanceTo(loop[loop.length - 1]) < SAME * 5) loops.push(loop.slice(0, -1));
  }
  return loops;
}

function inside(p: THREE.Vector2, loop: THREE.Vector2[]): boolean {
  let odd = false;
  loop.forEach((a, i) => {
    const b = loop[(i + 1) % loop.length];
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y)) odd = !odd;
  });
  return odd;
}

/** back from the plane's two axes to the house */
function place(flat: THREE.BufferGeometry, axis: number, at: number): THREE.BufferGeometry {
  const pos = flat.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const p = [pos.getX(i), pos.getY(i)];
    p.splice(axis, 0, at);
    pos.setXYZ(i, p[0], p[1], p[2]);
  }
  return flat;
}

/** The line of a cut through a thin sheet, as pairs of points. */
export function cutLine(g: THREE.BufferGeometry, s: Section): THREE.BufferGeometry {
  const ends = pieces(g, AXIS[s.plane], cutAt(s)).flat();
  return place(new THREE.BufferGeometry().setFromPoints(ends.map((p) => new THREE.Vector3(p.x, p.y, 0))), AXIS[s.plane], cutAt(s));
}

/** The solid faces of a cut through one mesh, and their edges. */
export function cutFaces(g: THREE.BufferGeometry, s: Section): { faces: THREE.BufferGeometry[]; edges: THREE.BufferGeometry[] } {
  const axis = AXIS[s.plane];
  const at = cutAt(s);
  const loops = outlines(g, axis, at);
  // an outline inside another one is a hole in it, as where a hip roof is cut level
  const around = loops.map((l) => loops.filter((o) => o !== l && inside(l[0], o)));
  const faces = loops.flatMap((outer, i) => {
    if (around[i].length % 2) return [];
    const shape = new THREE.Shape(outer);
    shape.holes = loops.filter((_, k) => around[k].length === around[i].length + 1 && around[k].includes(outer)).map((l) => new THREE.Path(l));
    return [place(new THREE.ShapeGeometry(shape), axis, at)];
  });
  return { faces, edges: loops.map((l) => place(new THREE.BufferGeometry().setFromPoints(l.map((p) => new THREE.Vector3(p.x, p.y, 0))), axis, at)) };
}
