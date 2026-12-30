"""
CampusLine 3D Ferris Wheel Pod Character Generator (Blender 4.0+ headless Python).
Generates 5 ORIGINAL, distinct, casual campus-going human student characters (NOT duplicates
of the train commuter `passenger.glb`) plus rebuilds clean-interior `london_eye_capsule.glb`:

1. pod_student_hoodie.glb   — Cobalt hoodie + backpack + dark joggers + spiky_fade hair (Standing)
2. pod_student_kurta.glb    — Teal casual kurta + saffron dupatta scarf + denim + long_wavy hair (Seated)
3. pod_student_jacket.glb   — Varsity maroon/cream bomber + neck headphones + chinos + curly_afro hair (Standing)
4. pod_student_cardigan.glb — Warm mustard knit cardigan + glasses + canvas tote + high_bun hair (Seated)
5. pod_student_tee.glb      — Olive overshirt over white tee + camera sling + cargo pants + parted_medium hair (Standing)

Run via:
  blender --background --python mobile/assets/3d/blender_scripts/build_pod_characters.py
"""
import math
import os
import sys
import bpy
from mathutils import Vector

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from human_rig_lib import (
    assign_rigid_bone,
    build_base_humanoid,
    clear_scene,
    create_action_and_stash,
    create_box,
    create_cylinder,
    create_uv_sphere,
    export_blend_and_glb,
    make_pbr_mat,
    set_bone_loc,
    set_bone_rot,
)
from build_all_assets import build_london_eye_capsule

ROOT_3D = os.path.dirname(SCRIPT_DIR)
SRC_DIR = os.path.join(ROOT_3D, "source")
MODEL_DIR = os.path.join(ROOT_3D, "models")
os.makedirs(SRC_DIR, exist_ok=True)
os.makedirs(MODEL_DIR, exist_ok=True)


def attach_accessories_to_rig(arm, base_mesh, accessory_specs):
    """Skin accessory meshes rigidly to their target bone and join cleanly into the single skinned mesh."""
    objs = [base_mesh]
    for obj, bone_name in accessory_specs:
        assign_rigid_bone(obj, bone_name)
        mod = obj.modifiers.new(name="Armature", type="ARMATURE")
        mod.object = arm
        obj.parent = arm
        objs.append(obj)

    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = base_mesh
    bpy.ops.object.join()
    return bpy.context.active_object


def apply_standing_idle(arm, action_name: str, head_yaw_a: float, head_yaw_b: float, arm_pose: str = "relaxed"):
    def anim(a):
        for f, hy, sp in [(0, head_yaw_a, -1.5), (45, head_yaw_b, 1.5), (90, head_yaw_a, -1.5)]:
            set_bone_rot(a, "Spine", 1.5, sp, 0, f)
            set_bone_rot(a, "Head", -3, 0, hy, f)
            if arm_pose == "photo":
                set_bone_rot(a, "UpperArm.L", -34, 0, 12, f)
                set_bone_rot(a, "Forearm.L", -64, 0, -14, f)
                set_bone_rot(a, "UpperArm.R", -38, 0, -12, f)
                set_bone_rot(a, "Forearm.R", -68, 0, 14, f)
            elif arm_pose == "casual_lean":
                set_bone_rot(a, "UpperArm.L", -12, 0, 8, f)
                set_bone_rot(a, "Forearm.L", -26, 0, -6, f)
                set_bone_rot(a, "UpperArm.R", -24, 0, -10, f)
                set_bone_rot(a, "Forearm.R", -42, 0, 10, f)
            else:
                set_bone_rot(a, "UpperArm.L", -8, 0, 6, f)
                set_bone_rot(a, "Forearm.L", -18, 0, -4, f)
                set_bone_rot(a, "UpperArm.R", -12, 0, -6, f)
                set_bone_rot(a, "Forearm.R", -22, 0, 4, f)

    create_action_and_stash(arm, action_name, anim)


