import * as THREE from 'three';
import { SpatialAudio } from '../../audio/spatialAudio';
import {
  attachPrecomputedEnvironment,
  cloneGlbInstance,
  createAlpineAtmosphereUniforms,
  createAlpineSunriseSkyMaterial,
  createBloomHaloSprite,
  createContactShadowMesh,
  createExteriorWindowWeatherMaterial,
  createVolumetricSunShaftsMaterial,
  disposeObject3D,
  enhanceGlbCharacterMaterial,
  ensureUv2,
  getBakedCornerAoTexture,
  getBrushedMetalNormalTexture,
  getBrushedMetalRoughnessTexture,
  getCrystalSnowflakeTexture,
  getGlassRoughnessTexture,
  getHeritageCarpetTexture,
  getVelvetNormalTexture,
  getWalnutWoodTexture,
  getWoodNormalTexture,
  loadGlbAsset,
  applyFresnelRimEnhancement,
  type AlpineAtmosphereUniforms,
  type Scene3DContext,
  type Scene3DController,
  type WindowWeatherUniforms,
} from '../index';
import {
  ALPINE_ROUTE_LENGTH,
  BRIDGE_CENTER_Z,
  STATION_CENTER_Z,
  TUNNEL_START_Z,
  VILLAGE_CENTER_Z,
  buildPhotorealisticAlpineWorld,
  type AlpineWorldBuildResult,
} from './alpineWorldBuilder';

export type ForumLightingMode = 'public' | 'private_visible' | 'private_hidden';

export interface TrainCarriageSharedState {
  /** Increment ONLY on confirmed sent message -> launches 900ms origami aeroplane out the window! */
  planeLaunchKey: number;
  /** Interior ambient accent mood: public=warm amber, private_visible=teal, private_hidden=violet */
  forumVisibility?: ForumLightingMode;
}

const ROUND_TRIP_SECONDS = 180; // Smooth, unhurried scenic winter sunrise alpine crossing (~5.33 m/s cruise)
const PLANE_DURATION = 0.92;    // ~900ms crisp Bezier flight through nearest panoramic window

const VIS_COLORS: Record<ForumLightingMode, number> = {
  public: 0xffc857,          // Warm golden amber
  private_visible: 0x38bdf8, // Refined ocean teal
  private_hidden: 0xa78bfa,  // Atmospheric midnight violet
};

interface SnowLayer {
  points: THREE.Points;
  minAbsX: number;
  maxAbsX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  fallSpeed: number;
  forwardSpeed: number;
  windAmp: number;
  baseOpacity: number;
}

declare global {
  interface Window {
    __CAMPUSLINE_TRAIN_DEBUG__?: {
      setJourneyDist: (d: number) => void;
      setSnowAccumulation: (v: number) => void;
      getState: () => {
        journeyDist: number;
        speedFactor: number;
        tunnelMix: number;
        snowAccumulation: number;
        chapter: string;
        placementStats: AlpineWorldBuildResult['placementStats'] | null;
      };
    };
  }
}

function classifyChapter(d: number): string {
  if (d >= -TUNNEL_START_Z) return 'mountain_tunnel';
  if (d >= -BRIDGE_CENTER_Z - 45) return 'gorge_bridge';
  if (d >= -STATION_CENTER_Z - 85) return 'railway_station';
  if (d >= -VILLAGE_CENTER_Z - 115) return 'mountain_village';
  return 'alpine_valley_forest';
}

/**
 * Photorealistic Japanese Alpine Winter Sunrise Railway & Preserved Luxury Express Carriage:
 *
 * 1. PRESERVED CARRIAGE INTERIOR:
 *    Mahogany wainscoting, vaulted arched ceiling & sealed end bulkheads, brass luggage racks with
 *    vintage suitcases, glowing tulip-glass wall lamps, swaying leather grab straps, tufted velvet
 *    facing seats, heritage diamond carpet, animated rigged commuters (`passenger.glb`), forum
 *    visibility mood lighting, and 900ms origami aeroplane message flight.
 *
 * 2. RECONSTRUCTED PHOTOREALISTIC EXTERIOR WORLD:
 *    - High-poly Blender Japanese Alps mountain ranges (LOD0 hero massif, LOD1 mid ridges, LOD2 far horizon)
 *    - Continuous sculpted valley terrain & partially frozen glacial river (zero gaps or floating objects)
 *    - Layered Rock/Snow/Ice/Scree shader with slope/height/crevice AO, snow SSS & golden-hour micro-sparkle
 *    - Dense instanced Blender conifer forests (Japanese spruce, alpine fir, white pine, LOD conifer, snow shrubs)
 *      strictly clear of the carriage envelope (|x| >= 8.2m)
 *    - Coherent Japanese mountain village (Yukimi-Mura) with deep stone foundations, roads, bridge,
 *      streetlights, warm glowing windows, and animated chimney smoke
 *    - Complete operating alpine railway station (Shirakawa-Kita) with snow-cleared platforms, station building,
 *      platform shelters, benches, direction boards, signals, catenary masts & cables (zero random arches!)
 *    - Golden-hour winter sunrise sky dome, volumetric sun shafts, long directional shadows, valley height fog
 *    - 3-layer crystalline snowfall + surface-aligned exterior window snow/frost/melting/sliding/streak shader
 *    - Full 3D HRTF Spatial Audio with camera-attached AudioListener and dynamic positional emitters
 */
