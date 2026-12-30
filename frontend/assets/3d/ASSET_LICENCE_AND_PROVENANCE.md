# CampusLine 3D Asset Licence & Provenance Registry

All 3D models, rigs, animations, offline HDRI PMREM environment atlases, and procedural PBR texture maps in CampusLine are **100% original works** authored specifically for CampusLine using **Blender 4.0.2 (GPL-3.0)** and procedural TypeScript/Node generators. No copyrighted film assets, Hogwarts branding, or unlicensed third-party meshes are used anywhere.

## 1. Original Blender-Authored `.blend` & `.glb` Assets (`mobile/assets/3d/models/`)

| Asset | Source Script / `.blend` | Description & Materials | Licence |
|---|---|---|---|
| `train_locomotive.glb` | `build_all_assets.py` → `source/train_locomotive.blend` | Original 4-6-0 deep-green British vintage express steam locomotive: cylindrical boiler with brass rivet bands, matte-soot smokebox & tall chimney, brass steam dome/whistle/bell, cab with glowing firebox hearth, crimson buffer beam, buffers, headlamp, spoked driving wheels, pistons, connecting rods, and heaped anthracite coal tender. | Original CampusLine Asset (MIT / Project Licence) |
| `london_eye_capsule.glb` | `build_all_assets.py` → `source/london_eye_capsule.blend` | Glass observation capsule with elliptical shell, structural metal ribs, stabilizer cradle, teak interior floor deck, central bench, and warm ceiling light bar (clean interior for rigged campus characters). | Original CampusLine Asset |
| `attendant.glb` | `build_all_assets.py` + `human_rig_lib.py` → `source/attendant.blend` | Original rigged human railway ticket office attendant (`Idle` + `ReachTearHandOver` skeletal clips) with tailored uniform, brass accents, and warm skin materials enhanced at runtime with selective SSS. | Original CampusLine Asset |
| `parachutist.glb` | `build_all_assets.py` + `human_rig_lib.py` → `source/parachutist.blend` | Original rigged human parachutist with articulated 10-cell canopy and 12 skinned suspension lines (`Jump`, `Deploy`, `Descend`, `Land` skeletal clips). | Original CampusLine Asset |
| `passenger.glb` | `build_all_assets.py` + `human_rig_lib.py` → `source/passenger.blend` | Original rigged commuter character (`Walk`, `WaitIdle`, `Seated` skeletal clips) instantiated with varied coat liveries across platform & carriage. | Original CampusLine Asset |
| `pod_student_hoodie.glb` | `build_pod_characters.py` + `human_rig_lib.py` → `source/pod_student_hoodie.blend` | Original rigged campus student in cobalt hoodie, dark joggers, white sneakers, spiky-fade hair, and campus backpack (`StandingGaze` clip) for Ferris Wheel pods. | Original CampusLine Asset |
| `pod_student_kurta.glb` | `build_pod_characters.py` + `human_rig_lib.py` → `source/pod_student_kurta.blend` | Original rigged campus student in teal kurta, saffron dupatta scarf, indigo denim, and long wavy hair (`SeatedPod` clip) seated on pod bench. | Original CampusLine Asset |
| `pod_student_jacket.glb` | `build_pod_characters.py` + `human_rig_lib.py` → `source/pod_student_jacket.blend` | Original rigged campus student in maroon varsity bomber jacket, chinos, neck headphones, and curly Afro hair (`StandingLean` clip) for Ferris Wheel pods. | Original CampusLine Asset |
| `pod_student_cardigan.glb` | `build_pod_characters.py` + `human_rig_lib.py` → `source/pod_student_cardigan.blend` | Original rigged campus student in mustard knit cardigan, spectacles, canvas tote, and high bun (`SeatedPod` clip) seated on pod bench. | Original CampusLine Asset |
| `pod_student_tee.glb` | `build_pod_characters.py` + `human_rig_lib.py` → `source/pod_student_tee.blend` | Original rigged campus student in olive overshirt over white tee, cargo trousers, vintage camera sling, and parted medium hair (`StandingPhoto` clip) for Ferris Wheel pods. | Original CampusLine Asset |

## 2. Offline GGX-Prefiltered HDRI PMREM CubeUV Atlases (`mobile/assets/3d/hdri/`)

Generated offline at build time via `mobile/scripts/generate_hdri_pmrem.mjs` (336×256 RGBA8 `maxMip=6`, 64×64 mirror faces + 32×32 satin faces + 7×16×16 rough/diffuse tiles — zero runtime `PMREMGenerator` / `HalfFloatType` / `EXT_color_buffer_float` on mobile):
- `morning_pmrem.cub` — Crisp London morning blue sky, 16° morning sun, peach horizon, soft clouds.
- `afternoon_pmrem.cub` — Golden afternoon sun & luminous sky reflections.
- `dusk_pmrem.cub` — Amber-rose-violet London sunset transition.
- `night_pmrem.cub` — Deep midnight-indigo `#0B1230` zenith with golden London architectural skyline & Thames reflections.

## 3. Procedural PBR Maps & Shaders (`mobile/src/graphics3d/`)
- `materials.ts`: 100% original procedural RGBA8 normal, roughness, metalness, baked corner AO, contact shadow, Victorian red-brick, limestone, glass tower, warehouse, asphalt road, puddle roughness, heritage carpet, tufted velvet, steam puff, and sakura petal textures.
- `shaders.ts` & `postProcess.ts`: Original GLSL ES 3.00 / WebGL2 shaders for Schlick Fresnel, selective skin SSS, Thames planar water reflections & caustics, and RGBA8-safe combined cinematic post-processing.
