import * as THREE from 'three';
import { getAdditiveGlowTexture } from './materials';

/**
 * Shared OpenGL ES 3.0 (iOS Metal / expo-gl) & WebGL2 Safe Shaders and PBR Enhancers:
 * 1. `applyFresnelRimEnhancement` — Linear-space Schlick Fresnel rim highlights (glass capsules,
 *    champagne-gold Ferris wheel rim, train glass, brass fittings) injected right before ACES Filmic.
 * 2. `applySkinSubsurfaceEnhancement` — Physically inspired wrap-diffuse + warm red-amber subsurface
 *    scattering for human skin (faces, ears, hands) on attendant, parachutist, and commuters.
 * 3. `createCinematicThamesWater` — Animated river water with multi-octave ripples, wave-distorted
 *    planar reflections of the glowing golden London Eye + Big Ben + bridge lights + skyline,
 *    subtle water caustics/glint patterns, Fresnel grazing reflectivity, and smooth Day/Night blend.
 * 4. `createBloomHaloSprite` — Zero-FBO selective additive bloom halos for golden lights & sun glow.
 */

export interface FresnelUniformHandle {
  uFresnelColor: { value: THREE.Color };
  uFresnelIntensity: { value: number };
  uFresnelPower: { value: number };
}

/**
 * Injects physically inspired Schlick Fresnel rim brilliance into any MeshStandardMaterial /
 * MeshPhysicalMaterial in linear HDR light space (prior to ACES Filmic tone mapping).
 * 100% OpenGL ES 3.0 & WebGL2 compatible.
 */
export function applyFresnelRimEnhancement(
  material: THREE.MeshStandardMaterial,
  opts: {
    color: number | string;
    intensity: number;
    power?: number;
    cacheKey?: string;
  }
): FresnelUniformHandle {
  const handle: FresnelUniformHandle = {
    uFresnelColor: { value: new THREE.Color(opts.color) },
    uFresnelIntensity: { value: opts.intensity },
    uFresnelPower: { value: opts.power ?? 2.6 },
  };

  const tag = opts.cacheKey || 'cl_fresnel_v1';
  const prevCompile = material.onBeforeCompile;
  material.customProgramCacheKey = () => tag;
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer);
    shader.uniforms.uFresnelColor = handle.uFresnelColor;
    shader.uniforms.uFresnelIntensity = handle.uFresnelIntensity;
    shader.uniforms.uFresnelPower = handle.uFresnelPower;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uFresnelColor;
uniform float uFresnelIntensity;
uniform float uFresnelPower;`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
float clNdotV = clamp( abs( dot( normalize( geometryNormal ), normalize( geometryViewDir ) ) ), 0.0, 1.0 );
float clFresnel = pow( 1.0 - clNdotV, uFresnelPower );
reflectedLight.indirectSpecular += uFresnelColor * ( clFresnel * uFresnelIntensity );`
      );
  };
  material.needsUpdate = true;
  return handle;
}

/**
 * Injects lightweight warm Subsurface Scattering (SSS) wrap-diffuse + red-amber translucency
 * into human skin materials (face, ears, hands) so characters look natural under warm station lighting
 * instead of plastic. Never applied to metals, uniforms, or buildings.
 */
export function applySkinSubsurfaceEnhancement(
  material: THREE.MeshStandardMaterial,
  opts?: {
    scatterColor?: number;
    strength?: number;
    rimWarmth?: number;
  }
): void {
  const uSssColor = { value: new THREE.Color(opts?.scatterColor ?? 0xe86b4a) };
  const uSssStrength = { value: opts?.strength ?? 0.34 };
  const uSssRim = { value: opts?.rimWarmth ?? 0.24 };

  const prevCompile = material.onBeforeCompile;
  material.customProgramCacheKey = () => 'cl_skin_sss_v1';
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer);
    shader.uniforms.uSssColor = uSssColor;
    shader.uniforms.uSssStrength = uSssStrength;
    shader.uniforms.uSssRim = uSssRim;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uSssColor;
