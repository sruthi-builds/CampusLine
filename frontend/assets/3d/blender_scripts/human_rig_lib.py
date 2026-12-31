"""
CampusLine Original 3D Character Sculpting & Rigging Library (Blender 4.0+ bpy/bmesh)

Builds anatomically proportioned, smooth-subdivided humanoid meshes with:
- Sculpted cranium, jawline, brow ridge, eye sockets, eyes, nose, lips, ears & hair
- Tailored lofted torso clothing (collars, lapels, buttons, harnesses, satchels)
- Smooth limbs, palms, and individually modeled thumbs + 4 articulated fingers
- Full Blender Armature skeleton with smooth bone vertex weights and NLA animation clips
- Clean PBR Principled BSDF materials (skin, fabric, leather, brass, steel, glass)

All geometry and animations are 100% original procedural Blender creations for CampusLine.
"""

import math
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_pbr_mat(
    name: str,
    color: tuple,
    roughness: float = 0.55,
    metallic: float = 0.0,
    specular: float = 0.5,
    emission: tuple | None = None,
    emission_strength: float = 0.0,
    alpha: float = 1.0,
    coat: float = 0.0,
):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (color[0], color[1], color[2], 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = specular
    if "Coat Weight" in bsdf.inputs and coat > 0:
        bsdf.inputs["Coat Weight"].default_value = coat
    if emission is not None and emission_strength > 0:
        bsdf.inputs["Emission Color"].default_value = (emission[0], emission[1], emission[2], 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    if alpha < 0.999:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND"
        if hasattr(mat, "shadow_method"):
            mat.shadow_method = "NONE"
    return mat


def create_loft_mesh(
    name: str,
    rings: list[tuple[Vector, float, float, float]],
    segments: int = 16,
    cap_bottom: bool = True,
    cap_top: bool = True,
    mat=None,
    subsurf: int = 1,
):
    """
    Create a smooth organic mesh lofted across anatomical cross-section rings.
    Each ring is (center: Vector, rx: float, ry: float, tilt_x: float).
    """
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)

    bm = bmesh.new()
    ring_verts = []
    for center, rx, ry, tilt_x in rings:
        rot = Matrix.Rotation(tilt_x, 3, "X")
        verts = []
        for s in range(segments):
            theta = (2.0 * math.pi * s) / segments
            local = Vector((math.cos(theta) * rx, math.sin(theta) * ry, 0.0))
            world = center + (rot @ local)
            verts.append(bm.verts.new(world))
        ring_verts.append(verts)

    for r in range(len(ring_verts) - 1):
        a = ring_verts[r]
        b = ring_verts[r + 1]
        for s in range(segments):
            s_next = (s + 1) % segments
            bm.faces.new((a[s], a[s_next], b[s_next], b[s]))

    if cap_bottom and len(ring_verts) > 0:
        c_bot = bm.verts.new(rings[0][0] - Vector((0, 0, 0.004)))
        for s in range(segments):
            s_next = (s + 1) % segments
            bm.faces.new((ring_verts[0][s_next], ring_verts[0][s], c_bot))

    if cap_top and len(ring_verts) > 0:
        c_top = bm.verts.new(rings[-1][0] + Vector((0, 0, 0.004)))
        for s in range(segments):
            s_next = (s + 1) % segments
            bm.faces.new((ring_verts[-1][s], ring_verts[-1][s_next], c_top))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    for p in mesh.polygons:
        p.use_smooth = True
    if mat:
        obj.data.materials.append(mat)
    if subsurf > 0:
        mod = obj.modifiers.new(name="Subsurf", type="SUBSURF")
        mod.levels = subsurf
        mod.render_levels = subsurf
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
    return obj


def create_uv_sphere(name: str, center: Vector, scale: tuple, mat=None, segs=16, rings=12):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    bmesh.ops.scale(bm, vec=Vector(scale), verts=bm.verts)
    bmesh.ops.translate(bm, vec=center, verts=bm.verts)
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    if mat:
        obj.data.materials.append(mat)
    return obj


def create_box(name: str, center: Vector, size: tuple, rot_euler=(0, 0, 0), bevel: float = 0.004, mat=None):
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bevel,
            segments=2,
            affect="EDGES",
            clamp_overlap=True,
        )
    rot_m = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=rot_m, verts=bm.verts)
    bmesh.ops.translate(bm, vec=center, verts=bm.verts)
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    if mat:
        obj.data.materials.append(mat)
    return obj


def create_cylinder(name: str, p0: Vector, p1: Vector, r0: float, r1: float, segs=12, mat=None):
    vec = p1 - p0
    length = vec.length
    if length < 1e-5:
        length = 1e-5
    mid = (p0 + p1) * 0.5
    mesh = bpy.data.meshes.new(name)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segs,
        radius1=r0,
        radius2=r1,
        depth=length,
    )
    quat = Vector((0, 0, 1)).rotation_difference(vec.normalized())
    bmesh.ops.transform(bm, matrix=quat.to_matrix().to_4x4(), verts=bm.verts)
    bmesh.ops.translate(bm, vec=mid, verts=bm.verts)
    bm.to_mesh(mesh)
    bm.free()
    for p in mesh.polygons:
        p.use_smooth = True
    if mat:
        obj.data.materials.append(mat)
    return obj


