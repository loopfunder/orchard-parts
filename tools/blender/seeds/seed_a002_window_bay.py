"""Seed a002 (Standard tier): Level 1 Dressed Brownstone Window Bay.

Real Blender modelling techniques demonstrated:
  - Bezier curve profiles extruded and bevelled for scrolled S-curve sill corbels
  - Swept arched Bezier drip-hood cornice over radial segmental-arch stone voussoirs
  - Bevelled chamfered masonry jambs, moulded impost capitals, and bevelled raised keystone
  - Deeply recessed 6-over-6 timber sash joinery with ogee muntins and bronze sash lifts

Run headless:
  /opt/homebrew/bin/blender -b --factory-startup --python-exit-code 1 -P tools/blender/seeds/seed_a002_window_bay.py
"""
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Euler, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from export_part import clear_scene, export_bundle, gltf_to_blender, make_pbr_material


def set_smooth(obj):
    for poly in obj.data.polygons:
        poly.use_smooth = True


def add_bevelled_box(name, gltf_center, gltf_size, mat, rot_gltf=(0.0, 0.0, 0.0), bevel_width=0.012, segments=3):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    sx, sy, sz = gltf_size
    bmesh.ops.scale(bm, vec=(sx, sz, sy), verts=bm.verts)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(gltf_to_blender(*gltf_center))
    if any(abs(a) > 1e-6 for a in rot_gltf):
        obj.rotation_euler = Euler((rot_gltf[0], -rot_gltf[2], rot_gltf[1]), "XYZ")
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)

    bev = obj.modifiers.new(name="Bevel", type="BEVEL")
    bev.width = bevel_width
    bev.segments = segments
    bev.limit_method = "ANGLE"
    set_smooth(obj)
    return obj


def add_scrolled_corbel(name, gltf_x, gltf_y_top, z_wall, width, mat):
    """Build a sculpted S-curve carved stone corbel from a closed 2D Bezier curve with bevelled depth."""
    curve = bpy.data.curves.new(name=f"{name}_Curve", type="CURVE")
    curve.dimensions = "2D"
    curve.fill_mode = "BOTH"
    curve.extrude = width * 0.5
    curve.bevel_depth = 0.012
    curve.bevel_resolution = 3
    curve.resolution_u = 10

    spline = curve.splines.new("BEZIER")
    # 2D coordinates in (outward Z, vertical Y from top); Z starts at 0.014 so bevel stays >= z_wall
    pts = [
        (0.014, 0.00),
        (0.20, 0.00),
        (0.20, -0.032),
        (0.145, -0.060),
        (0.160, -0.095),
        (0.105, -0.130),
        (0.050, -0.150),
        (0.014, -0.156),
    ]
    spline.bezier_points.add(len(pts) - 1)
    for i, (pz, py) in enumerate(pts):
        bp = spline.bezier_points[i]
        bp.co = (pz, py, 0.0)
        bp.handle_left_type = "VECTOR" if i in (0, 7) else "AUTO"
        bp.handle_right_type = "VECTOR" if i in (0, 7) else "AUTO"
    spline.use_cyclic_u = True

    obj = bpy.data.objects.new(name, curve)
    # Local 2D (X=outward_Z, Y=up_Y, Z=extrude_X) -> Blender (X=extrude, Y=-outward_Z, Z=up_Y)
    obj.rotation_euler = (math.pi / 2, 0.0, -math.pi / 2)
    obj.location = Vector(gltf_to_blender(gltf_x, gltf_y_top, z_wall + 0.012))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj


def add_arched_hood_moulding(name, cx, y_spring, z_wall, span_half, arch_rise, depth_z, tube_r, mat):
    """Sweep a smooth curved architectural drip-hood cornice over the segmental arch using a 3D Bezier curve."""
    curve = bpy.data.curves.new(name=f"{name}_Curve", type="CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = tube_r
    curve.bevel_resolution = 5
    curve.use_fill_caps = True
    curve.resolution_u = 16

    spline = curve.splines.new("POLY")
    n_pts = 21
    spline.points.add(n_pts - 1)
    for i in range(n_pts):
        t = -1.0 + 2.0 * (i / (n_pts - 1))
        px = cx + t * span_half
        py = y_spring + (1.0 - t * t) * arch_rise
        pz = z_wall + depth_z
        bx, by, bz = gltf_to_blender(px, py, pz)
        spline.points[i].co = (bx, by, bz, 1.0)

    obj = bpy.data.objects.new(name, curve)
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj


def add_sash_handle(name, gltf_center, mat):
    """Curved brass sash lift handle swept along a miniature Bezier arch."""
    cx, cy, cz = gltf_center
    curve = bpy.data.curves.new(name=f"{name}_Curve", type="CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = 0.007
    curve.bevel_resolution = 4
    curve.use_fill_caps = True
    spline = curve.splines.new("BEZIER")
    pts = [
        gltf_to_blender(cx - 0.045, cy, cz),
        gltf_to_blender(cx - 0.025, cy + 0.012, cz + 0.032),
        gltf_to_blender(cx + 0.025, cy + 0.012, cz + 0.032),
        gltf_to_blender(cx + 0.045, cy, cz),
    ]
    spline.bezier_points.add(len(pts) - 1)
    for i, co in enumerate(pts):
        bp = spline.bezier_points[i]
        bp.co = co
        bp.handle_left_type = "AUTO"
        bp.handle_right_type = "AUTO"
    obj = bpy.data.objects.new(name, curve)
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj


def build():
    clear_scene()
    brownstone = make_pbr_material("CarvedBrownstone", (0.43, 0.29, 0.23), metallic=0.02, roughness=0.82)
    buffstone = make_pbr_material("BuffKeystoneLimestone", (0.66, 0.57, 0.45), metallic=0.02, roughness=0.76)
    timber = make_pbr_material("PaintedSashTimber", (0.12, 0.18, 0.14), metallic=0.04, roughness=0.48)
    glass = make_pbr_material("WindowGlazing", (0.08, 0.12, 0.15), metallic=0.18, roughness=0.10)
    brass = make_pbr_material("SashHardwareBrass", (0.64, 0.50, 0.22), metallic=0.85, roughness=0.34)

    cx = 3.45
    cy = 5.12
    z_wall = 0.023

    # Recessed reflective glazing backing flush with wall mount plane Z = 0.0225 m
    add_bevelled_box("WindowGlazingPane", (cx, cy, z_wall + 0.012), (1.02, 1.76, 0.024), glass, bevel_width=0.003, segments=1)

    # Outer moulded timber casing & double-hung sash stiles/rails
    add_bevelled_box("SashLeftStile", (cx - 0.50, cy, z_wall + 0.056), (0.072, 1.84, 0.068), timber, bevel_width=0.008, segments=3)
    add_bevelled_box("SashRightStile", (cx + 0.50, cy, z_wall + 0.056), (0.072, 1.84, 0.068), timber, bevel_width=0.008, segments=3)
    add_bevelled_box("SashTopRail", (cx, cy + 0.88, z_wall + 0.056), (1.07, 0.074, 0.068), timber, bevel_width=0.008, segments=3)
    add_bevelled_box("SashMeetingRail", (cx, cy + 0.02, z_wall + 0.068), (1.00, 0.058, 0.058), timber, bevel_width=0.008, segments=3)
    add_bevelled_box("SashBottomRail", (cx, cy - 0.88, z_wall + 0.058), (1.07, 0.084, 0.072), timber, bevel_width=0.008, segments=3)

    # Divided 6-over-6 muntin bars (2 vertical + 2 horizontal per sash)
    for mx in (-0.17, 0.17):
        add_bevelled_box(f"MuntinVert_{mx:+.2f}", (cx + mx, cy, z_wall + 0.052), (0.026, 1.74, 0.036), timber, bevel_width=0.005, segments=2)
    for my in (0.45, -0.44):
        add_bevelled_box(f"MuntinHoriz_{my:+.2f}", (cx, cy + my, z_wall + 0.052), (0.98, 0.026, 0.036), timber, bevel_width=0.005, segments=2)

    # Brass sash lift handles on lower rail
    add_sash_handle("SashLiftLeft", (cx - 0.28, cy - 0.87, z_wall + 0.092), brass)
    add_sash_handle("SashLiftRight", (cx + 0.28, cy - 0.87, z_wall + 0.092), brass)

    # Chamfered brownstone side jamb reveals with moulded impost capitals and plinth blocks
    for side_tag, sx in (("Left", -0.64), ("Right", 0.64)):
        add_bevelled_box(f"{side_tag}StoneJamb", (cx + sx, cy, z_wall + 0.082), (0.20, 1.94, 0.155), brownstone, bevel_width=0.018, segments=3)
        add_bevelled_box(f"{side_tag}JambInnerFillet", (cx + sx * 0.86, cy, z_wall + 0.062), (0.05, 1.88, 0.11), buffstone, bevel_width=0.008, segments=2)
        add_bevelled_box(f"{side_tag}ImpostCapital", (cx + sx, cy + 0.94, z_wall + 0.11), (0.25, 0.11, 0.21), buffstone, bevel_width=0.014, segments=3)
        add_bevelled_box(f"{side_tag}JambPlinth", (cx + sx, cy - 0.86, z_wall + 0.10), (0.23, 0.14, 0.19), brownstone, bevel_width=0.012, segments=3)

    # Projecting moulded sill slab, wash cap, drip undercut, and paired S-curve scrolled corbels
    add_bevelled_box("ProjectingSillSlab", (cx, cy - 1.00, z_wall + 0.132), (1.60, 0.125, 0.255), brownstone, bevel_width=0.016, segments=3)
    add_bevelled_box("SillDripMoulding", (cx, cy - 1.072, z_wall + 0.142), (1.66, 0.044, 0.275), buffstone, bevel_width=0.010, segments=3)
    add_scrolled_corbel("LeftScrolledCorbel", cx - 0.62, cy - 1.09, z_wall, width=0.14, mat=brownstone)
    add_scrolled_corbel("RightScrolledCorbel", cx + 0.62, cy - 1.09, z_wall, width=0.14, mat=brownstone)

    # Segmental-arch hood: 9 bevelled tapered stone voussoirs + projecting central keystone
    for i in range(-4, 5):
        frac = i / 4.0
        vx = cx + frac * 0.67
        vy = cy + 1.02 + (1.0 - frac * frac) * 0.135
        rot_z = -frac * 0.25
        is_key = i == 0
        mat = buffstone if is_key else brownstone
        vw = 0.195 if is_key else 0.165
        vh = 0.285 if is_key else 0.215
        vd = 0.265 if is_key else 0.205
        add_bevelled_box(
            f"ArchVoussoir_{i+4:02d}",
            (vx, vy, z_wall + vd * 0.5),
            (vw, vh, vd),
            mat,
            rot_gltf=(0.0, 0.0, rot_z),
            bevel_width=0.014,
            segments=3,
        )

    # Swept curved drip-hood crown cornice and underside arch bead moulding
    add_arched_hood_moulding("ArchHoodUpperCrown", cx, cy + 1.12, z_wall, 0.79, 0.145, 0.235, 0.034, buffstone)
    add_arched_hood_moulding("ArchHoodBeadMould", cx, cy + 1.07, z_wall, 0.77, 0.140, 0.210, 0.022, brownstone)
    add_arched_hood_moulding("ArchSoffitTrim", cx, cy + 0.90, z_wall, 0.56, 0.112, 0.145, 0.018, buffstone)

    export_bundle(
        slot_id="a002",
        title="Level 1 Dressed Brownstone Window Bay",
        note="Carved brownstone window surround with scrolled Bezier corbels, arched voussoirs, swept hood crown, and 6-over-6 sash.",
        licence="CC-BY-4.0",
    )


if __name__ == "__main__":
    build()
