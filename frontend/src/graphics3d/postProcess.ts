import * as THREE from 'three';
import type { GraphicsProfileConfig } from '../context/GraphicsSettingsContext';
import type { LightingMood } from './types';

/**
 * Combined Full-Screen RGBA8-Safe Cinematic Post-Processing Pipeline.
 * Implements all six required effects in a minimal-pass native-compatible pipeline
 * (ZERO HalfFloatType, ZERO EXT_color_buffer_float — pure GL_RGBA8 UnsignedByteType!):
 *   1. Selective Bloom (quarter-res bright pass + soft radial blur, gold-tinted Night / solar Day)
 *   2. 4-Profile Analytical LUT Colour Grading (Morning, Golden Afternoon, Dusk, Night)
 *   3. Subtle Cinematic Vignette (gentle on navigation views, richer on cinematic transitions)
 *   4. Subtle Animated Film Grain (< 3%, boosted only during transitions/sequences)
 *   5. Edge Anti-Aliasing (hardware MSAA + optional subtle FXAA luminance edge softening)
 *   6. Selective Depth of Field (radial focus softening driven by ctx.dofFocus 0..1 ONLY during
 *      Pod Dive, Ticket Handover, Parachute Landing, and camera flights — never blurs UI text!)
 *
 * Automatically probes WebGL/Expo-GL framebuffer completeness once on init; if a GPU/driver
 * rejects offscreen RGBA8 targets, seamlessly falls back to direct rendering with zero errors.
 */
export class CinematicPostProcessor {
  private renderer: THREE.WebGLRenderer;
  private sceneRT: THREE.WebGLRenderTarget | null = null;
  private bloomRT: THREE.WebGLRenderTarget | null = null;
  private postScene: THREE.Scene;
  private postCamera: THREE.OrthographicCamera;
  private quadMesh: THREE.Mesh;
  private brightMat: THREE.ShaderMaterial;
  private compositeMat: THREE.ShaderMaterial;
  private active = false;
  private width = 1;
  private height = 1;