def assign_rigid_bone(obj, bone_name: str):
    vg = obj.vertex_groups.new(name=bone_name)
    vg.add([v.index for v in obj.data.vertices], 1.0, "REPLACE")


def assign_gradient_bones(obj, bone_a: str, bone_b: str, p_a: Vector, p_b: Vector):
    """Smooth linear skin weight blend between bone_a and bone_b along segment p_a -> p_b."""
    vg_a = obj.vertex_groups.get(bone_a) or obj.vertex_groups.new(name=bone_a)
    vg_b = obj.vertex_groups.get(bone_b) or obj.vertex_groups.new(name=bone_b)
    axis = p_b - p_a
    len_sq = max(axis.length_squared, 1e-6)
    for v in obj.data.vertices:
        t = (v.co - p_a).dot(axis) / len_sq
        t = max(0.0, min(1.0, t))
        # Smoothstep for organic joint bending
        w_b = t * t * (3.0 - 2.0 * t)
        w_a = 1.0 - w_b
        if w_a > 0.001:
            vg_a.add([v.index], w_a, "REPLACE")
        if w_b > 0.001:
            vg_b.add([v.index], w_b, "REPLACE")


def build_detailed_hand(side: str, wrist: Vector, skin_mat, sleeve_mat=None):
    """
    Build a realistic sculpted human hand with palm, thumb (2 segments) and 4 distinct fingers
    curved naturally downward/inward. side is 'L' (+X) or 'R' (-X).
    """
    sign = 1.0 if side == "L" else -1.0
    parts = []
    # Wrist cuff transition
    if sleeve_mat:
        cuff = create_cylinder(
            f"Cuff_{side}",
            wrist + Vector((0, 0, 0.032)),
            wrist + Vector((0, 0, -0.002)),
            0.033,
            0.030,
            segs=12,
            mat=sleeve_mat,
        )
        parts.append(cuff)

    # Sculpted palm
    palm_center = wrist + Vector((0.0, -0.006, -0.044))
    palm = create_box(
        f"Palm_{side}",
        palm_center,
        (0.032, 0.068, 0.074),
        rot_euler=(0.05, 0.0, 0.0),
        bevel=0.009,
        mat=skin_mat,
    )
    parts.append(palm)

    # 4 Fingers (index, middle, ring, pinky) along -Y (front) to +Y (back)
    finger_specs = [
        ("Index", -0.025, 0.064, 0.0085),
        ("Middle", -0.008, 0.070, 0.0088),
        ("Ring", 0.009, 0.065, 0.0083),
        ("Pinky", 0.025, 0.052, 0.0074),
    ]
    for fname, y_off, length, rad in finger_specs:
        knuckle = wrist + Vector((0.0, y_off - 0.004, -0.078))
        mid_j = knuckle + Vector((-sign * 0.006, -0.002, -length * 0.54))
        tip = mid_j + Vector((-sign * 0.012, -0.003, -length * 0.46))
        parts.append(create_cylinder(f"{fname}Prox_{side}", knuckle, mid_j, rad, rad * 0.88, segs=8, mat=skin_mat))
        parts.append(create_cylinder(f"{fname}Dist_{side}", mid_j, tip, rad * 0.86, rad * 0.65, segs=8, mat=skin_mat))
        parts.append(create_uv_sphere(f"{fname}Tip_{side}", tip, (rad * 0.66, rad * 0.66, rad * 0.66), mat=skin_mat, segs=8, rings=6))

    # Opposable Thumb (2 segments curving toward palm front)
    thumb_base = wrist + Vector((-sign * 0.012, -0.032, -0.036))
    thumb_mid = thumb_base + Vector((-sign * 0.014, -0.022, -0.022))
    thumb_tip = thumb_mid + Vector((-sign * 0.008, -0.014, -0.024))
    parts.append(create_cylinder(f"ThumbProx_{side}", thumb_base, thumb_mid, 0.010, 0.009, segs=8, mat=skin_mat))
    parts.append(create_cylinder(f"ThumbDist_{side}", thumb_mid, thumb_tip, 0.0088, 0.0072, segs=8, mat=skin_mat))
    parts.append(create_uv_sphere(f"ThumbTip_{side}", thumb_tip, (0.0072, 0.0072, 0.0072), mat=skin_mat, segs=8, rings=6))

    return parts


