import * as THREE from 'three';
import {
  applyFresnelRimEnhancement,
  cloneGlbInstance,
  createCinematicThamesWater,
  createContactShadowMesh,
  createDayNightRig,
  disposeObject3D,
  enhanceGlbCharacterMaterial,
  enhanceLondonEyeCapsuleMaterial,
  ensureUv2,
  getBakedCornerAoTexture,
  getBuildingFacadeTexture,
  getBuildingNormalTexture,
  getConcreteNormalTexture,
  getConcreteRoughnessTexture,
  getPlatformConcreteTexture,
  getSteamPuffTexture,
  getTicketPaperTexture,
  loadGlbAsset,
  type CinematicThamesWaterHandle,
  type DayNightLightRig,
  type FresnelUniformHandle,
  type Scene3DContext,
  type Scene3DController,
} from '../index';

export interface ParachuteSeqCallbacks {
  onPhaseChange?: (phase: 'jump' | 'descend' | 'landed' | 'wallet') => void;
  onSequenceComplete?: () => void;
}

const SEQ_DURATION = 5.45; // Skippable post-server-confirmation sequence with ~2.0s grounded landing hold + smooth fade-out

/**
 * Upgraded 3D Parachutist Booking Confirmation Sequence:
 * 0.0-0.6s: Capsule glass door slides open + shimmering wind streak particles.
 * 0.6-1.4s: Rigged `parachutist.glb` jumps + canopy unfurls with aerodynamic lift.
 * 1.4-2.8s: Follow camera descends smoothly past clouds & skyline with selective cinematic DoF.
 * 2.8-4.8s: Natural touchdown + expanding dust puff ring + ~2.0s grounded pose hold so the landing reads clearly!
 * 4.8-5.45s: Smooth non-abrupt opacity fade-out while confirmation ticket folds & glides to Wallet.
 * CRITICAL: Only triggered after real backend booking/payment confirmation.
 */
