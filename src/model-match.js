/**
 * Та же ли это модель: сверка новой версии файла с открытой.
 *
 * Нужна команде `update_model`: у модели появились скелет или клипы, а сетка
 * прежняя — покраску можно оставить. Слои держатся за тексели, зоны и лицо —
 * за номера граней, поэтому сверяется грань в грань: место каждого угла и его
 * точка на развёртке, в том же порядке.
 */

import * as THREE from 'three';
import { uvVerdict } from './unwrap.js';
import { buildMeshCache, floodFaces } from './mesh-cache.js';

const UV_EPS = 2e-4;           // меньше половины текселя при 2048

/**
 * Углы граней меша: где стоят и куда смотрят на развёртке.
 *
 * У меша со скелетом положений два: как лежит в файле (привязка) и как стоит
 * в позе покоя. Статичная модель, получившая скелет, совпадает с одним из них —
 * с каким, зависит от того, кто писал файл, поэтому берём оба.
 */
function углы(mesh) {
  const g = mesh.geometry;
  const n = g.index ? g.index.count : g.attributes.position.count;
  const вершина = g.index ? (i) => g.index.getX(i) : (i) => i;
  const uv = g.attributes.uv ? new Float32Array(n * 2) : null;
  const места = [new Float32Array(n * 3)];
  if (mesh.isSkinnedMesh) места.push(new Float32Array(n * 3));
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const k = вершина(i);
    if (uv) { uv[i * 2] = g.attributes.uv.getX(k); uv[i * 2 + 1] = g.attributes.uv.getY(k); }
    if (mesh.isSkinnedMesh) {
      v.fromBufferAttribute(g.attributes.position, k).toArray(места[1], i * 3);
      mesh.getVertexPosition(k, v);
    } else v.fromBufferAttribute(g.attributes.position, k);
    v.applyMatrix4(mesh.matrixWorld).toArray(места[0], i * 3);
  }
  return { n, uv, места };
}

/** Сколько граней разошлось больше допуска. */
function разошлось(a, b, eps, k) {
  const углов = 3 * k;
  let n = 0;
  for (let t = 0; t < a.length; t += углов) {
    for (let i = t; i < t + углов; i++) if (!(Math.abs(a[i] - b[i]) <= eps)) { n++; break; }
  }
  return n;
}

function островов(geometry) {
  const cache = buildMeshCache(geometry);
  if (!cache) return 0;
  const был = new Uint8Array(cache.triCount);
  let n = 0;
  for (let i = 0; i < cache.triCount; i++) {
    if (был[i]) continue;
    for (const x of floodFaces(cache, i, 180, 'uv')) был[x] = 1;
    n++;
  }
  return n;
}

const мешиМодели = (корень) => { const out = []; корень.traverse((o) => { if (o.isMesh) out.push(o); }); return out; };
const описание = (mesh) => {
  const g = mesh.geometry;
  return { name: mesh.name, vertices: g.attributes.position.count,
    triangles: (g.index ? g.index.count : g.attributes.position.count) / 3, uvIslands: g.attributes.uv ? островов(g) : 0 };
};

/**
 * @param {THREE.Object3D} старая открытая модель (в координатах файла)
 * @param {THREE.Object3D} новая только что прочитанная, в сцену не поставлена
 * @returns {{ok: true, order: number[]} | {ok: false, report: object}}
 *   order[i] — какому мешу старой модели соответствует i-й меш новой
 */
export function matchModels(старая, новая) {
  старая.updateWorldMatrix(true, true);
  новая.updateMatrixWorld(true);
  const было = мешиМодели(старая), стало = мешиМодели(новая);
  const отчёт = (differences) => ({ ok: false, report: { project: было.map(описание), file: стало.map(описание), differences } });
  if (было.length !== стало.length) return отчёт([`The project has ${было.length} mesh(es), the file has ${стало.length}.`]);

  const рамка = new THREE.Box3().setFromObject(старая);
  const eps = Math.max(1e-5, рамка.getSize(new THREE.Vector3()).length() * 2e-4);
  const свои = было.map(углы);
  const занят = new Set();
  const order = [], беды = [], пересадить = [];

  стало.forEach((mesh, i) => {
    const у = углы(mesh);
    // Развёртки в файле нет или она негодная — её строила программа: берём ту,
    // что в проекте, если сама сетка та же.
    const своя = у.uv && uvVerdict(mesh.geometry).ok;
    const сверить = (j) => {
      if (занят.has(j) || свои[j].n !== у.n) return null;
      const место = Math.min(...свои[j].места.flatMap((a) => у.места.map((b) => разошлось(a, b, eps, 3))));
      const uv = своя && свои[j].uv ? разошлось(свои[j].uv, у.uv, UV_EPS, 2) : 0;
      return { место, uv };
    };
    const подходит = (j) => { const с = сверить(j); return с && !с.место && !с.uv; };
    let j = подходит(i) ? i : свои.findIndex((_, k) => подходит(k));
    if (j < 0) {
      const с = сверить(i);
      беды.push(с
        ? `Mesh "${mesh.name}": same triangle count, but ${с.место} triangle(s) differ in position and ${с.uv} in UV (or their order changed).`
        : `Mesh "${mesh.name}": ${у.n / 3} triangles in the file, ${(свои[i]?.n || 0) / 3} in the project ("${было[i]?.name}").`);
      return;
    }
    занят.add(j);
    order.push(j);
    if (!своя) пересадить.push([mesh, свои[j].uv]);
  });
  if (беды.length) return отчёт(беды);

  for (const [mesh, uv] of пересадить) {
    const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    mesh.geometry = g;
  }
  return { ok: true, order };
}