uniform float uSssStrength;
uniform float uSssRim;`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
vec3 clSkinN = normalize( geometryNormal );
vec3 clSkinV = normalize( geometryViewDir );
float clSkinGrazing = pow( 1.0 - clamp( abs( dot( clSkinN, clSkinV ) ), 0.0, 1.0 ), 2.2 );
float clLightLuma = dot( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse, vec3( 0.299, 0.587, 0.114 ) );
float clWrapTerminator = smoothstep( 0.02, 0.55, clLightLuma ) * ( 1.0 - smoothstep( 0.45, 1.15, clLightLuma ) );
reflectedLight.directDiffuse += uSssColor * diffuseColor.rgb * ( clWrapTerminator * uSssStrength + clSkinGrazing * uSssRim );`
      );
  };
  material.roughness = Math.min(0.62, Math.max(0.42, material.roughness || 0.52));
  material.metalness = 0.0;
  material.needsUpdate = true;
}

/**
 * Inspects a cloned Blender character GLB material and automatically applies:
 * - Subsurface scattering ONLY to organic human skin (`Mat_Skin` or warm skin-tone materials).
 * - Crisp Fresnel rim reflections to glass/visor/brass accent materials.
 * - Balanced roughness/metalness for fabric uniforms and leather shoes.
 */
export function enhanceGlbCharacterMaterial(
  mat: THREE.MeshStandardMaterial,
  meshName: string,
  opts?: { isDark?: boolean }
): void {
  const matName = (mat.name || '').toLowerCase();
  const objName = (meshName || '').toLowerCase();
  const key = `${matName} ${objName}`;

  // Detect skin strictly by Blender material name or warm skin hue (never metals or fabrics!)
  const isSkinName = /skin|face|head|hand|ear|neck/.test(key) && !/hat|cap|hair|glasses|glove|suit|coat/.test(key);
  const hsl = { h: 0, s: 0, l: 0 };
  mat.color.getHSL(hsl);
  const isWarmSkinColor =
    mat.metalness < 0.08 &&
    hsl.h >= 0.02 &&
    hsl.h <= 0.11 &&
    hsl.s >= 0.22 &&
    hsl.s <= 0.72 &&
    hsl.l >= 0.32 &&
    hsl.l <= 0.80;

  if (isSkinName || isWarmSkinColor) {
    applySkinSubsurfaceEnhancement(mat, {
      scatterColor: 0xe66a48,
      strength: 0.36,
      rimWarmth: 0.24,
    });
    return;
  }

  // Polished brass buttons / gold trim / badge accents
  if (/brass|gold|buckle|badge|trim/.test(key) || (mat.metalness > 0.65 && hsl.h >= 0.08 && hsl.h <= 0.16)) {
    mat.metalness = Math.max(mat.metalness, 0.88);
    mat.roughness = Math.min(mat.roughness, 0.24);
    mat.envMapIntensity = 1.45;
    applyFresnelRimEnhancement(mat, {
      color: 0xffd580,
      intensity: opts?.isDark ? 0.42 : 0.24,
      power: 2.5,
      cacheKey: 'cl_fresnel_brass',
    });
    return;
  }

  // Fabric uniforms / clothing / canopy cloth — soft matte realism, never plastic
  if (/cloth|uniform|jacket|vest|shirt|pants|trouser|canopy|fabric/.test(key)) {
    mat.metalness = 0.0;
    mat.roughness = Math.max(mat.roughness, 0.68);
  }
}

/**
 * Enhances Blender `london_eye_capsule.glb` materials for physical curved glass Fresnel reflections,
 * warm champagne-gold aluminum ribs, and glowing amber capsule interiors in Night Mode.
 */
