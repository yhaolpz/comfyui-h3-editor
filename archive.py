"""A project as one zip, to take it to another machine and open it there: a cloud GPU, Colab, or a friend's ComfyUI.

The zip holds project.json, a manifest.json, and the project's files under files/, at the paths they have inside the
project's folder. Three levels:

  all   everything in the folder: every take, the exports, the pictures and sounds. Not the revision history or the
        live previews, which belong to this machine.
  cut   the takes the timeline shows (the active take of every clip on the timeline and of every VFX clip), footage,
        pictures and sounds. Other takes are left out of the project too, so nothing points at a missing file.
  text  no renders: the shots, the cast, its pictures and voices, sounds, footage and VFX code. Every rendered take
        is left out, so the clips open unrendered, with their text, seeds and settings, ready to render again.

Opening a zip makes a new project, under the name it had if that is free. Every member is checked first: nothing is
written outside the new project's folder, links are refused, and the size must fit on the disk. What a zip never
carries (a revision history, previews, a project file under files/, hidden files) is not opened from one either.
"""
import json
import os
import shutil
import stat
import time
import zipfile

LEVELS = ("all", "cut", "text")
FORMAT = "h3-editor-project"
FORMAT_VERSION = 1
METADATA_LIMITS = {"manifest.json": 1 << 20, "project.json": 32 << 20}
MAX_MEMBERS = 100_000
SKIP_DIRS = {"history", "preview"}           # this machine's own: the revisions and the live previews
STORED = {".mp4", ".webm", ".mov", ".jpg", ".jpeg", ".png", ".webp", ".mp3", ".m4a", ".ogg", ".flac", ".safetensors"}


class ArchiveError(ValueError):
    """A zip that cannot be opened as a project, with the reason in words."""


def project_directory(path):
    """Resolve a project directory without accepting a link in place of the project."""
    path = os.path.abspath(path)
    expected = os.path.join(os.path.realpath(os.path.dirname(path)), os.path.basename(path))
    if os.path.islink(expected) or os.path.normcase(os.path.realpath(expected)) != os.path.normcase(expected):
        raise ArchiveError("linked project directories are not supported")
    return expected


def _inside(base, relative):
    expected = os.path.abspath(os.path.join(base, relative))
    if (not os.path.normcase(expected).startswith(os.path.normcase(base) + os.sep)
            or os.path.normcase(os.path.realpath(expected)) != os.path.normcase(expected)):
        raise ArchiveError("a project file is linked or outside its project")
    return expected


def _entry(path):
    info = os.stat(path, follow_symlinks=False)
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return None
    return info


def open_project_file(base, relative):
    """Read a regular project file without opening a terminal symlink."""
    path = _inside(base, relative)
    info = _entry(path)
    if info is None or not stat.S_ISREG(info.st_mode):
        raise ArchiveError("a project file must be a regular file")
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
                         | getattr(os, "O_BINARY", 0))
    source = os.fdopen(descriptor, "rb")
    current = os.fstat(source.fileno())
    if not stat.S_ISREG(current.st_mode) or not os.path.samestat(info, current):
        source.close()
        raise ArchiveError("a project file changed while opening it")
    return source


def _available_entries(here, names, predicate):
    for name in names:
        try:
            info = _entry(os.path.join(here, name))
        except FileNotFoundError:
            continue
        if info is not None and predicate(info.st_mode):
            yield name


def _tree(base):
    for here, dirs, files in os.walk(base):
        if here != base:
            _inside(base, os.path.relpath(here, base))
        dirs[:] = list(_available_entries(here, dirs, stat.S_ISDIR))
        yield here, dirs, list(_available_entries(here, files, stat.S_ISREG))


def copy_project(source, target):
    """Copy a project's regular files, without copying history, unfinished files, or links."""
    base = project_directory(source)
    target = project_directory(target)
    if not os.path.isdir(base) or os.path.normcase(target).startswith(os.path.normcase(base) + os.sep):
        raise ArchiveError("the project copy needs a source directory and a separate destination")
    os.mkdir(target)
    try:
        for here, dirs, files in _tree(base):
            dirs[:] = [name for name in dirs if name != "history"]
            directory = os.path.relpath(here, base)
            os.makedirs(os.path.join(target, directory), exist_ok=True)
            for name in files:
                if name == "project.json" or name.endswith(".tmp"):
                    continue
                relative = os.path.join(directory, name)
                with open_project_file(base, relative) as original, open(_inside(target, relative), "xb") as copy:
                    shutil.copyfileobj(original, copy, 1 << 20)
    except BaseException:
        shutil.rmtree(target, ignore_errors=True)
        raise


