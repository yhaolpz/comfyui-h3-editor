"""Run the workbench's Qwen 3.8 prompt model on the native ComfyUI queue."""

import base64
import binascii
import io
import re
import shutil
from pathlib import Path
from uuid import UUID

from PIL import Image


MODEL = "Qwen3.8-27B-Q4_K_M.gguf"
PROJECTOR = "Qwen3.8-mmproj-BF16.gguf"
VARIANTS = {
    "large": ("千问 3.8 27B", "Qwen3.8-VL", MODEL, PROJECTOR),
    "small": ("千问 3.5 9B（轻量）", "Qwen3.5-VL", "Qwen3.5-9B-Q4_K_M.gguf", "Qwen3.5-9B-mmproj-F16.gguf"),
}
LOADER = "ZealmanLLM_ModelLoader"
GENERATOR = "ZealmanLLM_Generate"
NODES = (LOADER, GENERATOR, "PreviewAny", "LoadImage")
MAX_PICTURES = 9
STAGING = "ahab_editor_writer"
WORKFLOWS = {
    "write": "workflows/提示词工作流/1. 分镜规划 - 千问.app.json",
    "convert": "workflows/提示词工作流/2. H3 提示词 - 千问.app.json",
}


def submit_inputs(body):
    if not isinstance(body, dict):
        raise ValueError("请输入分镜写作内容。")
    system, user = body.get("system"), body.get("user")
    if not isinstance(system, str) or not system.strip() or len(system) > 12000:
        raise ValueError("写作指令为空或过长。")
    if not isinstance(user, str) or not user.strip() or len(user) > 32000:
        raise ValueError("分镜内容为空或过长。")
    pictures = body.get("pictures", [])
    if not isinstance(pictures, list) or len(pictures) > MAX_PICTURES:
        raise ValueError(f"最多可使用 {MAX_PICTURES} 张写作参考图。")
    return system, user, pictures


def _folder(temp, prompt_id):
    token = str(UUID(prompt_id))
    if token != prompt_id:
        raise ValueError("无效的写作任务编号。")
    root = Path(temp).resolve(strict=True)
    folder = root / STAGING / token
    if folder.resolve() != folder:
        raise ValueError("无效的写作素材目录。")
    return folder


def _jpeg(value):
    if not isinstance(value, str) or not value.startswith("data:image/jpeg;base64,") or len(value) > 1_400_000:
        raise ValueError("写作参考图需要使用小于 1 MB 的 JPEG。")
    try:
        data = base64.b64decode(value.split(",", 1)[1], validate=True)
        with Image.open(io.BytesIO(data)) as picture:
            if picture.format != "JPEG" or max(picture.size) > 768 or len(data) > 1024 * 1024:
                raise ValueError("参考图文件格式或大小无效。")
            picture.verify()
    except (binascii.Error, OSError, Image.DecompressionBombError) as error:
        raise ValueError("写作参考图无法读取。") from error
    return data


def compile_graph(saved_workflow, variant, system, user, pictures, temp, prompt_id):
    """Match the loader and inference settings of the live H3 prompt optimizer."""
    workflow_nodes(saved_workflow, {LOADER, GENERATOR, "PreviewAny"})
    _, family, model, projector = VARIANTS[variant]
    images = [_jpeg(picture) for picture in pictures]
    loader = {
        "模型系列": family, "主模型": model, "视觉投影mmproj": projector,
        "启用思考": False, "保留历史think": False, "上下文长度": 32768, "GPU层数": -1,
        "KV缓存K类型": "默认(F16)", "KV缓存V类型": "默认(F16)", "Qwen3.8推理强度": "xhigh",
        "MoE专家上CPU": False, "前N层专家上CPU": 0,
    }
    generator = {
        "zealman模型": ["1", 0], "系统提示词": system, "提示词": user, "最大边长": 1024,
        "最大生成token": 8192, "温度": 0.2, "top_p": 0.9, "top_k": 20, "seed": 0,
        "输出think块": False, "生成后自动卸载": True,
    }
    graph = {
        "1": {"class_type": LOADER, "inputs": loader},
        "2": {"class_type": GENERATOR, "inputs": generator},
        "3": {"class_type": "PreviewAny", "inputs": {"source": ["2", 0]}},
    }
    if not images:
        return graph
    folder = _folder(temp, prompt_id)
    folder.mkdir(mode=0o700, parents=True)
    try:
        for index, data in enumerate(images, 1):
            name = f"reference-{index}.jpg"
            (folder / name).write_bytes(data)
            node = str(index + 3)
            graph[node] = {"class_type": "LoadImage", "inputs": {"image": f"{STAGING}/{prompt_id}/{name} [temp]"}}
            generator["图片" if index == 1 else f"图片{index}"] = [node, 0]
    except OSError:
        cleanup(temp, prompt_id)
        raise
    return graph


def cleanup(temp, prompt_id):
    folder = _folder(temp, prompt_id)
    if folder.exists():
        shutil.rmtree(folder)


def workflow_nodes(saved_workflow, required):
    nodes = saved_workflow.get("nodes") or []
    by_kind = {node.get("type"): node for node in nodes if isinstance(node, dict)}
    if not required <= by_kind.keys():
        raise ValueError("已保存的提示词工作流缺少此操作所需的节点。")
    return by_kind


def compile_conversion(saved_workflow, variant, inputs):
    """Use the same saved standalone workflow's allowlisted prompt chain."""
    workflow_nodes(saved_workflow, {"ShortDramaQwenGGUFLoader", "ShortDramaH3Optimize", "PreviewAny"})
    _, _, model, projector = VARIANTS[variant]
    return {
        "1": {"class_type": "ShortDramaQwenGGUFLoader", "inputs": {"model_name": model, "mmproj_name": projector}},
        "2": {"class_type": "ShortDramaH3Optimize", "inputs": {**inputs, "model": ["1", 0]}},
        "3": {"class_type": "PreviewAny", "inputs": {"source": ["2", 0]}},
    }


def result(entry):
    output = (entry.get("outputs") or {}).get("3") or {}
    text = (output.get("text") or [""])[0]
    if not isinstance(text, str):
        return ""
    return re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE).strip()
