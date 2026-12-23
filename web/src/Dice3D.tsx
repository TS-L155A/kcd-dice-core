import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { DieInstance } from 'kcd-dice-core';

type Props = {
  dice: readonly DieInstance[];
  selectedIds: string[];
  rolling: boolean;
  rollKey: number;
  onDieClick: (die: DieInstance) => void;
};

type DieGroup = { group: THREE.Group; faceHighlight: THREE.Mesh; backGlow: THREE.Mesh };

const FACE_ROTATIONS: Record<number, [number, number, number]> = {
  1: [0, 0, 0],
  2: [-Math.PI / 2, 0, 0],
  3: [0, 0, Math.PI / 2],
  4: [0, 0, -Math.PI / 2],
  5: [Math.PI / 2, 0, 0],
  6: [Math.PI, 0, 0],
};

const FACE_PATTERNS: Record<number, [number, number][]> = {
  1: [[0, 0]],
  2: [[-0.22, -0.22], [0.22, 0.22]],
  3: [[-0.22, -0.22], [0, 0], [0.22, 0.22]],
  4: [[-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]],
  5: [[-0.22, -0.22], [0.22, -0.22], [0, 0], [-0.22, 0.22], [0.22, 0.22]],
  6: [[-0.22, -0.22], [-0.22, 0], [-0.22, 0.22], [0.22, -0.22], [0.22, 0], [0.22, 0.22]],
};

function addPips(
  mesh: THREE.InstancedMesh,
  normal: THREE.Vector3,
  axisU: THREE.Vector3,
  axisV: THREE.Vector3,
  value: number,
  index: { value: number },
) {
  const orientation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
  for (const [u, v] of FACE_PATTERNS[value]!) {
    const position = normal.clone().multiplyScalar(0.505)
      .addScaledVector(axisU, u)
      .addScaledVector(axisV, v);
    const matrix = new THREE.Matrix4().compose(
      position,
      orientation,
      new THREE.Vector3(0.073, 0.073, 0.018),
    );
    mesh.setMatrixAt(index.value++, matrix);
  }
}

function makeDieGroup(
  cubeGeometry: RoundedBoxGeometry,
  pipGeometry: THREE.SphereGeometry,
  bodyMaterial: THREE.MeshStandardMaterial,
  pipMaterial: THREE.MeshStandardMaterial,
) {
  const group = new THREE.Group();
  const body = new THREE.Mesh(cubeGeometry, bodyMaterial);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  const faceHighlight = new THREE.Mesh(
    new THREE.PlaneGeometry(0.78, 0.78),
    new THREE.MeshBasicMaterial({
      color: 0xd5b477,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  // A subtle translucent wash sits directly on the flat top face.
  faceHighlight.rotation.x = -Math.PI / 2;
  faceHighlight.position.y = 0.429;
  faceHighlight.visible = false;
  faceHighlight.renderOrder = 1;
  group.add(faceHighlight);

  // Soft backlight below the die: only its outer halo remains visible around the silhouette.
  const backGlow = new THREE.Mesh(
    new THREE.CircleGeometry(0.78, 64),
    new THREE.MeshBasicMaterial({
      color: 0xe4bd75,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  backGlow.rotation.x = -Math.PI / 2;
  backGlow.position.y = -0.505;
  backGlow.visible = false;
  backGlow.renderOrder = 0;
  group.add(backGlow);

  const pips = new THREE.InstancedMesh(pipGeometry, pipMaterial, 21);
  const index = { value: 0 };
  addPips(pips, new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), 1, index);
  addPips(pips, new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), 6, index);
  addPips(pips, new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), 2, index);
  addPips(pips, new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0), 5, index);
  addPips(pips, new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0), 3, index);
  addPips(pips, new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0), 4, index);
  pips.count = index.value;
  pips.instanceMatrix.needsUpdate = true;
  group.add(pips);

  // 44 world units gives the dice a noticeably larger footprint than the imported model.
  group.scale.setScalar(44);
  return { group, faceHighlight, backGlow };
}

