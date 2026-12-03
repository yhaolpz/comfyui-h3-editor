"""Compile managed H3 Editor renders from the saved Ahab two-pass workflow."""

import copy
import json
import math
import os
from functools import lru_cache
from pathlib import Path, PurePosixPath

if __package__:
    from . import ahab_native_queue
else:
    import ahab_native_queue

H3 = "ahab_h3"
MAX_REFERENCE_IMAGES = 7

# The node IDs and static inputs come from the saved #1 two-pass API export.
# Media and prompt inputs are filled from the Editor at render time.
WORKFLOWS = {
    H3: {
        "title": "二采 MiniMax H3",
        "hint": "支持人物参考图、参考音色与首尾帧，两阶段采样。",
        "condition": "20",
        "output": "30",
        "seed": ("26", "seed"),
        "steps": ("24", "steps"),
        "step_defaults": {"draft": 10, "final": 10},
        "scheduler": "beta",
        "references": ["image", "audio"],
    },
}

MODEL_INPUTS = ("unet_name", "clip_name", "vae_name", "lora_name", "upscaler_model", "tiny_vae")


def enabled():
    return os.environ.get("AHAB_EDITOR_NATIVE_WORKFLOWS") == "1"


@lru_cache(maxsize=len(WORKFLOWS))
def template(profile):
    path = Path(__file__).with_name("data") / "ahab_workflows" / (profile + ".json")
    with path.open(encoding="utf-8") as source:
        return json.load(source)


def profiles():
    result = {}
    for name, workflow in WORKFLOWS.items():
        models = [n["inputs"]["unet_name"] for n in template(name).values() if n["class_type"] == "UNETLoader"]
        result[name] = {
            "title": workflow["title"], "hint": workflow["hint"], "unet": models,
            "steps": dict(workflow["step_defaults"]), "sampler": "euler", "scheduler": workflow["scheduler"],
            "capabilities": {
                "references": list(workflow["references"]), "first_last": True, "native_audio": True,
                "finish": False, "motion": False, "sprite": False, "continuation": True,
                "continuation_mode": "first_frame",
                "steps": [10],
            },
        }
    return result


def _model_dependencies(graph):
    for node in graph.values():
        for key in MODEL_INPUTS:
            filename = node["inputs"].get(key)
            if isinstance(filename, str) and filename:
                yield node["inputs"], key, filename


def _missing(graph, available, extra_nodes=()):
    if available is None:
        return []
    installed = {str(name).replace("\\", "/"): name for name in available}
    files = {file for _, _, file in _model_dependencies(graph) if file not in installed}
    nodes = {node["class_type"] for node in graph.values()}.union(extra_nodes)
    if os.environ.get("AHAB_EDITOR_SHARED_QUEUE") == "1" and nodes & ahab_native_queue.EDITOR_AUDIO_LOADERS:
        # The shared worker receives the staged graph, where the private audio loader has been expanded.
        nodes.difference_update(ahab_native_queue.EDITOR_AUDIO_LOADERS)
        nodes.update((ahab_native_queue.NATIVE_AUDIO_LOADER, ahab_native_queue.NATIVE_AUDIO_TRIMMER))
    missing_nodes = {"node:" + name for name in nodes if "node:" + name not in installed} if any(
        name.startswith("node:") for name in installed
    ) else set()
    return sorted(files | missing_nodes)


def status(available):
    return [
        dict(profile, id=name, unet=profile["unet"][0], unet_text=None, lora=None, lora_text=None,
             available=not missing, missing=missing, managed_workflow=True)
        for name, profile in profiles().items()
        for missing in [_missing(template(name), available, ("ShortDramaReadImage",))]
    ]


def native_frames(seconds, fps=24):
    seconds = float(seconds)
    if not math.isfinite(seconds) or seconds <= 0:
        raise ValueError("请输入有效的镜头时长。")
    target = max(5, math.floor(seconds * fps + 0.5))
    return target + (5 - target) % 17


