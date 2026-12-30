"""
CampusLine Master Blender 4.0 Asset Generator
Run with:
  blender --background --python mobile/assets/3d/blender_scripts/build_all_assets.py

Generates original Blender (.blend) source files in mobile/assets/3d/source/
and optimized binary glTF 2.0 (.glb) models in mobile/assets/3d/models/:
  1. attendant.glb          (Rigged Railway Ticket Counter Attendant + Idle / ReachTearHandOver)
  2. parachutist.glb        (Rigged Parachutist + Articulated Canopy + Connected Lines + Jump/Deploy/Descend/Land)
  3. passenger.glb          (Rigged Station & Carriage Commuter + Walk / WaitIdle / Seated)
  4. london_eye_capsule.glb (High-Detail Glass Observation Capsule + Interior Deck, Bench & Silhouettes)
  5. train_locomotive.glb   (High-Detail Express Train Carriage + Bogies, Doors, Windows, Roof Pantograph)
"""

import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from human_rig_lib import (
    clear_scene,
    make_pbr_mat,
    create_loft_mesh,
    create_uv_sphere,
    create_box,
    create_cylinder,
    assign_rigid_bone,
    assign_gradient_bones,
    build_base_humanoid,
    set_bone_rot,
    set_bone_loc,
    set_bone_scale,
    create_action_and_stash,
    export_blend_and_glb,
)

ASSETS_ROOT = os.path.dirname(SCRIPT_DIR)
SRC_DIR = os.path.join(ASSETS_ROOT, "source")
MODEL_DIR = os.path.join(ASSETS_ROOT, "models")
os.makedirs(SRC_DIR, exist_ok=True)
os.makedirs(MODEL_DIR, exist_ok=True)


# =============================================================================
# 1. GRAND STATION TICKET COUNTER ATTENDANT
# =============================================================================
def build_attendant():
    clear_scene()
    arm, mesh, J = build_base_humanoid(
        name_prefix="Attendant",
        skin_rgb=(0.76, 0.56, 0.43),
        hair_rgb=(0.09, 0.07, 0.06),
        jacket_rgb=(0.11, 0.17, 0.34),  # Grand Heritage Navy uniform
        shirt_rgb=(0.97, 0.95, 0.90),   # Crisp ivory collar shirt
        pants_rgb=(0.09, 0.12, 0.22),
        shoe_rgb=(0.12, 0.08, 0.06),
        accent_rgb=(0.88, 0.68, 0.22),  # Polished station brass
        hair_style="bun",
        with_station_cap=True,
        slender=True,
    )

    # Add a dedicated bone for the torn paper ticket held in the right hand!
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.data.edit_bones
    tbone = eb.new("TicketStub")
    tbone.head = J["ha_R"] + Vector((0.0, -0.02, 0.0))
    tbone.tail = J["ha_R"] + Vector((0.0, -0.14, 0.0))
    tbone.parent = eb["Hand.R"]
    bpy.ops.object.mode_set(mode="OBJECT")

    # Sculpted crisp cream/gold perforated boarding ticket mesh bound to TicketStub bone
    paper_mat = make_pbr_mat("Attendant_TicketPaper", (0.98, 0.92, 0.72), roughness=0.78)
    gold_stripe = make_pbr_mat("Attendant_TicketGold", (0.85, 0.54, 0.12), roughness=0.42, metallic=0.35)
    ticket_body = create_box("TicketMesh", J["ha_R"] + Vector((0.0, -0.06, -0.01)), (0.095, 0.145, 0.004), bevel=0.001, mat=paper_mat)
    ticket_band = create_box("TicketBand", J["ha_R"] + Vector((0.0, -0.085, -0.0075)), (0.092, 0.028, 0.004), bevel=0.0005, mat=gold_stripe)
    assign_rigid_bone(ticket_body, "TicketStub")
    assign_rigid_bone(ticket_band, "TicketStub")

    bpy.ops.object.select_all(action="DESELECT")
    ticket_body.select_set(True)
    ticket_band.select_set(True)
    bpy.context.view_layer.objects.active = ticket_body
    bpy.ops.object.join()
    ticket_obj = bpy.context.active_object
    ticket_obj.name = "Attendant_Ticket"
    ticket_obj.parent = arm
    tmod = ticket_obj.modifiers.new(name="Armature", type="ARMATURE")
    tmod.object = arm

    # Action 1: Attentive Breathing Idle (0..90 frames @ 30fps = 3s loop)
    def anim_idle(a):
        for f, chest_x, head_z, arm_x in [
            (0, 0.0, 0.0, -18.0),
            (30, 2.5, 6.0, -22.0),
            (60, 0.5, -5.0, -17.0),
            (90, 0.0, 0.0, -18.0),
        ]:
            set_bone_rot(a, "Chest", chest_x, 0, 0, f)
            set_bone_rot(a, "Head", -2.0, 0, head_z, f)
            set_bone_rot(a, "UpperArm.L", arm_x, 0, 12.0, f)
            set_bone_rot(a, "Forearm.L", -48.0, 0, -15.0, f)
            set_bone_rot(a, "UpperArm.R", arm_x, 0, -12.0, f)
            set_bone_rot(a, "Forearm.R", -48.0, 0, 15.0, f)
            set_bone_scale(a, "TicketStub", (0.001, 0.001, 0.001), f)

    # Action 2: Reach -> Grip -> Tear Perforation -> Hand Ticket Toward Camera (0..54 frames = 1.8s)
    def anim_reach_tear_hand(a):
        # Frame 0: Ready behind counter
        set_bone_rot(a, "Spine", 0, 0, 0, 0)
        set_bone_rot(a, "Head", 0, 0, 0, 0)
        set_bone_rot(a, "UpperArm.R", -18, 0, -10, 0)
        set_bone_rot(a, "Forearm.R", -45, 0, 15, 0)
        set_bone_rot(a, "UpperArm.L", -18, 0, 10, 0)
        set_bone_rot(a, "Forearm.L", -45, 0, -15, 0)
        set_bone_scale(a, "TicketStub", (0.001, 0.001, 0.001), 0)

        # Frame 14: Lean slightly forward, both hands reach down to ticket bundle on counter
        set_bone_rot(a, "Spine", 11, 0, -5, 14)
        set_bone_rot(a, "Head", 14, 0, -8, 14)
        set_bone_rot(a, "UpperArm.R", -58, 0, 14, 14)
        set_bone_rot(a, "Forearm.R", -28, 0, 22, 14)
        set_bone_rot(a, "Hand.R", -12, 0, 0, 14)
        set_bone_rot(a, "UpperArm.L", -52, 0, -14, 14)
        set_bone_rot(a, "Forearm.L", -36, 0, -24, 14)
        set_bone_scale(a, "TicketStub", (0.001, 0.001, 0.001), 13)
        set_bone_scale(a, "TicketStub", (1.0, 1.0, 1.0), 15)

        # Frame 26: Crisp upward-right tear snap while left hand holds roll steady!
        set_bone_rot(a, "Spine", 6, 0, 4, 26)
        set_bone_rot(a, "Head", 4, 0, 2, 26)
        set_bone_rot(a, "UpperArm.R", -46, 0, -24, 26)
        set_bone_rot(a, "Forearm.R", -62, 0, 12, 26)
        set_bone_rot(a, "Hand.R", 18, 0, -14, 26)
        set_bone_rot(a, "UpperArm.L", -46, 0, -8, 26)
        set_bone_rot(a, "Forearm.L", -38, 0, -18, 26)
        set_bone_scale(a, "TicketStub", (1.08, 1.08, 1.08), 26)

        # Frame 42: Graceful full arm extension forward handing torn ticket to viewer!
        set_bone_rot(a, "Spine", 9, 0, 0, 42)
        set_bone_rot(a, "Head", -3, 0, 0, 42)
        set_bone_rot(a, "UpperArm.R", -84, 0, 8, 42)
        set_bone_rot(a, "Forearm.R", -12, 0, 8, 42)
        set_bone_rot(a, "Hand.R", 12, 0, 0, 42)
        set_bone_rot(a, "UpperArm.L", -20, 0, 14, 42)
        set_bone_rot(a, "Forearm.L", -52, 0, -12, 42)
        set_bone_scale(a, "TicketStub", (1.25, 1.25, 1.25), 42)

        # Frame 54: Hold presentation cleanly
        set_bone_rot(a, "Spine", 8, 0, 0, 54)
        set_bone_rot(a, "Head", -2, 0, 2, 54)
        set_bone_rot(a, "UpperArm.R", -82, 0, 8, 54)
        set_bone_rot(a, "Forearm.R", -14, 0, 8, 54)
        set_bone_rot(a, "Hand.R", 14, 0, 0, 54)
        set_bone_scale(a, "TicketStub", (1.25, 1.25, 1.25), 54)

    create_action_and_stash(arm, "Idle", anim_idle)
    create_action_and_stash(arm, "ReachTearHandOver", anim_reach_tear_hand)

    export_blend_and_glb(
        os.path.join(SRC_DIR, "attendant.blend"),
        os.path.join(MODEL_DIR, "attendant.glb"),
    )