export default function Dice3D({ dice, selectedIds, rolling, rollKey, onDieClick }: Props) {
  const trayRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const groupsRef = useRef<Map<string, DieGroup>>(new Map());
  const syncGroupsRef = useRef<(() => void) | null>(null);
  const layoutRef = useRef<(() => void) | null>(null);
  const diceRef = useRef(dice);
  const selectedIdsRef = useRef(new Set(selectedIds));
  selectedIdsRef.current = new Set(selectedIds);
  const renderRef = useRef<(() => void) | null>(null);
  const animationRef = useRef<number | null>(null);

  diceRef.current = dice;

  useEffect(() => {
    const tray = trayRef.current;
    const canvas = canvasRef.current;
    if (!tray || !canvas) return;

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 1200);
    // Look straight down at the top face so adjacent faces are never visible.
    camera.position.set(0, 500, 0);
    camera.up.set(0, 0, -1);
    camera.lookAt(0, 0, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 1.8));
    const keyLight = new THREE.DirectionalLight(0xfff1d8, 2.7);
    keyLight.position.set(-130, 210, 260);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.9);
    fillLight.position.set(160, 40, 180);
    scene.add(fillLight);

    const renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setClearColor(0x000000, 0);

    const cubeGeometry = new RoundedBoxGeometry(1, 1, 1, 5, 0.075);
    const pipGeometry = new THREE.SphereGeometry(1, 20, 14);
    const bodyMaterial = new THREE.MeshStandardMaterial({
      color: 0xf0e6d4,
      roughness: 0.4,
      metalness: 0.01,
    });
    const pipMaterial = new THREE.MeshStandardMaterial({
      color: 0x29221b,
      roughness: 0.55,
      metalness: 0,
    });

    const render = () => renderer.render(scene, camera);
    renderRef.current = render;

    const updateLayout = () => {
      const width = Math.max(1, tray.clientWidth);
      const height = Math.max(1, tray.clientHeight);
      renderer.setSize(width, height, false);
      camera.left = -width / 2;
      camera.right = width / 2;
      camera.top = height / 2;
      camera.bottom = -height / 2;
      camera.updateProjectionMatrix();

      const trayRect = tray.getBoundingClientRect();
      diceRef.current.forEach((die, index) => {
        const entry = groupsRef.current.get(die.id);
        const button = buttonRefs.current[index];
        if (!entry || !button) return;
        const rect = button.getBoundingClientRect();
        // The camera looks down the Y axis, so the tabletop is the XZ plane.
        // Map screen-up to negative Z; Y is reserved for height/depth.
        entry.group.position.set(
          rect.left + rect.width / 2 - trayRect.left - width / 2,
          0,
          -(height / 2 - (rect.top + rect.height / 2 - trayRect.top)),
        );
      });
      render();
    };
    layoutRef.current = updateLayout;

    const syncGroups = () => {
      const activeIds = new Set(diceRef.current.map(die => die.id));
      for (const die of diceRef.current) {
        if (groupsRef.current.has(die.id)) continue;
        const created = makeDieGroup(cubeGeometry, pipGeometry, bodyMaterial, pipMaterial);
        created.group.rotation.set(...(FACE_ROTATIONS[die.value ?? 1] ?? FACE_ROTATIONS[1]!));
        scene.add(created.group);
        groupsRef.current.set(die.id, created);
      }
      for (const die of diceRef.current) {
        const entry = groupsRef.current.get(die.id);
        if (entry) {
          const selected = selectedIdsRef.current.has(die.id);
          entry.faceHighlight.visible = selected;
          entry.backGlow.visible = selected;
        }
      }
      for (const [id, entry] of groupsRef.current) {
        if (!activeIds.has(id)) {
          scene.remove(entry.group);
          groupsRef.current.delete(id);
        }
      }
      updateLayout();
    };
    syncGroupsRef.current = syncGroups;

    syncGroups();
    const observer = new ResizeObserver(updateLayout);
    observer.observe(tray);
    window.addEventListener('resize', updateLayout);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateLayout);
      if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
      renderer.dispose();
      cubeGeometry.dispose();
      pipGeometry.dispose();
      bodyMaterial.dispose();
      pipMaterial.dispose();
      groupsRef.current.clear();
      scene.clear();
      renderRef.current = null;
      layoutRef.current = null;
      syncGroupsRef.current = null;
    };
  }, []);

  useEffect(() => {
    syncGroupsRef.current?.();
    layoutRef.current?.();
    renderRef.current?.();
  }, [dice, selectedIds]);

  useEffect(() => {
    if (rollKey === 0 || groupsRef.current.size === 0) return;
    if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);

    const entries = diceRef.current.filter(die => die.status !== 'held').map(die => {
      const entry = groupsRef.current.get(die.id);
      if (!entry) return null;
      const target = FACE_ROTATIONS[die.value ?? 1] ?? FACE_ROTATIONS[1]!;
      return {
        group: entry.group,
        start: [entry.group.rotation.x, entry.group.rotation.y, entry.group.rotation.z] as [number, number, number],
        target,
        turns: [1 + Math.floor(Math.random() * 2), 1 + Math.floor(Math.random() * 2), 1 + Math.floor(Math.random() * 2)]
          .map(value => value * (Math.random() < 0.5 ? -1 : 1)),
      };
    }).filter((entry): entry is NonNullable<typeof entry> => entry !== null);

    const startedAt = performance.now();
    const duration = 1550;
    const animate = (now: number) => {
      const raw = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - raw, 3);
      for (const entry of entries) {
        const end = entry.target.map((value, axis) => value + entry.turns[axis]! * Math.PI * 2);
        entry.group.rotation.set(
          entry.start[0] + (end[0]! - entry.start[0]) * eased,
          entry.start[1] + (end[1]! - entry.start[1]) * eased,
          entry.start[2] + (end[2]! - entry.start[2]) * eased,
        );
      }
      renderRef.current?.();
      if (raw < 1) animationRef.current = requestAnimationFrame(animate);
      else {
        for (const entry of entries) entry.group.rotation.set(...entry.target);
        renderRef.current?.();
        animationRef.current = null;
      }
    };
    animationRef.current = requestAnimationFrame(animate);
  }, [rollKey]);

  useEffect(() => {
    if (!rolling) renderRef.current?.();
  }, [rolling]);

  return (
    <div className="dice-tray dice-3d-tray" ref={trayRef}>
      <canvas className="dice-3d-canvas" ref={canvasRef} aria-hidden="true" />
      {dice.map((die, index) => (
        <button
          key={die.id}
          ref={element => { buttonRefs.current[index] = element; }}
          type="button"
          className={`die-hit-target ${selectedIds.includes(die.id) ? 'is-selected' : ''} ${die.status === 'held' ? 'is-held' : ''} ${rolling && die.status !== 'held' ? 'is-rolling' : ''}`}
          onClick={() => onDieClick(die)}
          disabled={die.status !== 'rolled'}
          aria-label={`Кость: ${die.value ?? 'не брошена'}`}
          aria-pressed={selectedIds.includes(die.id)}
        />
      ))}
    </div>
  );
}