export function enhanceLondonEyeCapsuleMaterial(
  mat: THREE.MeshStandardMaterial,
  meshName: string,
  isDark: boolean,
  fresnelHandles: FresnelUniformHandle[],
  interiorGlowMats: THREE.MeshStandardMaterial[]
): void {
  const key = `${(mat.name || '').toLowerCase()} ${(meshName || '').toLowerCase()}`;

  if (mat.transparent || /glass|window|dome|shell/.test(key)) {
    mat.transparent = true;
    mat.opacity = isDark ? 0.48 : 0.42;
    mat.roughness = 0.07;
    mat.metalness = 0.16;
    mat.envMapIntensity = 1.75;
    mat.color.setHex(isDark ? 0xffe4b5 : 0xd8f0ff);
    const h = applyFresnelRimEnhancement(mat, {
      color: isDark ? 0xfcd34d : 0xe0f2fe,
      intensity: isDark ? 1.15 : 0.85,
      power: 2.3,
      cacheKey: 'cl_fresnel_capsule_glass',
    });
    fresnelHandles.push(h);
  } else if (/frame|ring|rib|steel|metal|cradle|mount/.test(key) || mat.metalness > 0.35) {
    // Warm champagne-gold structural capsule frame matching the golden London Eye wheel!
    mat.color.setHex(0xf0d6a4);
    mat.metalness = 0.84;
    mat.roughness = 0.24;
    mat.envMapIntensity = 1.5;
    const h = applyFresnelRimEnhancement(mat, {
      color: isDark ? 0xfbbf24 : 0xfff0c2,
      intensity: isDark ? 0.55 : 0.28,
      power: 2.8,
      cacheKey: 'cl_fresnel_capsule_gold',
    });
    fresnelHandles.push(h);
  } else if (/interior|bench|floor|light|cabin|seat/.test(key)) {
    mat.emissive.setHex(0xf59e0b);
    mat.emissiveIntensity = isDark ? 0.95 : 0.08;
    interiorGlowMats.push(mat);
  }
}

export interface CinematicThamesWaterHandle {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  update: (elapsed: number, nightMix: number, wheelCenterX: number, wheelCenterZ: number) => void;
}

/**
 * Cinematic Thames River Water Shader with:
 * - Multi-octave animated ripples & wind micro-waves
 * - Wave-distorted planar mirror reflections of the golden London Eye wheel, Big Ben tower,
 *   Westminster Bridge streetlamps, and warm golden city skyline
 * - Subtle animated water caustics / micro-glint shimmer across wave crests
 * - Angle-dependent Fresnel reflectivity & smooth Day/Night interpolation (`uNightMix` 0..1)
 *
 * Single ultra-fast OpenGL ES 3.0 draw call — zero FBO reflection crashes on iOS expo-gl!
 */
