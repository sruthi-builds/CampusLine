import * as THREE from 'three';
import {
  applyFresnelRimEnhancement,
  attachPrecomputedEnvironment,
  cloneGlbInstance,
  createBloomHaloSprite,
  createContactShadowMesh,
  disposeObject3D,
  enhanceGlbCharacterMaterial,
  ensureUv2,
  getBakedCornerAoTexture,
  getBrushedMetalNormalTexture,
  getBrushedMetalRoughnessTexture,
  getConcreteNormalTexture,
  getConcreteRoughnessTexture,
  getPlatformConcreteTexture,
  getSteamPuffTexture,
  getWalnutWoodTexture,
  getWoodNormalTexture,
  loadGlbAsset,
  type Scene3DContext,
  type Scene3DController,
} from '../index';

export interface PlatformTrainSharedState {
  /** Set true when user taps Forums to trigger steam burst + boarding camera glide! */
  boarding?: boolean;
}

interface CommuterEntry {
  root: THREE.Object3D;
  shadow: THREE.Mesh;
  mixer: THREE.AnimationMixer;
  speed: number;
  dir: number;
  zMin: number;
  zMax: number;
  isWalker: boolean;
}

interface SteamParticle {
  sprite: THREE.Sprite;
  age: number;
  life: number;
  originX: number;
  originY: number;
  originZ: number;
  vx: number;
  vy: number;
  vz: number;
  isPiston: boolean;
}

/**
 * Full-Screen Edge-to-Edge 40/60 Railway Platform & Deep-Green Vintage British Express Locomotive (Part 15):
 * - 17-degree tilted top-down perspective filling 100% of all four screen corners!
 * - Left 40%: Original deep-green vintage steam locomotive (`train_locomotive.glb`) + coupled heritage
 *   wood-framed passenger carriage on gravel ballast, oil marks, instanced wooden sleepers & polished rails,
 *   emitting curling chimney & piston steam puffs (never obscuring platform labels!).
 * - Right 60%: Stone-tiled station platform with worn yellow safety line, Victorian iron lamps, benches,
 *   vintage brass luggage trolleys & leather trunks, hanging clock, and multi-outfit walking commuters!
 */
