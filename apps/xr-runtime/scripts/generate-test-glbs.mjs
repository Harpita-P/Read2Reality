// Generates tiny, dependency-free GLB files for the TEMPORARY milestone test scene.
// Not book content. Run: node apps/xr-runtime/scripts/generate-test-glbs.mjs
//
// three's GLTFExporter needs FileReader (browser-only) for binary output, so the
// GLB container is written by hand: positions + normals + uint16 indices and a
// single PBR material per file. Models are ~1 m across, centred on the origin.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = resolve(dirname(fileURLToPath(import.meta.url)), '../public/test-assets');

function box() {
  const faces = [
    { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
    { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
    { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
    { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
    { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
    { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  ];
  const positions = [];
  const normals = [];
  const indices = [];
  for (const { n, u, v } of faces) {
    const base = positions.length / 3;
    for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      for (let k = 0; k < 3; k++) positions.push(0.5 * (n[k] + su * u[k] + sv * v[k]));
      normals.push(...n);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, indices };
}

function sphere(lat = 12, lon = 16, r = 0.5) {
  const positions = [];
  const normals = [];
  const indices = [];
  for (let i = 0; i <= lat; i++) {
    const t = (i / lat) * Math.PI;
    for (let j = 0; j <= lon; j++) {
      const p = (j / lon) * Math.PI * 2;
      const n = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)];
      normals.push(...n);
      positions.push(n[0] * r, n[1] * r, n[2] * r);
    }
  }
  for (let i = 0; i < lat; i++) {
    for (let j = 0; j < lon; j++) {
      const a = i * (lon + 1) + j;
      const b = a + lon + 1;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return { positions, normals, indices };
}

function cone(seg = 20, r = 0.5, h = 1) {
  const positions = [];
  const normals = [];
  const indices = [];
  const slope = Math.hypot(h, r);
  for (let j = 0; j < seg; j++) {
    const p0 = (j / seg) * Math.PI * 2;
    const p1 = ((j + 1) / seg) * Math.PI * 2;
    const pm = (p0 + p1) / 2;
    const base = positions.length / 3;
    positions.push(r * Math.cos(p0), -h / 2, r * Math.sin(p0));
    positions.push(r * Math.cos(p1), -h / 2, r * Math.sin(p1));
    positions.push(0, h / 2, 0);
    for (const p of [p0, p1, pm]) {
      normals.push((h * Math.cos(p)) / slope, r / slope, (h * Math.sin(p)) / slope);
    }
    indices.push(base, base + 1, base + 2);
  }
  const centre = positions.length / 3;
  positions.push(0, -h / 2, 0);
  normals.push(0, -1, 0);
  for (let j = 0; j <= seg; j++) {
    const p = (j / seg) * Math.PI * 2;
    positions.push(r * Math.cos(p), -h / 2, r * Math.sin(p));
    normals.push(0, -1, 0);
  }
  for (let j = 0; j < seg; j++) indices.push(centre, centre + 1 + j, centre + 2 + j);
  return { positions, normals, indices };
}

/** Flip any triangle whose winding disagrees with its vertex normals. */
function fixWinding({ positions, normals, indices }) {
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
    const P = (i) => positions.slice(i * 3, i * 3 + 3);
    const [pa, pb, pc] = [P(a), P(b), P(c)];
    const e1 = pb.map((x, k) => x - pa[k]);
    const e2 = pc.map((x, k) => x - pa[k]);
    const f = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ];
    if (Math.hypot(...f) < 1e-9) continue; // degenerate pole triangle
    const n = [0, 1, 2].map((k) => normals[a * 3 + k] + normals[b * 3 + k] + normals[c * 3 + k]);
    if (f[0] * n[0] + f[1] * n[1] + f[2] * n[2] < 0) {
      indices[t + 1] = c;
      indices[t + 2] = b;
    }
  }
}

const pad4 = (n) => (n + 3) & ~3;

function buildGlb(name, geom, color) {
  fixWinding(geom);
  const pos = new Float32Array(geom.positions);
  const nor = new Float32Array(geom.normals);
  const idx = new Uint16Array(geom.indices);
  const posBytes = pos.byteLength;
  const norBytes = nor.byteLength;
  const idxBytes = idx.byteLength;
  const binLen = pad4(posBytes + norBytes + idxBytes);
  const bin = Buffer.alloc(binLen);
  Buffer.from(pos.buffer).copy(bin, 0);
  Buffer.from(nor.buffer).copy(bin, posBytes);
  Buffer.from(idx.buffer).copy(bin, posBytes + norBytes);

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i++) {
    min[i % 3] = Math.min(min[i % 3], pos[i]);
    max[i % 3] = Math.max(max[i % 3], pos[i]);
  }
  const json = {
    asset: { version: '2.0', generator: 'wonderpages generate-test-glbs' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [
      { name: `${name}-material`, pbrMetallicRoughness: { baseColorFactor: [...color, 1], metallicFactor: 0, roughnessFactor: 0.6 } },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: nor.length / 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: idx.length, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes, byteLength: norBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes + norBytes, byteLength: idxBytes, target: 34963 },
    ],
    buffers: [{ byteLength: binLen }],
  };
  let jsonStr = JSON.stringify(json);
  jsonStr += ' '.repeat(pad4(jsonStr.length) - jsonStr.length);
  const jsonBuf = Buffer.from(jsonStr, 'utf8');
  const total = 12 + 8 + jsonBuf.length + 8 + bin.length;
  const out = Buffer.alloc(total);
  let o = 0;
  out.writeUInt32LE(0x46546c67, o); o += 4; // 'glTF'
  out.writeUInt32LE(2, o); o += 4;
  out.writeUInt32LE(total, o); o += 4;
  out.writeUInt32LE(jsonBuf.length, o); o += 4;
  out.writeUInt32LE(0x4e4f534a, o); o += 4; // 'JSON'
  jsonBuf.copy(out, o); o += jsonBuf.length;
  out.writeUInt32LE(bin.length, o); o += 4;
  out.writeUInt32LE(0x004e4942, o); o += 4; // 'BIN\0'
  bin.copy(out, o);
  return out;
}

mkdirSync(outDir, { recursive: true });
const files = [
  ['cube.glb', 'cube', box(), [0.95, 0.35, 0.25]],
  ['sphere.glb', 'sphere', sphere(), [0.25, 0.55, 0.95]],
  ['cone.glb', 'cone', cone(), [0.3, 0.8, 0.4]],
];
for (const [file, name, geom, color] of files) {
  const buf = buildGlb(name, geom, color);
  writeFileSync(resolve(outDir, file), buf);
  console.log(`${file}: ${buf.length} bytes`);
}