# =============================================================================
# 2. TRAVEL PARACHUTIST WITH ARTICULATED CANOPY & CONNECTED SUSPENSION LINES
# =============================================================================
def build_parachutist():
    clear_scene()
    arm, mesh, J = build_base_humanoid(
        name_prefix="Parachutist",
        skin_rgb=(0.78, 0.58, 0.45),
        hair_rgb=(0.14, 0.09, 0.06),
        jacket_rgb=(0.72, 0.24, 0.14),  # Heritage terracotta/crimson flight bomber jacket
        shirt_rgb=(0.95, 0.92, 0.84),
        pants_rgb=(0.16, 0.21, 0.30),   # Slate expedition trousers
        shoe_rgb=(0.24, 0.14, 0.08),    # Leather boots
        accent_rgb=(0.92, 0.72, 0.22),
        hair_style="short_wavy",
        with_goggles=True,
        with_harness=True,
        slender=False,
    )

    # Extend Armature with CanopyRoot + Left/Right Wingtip bones (parented to Chest!)
    canopy_center_z = 3.55
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.data.edit_bones
    c_root = eb.new("CanopyRoot")
    c_root.head = Vector((0, 0.05, 1.46))
    c_root.tail = Vector((0, 0.05, canopy_center_z))
    c_root.parent = eb["Chest"]

    c_left = eb.new("CanopyWing.L")
    c_left.head = Vector((0.35, 0.05, canopy_center_z))
    c_left.tail = Vector((1.55, 0.05, canopy_center_z - 0.32))
    c_left.parent = c_root

    c_right = eb.new("CanopyWing.R")
    c_right.head = Vector((-0.35, 0.05, canopy_center_z))
    c_right.tail = Vector((-1.55, 0.05, canopy_center_z - 0.32))
    c_right.parent = c_root
    bpy.ops.object.mode_set(mode="OBJECT")

    # Build curved 10-cell ram-air / heritage expedition parachute canopy (alternating ripstop panels)
    mat_gold = make_pbr_mat("Canopy_Gold", (0.94, 0.65, 0.14), roughness=0.48, specular=0.6)
    mat_ivory = make_pbr_mat("Canopy_Ivory", (0.97, 0.95, 0.89), roughness=0.52, specular=0.55)
    mat_azure = make_pbr_mat("Canopy_Azure", (0.06, 0.45, 0.76), roughness=0.48, specular=0.6)
    mat_line = make_pbr_mat("Canopy_Line", (0.85, 0.85, 0.88), roughness=0.6, metallic=0.1)

    canopy_pieces = []
    num_cells = 10
    span = 3.1
    chord = 1.18
    arch_r = 2.6

    skirt_anchors = []  # (point_world, bone_name)

    for ci in range(num_cells):
        u0 = -0.5 + ci / num_cells
        u1 = -0.5 + (ci + 1) / num_cells
        u_mid = 0.5 * (u0 + u1)
        mat = mat_gold if ci % 3 == 0 else (mat_ivory if ci % 3 == 1 else mat_azure)

        bm = bmesh.new()
        cell_mesh = bpy.data.meshes.new(f"CanopyCell_{ci}")
        cell_obj = bpy.data.objects.new(f"CanopyCell_{ci}", cell_mesh)
        bpy.context.collection.objects.link(cell_obj)

        # Build an inflated airfoil pillow cell (upper + lower surface)
        cols = 4
        rows = 6
        top_grid = []
        bot_grid = []
        for r in range(rows + 1):
            v_t = r / rows  # 0 = leading edge (-Y), 1 = trailing edge (+Y)
            y_pos = (v_t - 0.5) * chord
            airfoil_thick = math.sin(v_t * math.pi) * 0.17
            top_row = []
            bot_row = []
            for c in range(cols + 1):
                u = u0 + (u1 - u0) * (c / cols)
                angle = u * (span / arch_r)
                x_pos = math.sin(angle) * arch_r
                z_arch = canopy_center_z - (arch_r - math.cos(angle) * arch_r)
                cell_puff = math.sin((c / cols) * math.pi) * 0.045
                top_row.append(bm.verts.new(Vector((x_pos, y_pos, z_arch + airfoil_thick + cell_puff))))
                bot_row.append(bm.verts.new(Vector((x_pos, y_pos, z_arch - airfoil_thick * 0.25))))
            top_grid.append(top_row)
            bot_grid.append(bot_row)

        for r in range(rows):
            for c in range(cols):
                bm.faces.new((top_grid[r][c], top_grid[r][c + 1], top_grid[r + 1][c + 1], top_grid[r + 1][c]))
                bm.faces.new((bot_grid[r][c + 1], bot_grid[r][c], bot_grid[r + 1][c], bot_grid[r + 1][c + 1]))
        # Close rib sides
        for r in range(rows):
            bm.faces.new((top_grid[r][0], top_grid[r + 1][0], bot_grid[r + 1][0], bot_grid[r][0]))
            bm.faces.new((top_grid[r + 1][cols], top_grid[r][cols], bot_grid[r][cols], bot_grid[r + 1][cols]))

        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(cell_mesh)
        bm.free()
        for p in cell_mesh.polygons:
            p.use_smooth = True
        cell_obj.data.materials.append(mat)

        bone_target = "CanopyWing.L" if u_mid > 0.12 else ("CanopyWing.R" if u_mid < -0.12 else "CanopyRoot")
        assign_rigid_bone(cell_obj, bone_target)
        canopy_pieces.append(cell_obj)

        # Record 2 attachment anchors on underside (front & back line) every 2nd rib
        if ci in (0, 2, 4, 5, 7, 9):
            angle = u_mid * (span / arch_r)
            ax = math.sin(angle) * arch_r
            az = canopy_center_z - (arch_r - math.cos(angle) * arch_r) - 0.03
            skirt_anchors.append((Vector((ax, -0.34, az)), bone_target))
            skirt_anchors.append((Vector((ax, 0.34, az)), bone_target))

    # Build 12 physical suspension lines smoothly skinned from Chest riser rings -> Canopy skirt!
    riser_L = Vector((0.12, 0.01, 1.44))
    riser_R = Vector((-0.12, 0.01, 1.44))
    for idx, (top_pt, canopy_bone) in enumerate(skirt_anchors):
        riser = riser_L if top_pt.x >= 0 else riser_R
        line_obj = create_cylinder(f"SuspLine_{idx}", riser, top_pt, 0.0055, 0.0045, segs=6, mat=mat_line)
        # Smooth skin weight gradient: bottom vertices stay 100% locked to Chest harness,
        # top vertices stay 100% locked to Canopy bone! Lines NEVER disconnect!
        assign_gradient_bones(line_obj, "Chest", canopy_bone, riser, top_pt)
        canopy_pieces.append(line_obj)

    # Join canopy + lines into one skinned object attached to Armature
    bpy.ops.object.select_all(action="DESELECT")
    for p in canopy_pieces:
        p.select_set(True)
    bpy.context.view_layer.objects.active = canopy_pieces[0]
    bpy.ops.object.join()
    canopy_obj = bpy.context.active_object
    canopy_obj.name = "Parachute_Canopy_And_Lines"
    canopy_obj.parent = arm
    cmod = canopy_obj.modifiers.new(name="Armature", type="ARMATURE")
    cmod.object = arm

    # --- Skeletal Animation Clips ---
    # 1. Jump (0..24 frames): leaps out of glass pod, arms spread, canopy stowed inside pack
    def anim_jump(a):
        for f, pitch, arm_z, leg_x in [(0, 12, 20, -25), (12, 48, 65, -45), (24, 58, 72, -32)]:
            set_bone_rot(a, "Hips", pitch, 0, 0, f)
            set_bone_rot(a, "UpperArm.L", -35, 0, arm_z, f)
            set_bone_rot(a, "UpperArm.R", -35, 0, -arm_z, f)
            set_bone_rot(a, "Forearm.L", -28, 0, 0, f)
            set_bone_rot(a, "Forearm.R", -28, 0, 0, f)
            set_bone_rot(a, "Thigh.L", leg_x, 0, 10, f)
            set_bone_rot(a, "Thigh.R", leg_x * 0.7, 0, -10, f)
            set_bone_rot(a, "Shin.L", 45, 0, 0, f)
            set_bone_rot(a, "Shin.R", 52, 0, 0, f)
            set_bone_scale(a, "CanopyRoot", (0.01, 0.01, 0.01), f)

    # 2. Deploy (0..24 frames): canopy inflates & blossoms overhead, jumper jerks upright grasping toggles!
    def anim_deploy(a):
        # Frame 0: freefall start
        set_bone_rot(a, "Hips", 55, 0, 0, 0)
        set_bone_scale(a, "CanopyRoot", (0.03, 0.03, 0.05), 0)
        set_bone_rot(a, "CanopyWing.L", 0, -35, 0, 0)
        set_bone_rot(a, "CanopyWing.R", 0, 35, 0, 0)
        set_bone_rot(a, "UpperArm.L", -50, 0, 50, 0)
        set_bone_rot(a, "UpperArm.R", -50, 0, -50, 0)

        # Frame 10: Canopy shoots upward and expands rapidly
        set_bone_rot(a, "Hips", 14, 0, 0, 10)
        set_bone_scale(a, "CanopyRoot", (0.72, 0.72, 0.92), 10)
        set_bone_rot(a, "CanopyWing.L", 0, -12, 0, 10)
        set_bone_rot(a, "CanopyWing.R", 0, 12, 0, 10)
        set_bone_rot(a, "UpperArm.L", -138, 0, 22, 10)
        set_bone_rot(a, "UpperArm.R", -138, 0, -22, 10)
        set_bone_rot(a, "Forearm.L", -35, 0, -18, 10)
        set_bone_rot(a, "Forearm.R", -35, 0, 18, 10)

        # Frame 24: Full buoyant canopy arch + hands on steering toggles
        set_bone_rot(a, "Hips", 4, 0, 0, 24)
        set_bone_scale(a, "CanopyRoot", (1.0, 1.0, 1.0), 24)
        set_bone_rot(a, "CanopyWing.L", 0, 0, 0, 24)
        set_bone_rot(a, "CanopyWing.R", 0, 0, 0, 24)
        set_bone_rot(a, "UpperArm.L", -148, 0, 14, 24)
        set_bone_rot(a, "UpperArm.R", -148, 0, -14, 24)
        set_bone_rot(a, "Forearm.L", -28, 0, -20, 24)
        set_bone_rot(a, "Forearm.R", -28, 0, 20, 24)
        set_bone_rot(a, "Thigh.L", -14, 0, 5, 24)
        set_bone_rot(a, "Thigh.R", -8, 0, -5, 24)
        set_bone_rot(a, "Shin.L", 22, 0, 0, 24)
        set_bone_rot(a, "Shin.R", 16, 0, 0, 24)

    # 3. Descend (0..60 frames loop): gentle aerodynamic sway & leg pendulum
    def anim_descend(a):
        for f, sway, l_leg, r_leg, wing in [
            (0, -6, -12, -6, 3),
            (30, 6, -6, -14, -3),
            (60, -6, -12, -6, 3),
        ]:
            set_bone_rot(a, "Hips", 4, sway, 0, f)
            set_bone_rot(a, "CanopyRoot", -2, -sway * 0.4, 0, f)
            set_bone_rot(a, "CanopyWing.L", 0, wing, 0, f)
            set_bone_rot(a, "CanopyWing.R", 0, wing, 0, f)
            set_bone_scale(a, "CanopyRoot", (1.0, 1.0, 1.0), f)
            set_bone_rot(a, "UpperArm.L", -148, 0, 14, f)
            set_bone_rot(a, "UpperArm.R", -148, 0, -14, f)
            set_bone_rot(a, "Forearm.L", -28, 0, -20, f)
            set_bone_rot(a, "Forearm.R", -28, 0, 20, f)
            set_bone_rot(a, "Thigh.L", l_leg, 0, 4, f)
            set_bone_rot(a, "Thigh.R", r_leg, 0, -4, f)
            set_bone_rot(a, "Shin.L", 18, 0, 0, f)
            set_bone_rot(a, "Shin.R", 18, 0, 0, f)

    # 4. Land (0..30 frames): athletic knee-bend landing & canopy settling behind
    def anim_land(a):
        # Frame 0: Touchdown crouch
        set_bone_loc(a, "Hips", (0, 0, -0.22), 0)
        set_bone_rot(a, "Hips", 14, 0, 0, 0)
        set_bone_rot(a, "Thigh.L", -52, 0, 6, 0)
        set_bone_rot(a, "Thigh.R", -48, 0, -6, 0)
        set_bone_rot(a, "Shin.L", 68, 0, 0, 0)
        set_bone_rot(a, "Shin.R", 64, 0, 0, 0)
        set_bone_rot(a, "UpperArm.L", -70, 0, 24, 0)
        set_bone_rot(a, "UpperArm.R", -70, 0, -24, 0)
        set_bone_rot(a, "CanopyRoot", 24, 0, 0, 0)
        set_bone_scale(a, "CanopyRoot", (0.92, 0.92, 0.92), 0)

        # Frame 18: Stand tall triumphantly, arms out presenting confirmation
        set_bone_loc(a, "Hips", (0, 0, 0.0), 18)
        set_bone_rot(a, "Hips", 0, 0, 0, 18)
        set_bone_rot(a, "Thigh.L", 0, 0, 3, 18)
        set_bone_rot(a, "Thigh.R", 0, 0, -3, 18)
        set_bone_rot(a, "Shin.L", 0, 0, 0, 18)
        set_bone_rot(a, "Shin.R", 0, 0, 0, 18)
        set_bone_rot(a, "UpperArm.L", -58, 0, 16, 18)
        set_bone_rot(a, "UpperArm.R", -58, 0, -16, 18)
        set_bone_rot(a, "Forearm.L", -35, 0, -12, 18)
        set_bone_rot(a, "Forearm.R", -35, 0, 12, 18)
        set_bone_rot(a, "CanopyRoot", 62, 0, 0, 18)
        set_bone_scale(a, "CanopyRoot", (0.55, 0.45, 0.55), 18)

        # Frame 30: Hold upright confident stance
        set_bone_loc(a, "Hips", (0, 0, 0.0), 30)
        set_bone_rot(a, "CanopyRoot", 78, 0, 0, 30)
        set_bone_scale(a, "CanopyRoot", (0.42, 0.30, 0.42), 30)

    create_action_and_stash(arm, "Jump", anim_jump)
    create_action_and_stash(arm, "Deploy", anim_deploy)
    create_action_and_stash(arm, "Descend", anim_descend)
    create_action_and_stash(arm, "Land", anim_land)

    export_blend_and_glb(
        os.path.join(SRC_DIR, "parachutist.blend"),
        os.path.join(MODEL_DIR, "parachutist.glb"),
    )


