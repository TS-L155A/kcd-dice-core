import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

type Props = { side: 'heads' | 'tails'; onComplete: () => void };

export default function Coin3D({ side, onComplete }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef(side);
  const completeRef = useRef(onComplete);
  sideRef.current = side;
  completeRef.current = onComplete;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let animationFrame = 0;
    let coinPivot: THREE.Group | null = null;
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-2.25, 2.25, 2.25, -2.25, 0.1, 50);
    camera.position.set(0, 0, 10);
    camera.lookAt(0, 0, 0);

    scene.add(new THREE.AmbientLight(0xffe8bd, 1.8));
    const key = new THREE.DirectionalLight(0xfff0d5, 3.0);
    key.position.set(-3, 4, 7);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 1.2);
    fill.position.set(4, -2, 5);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xd9a34e, 2.0);
    rim.position.set(0, 3, -4);
    scene.add(rim);

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setClearColor(0x000000, 0);
    host.appendChild(renderer.domElement);

    const resize = () => {
      if (disposed) return;
      const width = Math.max(1, host.clientWidth);
      const height = Math.max(1, host.clientHeight);
      renderer.setSize(width, height, false);
      const aspect = width / height;
      const viewHeight = 4.5;
      camera.left = -viewHeight * aspect / 2;
      camera.right = viewHeight * aspect / 2;
      camera.top = viewHeight / 2;
      camera.bottom = -viewHeight / 2;
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const disposeObject = (root: THREE.Object3D) => {
      root.traverse(object => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach(material => material.dispose());
        }
      });
    };

    new GLTFLoader().load('/models/1_euro_coin.glb', gltf => {
      if (disposed) {
        disposeObject(gltf.scene);
        return;
      }

      const importedModel = gltf.scene;
      importedModel.updateMatrixWorld(true);
      const bounds = new THREE.Box3().setFromObject(importedModel);
      const center = bounds.getCenter(new THREE.Vector3());
      const dimensions = bounds.getSize(new THREE.Vector3());

      // Keep the animation pivot at the geometric center, independent of the
      // origin and axis conventions used by the model's exporter.
      importedModel.position.sub(center);
      const coinBody = new THREE.Group();
      coinBody.add(importedModel);
      if (dimensions.y <= dimensions.x && dimensions.y <= dimensions.z) {
        coinBody.rotation.x = Math.PI / 2;
      } else if (dimensions.x <= dimensions.y && dimensions.x <= dimensions.z) {
        coinBody.rotation.y = Math.PI / 2;
      }

      const normalizedBounds = new THREE.Box3().setFromObject(coinBody);
      const normalizedSize = normalizedBounds.getSize(new THREE.Vector3());
      const diameter = Math.max(normalizedSize.x, normalizedSize.y, normalizedSize.z);
      coinBody.scale.setScalar(1.78 / diameter);

      coinPivot = new THREE.Group();
      coinPivot.add(coinBody);
      scene.add(coinPivot);

      const started = performance.now();
      const duration = 3200;
      const fullTurns = 5;
      const animate = (now: number) => {
        if (disposed || !coinPivot) return;
        const progress = Math.min(1, (now - started) / duration);
        // Fast initial spin, then a long, controlled deceleration into the chosen face.
        const eased = 1 - Math.pow(1 - progress, 3.4);
        const targetSide = sideRef.current === 'heads' ? 0 : Math.PI;
        coinPivot.rotation.set(0, fullTurns * Math.PI * 2 * eased + targetSide * eased, 0);
        coinPivot.rotation.z = Math.sin(progress * Math.PI * 2) * 0.045 * (1 - progress);
        coinPivot.position.y = Math.sin(progress * Math.PI) * 0.34;
        renderer.render(scene, camera);

        if (progress < 1) {
          animationFrame = requestAnimationFrame(animate);
        } else {
          coinPivot.rotation.set(0, targetSide, 0);
          coinPivot.position.set(0, 0, 0);
          renderer.render(scene, camera);
          completeRef.current();
        }
      };
      animationFrame = requestAnimationFrame(animate);
    }, undefined, error => {
      console.error('Could not load coin model', error);
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      observer.disconnect();
      renderer.dispose();
      if (renderer.domElement.parentElement === host) host.removeChild(renderer.domElement);
      if (coinPivot) disposeObject(coinPivot);
      scene.clear();
    };
  }, []);

  return <div className="coin-3d" ref={hostRef} aria-label={side === 'heads' ? 'Орёл' : 'Решка'} />;
}