export function createParachuteSequenceController(
  callbacks: ParachuteSeqCallbacks
): Scene3DController {
  let lightRig: DayNightLightRig | null = null;
  let rootGroup: THREE.Group | null = null;
  let jumperRoot: THREE.Object3D | null = null;
  let landingShadow: THREE.Mesh | null = null;
  let mixer: THREE.AnimationMixer | null = null;
  let actions: Record<string, THREE.AnimationAction> = {};
  let podDoorMesh: THREE.Mesh | null = null;
  let ticketGroup: THREE.Group | null = null;
  let ticketUpperHalf: THREE.Mesh | null = null;
  let thamesWater: CinematicThamesWaterHandle | null = null;
  let windPoints: THREE.Points | null = null;
  const dustPuffs: { sprite: THREE.Sprite; dirX: number; dirZ: number }[] = [];
  const capsuleFresnelHandles: FresnelUniformHandle[] = [];
  const capsuleInteriorMats: THREE.MeshStandardMaterial[] = [];
  const jumperMaterials: { mat: THREE.MeshStandardMaterial; baseOpacity: number; baseTransparent: boolean }[] = [];

  let seqTime = 0;
  let currentStage: 'none' | 'jump' | 'deploy' | 'descend' | 'land' = 'none';
  let emittedUiPhase = '';
  let finished = false;

  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const camTargetPos = new THREE.Vector3();
  const camTargetLook = new THREE.Vector3();

  const playClip = (name: string, fade = 0.14, loop = false) => {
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

  return {
    async init(ctx: Scene3DContext) {
      const { scene, camera, renderer, isDark, profileConfig } = ctx;
      lightRig = createDayNightRig(scene, renderer, isDark, profileConfig.enableRealtimeShadows, 190, profileConfig);

      rootGroup = new THREE.Group();
      scene.add(rootGroup);

      const cornerAo = getBakedCornerAoTexture();

      // 1. Thames River & Grounded South Bank Landing Plaza
      thamesWater = createCinematicThamesWater({
        width: 220,
        depth: 140,
        y: -0.35,
        z: -35,
        isDark,
        wheelX: -1.4,
        wheelZ: -0.5,
      });
      rootGroup.add(thamesWater.mesh);

      const plazaMat = new THREE.MeshStandardMaterial({
        map: getPlatformConcreteTexture(isDark, 6, 6),
        normalMap: getConcreteNormalTexture(6, 6),
        normalScale: new THREE.Vector2(0.7, 0.7),
        roughnessMap: getConcreteRoughnessTexture(6, 6),
        aoMap: cornerAo,
        aoMapIntensity: 0.45,
        color: isDark ? 0x475569 : 0xddd4c6,
        roughness: 0.82,
      });
      const plaza = new THREE.Mesh(ensureUv2(new THREE.CylinderGeometry(8.5, 9.2, 0.8, 36)), plazaMat);
      plaza.position.set(0, -0.4, 0);
      plaza.receiveShadow = true;
      rootGroup.add(plaza);

      const brassMat = new THREE.MeshStandardMaterial({
        color: 0xe2ad42,
        roughness: 0.24,
        metalness: 0.92,
        envMapIntensity: 1.55,
      });
      const padRing = new THREE.Mesh(new THREE.RingGeometry(2.0, 2.38, 36), brassMat);
      padRing.rotation.x = -Math.PI / 2;
      padRing.position.set(0, 0.02, 0);
      rootGroup.add(padRing);

      landingShadow = createContactShadowMesh(2.6, 2.6, 0.0);
      landingShadow.position.set(0, 0.025, 0);
      rootGroup.add(landingShadow);

      // Touchdown Dust Puff Ring (expands cleanly on landing at 2.8s!)
      dustPuffs.length = 0;
      const dustTex = getSteamPuffTexture();
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2;
        const sp = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: dustTex,
            color: isDark ? 0xd6c7ad : 0xf1e7d6,
            transparent: true,
            opacity: 0,
            depthWrite: false,
          })
        );
        sp.scale.set(0.6, 0.6, 1);
        sp.position.set(0, 0.25, 0);
        sp.visible = false;
        rootGroup.add(sp);
        dustPuffs.push({ sprite: sp, dirX: Math.cos(ang), dirZ: Math.sin(ang) });
      }

      // Wind-streak particles swirling around capsule jump & descent
      const windCount = 48;
      const windPos = new Float32Array(windCount * 3);
      for (let i = 0; i < windCount; i++) {
        windPos[i * 3] = (Math.random() - 0.5) * 10;
        windPos[i * 3 + 1] = Math.random() * 24;
        windPos[i * 3 + 2] = (Math.random() - 0.5) * 8;
      }
      const windGeo = new THREE.BufferGeometry();
      windGeo.setAttribute('position', new THREE.BufferAttribute(windPos, 3));
      windPoints = new THREE.Points(
        windGeo,
        new THREE.PointsMaterial({ color: 0xe0f2fe, size: 0.14, transparent: true, opacity: 0.42, depthWrite: false })
      );
      rootGroup.add(windPoints);

      // Passing mid-air clouds
      const cloudMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x1e2b4d : 0xffffff,
        roughness: 0.95,
        transparent: true,
        opacity: isDark ? 0.35 : 0.78,
      });
      const puffGeo = new THREE.IcosahedronGeometry(1.4, 1);
      for (const [cx, cy, cz] of [
        [-7, 13.5, -5],
        [7.5, 9.5, -4],
        [-5.5, 5.5, -7],
      ]) {
        const cl = new THREE.Mesh(puffGeo, cloudMat);
        cl.position.set(cx, cy, cz);
        cl.scale.set(2.4, 0.8, 1.5);
        rootGroup.add(cl);
      }

      // Surrounding London Skyline
      const facadeMat = new THREE.MeshStandardMaterial({
        map: getBuildingFacadeTexture(isDark, 2, 4),
        normalMap: getBuildingNormalTexture(2, 4),
        normalScale: new THREE.Vector2(0.5, 0.5),
        emissive: new THREE.Color(isDark ? 0xffbe55 : 0x000000),
        emissiveMap: isDark ? getBuildingFacadeTexture(true, 2, 4) : null,
        emissiveIntensity: isDark ? 0.92 : 0.0,
        roughness: 0.56,
      });
      const cityCount = 32;
      const cityInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), facadeMat, cityCount);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < cityCount; i++) {
        const ang = -Math.PI * 0.92 + (i / cityCount) * Math.PI * 0.84;
        const dist = 28 + (i % 4) * 11;
        const h = 8 + ((i * 11) % 18);
        dummy.position.set(Math.cos(ang) * dist, h * 0.5 - 0.3, Math.sin(ang) * dist - 6);
        dummy.scale.set(4.5 + (i % 3) * 1.4, h, 4.5 + ((i + 1) % 3) * 1.2);
        dummy.rotation.set(0, -ang, 0);
        dummy.updateMatrix();
        cityInst.setMatrixAt(i, dummy.matrix);
      }
      rootGroup.add(cityInst);

      // 2. Launch Capsule at y = 21m + Sliding Fresnel Door
      const [capsuleAsset, paraAsset] = await Promise.all([
        loadGlbAsset('london_eye_capsule'),
        loadGlbAsset('parachutist'),
      ]);

      capsuleFresnelHandles.length = 0;
      capsuleInteriorMats.length = 0;
      const { root: launchPod } = cloneGlbInstance(capsuleAsset, {
        cloneMaterials: true,
        onMaterial: (mat, meshName) =>
          enhanceLondonEyeCapsuleMaterial(mat, meshName, isDark, capsuleFresnelHandles, capsuleInteriorMats),
      });
      launchPod.position.set(-1.4, 21.0, -0.5);
      launchPod.scale.setScalar(1.9);
      rootGroup.add(launchPod);

      const doorMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0xffe4b5 : 0xbae6fd,
        roughness: 0.1,
        metalness: 0.28,
        transparent: true,
        opacity: 0.68,
        envMapIntensity: 1.65,
      });
      applyFresnelRimEnhancement(doorMat, {
        color: isDark ? 0xfcd34d : 0xe0f2fe,
        intensity: 0.85,
        power: 2.3,
        cacheKey: 'cl_fresnel_pod_door',
      });
      podDoorMesh = new THREE.Mesh(new THREE.BoxGeometry(1.15, 1.85, 0.08), doorMat);
      podDoorMesh.position.set(-1.4, 20.9, 0.82);
      rootGroup.add(podDoorMesh);

      // 3. Blender-authored Rigged Parachutist with Canopy, Suspension Lines & Skin SSS
      jumperMaterials.length = 0;
      const inst = cloneGlbInstance(paraAsset, {
        castShadow: profileConfig.enableRealtimeShadows && renderer.shadowMap.enabled,
        receiveShadow: false,
        cloneMaterials: true,
        onMaterial: (mat, meshName) => {
          enhanceGlbCharacterMaterial(mat, meshName, { isDark });
          jumperMaterials.push({
            mat,
            baseOpacity: mat.opacity,
            baseTransparent: mat.transparent,
          });
        },
      });
      jumperRoot = inst.root;
      mixer = inst.mixer;
      actions = inst.actions;
      jumperRoot.position.set(-1.1, 20.1, 0.2);
      jumperRoot.scale.setScalar(1.05);
      rootGroup.add(jumperRoot);

      // 4. Folding Confirmation Ticket Sheet
      ticketGroup = new THREE.Group();
      ticketGroup.visible = false;
      const paperMat = new THREE.MeshStandardMaterial({
        map: getTicketPaperTexture(),
        roughness: 0.48,
        metalness: 0.18,
        side: THREE.DoubleSide,
      });
      const lowerHalf = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 0.65), paperMat);
      lowerHalf.position.set(0, -0.325, 0);
      ticketGroup.add(lowerHalf);
      const upperGeo = new THREE.PlaneGeometry(1.9, 0.65);
      upperGeo.translate(0, 0.325, 0);
      ticketUpperHalf = new THREE.Mesh(upperGeo, paperMat);
      ticketGroup.add(ticketUpperHalf);
      ticketGroup.position.set(0, 1.35, 1.6);
      rootGroup.add(ticketGroup);

      camera.position.set(2.4, 21.2, 6.2);
      camera.lookAt(-0.6, 20.4, 0);
    },

    update(dt: number, elapsed: number, ctx: Scene3DContext) {
      const nightMix = lightRig ? lightRig.tick(dt, ctx.renderer) : ctx.isDark ? 1 : 0;
      ctx.mood = lightRig ? lightRig.getMood() : ctx.isDark ? 'night' : 'morning';
      thamesWater?.update(elapsed, nightMix, -1.4, -0.5);
      if (finished) return;

      seqTime += dt;
      mixer?.update(dt);

      // Cinematic DoF & filmic boost during descent & landing
      ctx.cinematicBoost = 0.65;
      ctx.dofFocus = seqTime > 1.2 ? 0.45 : 0.25;

      // Animate rushing upward wind streaks past falling parachutist
      if (windPoints) {
        const pAttr = windPoints.geometry.getAttribute('position') as THREE.BufferAttribute;
        const arr = pAttr.array as Float32Array;
        for (let i = 1; i < arr.length; i += 3) {
          arr[i] += dt * (seqTime < 2.8 ? 9.5 : 1.1);
          if (arr[i] > 24) arr[i] = 0.2;
        }
        pAttr.needsUpdate = true;
      }

      // 0.0-0.6s: Capsule Door Slides Open
      if (podDoorMesh) {
        const doorT = THREE.MathUtils.clamp(seqTime / 0.55, 0, 1);
        podDoorMesh.position.x = -1.4 + THREE.MathUtils.smoothstep(doorT, 0, 1) * 1.45;
      }

      if (seqTime < 0.6) {
        if (currentStage !== 'jump') {
          currentStage = 'jump';
          playClip('Jump', 0.08, false);
        }
        if (emittedUiPhase !== 'jump') {
          emittedUiPhase = 'jump';
          callbacks.onPhaseChange?.('jump');
        }
      } else if (seqTime < 1.4) {
        if (currentStage !== 'deploy') {
          currentStage = 'deploy';
          playClip('Deploy', 0.12, false);
        }
        if (emittedUiPhase !== 'descend') {
          emittedUiPhase = 'descend';
          callbacks.onPhaseChange?.('descend');
        }
      } else if (seqTime < 2.8) {
        if (currentStage !== 'descend') {
          currentStage = 'descend';
          playClip('Descend', 0.14, true);
        }
      } else {
        if (currentStage !== 'land') {
          currentStage = 'land';
          playClip('Land', 0.12, false);
        }
        // Hold grounded landing celebration for ~2.0s (2.8s -> 4.8s) before transitioning to wallet!
        if (seqTime < 4.55 && emittedUiPhase !== 'landed') {
          emittedUiPhase = 'landed';
          callbacks.onPhaseChange?.('landed');
        } else if (seqTime >= 4.55 && emittedUiPhase !== 'wallet') {
          emittedUiPhase = 'wallet';
          callbacks.onPhaseChange?.('wallet');
        }
      }

      // Parachutist descent trajectory, grounded hold (2.8s..4.8s), & smooth opacity fade-out (4.8s..5.42s)
      if (jumperRoot) {
        const dropT = THREE.MathUtils.clamp((seqTime - 0.35) / 2.45, 0, 1);
        const easedDrop = 1 - Math.pow(1 - dropT, 2.25);
        const y = THREE.MathUtils.lerp(20.1, 0.02, easedDrop);
        const swayAmp = Math.sin(dropT * Math.PI) * 1.15;
        const x = THREE.MathUtils.lerp(-1.1, 0.0, dropT) + Math.sin(elapsed * 2.9) * swayAmp;
        const z = THREE.MathUtils.lerp(0.2, 0.0, dropT) + Math.cos(elapsed * 2.2) * (swayAmp * 0.35);

        jumperRoot.position.set(x, y, z);
        jumperRoot.rotation.z = dropT < 0.96 ? Math.cos(elapsed * 2.9) * 0.13 : 0;
        // Subtle settled idle breath & triumphant slight turn during the 2s grounded hold
        const landedSettledTurn = seqTime > 2.8 ? Math.sin((seqTime - 2.8) * 1.1) * 0.08 : 0;
        jumperRoot.rotation.y = Math.sin(elapsed * 1.4) * 0.14 * (1 - dropT) + landedSettledTurn;

        // Smooth fade-out only after the full ~2.0s grounded hold (4.80s -> 5.42s), zero abrupt pop-out!
        const fadeOut = seqTime > 4.80 ? THREE.MathUtils.smoothstep(seqTime, 4.80, 5.42) : 0;
        const visibilityFactor = 1 - fadeOut;
        if (fadeOut > 0) {
          for (let i = 0; i < jumperMaterials.length; i++) {
            const entry = jumperMaterials[i];
            if (!entry.mat.transparent) {
              entry.mat.transparent = true;
              entry.mat.needsUpdate = true;
            }
            entry.mat.opacity = entry.baseOpacity * visibilityFactor;
          }
          jumperRoot.visible = visibilityFactor > 0.015;
        } else {
          jumperRoot.visible = true;
        }

        // Landing dust puff burst at t = 2.75s (lingers softly as jumper settles)
        if (seqTime >= 2.75) {
          const dustT = THREE.MathUtils.clamp((seqTime - 2.75) / 1.15, 0, 1);
          for (const dp of dustPuffs) {
            dp.sprite.visible = dustT < 0.98;
            dp.sprite.position.set(dp.dirX * (0.4 + dustT * 2.4), 0.25 + dustT * 0.65, dp.dirZ * (0.4 + dustT * 2.4));
            const sc = 0.7 + dustT * 1.4;
            dp.sprite.scale.set(sc, sc, 1);
            (dp.sprite.material as THREE.SpriteMaterial).opacity = Math.sin(dustT * Math.PI) * 0.62;
          }
        }

        if (landingShadow) {
          landingShadow.position.x = x;
          landingShadow.position.z = z;
          const proximity = THREE.MathUtils.clamp(1 - y / 12, 0, 1);
          (landingShadow.material as THREE.MeshBasicMaterial).opacity = proximity * 0.62 * visibilityFactor;
          const sScale = THREE.MathUtils.lerp(2.2, 0.92, proximity);
          landingShadow.scale.set(sScale, sScale, 1);
        }

        // Subtle celebratory orbit around the grounded parachutist during the ~2s hold!
        const holdOrbit = seqTime > 2.8 ? Math.sin((seqTime - 2.8) * 0.55) * 0.55 : 0;
        const targetX = x + THREE.MathUtils.lerp(3.2, 0.25, easedDrop) + holdOrbit;
        const targetY = y + THREE.MathUtils.lerp(1.4, 2.0, easedDrop);
        const targetZ = z + THREE.MathUtils.lerp(6.4, 5.2, easedDrop);
        camTargetPos.set(targetX, targetY, targetZ);
        camTargetLook.set(x, y + 1.15, z);
        camPos.lerp(camTargetPos, Math.min(1, dt * 6.5));
        camLook.lerp(camTargetLook, Math.min(1, dt * 7.5));
        ctx.camera.position.copy(camPos);
        ctx.camera.lookAt(camLook);
      }

      // Confirmation Ticket appears near the end of the grounded hold, folds & glides cleanly into Wallet!
      if (ticketGroup && ticketUpperHalf && seqTime >= 4.45) {
        ticketGroup.visible = true;
        const foldT = THREE.MathUtils.clamp((seqTime - 4.45) / 0.45, 0, 1);
        ticketUpperHalf.rotation.x = THREE.MathUtils.smoothstep(foldT, 0, 1) * (Math.PI * 0.92);
        if (seqTime >= 4.85) {
          const slideT = THREE.MathUtils.clamp((seqTime - 4.85) / 0.55, 0, 1);
          ticketGroup.position.set(
            THREE.MathUtils.lerp(0, 1.4, slideT),
            THREE.MathUtils.lerp(1.35, -1.8, slideT),
            THREE.MathUtils.lerp(1.6, 3.6, slideT)
          );
          ticketGroup.scale.setScalar(THREE.MathUtils.lerp(1, 0.35, slideT));
        }
      }

      if (seqTime >= SEQ_DURATION) {
        finished = true;
        callbacks.onSequenceComplete?.();
      }
    },

    onThemeChange(isDark: boolean, ctx: Scene3DContext) {
      lightRig?.updateTheme(isDark, ctx.renderer);
    },

    dispose() {
      lightRig?.dispose();
      if (rootGroup) disposeObject3D(rootGroup);
      capsuleFresnelHandles.length = 0;
      capsuleInteriorMats.length = 0;
      jumperMaterials.length = 0;
      dustPuffs.length = 0;
    },
  };
}
