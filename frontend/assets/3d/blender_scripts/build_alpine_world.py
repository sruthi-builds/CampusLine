"""
CampusLine Japanese Alpine Winter Sunrise Railway — Master Blender 4.0 Asset Generator
Run with:
  blender --background --python frontend/assets/3d/blender_scripts/build_alpine_world.py

Generates 100% original Blender (.blend) source files in frontend/assets/3d/source/
and optimized binary glTF 2.0 (.glb) assets in frontend/assets/3d/models/:
  1. alpine_mountains.glb  (High-poly sculpted multi-peak Japanese Alps ranges LOD0/LOD1/LOD2 + granite crags)
  2. alpine_trees.glb      (Detailed multi-branch Japanese spruce, alpine fir, Japanese pine, LOD conifer, snow shrub)
  3. alpine_village.glb    (Traditional minka, wooden alpine lodge, mountain shop, modern chalet, streetlamp)
  4. alpine_station.glb    (Complete railway station building, platform shelter, bench, signboard, catenary mast, signal)

All models use authentic procedural geometry, clean UVs, vertex attributes (AO / snow / rock strata),
deep terrain-anchoring foundations (zero floating structures), and strict material separation for
high-performance Three.js InstancedMesh rendering on Desktop Web, Mobile Web, iOS, and Android.
"""

import math
import os
import random
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ASSETS_ROOT = os.path.dirname(SCRIPT_DIR)
SRC_DIR = os.path.join(ASSETS_ROOT, "source")
MODEL_DIR = os.path.join(ASSETS_ROOT, "models")
os.makedirs(SRC_DIR, exist_ok=True)
os.makedirs(MODEL_DIR, exist_ok=True)


# =============================================================================
# SHARED BLENDER & PROCEDURAL NOISE UTILITIES
# =============================================================================