export function createTrainCarriageController(
  sharedRef: { current: TrainCarriageSharedState }
): Scene3DController {
  let rootGroup: THREE.Group | null = null;
  let envHandle: { dispose: () => void } | null = null;
  let alpineWorld: AlpineWorldBuildResult | null = null;
  let atmo: AlpineAtmosphereUniforms | null = null;
  let skyDomeMat: THREE.ShaderMaterial | null = null;
  let sunShaftsGroup: THREE.Group | null = null;
  let tunnelShell: THREE.Mesh | null = null;

  let interiorLight: THREE.PointLight | null = null;
  let accentFillLight: THREE.PointLight | null = null;
  let sunThroughWindow: THREE.DirectionalLight | null = null;
  let hemiLight: THREE.HemisphereLight | null = null;
  let tulipBulbMat: THREE.MeshStandardMaterial | null = null;

  let planeGroup: THREE.Group | null = null;
  let planeWingL: THREE.Mesh | null = null;
  let planeWingR: THREE.Mesh | null = null;
  let planeTrail: THREE.Sprite | null = null;

  const tulipHalos: THREE.Sprite[] = [];
  const grabHandles: THREE.Group[] = [];
  const seatMixers: THREE.AnimationMixer[] = [];
  const seatedRoots: THREE.Object3D[] = [];
  const snowLayers: SnowLayer[] = [];
  const windowWeatherUniforms: WindowWeatherUniforms[] = [];

  let lastLaunchKey = 0;
  let planeTime = -1;
  let lastVisMode: ForumLightingMode = 'public';
  let journeyDist = 24; // Opens immediately alongside alpine river valley, snow conifers & sunlit Japanese Alps!
  let snowAccumulation = 0.52;
  let snowAccumOverride: number | null = null;
  let lastSpeedFactor = 1.0;
  let lastTunnelMix = 0.0;

  const applyTheme = (isDark: boolean, renderer: THREE.WebGLRenderer, scene: THREE.Scene) => {
    scene.background = new THREE.Color(isDark ? 0x050a1a : 0x1e4074);
    renderer.toneMappingExposure = isDark ? 1.12 : 0.96;

    if (atmo) {
      atmo.uNightMix.value = isDark ? 1.0 : 0.0;
    }
    if (hemiLight) {
      hemiLight.color.setHex(isDark ? 0x3b5894 : 0x9ac3ed);
      hemiLight.groundColor.setHex(isDark ? 0x20150d : 0x455873);
      hemiLight.intensity = isDark ? 0.88 : 1.08;
    }
    if (sunThroughWindow) {
      sunThroughWindow.color.setHex(isDark ? 0x8fb2f0 : 0xffbe74);
      sunThroughWindow.intensity = isDark ? 0.95 : 2.65;
    }
    if (alpineWorld) {
      for (const m of alpineWorld.nightGlowMaterials) {
        m.emissiveIntensity = isDark ? 3.2 : 1.35;
      }
      for (const h of alpineWorld.lampHalos) {
        (h.material as THREE.SpriteMaterial).opacity = isDark ? 0.72 : 0.26;
      }
    }
    envHandle?.dispose();
    envHandle = attachPrecomputedEnvironment(scene, renderer, isDark ? 'night' : 'morning');
  };

  return {
    async init(ctx: Scene3DContext) {
      const { scene, camera, renderer, isDark, profileConfig } = ctx;
      const allowShadows = Boolean(profileConfig.enableRealtimeShadows && renderer.shadowMap.enabled);

      scene.background = new THREE.Color(isDark ? 0x050a1a : 0x1e4074);
      renderer.toneMappingExposure = isDark ? 1.12 : 0.96;
      envHandle = attachPrecomputedEnvironment(scene, renderer, isDark ? 'night' : 'morning');

      rootGroup = new THREE.Group();
      scene.add(rootGroup);

      // =====================================================================
      // 0. GOLDEN-HOUR WINTER SUNRISE ATMOSPHERE, LIGHTING & LONG SHADOWS (§9-10)
      // =====================================================================
      atmo = createAlpineAtmosphereUniforms(isDark);

      hemiLight = new THREE.HemisphereLight(
        isDark ? 0x3b5894 : 0x9ac3ed, // Crisp cerulean alpine sky
        isDark ? 0x20150d : 0x455873, // Cool blue-slate snow-shadow bounce
        isDark ? 0.88 : 1.08
      );
      scene.add(hemiLight);

      // Warm carriage interior mahogany & tulip-lamp lighting
      interiorLight = new THREE.PointLight(0xffcb6b, isDark ? 15.0 : 8.2, 16, 1.35);
      interiorLight.position.set(0, 2.48, -1.8);
      scene.add(interiorLight);

      accentFillLight = new THREE.PointLight(VIS_COLORS.public, 5.2, 12, 1.5);
      accentFillLight.position.set(0, 2.15, -5.2);
      scene.add(accentFillLight);

      // Low-angle Golden-Hour Winter Sunrise Sun casting LONG dramatic diagonal shadows across snow!
      sunThroughWindow = new THREE.DirectionalLight(isDark ? 0x8fb2f0 : 0xffbe74, isDark ? 0.95 : 2.65);
      sunThroughWindow.position.copy(atmo.uSunDir.value).multiplyScalar(92);
      if (allowShadows) {
        sunThroughWindow.castShadow = true;
        sunThroughWindow.shadow.mapSize.set(profileConfig.shadowMapSize, profileConfig.shadowMapSize);
        sunThroughWindow.shadow.radius = profileConfig.shadowPcfRadius;
        sunThroughWindow.shadow.camera.near = 10;
        sunThroughWindow.shadow.camera.far = 210;
        sunThroughWindow.shadow.camera.left = -58;
        sunThroughWindow.shadow.camera.right = 58;
        sunThroughWindow.shadow.camera.top = 48;
        sunThroughWindow.shadow.camera.bottom = -38;
        sunThroughWindow.shadow.bias = -0.0005;
        sunThroughWindow.shadow.normalBias = 0.03;
      }
      scene.add(sunThroughWindow);

      // Atmospheric Golden-Hour Winter Sunrise Sky Dome (radius 460 < camera.far 600, ZERO white sky!)
      skyDomeMat = createAlpineSunriseSkyMaterial(atmo);
      const skyBox = new THREE.Mesh(new THREE.SphereGeometry(460, 36, 24), skyDomeMat);
      skyBox.frustumCulled = false;
      rootGroup.add(skyBox);

      // Subtle Volumetric Golden-Hour Sunrise Light Shafts fanning obliquely over the alpine valley
      sunShaftsGroup = new THREE.Group();
      const shaftsMat = createVolumetricSunShaftsMaterial(atmo);
      const shaftGeo = new THREE.PlaneGeometry(34, 96);
      for (let i = 0; i < 3; i++) {
        const beam = new THREE.Mesh(shaftGeo, shaftsMat);
        beam.position.set(-76 - i * 18, 22 - i * 2, -48 - i * 28);
        beam.rotation.y = Math.PI * 0.34 + i * 0.08;
        beam.rotation.z = -0.44 - i * 0.05;
        sunShaftsGroup.add(beam);
      }
      rootGroup.add(sunShaftsGroup);

      // =====================================================================
      // 1. PRESERVED LUXURY ONE-POINT PERSPECTIVE CARRIAGE INTERIOR (§2)
      // =====================================================================
      const woodNormal = getWoodNormalTexture(2, 1);
      const metalNormal = getBrushedMetalNormalTexture(2, 2);
      const metalRough = getBrushedMetalRoughnessTexture(2, 2);
      const velvetNormal = getVelvetNormalTexture(3, 3);
      const cornerAo = getBakedCornerAoTexture();

      const mahoganyMat = new THREE.MeshStandardMaterial({
        map: getWalnutWoodTexture(2, 1),
        normalMap: woodNormal,
        normalScale: new THREE.Vector2(0.7, 0.7),
        aoMap: cornerAo,
        aoMapIntensity: 0.56,
        color: 0x6b3a24,
        roughness: 0.36,
        metalness: 0.08,
      });
      const creamVaultMat = new THREE.MeshStandardMaterial({
        color: 0xf1e8d6,
        aoMap: cornerAo,
        aoMapIntensity: 0.45,
        roughness: 0.58,
        side: THREE.DoubleSide,
      });
      const floorMat = new THREE.MeshStandardMaterial({
        color: 0x1a2232,
        aoMap: cornerAo,
        aoMapIntensity: 0.55,
        roughness: 0.72,
      });
      const carpetMat = new THREE.MeshStandardMaterial({
        map: getHeritageCarpetTexture(2, 10),
        aoMap: cornerAo,
        aoMapIntensity: 0.42,
        roughness: 0.90,
      });
      const velvetSeatMat = new THREE.MeshStandardMaterial({
        color: 0x1b3a5c,
        normalMap: velvetNormal,
        normalScale: new THREE.Vector2(0.85, 0.85),
        aoMap: cornerAo,
        aoMapIntensity: 0.55,
        roughness: 0.90,
      });
      const headrestMat = new THREE.MeshStandardMaterial({ color: 0xf6efe0, roughness: 0.78 });
      const brassMat = new THREE.MeshStandardMaterial({
        color: 0xe2ad42,
        normalMap: metalNormal,
        normalScale: new THREE.Vector2(0.32, 0.32),
        roughnessMap: metalRough,
        roughness: 0.22,
        metalness: 0.95,
        envMapIntensity: 1.65,
      });
      const chromeMat = new THREE.MeshStandardMaterial({
        color: 0xe6e0d2,
        normalMap: metalNormal,
        roughness: 0.18,
        metalness: 0.94,
        envMapIntensity: 1.55,
      });
      const leatherMat = new THREE.MeshStandardMaterial({ color: 0x6e351a, roughness: 0.58 });
      const glassMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0xffe4b5 : 0xdceefa,
        roughnessMap: getGlassRoughnessTexture(),
        roughness: 0.05,
        metalness: 0.14,
        transparent: true,
        opacity: 0.14,
        envMapIntensity: 1.65,
        depthWrite: false,
      });
      applyFresnelRimEnhancement(glassMat, {
        color: isDark ? 0xfcd34d : 0xffe8c2,
        intensity: 0.65,
        power: 2.6,
        cacheKey: 'cl_fresnel_carriage_glass',
      });

      tulipBulbMat = new THREE.MeshStandardMaterial({
        color: 0xfffbeb,
        emissive: 0xffc857,
        emissiveIntensity: isDark ? 2.9 : 1.25,
      });

      const floor = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(3.25, 0.12, 13.0)), floorMat);
      floor.position.set(0, 0, -2.5);
      rootGroup.add(floor);

      const runner = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(1.02, 0.02, 12.6)), carpetMat);
      runner.position.set(0, 0.07, -2.5);
      rootGroup.add(runner);

      const archedCeiling = new THREE.Mesh(
        new THREE.CylinderGeometry(1.68, 1.68, 13.0, 24, 1, true, 0, Math.PI),
        creamVaultMat
      );
      archedCeiling.rotation.z = Math.PI / 2;
      archedCeiling.rotation.y = Math.PI / 2;
      archedCeiling.scale.set(1, 0.42, 1);
      archedCeiling.position.set(0, 2.54, -2.5);
      rootGroup.add(archedCeiling);

      const outerRoofCap = new THREE.Mesh(
        new THREE.BoxGeometry(3.40, 0.14, 13.1),
        new THREE.MeshStandardMaterial({ color: 0x1e242e, roughness: 0.78, metalness: 0.35 })
      );
      outerRoofCap.position.set(0, 3.28, -2.5);
      rootGroup.add(outerRoofCap);

      for (const rz of [3.2, 0.8, -1.6, -4.0, -6.4, -8.42]) {
        const rib = new THREE.Mesh(new THREE.TorusGeometry(1.56, 0.045, 8, 28, Math.PI), mahoganyMat);
        rib.scale.set(1, 0.42, 1);
        rib.position.set(0, 2.52, rz);
        rootGroup.add(rib);
      }

      // Sealed Far & Rear Bulkheads + Vestibule Door
      const farWallL = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(1.12, 2.70, 0.18)), mahoganyMat);
      farWallL.position.set(-1.08, 1.35, -8.5);
      const farWallR = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(1.12, 2.70, 0.18)), mahoganyMat);
      farWallR.position.set(1.08, 1.35, -8.5);
      const farTransom = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(3.34, 0.56, 0.18)), mahoganyMat);
      farTransom.position.set(0, 2.48, -8.5);
      const farArchTympanum = new THREE.Mesh(
        new THREE.CircleGeometry(1.68, 28, 0, Math.PI),
        new THREE.MeshStandardMaterial({
          map: getWalnutWoodTexture(2, 1),
          normalMap: woodNormal,
          normalScale: new THREE.Vector2(0.6, 0.6),
          color: 0x5c301d,
          roughness: 0.44,
          side: THREE.DoubleSide,
        })
      );
      farArchTympanum.scale.set(1, 0.43, 1);
      farArchTympanum.position.set(0, 2.54, -8.49);

      const rearBulkheadWall = new THREE.Mesh(new THREE.BoxGeometry(3.34, 2.70, 0.16), mahoganyMat);
      rearBulkheadWall.position.set(0, 1.35, 3.96);
      const rearArchTympanum = farArchTympanum.clone();
      rearArchTympanum.position.set(0, 2.54, 3.94);

      // Authentic 4-member hollow brass vestibule door frame (opens panoramic view down the tracks ahead!)
      const farDoorJambL = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.25, 0.12), brassMat);
      farDoorJambL.position.set(-0.46, 1.18, -8.52);
      const farDoorJambR = new THREE.Mesh(new THREE.BoxGeometry(0.14, 2.25, 0.12), brassMat);
      farDoorJambR.position.set(0.46, 1.18, -8.52);
      const farDoorTopRail = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.16, 0.12), brassMat);
      farDoorTopRail.position.set(0, 2.23, -8.52);
      const farDoorKick = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.84, 0.72, 0.10)), mahoganyMat);
      farDoorKick.position.set(0, 0.40, -8.52);
      const farDoorKickTrim = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.06, 0.12), brassMat);
      farDoorKickTrim.position.set(0, 0.76, -8.52);

      const farDoorGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.78, 1.38), glassMat);
      farDoorGlass.position.set(0, 1.47, -8.52);
      farDoorGlass.renderOrder = 2;

      // Exterior window snow/frost/sliding layer cleanly OUTSIDE the frame (z = -8.61 -> zero Z-fighting!)
      windowWeatherUniforms.length = 0;
      const doorWeather = createExteriorWindowWeatherMaterial(atmo, 9.4);
      windowWeatherUniforms.push(doorWeather.uniforms);
      const farDoorWeatherPane = new THREE.Mesh(new THREE.PlaneGeometry(0.76, 1.36), doorWeather.material);
      farDoorWeatherPane.position.set(0, 1.47, -8.61);
      farDoorWeatherPane.renderOrder = 3;

      const mapFrame = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.36, 0.06), brassMat);
      mapFrame.position.set(0, 2.48, -8.38);
      const mapScreen = new THREE.Mesh(
        new THREE.BoxGeometry(1.50, 0.26, 0.07),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, emissive: 0xf59e0b, emissiveIntensity: 0.72 })
      );
      mapScreen.position.set(0, 2.48, -8.37);

      rootGroup.add(
        farWallL,
        farWallR,
        farTransom,
        farArchTympanum,
        rearBulkheadWall,
        rearArchTympanum,
        farDoorJambL,
        farDoorJambR,
        farDoorTopRail,
        farDoorKick,
        farDoorKickTrim,
        farDoorGlass,
        farDoorWeatherPane,
        mapFrame,
        mapScreen
      );

      // Mahogany Sidewalls, Windowsills, Panoramic Glass + Exterior Window Snow Interaction (§11),
      // Glowing Tulip-Glass Lamps, Overhead Brass Luggage Racks & Gently Swaying Grab Straps
      tulipHalos.length = 0;
      const extSnowSillMat = new THREE.MeshStandardMaterial({
        color: 0xf0f6fc,
        roughness: 0.52,
        metalness: 0.02,
      });

      let paneSeedCounter = 1.0;
      for (const side of [-1, 1]) {
        const sx = side * 1.56;
        const lowerWall = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.14, 0.94, 13.0)), mahoganyMat);
        lowerWall.position.set(sx, 0.48, -2.5);
        rootGroup.add(lowerWall);

        const sill = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.06, 12.6), mahoganyMat);
        sill.position.set(side * 1.48, 0.96, -2.5);
        rootGroup.add(sill);

        const upperValance = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.16, 0.44, 13.0)), mahoganyMat);
        upperValance.position.set(sx, 2.50, -2.5);
        rootGroup.add(upperValance);

        for (const pz of [2.2, -0.2, -2.6, -5.0, -7.4]) {
          const pillar = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.18, 1.38, 0.24)), mahoganyMat);
          pillar.position.set(sx, 1.64, pz);
          rootGroup.add(pillar);

          if (pz === -0.2 || pz === -2.6 || pz === -5.0) {
            const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.04, 0.04), brassMat);
            bracket.position.set(side * 1.42, 1.98, pz);
            const tulip = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.14, 12), tulipBulbMat);
            tulip.position.set(side * 1.36, 2.04, pz);
            rootGroup.add(bracket, tulip);

            const halo = createBloomHaloSprite({ color: 0xffd166, scale: 1.05, opacity: isDark ? 0.48 : 0.18 });
            halo.position.set(side * 1.34, 2.04, pz);
            rootGroup.add(halo);
            tulipHalos.push(halo);
          }
        }

        // Panoramic Interior Glass Panes + Exterior Surface-Aligned Snow/Frost/Sliding/Water-Streak Layer (§11)!
        for (const wz of [1.0, -1.4, -3.8, -6.2]) {
          const pane = new THREE.Mesh(new THREE.BoxGeometry(0.024, 1.24, 2.12), glassMat);
          pane.position.set(sx, 1.62, wz);
          pane.renderOrder = 2;
          rootGroup.add(pane);

          // Exterior weather layer sits STRICTLY on the OUTSIDE surface of the glass (`x = side * 1.592`)!
          const weather = createExteriorWindowWeatherMaterial(atmo, paneSeedCounter++);
          windowWeatherUniforms.push(weather.uniforms);
          const extPane = new THREE.Mesh(new THREE.PlaneGeometry(2.10, 1.22), weather.material);
          extPane.position.set(side * 1.592, 1.62, wz);
          extPane.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
          extPane.renderOrder = 3;
          rootGroup.add(extPane);

          // Small sculpted wind-packed snow mound resting on the exterior aluminum window ledge!
          const snowLedge = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.055, 2.02), extSnowSillMat);
          snowLedge.position.set(side * 1.635, 1.005, wz);
          rootGroup.add(snowLedge);
        }

        // Overhead Brass Luggage Racks + Vintage Leather Suitcases
        const rackBar = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 11.4, 8), brassMat);
        rackBar.rotation.x = Math.PI / 2;
        rackBar.position.set(side * 1.12, 2.26, -2.5);
        const rackShelf = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.025, 11.2), brassMat);
        rackShelf.position.set(side * 1.30, 2.26, -2.5);
        rootGroup.add(rackBar, rackShelf);

        for (const sz of [-1.2, -4.4]) {
          const suitcase = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.24, 0.62), leatherMat);
          suitcase.position.set(side * 1.26, 2.39, sz);
          suitcase.rotation.y = side * 0.08;
          const clasp = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.04, 0.06), brassMat);
          clasp.position.set(side * 1.26, 2.39, sz);
          rootGroup.add(suitcase, clasp);
        }

        // Overhead Chrome Handrails & Gently Swaying Leather Grab Straps
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 11.2, 8), chromeMat);
        pole.rotation.x = Math.PI / 2;
        pole.position.set(side * 0.56, 2.38, -2.5);
        rootGroup.add(pole);

        for (const hz of [0.2, -1.8, -3.8, -5.8]) {
          const hg = new THREE.Group();
          hg.position.set(side * 0.56, 2.38, hz);
          const strap = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.30, 0.016), leatherMat);
          strap.position.y = -0.15;
          const handleRing = new THREE.Mesh(new THREE.TorusGeometry(0.072, 0.015, 8, 16), brassMat);
          handleRing.position.y = -0.34;
          hg.add(strap, handleRing);
          rootGroup.add(hg);
          grabHandles.push(hg);
        }
      }

      // Buttoned Plush Velvet Facing Seats + Contact Shadows
      for (const sz of [-0.5, -3.1, -5.7]) {
        for (const side of [-1, 1]) {
          const seatX = side * 1.02;
          const cushion = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.84, 0.18, 0.66)), velvetSeatMat);
          cushion.position.set(seatX, 0.44, sz);
          const backrest = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.84, 0.78, 0.16)), velvetSeatMat);
          backrest.position.set(seatX, 0.88, sz - 0.28);
          const antimacassar = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.22, 0.05), headrestMat);
          antimacassar.position.set(seatX, 1.16, sz - 0.19);
          const armrest = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.28, 0.58), mahoganyMat);
          armrest.position.set(side * 0.60, 0.56, sz);
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.36, 0.44), floorMat);
          leg.position.set(seatX, 0.22, sz);
          const sShadow = createContactShadowMesh(1.0, 0.88, 0.48);
          sShadow.position.set(seatX, 0.068, sz);
          rootGroup.add(cushion, backrest, antimacassar, armrest, leg, sShadow);
        }
      }

      // =====================================================================
      // 2. LOAD ALL BLENDER GLB ASSETS IN PARALLEL (Commuters + Alpine World!)
      // =====================================================================
      const [passengerAsset, mountainsAsset, treesAsset, villageAsset, stationAsset] = await Promise.all([
        loadGlbAsset('passenger'),
        loadGlbAsset('alpine_mountains'),
        loadGlbAsset('alpine_trees'),
        loadGlbAsset('alpine_village'),
        loadGlbAsset('alpine_station'),
      ]);

      // Animated Seated Commuters (`passenger.glb` + Skin SSS)
      seatMixers.length = 0;
      seatedRoots.length = 0;
      const seatedDefs = [
        { x: -1.04, z: -5.45, ry: 0.32, coat: 0x3b2f63 },
        { x: 1.04, z: -3.28, ry: -0.35, coat: 0x7c2d12 },
      ];
      for (const sd of seatedDefs) {
        const inst = cloneGlbInstance(passengerAsset, {
          cloneMaterials: true,
          onMaterial: (mat, meshName) => {
            enhanceGlbCharacterMaterial(mat, meshName, { isDark });
            if (/jacket|coat/.test((mat.name || '').toLowerCase())) {
              mat.color.setHex(sd.coat);
            }
          },
        });
        inst.root.position.set(sd.x, -0.14, sd.z);
        inst.root.rotation.y = sd.ry;
        inst.root.scale.setScalar(0.86);
        rootGroup.add(inst.root);
        seatedRoots.push(inst.root);
        const clip = inst.actions['SitRide'];
        if (clip) {
          clip.reset().setLoop(THREE.LoopRepeat, Infinity).play();
        }
        seatMixers.push(inst.mixer);
      }

      // =====================================================================
      // 3. COMPLETE PHOTOREALISTIC JAPANESE ALPINE EXTERIOR WORLD (§3–§8)
      // =====================================================================
      alpineWorld = buildPhotorealisticAlpineWorld({
        mountainsAsset,
        treesAsset,
        villageAsset,
        stationAsset,
        atmo,
        isDark,
        qualityTier: ctx.quality,
        enableShadows: allowShadows,
      });
      rootGroup.add(alpineWorld.farParallaxGroup);
      rootGroup.add(alpineWorld.midParallaxGroup);
      rootGroup.add(alpineWorld.routeWorldGroup);

      // Stone-Lined Mountain Tunnel Interior Bore (smoothly envelops carriage inside z = -840..-960!)
      const tunnelMat = new THREE.MeshStandardMaterial({
        color: 0x0b0f17,
        roughness: 0.94,
        side: THREE.BackSide,
        transparent: true,
        opacity: 0.0,
      });
      tunnelShell = new THREE.Mesh(new THREE.CylinderGeometry(4.35, 4.35, 26, 18, 1, true), tunnelMat);
      tunnelShell.rotation.x = Math.PI / 2;
      tunnelShell.position.set(0, 1.5, -2.5);
      tunnelShell.visible = false;
      rootGroup.add(tunnelShell);

      // =====================================================================
      // 4. 3-LAYER CRYSTALLINE ALPINE SNOWFALL SYSTEM (§11 — Strictly Exterior!)
      // =====================================================================
      snowLayers.length = 0;
      const crystalTex = getCrystalSnowflakeTexture();
      const pScale = profileConfig.particleScale;

      const layerSpecs = [
        // Near-window crisp snowflakes rushing fast past exterior glass (|x| = 1.98..4.8 — NEVER inside cabin!)
        {
          count: Math.round(135 * pScale),
          size: 0.13,
          minAbsX: 1.98,
          maxAbsX: 4.9,
          minY: -0.2,
          maxY: 5.2,
          minZ: -14.5,
          maxZ: 3.4,
          fallSpeed: 1.15,
          forwardSpeed: 8.6,
          windAmp: 0.45,
          color: 0xf7fbff,
          opacity: 0.88,
        },
        // Mid-distance snow sweeping obliquely through conifers & village (|x| = 5.4..19.5)
        {
          count: Math.round(180 * pScale),
          size: 0.22,
          minAbsX: 5.4,
          maxAbsX: 19.5,
          minY: -1.5,
          maxY: 11.0,
          minZ: -36.0,
          maxZ: 5.0,
          fallSpeed: 1.35,
          forwardSpeed: 6.4,
          windAmp: 0.85,
          color: 0xffeede, // Subtle warm golden-hour sunrise tint!
          opacity: 0.72,
        },
        // Distant alpine valley flurry drifting across mountains & river gorge (|x| = 21..56)
        {
          count: Math.round(150 * pScale),
          size: 0.36,
          minAbsX: 21.0,
          maxAbsX: 56.0,
          minY: -2.0,
          maxY: 22.0,
          minZ: -78.0,
          maxZ: 8.0,
          fallSpeed: 0.95,
          forwardSpeed: 3.6,
          windAmp: 1.35,
          color: 0xe6effc,
          opacity: 0.48,
        },
      ];

      for (const spec of layerSpecs) {
        const arr = new Float32Array(spec.count * 3);
        for (let i = 0; i < spec.count; i++) {
          const side = i % 2 === 0 ? -1 : 1;
          arr[i * 3] = side * (spec.minAbsX + Math.random() * (spec.maxAbsX - spec.minAbsX));
          arr[i * 3 + 1] = spec.minY + Math.random() * (spec.maxY - spec.minY);
          arr[i * 3 + 2] = spec.minZ + Math.random() * (spec.maxZ - spec.minZ);
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
        const pts = new THREE.Points(
          geo,
          new THREE.PointsMaterial({
            map: crystalTex,
            color: spec.color,
            size: spec.size,
            transparent: true,
            opacity: spec.opacity,
            depthWrite: false,
            sizeAttenuation: true,
          })
        );
        rootGroup.add(pts);
        snowLayers.push({
          points: pts,
          minAbsX: spec.minAbsX,
          maxAbsX: spec.maxAbsX,
          minY: spec.minY,
          maxY: spec.maxY,
          minZ: spec.minZ,
          maxZ: spec.maxZ,
          fallSpeed: spec.fallSpeed,
          forwardSpeed: spec.forwardSpeed,
          windAmp: spec.windAmp,
          baseOpacity: spec.opacity,
        });
      }

      // =====================================================================
      // 5. PRESERVED 900ms 3D ORIGAMI PAPER AEROPLANE FLIGHT
      // =====================================================================
      planeGroup = new THREE.Group();
      planeGroup.visible = false;
      const paperMat = new THREE.MeshStandardMaterial({
        color: 0xfffcf5,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.22,
        roughness: 0.50,
        side: THREE.DoubleSide,
      });
      const wingLGeo = new THREE.BufferGeometry();
      wingLGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(new Float32Array([0, 0, -0.32, -0.22, 0.03, 0.24, 0, -0.04, 0.18]), 3)
      );
      wingLGeo.computeVertexNormals();
      planeWingL = new THREE.Mesh(wingLGeo, paperMat);

      const wingRGeo = new THREE.BufferGeometry();
      wingRGeo.setAttribute(
        'position',
        new THREE.BufferAttribute(new Float32Array([0, 0, -0.32, 0, -0.04, 0.18, 0.22, 0.03, 0.24]), 3)
      );
      wingRGeo.computeVertexNormals();
      planeWingR = new THREE.Mesh(wingRGeo, paperMat);

      planeTrail = createBloomHaloSprite({ color: 0x7dd3fc, scale: 0.42, opacity: 0.65 });
      planeTrail.position.set(0, 0, 0.24);
      planeGroup.add(planeWingL, planeWingR, planeTrail);
      rootGroup.add(planeGroup);

      // Camera Framing (Preserved luxury carriage interior + wide scenic alpine window views!)
      const initPortrait = ctx.width / Math.max(ctx.height, 1) < 0.85;
      camera.fov = initPortrait ? 58 : 54;
      camera.aspect = Math.max(ctx.width, 1) / Math.max(ctx.height, 1);
      camera.updateProjectionMatrix();
      camera.position.set(initPortrait ? 0.44 : 0, 1.54, initPortrait ? 2.02 : 2.25);
      camera.lookAt(initPortrait ? -0.92 : 0, 1.46, initPortrait ? -4.8 : -6.5);

      // Activate Spatial Audio scene ambience layer (plays only if user enabled audio!)
      SpatialAudio.setTrainAmbienceActive(true);

      // Expose non-invasive Web QA inspector for multi-chapter visual & spatial verification
      if (typeof window !== 'undefined') {
        window.__CAMPUSLINE_TRAIN_DEBUG__ = {
          setJourneyDist: (d: number) => {
            journeyDist = ((d % ALPINE_ROUTE_LENGTH) + ALPINE_ROUTE_LENGTH) % ALPINE_ROUTE_LENGTH;
          },
          setSnowAccumulation: (v: number) => {
            snowAccumOverride = Math.max(0.1, Math.min(1.0, v));
          },
          getState: () => ({
            journeyDist: Number(journeyDist.toFixed(2)),
            speedFactor: Number(lastSpeedFactor.toFixed(2)),
            tunnelMix: Number(lastTunnelMix.toFixed(2)),
            snowAccumulation: Number(snowAccumulation.toFixed(2)),
            chapter: classifyChapter(journeyDist),
            placementStats: alpineWorld?.placementStats ?? null,
          }),
        };
      }
    },

    update(dt: number, elapsed: number, ctx: Scene3DContext) {
      const state = sharedRef.current;

      if (atmo) {
        atmo.uTime.value = elapsed;
      }

      // 1. Forum visibility-coded interior accent light
      const visMode: ForumLightingMode = state.forumVisibility || 'public';
      if (visMode !== lastVisMode && accentFillLight) {
        lastVisMode = visMode;
        accentFillLight.color.setHex(VIS_COLORS[visMode]);
      }

      // 2. Continuous Scenic Alpine Railway Progression with Realistic Station Deceleration!
      const routeSpeed = ALPINE_ROUTE_LENGTH / ROUND_TRIP_SECONDS; // ~5.33 m/s scenic alpine cruise
      const stationTargetDist = -STATION_CENTER_Z; // 550m
      const nearStation = Math.exp(-Math.pow((journeyDist - stationTargetDist) / 52, 2));
      const nearVillage = Math.exp(-Math.pow((journeyDist - -VILLAGE_CENTER_Z) / 70, 2));
      const speedFactor = 1.0 - 0.56 * nearStation - 0.14 * nearVillage;
      lastSpeedFactor = speedFactor;
      journeyDist = (journeyDist + dt * routeSpeed * speedFactor) % ALPINE_ROUTE_LENGTH;

      // 3. Smooth Mountain Tunnel Transition (840m..960m masks seamless return to 0m!)
      const tunnelStartDist = -TUNNEL_START_Z; // 840m
      let tunnelMix = 0;
      if (journeyDist > tunnelStartDist) {
        const inT = THREE.MathUtils.smoothstep(journeyDist, tunnelStartDist, tunnelStartDist + 26);
        const outT = 1.0 - THREE.MathUtils.smoothstep(journeyDist, ALPINE_ROUTE_LENGTH - 24, ALPINE_ROUTE_LENGTH);
        tunnelMix = inT * outT;
      }
      lastTunnelMix = tunnelMix;
      if (atmo) {
        atmo.uTunnelMix.value = tunnelMix;
      }

      if (tunnelShell) {
        tunnelShell.visible = tunnelMix > 0.02;
        (tunnelShell.material as THREE.MeshStandardMaterial).opacity = tunnelMix * 0.96;
      }

      // Inside alpine tunnel: dim exterior sunlight & warm up carriage tulip sconce lamps!
      if (sunThroughWindow) {
        const baseSun = ctx.isDark ? 0.95 : 2.65;
        sunThroughWindow.intensity = baseSun * (1 - tunnelMix * 0.94);
      }
      if (interiorLight) {
        const baseInt = ctx.isDark ? 15.0 : 8.2;
        interiorLight.intensity = baseInt + tunnelMix * 9.0;
      }
      if (tulipBulbMat) {
        tulipBulbMat.emissiveIntensity = (ctx.isDark ? 2.9 : 1.25) + tunnelMix * 1.45;
      }
      for (const h of tulipHalos) {
        (h.material as THREE.SpriteMaterial).opacity = (ctx.isDark ? 0.48 : 0.18) + tunnelMix * 0.35;
      }

      // 4. Multi-Layer Parallax World Advancement (Faster foreground, intermediate ridges, majestic slow Alps!)
      if (alpineWorld) {
        alpineWorld.routeWorldGroup.position.z = journeyDist;
        // Distance-cull 180m forest Z-chunks beyond 265m ahead or 24m behind carriage (cuts active tris by ~60%!)
        for (const chunk of alpineWorld.forestChunks) {
          chunk.group.visible = chunk.zMax + journeyDist > -265 && chunk.zMin + journeyDist < 24;
        }
        // Mid & far mountain ranges track smoothly and reset imperceptibly inside the dark tunnel!
        const loopFrac = journeyDist > ALPINE_ROUTE_LENGTH - 20 ? 0 : journeyDist;
        alpineWorld.midParallaxGroup.position.z = loopFrac * 0.36;
        alpineWorld.farParallaxGroup.position.z = loopFrac * 0.13;

        // Animate curling village & station chimney smoke plumes
        for (const sm of alpineWorld.chimneySmoke) {
          sm.age += dt;
          if (sm.age >= sm.life) sm.age -= sm.life;
          const t = sm.age / sm.life;
          sm.sprite.position.set(
            sm.origin.x + sm.driftX * sm.age + Math.sin(elapsed * 1.4 + t * 4.0) * 0.35 * t,
            sm.origin.y + sm.age * 1.15,
            sm.origin.z + sm.driftZ * sm.age
          );
          const sc = 0.75 + t * 2.65;
          sm.sprite.scale.set(sc, sc, 1);
          (sm.sprite.material as THREE.SpriteMaterial).opacity = Math.sin(t * Math.PI) * (ctx.isDark ? 0.24 : 0.34);
        }
      }

      // 5. Dynamic Exterior Window Snow Accumulation, Melting & Sliding State (§11)
      if (snowAccumOverride !== null) {
        snowAccumulation = snowAccumOverride;
      } else {
        // Gradually accumulates in open snowy alpine valleys (0.48..0.82), gently melts back inside warm tunnels!
        const targetAccum = tunnelMix > 0.3 ? 0.32 : 0.56 + 0.22 * (0.5 + 0.5 * Math.sin(elapsed * 0.08));
        snowAccumulation += (targetAccum - snowAccumulation) * Math.min(1, dt * 0.18);
      }
      for (const wu of windowWeatherUniforms) {
        wu.uAccumulation.value = snowAccumulation;
        wu.uTrainSpeed.value = speedFactor;
      }

      // 6. Animate 3-Layer Crystalline Snowfall Strictly Outside Carriage (|x| >= 1.98!)
      for (let li = 0; li < snowLayers.length; li++) {
        const layer = snowLayers[li];
        layer.points.visible = tunnelMix < 0.5;
        if (!layer.points.visible) continue;
        (layer.points.material as THREE.PointsMaterial).opacity =
          layer.baseOpacity * (ctx.isDark ? 0.86 : 1.0) * (1 - tunnelMix * 1.85);
        const attr = layer.points.geometry.getAttribute('position') as THREE.BufferAttribute;
        const arr = attr.array as Float32Array;
        for (let i = 0; i < arr.length; i += 3) {
          const idx = i / 3;
          arr[i + 1] -= dt * (layer.fallSpeed + (idx % 5) * 0.09);
          arr[i + 2] += dt * (layer.forwardSpeed * (0.45 + 0.55 * speedFactor));
          arr[i] += Math.sin(elapsed * (1.5 + li * 0.3) + idx * 0.43) * dt * layer.windAmp;
          // Enforce strict exterior corridor so snowflakes NEVER pass inside the carriage glass!
          if (Math.abs(arr[i]) < layer.minAbsX) {
            arr[i] = (arr[i] < 0 ? -1 : 1) * layer.minAbsX;
          }
          if (arr[i + 1] < layer.minY || arr[i + 2] > layer.maxZ) {
            const side = idx % 2 === 0 ? -1 : 1;
            arr[i] = side * (layer.minAbsX + Math.random() * (layer.maxAbsX - layer.minAbsX));
            arr[i + 1] = layer.maxY - Math.random() * 1.5;
            arr[i + 2] = layer.minZ + Math.random() * ((layer.maxZ - layer.minZ) * 0.55);
          }
        }
        attr.needsUpdate = true;
      }

      // 7. Gentle Railway Bogie Sway, Overhead Leather Straps & Seated Commuters
      const sway = (Math.sin(elapsed * 2.15) * 0.065 + Math.sin(elapsed * 5.2) * 0.015) * (0.45 + 0.55 * speedFactor);
      for (let i = 0; i < grabHandles.length; i++) {
        grabHandles[i].rotation.z = sway + Math.sin(elapsed * 2.6 + i * 0.7) * 0.024;
      }
      for (const m of seatMixers) m.update(dt);
      for (let i = 0; i < seatedRoots.length; i++) {
        seatedRoots[i].rotation.y = (i === 0 ? 0.32 : -0.35) + Math.sin(elapsed * 0.55 + i * 2.1) * 0.08;
      }

      // Subtle cabin vibration + <= 4 deg gyro parallax
      const isPortrait = ctx.width / Math.max(ctx.height, 1) < 0.85;
      const desiredFov = isPortrait ? 58 : 54;
      if (ctx.camera.fov !== desiredFov) {
        ctx.camera.fov = desiredFov;
        ctx.camera.updateProjectionMatrix();
      }
      ctx.camera.position.set(
        (isPortrait ? 0.44 : 0) + Math.sin(elapsed * 1.8) * 0.013 * speedFactor + ctx.gyroTilt.x * 0.14,
        1.54 + Math.sin(elapsed * 4.4) * 0.005 * speedFactor + ctx.gyroTilt.y * 0.08,
        isPortrait ? 2.02 : 2.25
      );
      ctx.camera.lookAt(
        (isPortrait ? -0.92 : 0) + ctx.gyroTilt.x * 0.22,
        1.46 + ctx.gyroTilt.y * 0.12,
        isPortrait ? -4.8 : -6.5
      );
      ctx.camera.updateMatrixWorld();

      // 8. Sync Camera-Attached 3D AudioListener & Positional Railway/Alpine Soundscape Emitters (§14)!
      SpatialAudio.syncCameraListenerAndTrainAudio(ctx.camera, {
        speedFactor,
        tunnelMix,
        stationRelZ: STATION_CENTER_Z + journeyDist,
        villageRelZ: VILLAGE_CENTER_Z + journeyDist,
        nearWindowSnow: 0.65 + 0.35 * snowAccumulation,
      });

      // 9. Preserved 900ms Cubic Bezier Origami Paper Aeroplane Flight
      if (state.planeLaunchKey !== lastLaunchKey) {
        lastLaunchKey = state.planeLaunchKey;
        planeTime = 0;
      }
      if (planeGroup && planeWingL && planeWingR && planeTime >= 0) {
        planeTime += dt;
        const u = planeTime / PLANE_DURATION;
        if (u >= 1) {
          planeGroup.visible = false;
          planeTime = -1;
        } else {
          planeGroup.visible = true;
          const foldAngle = (1 - THREE.MathUtils.smoothstep(u, 0, 0.18)) * 0.85;
          planeWingL.rotation.z = -foldAngle;
          planeWingR.rotation.z = foldAngle;

          const omt = 1 - u;
          const x = 3 * omt * omt * u * 0.35 + 3 * omt * u * u * -1.35 + u * u * u * -3.85;
          const y = omt * omt * omt * 0.88 + 3 * omt * omt * u * 1.56 + 3 * omt * u * u * 1.72 + u * u * u * 1.98;
          const z = omt * omt * omt * 1.38 + 3 * omt * omt * u * -0.1 + 3 * omt * u * u * -1.55 + u * u * u * -4.2;

          planeGroup.position.set(x, y, z);
          planeGroup.rotation.set(
            THREE.MathUtils.lerp(0.24, -0.08, u),
            THREE.MathUtils.lerp(0.18, 0.82, u),
            THREE.MathUtils.lerp(0.0, 0.52, Math.sin(u * Math.PI))
          );
          const sc = u < 0.72 ? 1.0 : THREE.MathUtils.lerp(1.0, 0.16, (u - 0.72) / 0.28);
          planeGroup.scale.setScalar(sc);
          if (planeTrail) {
            (planeTrail.material as THREE.SpriteMaterial).opacity = Math.sin(u * Math.PI) * 0.75;
          }
        }
      }
    },

    onThemeChange(isDark: boolean, ctx: Scene3DContext) {
      applyTheme(isDark, ctx.renderer, ctx.scene);
    },

    onGraphicsProfileChange(_profile, ctx) {
      if (sunThroughWindow) {
        const allow = Boolean(ctx.profileConfig.enableRealtimeShadows && ctx.renderer.shadowMap.enabled);
        sunThroughWindow.castShadow = allow;
        if (allow) {
          sunThroughWindow.shadow.mapSize.set(ctx.profileConfig.shadowMapSize, ctx.profileConfig.shadowMapSize);
          sunThroughWindow.shadow.radius = ctx.profileConfig.shadowPcfRadius;
          sunThroughWindow.shadow.map?.dispose();
          sunThroughWindow.shadow.map = null;
        }
      }
    },

    dispose() {
      SpatialAudio.setTrainAmbienceActive(false);
      if (typeof window !== 'undefined' && window.__CAMPUSLINE_TRAIN_DEBUG__) {
        delete window.__CAMPUSLINE_TRAIN_DEBUG__;
      }
      envHandle?.dispose();
      if (rootGroup) disposeObject3D(rootGroup);
      grabHandles.length = 0;
      seatMixers.length = 0;
      seatedRoots.length = 0;
      tulipHalos.length = 0;
      snowLayers.length = 0;
      windowWeatherUniforms.length = 0;
      alpineWorld = null;
    },
  };
}