def apply_seated_pod_idle(arm, action_name: str, head_yaw_a: float, head_yaw_b: float):
    """Natural seated posture on capsule bench (hips lowered so thighs sit flush and feet rest on deck)."""
    def anim(a):
        for f, hy, sw in [(0, head_yaw_a, -1.8), (45, head_yaw_b, 1.8), (90, head_yaw_a, -1.8)]:
            set_bone_loc(a, "Hips", (0, 0, -0.34), f)
            set_bone_rot(a, "Spine", 4, sw, 0, f)
            set_bone_rot(a, "Head", 2, -sw * 0.5, hy, f)
            set_bone_rot(a, "Thigh.L", -86, 0, 5, f)
            set_bone_rot(a, "Thigh.R", -86, 0, -5, f)
            set_bone_rot(a, "Shin.L", 84, 0, 0, f)
            set_bone_rot(a, "Shin.R", 84, 0, 0, f)
            set_bone_rot(a, "UpperArm.L", -24, 0, 8, f)
            set_bone_rot(a, "UpperArm.R", -24, 0, -8, f)
            set_bone_rot(a, "Forearm.L", -52, 0, -10, f)
            set_bone_rot(a, "Forearm.R", -52, 0, 10, f)

    create_action_and_stash(arm, action_name, anim)


def build_pod_student_hoodie():
    clear_scene()
    arm, mesh, J = build_base_humanoid(
        name_prefix="PodHoodie",
        skin_rgb=(0.68, 0.47, 0.34),
        hair_rgb=(0.08, 0.06, 0.05),
        jacket_rgb=(0.15, 0.36, 0.72),  # Cobalt campus hoodie
        shirt_rgb=(0.94, 0.95, 0.98),
        pants_rgb=(0.14, 0.16, 0.21),   # Dark charcoal joggers
        shoe_rgb=(0.92, 0.93, 0.95),    # Clean white sneakers
        accent_rgb=(0.94, 0.94, 0.96),
        hair_style="spiky_fade",
        slender=False,
    )
    hood_mat = make_pbr_mat("PodHoodie_Hood", (0.13, 0.32, 0.66), roughness=0.78)
    pack_mat = make_pbr_mat("PodHoodie_Backpack", (0.20, 0.23, 0.28), roughness=0.72)
    zip_mat = make_pbr_mat("PodHoodie_Zip", (0.95, 0.68, 0.18), roughness=0.35, metallic=0.5)

    hood = create_uv_sphere("HoodCowl", Vector((0, 0.105, 1.43)), (0.145, 0.085, 0.075), mat=hood_mat, segs=12, rings=8)
    pack = create_box("CampusBackpack", Vector((0, 0.215, 1.24)), (0.29, 0.15, 0.36), bevel=0.03, mat=pack_mat)
    pocket = create_box("BackpackPocket", Vector((0, 0.292, 1.15)), (0.23, 0.04, 0.15), bevel=0.015, mat=zip_mat)
    attach_accessories_to_rig(arm, mesh, [(hood, "Chest"), (pack, "Chest"), (pocket, "Chest")])

    apply_standing_idle(arm, "StandingGaze", -14, 16, arm_pose="relaxed")
    export_blend_and_glb(os.path.join(SRC_DIR, "pod_student_hoodie.blend"), os.path.join(MODEL_DIR, "pod_student_hoodie.glb"))