def build_sculpted_head(
    head_base: Vector,
    skin_mat,
    hair_mat,
    eye_white_mat,
    iris_mat,
    lip_mat,
    hair_style: str = "bun",
    cap_mat=None,
    brass_mat=None,
    goggles_mat=None,
):
    """
    Build an anatomically sculpted human head facing -Y (forward in Blender -> +Z in glTF after export).
    Wait: Blender glTF exporter maps Blender -Y forward to glTF +Z forward! Let's orient face toward -Y!
    """
    parts = []
    # Smooth cranial/jaw loft (Z from neck top up to crown)
    head_rings = [
        (head_base + Vector((0, 0.004, 0.000)), 0.052, 0.056, 0.0),   # jaw under-chin
        (head_base + Vector((0, -0.010, 0.034)), 0.068, 0.082, 0.04), # chin & lower jaw
        (head_base + Vector((0, -0.008, 0.072)), 0.079, 0.094, 0.02), # mouth/cheekbone
        (head_base + Vector((0, -0.004, 0.114)), 0.084, 0.100, 0.0),  # eyes/temples
        (head_base + Vector((0, 0.002, 0.158)), 0.082, 0.098, -0.03), # forehead
        (head_base + Vector((0, 0.008, 0.194)), 0.066, 0.078, -0.05), # upper crown
        (head_base + Vector((0, 0.010, 0.212)), 0.036, 0.044, -0.05), # crown apex
    ]
    parts.append(create_loft_mesh("HeadMesh", head_rings, segments=18, mat=skin_mat, subsurf=1))

    # Sculpted nose bridge & tip (facing -Y)
    nose_top = head_base + Vector((0, -0.096, 0.116))
    nose_tip = head_base + Vector((0, -0.114, 0.088))
    parts.append(create_cylinder("NoseBridge", nose_top, nose_tip, 0.0085, 0.011, segs=10, mat=skin_mat))
    parts.append(create_uv_sphere("NoseTip", nose_tip, (0.012, 0.010, 0.009), mat=skin_mat, segs=10, rings=8))

    # Subtle brow arches, eyes (sclera + iris + upper lid)
    for sign, side in [(-1.0, "R"), (1.0, "L")]:
        ex = sign * 0.031
        ey = -0.090
        ez = 0.114
        parts.append(create_uv_sphere(f"EyeWhite_{side}", head_base + Vector((ex, ey, ez)), (0.013, 0.011, 0.010), mat=eye_white_mat, segs=12, rings=8))
        parts.append(create_uv_sphere(f"Iris_{side}", head_base + Vector((ex, ey - 0.0085, ez)), (0.0068, 0.0045, 0.0068), mat=iris_mat, segs=10, rings=8))
        # Eyebrow arch
        brow_a = head_base + Vector((sign * 0.016, -0.094, 0.132))
        brow_b = head_base + Vector((sign * 0.046, -0.086, 0.129))
        parts.append(create_cylinder(f"Brow_{side}", brow_a, brow_b, 0.0045, 0.0038, segs=8, mat=hair_mat))
        # Sculpted Ears
        parts.append(
            create_uv_sphere(
                f"Ear_{side}",
                head_base + Vector((sign * 0.084, 0.006, 0.104)),
                (0.012, 0.018, 0.028),
                mat=skin_mat,
                segs=10,
                rings=8,
            )
        )

    # Sculpted upper & lower lips with gentle warm smile
    parts.append(create_uv_sphere("UpperLip", head_base + Vector((0, -0.094, 0.064)), (0.024, 0.009, 0.006), mat=lip_mat, segs=12, rings=8))
    parts.append(create_uv_sphere("LowerLip", head_base + Vector((0, -0.093, 0.056)), (0.021, 0.009, 0.0065), mat=lip_mat, segs=12, rings=8))

    # Hair cap & distinctive style
    hair_rings = [
        (head_base + Vector((0, 0.024, 0.086)), 0.084, 0.086, 0.0),
        (head_base + Vector((0, 0.014, 0.132)), 0.088, 0.096, 0.0),
        (head_base + Vector((0, 0.008, 0.174)), 0.085, 0.098, 0.0),
        (head_base + Vector((0, 0.010, 0.206)), 0.068, 0.080, 0.0),
        (head_base + Vector((0, 0.012, 0.222)), 0.036, 0.044, 0.0),
    ]
    parts.append(create_loft_mesh("HairCrown", hair_rings, segments=16, mat=hair_mat, subsurf=1))

    if hair_style == "bun":
        # Sleek station attendant chignon bun + side waves
        parts.append(create_uv_sphere("HairBun", head_base + Vector((0, 0.108, 0.136)), (0.046, 0.042, 0.044), mat=hair_mat, segs=14, rings=10))
        parts.append(create_uv_sphere("HairSweepL", head_base + Vector((0.052, -0.046, 0.168)), (0.042, 0.046, 0.026), mat=hair_mat, segs=12, rings=8))
        parts.append(create_uv_sphere("HairSweepR", head_base + Vector((-0.052, -0.046, 0.168)), (0.042, 0.046, 0.026), mat=hair_mat, segs=12, rings=8))
    elif hair_style == "high_bun":
        # High top-knot bun + soft face-framing bangs
        parts.append(create_uv_sphere("HairHighBun", head_base + Vector((0, 0.032, 0.246)), (0.052, 0.052, 0.048), mat=hair_mat, segs=14, rings=10))
        parts.append(create_uv_sphere("HairBangsL", head_base + Vector((0.046, -0.068, 0.172)), (0.034, 0.030, 0.024), mat=hair_mat, segs=10, rings=8))
        parts.append(create_uv_sphere("HairBangsR", head_base + Vector((-0.046, -0.068, 0.172)), (0.034, 0.030, 0.024), mat=hair_mat, segs=10, rings=8))
    elif hair_style == "long_wavy":
        # Flowing shoulder-length wavy hair cascading behind neck and over shoulders
        parts.append(create_uv_sphere("HairBackWave", head_base + Vector((0, 0.088, 0.070)), (0.092, 0.052, 0.125), mat=hair_mat, segs=14, rings=10))
        parts.append(create_uv_sphere("HairSideL", head_base + Vector((0.082, 0.012, 0.055)), (0.036, 0.048, 0.115), mat=hair_mat, segs=12, rings=8))
        parts.append(create_uv_sphere("HairSideR", head_base + Vector((-0.082, 0.012, 0.055)), (0.036, 0.048, 0.115), mat=hair_mat, segs=12, rings=8))
        parts.append(create_uv_sphere("HairSweepFront", head_base + Vector((0.026, -0.056, 0.184)), (0.064, 0.042, 0.028), mat=hair_mat, segs=12, rings=8))
    elif hair_style == "spiky_fade":
        # Modern campus textured spiky top with clean faded sides
        for sx, sy, sz, rx, rz in [
            (0.0, -0.042, 0.218, 0.042, 0.036),
            (-0.034, -0.026, 0.214, 0.034, 0.032),
            (0.034, -0.026, 0.214, 0.034, 0.032),
            (0.0, 0.012, 0.228, 0.046, 0.034),
        ]:
            parts.append(create_uv_sphere(f"HairSpike_{sx:.2f}_{sy:.2f}", head_base + Vector((sx, sy, sz)), (rx, 0.040, rz), mat=hair_mat, segs=10, rings=8))
    elif hair_style == "curly_afro":
        # Full sculpted curly afro silhouette
        for cx, cy, cz, r in [
            (0.0, 0.012, 0.215, 0.082),
            (-0.066, 0.008, 0.182, 0.064),
            (0.066, 0.008, 0.182, 0.064),
            (0.0, 0.072, 0.175, 0.070),
            (-0.042, -0.044, 0.194, 0.054),
            (0.042, -0.044, 0.194, 0.054),
        ]:
            parts.append(create_uv_sphere(f"HairCurl_{cx:.2f}_{cy:.2f}", head_base + Vector((cx, cy, cz)), (r, r * 0.94, r * 0.90), mat=hair_mat, segs=10, rings=8))
    elif hair_style == "parted_medium":
        # Relaxed center-parted medium campus hair
        parts.append(create_uv_sphere("HairPartL", head_base + Vector((0.058, -0.028, 0.168)), (0.048, 0.062, 0.046), mat=hair_mat, segs=12, rings=8))
        parts.append(create_uv_sphere("HairPartR", head_base + Vector((-0.058, -0.028, 0.168)), (0.048, 0.062, 0.046), mat=hair_mat, segs=12, rings=8))
        parts.append(create_uv_sphere("HairNape", head_base + Vector((0, 0.082, 0.118)), (0.076, 0.044, 0.058), mat=hair_mat, segs=12, rings=8))
    elif hair_style == "short_wavy":
        parts.append(create_uv_sphere("HairFront", head_base + Vector((0.012, -0.056, 0.178)), (0.066, 0.046, 0.028), mat=hair_mat, segs=12, rings=8))

    # Optional railway station attendant cap with brass badge
    if cap_mat is not None:
        cap_rings = [
            (head_base + Vector((0, 0.002, 0.178)), 0.088, 0.100, -0.08),
            (head_base + Vector((0, 0.004, 0.214)), 0.095, 0.108, -0.08),
            (head_base + Vector((0, 0.008, 0.236)), 0.086, 0.098, -0.08),
        ]
        parts.append(create_loft_mesh("StationCap", cap_rings, segments=18, mat=cap_mat, subsurf=1))
        # Visor brim curving forward (-Y)
        parts.append(
            create_box(
                "CapVisor",
                head_base + Vector((0, -0.102, 0.170)),
                (0.138, 0.068, 0.010),
                rot_euler=(0.18, 0, 0),
                bevel=0.004,
                mat=hair_mat,
            )
        )
        if brass_mat is not None:
            parts.append(
                create_cylinder(
                    "CapBand",
                    head_base + Vector((0, 0.002, 0.176)),
                    head_base + Vector((0, 0.002, 0.190)),
                    0.091,
                    0.092,
                    segs=18,
                    mat=brass_mat,
                )
            )
            parts.append(
                create_uv_sphere(
                    "CapBadge",
                    head_base + Vector((0, -0.098, 0.204)),
                    (0.018, 0.008, 0.018),
                    mat=brass_mat,
                    segs=12,
                    rings=8,
                )
            )

    # Optional aviator goggles on forehead for parachutist
    if goggles_mat is not None and brass_mat is not None:
        for sign, side in [(-1.0, "R"), (1.0, "L")]:
            gc = head_base + Vector((sign * 0.036, -0.094, 0.164))
            parts.append(create_uv_sphere(f"GoggleFrame_{side}", gc, (0.025, 0.014, 0.020), mat=brass_mat, segs=12, rings=8))
            parts.append(create_uv_sphere(f"GoggleLens_{side}", gc + Vector((0, -0.007, 0)), (0.019, 0.009, 0.014), mat=goggles_mat, segs=12, rings=8))

    return parts


