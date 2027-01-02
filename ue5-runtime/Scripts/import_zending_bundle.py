# -*- coding: utf-8 -*-
"""
Headless UE5 Editor Python script to import a ZENDING UE5 Scene Bundle (`ue5-scene-manifest.json`)
into a persistent `.umap` level with Lumen, Nanite, SkyLight HDR, and Actor tags (`entityId` / `assetCode`).

Usage (UE 5.4 / 5.5):
  UnrealEditor-Cmd.exe ZendingTwinRuntime.uproject ^
    -ExecutePythonScript="Scripts/import_zending_bundle.py" ^
    -BundleDir="C:/path/to/MyFactory-ue5-bundle" ^
    -TargetMap="/Game/ZendingImported/MyFactory"
"""
import json
import os
import sys


def parse_cli_args(argv):
    bundle_dir = None
    target_map = "/Game/ZendingImported/ImportedScene"
    for arg in argv:
        if arg.startswith("-BundleDir="):
            bundle_dir = arg.split("=", 1)[1].strip().strip('"')
        elif arg.startswith("-TargetMap="):
            target_map = arg.split("=", 1)[1].strip().strip('"')
    return bundle_dir, target_map


def validate_safe_relative_path(bundle_dir, rel_path):
    normalized = os.path.normpath(rel_path)
    if os.path.isabs(normalized) or normalized.startswith(".."):
        raise ValueError(f"Unsafe relative asset path in bundle manifest: {rel_path}")
    full_path = os.path.abspath(os.path.join(bundle_dir, normalized))
    root = os.path.abspath(bundle_dir)
    if not full_path.startswith(root + os.sep) and full_path != root:
        raise ValueError(f"Asset path escapes bundle directory: {rel_path}")
    return full_path


def load_manifest(bundle_dir):
    manifest_path = os.path.join(bundle_dir, "ue5-scene-manifest.json")
    with open(manifest_path, "r", encoding="utf-8") as fp:
        manifest = json.load(fp)
    if manifest.get("schemaVersion") != 1:
        raise ValueError(f"Unsupported UE5 bundle schemaVersion: {manifest.get('schemaVersion')}")
    return manifest


def import_in_unreal(bundle_dir, target_map, manifest):
    import unreal  # type: ignore

    asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
    editor_actor_subsystem = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    level_subsystem = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    level_subsystem.new_level(target_map)

    imported_assets = {}
    asset_dest_root = "/Game/ZendingImported/Assets"

    def import_glb(rel_path):
        if rel_path in imported_assets:
            return imported_assets[rel_path]
        full_path = validate_safe_relative_path(bundle_dir, rel_path)
        task = unreal.AssetImportTask()
        task.filename = full_path
        task.destination_path = asset_dest_root
        task.automated = True
        task.save = True
        task.replace_existing = True
        asset_tools.import_asset_tasks([task])
        created = task.imported_object_paths[0] if task.imported_object_paths else None
        imported_assets[rel_path] = created
        return created

    # 1. Environment static mesh (Nanite enabled by default)
    env = manifest.get("environment")
    if env and env.get("modelPath"):
        env_asset_path = import_glb(env["modelPath"])
        if env_asset_path:
            asset_obj = unreal.EditorAssetLibrary.load_asset(env_asset_path)
            t = env.get("transform", {})
            loc = t.get("locationCm", {"x": 0, "y": 0, "z": 0})
            rot = t.get("rotationDeg", {"pitch": 0, "yaw": 0, "roll": 0})
            scale = t.get("scale", {"x": 1, "y": 1, "z": 1})
            actor = editor_actor_subsystem.spawn_actor_from_object(
                asset_obj,
                unreal.Vector(loc["x"], loc["y"], loc["z"]),
                unreal.Rotator(pitch=rot["pitch"], yaw=rot["yaw"], roll=rot["roll"]),
            )
            if actor:
                actor.set_actor_scale3d(unreal.Vector(scale["x"], scale["y"], scale["z"]))
                actor.set_actor_label("ZendingEnvironment")

    # 2. Scene entities (preserving EntityId / AssetCode tags & Static vs Movable mobility)
    for entity in manifest.get("entities", []):
        model_path = entity.get("modelPath")
        if not model_path:
            continue
        asset_path = import_glb(model_path)
        if not asset_path:
            continue
        asset_obj = unreal.EditorAssetLibrary.load_asset(asset_path)
        t = entity.get("transform", {})
        loc = t.get("locationCm", {"x": 0, "y": 0, "z": 0})
        rot = t.get("rotationDeg", {"pitch": 0, "yaw": 0, "roll": 0})
        scale = t.get("scale", {"x": 1, "y": 1, "z": 1})
        actor = editor_actor_subsystem.spawn_actor_from_object(
            asset_obj,
            unreal.Vector(loc["x"], loc["y"], loc["z"]),
            unreal.Rotator(pitch=rot["pitch"], yaw=rot["yaw"], roll=rot["roll"]),
        )
        if actor:
            actor.set_actor_scale3d(unreal.Vector(scale["x"], scale["y"], scale["z"]))
            actor.set_actor_label(entity.get("name") or entity.get("entityId"))
            if entity.get("visible") is False:
                actor.set_actor_hidden_in_game(True)
                actor.set_is_temporarily_hidden_in_editor(True)
            tags = [f"entityId:{entity.get('entityId', '')}"]
            if entity.get("assetCode"):
                tags.append(f"assetCode:{entity['assetCode']}")
            if entity.get("deviceType"):
                tags.append(f"deviceType:{entity['deviceType']}")
            actor.tags = tags
            if entity.get("mobility") == "Movable" and actor.root_component:
                actor.root_component.set_editor_property("mobility", unreal.ComponentMobility.MOVABLE)

    level_subsystem.save_current_level()
    unreal.log(f"[Zending] Imported UE5 Scene Bundle into {target_map}")


def main():
    bundle_dir, target_map = parse_cli_args(sys.argv[1:])
    if not bundle_dir:
        raise SystemExit("Missing required argument: -BundleDir=<path>")
    manifest = load_manifest(bundle_dir)
    import_in_unreal(bundle_dir, target_map, manifest)


if __name__ == "__main__":
    main()