def build_pod_student_kurta():
    clear_scene()
    arm, mesh, J = build_base_humanoid(
        name_prefix="PodKurta",
        skin_rgb=(0.64, 0.44, 0.32),
        hair_rgb=(0.07, 0.05, 0.05),
        jacket_rgb=(0.07, 0.52, 0.54),  # Rich teal casual kurta
        shirt_rgb=(0.98, 0.88, 0.62),   # Embroidered gold collar trim
        pants_rgb=(0.16, 0.24, 0.42),   # Indigo denim
        shoe_rgb=(0.45, 0.26, 0.14),    # Tan sandals/loafers
        accent_rgb=(0.95, 0.68, 0.16),
        hair_style="long_wavy",
        slender=True,
    )
    scarf_mat = make_pbr_mat("PodKurta_Dupatta", (0.92, 0.58, 0.14), roughness=0.72)
    hem_mat = make_pbr_mat("PodKurta_Hem", (0.06, 0.46, 0.48), roughness=0.68)

    scarf_l = create_box("DupattaLeft", Vector((0.125, -0.075, 1.24)), (0.075, 0.035, 0.34), rot_euler=(0.08, 0.0, 0.12), bevel=0.012, mat=scarf_mat)
    scarf_neck = create_uv_sphere("DupattaWrap", Vector((0, -0.02, 1.42)), (0.14, 0.12, 0.045), mat=scarf_mat, segs=12, rings=8)
    kurta_skirt = create_box("KurtaLowerHem", Vector((0, 0.0, 0.86)), (0.31, 0.21, 0.24), bevel=0.03, mat=hem_mat)
    attach_accessories_to_rig(arm, mesh, [(scarf_l, "Chest"), (scarf_neck, "Chest"), (kurta_skirt, "Hips")])

    apply_seated_pod_idle(arm, "SeatedPod", -12, 18)
    export_blend_and_glb(os.path.join(SRC_DIR, "pod_student_kurta.blend"), os.path.join(MODEL_DIR, "pod_student_kurta.glb"))


def build_pod_student_jacket():
    clear_scene()
    arm, mesh, J = build_base_humanoid(
        name_prefix="PodJacket",
        skin_rgb=(0.44, 0.28, 0.20),
        hair_rgb=(0.06, 0.05, 0.05),
        jacket_rgb=(0.56, 0.12, 0.18),  # Varsity maroon bomber jacket
        shirt_rgb=(0.96, 0.94, 0.88),   # Cream graphic tee
        pants_rgb=(0.68, 0.60, 0.46),   # Sand chinos
        shoe_rgb=(0.18, 0.16, 0.15),    # Street sneakers
        accent_rgb=(0.95, 0.88, 0.72),
        hair_style="curly_afro",
        slender=False,
    )
    hp_mat = make_pbr_mat("PodJacket_Headphones", (0.14, 0.15, 0.18), roughness=0.28, metallic=0.4)
    hp_pad = make_pbr_mat("PodJacket_HeadphoneAccent", (0.94, 0.62, 0.12), roughness=0.35, metallic=0.6)

    hp_band = create_uv_sphere("NeckHeadphoneBand", Vector((0, 0.01, 1.45)), (0.115, 0.105, 0.022), mat=hp_mat, segs=12, rings=8)
    hp_l = create_uv_sphere("EarCupL", Vector((0.092, -0.058, 1.44)), (0.030, 0.038, 0.044), mat=hp_pad, segs=10, rings=8)
    hp_r = create_uv_sphere("EarCupR", Vector((-0.092, -0.058, 1.44)), (0.030, 0.038, 0.044), mat=hp_pad, segs=10, rings=8)
    attach_accessories_to_rig(arm, mesh, [(hp_band, "Chest"), (hp_l, "Chest"), (hp_r, "Chest")])

    apply_standing_idle(arm, "StandingLean", -18, 10, arm_pose="casual_lean")
    export_blend_and_glb(os.path.join(SRC_DIR, "pod_student_jacket.blend"), os.path.join(MODEL_DIR, "pod_student_jacket.glb"))


