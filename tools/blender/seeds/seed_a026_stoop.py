"""Seed a026 (Standard tier): Brownstone Tenement Entry Stoop.

Real Blender modelling techniques demonstrated:
  - Bullnose-bevelled brownstone steps with cylindrical nosing roll mouldings
  - Extruded 2D Bezier curved cheek walls with swept cylindrical stone coping rails
  - Swept 3D Bezier tubular wrought-iron handrails and decorative iron S-scrolls
  - Screw-turned cast-iron entry newel posts with urn finials and collared balusters

Run headless:
  /opt/homebrew/bin/blender -b --factory-startup --python-exit-code 1 -P tools/blender/seeds/seed_a026_stoop.py
"""
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from export_part import clear_scene, export_bundle, gltf_to_blender, make_pbr_material


def set_smooth(obj):
    for poly in obj.data.polygons:
        poly.use_smooth = True


def add_bevelled_box(name, gltf_center, gltf_size, mat, bevel_width=0.016, segments=4):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    sx, sy, sz = gltf_size
    bmesh.ops.scale(bm, vec=(sx, sz, sy), verts=bm.verts)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(gltf_to_blender(*gltf_center))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)

    bev = obj.modifiers.new(name="Bevel", type="BEVEL")
    bev.width = bevel_width
    bev.segments = segments
    bev.limit_method = "ANGLE"
    set_smooth(obj)
    return obj