def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(
    name: str,
    color: tuple,
    roughness: float = 0.72,
    metallic: float = 0.0,
    emission: tuple | None = None,
    emission_strength: float = 0.0,
    alpha: float = 1.0,
):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (color[0], color[1], color[2], 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if emission is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = (emission[0], emission[1], emission[2], 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if alpha < 0.999:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND"
    return mat


def export_blend_and_glb(blend_path: str, glb_path: str):
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_animations=False,
        export_materials="EXPORT",
        export_normals=True,
        export_texcoords=True,
        export_colors=True,
        export_attributes=True,
        export_tangents=False,
    )
    size_kb = os.path.getsize(glb_path) / 1024.0
    print(f"[OK] Exported {os.path.basename(glb_path)} ({size_kb:.1f} KB)")


def hash2_np(ix: np.ndarray, iy: np.ndarray, seed: float = 0.0) -> np.ndarray:
    n = np.sin(ix * 127.1 + iy * 311.7 + seed * 74.7) * 43758.5453123
    return n - np.floor(n)


def value_noise_2d(x: np.ndarray, y: np.ndarray, seed: float = 0.0) -> np.ndarray:
    ix = np.floor(x)
    iy = np.floor(y)
    fx = x - ix
    fy = y - iy
    ux = fx * fx * (3.0 - 2.0 * fx)
    uy = fy * fy * (3.0 - 2.0 * fy)
    a = hash2_np(ix, iy, seed)
    b = hash2_np(ix + 1.0, iy, seed)
    c = hash2_np(ix, iy + 1.0, seed)
    d = hash2_np(ix + 1.0, iy + 1.0, seed)
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy


def fbm_2d(x: np.ndarray, y: np.ndarray, octaves: int = 5, seed: float = 0.0) -> np.ndarray:
    val = np.zeros_like(x, dtype=np.float64)
    amp = 0.5
    freq = 1.0
    for i in range(octaves):
        val += value_noise_2d(x * freq, y * freq, seed + i * 19.3) * amp
        # Slight domain rotation per octave eliminates grid artifacts
        nx = x * 0.80 - y * 0.60
        ny = x * 0.60 + y * 0.80
        x, y = nx, ny
        freq *= 2.03
        amp *= 0.5
    return val


def ridged_mf_2d(x: np.ndarray, y: np.ndarray, octaves: int = 5, seed: float = 0.0) -> np.ndarray:
    """Ridged multifractal noise producing razor-sharp alpine arêtes and eroded gullies."""
    total = np.zeros_like(x, dtype=np.float64)
    amp = 0.52
    freq = 1.0
    weight = np.ones_like(x, dtype=np.float64)
    for i in range(octaves):
        n = value_noise_2d(x * freq, y * freq, seed + i * 31.7) * 2.0 - 1.0
        sig = 1.0 - np.abs(n)
        sig = sig * sig * weight
        weight = np.clip(sig * 1.85, 0.15, 1.0)
        total += sig * amp
        nx = x * 0.82 - y * 0.57
        ny = x * 0.57 + y * 0.82
        x, y = nx, ny
        freq *= 2.08
        amp *= 0.48
    return total


def bm_add_box_uv(bm: bmesh.types.BMesh, center: Vector, size: tuple, rot_euler=(0.0, 0.0, 0.0), uv_scale: float = 0.5):
    """Appends a clean UV-mapped box into a bmesh."""
    sx, sy, sz = size
    mat = Matrix.Translation(center) @ Euler(rot_euler, "XYZ").to_matrix().to_4x4() @ Matrix.Diagonal((sx, sy, sz, 1.0))
    ret = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    verts = ret["verts"]
    uv_layer = bm.loops.layers.uv.verify()
    vset = set(verts)
    for f in bm.faces:
        if all(v in vset for v in f.verts):
            f.smooth = False
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for lp in f.loops:
                co = lp.vert.co
                if az >= ax and az >= ay:
                    lp[uv_layer].uv = (co.x * uv_scale, co.y * uv_scale)
                elif ax >= ay:
                    lp[uv_layer].uv = (co.y * uv_scale, co.z * uv_scale)
                else:
                    lp[uv_layer].uv = (co.x * uv_scale, co.z * uv_scale)
    return verts


def bm_add_tapered_limb(
    bm: bmesh.types.BMesh,
    p0: Vector,
    p1: Vector,
    r0: float,
    r1: float,
    segs: int = 7,
    rings: int = 3,
    droop: float = 0.0,
    bend_axis: Vector | None = None,
    uv_v0: float = 0.0,
    uv_v1: float = 1.0,
):
    """Builds a curved, tapered organic branch/trunk tube between p0 and p1 with clean cylindrical UVs."""
    axis = p1 - p0
    length = axis.length
    if length < 1e-4:
        return
    tangent = axis.normalized()
    up_ref = Vector((0, 0, 1)) if abs(tangent.z) < 0.92 else Vector((1, 0, 0))
    side_a = tangent.cross(up_ref).normalized()
    side_b = tangent.cross(side_a).normalized()
    if bend_axis is None:
        bend_axis = Vector((0, 0, -1))

    uv_layer = bm.loops.layers.uv.verify()
    ring_verts = []
    for ri in range(rings + 1):
        t = ri / rings
        # Quadratic droop + slight natural organic bow
        c = p0.lerp(p1, t) + bend_axis * (droop * math.sin(t * math.pi))
        rad = r0 + (r1 - r0) * t
        rv = []
        for si in range(segs):
            ang = (2.0 * math.pi * si) / segs
            # Subtle organic bark fluting on thicker bases
            flute = 1.0 + (0.07 * math.sin(ang * 3.0 + t * 2.0) if r0 > 0.14 else 0.0)
            pt = c + (side_a * math.cos(ang) + side_b * math.sin(ang)) * (rad * flute)
            rv.append(bm.verts.new(pt))
        ring_verts.append((t, rv))

    for ri in range(rings):
        t0, a = ring_verts[ri]
        t1, b = ring_verts[ri + 1]
        v0 = uv_v0 + (uv_v1 - uv_v0) * t0
        v1 = uv_v0 + (uv_v1 - uv_v0) * t1
        for si in range(segs):
            sn = (si + 1) % segs
            f = bm.faces.new((a[si], a[sn], b[sn], b[si]))
            f.smooth = True
            u0 = si / segs
            u1 = (si + 1) / segs
            f.loops[0][uv_layer].uv = (u0, v0)
            f.loops[1][uv_layer].uv = (u1, v0)
            f.loops[2][uv_layer].uv = (u1, v1)
            f.loops[3][uv_layer].uv = (u0, v1)

    # Cap tip
    tip_center = bm.verts.new(p1 + tangent * (r1 * 0.6))
    top_ring = ring_verts[-1][1]
    for si in range(segs):
        sn = (si + 1) % segs
        f = bm.faces.new((top_ring[si], top_ring[sn], tip_center))
        f.smooth = True
        for lp in f.loops:
            lp[uv_layer].uv = (0.5, uv_v1)


def finalize_bmesh_object(name: str, bm: bmesh.types.BMesh, mat, smooth_auto: bool = False):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    if smooth_auto:
        for p in mesh.polygons:
            p.use_smooth = True
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


# =============================================================================
# 1. HIGH-POLY SCULPTED JAPANESE ALPS MOUNTAINS & GRANITE CRAGS
# =============================================================================

def build_sculpted_mountain_mesh(
    name: str,
    width_x: float,
    depth_y: float,
    nx: int,
    ny: int,
    peaks: list[tuple[float, float, float, float, float]],
    ridge_amp: float,
    gully_amp: float,
    seed: float,
    mat,
    skirt_drop: float = -7.0,
):
    """
    Creates a genuine high-poly sculpted alpine mountain range mesh with:
    - Multiple irregular jagged alpine peaks & interconnecting ridge saddles
    - Ridged multifractal arêtes + eroded rock crevices + hydraulic couloirs
    - Clean seamless UVs + baked vertex Color attribute:
      R = cavity AO, G = slope/altitude/crevice snow mask, B = rock strata intensity
    """
    xs = np.linspace(-width_x * 0.5, width_x * 0.5, nx)
    ys = np.linspace(-depth_y * 0.5, depth_y * 0.5, ny)
    gx, gy = np.meshgrid(xs, ys)  # shape (ny, nx)

    # Normalize coordinates in [-1, 1] for smooth edge falloff
    ux = gx / (width_x * 0.5)
    uy = gy / (depth_y * 0.5)

    # Domain warp for organic tectonic folding
    wx = gx * 0.018 + (fbm_2d(gx * 0.012 + 3.1, gy * 0.012 - 1.7, octaves=3, seed=seed + 1.0) - 0.5) * 1.4
    wy = gy * 0.018 + (fbm_2d(gx * 0.012 - 4.2, gy * 0.012 + 2.9, octaves=3, seed=seed + 7.0) - 0.5) * 1.4

    # Base multi-peak alpine tectonic envelope (irregular ridges & mountain passes, never simple cones!)
    h = np.zeros_like(gx, dtype=np.float64)
    for px, py, ph, sx, sy in peaks:
        dx = (gx - px) / sx
        dy = (gy - py) / sy
        # Asymmetric faceted tectonic peak with curved ridgeline arms
        dist = np.sqrt(dx * dx + dy * dy + 0.02)
        angle = np.arctan2(dy, dx)
        arm_mod = (
            1.0
            + 0.28 * np.cos(angle * 3.0 + seed * 0.7)
            + 0.16 * np.sin(angle * 5.0 - seed * 1.3)
            + 0.09 * np.cos(angle * 7.0 + dist * 2.2)
        )
        # Concave glacial slope profile (steeper near summit arête, widening into valley scree)
        peak_h = ph * np.exp(-np.power(dist / np.clip(arm_mod, 0.55, 1.55), 1.32))
        h = np.maximum(h, peak_h) + 0.14 * np.minimum(h, peak_h)

    # Add sharp ridged multifractal alpine arêtes & eroded cliffs
    ridge1 = ridged_mf_2d(wx * 1.15, wy * 1.15, octaves=5, seed=seed + 11.0)
    ridge2 = ridged_mf_2d(wx * 2.90 + 5.2, wy * 2.90 - 3.1, octaves=4, seed=seed + 23.0)
    gullies = fbm_2d(wx * 4.4, wy * 4.4, octaves=4, seed=seed + 41.0)

    # Modulate ridge detail by elevation so valleys stay gently sloped while ridges get razor-crisp
    elev_norm = np.clip(h / max(1.0, float(np.max(h))), 0.0, 1.0)
    detail = (ridge1 - 0.35) * ridge_amp * (0.28 + 0.95 * elev_norm)
    crevices = (ridge2 - 0.42) * (ridge_amp * 0.38) * (0.25 + 0.85 * elev_norm)
    # Carve subtle erosion couloirs radiating down mid-to-upper faces
    couloir_cut = -np.power(np.clip(1.0 - np.abs(gullies * 2.0 - 1.0), 0.0, 1.0), 3.0) * gully_amp * np.sin(elev_norm * math.pi)
    h = h + detail + crevices + couloir_cut

    # Smooth boundary apron dropping neatly below valley floor so mountains seat firmly into terrain
    edge_x = np.clip(1.0 - np.power(np.abs(ux), 4.0), 0.0, 1.0)
    edge_y = np.clip(1.0 - np.power(np.abs(uy), 4.0), 0.0, 1.0)
    apron = edge_x * edge_y
    h = h * apron + skirt_drop * (1.0 - apron)

    # Compute numerical gradients -> surface normals & concavity (for crevice AO and snow accumulation!)
    dx_step = width_x / (nx - 1)
    dy_step = depth_y / (ny - 1)
    dh_dy, dh_dx = np.gradient(h, dy_step, dx_step)
    nx_v = -dh_dx
    ny_v = -dh_dy
    nz_v = np.ones_like(h)
    n_len = np.sqrt(nx_v * nx_v + ny_v * ny_v + nz_v * nz_v) + 1e-8
    nz_unit = nz_v / n_len  # cos(slope_angle): 1 = flat, 0 = vertical cliff

    # Laplacian concavity -> gullies & hollows capture deep snow and darker crevice AO
    d2x = np.gradient(dh_dx, dx_step, axis=1)
    d2y = np.gradient(dh_dy, dy_step, axis=0)
    concavity = np.clip((d2x + d2y) * 1.4, -1.0, 1.0)

    # Vertex Color channels (stored in linear sRGB bytes for Three.js shader consumption):
    # R = Cavity AO (0.40..1.0), G = Natural Snow Mask (0..1), B = Stratified Rock / Frost Factor (0..1)
    ao = np.clip(0.84 - np.maximum(0.0, concavity) * 0.36 - (1.0 - nz_unit) * 0.16, 0.34, 1.0)
    wind_var = fbm_2d(gx * 0.045 + 1.3, gy * 0.045 - 2.1, octaves=3, seed=seed + 77.0)
    h_max = max(1.0, float(np.max(h)))
    h_ratio = np.clip((h - skirt_drop * 0.3) / (h_max - skirt_drop * 0.3), 0.0, 1.0)

    # Slope-based + height-based + crevice snow accumulation (steep faces stay exposed dark granite!)
    slope_snow = np.clip((nz_unit - 0.44) / 0.34, 0.0, 1.0)
    gully_snow = np.clip(concavity * 0.55 + 0.18, 0.0, 0.65) * np.clip((nz_unit - 0.28) / 0.35, 0.0, 1.0)
    height_boost = np.clip((h_ratio - 0.12) / 0.45, 0.0, 1.0)
    snow_mask = np.clip(
        slope_snow * (0.58 + 0.52 * height_boost) + gully_snow * 0.42 + (wind_var - 0.5) * 0.28,
        0.0,
        1.0,
    )
    # Strata banding for exposed rock faces
    strata = np.clip(0.5 + 0.38 * np.sin(h * 0.85 + wind_var * 4.5) + 0.18 * (1.0 - nz_unit), 0.0, 1.0)

    # Build Blender mesh directly via vertices/faces for blazing speed
    verts = []
    for j in range(ny):
        for i in range(nx):
            # Blender Z-up -> glTF Y-up swaps (x, y, z) -> (x, z, -y)
            verts.append((float(gx[j, i]), float(gy[j, i]), float(h[j, i])))

    faces = []
    for j in range(ny - 1):
        row0 = j * nx
        row1 = (j + 1) * nx
        for i in range(nx - 1):
            faces.append((row0 + i, row0 + i + 1, row1 + i + 1, row1 + i))

    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()

    # Smooth normals across terrain polygons
    for p in mesh.polygons:
        p.use_smooth = True

    # Create ALL customdata layers FIRST before fetching .data (Blender 4.0 reallocates CustomData on .new())
    mesh.uv_layers.new(name="UVMap")
    mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="CORNER")

    loop_count = len(mesh.loops)
    loop_vi = np.empty(loop_count, dtype=np.int32)
    mesh.loops.foreach_get("vertex_index", loop_vi)

    u_flat = (gx.ravel() / 24.0).astype(np.float32)
    v_flat = (gy.ravel() / 24.0).astype(np.float32)
    uv_arr = np.empty(loop_count * 2, dtype=np.float32)
    uv_arr[0::2] = u_flat[loop_vi]
    uv_arr[1::2] = v_flat[loop_vi]
    mesh.uv_layers["UVMap"].data.foreach_set("uv", uv_arr)

    r_flat = ao.ravel().astype(np.float32)
    g_flat = snow_mask.ravel().astype(np.float32)
    b_flat = strata.ravel().astype(np.float32)
    col_arr = np.ones(loop_count * 4, dtype=np.float32)
    col_arr[0::4] = r_flat[loop_vi]
    col_arr[1::4] = g_flat[loop_vi]
    col_arr[2::4] = b_flat[loop_vi]
    mesh.color_attributes["Color"].data.foreach_set("color", col_arr)

    mesh.materials.append(mat)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def build_granite_crag(name: str, radius: tuple, seed: int, mat):
    """Sculpted stratified alpine granite boulder / cliff outcrop with flat snow-catching ledges."""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1.0)
    rng = random.Random(seed)
    phase1 = rng.uniform(0, 6.28)
    phase2 = rng.uniform(0, 6.28)
    sx, sy, sz = radius

    for v in bm.verts:
        p = v.co.copy()
        # Faceted stratified rock displacement
        n1 = math.sin(p.x * 3.1 + phase1) * math.cos(p.y * 2.8 - phase2) * 0.22
        n2 = math.sin(p.z * 5.8 + p.x * 2.2) * 0.12
        # Step-like horizontal rock ledges on upper half that catch winter snow
        ledge = math.floor(p.z * 3.5) * 0.05 if p.z > 0.1 else 0.0
        scale = 0.90 + n1 + n2
        # Flatten bottom so crag embeds cleanly into terrain
        z_val = p.z * sz * (0.55 if p.z < 0 else 1.0) + ledge * sz
        v.co = Vector((p.x * sx * scale, p.y * sy * scale, z_val))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()

    for p in mesh.polygons:
        p.use_smooth = True

    mesh.uv_layers.new(name="UVMap")
    mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="CORNER")

    loop_count = len(mesh.loops)
    uv_arr = np.empty(loop_count * 2, dtype=np.float32)
    col_arr = np.ones(loop_count * 4, dtype=np.float32)
    verts_ref = mesh.vertices
    loops_ref = mesh.loops
    for li in range(loop_count):
        v = verts_ref[loops_ref[li].vertex_index]
        co = v.co
        no = v.normal
        uv_arr[li * 2] = co.x * 0.35 + co.y * 0.25
        uv_arr[li * 2 + 1] = co.z * 0.45
        snow = max(0.0, min(1.0, (no.z - 0.42) / 0.38))
        ao = max(0.45, min(1.0, 0.72 + co.z / (sz * 2.5)))
        strata = 0.5 + 0.4 * math.sin(co.z * 2.8 + co.x * 0.9)
        col_arr[li * 4] = ao
        col_arr[li * 4 + 1] = snow
        col_arr[li * 4 + 2] = strata

    mesh.uv_layers["UVMap"].data.foreach_set("uv", uv_arr)
    mesh.color_attributes["Color"].data.foreach_set("color", col_arr)
    mesh.materials.append(mat)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def build_alpine_mountains():
    clear_scene()
    mtn_mat = make_mat("Mat_AlpineRockSnow", (0.72, 0.74, 0.78), roughness=0.82, metallic=0.02)

    # 1. Hero Japanese Alps Multi-Peak Massif (LOD0 — ~16,000 tris, intricate ridges, cirques, saddles!)
    hero = build_sculpted_mountain_mesh(
        name="MountainRange_HeroMassif",
        width_x=210.0,
        depth_y=155.0,
        nx=104,
        ny=76,
        peaks=[
            (0.0, -6.0, 64.0, 38.0, 34.0),       # Central iconic jagged Japanese Alps summit
            (-54.0, 12.0, 50.0, 36.0, 30.0),     # Southern twin peak & pass
            (58.0, 8.0, 55.0, 38.0, 32.0),       # Northern serrated arête ridge
            (-26.0, -24.0, 36.0, 26.0, 24.0),    # Foreground rocky buttress spur
            (30.0, -26.0, 34.0, 28.0, 24.0),     # Eastern cirque ridge
            (0.0, 32.0, 42.0, 42.0, 28.0),       # Back snow shoulder
        ],
        ridge_amp=14.5,
        gully_amp=5.2,
        seed=17.0,
        mat=mtn_mat,
        skirt_drop=-8.0,
    )
    hero.location = Vector((0, 0, 0))

    # 2. Mid-Distance Eroded Ridge Chain (LOD1 — ~7,500 tris)
    mid = build_sculpted_mountain_mesh(
        name="MountainRange_MidRidge",
        width_x=185.0,
        depth_y=115.0,
        nx=76,
        ny=52,
        peaks=[
            (-48.0, 0.0, 44.0, 32.0, 26.0),
            (6.0, -8.0, 49.0, 34.0, 28.0),
            (52.0, 6.0, 40.0, 30.0, 25.0),
            (-18.0, 22.0, 29.0, 28.0, 22.0),
        ],
        ridge_amp=11.5,
        gully_amp=4.0,
        seed=53.0,
        mat=mtn_mat,
        skirt_drop=-6.0,
    )
    mid.location = Vector((0, 0, 0))

    # 3. Far Alpine Horizon Skyline Range (LOD2 — ~3,400 tris, wide sweeping 6-peak chain)
    far = build_sculpted_mountain_mesh(
        name="MountainRange_FarSilhouette",
        width_x=320.0,
        depth_y=130.0,
        nx=64,
        ny=32,
        peaks=[
            (-115.0, 4.0, 62.0, 42.0, 32.0),
            (-62.0, -8.0, 74.0, 46.0, 34.0),
            (-8.0, 6.0, 86.0, 50.0, 38.0),
            (54.0, -6.0, 70.0, 44.0, 34.0),
            (110.0, 4.0, 58.0, 40.0, 32.0),
        ],
        ridge_amp=16.0,
        gully_amp=4.5,
        seed=91.0,
        mat=mtn_mat,
        skirt_drop=-10.0,
    )
    far.location = Vector((0, 0, 0))

    # 4. Two Foreground Sculpted Stratified Granite Crags / Cliff Outcrops
    build_granite_crag("RockOutcrop_CragA", (4.2, 3.4, 3.1), seed=101, mat=mtn_mat)
    build_granite_crag("RockOutcrop_CragB", (3.1, 4.8, 2.6), seed=202, mat=mtn_mat)

    export_blend_and_glb(
        os.path.join(SRC_DIR, "alpine_mountains.blend"),
        os.path.join(MODEL_DIR, "alpine_mountains.glb"),
    )