# =============================================================================
# 3. STATION PLATFORM & CARRIAGE COMMUTER PASSENGER
# =============================================================================
def build_passenger():
    clear_scene()
    arm, mesh, J = build_base_humanoid(
        name_prefix="Passenger",
        skin_rgb=(0.74, 0.55, 0.42),
        hair_rgb=(0.11, 0.08, 0.06),
        jacket_rgb=(0.24, 0.34, 0.46),  # Tailored commuter coat
        shirt_rgb=(0.92, 0.90, 0.85),
        pants_rgb=(0.18, 0.19, 0.22),
        shoe_rgb=(0.18, 0.11, 0.08),
        accent_rgb=(0.76, 0.62, 0.28),
        hair_style="short_wavy",
        with_satchel=True,
        slender=False,
    )

    # Action 1: Natural Walk Cycle (0..36 frames = 1.2s loop)
    def anim_walk(a):
        steps = [
            (0, 24, -24, 8, 22, -20, 20, 0.02),
            (9, 0, 0, 18, 12, 0, 0, -0.02),
            (18, -24, 24, 22, 8, 20, -20, 0.02),
            (27, 0, 0, 12, 18, 0, 0, -0.02),
            (36, 24, -24, 8, 22, -20, 20, 0.02),
        ]
        for f, tl, tr, sl, sr, al, ar, bob in steps:
            set_bone_loc(a, "Hips", (0, 0, bob), f)
            set_bone_rot(a, "Thigh.L", tl, 0, 0, f)
            set_bone_rot(a, "Thigh.R", tr, 0, 0, f)
            set_bone_rot(a, "Shin.L", sl, 0, 0, f)
            set_bone_rot(a, "Shin.R", sr, 0, 0, f)
            set_bone_rot(a, "UpperArm.L", al, 0, 4, f)
            set_bone_rot(a, "UpperArm.R", ar, 0, -4, f)
            set_bone_rot(a, "Forearm.L", -18, 0, 0, f)
            set_bone_rot(a, "Forearm.R", -18, 0, 0, f)

    # Action 2: Platform Waiting Idle (looking down tracks & checking watch)
    def anim_wait(a):
        for f, hz, arm_r in [(0, -10, -14), (45, 16, -42), (90, -10, -14)]:
            set_bone_rot(a, "Head", 0, 0, hz, f)
            set_bone_rot(a, "UpperArm.R", arm_r, 0, -8, f)
            set_bone_rot(a, "Forearm.R", -55 if arm_r < -20 else -20, 0, 18, f)
            set_bone_rot(a, "UpperArm.L", -8, 0, 6, f)
            set_bone_rot(a, "Forearm.L", -15, 0, 0, f)

    # Action 3: Seated Carriage Posture (gentle train sway)
    def anim_seated(a):
        for f, sway in [(0, -2.5), (30, 2.5), (60, -2.5)]:
            set_bone_loc(a, "Hips", (0, 0, -0.36), f)
            set_bone_rot(a, "Spine", 4, sway, 0, f)
            set_bone_rot(a, "Head", 3, -sway, 8, f)
            set_bone_rot(a, "Thigh.L", -88, 0, 4, f)
            set_bone_rot(a, "Thigh.R", -88, 0, -4, f)
            set_bone_rot(a, "Shin.L", 86, 0, 0, f)
            set_bone_rot(a, "Shin.R", 86, 0, 0, f)
            set_bone_rot(a, "UpperArm.L", -28, 0, 8, f)
            set_bone_rot(a, "UpperArm.R", -28, 0, -8, f)
            set_bone_rot(a, "Forearm.L", -56, 0, -12, f)
            set_bone_rot(a, "Forearm.R", -56, 0, 12, f)

    create_action_and_stash(arm, "Walk", anim_walk)
    create_action_and_stash(arm, "WaitIdle", anim_wait)
    create_action_and_stash(arm, "Seated", anim_seated)

    export_blend_and_glb(
        os.path.join(SRC_DIR, "passenger.blend"),
        os.path.join(MODEL_DIR, "passenger.glb"),
    )


