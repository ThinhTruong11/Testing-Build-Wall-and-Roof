// The view cube in the corner of the 3D view. It turns with the house. Click a face, an edge or a
// corner to look from there; drag it to turn the house. The ring underneath shows north.
import * as THREE from 'three';

const SIZE = 150; // px
const EDGE = 0.22; // how far in from its sides a face still counts as an edge or corner

function drawn(px: number, paint: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const g = canvas.getContext('2d')!;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  paint(g);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const face = (label: string) => new THREE.MeshBasicMaterial({
  map: drawn(256, (g) => {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#1d262c';
    g.font = `600 ${label.length > 5 ? 48 : 58}px 'Segoe UI', system-ui, sans-serif`;
    g.fillText(label, 128, 132);
  }),
});

const compass = () => drawn(512, (g) => {
  g.translate(256, 256);
  g.lineWidth = 58;
  g.strokeStyle = '#cdd5da';
  g.beginPath();
  g.arc(0, 0, 220, 0, 2 * Math.PI);
  g.stroke();
  g.font = "600 50px 'Segoe UI', system-ui, sans-serif";
  for (const [i, letter] of ['N', 'E', 'S', 'W'].entries()) {
    g.save();
    g.rotate((i * Math.PI) / 2);
    g.fillStyle = letter === 'N' ? '#b23a2a' : '#3a444c';
    g.fillText(letter, 0, -217);
    g.restore();
  }
});

/** What a direction is called, e.g. "Top front left". Each part of it is -1, 0 or 1. */
function nameOf(d: THREE.Vector3): string {
  const words = [['Bottom', '', 'Top'][d.z + 1], ['front', '', 'back'][d.y + 1], ['left', '', 'right'][d.x + 1]].filter(Boolean).join(' ');
  return words[0].toUpperCase() + words.slice(1);
}

export class ViewCube {
  readonly el = document.createElement('div');
  private renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1.5, 1.5, 1.5, -1.5, 0.1, 20);
  private cube: THREE.Mesh;
  private mark = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xb23a2a, transparent: true, opacity: 0.4, depthTest: false }));

  constructor(on: { pick: (from: THREE.Vector3) => void; turn: (dx: number, dy: number) => void; home: () => void }) {
    this.el.className = 'cube';
    const home = document.createElement('button');
    home.title = 'Back to the starting view';
    home.setAttribute('aria-label', home.title);
    home.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" /></svg>';
    home.addEventListener('click', on.home);
    const canvas = this.renderer.domElement;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(SIZE, SIZE);
    this.el.append(canvas, home);

    // three.js puts box labels upright when Y is up, so the box is made that way and tipped over to Z up
    const box = new THREE.BoxGeometry(1, 1, 1).rotateX(Math.PI / 2);
    this.cube = new THREE.Mesh(box, ['RIGHT', 'LEFT', 'TOP', 'BOTTOM', 'FRONT', 'BACK'].map(face));
    const lines = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: 0x58656e }));
    const ring = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 2.8), new THREE.MeshBasicMaterial({ map: compass(), transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    ring.position.z = -0.5;
    this.mark.visible = false;
    this.mark.renderOrder = 1;
    this.scene.add(ring, this.cube, lines, this.mark);

    let last: [number, number] | null = null;
    let dragged = false;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      last = [e.clientX, e.clientY];
      dragged = false;
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!last) return this.point(this.under(e));
      const [dx, dy] = [e.clientX - last[0], e.clientY - last[1]];
      if (!dragged && Math.hypot(dx, dy) < 4) return;
      dragged = true;
      last = [e.clientX, e.clientY];
      this.point(null);
      on.turn(dx, dy);
    });
    canvas.addEventListener('pointerup', (e) => {
      const from = last && !dragged ? this.under(e) : null;
      last = null;
      this.point(null);
      if (from) on.pick(from);
    });
    canvas.addEventListener('pointercancel', () => (last = null));
    canvas.addEventListener('pointerleave', () => { if (!last) this.point(null); });
  }

  /** Turn to match the main camera. */
  follow(main: THREE.Camera) {
    this.camera.quaternion.copy(main.quaternion);
    this.camera.position.set(0, 0, 5).applyQuaternion(main.quaternion);
    this.camera.updateMatrixWorld();
    this.draw();
  }

  /** The face, edge or corner under the pointer, as the direction to look from. */
  private under(e: PointerEvent): THREE.Vector3 | null {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.camera);
    const p = ray.intersectObject(this.cube, false)[0]?.point;
    const side = (v: number) => (Math.abs(v) > 0.5 - EDGE ? Math.sign(v) : 0);
    return p ? new THREE.Vector3(side(p.x), side(p.y), side(p.z)) : null;
  }

  /** Colour the part under the pointer. */
  private point(d: THREE.Vector3 | null) {
    this.mark.visible = !!d;
    const canvas = this.renderer.domElement;
    canvas.style.cursor = d ? 'pointer' : 'grab';
    canvas.title = d ? nameOf(d) : '';
    if (d) {
      const [x, y, z] = d.toArray();
      const size = (s: number) => (s ? EDGE + 0.02 : 1 - 2 * EDGE);
      const at = (s: number) => s * (0.51 - EDGE / 2);
      this.mark.scale.set(size(x), size(y), size(z));
      this.mark.position.set(at(x), at(y), at(z));
    }
    this.draw();
  }

  private draw() {
    this.renderer.render(this.scene, this.camera);
  }
}