# =============================================================================
# 2. DETAILED MULTI-BRANCH CONIFER FORESTS & ALPINE SHRUBS (ZERO CONES/PLANES)
# =============================================================================

def add_3d_needle_frond_spray(
    bm_needles: bmesh.types.BMesh,
    bm_snow: bmesh.types.BMesh,
    origin: Vector,
    direction: Vector,
    length: float,
    width: float,
    thickness: float,
    snow_ratio: float,
    rng: random.Random,
):
    """
    Constructs a lush, sculpted 3D volumetric conifer needle-bough plume (faceted organic diamond
    cross-section tapering to ragged snow-weighted drooping tips — NEVER flat planes!) plus a
    sculpted upper snow pillow, optimized to ~28 triangles per bough for dense 60 FPS forests.
    """
    fwd = direction.normalized()
    up_world = Vector((0, 0, 1))
    right = fwd.cross(up_world)
    if right.length < 1e-4:
        right = Vector((1, 0, 0))
    else:
        right.normalize()
    up = right.cross(fwd).normalized()

    uv_n = bm_needles.loops.layers.uv.verify()

    # Lush 2-ring + pointed root/tip volumetric 3D needle bough (16 tris, zero flat planes!)
    jit = rng.uniform(-0.07, 0.07) * width
    p_root = origin - fwd * (length * 0.14)
    c1 = origin + fwd * (length * 0.36) + Vector((0, 0, -length * 0.04))
    c2 = origin + fwd * (length * 0.78) + Vector((0, 0, -length * 0.16))
    p_tip = origin + fwd * (length * 1.08) + Vector((0, 0, -length * 0.24))

    r1_pts = [
        c1 + up * (thickness * 0.62) + right * jit,
        c1 + right * (width * 0.88) - up * (thickness * 0.06),
        c1 - up * (thickness * 0.68),
        c1 - right * (width * 0.88) - up * (thickness * 0.06),
    ]
    r2_pts = [
        c2 + up * (thickness * 0.44) - right * (jit * 0.5),
        c2 + right * (width * 0.54) - up * (thickness * 0.12),
        c2 - up * (thickness * 0.46),
        c2 - right * (width * 0.54) - up * (thickness * 0.12),
    ]

    v_root = bm_needles.verts.new(p_root)
    v_r1 = [bm_needles.verts.new(p) for p in r1_pts]
    v_r2 = [bm_needles.verts.new(p) for p in r2_pts]
    v_tip = bm_needles.verts.new(p_tip)

    for si in range(4):
        sn = (si + 1) % 4
        f0 = bm_needles.faces.new((v_root, v_r1[sn], v_r1[si]))
        f1 = bm_needles.faces.new((v_r1[si], v_r1[sn], v_r2[sn], v_r2[si]))
        f2 = bm_needles.faces.new((v_r2[si], v_r2[sn], v_tip))
        for f, v_a, v_b in ((f0, 0.0, 0.36), (f1, 0.36, 0.78), (f2, 0.78, 1.0)):
            f.smooth = False
            for idx_l, lp in enumerate(f.loops):
                lp[uv_n].uv = ((si + (idx_l % 2)) * 0.25, v_a if idx_l < 2 else v_b)

    # Sculpted Snow Cap Pillow nestled ONLY atop the upper needle bough (12 tris, smooth shaded!)
    if snow_ratio > 0.10:
        uv_s = bm_snow.loops.layers.uv.verify()
        sth = thickness * (0.48 + 0.48 * snow_ratio)
        sw = width * (0.68 + 0.20 * snow_ratio)

        sc1 = c1 + Vector((0, 0, thickness * 0.36))
        sc2 = c2 + Vector((0, 0, thickness * 0.24))
        s_root = bm_snow.verts.new(origin + Vector((0, 0, thickness * 0.28)))
        s_tip = bm_snow.verts.new(origin + fwd * (length * 1.02) + Vector((0, 0, -length * 0.21 + thickness * 0.10)))
        s_r1 = [
            bm_snow.verts.new(sc1 + up * sth),
            bm_snow.verts.new(sc1 + right * sw + up * (sth * 0.12)),
            bm_snow.verts.new(sc1 - up * (thickness * 0.08)),
            bm_snow.verts.new(sc1 - right * sw + up * (sth * 0.12)),
        ]
        s_r2 = [
            bm_snow.verts.new(sc2 + up * (sth * 0.72)),
            bm_snow.verts.new(sc2 + right * (sw * 0.62) + up * (sth * 0.10)),
            bm_snow.verts.new(sc2 - up * (thickness * 0.06)),
            bm_snow.verts.new(sc2 - right * (sw * 0.62) + up * (sth * 0.10)),
        ]
        for si in range(4):
            sn = (si + 1) % 4
            for f in (
                bm_snow.faces.new((s_root, s_r1[sn], s_r1[si])),
                bm_snow.faces.new((s_r1[si], s_r1[sn], s_r2[sn], s_r2[si])),
                bm_snow.faces.new((s_r2[si], s_r2[sn], s_tip)),
            ):
                f.smooth = True
                for lp in f.loops:
                    lp[uv_s].uv = (si * 0.25, 0.5)