def _output_asset(asset):
    if not isinstance(asset, dict):
        raise ValueError("镜头参考素材路径无效。")
    filename, subfolder = asset.get("file"), asset.get("subfolder") or ""
    if (
        not isinstance(filename, str) or not filename or "/" in filename
        or not isinstance(subfolder, str)
    ):
        raise ValueError("镜头参考素材路径无效。")
    value = f"{subfolder}/{filename}" if subfolder else filename
    path = PurePosixPath(value)
    if (path.is_absolute() or not path.name or any(part in (".", "..") for part in value.split("/"))
            or any(char in value for char in "\\\x00[]")):
        raise ValueError("镜头参考素材路径无效。")
    return path.as_posix()


def _node(graph, node_id, class_type, **inputs):
    graph[node_id] = {"class_type": class_type, "inputs": inputs}
    return [node_id, 0]


def _image(graph, node_id, asset):
    return _node(graph, node_id, "ShortDramaReadImage", image=_output_asset(asset) + " [output]")


def _wire_h3(graph, condition, images, anchors, voice):
    for index, asset in enumerate(images):
        link = _image(graph, f"ahab-reference-{index}", asset)
        condition[f"ref_images.ref_image_{index}"] = link
        graph["36"]["inputs"][f"ref_image_{index + 1}"] = link
    if voice:
        condition["ref_audios.ref_audio_0"] = _node(
            graph, "ahab-voice", "H3LoadSound", file=_output_asset(voice), start=0.0, seconds=30.0,
        )
    positive = ["20", 0]
    for name, slot, asset in anchors:
        image = _image(graph, f"ahab-{name}-image", asset)
        graph["36"]["inputs"][f"{name}_image"] = image
        positive = _node(graph, f"ahab-{name}-guide", "MiniMaxH3AddGuide",
                         frame_idx=slot, positive=positive, latent=["20", 1], vae=["2", 0], image=image)
    graph["25"]["inputs"]["conditioning"] = positive
    graph["26"]["inputs"]["positive"] = positive


def compile_graph(profile, quality, *, prompt, width, height, frames, seed, prefix,
                  images=(), first=None, last=None, voice=None, available=None):
    workflow = WORKFLOWS[profile]
    graph = copy.deepcopy(template(profile))
    condition = graph[workflow["condition"]]["inputs"]
    condition.update(prompt=prompt, width=int(width), height=int(height), length=int(frames))
    seed_id, seed_field = workflow["seed"]
    graph[seed_id]["inputs"][seed_field] = int(seed)
    n_steps, step_field = workflow["steps"]
    steps = workflow["step_defaults"][quality]
    graph[n_steps]["inputs"][step_field] = steps
    graph[workflow["output"]]["inputs"]["filename_prefix"] = prefix
    anchors = [(name, offset, asset) for name, offset, asset in (("first", 0, first), ("last", -1, last)) if asset]

    if len(images) > MAX_REFERENCE_IMAGES:
        raise ValueError(f"二采 MiniMax H3 最多可接入 {MAX_REFERENCE_IMAGES} 张人物参考图。")
    _wire_h3(graph, condition, images, anchors, voice)

    missing = _missing(graph, available)
    if missing:
        raise ValueError("此渲染方式缺少模型或节点：" + "、".join(missing))
    if available is not None:
        installed = {str(name).replace("\\", "/"): name for name in available}
        for inputs, field, file in _model_dependencies(graph):
            inputs[field] = installed[file]
    return graph


def job_details(profile, graph):
    workflow = WORKFLOWS[profile]
    condition = graph[workflow["condition"]]["inputs"]
    steps_id, step_field = workflow["steps"]
    steps = graph[steps_id]["inputs"][step_field]
    used_models = {
        "profile": profile, "profile_title": workflow["title"], "steps": steps,
        "sampler": "euler",
    }
    for _, field, name in _model_dependencies(graph):
        if field == "unet_name":
            used_models["unet"] = name
        elif field == "lora_name":
            used_models["profile_lora"] = name
    return {
        "output_node": workflow["output"], "size": [condition["width"], condition["height"]],
        "models": used_models,
    }, condition["length"]