export function createCinematicThamesWater(opts: {
  width: number;
  depth: number;
  y?: number;
  z?: number;
  isDark: boolean;
  wheelX?: number;
  wheelZ?: number;
  bigBenX?: number;
  bigBenZ?: number;
  bridgeZ?: number;
}): CinematicThamesWaterHandle {
  const uniforms = {
    uTime: { value: 0 },
    uNightMix: { value: opts.isDark ? 1.0 : 0.0 },
    uWheelPos: { value: new THREE.Vector2(opts.wheelX ?? -4.2, opts.wheelZ ?? -2.0) },
    uBigBenPos: { value: new THREE.Vector2(opts.bigBenX ?? -7.5, opts.bigBenZ ?? -46.0) },
    uBridgeZ: { value: opts.bridgeZ ?? -18.0 },
      uFogColorDay: { value: new THREE.Color(0xc6dff2) },
      uFogColorNight: { value: new THREE.Color(0x0c193c) },
    };

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uNightMix;
      uniform vec2 uWheelPos;
      uniform vec2 uBigBenPos;
      uniform float uBridgeZ;
      uniform vec3 uFogColorDay;
      uniform vec3 uFogColorNight;

      varying vec3 vWorldPos;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float waveHeight(vec2 p, float t) {
        float w = 0.0;
        w += sin(p.x * 0.55 + p.y * 0.28 + t * 1.15) * 0.28;
        w += cos(p.x * 0.34 - p.y * 0.72 + t * 0.92) * 0.24;
        w += sin(p.x * 1.45 - p.y * 1.15 - t * 1.75) * 0.12;
        w += (noise2(p * 0.42 + vec2(t * 0.28, -t * 0.16)) - 0.5) * 0.35;
        w += (noise2(p * 1.35 + vec2(-t * 0.38, t * 0.26)) - 0.5) * 0.16;
        return w;
      }

      void main() {
        vec2 p = vWorldPos.xz;
        float eps = 0.18;
        float h0 = waveHeight(p, uTime);
        float hx = waveHeight(p + vec2(eps, 0.0), uTime);
        float hz = waveHeight(p + vec2(0.0, eps), uTime);
        vec3 N = normalize(vec3((h0 - hx) * 1.25, 1.0, (h0 - hz) * 1.25));

        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 R = reflect(-V, N);
        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = mix(0.08, 0.94, pow(1.0 - NdotV, 3.6));

        // 1. Deep Thames base water absorption in LINEAR space (rich teal by day, deep midnight-navy at night)
        vec3 deepDay = vec3(0.015, 0.095, 0.22);
        vec3 shallowDay = vec3(0.045, 0.21, 0.36);
        vec3 deepNight = vec3(0.003, 0.009, 0.032);
        vec3 shallowNight = vec3(0.008, 0.020, 0.058);
        vec3 baseWater = mix(
          mix(deepDay, shallowDay, clamp(h0 * 0.5 + 0.5, 0.0, 1.0)),
          mix(deepNight, shallowNight, clamp(h0 * 0.5 + 0.5, 0.0, 1.0)),
          uNightMix
        );

        // 2. Sky reflection along perturbed reflection vector R (linear radiance)
        float ry = clamp(R.y, 0.0, 1.0);
        vec3 skyRefDay = mix(vec3(0.85, 0.65, 0.36), vec3(0.08, 0.30, 0.72), smoothstep(0.0, 0.48, ry));
        vec3 skyRefNight = mix(vec3(0.065, 0.035, 0.055), vec3(0.005, 0.015, 0.052), smoothstep(0.0, 0.45, ry));
        vec3 skyRef = mix(skyRefDay, skyRefNight, uNightMix);

        // 3. Wave-distorted Planar Reflections of Golden London Eye, Big Ben, Bridge & Skyline
        vec2 distP = p + N.xz * 3.4;

        // Golden London Eye circular reflection shimmer stretched toward the viewer across the Thames
        float eyeDx = (distP.x - uWheelPos.x) / 12.2;
        float eyeDz = (distP.y - (uWheelPos.y - 3.5)) / 18.0;
        float eyeRing = exp(-pow(abs(length(vec2(eyeDx, eyeDz * 0.65)) - 0.78) * 5.2, 2.0));
        float eyeFill = exp(-pow(eyeDx * 1.15, 2.0)) * smoothstep(-32.0, 2.0, distP.y) * smoothstep(10.0, -4.0, distP.y);
        float eyeShimmer = (0.52 + 0.48 * sin(distP.y * 2.6 + N.x * 10.0 + uTime * 2.2));
        vec3 eyeGold = mix(vec3(0.88, 0.72, 0.40), vec3(1.0, 0.58, 0.12), uNightMix);
        vec3 eyeReflect = eyeGold * (eyeRing * 0.58 + eyeFill * 0.34) * eyeShimmer * mix(0.28, 1.05, uNightMix);

        // Westminster Bridge arch & golden streetlamp reflections
        float bridgeBand = exp(-pow((distP.y - uBridgeZ) / 6.5, 2.0));
        float lampX = abs(fract((distP.x - 6.0) / 12.0 + 0.5) - 0.5) * 12.0;
        float bridgeLampRef = exp(-pow(lampX / 1.15, 2.0)) * bridgeBand * (0.65 + 0.35 * sin(distP.y * 4.5 + uTime * 3.0));
        vec3 bridgeReflect = vec3(1.0, 0.55, 0.10) * bridgeLampRef * mix(0.06, 0.95, uNightMix);

        // Big Ben golden clock column reflection + warm skyline vertical light ribbons
        float benRef = exp(-pow((distP.x - uBigBenPos.x) / 2.8, 2.0)) * smoothstep(-54.0, -14.0, distP.y) * smoothstep(4.0, -24.0, distP.y);
        float cityRibbons = noise2(vec2(distP.x * 0.26, 1.7)) * smoothstep(-58.0, -18.0, distP.y) * smoothstep(-2.0, -28.0, distP.y);
        float ribbonSpark = pow(clamp(sin(distP.y * 2.1 + N.z * 9.0 + uTime * 1.6) * 0.5 + 0.5, 0.0, 1.0), 2.0);
        vec3 cityReflect = vec3(1.0, 0.50, 0.08) * (benRef * 0.82 + cityRibbons * 0.44) * (0.45 + 0.55 * ribbonSpark) * mix(0.08, 0.85, uNightMix);

        // 4. Subtle animated water caustics / wave-crest sparkle patterns
        float c1 = noise2(p * 1.85 + vec2(uTime * 0.45, uTime * 0.32));
        float c2 = noise2(p * 2.45 + vec2(-uTime * 0.38, uTime * 0.48));
        float causticNet = pow(clamp(1.0 - abs(c1 - c2) * 3.4, 0.0, 1.0), 3.2);
        vec3 causticTint = mix(vec3(0.32, 0.68, 0.92), vec3(0.95, 0.58, 0.16), uNightMix);
        vec3 caustics = causticTint * causticNet * mix(0.16, 0.10, uNightMix);

        // 5. Crisp directional Sun (Day) / Warm Golden Moon-Glow (Night) specular path
        vec3 lightDir = normalize(mix(vec3(0.48, 0.54, 0.36), vec3(-0.32, 0.42, -0.52), uNightMix));
        vec3 H = normalize(lightDir + V);
        float spec = pow(max(dot(N, H), 0.0), mix(96.0, 64.0, uNightMix));
        vec3 specColor = mix(vec3(1.0, 0.88, 0.58) * 1.15, vec3(1.0, 0.64, 0.22) * 0.95, uNightMix);

        vec3 reflectedTotal = skyRef + eyeReflect + bridgeReflect + cityReflect;
        vec3 color = mix(baseWater + caustics, reflectedTotal, fresnel) + specColor * spec;

        // Soft filmic tone compression matching ACES Filmic look
        color = (color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14);

        // Exponential atmospheric distance fog matching scene.fog seamlessly in linear space
        float camDist = length(cameraPosition - vWorldPos);
        float fogDensity = mix(0.0052, 0.0072, uNightMix);
        float fogFactor = 1.0 - exp(-pow(camDist * fogDensity, 2.0));
        vec3 fogCol = mix(uFogColorDay, uFogColorNight, uNightMix);
        color = mix(color, fogCol, clamp(fogFactor, 0.0, 0.92));

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
        #include <colorspace_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(opts.width, opts.depth, 1, 1), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(0, opts.y ?? 0, opts.z ?? -28);

  return {
    mesh,
    material,
    update(elapsed: number, nightMix: number, wheelCenterX: number, wheelCenterZ: number) {
      uniforms.uTime.value = elapsed;
      uniforms.uNightMix.value = nightMix;
      uniforms.uWheelPos.value.set(wheelCenterX, wheelCenterZ);
    },
  };
}

/**
 * Lightweight zero-FBO selective additive bloom halo sprite.
 * Used around golden London Eye rim bulbs, Big Ben clock faces, bridge lamps,
 * station globe lights, banker's lamp, and Day Mode solar glow.
 */
export function createBloomHaloSprite(opts: {
  color: number | string;
  scale: number;
  opacity?: number;
}): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({
    map: getAdditiveGlowTexture(),
    color: opts.color,
    transparent: true,
    opacity: opts.opacity ?? 0.65,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(opts.scale, opts.scale, 1);
  return sprite;
}