def build_conifer_species(
    prefix: str,
    height: float,
    trunk_r_bot: float,
    trunk_r_top: float,
    tier_count: int,
    base_crown_r: float,
    crown_start_frac: float,
    branches_per_tier: int,
    droop_factor: float,
    snow_load: float,
    asymmetry: float,
    bark_mat,
    needle_mat,
    snow_mat,
    seed: int,
    is_lod: bool = False,
):
    """
    Generates lush, overlapping, multi-branch conifer meshes (`{prefix}_Bark`, `{prefix}_Needles`,
    `{prefix}_Snow`) with deep -1.8m trunk roots (zero floating trees!) and ~2,000 tris for hero
    conifers / ~450 tris for slope LOD conifers.
    """
    rng = random.Random(seed)
    bm_bark = bmesh.new()
    bm_needles = bmesh.new()
    bm_snow = bmesh.new()

    # 1. Deep-rooted tapering bark trunk extending -1.8m below origin so steep slopes never show gaps!
    trunk_segs = 5 if is_lod else 6
    lean_x = rng.uniform(-0.16, 0.16) * (1.0 + asymmetry)
    lean_y = rng.uniform(-0.16, 0.16) * (1.0 + asymmetry)
    p_root = Vector((0.0, 0.0, -1.85))
    p_mid = Vector((lean_x * 0.45, lean_y * 0.45, height * 0.48))
    p_top = Vector((lean_x, lean_y, height * 0.96))

    bm_add_tapered_limb(
        bm_bark, p_root, p_mid, trunk_r_bot * 1.32, trunk_r_bot * 0.56,
        segs=trunk_segs, rings=2 if is_lod else 3, droop=0.07 * asymmetry,
        bend_axis=Vector((1, 0.3, 0)).normalized(), uv_v0=0.0, uv_v1=2.4
    )
    bm_add_tapered_limb(
        bm_bark, p_mid, p_top, trunk_r_bot * 0.56, trunk_r_top,
        segs=max(4, trunk_segs - 1), rings=1 if is_lod else 2, droop=-0.05 * asymmetry,
        bend_axis=Vector((0.4, 1, 0)).normalized(), uv_v0=2.4, uv_v1=4.4
    )

    # 2. Dense Overlapping Whorled Primary Branches + Forked Twigs + Full 3D Needle Plumes + Snow Caps!
    for ti in range(tier_count):
        tf = ti / max(1, tier_count - 1)
        z_h = height * (crown_start_frac + tf * (0.94 - crown_start_frac))
        # Natural botanical taper: full lush lower skirt tapering smoothly into an alpine spire!
        profile = math.pow(1.0 - tf * 0.86, 0.78) * (0.92 + 0.16 * math.sin(tf * math.pi))
        tier_r = base_crown_r * profile * rng.uniform(0.90, 1.12)

        t_height = z_h / height
        whorl_origin = Vector((lean_x * t_height, lean_y * t_height, z_h))

        n_br = max(3, int(round(branches_per_tier * (1.0 - tf * 0.28))))
        base_az = ti * 2.39996 + rng.uniform(-0.22, 0.22)

        for bi in range(n_br):
            az = base_az + (bi / n_br) * math.tau + rng.uniform(-0.20, 0.20)
            b_len = tier_r * rng.uniform(0.84, 1.16) * (1.0 + asymmetry * 0.22 * math.sin(az + 0.8))
            pitch = math.radians(-22.0 * droop_factor * (1.0 - tf * 1.18) + tf * 16.0 + rng.uniform(-4.0, 4.0))
            b_dir = Vector((math.cos(az) * math.cos(pitch), math.sin(az) * math.cos(pitch), math.sin(pitch))).normalized()
            b_end = whorl_origin + b_dir * b_len

            # Visible primary wooden limb
            br_r0 = max(0.025, trunk_r_bot * 0.22 * (1.0 - tf * 0.62))
            if not is_lod or ti % 2 == 0:
                bm_add_tapered_limb(
                    bm_bark, whorl_origin, b_end * 0.88 + whorl_origin * 0.12, br_r0, br_r0 * 0.24,
                    segs=4, rings=1, droop=b_len * 0.12 * droop_factor
                )

            # Full lush primary 3D needle bough starting right near trunk (eliminates bare core gaps!)
            add_3d_needle_frond_spray(
                bm_needles,
                bm_snow,
                origin=whorl_origin.lerp(b_end, 0.10),
                direction=b_dir,
                length=b_len * 1.02,
                width=max(0.46, b_len * (0.76 if is_lod else 0.62)),
                thickness=max(0.28, b_len * (0.48 if is_lod else 0.36)),
                snow_ratio=snow_load * (0.72 + 0.32 * tf) * rng.uniform(0.82, 1.14),
                rng=rng,
            )

            # Secondary lateral bough forks on lower/mid tiers of foreground hero conifers
            if not is_lod and b_len > 0.78 and (ti < tier_count - 2):
                perp = Vector((-math.sin(az), math.cos(az), 0.0))
                for side in (-1.0, 1.0):
                    fork_orig = whorl_origin.lerp(b_end, rng.uniform(0.32, 0.56))
                    fork_dir = (b_dir * 0.74 + perp * (side * 0.62) + Vector((0, 0, -0.10))).normalized()
                    fork_len = b_len * rng.uniform(0.48, 0.64)
                    add_3d_needle_frond_spray(
                        bm_needles,
                        bm_snow,
                        origin=fork_orig,
                        direction=fork_dir,
                        length=fork_len,
                        width=max(0.32, fork_len * 0.60),
                        thickness=max(0.20, fork_len * 0.34),
                        snow_ratio=snow_load * (0.62 + 0.30 * tf) * rng.uniform(0.75, 1.10),
                        rng=rng,
                    )

    # 3. Full Snowy Spire Apex Leader
    apex_origin = Vector((lean_x, lean_y, height * 0.87))
    for si in range(3):
        sa = si * (math.tau / 3.0) + 0.4
        sdir = Vector((math.cos(sa) * 0.32, math.sin(sa) * 0.32, 0.94)).normalized()
        add_3d_needle_frond_spray(
            bm_needles,
            bm_snow,
            origin=apex_origin,
            direction=sdir,
            length=height * 0.16,
            width=base_crown_r * 0.28,
            thickness=base_crown_r * 0.20,
            snow_ratio=snow_load * 1.12,
            rng=rng,
        )

    finalize_bmesh_object(f"{prefix}_Bark", bm_bark, bark_mat)
    finalize_bmesh_object(f"{prefix}_Needles", bm_needles, needle_mat)
    finalize_bmesh_object(f"{prefix}_Snow", bm_snow, snow_mat)


