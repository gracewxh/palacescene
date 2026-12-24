"""
从 acaAssets.blend 导出装修附件 GLB 与材质贴图（Blender 5.3 headless）。

用法：
  blender.exe -b "D:/桌面/ACA建筑古韵/acaAssets.blend" \
    --python scripts/export_decor_assets.py -- \
    --out "D:/桌面/备份/pascal-editor/public" [--probe]

--probe  只打印对象 / 材质 / 图像信息，不写文件。
"""
from __future__ import annotations

import sys
from pathlib import Path

import bpy


GLB_TARGETS = {
    "door-knocker.glb": "DoorKnocker",
    "door-nail.glb": "DoorNail",
    "door-pin.glb": "DoorPin",
    "railing-pillar.glb": "RailingPillar",
    "railing-vase.glb": "RailingVase",
    "wall-eave.glb": "WallEave",
    "pendent-fish.glb": "PendentFish",
}

# 材质载体对象名 -> 导出文件名前缀（与 assetsIndex.xml 一致）
MATERIAL_TARGETS = {
    "matCube.Paint": "matcube-paint",
    "Paint.SkirtPanel": "paint-skirtpanel",
    "Paint.BandPanel": "paint-bandpanel",
    "Paint.LatticePanel": "paint-latticepanel",
    "Paint.Lattice.Wan": "paint-lattice-wan",
    "matCube.Plaster": "matcube-plaster",
    "matCube.Rock": "matcube-rock",
    "matCube.Stone": "matcube-stone",
    "matCube.SquareBrick": "matcube-squarebrick",
    "matCube.BrickVertical": "brickvertical",
    "matCube.BrickHorizontal": "brickhorizontal",
    "matCube.Gold": "matcube-gold",
    "matCube.Green.Dark": "matcube-green",
    "matCube.Wood": "matcube-wood",
    "Paint.Fang.Big": "paint-fang-big",
    "Paint.Fang.Small": "paint-fang-small",
    "Plate.Grass": "plate-grass",
}

# Blender shader 输入 -> 贴图后缀
SOCKET_SUFFIX = {
    "Base Color": "",
    "Color": "",
    "Normal": "_normal",
    "Roughness": "_rough",
    "Metallic": "_metal",
    "Alpha": "_alpha",
    "Emission": "_emissive",
    "Emission Color": "_emissive",
    "Specular IOR Level": "_spec",
}


def parse_args() -> tuple[Path, bool]:
    argv = sys.argv
    if "--" not in argv:
        raise SystemExit("缺少 -- 参数")
    args = argv[argv.index("--") + 1 :]
    out = Path(".").resolve()
    probe = False
    i = 0
    while i < len(args):
        if args[i] == "--out" and i + 1 < len(args):
            out = Path(args[i + 1]).resolve()
            i += 2
        elif args[i] == "--probe":
            probe = True
            i += 1
        else:
            i += 1
    return out, probe


def socket_role(node: bpy.types.Node) -> str | None:
    """从 Image Texture 的输出连线推断用途后缀。"""
    for out in node.outputs:
        for link in out.links:
            to_node = link.to_node
            # NormalGL 常接到 Normal Map 节点的 Color 输入（名字就叫 Color）
            if to_node is not None and to_node.type == "NORMAL_MAP":
                return "_normal"
            if to_node is not None and to_node.type == "BUMP":
                return "_bump"
            name = link.to_socket.name
            if name in SOCKET_SUFFIX:
                return SOCKET_SUFFIX[name]
            lower = name.lower()
            if "normal" in lower:
                return "_normal"
            if "rough" in lower:
                return "_rough"
            if "metal" in lower:
                return "_metal"
            if "color" in lower:
                return ""
    return None


def material_stem(stem: str, mat: bpy.types.Material, slot_count: int) -> str:
    """单个材质槽直接用约定名；多槽时附加材质名以免互相覆盖。"""
    if slot_count <= 1:
        return stem
    safe = "".join(c if c.isalnum() or c in "-_." else "-" for c in mat.name)
    return f"{stem}-{safe}"