def build_base_humanoid(
    name_prefix: str,
    skin_rgb: tuple,
    hair_rgb: tuple,
    jacket_rgb: tuple,
    shirt_rgb: tuple,
    pants_rgb: tuple,
    shoe_rgb: tuple,
    accent_rgb: tuple = (0.85, 0.65, 0.18),
    hair_style: str = "short_wavy",
    with_station_cap: bool = False,
    with_goggles: bool = False,
    with_satchel: bool = False,
    with_harness: bool = False,
    slender: bool = False,
):
    """
    Construct a full-height (~1.72m) anatomically proportioned, rigged Blender humanoid with:
    - Armature skeleton (`Hips`, `Spine`, `Chest`, `Neck`, `Head`, `UpperArm/Forearm/Hand.L/R`,
      `Thigh/Shin/Foot.L/R`)
    - Smooth skin-weighted meshes joined into a single clean skinned character mesh (preserving
      multi-material PBR slots!) for optimal single-draw-call WebGL/Mobile GPU performance!
    """
    skin_mat = make_pbr_mat(f"{name_prefix}_Skin", skin_rgb, roughness=0.48, specular=0.45)
    hair_mat = make_pbr_mat(f"{name_prefix}_Hair", hair_rgb, roughness=0.58)
    jacket_mat = make_pbr_mat(f"{name_prefix}_Jacket", jacket_rgb, roughness=0.66)
    shirt_mat = make_pbr_mat(f"{name_prefix}_Shirt", shirt_rgb, roughness=0.62)
    pants_mat = make_pbr_mat(f"{name_prefix}_Pants", pants_rgb, roughness=0.72)
    shoe_mat = make_pbr_mat(f"{name_prefix}_Shoe", shoe_rgb, roughness=0.38, coat=0.25)
    brass_mat = make_pbr_mat(f"{name_prefix}_Brass", accent_rgb, roughness=0.26, metallic=0.88)
    eye_white = make_pbr_mat(f"{name_prefix}_EyeWhite", (0.96, 0.96, 0.96), roughness=0.15)
    iris_mat = make_pbr_mat(f"{name_prefix}_Iris", (0.12, 0.09, 0.07), roughness=0.12)
    lip_mat = make_pbr_mat(f"{name_prefix}_Lip", (skin_rgb[0] * 0.85, skin_rgb[1] * 0.58, skin_rgb[2] * 0.56), roughness=0.42)
    goggles_mat = make_pbr_mat(f"{name_prefix}_Goggles", (0.12, 0.55, 0.78), roughness=0.12, metallic=0.2, coat=0.8) if with_goggles else None
    harness_mat = make_pbr_mat(f"{name_prefix}_Harness", (0.14, 0.16, 0.20), roughness=0.68) if with_harness else None
    leather_mat = make_pbr_mat(f"{name_prefix}_Leather", (0.36, 0.19, 0.10), roughness=0.44, coat=0.15)

    # Joint coordinates (Z-up, meters, feet resting on Z=0, facing -Y)
    sw = 0.185 if slender else 0.215
    hw = 0.095 if slender else 0.105

    J = {
        "hips": Vector((0, 0, 0.94)),
        "spine": Vector((0, 0, 1.14)),
        "chest": Vector((0, 0, 1.38)),
        "neck": Vector((0, 0, 1.46)),
        "head": Vector((0, 0, 1.53)),
        "head_top": Vector((0, 0, 1.75)),
        "sh_L": Vector((sw, 0.0, 1.38)),
        "el_L": Vector((sw + 0.04, 0.015, 1.10)),
        "wr_L": Vector((sw + 0.05, -0.015, 0.85)),
        "ha_L": Vector((sw + 0.05, -0.02, 0.72)),
        "sh_R": Vector((-sw, 0.0, 1.38)),
        "el_R": Vector((-sw - 0.04, 0.015, 1.10)),
        "wr_R": Vector((-sw - 0.05, -0.015, 0.85)),
        "ha_R": Vector((-sw - 0.05, -0.02, 0.72)),
        "hip_L": Vector((hw, 0.0, 0.91)),
        "kn_L": Vector((hw, -0.01, 0.49)),
        "an_L": Vector((hw, 0.01, 0.09)),
        "to_L": Vector((hw, -0.12, 0.03)),
        "hip_R": Vector((-hw, 0.0, 0.91)),
        "kn_R": Vector((-hw, -0.01, 0.49)),
        "an_R": Vector((-hw, 0.01, 0.09)),
        "to_R": Vector((-hw, -0.12, 0.03)),
    }

    # Build Armature
    arm_data = bpy.data.armatures.new(f"{name_prefix}_Armature")
    arm_obj = bpy.data.objects.new(f"{name_prefix}_Armature", arm_data)
    bpy.context.collection.objects.link(arm_obj)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")

    eb = arm_data.edit_bones

    def add_bone(bname, head, tail, parent_name=None):
        b = eb.new(bname)
        b.head = head
        b.tail = tail
        if parent_name:
            b.parent = eb[parent_name]
        return b

    add_bone("Hips", J["hips"], J["spine"])
    add_bone("Spine", J["spine"], J["chest"], "Hips")
    add_bone("Chest", J["chest"], J["neck"], "Spine")
    add_bone("Neck", J["neck"], J["head"], "Chest")
    add_bone("Head", J["head"], J["head_top"], "Neck")

    for s in ("L", "R"):
        add_bone(f"UpperArm.{s}", J[f"sh_{s}"], J[f"el_{s}"], "Chest")
        add_bone(f"Forearm.{s}", J[f"el_{s}"], J[f"wr_{s}"], f"UpperArm.{s}")
        add_bone(f"Hand.{s}", J[f"wr_{s}"], J[f"ha_{s}"], f"Forearm.{s}")
        add_bone(f"Thigh.{s}", J[f"hip_{s}"], J[f"kn_{s}"], "Hips")
        add_bone(f"Shin.{s}", J[f"kn_{s}"], J[f"an_{s}"], f"Thigh.{s}")
        add_bone(f"Foot.{s}", J[f"an_{s}"], J[f"to_{s}"], f"Shin.{s}")

    bpy.ops.object.mode_set(mode="OBJECT")

    # Collect mesh pieces with explicit bone weight assignments
    pieces = []

    # 1. Pelvis / Jacket Skirt / Torso loft
    w_hip = 0.165 if slender else 0.172
    w_waist = 0.132 if slender else 0.155
    w_chest = 0.172 if slender else 0.195
    torso_rings = [
        (Vector((0, 0.005, 0.85)), w_hip, 0.112, 0.0),
        (Vector((0, 0.002, 0.96)), w_hip * 0.96, 0.106, 0.0),
        (Vector((0, 0.0, 1.09)), w_waist, 0.096, 0.0),
        (Vector((0, -0.004, 1.24)), w_chest, 0.114, 0.0),
        (Vector((0, 0.0, 1.38)), sw * 1.02, 0.102, 0.0),
        (Vector((0, 0.004, 1.445)), 0.088, 0.074, 0.0),
    ]
    torso = create_loft_mesh("Torso", torso_rings, segments=18, mat=jacket_mat, subsurf=1)
    assign_gradient_bones(torso, "Hips", "Chest", Vector((0, 0, 0.90)), Vector((0, 0, 1.38)))
    pieces.append(torso)

    # Crisp shirt V-collar + tailored lapels + brass buttons
    shirt_v = create_box("ShirtFront", Vector((0, -0.094, 1.34)), (0.086, 0.036, 0.16), rot_euler=(0.08, 0, 0), bevel=0.006, mat=shirt_mat)
    assign_rigid_bone(shirt_v, "Chest")
    pieces.append(shirt_v)

    for sign, side in [(-1.0, "R"), (1.0, "L")]:
        lapel = create_box(f"Lapel_{side}", Vector((sign * 0.056, -0.104, 1.31)), (0.042, 0.022, 0.17), rot_euler=(0.08, 0, sign * 0.24), bevel=0.004, mat=jacket_mat)
        assign_rigid_bone(lapel, "Chest")
        pieces.append(lapel)

    for bz in (1.21, 1.13, 1.05):
        for bx in (-0.030, 0.030):
            btn = create_uv_sphere(f"Btn_{bx:.2f}_{bz:.2f}", Vector((bx, -0.112, bz)), (0.009, 0.006, 0.009), mat=brass_mat, segs=10, rings=6)
            assign_rigid_bone(btn, "Spine" if bz < 1.15 else "Chest")
            pieces.append(btn)

    # Waist belt & brass buckle
    belt = create_cylinder("Belt", Vector((0, 0, 0.98)), Vector((0, 0, 1.02)), w_waist * 1.03, w_waist * 1.03, segs=18, mat=leather_mat)
    assign_rigid_bone(belt, "Hips")
    pieces.append(belt)
    buckle = create_box("BeltBuckle", Vector((0, -w_waist * 0.72, 1.00)), (0.042, 0.016, 0.038), bevel=0.003, mat=brass_mat)
    assign_rigid_bone(buckle, "Hips")
    pieces.append(buckle)

    # Neck
    neck = create_cylinder("NeckMesh", J["neck"] - Vector((0, 0, 0.02)), J["head"] + Vector((0, 0, 0.02)), 0.054, 0.048, segs=14, mat=skin_mat)
    assign_gradient_bones(neck, "Neck", "Head", J["neck"], J["head"])
    pieces.append(neck)

    # Sculpted Head
    head_parts = build_sculpted_head(
        J["head"],
        skin_mat=skin_mat,
        hair_mat=hair_mat,
        eye_white_mat=eye_white,
        iris_mat=iris_mat,
        lip_mat=lip_mat,
        hair_style=hair_style,
        cap_mat=jacket_mat if with_station_cap else None,
        brass_mat=brass_mat,
        goggles_mat=goggles_mat,
    )
    for hp in head_parts:
        assign_rigid_bone(hp, "Head")
        pieces.append(hp)

    # Arms + Realistic Hands with 5 digits each
    for s in ("L", "R"):
        sh = J[f"sh_{s}"]
        el = J[f"el_{s}"]
        wr = J[f"wr_{s}"]
        # Shoulder deltoid cap
        scap = create_uv_sphere(f"ShoulderCap_{s}", sh, (0.062, 0.058, 0.062), mat=jacket_mat, segs=12, rings=8)
        assign_rigid_bone(scap, f"UpperArm.{s}")
        pieces.append(scap)
        # Upper arm sleeve
        ua = create_cylinder(f"UpperArm_{s}", sh, el, 0.052, 0.042, segs=14, mat=jacket_mat)
        assign_gradient_bones(ua, f"UpperArm.{s}", f"Forearm.{s}", sh, el)
        pieces.append(ua)
        # Elbow smoothness sphere
        ej = create_uv_sphere(f"Elbow_{s}", el, (0.041, 0.041, 0.041), mat=jacket_mat, segs=10, rings=8)
        assign_rigid_bone(ej, f"Forearm.{s}")
        pieces.append(ej)
        # Forearm sleeve
        fa = create_cylinder(f"Forearm_{s}", el, wr, 0.042, 0.032, segs=14, mat=jacket_mat)
        assign_rigid_bone(fa, f"Forearm.{s}")
        pieces.append(fa)
        # Sculpted Hand (palm + thumb + 4 fingers)
        hand_parts = build_detailed_hand(s, wr, skin_mat=skin_mat, sleeve_mat=shirt_mat)
        for hp in hand_parts:
            assign_rigid_bone(hp, f"Hand.{s}")
            pieces.append(hp)

    # Legs + Sculpted Boots/Shoes
    for s in ("L", "R"):
        hip = J[f"hip_{s}"]
        kn = J[f"kn_{s}"]
        an = J[f"an_{s}"]
        to = J[f"to_{s}"]
        th = create_cylinder(f"Thigh_{s}", hip + Vector((0, 0, 0.04)), kn, 0.082, 0.060, segs=14, mat=pants_mat)
        assign_gradient_bones(th, f"Thigh.{s}", f"Shin.{s}", hip, kn)
        pieces.append(th)
        kj = create_uv_sphere(f"Knee_{s}", kn, (0.058, 0.058, 0.058), mat=pants_mat, segs=10, rings=8)
        assign_rigid_bone(kj, f"Shin.{s}")
        pieces.append(kj)
        sn = create_cylinder(f"Shin_{s}", kn, an, 0.058, 0.043, segs=14, mat=pants_mat)
        assign_rigid_bone(sn, f"Shin.{s}")
        pieces.append(sn)
        # Detailed shoe/boot (ankle collar + upper + toe cap + sole)
        shoe_main = create_box(f"Shoe_{s}", (an + to) * 0.5 + Vector((0, -0.01, -0.025)), (0.092, 0.235, 0.072), bevel=0.018, mat=shoe_mat)
        assign_rigid_bone(shoe_main, f"Foot.{s}")
        pieces.append(shoe_main)

    # Optional commuter leather messenger satchel
    if with_satchel:
        strap = create_cylinder("SatchelStrap", Vector((sw * 0.65, -0.09, 1.40)), Vector((-w_hip * 1.15, 0.02, 0.90)), 0.014, 0.014, segs=8, mat=leather_mat)
        assign_rigid_bone(strap, "Spine")
        pieces.append(strap)
        bag = create_box("SatchelBag", Vector((-w_hip * 1.38, 0.04, 0.88)), (0.08, 0.24, 0.21), bevel=0.012, mat=leather_mat)
        assign_rigid_bone(bag, "Hips")
        pieces.append(bag)
        clasp = create_box("SatchelClasp", Vector((-w_hip * 1.62, 0.04, 0.89)), (0.012, 0.036, 0.032), bevel=0.002, mat=brass_mat)
        assign_rigid_bone(clasp, "Hips")
        pieces.append(clasp)

    # Optional skydiving safety harness & dorsal pack
    if with_harness and harness_mat is not None:
        for sign, side in [(-1.0, "R"), (1.0, "L")]:
            strap = create_box(f"HarnessFront_{side}", Vector((sign * 0.088, -0.114, 1.21)), (0.032, 0.014, 0.38), bevel=0.003, mat=harness_mat)
            assign_rigid_bone(strap, "Chest")
            pieces.append(strap)
            ring = create_uv_sphere(f"RiserRing_{side}", Vector((sign * 0.115, 0.01, 1.43)), (0.020, 0.020, 0.020), mat=brass_mat, segs=10, rings=8)
            assign_rigid_bone(ring, "Chest")
            pieces.append(ring)
            leg_s = create_cylinder(f"LegStrap_{side}", Vector((sign * hw, 0, 0.80)), Vector((sign * hw, 0, 0.84)), 0.085, 0.085, segs=14, mat=harness_mat)
            assign_rigid_bone(leg_s, f"Thigh.{side}")
            pieces.append(leg_s)
        chest_b = create_box("HarnessChestStrap", Vector((0, -0.118, 1.24)), (0.19, 0.016, 0.032), bevel=0.003, mat=brass_mat)
        assign_rigid_bone(chest_b, "Chest")
        pieces.append(chest_b)
        pack = create_box("ChutePack", Vector((0, 0.155, 1.22)), (0.26, 0.12, 0.38), bevel=0.025, mat=harness_mat)
        assign_rigid_bone(pack, "Chest")
        pieces.append(pack)

    # Join all character pieces into one single optimized multi-material SkinnedMesh!
    bpy.ops.object.select_all(action="DESELECT")
    for p in pieces:
        p.select_set(True)
    bpy.context.view_layer.objects.active = pieces[0]
    bpy.ops.object.join()
    char_mesh = bpy.context.active_object
    char_mesh.name = f"{name_prefix}_Mesh"

    # Bind character mesh to Armature
    char_mesh.parent = arm_obj
    arm_mod = char_mesh.modifiers.new(name="Armature", type="ARMATURE")
    arm_mod.object = arm_obj

    return arm_obj, char_mesh, J