def build_alpine_shrub(prefix: str, bark_mat, needle_mat, snow_mat, seed: int = 808):
    """Multi-stem Japanese mountain dwarf pine / snow juniper shrub."""
    rng = random.Random(seed)
    bm_bark = bmesh.new()
    bm_needles = bmesh.new()
    bm_snow = bmesh.new()

    for i in range(6):
        az = (i / 6.0) * math.tau + rng.uniform(-0.25, 0.25)
        length = rng.uniform(0.90, 1.48)
        pitch = rng.uniform(0.24, 0.62)
        d = Vector((math.cos(az) * math.cos(pitch), math.sin(az) * math.cos(pitch), math.sin(pitch))).normalized()
        p0 = Vector((0, 0, -0.55))
        p1 = Vector((0, 0, 0.12)) + d * (length * 0.65)
        bm_add_tapered_limb(bm_bark, p0, p1, 0.06, 0.022, segs=4, rings=1, droop=-0.06)
        add_3d_needle_frond_spray(
            bm_needles,
            bm_snow,
            origin=p0.lerp(p1, 0.42),
            direction=(d + Vector((0, 0, -0.15))).normalized(),
            length=length * 0.85,
            width=length * 0.68,
            thickness=length * 0.44,
            snow_ratio=0.95,
            rng=rng,
        )

    finalize_bmesh_object(f"{prefix}_Bark", bm_bark, bark_mat)
    finalize_bmesh_object(f"{prefix}_Needles", bm_needles, needle_mat)
    finalize_bmesh_object(f"{prefix}_Snow", bm_snow, snow_mat)


def build_alpine_trees():
    clear_scene()
    bark_mat = make_mat("Mat_ConiferBark", (0.20, 0.12, 0.08), roughness=0.92)
    spruce_mat = make_mat("Mat_SpruceNeedles", (0.07, 0.18, 0.13), roughness=0.84)
    fir_mat = make_mat("Mat_FirNeedles", (0.05, 0.14, 0.10), roughness=0.86)
    pine_mat = make_mat("Mat_PineNeedles", (0.10, 0.21, 0.12), roughness=0.82)
    snow_mat = make_mat("Mat_TreeSnowCap", (0.93, 0.96, 1.00), roughness=0.58)

    # 1. Japanese Ezo Spruce (Lush full lower skirt -> natural alpine spire!)
    build_conifer_species(
        prefix="Tree_JapaneseSpruce",
        height=11.8,
        trunk_r_bot=0.29,
        trunk_r_top=0.04,
        tier_count=11,
        base_crown_r=2.45,
        crown_start_frac=0.08,
        branches_per_tier=5,
        droop_factor=1.18,
        snow_load=0.88,
        asymmetry=0.14,
        bark_mat=bark_mat,
        needle_mat=spruce_mat,
        snow_mat=snow_mat,
        seed=11,
        is_lod=False,
    )

    # 2. Aomori Snow-Laden Alpine Fir (Dense narrow winter snow spire right down to snowdrift!)
    build_conifer_species(
        prefix="Tree_AlpineFir",
        height=13.4,
        trunk_r_bot=0.26,
        trunk_r_top=0.035,
        tier_count=12,
        base_crown_r=2.05,
        crown_start_frac=0.07,
        branches_per_tier=5,
        droop_factor=1.36,
        snow_load=1.08,
        asymmetry=0.10,
        bark_mat=bark_mat,
        needle_mat=fir_mat,
        snow_mat=snow_mat,
        seed=29,
        is_lod=False,
    )

    # 3. Japanese White Pine (Gnarled trunk, cantilevered alpine snow boughs)
    build_conifer_species(
        prefix="Tree_JapanesePine",
        height=9.6,
        trunk_r_bot=0.31,
        trunk_r_top=0.06,
        tier_count=7,
        base_crown_r=2.55,
        crown_start_frac=0.22,
        branches_per_tier=4,
        droop_factor=0.68,
        snow_load=0.78,
        asymmetry=0.52,
        bark_mat=bark_mat,
        needle_mat=pine_mat,
        snow_mat=snow_mat,
        seed=47,
        is_lod=False,
    )

    # 4. Mid/Far Mountain Slope LOD Conifer (Dense overlapping 3D tiered boughs at ~480 tris!)
    build_conifer_species(
        prefix="Tree_Conifer_LOD",
        height=12.0,
        trunk_r_bot=0.27,
        trunk_r_top=0.04,
        tier_count=7,
        base_crown_r=2.35,
        crown_start_frac=0.08,
        branches_per_tier=4,
        droop_factor=1.22,
        snow_load=0.94,
        asymmetry=0.12,
        bark_mat=bark_mat,
        needle_mat=spruce_mat,
        snow_mat=snow_mat,
        seed=63,
        is_lod=True,
    )

    # 5. Mountain Dwarf Pine / Juniper Snow Shrub
    build_alpine_shrub("Shrub_AlpineSnowBush", bark_mat, pine_mat, snow_mat, seed=89)

    export_blend_and_glb(
        os.path.join(SRC_DIR, "alpine_trees.blend"),
        os.path.join(MODEL_DIR, "alpine_trees.glb"),
    )


# =============================================================================
# 3. JAPANESE ALPINE MOUNTAIN VILLAGE BUILDINGS & STREETLIGHTS
# =============================================================================

def add_pitched_snow_roof(
    bm_roof: bmesh.types.BMesh,
    bm_snow: bmesh.types.BMesh,
    width_x: float,
    depth_y: float,
    eave_z: float,
    ridge_h: float,
    overhang: float = 0.65,
    snow_thick: float = 0.34,
):
    """Builds an overhanging pitched Japanese alpine gable roof + thick sculpted contoured snow blanket."""
    hw = width_x * 0.5 + overhang
    hd = depth_y * 0.5 + overhang
    slope_len = math.hypot(hw, ridge_h)
    angle = math.atan2(ridge_h, hw)

    for side in (-1.0, 1.0):
        mid_x = side * (hw * 0.5)
        mid_z = eave_z + ridge_h * 0.5
        # Roof deck slab
        bm_add_box_uv(
            bm_roof,
            Vector((mid_x, 0.0, mid_z)),
            (slope_len + 0.16, hd * 2.0, 0.16),
            rot_euler=(0.0, side * angle, 0.0),
            uv_scale=0.6,
        )
        # Sculpted thick pillowy winter snow cap resting smoothly atop the roof pitch!
        bm_add_box_uv(
            bm_snow,
            Vector((mid_x, 0.0, mid_z + 0.11 + snow_thick * 0.42)),
            (slope_len + 0.24, hd * 2.06, snow_thick),
            rot_euler=(0.0, side * angle, 0.0),
            uv_scale=0.4,
        )
    # Ridge beam cap + rounded snow ridge crest
    bm_add_box_uv(bm_roof, Vector((0, 0, eave_z + ridge_h + 0.08)), (0.34, hd * 2.04, 0.20))
    bm_add_box_uv(bm_snow, Vector((0, 0, eave_z + ridge_h + 0.20 + snow_thick * 0.4)), (0.58, hd * 2.08, snow_thick * 0.85))


def join_and_name_parts(name: str, parts: list[tuple[bmesh.types.BMesh, bpy.types.Material]]):
    """Combines multi-material bmeshes into one clean single-object GLB node with exact material slots."""
    objs = []
    for idx, (bm, mat) in enumerate(parts):
        if len(bm.verts) == 0:
            bm.free()
            continue
        o = finalize_bmesh_object(f"{name}_part{idx}", bm, mat)
        objs.append(o)
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    res = bpy.context.active_object
    res.name = name
    return res


