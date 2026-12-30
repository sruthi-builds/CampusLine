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
  getGlassRoughnessTexture,
  getMarbleTexture,
  getTicketPaperTexture,
  getWalnutWoodTexture,
  getWoodNormalTexture,
  loadGlbAsset,
  type Scene3DContext,
  type Scene3DController,
} from '../index';

export interface TicketCounterSharedState {
  tearing: boolean;
  tearSeqId: number;
  accentHex: string;
}

/**
 * Upgraded Grand Station Railway Ticket Office & Expressive Rigged Attendant (Part 14):
 * - Carved mahogany booth arch, striped heritage awning, brass grille, frosted glass, enamel station plaque.
 * - Scratched veined marble counter with brass edge, coin tray, service bell, ink pad, animated rubber stamp,
 *   rotating paper ticket roll, emerald banker's lamp with floating dust motes, swinging pendulum clock, and split-flap board.
 * - Blender-authored rigged `attendant.glb` with warm skin SSS, natural breathing/glancing/reaching/tearing/stamping/handover,
 *   paper-bending perforation tear + paper fibre particles + selective DoF focus during ticket handover!
 */
export function createTicketCounterController(
  sharedRef: { current: TicketCounterSharedState }
): Scene3DController {
  let rootGroup: THREE.Group | null = null;
  let envHandle: { dispose: () => void } | null = null;
  let mixer: THREE.AnimationMixer | null = null;
  let actions: Record<string, THREE.AnimationAction> = {};
  let attendantRoot: THREE.Object3D | null = null;
  let clockHourHand: THREE.Mesh | null = null;
  let clockMinHand: THREE.Mesh | null = null;
  let pendulumPivot: THREE.Group | null = null;
  let stampGroup: THREE.Group | null = null;
  let bellMesh: THREE.Mesh | null = null;
  let paperRollMesh: THREE.Mesh | null = null;
  let ticketPivot: THREE.Group | null = null;
  let ticketMeshMat: THREE.MeshStandardMaterial | null = null;
  let dustPoints: THREE.Points | null = null;
  let fibreParticles: THREE.Points | null = null;
  let fibreVel: Float32Array | null = null;
  let keyLight: THREE.DirectionalLight | null = null;
  let hemiLight: THREE.HemisphereLight | null = null;
  let lampLight: THREE.PointLight | null = null;
  let wallMat: THREE.MeshStandardMaterial | null = null;
  let marbleMat: THREE.MeshStandardMaterial | null = null;
  let lampHalo: THREE.Sprite | null = null;

  let lastTearSeqId = -1;
  let tearTime = -1;
  let tearBlend = 0;
  const camPos = new THREE.Vector3(0, 1.56, 2.72);
  const camLook = new THREE.Vector3(0, 1.38, -0.12);

  const playClip = (name: string, fade = 0.16, loop = true) => {
    const next = actions[name];
    if (!next) return;
    Object.values(actions).forEach((a) => {
      if (a !== next) a.fadeOut(fade);
    });
    next.reset();
    next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    next.clampWhenFinished = !loop;
    next.fadeIn(fade).play();
  };

  const applyTheme = (isDark: boolean, renderer: THREE.WebGLRenderer, scene: THREE.Scene) => {
    scene.background = new THREE.Color(isDark ? 0x091124 : 0x2f343d);
    renderer.toneMappingExposure = isDark ? 1.14 : 0.94;
    if (hemiLight) {
      hemiLight.color.setHex(isDark ? 0x4b6390 : 0xf4f7fb);
      hemiLight.groundColor.setHex(isDark ? 0x2a1b10 : 0x4b4744);
      hemiLight.intensity = isDark ? 0.92 : 1.08;
    }
    if (keyLight) {
      keyLight.color.setHex(isDark ? 0xffd584 : 0xfffaf2);
      keyLight.intensity = isDark ? 1.82 : 1.72;
    }
    if (lampLight) {
      lampLight.intensity = isDark ? 12.0 : 2.8;
    }
    if (lampHalo) {
      (lampHalo.material as THREE.SpriteMaterial).opacity = isDark ? 0.65 : 0.16;
    }
    if (wallMat) {
      wallMat.color.setHex(isDark ? 0x131e36 : 0xe5e3de);
    }
    if (marbleMat) {
      marbleMat.map = getMarbleTexture(isDark, 2, 1);
      marbleMat.needsUpdate = true;
    }
    envHandle?.dispose();
    envHandle = attachPrecomputedEnvironment(scene, renderer, isDark ? 'night' : 'morning');
  };

  return {
    async init(ctx: Scene3DContext) {
      const { scene, camera, renderer, isDark, profileConfig } = ctx;
      scene.background = new THREE.Color(isDark ? 0x091124 : 0x2f343d);
      renderer.toneMappingExposure = isDark ? 1.14 : 0.94;
      envHandle = attachPrecomputedEnvironment(scene, renderer, isDark ? 'night' : 'morning');

      rootGroup = new THREE.Group();
      scene.add(rootGroup);

      // Architectural Balanced Daylight / Cozy Warm Night Key + Banker's Lamp + Rim Fill
      hemiLight = new THREE.HemisphereLight(
        isDark ? 0x4b6390 : 0xf4f7fb,
        isDark ? 0x2a1b10 : 0x4b4744,
        isDark ? 0.92 : 1.08
      );
      scene.add(hemiLight);

      keyLight = new THREE.DirectionalLight(isDark ? 0xffd584 : 0xfffaf2, isDark ? 1.82 : 1.72);
      keyLight.position.set(2.4, 3.8, 3.2);
      if (profileConfig.enableRealtimeShadows && renderer.shadowMap.enabled) {
        keyLight.castShadow = true;
        keyLight.shadow.mapSize.set(profileConfig.shadowMapSize, profileConfig.shadowMapSize);
        keyLight.shadow.radius = profileConfig.shadowPcfRadius;
        keyLight.shadow.camera.near = 0.5;
        keyLight.shadow.camera.far = 12;
        keyLight.shadow.camera.left = -3;
        keyLight.shadow.camera.right = 3;
        keyLight.shadow.camera.top = 3;
        keyLight.shadow.camera.bottom = -1;
      }
      scene.add(keyLight);

      lampLight = new THREE.PointLight(0xffcf6a, isDark ? 12.0 : 2.8, 7.2, 1.6);
      lampLight.position.set(-0.96, 1.50, 0.36);
      scene.add(lampLight);

      const rimFill = new THREE.DirectionalLight(isDark ? 0xf59e0b : 0x7dd3fc, isDark ? 0.72 : 0.54);
      rimFill.position.set(-2.5, 2.2, -1.5);
      scene.add(rimFill);

      // Shared Full PBR Materials
      const woodNormal = getWoodNormalTexture(2, 1);
      const metalNormal = getBrushedMetalNormalTexture(2, 2);
      const metalRough = getBrushedMetalRoughnessTexture(2, 2);
      const cornerAo = getBakedCornerAoTexture();

      const mahoganyMat = new THREE.MeshStandardMaterial({
        map: getWalnutWoodTexture(2, 1),
        normalMap: woodNormal,
        normalScale: new THREE.Vector2(0.72, 0.72),
        aoMap: cornerAo,
        aoMapIntensity: 0.58,
        color: 0x6b3a24,
        roughness: 0.36,
        metalness: 0.06,
      });
      marbleMat = new THREE.MeshStandardMaterial({
        map: getMarbleTexture(isDark, 2, 1),
        roughnessMap: metalRough, // subtle hairline marble wear & micro-scratches!
        aoMap: cornerAo,
        aoMapIntensity: 0.38,
        roughness: 0.18,
        metalness: 0.08,
        envMapIntensity: 1.5,
      });
      const brassMat = new THREE.MeshStandardMaterial({
        color: 0xe2ad42,
        normalMap: metalNormal,
        normalScale: new THREE.Vector2(0.38, 0.38),
        roughnessMap: metalRough,
        roughness: 0.24,
        metalness: 0.96,
        envMapIntensity: 1.65,
      });
      applyFresnelRimEnhancement(brassMat, {
        color: 0xffe094,
        intensity: 0.44,
        power: 2.6,
        cacheKey: 'cl_fresnel_station_brass',
      });

      const glassMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0xffe8c2 : 0xdbeafe,
        roughnessMap: getGlassRoughnessTexture(),
        roughness: 0.08,
        metalness: 0.16,
        transparent: true,
        opacity: 0.24,
        envMapIntensity: 1.7,
      });
      applyFresnelRimEnhancement(glassMat, {
        color: isDark ? 0xfcd34d : 0xe0f2fe,
        intensity: 0.80,
        power: 2.4,
        cacheKey: 'cl_fresnel_booth_glass',
      });

      wallMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x131e36 : 0xe5e3de,
        aoMap: cornerAo,
        aoMapIntensity: 0.48,
        roughness: 0.78,
      });

      // =====================================================================
      // 1. GRAND STATION BACKDROP WALL, STRIPED AWNING, PENDULUM CLOCK & SPLIT-FLAP BOARD
      // =====================================================================
      const backWall = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(8.2, 4.4, 0.2)), wallMat);
      backWall.position.set(0, 1.9, -1.36);
      backWall.receiveShadow = true;
      rootGroup.add(backWall);

      const wainscot = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(8.0, 1.28, 0.24)), mahoganyMat);
      wainscot.position.set(0, 0.64, -1.32);
      rootGroup.add(wainscot);

      // Striped Heritage Ticket Office Awning along top transom!
      const stripeCrimson = new THREE.MeshStandardMaterial({ color: 0x7c1d24, roughness: 0.82 });
      const stripeCream = new THREE.MeshStandardMaterial({ color: 0xf4ead2, roughness: 0.85 });
      for (let s = -7; s <= 7; s++) {
        const slat = new THREE.Mesh(
          new THREE.BoxGeometry(0.24, 0.05, 0.72),
          Math.abs(s) % 2 === 0 ? stripeCrimson : stripeCream
        );
        slat.position.set(s * 0.24, 2.66, 0.44);
        slat.rotation.x = 0.42;
        rootGroup.add(slat);
      }

      // Split-Flap Station Departure Board on back-right wall
      const boardFrame = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.72, 0.08), brassMat);
      boardFrame.position.set(1.52, 2.10, -1.20);
      rootGroup.add(boardFrame);
      const boardFace = new THREE.Mesh(
        new THREE.BoxGeometry(1.68, 0.62, 0.09),
        new THREE.MeshStandardMaterial({ color: 0x0b1224, roughness: 0.35 })
      );
      boardFace.position.set(1.52, 2.10, -1.19);
      rootGroup.add(boardFace);
      const amberLed = new THREE.MeshStandardMaterial({
        color: 0xfde047,
        emissive: 0xf59e0b,
        emissiveIntensity: 2.3,
      });
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 10; c++) {
          const flap = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.09, 0.02), amberLed);
          flap.position.set(0.92 + c * 0.132, 2.26 - r * 0.16, -1.13);
          rootGroup.add(flap);
        }
      }

      // Heritage Pendulum Wall Clock on back-left wall
      const clockGroup = new THREE.Group();
      clockGroup.position.set(-1.42, 2.12, -1.19);
      const clockCase = new THREE.Mesh(new THREE.BoxGeometry(0.56, 1.05, 0.14), mahoganyMat);
      clockCase.position.set(0, -0.32, -0.06);
      clockGroup.add(clockCase);
      const clockRim = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.04, 12, 28), brassMat);
      clockGroup.add(clockRim);
      const clockDial = new THREE.Mesh(
        new THREE.CircleGeometry(0.30, 28),
        new THREE.MeshStandardMaterial({
          color: 0xfffbeb,
          emissive: 0xfde68a,
          emissiveIntensity: isDark ? 0.72 : 0.18,
        })
      );
      clockGroup.add(clockDial);
      const handMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.4 });
      const hGeo = new THREE.BoxGeometry(0.026, 0.16, 0.01);
      hGeo.translate(0, 0.07, 0);
      clockHourHand = new THREE.Mesh(hGeo, handMat);
      clockHourHand.position.z = 0.015;
      clockGroup.add(clockHourHand);
      const mGeo = new THREE.BoxGeometry(0.018, 0.23, 0.01);
      mGeo.translate(0, 0.10, 0);
      clockMinHand = new THREE.Mesh(mGeo, handMat);
      clockMinHand.position.z = 0.02;
      clockGroup.add(clockMinHand);

      // Swinging Brass Pendulum below the dial
      pendulumPivot = new THREE.Group();
      pendulumPivot.position.set(0, -0.32, 0.04);
      const pRod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.42, 6), brassMat);
      pRod.position.y = -0.21;
      const pBob = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.025, 16), brassMat);
      pBob.rotation.x = Math.PI / 2;
      pBob.position.y = -0.44;
      pendulumPivot.add(pRod, pBob);
      clockGroup.add(pendulumPivot);
      rootGroup.add(clockGroup);

      // =====================================================================
      // 2. CARVED MAHOGANY & MARBLE COUNTER, BRASS GRILLE, PROPS & DUST MOTES
      // =====================================================================
      const counterBase = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(4.4, 1.02, 0.96)), mahoganyMat);
      counterBase.position.set(0, 0.51, 0.25);
      counterBase.receiveShadow = true;
      rootGroup.add(counterBase);

      const counterTop = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(4.58, 0.09, 1.14)), marbleMat);
      counterTop.position.set(0, 1.05, 0.28);
      counterTop.receiveShadow = true;
      rootGroup.add(counterTop);

      const brassLip = new THREE.Mesh(new THREE.BoxGeometry(4.60, 0.038, 0.05), brassMat);
      brassLip.position.set(0, 1.05, 0.86);
      rootGroup.add(brassLip);

      // Carved Mahogany Booth Arch & Fresnel Glass Partitions + Brass Security Bars
      for (const sx of [-1.42, 1.42]) {
        const pillar = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.18, 1.56, 0.18)), mahoganyMat);
        pillar.position.set(sx, 1.84, 0.46);
        rootGroup.add(pillar);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.09, 0.24), brassMat);
        cap.position.set(sx, 2.60, 0.46);
        rootGroup.add(cap);
        const pShadow = createContactShadowMesh(0.34, 0.34, 0.42);
        pShadow.position.set(sx, 1.098, 0.46);
        rootGroup.add(pShadow);
      }

      const headerBeam = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(3.25, 0.22, 0.22)), mahoganyMat);
      headerBeam.position.set(0, 2.58, 0.46);
      rootGroup.add(headerBeam);
      const enamelSign = new THREE.Mesh(
        new THREE.BoxGeometry(1.56, 0.14, 0.04),
        new THREE.MeshStandardMaterial({ color: 0x0b3b24, roughness: 0.22, metalness: 0.2 })
      );
      enamelSign.position.set(0, 2.58, 0.58);
      rootGroup.add(enamelSign);

      for (const side of [-1, 1]) {
        const panel = new THREE.Mesh(new THREE.BoxGeometry(0.76, 1.24, 0.03), glassMat);
        panel.position.set(side * 1.0, 1.78, 0.46);
        rootGroup.add(panel);
        for (let b = 0; b < 3; b++) {
          const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 1.26, 8), brassMat);
          bar.position.set(side * (0.74 + b * 0.24), 1.78, 0.48);
          rootGroup.add(bar);
        }
      }

      const archHalf = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.028, 10, 28, Math.PI), brassMat);
      archHalf.position.set(0, 1.98, 0.46);
      rootGroup.add(archHalf);

      // --- COUNTER PROPS: Coin Tray, Service Bell, Ink Pad, Animated Rubber Stamp, Paper Roll, Banker's Lamp ---
      // Brass Coin Tray right in front of window
      const coinTray = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.12, 0.02, 20), brassMat);
      coinTray.position.set(0.0, 1.105, 0.62);
      rootGroup.add(coinTray);

      // Service Bell
      bellMesh = new THREE.Mesh(new THREE.SphereGeometry(0.085, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.52), brassMat);
      bellMesh.position.set(-0.62, 1.095, 0.58);
      rootGroup.add(bellMesh);
      const bellKnob = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.03, 10), brassMat);
      bellKnob.position.set(-0.62, 1.185, 0.58);
      rootGroup.add(bellKnob);

      // Ink Pad + Wooden Brass-Collar Rubber Stamp (animates down on ticket tear!)
      const inkPad = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.028, 0.12),
        new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.72 })
      );
      inkPad.position.set(0.68, 1.11, 0.54);
      rootGroup.add(inkPad);

      stampGroup = new THREE.Group();
      stampGroup.position.set(0.54, 1.12, 0.54);
      const stampBase = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.03, 0.07), mahoganyMat);
      const stampStem = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.022, 0.10, 10), brassMat);
      stampStem.position.y = 0.06;
      const stampHandle = new THREE.Mesh(new THREE.SphereGeometry(0.036, 12, 10), mahoganyMat);
      stampHandle.position.y = 0.12;
      stampGroup.add(stampBase, stampStem, stampHandle);
      rootGroup.add(stampGroup);

      // Rotating Ticket Paper Roll Dispenser
      const dispenserStand = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.12, 0.18), brassMat);
      dispenserStand.position.set(0.92, 1.15, 0.36);
      rootGroup.add(dispenserStand);
      paperRollMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(0.10, 0.10, 0.15, 20),
        new THREE.MeshStandardMaterial({ map: getTicketPaperTexture(), roughness: 0.72 })
      );
      paperRollMesh.rotation.z = Math.PI / 2;
      paperRollMesh.position.set(0.92, 1.24, 0.36);
      rootGroup.add(paperRollMesh);

      // Emerald Banker's Lamp + Warm Halo + Floating Dust Motes in its Light Cone!
      const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 0.06, 16), brassMat);
      lampBase.position.set(-0.98, 1.12, 0.36);
      const lampStem = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.026, 0.34, 10), brassMat);
      lampStem.position.set(-0.98, 1.31, 0.36);
      const emeraldMat = new THREE.MeshStandardMaterial({
        color: 0x059669,
        emissive: 0x10b981,
        emissiveIntensity: 0.72,
        roughness: 0.18,
      });
      const lampShade = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.16, 0.13, 14), emeraldMat);
      lampShade.rotation.z = Math.PI / 2;
      lampShade.position.set(-0.92, 1.48, 0.36);
      rootGroup.add(lampBase, lampStem, lampShade);

      const lampShadow = createContactShadowMesh(0.40, 0.40, 0.48);
      lampShadow.position.set(-0.98, 1.098, 0.36);
      rootGroup.add(lampShadow);

      lampHalo = createBloomHaloSprite({ color: 0xffd166, scale: 0.92, opacity: isDark ? 0.65 : 0.16 });
      lampHalo.position.set(-0.92, 1.44, 0.42);
      rootGroup.add(lampHalo);

      // Floating warm dust motes drifting inside the banker's lamp & booth light beam
      const moteCount = 38;
      const motePos = new Float32Array(moteCount * 3);
      for (let i = 0; i < moteCount; i++) {
        motePos[i * 3] = -1.2 + Math.random() * 2.4;
        motePos[i * 3 + 1] = 1.15 + Math.random() * 1.25;
        motePos[i * 3 + 2] = -0.2 + Math.random() * 0.9;
      }
      const moteGeo = new THREE.BufferGeometry();
      moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
      dustPoints = new THREE.Points(
        moteGeo,
        new THREE.PointsMaterial({
          color: 0xffe8a3,
          size: 0.022,
          transparent: true,
          opacity: 0.55,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      rootGroup.add(dustPoints);

      // 5 Colored Club Ticket Stacks across marble counter + grounded contact shadows
      const stackColors = [0x0ea5e9, 0xf59e0b, 0x10b981, 0x8b5cf6, 0xec4899];
      const paperTex = getTicketPaperTexture();
      stackColors.forEach((col, i) => {
        const sx = -0.44 + i * 0.22;
        const stMat = new THREE.MeshStandardMaterial({ map: paperTex, color: col, roughness: 0.68 });
        const stack = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.15, 0.075, 0.22)), stMat);
        stack.position.set(sx, 1.132, 0.32);
        stack.rotation.y = (i - 2) * 0.05;
        rootGroup!.add(stack);

        const stShadow = createContactShadowMesh(0.24, 0.30, 0.44);
        stShadow.position.set(sx, 1.097, 0.32);
        rootGroup!.add(stShadow);
      });

      // Bending Torn Ticket Mesh handed toward camera + Bursting Paper Fibre Particles!
      ticketPivot = new THREE.Group();
      ticketPivot.visible = false;
      ticketMeshMat = new THREE.MeshStandardMaterial({
        map: paperTex,
        color: 0x0ea5e9,
        roughness: 0.56,
        side: THREE.DoubleSide,
      });
      const tMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.16, 6, 2), ticketMeshMat);
      ticketPivot.add(tMesh);
      ticketPivot.position.set(0.05, 1.32, 0.46);
      rootGroup.add(ticketPivot);

      const fibreCount = 24;
      const fPos = new Float32Array(fibreCount * 3);
      fibreVel = new Float32Array(fibreCount * 3);
      const fGeo = new THREE.BufferGeometry();
      fGeo.setAttribute('position', new THREE.BufferAttribute(fPos, 3));
      fibreParticles = new THREE.Points(
        fGeo,
        new THREE.PointsMaterial({ color: 0xfef3c7, size: 0.028, transparent: true, opacity: 0.0 })
      );
      fibreParticles.visible = false;
      rootGroup.add(fibreParticles);

      // =====================================================================
      // 3. RIGGED HUMAN TICKET ATTENDANT (attendant.glb + Skin SSS + Expressive Motion)
      // =====================================================================
      const attendantAsset = await loadGlbAsset('attendant');
      const inst = cloneGlbInstance(attendantAsset, {
        castShadow: profileConfig.enableRealtimeShadows && renderer.shadowMap.enabled,
        receiveShadow: true,
        cloneMaterials: true,
        onMaterial: (mat, meshName) => enhanceGlbCharacterMaterial(mat, meshName, { isDark }),
      });
      attendantRoot = inst.root;
      mixer = inst.mixer;
      actions = inst.actions;
      attendantRoot.position.set(0, 0.08, -0.36);
      attendantRoot.scale.setScalar(0.94);
      rootGroup.add(attendantRoot);
      playClip('Idle', 0.1, true);

      const initAspect = Math.max(ctx.width, 1) / Math.max(ctx.height, 1);
      camera.fov = initAspect < 1.35 ? 43 : 38;
      camera.aspect = initAspect;
      camera.updateProjectionMatrix();
      camera.position.copy(camPos);
      camera.lookAt(camLook);
    },

    onResize(width: number, height: number, ctx: Scene3DContext) {
      const aspect = Math.max(width, 1) / Math.max(height, 1);
      const nextFov = aspect < 1.35 ? 43 : 38;
      if (ctx.camera.fov !== nextFov) {
        ctx.camera.fov = nextFov;
        ctx.camera.updateProjectionMatrix();
      }
    },

    update(dt: number, elapsed: number, ctx: Scene3DContext) {
      const state = sharedRef.current;
      mixer?.update(dt);

      // Subtle living attendant breathing & friendly counter glancing when idle
      if (attendantRoot && !state.tearing) {
        attendantRoot.position.y = 0.08 + Math.sin(elapsed * 2.1) * 0.008;
        attendantRoot.rotation.y = Math.sin(elapsed * 0.72) * 0.09;
      }

      // Trigger full Reach -> Tear -> Stamp -> Handover sequence!
      if (state.tearing && state.tearSeqId !== lastTearSeqId) {
        lastTearSeqId = state.tearSeqId;
        tearTime = 0;
        if (ticketMeshMat) ticketMeshMat.color.set(state.accentHex || '#0EA5E9');
        playClip('ReachTearHandOver', 0.12, false);

        // Reset paper fibre burst around perforation seam
        if (fibreParticles && fibreVel) {
          const posAttr = fibreParticles.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          for (let i = 0; i < arr.length; i += 3) {
            arr[i] = 0.12 + (Math.random() - 0.5) * 0.12;
            arr[i + 1] = 1.24 + (Math.random() - 0.5) * 0.06;
            arr[i + 2] = 0.42 + (Math.random() - 0.5) * 0.08;
            fibreVel[i] = (Math.random() - 0.5) * 0.8;
            fibreVel[i + 1] = 0.35 + Math.random() * 0.55;
            fibreVel[i + 2] = 0.3 + Math.random() * 0.6;
          }
          posAttr.needsUpdate = true;
          fibreParticles.visible = true;
        }
      } else if (!state.tearing && lastTearSeqId !== -1 && tearBlend > 0.05) {
        playClip('Idle', 0.25, true);
        tearTime = -1;
      }

      const targetTear = state.tearing ? 1 : 0;
      tearBlend += (targetTear - tearBlend) * Math.min(1, dt * 5.2);

      // Selective DoF focus during ticket handover!
      ctx.dofFocus = tearBlend * 0.58;
      ctx.cinematicBoost = tearBlend * 0.42;

      if (tearTime >= 0) {
        tearTime += dt;
        // Spin paper roll slightly & animate rubber stamp impact (0.45s - 0.80s)
        if (paperRollMesh && tearTime < 0.45) {
          paperRollMesh.rotation.x += dt * 4.2;
        }
        if (bellMesh && tearTime < 0.35) {
          bellMesh.rotation.z = Math.sin(tearTime * 48) * 0.12 * (1 - tearTime / 0.35);
        }
        if (stampGroup) {
          const stampT = tearTime > 0.42 && tearTime < 0.82 ? Math.sin(((tearTime - 0.42) / 0.40) * Math.PI) : 0;
          stampGroup.position.set(
            THREE.MathUtils.lerp(0.54, 0.16, stampT),
            1.12 + Math.sin(stampT * Math.PI) * 0.16 - (stampT > 0.72 ? 0.04 : 0),
            THREE.MathUtils.lerp(0.54, 0.46, stampT)
          );
        }
        // Animate flying paper fibre particles
        if (fibreParticles && fibreVel && tearTime < 1.1) {
          const fMat = fibreParticles.material as THREE.PointsMaterial;
          fMat.opacity = Math.max(0, 1 - tearTime / 1.0);
          const posAttr = fibreParticles.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          for (let i = 0; i < arr.length; i += 3) {
            arr[i] += fibreVel[i] * dt;
            arr[i + 1] += fibreVel[i + 1] * dt;
            arr[i + 2] += fibreVel[i + 2] * dt;
            fibreVel[i + 1] -= 1.6 * dt;
          }
          posAttr.needsUpdate = true;
        } else if (fibreParticles) {
          fibreParticles.visible = false;
        }
      }

      if (ticketPivot) {
        ticketPivot.visible = tearBlend > 0.18;
        ticketPivot.position.set(
          THREE.MathUtils.lerp(0.28, 0.0, tearBlend),
          THREE.MathUtils.lerp(1.22, 1.42, tearBlend),
          THREE.MathUtils.lerp(0.36, 1.56, tearBlend)
        );
        ticketPivot.rotation.set(
          THREE.MathUtils.lerp(-0.5, -0.10, tearBlend),
          THREE.MathUtils.lerp(0.35, 0.0, tearBlend) + Math.sin(elapsed * 4.0) * 0.04,
          THREE.MathUtils.lerp(0.18, 0.0, tearBlend)
        );
      }

      // Tick heritage pendulum clock & gently float dust motes in lamp beam
      if (clockHourHand && clockMinHand) {
        const now = new Date();
        const mins = now.getMinutes() + now.getSeconds() / 60;
        clockHourHand.rotation.z = -((now.getHours() % 12) / 12) * Math.PI * 2 - (mins / 720) * Math.PI * 2;
        clockMinHand.rotation.z = -(mins / 60) * Math.PI * 2;
      }
      if (pendulumPivot) {
        pendulumPivot.rotation.z = Math.sin(elapsed * 3.14) * 0.22;
      }
      if (dustPoints) {
        const pos = dustPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
        const arr = pos.array as Float32Array;
        for (let i = 0; i < arr.length; i += 3) {
          arr[i + 1] += Math.sin(elapsed * 0.7 + i) * 0.0007;
          arr[i] += Math.cos(elapsed * 0.5 + i) * 0.0005;
        }
        pos.needsUpdate = true;
      }

      // Responsive framing: keep full attendant (head through hands & counter) inside frame on mobile AND desktop!
      const aspect = Math.max(ctx.width, 1) / Math.max(ctx.height, 1);
      const isNarrow = aspect < 1.35;
      const desiredFov = isNarrow ? 43 : 38;
      if (ctx.camera.fov !== desiredFov) {
        ctx.camera.fov = desiredFov;
        ctx.camera.updateProjectionMatrix();
      }
      const baseZ = isNarrow ? 3.22 : 2.86;
      const tearZ = isNarrow ? 2.68 : 2.38;
      const gyroX = ctx.gyroTilt.x * 0.10;
      const gyroY = ctx.gyroTilt.y * 0.06;
      camPos.set(
        Math.sin(elapsed * 0.42) * 0.05 + gyroX,
        THREE.MathUtils.lerp(1.52, 1.46, tearBlend) + Math.cos(elapsed * 0.34) * 0.02 + gyroY,
        THREE.MathUtils.lerp(baseZ, tearZ, tearBlend)
      );
      camLook.set(0, THREE.MathUtils.lerp(1.36, 1.34, tearBlend), THREE.MathUtils.lerp(-0.16, 0.36, tearBlend));
      ctx.camera.position.copy(camPos);
      ctx.camera.lookAt(camLook);
    },

    onThemeChange(isDark: boolean, ctx: Scene3DContext) {
      applyTheme(isDark, ctx.renderer, ctx.scene);
    },

    dispose() {
      envHandle?.dispose();
      if (rootGroup) disposeObject3D(rootGroup);
    },
  };
}