  constructor(renderer: THREE.WebGLRenderer, width: number, height: number, config: GraphicsProfileConfig) {
    this.renderer = renderer;
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));

    this.postScene = new THREE.Scene();
    this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const quadGeo = new THREE.PlaneGeometry(2, 2);

    // Pass A: Quarter-resolution selective emissive bright-pass + 5-tap pre-blur
    this.brightMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tDiffuse: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / Math.max(1, width), 1 / Math.max(1, height)) },
        uThreshold: { value: 0.78 },
        uWarmBias: { value: 1.0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform vec2 uTexelSize;
        uniform float uThreshold;
        uniform float uWarmBias;
        varying vec2 vUv;

        vec3 extractBright(vec2 uv) {
          vec3 c = texture2D(tDiffuse, uv).rgb;
          float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
          float knee = smoothstep(uThreshold - 0.14, uThreshold + 0.18, luma);
          vec3 tint = mix(vec3(1.0, 0.96, 0.88), vec3(1.0, 0.84, 0.46), uWarmBias);
          return c * knee * tint;
        }

        void main() {
          vec2 o = uTexelSize * 2.2;
          vec3 sum = extractBright(vUv) * 0.36;
          sum += extractBright(vUv + vec2( o.x,  o.y)) * 0.16;
          sum += extractBright(vUv + vec2(-o.x,  o.y)) * 0.16;
          sum += extractBright(vUv + vec2( o.x, -o.y)) * 0.16;
          sum += extractBright(vUv + vec2(-o.x, -o.y)) * 0.16;
          gl_FragColor = vec4(sum, 1.0);
        }
      `,
    });

    // Pass B: Unified Bloom + 4-Mood LUT Grading + FXAA Softening + Selective DoF + Vignette + <3% Grain
    this.compositeMat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tDiffuse: { value: null },
        tBloom: { value: null },
        uTexelSize: { value: new THREE.Vector2(1 / Math.max(1, width), 1 / Math.max(1, height)) },
        uTime: { value: 0 },
        uMoodIndex: { value: 3.0 }, // 0=morning, 1=afternoon, 2=dusk, 3=night
        uBloomStrength: { value: config.bloomStrength },
        uVignetteStrength: { value: config.vignetteStrength },
        uGrainStrength: { value: config.grainStrength },
        uDofFocus: { value: 0.0 },
        uCinematicBoost: { value: 0.0 },
        uFxaaStrength: { value: config.profile === 'ultra' ? 0.65 : 0.45 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform sampler2D tBloom;
        uniform vec2 uTexelSize;
        uniform float uTime;
        uniform float uMoodIndex;
        uniform float uBloomStrength;
        uniform float uVignetteStrength;
        uniform float uGrainStrength;
        uniform float uDofFocus;
        uniform float uCinematicBoost;
        uniform float uFxaaStrength;
        varying vec2 vUv;

        float luma(vec3 c) {
          return dot(c, vec3(0.299, 0.587, 0.114));
        }

        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        // Lightweight FXAA-inspired directional edge anti-aliasing (smooths thin Ferris spokes & railings!)
        vec3 sampleAntiAliased(vec2 uv) {
          vec3 cM = texture2D(tDiffuse, uv).rgb;
          if (uFxaaStrength <= 0.01) return cM;
          vec3 cNW = texture2D(tDiffuse, uv + vec2(-uTexelSize.x, -uTexelSize.y)).rgb;
          vec3 cNE = texture2D(tDiffuse, uv + vec2( uTexelSize.x, -uTexelSize.y)).rgb;
          vec3 cSW = texture2D(tDiffuse, uv + vec2(-uTexelSize.x,  uTexelSize.y)).rgb;
          vec3 cSE = texture2D(tDiffuse, uv + vec2( uTexelSize.x,  uTexelSize.y)).rgb;

          float lM = luma(cM);
          float lNW = luma(cNW), lNE = luma(cNE), lSW = luma(cSW), lSE = luma(cSE);
          float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
          float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
          float contrast = lMax - lMin;
          if (contrast < 0.055) return cM;

          vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), ((lNW + lSW) - (lNE + lSE)));
          float dirMin = max((lNW + lNE + lSW + lSE) * 0.03125, 0.0078125);
          float rcpDir = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirMin);
          dir = clamp(dir * rcpDir, vec2(-3.0), vec2(3.0)) * uTexelSize;

          vec3 rgbA = 0.5 * (
            texture2D(tDiffuse, uv + dir * (1.0 / 3.0 - 0.5)).rgb +
            texture2D(tDiffuse, uv + dir * (2.0 / 3.0 - 0.5)).rgb
          );
          return mix(cM, rgbA, clamp(contrast * 2.2 * uFxaaStrength, 0.0, 0.72));
        }

        // Analytical 4-Mood Cinematic LUT Colour Grading (preserves champagne gold & crisp morning blue!)
        vec3 applyMoodLut(vec3 c, float mood) {
          float y = luma(c);
          vec3 shadowLift;
          vec3 highlightTint;
          float sat;
          float contrast;

          if (mood < 0.5) {
            // MORNING: crisp sky blues, warm peach highlights, stronger architectural contrast (NO washed-out white!)
            shadowLift = vec3(-0.014, -0.006, 0.012);
            highlightTint = vec3(1.03, 0.99, 0.94);
            sat = 1.12;
            contrast = 1.07;
          } else if (mood < 1.5) {
            // GOLDEN AFTERNOON: warm amber sun highlights, deep teal-blue shadows
            shadowLift = vec3(-0.010, -0.004, 0.010);
            highlightTint = vec3(1.06, 0.98, 0.87);
            sat = 1.14;
            contrast = 1.06;
          } else if (mood < 2.5) {
            // DUSK: rose-amber horizon glow, indigo-violet shadows
            shadowLift = vec3(0.004, -0.008, 0.022);
            highlightTint = vec3(1.08, 0.92, 0.88);
            sat = 1.16;
            contrast = 1.08;
          } else {
            // NIGHT: signature champagne-gold highlights vs deep midnight-navy #0B1230 shadows!
            shadowLift = vec3(-0.008, -0.004, 0.014);
            highlightTint = vec3(1.06, 0.99, 0.88);
            sat = 1.10;
            contrast = 1.06;
          }

          vec3 graded = (c - 0.5) * contrast + 0.5;
          graded = mix(vec3(luma(graded)), graded, sat);
          graded = graded * mix(vec3(1.0), highlightTint, smoothstep(0.35, 0.92, y)) + shadowLift * (1.0 - smoothstep(0.0, 0.45, y));
          return clamp(graded, 0.0, 1.0);
        }

        void main() {
          vec3 base = sampleAntiAliased(vUv);

          // Selective Depth of Field ONLY when uDofFocus > 0 (Pod Dive, Ticket Handover, Landing)
          if (uDofFocus > 0.01) {
            float rad = length((vUv - vec2(0.5, 0.52)) * vec2(1.0, 1.15));
            float coc = smoothstep(0.24, 0.72, rad) * uDofFocus;
            if (coc > 0.01) {
              vec2 blurOff = uTexelSize * (3.2 * coc);
              vec3 blurCol = (
                texture2D(tDiffuse, vUv + vec2( blurOff.x, 0.0)).rgb +
                texture2D(tDiffuse, vUv + vec2(-blurOff.x, 0.0)).rgb +
                texture2D(tDiffuse, vUv + vec2(0.0,  blurOff.y)).rgb +
                texture2D(tDiffuse, vUv + vec2(0.0, -blurOff.y)).rgb +
                texture2D(tDiffuse, vUv + blurOff * 0.7).rgb +
                texture2D(tDiffuse, vUv - blurOff * 0.7).rgb
              ) / 6.0;
              base = mix(base, blurCol, clamp(coc * 0.82, 0.0, 0.82));
            }
          }

          // Selective Bloom composite (soft 5-tap bloom gather for wide golden glow)
          vec2 bo = uTexelSize * 5.0;
          vec3 bloom = texture2D(tBloom, vUv).rgb * 0.40
            + texture2D(tBloom, vUv + vec2( bo.x, 0.0)).rgb * 0.15
            + texture2D(tBloom, vUv + vec2(-bo.x, 0.0)).rgb * 0.15
            + texture2D(tBloom, vUv + vec2(0.0,  bo.y)).rgb * 0.15
            + texture2D(tBloom, vUv + vec2(0.0, -bo.y)).rgb * 0.15;

          vec3 col = base + bloom * (uBloomStrength * 0.55);
          col = applyMoodLut(col, uMoodIndex);

          // Subtle cinematic edge vignette (gentle during navigation, richer during transitions)
          vec2 vPos = (vUv - 0.5) * 2.0;
          float vig = 1.0 - dot(vPos, vPos) * (uVignetteStrength + uCinematicBoost * 0.14);
          col *= clamp(vig, 0.62, 1.0);

          // Subtle film grain (< 3%, mostly during cinematic transitions so text screens stay crisp)
          float grainAmp = min(0.026, uGrainStrength * (0.45 + uCinematicBoost * 0.9));
          float n = (hash12(vUv * 640.0 + fract(uTime * 17.3)) - 0.5) * 2.0;
          col = clamp(col + vec3(n * grainAmp), 0.0, 1.0);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    this.quadMesh = new THREE.Mesh(quadGeo, this.compositeMat);
    this.postScene.add(this.quadMesh);

    if (config.enablePostProcessing) {
      this.initTargets(config);
    }
  }

  private initTargets(config: GraphicsProfileConfig): void {
    try {
      const gl = this.renderer.getContext();
      const opts: THREE.RenderTargetOptions = {
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        stencilBuffer: false,
        generateMipmaps: false,
      };

      const sRT = new THREE.WebGLRenderTarget(this.width, this.height, opts);
      sRT.texture.colorSpace = THREE.SRGBColorSpace;
      const bW = Math.max(1, Math.floor(this.width * 0.25));
      const bH = Math.max(1, Math.floor(this.height * 0.25));
      const bRT = new THREE.WebGLRenderTarget(bW, bH, {
        ...opts,
        depthBuffer: false,
      });

      // Probe completeness on actual GPU (guarantees zero iOS expo-gl incomplete FBO black screens!)
      const prevTarget = this.renderer.getRenderTarget();
      this.renderer.setRenderTarget(sRT);
      const statusA = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      this.renderer.setRenderTarget(bRT);
      const statusB = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      this.renderer.setRenderTarget(prevTarget);

      if (statusA === gl.FRAMEBUFFER_COMPLETE && statusB === gl.FRAMEBUFFER_COMPLETE) {
        this.sceneRT = sRT;
        this.bloomRT = bRT;
        this.active = true;
        this.updateConfig(config);
      } else {
        sRT.dispose();
        bRT.dispose();
        this.active = false;
      }
    } catch {
      this.active = false;
    }
  }

  public isActive(): boolean {
    return this.active && this.sceneRT !== null && this.bloomRT !== null;
  }

  public updateConfig(config: GraphicsProfileConfig): void {
    if (!config.enablePostProcessing) {
      this.active = false;
      return;
    }
    if (!this.sceneRT && config.enablePostProcessing) {
      this.initTargets(config);
    }
    this.compositeMat.uniforms.uBloomStrength.value = config.bloomStrength;
    this.compositeMat.uniforms.uVignetteStrength.value = config.vignetteStrength;
    this.compositeMat.uniforms.uGrainStrength.value = config.grainStrength;
    this.compositeMat.uniforms.uFxaaStrength.value = config.profile === 'ultra' ? 0.65 : 0.45;
  }

  public setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    if (this.sceneRT) this.sceneRT.setSize(w, h);
    if (this.bloomRT) this.bloomRT.setSize(Math.max(1, Math.floor(w * 0.25)), Math.max(1, Math.floor(h * 0.25)));
    this.brightMat.uniforms.uTexelSize.value.set(1 / w, 1 / h);
    this.compositeMat.uniforms.uTexelSize.value.set(1 / w, 1 / h);
  }

  public render(
    scene: THREE.Scene,
    camera: THREE.Camera,
    opts: { elapsed: number; mood: LightingMood; dofFocus: number; cinematicBoost: number }
  ): void {
    if (!this.isActive() || !this.sceneRT || !this.bloomRT) {
      this.renderer.render(scene, camera);
      return;
    }

    const moodIdx =
      opts.mood === 'morning' ? 0.0 : opts.mood === 'afternoon' ? 1.0 : opts.mood === 'dusk' ? 2.0 : 3.0;

    // 1. Render main 3D scene into RGBA8 sceneRT
    this.renderer.setRenderTarget(this.sceneRT);
    this.renderer.render(scene, camera);

    // 2. Selective bright-pass extraction into quarter-res bloomRT
    this.brightMat.uniforms.tDiffuse.value = this.sceneRT.texture;
    this.brightMat.uniforms.uThreshold.value = opts.mood === 'night' ? 0.72 : 0.84;
    this.brightMat.uniforms.uWarmBias.value = opts.mood === 'night' ? 1.0 : opts.mood === 'morning' ? 0.25 : 0.7;
    this.quadMesh.material = this.brightMat;
    this.renderer.setRenderTarget(this.bloomRT);
    this.renderer.render(this.postScene, this.postCamera);

    // 3. Final unified composite to screen (Bloom + 4-Mood LUT + FXAA + Selective DoF + Vignette + Grain)
    this.compositeMat.uniforms.tDiffuse.value = this.sceneRT.texture;
    this.compositeMat.uniforms.tBloom.value = this.bloomRT.texture;
    this.compositeMat.uniforms.uTime.value = opts.elapsed;
    this.compositeMat.uniforms.uMoodIndex.value = moodIdx;
    this.compositeMat.uniforms.uDofFocus.value = opts.dofFocus;
    this.compositeMat.uniforms.uCinematicBoost.value = opts.cinematicBoost;
    this.quadMesh.material = this.compositeMat;
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.postScene, this.postCamera);
  }

  public dispose(): void {
    this.sceneRT?.dispose();
    this.bloomRT?.dispose();
    this.brightMat.dispose();
    this.compositeMat.dispose();
    this.quadMesh.geometry.dispose();
    this.sceneRT = null;
    this.bloomRT = null;
    this.active = false;
  }
}