def build_alpine_village():
    clear_scene()
    stone_mat = make_mat("Mat_StoneFoundation", (0.28, 0.29, 0.31), roughness=0.90)
    cedar_mat = make_mat("Mat_DarkCedarWood", (0.14, 0.09, 0.06), roughness=0.80)
    lodge_wood_mat = make_mat("Mat_WarmAlpineTimber", (0.34, 0.20, 0.11), roughness=0.72)
    plaster_mat = make_mat("Mat_ShikkuiPlaster", (0.84, 0.80, 0.72), roughness=0.86)
    modern_conc_mat = make_mat("Mat_ModernConcrete", (0.48, 0.50, 0.53), roughness=0.78)
    roof_tile_mat = make_mat("Mat_KawaraRoof", (0.12, 0.14, 0.18), roughness=0.58, metallic=0.18)
    roof_snow_mat = make_mat("Mat_RoofSnow", (0.94, 0.96, 1.00), roughness=0.54)
    warm_win_mat = make_mat("Mat_WarmWindow", (1.0, 0.82, 0.45), roughness=0.15, emission=(1.0, 0.74, 0.30), emission_strength=2.4)
    metal_mat = make_mat("Mat_DarkIron", (0.12, 0.14, 0.17), roughness=0.40, metallic=0.82)
    awning_mat = make_mat("Mat_ShopAwning", (0.58, 0.14, 0.12), roughness=0.84)

    # 1. Traditional Japanese Minka / Gassho-Zukuri Alpine House (deep -3.2m stone foundation!)
    bm_stone, bm_cedar, bm_plaster, bm_roof, bm_snow, bm_win = (bmesh.new() for _ in range(6))
    w, d = 6.4, 8.2
    # Deep foundation plinth extending from z = -3.2 to +0.55 so building NEVER floats on slopes!
    bm_add_box_uv(bm_stone, Vector((0, 0, -1.325)), (w + 0.35, d + 0.35, 3.75))
    # Lower dark cedar wainscoting + upper plaster wall + exposed timber posts/beams
    bm_add_box_uv(bm_cedar, Vector((0, 0, 1.40)), (w, d, 1.70))
    bm_add_box_uv(bm_plaster, Vector((0, 0, 3.05)), (w - 0.08, d - 0.08, 1.65))
    # Corner timber columns & horizontal tie beam
    for sx in (-1, 1):
        for sy in (-1, 1):
            bm_add_box_uv(bm_cedar, Vector((sx * (w * 0.5 + 0.02), sy * (d * 0.5 + 0.02), 2.20)), (0.24, 0.24, 3.40))
    bm_add_box_uv(bm_cedar, Vector((0, 0, 2.28)), (w + 0.16, d + 0.16, 0.20))
    # Gable triangle infill walls (front & back)
    for sy in (-1, 1):
        bm_add_box_uv(bm_plaster, Vector((0, sy * (d * 0.5 - 0.10), 4.75)), (w * 0.62, 0.18, 1.90))
        bm_add_box_uv(bm_cedar, Vector((0, sy * (d * 0.5 - 0.02), 5.85)), (w * 0.28, 0.22, 0.90))
    # Steeply pitched alpine roof + heavy snow blanket
    add_pitched_snow_roof(bm_roof, bm_snow, w, d, eave_z=3.75, ridge_h=3.25, overhang=0.75, snow_thick=0.40)
    # Stone chimney rising cleanly above snow roof
    bm_add_box_uv(bm_stone, Vector((1.65, -1.8, 5.65)), (0.72, 0.72, 3.60))
    bm_add_box_uv(bm_snow, Vector((1.65, -1.8, 7.50)), (0.82, 0.82, 0.14))
    # Warm recessed glowing shoji windows on all 4 facades
    for sx in (-1, 1):
        for wy in (-2.2, 0.0, 2.2):
            bm_add_box_uv(bm_win, Vector((sx * (w * 0.5 + 0.02), wy, 1.75)), (0.08, 1.18, 1.05))
            bm_add_box_uv(bm_cedar, Vector((sx * (w * 0.5 + 0.05), wy, 1.75)), (0.06, 0.08, 1.08))
            bm_add_box_uv(bm_cedar, Vector((sx * (w * 0.5 + 0.05), wy, 1.75)), (0.06, 1.22, 0.08))
            bm_add_box_uv(bm_win, Vector((sx * (w * 0.5 + 0.01), wy, 3.10)), (0.08, 0.96, 0.82))
    for sy in (-1, 1):
        bm_add_box_uv(bm_win, Vector((0, sy * (d * 0.5 + 0.02), 1.65)), (1.95, 0.08, 1.40))
        bm_add_box_uv(bm_win, Vector((0, sy * (d * 0.5 + 0.02), 4.55)), (1.35, 0.08, 0.90))
    join_and_name_parts(
        "House_TraditionalMinka",
        [(bm_stone, stone_mat), (bm_cedar, cedar_mat), (bm_plaster, plaster_mat), (bm_roof, roof_tile_mat), (bm_snow, roof_snow_mat), (bm_win, warm_win_mat)],
    )

    # 2. Two-Story Wooden Alpine Lodge / Mountain Ryokan
    bm_stone, bm_wood, bm_cedar, bm_roof, bm_snow, bm_win = (bmesh.new() for _ in range(6))
    w, d = 7.8, 9.6
    bm_add_box_uv(bm_stone, Vector((0, 0, -1.35)), (w + 0.40, d + 0.40, 3.90))
    bm_add_box_uv(bm_wood, Vector((0, 0, 2.75)), (w, d, 4.40))
    # Timber balcony projecting on both sides + posts & railing
    for sx in (-1, 1):
        bm_add_box_uv(bm_cedar, Vector((sx * (w * 0.5 + 0.55), 0, 2.65)), (1.15, d - 0.8, 0.18))
        bm_add_box_uv(bm_cedar, Vector((sx * (w * 0.5 + 1.05), 0, 3.35)), (0.12, d - 0.8, 0.12))
        bm_add_box_uv(bm_snow, Vector((sx * (w * 0.5 + 1.05), 0, 3.47)), (0.20, d - 0.75, 0.14))
        for py in (-3.8, -1.9, 0.0, 1.9, 3.8):
            bm_add_box_uv(bm_cedar, Vector((sx * (w * 0.5 + 1.05), py, 3.00)), (0.12, 0.12, 0.78))
    add_pitched_snow_roof(bm_roof, bm_snow, w + 0.8, d, eave_z=4.90, ridge_h=2.75, overhang=0.80, snow_thick=0.38)
    # Stone chimney
    bm_add_box_uv(bm_stone, Vector((-2.1, 2.2, 6.4)), (0.82, 0.82, 3.40))
    # Warm windows across ground and 2nd floor
    for sx in (-1, 1):
        for wy in (-3.0, -1.0, 1.0, 3.0):
            bm_add_box_uv(bm_win, Vector((sx * (w * 0.5 + 0.03), wy, 1.70)), (0.08, 1.25, 1.15))
            bm_add_box_uv(bm_win, Vector((sx * (w * 0.5 + 0.03), wy, 3.80)), (0.08, 1.25, 1.10))
    for sy in (-1, 1):
        for wx in (-2.0, 0.0, 2.0):
            bm_add_box_uv(bm_win, Vector((wx, sy * (d * 0.5 + 0.03), 1.70)), (1.20, 0.08, 1.15))
            bm_add_box_uv(bm_win, Vector((wx, sy * (d * 0.5 + 0.03), 3.80)), (1.20, 0.08, 1.10))
    join_and_name_parts(
        "Lodge_WoodenAlpine",
        [(bm_stone, stone_mat), (bm_wood, lodge_wood_mat), (bm_cedar, cedar_mat), (bm_roof, roof_tile_mat), (bm_snow, roof_snow_mat), (bm_win, warm_win_mat)],
    )

    # 3. Mountain Roadside Shop / Alpine Shokudo
    bm_stone, bm_wood, bm_awning, bm_roof, bm_snow, bm_win = (bmesh.new() for _ in range(6))
    w, d = 6.0, 6.6
    bm_add_box_uv(bm_stone, Vector((0, 0, -1.40)), (w + 0.30, d + 0.30, 3.60))
    bm_add_box_uv(bm_wood, Vector((0, 0, 2.40)), (w, d, 4.10))
    # Storefront awning with snow cap on +X and -X faces
    for sx in (-1, 1):
        bm_add_box_uv(bm_awning, Vector((sx * (w * 0.5 + 0.55), 0, 2.55)), (1.15, d - 0.5, 0.14), rot_euler=(0, sx * 0.28, 0))
        bm_add_box_uv(bm_snow, Vector((sx * (w * 0.5 + 0.55), 0, 2.70)), (1.18, d - 0.45, 0.18), rot_euler=(0, sx * 0.28, 0))
        # Large glowing shopfront glazing + upper residence windows
        bm_add_box_uv(bm_win, Vector((sx * (w * 0.5 + 0.03), 0, 1.45)), (0.08, d - 1.2, 1.55))
        for wy in (-1.6, 1.6):
            bm_add_box_uv(bm_win, Vector((sx * (w * 0.5 + 0.03), wy, 3.55)), (0.08, 1.30, 0.95))
    add_pitched_snow_roof(bm_roof, bm_snow, w, d, eave_z=4.40, ridge_h=2.15, overhang=0.65, snow_thick=0.36)
    join_and_name_parts(
        "Shop_MountainStore",
        [(bm_stone, stone_mat), (bm_wood, plaster_mat), (bm_awning, awning_mat), (bm_roof, roof_tile_mat), (bm_snow, roof_snow_mat), (bm_win, warm_win_mat)],
    )

    # 4. Contemporary Modern Alpine Chalet (Concrete plinth + vertical cedar upper + panoramic warm glass)
    bm_conc, bm_wood, bm_roof, bm_snow, bm_win, bm_metal = (bmesh.new() for _ in range(6))
    w, d = 6.8, 7.6
    bm_add_box_uv(bm_conc, Vector((0, 0, -0.60)), (w + 0.25, d + 0.25, 4.90))  # Deep concrete foundation + ground floor
    bm_add_box_uv(bm_wood, Vector((0, 0, 3.45)), (w + 0.35, d + 0.35, 3.15))   # Cantilevered cedar upper volume
    # Modern mono-pitch standing-seam alpine roof + snow drift
    bm_add_box_uv(bm_roof, Vector((0, 0, 5.45)), (w + 1.4, d + 1.2, 0.24), rot_euler=(0, 0.22, 0))
    bm_add_box_uv(bm_snow, Vector((0, 0, 5.76)), (w + 1.48, d + 1.26, 0.40), rot_euler=(0, 0.22, 0))
    # Expansive warm corner glazing + mullions
    for sx in (-1, 1):
        bm_add_box_uv(bm_win, Vector((sx * (w * 0.5 + 0.19), 0, 3.55)), (0.08, d - 1.4, 1.85))
        bm_add_box_uv(bm_metal, Vector((sx * (w * 0.5 + 0.22), 0, 3.55)), (0.06, 0.10, 1.90))
        bm_add_box_uv(bm_win, Vector((sx * (w * 0.5 + 0.14), 0, 1.15)), (0.08, d - 2.2, 1.10))
    join_and_name_parts(
        "Building_ModernAlpine",
        [(bm_conc, modern_conc_mat), (bm_wood, lodge_wood_mat), (bm_roof, roof_tile_mat), (bm_snow, roof_snow_mat), (bm_win, warm_win_mat), (bm_metal, metal_mat)],
    )

    # 5. Alpine Village Streetlight with Snow-Capped Hood & Warm Amber Lantern
    bm_pole, bm_glow, bm_snow = (bmesh.new() for _ in range(3))
    bm_add_tapered_limb(bm_pole, Vector((0, 0, -1.2)), Vector((0, 0, 4.6)), 0.11, 0.065, segs=8, rings=2)
    bm_add_tapered_limb(bm_pole, Vector((0, 0, 4.45)), Vector((0.85, 0, 4.75)), 0.055, 0.045, segs=6, rings=2, droop=-0.12)
    bm_add_box_uv(bm_pole, Vector((0.92, 0, 4.76)), (0.46, 0.46, 0.10))
    bm_add_box_uv(bm_snow, Vector((0.92, 0, 4.86)), (0.50, 0.50, 0.12))
    bm_add_box_uv(bm_glow, Vector((0.92, 0, 4.52)), (0.30, 0.30, 0.38))
    join_and_name_parts("Prop_Streetlight_Snow", [(bm_pole, metal_mat), (bm_glow, warm_win_mat), (bm_snow, roof_snow_mat)])

    export_blend_and_glb(
        os.path.join(SRC_DIR, "alpine_village.blend"),
        os.path.join(MODEL_DIR, "alpine_village.glb"),
    )


