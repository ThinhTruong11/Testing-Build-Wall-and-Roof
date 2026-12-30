// The drawing area: scene, 3D and floor plan cameras, mouse, and the meshes built from the house.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ViewCube } from './cube';
import { clipPlane, cutFaces, cutLine, type Section } from './section';
import { SLAB_THICKNESS, acrossWall, between, type House, type Leaf, type P2, type P3, type RoofFace } from './house';
import { parapets } from './parapet';

export type Tab = '3d' | 'plan';
export type Part = 'walls' | 'roof' | 'slab' | 'grid';

const MM = 0.001;
/** The starting view: from the front left corner, a little above. */
const HOME = new THREE.Vector3(-0.75, -1, 0.65);
const TURN_MS = 350;

const material = (color: number) => new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
const leafMaterials = { plain: material(0xe3e6e8), brick: material(0xc08872), hebel: material(0xd4d3c6), timber: material(0xe3e6e8) };
const materials = { roof: material(0xb4b4b4), slab: material(0xb9c0c5), timberFloor: material(0xc99a5e), planWall: new THREE.MeshBasicMaterial({ color: 0x7f8b93, transparent: true, opacity: 0.4 }), planWindow: new THREE.MeshBasicMaterial({ color: 0x5aa2cf, transparent: true, opacity: 0.35 }), planSlab: new THREE.MeshBasicMaterial({ color: 0xffffff }), planTimber: new THREE.MeshBasicMaterial({ color: 0xf1e0c4 }), selected: material(0xd9604c), selectedRoof: material(0xd9604c) };
// The roof is a thin sheet, so it is not set back behind its edges: the edges of the walls under it would show through.
for (const m of [materials.roof, materials.selectedRoof]) Object.assign(m, { polygonOffsetFactor: 0, polygonOffsetUnits: 1 });
// The openings themselves: not seen until picked, but there to be clicked on.
const paneMaterial = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
const pickedPane = new THREE.MeshBasicMaterial({ color: 0xd9604c, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
/** parts lit up from the notes, seen through what is in front of them */
const litMaterial = new THREE.MeshBasicMaterial({ color: 0xf08a00, transparent: true, opacity: 0.4, depthTest: false, depthWrite: false });
const litEdgeMaterial = new THREE.LineBasicMaterial({ color: 0xb35c00, transparent: true, depthTest: false });
const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x3a444c });
const cutMaterial = new THREE.MeshBasicMaterial({ color: 0x4a565f, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
const cutEdgeMaterial = new THREE.LineBasicMaterial({ color: 0x1d262c });

/** A triangle soup from flat polygons. */
function polygons(faces: P3[][]): THREE.BufferGeometry {
  const pos: number[] = [];
  for (const f of faces) for (let i = 1; i < f.length - 1; i++) for (const p of [f[0], f[i], f[i + 1]]) pos.push(...p.map((v) => v * MM));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

/** One face of the roof as a flat sheet. It can have inward corners. */
const roofGeometry = ({ plan, under }: RoofFace) => polygons(THREE.ShapeUtils.triangulateShape(plan.map(([x, y]) => new THREE.Vector2(x, y)), []).map((t) => t.map((k) => under[k])));

/** One layer of a wall as a closed solid. */
function leafGeometry({ stations, base }: Leaf): THREE.BufferGeometry {
  const at = ([x, y]: P2, z: number): P3 => [x, y, z];
  const [first, last] = [stations[0], stations[stations.length - 1]];
  const faces: P3[][] = [
    [at(first.p, base), at(first.p, first.top), at(first.q, first.top), at(first.q, base)],
    [at(last.p, base), at(last.q, base), at(last.q, last.top), at(last.p, last.top)],
  ];
  for (let i = 1; i < stations.length; i++) {
    const [a, b] = [stations[i - 1], stations[i]];
    faces.push(
      [at(a.p, base), at(b.p, base), at(b.p, b.top), at(a.p, a.top)],
      [at(a.q, base), at(a.q, a.top), at(b.q, b.top), at(b.q, base)],
      [at(a.p, a.top), at(b.p, b.top), at(b.q, b.top), at(a.q, a.top)],
      [at(a.p, base), at(a.q, base), at(b.q, base), at(b.p, base)],
    );
  }
  return polygons(faces);
}

/** A direction as angles, with Z up. */
const angles = (v: THREE.Vector3) => new THREE.Spherical().setFromVector3(new THREE.Vector3(v.x, v.z, -v.y));

export class HouseView {
  onSelect: (id: string | null) => void = () => {};
  onPointer: (x: number, y: number) => void = () => {};

  private renderer = new THREE.WebGLRenderer({ antialias: true });
  private scene = new THREE.Scene();
  private persp = new THREE.PerspectiveCamera(40, 1, 0.1, 500);
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500);
  /** straight on to one side of the house, as on an elevation: it is put where the 3D camera is each time */
  private flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 500);
  /** the side the house is seen straight on from, until it is turned */
  private straight: THREE.Vector3 | null = null;
  private orbit: OrbitControls;
  private pan: OrbitControls;
  private groups: Record<Part, THREE.Group> = { walls: new THREE.Group(), roof: new THREE.Group(), slab: new THREE.Group(), grid: new THREE.Group() };
  private panes = new THREE.Group();
  private ruler = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x0b7a3b, depthTest: false, transparent: true }));
  /** what the line drawn over the model is: a distance on the floor, or the way a roof face falls */
  private mark: 'none' | 'distance' | 'fall' = 'none';
  private shown: Record<Part, boolean> = { walls: true, roof: true, slab: true, grid: true };
  private tab: Tab = '3d';
  private selected: string | null = null;
  private lit = new Set<string>();
  private lights = new THREE.Group();
  private house: House | null = null;
  /** the storeys each part is on, by its id; empty for a house from one drawing */
  private on = new Map<string, number[]>();
  /** the storeys shown, or null for all */
  private storeys: Set<number> | null = null;
  /** takes the next click as a place on the plan */
  private placing: ((at: P2) => void) | null = null;
  private section: Section | null = null;
  private cut = new THREE.Group();
  private turning = 0;
  private cube = new ViewCube({ pick: (from) => this.look(from), turn: (dx, dy) => this.turn(dx, dy), home: () => this.home() });

  constructor(private host: HTMLElement) {
    const canvas = this.renderer.domElement;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    host.prepend(canvas);
    host.append(this.cube.el);
    this.scene.background = new THREE.Color(0xf4f6f7);
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(-6, -12, 14);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa4ab, 1.7), sun, ...Object.values(this.groups), this.panes, this.cut, this.lights, this.ruler);
    this.ruler.renderOrder = 2;
    this.ruler.frustumCulled = false;
    this.renderer.localClippingEnabled = true;
    const grid = new THREE.GridHelper(60, 60, 0xaab4bb, 0xd9dfe3);
    grid.rotation.x = Math.PI / 2;
    grid.position.z = -SLAB_THICKNESS * MM - 0.005;
    this.groups.grid.add(grid);

    this.persp.up.set(0, 0, 1);
    this.orbit = this.controls(this.persp);
    this.pan = this.controls(this.ortho);
    this.pan.enableRotate = false;
    this.pan.enabled = false;

    let down: [number, number] = [0, 0];
    canvas.addEventListener('pointerdown', (e) => {
      this.stop();
      down = [e.clientX, e.clientY];
    });
    canvas.addEventListener('wheel', () => this.stop(), { capture: true, passive: true });
    canvas.addEventListener('pointerup', (e) => {
      if (e.button === 0 && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) {
        const at = this.placing && this.ray(e).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
        if (at) this.placing!([at.x / MM, at.y / MM]);
        else this.onSelect(this.pick(e));
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      const p = this.ray(e).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
      if (p) this.onPointer(Math.round(p.x / MM), Math.round(p.y / MM));
    });

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.look(HOME, false);
    this.fitPlan();
  }

  /** Show a house, or an empty drawing area. */
  setHouse(h: House | null, on = new Map<string, number[]>()) {
    this.storeys = null;
    this.placing = null;
    this.selected = null;
    this.lit.clear();
    this.rebuild(h, on);
    this.look(HOME, false);
    this.fitPlan();
    this.paint();
  }

  /** Draw the house again after a change, seen from the same place. */
  rebuild(h: House | null, on = new Map<string, number[]>()) {
    this.house = h;
    this.on = on;
    for (const g of [this.groups.walls, this.groups.roof, this.groups.slab, this.panes]) {
      g.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose(); });
      g.clear();
    }
    if (h) this.build(h);
    this.paint();
  }

  private build(h: House) {
    const floorOf = new Map(h.walls.map((w) => [w.id, w.floor]));
    // a layer can be used up by a door moved right into the corner
    const left = ({ stations: s }: Leaf) => Math.hypot(s[s.length - 1].p[0] - s[0].p[0], s[s.length - 1].p[1] - s[0].p[1]) > 1;
    for (const w of h.walls) for (const leaf of w.leaves) if (left(leaf)) this.add('walls', w.id, leafGeometry(leaf), leafMaterials[leaf.material], w.floor);
    for (const o of h.openings ?? []) {
      const floor = floorOf.get(o.wall) ?? 0;
      for (const leaf of o.leaves) this.add('walls', o.id, leafGeometry(leaf), leafMaterials[leaf.material], floor, leaf.base > 0 || o.sill <= 1 ? 'over' : 'under');
      for (const leaf of o.filler) this.add('walls', o.wall, leafGeometry(leaf), leafMaterials[leaf.material], floor);
      const pane = new THREE.Mesh(leafGeometry(between([acrossWall(o.solid)], o.sill, o.head)[0]).translate(0, 0, floor * MM), paneMaterial);
      pane.userData = { id: o.id };
      this.panes.add(pane);
    }
    // not on the floor plan, where it would darken the wall below
    for (const { id, leaves, wall } of parapets(h)) {
      if (this.on.has(wall.id)) this.on.set(id, this.on.get(wall.id)!);
      for (const leaf of leaves) this.add('walls', id, leafGeometry(leaf), leafMaterials[leaf.material], wall.floor, 'over');
    }
    for (const f of h.roof?.faces ?? []) this.add('roof', f.id, roofGeometry(f), materials.roof, f.floor);
    const flat = (p: P2[]) => p.map(([x, y]) => new THREE.Vector2(x * MM, y * MM));
    // the ground is just under the lowest slab
    this.groups.grid.position.z = Math.min(0, ...h.slabs.flatMap((s) => s.parts.map((p) => s.floor + p.top - s.thickness + SLAB_THICKNESS))) * MM;
    for (const s of h.slabs) for (const { outline, holes, top } of s.parts) {
      const shape = new THREE.Shape(flat(outline));
      shape.holes = holes.map((l) => new THREE.Path(flat(l)));
      const solid = new THREE.ExtrudeGeometry(shape, { depth: s.thickness * MM, bevelEnabled: false });
      solid.translate(0, 0, (top - s.thickness) * MM);
      this.add('slab', s.id, solid, s.timber ? materials.timberFloor : materials.slab, s.floor);
    }
  }

  /** Show only some storeys, or null for all of them. */
  showStoreys(which: number[] | null) {
    this.storeys = which && new Set(which);
    this.paint();
  }

  /** Take clicks as places on the plan, or null to pick parts again. */
  takePlace(take: ((at: P2) => void) | null) {
    this.placing = take;
    this.renderer.domElement.style.cursor = take ? 'crosshair' : '';
  }

  /** Is it on a storey that is shown? */
  private isOn = (id: string) => !this.storeys || !this.on.has(id) || this.on.get(id)!.some((s) => this.storeys!.has(s));

  select(id: string | null) {
    this.selected = id;
    this.paint();
  }

  /** Light up parts in the model and on the plan, also where something is in front of them. */
  light(ids: string[]) {
    this.lit = new Set(ids);
    this.paint();
  }

  private paintLights() {
    this.lights.clear();
    for (const g of [this.groups.walls, this.groups.roof, this.groups.slab, this.panes]) g.children.forEach((o, i) => {
      if (!(o instanceof THREE.Mesh) || !this.lit.has(o.userData.id) || !this.isOn(o.userData.id)) return;
      // these share their shapes with the model, so there is nothing of their own to dispose of
      const mesh = new THREE.Mesh(o.geometry, litMaterial);
      mesh.renderOrder = 1;
      this.lights.add(mesh);
      const next = g.children[i + 1];
      if (!(next instanceof THREE.LineSegments)) return;
      const edges = new THREE.LineSegments(next.geometry, litEdgeMaterial);
      edges.renderOrder = 1;
      this.lights.add(edges);
    });
  }

  /** A line on the floor between two points, with a tick at each end; null takes it away. */
  measure(line: [P2, P2] | null, floor = 0) {
    const pos: number[] = [];
    if (line) {
      const [[ax, ay], [bx, by]] = line;
      const long = Math.hypot(bx - ax, by - ay) || 1;
      const [tx, ty] = [(-(by - ay) / long) * 120, ((bx - ax) / long) * 120];
      for (const [x, y] of [[ax, ay], [bx, by], [ax - tx, ay - ty], [ax + tx, ay + ty], [bx - tx, by - ty], [bx + tx, by + ty]]) pos.push(x * MM, y * MM, floor * MM + 0.01);
    }
    this.ruler.geometry.dispose();
    this.ruler.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.mark = line ? 'distance' : 'none';
    this.paint();
  }

  /** An arrow down the middle of a roof face, the way water runs off it. */
  fall(f: RoofFace, thickness: number) {
    const [a, b, c] = THREE.ShapeUtils.triangulateShape(f.plan.map(([x, y]) => new THREE.Vector2(x, y)), [])
      .map((t) => t.map((k) => f.plan[k]))
      .sort((s, t) => Math.abs(THREE.ShapeUtils.area(t.map(([x, y]) => new THREE.Vector2(x, y)))) - Math.abs(THREE.ShapeUtils.area(s.map(([x, y]) => new THREE.Vector2(x, y)))))[0];
    // the middle of the biggest triangle is always on the face
    const mid: P2 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
    const [x0, y0, z0] = f.under[0];
    const steep = Math.tan((f.pitch * Math.PI) / 180);
    const at = (along: number, side: number): number[] => {
      const [x, y] = [mid[0] + f.down[0] * along - f.down[1] * side, mid[1] + f.down[1] * along + f.down[0] * side];
      return [x, y, z0 + f.floor + thickness + 30 - steep * ((x - x0) * f.down[0] + (y - y0) * f.down[1])].map((v) => v * MM);
    };
    this.ruler.geometry.dispose();
    this.ruler.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([at(-500, 0), at(500, 0), at(500, 0), at(250, 150), at(500, 0), at(250, -150)].flat(), 3));
    this.mark = 'fall';
    this.paint();
  }

  show(part: Part, on: boolean) {
    this.shown[part] = on;
    this.paint();
  }

  /** Walls and roof as glass, to see into the house. */
  seeThrough(on: boolean) {
    for (const m of [...Object.values(leafMaterials), materials.roof]) Object.assign(m, { transparent: on, opacity: on ? 0.25 : 1, depthWrite: !on, needsUpdate: true });
    this.draw();
  }

  /** Cut the house, or null for the whole house. It applies to the 3D view only. */
  setSection(s: Section | null) {
    this.section = s;
    this.paint();
  }

  setTab(tab: Tab) {
    this.stop();
    this.tab = tab;
    this.cube.el.hidden = tab === 'plan';
    this.orbit.enabled = tab === '3d';
    this.pan.enabled = tab === 'plan';
    this.paint();
  }

  /** Look at the whole house from a direction, straight on from a side. The camera swings round to it unless told not to. */
  look(from: THREE.Vector3, swing = true) {
    this.stop();
    this.straight = null;
    const side = from.toArray().filter((v) => v).length === 1 ? from.clone().normalize() : null;
    const { centre, radius } = this.bounds();
    const half = THREE.MathUtils.degToRad(this.persp.fov / 2);
    const narrow = Math.min(half, Math.atan(Math.tan(half) * this.persp.aspect));
    const start = this.place();
    const startAt = this.orbit.target.clone();
    const end = angles(from);
    // straight up or down has no left or right of its own: keep north at the top of the screen
    if (!from.x && !from.y) end.theta = angles(new THREE.Vector3(0, -1, 0)).theta;
    end.radius = (radius / Math.sin(narrow)) * 0.92;
    // the short way round
    const round = THREE.MathUtils.euclideanModulo(end.theta - start.theta + Math.PI, 2 * Math.PI) - Math.PI;
    const step = (k: number) => {
      const mix = (a: number, b: number) => a + (b - a) * k;
      if (k === 1) this.straight = side;
      this.orbit.target.lerpVectors(startAt, centre, k);
      this.put(new THREE.Spherical(mix(start.radius, end.radius), mix(start.phi, end.phi), start.theta + round * k));
    };
    if (!swing || matchMedia('(prefers-reduced-motion: reduce)').matches) return step(1);
    const t0 = performance.now();
    const frame = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / TURN_MS));
      this.turning = k < 1 ? requestAnimationFrame(frame) : 0;
      step(k * (2 - k));
    };
    this.turning = requestAnimationFrame(frame);
  }

  /** Back to the starting view. */
  home() {
    this.look(HOME);
  }

  /** Zoom to the whole house, keeping the direction it is seen from. */
  fit() {
    if (this.tab === 'plan') this.fitPlan();
    else this.look(this.straight ?? this.persp.position.clone().sub(this.orbit.target), false);
  }

  /** Turn the house by a drag on the cube. */
  private turn(dx: number, dy: number) {
    this.stop();
    const s = this.place();
    s.theta -= dx * 0.012;
    s.phi -= dy * 0.012;
    this.put(s);
  }

  private stop() {
    cancelAnimationFrame(this.turning);
    this.turning = 0;
  }

  /** Where the 3D camera is, as angles about the point it looks at. */
  private place = () => angles(this.persp.position.clone().sub(this.orbit.target));

  private put(s: THREE.Spherical) {
    s.makeSafe();
    // Spherical measures from Y up; here Z is up
    const v = new THREE.Vector3().setFromSpherical(s);
    this.persp.position.copy(this.orbit.target).add(new THREE.Vector3(v.x, -v.z, v.y));
    this.orbit.update();
    this.draw();
  }

  private fitPlan() {
    const { length, width } = this.house ?? { length: 12000, width: 8000 };
    const [cx, cy] = [(length * MM) / 2, (width * MM) / 2];
    this.ortho.position.set(cx, cy, 100);
    this.pan.target.set(cx, cy, 0);
    this.ortho.zoom = Math.min((this.ortho.right - this.ortho.left) / (length * MM + 3), (this.ortho.top - this.ortho.bottom) / (width * MM + 3));
    this.ortho.updateProjectionMatrix();
    this.pan.update();
    this.draw();
  }

  /** The house as triangles and edges in mm, for a file that shows it on its own. */
  model(): { part: string; color: number; faces: number[]; edges: number[] }[] {
    const mm = (g: THREE.BufferGeometry) => Array.from(g.getAttribute('position').array, (v) => Math.round(v / MM));
    return (['walls', 'roof', 'slab'] as const).flatMap((part) => {
      const { children } = this.groups[part];
      // each mesh is followed by its edges
      return children.flatMap((o, i) => (o instanceof THREE.Mesh ? [{ part, color: (o.userData.base as THREE.MeshLambertMaterial).color.getHex(), faces: mm(o.geometry), edges: mm((children[i + 1] as THREE.LineSegments).geometry) }] : []));
    });
  }

  private bounds() {
    if (!this.house) return { centre: new THREE.Vector3(6, 4, 0), radius: 8 };
    const box = new THREE.Box3().setFromObject(this.groups.walls);
    if (this.house.roof) box.union(new THREE.Box3().setFromObject(this.groups.roof));
    const s = box.getBoundingSphere(new THREE.Sphere());
    return { centre: s.center, radius: s.radius };
  }

  private controls(camera: THREE.Camera) {
    const c = new OrbitControls(camera, this.renderer.domElement);
    // wheel drag pans (with Shift it orbits), right drag orbits, the left button is kept for picking
    c.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: camera === this.ortho ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE };
    c.zoomToCursor = true;
    c.minDistance = 1;
    c.maxDistance = 200;
    c.addEventListener('change', () => this.draw());
    return c;
  }

  private add(part: Part, id: string, geometry: THREE.BufferGeometry, base: THREE.Material, floor: number, at: 'over' | 'under' | null = null) {
    geometry.translate(0, 0, floor * MM);
    const mesh = new THREE.Mesh(geometry, base);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 5), edgeMaterial);
    mesh.userData = { id, base, at };
    edges.userData = { id, at };
    this.groups[part].add(mesh, edges);
  }

  private paint() {
    for (const [part, g] of Object.entries(this.groups) as [Part, THREE.Group][]) {
      // the floor plan looks down on the walls, so the roof is left off it
      g.visible = this.shown[part] && !(part === 'roof' && this.tab === 'plan');
      // nor is the wall over a door or window: there the plan shows an opening
      if (g !== this.groups.grid) for (const o of g.children) o.visible = !(this.tab === 'plan' && o.userData.at === 'over') && this.isOn(o.userData.id);
      for (const o of g.children) if (o instanceof THREE.Mesh) o.material = o.userData.id === this.selected ? (part === 'roof' ? materials.selectedRoof : materials.selected) : this.tab === 'plan' && part === 'walls' ? (o.userData.at ? materials.planWindow : materials.planWall) : this.tab === 'plan' && part === 'slab' ? (o.userData.base === materials.timberFloor ? materials.planTimber : materials.planSlab) : o.userData.base;
    }
    this.ruler.visible = this.mark === 'distance' || (this.mark === 'fall' && this.groups.roof.visible);
    this.panes.visible = this.groups.walls.visible;
    for (const o of this.panes.children) o.visible = this.isOn(o.userData.id);
    for (const o of this.panes.children) (o as THREE.Mesh).material = o.userData.id === this.selected ? pickedPane : paneMaterial;
    this.paintCut();
    this.paintLights();
    this.draw();
  }

  private paintCut() {
    for (const o of this.cut.children) (o as THREE.Mesh).geometry.dispose();
    this.cut.clear();
    const s = this.tab === '3d' ? this.section : null;
    const planes = s ? [clipPlane(s)] : [];
    for (const m of [...Object.values(leafMaterials), materials.roof, materials.slab, materials.timberFloor, materials.selected, materials.selectedRoof, pickedPane, edgeMaterial]) m.clippingPlanes = planes;
    this.ruler.material.clippingPlanes = this.mark === 'fall' ? planes : [];
    if (!s) return;
    for (const g of [this.groups.walls, this.groups.roof, this.groups.slab]) {
      if (!g.visible) continue;
      for (const o of g.children) {
        if (!(o instanceof THREE.Mesh) || !o.visible) continue;
        // a sheet has no inside, so its cut is a line
        if (g === this.groups.roof) {
          this.cut.add(new THREE.LineSegments(cutLine(o.geometry, s), cutEdgeMaterial));
          continue;
        }
        const { faces, edges } = cutFaces(o.geometry, s);
        for (const f of faces) this.cut.add(new THREE.Mesh(f, cutMaterial));
        for (const e of edges) this.cut.add(new THREE.LineLoop(e, cutEdgeMaterial));
      }
    }
  }

  private ray(e: PointerEvent) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const caster = new THREE.Raycaster();
    caster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.camera());
    return caster;
  }

  private pick(e: PointerEvent): string | null {
    const meshes = [this.groups.walls, this.groups.roof, this.groups.slab, this.panes].filter((g) => g.visible).flatMap((g) => g.children.filter((o) => o instanceof THREE.Mesh && o.visible));
    // not the part that is cut away
    const plane = this.section && this.tab === '3d' ? clipPlane(this.section) : null;
    return this.ray(e).intersectObjects(meshes, false).find((h) => !plane || plane.distanceToPoint(h.point) >= 0)?.object.userData.id ?? null;
  }

  private camera(): THREE.Camera {
    if (this.tab !== '3d') return this.ortho;
    const way = this.persp.position.clone().sub(this.orbit.target);
    const far = way.length();
    way.normalize();
    // turned by the mouse, it is seen with depth again
    if (this.straight && way.distanceTo(this.straight) > 1e-3) this.straight = null;
    if (!this.straight) return this.persp;
    // the same size as with depth, at the point looked at; far enough back to have nothing behind it
    const high = far * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    const wide = high * this.persp.aspect;
    Object.assign(this.flat, { left: -wide, right: wide, top: high, bottom: -high });
    this.flat.quaternion.copy(this.persp.quaternion);
    this.flat.position.copy(this.orbit.target).addScaledVector(way, 250);
    this.flat.updateProjectionMatrix();
    this.flat.updateMatrixWorld();
    return this.flat;
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    Object.assign(this.ortho, { left: -w / 200, right: w / 200, top: h / 200, bottom: -h / 200 });
    this.ortho.updateProjectionMatrix();
    this.draw();
  }

  private draw() {
    this.renderer.render(this.scene, this.camera());
    if (this.tab === '3d') this.cube.follow(this.persp);
  }
}
