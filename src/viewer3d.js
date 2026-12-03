// Interactive Three.js 3D street viewer for Orchard Street Parts (103 Orchard Street).
// Uses vendored Three.js (zero CDN) and local embedded glTF 2.0 loader.
// Supports both Orbit mode and eye-level Walk mode along the sidewalk, renders accepted parts
// with projected maker plates, draws clickable open-slot outlines, live states, and replay.
import * as THREE from '../vendor/three.mjs';
import { loadGltfUrl, parseGlbToThreeGroup, parseGltfJsonToThreeGroup } from './gltf-loader.js';
import { workMaker, workTitle } from './part-identity.js';

const PRESETS = {
  overview: { label: 'Street overview', target: [10.17, 6.2, 1.2], radius: 26, azimuth: 0.34, polar: 1.28 },
  stoop: { label: 'Entry stoop', target: [1.0, 0.9, 0.9], radius: 4.0, azimuth: 0.56, polar: 1.36 },
  window: { label: 'Window bay', target: [3.45, 5.12, 0.15], radius: 3.8, azimuth: 0.28, polar: 1.44 },
  balcony: { label: 'Fire escape', target: [15.56, 4.4, 0.55], radius: 5.0, azimuth: 0.46, polar: 1.38 },
  corner: { label: 'Delancey corner', target: [18.8, 1.1, 2.7], radius: 4.5, azimuth: 0.62, polar: 1.34 },
};

const TIER_HEX = {
  starter: 0x2c6e49,
  standard: 0x1d4e89,
  showcase: 0x9c3d1a,
};

function boxEdges(w, h, d) {
  const x = w / 2;
  const y = h / 2;
  const z = d / 2;
  const corners = [
    [-x, -y, -z], [x, -y, -z], [x, y, -z], [-x, y, -z],
    [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z],
  ].map((point) => new THREE.Vector3(...point));
  const segments = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
  return new THREE.BufferGeometry().setFromPoints(segments.map((index) => corners[index]));
}