# =============================================================================
# 4. COMPLETE OPERATING ALPINE RAILWAY STATION & INFRASTRUCTURE
# =============================================================================

def build_alpine_station():
    clear_scene()
    stone_mat = make_mat("Mat_StationStone", (0.34, 0.35, 0.38), roughness=0.88)
    wood_mat = make_mat("Mat_StationTimber", (0.28, 0.17, 0.10), roughness=0.72)
    plaster_mat = make_mat("Mat_StationPlaster", (0.86, 0.83, 0.77), roughness=0.84)
    steel_mat = make_mat("Mat_StationSteel", (0.24, 0.28, 0.33), roughness=0.38, metallic=0.82)
    galv_mat = make_mat("Mat_GalvanizedSteel", (0.58, 0.61, 0.65), roughness=0.42, metallic=0.78)
    roof_mat = make_mat("Mat_StationRoof", (0.14, 0.17, 0.22), roughness=0.52, metallic=0.35)
    snow_mat = make_mat("Mat_StationSnow", (0.94, 0.96, 1.00), roughness=0.52)
    warm_glass_mat = make_mat("Mat_StationWarmGlass", (1.0, 0.86, 0.56), roughness=0.14, emission=(1.0, 0.78, 0.36), emission_strength=2.6)
    windbreak_glass_mat = make_mat("Mat_ShelterGlass", (0.76, 0.88, 0.96), roughness=0.08, metallic=0.1, alpha=0.35)
    sign_navy_mat = make_mat("Mat_SignNavy", (0.07, 0.15, 0.28), roughness=0.42)
    sign_face_mat = make_mat("Mat_SignFace", (0.96, 0.97, 0.99), roughness=0.35, emission=(0.95, 0.96, 0.92), emission_strength=0.95)
    sig_green_mat = make_mat("Mat_SignalGreen", (0.12, 0.98, 0.42), roughness=0.2, emission=(0.10, 1.0, 0.45), emission_strength=4.5)
    sig_red_mat = make_mat("Mat_SignalRed", (0.96, 0.16, 0.12), roughness=0.2, emission=(1.0, 0.15, 0.10), emission_strength=1.2)
    insulator_mat = make_mat("Mat_CeramicInsulator", (0.82, 0.84, 0.86), roughness=0.22)

    # 1. Station Main Building (Authentic Japanese Alpine Station House, 14m x 7.2m, deep stone foundation)
    bm_st, bm_wd, bm_pl, bm_rf, bm_sn, bm_gl = (bmesh.new() for _ in range(6))
    w, d = 7.0, 14.4
    bm_add_box_uv(bm_st, Vector((0, 0, -1.25)), (w + 0.5, d + 0.5, 3.60))
    bm_add_box_uv(bm_wd, Vector((0, 0, 1.35)), (w, d, 1.70))
    bm_add_box_uv(bm_pl, Vector((0, 0, 3.10)), (w - 0.08, d - 0.08, 1.85))
    # Structural dark timber pilasters & beams
    for py in (-6.8, -3.4, 0.0, 3.4, 6.8):
        for sx in (-1, 1):
            bm_add_box_uv(bm_wd, Vector((sx * (w * 0.5 + 0.05), py, 2.25)), (0.22, 0.24, 3.55))
    # Steep overhanging alpine station gable roof + snow blanket
    add_pitched_snow_roof(bm_rf, bm_sn, w, d, eave_z=4.00, ridge_h=2.85, overhang=1.05, snow_thick=0.40)
    # Platform-side gabled ticket-hall portico canopy extending toward tracks (+X)
    bm_add_box_uv(bm_rf, Vector((w * 0.5 + 1.25, 0, 3.65)), (2.8, 6.2, 0.18), rot_euler=(0, 0.18, 0))
    bm_add_box_uv(bm_sn, Vector((w * 0.5 + 1.25, 0, 3.88)), (2.86, 6.28, 0.28), rot_euler=(0, 0.18, 0))
    for py in (-2.7, 2.7):
        bm_add_box_uv(bm_wd, Vector((w * 0.5 + 2.35, py, 1.85)), (0.24, 0.24, 3.50))
    # Warm ticket-hall & waiting-room glazed windows
    for py in (-4.8, -1.6, 1.6, 4.8):
        bm_add_box_uv(bm_gl, Vector((w * 0.5 + 0.03, py, 2.10)), (0.08, 2.40, 1.80))
        bm_add_box_uv(bm_gl, Vector((-w * 0.5 - 0.03, py, 2.10)), (0.08, 2.20, 1.50))
    # Station clock face above portico
    bm_add_box_uv(bm_gl, Vector((w * 0.5 + 2.65, 0, 4.20)), (0.14, 0.92, 0.92))
    bm_add_box_uv(bm_wd, Vector((w * 0.5 + 2.58, 0, 4.20)), (0.14, 1.12, 1.12))
    # Stone chimney
    bm_add_box_uv(bm_st, Vector((-1.4, -4.2, 5.8)), (0.85, 0.85, 3.40))
    join_and_name_parts(
        "Station_MainBuilding",
        [(bm_st, stone_mat), (bm_wd, wood_mat), (bm_pl, plaster_mat), (bm_rf, roof_mat), (bm_sn, snow_mat), (bm_gl, warm_glass_mat)],
    )

    # 2. Platform Waiting Shelter & Canopy (18m long, H-beam steel columns, glass windbreak, sloped snow roof, warm lights)
    bm_stl, bm_rf, bm_sn, bm_gl, bm_wb = (bmesh.new() for _ in range(5))
    sh_len = 18.0
    sh_w = 4.4
    # Structural H-beam columns (grounded to platform slab z = -0.3)
    for py in (-7.2, -2.4, 2.4, 7.2):
        bm_add_box_uv(bm_stl, Vector((-1.2, py, 1.85)), (0.24, 0.24, 4.10))
        # Cantilever roof support arm toward tracks
        bm_add_box_uv(bm_stl, Vector((0.35, py, 3.72)), (sh_w, 0.16, 0.22), rot_euler=(0, -0.09, 0))
    # Longitudinal purlins
    for px in (-1.4, 0.4, 2.0):
        bm_add_box_uv(bm_stl, Vector((px, 0, 3.85 + px * 0.09)), (0.12, sh_len, 0.14))
    # Sloped corrugated steel canopy deck + thick snow accumulation on roof
    bm_add_box_uv(bm_rf, Vector((0.35, 0, 4.02)), (sh_w + 0.55, sh_len + 0.6, 0.16), rot_euler=(0, -0.09, 0))
    bm_add_box_uv(bm_sn, Vector((0.35, 0, 4.24)), (sh_w + 0.62, sh_len + 0.68, 0.30), rot_euler=(0, -0.09, 0))
    # Warm under-canopy linear LED / amber platform light fixtures
    for py in (-5.4, -1.8, 1.8, 5.4):
        bm_add_box_uv(bm_gl, Vector((0.55, py, 3.86)), (0.36, 1.85, 0.10))
    # Rear tempered-glass passenger windbreak panels framed in steel
    for py in (-4.8, 0.0, 4.8):
        bm_add_box_uv(bm_wb, Vector((-1.22, py, 1.55)), (0.06, 4.45, 2.40))
        bm_add_box_uv(bm_stl, Vector((-1.22, py, 0.35)), (0.10, 4.65, 0.12))
        bm_add_box_uv(bm_stl, Vector((-1.22, py, 2.78)), (0.10, 4.65, 0.10))
    join_and_name_parts(
        "Station_PlatformShelter",
        [(bm_stl, steel_mat), (bm_rf, roof_mat), (bm_sn, snow_mat), (bm_gl, warm_glass_mat), (bm_wb, windbreak_glass_mat)],
    )

    # 3. Station Waiting Bench (Slatted timber & cast-iron)
    bm_wd, bm_stl, bm_sn = (bmesh.new() for _ in range(3))
    bm_add_box_uv(bm_wd, Vector((0, 0, 0.48)), (0.58, 2.35, 0.08))
    bm_add_box_uv(bm_wd, Vector((-0.26, 0, 0.84)), (0.08, 2.35, 0.46), rot_euler=(0, -0.14, 0))
    bm_add_box_uv(bm_sn, Vector((-0.28, 0, 1.09)), (0.12, 2.25, 0.07))
    for py in (-0.95, 0.0, 0.95):
        bm_add_box_uv(bm_stl, Vector((0, py, 0.25)), (0.54, 0.09, 0.50))
    join_and_name_parts("Station_Bench", [(bm_wd, wood_mat), (bm_stl, steel_mat), (bm_sn, snow_mat)])

    # 4. Illuminated Station Direction & Name Signboard
    bm_stl, bm_nv, bm_fc, bm_sn = (bmesh.new() for _ in range(4))
    for py in (-1.05, 1.05):
        bm_add_box_uv(bm_stl, Vector((0, py, 1.35)), (0.11, 0.11, 2.95))
    bm_add_box_uv(bm_nv, Vector((0, 0, 2.25)), (0.20, 2.45, 1.05))
    bm_add_box_uv(bm_fc, Vector((0.11, 0, 2.25)), (0.04, 2.22, 0.82))
    bm_add_box_uv(bm_fc, Vector((-0.11, 0, 2.25)), (0.04, 2.22, 0.82))
    bm_add_box_uv(bm_sn, Vector((0, 0, 2.84)), (0.28, 2.50, 0.14))
    join_and_name_parts("Station_Signboard", [(bm_stl, steel_mat), (bm_nv, sign_navy_mat), (bm_fc, sign_face_mat), (bm_sn, snow_mat)])

    # 5. Galvanized Steel Railway Overhead Catenary Mast (H-beam + cantilever registration arm + insulators!)
    # Base at origin (0,0,0), mast stands at x=0, cantilever arm reaches toward +X (toward track center at +3.85m!)
    bm_gv, bm_st, bm_ins = (bmesh.new() for _ in range(3))
    bm_add_box_uv(bm_st, Vector((0, 0, -0.35)), (0.58, 0.58, 1.50))  # Concrete foundation pedestal
    # H-beam vertical mast (flanges + web)
    bm_add_box_uv(bm_gv, Vector((0, -0.11, 3.65)), (0.26, 0.04, 6.80))
    bm_add_box_uv(bm_gv, Vector((0, 0.11, 3.65)), (0.26, 0.04, 6.80))
    bm_add_box_uv(bm_gv, Vector((0, 0, 3.65)), (0.05, 0.22, 6.80))
    # Horizontal cantilever arm reaching +4.1m over track center at z = 5.45m (well above carriage roof 3.3m!)
    bm_add_tapered_limb(bm_gv, Vector((0.08, 0, 5.35)), Vector((4.05, 0, 5.35)), 0.048, 0.036, segs=6, rings=1)
    # Upper diagonal tension stay tube
    bm_add_tapered_limb(bm_gv, Vector((0.08, 0, 6.65)), Vector((3.85, 0, 5.40)), 0.038, 0.032, segs=6, rings=1)
    # Lower registration steady arm holding contact wire at z = 4.95m
    bm_add_tapered_limb(bm_gv, Vector((2.65, 0, 5.35)), Vector((3.85, 0, 4.95)), 0.028, 0.022, segs=5, rings=1)
    # Ceramic ribbed insulators near mast & wire clamp
    for ix, iz in [(0.45, 5.35), (0.52, 6.52), (3.85, 5.35)]:
        bm_add_tapered_limb(bm_ins, Vector((ix - 0.16, 0, iz)), Vector((ix + 0.16, 0, iz)), 0.095, 0.095, segs=8, rings=2)
    join_and_name_parts("Railway_CatenaryMast", [(bm_gv, galv_mat), (bm_st, stone_mat), (bm_ins, insulator_mat)])

    # 6. 3-Aspect Japanese Railway Block Signal Mast
    bm_stl, bm_st, bm_grn, bm_red = (bmesh.new() for _ in range(4))
    bm_add_box_uv(bm_st, Vector((0, 0, -0.35)), (0.72, 0.72, 1.40))
    bm_add_tapered_limb(bm_stl, Vector((0, 0, 0.30)), Vector((0, 0, 5.35)), 0.11, 0.085, segs=8, rings=2)
    # Relay equipment cabinet at base
    bm_add_box_uv(bm_stl, Vector((-0.55, 0, 0.92)), (0.65, 0.58, 1.15))
    # Signal head housing & visors facing +Y (toward oncoming train camera!)
    bm_add_box_uv(bm_stl, Vector((0, 0.14, 4.55)), (0.48, 0.36, 1.38))
    bm_add_box_uv(bm_grn, Vector((0, 0.33, 4.92)), (0.24, 0.06, 0.24))  # Green Clear Aspect
    bm_add_box_uv(bm_stl, Vector((0, 0.44, 5.05)), (0.30, 0.24, 0.05))  # Visor hood
    bm_add_box_uv(bm_red, Vector((0, 0.33, 4.18)), (0.22, 0.06, 0.22))  # Red Lower Aspect (dim)
    bm_add_box_uv(bm_stl, Vector((0, 0.44, 4.31)), (0.30, 0.24, 0.05))
    # Service ladder rungs
    for rz in [0.9, 1.4, 1.9, 2.4, 2.9, 3.4, 3.9]:
        bm_add_box_uv(bm_stl, Vector((0, -0.18, rz)), (0.32, 0.04, 0.04))
    join_and_name_parts("Railway_SignalGantry", [(bm_stl, steel_mat), (bm_st, stone_mat), (bm_grn, sig_green_mat), (bm_red, sig_red_mat)])

    export_blend_and_glb(
        os.path.join(SRC_DIR, "alpine_station.blend"),
        os.path.join(MODEL_DIR, "alpine_station.glb"),
    )


if __name__ == "__main__":
    print("=== Building CampusLine Photorealistic Alpine Railway Assets (Blender 4.0) ===")
    build_alpine_mountains()
    build_alpine_trees()
    build_alpine_village()
    build_alpine_station()
    print("=== All 4 Alpine .blend and .glb asset libraries generated! ===")