def build_pod_student_cardigan():
    clear_scene()
    arm, mesh, J = build_base_humanoid(
        name_prefix="PodCardigan",
        skin_rgb=(0.82, 0.64, 0.52),
        hair_rgb=(0.24, 0.15, 0.10),
        jacket_rgb=(0.82, 0.58, 0.16),  # Warm mustard knit cardigan
        shirt_rgb=(0.97, 0.96, 0.93),   # Crisp cream blouse
        pants_rgb=(0.15, 0.20, 0.32),   # Navy trousers
        shoe_rgb=(0.30, 0.18, 0.12),    # Brown oxfords
        accent_rgb=(0.88, 0.72, 0.34),
        hair_style="high_bun",
        slender=True,
    )
    frame_mat = make_pbr_mat("PodCardigan_Glasses", (0.14, 0.12, 0.10), roughness=0.25, metallic=0.7)
    tote_mat = make_pbr_mat("PodCardigan_Tote", (0.90, 0.86, 0.76), roughness=0.82)

    gl_l = create_uv_sphere("SpecFrameL", Vector((0.033, -0.097, 1.648)), (0.024, 0.008, 0.019), mat=frame_mat, segs=10, rings=8)
    gl_r = create_uv_sphere("SpecFrameR", Vector((-0.033, -0.097, 1.648)), (0.024, 0.008, 0.019), mat=frame_mat, segs=10, rings=8)
    tote = create_box("CanvasTote", Vector((-0.23, 0.02, 0.88)), (0.08, 0.24, 0.28), bevel=0.015, mat=tote_mat)
    attach_accessories_to_rig(arm, mesh, [(gl_l, "Head"), (gl_r, "Head"), (tote, "Hips")])

    apply_seated_pod_idle(arm, "SeatedPod", -16, 14)
    export_blend_and_glb(os.path.join(SRC_DIR, "pod_student_cardigan.blend"), os.path.join(MODEL_DIR, "pod_student_cardigan.glb"))


def build_pod_student_tee():
    clear_scene()
    arm, mesh, J = build_base_humanoid(
        name_prefix="PodTee",
        skin_rgb=(0.76, 0.56, 0.42),
        hair_rgb=(0.14, 0.10, 0.08),
        jacket_rgb=(0.28, 0.40, 0.26),  # Olive campus overshirt
        shirt_rgb=(0.96, 0.96, 0.96),   # White crew tee
        pants_rgb=(0.24, 0.23, 0.21),   # Slate cargo trousers
        shoe_rgb=(0.26, 0.34, 0.24),    # Olive/white trainers
        accent_rgb=(0.82, 0.84, 0.86),
        hair_style="parted_medium",
        slender=False,
    )
    cam_body_mat = make_pbr_mat("PodTee_CameraBody", (0.14, 0.15, 0.17), roughness=0.35, metallic=0.6)
    cam_lens_mat = make_pbr_mat("PodTee_CameraLens", (0.76, 0.78, 0.82), roughness=0.18, metallic=0.9)

    cam_body = create_box("VintageCamera", Vector((0.0, -0.175, 1.18)), (0.13, 0.07, 0.085), bevel=0.008, mat=cam_body_mat)
    cam_lens = create_cylinder("CameraLens", Vector((0.0, -0.21, 1.18)), Vector((0.0, -0.265, 1.18)), 0.032, 0.030, segs=12, mat=cam_lens_mat)
    attach_accessories_to_rig(arm, mesh, [(cam_body, "Chest"), (cam_lens, "Chest")])

    apply_standing_idle(arm, "StandingPhoto", -10, 20, arm_pose="photo")
    export_blend_and_glb(os.path.join(SRC_DIR, "pod_student_tee.blend"), os.path.join(MODEL_DIR, "pod_student_tee.glb"))


if __name__ == "__main__":
    print("[CampusLine3D] Rebuilding clean london_eye_capsule + 5 NEW distinct Ferris Wheel pod characters...")
    build_london_eye_capsule()
    build_pod_student_hoodie()
    build_pod_student_kurta()
    build_pod_student_jacket()
    build_pod_student_cardigan()
    build_pod_student_tee()
    print("[CampusLine3D] ALL 6 POD MODELS EXPORTED SUCCESSFULLY!")