# =============================================================================
# 4. LONDON EYE GLASS PASSENGER CAPSULE
# =============================================================================
def build_london_eye_capsule():
    clear_scene()
    glass_mat = make_pbr_mat("Capsule_Glass", (0.76, 0.90, 0.98), roughness=0.06, metallic=0.08, specular=0.95, alpha=0.36, coat=1.0)
    steel_mat = make_pbr_mat("Capsule_Steel", (0.86, 0.88, 0.91), roughness=0.22, metallic=0.88)
    dark_steel = make_pbr_mat("Capsule_DarkSteel", (0.18, 0.21, 0.26), roughness=0.35, metallic=0.80)
    deck_mat = make_pbr_mat("Capsule_TeakDeck", (0.38, 0.27, 0.19), roughness=0.62)
    bench_mat = make_pbr_mat("Capsule_Bench", (0.24, 0.16, 0.12), roughness=0.45)
    sil_mat = make_pbr_mat("Capsule_Silhouette", (0.14, 0.18, 0.26), roughness=0.72)
    glow_mat = make_pbr_mat("Capsule_CeilingGlow", (0.98, 0.94, 0.82), roughness=0.2, emission=(1.0, 0.92, 0.72), emission_strength=1.4)

    # Outer ovoid glass hull (axis along X = length 2.2m, Y = depth 1.35m, Z = height 1.35m)
    hull = create_uv_sphere("GlassHull", Vector((0, 0, 0)), (1.12, 0.68, 0.66), mat=glass_mat, segs=32, rings=18)

    # Structural white/silver steel circular mounting rings at both ends (like real London Eye pods!)
    for sx in (-0.82, 0.82):
        bpy.ops.mesh.primitive_torus_add(
            major_radius=0.52,
            minor_radius=0.055,
            major_segments=28,
            minor_segments=10,
            location=(sx, 0, 0),
            rotation=(0, math.pi / 2, 0),
        )
        ring = bpy.context.active_object
        ring.name = f"SteelRing_{sx:+.2f}"
        for p in ring.data.polygons:
            p.use_smooth = True
        ring.data.materials.append(steel_mat)

    # Structural glass rib mullions along hull
    for ang_deg in (-55, -20, 20, 55):
        ang = math.radians(ang_deg)
        y_off = math.sin(ang) * 0.67
        z_off = math.cos(ang) * 0.65
        create_cylinder(f"Rib_{ang_deg}", Vector((-0.82, y_off * 0.78, z_off * 0.78)), Vector((0.82, y_off * 0.78, z_off * 0.78)), 0.016, 0.016, segs=8, mat=steel_mat)

    # Underbody HVAC & stabilizer cradle + spindle yoke attaching to outer rim
    create_box("UnderbodyCradle", Vector((0, 0, -0.64)), (1.58, 0.62, 0.14), bevel=0.03, mat=steel_mat)
    create_cylinder("SpindleLeft", Vector((-0.84, 0, -0.66)), Vector((-0.84, 0, -0.84)), 0.06, 0.05, segs=12, mat=dark_steel)
    create_cylinder("SpindleRight", Vector((0.84, 0, -0.66)), Vector((0.84, 0, -0.84)), 0.06, 0.05, segs=12, mat=dark_steel)

    # Interior floor deck, curved central leather bench, warm overhead LED light bar
    # (Primitive grey silhouettes removed — replaced at runtime by 5 distinct rigged campus student GLB characters!)
    create_box("InteriorFloor", Vector((0, 0, -0.44)), (1.68, 0.92, 0.06), bevel=0.015, mat=deck_mat)
    create_box("CenterBench", Vector((0, 0, -0.26)), (0.98, 0.30, 0.18), bevel=0.04, mat=bench_mat)
    create_box("CeilingStrip", Vector((0, 0, 0.56)), (1.10, 0.14, 0.03), bevel=0.01, mat=glow_mat)

    # Merge static multi-material sub-meshes into 1 optimized mesh to slash GPU draw calls!
    bpy.ops.object.select_all(action="DESELECT")
    mesh_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    for o in mesh_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = mesh_objs[0]
    bpy.ops.object.join()
    bpy.context.active_object.name = "LondonEyeCapsule_Optimized"

    export_blend_and_glb(
        os.path.join(SRC_DIR, "london_eye_capsule.blend"),
        os.path.join(MODEL_DIR, "london_eye_capsule.glb"),
    )