def probe() -> None:
    print("=== GLB targets ===")
    for filename, obj_name in GLB_TARGETS.items():
        obj = bpy.data.objects.get(obj_name)
        if obj is None:
            print(f"MISSING  {obj_name} -> {filename}")
        else:
            mats = [m.name for m in obj.data.materials] if obj.type == "MESH" else []
            print(f"OK       {obj_name} type={obj.type} dim={tuple(round(v, 4) for v in obj.dimensions)} mats={mats}")

    print("=== Material targets ===")
    for obj_name, stem in MATERIAL_TARGETS.items():
        obj = bpy.data.objects.get(obj_name)
        if obj is None:
            print(f"MISSING  {obj_name} -> {stem}")
            continue
        mats = [m for m in obj.data.materials if m is not None]
        if not mats:
            print(f"NO-MAT   {obj_name}")
            continue
        print(f"OK       {obj_name} slots={[m.name for m in mats]}")
        for mat in mats:
            if not mat.use_nodes or mat.node_tree is None:
                continue
            print(f"         mat={mat.name}")
            for node in mat.node_tree.nodes:
                if node.type != "TEX_IMAGE" or node.image is None:
                    continue
                img = node.image
                suffix = socket_role(node)
                print(
                    f"           img={img.name!r} size={tuple(img.size)} "
                    f"packed={img.packed_file is not None} role={suffix!r} "
                    f"src={img.filepath!r} node={node.name!r}"
                )

    gltf = bpy.ops.export_scene.gltf.get_rna_type()
    props = sorted(gltf.properties.keys())
    wanted = [p for p in props if p in {"export_format", "use_selection", "export_apply", "export_yup", "export_materials", "export_image_format"}]
    print("=== glTF operator props ===", wanted)


def export_glb(out_glb: Path) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    for filename, obj_name in GLB_TARGETS.items():
        obj = bpy.data.objects.get(obj_name)
        if obj is None:
            print(f"[skip] 缺少对象 {obj_name}")
            continue
        # 资产在 blend 里被摆放到场景各处（location 可达 -12m），
        # 必须临时归零再导出，否则 GLB 根节点带 translation，加载后附件飞到建筑外。
        # 归零只动 object.location，不改几何局部坐标；pivot 语义（居中 / 底部）保持不变。
        saved_location = obj.location.copy()
        obj.location = (0.0, 0.0, 0.0)
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        target = out_glb / filename
        bpy.ops.export_scene.gltf(
            filepath=str(target),
            export_format="GLB",
            use_selection=True,
            export_apply=True,
            export_yup=True,
            export_cameras=False,
            export_lights=False,
        )
        obj.select_set(False)
        obj.location = saved_location
        print(f"[glb]   {obj_name} -> {target.name} (origin 归零)")


def export_textures(out_tex: Path) -> None:
    # 用 Standard 视图变换保存，避免 Filmic 把基础色整体压暗
    view = bpy.context.scene.view_settings
    old_view, old_look = view.view_transform, view.look
    try:
        view.view_transform = "Standard"
        try:
            view.look = "Medium High Contrast"
        except TypeError:
            view.look = "None"
    except Exception:
        pass

    saved: set[str] = set()
    for obj_name, stem in MATERIAL_TARGETS.items():
        obj = bpy.data.objects.get(obj_name)
        if obj is None:
            print(f"[skip] 缺少材质载体 {obj_name}")
            continue
        mats = [m for m in obj.data.materials if m is not None]
        if not mats:
            print(f"[skip] {obj_name} 无材质")
            continue
        for mat in mats:
            if not mat.use_nodes or mat.node_tree is None:
                continue
            local_stem = material_stem(stem, mat, len(mats))
            for node in mat.node_tree.nodes:
                if node.type != "TEX_IMAGE" or node.image is None:
                    continue
                img = node.image
                suffix = socket_role(node) or ""
                # 保留源格式：qunban/taohuan 的 diffuse 是 JPEG，别硬存成 .png
                fmt = img.file_format if img.file_format in {"PNG", "JPEG"} else "PNG"
                ext = ".jpg" if fmt == "JPEG" else ".png"
                filename = f"{local_stem}{suffix}{ext}"
                if filename in saved:
                    continue
                target = out_tex / filename
                try:
                    # 不要 unpack：Blender 5.3 下 unpack 会丢弃 packed 数据且不加载像素，
                    # 之后 save() 会报「未包含任何图像数据」。直接保存 packed 图像即可。
                    img.file_format = fmt
                    img.filepath_raw = str(target)
                    img.save()
                except Exception as exc:
                    try:
                        img.save_render(filepath=str(target), scene=bpy.context.scene)
                    except Exception as exc2:
                        print(f"[warn] {obj_name}/{img.name} 保存失败: {exc}; {exc2}")
                        continue
                saved.add(filename)
                print(f"[tex]   {obj_name} / {mat.name} / {img.name} -> {filename}")

    view.view_transform, view.look = old_view, old_look


def main() -> None:
    out, probe_only = parse_args()
    if probe_only:
        probe()
        return
    glb_dir = out / "models" / "decor"
    tex_dir = glb_dir / "tex"
    glb_dir.mkdir(parents=True, exist_ok=True)
    tex_dir.mkdir(parents=True, exist_ok=True)
    export_glb(glb_dir)
    export_textures(tex_dir)
    print(f"[done] GLB -> {glb_dir}\n[done] TEX -> {tex_dir}")


if __name__ == "__main__":
    main()