def set_bone_rot(arm_obj, bone_name: str, rx_deg: float, ry_deg: float, rz_deg: float, frame: int):
    pb = arm_obj.pose.bones[bone_name]
    pb.rotation_mode = "XYZ"
    pb.rotation_euler = (math.radians(rx_deg), math.radians(ry_deg), math.radians(rz_deg))
    pb.keyframe_insert(data_path="rotation_euler", frame=frame)


def set_bone_loc(arm_obj, bone_name: str, loc: tuple, frame: int):
    pb = arm_obj.pose.bones[bone_name]
    pb.location = Vector(loc)
    pb.keyframe_insert(data_path="location", frame=frame)


def set_bone_scale(arm_obj, bone_name: str, scl: tuple, frame: int):
    pb = arm_obj.pose.bones[bone_name]
    pb.scale = Vector(scl)
    pb.keyframe_insert(data_path="scale", frame=frame)


def create_action_and_stash(arm_obj, action_name: str, build_fn, fps: int = 30):
    bpy.context.scene.render.fps = fps
    action = bpy.data.actions.new(name=action_name)
    if not arm_obj.animation_data:
        arm_obj.animation_data_create()
    arm_obj.animation_data.action = action

    # Reset all pose transforms before keying clip
    for pb in arm_obj.pose.bones:
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0.0, 0.0, 0.0)
        pb.location = (0.0, 0.0, 0.0)
        pb.scale = (1.0, 1.0, 1.0)

    build_fn(arm_obj)

    # Smooth Bezier interpolation on all fcurves
    for fc in action.fcurves:
        for kp in fc.keyframe_points:
            kp.interpolation = "BEZIER"
            kp.handle_left_type = "AUTO_CLAMPED"
            kp.handle_right_type = "AUTO_CLAMPED"

    # Push to NLA track so Blender's glTF exporter embeds every named animation clip!
    track = arm_obj.animation_data.nla_tracks.new()
    track.name = action_name
    start_f = int(action.frame_range[0])
    track.strips.new(action_name, start_f, action)
    arm_obj.animation_data.action = None


def export_blend_and_glb(blend_path: str, glb_path: str):
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format="GLB",
        export_yup=True,
        export_apply=False,
        export_animations=True,
        export_nla_strips=True,
        export_nla_strips_merged_animation_name="",
        export_skins=True,
        export_materials="EXPORT",
        export_normals=True,
        export_tangents=False,
    )
    print(f"Exported {blend_path} -> {glb_path}")