# =============================================================================
# 5. ORIGINAL DEEP-GREEN BRITISH VINTAGE EXPRESS STEAM LOCOMOTIVE (4-6-0)
# =============================================================================
def build_train_locomotive():
    clear_scene()
    # Original deep British Racing Green lacquered livery with brass lining & soot-weathered roof
    green_lacquer = make_pbr_mat("Steam_BritishGreen", (0.028, 0.165, 0.088), roughness=0.22, metallic=0.14, coat=0.90)
    soot_black = make_pbr_mat("Steam_SootSmokebox", (0.042, 0.044, 0.048), roughness=0.58, metallic=0.55)
    roof_soot = make_pbr_mat("Steam_WeatheredRoof", (0.09, 0.095, 0.10), roughness=0.72, metallic=0.35)
    brass_mat = make_pbr_mat("Steam_AgedBrass", (0.86, 0.65, 0.20), roughness=0.24, metallic=0.96)
    crimson_beam = make_pbr_mat("Steam_BufferBeam", (0.44, 0.055, 0.048), roughness=0.28, metallic=0.12, coat=0.75)
    steel_rod = make_pbr_mat("Steam_PolishedSteel", (0.76, 0.78, 0.82), roughness=0.20, metallic=0.95)
    wheel_iron = make_pbr_mat("Steam_CastIronWheel", (0.14, 0.16, 0.17), roughness=0.44, metallic=0.84)
    glass_mat = make_pbr_mat("Steam_CabGlass", (0.08, 0.14, 0.18), roughness=0.06, metallic=0.22, coat=1.0)
    headlamp_mat = make_pbr_mat("Steam_Headlamp", (1.0, 0.94, 0.76), roughness=0.12, emission=(1.0, 0.90, 0.62), emission_strength=4.2)
    firebox_mat = make_pbr_mat("Steam_FireboxGlow", (1.0, 0.34, 0.04), roughness=0.35, emission=(1.0, 0.38, 0.06), emission_strength=5.0)
    coal_mat = make_pbr_mat("Steam_AnthraciteCoal", (0.022, 0.024, 0.028), roughness=0.78, metallic=0.12)

    # Locomotive oriented along +Y (front buffers at +5.85m, rear tender coupling at -5.75m, rails at Z=0)
    # 1. Heavy steel chassis frame & full-length running plate with brass trim lining
    create_box("ChassisFrame", Vector((0, 0.85, 0.96)), (1.58, 9.2, 0.56), bevel=0.04, mat=soot_black)
    create_box("RunningPlate", Vector((0, 0.85, 1.46)), (2.56, 9.5, 0.12), bevel=0.025, mat=green_lacquer)
    for sx in (-1.29, 1.29):
        create_box(f"BrassRunningTrim_{sx:+.2f}", Vector((sx, 0.85, 1.47)), (0.035, 9.45, 0.055), bevel=0.008, mat=brass_mat)
        # Curved wheel splashers along the driving wheels
        for wy in (-0.3, 1.45, 3.2):
            create_box(f"Splasher_{sx:+.2f}_{wy:+.2f}", Vector((sx * 0.86, wy, 1.66)), (0.34, 1.45, 0.32), bevel=0.08, mat=green_lacquer)

    # 2. Cylindrical Boiler (deep lacquered green) + Raised Brass Rivet Bands
    create_cylinder("MainBoiler", Vector((0, -1.05, 2.38)), Vector((0, 3.45, 2.38)), 0.94, 0.91, segs=28, mat=green_lacquer)
    # Raised brass boiler rivet bands + tiny rivet studs around circumference
    for by in (-0.75, 0.10, 0.95, 1.80, 2.65, 3.38):
        create_cylinder(f"BoilerBand_{by:+.2f}", Vector((0, by - 0.045, 2.38)), Vector((0, by + 0.045, 2.38)), 0.955, 0.955, segs=28, mat=brass_mat)
        for ri in range(12):
            ang = (ri / 12.0) * math.pi * 2
            rx = math.cos(ang) * 0.96
            rz = 2.38 + math.sin(ang) * 0.96
            if rz > 1.55:
                create_uv_sphere(f"Rivet_{by:+.2f}_{ri}", Vector((rx, by, rz)), (0.022, 0.022, 0.022), mat=brass_mat, segs=6, rings=4)

    # 3. Matte-Soot Cylindrical Smokebox + Bolted Saddle + Smokebox Door + Dart Handle
    create_cylinder("Smokebox", Vector((0, 3.45, 2.38)), Vector((0, 5.15, 2.38)), 0.95, 0.95, segs=28, mat=soot_black)
    create_box("SmokeboxSaddle", Vector((0, 4.30, 1.72)), (1.52, 1.55, 0.62), bevel=0.05, mat=soot_black)
    create_uv_sphere("SmokeboxDoor", Vector((0, 5.12, 2.38)), (0.86, 0.24, 0.86), mat=soot_black, segs=24, rings=12)
    create_cylinder("SmokeboxDoorRing", Vector((0, 5.10, 2.38)), Vector((0, 5.18, 2.38)), 0.89, 0.89, segs=24, mat=brass_mat)
    create_box("DoorDartH", Vector((0, 5.38, 2.38)), (0.34, 0.04, 0.045), bevel=0.01, mat=brass_mat)
    create_box("DoorDartV", Vector((0, 5.38, 2.38)), (0.045, 0.04, 0.34), bevel=0.01, mat=brass_mat)

    # 4. Tall Flared Chimney, Brass Steam Dome, Sand Dome, Dual Brass Whistle & Swinging Brass Bell
    create_cylinder("TallChimney", Vector((0, 4.38, 3.15)), Vector((0, 4.38, 4.22)), 0.28, 0.24, segs=20, mat=soot_black)
    create_cylinder("ChimneyCapBrass", Vector((0, 4.38, 4.18)), Vector((0, 4.38, 4.34)), 0.26, 0.34, segs=20, mat=brass_mat)
    # Steam dome (brass) & secondary sand dome (green + brass ring)
    create_cylinder("SteamDomeBase", Vector((0, 1.55, 3.18)), Vector((0, 1.55, 3.74)), 0.44, 0.40, segs=22, mat=brass_mat)
    create_uv_sphere("SteamDomeTop", Vector((0, 1.55, 3.74)), (0.40, 0.40, 0.36), mat=brass_mat, segs=20, rings=12)
    create_cylinder("SandDomeBase", Vector((0, 0.25, 3.18)), Vector((0, 0.25, 3.58)), 0.36, 0.34, segs=20, mat=green_lacquer)
    create_uv_sphere("SandDomeTop", Vector((0, 0.25, 3.58)), (0.34, 0.34, 0.26), mat=brass_mat, segs=18, rings=10)
    # Brass Whistle & Brass Bell mounted ahead of cab
    create_cylinder("BrassWhistle1", Vector((0.18, -0.58, 3.25)), Vector((0.18, -0.58, 3.72)), 0.055, 0.055, segs=12, mat=brass_mat)
    create_cylinder("BrassWhistle2", Vector((-0.18, -0.58, 3.25)), Vector((-0.18, -0.58, 3.62)), 0.045, 0.045, segs=12, mat=brass_mat)
    create_cylinder("BellYoke", Vector((0, 2.85, 3.28)), Vector((0, 2.85, 3.66)), 0.035, 0.035, segs=10, mat=brass_mat)
    create_cylinder("BrassBell", Vector((0, 2.85, 3.36)), Vector((0, 2.85, 3.60)), 0.18, 0.10, segs=18, mat=brass_mat)

    # Brass handrails running along both sides of the boiler
    for sx in (-1.02, 1.02):
        create_cylinder(f"BoilerHandrail_{sx:+.2f}", Vector((sx, -1.0, 2.52)), Vector((sx, 4.95, 2.52)), 0.024, 0.024, segs=8, mat=brass_mat)

    # 5. Engineer's Cab (deep green sides, brass window spectacles, arched soot-weathered roof & GLOWING FIREBOX!)
    for sx in (-1.18, 1.18):
        create_box(f"CabSideLower_{sx:+.2f}", Vector((sx, -2.05, 2.22)), (0.14, 2.05, 1.44), bevel=0.03, mat=green_lacquer)
        create_box(f"CabBrassPanel_{sx:+.2f}", Vector((sx * 1.04, -2.05, 2.22)), (0.03, 1.72, 0.92), bevel=0.01, mat=brass_mat)
        create_box(f"CabSidePillarF_{sx:+.2f}", Vector((sx, -1.12, 3.32)), (0.14, 0.18, 0.88), bevel=0.02, mat=green_lacquer)
        create_box(f"CabSidePillarR_{sx:+.2f}", Vector((sx, -2.98, 3.32)), (0.14, 0.18, 0.88), bevel=0.02, mat=green_lacquer)
        create_box(f"CabSideGlass_{sx:+.2f}", Vector((sx, -2.05, 3.32)), (0.06, 1.68, 0.72), bevel=0.01, mat=glass_mat)
    create_box("CabFrontWall", Vector((0, -1.06, 2.75)), (2.42, 0.16, 2.25), bevel=0.03, mat=green_lacquer)
    # Circular brass spectacle windows on cab front
    for sx in (-0.64, 0.64):
        create_cylinder(f"SpectacleRim_{sx:+.2f}", Vector((sx, -0.96, 3.38)), Vector((sx, -1.04, 3.38)), 0.24, 0.24, segs=18, mat=brass_mat)
        create_cylinder(f"SpectacleGlass_{sx:+.2f}", Vector((sx, -0.94, 3.38)), Vector((sx, -1.02, 3.38)), 0.19, 0.19, segs=16, mat=glass_mat)
    # Arched weathered soot-darkened cab roof
    create_cylinder("CabArchedRoof", Vector((0, -3.22, 3.68)), Vector((0, -0.88, 3.68)), 1.38, 1.38, segs=24, mat=roof_soot)
    # Glowing orange-amber Firebox inside the open cab interior!
    create_box("FireboxHousing", Vector((0, -1.35, 2.02)), (1.18, 0.52, 1.08), bevel=0.04, mat=soot_black)
    create_box("FireboxHearthGlow", Vector((0, -1.62, 1.98)), (0.72, 0.08, 0.56), bevel=0.02, mat=firebox_mat)

    # 6. Front Crimson Buffer Beam, Twin Spring Buffers, Chain Coupling & Gleaming Brass Headlamp
    create_box("FrontBufferBeam", Vector((0, 5.56, 1.18)), (2.68, 0.26, 0.52), bevel=0.03, mat=crimson_beam)
    for bx in (-0.90, 0.90):
        create_cylinder(f"BufferShank_{bx:+.2f}", Vector((bx, 5.66, 1.18)), Vector((bx, 6.02, 1.18)), 0.12, 0.10, segs=14, mat=soot_black)
        create_cylinder(f"BufferPlate_{bx:+.2f}", Vector((bx, 6.02, 1.18)), Vector((bx, 6.10, 1.18)), 0.24, 0.24, segs=18, mat=steel_rod)
    # Central steel coupling hook + guard irons
    create_box("FrontCoupling", Vector((0, 5.84, 1.12)), (0.14, 0.42, 0.18), bevel=0.02, mat=steel_rod)
    for gx in (-0.76, 0.76):
        create_box(f"RailGuard_{gx:+.2f}", Vector((gx, 5.44, 0.52)), (0.08, 0.28, 0.68), bevel=0.01, mat=soot_black)
    # Prominent Heritage Brass Headlamp mounted cleanly at smokebox front
    create_cylinder("HeadlampHousing", Vector((0, 5.26, 3.24)), Vector((0, 5.54, 3.24)), 0.24, 0.22, segs=18, mat=brass_mat)
    create_cylinder("HeadlampLens", Vector((0, 5.52, 3.24)), Vector((0, 5.60, 3.24)), 0.19, 0.19, segs=18, mat=headlamp_mat)

    # 7. Spoked Driving Wheels (3 pairs = 6 large wheels), External Cylinders/Pistons & Connecting Rods!
    for wy in (-0.30, 1.45, 3.20):
        create_cylinder(f"DriveAxle_{wy:+.2f}", Vector((-0.92, wy, 0.88)), Vector((0.92, wy, 0.88)), 0.11, 0.11, segs=12, mat=soot_black)
        for sx in (-0.82, 0.82):
            # Steel flanged outer tire + cast-iron rim
            create_cylinder(f"DriveTire_{sx:+.2f}_{wy:+.2f}", Vector((sx - 0.08, wy, 0.88)), Vector((sx + 0.08, wy, 0.88)), 0.88, 0.88, segs=24, mat=steel_rod)
            create_cylinder(f"DriveInnerRim_{sx:+.2f}_{wy:+.2f}", Vector((sx - 0.09, wy, 0.88)), Vector((sx + 0.09, wy, 0.88)), 0.78, 0.78, segs=24, mat=wheel_iron)
            create_cylinder(f"DriveHub_{sx:+.2f}_{wy:+.2f}", Vector((sx - 0.11, wy, 0.88)), Vector((sx + 0.11, wy, 0.88)), 0.22, 0.22, segs=14, mat=brass_mat)
            # 10 Radial Spokes per driving wheel
            for si in range(10):
                ang = (si / 10.0) * math.pi * 2
                p1 = Vector((sx, wy + math.cos(ang) * 0.18, 0.88 + math.sin(ang) * 0.18))
                p2 = Vector((sx, wy + math.cos(ang) * 0.76, 0.88 + math.sin(ang) * 0.76))
                create_cylinder(f"Spoke_{sx:+.2f}_{wy:+.2f}_{si}", p1, p2, 0.028, 0.024, segs=6, mat=wheel_iron)

    # Front Bogie Pony Wheels (2 pairs)
    for py in (4.35, 5.15):
        create_cylinder(f"PonyAxle_{py:+.2f}", Vector((-0.88, py, 0.44)), Vector((0.88, py, 0.44)), 0.07, 0.07, segs=10, mat=soot_black)
        for sx in (-0.82, 0.82):
            create_cylinder(f"PonyWheel_{sx:+.2f}_{py:+.2f}", Vector((sx - 0.07, py, 0.44)), Vector((sx + 0.07, py, 0.44)), 0.44, 0.44, segs=18, mat=steel_rod)
            create_cylinder(f"PonyHub_{sx:+.2f}_{py:+.2f}", Vector((sx - 0.085, py, 0.44)), Vector((sx + 0.085, py, 0.44)), 0.34, 0.34, segs=16, mat=wheel_iron)

    # External Steam Piston Cylinders, Piston Rods, Crossheads & Steel Coupling/Connecting Rods
    for sx in (-1.06, 1.06):
        create_cylinder(f"SteamCylinder_{sx:+.2f}", Vector((sx, 3.95, 0.88)), Vector((sx, 4.98, 0.88)), 0.34, 0.34, segs=18, mat=soot_black)
        create_cylinder(f"CylinderBrassCap_{sx:+.2f}", Vector((sx, 4.98, 0.88)), Vector((sx, 5.06, 0.88)), 0.35, 0.33, segs=18, mat=brass_mat)
        # Main piston rod & connecting rod linking cylinder to middle driving wheel
        create_cylinder(f"PistonRod_{sx:+.2f}", Vector((sx, 1.45, 0.88)), Vector((sx, 4.02, 0.88)), 0.055, 0.055, segs=10, mat=steel_rod)
        # Coupling side rod connecting all 3 driving wheel crankpins
        create_box(f"SideCouplingRod_{sx:+.2f}", Vector((sx * 0.94, 1.45, 0.62)), (0.06, 3.72, 0.11), bevel=0.015, mat=steel_rod)

    # 8. Coupled Heritage Coal Tender (deep green livery + brass paneling + heaped coal + rear coupling)
    create_box("TenderChassis", Vector((0, -4.55, 0.98)), (2.42, 2.75, 0.36), bevel=0.03, mat=soot_black)
    create_box("TenderBody", Vector((0, -4.55, 1.98)), (2.38, 2.65, 1.56), bevel=0.06, mat=green_lacquer)
    for sx in (-1.20, 1.20):
        create_box(f"TenderBrassTrim_{sx:+.2f}", Vector((sx, -4.55, 1.98)), (0.03, 2.28, 0.96), bevel=0.01, mat=brass_mat)
    # Heaped anthracite coal load in tender
    for ci, (cx, cy, cz, rx, ry, rz) in enumerate([
        (0.0, -4.55, 2.86, 0.96, 1.05, 0.34),
        (-0.38, -4.25, 2.94, 0.42, 0.48, 0.24),
        (0.42, -4.82, 2.90, 0.44, 0.50, 0.22),
    ]):
        create_uv_sphere(f"CoalHeap_{ci}", Vector((cx, cy, cz)), (rx, ry, rz), mat=coal_mat, segs=10, rings=6)
    for ty in (-3.85, -5.25):
        for sx in (-0.82, 0.82):
            create_cylinder(f"TenderWheel_{sx:+.2f}_{ty:+.2f}", Vector((sx - 0.07, ty, 0.52)), Vector((sx + 0.07, ty, 0.52)), 0.52, 0.52, segs=18, mat=steel_rod)
    create_box("RearBufferBeam", Vector((0, -5.92, 1.12)), (2.46, 0.18, 0.42), bevel=0.02, mat=crimson_beam)
    create_box("RearCoupling", Vector((0, -6.12, 1.10)), (0.14, 0.36, 0.16), bevel=0.02, mat=steel_rod)

    # Merge static multi-material sub-meshes into 1 draw-call-optimized mesh!
    bpy.ops.object.select_all(action="DESELECT")
    mesh_objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    for o in mesh_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = mesh_objs[0]
    bpy.ops.object.join()
    bpy.context.active_object.name = "VintageSteamExpress_Optimized"

    export_blend_and_glb(
        os.path.join(SRC_DIR, "train_locomotive.blend"),
        os.path.join(MODEL_DIR, "train_locomotive.glb"),
    )


if __name__ == "__main__":
    only = None
    if "--only" in sys.argv:
        idx = sys.argv.index("--only")
        if idx + 1 < len(sys.argv):
            only = sys.argv[idx + 1]
    print(f"=== Building CampusLine Original 3D Assets in Blender 4.0 (only={only}) ===")
    if only in (None, "attendant"):
        build_attendant()
    if only in (None, "parachutist"):
        build_parachutist()
    if only in (None, "passenger"):
        build_passenger()
    if only in (None, "london_eye_capsule"):
        build_london_eye_capsule()
    if only in (None, "train_locomotive"):
        build_train_locomotive()
    print("=== Requested .blend and .glb assets generated successfully! ===")