def add_bullnose_roll(name, gltf_center, width, radius, mat):
    """Add a rounded half-round bullnose stone moulding across the front edge of each tread."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=16, radius1=radius, radius2=radius, depth=width)
    bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(math.pi / 2, 3, "Y"), verts=bm.verts)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(gltf_to_blender(*gltf_center))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    set_smooth(obj)
    return obj


def add_sloped_undercarriage(name, cx, width, y0, y_top, z_back, z_front, mat):
    """Build a monolithic angled brownstone stair carriage beneath the treads."""
    bm = bmesh.new()
    hw = width * 0.5
    # 6-vertex wedge in Blender coords (X, -Z, Y)
    p0 = gltf_to_blender(cx - hw, y0, z_back)
    p1 = gltf_to_blender(cx + hw, y0, z_back)
    p2 = gltf_to_blender(cx + hw, y0, z_front)
    p3 = gltf_to_blender(cx - hw, y0, z_front)
    p4 = gltf_to_blender(cx - hw, y_top, z_back)
    p5 = gltf_to_blender(cx + hw, y_top, z_back)
    p6 = gltf_to_blender(cx + hw, y_top, z_back + 0.42)
    p7 = gltf_to_blender(cx - hw, y_top, z_back + 0.42)
    v = [bm.verts.new(p) for p in (p0, p1, p2, p3, p4, p5, p6, p7)]
    bm.faces.new((v[0], v[3], v[2], v[1]))  # bottom
    bm.faces.new((v[4], v[5], v[6], v[7]))  # top landing
    bm.faces.new((v[0], v[1], v[5], v[4]))  # back
    bm.faces.new((v[3], v[7], v[6], v[2]))  # sloped front rake
    bm.faces.new((v[0], v[4], v[7], v[3]))  # left
    bm.faces.new((v[1], v[2], v[6], v[5]))  # right
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.015, segments=3, affect="EDGES", clamp_overlap=True)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    set_smooth(obj)
    return obj


def add_cheek_wall(name, gltf_x, y_base, z_wall, thickness, mat):
    """Sculpt a curved-profile brownstone stoop cheek wall from a closed 2D Bezier curve."""
    curve = bpy.data.curves.new(name=f"{name}_Curve", type="CURVE")
    curve.dimensions = "2D"
    curve.fill_mode = "BOTH"
    curve.extrude = thickness * 0.5
    curve.bevel_depth = 0.022
    curve.bevel_resolution = 3
    curve.resolution_u = 8

    spline = curve.splines.new("BEZIER")
    pts = [
        (0.01, 0.00),
        (1.50, 0.00),
        (1.50, 0.34),
        (1.30, 0.36),
        (1.04, 0.58),
        (0.68, 0.85),
        (0.42, 0.94),
        (0.01, 0.94),
    ]
    spline.bezier_points.add(len(pts) - 1)
    for i, (pz, py) in enumerate(pts):
        bp = spline.bezier_points[i]
        bp.co = (pz, py, 0.0)
        bp.handle_left_type = "VECTOR" if i in (0, 1, 7) else "AUTO"
        bp.handle_right_type = "VECTOR" if i in (0, 1, 7) else "AUTO"
    spline.use_cyclic_u = True

    obj = bpy.data.objects.new(name, curve)
    obj.rotation_euler = (math.pi / 2, 0.0, -math.pi / 2)
    obj.location = Vector(gltf_to_blender(gltf_x, y_base + 0.022, z_wall + 0.022))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj


def add_turned_newel(name, gltf_base, height, mat, bronze_mat):
    """Lathe-turned cast-iron entry newel post with stepped pedestal and urn finial."""
    profile = [
        (0.001, 0.000),
        (0.072, 0.000),
        (0.072, 0.040),
        (0.058, 0.068),
        (0.054, 0.160),
        (0.066, 0.185),
        (0.046, 0.215),
        (0.042, height * 0.62),
        (0.054, height * 0.66),
        (0.038, height * 0.70),
        (0.036, height - 0.10),
        (0.054, height - 0.07),
        (0.042, height - 0.04),
        (0.056, height - 0.01),
        (0.048, height + 0.03),
        (0.028, height + 0.07),
        (0.001, height + 0.09),
    ]
    bm = bmesh.new()
    verts = [bm.verts.new((r, 0.0, h)) for (r, h) in profile]
    for i in range(len(verts) - 1):
        bm.edges.new((verts[i], verts[i + 1]))
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(gltf_to_blender(*gltf_base))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)

    screw = obj.modifiers.new(name="StoopNewelLathe", type="SCREW")
    screw.axis = "Z"
    screw.steps = 22
    screw.render_steps = 22
    screw.use_merge_vertices = True
    screw.use_smooth_shade = True

    bm2 = bmesh.new()
    bmesh.ops.create_cone(bm2, cap_ends=True, cap_tris=False, segments=22, radius1=0.058, radius2=0.058, depth=0.026)
    mesh2 = bpy.data.meshes.new(f"{name}_Collar")
    bm2.to_mesh(mesh2)
    bm2.free()
    ring = bpy.data.objects.new(f"{name}_Collar", mesh2)
    ring.location = Vector(gltf_to_blender(gltf_base[0], gltf_base[1] + height - 0.07, gltf_base[2]))
    ring.data.materials.append(bronze_mat)
    bpy.context.collection.objects.link(ring)
    set_smooth(ring)
    return obj


def add_swept_curve(name, pts_gltf, radius, mat, resolution=12):
    """Sweep a smooth circular profile along 3D Bezier control points."""
    curve = bpy.data.curves.new(name=f"{name}_Curve", type="CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = 3
    curve.use_fill_caps = True
    curve.resolution_u = max(6, resolution - 4)

    spline = curve.splines.new("BEZIER")
    spline.bezier_points.add(len(pts_gltf) - 1)
    for i, pt in enumerate(pts_gltf):
        bp = spline.bezier_points[i]
        bp.co = gltf_to_blender(*pt)
        bp.handle_left_type = "AUTO"
        bp.handle_right_type = "AUTO"

    obj = bpy.data.objects.new(name, curve)
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    return obj


def add_baluster(name, gltf_base, height, mat):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=14, radius1=0.015, radius2=0.013, depth=height)
    bmesh.ops.create_uvsphere(bm, u_segments=14, v_segments=8, radius=0.025)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(gltf_to_blender(gltf_base[0], gltf_base[1] + height * 0.5, gltf_base[2]))
    obj.data.materials.append(mat)
    bpy.context.collection.objects.link(obj)
    set_smooth(obj)
    return obj


def build():
    clear_scene()
    brownstone = make_pbr_material("DressedBrownstone", (0.44, 0.30, 0.24), metallic=0.02, roughness=0.82)
    granite = make_pbr_material("WeatheredGraniteTread", (0.56, 0.52, 0.48), metallic=0.02, roughness=0.78)
    iron = make_pbr_material("BlackenedWroughtIron", (0.10, 0.11, 0.12), metallic=0.82, roughness=0.40)
    bronze = make_pbr_material("HandrailBronzeAccent", (0.54, 0.42, 0.22), metallic=0.85, roughness=0.35)

    cx = 0.96
    y0 = 0.070
    z_wall = 0.024
    step_w = 1.24

    # Sloped monolithic stair carriage resting flush on sidewalk Y = 0.070 m (covers anchor [0.95, 0.07, 0.78])
    riser_h = 0.185
    y_land = y0 + 4 * riser_h
    add_sloped_undercarriage("StoopCarriage", cx, step_w, y0, y_land - 0.05, z_wall + 0.02, z_wall + 1.48, brownstone)

    # Four granite treads with pronounced cylindrical bullnose roll mouldings
    tread_d = 0.285
    for i in range(4):
        z_front = z_wall + 1.50 - i * tread_d
        y_riser_top = y0 + (i + 1) * riser_h
        tread_len = 0.30 if i < 3 else 0.54
        z_tread_center = z_front - tread_len * 0.5
        add_bevelled_box(
            f"StoopTreadSlab_{i}",
            (cx, y_riser_top - 0.024, z_tread_center),
            (step_w + 0.04, 0.048, tread_len),
            granite,
            bevel_width=0.014,
            segments=3,
        )
        add_bullnose_roll(f"StoopBullnose_{i}", (cx, y_riser_top - 0.024, z_front), step_w + 0.04, 0.027, granite)

    # Flanking sculpted Bezier brownstone cheek walls + swept stone coping + turned newels + ornate handrails
    for side_tag, sx in (("Left", cx - 0.72), ("Right", cx + 0.72)):
        add_cheek_wall(f"{side_tag}CheekWall", sx, y0, z_wall, thickness=0.14, mat=brownstone)

        # Swept rounded stone coping roll capping each cheek wall
        coping_pts = [
            (sx, y0 + 0.37, z_wall + 1.50),
            (sx, y0 + 0.42, z_wall + 1.28),
            (sx, y0 + 0.64, z_wall + 1.00),
            (sx, y0 + 0.90, z_wall + 0.64),
            (sx, y0 + 0.97, z_wall + 0.40),
            (sx, y0 + 0.97, z_wall + 0.08),
        ]
        add_swept_curve(f"{side_tag}CheekCoping", coping_pts, radius=0.068, mat=granite, resolution=14)

        # Lower cast-iron turned newel seated on front end of cheek wall
        add_turned_newel(f"{side_tag}EntryNewel", (sx, y0 + 0.38, z_wall + 1.46), height=0.66, mat=iron, bronze_mat=bronze)

        # Swept top wrought-iron handrail & lower rail curving from newel to facade wall
        top_pts = [
            (sx, y0 + 0.99, z_wall + 1.46),
            (sx, y0 + 1.06, z_wall + 1.18),
            (sx, y0 + 1.30, z_wall + 0.74),
            (sx, y0 + 1.45, z_wall + 0.42),
            (sx, y0 + 1.46, z_wall + 0.05),
        ]
        bot_pts = [
            (sx, y0 + 0.52, z_wall + 1.42),
            (sx, y0 + 0.58, z_wall + 1.16),
            (sx, y0 + 0.82, z_wall + 0.74),
            (sx, y0 + 1.02, z_wall + 0.42),
            (sx, y0 + 1.02, z_wall + 0.05),
        ]
        add_swept_curve(f"{side_tag}TopHandrail", top_pts, radius=0.025, mat=iron)
        add_swept_curve(f"{side_tag}LowerRail", bot_pts, radius=0.017, mat=iron)

        # Decorative wrought-iron S-scrolls spanning between the top and lower handrails
        scroll_spans = [
            (1.36, 0.56, 1.14, 1.04),
            (1.10, 0.64, 0.86, 1.22),
            (0.84, 0.80, 0.60, 1.34),
            (0.56, 0.96, 0.32, 1.43),
            (0.30, 1.02, 0.10, 1.44),
        ]
        for si, (z1, y1, z2, y2) in enumerate(scroll_spans):
            zm = 0.5 * (z1 + z2)
            ym = 0.5 * (y1 + y2)
            s_pts = [
                (sx, y0 + y1 + 0.02, z_wall + z1),
                (sx, y0 + ym - 0.04, z_wall + z1 - 0.04),
                (sx, y0 + ym, z_wall + zm),
                (sx, y0 + ym + 0.04, z_wall + z2 + 0.04),
                (sx, y0 + y2 - 0.02, z_wall + z2),
            ]
            add_swept_curve(f"{side_tag}RailScroll_{si}", s_pts, radius=0.012, mat=iron, resolution=8)

        # Turned bronze wall rosette flange where handrail meets masonry
        add_bullnose_roll(f"{side_tag}WallRosette", (sx, y0 + 1.46, z_wall + 0.045), 0.06, 0.036, bronze)

        # Vertical collared balusters along the sloped cheek wall
        for bi, (bz, by_bot, bh) in enumerate([
            (1.24, 0.46, 0.58),
            (1.00, 0.62, 0.54),
            (0.76, 0.78, 0.52),
            (0.52, 0.92, 0.48),
            (0.28, 0.98, 0.46),
        ]):
            add_baluster(f"{side_tag}Baluster_{bi}", (sx, y0 + by_bot, z_wall + bz), bh, iron)

    export_bundle(
        slot_id="a026",
        title="Brownstone Tenement Entry Stoop",
        note="Four-step brownstone stoop with bullnose granite treads, curved Bezier cheek walls, swept stone coping, turned newels, and scrolled iron railings.",
        licence="CC-BY-4.0",
    )


if __name__ == "__main__":
    build()
