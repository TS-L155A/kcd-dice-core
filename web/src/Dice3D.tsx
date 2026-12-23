import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { DieInstance } from 'kcd-dice-core';

type Props = {
  dice: readonly DieInstance[];
  selectedIds: string[];
  rolling: boolean;
  rollKey: number;
  onDieClick: (die: DieInstance) => void;
};

type DieGroup = { group: THREE.Group };

const FACE_ROTATIONS: Record<number, [number, number, number]> = {
  1: [0, 0, 0],
  2: [-Math.PI / 2, 0, 0],
  3: [0, 0, Math.PI / 2],
  4: [0, 0, -Math.PI / 2],
  5: [Math.PI / 2, 0, 0],
  6: [Math.PI, 0, 0],
};

function addFacePips(
  parent: THREE.Group,
  normal: THREE.Vector3,
  axisU: THREE.Vector3,
  axisV: THREE.Vector3,
  value: number,
  halfSize: number,
  instancedPips: THREE.InstancedMesh,
  nextPipIndex: { value: number },
) {
  const corners: [number, number][] = [
    [-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22],
  ];
  const patterns: Record<number, [number, number][]> = {
    1: [[0, 0]],
    2: [[-0.22, -0.22], [0.22, 0.22]],
    3: [[-0.22, -0.22], [0, 0], [0.22, 0.22]],
    4: corners,
    5: [...corners, [0, 0]],
    6: [[-0.22, -0.22], [-0.22, 0], [-0.22, 0.22], [0.22, -0.22], [0.22, 0], [0.22, 0.22]],
  };

  for (const [u, v] of patterns[value]!) {
    const position = normal.clone().multiplyScalar(halfSize - 0.012)
      .addScaledVector(axisU, u)
      .addScaledVector(axisV, v);
    const matrix = new THREE.Matrix4().compose(
      position,
      new THREE.Quaternion(),
      new THREE.Vector3(1, 1, 1),
    );
    instancedPips.setMatrixAt(nextPipIndex.value++, matrix);
  }
}

function makeDieGroup(
  template: THREE.Group,
  size: THREE.Vector3,
  center: THREE.Vector3,
  material: THREE.MeshStandardMaterial,
  pipGeometry: THREE.SphereGeometry,
  pipMaterial: THREE.MeshStandardMaterial,
) {
  const group = new THREE.Group();
  const model = template.clone(true);
  const maxDimension = Math.max(size.x, size.y, size.z);

  model.scale.setScalar(1 / maxDimension);
  model.position.copy(center).multiplyScalar(-1 / maxDimension);
  model.traverse(object => {
    if ((object as THREE.Mesh).isMesh) {
      const mesh = object as THREE.Mesh;
      mesh.material = material;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
  });
  group.add(model);

  const halfX = size.x / maxDimension / 2;
  const halfY = size.y / maxDimension / 2;
  const halfZ = size.z / maxDimension / 2;

  const pips = new THREE.InstancedMesh(pipGeometry, pipMaterial, 21);
  const nextPipIndex = { value: 0 };
  addFacePips(pips, new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), 1, halfY, nextPipIndex);
  addFacePips(pips, new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), 6, halfY, nextPipIndex);
  addFacePips(pips, new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), 2, halfZ, nextPipIndex);
  addFacePips(pips, new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0), 5, halfZ, nextPipIndex);
  addFacePips(pips, new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0), 3, halfX, nextPipIndex);
  addFacePips(pips, new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0), 4, halfX, nextPipIndex);
  pips.count = nextPipIndex.value;
  pips.instanceMatrix.needsUpdate = true;
  pips.castShadow = true;
  group.add(pips);

  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.62, 32),
    new THREE.MeshBasicMaterial({ color: 0x090604, transparent: true, opacity: 0.28, depthWrite: false }),
  );
  shadow.position.set(0, -halfY - 0.035, -0.56);
  shadow.scale.set(1, 0.52, 1);
  group.add(shadow);

  group.scale.setScalar(34);
  return group;
}