export function createOrchardViewer(canvas, { onSelectSlot, onCameraMove, onPlatesUpdate, reducedMotion = false } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'default' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe6e1d7);

  const camera = new THREE.PerspectiveCamera(44, 16 / 10, 0.1, 200);

  const hemi = new THREE.HemisphereLight(0xf6f3ec, 0x8e8476, 1.05);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff6e8, 1.55);
  sun.position.set(22, 26, 18);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -22;
  sun.shadow.camera.right = 22;
  sun.shadow.camera.top = 22;
  sun.shadow.camera.bottom = -10;
  scene.add(sun);

  const fill = new THREE.DirectionalLight(0xd9e6f6, 0.55);
  fill.position.set(-14, 10, 14);
  scene.add(fill);

  // 103 Orchard Street retained architectural shell (20.34 m x 16.78 m)
  const shellGroup = new THREE.Group();
  const brickMat = new THREE.MeshStandardMaterial({ color: 0xa6634b, roughness: 0.88, metalness: 0.02 });
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xbcb1a0, roughness: 0.85, metalness: 0.02 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x2b2d30, roughness: 0.72, metalness: 0.15 });
  const sidewalkMat = new THREE.MeshStandardMaterial({ color: 0xc9c3b8, roughness: 0.9, metalness: 0.0 });
  const asphaltMat = new THREE.MeshStandardMaterial({ color: 0x4b4c4e, roughness: 0.92, metalness: 0.0 });

  function addShellBox(w, h, d, x, y, z, mat) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    shellGroup.add(mesh);
  }

  addShellBox(20.34, 16.71, 14.75, 10.17, 8.425, -7.375, brickMat);
  addShellBox(20.4, 0.24, 0.22, 10.17, 3.55, 0.02, stoneMat);
  addShellBox(20.6, 0.36, 0.45, 10.17, 16.65, 0.12, darkMat);
  for (let fl = 0; fl < 4; fl++) {
    const wy = 5.12 + fl * 3.1;
    for (let col = 0; col < 6; col++) {
      const wx = 1.9 + col * 3.25;
      addShellBox(1.02, 1.78, 0.04, wx, wy, 0.005, darkMat);
    }
  }
  addShellBox(30.5, 0.21, 3.4, 8.5, -0.035, 1.7, sidewalkMat);
  addShellBox(40.0, 0.42, 9.0, 10.0, -0.29, 7.9, asphaltMat);
  scene.add(shellGroup);

  const builtGroup = new THREE.Group();
  const ghostGroup = new THREE.Group();
  const previewGroup = new THREE.Group();
  scene.add(builtGroup, ghostGroup, previewGroup);

  const builtMeshes = new Map();
  const ghostMeshes = new Map();
  const itemMeta = new Map();
  const plateAnchors = [];

  // Camera state supporting both Orbit and Walk modes
  const state = {
    mode: 'orbit', // 'orbit' | 'walk'
    target: new THREE.Vector3(...PRESETS.overview.target),
    goalTarget: new THREE.Vector3(...PRESETS.overview.target),
    radius: PRESETS.overview.radius,
    goalRadius: PRESETS.overview.radius,
    azimuth: PRESETS.overview.azimuth,
    goalAzimuth: PRESETS.overview.azimuth,
    polar: PRESETS.overview.polar,
    goalPolar: PRESETS.overview.polar,
    // Eye-level sidewalk walk state
    walkPos: new THREE.Vector3(3.2, 1.72, 5.2),
    goalWalkPos: new THREE.Vector3(3.2, 1.72, 5.2),
    walkYaw: 0.32, // 0 looks toward -Z (facade); positive looks right along Orchard
    goalWalkYaw: 0.32,
    walkPitch: 0.08,
    goalWalkPitch: 0.08,
    selectedId: null,
  };

  function updateCameraTransform(instant = false) {
    const lerp = (instant || reducedMotion) ? 1 : 0.15;
    if (state.mode === 'walk') {
      state.walkPos.lerp(state.goalWalkPos, lerp);
      state.walkYaw += (state.goalWalkYaw - state.walkYaw) * lerp;
      state.walkPitch += (state.goalWalkPitch - state.walkPitch) * lerp;
      camera.position.copy(state.walkPos);
      const lookTarget = new THREE.Vector3(
        state.walkPos.x + Math.sin(state.walkYaw) * Math.cos(state.walkPitch) * 6,
        state.walkPos.y + Math.sin(state.walkPitch) * 6,
        state.walkPos.z - Math.cos(state.walkYaw) * Math.cos(state.walkPitch) * 6,
      );
      camera.lookAt(lookTarget);
      return;
    }
    state.target.lerp(state.goalTarget, lerp);
    state.radius += (state.goalRadius - state.radius) * lerp;
    state.azimuth += (state.goalAzimuth - state.azimuth) * lerp;
    state.polar += (state.goalPolar - state.polar) * lerp;

    const sinP = Math.sin(state.polar);
    camera.position.set(
      state.target.x + state.radius * sinP * Math.sin(state.azimuth),
      state.target.y + state.radius * Math.cos(state.polar),
      state.target.z + state.radius * sinP * Math.cos(state.azimuth),
    );
    camera.lookAt(state.target);
  }

  function resize() {
    const w = canvas.clientWidth || 640;
    const h = canvas.clientHeight || 400;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener('resize', resize);

  const raycaster = { ray: new THREE.Ray(), near: 0, far: Infinity };
  let activePointer = null;
  let movedPx = 0;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('pointerdown', (e) => {
    if (activePointer !== null || e.button !== 0) return;
    activePointer = e.pointerId;
    movedPx = 0;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (activePointer !== e.pointerId) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    movedPx += Math.hypot(dx, dy);
    if (state.mode === 'walk') {
      state.goalWalkYaw -= dx * 0.005;
      state.goalWalkPitch = Math.max(-0.45, Math.min(0.65, state.goalWalkPitch - dy * 0.004));
      onCameraMove?.({ x: state.goalWalkPos.x, y: state.goalWalkPos.y, slot: state.selectedId });
    } else {
      state.goalAzimuth -= dx * 0.006;
      state.goalPolar = Math.max(0.25, Math.min(1.52, state.goalPolar - dy * 0.006));
      onCameraMove?.({ x: state.goalTarget.x, y: state.goalTarget.y, slot: state.selectedId });
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (activePointer !== e.pointerId) return;
    activePointer = null;
    if (movedPx < 6) {
      const rect = canvas.getBoundingClientRect();
      raycaster.ray.origin.copy(camera.position);
      raycaster.ray.direction.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
        0.5,
      ).unproject(camera).sub(camera.position).normalize();
      const hits = [];
      for (const group of [ghostGroup, builtGroup]) {
        group.traverseVisible((object) => {
          if (object.isMesh) object.raycast(raycaster, hits);
        });
      }
      hits.sort((first, second) => first.distance - second.distance);
      for (const hit of hits) {
        let obj = hit.object;
        while (obj && !obj.userData?.itemId) obj = obj.parent;
        if (obj?.userData?.itemId) {
          onSelectSlot?.(obj.userData.itemId);
          break;
        }
      }
    }
  });

  function cancelPointer(e) {
    if (activePointer === e.pointerId) activePointer = null;
  }
  canvas.addEventListener('pointercancel', cancelPointer);
  canvas.addEventListener('lostpointercapture', cancelPointer);

  function clampWalk() {
    state.goalWalkPos.x = Math.max(-3.0, Math.min(23.5, state.goalWalkPos.x));
    state.goalWalkPos.z = Math.max(1.8, Math.min(11.0, state.goalWalkPos.z));
    state.goalWalkPos.y = 1.72;
  }

  function walkStep(alongStreet, towardFacade = 0) {
    if (state.mode !== 'walk') setMode('walk');
    state.goalWalkPos.x += alongStreet;
    state.goalWalkPos.z -= towardFacade;
    clampWalk();
    onCameraMove?.({ x: state.goalWalkPos.x, y: state.goalWalkPos.y, slot: state.selectedId });
  }

  function zoom(delta) {
    if (state.mode === 'walk') {
      walkStep(0, -delta * 0.65);
      return;
    }
    state.goalRadius = Math.max(1.8, Math.min(45, state.goalRadius + delta));
  }

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoom(e.deltaY * 0.01);
  }, { passive: false });

  canvas.addEventListener('keydown', (e) => {
    if (state.mode === 'walk') {
      if (e.key === 'ArrowLeft' || e.key === 'a') walkStep(-1.1, 0);
      else if (e.key === 'ArrowRight' || e.key === 'd') walkStep(1.1, 0);
      else if (e.key === 'ArrowUp' || e.key === 'w') walkStep(0, 0.9);
      else if (e.key === 'ArrowDown' || e.key === 's') walkStep(0, -0.9);
      else return;
      e.preventDefault();
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'a') state.goalAzimuth += 0.14;
    else if (e.key === 'ArrowRight' || e.key === 'd') state.goalAzimuth -= 0.14;
    else if (e.key === 'ArrowUp' || e.key === 'w') zoom(-1.2);
    else if (e.key === 'ArrowDown' || e.key === 's') zoom(1.2);
    else return;
    e.preventDefault();
  });

  function setMode(nextMode) {
    state.mode = nextMode === 'walk' ? 'walk' : 'orbit';
    if (state.mode === 'walk') {
      state.goalWalkPos.set(Math.max(0.5, Math.min(20.0, state.target.x)), 1.72, 5.4);
      state.goalWalkYaw = 0.08;
      state.goalWalkPitch = 0.08;
    }
    return state.mode;
  }

  async function loadCatalogue(items) {
    builtGroup.clear();
    ghostGroup.clear();
    builtMeshes.clear();
    ghostMeshes.clear();
    itemMeta.clear();
    plateAnchors.length = 0;

    for (const item of items) {
      itemMeta.set(item.item_id, item);
      const env = item.spec.envelope;
      const sx = Math.max(0.08, env.max[0] - env.min[0]);
      const sy = Math.max(0.08, env.max[1] - env.min[1]);
      const sz = Math.max(0.08, env.max[2] - env.min[2]);
      const cx = (env.min[0] + env.max[0]) * 0.5;
      const cy = (env.min[1] + env.max[1]) * 0.5;
      const cz = (env.min[2] + env.max[2]) * 0.5;

      const boxGeo = new THREE.BoxGeometry(sx, sy, sz);
      const tierColor = TIER_HEX[item.detail.tier] || 0x1d4e89;
      const fillMat = new THREE.MeshBasicMaterial({
        color: tierColor,
        transparent: true,
        opacity: item.built ? 0.0 : 0.13,
        depthWrite: false,
      });
      const ghost = new THREE.Mesh(boxGeo, fillMat);
      ghost.position.set(cx, cy, cz);
      ghost.userData.itemId = item.item_id;
      const edges = new THREE.LineSegments(
        boxEdges(sx, sy, sz),
        new THREE.LineBasicMaterial({ color: tierColor, transparent: true, opacity: item.built ? 0.15 : 0.78 }),
      );
      ghost.add(edges);
      ghost.userData.edges = edges;
      ghost.visible = !item.built;
      ghostGroup.add(ghost);
      ghostMeshes.set(item.item_id, ghost);

      if (item.built && item.part?.gltfUrl) {
        try {
          const model = await loadGltfUrl(`./${item.part.gltfUrl}`);
          model.userData.itemId = item.item_id;
          builtGroup.add(model);
          builtMeshes.set(item.item_id, model);
          plateAnchors.push({
            itemId: item.item_id,
            handle: workMaker(item),
            title: workTitle(item),
            pos: new THREE.Vector3(cx, env.max[1] + 0.12, env.max[2] + 0.06),
          });
        } catch {
          ghost.material.opacity = 0.14;
          ghost.visible = true;
        }
      }
    }
    return builtMeshes.size;
  }

  function setPreset(name) {
    state.mode = 'orbit';
    const p = PRESETS[name] || PRESETS.overview;
    state.goalTarget.set(...p.target);
    state.goalRadius = p.radius;
    state.goalAzimuth = p.azimuth;
    state.goalPolar = p.polar;
    return p.label;
  }

  function focusItem(itemId) {
    state.selectedId = itemId;
    const item = itemMeta.get(itemId);
    if (!item) return;
    const env = item.spec.envelope;
    const cx = (env.min[0] + env.max[0]) * 0.5;
    const cy = (env.min[1] + env.max[1]) * 0.5;
    const cz = (env.min[2] + env.max[2]) * 0.5;
    if (state.mode === 'walk') {
      state.goalWalkPos.set(Math.max(-2.0, Math.min(22.0, cx)), 1.72, Math.max(3.6, env.max[2] + 3.2));
      state.goalWalkYaw = 0.0;
      state.goalWalkPitch = Math.max(-0.25, Math.min(0.55, Math.atan2(cy - 1.72, 3.6)));
    } else {
      const diag = Math.hypot(env.max[0] - env.min[0], env.max[1] - env.min[1], env.max[2] - env.min[2]);
      state.goalTarget.set(cx, cy, cz);
      state.goalRadius = Math.max(2.2, diag * 1.9);
      state.goalAzimuth = 0.44;
      state.goalPolar = 1.32;
    }
    onCameraMove?.({ x: cx, y: cy, slot: itemId });
  }

  function applyLiveStates(liveMap) {
    for (const [id, ghost] of ghostMeshes) {
      const row = liveMap?.get(id);
      const edges = ghost.userData.edges;
      if (!row) {
        const tierColor = TIER_HEX[itemMeta.get(id)?.detail?.tier] || 0x1d4e89;
        ghost.material.color.setHex(tierColor);
        ghost.material.opacity = 0.13;
        edges.material.color.setHex(tierColor);
      } else if (row.state === 'claimed') {
        ghost.material.color.setHex(0xd99b26);
        ghost.material.opacity = 0.28;
        edges.material.color.setHex(0x8a5b00);
      } else {
        ghost.material.color.setHex(0xd96b26);
        ghost.material.opacity = 0.34;
        edges.material.color.setHex(0x9c3d1a);
      }
    }
  }

  function applyReplayVisible(visibleIds) {
    for (const [id, model] of builtMeshes) {
      const show = !visibleIds || visibleIds.has(id);
      model.visible = show;
      const ghost = ghostMeshes.get(id);
      if (ghost) ghost.visible = !show;
    }
  }

  function previewLocalPart(name, bufferOrText) {
    previewGroup.clear();
    const group = name.toLowerCase().endsWith('.glb')
      ? parseGlbToThreeGroup(bufferOrText)
      : parseGltfJsonToThreeGroup(bufferOrText);
    previewGroup.add(group);
    const box = new THREE.Box3().setFromObject(group);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    state.mode = 'orbit';
    state.goalTarget.copy(center);
    state.goalRadius = Math.max(2.2, size.length() * 1.8);
    return {
      min: [box.min.x, box.min.y, box.min.z].map((n) => Math.round(n * 1000) / 1000),
      max: [box.max.x, box.max.y, box.max.z].map((n) => Math.round(n * 1000) / 1000),
    };
  }

  function clearPreview() {
    previewGroup.clear();
  }

  const projVec = new THREE.Vector3();
  function emitProjectedPlates() {
    if (!onPlatesUpdate) return;
    const projected = [];
    for (const p of plateAnchors) {
      const mesh = builtMeshes.get(p.itemId);
      if (!mesh || !mesh.visible) continue;
      projVec.copy(p.pos).project(camera);
      if (projVec.z < -1 || projVec.z > 1) continue;
      const xPct = (projVec.x * 0.5 + 0.5) * 100;
      const yPct = (-projVec.y * 0.5 + 0.5) * 100;
      if (xPct < 4 || xPct > 96 || yPct < 8 || yPct > 92) continue;
      projected.push({ itemId: p.itemId, handle: p.handle, title: p.title, xPct, yPct });
    }
    onPlatesUpdate(projected);
  }

  let animId = 0;
  function tick() {
    updateCameraTransform(false);
    renderer.render(scene, camera);
    emitProjectedPlates();
    animId = requestAnimationFrame(tick);
  }
  updateCameraTransform(true);
  tick();

  return {
    loadCatalogue,
    setMode,
    walkStep,
    setPreset,
    zoom,
    focusItem,
    applyLiveStates,
    applyReplayVisible,
    previewLocalPart,
    clearPreview,
    dispose() {
      cancelAnimationFrame(animId);
      window.removeEventListener('resize', resize);
      renderer.dispose();
    },
  };
}
