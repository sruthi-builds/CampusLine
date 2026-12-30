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
| `alpine_mountains.glb` | `build_alpine_world.py` → `source/alpine_mountains.blend` | High-poly sculpted Japanese Alps multi-peak mountain ranges (LOD0 Hero Massif 15.4k tris, LOD1 Mid Ridge 7.6k tris, LOD2 Far Horizon 3.9k tris) + stratified granite crags with baked cavity AO, snow accumulation, and rock strata attributes. | Original CampusLine Asset |
| `alpine_trees.glb` | `build_alpine_world.py` → `source/alpine_trees.blend` | Custom multi-branch Japanese spruce, snow-laden alpine fir, Japanese white pine, mid/far slope LOD conifer, and alpine snow shrub with detailed trunks, branch hierarchy, 3D needle frond clusters, and sculpted snow caps (separated into Bark/Needles/Snow meshes for instancing). | Original CampusLine Asset |
| `alpine_village.glb` | `build_alpine_world.py` → `source/alpine_village.blend` | Coherent Japanese alpine settlement architecture: traditional *minka* house, two-story wooden alpine lodge, mountain roadside shop, contemporary alpine chalet, and snow-capped streetlamp — all with deep stone foundations anchored into sloped terrain. | Original CampusLine Asset |
| `alpine_station.glb` | `build_alpine_world.py` → `source/alpine_station.blend` | Complete operating Japanese alpine railway station kit: main alpine station building, structural steel-and-glass platform shelter, slatted timber bench, illuminated direction signboard, galvanized steel overhead catenary mast with insulators, and 3-aspect railway block signal. | Original CampusLine Asset |

## 2. Offline GGX-Prefiltered HDRI PMREM CubeUV Atlases (`frontend/assets/3d/hdri/`)

Generated offline at build time via `frontend/scripts/generate_hdri_pmrem.mjs` (336×256 RGBA8 `maxMip=6`, 64×64 mirror faces + 32×32 satin faces + 7×16×16 rough/diffuse tiles — zero runtime `PMREMGenerator` / `HalfFloatType` / `EXT_color_buffer_float` on mobile):
- `morning_pmrem.cub` — Crisp morning blue sky, 16° sunrise/morning sun, peach horizon, soft clouds.
- `afternoon_pmrem.cub` — Golden afternoon sun & luminous sky reflections.
- `dusk_pmrem.cub` — Amber-rose-violet sunset transition.
- `night_pmrem.cub` — Deep midnight-indigo `#0B1230` zenith with golden skyline & water reflections.

## 3. Original Synthesized Spatial Audio Assets (`frontend/assets/audio/`)

Synthesized 100% procedurally via `frontend/scripts/generate_alpine_audio.py` (Python/NumPy + FFmpeg, zero copyrighted recordings):
- `train_wheels_rails.mp3` — Steel wheel rolling rumble, flange hum, and double-bogie rail-joint clickety-clack.
- `carriage_vibration.mp3` — Warm mahogany cabin body resonance and gentle timber suspension creaks.
- `alpine_wind_snow.mp3` — Stereo mountain gale gusts past exterior window seals and high-frequency snowfall shimmer.
- `station_ambience.mp3` — Original pentatonic Japanese alpine station bell chime, snow footsteps, and distant crossing chime.
- `mountain_valley_distant.mp3` — Flowing glacial alpine river rush and valley pine wind.
- `passenger_ambience.mp3` — Ultra-subtle warm cabin life, gentle page rustle, and distant teacup clink.

## 4. Procedural PBR Maps & Shaders (`frontend/src/graphics3d/`)
- `materials.ts` & `alpineMaterials.ts`: 100% original procedural RGBA8 normal, roughness, metalness, baked corner AO, contact shadow, alpine granite rock, wind-rippled snow, crystalline ice, dark cedar/alpine wood, galvanized steel, snow-plowed winter asphalt, railway ballast, corrugated *kawara* roof tiles, conifer needles, snow-cleared station platform pavers, alpine station signboard, and 6-pointed crystalline snowflake textures.
- `shaders.ts`, `alpineMaterials.ts` & `postProcess.ts`: Original GLSL ES 3.00 / WebGL2 shaders for Schlick Fresnel, selective skin SSS, Thames planar water, layered alpine rock/snow/scree/ice with golden-hour SSS & sparkle, volumetric valley height fog & Mie sunrise haze, golden-hour winter sunrise sky dome & crepuscular light shafts, frozen glacial alpine river, 8-feature exterior window snow/frost/sliding/melting/streak glass shader, and RGBA8-safe combined cinematic post-processing.