export default function Dice3D({ dice, selectedIds, rolling, rollKey, onDieClick }: Props) {
  const [modelReady, setModelReady] = useState(false);
  const trayRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<(() => void) | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const groupsRef = useRef<Map<string, DieGroup>>(new Map());
  const modelDataRef = useRef<{ template: THREE.Group; size: THREE.Vector3; center: THREE.Vector3; material: THREE.MeshStandardMaterial; pipGeometry: THREE.SphereGeometry; pipMaterial: THREE.MeshStandardMaterial } | null>(null);
  const syncGroupsRef = useRef<(() => void) | null>(null);
  const diceRef = useRef(dice);
  const selectedRef = useRef(selectedIds);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.OrthographicCamera | null>(null);
  const renderRef = useRef<(() => void) | null>(null);
  const animationRef = useRef<number | null>(null);

  diceRef.current = dice;
  selectedRef.current = selectedIds;

  useEffect(() => {
    const tray = trayRef.current;
    const canvas = canvasRef.current;
    if (!tray || !canvas) return;

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 1200);
    camera.position.set(0, 180, 500);
    camera.lookAt(0, 0, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 2.0));
    const keyLight = new THREE.DirectionalLight(0xfff1d8, 3.0);
    keyLight.position.set(-130, 210, 260);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0xffffff, 1.1);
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
    renderer.toneMappingExposure = 1.15;
    renderer.setClearColor(0x000000, 0);

    const diceMaterial = new THREE.MeshStandardMaterial({
      color: 0xf0e6d4,
      roughness: 0.34,
      metalness: 0.015,
    });
    const pipMaterial = new THREE.MeshStandardMaterial({
      color: 0x29221b,
      roughness: 0.48,
      metalness: 0.02,
    });
    const pipGeometry = new THREE.SphereGeometry(0.058, 16, 12);

    sceneRef.current = scene;
    cameraRef.current = camera;
    rendererRef.current = renderer;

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

      const tilt = Math.atan2(180, 500);
      const verticalCorrection = Math.cos(tilt);
      const trayRect = tray.getBoundingClientRect();

      diceRef.current.forEach((die, index) => {
        const entry = groupsRef.current.get(die.id);
        const button = buttonRefs.current[index];
        if (!entry || !button) return;
        const rect = button.getBoundingClientRect();
        const selected = selectedRef.current.includes(die.id);
        entry.group.position.set(
          rect.left + rect.width / 2 - trayRect.left - width / 2,
          (height / 2 - (rect.top + rect.height / 2 - trayRect.top)) / verticalCorrection + (selected ? 5 : 0),
          0,
        );
  
      });
      render();
    };
    layoutRef.current = updateLayout;

    const syncGroups = () => {
      const data = modelDataRef.current;
      if (!data) return;
      const activeIds = new Set(diceRef.current.map(die => die.id));
      for (const die of diceRef.current) {
        if (groupsRef.current.has(die.id)) continue;
        const group = makeDieGroup(data.template, data.size, data.center, data.material, data.pipGeometry, data.pipMaterial);
        const rotation = FACE_ROTATIONS[die.value ?? 1] ?? FACE_ROTATIONS[1]!;
        group.rotation.set(...rotation);
        scene.add(group);
        const button = buttonRefs.current[diceRef.current.findIndex(item => item.id === die.id)];
        groupsRef.current.set(die.id, { group });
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

    const loader = new GLTFLoader();
    let disposed = false;
    loader.load(
      `${import.meta.env.BASE_URL}models/onedice.glb`,
      gltf => {
        if (disposed) return;
        const template = gltf.scene;
        const bounds = new THREE.Box3().setFromObject(template);
        modelDataRef.current = {
          template,
          size: bounds.getSize(new THREE.Vector3()),
          center: bounds.getCenter(new THREE.Vector3()),
          material: diceMaterial,
          pipGeometry,
          pipMaterial,
        };
        syncGroups();
        setModelReady(true);
      },
      undefined,
      () => {
        // Keep the HTML hit targets usable if the model cannot be loaded.
      },
    );

    const observer = new ResizeObserver(updateLayout);
    observer.observe(tray);
    window.addEventListener('resize', updateLayout);

    return () => {
      disposed = true;
      observer.disconnect();
      window.removeEventListener('resize', updateLayout);
      if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
      renderer.dispose();
      pipGeometry.dispose();
      diceMaterial.dispose();
      pipMaterial.dispose();
      groupsRef.current.clear();
      scene.clear();
      rendererRef.current = null;
      sceneRef.current = null;
      cameraRef.current = null;
      renderRef.current = null;
      layoutRef.current = null;
      syncGroupsRef.current = null;
      modelDataRef.current = null;
    };
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    const templateReady = groupsRef.current.size > 0;
    if (!scene || !templateReady) return;

    syncGroupsRef.current?.();
    for (const die of dice) {
      const entry = groupsRef.current.get(die.id);
      void entry;
    }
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
  }, [rollKey, modelReady]);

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
