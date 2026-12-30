import * as THREE from 'three';
import {
  applyFresnelRimEnhancement,
  cloneGlbInstance,
  createBloomHaloSprite,
  createCinematicThamesWater,
  createContactShadowMesh,
  createDayNightRig,
  disposeObject3D,
  enhanceGlbCharacterMaterial,
  enhanceLondonEyeCapsuleMaterial,
  ensureUv2,
  getArchitecturalMetalnessTexture,
  getAsphaltRoadTexture,
  getBakedCornerAoTexture,
  getBrickNormalTexture,
  getBrushedMetalNormalTexture,
  getBrushedMetalRoughnessTexture,
  getBuildingNormalTexture,
  getConcreteNormalTexture,
  getGlassTowerTexture,
  getLimestoneFacadeTexture,
  getPlatformConcreteTexture,
  getPromenadePuddleRoughnessTexture,
  getVictorianBrickTexture,
  getWarehouseFacadeTexture,
  loadGlbAsset,
  type CinematicThamesWaterHandle,
  type DayNightLightRig,
  type FresnelUniformHandle,
  type ModelAssetKey,
  type Scene3DContext,
  type Scene3DController,
} from '../index';

export interface LondonEyeSharedState {
  /** Continuous wheel position in event indices (updated directly from swipe gesture -> zero React re-renders!) */
  wheelPos: number;
  eventCount: number;
  emptyMode: boolean;
  /** 0..1 smooth Pod Dive transition when tapping the selected capsule */
  zoomProgress: number;
  /** Hex accent color of the active event/club for subtle pod halo */
  activeAccentHex: string;
  /** Optional Time-Travel Sun Arc hour (0..24) or null to follow Day/Night toggle */
  timeOfDayHour?: number | null;
  /** Real occupancy ratio (0..1) of the active event from backend data (never invented) */
  activeOccupancyRatio?: number;
  /** Optional real next registration deadline hour/minute for Clock Tower hands */
  nextDeadlineDateIso?: string | null;
  /** Increment to trigger an optional 3s GPU Drone Light Show above the Thames */
  droneShowKey?: number;
}

interface RiverboatEntry {
  group: THREE.Group;
  wakeMesh: THREE.Mesh;
  speed: number;
  dir: number;
  xLimit: number;
  bobPhase: number;
}

interface VehicleEntry {
  group: THREE.Group;
  speed: number;
  dir: number;
  xMin: number;
  xMax: number;
}

interface CloudEntry {
  group: THREE.Group;
  speed: number;
  xLimit: number;
}

interface BirdEntry {
  group: THREE.Group;
  wingL: THREE.Mesh;
  wingR: THREE.Mesh;
  angle: number;
  radius: number;
  height: number;
  speed: number;
}

const CAPSULE_COUNT_ULTRA = 24;
const WHEEL_RADIUS = 13.8;
const WHEEL_CENTER = new THREE.Vector3(-4.2, 15.0, -2.0);
const WESTMINSTER_POS = new THREE.Vector3(-15.5, 2.2, -46.0);
const BIG_BEN_WORLD_X = WESTMINSTER_POS.x + 6.8;

const COLOR_SILVER_WHEEL = new THREE.Color(0xeef3f8);
const COLOR_GOLD_WHEEL = new THREE.Color(0xf2d7a0);
const COLOR_SILVER_SPOKE = new THREE.Color(0xdbe5ef);
const COLOR_GOLD_SPOKE = new THREE.Color(0xf6e2b8);
const COLOR_SILVER_FRESNEL = new THREE.Color(0xbae6fd);
const COLOR_GOLD_FRESNEL = new THREE.Color(0xffc857);
const COLOR_DAY_BANK = new THREE.Color(0xd8cfc0);
const COLOR_NIGHT_BANK = new THREE.Color(0x3a4358);
const COLOR_DAY_LIME = new THREE.Color(0xdfd0b2);
const COLOR_NIGHT_LIME = new THREE.Color(0x9a8d78);

/**
 * Master London Eye 3D World & Edge-On Interactive Capsule Discovery Scene.
 * - DISTINCT MATERIAL IDENTITIES: Brushed White-Silver steel in Morning vs Champagne-Gold with travelling LED pulse at Night!
 * - EDGE-ON 78% CAPSULE CAMERA COMPOSITION: Foreground selected glass capsule faces the user prominently (~78% mobile screen width)
 *   with neighbouring capsules peeking cleanly above and below, while the curved rim, spokes, A-frame, Thames, Big Ben & living
 *   London architecture sweep behind it.
 * - COMPLETE TIERED LAND & WATERFRONT (ZERO floating buildings): South Bank promenade (puddles, railings, bollards, benches, lamps,
 *   Jubilee Park) -> wet-base granite seawalls -> Thames river with wave-distorted planar reflections -> North Bank seawall, asphalt
 *   roads, sidewalks, foundations & 4 distinct London architectural families (Victorian red-brick, Limestone civic, Glass towers, Warehouses).
 * - LIVING LONDON: Red double-decker buses, London cabs with head/tail lights, riverboats with wakes, soaring gulls, 3 cloud layers,
 *   Clock Tower with live/deadline hands, Time-Travel Sun Arc, Pod Dive flight, Gyroscope parallax (<=4 deg), and optional Drone Show!
 */
