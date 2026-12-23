import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

type Props = { side: 'heads' | 'tails' };

export default function Coin3D({ side }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef(side);
  sideRef.current = side;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let frame = 0;
    let animationFrame = 0;
    let model: THREE.Group | null = null;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
    camera.position.set(0, 0, 7.2);
    camera.lookAt(0, 0, 0);

    scene.add(new THREE.AmbientLight(0xffe8bd, 1.7));
    const key = new THREE.DirectionalLight(0xfff0d5, 3.2);
    key.position.set(-3.5, 4.5, 6);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 1.25);
    fill.position.set(4, -2, 4);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xd9a34e, 2.1);
    rim.position.set(0, 2, -4);
    scene.add(rim);

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.setClearColor(0x000000, 0);
    host.appendChild(renderer.domElement);

    const resize = () => {
      if (!host || disposed) return;
      const width = Math.max(1, host.clientWidth);
      const height = Math.max(1, host.clientHeight);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const loader = new GLTFLoader();
    loader.load('/models/1_euro_coin.glb', gltf => {
      if (disposed) {
        gltf.scene.traverse(object => {
          if (object instanceof THREE.Mesh) {
            object.geometry.dispose();
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            materials.forEach(material => material.dispose());
          }
        });
        return;
      }
      model = gltf.scene;
      const bounds = new THREE.Box3().setFromObject(model);
      const center = bounds.getCenter(new THREE.Vector3());
      const size = bounds.getSize(new THREE.Vector3());
      model.position.sub(center);
      const diameter = Math.max(size.x, size.y, size.z);
      model.scale.setScalar(2.12 / diameter);
      model.rotation.set(0, 0, 0);
      scene.add(model);

      const started = performance.now();
      const duration = 2650;
      const finalAngle = sideRef.current === 'heads' ? 0 : Math.PI;
      const animate = (now: number) => {
        if (disposed || !model) return;
        const progress = Math.min(1, (now - started) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        const turns = 5;
        model.rotation.x = turns * Math.PI * 2 * eased + finalAngle * eased;
        model.position.z = Math.sin(progress * Math.PI) * 0.34;
        model.rotation.y = Math.sin(progress * Math.PI * 2) * 0.12;
        renderer.render(scene, camera);
        if (progress < 1) animationFrame = requestAnimationFrame(animate);
        else {
          model.rotation.set(finalAngle, 0, 0);
          model.position.z = 0;
          renderer.render(scene, camera);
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
      if (model) {
        model.traverse(object => {
          if (object instanceof THREE.Mesh) {
            object.geometry.dispose();
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            materials.forEach(material => material.dispose());
          }
        });
      }
      scene.clear();
    };
  }, []);

  return <div className="coin-3d" ref={hostRef} aria-label={side === 'heads' ? 'Орёл' : 'Решка'} />;
}