def _project_prefix(root_name, folder):
    return "%s/%s/" % (root_name, folder)


def _stem(name):
    """What a file's companions start with: a take's c..._t... id for its poster, sprite, peaks and hold, or the
    file's name without its extension for a sound's peaks."""
    base = os.path.basename(name)
    cut = base.find("_0000")
    return base[:cut] if cut > 0 else os.path.splitext(base)[0]


def referenced_files(value):
    """Every {file, subfolder} pair anywhere in the project's data, as subfolder/file paths."""
    if isinstance(value, dict):
        if isinstance(value.get("file"), str) and isinstance(value.get("subfolder"), str):
            yield value["subfolder"].replace("\\", "/").strip("/"), os.path.basename(value["file"])
        for inner in value.values():
            yield from referenced_files(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from referenced_files(inner)


def trimmed(data, keep):
    """The project's data as the zip carries it at a level: the takes it leaves out are left out of the data too."""
    if keep not in LEVELS:
        raise ArchiveError("keep is one of %s" % ", ".join(LEVELS))
    out = json.loads(json.dumps(data))
    out["pending"] = []
    out.pop("revision", None)
    if keep == "all":
        return out
    placed = {item.get("clip") for item in out.get("timeline", [])}
    for clip in out.get("clips", []):
        active = next((take for take in clip.get("takes", []) if take.get("id") == clip.get("active")), None)
        footage = clip.get("kind") == "footage"
        kept = active if active and (footage or (keep == "cut" and clip.get("id") in placed)) else None
        clip["takes"] = [kept] if kept else []
        clip["active"] = kept["id"] if kept else None
    for effect in out.get("effects", []) or []:
        active = next((take for take in effect.get("takes", []) if take.get("id") == effect.get("active")), None)
        kept = active if keep == "cut" else None
        effect["takes"] = [kept] if kept else []
        effect["active"] = kept["id"] if kept else None
    return out


def files_for(project_dir, root_name, folder, data, keep):
    """(paths inside the project folder to pack, files the project points at outside its folder)."""
    every = []
    base = project_directory(project_dir)
    for here, dirs, names in _tree(base):
        rel_dir = os.path.relpath(here, base).replace("\\", "/")
        top = rel_dir.split("/")[0]
        dirs[:] = [d for d in dirs if not (rel_dir == "." and d in SKIP_DIRS) and not d.startswith(".")]
        if top in SKIP_DIRS:
            continue
        for name in names:
            if name == "project.json" and rel_dir == ".":
                continue
            if name.endswith(".tmp"):
                continue
            relative = name if rel_dir == "." else rel_dir + "/" + name
            if not _own(relative):
                every.append(relative)
    prefix = _project_prefix(root_name, folder)
    refs = set(referenced_files(data))
    outside = sorted("%s/%s" % pair for pair in refs if not (pair[0] + "/").startswith(prefix))
    if keep == "all":
        return sorted(every), outside
    wanted = {pair[0][len(prefix):] + "/" + pair[1] if pair[0] + "/" != prefix else pair[1]
              for pair in refs if (pair[0] + "/").startswith(prefix)}
    stems = {}
    for path in wanted:
        stems.setdefault(os.path.dirname(path), set()).add(_stem(path))
    chosen = set()
    for path in every:
        directory, name = os.path.dirname(path), os.path.basename(path)
        if path in wanted or directory == "ratings":
            chosen.add(path)
            continue
        for stem in stems.get(directory, ()):
            if name == stem or (name.startswith(stem) and name[len(stem):len(stem) + 1] in ("_", ".")):
                chosen.add(path)
                break
    return sorted(chosen), outside


def measure(project_dir, root_name, folder, data):
    """How big the zip is at each level, before it is made: {level: {"bytes", "files"}}."""
    sizes = {}
    base = project_directory(project_dir)
    for keep in LEVELS:
        paths, outside = files_for(project_dir, root_name, folder, trimmed(data, keep), keep)
        total = sum(os.stat(_inside(base, p), follow_symlinks=False).st_size for p in paths)
        sizes[keep] = {"bytes": total, "files": len(paths), "outside": len(outside)}
    return sizes


def models_of(data):
    """What the project renders with, for whoever opens it to check before rendering."""
    loras = sorted({entry.get("file") for entry in (data.get("loras") or []) if isinstance(entry, dict) and entry.get("file")}
                   | {entry.get("file") for clip in data.get("clips", []) for entry in (clip.get("loras") or [])
                      if isinstance(entry, dict) and entry.get("file")})
    profiles = sorted({data.get("profile") or "hyperflow"} | {clip.get("profile") for clip in data.get("clips", []) if clip.get("profile")})
    return {"profiles": profiles, "loras": loras,
            "checkpoints": sorted({row.get("unet") for row in (data.get("checkpoints") or []) if isinstance(row, dict) and row.get("unet")})}


def pack(project_dir, root_name, folder, data, keep, target, release="unknown"):
    """Write the zip to target. Returns its manifest."""
    base = project_directory(project_dir)
    out = trimmed(data, keep)
    paths, outside = files_for(project_dir, root_name, folder, out, keep)
    manifest = {"format": FORMAT, "format_version": FORMAT_VERSION, "release": release, "name": data.get("name") or folder,
                "folder": folder, "keep": keep, "made": time.strftime("%Y-%m-%dT%H:%M:%S"), "files": len(paths),
                "models": models_of(out), "outside": outside}
    if len(paths) + len(METADATA_LIMITS) > MAX_MEMBERS:
        raise ArchiveError("the project holds too many files to archive")
    metadata = {name: json.dumps(value, indent=1).encode("utf-8")
                for name, value in (("manifest.json", manifest), ("project.json", out))}
    for name, value in metadata.items():
        if len(value) > METADATA_LIMITS[name]:
            raise ArchiveError("the project's %s is too large" % name)
    with zipfile.ZipFile(target, "x", allowZip64=True) as zipped:
        for name, value in metadata.items():
            zipped.writestr(name, value, compress_type=zipfile.ZIP_DEFLATED)
        for path in paths:
            method = zipfile.ZIP_STORED if os.path.splitext(path)[1].lower() in STORED else zipfile.ZIP_DEFLATED
            with open_project_file(base, path) as source:
                info = os.fstat(source.fileno())
                date = time.localtime(info.st_mtime)[:6]
                member = zipfile.ZipInfo("files/" + path, date if 1980 <= date[0] <= 2107 else (1980, 1, 1, 0, 0, 0))
                member.compress_type = method
                member.external_attr = info.st_mode << 16
                member.file_size = info.st_size
                with zipped.open(member, "w", force_zip64=True) as destination:
                    shutil.copyfileobj(source, destination, 1 << 20)
    return manifest


# Names Windows gives a meaning of its own, whatever extension follows: writing to one goes to a device, not a file.
DEVICES = {"con", "prn", "aux", "nul", "conin$", "conout$"} | {"%s%s" % (port, n) for port in ("com", "lpt") for n in range(10)}
# A colon names a drive or a stream of another file or folder on Windows (history::$INDEX_ALLOCATION is the folder
# history), and the rest are characters no file there can have. The editor names every file it writes without them.
UNSAFE = set(':<>"|?*')


def _plain(part):
    """Whether one name of a path means, on every system, the file or folder it spells."""
    return (part not in ("..", "") and not any(c in UNSAFE or ord(c) < 32 for c in part)
            and part.rstrip(". ").split(".")[0].strip().lower() not in DEVICES)


def _member_path(name):
    """A member's path inside the project folder, or an ArchiveError if it would land anywhere else."""
    clean = name.replace("\\", "/")
    if clean.startswith("/") or not all(_plain(part) for part in clean.split("/")):
        raise ArchiveError("the zip holds a file with an unsafe path: %s" % name[:120])
    return clean[len("files/"):]


def _own(path):
    """Whether a path inside a project folder is one a zip never carries, so it is not opened from one.

    The revisions and previews belong to the machine that made them, the project file is written by the
    server, and hidden files are never packed. A zip that holds one was made by hand: its revisions would
    sit in the new project's history as if they were its own, ready to be restored. Names are compared as
    Windows reads them, without case and without dots or spaces at the end.
    """
    parts = [part.rstrip(". ").lower() for part in path.split("/")]
    return parts[0] in SKIP_DIRS or parts == ["project.json"] or any(part.startswith(".") or not part for part in parts)


def _read_metadata(zipped, info):
    limit = METADATA_LIMITS[info.filename]
    if info.file_size > limit:
        raise ArchiveError("the zip's %s is too large" % info.filename)
    try:
        with zipped.open(info) as file:
            content = file.read(limit + 1)
        if len(content) > limit:
            raise ArchiveError("the zip's %s is too large" % info.filename)
        return json.loads(content)
    except ArchiveError:
        raise
    except (OSError, RuntimeError, ValueError, zipfile.BadZipFile) as error:
        raise ArchiveError("the zip's %s cannot be read" % info.filename) from error


def read(source):
    """The manifest and project of a zip, after checking every member. Raises ArchiveError."""
    try:
        zipped = zipfile.ZipFile(source)
    except (zipfile.BadZipFile, OSError) as error:
        raise ArchiveError("that is not a zip file") from error
    with zipped:
        entries = zipped.infolist()
        if len(entries) > MAX_MEMBERS:
            raise ArchiveError("the zip contains too many files")
        metadata = {}
        for info in entries:
            if info.filename not in METADATA_LIMITS:
                continue
            if info.filename in metadata:
                raise ArchiveError("the zip repeats %s" % info.filename)
            metadata[info.filename] = info
        if metadata.keys() != METADATA_LIMITS.keys():
            raise ArchiveError("that zip is not an H3 Editor project: it has no manifest.json and project.json. "
                               "Make one with Download as zip")
        manifest = _read_metadata(zipped, metadata["manifest.json"])
        if not isinstance(manifest, dict) or manifest.get("format") != FORMAT:
            raise ArchiveError("that zip is not an H3 Editor project")
        try:
            version = int(manifest.get("format_version", 0))
        except (ValueError, TypeError, OverflowError) as error:
            raise ArchiveError("the project format version is invalid") from error
        if version > FORMAT_VERSION:
            raise ArchiveError("that zip was made by a newer H3 Editor (%s). Update the pack to open it" % manifest.get("release", "?"))
        models = manifest.get("models", {})
        if not isinstance(models, dict) or not isinstance(models.get("loras", []), list) or any(
                not isinstance(lora, str) for lora in models.get("loras", [])):
            raise ArchiveError("the project model list is invalid")
        data = _read_metadata(zipped, metadata["project.json"])
        if not isinstance(data, dict) or not isinstance(data.get("clips"), list):
            raise ArchiveError("the zip's project.json is not a project")
        total = 0
        paths = set()
        for info in entries:
            if info.filename in metadata or info.is_dir():
                continue
            if not info.filename.startswith("files/"):
                raise ArchiveError("the zip holds a file outside files/: %s" % info.filename[:120])
            if (info.external_attr >> 16) & 0o170000 == 0o120000:
                raise ArchiveError("the zip holds a link, which is not opened: %s" % info.filename[:120])
            path = _member_path(info.filename)
            if _own(path):
                continue
            key = "/".join(part.rstrip(" .").lower() for part in path.split("/"))
            if key in paths:
                raise ArchiveError("the zip repeats a project file")
            paths.add(key)
            total += info.file_size
        manifest["unpacked_bytes"] = total
    return manifest, data


def unpack(source, target_dir):
    """Write the zip's files into target_dir, which must not exist yet. Returns (manifest, data)."""
    manifest, data = read(source)
    base = project_directory(target_dir)
    free = shutil.disk_usage(os.path.dirname(base)).free
    if manifest["unpacked_bytes"] > free * 0.95:
        raise ArchiveError("the project needs %.1f GB and the disk has %.1f GB free" % (manifest["unpacked_bytes"] / 1e9, free / 1e9))
    os.mkdir(base)
    try:
        with zipfile.ZipFile(source) as zipped:
            for info in zipped.infolist():
                if info.filename in ("manifest.json", "project.json") or info.is_dir():
                    continue
                relative = _member_path(info.filename)
                if _own(relative):
                    continue
                path = _inside(base, relative)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with zipped.open(info) as inside, open(path, "xb") as outside:
                    shutil.copyfileobj(inside, outside, 1024 * 1024)
    except BaseException:
        shutil.rmtree(base, ignore_errors=True)
        raise
    return manifest, data


def free_name(title, taken, slug):
    """The project's own name if no project has it, else the name with a number: Title 2, Title 3. slug makes a
    name into the folder it would get."""
    used = {str(name).lower() for name in taken}
    if slug(title).lower() not in used:
        return title
    number = 2
    while slug("%s %d" % (title, number)).lower() in used:
        number += 1
    return "%s %d" % (title, number)