export function createLondonEyeController(
  sharedRef: { current: LondonEyeSharedState }
): Scene3DController {
  let lightRig: DayNightLightRig | null = null;
  let rootGroup: THREE.Group | null = null;
  let wheelRotor: THREE.Group | null = null;
  let highlightRing: THREE.Mesh | null = null;
  let highlightMat: THREE.MeshStandardMaterial | null = null;
  let wheelMetalMat: THREE.MeshStandardMaterial | null = null;
  let spokeCableMat: THREE.MeshStandardMaterial | null = null;
  let ledStripMat: THREE.MeshStandardMaterial | null = null;
  let ledBulbInst: THREE.InstancedMesh | null = null;
  let thamesWater: CinematicThamesWaterHandle | null = null;
  let nightLightsGroup: THREE.Group | null = null;
  let bankMatRef: THREE.MeshStandardMaterial | null = null;
  let roadMatRef: THREE.MeshStandardMaterial | null = null;
  let victorianMat: THREE.MeshStandardMaterial | null = null;
  let limestoneCityMat: THREE.MeshStandardMaterial | null = null;
  let glassTowerMat: THREE.MeshStandardMaterial | null = null;
  let warehouseMat: THREE.MeshStandardMaterial | null = null;
  let limestoneMatRef: THREE.MeshStandardMaterial | null = null;
  let clockFaceMat: THREE.MeshStandardMaterial | null = null;
  let clockHourHand: THREE.Mesh | null = null;
  let clockMinHand: THREE.Mesh | null = null;
  let bridgeLampMat: THREE.MeshStandardMaterial | null = null;
  let boatCabinMat: THREE.MeshStandardMaterial | null = null;
  let cloudMat: THREE.MeshStandardMaterial | null = null;
  let wheelFresnel: FresnelUniformHandle | null = null;
  let dronePoints: THREE.Points | null = null;
  let droneBasePos: Float32Array | null = null;
  let droneTargetPos: Float32Array | null = null;

  const capsuleHolders: THREE.Group[] = [];
  const podMixers: THREE.AnimationMixer[] = [];
  const capsuleFresnelHandles: FresnelUniformHandle[] = [];
  const capsuleInteriorMats: THREE.MeshStandardMaterial[] = [];
  const capsuleFrameMats: THREE.MeshStandardMaterial[] = [];
  const nightBloomSprites: { sprite: THREE.Sprite; baseOpacity: number }[] = [];
  const ledDummy = new THREE.Object3D();
  const ledColorTmp = new THREE.Color();

  const boats: RiverboatEntry[] = [];
  const vehicles: VehicleEntry[] = [];
  const clouds: CloudEntry[] = [];
  const birds: BirdEntry[] = [];
  const treeCrowns: THREE.Object3D[] = [];

  // Smooth camera & physics state (zero React re-renders!)
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const targetCamPos = new THREE.Vector3();
  const targetCamLook = new THREE.Vector3();
  let smoothWheelAngle = 0;
  let prevWheelAngle = 0;
  let capsuleSway = 0;
  let capsuleSwayVel = 0;
  let emptyBlend = 0;
  let lastAppliedHour: number | null | undefined = undefined;
  let lastDroneKey = 0;
  let droneTimer = -1;
  let lastDarkTexState: boolean | null = null;

  const syncMaterialIdentity = (nightMix: number, isDarkTex: boolean) => {
    const m = THREE.MathUtils.clamp(nightMix, 0, 1);

    // 1. DISTINCT WHEEL MATERIAL IDENTITY: Brushed White-Silver (Morning) <-> Champagne-Gold (Night)!
    if (wheelMetalMat) {
      wheelMetalMat.color.copy(COLOR_SILVER_WHEEL).lerp(COLOR_GOLD_WHEEL, m);
      wheelMetalMat.metalness = THREE.MathUtils.lerp(0.95, 0.90, m);
      wheelMetalMat.roughness = THREE.MathUtils.lerp(0.30, 0.25, m);
      wheelMetalMat.envMapIntensity = THREE.MathUtils.lerp(1.45, 1.65, m);
    }
    if (spokeCableMat) {
      spokeCableMat.color.copy(COLOR_SILVER_SPOKE).lerp(COLOR_GOLD_SPOKE, m);
      spokeCableMat.metalness = THREE.MathUtils.lerp(0.94, 0.88, m);
      spokeCableMat.roughness = THREE.MathUtils.lerp(0.28, 0.24, m);
    }
    if (wheelFresnel) {
      wheelFresnel.uFresnelColor.value.copy(COLOR_SILVER_FRESNEL).lerp(COLOR_GOLD_FRESNEL, m);
      wheelFresnel.uFresnelIntensity.value = THREE.MathUtils.lerp(0.42, 0.96, m);
    }
    for (const fm of capsuleFrameMats) {
      fm.color.copy(COLOR_SILVER_WHEEL).lerp(COLOR_GOLD_WHEEL, m);
    }
    for (const h of capsuleFresnelHandles) {
      h.uFresnelColor.value.copy(COLOR_SILVER_FRESNEL).lerp(COLOR_GOLD_FRESNEL, m);
      h.uFresnelIntensity.value = THREE.MathUtils.lerp(0.72, 1.18, m);
    }
    for (const im of capsuleInteriorMats) {
      im.emissiveIntensity = THREE.MathUtils.lerp(0.08, 1.12, m);
    }

    // 2. Architectural textures swap cleanly once across Day/Night threshold
    if (lastDarkTexState !== isDarkTex) {
      lastDarkTexState = isDarkTex;
      if (bankMatRef) {
        bankMatRef.map = getPlatformConcreteTexture(isDarkTex, 16, 4);
        bankMatRef.needsUpdate = true;
      }
      if (roadMatRef) {
        roadMatRef.map = getAsphaltRoadTexture(isDarkTex, 18, 1);
        roadMatRef.needsUpdate = true;
      }
      if (victorianMat) {
        victorianMat.map = getVictorianBrickTexture(isDarkTex, 2, 3);
        victorianMat.emissive.setHex(isDarkTex ? 0xffbc58 : 0x000000);
        victorianMat.emissiveMap = isDarkTex ? getVictorianBrickTexture(true, 2, 3) : null;
        victorianMat.emissiveIntensity = isDarkTex ? 0.88 : 0.0;
        victorianMat.needsUpdate = true;
      }
      if (limestoneCityMat) {
        limestoneCityMat.map = getLimestoneFacadeTexture(isDarkTex, 2, 3);
        limestoneCityMat.emissive.setHex(isDarkTex ? 0xffc060 : 0x000000);
        limestoneCityMat.emissiveMap = isDarkTex ? getLimestoneFacadeTexture(true, 2, 3) : null;
        limestoneCityMat.emissiveIntensity = isDarkTex ? 0.72 : 0.0;
        limestoneCityMat.needsUpdate = true;
      }
      if (glassTowerMat) {
        glassTowerMat.map = getGlassTowerTexture(isDarkTex, 2, 4);
        glassTowerMat.emissive.setHex(isDarkTex ? 0xffca72 : 0x000000);
        glassTowerMat.emissiveMap = isDarkTex ? getGlassTowerTexture(true, 2, 4) : null;
        glassTowerMat.emissiveIntensity = isDarkTex ? 0.92 : 0.0;
        glassTowerMat.needsUpdate = true;
      }
      if (warehouseMat) {
        warehouseMat.map = getWarehouseFacadeTexture(isDarkTex, 2, 2);
        warehouseMat.emissive.setHex(isDarkTex ? 0xf5a84b : 0x000000);
        warehouseMat.emissiveMap = isDarkTex ? getWarehouseFacadeTexture(true, 2, 2) : null;
        warehouseMat.emissiveIntensity = isDarkTex ? 0.65 : 0.0;
        warehouseMat.needsUpdate = true;
      }
    }

    if (bankMatRef) bankMatRef.color.copy(COLOR_DAY_BANK).lerp(COLOR_NIGHT_BANK, m);
    if (limestoneMatRef) limestoneMatRef.color.copy(COLOR_DAY_LIME).lerp(COLOR_NIGHT_LIME, m);
    if (ledStripMat) ledStripMat.emissiveIntensity = THREE.MathUtils.lerp(0.0, 2.8, m);
    if (ledBulbInst) ledBulbInst.visible = m > 0.14;
    if (clockFaceMat) clockFaceMat.emissiveIntensity = THREE.MathUtils.lerp(0.32, 2.9, m);
    if (bridgeLampMat) bridgeLampMat.emissiveIntensity = THREE.MathUtils.lerp(0.14, 3.5, m);
    if (boatCabinMat) boatCabinMat.emissiveIntensity = THREE.MathUtils.lerp(0.10, 2.5, m);
    if (cloudMat) {
      cloudMat.color.setHex(isDarkTex ? 0x1c2748 : 0xfbf8f2);
      cloudMat.opacity = THREE.MathUtils.lerp(0.84, 0.34, m);
    }
    if (nightLightsGroup) {
      nightLightsGroup.visible = m > 0.06;
    }
  };

  return {
    async init(ctx: Scene3DContext) {
      const { scene, camera, renderer, isDark, profileConfig } = ctx;
      const isUltra = ctx.graphicsProfile === 'ultra' && ctx.quality !== 'low';
      lightRig = createDayNightRig(scene, renderer, isDark, profileConfig.enableRealtimeShadows, 240, profileConfig);

      rootGroup = new THREE.Group();
      scene.add(rootGroup);

      // Shared PBR Normal, Roughness, Metalness & Baked AO Maps
      const metalNormal = getBrushedMetalNormalTexture(4, 2);
      const metalRough = getBrushedMetalRoughnessTexture(4, 2);
      const metalMetalness = getArchitecturalMetalnessTexture(4, 2);
      const cornerAo = getBakedCornerAoTexture();
      const concreteNormal = getConcreteNormalTexture(16, 4);
      const puddleRough = getPromenadePuddleRoughnessTexture(16, 4);
      const buildingNormal = getBuildingNormalTexture(2, 4);
      const brickNormal = getBrickNormalTexture(2, 3);

      // =====================================================================
      // 1. CINEMATIC THAMES RIVER (PLANAR REFLECTIONS, RIPPLES, CAUSTICS)
      // =====================================================================
      thamesWater = createCinematicThamesWater({
        width: 300,
        depth: 110,
        y: 0.0,
        z: -19.0,
        isDark,
        wheelX: WHEEL_CENTER.x,
        wheelZ: WHEEL_CENTER.z,
        bigBenX: BIG_BEN_WORLD_X,
        bigBenZ: WESTMINSTER_POS.z,
        bridgeZ: -17.5,
      });
      rootGroup.add(thamesWater.mesh);

      // =====================================================================
      // 2. COMPLETE TIERED LONDON LAND, PROMENADE, ROADS & EMBANKMENTS
      //    City -> Land -> Road -> Sidewalk -> Wet-Base Embankment -> Thames
      //    (ZERO floating buildings anywhere!)
      // =====================================================================
      bankMatRef = new THREE.MeshStandardMaterial({
        map: getPlatformConcreteTexture(isDark, 16, 4),
        normalMap: concreteNormal,
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughnessMap: puddleRough, // Realistic damp puddle patches & grout!
        roughness: 0.88,
        aoMap: cornerAo,
        aoMapIntensity: 0.58,
        color: isDark ? COLOR_NIGHT_BANK.clone() : COLOR_DAY_BANK.clone(),
      });

      const wetSeawallMat = new THREE.MeshStandardMaterial({
        color: 0x262e3a,
        normalMap: concreteNormal,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughness: 0.28, // Wet darkened granite tide-line along Thames water!
        metalness: 0.14,
      });

      roadMatRef = new THREE.MeshStandardMaterial({
        map: getAsphaltRoadTexture(isDark, 18, 1),
        normalMap: concreteNormal,
        normalScale: new THREE.Vector2(0.35, 0.35),
        roughness: 0.84,
      });

      const grassMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x162d20 : 0x3b6e38,
        roughness: 0.94,
      });

      // --- SOUTH BANK (Foreground): Wet Seawall + Stone Promenade + Jubilee Gardens + South Bank Road ---
      const southSeawall = new THREE.Mesh(new THREE.BoxGeometry(160, 1.5, 1.8), wetSeawallMat);
      southSeawall.position.set(0, 0.55, -3.5);
      rootGroup.add(southSeawall);

      const southPromenade = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(160, 2.2, 16.5)), bankMatRef);
      southPromenade.position.set(0, 0.72, 5.2);
      southPromenade.receiveShadow = true;
      rootGroup.add(southPromenade);

      const southParkLawn = new THREE.Mesh(new THREE.BoxGeometry(150, 0.18, 12.0), grassMat);
      southParkLawn.position.set(0, 1.86, 17.8);
      southParkLawn.receiveShadow = true;
      rootGroup.add(southParkLawn);

      const southRoad = new THREE.Mesh(new THREE.BoxGeometry(160, 0.12, 8.2), roadMatRef);
      southRoad.position.set(0, 1.84, 26.0);
      rootGroup.add(southRoad);

      // Cast-iron riverside railings, bollards, benches & Victorian streetlamps along South Bank
      const ironMat = new THREE.MeshStandardMaterial({
        color: 0x1f2734,
        normalMap: metalNormal,
        normalScale: new THREE.Vector2(0.4, 0.4),
        roughness: 0.36,
        metalness: 0.86,
      });
      const railTop = new THREE.Mesh(new THREE.BoxGeometry(156, 0.12, 0.12), ironMat);
      railTop.position.set(0, 2.62, -2.9);
      rootGroup.add(railTop);
      const railMid = new THREE.Mesh(new THREE.BoxGeometry(156, 0.08, 0.08), ironMat);
      railMid.position.set(0, 2.22, -2.9);
      rootGroup.add(railMid);

      const dummy = new THREE.Object3D();
      // Instanced railing stanchions & bollards
      const bollardGeo = new THREE.CylinderGeometry(0.11, 0.14, 0.92, 8);
      const bollardCount = 34;
      const bollardInst = new THREE.InstancedMesh(bollardGeo, ironMat, bollardCount);
      for (let i = 0; i < bollardCount; i++) {
        dummy.position.set(-66 + i * 4.0, 2.24, -2.9);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        bollardInst.setMatrixAt(i, dummy.matrix);
      }
      rootGroup.add(bollardInst);

      // Promenade benches + Victorian streetlamps
      const benchWoodMat = new THREE.MeshStandardMaterial({ color: 0x5c3c24, roughness: 0.65 });
      bridgeLampMat = new THREE.MeshStandardMaterial({
        color: 0xfff3c4,
        emissive: 0xfbbf24,
        emissiveIntensity: isDark ? 3.5 : 0.14,
      });
      nightBloomSprites.length = 0;
      for (const lx of [-24, -12, 6, 18, 30]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 3.6, 8), ironMat);
        post.position.set(lx, 3.6, -2.4);
        rootGroup.add(post);
        const globe = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), bridgeLampMat);
        globe.position.set(lx, 5.5, -2.4);
        rootGroup.add(globe);
        const lh = createBloomHaloSprite({ color: 0xffc64d, scale: 2.6, opacity: isDark ? 0.54 : 0.0 });
        lh.position.set(lx, 5.5, -2.4);
        lh.visible = isDark;
        rootGroup.add(lh);
        nightBloomSprites.push({ sprite: lh, baseOpacity: 0.54 });

        const bench = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.45, 0.65), benchWoodMat);
        bench.position.set(lx + 2.8, 2.08, -1.6);
        rootGroup.add(bench);
      }

      // Leafy London Plane Trees along South Bank & North Bank parks (with gentle wind sway!)
      const treeCoords: [number, number, number][] = [
        [-26, 1.82, 4.2], [-18, 1.82, 5.8], [-11, 1.82, 3.6],
        [4.5, 1.82, 4.8], [13.5, 1.82, 6.2], [22.5, 1.82, 4.4],
        [-34, 2.35, -39.0], [-24, 2.35, -39.5], [12, 2.35, -39.0], [26, 2.35, -39.5],
      ];
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3628, roughness: 0.92 });
      const foliageMat = new THREE.MeshStandardMaterial({ color: 0x2f5e36, roughness: 0.86 });
      const trunkGeo = new THREE.CylinderGeometry(0.16, 0.25, 2.9, 8);
      const crownGeo = new THREE.DodecahedronGeometry(1.58, 1);
      treeCrowns.length = 0;
      for (let i = 0; i < treeCoords.length; i++) {
        const [tx, ty, tz] = treeCoords[i];
        const tr = new THREE.Mesh(trunkGeo, trunkMat);
        tr.position.set(tx, ty + 1.4, tz);
        rootGroup.add(tr);
        const crown = new THREE.Group();
        crown.position.set(tx, ty + 3.2, tz);
        const c1 = new THREE.Mesh(crownGeo, foliageMat);
        c1.scale.set(1.18, 0.92, 1.08);
        const c2 = new THREE.Mesh(crownGeo, foliageMat);
        c2.position.set(0.55, 0.72, -0.35);
        c2.scale.set(0.84, 0.74, 0.84);
        crown.add(c1, c2);
        rootGroup.add(crown);
        treeCrowns.push(crown);

        const ts = createContactShadowMesh(3.4, 3.4, 0.44);
        ts.position.set(tx, ty + 0.04, tz);
        rootGroup.add(ts);
      }

      // --- NORTH BANK (Across the Thames): Wet Seawall + Sidewalk + Victoria Embankment Road + Solid City Terrain ---
      const northSeawall = new THREE.Mesh(new THREE.BoxGeometry(260, 2.4, 2.2), wetSeawallMat);
      northSeawall.position.set(0, 1.0, -34.2);
      rootGroup.add(northSeawall);

      const northSidewalk = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(260, 2.45, 5.2)), bankMatRef);
      northSidewalk.position.set(0, 1.12, -37.8);
      northSidewalk.receiveShadow = true;
      rootGroup.add(northSidewalk);

      const northRoad = new THREE.Mesh(new THREE.BoxGeometry(260, 0.14, 7.2), roadMatRef);
      northRoad.position.set(0, 2.38, -43.5);
      rootGroup.add(northRoad);

      // Solid elevated London city bedrock beneath EVERY building on the North Bank (zero floating!)
      const northCityGround = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(280, 2.5, 92)), bankMatRef);
      northCityGround.position.set(0, 1.12, -92.5);
      northCityGround.receiveShadow = true;
      rootGroup.add(northCityGround);

      // =====================================================================
      // 3. DETAILED LONDON EYE (SILVER MORNING vs CHAMPAGNE-GOLD NIGHT + LED PULSE)
      // =====================================================================
      const eyeGroup = new THREE.Group();
      eyeGroup.position.copy(WHEEL_CENTER);
      rootGroup.add(eyeGroup);

      wheelMetalMat = new THREE.MeshStandardMaterial({
        color: isDark ? COLOR_GOLD_WHEEL.clone() : COLOR_SILVER_WHEEL.clone(),
        normalMap: metalNormal,
        normalScale: new THREE.Vector2(0.58, 0.58),
        roughnessMap: metalRough,
        roughness: isDark ? 0.25 : 0.30,
        metalnessMap: metalMetalness,
        metalness: isDark ? 0.90 : 0.95,
        aoMap: cornerAo,
        aoMapIntensity: 0.48,
        envMapIntensity: isDark ? 1.65 : 1.45,
      });
      wheelFresnel = applyFresnelRimEnhancement(wheelMetalMat, {
        color: isDark ? 0xffc857 : 0xbae6fd,
        intensity: isDark ? 0.96 : 0.42,
        power: 2.5,
        cacheKey: 'cl_fresnel_wheel_dual',
      });

      const darkCollarMat = new THREE.MeshStandardMaterial({
        color: 0x333944,
        normalMap: metalNormal,
        normalScale: new THREE.Vector2(0.5, 0.5),
        roughness: 0.34,
        metalness: 0.88,
        envMapIntensity: 1.35,
      });

      const boltMat = new THREE.MeshStandardMaterial({
        color: 0xd8a84a,
        roughness: 0.22,
        metalness: 0.94,
        envMapIntensity: 1.5,
      });

      spokeCableMat = new THREE.MeshStandardMaterial({
        color: isDark ? COLOR_GOLD_SPOKE.clone() : COLOR_SILVER_SPOKE.clone(),
        roughness: isDark ? 0.24 : 0.28,
        metalness: isDark ? 0.88 : 0.94,
        envMapIntensity: 1.5,
      });

      // Twin Cantilevered A-Frame Legs + Mechanical Collars + Concrete Footings + Backstay Cables
      const legOffsets = [-3.6, 3.6];
      const footZ = 8.4;
      const footY = -WHEEL_CENTER.y + 1.85;
      for (const lx of legOffsets) {
        const start = new THREE.Vector3(lx * 0.14, 0, 1.15);
        const end = new THREE.Vector3(lx, footY, footZ);
        const diff = new THREE.Vector3().subVectors(end, start);
        const leg = new THREE.Mesh(
          ensureUv2(new THREE.CylinderGeometry(0.44, 0.64, diff.length(), 18)),
          wheelMetalMat
        );
        leg.position.copy(start).addScaledVector(diff, 0.5);
        leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), diff.clone().normalize());
        leg.castShadow = profileConfig.enableRealtimeShadows;
        eyeGroup.add(leg);

        for (const frac of [0.14, 0.50, 0.84]) {
          const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.70, 0.70, 0.34, 16), darkCollarMat);
          collar.position.copy(start).addScaledVector(diff, frac);
          collar.quaternion.copy(leg.quaternion);
          eyeGroup.add(collar);
        }

        // Reinforced concrete caisson pier footing + grounded contact shadow
        const pier = new THREE.Mesh(ensureUv2(new THREE.CylinderGeometry(1.24, 1.46, 2.2, 18)), bankMatRef);
        pier.position.set(lx, footY - 0.5, footZ);
        eyeGroup.add(pier);

        const pierShadow = createContactShadowMesh(4.4, 4.4, 0.58);
        pierShadow.position.set(lx, footY + 0.04, footZ);
        eyeGroup.add(pierShadow);

        // Diagonal backstay tension cables anchored into South Bank foundation blocks
        const anchor = new THREE.Vector3(lx * 1.48, footY + 0.1, footZ + 6.0);
        const cDiff = new THREE.Vector3().subVectors(anchor, start);
        const backstay = new THREE.Mesh(
          new THREE.CylinderGeometry(0.09, 0.09, cDiff.length(), 8),
          darkCollarMat
        );
        backstay.position.copy(start).addScaledVector(cDiff, 0.5);
        backstay.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), cDiff.clone().normalize());
        eyeGroup.add(backstay);
      }

      // Cross-beam brace & machined central hub spindle + 12-bolt flange circle
      const aBrace = new THREE.Mesh(ensureUv2(new THREE.CylinderGeometry(0.28, 0.28, 4.6, 14)), wheelMetalMat);
      aBrace.rotation.z = Math.PI / 2;
      aBrace.position.set(0, -6.2, 5.2);
      eyeGroup.add(aBrace);

      const spindle = new THREE.Mesh(ensureUv2(new THREE.CylinderGeometry(1.12, 1.12, 4.5, 24)), wheelMetalMat);
      spindle.rotation.x = Math.PI / 2;
      spindle.position.set(0, 0, 0.6);
      eyeGroup.add(spindle);

      const hubFlange = new THREE.Mesh(new THREE.CylinderGeometry(1.52, 1.52, 0.56, 24), darkCollarMat);
      hubFlange.rotation.x = Math.PI / 2;
      hubFlange.position.set(0, 0, -0.4);
      eyeGroup.add(hubFlange);

      const boltInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.085, 0.085, 0.74, 8), boltMat, 12);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        dummy.position.set(Math.cos(a) * 1.24, Math.sin(a) * 1.24, -0.4);
        dummy.rotation.set(Math.PI / 2, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        boltInst.setMatrixAt(i, dummy.matrix);
      }
      eyeGroup.add(boltInst);

      // Rotating Wheel Assembly: Double Tubular Rim + Lattice Truss + 64 Tension Spokes + Travelling LED Strip
      wheelRotor = new THREE.Group();
      eyeGroup.add(wheelRotor);

      const rimOuter = new THREE.Mesh(ensureUv2(new THREE.TorusGeometry(WHEEL_RADIUS, 0.22, 14, 96)), wheelMetalMat);
      rimOuter.castShadow = profileConfig.enableRealtimeShadows;
      wheelRotor.add(rimOuter);

      const rimInnerF = new THREE.Mesh(ensureUv2(new THREE.TorusGeometry(WHEEL_RADIUS - 0.94, 0.16, 12, 84)), wheelMetalMat);
      rimInnerF.position.z = 0.72;
      wheelRotor.add(rimInnerF);

      const rimInnerB = new THREE.Mesh(ensureUv2(new THREE.TorusGeometry(WHEEL_RADIUS - 0.94, 0.16, 12, 84)), wheelMetalMat);
      rimInnerB.position.z = -0.72;
      wheelRotor.add(rimInnerB);

      // Triangular lattice truss struts connecting outer tube to inner twin tubes (1 InstancedMesh!)
      const trussSteps = 72;
      const strutInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.056, 0.056, 1.0, 6), wheelMetalMat, trussSteps * 2);
      const pOuter = new THREE.Vector3();
      const pInner = new THREE.Vector3();
      const diffV = new THREE.Vector3();
      const upVec = new THREE.Vector3(0, 1, 0);
      const qTmp = new THREE.Quaternion();
      const mTmp = new THREE.Matrix4();
      const sTmp = new THREE.Vector3();
      for (let i = 0; i < trussSteps; i++) {
        const a0 = (i / trussSteps) * Math.PI * 2;
        const a1 = ((i + 0.5) / trussSteps) * Math.PI * 2;
        pOuter.set(Math.cos(a0) * WHEEL_RADIUS, Math.sin(a0) * WHEEL_RADIUS, 0);
        for (let side = 0; side < 2; side++) {
          const zSign = side === 0 ? 0.72 : -0.72;
          pInner.set(Math.cos(a1) * (WHEEL_RADIUS - 0.94), Math.sin(a1) * (WHEEL_RADIUS - 0.94), zSign);
          diffV.subVectors(pInner, pOuter);
          qTmp.setFromUnitVectors(upVec, diffV.clone().normalize());
          sTmp.set(1, diffV.length(), 1);
          mTmp.compose(pOuter.clone().addScaledVector(diffV, 0.5), qTmp, sTmp);
          strutInst.setMatrixAt(i * 2 + side, mTmp);
        }
      }
      wheelRotor.add(strutInst);

      // 64 Tensioned Radial Spoke Cables fanned cleanly from front/rear hub to twin inner rims
      const spokeCount = 32;
      const spokeInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.030, 0.030, 1.0, 6), spokeCableMat, spokeCount * 2);
      for (let i = 0; i < spokeCount; i++) {
        const ang = (i / spokeCount) * Math.PI * 2;
        for (let side = 0; side < 2; side++) {
          const p0 = new THREE.Vector3(Math.cos(ang) * 0.95, Math.sin(ang) * 0.95, side === 0 ? 1.55 : -1.55);
          const p1 = new THREE.Vector3(
            Math.cos(ang) * (WHEEL_RADIUS - 0.94),
            Math.sin(ang) * (WHEEL_RADIUS - 0.94),
            side === 0 ? 0.72 : -0.72
          );
          diffV.subVectors(p1, p0);
          qTmp.setFromUnitVectors(upVec, diffV.clone().normalize());
          sTmp.set(1, diffV.length(), 1);
          mTmp.compose(p0.clone().addScaledVector(diffV, 0.5), qTmp, sTmp);
          spokeInst.setMatrixAt(i * 2 + side, mTmp);
        }
      }
      wheelRotor.add(spokeInst);

      // Night Illuminated Rim LED Nodes with Animated Travelling Golden Pulse + Selective Bloom Halos!
      ledStripMat = new THREE.MeshStandardMaterial({
        color: 0xfff6cc,
        emissive: 0xf59e0b,
        emissiveIntensity: isDark ? 2.8 : 0.0,
        roughness: 0.18,
      });
      ledBulbInst = new THREE.InstancedMesh(new THREE.SphereGeometry(0.095, 8, 6), ledStripMat, 48);
      ledBulbInst.visible = isDark;
      for (let i = 0; i < 48; i++) {
        const ang = (i / 48) * Math.PI * 2;
        const bx = Math.cos(ang) * (WHEEL_RADIUS + 0.24);
        const by = Math.sin(ang) * (WHEEL_RADIUS + 0.24);
        ledDummy.position.set(bx, by, 0);
        ledDummy.scale.set(1, 1, 1);
        ledDummy.rotation.set(0, 0, 0);
        ledDummy.updateMatrix();
        ledBulbInst.setMatrixAt(i, ledDummy.matrix);
        ledBulbInst.setColorAt(i, new THREE.Color(0xffd780));

        if (i % 4 === 0) {
          const halo = createBloomHaloSprite({ color: 0xffc44d, scale: 2.15, opacity: isDark ? 0.52 : 0.0 });
          halo.position.set(bx, by, 0.25);
          halo.visible = isDark;
          wheelRotor.add(halo);
          nightBloomSprites.push({ sprite: halo, baseOpacity: 0.52 });
        }
      }
      wheelRotor.add(ledBulbInst);

      // Sleek oval highlight halo fitted tightly to the exact glass capsule bounds (1.56m wide x 0.94m tall)
      highlightMat = new THREE.MeshStandardMaterial({
        color: 0xfbbf24,
        emissive: 0xfbbf24,
        emissiveIntensity: 1.65,
        roughness: 0.2,
        metalness: 0.6,
        transparent: true,
        opacity: 0.78,
      });
      highlightRing = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.028, 12, 48), highlightMat);
      highlightRing.position.set(WHEEL_RADIUS + 1.05, 0, 0);
      highlightRing.rotation.y = Math.PI / 2;
      highlightRing.scale.set(1.56, 0.94, 1.0);
      eyeGroup.add(highlightRing);

      // Load Blender-authored clean `london_eye_capsule.glb` + 5 NEW distinct campus student pod characters!
      const POD_STUDENT_KEYS: Array<{
        key: ModelAssetKey;
        clip: string;
        seated: boolean;
        scale: number;
      }> = [
        { key: 'pod_student_hoodie', clip: 'StandingGaze', seated: false, scale: 0.43 },
        { key: 'pod_student_kurta', clip: 'SeatedPod', seated: true, scale: 0.41 },
        { key: 'pod_student_jacket', clip: 'StandingLean', seated: false, scale: 0.44 },
        { key: 'pod_student_cardigan', clip: 'SeatedPod', seated: true, scale: 0.41 },
        { key: 'pod_student_tee', clip: 'StandingPhoto', seated: false, scale: 0.42 },
      ];

      const [capsuleAsset, ...studentAssets] = await Promise.all([
        loadGlbAsset('london_eye_capsule'),
        ...POD_STUDENT_KEYS.map((spec) => loadGlbAsset(spec.key).catch(() => null)),
      ]);
      capsuleFresnelHandles.length = 0;
      capsuleInteriorMats.length = 0;
      capsuleFrameMats.length = 0;
      podMixers.length = 0;

      const { root: enhancedCapsuleTemplate } = cloneGlbInstance(capsuleAsset, {
        cloneMaterials: true,
        onMaterial: (mat, meshName) => {
          enhanceLondonEyeCapsuleMaterial(mat, meshName, isDark, capsuleFresnelHandles, capsuleInteriorMats);
          const key = `${(mat.name || '').toLowerCase()} ${(meshName || '').toLowerCase()}`;
          if (!mat.transparent && (/frame|ring|rib|steel|metal|cradle|mount/.test(key) || mat.metalness > 0.35)) {
            mat.color.copy(isDark ? COLOR_GOLD_WHEEL : COLOR_SILVER_WHEEL);
            capsuleFrameMats.push(mat);
          }
        },
      });

      // Exact non-clipping capsule interior slots (floor deck top y=-0.41, center bench spans x∈[-0.49,0.49], z∈[-0.15,0.15])
      const STANDING_SLOTS: Array<{ pos: [number, number, number]; rotY: number }> = [
        { pos: [-0.46, -0.41, 0.27], rotY: 0.35 },
        { pos: [0.46, -0.41, -0.26], rotY: Math.PI - 0.35 },
        { pos: [-0.52, -0.41, -0.24], rotY: Math.PI + 0.42 },
      ];
      const SEATED_SLOTS: Array<{ pos: [number, number, number]; rotY: number }> = [
        { pos: [-0.18, -0.41, 0.04], rotY: 0.0 },
        { pos: [0.20, -0.41, -0.04], rotY: Math.PI },
      ];

      const lodCapCount = Math.min(CAPSULE_COUNT_ULTRA, profileConfig.capsuleCount);
      const radPerPod = (Math.PI * 2) / lodCapCount;
      capsuleHolders.length = 0;
      for (let i = 0; i < lodCapCount; i++) {
        const ang = i * radPerPod;
        const holder = new THREE.Group();
        holder.position.set(
          Math.cos(ang) * (WHEEL_RADIUS + 1.05),
          Math.sin(ang) * (WHEEL_RADIUS + 1.05),
          0
        );
        const podModel = enhancedCapsuleTemplate.clone(true);
        // Orient capsule axis perpendicular to rim so edge-on viewer looks straight into the curved glass pod!
        podModel.rotation.y = Math.PI / 2;
        podModel.scale.setScalar(1.36);

        // Populate pods with distinct combinations of the 5 NEW rigged campus student characters!
        // Focal pod (i=0) and immediate neighbours above (1..3) and below (lodCapCount-3..lodCapCount-1)
        // are ALWAYS populated so adjacent pods in the hero framing showcase lively diverse students,
        // plus evenly distributed pods around the rim to keep mobile GPU draw calls smooth.
        const nearHero = i <= 3 || i >= lodCapCount - 3;
        const distributedPop = profileConfig.profile === 'ultra' ? i % 2 === 0 : i % 3 === 0;
        if (nearHero || distributedPop) {
          const standingIndices = [0, 2, 4];
          const seatedIndices = [1, 3];
          const stIdx = standingIndices[i % standingIndices.length];
          const seIdx = seatedIndices[i % seatedIndices.length];
          const occupants = i % 2 === 0 || i <= 2 || i >= lodCapCount - 2 ? [stIdx, seIdx] : [i % 5];

          occupants.forEach((charIdx, occSlot) => {
            const asset = studentAssets[charIdx];
            const spec = POD_STUDENT_KEYS[charIdx];
            if (!asset) return;
            const inst = cloneGlbInstance(asset, {
              castShadow: false,
              receiveShadow: true,
              cloneMaterials: true,
              onMaterial: (mat, meshName) => enhanceGlbCharacterMaterial(mat, meshName, { isDark }),
            });
            const slot = spec.seated
              ? SEATED_SLOTS[(i + occSlot) % SEATED_SLOTS.length]
              : STANDING_SLOTS[(i + occSlot) % STANDING_SLOTS.length];
            inst.root.position.set(slot.pos[0], slot.pos[1], slot.pos[2]);
            inst.root.rotation.y = slot.rotY;
            inst.root.scale.setScalar(spec.scale);
            podModel.add(inst.root);

            const action = inst.actions[spec.clip] || Object.values(inst.actions)[0];
            if (action) {
              action.reset();
              action.setLoop(THREE.LoopRepeat, Infinity);
              action.time = ((i * 0.73 + occSlot * 1.1) % 2.4);
              action.play();
              inst.mixer.update(0.016); // Bake initial seated/standing pose immediately for frame 1!
              podMixers.push(inst.mixer);
            }
          });
        }

        holder.add(podModel);

        const knuckle = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.30, 0.44), darkCollarMat);
        knuckle.position.set(-0.92, 0, 0);
        holder.add(knuckle);

        wheelRotor.add(holder);
        capsuleHolders.push(holder);
      }

      // =====================================================================
      // 4. WESTMINSTER BRIDGE, BIG BEN CLOCK TOWER & 4 LONDON ARCHITECTURAL FAMILIES
      // =====================================================================
      const bridgeGroup = new THREE.Group();
      bridgeGroup.position.set(6, 0, -17.5);
      rootGroup.add(bridgeGroup);

      const bridgeIronMat = new THREE.MeshStandardMaterial({
        color: 0x1b4c3d,
        normalMap: metalNormal,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughness: 0.42,
        metalness: 0.68,
      });
      limestoneMatRef = new THREE.MeshStandardMaterial({
        color: isDark ? COLOR_NIGHT_LIME.clone() : COLOR_DAY_LIME.clone(),
        normalMap: buildingNormal,
        normalScale: new THREE.Vector2(0.7, 0.7),
        roughness: 0.84,
        aoMap: cornerAo,
        aoMapIntensity: 0.55,
      });
      const slateMat = new THREE.MeshStandardMaterial({ color: 0x263344, roughness: 0.64, metalness: 0.24 });

      const bridgeRoad = new THREE.Mesh(new THREE.BoxGeometry(118, 0.72, 5.2), roadMatRef);
      bridgeRoad.position.set(0, 3.65, 0);
      bridgeGroup.add(bridgeRoad);
      const bridgeTrim = new THREE.Mesh(new THREE.BoxGeometry(118, 0.62, 5.6), bridgeIronMat);
      bridgeTrim.position.set(0, 3.92, 0);
      bridgeGroup.add(bridgeTrim);

      for (let i = -4; i <= 4; i++) {
        const bx = i * 12.5;
        const pier = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(1.85, 3.8, 5.8)), limestoneMatRef);
        pier.position.set(bx, 1.8, 0);
        bridgeGroup.add(pier);
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 2.3, 6), ironMat);
        post.position.set(bx, 5.2, 2.5);
        bridgeGroup.add(post);
        const globe = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), bridgeLampMat);
        globe.position.set(bx, 6.45, 2.5);
        bridgeGroup.add(globe);
        const halo = createBloomHaloSprite({ color: 0xffc64d, scale: 2.8, opacity: isDark ? 0.58 : 0.0 });
        halo.position.set(bx, 6.45, 2.5);
        halo.visible = isDark;
        bridgeGroup.add(halo);
        nightBloomSprites.push({ sprite: halo, baseOpacity: 0.58 });
      }

      // PALACE OF WESTMINSTER & DETAILED CLOCK TOWER (BIG BEN) firmly grounded on North Bank terrace (y=2.2)!
      const westminster = new THREE.Group();
      westminster.position.copy(WESTMINSTER_POS);
      rootGroup.add(westminster);

      const plinth = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(36, 1.4, 10.5)), bankMatRef);
      plinth.position.set(-7, 0.4, 0);
      westminster.add(plinth);

      const palaceMain = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(28, 7.8, 7.8)), limestoneMatRef);
      palaceMain.position.set(-10.5, 4.7, 0);
      westminster.add(palaceMain);

      const palaceRoof = new THREE.Mesh(new THREE.BoxGeometry(27.2, 1.7, 6.4), slateMat);
      palaceRoof.position.set(-10.5, 9.2, 0);
      westminster.add(palaceRoof);

      for (let i = 0; i < 6; i++) {
        const turret = new THREE.Mesh(new THREE.ConeGeometry(0.55, 3.4, 6), slateMat);
        turret.position.set(-22.5 + i * 4.8, 11.4, 3.2);
        westminster.add(turret);
      }

      // Elizabeth Tower (Big Ben): Carved stone shaft, gilded trim bands, illuminated 4-sided clock + MOVING HANDS!
      const gildedTrimMat = new THREE.MeshStandardMaterial({
        color: 0xe2ad42,
        roughness: 0.24,
        metalness: 0.94,
        envMapIntensity: 1.6,
      });
      const towerBase = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(4.4, 22.5, 4.4)), limestoneMatRef);
      towerBase.position.set(6.8, 11.4, 0);
      westminster.add(towerBase);

      for (const ty of [18.5, 21.8, 26.2]) {
        const band = new THREE.Mesh(new THREE.BoxGeometry(4.82, 0.28, 4.82), gildedTrimMat);
        band.position.set(6.8, ty, 0);
        westminster.add(band);
      }

      const clockBox = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(4.7, 4.6, 4.7)), limestoneMatRef);
      clockBox.position.set(6.8, 24.0, 0);
      westminster.add(clockBox);

      clockFaceMat = new THREE.MeshStandardMaterial({
        color: 0xfff8dc,
        emissive: 0xfbbf24,
        emissiveIntensity: isDark ? 2.9 : 0.32,
        roughness: 0.25,
      });
      const faceGeo = new THREE.CircleGeometry(1.62, 24);
      const faceConfigs: [number, number, number, number][] = [
        [0, 0, 2.38, 0],
        [0, 0, -2.38, Math.PI],
        [2.38, 0, 0, Math.PI / 2],
        [-2.38, 0, 0, -Math.PI / 2],
      ];
      for (const [fx, fy, fz, ry] of faceConfigs) {
        const face = new THREE.Mesh(faceGeo, clockFaceMat);
        face.position.set(6.8 + fx, 24.0 + fy, fz);
        face.rotation.y = ry;
        westminster.add(face);
      }

      // Live/Deadline-Driven Moving Clock Hands on the front face!
      const handMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.35, metalness: 0.8 });
      const hourGeo = new THREE.BoxGeometry(0.14, 0.96, 0.04);
      hourGeo.translate(0, 0.42, 0);
      clockHourHand = new THREE.Mesh(hourGeo, handMat);
      clockHourHand.position.set(6.8, 24.0, 2.43);
      westminster.add(clockHourHand);

      const minGeo = new THREE.BoxGeometry(0.10, 1.34, 0.04);
      minGeo.translate(0, 0.58, 0);
      clockMinHand = new THREE.Mesh(minGeo, handMat);
      clockMinHand.position.set(6.8, 24.0, 2.45);
      westminster.add(clockMinHand);

      const clockHalo = createBloomHaloSprite({ color: 0xffd166, scale: 8.8, opacity: isDark ? 0.58 : 0.0 });
      clockHalo.position.set(6.8, 24.0, 2.9);
      clockHalo.visible = isDark;
      westminster.add(clockHalo);
      nightBloomSprites.push({ sprite: clockHalo, baseOpacity: 0.58 });

      const belfry = new THREE.Mesh(new THREE.BoxGeometry(3.5, 2.8, 3.5), slateMat);
      belfry.position.set(6.8, 27.6, 0);
      westminster.add(belfry);
      const spire = new THREE.Mesh(new THREE.ConeGeometry(2.45, 8.6, 4), slateMat);
      spire.rotation.y = Math.PI / 4;
      spire.position.set(6.8, 33.1, 0);
      westminster.add(spire);

      // --- 4 DISTINCT LONDON ARCHITECTURAL FAMILIES (All solidly grounded at y = 2.35 on North Bank!) ---
      victorianMat = new THREE.MeshStandardMaterial({
        map: getVictorianBrickTexture(isDark, 2, 3),
        normalMap: brickNormal,
        normalScale: new THREE.Vector2(0.75, 0.75),
        emissive: new THREE.Color(isDark ? 0xffbc58 : 0x000000),
        emissiveMap: isDark ? getVictorianBrickTexture(true, 2, 3) : null,
        emissiveIntensity: isDark ? 0.88 : 0.0,
        roughness: 0.82,
        metalness: 0.06,
      });

      limestoneCityMat = new THREE.MeshStandardMaterial({
        map: getLimestoneFacadeTexture(isDark, 2, 3),
        normalMap: buildingNormal,
        normalScale: new THREE.Vector2(0.65, 0.65),
        emissive: new THREE.Color(isDark ? 0xffc060 : 0x000000),
        emissiveMap: isDark ? getLimestoneFacadeTexture(true, 2, 3) : null,
        emissiveIntensity: isDark ? 0.72 : 0.0,
        roughness: 0.85,
        metalness: 0.05,
      });

      glassTowerMat = new THREE.MeshStandardMaterial({
        map: getGlassTowerTexture(isDark, 2, 4),
        normalMap: buildingNormal,
        normalScale: new THREE.Vector2(0.35, 0.35),
        emissive: new THREE.Color(isDark ? 0xffca72 : 0x000000),
        emissiveMap: isDark ? getGlassTowerTexture(true, 2, 4) : null,
        emissiveIntensity: isDark ? 0.92 : 0.0,
        roughness: 0.16,
        metalness: 0.58,
        envMapIntensity: 1.65,
      });
      applyFresnelRimEnhancement(glassTowerMat, {
        color: isDark ? 0xfbbf24 : 0xbae6fd,
        intensity: 0.45,
        power: 2.8,
        cacheKey: 'cl_fresnel_glass_tower',
      });

      warehouseMat = new THREE.MeshStandardMaterial({
        map: getWarehouseFacadeTexture(isDark, 2, 2),
        normalMap: brickNormal,
        normalScale: new THREE.Vector2(0.7, 0.7),
        emissive: new THREE.Color(isDark ? 0xf5a84b : 0x000000),
        emissiveMap: isDark ? getWarehouseFacadeTexture(true, 2, 2) : null,
        emissiveIntensity: isDark ? 0.65 : 0.0,
        roughness: 0.86,
        metalness: 0.10,
      });

      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const roofGeo = new THREE.ConeGeometry(0.72, 1.0, 4);
      const baseGroundY = 2.35; // Top surface of North Bank land!

      const familySpecs: { mat: THREE.MeshStandardMaterial; count: number; minH: number; maxH: number; rowZ: number; pitched: boolean }[] = [
        { mat: victorianMat, count: isUltra ? 20 : 14, minH: 7.5, maxH: 13.0, rowZ: -52, pitched: true },
        { mat: limestoneCityMat, count: isUltra ? 18 : 12, minH: 9.0, maxH: 16.5, rowZ: -64, pitched: false },
        { mat: glassTowerMat, count: isUltra ? 18 : 12, minH: 17.0, maxH: 34.0, rowZ: -84, pitched: false },
        { mat: warehouseMat, count: isUltra ? 14 : 10, minH: 6.5, maxH: 10.5, rowZ: -56, pitched: true },
      ];

      const roofList: { x: number; y: number; z: number; sx: number; sy: number; sz: number }[] = [];
      familySpecs.forEach((fam, fIdx) => {
        const inst = new THREE.InstancedMesh(boxGeo, fam.mat, fam.count);
        for (let i = 0; i < fam.count; i++) {
          const seed = fIdx * 31 + i;
          // Distribute along North Bank avoiding directly overlapping Big Ben (-18..-6)
          let bx = -76 + ((i + 0.5) / fam.count) * 164 + Math.sin(seed * 2.7) * 3.2;
          if (fIdx === 0 && bx > -24 && bx < -4) bx += 26;
          const bz = fam.rowZ - (seed % 4) * 5.8 - Math.cos(seed * 1.9) * 2.4;
          const bw = 4.6 + ((seed * 7) % 5) * 1.15;
          const bd = 4.6 + ((seed * 11) % 4) * 1.25;
          const bh = fam.minH + (((seed * 13) % 100) / 100) * (fam.maxH - fam.minH);
          dummy.position.set(bx, baseGroundY + bh * 0.5, bz);
          dummy.scale.set(bw, bh, bd);
          dummy.rotation.set(0, 0, 0);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);

          if (fam.pitched) {
            roofList.push({ x: bx, y: baseGroundY + bh + 1.1, z: bz, sx: bw * 1.02, sy: 2.2, sz: bd * 1.02 });
          }
        }
        rootGroup!.add(inst);
      });

      if (roofList.length > 0) {
        const roofInst = new THREE.InstancedMesh(roofGeo, slateMat, roofList.length);
        roofList.forEach((r, idx) => {
          dummy.position.set(r.x, r.y, r.z);
          dummy.scale.set(r.sx, r.sy, r.sz);
          dummy.rotation.set(0, Math.PI / 4, 0);
          dummy.updateMatrix();
          roofInst.setMatrixAt(idx, dummy.matrix);
        });
        rootGroup.add(roofInst);
      }

      // Iconic distant glass landmark spire (The Shard) grounded on distant skyline
      const shardMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x2a4574 : 0x76b8df,
        roughness: 0.14,
        metalness: 0.72,
        envMapIntensity: 1.7,
      });
      const shard = new THREE.Mesh(new THREE.ConeGeometry(3.8, 42, 4), shardMat);
      shard.position.set(42, baseGroundY + 21.0, -96);
      shard.rotation.y = Math.PI / 4;
      rootGroup.add(shard);

      // =====================================================================
      // 5. LIVING LONDON: DOUBLE-DECKER BUSES, CABS, RIVERBOATS + WAKES, GULLS & CLOUDS
      // =====================================================================
      vehicles.length = 0;
      const busRedMat = new THREE.MeshStandardMaterial({ color: 0xc81e1e, roughness: 0.24, metalness: 0.18 });
      const cabBlackMat = new THREE.MeshStandardMaterial({ color: 0x171b24, roughness: 0.22, metalness: 0.52 });
      const headMat = new THREE.MeshStandardMaterial({ color: 0xfffbeb, emissive: 0xffe8a3, emissiveIntensity: 3.2 });
      const tailMat = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 2.8 });
      const winGlassMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, emissive: 0xfbbf24, emissiveIntensity: isDark ? 0.9 : 0.05 });

      const trafficDefs = [
        { type: 'bus', x: -24, y: 4.12, z: -16.4, dir: 1, speed: 3.6, xMin: -54, xMax: 64 },
        { type: 'bus', x: 26, y: 4.12, z: -18.6, dir: -1, speed: 3.1, xMin: -54, xMax: 64 },
        { type: 'cab', x: -8, y: 4.08, z: -16.4, dir: 1, speed: 5.2, xMin: -54, xMax: 64 },
        { type: 'bus', x: 10, y: 2.52, z: -42.4, dir: 1, speed: 4.0, xMin: -72, xMax: 78 },
        { type: 'cab', x: -32, y: 2.52, z: -44.6, dir: -1, speed: 5.6, xMin: -72, xMax: 78 },
      ];
      for (const td of trafficDefs) {
        const vg = new THREE.Group();
        if (td.type === 'bus') {
          const body = new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.55, 1.08), busRedMat);
          body.position.y = 0.85;
          vg.add(body);
          const upperWin = new THREE.Mesh(new THREE.BoxGeometry(3.15, 0.42, 1.12), winGlassMat);
          upperWin.position.y = 1.24;
          vg.add(upperWin);
          const hl = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.22, 0.82), headMat);
          hl.position.set(1.72, 0.48, 0);
          const tl = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.22, 0.82), tailMat);
          tl.position.set(-1.72, 0.48, 0);
          vg.add(hl, tl);
        } else {
          const body = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.72, 0.88), cabBlackMat);
          body.position.y = 0.44;
          vg.add(body);
          const hl = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.16, 0.64), headMat);
          hl.position.set(0.88, 0.36, 0);
          const tl = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.16, 0.64), tailMat);
          tl.position.set(-0.88, 0.36, 0);
          vg.add(hl, tl);
        }
        vg.position.set(td.x, td.y, td.z);
        vg.rotation.y = td.dir > 0 ? 0 : Math.PI;
        rootGroup.add(vg);
        vehicles.push({ group: vg, speed: td.speed, dir: td.dir, xMin: td.xMin, xMax: td.xMax });
      }

      // Thames Riverboats with Animated Foam Boat Wakes
      boats.length = 0;
      const hullMat = new THREE.MeshStandardMaterial({ color: 0xf4f0e8, roughness: 0.36, metalness: 0.15 });
      const navyHullMat = new THREE.MeshStandardMaterial({ color: 0x1c2b48, roughness: 0.36, metalness: 0.25 });
      const wakeMat = new THREE.MeshBasicMaterial({
        color: 0xe6f4ff,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
      });
      boatCabinMat = new THREE.MeshStandardMaterial({
        color: 0xfff3c4,
        emissive: 0xffc857,
        emissiveIntensity: isDark ? 2.5 : 0.10,
        roughness: 0.22,
      });
      const boatSpecs = [
        { x: -24, z: -8.5, dir: 1, speed: 2.3 },
        { x: 20, z: -13.2, dir: -1, speed: 1.9 },
        { x: -6, z: -26.5, dir: 1, speed: 2.5 },
      ];
      boatSpecs.forEach((sp, i) => {
        const bg = new THREE.Group();
        const hull = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.56, 1.24), i % 2 === 0 ? hullMat : navyHullMat);
        hull.position.y = 0.24;
        bg.add(hull);
        const bow = new THREE.Mesh(new THREE.ConeGeometry(0.62, 1.25, 4), i % 2 === 0 ? hullMat : navyHullMat);
        bow.rotation.z = -Math.PI / 2;
        bow.rotation.x = Math.PI / 4;
        bow.position.set(2.5, 0.24, 0);
        bg.add(bow);
        const cabin = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.58, 0.94), boatCabinMat!);
        cabin.position.set(-0.2, 0.74, 0);
        bg.add(cabin);

        // V-shaped boat wake trailing behind stern
        const wakeMesh = new THREE.Mesh(new THREE.ConeGeometry(1.35, 5.2, 3), wakeMat);
        wakeMesh.rotation.z = -Math.PI / 2;
        wakeMesh.scale.set(1, 1, 0.04);
        wakeMesh.position.set(-4.4, 0.04, 0);
        bg.add(wakeMesh);

        bg.position.set(sp.x, 0.05, sp.z);
        bg.rotation.y = sp.dir > 0 ? 0 : Math.PI;
        rootGroup!.add(bg);
        boats.push({ group: bg, wakeMesh, speed: sp.speed, dir: sp.dir, xLimit: 64, bobPhase: i * 2.1 });
      });

      // Soaring Thames Birds (gentle flapping silhouettes circling high over the river)
      birds.length = 0;
      const birdMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0, side: THREE.DoubleSide });
      const wingGeo = new THREE.PlaneGeometry(0.45, 0.16);
      for (let i = 0; i < 6; i++) {
        const bg = new THREE.Group();
        const wL = new THREE.Mesh(wingGeo, birdMat);
        wL.position.x = -0.22;
        const wR = new THREE.Mesh(wingGeo, birdMat);
        wR.position.x = 0.22;
        bg.add(wL, wR);
        rootGroup.add(bg);
        birds.push({
          group: bg,
          wingL: wL,
          wingR: wR,
          angle: i * 1.05,
          radius: 14 + (i % 3) * 6,
          height: 18 + (i % 4) * 3.2,
          speed: 0.24 + (i % 3) * 0.07,
        });
      }

      // Multi-Layer Drifting Volumetric-Style Clouds (3 altitude layers, varied speeds & scales!)
      clouds.length = 0;
      cloudMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x1c2748 : 0xfbf8f2,
        roughness: 0.96,
        transparent: true,
        opacity: isDark ? 0.34 : 0.84,
      });
      const puffGeo = new THREE.IcosahedronGeometry(1.0, 2);
      const cloudCount = isUltra ? 12 : 7;
      for (let i = 0; i < cloudCount; i++) {
        const layer = i % 3;
        const cg = new THREE.Group();
        for (let p = 0; p < 4; p++) {
          const m = new THREE.Mesh(puffGeo, cloudMat);
          m.position.set((p - 1.5) * (2.5 + layer * 0.8), Math.sin(p * 1.4) * 0.65, (p % 2) * 1.1);
          m.scale.set(2.8 + layer * 1.1 + (p % 2), 1.2 + layer * 0.25, 1.9 + layer * 0.5);
          cg.add(m);
        }
        cg.position.set(-72 + i * 15, 29 + layer * 8.5, -56 - layer * 22 - (i % 4) * 6);
        rootGroup.add(cg);
        clouds.push({
          group: cg,
          speed: (0.45 + layer * 0.32) * (layer === 1 ? -1 : 1),
          xLimit: 96,
        });
      }

      // =====================================================================
      // 6. OPTIONAL GPU DRONE LIGHT SHOW (600 Golden Points over the Thames!)
      // =====================================================================
      const droneCount = isUltra ? 640 : 320;
      droneBasePos = new Float32Array(droneCount * 3);
      droneTargetPos = new Float32Array(droneCount * 3);
      const droneCur = new Float32Array(droneCount * 3);
      for (let i = 0; i < droneCount; i++) {
        // Random scattered high sky swarm
        droneBasePos[i * 3] = -18 + Math.sin(i * 12.7) * 24;
        droneBasePos[i * 3 + 1] = 28 + Math.cos(i * 5.3) * 10;
        droneBasePos[i * 3 + 2] = -26 + Math.sin(i * 3.1) * 8;
        // Target glowing "CAMPUSLINE" arch + star emblem formation over Thames
        const t = i / droneCount;
        const ang = (t - 0.5) * Math.PI * 0.82;
        const ring = i % 3 === 0 ? 11.2 : i % 3 === 1 ? 9.2 : 7.4;
        droneTargetPos[i * 3] = -2 + Math.sin(ang) * ring * 1.4;
        droneTargetPos[i * 3 + 1] = 20.5 + Math.cos(ang) * ring * 0.62 + (i % 5 === 0 ? 1.8 : 0);
        droneTargetPos[i * 3 + 2] = -24;
        droneCur[i * 3] = droneBasePos[i * 3];
        droneCur[i * 3 + 1] = droneBasePos[i * 3 + 1];
        droneCur[i * 3 + 2] = droneBasePos[i * 3 + 2];
      }
      const droneGeo = new THREE.BufferGeometry();
      droneGeo.setAttribute('position', new THREE.BufferAttribute(droneCur, 3));
      const droneMat = new THREE.PointsMaterial({
        color: 0xffd76a,
        size: 0.42,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      dronePoints = new THREE.Points(droneGeo, droneMat);
      dronePoints.visible = false;
      rootGroup.add(dronePoints);

      // =====================================================================
      // 7. WARM GOLDEN NIGHT WHEEL ACCENT LIGHTS
      // =====================================================================
      nightLightsGroup = new THREE.Group();
      const wheelGlow = new THREE.PointLight(0xffb830, 58, 56, 1.25);
      wheelGlow.position.set(WHEEL_CENTER.x + 8.5, WHEEL_CENTER.y + 1.5, WHEEL_CENTER.z + 8.0);
      nightLightsGroup.add(wheelGlow);
      const hubGlow = new THREE.PointLight(0xffd275, 34, 36, 1.35);
      hubGlow.position.set(WHEEL_CENTER.x - 1.5, WHEEL_CENTER.y + 3.0, WHEEL_CENTER.z + 6.5);
      nightLightsGroup.add(hubGlow);
      const riverGlow = new THREE.PointLight(0xf59e0b, 28, 44, 1.45);
      riverGlow.position.set(3, 5, -14);
      nightLightsGroup.add(riverGlow);
      nightLightsGroup.visible = isDark;
      rootGroup.add(nightLightsGroup);

      // Initial EDGE-ON HERO CAPSULE CAMERA FRAMING (§8 zoomed out for architectural breathing room on mobile & web!)
      const initPortrait = ctx.width / Math.max(ctx.height, 1) < 0.85;
      camera.fov = initPortrait ? 55 : 47;
      camera.aspect = Math.max(ctx.width, 1) / Math.max(ctx.height, 1);
      camera.updateProjectionMatrix();

      // Focal 3-o'clock capsule sits at (WHEEL_CENTER.x + WHEEL_RADIUS + 1.05, WHEEL_CENTER.y, WHEEL_CENTER.z)
      // = (10.65, 15.0, -2.0). Pulled-back edge-on framing reveals the circular wheel rim, spokes,
      // neighbouring populated capsules above & below, A-frame supports, Thames & Big Ben skyline cleanly!
      camPos.set(initPortrait ? 25.2 : 22.8, initPortrait ? 14.5 : 14.6, initPortrait ? 10.6 : 10.2);
      camLook.set(initPortrait ? 6.8 : 4.6, initPortrait ? 13.7 : 14.1, initPortrait ? -2.8 : -3.6);
      camera.position.copy(camPos);
      camera.lookAt(camLook);

      syncMaterialIdentity(isDark ? 1 : 0, isDark);
    },

    onResize(width: number, height: number, ctx: Scene3DContext) {
      const isPortrait = width / Math.max(height, 1) < 0.85;
      const targetFov = isPortrait ? 55 : 47;
      if (ctx.camera.fov !== targetFov) {
        ctx.camera.fov = targetFov;
        ctx.camera.updateProjectionMatrix();
      }
    },

    onGraphicsProfileChange(_profile, ctx) {
      lightRig?.applyGraphicsConfig(ctx.profileConfig, ctx.renderer);
    },

    update(dt: number, elapsed: number, ctx: Scene3DContext) {
      const state = sharedRef.current;

      // 1. Time-Travel Sun Arc OR Smooth Day/Night Interpolation
      const reqHour = state.timeOfDayHour ?? null;
      if (reqHour !== lastAppliedHour) {
        lastAppliedHour = reqHour;
        lightRig?.setTimeOfDay(reqHour, ctx.renderer);
      }
      const nightMix = lightRig ? lightRig.tick(dt, ctx.renderer) : ctx.isDark ? 1 : 0;
      ctx.mood = lightRig ? lightRig.getMood() : ctx.isDark ? 'night' : 'morning';
      syncMaterialIdentity(nightMix, nightMix > 0.52);

      // 2. Smooth wheel rotation with physically damped capsule pendulum sway!
      const radPerPod = (Math.PI * 2) / Math.max(capsuleHolders.length, 1);
      const targetAngle = state.emptyMode ? elapsed * 0.14 : -state.wheelPos * radPerPod;
      const followRate = state.emptyMode ? 2.4 : 11.5;
      prevWheelAngle = smoothWheelAngle;
      smoothWheelAngle += (targetAngle - smoothWheelAngle) * Math.min(1, dt * followRate);
      const angularVel = (smoothWheelAngle - prevWheelAngle) / Math.max(dt, 0.004);

      // Damped harmonic pendulum sway when wheel accelerates/decelerates
      const swayAcc = -angularVel * 0.32 - capsuleSway * 26.0 - capsuleSwayVel * 5.8;
      capsuleSwayVel += swayAcc * dt;
      capsuleSway = THREE.MathUtils.clamp(capsuleSway + capsuleSwayVel * dt, -0.14, 0.14);

      if (wheelRotor) {
        wheelRotor.rotation.z = smoothWheelAngle;
      }
      for (let i = 0; i < capsuleHolders.length; i++) {
        capsuleHolders[i].rotation.z = -smoothWheelAngle + capsuleSway;
      }
      for (let i = 0; i < podMixers.length; i++) {
        podMixers[i].update(dt);
      }

      // Night Mode travelling golden LED pulse chasing smoothly around wheel circumference!
      if (ledBulbInst && nightMix > 0.08) {
        const pulseHead = (elapsed * 7.5) % 48;
        for (let i = 0; i < 48; i++) {
          let dist = Math.abs(i - pulseHead);
          if (dist > 24) dist = 48 - dist;
          const boost = Math.exp(-(dist * dist) / 9.0);
          ledColorTmp.setRGB(
            1.0,
            0.76 + boost * 0.24,
            0.34 + boost * 0.48
          );
          ledBulbInst.setColorAt(i, ledColorTmp);
        }
        if (ledBulbInst.instanceColor) ledBulbInst.instanceColor.needsUpdate = true;
      }

      // Highlight focal foreground capsule ring
      if (highlightMat && highlightRing) {
        highlightMat.color.set(state.activeAccentHex || '#FBBF24');
        highlightMat.emissive.set(state.activeAccentHex || '#FBBF24');
        highlightMat.emissiveIntensity = (1.55 + Math.sin(elapsed * 3.0) * 0.35) * (state.emptyMode ? 0 : 1);
        highlightRing.visible = !state.emptyMode && state.eventCount > 0;
      }

      // 3. Thames planar reflections & caustics (HIGH vs ULTRA reflection cadence!)
      thamesWater?.update(elapsed, nightMix, WHEEL_CENTER.x, WHEEL_CENTER.z);

      // Modulate selective golden bloom halos
      for (let i = 0; i < nightBloomSprites.length; i++) {
        const bs = nightBloomSprites[i];
        const flicker = 0.92 + Math.sin(elapsed * 2.1 + i * 0.85) * 0.08;
        bs.sprite.visible = nightMix > 0.06;
        (bs.sprite.material as THREE.SpriteMaterial).opacity = bs.baseOpacity * nightMix * flicker;
      }

      // 4. Clock Tower hands: display actual next registration deadline time (or live clock if none)
      if (clockHourHand && clockMinHand) {
        const d = state.nextDeadlineDateIso ? new Date(state.nextDeadlineDateIso) : new Date();
        const valid = !Number.isNaN(d.getTime());
        const hrs = valid ? d.getHours() % 12 : 9;
        const mins = valid ? d.getMinutes() : 30;
        clockHourHand.rotation.z = -((hrs + mins / 60) / 12) * Math.PI * 2;
        clockMinHand.rotation.z = -(mins / 60) * Math.PI * 2;
      }

      // 5. Animate living city traffic, riverboats + wakes, soaring gulls, swaying trees & multi-layer clouds
      for (const v of vehicles) {
        v.group.position.x += v.dir * v.speed * dt;
        if (v.group.position.x > v.xMax) v.group.position.x = v.xMin;
        if (v.group.position.x < v.xMin) v.group.position.x = v.xMax;
      }
      for (const b of boats) {
        b.group.position.x += b.dir * b.speed * dt;
        b.group.position.y = 0.05 + Math.sin(elapsed * 2.2 + b.bobPhase) * 0.055;
        b.group.rotation.z = Math.sin(elapsed * 1.8 + b.bobPhase) * 0.025;
        b.wakeMesh.scale.x = 0.9 + Math.sin(elapsed * 5.0 + b.bobPhase) * 0.12;
        if (b.group.position.x > b.xLimit) b.group.position.x = -b.xLimit;
        if (b.group.position.x < -b.xLimit) b.group.position.x = b.xLimit;
      }
      for (const bird of birds) {
        bird.angle += bird.speed * dt;
        bird.group.position.set(
          Math.cos(bird.angle) * bird.radius - 2,
          bird.height + Math.sin(elapsed * 1.5 + bird.angle) * 0.7,
          -18 + Math.sin(bird.angle) * (bird.radius * 0.55)
        );
        bird.group.rotation.y = -bird.angle;
        const flap = Math.sin(elapsed * 7.5 + bird.angle * 3.0) * 0.45;
        bird.wingL.rotation.z = flap;
        bird.wingR.rotation.z = -flap;
      }
      for (let i = 0; i < treeCrowns.length; i++) {
        treeCrowns[i].rotation.z = Math.sin(elapsed * 1.3 + i * 0.9) * 0.045;
      }
      for (const c of clouds) {
        c.group.position.x += c.speed * dt;
        if (c.group.position.x > c.xLimit) c.group.position.x = -c.xLimit;
        if (c.group.position.x < -c.xLimit) c.group.position.x = c.xLimit;
      }

      // 6. Optional GPU Drone Light Show (forms headline arch for ~3s then disperses cleanly)
      if ((state.droneShowKey || 0) !== lastDroneKey) {
        lastDroneKey = state.droneShowKey || 0;
        droneTimer = 0;
      }
      if (dronePoints && droneBasePos && droneTargetPos) {
        const dMat = dronePoints.material as THREE.PointsMaterial;
        if (droneTimer >= 0 && droneTimer < 4.8) {
          droneTimer += dt;
          dronePoints.visible = true;
          const formT =
            droneTimer < 1.0
              ? THREE.MathUtils.smoothstep(droneTimer, 0, 1.0)
              : droneTimer < 3.8
              ? 1.0
              : 1.0 - THREE.MathUtils.smoothstep(droneTimer, 3.8, 4.8);
          dMat.opacity = Math.min(0.95, formT * 1.15);
          const posAttr = dronePoints.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = posAttr.array as Float32Array;
          for (let i = 0; i < arr.length; i += 3) {
            arr[i] = THREE.MathUtils.lerp(droneBasePos[i], droneTargetPos[i], formT) + Math.sin(elapsed * 3 + i) * 0.08;
            arr[i + 1] = THREE.MathUtils.lerp(droneBasePos[i + 1], droneTargetPos[i + 1], formT) + Math.cos(elapsed * 2.5 + i) * 0.08;
            arr[i + 2] = THREE.MathUtils.lerp(droneBasePos[i + 2], droneTargetPos[i + 2], formT);
          }
          posAttr.needsUpdate = true;
        } else {
          dronePoints.visible = false;
          dMat.opacity = 0;
        }
      }

      // 7. ZOOMED-OUT EDGE-ON CAPSULE CAMERA COMPOSITION (§8) + Open Pod Skyline Vantage (§11) + Empty Front-View Swing!
      const isPortrait = ctx.width / Math.max(ctx.height, 1) < 0.85;
      const desiredFov = isPortrait ? 55 : 47;
      if (ctx.camera.fov !== desiredFov) {
        ctx.camera.fov = desiredFov;
        ctx.camera.updateProjectionMatrix();
      }

      // 900ms cubic-smooth transition to symmetrical front-view when emptyMode activates
      const targetEmpty = state.emptyMode ? 1 : 0;
      emptyBlend += (targetEmpty - emptyBlend) * Math.min(1, dt * 3.6);

      // Gentle <= 4 degree gyroscope / pointer parallax (rock steady during swipes!)
      const gyroX = ctx.gyroTilt.x * 0.65;
      const gyroY = ctx.gyroTilt.y * 0.38;

      // Open Pod Vantage (§11): glides smoothly beside/inside the focal glass capsule looking across
      // the London Eye structural rim, Thames river, and Big Ben / Westminster skyline behind the frosted modal!
      const dive = THREE.MathUtils.clamp(state.zoomProgress || 0, 0, 1);
      ctx.dofFocus = dive * 0.24;
      ctx.cinematicBoost = dive * 0.38;

      // Pulled-back edge-on framing (§8): keeps focal 3-o'clock capsule (10.65, 15.0, -2.0) prominent
      // while revealing full wheel curvature, spokes, neighbouring pods, Thames & Big Ben skyline!
      const baseEdgeX = isPortrait ? 25.2 : 22.8;
      const baseEdgeY = isPortrait ? 14.5 : 14.6;
      const baseEdgeZ = isPortrait ? 10.6 : 10.2;

      const baseLookX = isPortrait ? 6.8 : 4.6;
      const baseLookY = isPortrait ? 13.7 : 14.1;
      const baseLookZ = isPortrait ? -2.8 : -3.6;

      // Open Pod panoramic glass vantage: frames capsule glass & wheel rim with Westminster + Thames vista behind!
      const podCamX = 12.8;
      const podCamY = 15.25;
      const podCamZ = 1.65;
      const podLookX = -3.8;
      const podLookY = 14.35;
      const podLookZ = -13.5;

      const edgeX = THREE.MathUtils.lerp(baseEdgeX, podCamX, dive) + gyroX;
      const edgeY = THREE.MathUtils.lerp(baseEdgeY, podCamY, dive) + gyroY;
      const edgeZ = THREE.MathUtils.lerp(baseEdgeZ, podCamZ, dive);

      const edgeLookX = THREE.MathUtils.lerp(baseLookX, podLookX, dive);
      const edgeLookY = THREE.MathUtils.lerp(baseLookY, podLookY, dive);
      const edgeLookZ = THREE.MathUtils.lerp(baseLookZ, podLookZ, dive);

      // Empty state: symmetrical centered front view framing the complete circle with generous margin
      const frontX = WHEEL_CENTER.x + gyroX;
      const frontY = WHEEL_CENTER.y + 0.4 + gyroY * 0.5;
      const frontZ = isPortrait ? 44.0 : 34.0;

      const frontLookX = WHEEL_CENTER.x;
      const frontLookY = WHEEL_CENTER.y - 0.5;
      const frontLookZ = WHEEL_CENTER.z;

      targetCamPos.set(
        THREE.MathUtils.lerp(edgeX, frontX, emptyBlend),
        THREE.MathUtils.lerp(edgeY, frontY, emptyBlend),
        THREE.MathUtils.lerp(edgeZ, frontZ, emptyBlend)
      );
      targetCamLook.set(
        THREE.MathUtils.lerp(edgeLookX, frontLookX, emptyBlend),
        THREE.MathUtils.lerp(edgeLookY, frontLookY, emptyBlend),
        THREE.MathUtils.lerp(edgeLookZ, frontLookZ, emptyBlend)
      );

      camPos.lerp(targetCamPos, Math.min(1, dt * 6.4));
      camLook.lerp(targetCamLook, Math.min(1, dt * 6.4));
      ctx.camera.position.copy(camPos);
      ctx.camera.lookAt(camLook);
    },

    onThemeChange(isDark: boolean, ctx: Scene3DContext) {
      lastAppliedHour = null;
      lightRig?.updateTheme(isDark, ctx.renderer);
      syncMaterialIdentity(isDark ? 1 : 0, isDark);
    },

    dispose() {
      lightRig?.dispose();
      if (rootGroup) disposeObject3D(rootGroup);
      capsuleHolders.length = 0;
      podMixers.length = 0;
      capsuleFresnelHandles.length = 0;
      capsuleInteriorMats.length = 0;
      capsuleFrameMats.length = 0;
      nightBloomSprites.length = 0;
      boats.length = 0;
      vehicles.length = 0;
      clouds.length = 0;
      birds.length = 0;
      treeCrowns.length = 0;
    },
  };
}