export function createPlatformTrainController(
  accentHex: string,
  sharedRef?: { current: PlatformTrainSharedState }
): Scene3DController {
  let rootGroup: THREE.Group | null = null;
  let envHandle: { dispose: () => void } | null = null;
  let trainGroup: THREE.Group | null = null;
  let clockHand: THREE.Mesh | null = null;
  let keyLight: THREE.DirectionalLight | null = null;
  let hemiLight: THREE.HemisphereLight | null = null;
  let platformMat: THREE.MeshStandardMaterial | null = null;
  let lampGlowMat: THREE.MeshStandardMaterial | null = null;
  let fireboxLight: THREE.PointLight | null = null;
  const lampHalos: THREE.Sprite[] = [];
  const passengers: CommuterEntry[] = [];
  const steamParticles: SteamParticle[] = [];

  let boardingBlend = 0;
  const baseCamPos = new THREE.Vector3(1.1, 17.8, 5.4);
  const baseCamLook = new THREE.Vector3(0.4, 0.9, -0.4);

  const applyTheme = (isDark: boolean, renderer: THREE.WebGLRenderer, scene: THREE.Scene) => {
    scene.background = new THREE.Color(isDark ? 0x070e1f : 0xcbc2b4);
    renderer.toneMappingExposure = isDark ? 1.14 : 1.02;
    if (hemiLight) {
      hemiLight.color.setHex(isDark ? 0x3b5998 : 0xe4f1ff);
      hemiLight.groundColor.setHex(isDark ? 0x261a10 : 0x4b4032);
      hemiLight.intensity = isDark ? 0.95 : 1.24;
    }
    if (keyLight) {
      keyLight.color.setHex(isDark ? 0xffd584 : 0xfff3dc);
      keyLight.intensity = isDark ? 1.65 : 2.10;
    }
    if (platformMat) {
      platformMat.map = getPlatformConcreteTexture(isDark, 7, 14);
      platformMat.color.setHex(isDark ? 0x5c6b82 : 0xe2dbd0);
      platformMat.needsUpdate = true;
    }
    if (lampGlowMat) {
      lampGlowMat.emissiveIntensity = isDark ? 3.5 : 0.42;
    }
    for (const h of lampHalos) {
      h.visible = isDark;
      (h.material as THREE.SpriteMaterial).opacity = isDark ? 0.66 : 0.0;
    }
    envHandle?.dispose();
    envHandle = attachPrecomputedEnvironment(scene, renderer, isDark ? 'night' : 'morning');
  };

  return {
    async init(ctx: Scene3DContext) {
      const { scene, camera, renderer, isDark, profileConfig } = ctx;
      scene.background = new THREE.Color(isDark ? 0x070e1f : 0xcbc2b4);
      renderer.toneMappingExposure = isDark ? 1.14 : 1.02;
      envHandle = attachPrecomputedEnvironment(scene, renderer, isDark ? 'night' : 'morning');

      rootGroup = new THREE.Group();
      scene.add(rootGroup);

      // Lighting
      hemiLight = new THREE.HemisphereLight(
        isDark ? 0x3b5998 : 0xe4f1ff,
        isDark ? 0x261a10 : 0x4b4032,
        isDark ? 0.95 : 1.24
      );
      scene.add(hemiLight);

      keyLight = new THREE.DirectionalLight(isDark ? 0xffd584 : 0xfff3dc, isDark ? 1.65 : 2.10);
      keyLight.position.set(12, 26, 8);
      if (profileConfig.enableRealtimeShadows && renderer.shadowMap.enabled) {
        keyLight.castShadow = true;
        keyLight.shadow.mapSize.set(profileConfig.shadowMapSize, profileConfig.shadowMapSize);
        keyLight.shadow.radius = profileConfig.shadowPcfRadius;
        keyLight.shadow.camera.left = -16;
        keyLight.shadow.camera.right = 16;
        keyLight.shadow.camera.top = 22;
        keyLight.shadow.camera.bottom = -22;
      }
      scene.add(keyLight);

      const warmStationLight = new THREE.PointLight(0xffbe42, isDark ? 38 : 10, 28, 1.35);
      warmStationLight.position.set(2.5, 6.8, 0);
      scene.add(warmStationLight);

      const metalNormal = getBrushedMetalNormalTexture(3, 6);
      const metalRough = getBrushedMetalRoughnessTexture(3, 6);
      const concreteNormal = getConcreteNormalTexture(7, 14);
      const concreteRough = getConcreteRoughnessTexture(7, 14);
      const woodNormal = getWoodNormalTexture(1, 1);
      const cornerAo = getBakedCornerAoTexture();

      // =====================================================================
      // 1. GRAVEL BALLAST, OIL STAINS, INSTANCED WOODEN SLEEPERS & STEEL RAILS (LEFT 40%)
      // =====================================================================
      const ballastMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x161b26 : 0x4f5560,
        normalMap: concreteNormal,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughness: 0.95,
      });
      const trackBed = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(11.0, 0.4, 52)), ballastMat);
      trackBed.position.set(-5.6, -0.2, 0);
      trackBed.receiveShadow = true;
      rootGroup.add(trackBed);

      // Oil drip dark strip between the rails
      const oilStrip = new THREE.Mesh(
        new THREE.PlaneGeometry(1.15, 48),
        new THREE.MeshStandardMaterial({ color: 0x0b0e14, roughness: 0.25, metalness: 0.15, transparent: true, opacity: 0.55 })
      );
      oilStrip.rotation.x = -Math.PI / 2;
      oilStrip.position.set(-3.3, 0.02, 0);
      rootGroup.add(oilStrip);

      const sleeperMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x242a38 : 0x4a3e32,
        normalMap: woodNormal,
        normalScale: new THREE.Vector2(0.6, 0.6),
        roughness: 0.90,
      });
      const sleeperCount = 62;
      const sleeperInst = new THREE.InstancedMesh(new THREE.BoxGeometry(2.7, 0.16, 0.28), sleeperMat, sleeperCount);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < sleeperCount; i++) {
        dummy.position.set(-3.3, 0.04, -24 + i * 0.78);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        sleeperInst.setMatrixAt(i, dummy.matrix);
      }
      rootGroup.add(sleeperInst);

      const railSteelMat = new THREE.MeshStandardMaterial({
        color: 0xe6decb,
        normalMap: metalNormal,
        normalScale: new THREE.Vector2(0.4, 0.4),
        roughnessMap: metalRough,
        roughness: 0.18,
        metalness: 0.96,
        envMapIntensity: 1.65,
      });
      for (const rx of [-4.05, -2.55]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.18, 52), railSteelMat);
        rail.position.set(rx, 0.18, 0);
        rootGroup.add(rail);
      }

      // =====================================================================
      // 2. FULL-BLEED STONE PLATFORM, SAFETY LINE, BENCHES, LUGGAGE TROLLEYS, CLOCK & LAMPS (RIGHT 60%)
      // =====================================================================
      platformMat = new THREE.MeshStandardMaterial({
        map: getPlatformConcreteTexture(isDark, 7, 14),
        normalMap: concreteNormal,
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughnessMap: concreteRough,
        roughness: 0.84,
        aoMap: cornerAo,
        aoMapIntensity: 0.54,
        color: isDark ? 0x5c6b82 : 0xe2dbd0,
      });
      // Wide slab extending past all 4 edges of any portrait/desktop viewport!
      const platformSlab = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(22.0, 1.15, 54)), platformMat);
      platformSlab.position.set(9.8, 0.42, 0);
      platformSlab.receiveShadow = true;
      rootGroup.add(platformSlab);

      // Raised granite coping stone & worn safety yellow line + club accent stripe
      const yellowMat = new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xd97706,
        emissiveIntensity: isDark ? 0.52 : 0.08,
        roughness: 0.62,
      });
      const safetyLine = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.03, 52), yellowMat);
      safetyLine.position.set(-0.62, 1.01, 0);
      rootGroup.add(safetyLine);

      const accentStrip = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 0.03, 52),
        new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.36, metalness: 0.35 })
      );
      accentStrip.position.set(-0.20, 1.01, 0);
      rootGroup.add(accentStrip);

      // Cast-iron & walnut station benches + vintage brass luggage trolleys & leather trunks!
      const woodMat = new THREE.MeshStandardMaterial({
        map: getWalnutWoodTexture(1, 1),
        normalMap: woodNormal,
        normalScale: new THREE.Vector2(0.6, 0.6),
        aoMap: cornerAo,
        aoMapIntensity: 0.42,
        roughness: 0.52,
      });
      const ironMat = new THREE.MeshStandardMaterial({ color: 0x1d2635, roughness: 0.35, metalness: 0.86 });
      const brassMat = new THREE.MeshStandardMaterial({ color: 0xe2ad42, roughness: 0.22, metalness: 0.94, envMapIntensity: 1.6 });
      const leatherMat = new THREE.MeshStandardMaterial({ color: 0x6c341d, roughness: 0.62, metalness: 0.08 });
      const trunkNavyMat = new THREE.MeshStandardMaterial({ color: 0x1e3554, roughness: 0.55, metalness: 0.14 });

      for (const bz of [-8.8, 8.6]) {
        const seat = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.76, 0.1, 2.5)), woodMat);
        seat.position.set(5.4, 1.52, bz);
        seat.castShadow = profileConfig.enableRealtimeShadows;
        rootGroup.add(seat);
        const back = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.1, 0.55, 2.5)), woodMat);
        back.position.set(5.76, 1.82, bz);
        rootGroup.add(back);
        for (const dz of [-0.95, 0.95]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.52, 0.1), ironMat);
          leg.position.set(5.4, 1.24, bz + dz);
          rootGroup.add(leg);
        }
        const bShadow = createContactShadowMesh(1.45, 3.1, 0.52);
        bShadow.position.set(5.4, 1.015, bz);
        rootGroup.add(bShadow);
      }

      // Vintage Brass Luggage Trolleys with Stacked Leather Trunks
      for (const [tx, tz, rotY] of [
        [4.6, -4.4, 0.22],
        [4.9, 5.2, -0.35],
      ]) {
        const trolley = new THREE.Group();
        trolley.position.set(tx, 1.02, tz);
        trolley.rotation.y = rotY;
        const deck = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.08, 1.28), woodMat);
        deck.position.y = 0.22;
        const handle = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.85, 0.06), brassMat);
        handle.position.set(0, 0.62, -0.58);
        const trunk1 = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.36, 0.88), leatherMat);
        trunk1.position.set(0, 0.44, 0.06);
        const trunk2 = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.28, 0.64), trunkNavyMat);
        trunk2.position.set(0.02, 0.76, 0.04);
        trunk2.rotation.y = 0.12;
        trolley.add(deck, handle, trunk1, trunk2);
        rootGroup.add(trolley);

        const tShadow = createContactShadowMesh(1.25, 1.75, 0.50);
        tShadow.position.set(tx, 1.016, tz);
        rootGroup.add(tShadow);
      }

      // Victorian Iron Platform Lamps + Golden Bloom Halos & Hanging Brass Station Clock
      lampGlowMat = new THREE.MeshStandardMaterial({
        color: 0xfffbeb,
        emissive: 0xfbbf24,
        emissiveIntensity: isDark ? 3.5 : 0.42,
      });
      lampHalos.length = 0;
      for (const lz of [-10.5, 0.0, 10.5]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, 4.6, 10), ironMat);
        post.position.set(4.8, 3.3, lz);
        rootGroup.add(post);
        const postShadow = createContactShadowMesh(0.95, 0.95, 0.48);
        postShadow.position.set(4.8, 1.015, lz);
        rootGroup.add(postShadow);
        const arm = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.09, 0.09), ironMat);
        arm.position.set(4.15, 5.45, lz);
        rootGroup.add(arm);
        const globe = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 10), lampGlowMat);
        globe.position.set(3.55, 5.2, lz);
        rootGroup.add(globe);
        const lHalo = createBloomHaloSprite({ color: 0xffc64d, scale: 2.8, opacity: isDark ? 0.66 : 0.0 });
        lHalo.position.set(3.55, 5.2, lz);
        lHalo.visible = isDark;
        rootGroup.add(lHalo);
        lampHalos.push(lHalo);
      }

      const clockRing = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.07, 10, 24), brassMat);
      clockRing.position.set(3.4, 5.0, -5.0);
      clockRing.rotation.x = Math.PI / 2;
      rootGroup.add(clockRing);
      const clockFace = new THREE.Mesh(
        new THREE.CircleGeometry(0.52, 24),
        new THREE.MeshStandardMaterial({ color: 0xfffbeb, emissive: 0xfde68a, emissiveIntensity: 0.48 })
      );
      clockFace.position.set(3.4, 5.04, -5.0);
      clockFace.rotation.x = -Math.PI / 2;
      rootGroup.add(clockFace);
      const handGeo = new THREE.BoxGeometry(0.05, 0.36, 0.02);
      handGeo.translate(0, 0.14, 0);
      clockHand = new THREE.Mesh(handGeo, ironMat);
      clockHand.position.set(3.4, 5.07, -5.0);
      clockHand.rotation.x = -Math.PI / 2;
      rootGroup.add(clockHand);

      // =====================================================================
      // 3. ORIGINAL DEEP-GREEN VINTAGE BRITISH EXPRESS STEAM LOCOMOTIVE + CARRIAGE (LEFT 40%)
      // =====================================================================
      const [trainAsset, passengerAsset] = await Promise.all([
        loadGlbAsset('train_locomotive'),
        loadGlbAsset('passenger'),
      ]);

      trainGroup = new THREE.Group();
      const { root: locoMesh } = cloneGlbInstance(trainAsset, {
        castShadow: profileConfig.enableRealtimeShadows && renderer.shadowMap.enabled,
        receiveShadow: true,
        cloneMaterials: true,
        onMaterial: (mat, meshName) => {
          const key = `${(mat.name || '').toLowerCase()} ${(meshName || '').toLowerCase()}`;
          if (/green|lacquer|brass/.test(key)) {
            mat.normalMap = metalNormal;
            mat.normalScale.set(0.22, 0.22);
            mat.envMapIntensity = 1.65;
            applyFresnelRimEnhancement(mat, {
              color: isDark ? 0xffd780 : 0xd8f0ff,
              intensity: 0.42,
              power: 2.7,
              cacheKey: 'cl_fresnel_steam_loco',
            });
          } else if (/glass/.test(key)) {
            applyFresnelRimEnhancement(mat, {
              color: 0xe0f2fe,
              intensity: 0.82,
              power: 2.3,
              cacheKey: 'cl_fresnel_steam_glass',
            });
          }
        },
      });
      // Blender +Y forward -> Three.js -Z forward so locomotive points cleanly upward along Track 1!
      locoMesh.position.set(0, 0.18, -2.6);
      trainGroup.add(locoMesh);

      // Flickering warm Firebox hearth light inside cab
      fireboxLight = new THREE.PointLight(0xff5a1f, 8.5, 6.0, 1.5);
      fireboxLight.position.set(0, 2.1, -0.9);
      trainGroup.add(fireboxLight);

      // Coupled Vintage Heritage Passenger Carriage (deep green + cream upper band, arched roof, glowing wood windows!)
      const coachGroup = new THREE.Group();
      coachGroup.position.set(0, 0.20, 8.2);
      const coachGreenMat = new THREE.MeshStandardMaterial({
        color: 0x0b3b24,
        roughness: 0.26,
        metalness: 0.18,
        envMapIntensity: 1.5,
      });
      const coachCreamMat = new THREE.MeshStandardMaterial({ color: 0xefe3c8, roughness: 0.42 });
      const coachRoofMat = new THREE.MeshStandardMaterial({ color: 0x23272e, roughness: 0.74, metalness: 0.22 });
      const coachWinGlow = new THREE.MeshStandardMaterial({
        color: 0xfff0c4,
        emissive: 0xffb840,
        emissiveIntensity: isDark ? 2.2 : 0.45,
        roughness: 0.18,
      });
      const coachLower = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(2.58, 1.22, 8.6)), coachGreenMat);
      coachLower.position.y = 1.48;
      const coachUpper = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(2.56, 1.05, 8.56)), coachCreamMat);
      coachUpper.position.y = 2.60;
      const coachRoof = new THREE.Mesh(new THREE.CylinderGeometry(1.32, 1.32, 8.75, 16, 1, false, 0, Math.PI), coachRoofMat);
      coachRoof.rotation.z = Math.PI / 2;
      coachRoof.rotation.y = Math.PI / 2;
      coachRoof.scale.set(1, 0.34, 1);
      coachRoof.position.y = 3.12;
      coachGroup.add(coachLower, coachUpper, coachRoof);

      // Glowing wood-framed carriage windows & brass sliding doors on platform-facing side (+X)
      for (let wi = -3; wi <= 3; wi++) {
        const win = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.72, 0.88), coachWinGlow);
        win.position.set(1.29, 2.58, wi * 1.14);
        coachGroup.add(win);
      }
      const coachDoor = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.95, 1.05), brassMat);
      coachDoor.position.set(1.30, 2.02, -3.5);
      coachGroup.add(coachDoor);
      trainGroup.add(coachGroup);

      // Grounded contact shadow along locomotive & carriage
      const trainShadow = createContactShadowMesh(3.8, 22.0, 0.64);
      trainShadow.position.set(0, 0.12, 2.2);
      trainGroup.add(trainShadow);

      trainGroup.position.set(-3.3, 0, 0.8);
      rootGroup.add(trainGroup);

      // =====================================================================
      // 4. BILLOWING CURL-NOISE CHIMNEY & PISTON STEAM PARTICLES (Never Obscures Labels!)
      // =====================================================================
      steamParticles.length = 0;
      const steamTex = getSteamPuffTexture();
      const steamCount = Math.round(20 * profileConfig.particleScale);
      for (let i = 0; i < steamCount; i++) {
        const isPiston = i % 4 === 0;
        const sp = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: steamTex,
            color: isDark ? 0xd8e0ee : 0xfafaf8,
            transparent: true,
            opacity: 0.45,
            depthWrite: false,
          })
        );
        rootGroup.add(sp);
        steamParticles.push({
          sprite: sp,
          age: (i / steamCount) * 2.8,
          life: isPiston ? 1.55 : 2.85,
          // Chimney sits at trainGroup.x (-3.3), y=4.45, z = 0.8 - 2.6 - 4.38 = -6.18
          originX: isPiston ? -4.35 : -3.3,
          originY: isPiston ? 0.95 : 4.45,
          originZ: isPiston ? -5.6 : -6.18,
          vx: isPiston ? -0.95 - Math.random() * 0.45 : -0.52 - Math.random() * 0.35, // drifts gently LEFT away from labels!
          vy: isPiston ? 0.65 + Math.random() * 0.35 : 1.35 + Math.random() * 0.55,
          vz: 0.55 + Math.random() * 0.45,
          isPiston,
        });
      }

      // =====================================================================
      // 5. NATURAL WALKING MULTI-OUTFIT PLATFORM COMMUTERS WITH LUGGAGE & SKIN SSS
      // =====================================================================
      passengers.length = 0;
      const commuterDefs = [
        { x: 1.0, z: -6.8, isWalker: true, speed: 1.15, dir: 1, zMin: -10.5, zMax: 8.5, coat: 0x1e3a8a },
        { x: 2.3, z: 4.5, isWalker: true, speed: 0.92, dir: -1, zMin: -9.0, zMax: 10.5, coat: 0x7c2d12 },
        { x: 3.6, z: -2.0, isWalker: true, speed: 0.78, dir: 1, zMin: -11.0, zMax: 9.0, coat: 0x065f46 },
        { x: 4.4, z: 7.4, isWalker: false, speed: 0, dir: 1, zMin: 0, zMax: 0, coat: 0x4c1d95 },
        { x: 1.2, z: -0.8, isWalker: false, speed: 0, dir: 1, zMin: 0, zMax: 0, coat: 0x92400e },
      ];
      const maxCommuters = ctx.quality === 'low' ? 3 : commuterDefs.length;
      for (let i = 0; i < maxCommuters; i++) {
        const cfg = commuterDefs[i];
        const inst = cloneGlbInstance(passengerAsset, {
          castShadow: profileConfig.enableRealtimeShadows && renderer.shadowMap.enabled,
          receiveShadow: true,
          cloneMaterials: true,
          onMaterial: (mat, meshName) => {
            enhanceGlbCharacterMaterial(mat, meshName, { isDark });
            if (/jacket|coat/.test((mat.name || '').toLowerCase())) {
              mat.color.setHex(cfg.coat);
            }
          },
        });
        inst.root.position.set(cfg.x, 1.0, cfg.z);
        inst.root.scale.setScalar(0.96);
        inst.root.rotation.y = cfg.isWalker ? (cfg.dir > 0 ? 0 : Math.PI) : -Math.PI / 2;
        rootGroup.add(inst.root);

        const cShadow = createContactShadowMesh(0.95, 0.95, 0.50);
        cShadow.position.set(cfg.x, 1.016, cfg.z);
        rootGroup.add(cShadow);

        const clip = cfg.isWalker ? inst.actions['Walk'] : inst.actions['IdleWait'];
        if (clip) {
          clip.reset().setLoop(THREE.LoopRepeat, Infinity).play();
          clip.time = i * 0.65;
        }
        passengers.push({
          root: inst.root,
          shadow: cShadow,
          mixer: inst.mixer,
          speed: cfg.speed,
          dir: cfg.dir,
          zMin: cfg.zMin,
          zMax: cfg.zMax,
          isWalker: cfg.isWalker,
        });
      }

      // 17-Degree Tilted Full-Screen Top-Down Camera Framing (Exact 40% Train Left / 60% Platform Right!)
      const isPortrait = ctx.width / Math.max(ctx.height, 1) < 0.85;
      camera.fov = isPortrait ? 48 : 42;
      camera.aspect = Math.max(ctx.width, 1) / Math.max(ctx.height, 1);
      camera.updateProjectionMatrix();
      baseCamPos.set(isPortrait ? 0.5 : 0.9, isPortrait ? 18.6 : 16.4, isPortrait ? 5.8 : 5.2);
      baseCamLook.set(isPortrait ? 0.45 : 0.65, 1.0, -0.4);
      camera.position.copy(baseCamPos);
      camera.lookAt(baseCamLook);
    },

    onResize(width: number, height: number, ctx: Scene3DContext) {
      const isPortrait = width / Math.max(height, 1) < 0.85;
      ctx.camera.fov = isPortrait ? 48 : 42;
      ctx.camera.updateProjectionMatrix();
      baseCamPos.set(isPortrait ? 0.5 : 0.9, isPortrait ? 18.6 : 16.4, isPortrait ? 5.8 : 5.2);
    },

    update(dt: number, elapsed: number, ctx: Scene3DContext) {
      const isBoarding = Boolean(sharedRef?.current?.boarding);
      boardingBlend += ((isBoarding ? 1 : 0) - boardingBlend) * Math.min(1, dt * 3.8);
      ctx.cinematicBoost = boardingBlend * 0.55;
      ctx.dofFocus = boardingBlend * 0.4;

      // Subtle living steam idle shudder & firebox glow flicker on locomotive
      if (trainGroup) {
        trainGroup.position.z = 0.8 + Math.sin(elapsed * 0.65) * 0.14 - boardingBlend * 0.45;
      }
      if (fireboxLight) {
        fireboxLight.intensity = 7.5 + Math.sin(elapsed * 14.0) * 1.4 + Math.cos(elapsed * 23.0) * 0.9;
      }

      // Animate billowing curl-noise steam puffs (boosted gently during boarding!)
      const steamBoost = 1 + boardingBlend * 0.85;
      for (const sp of steamParticles) {
        sp.age += dt * steamBoost;
        if (sp.age >= sp.life) {
          sp.age = 0;
        }
        const t = sp.age / sp.life;
        const curlX = Math.sin(elapsed * 2.2 + t * 5.0) * 0.28 * t;
        const curlZ = Math.cos(elapsed * 1.9 + t * 4.2) * 0.24 * t;
        sp.sprite.position.set(
          sp.originX + sp.vx * sp.age + curlX,
          sp.originY + sp.vy * sp.age,
          sp.originZ + sp.vz * sp.age + curlZ
        );
        const scale = (sp.isPiston ? 0.55 : 0.85) + t * (sp.isPiston ? 1.55 : 2.6);
        sp.sprite.scale.set(scale, scale, 1);
        const mat = sp.sprite.material as THREE.SpriteMaterial;
        mat.opacity = Math.sin(t * Math.PI) * (sp.isPiston ? 0.36 : 0.44);
      }

      if (clockHand) {
        clockHand.rotation.z = -elapsed * 0.12;
      }

      // Update walking commuters & tracking contact shadows
      for (const p of passengers) {
        p.mixer.update(dt);
        if (p.isWalker) {
          p.root.position.z += p.dir * p.speed * dt;
          if (p.root.position.z > p.zMax) {
            p.dir = -1;
            p.root.rotation.y = Math.PI;
          } else if (p.root.position.z < p.zMin) {
            p.dir = 1;
            p.root.rotation.y = 0;
          }
          p.shadow.position.set(p.root.position.x, 1.016, p.root.position.z);
        }
      }

      // Smooth boarding camera glide toward the carriage door + gentle gyro parallax
      const gx = ctx.gyroTilt.x * 0.35;
      const gz = ctx.gyroTilt.y * 0.25;
      ctx.camera.position.set(
        THREE.MathUtils.lerp(baseCamPos.x + gx, -1.6, boardingBlend),
        THREE.MathUtils.lerp(baseCamPos.y, 4.2, boardingBlend),
        THREE.MathUtils.lerp(baseCamPos.z + gz, 4.4, boardingBlend)
      );
      ctx.camera.lookAt(
        THREE.MathUtils.lerp(baseCamLook.x, -3.2, boardingBlend),
        THREE.MathUtils.lerp(baseCamLook.y, 2.2, boardingBlend),
        THREE.MathUtils.lerp(baseCamLook.z, 4.6, boardingBlend)
      );
    },

    onThemeChange(isDark: boolean, ctx: Scene3DContext) {
      applyTheme(isDark, ctx.renderer, ctx.scene);
    },

    dispose() {
      envHandle?.dispose();
      if (rootGroup) disposeObject3D(rootGroup);
      passengers.length = 0;
      lampHalos.length = 0;
      steamParticles.length = 0;
    },
  };
}
