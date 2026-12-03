"""Stage Editor assets and collect finished files for the workbench's native queue."""

import copy
import os
import re
import shutil
import tempfile
from pathlib import Path, PurePosixPath
from uuid import UUID


NAMESPACE = "ahab_editor_jobs"
PROJECT_ROOT = "h3take_projects"
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff", ".tif", ".avif"}
AUDIO_SUFFIXES = {".wav", ".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".aiff", ".aif", ".wma"}
EDITOR_AUDIO_LOADERS = {"H3LoadSound", "H3EditorLoadSound"}
NATIVE_AUDIO_LOADER = "LoadAudio"
NATIVE_AUDIO_TRIMMER = "TrimAudioDuration"


def _job_path(job_id):
    if not isinstance(job_id, str) or str(UUID(job_id)) != job_id:
        raise ValueError("无效的编辑器任务编号。")
    return PurePosixPath(NAMESPACE, job_id)


def _editor_path(value):
    if (not isinstance(value, str) or any(char in value for char in "\\\x00[]")
            or any(part in ("", ".", "..") for part in value.split("/"))):
        raise ValueError("无效的编辑器素材路径。")
    path = PurePosixPath(value)
    if len(path.parts) < 3 or path.parts[0] != PROJECT_ROOT:
        raise ValueError("只允许使用编辑器项目中的素材。")
    return path


def _exact_path(root, rel_path):
    root = Path(root).resolve(strict=True)
    path = root.joinpath(*rel_path.parts)
    if path.resolve() != path:
        raise ValueError("任务素材路径指向了其他目录。")
    return path


def _readable_file(path):
    if not path.is_file():
        raise ValueError("找不到任务所需的素材或视频。")
    return path


def _copy_atomic(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, prefix=".ahab-copy-", delete=False) as target:
        part = Path(target.name)
    try:
        shutil.copyfile(source, part)
        os.replace(part, destination)
    finally:
        part.unlink(missing_ok=True)


def stage_graph(graph, job_id, editor_output, main_temp):
    """Copy this graph's private references into the native worker's temp directory."""
    stage_rel = _job_path(job_id)
    stage = _exact_path(main_temp, stage_rel)
    staged = copy.deepcopy(graph)
    output = [node for node in staged.values() if node["class_type"] == "SaveVideo"]
    if len(output) != 1:
        raise ValueError("工作台视频任务必须有一个成片输出。")
    marked = {node["class_type"] for node in staged.values()}
    if "SelfLiftH3Sampler" not in marked or {"pi-Flow Scheduler", "DWD Decode"} & marked:
        raise ValueError("编辑器视频任务必须使用二采 MiniMax H3 工作流。")
    dest = _editor_path(output[0]["inputs"]["filename_prefix"])
    if dest.parts[2] != "clips":
        raise ValueError("任务没有有效的编辑器成片路径。")
    output[0]["inputs"]["filename_prefix"] = str(stage_rel / "result")

    stage.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    stage.mkdir(mode=0o700)
    copies = {}

    def media(path, suffixes):
        rel = _editor_path(path)
        source = _readable_file(_exact_path(editor_output, rel))
        suffix = source.suffix.lower()
        if suffix not in suffixes:
            raise ValueError("工作流中有不支持的参考素材格式。")
        if source not in copies:
            filename = f"asset-{len(copies) + 1}{suffix}"
            _copy_atomic(source, stage / filename)
            copies[source] = f"{stage_rel / filename} [temp]"
        return copies[source]

    try:
        for node_id, node in list(staged.items()):
            inputs = node["inputs"]
            if node["class_type"] == "ShortDramaReadImage":
                value = inputs.get("image")
                if not isinstance(value, str) or not value.endswith(" [output]"):
                    raise ValueError("编辑器图片必须来自项目输出目录。")
                inputs["image"] = media(value.removesuffix(" [output]"), IMAGE_SUFFIXES)
            elif node["class_type"] in EDITOR_AUDIO_LOADERS:
                audio_id = f"{node_id}:bridge-load"
                if audio_id in staged:
                    raise ValueError("编辑器参考音频的节点编号重复。")
                staged[audio_id] = {"class_type": NATIVE_AUDIO_LOADER,
                                    "inputs": {"audio": media(inputs["file"], AUDIO_SUFFIXES)}}
                staged[node_id] = {
                    "class_type": NATIVE_AUDIO_TRIMMER,
                    "inputs": {"audio": [audio_id, 0], "start_index": inputs["start"],
                               "duration": inputs["seconds"]},
                }
    except BaseException:
        shutil.rmtree(stage)
        raise
    return staged


def adopt_output(file, job_id, editor_prefix, main_output, editor_output):
    """Atomically copy only the history file belonging to this job back to its project."""
    stage_rel = _job_path(job_id)
    if (not isinstance(file, dict) or file.get("type") != "output"
            or file.get("subfolder") != str(stage_rel)
            or not re.fullmatch(r"result_\d+_\.mp4", str(file.get("filename") or ""))):
        raise ValueError("工作台成片不属于此编辑器任务。")
    source = _readable_file(_exact_path(main_output, stage_rel / file["filename"]))
    prefix = _editor_path(editor_prefix)
    if prefix.parts[2] != "clips":
        raise ValueError("任务没有有效的编辑器成片路径。")
    rel = prefix.parent / (prefix.name + ".mp4")
    dest = _exact_path(editor_output, rel)
    _copy_atomic(source, dest)
    return {"filename": dest.name, "subfolder": str(rel.parent), "type": "output"}


def cleanup(job_id, main_temp, main_output, *, keep_output=False):
    """Remove staged inputs and failed outputs, leaving successful native results playable."""
    stage_rel = _job_path(job_id)
    for root in (main_temp,) if keep_output else (main_temp, main_output):
        stage = _exact_path(root, stage_rel)
        if stage.exists():
            shutil.rmtree(stage)
