const FPS = 24;
const $ = (id) => document.getElementById(id);
// Kept between visits, because ComfyUI only sends progress to the client that queued the render.
const clientId = (() => {
  try {
    const saved = localStorage.getItem("h3take.client");
    if (saved) return saved;
    const made = "h3editor-" + Math.random().toString(36).slice(2);
    localStorage.setItem("h3take.client", made);
    return made;
  } catch (_) {
    return "h3editor-" + Math.random().toString(36).slice(2);
  }
})();
// What a render is doing, by the graph node running. A final's refine pass (80 to 91) comes after the sound is decoded,
// and takes longer than the first pass on most cards: without its own labels it read as "Decoding the sound" throughout.
const STAGES = { 10: "Reading the prompt", 15: "Sampling", 16: "Decoding the picture", 17: "Decoding the sound", 80: "Preparing the final size",
  216: "Finding the performer", 218: "Tracking poses", 219: "Drawing the pose guide",
  231: "Preparing clean refine model", 238: "Loading SAM 3.1", 239: "Isolating the character", 240: "Tracking subject mask (SAM 3.1)",
  245: "Applying edit mask", 246: "Applying refine edit mask", 248: "Checking character swap", 250: "Compositing source plate",
  260: "Slicing window 1", 261: "Slicing pose window 1", 270: "Loading extra cast angle",
  31: "Loading RelayVSR 2x", 33: "Preparing RelayVSR 2x", 34: "Upscaling 2x (RelayVSR)", 35: "Decoding RelayVSR 2x", 36: "Finishing 2x size",
  82: "Enlarging", 83: "Enlarging", 86: "Preparing realism refine sampler", 90: "Refining at final size", 91: "Decoding the final picture", 18: "Assembling", 19: "Saving" };
// The nodes that report steps: the first pass, a final's refine pass, RelayVSR, and windowed relay samplers.
const STEPPED = new Set(["15", "34", "90"]);
const MOTION_MAX_SECONDS = 30;

function stageForNode(node) {
  const key = String(node || "");
  if (STAGES[key]) return STAGES[key];
  const id = Number(key);
  if (Number.isInteger(id) && id >= 320) {
    const win = Math.floor((id - 300) / 20) + 1;
    const offset = (id - 300) % 20;
    if (offset === 0) return "Slicing window " + win;
    if (offset === 1) return "Slicing pose window " + win;
    if (offset === 3) return "Preparing window " + win;
    if (offset === 4) return "Locking relay window " + win;
    if (offset === 5 && id >= 360) return "Refining 1088p window " + (Math.floor((id - 300) / 40) + 1);
    if (offset === 6) return "Sampling window " + win;
    if (offset === 7) return "Decoding window " + win;
    if (offset === 8) return "Joining window " + win;
  }
  return "";
}

const stageLabels = {
  "Reading the prompt": "正在读取提示词",
  "Sampling": "正在采样",
  "Decoding the picture": "正在解码画面",
  "Decoding the sound": "正在解码音频",
  "Preparing the final size": "正在准备成片尺寸",
  "Finding the performer": "正在定位表演者",
  "Tracking poses": "正在追踪姿势",
  "Drawing the pose guide": "正在绘制姿势引导",
  "Preparing clean refine model": "正在准备精修模型",
  "Loading SAM 3.1": "正在加载 SAM 3.1",
  "Isolating the character": "正在分离角色",
  "Tracking subject mask (SAM 3.1)": "正在追踪主体遮罩（SAM 3.1）",
  "Applying edit mask": "正在应用编辑遮罩",
  "Applying refine edit mask": "正在应用精修遮罩",
  "Checking character swap": "正在检查人物替换",
  "Compositing source plate": "正在合成原始画面",
  "Loading extra cast angle": "正在加载角色补充视角",
  "Loading RelayVSR 2x": "正在加载 RelayVSR 2 倍放大模型",
  "Preparing RelayVSR 2x": "正在准备 RelayVSR 2 倍放大",
  "Upscaling 2x (RelayVSR)": "正在放大 2 倍（RelayVSR）",
  "Decoding RelayVSR 2x": "正在解码 RelayVSR 放大结果",
  "Finishing 2x size": "正在整理 2 倍放大结果",
  "Enlarging": "正在放大",
  "Preparing realism refine sampler": "正在准备写实精修采样",
  "Refining at final size": "正在精修成片尺寸",
  "Decoding the final picture": "正在解码成片画面",
  "Assembling": "正在合成",
  "Saving": "正在保存",
  "Slicing window": "正在截取第 {n} 段",
  "Slicing pose window": "正在截取第 {n} 段姿势引导",
  "Preparing window": "正在准备第 {n} 段",
  "Locking relay window": "正在锁定第 {n} 段接力窗口",
  "Refining 1088p window": "正在精修第 {n} 段（1088p）",
  "Sampling window": "正在采样第 {n} 段",
  "Decoding window": "正在解码第 {n} 段",
  "Joining window": "正在拼接第 {n} 段",
};

function localizedStageForNode(node) {
  const stage = stageForNode(node);
  const window = stage.match(/^(.* window) (\d+)$/);
  return window ? (stageLabels[window[1]] || stage).replace("{n}", window[2]) : stageLabels[stage] || stage;
}

function isSteppedNode(node) {
  const key = String(node || "");
  if (STEPPED.has(key)) return true;
  const id = Number(key);
  if (!Number.isInteger(id) || id < 320) return false;
  const offset = (id - 300) % 20;
  return offset === 6 || (offset === 5 && id >= 360);
}

function motionStageForNode(stages, node) {
  const key = String(node || "");
  if (!key || !Array.isArray(stages)) return null;
  const direct = stages.find((s) => Array.isArray(s.nodes) && s.nodes.includes(key));
  if (direct) return direct.id;
  const id = Number(key);
  if (Number.isInteger(id) && id >= 260) {
    const sampling = stages.find((s) => s.id === "sampling");
    if (sampling) return sampling.id;
  }
  return null;
}

import { VfxRuntime } from "./vfx-runtime.js";
import { serverURL } from "./paths.js";
import { buildSpriteConfig, CAST_VIEWS, installSprites } from "./sprites.js";
import { installQueue } from "./queue.js";
import { cropWindow, editCrop } from "./crop.js";
import * as writer from "./writer.js";
import { curveLevel, soundEnvelope, resumeSoundMixer, setMediaLevel, setSoundLevel, disconnectSound } from "./sound-envelope.js?v=track";

const state = {
  folder: null,
  project: null,
  clip: null,
  item: null,
  person: null,
  gap: null,
  playhead: 0,
  playing: false,
  loop: false,
  zoom: 3,
  jobs: new Map(),
  running: null,
  edits: 0,
  savedEdits: 0,
  saving: null,
  quiet: false,
  profiles: [],
  finals: [],
  loras: [],
  patches: [],
  realism: null,
  sizes: null,
  upscalers: [],
  motion: null,
  managedWriter: null,
  checkpoints: [],
  presets: [],
  refmods: { installed: false, files: [], previews: {} },
  encoders: { text_encoders: [], projections: {}, vaes: [], auto: {}, missing: [] },
  samplers: [],
  schedulers: [],
  bin: null,
  sound: null,
  effect: null,
  range: null,
  sourceRange: null,
  comparison: null,
  soundDisplay: "waveform",
  looks: [],
  lookSelection: null,
  styleMarker: null,
  tab: "shot",
  folded: new Set(),
  expandedTakes: new Set(),
  source: null,
  sourceFrame: 0,
};
let undo = [];
let redo = [];
let saveTimer = 0;

const px = (frames) => frames * state.zoom;
const uid = (prefix) => prefix + Math.random().toString(36).slice(2, 8);
const clipOf = (id) => state.project.clips.find((c) => c.id === id);
const binOf = (id) => (id && (state.project.bins || []).find((b) => b.id === id)) || null;
// A bin is selected only while no clip or cast member is.
const selectedBin = () => (!state.clip && !state.person && binOf(state.bin)) || null;
// The clip the viewer shows on its own, picked in the Clips panel. Any other selection ends it.
const viewing = () => (state.source && state.source === state.clip && clipOf(state.source)) || null;
const sourceEnd = () => {
  const clip = viewing();
  const comparison = comparisonTakes(clip);
  return comparison ? Math.min(comparison.a.frames, comparison.b.frames) : activeTake(clip)?.frames || 0;
};
const here = () => (viewing() ? state.sourceFrame : state.playhead);
const viewEnd = () => (viewing() ? sourceEnd() : sceneEnd());
const itemLength = (item) => Math.max(1, Math.round((item.out - item.in) / (item.speed || 1)));
const itemEnd = (item) => item.start + itemLength(item);
const viewUrl = (file, subfolder) => serverURL("/view?type=output&filename=" + encodeURIComponent(file) + "&subfolder=" + encodeURIComponent(subfolder || ""));
const sorted = () => [...state.project.timeline].sort((a, b) => a.start - b.start);
const sceneEnd = () => state.project.timeline.reduce((end, item) => Math.max(end, itemEnd(item)), 0);

function activeTake(clip) {
  const takes = clip?.takes || [];
  return takes.find((t) => t.id === clip.active) || takes[takes.length - 1] || null;
}

function jobFor(clipId) {
  for (const job of state.jobs.values()) if (job.clip === clipId) return job;
  return null;
}

function timecode(frames) {
  const f = Math.max(0, Math.round(frames));
  const two = (n) => String(n).padStart(2, "0");
  return two(Math.floor(f / FPS / 60)) + ":" + two(Math.floor(f / FPS) % 60) + ":" + two(f % FPS);
}

// Messages stack, newest at the bottom, and each one can be closed. `action` adds a button, such as Undo.
function toast(message, bad = false, action = null) {
  const stack = $("toast");
  const el = document.createElement("div");
  el.className = "toast" + (bad ? " bad" : "");
  el.setAttribute("role", bad ? "alert" : "status");
  const text = document.createElement("span");
  text.textContent = message;
  el.append(text);
  let timer = 0;
  const close = () => {
    clearTimeout(timer);
    el.remove();
  };
  if (action) {
    const act = document.createElement("button");
    act.className = "toast-action";
    act.textContent = action.label;
    act.addEventListener("click", () => {
      close();
      action.run();
    });
    el.append(act);
  }
  const dismiss = document.createElement("button");
  dismiss.className = "toast-close";
  dismiss.setAttribute("aria-label", "关闭提示");
  dismiss.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>';
  dismiss.addEventListener("click", close);
  el.append(dismiss);
  // A message stays while the pointer is on it, so it can be read and acted on.
  const wait = () => (timer = setTimeout(close, bad ? 8000 : action ? 6000 : 4000));
  el.addEventListener("pointerenter", () => clearTimeout(timer));
  el.addEventListener("pointerleave", wait);
  // The same message again takes the place of the one already showing.
  for (const shown of [...stack.children]) {
    if (shown.firstElementChild.textContent === message) shown.remove();
  }
  while (stack.children.length >= 4) stack.firstElementChild.remove();
  stack.append(el);
  wait();
}

const undoAction = { label: "撤销", run: () => restore(undo, redo) };

async function api(path, options) {
  const response = await fetch(serverURL("/h3take/api" + path), options);
  if (!response.ok) {
    const text = await response.text();
    let message = text;
    try { message = JSON.parse(text).error || text; } catch (_) {}
    throw new Error(message || "请求失败。");
  }
  return response.json();
}

const postJson = (path, body, method = "POST") =>
  api(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// The server owns the project. The editor sends its copy with the revision it started from,
// and the server merges it with whatever else changed: finished renders, an agent, another window.
function save() {
  state.edits++;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 300);
}

const unsaved = () => state.edits !== state.savedEdits || state.saving !== null;

async function flush() {
  clearTimeout(saveTimer);
  while (state.saving) await state.saving;
  if (state.edits === state.savedEdits) return;
  const sent = state.edits;
  const folder = state.folder;
  state.saving = (async () => {
    try {
      const result = await postJson("/project/" + folder + "?client=" + clientId, state.project, "PUT");
      state.savedEdits = sent;
      if (folder === state.folder && state.edits === sent) adopt(result.project);
    } catch (error) {
      toast(error.message, true);
    } finally {
      state.saving = null;
    }
  })();
  await state.saving;
}

if (window.parent !== window) {
  window.h3EditorPrepareClose = async () => {
    if (fx.rendering) return { ok: false, message: "正在渲染视效，请完成后再退出编辑器。" };
    document.activeElement?.blur?.();
    await flush();
    return unsaved()
      ? { ok: false, message: "项目尚未保存，请检查连接后重试。" }
      : { ok: true };
  };
}

// Take the server's copy as the editor's own. Only safe when nothing local is waiting to be saved.
function adopt(project, { external = false } = {}) {
  const before = state.jobs;
  const same = JSON.stringify({ ...project, revision: 0 }) === JSON.stringify({ ...state.project, revision: 0 });
  if (same) {
    // Nothing changed but the revision. The panel's fields still write to the objects they
    // were built on, so those stay in place: swapping them would lose what is typed next.
    state.project.revision = project.revision;
    return;
  }
  state.project = project;
  motionTabState.report = null;
  ensureFormatChoices(project);
  syncJobs();
  if (!clipOf(state.clip)) state.clip = null;
  if (!state.project.timeline.some((i) => i.id === state.item)) state.item = null;
  if (state.person && !(state.project.cast || []).some((p) => p.id === state.person)) state.person = null;
  if (!binOf(state.bin)) state.bin = null;
  if (!effectOf(state.effect)) state.effect = null;
  if (external) {
    undo = [];
    redo = [];
  }
  for (const [id, job] of before) {
    if (state.jobs.has(id)) continue;
    const clip = clipOf(job.clip);
    if (!clip) continue;
    if (clip.takes.some((t) => t.id === job.take)) toast(clip.name + "已生成。");
    else if (clip.error && !job.reported) toast(clip.name + ": " + clip.error, true);
  }
  renderAll();
  ensureStrips();
}

async function refreshProject(external) {
  if (!state.folder || unsaved()) return;
  const folder = state.folder;
  const project = await api("/project/" + folder);
  if (folder === state.folder && !unsaved() && (project.revision || 0) > (state.project.revision || 0)) adopt(project, { external });
}

// Call before a change that undo should be able to reverse.
function checkpoint() {
  if (state.quiet) return;
  undo.push(JSON.stringify(state.project));
  if (undo.length > 100) undo.shift();
  redo = [];
}

function restore(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(state.project));
  // An undo is a new edit on top of the latest revision, not a step back to an old one.
  const revision = state.project.revision;
  state.project = JSON.parse(from.pop());
  state.project.revision = revision;
  if (!clipOf(state.clip)) state.clip = null;
  state.item = null;
  save();
  renderAll();
}

// Clips never overlap on one track. A clip dropped onto another pushes the later ones along.
function settle(moved) {
  const items = sorted();
  if (moved) {
    items.sort((a, b) => a.start - b.start || (a === moved ? -1 : b === moved ? 1 : 0));
  }
  let end = 0;
  for (const item of items) {
    const floor = end - (item.transition?.frames || 0);
    if (item.start < floor) item.start = floor;
    end = Math.max(end, itemEnd(item));
  }
}

function addClip() {
  checkpoint();
  const number = state.project.clips.length + 1;
  const clip = { id: uid("c"), name: "Clip " + number, action: "", camera: "", speaker: "", dialogue: "", sound: "", music: "", seconds: 5, takes: [], active: null };
  const bin = selectedBin();
  if (bin) clip.bin = bin.id;
  state.project.clips.push(clip);
  placeOnTimeline(clip, sceneEnd());
  setSource(null);
  state.clip = clip.id;
  state.person = null;
  state.sound = state.effect = state.gap = state.bin = null;
  state.item = state.project.timeline.at(-1).id;
  state.tab = "shot";
  save();
  setCollectionOpen("clips", true);
  renderAll();
  if (workspacePanels[0].offsetWidth) showWorkspacePanel("inspector");
  revealInspectorControl("textarea.big")?.focus();
}

// Python's round uses the even integer for an exact half.
function nearestEven(value) {
  const lower = Math.floor(value);
  return value - lower === 0.5 ? lower + lower % 2 : Math.round(value);
}

// Mirrors snap_frames and planned_frames in project.py: a clip is as long as its render will be.
function snapFrames(seconds) {
  return 5 + 17 * Math.max(1, nearestEven((seconds * FPS - 5) / 17));
}

function plannedFrames(clip) {
  const take = activeTake(clip);
  if (take) return take.frames;
  const src = clip.motion?.source;
  if (src && src.out > src.in) return src.out - src.in;
  return clip.link ? linkedFrames(clip.link, clip.seconds) : clip.sprite ? (clip.sprite.frames || 39) : snapFrames(clip.seconds);
}

// An unrendered clip follows its seconds on the timeline, and the clips after it move along.
function resizePlanned(clip) {
  if (clip.takes.length) return;
  const [first, last] = linkedRange(clip.link, plannedFrames(clip));
  for (const item of state.project.timeline) {
    if (item.clip !== clip.id) continue;
    const end = itemEnd(item);
    item.in = first;
    item.out = last;
    shiftFrom(end, itemEnd(item) - end, item);
  }
  settle(null);
  renderTimeline();
}

function placeOnTimeline(clip, start, [first, last] = linkedRange(clip.link, plannedFrames(clip))) {
  const item = { id: uid("i"), clip: clip.id, start, in: first, out: last };
  state.project.timeline.push(item);
  settle(item);
  return item;
}

function placeTakeAsClip(source, takeId, start = sceneEnd()) {
  const index = source?.takes.findIndex((take) => take.id === takeId) ?? -1;
  if (index < 0) return;
  checkpoint();
  const clip = structuredClone(source);
  const take = clip.takes[index];
  clip.id = uid("c");
  clip.name += " · Take " + (index + 1);
  clip.takes = [take];
  clip.active = take.id;
  clip.seed = take.seed ?? clip.seed;
  delete clip.error;
  if (take.saved) restoreTakeFields(clip, take.saved);
  else delete clip.mid_guides; // Older independent takes predate authored interior guides.
  const range = linkedRange(clip.link, take.frames);
  if (clip.link) {
    // Keep the rendered cut, but stop this copy from changing the original linked edit on re-render.
    clip.seconds = take.frames / FPS;
    delete clip.link;
  }
  state.project.clips.push(clip);
  const item = placeOnTimeline(clip, start, range);
  state.tab = "shot";
  save();
  selectClip(clip.id, item.id);
  seek(item.start);
  toast("已添加" + clip.name + "到时间线。", false, undoAction);
  return item;
}

const HOLD = 39;
const JOINT = 51;

// Mirrors arrives_on_pin in project.py. A bridge reaches the next clip on its first frame, pinned as the bridge's
// own last frame, unless it was made to hold the next clip's first frames. H3 moves into a pinned frame in one
// shot, and cuts to a run of held frames; holding suits a next clip that starts in mid-movement.
const arrivesOnPin = (link) => Boolean(link) && link.mode === "bridge" && link.arrive === "pin";
// Mirrors END_HOLD and end_hold in project.py: a bridge holds a short run of the next clip, picture and sound.
const END_HOLD = 22;
const endHold = (link) => link.end_hold || link.hold;

// Mirrors linked_length in project.py.
function linkedFrames(link, seconds) {
  const frames = seconds * FPS;
  if (link.anchor === "frame") {
    const target = Math.max(5, Math.floor(frames + 1.5));
    return 5 + 17 * Math.ceil((target - 5) / 17);
  }
  if (link.mode === "bridge" && !arrivesOnPin(link)) {
    return link.hold + JOINT * Math.max(endHold(link) === link.hold ? 2 : 1, nearestEven((frames + endHold(link)) / JOINT));
  }
  return link.hold + JOINT * Math.max(1, nearestEven(frames / JOINT));
}

// Mirrors HANDOVER in project.py. A linked clip and its source both show the held frames. The timeline cuts from
// one file to the other this many frames inside them, clear of the frames a decoder draws badly at the ends of a
// file and of the stretch where the held sound is softened.
const HANDOVER = 9;
const handoverOf = (link) => (link && link.handover) || 0;

// The part of a linked render the timeline shows. Held frames are already on screen in the source clip, except
// the last few, which a link with a handover plays itself.
function linkedRange(link, frames) {
  if (!link) return [0, frames];
  const over = handoverOf(link);
  if (link.mode === "extend_after") return [link.hold - over, frames];
  if (link.mode === "extend_before") return [0, frames - link.hold + over];
  // The last frame of a bridge that arrives on a pin is the next clip's own first frame, which that clip shows.
  if (arrivesOnPin(link)) return [link.hold - over, frames - 1];
  return [link.hold - over, frames - endHold(link) + over];
}

// A clip on the timeline shows a window of its take. Slipping slides the take under that window:
// the clip keeps its place and its length, and plays an earlier or a later part of the take.
function takeRoom(item) {
  const clip = clipOf(item.clip);
  const take = clip && activeTake(clip);
  if (!take) return null;
  const [first, last] = linkedRange(clip.link, take.frames);
  return { first, last, before: Math.max(0, item.in - first), after: Math.max(0, last - item.out) };
}

function slipBy(item, frames) {
  const room = takeRoom(item);
  if (!room) return 0;
  const shift = Math.max(-room.before, Math.min(room.after, Math.round(frames)));
  item.in += shift;
  item.out += shift;
  return shift;
}

function slipSelected(frames) {
  const item = state.project.timeline.find((i) => i.id === state.item);
  const room = item && takeRoom(item);
  if (!room) return;
  if (!room.before && !room.after) {
    toast("这个片段已使用整个版本，没有可滑移的余量。");
    return;
  }
  checkpoint();
  if (slipBy(item, frames)) {
    save();
    renderAll();
  }
}

function sideOf(item) {
  const take = activeTake(clipOf(item.clip));
  return { clip: item.clip, item: item.id, file: take.file, subfolder: take.subfolder, first: item.in, last: item.out };
}

// Mirrors is_tail and side_cut in project.py. A side records the frames that are held: they end at its last, or
// start at its first. The source is cut a handover inside them.
const isTail = (link, key) => key === "a" && link.mode !== "extend_before";
function sideCut(link, key) {
  const side = link[key];
  const over = handoverOf(link);
  if (key === "b" && arrivesOnPin(link)) return ["in", side.first];
  return isTail(link, key) ? ["out", side.last - over] : ["in", side.first + over];
}

// A linked clip was generated from specific frames. It no longer joins cleanly once those change.
function sideChanged(link, key) {
  const side = link[key];
  const item = state.project.timeline.find((i) => i.id === side.item);
  const take = activeTake(clipOf(side.clip));
  if (!item || !take) return false;
  const [which, frame] = sideCut(link, key);
  return take.file !== side.file || item[which] !== frame;
}

// Only a join that still exists can show, so a clip that moved away from its source is left alone.
function touches(clip, side) {
  const source = state.project.timeline.find((i) => i.id === side.item);
  if (!source) return false;
  return state.project.timeline.some((item) => item.clip === clip.id && (itemEnd(item) === source.start || itemEnd(source) === item.start));
}

function isStale(clip) {
  const link = clip.link;
  return clip.takes.length > 0 && ["a", "b"].some((key) => link?.[key] && sideChanged(link, key) && touches(clip, link[key]));
}

function followingItem(item) {
  return sorted().find((other) => other !== item && other.start >= itemEnd(item)) || null;
}

function selectedRendered() {
  const item = state.project.timeline.find((i) => i.id === state.item);
  return item && activeTake(clipOf(item.clip)) ? item : null;
}

// A bridge needs a rendered clip after it with the frames it will hold: 22 of them, or 39 for one that holds as many
// as of the first clip.
function bridgeable(item, next, arrive = "short") {
  const need = arrive === "hold" ? HOLD : arrive === "pin" ? 1 : END_HOLD;
  return Boolean(item && next && activeTake(clipOf(item.clip)) && activeTake(clipOf(next.clip)) && itemLength(item) >= HOLD
    && itemLength(next) >= need);
}

function updateTools() {
  const item = selectedRendered();
  const next = item && followingItem(item);
  const holdable = item && itemLength(item) >= HOLD;
  $("extendBack").disabled = !holdable;
  $("editWithPrompt").disabled = !activeTake(clipOf(state.clip)) || Boolean(jobFor(state.clip));
  const motionOff = motionUnavailable(clipOf(state.clip));
  $("motionTransfer").disabled = Boolean(motionOff);
  $("motionTransfer").title = motionOff;
  $("extendForward").disabled = !holdable;
  $("bridge").disabled = !bridgeable(item, next);
  $("bridgeHold").disabled = !bridgeable(item, next, "hold");
  $("merge").disabled = !(item && next && activeTake(clipOf(next.clip)) && next.start === itemEnd(item));
  $("remove").disabled = !(state.item || state.gap || state.sound || state.effect);
  $("ripple").disabled = !state.item;
  $("closeGap").disabled = !state.gap;
}

function shiftFrom(frame, by, skip = null) {
  for (const other of state.project.timeline) {
    if (other !== skip && other.start >= frame) other.start += by;
  }
}

// Mirrors continued_track in project.py: a linked clip holds the next slice of its source's track,
// so one long performance carries on across clips. Returns false, with a toast, when it cannot.
function continuedTrack(source, item, mode, frames, out = item.out) {
  if (!source.track) return null;
  if (speedOf(item) !== 1) {
    toast("请将" + source.name + "设为 100% 速度再续接音轨。", true);
    return false;
  }
  const from = mode === "extend_before"
    ? source.track.from + (item.in - (frames - HOLD)) / FPS
    : source.track.from + (out - HOLD) / FPS;
  if (from < -1e-6) {
    toast("音轨起点晚了" + (-from).toFixed(2) + "秒，无法续接。", true);
    return false;
  }
  return { ...source.track, from: Math.round(Math.max(0, from) * 1e6) / 1e6 };
}

// Mirrors snap_out and snap_in in holds.py. H3's picture latent repeats every 17 frames, and a take can hold
// another take's frames as the latents they were sampled in only when they start on that grid.
const CYCLE = 17;
function snapOut(out, hold, least) {
  const snapped = hold + Math.floor((out - hold) / CYCLE) * CYCLE;
  return snapped - hold >= Math.max(0, least) ? snapped : out;
}
function snapIn(start, hold, most) {
  const snapped = Math.ceil(start / CYCLE) * CYCLE;
  return snapped + hold <= most ? snapped : start;
}

// Where the frames a new linked clip holds end, or start, for it to hold latents: the end it carries on from moves
// back and the start it arrives at moves forward, by 16 frames at most. Imported footage has no latents and keeps
// its cuts. joinSide does the same and moves the cuts; this only looks.
function snappedCuts(item, mode, next) {
  const generated = (one) => clipOf(one.clip).kind !== "footage";
  const cuts = { in: item.in, out: item.out, nextIn: next ? next.in : null };
  if ((mode === "extend_after" || mode === "bridge") && generated(item)) cuts.out = snapOut(item.out, HOLD, item.in);
  if (mode === "extend_before" && generated(item)) cuts.in = snapIn(item.in, HOLD, item.out);
  if (mode === "bridge" && next && generated(next)) cuts.nextIn = snapIn(next.in, HOLD, next.out);
  return cuts;
}

// Trim an item to a new in or out and close up what follows it.
function moveCut(item, key, frame) {
  if (frame === item[key]) return;
  const end = itemEnd(item);
  item[key] = frame;
  shiftFrom(end, itemEnd(item) - end, item);
}

// Mirrors join_side in project.py: join one side of a link to its source where the source is cut now. The held
// frames end at that cut, or start at it, moved onto the latent's grid unless snap is off. The source is then cut
// a handover inside them, and the linked clip plays the rest of them itself.
function joinSide(link, key, item, snap = true) {
  const tail = isTail(link, key);
  const snaps = snap && clipOf(item.clip).kind !== "footage";
  const side = sideOf(item);
  if (key === "b" && arrivesOnPin(link)) {
    // The next clip stays cut where it is: its first frame is the pin.
    link[key] = side;
    return side;
  }
  if (tail) side.last = snaps ? snapOut(item.out, HOLD, item.in) : item.out;
  else side.first = snaps ? snapIn(item.in, key === "b" ? endHold(link) : HOLD, item.out) : item.in;
  link[key] = side;
  moveCut(item, ...sideCut(link, key));
  return side;
}

// arrive is how a bridge reaches the next clip: "short", on a short run of its first frames, "pin", on its first
// frame alone, or "hold", on as many frames as it holds of the first clip.
function addLinked(mode, arrive = "short") {
  const item = selectedRendered();
  if (!item) return;
  const source = clipOf(item.clip);
  const next = followingItem(item);
  const link = { mode, hold: HOLD, handover: HANDOVER };
  if (mode === "bridge" && arrive === "pin") link.arrive = "pin";
  else if (mode === "bridge" && arrive !== "hold") Object.assign(link, { arrive: "short", end_hold: END_HOLD });
  // Mirrors BRIDGE_SECONDS in project.py: a move between two framings needs room, or H3 dissolves or cuts instead.
  const seconds = link.arrive ? 6.375 : 4.25;
  const cuts = snappedCuts(item, mode, mode === "bridge" ? next : null);
  const track = continuedTrack(source, { ...item, in: cuts.in }, mode, linkedFrames(link, seconds), cuts.out);
  if (track === false) return;
  checkpoint();
  joinSide(link, "a", item);
  if (mode === "bridge") joinSide(link, "b", next);
  const titles = { extend_after: "After ", extend_before: "Before ", bridge: "Bridge from " };
  const clip = {
    id: uid("c"), name: titles[mode] + source.name, action: "", camera: "", speaker: "", dialogue: "",
    sound: "", music: "", seconds, takes: [], active: null, link,
  };
  if (source.cast?.length) clip.cast = [...source.cast];
  if (binOf(source.bin)) clip.bin = source.bin;
  // The new frames carry on the source's shot: the same model and LoRAs draw them, or the look changes at the join.
  if (source.profile) clip.profile = source.profile;
  if (source.loras?.length) clip.loras = structuredClone(source.loras);
  if (track) clip.track = track;
  state.project.clips.push(clip);
  const [first, last] = linkedRange(link, linkedFrames(link, seconds));
  const length = last - first;
  let start = itemEnd(item);
  if (mode === "extend_before") {
    start = item.start;
    shiftFrom(item.start, length);
  } else if (mode === "extend_after") {
    shiftFrom(start, length);
  } else {
    shiftFrom(next.start, start + length - next.start);
  }
  const placed = { id: uid("i"), clip: clip.id, start, in: first, out: last };
  state.project.timeline.push(placed);
  state.clip = clip.id;
  state.person = null;
  state.item = placed.id;
  state.tab = "shot";
  save();
  renderAll();
  revealInspectorControl("textarea.big")?.focus();
}

async function continueFromTail(item) {
  const folder = state.folder;
  try {
    await flush();
    if (folder !== state.folder) return;
    const path = "/project/" + folder;
    const reply = await postJson(path + "/ops", { revision: state.project.revision, client: clientId,
      ops: [{ op: "extend_after", item: item.id }] });
    const fresh = await api(path);
    if (folder !== state.folder || unsaved()) return;
    checkpoint();
    adopt(fresh);
    const created = reply.results[0];
    state.tab = "shot";
    selectClip(created.clip, created.item);
    revealInspectorControl('textarea[data-key="What happens"]')?.focus();
    toast("已创建续拍镜头。填写接下来的画面动作，再点击「生成片段」。");
  } catch (error) {
    toast(error.message, true);
  }
}

const assetUrl = (asset) => viewUrl(asset.file, asset.subfolder);

async function uploadPicture(file) {
  const form = new FormData();
  form.append("file", file);
  return api("/project/" + state.folder + "/asset", { method: "POST", body: form });
}

const FOOTAGE_EXT = /\.(mp4|mov|mkv|webm|avi|m4v|png|jpe?g|webp)$/i;
const PICTURE_EXT = /\.(png|jpe?g|webp)$/i;
const AUDIO_EXT = /\.(wav|mp3|flac|ogg|m4a|aac|opus)$/i;

function isPictureFile(file) {
  return Boolean(file && (/^image\/(png|jpeg|webp)$/i.test(file.type || "") || PICTURE_EXT.test(file.name || "")));
}

function isFootageFile(file) {
  return Boolean(file && (/^video\//i.test(file.type || "") || isPictureFile(file) || FOOTAGE_EXT.test(file.name || "")));
}

function isAudioFile(file) {
  return Boolean(file && (/^audio\//i.test(file.type || "") || AUDIO_EXT.test(file.name || "")));
}

const CAST_PICTURE_DRAG = "application/x-h3-cast-picture";

function isFileDrag(event) {
  const types = [...(event.dataTransfer?.types || [])];
  if (!types.includes("Files")) return false;
  if (draggedClip || types.includes("text/h3clip") || types.includes(TAKE_DRAG) || types.includes("application/x-h3-cast") || types.includes(CAST_PICTURE_DRAG)) return false;
  return true;
}

// Real footage and pictures become clips on the server, sized and timed like the renders.
async function importFootageFiles(files, { place = true, start = null, bin = undefined } = {}) {
  const list = [...(files || [])].filter(isFootageFile);
  if (!list.length) {
    toast("请拖入视频（MP4、MOV、WebM、MKV）或图片（PNG、JPEG、WebP）。", true);
    return [];
  }
  const folder = state.folder;
  const targetBin = bin === undefined ? (selectedBin()?.id || null) : bin;
  let nextStart = place && Number.isFinite(start) ? Math.max(0, Math.round(start)) : null;
  const imported = [];
  toast(list.length === 1 ? "正在导入" + list[0].name : "正在导入" + list.length + "个文件…");
  try {
    await flush();
    for (const file of list) {
      if (state.folder !== folder) break;
      const form = new FormData();
      form.append("file", file);
      form.append("client", clientId);
      form.append("place", place ? "true" : "false");
      if (nextStart !== null) form.append("start", String(nextStart));
      if (targetBin) form.append("bin", targetBin);
      const result = await api("/project/" + folder + "/import", { method: "POST", body: form });
      if (state.folder !== folder) break;
      if (!unsaved()) adopt(result.project);
      imported.push(result);
      if (nextStart !== null && Number.isFinite(result.frames)) nextStart += result.frames;
    }
    if (imported.length) {
      setCollectionOpen("clips", true);
      const first = imported[0];
      const last = imported.at(-1);
      selectClip(last.clip, place ? last.item : null);
      if (place) {
        const at = Number.isFinite(start) ? " at " + timecode(Math.max(0, Math.round(start))) : "";
        toast(imported.length === 1 ? list[0].name + "已加入时间线" + at + "." : "已导入" + imported.length + "个片段到时间线" + at + ".");
      } else {
        const where = targetBin && binOf(targetBin) ? binOf(targetBin).name : "Clips";
        toast(imported.length === 1 ? list[0].name + "已导入到" + where + "." : "已导入" + imported.length + "个片段到" + where + ".");
      }
    }
  } catch (error) {
    toast(error.message, true);
  }
  return imported;
}

async function importFootage() {
  const file = await pickFile($("importFile"));
  if (!file) return;
  await importFootageFiles([file], { place: true });
}

// A voice with no picture, such as a narrator. Its lines use the voice; it never appears in the shot.
async function addVoiceMember() {
  const [file] = await pickEditorMedia("audio", "voiceFile");
  if (!file) return;
  try {
    const voice = await uploadPicture(file);
    checkpoint();
    state.project.cast = state.project.cast || [];
    const person = { id: uid("p"), name: "Narrator" + (state.project.cast.some((p) => p.name === "Narrator") ? " " + (state.project.cast.length + 1) : ""), description: "", voice };
    state.project.cast.push(person);
    setCollectionOpen("cast", true);
    state.person = person.id;
    state.clip = null;
    state.item = null;
    save();
    renderAll();
  } catch (error) {
    toast(error.message, true);
  }
}

function setVoice(person, voice) {
  checkpoint();
  if (voice) person.voice = voice;
  else delete person.voice;
  save();
  renderAll();
}

async function grabVoice(person) {
  const item = itemAt(state.playhead);
  const take = activeTake(clipOf(item?.clip));
  if (!take) {
    toast("把播放头移到该角色开口的片段，然后点「使用播放头所在片段」。");
    return;
  }
  try {
    const last = Math.min(item.out, item.in + 30 * FPS);
    setVoice(person, await postJson("/project/" + state.folder + "/grab_sound", { file: take.file, subfolder: take.subfolder, first: item.in, last }));
    toast(person.name + "已使用音色，来源是" + clipOf(item.clip).name + ".");
  } catch (error) {
    toast(error.message, true);
  }
}

// A clip can hold a slice of a recorded track, such as a narration, and have its picture made to it.
function trackSection(clip, layAfterRender = false) {
  const box = document.createElement("div");
  box.className = "voice";
  const ways = document.createElement("div");
  ways.className = "ways";
  const button = (text, run) => {
    const element = document.createElement("button");
    element.className = "quiet";
    element.textContent = text;
    element.addEventListener("click", run);
    ways.append(element);
  };
  const hint = document.createElement("p");
  hint.className = "hint";
  if (clip.track) {
    const player = document.createElement("audio");
    player.controls = true;
    player.preload = "none";
    player.src = assetUrl(clip.track) + "#t=" + clip.track.from;
    box.append(player, field("从音轨的第几秒开始", clip.track.from, (v) => {
      if (Number(v) >= 0) clip.track.from = Number(v);
    }, { type: "number" }));
    button("移除录音轨", () => {
      checkpoint();
      delete clip.track;
      save();
      renderInspector();
    });
    hint.textContent = layAfterRender ? "生成完成后，将这段录音铺到成片。画面和口型按提示词生成。"
      : "画面会跟随这段录音，生成版本会保留原声。向后续拍可接着使用音轨的下一段。";
  } else {
    button("选择音频文件", async () => {
      const file = await pickFile($("voiceFile"));
      if (!file) return;
      try {
        const asset = await uploadPicture(file);
        checkpoint();
        clip.track = { ...asset, from: 0 };
        save();
        renderInspector();
      } catch (error) {
        toast(error.message, true);
      }
    });
    hint.textContent = layAfterRender ? "可选用现成录音作为生成视频的音轨。"
      : "使用现成录音（如旁白），按原声生成画面和口型。";
  }
  box.append(ways, hint);
  return [box];
}

function voiceSection(person) {
  const box = document.createElement("div");
  box.className = "voice";
  const ways = document.createElement("div");
  ways.className = "ways";
  const button = (text, run) => {
    const element = document.createElement("button");
    element.className = "quiet";
    element.textContent = text;
    element.addEventListener("click", run);
    ways.append(element);
  };
  if (person.voice) {
    const player = document.createElement("audio");
    player.controls = true;
    player.preload = "none";
    player.src = assetUrl(person.voice);
    box.append(player);
    if (person.file || person.refmod) button("移除音色", () => setVoice(person, null));
  }
  const voiceLabel = managedWorkflowMode() ? (person.voice ? "更换音色" : "添加音色")
    : (person.voice ? "Replace with a file" : "Upload a voice");
  button(voiceLabel, async () => {
    const [file] = await pickEditorMedia("audio", "voiceFile");
    if (!file) return;
    try {
      setVoice(person, await uploadPicture(file));
    } catch (error) {
      toast(error.message, true);
    }
  });
  button("使用播放头所在片段", () => grabVoice(person));
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = person.voice
    ? "在「说话人」中输入 @" + person.name + "，即可让该角色使用这个音色。最多取 30 秒录音。"
    : "给" + person.name + "添加音色，让角色各句台词保持相同的声音。";
  box.append(ways, hint);
  return box;
}

function pickFiles(input, { multiple = false } = {}) {
  return new Promise((resolve) => {
    input.multiple = Boolean(multiple);
    input.value = "";
    const finish = (files) => {
      input.multiple = false;
      resolve(files);
    };
    input.onchange = () => finish([...(input.files || [])]);
    input.oncancel = () => finish([]);
    input.click();
  });
}

function pickFile(input) {
  return pickFiles(input, { multiple: false }).then((files) => files[0] || null);
}

async function addCastFiles(files) {
  const list = [...(files || [])].filter(isPictureFile);
  if (!list.length) return toast("拖入 PNG、JPEG 或 WebP 图片以添加角色。", true);
  try {
    let lastPerson = null;
    for (const file of list) {
      const asset = await uploadPicture(file);
      checkpoint();
      state.project.cast = state.project.cast || [];
      const base = (file.name || "").replace(/\.[^.]+$/, "").trim().slice(0, 60);
      const name = base || ("Person " + (state.project.cast.length + 1));
      const person = { id: uid("p"), name, description: "", ...asset };
      state.project.cast.push(person);
      lastPerson = person;
    }
    if (lastPerson) {
      setCollectionOpen("cast", true);
      state.person = lastPerson.id;
      state.clip = null;
      state.item = null;
      save();
      renderAll();
      toast(list.length === 1 ? lastPerson.name + "已添加到角色库。" : "已添加" + list.length + "个角色。");
    }
  } catch (error) {
    toast(error.message, true);
  }
}

async function addCastMember() {
  const [file] = await pickEditorMedia("image", "castFile");
  if (!file) return;
  try {
    const asset = await uploadPicture(file);
    checkpoint();
    state.project.cast = state.project.cast || [];
    const person = { id: uid("p"), name: "Person " + (state.project.cast.length + 1), description: "", ...asset };
    state.project.cast.push(person);
    setCollectionOpen("cast", true);
    state.person = person.id;
    state.clip = null;
    state.item = null;
    save();
    renderAll();
  } catch (error) {
    toast(error.message, true);
  }
}

function setClipFrame(clip, side, asset) {
  checkpoint();
  if (asset) clip[side] = asset;
  else delete clip[side];
  save();
  renderInspector();
}

async function uploadFrame(clip, side) {
  const file = await pickFile($("frameFile"));
  if (!file) return;
  try {
    setClipFrame(clip, side, await uploadPicture(file));
  } catch (error) {
    toast(error.message, true);
  }
}

// A place a picture file can be dropped on: it lights up while one is dragged over it, and hands the dropped
// picture to take(file). Anything that is not a picture is turned away with a message.
function dropTarget(element, take, what = "a picture") {
  const pictures = (event) => [...(event.dataTransfer?.items || [])].some((row) => row.kind === "file");
  let depth = 0;
  element.addEventListener("dragenter", (event) => {
    if (!pictures(event)) return;
    event.preventDefault();
    depth += 1;
    element.classList.add("drop-hot");
  });
  element.addEventListener("dragover", (event) => {
    if (!pictures(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  element.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (!depth) element.classList.remove("drop-hot");
  });
  element.addEventListener("drop", (event) => {
    if (!pictures(event)) return;
    event.preventDefault();
    event.stopPropagation();
    depth = 0;
    element.classList.remove("drop-hot");
    const file = [...event.dataTransfer.files].find((f) => /^image\/(png|jpeg|webp)$/.test(f.type));
    if (!file) return toast("拖入" + what + "，支持 PNG、JPEG 或 WebP。", true);
    take(file);
  });
}

async function grabFrame(clip, side) {
  // The frame the viewer shows: of the clip on its own, or of the cut at the playhead.
  const alone = viewing();
  const item = alone ? null : itemAt(state.playhead);
  const take = comparisonTakes(alone)?.a || activeTake(alone || clipOf(item?.clip));
  if (!take) {
    toast("把播放头移到已生成的片段，再点「使用播放头画面」。");
    return;
  }
  try {
    const frame = alone
      ? Math.min(take.frames - 1, Math.round(state.sourceFrame))
      : Math.min(take.frames - 1, Math.round(item.in + (state.playhead - item.start) * speedOf(item)));
    setClipFrame(clip, side, await postJson("/project/" + state.folder + "/grab", { file: take.file, subfolder: take.subfolder, frame }));
  } catch (error) {
    toast(error.message, true);
  }
}

// Mirrors frame_of in project.py: a held end already has its real frames.
function frameUsable(clip, side) {
  const mode = clip.link?.mode;
  if (!mode) return true;
  return mode !== "bridge" && (side === "first") !== (mode === "extend_after");
}

// A frame the shot starts or ends on, in one compact row: a small picture, its name, and icon buttons.
// A picture dropped anywhere on the row becomes the frame.
function frameSlot(clip, side, label) {
  const slot = document.createElement("div");
  slot.className = "slot" + (clip[side] ? " set" : "");
  const picture = clip[side] ? inputPicture(clip, side, clip[side], label) : document.createElement("div");
  picture.className = "picture";
  const text = document.createElement("div");
  text.className = "slot-text";
  const title = document.createElement("span");
  title.className = "slot-name";
  title.textContent = label;
  const ways = document.createElement("div");
  ways.className = "ways";
  text.append(title, ways);
  if (clip[side]) {
    slot.title = "拖入图片替换" + label.toLowerCase();
    ways.append(
      iconButton("upload", "替换" + label.toLowerCase(), () => uploadFrame(clip, side)),
      iconButton("close", "移除" + label.toLowerCase(), () => setClipFrame(clip, side, null)),
    );
  } else {
    picture.append(icon("picture"));
    slot.title = "拖入图片作为镜头的首帧或尾帧。";
    ways.append(
      iconButton("grab", "使用播放头画面作为" + label.toLowerCase(), () => grabFrame(clip, side)),
      iconButton("upload", "上传图片作为" + label.toLowerCase(), () => uploadFrame(clip, side)),
    );
  }
  dropTarget(slot, async (file) => {
    try {
      setClipFrame(clip, side, await uploadPicture(file));
      toast(label + " of " + clip.name + " is " + file.name + ".");
    } catch (error) {
      toast(error.message, true);
    }
  }, "a picture for the " + label.toLowerCase());
  slot.append(picture, text);
  return slot;
}

function inputPicture(clip, key, asset, label) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "input-picture";
  button.setAttribute("aria-label", "预览" + label.toLowerCase());
  button.title = "预览" + label.toLowerCase();
  const image = document.createElement("img");
  image.alt = "";
  image.src = assetUrl(asset);
  button.append(image);
  button.onclick = () => {
    const pictures = [
      ["first", "First frame", frameUsable(clip, "first") && clip.first],
      ...(clip.mid_guides || []).map(guide => [guide.frame, "Guide at frame " + guide.frame, guide]),
      ["last", "Last frame", frameUsable(clip, "last") && clip.last],
    ].filter(([, , picture]) => picture);
    const dialog = $("inputReview"), nav = $("inputReviewNav"), preview = $("inputReviewImage");
    let index = Math.max(0, pictures.findIndex(row => row[0] === key));
    const choose = (next) => {
      index = next;
      const [, name, file] = pictures[index];
      $("inputReviewTitle").textContent = name;
      preview.alt = name;
      preview.src = assetUrl(file);
      for (const [i, control] of [...nav.children].entries()) control.setAttribute("aria-pressed", String(i === index));
    };
    nav.replaceChildren(...pictures.map(([, name], i) => {
      const control = document.createElement("button");
      control.className = "quiet";
      control.textContent = name;
      control.onclick = () => choose(i);
      return control;
    }));
    nav.hidden = pictures.length < 2;
    dialog.onkeydown = (event) => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      choose((index + (event.key === "ArrowRight" ? 1 : -1) + pictures.length) % pictures.length);
    };
    choose(index);
    dialog.showModal();
  };
  return button;
}

function castPicker(clip, pictured, canAdd) {
  const title = document.createElement("h3");
  title.textContent = "当前镜头出场角色";
  const picks = document.createElement("div");
  picks.className = "picks";
  for (const person of pictured) {
    const on = (clip.cast || []).includes(person.id);
    const pick = document.createElement("button");
    pick.className = "pick" + (on ? " on" : "");
    pick.setAttribute("aria-pressed", String(on));
    // A member that is only a RefMod uses its sidecar preview when present, or a compact RefMod mark.
    let image;
    if (person.file) {
      image = document.createElement("img");
      image.alt = "";
      image.src = assetUrl(person);
    } else {
      image = refmodVisual(person.refmod?.file, { compact: true });
    }
    const name = document.createElement("span");
    name.textContent = person.name;
    pick.append(image, name);
    pick.addEventListener("click", () => {
      checkpoint();
      clip.cast = on ? clip.cast.filter((id) => id !== person.id) : [...(clip.cast || []), person.id];
      save();
      renderInspector();
    });
    picks.append(pick);
  }
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = canAdd ? "在「画面动作」中输入 @" + pictured[0].name + "，指定此角色出场。"
    : "可点击移除已选的人物参考。";
  return [title, picks, hint];
}

function renderCast() {
  const list = $("cast");
  const cast = state.project.cast || [];
  if (!cast.length) {
    list.innerHTML = '<p class="empty">添加角色、场景图片，或添加旁白参考音频。</p>';
    list.style.display = "block";
    return;
  }
  list.style.display = "";
  list.replaceChildren(...cast.map((person) => {
    const button = document.createElement("button");
    button.className = "person" + (person.id === state.person ? " on" : "") + (person.voice && person.file ? " voiced" : "");
    button.dataset.person = person.id;
    if (person.voice) button.title = (person.file ? person.name + "已设置音色" : person.name + "仅有音色") + " · 双击编辑";
    else if (person.refmod && !person.file) button.title = person.name + " · RefMod: " + person.refmod.file + " · 双击编辑";
    else button.title = person.name + " · 双击编辑";
    let image;
    if (person.file) {
      image = document.createElement("img");
      image.alt = "";
      image.src = assetUrl(person);
    } else if (person.refmod) {
      const sameName = refmodLabel(person.refmod.file).toLowerCase() === String(person.name || "").trim().toLowerCase();
      image = refmodVisual(person.refmod.file, { alt: "", showName: !sameName });
    } else {
      image = document.createElement("span");
      image.className = "voice-mark";
    }
    const name = document.createElement("span");
    name.className = "person-name";
    name.textContent = person.name;
    button.append(image, name);
    button.draggable = true;
    button.addEventListener("dragstart", (event) => {
      // Dropped on a text field, the browser types this where it lands.
      event.dataTransfer.setData("text/plain", "@" + person.name + " ");
      event.dataTransfer.setData("application/x-h3-cast", person.id);
      event.dataTransfer.effectAllowed = "copy";
    });
    button.addEventListener("click", (event) => {
      const already = state.person === person.id && !state.clip && !state.item && !state.bin && !state.effect && !state.sound;
      if (!already) {
        setSource(null);
        state.person = person.id;
        state.clip = null;
        state.item = null;
        state.bin = null;
        state.effect = null;
        state.sound = null;
        state.tab = "shot";
        renderAll();
      }
      if (event.detail >= 2) openPerson(person.id);
    });
    return button;
  }));
}

const CAST_PICTURES = 8;

function refmodLabel(file) {
  const base = String(file || "").replaceAll("\\", "/").split("/").pop() || "";
  return base.replace(/\.(safetensors|pt|pth|bin)$/i, "") || base;
}

function refmodFolder(file) {
  const parts = String(file || "").replaceAll("\\", "/").split("/").filter(Boolean);
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "";
}

function refmodPreviewUrl(file) {
  const rev = file && state.refmods?.previews?.[file];
  if (!rev) return null;
  return serverURL("/h3take/api/refmods/preview?file=" + encodeURIComponent(file) + "&v=" + encodeURIComponent(rev));
}

function uniqueCastName(base) {
  const cast = state.project?.cast || [];
  const taken = new Set(cast.map((p) => String(p.name || "").trim().toLowerCase()));
  const clean = String(base || "").trim().slice(0, 60);
  if (!clean) return "Person " + (cast.length + 1);
  if (!taken.has(clean.toLowerCase())) return clean;
  for (let n = 2; n < 1000; n++) {
    const candidate = clean + " " + n;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return clean;
}

function syncRefmodMenu() {
  const button = $("addRefmod");
  if (button) button.hidden = managedWorkflowMode() || !state.refmods?.installed;
}

function refmodFallbackMark(file, { compact = false, showName = true } = {}) {
  const mark = document.createElement("span");
  mark.className = "mod-mark";
  mark.append(icon("layers"));
  if (!compact) {
    const label = showName && file ? refmodLabel(file) : "";
    if (label) {
      const name = document.createElement("span");
      name.className = "mod-mark-name";
      name.textContent = label;
      mark.append(name);
    }
    const tag = document.createElement("span");
    tag.className = "mod-mark-tag";
    tag.textContent = "RefMod";
    mark.append(tag);
  }
  return mark;
}

function refmodVisual(file, { compact = false, badge = true, showName = true, alt = "" } = {}) {
  const url = refmodPreviewUrl(file);
  if (!url) return refmodFallbackMark(file, { compact, showName });
  const wrap = document.createElement("span");
  wrap.className = "thumb-refmod";
  const image = document.createElement("img");
  image.alt = alt;
  image.src = url;
  image.addEventListener("error", () => wrap.replaceWith(refmodFallbackMark(file, { compact, showName })));
  wrap.append(image);
  if (badge && !compact) {
    const pill = document.createElement("span");
    pill.className = "refmod-badge";
    pill.textContent = "RefMod";
    wrap.append(pill);
  }
  return wrap;
}

async function refreshRefmods({ quiet = false } = {}) {
  try {
    const next = await api("/refmods");
    const prevKey = JSON.stringify(state.refmods);
    state.refmods = {
      installed: Boolean(next?.installed),
      files: next?.files || [],
      previews: next?.previews || {},
    };
    syncRefmodMenu();
    const changed = JSON.stringify(state.refmods) !== prevKey;
    if (changed) {
      renderCast();
      renderInspector();
    }
    if (!quiet) {
      const count = state.refmods.files.length;
      toast(count ? "找到" + count + (count === 1 ? " RefMod." : " RefMods.") : "models/refmods 中没有找到 RefMod。");
    }
    return { refmods: state.refmods, changed };
  } catch (error) {
    if (!quiet) toast(error.message, true);
    return { refmods: state.refmods, changed: false };
  }
}

// A RefMod is a reference saved with the ComfyUI-MiniMaxH3Mod pack. A cast member can carry one,
// beside its pictures or in place of them, and shots with that member render with it.
function refmodSection(person) {
  const current = person.refmod?.file || "";
  const known = state.refmods.files.includes(current);
  const canClear = Boolean(person.file || person.voice);
  const options = [
    ...(canClear ? [["", "None"]] : []),
    ...state.refmods.files.map((name) => [name, name]),
  ];
  if (current && !known) options.splice(canClear ? 1 : 0, 0, [current, current + " (not found)"]);
  if (!options.length) options.push(["", "No RefMods found"]);
  const pick = choice("RefMod 文件", options, current, (value) => {
    if (value) person.refmod = { file: value, strength: person.refmod?.strength ?? 1 };
    else if (person.file || person.voice) delete person.refmod;
    renderCast();
  });
  if (!state.refmods.files.length && !current) pick.querySelector("select").disabled = true;

  const row = document.createElement("div");
  row.className = "refmod-file-row";
  const refresh = iconButton("restore", "刷新 models/refmods 里的 RefMod 列表", async () => {
    refresh.disabled = true;
    await refreshRefmods();
    refresh.disabled = false;
  });
  row.append(pick, refresh);

  const parts = [row];
  if (person.refmod) {
    const strength = typeof person.refmod.strength === "number" ? person.refmod.strength : 1;
    const sRow = document.createElement("div");
    sRow.className = "refmod-strength-row";
    const sLabel = document.createElement("span");
    sLabel.textContent = "强度";
    sRow.append(sLabel, strengthSlider("RefMod strength", person.name + " RefMod 强度", strength, [0, 1], 1,
      (v) => { if (person.refmod) person.refmod.strength = v; }));
    parts.push(sRow);
  }
  const hint = document.createElement("p");
  hint.className = "hint";
  if (!state.refmods.installed) hint.textContent = "未安装 ComfyUI-MiniMaxH3Mod，生成时会跳过这个 RefMod。";
  else if (current && !known) hint.textContent = "生成时会跳过此项，直到" + current + "放入 models/refmods。";
  else if (!state.refmods.files.length) hint.textContent = "models/refmods 中还没有 RefMod。放入 .safetensors 文件后刷新，也可用 Create H3 RefMod 节点制作。";
  else if (person.refmod && !person.file) hint.textContent = "没有图片时，镜头会使用纯提示词模型，请在角色描述里写清外貌。完整 RefMod 可能让草稿生成明显变慢。";
  else hint.textContent = "来自 ComfyUI-MiniMaxH3Mod 的参考，将应用于所有包含此角色的镜头 · " + person.name + ". A whole RefMod can make drafts several times slower.";
  parts.push(hint);
  if (state.refmods.installed && person.file) {
    const making = current && !known;
    const make = document.createElement("button");
    make.className = "quiet wide";
    make.dataset.key = "Make a RefMod";
    make.textContent = making ? "正在制作 RefMod" : person.refmod ? "用这些图片重新制作" : "用这些图片制作 RefMod";
    make.disabled = making;
    make.addEventListener("click", () => makeRefmod(person));
    parts.push(make);
  }
  return parts;
}

// A cast member dropped into a clip's text is in the shot, so the clip takes its pictures too.
$("inspector").addEventListener("drop", (event) => {
  const id = event.dataTransfer?.getData("application/x-h3-cast");
  const clip = clipOf(state.clip);
  if (!id || !clip || !allowsReference(clip, "image") || !event.target.matches?.("textarea, input[type=text], input:not([type])")) return;
  const person = (state.project.cast || []).find((c) => c.id === id);
  if (!person || !(person.file || (!managedWorkflowMode() && person.refmod)) || (clip.cast || []).includes(id)) return;
  // After the browser has typed the name and the field has saved it.
  setTimeout(() => {
    const live = clipOf(clip.id);
    if (!live || (live.cast || []).includes(id)) return;
    live.cast = [...(live.cast || []), id];
    save();
    renderInspector();
    toast(person.name + "现在出场于" + live.name + ".");
  }, 0);
});

// @ cast mention autocomplete for prompt fields (What happens, Who speaks, Rewrite, Edit with prompt, Motion notes).
const MENTION_BOUNDARY = /[\s([{"',:;/\-—]/;

function castMentionContext(text, caret) {
  const value = String(text ?? "");
  const pos = Math.max(0, Math.min(value.length, Number(caret) || 0));
  const before = value.slice(0, pos);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && !MENTION_BOUNDARY.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (/[\r\n@]/.test(query)) return null;
  if (query.length > 64) return null;
  return { start: at, end: pos, query };
}

function matchCastMentions(cast, query, { mode = "all" } = {}) {
  const needle = String(query ?? "").trim().toLowerCase();
  const eligible = (cast || []).filter((person) => {
    if (!person || !String(person.name || "").trim()) return false;
    if (mode === "visual") return Boolean(person.file || person.refmod);
    return true;
  });
  // If the user typed a space after "@Name", only stay open when a cast name still matches the full query.
  const raw = String(query ?? "").toLowerCase();
  const scored = [];
  for (let i = 0; i < eligible.length; i++) {
    const person = eligible[i];
    const name = String(person.name).trim();
    const lower = name.toLowerCase();
    let rank = 0;
    if (!raw) {
      rank = 1;
    } else if (lower.startsWith(raw)) {
      rank = 1;
    } else if (needle && lower.includes(raw)) {
      rank = 2;
    } else {
      continue;
    }
    const modeBoost = mode === "voice" ? (person.voice ? 0 : 1) : 0;
    scored.push({ person, rank, modeBoost, index: i });
  }
  scored.sort((a, b) => a.modeBoost - b.modeBoost || a.rank - b.rank || a.index - b.index);
  return scored.map((row) => row.person);
}

function applyCastMention(text, start, end, name) {
  const value = String(text ?? "");
  const before = value.slice(0, start);
  const after = value.slice(end);
  const needsSpace = !after || !/^[\s,.;:!?)\]}]/.test(after);
  const inserted = "@" + String(name || "").trim() + (needsSpace ? " " : "");
  return { text: before + inserted + after, caret: before.length + inserted.length };
}

const castMention = (() => {
  let menu = null;
  let mirror = null;
  let target = null;
  let ctx = null;
  let items = [];
  let active = 0;
  let suppressInput = false;

  const ensureMenu = () => {
    if (menu) return menu;
    menu = document.createElement("div");
    menu.id = "castMentionMenu";
    menu.className = "menu cast-mention-menu";
    menu.setAttribute("popover", "manual");
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", "角色列表");
    menu.addEventListener("mousedown", (event) => event.preventDefault());
    document.body.append(menu);
    return menu;
  };

  const isOpen = () => Boolean(menu && menu.matches(":popover-open"));

  const close = () => {
    if (menu && menu.matches(":popover-open")) {
      try { menu.hidePopover(); } catch (_) {}
    }
    if (target) {
      target.removeAttribute("aria-expanded");
      target.removeAttribute("aria-controls");
      target.removeAttribute("aria-activedescendant");
    }
    target = null;
    ctx = null;
    items = [];
    active = 0;
  };

  const caretCoords = (el, pos) => {
    if (!mirror) {
      mirror = document.createElement("div");
      mirror.setAttribute("aria-hidden", "true");
      mirror.style.cssText = "position:fixed;top:-9999px;left:-9999px;visibility:hidden;pointer-events:none;overflow:hidden;";
      document.body.append(mirror);
    }
    const cs = getComputedStyle(el);
    const isArea = el.tagName === "TEXTAREA";
    const props = [
      "boxSizing", "width", "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing",
      "lineHeight", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
      "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "tabSize",
    ];
    for (const prop of props) mirror.style[prop] = cs[prop];
    mirror.style.whiteSpace = isArea ? "pre-wrap" : "pre";
    mirror.style.wordWrap = isArea ? "break-word" : "normal";
    mirror.style.overflowWrap = isArea ? "break-word" : "normal";
    mirror.textContent = el.value.slice(0, pos);
    const mark = document.createElement("span");
    mark.textContent = "\u200b";
    mirror.append(mark);
    const rect = el.getBoundingClientRect();
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4 || 18;
    const x = rect.left + mark.offsetLeft - el.scrollLeft;
    const y = rect.top + mark.offsetTop - el.scrollTop;
    return { x, y, lineHeight: Math.max(lh, mark.offsetHeight || 0), rect };
  };

  const place = (el, pos) => {
    if (!menu || !el) return;
    const { x, y, lineHeight, rect } = caretCoords(el, pos);
    const menuW = Math.max(240, Math.min(340, menu.offsetWidth || 280));
    const menuH = menu.offsetHeight || 180;
    const clampedX = Math.max(8, Math.min(window.innerWidth - menuW - 8, x));
    const belowY = Math.min(rect.bottom + 4, y + lineHeight + 4);
    const fitsBelow = belowY + menuH <= window.innerHeight - 10;
    const top = fitsBelow ? belowY : Math.max(8, Math.max(rect.top, y) - menuH - 4);
    menu.style.left = clampedX + "px";
    menu.style.top = top + "px";
  };

  const setActive = (next) => {
    if (!items.length || !menu) return;
    active = (next + items.length) % items.length;
    const rows = menu.querySelectorAll(".cast-mention-item");
    rows.forEach((row, i) => {
      const on = i === active;
      row.setAttribute("aria-selected", String(on));
      row.classList.toggle("active", on);
      if (on) {
        row.scrollIntoView({ block: "nearest" });
        if (target) target.setAttribute("aria-activedescendant", row.id);
      }
    });
  };

  const choose = (index) => {
    const person = items[index];
    const el = target;
    const range = ctx;
    if (!person || !el || !range) return close();
    const { text, caret } = applyCastMention(el.value, range.start, range.end, person.name);
    const clip = el.closest("#inspector") && el.dataset.key === "What happens" ? clipOf(state.clip) : null;
    close();
    el.value = text;
    el.focus();
    try { el.setSelectionRange(caret, caret); } catch (_) {}
    suppressInput = true;
    try { el.dispatchEvent(new Event("input", { bubbles: true })); } finally { suppressInput = false; }
    if (clip && (person.file || person.refmod) && !(clip.cast || []).includes(person.id)) {
      const focus = rememberFocus();
      clip.cast = [...(clip.cast || []), person.id];
      save();
      renderInspector();
      restoreFocus(focus);
      toast(person.name + "现在出场于" + clip.name + ".");
    }
  };

  const render = () => {
    const el = ensureMenu();
    const clip = target?.closest("#inspector") ? clipOf(state.clip) : null;
    const inClip = new Set(clip?.cast || []);
    const mode = target?.dataset.castMention || "all";

    el.replaceChildren(...items.map((person, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "castMentionOpt_" + i;
      btn.className = "cast-mention-item" + (i === active ? " active" : "");
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(i === active));

      const avatar = document.createElement("span");
      avatar.className = "cast-mention-avatar";
      if (person.file) {
        const img = document.createElement("img");
        img.src = assetUrl(person);
        img.alt = "";
        avatar.append(img);
      } else if (person.refmod) {
        avatar.append(refmodVisual(person.refmod.file, { compact: true, badge: false, showName: false }));
      } else {
        const vm = document.createElement("span");
        vm.className = "voice-mark";
        avatar.append(vm);
      }

      const info = document.createElement("span");
      info.className = "cast-mention-info";
      const name = document.createElement("b");
      name.textContent = "@" + person.name;
      const meta = document.createElement("span");
      meta.className = "cast-mention-desc";
      const desc = String(person.description || "").trim();
      if (desc) {
        meta.textContent = desc;
      } else {
        const facts = [];
        const picCount = castPicturesOf(person).length;
        if (picCount) facts.push(picCount === 1 ? "1 picture" : picCount + " pictures");
        if (person.voice) facts.push("Voice");
        if (person.refmod) facts.push("RefMod");
        meta.textContent = facts.join(" · ") || "角色";
      }
      info.append(name, meta);

      btn.append(avatar, info);

      if (mode === "voice" && person.voice) {
        const pill = document.createElement("span");
        pill.className = "cast-mention-tag voice";
        pill.textContent = "音色";
        btn.append(pill);
      } else if (inClip.has(person.id)) {
        const pill = document.createElement("span");
        pill.className = "cast-mention-tag in-shot";
        pill.textContent = "已出场";
        btn.append(pill);
      }

      btn.addEventListener("pointerenter", () => setActive(i));
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        choose(i);
      });
      return btn;
    }));
  };

  const update = (el) => {
    if (!el || !el.matches?.("[data-cast-mention]") || el.readOnly || el.disabled) return close();
    if (el.selectionStart !== el.selectionEnd) return close();
    const found = castMentionContext(el.value, el.selectionStart);
    if (!found) return close();
    const mode = el.dataset.castMention || "all";
    const cast = state.project?.cast || [];
    const choices = managedWorkflowMode() && mode === "visual" ? cast.filter((person) => person.file) : cast;
    const matches = matchCastMentions(choices, found.query, { mode });
    if (!matches.length) return close();

    const prevId = items[active]?.id;
    target = el;
    ctx = found;
    items = matches;
    const kept = prevId ? items.findIndex((p) => p.id === prevId) : -1;
    active = kept >= 0 ? kept : 0;

    const host = el.closest("dialog[open]") || document.body;
    const m = ensureMenu();
    if (m.parentElement !== host) {
      if (m.matches(":popover-open")) {
        try { m.hidePopover(); } catch (_) {}
      }
      host.append(m);
    }
    render();
    if (!m.matches(":popover-open")) {
      try { m.showPopover(); } catch (_) {}
    }
    el.setAttribute("aria-controls", m.id);
    el.setAttribute("aria-expanded", "true");
    setActive(active);
    place(el, found.start);
  };

  document.addEventListener("input", (event) => {
    if (!suppressInput && event.target?.matches?.("[data-cast-mention]")) update(event.target);
  });
  document.addEventListener("click", (event) => {
    if (event.target?.matches?.("[data-cast-mention]")) update(event.target);
    else if (isOpen() && !event.target?.closest?.("#castMentionMenu")) close();
  });
  document.addEventListener("keyup", (event) => {
    if (!event.target?.matches?.("[data-cast-mention]")) return;
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) update(event.target);
  });
  document.addEventListener("keydown", (event) => {
    if (!isOpen() || event.target !== target) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(active + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(active - 1);
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      choose(active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }, true);
  document.addEventListener("focusout", (event) => {
    if (event.target === target && isOpen()) {
      setTimeout(() => {
        if (document.activeElement !== target && !document.activeElement?.closest?.("#castMentionMenu")) close();
      }, 0);
    }
  });
  window.addEventListener("resize", () => {
    if (isOpen() && target && ctx) place(target, ctx.start);
  });
  document.addEventListener("scroll", () => {
    if (isOpen() && target && ctx) place(target, ctx.start);
  }, true);

  return { update, close, isOpen };
})();

// Makes a RefMod from a cast member's pictures with the RefMod pack, then waits for its file to appear.
async function makeRefmod(person) {
  try {
    await flush();
    const reply = await postJson("/project/" + state.folder + "/ops", { ops: [{ op: "make_refmod", cast: person.id, client_id: clientId }] });
    const name = reply.results[0].refmod;
    adopt(await api("/project/" + state.folder));
    renderAll();
    toast("正在用参考图制作 RefMod · " + person.name + ". It takes a minute or so.");
    for (let tries = 0; tries < 90; tries++) {
      await new Promise((done) => setTimeout(done, 4000));
      const refmods = await api("/refmods");
      if (!refmods?.files?.includes(name)) continue;
      state.refmods = { installed: Boolean(refmods.installed), files: refmods.files || [], previews: refmods.previews || {} };
      syncRefmodMenu();
      renderCast();
      renderInspector();
      toast("角色 RefMod · " + person.name + "已就绪。后续生成包含" + person.name + "的镜头会应用它。");
      return;
    }
    toast("角色 RefMod · " + person.name + "尚未出现。如持续等待，请查看 ComfyUI 日志。", true);
  } catch (error) {
    toast(error.message, true);
  }
}

function addRefmodMember(file = state.refmods.files[0]) {
  if (!file) return null;
  checkpoint();
  state.project.cast = state.project.cast || [];
  const person = { id: uid("p"), name: uniqueCastName(refmodLabel(file)), description: "", refmod: { file, strength: 1 } };
  state.project.cast.push(person);
  setCollectionOpen("cast", true);
  state.person = person.id;
  state.clip = null;
  state.item = null;
  state.tab = "shot";
  save();
  renderAll();
  showWorkspacePanel("inspector");
  toast(person.name + "已添加到角色库。", false, undoAction);
  return person;
}

function openRefmodPicker() {
  let query = "";
  let refreshing = false;
  openPanelDialog("添加 RefMod", () => {
    const files = state.refmods?.files || [];
    const cast = state.project?.cast || [];
    const usedBy = new Map();
    for (const member of cast) {
      const f = member.refmod?.file;
      if (f && !usedBy.has(f)) usedBy.set(f, member.name);
    }

    const bar = document.createElement("div");
    bar.className = "refmod-picker-bar";
    const filter = document.createElement("input");
    filter.type = "search";
    filter.className = "refmod-search";
    filter.placeholder = "筛选 RefMod…";
    filter.setAttribute("aria-label", "筛选 RefMod");
    filter.value = query;
    const count = document.createElement("span");
    count.className = "refmod-picker-count";
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "quiet small refmod-refresh";
    refresh.append(icon("restore"), refreshing ? "Refreshing…" : "Refresh");
    refresh.disabled = refreshing;
    refresh.addEventListener("click", async () => {
      refreshing = true;
      refresh.disabled = true;
      refresh.lastChild.textContent = "正在刷新…";
      await refreshRefmods();
      refreshing = false;
      if ($("panelDialog").open) drawPanelDialog();
    });
    if (files.length) bar.append(filter);
    bar.append(count, refresh);

    if (!files.length) {
      count.textContent = "0 个 RefMod";
      const empty = document.createElement("p");
      empty.className = "hint refmod-empty";
      empty.textContent = "ComfyUI/models/refmods 中还没有文件。请放入 .safetensors 格式的 RefMod 后刷新。可加同名 PNG 或 JPG 作预览。";
      return [bar, empty];
    }

    const grid = document.createElement("div");
    grid.className = "refmod-grid";
    const emptyFilter = document.createElement("p");
    emptyFilter.className = "hint refmod-empty";
    emptyFilter.hidden = true;

    const cards = files.map((file) => {
      const stem = refmodLabel(file);
      const folder = refmodFolder(file);
      const owner = usedBy.get(file);
      const card = document.createElement("button");
      card.type = "button";
      card.className = "refmod-card";
      card.dataset.file = file;
      card.title = file;

      const media = document.createElement("span");
      media.className = "refmod-card-media";
      media.append(refmodVisual(file, { badge: false, showName: false, alt: stem }));

      const meta = document.createElement("span");
      meta.className = "refmod-card-meta";
      const title = document.createElement("span");
      title.className = "refmod-card-name";
      title.textContent = stem;
      const sub = document.createElement("span");
      sub.className = "refmod-card-sub";
      sub.textContent = folder || file;
      meta.append(title, sub);
      if (owner) {
        const tag = document.createElement("span");
        tag.className = "refmod-used";
        tag.textContent = "已加入角色库 · " + owner;
        meta.append(tag);
      }

      card.append(media, meta);
      card.addEventListener("click", () => {
        $("panelDialog").close();
        addRefmodMember(file);
      });
      return { file, hay: (file + " " + stem + " " + (owner || "")).toLowerCase(), card };
    });

    const applyFilter = () => {
      const needle = query.trim().toLowerCase();
      let shown = 0;
      for (const row of cards) {
        const match = !needle || row.hay.includes(needle);
        row.card.hidden = !match;
        if (match) shown++;
      }
      count.textContent = needle
        ? shown + " of " + files.length + (files.length === 1 ? " RefMod" : " RefMods")
        : files.length + (files.length === 1 ? " RefMod" : " RefMods");
      emptyFilter.hidden = shown > 0;
      emptyFilter.textContent = shown ? "" : "没有匹配的 RefMod：“" + query.trim() + "\".";
    };

    for (const row of cards) grid.append(row.card);
    filter.addEventListener("input", () => {
      query = filter.value;
      applyFilter();
    });
    applyFilter();

    const tip = document.createElement("p");
    tip.className = "hint";
    tip.textContent = "选择 RefMod 添加到角色库。models/refmods 中与权重同名的 PNG、JPG 或 WebP 文件会作为预览。";
    return [bar, grid, emptyFilter, tip];
  }, false);
  $("panelDialog").classList.add("catalog");
  refreshRefmods({ quiet: true }).then(({ changed }) => {
    if (changed && $("panelDialog").open) drawPanelDialog();
  });
}

function castViewLabel(view) {
  const found = CAST_VIEWS.find(([val]) => val === (view || ""));
  return found ? found[1] : "";
}

// Unified ordered list of a cast member's pictures: index 0 is the Main picture (stored directly on
// person.file/subfolder/view), and indices 1..7 are stored in person.pictures.
function castPicturesOf(person) {
  if (!person || !person.file) return [];
  const main = { file: person.file, subfolder: person.subfolder || "" };
  if (person.view) main.view = person.view;
  const others = (person.pictures || [])
    .filter((p) => p && typeof p.file === "string" && p.file)
    .map((p) => {
      const entry = { file: p.file, subfolder: p.subfolder || "" };
      if (p.view) entry.view = p.view;
      return entry;
    });
  return [main, ...others].slice(0, CAST_PICTURES);
}

function applyCastPictures(person, list) {
  const clean = (list || [])
    .filter((p) => p && typeof p.file === "string" && p.file)
    .slice(0, CAST_PICTURES)
    .map((p) => {
      const entry = { file: p.file, subfolder: p.subfolder || "" };
      if (p.view) entry.view = p.view;
      return entry;
    });
  if (!clean.length) {
    delete person.file;
    delete person.subfolder;
    delete person.view;
    delete person.pictures;
    return;
  }
  const [first, ...rest] = clean;
  person.file = first.file;
  person.subfolder = first.subfolder || "";
  if (first.view) person.view = first.view;
  else delete person.view;
  if (rest.length) person.pictures = rest;
  else delete person.pictures;
}

function moveCastPicture(person, fromIndex, toIndex) {
  const pics = castPicturesOf(person);
  if (fromIndex < 0 || fromIndex >= pics.length) return false;
  const clamped = Math.max(0, Math.min(pics.length - 1, toIndex));
  if (fromIndex === clamped) return false;
  const [item] = pics.splice(fromIndex, 1);
  pics.splice(clamped, 0, item);
  applyCastPictures(person, pics);
  return true;
}

function promoteCastPicture(person, index) {
  return moveCastPicture(person, index, 0);
}

function replaceCastPicture(person, index, asset, { preserveView = true } = {}) {
  const pics = castPicturesOf(person);
  if (index < 0 || index >= pics.length || !asset?.file) return false;
  const prev = pics[index];
  const next = { file: asset.file, subfolder: asset.subfolder || "" };
  if (preserveView && prev.view) next.view = prev.view;
  else if (asset.view) next.view = asset.view;
  pics[index] = next;
  applyCastPictures(person, pics);
  return true;
}

function canRemoveCastPicture(person, count = castPicturesOf(person).length) {
  return count > 1 || Boolean(person?.voice || person?.refmod);
}

function removeCastPicture(person, index) {
  const pics = castPicturesOf(person);
  if (index < 0 || index >= pics.length) return false;
  if (!canRemoveCastPicture(person, pics.length)) return false;
  pics.splice(index, 1);
  applyCastPictures(person, pics);
  return true;
}

function appendCastPictures(person, assets) {
  const pics = castPicturesOf(person);
  const valid = (assets || []).filter((a) => a && typeof a.file === "string" && a.file);
  const room = Math.max(0, CAST_PICTURES - pics.length);
  const take = valid.slice(0, room).map((a) => {
    const entry = { file: a.file, subfolder: a.subfolder || "" };
    if (a.view) entry.view = a.view;
    return entry;
  });
  if (take.length) applyCastPictures(person, [...pics, ...take]);
  return { added: take.length, skipped: valid.length - take.length, total: pics.length + take.length };
}

function setCastPictureView(person, index, view) {
  const pics = castPicturesOf(person);
  if (index < 0 || index >= pics.length) return false;
  if (view) pics[index].view = view;
  else delete pics[index].view;
  applyCastPictures(person, pics);
  return true;
}

function dropPictureFiles(element, takeFiles) {
  let depth = 0;
  element.addEventListener("dragenter", (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    depth += 1;
    element.classList.add("drop-hot");
  });
  element.addEventListener("dragover", (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  element.addEventListener("dragleave", () => {
    if (!depth) return;
    depth = Math.max(0, depth - 1);
    if (!depth) element.classList.remove("drop-hot");
  });
  element.addEventListener("drop", (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    depth = 0;
    element.classList.remove("drop-hot");
    takeFiles([...(event.dataTransfer?.files || [])]);
  });
}

function castViewSelect(person, index, label, onChange) {
  const pics = castPicturesOf(person);
  const current = pics[index]?.view || "";
  const select = document.createElement("select");
  select.className = "picture-view";
  select.setAttribute("aria-label", label);
  select.title = "精灵动画草稿使用的方向标签";
  for (const [val, text] of CAST_VIEWS) select.append(new Option(text, val));
  select.value = current;
  select.addEventListener("click", (event) => event.stopPropagation());
  select.addEventListener("change", () => {
    checkpoint();
    setCastPictureView(person, index, select.value);
    save();
    spritesRoom.refresh();
    if (onChange) onChange();
  });
  return select;
}

async function addPicturesToPerson(person, rawFiles, { onStart = null, onEnd = null, onAdded = null } = {}) {
  const files = [...(rawFiles || [])].filter(isPictureFile);
  if (!files.length) {
    toast("拖入或选择 PNG、JPEG 或 WebP 图片。", true);
    return;
  }
  const existing = castPicturesOf(person);
  const room = Math.max(0, CAST_PICTURES - existing.length);
  if (!room) {
    toast(person.name + "已有" + CAST_PICTURES + "张图片。请先替换或移除一张。", true);
    return;
  }
  const toUpload = files.slice(0, room);
  const skipped = files.length - toUpload.length;
  onStart?.(toUpload.length);
  try {
    const uploaded = [];
    for (const file of toUpload) uploaded.push(await uploadPicture(file));
    if (!uploaded.length) return;
    checkpoint();
    const firstNewIndex = existing.length;
    const { added } = appendCastPictures(person, uploaded);
    save();
    onAdded?.(firstNewIndex);
    renderAll();
    const msg = added === 1 ? "Added 1 picture to " + person.name + "." : "Added " + added + " pictures to " + person.name + ".";
    toast(skipped ? msg + " " + skipped + "张已跳过（最多" + CAST_PICTURES + ")." : msg, false, undoAction);
  } catch (error) {
    toast(error.message, true);
  } finally {
    onEnd?.();
  }
}

async function replacePersonPicture(person, index, { onReplaced = null } = {}) {
  const [file] = await pickEditorMedia("image", "castFile");
  if (!file) return false;
  if (!isPictureFile(file)) {
    toast("请选择 PNG、JPEG 或 WebP 图片。", true);
    return false;
  }
  try {
    const asset = await uploadPicture(file);
    checkpoint();
    if (!replaceCastPicture(person, index, asset, { preserveView: true })) return false;
    save();
    onReplaced?.(index);
    renderAll();
    toast("已替换" + (index === 0 ? "主参考图" : "参考图 #" + (index + 1)) + " of " + person.name + ".", false, undoAction);
    return true;
  } catch (error) {
    toast(error.message, true);
    return false;
  }
}

// Zoomable top-layer lightbox for inspecting cast reference pictures up close, with Fit / 100% / 200% zoom,
// drag-to-pan, keyboard navigation, resolution readout, and quick Replace / Make main / Remove actions.
let castLightboxCleanup = null;

function openCastLightbox(personId, startIndex = 0, { onSelect = null } = {}) {
  const dialog = $("castLightbox");
  const stage = $("castLightboxStage");
  const canvas = $("castLightboxCanvas");
  const img = $("castLightboxImage");
  const titleEl = $("castLightboxTitle");
  const metaEl = $("castLightboxMeta");
  const strip = $("castLightboxStrip");
  const prevBtn = $("castLightboxPrev");
  const nextBtn = $("castLightboxNext");
  const zoomOutBtn = $("castLightboxZoomOut");
  const zoomResetBtn = $("castLightboxZoomReset");
  const zoomInBtn = $("castLightboxZoomIn");
  const makeMainBtn = $("castLightboxMakeMain");
  const replaceBtn = $("castLightboxReplace");
  const removeBtn = $("castLightboxRemove");
  const closeBtn = $("castLightboxClose");

  castLightboxCleanup?.();

  const live = () => (state.project?.cast || []).find((c) => c.id === personId);
  let index = Math.max(0, startIndex);
  let scale = 1;
  let panX = 0;
  let panY = 0;
  let fitRatio = 1; // rendered fit width / naturalWidth
  let dragging = null;

  const updateMeta = () => {
    const person = live();
    const pics = castPicturesOf(person);
    const pic = pics[index];
    if (!person || !pic) return;
    const slotText = index === 0 ? "#1 Main" : "#" + (index + 1) + " of " + pics.length;
    titleEl.textContent = person.name + " · " + slotText;
    const parts = [];
    if (pic.view) parts.push(castViewLabel(pic.view));
    if (img.naturalWidth && img.naturalHeight) parts.push(img.naturalWidth + " × " + img.naturalHeight);
    metaEl.textContent = parts.join(" · ");
  };

  const computeFitRatio = () => {
    if (!img.naturalWidth || !img.naturalHeight) return 1;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return 1;
    return Math.min(rect.width / img.naturalWidth, rect.height / img.naturalHeight, 1);
  };

  const clampPan = () => {
    if (scale <= 1.001) {
      panX = 0;
      panY = 0;
      return;
    }
    const stageRect = stage.getBoundingClientRect();
    const baseW = img.offsetWidth || stageRect.width;
    const baseH = img.offsetHeight || stageRect.height;
    const maxX = Math.max(0, (baseW * scale - stageRect.width) / 2 + 24);
    const maxY = Math.max(0, (baseH * scale - stageRect.height) / 2 + 24);
    panX = Math.max(-maxX, Math.min(maxX, panX));
    panY = Math.max(-maxY, Math.min(maxY, panY));
  };

  const applyTransform = () => {
    clampPan();
    canvas.style.transform = `translate3d(${panX.toFixed(1)}px, ${panY.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    stage.classList.toggle("zoomed", scale > 1.01);
    zoomResetBtn.textContent = scale <= 1.01 ? "适应窗口" : Math.round(scale * 100) + "%";
    zoomOutBtn.disabled = scale <= 1.01;
    zoomInBtn.disabled = scale >= 6;
  };

  const resetZoom = () => {
    scale = 1;
    panX = 0;
    panY = 0;
    applyTransform();
  };

  const setZoom = (nextScale, clientX = null, clientY = null) => {
    const clamped = Math.max(1, Math.min(6, nextScale));
    if (clamped <= 1.01) {
      resetZoom();
      return;
    }
    if (clientX !== null && clientY !== null) {
      const rect = stage.getBoundingClientRect();
      const ox = clientX - (rect.left + rect.width / 2);
      const oy = clientY - (rect.top + rect.height / 2);
      const ratio = clamped / scale;
      panX = ox - (ox - panX) * ratio;
      panY = oy - (oy - panY) * ratio;
    }
    scale = clamped;
    applyTransform();
  };

  const cycleZoom = (clientX = null, clientY = null) => {
    fitRatio = computeFitRatio();
    const nativeScale = fitRatio > 0 && fitRatio < 0.92 ? Math.min(6, 1 / fitRatio) : 2;
    const doubleScale = Math.min(6, Math.max(2, nativeScale * 1.5));
    if (scale <= 1.05) setZoom(nativeScale, clientX, clientY);
    else if (scale < doubleScale - 0.15) setZoom(doubleScale, clientX, clientY);
    else resetZoom();
  };

  const draw = () => {
    const person = live();
    const pics = castPicturesOf(person);
    if (!person || !pics.length) {
      dialog.close();
      return;
    }
    index = Math.max(0, Math.min(pics.length - 1, index));
    onSelect?.(index);
    const pic = pics[index];
    const url = assetUrl(pic);
    if (img.dataset.src !== url) {
      img.dataset.src = url;
      img.src = url;
    }
    img.alt = person.name + "参考图 " + (index + 1);
    resetZoom();
    updateMeta();

    const multi = pics.length > 1;
    prevBtn.hidden = !multi;
    nextBtn.hidden = !multi;
    makeMainBtn.hidden = index === 0;
    const removable = canRemoveCastPicture(person, pics.length);
    removeBtn.disabled = !removable;
    removeBtn.title = removable ? "移除此图片" : "仅有图片的角色至少需要一张参考图，请使用「替换」。";

    strip.hidden = !multi;
    if (multi) {
      strip.replaceChildren(...pics.map((entry, i) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cast-lightbox-thumb" + (i === index ? " active" : "");
        btn.setAttribute("aria-pressed", String(i === index));
        btn.setAttribute("aria-label", i === 0 ? "主参考图" : "参考图 " + (i + 1));
        const thumb = document.createElement("img");
        thumb.src = assetUrl(entry);
        thumb.alt = "";
        const num = document.createElement("span");
        num.className = "cast-lightbox-num" + (i === 0 ? " main" : "");
        num.textContent = i === 0 ? "主图" : "#" + (i + 1);
        btn.append(thumb, num);
        btn.addEventListener("click", () => {
          index = i;
          draw();
        });
        return btn;
      }));
      strip.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };

  const onImgLoad = () => {
    updateMeta();
    applyTransform();
  };
  const onPrev = () => {
    const pics = castPicturesOf(live());
    if (pics.length < 2) return;
    index = (index - 1 + pics.length) % pics.length;
    draw();
  };
  const onNext = () => {
    const pics = castPicturesOf(live());
    if (pics.length < 2) return;
    index = (index + 1) % pics.length;
    draw();
  };
  const onWheel = (event) => {
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.22 : 1 / 1.22;
    setZoom(scale * factor, event.clientX, event.clientY);
  };
  const onDblClick = (event) => {
    if (event.target.closest("button")) return;
    if (scale > 1.05) resetZoom();
    else setZoom(2, event.clientX, event.clientY);
  };
  const onPointerDown = (event) => {
    if (event.button !== 0 || scale <= 1.01 || event.target.closest("button")) return;
    event.preventDefault();
    dragging = { id: event.pointerId, x: event.clientX, y: event.clientY, startX: panX, startY: panY };
    stage.classList.add("panning");
    stage.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event) => {
    if (!dragging || event.pointerId !== dragging.id) return;
    panX = dragging.startX + (event.clientX - dragging.x);
    panY = dragging.startY + (event.clientY - dragging.y);
    applyTransform();
  };
  const onPointerUp = (event) => {
    if (!dragging || event.pointerId !== dragging.id) return;
    dragging = null;
    stage.classList.remove("panning");
    stage.releasePointerCapture?.(event.pointerId);
  };
  const onKeyDown = (event) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onPrev();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onNext();
    } else if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      setZoom(scale * 1.25);
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      setZoom(scale / 1.25);
    } else if (event.key === "0") {
      event.preventDefault();
      resetZoom();
    }
  };
  const onBackdropClick = (event) => {
    if (event.target === dialog) dialog.close();
  };
  const onMakeMain = () => {
    const person = live();
    if (!person || index === 0) return;
    checkpoint();
    if (promoteCastPicture(person, index)) {
      index = 0;
      save();
      renderAll();
      draw();
      toast("已设为主参考图 · " + person.name + ".", false, undoAction);
    }
  };
  const onReplace = async () => {
    const person = live();
    if (!person) return;
    const ok = await replacePersonPicture(person, index, { onReplaced: (i) => { index = i; } });
    if (ok && dialog.open) draw();
  };
  const onRemove = () => {
    const person = live();
    if (!person) return;
    if (!canRemoveCastPicture(person)) {
      toast("仅有图片的角色至少需要一张参考图，请使用「替换」。", true);
      return;
    }
    checkpoint();
    if (removeCastPicture(person, index)) {
      const remaining = castPicturesOf(person).length;
      index = Math.min(index, Math.max(0, remaining - 1));
      save();
      renderAll();
      if (!remaining) dialog.close();
      else draw();
      toast("已移除参考图 · " + person.name + ".", false, undoAction);
    }
  };
  const onClose = () => dialog.close();
  const onZoomOut = () => setZoom(scale / 1.25);
  const onZoomIn = () => setZoom(scale * 1.25);
  const onZoomReset = () => cycleZoom();

  img.addEventListener("load", onImgLoad);
  prevBtn.addEventListener("click", onPrev);
  nextBtn.addEventListener("click", onNext);
  zoomOutBtn.addEventListener("click", onZoomOut);
  zoomInBtn.addEventListener("click", onZoomIn);
  zoomResetBtn.addEventListener("click", onZoomReset);
  makeMainBtn.addEventListener("click", onMakeMain);
  replaceBtn.addEventListener("click", onReplace);
  removeBtn.addEventListener("click", onRemove);
  closeBtn.addEventListener("click", onClose);
  stage.addEventListener("wheel", onWheel, { passive: false });
  stage.addEventListener("dblclick", onDblClick);
  stage.addEventListener("pointerdown", onPointerDown);
  stage.addEventListener("pointermove", onPointerMove);
  stage.addEventListener("pointerup", onPointerUp);
  stage.addEventListener("pointercancel", onPointerUp);
  dialog.addEventListener("keydown", onKeyDown);
  dialog.addEventListener("click", onBackdropClick);

  const cleanup = () => {
    img.removeEventListener("load", onImgLoad);
    prevBtn.removeEventListener("click", onPrev);
    nextBtn.removeEventListener("click", onNext);
    zoomOutBtn.removeEventListener("click", onZoomOut);
    zoomInBtn.removeEventListener("click", onZoomIn);
    zoomResetBtn.removeEventListener("click", onZoomReset);
    makeMainBtn.removeEventListener("click", onMakeMain);
    replaceBtn.removeEventListener("click", onReplace);
    removeBtn.removeEventListener("click", onRemove);
    closeBtn.removeEventListener("click", onClose);
    stage.removeEventListener("wheel", onWheel);
    stage.removeEventListener("dblclick", onDblClick);
    stage.removeEventListener("pointerdown", onPointerDown);
    stage.removeEventListener("pointermove", onPointerMove);
    stage.removeEventListener("pointerup", onPointerUp);
    stage.removeEventListener("pointercancel", onPointerUp);
    dialog.removeEventListener("keydown", onKeyDown);
    dialog.removeEventListener("click", onBackdropClick);
    castLightboxCleanup = null;
  };
  castLightboxCleanup = cleanup;
  dialog.addEventListener("close", cleanup, { once: true });

  draw();
  if (!dialog.open) dialog.showModal();
}

function removePerson(person) {
  checkpoint();
  state.project.cast = state.project.cast.filter((c) => c !== person);
  for (const clip of state.project.clips) clip.cast = (clip.cast || []).filter((id) => id !== person.id);
  if (state.person === person.id) state.person = null;
  save();
  renderAll();
  toast("已移除" + person.name + "（角色库）。", false, undoAction);
}

function renderPerson(panel, person) {
  // The same frame as a clip or a bin: a head with the name, then one section for each thing.
  const head = document.createElement("div");
  head.className = "inspector-head";
  const row = document.createElement("div");
  row.className = "head-row";
  const title = document.createElement("h2");
  title.className = "head-title";
  title.textContent = person.name;
  row.append(title, trashButton("移除" + person.name + "（角色库）", () => removePerson(person)));
  const line = document.createElement("p");
  line.className = "status";
  const has = [];
  if (person.file) has.push(1 + (person.pictures || []).length === 1 ? "1 picture" : 1 + (person.pictures || []).length + " pictures");
  if (person.voice) has.push("a voice");
  if (person.refmod) has.push("RefMod: " + refmodLabel(person.refmod.file));
  const used = state.project.clips.filter((c) => (c.cast || []).includes(person.id)).length;
  line.textContent = has.join(", ") + (used ? ". In " + used + (used === 1 ? "个镜头" : "个镜头") : ". Not in a clip yet");
  head.append(row, line);
  // The panel keeps who they are at a glance, with RefMod controls directly below and full details in the dialog.
  const card = document.createElement("div");
  card.className = "person-card";
  const thumb = document.createElement("button");
  thumb.type = "button";
  thumb.className = "person-thumb";
  thumb.title = "编辑" + person.name;
  thumb.setAttribute("aria-label", "编辑" + person.name);
  thumb.addEventListener("click", () => openPerson(person.id));
  if (person.file) {
    const image = document.createElement("img");
    image.alt = person.name;
    image.src = assetUrl(person);
    thumb.append(image);
  } else if (person.refmod) {
    const sameName = refmodLabel(person.refmod.file).toLowerCase() === String(person.name || "").trim().toLowerCase();
    thumb.append(refmodVisual(person.refmod.file, { alt: person.name, showName: !sameName }));
  } else {
    const mark = document.createElement("span");
    mark.className = "voice-mark";
    thumb.append(mark);
  }
  card.append(thumb);
  const words = document.createElement("p");
  words.className = "person-words";
  words.textContent = String(person.description || "").trim() || (person.file || person.refmod ? "尚无描述。" : "尚无音色描述。");
  card.append(words);
  const edit = document.createElement("button");
  edit.className = "quiet wide";
  edit.dataset.key = "Edit cast member";
  const editLabel = person.file
    ? "Pictures, voice and description"
    : person.refmod
      ? "Description, voice and RefMod"
      : "Voice and description";
  edit.append(icon("pen"), editLabel);
  edit.addEventListener("click", () => openPerson(person.id));
  const name = field("名称", person.name, (v) => {
    person.name = v.trim() || person.name;
    title.textContent = person.name;
    renderCast();
  });
  const sections = [head, section("基本信息", [card, name, edit, catalogRow(person)], "person")];
  if (!managedWorkflowMode() && (state.refmods.installed || person.refmod)) {
    sections.push(disclosure(
      "RefMod",
      Boolean(person.refmod),
      person.refmod ? refmodLabel(person.refmod.file) : "",
      refmodSection(person),
      "layers",
      person.refmod ? "Cast RefMod" : "Cast RefMod optional",
    ));
  }
  panel.replaceChildren(...sections);
}

// Modernized two-column studio dialog for a cast member:
// Left column: visual reference gallery (hero preview, lightbox inspection, replace, drag-to-reorder,
// view tags, and multi-file drag-and-drop). Right column: About (with inline LLM vision description),
// Voice, and RefMod.
function openPerson(id) {
  const live = () => (state.project?.cast || []).find((c) => c.id === id);
  let selectedIndex = 0;
  let uploading = 0;
  let dragFrom = null;
  const aiState = { busy: false, suggestion: "", status: "", error: "" };

  const redraw = () => {
    if ($("panelDialog").open) drawPanelDialog();
  };

  const runDescribe = async () => {
    const person = live();
    if (!person || aiState.busy) return;
    if (!writer.ready()) {
      openWriterSetup(() => runDescribe());
      return;
    }
    const pics = castPicturesOf(person);
    if (!pics.length) {
      toast("请先添加至少一张参考图。", true);
      return;
    }
    const given = writer.settings();
    const folder = state.folder;
    aiState.busy = true;
    aiState.error = "";
    aiState.status = "Reading " + pics.length + (pics.length === 1 ? " picture" : " pictures") + " with " + given.model + "…";
    redraw();
    try {
      const shrunkPics = [];
      for (const [i, pic] of pics.entries()) {
        const tag = pic.view ? ", " + castViewLabel(pic.view) : "";
        const label = "Picture " + (i + 1) + (i === 0 ? " (Main)" : "") + tag;
        shrunkPics.push({ label, ...(await shrinkPicture(assetUrl(pic))) });
      }
      const made = await writer.describeCast({ person, project: state.project, pictures: shrunkPics }, given);
      const current = live();
      if (folder !== state.folder || !$("panelDialog").open || !current) return;
      const freed = freedNote(writer.lastSeen().freed);
      const existing = String(current.description || "").trim();
      if (!existing) {
        checkpoint();
        current.description = made;
        aiState.suggestion = "";
        aiState.status = "Described from " + pics.length + (pics.length === 1 ? " picture." : " pictures.") + freed;
        save();
        renderAll();
        toast("已根据参考图填写描述。", false, undoAction);
      } else {
        aiState.suggestion = made;
        aiState.status = "Generated from " + pics.length + (pics.length === 1 ? " picture." : " pictures.") + " Review before replacing." + freed;
      }
    } catch (error) {
      aiState.error = String(error?.message || error || "Could not describe the pictures.");
      aiState.status = "";
    } finally {
      aiState.busy = false;
      redraw();
    }
  };

  const triggerAddFiles = async () => {
    const person = live();
    if (!person || uploading) return;
    const files = await pickEditorMedia("image", "castFile", {multiple: true});
    if (!files.length) return;
    await addPicturesToPerson(person, files, {
      onStart: (n) => { uploading = n; redraw(); },
      onEnd: () => { uploading = 0; redraw(); },
      onAdded: (firstIdx) => { selectedIndex = firstIdx; },
    });
  };

  openPanelDialog(() => live()?.name || "角色", () => {
    const person = live();
    if (!person) return null;
    const pics = castPicturesOf(person);
    if (pics.length) selectedIndex = Math.max(0, Math.min(pics.length - 1, selectedIndex));
    else selectedIndex = 0;

    // --- LEFT COLUMN: References studio ---
    const mediaCol = document.createElement("div");
    mediaCol.className = "panel-column cast-media-col";

    const refSection = document.createElement("section");
    refSection.className = "section cast-refs-section";

    const refHead = document.createElement("div");
    refHead.className = "cast-section-head";
    const refTitle = document.createElement("h3");
    refTitle.append(icon("picture"), "References");
    const countPill = document.createElement("span");
    countPill.className = "cast-count-pill";
    countPill.textContent = pics.length + " / " + CAST_PICTURES;
    const addHeaderBtn = document.createElement("button");
    addHeaderBtn.type = "button";
    addHeaderBtn.className = "quiet small cast-add-head";
    addHeaderBtn.dataset.key = "Add cast pictures";
    addHeaderBtn.append(icon("plus"), uploading ? "Uploading…" : "Add pictures");
    addHeaderBtn.disabled = Boolean(uploading) || pics.length >= CAST_PICTURES;
    addHeaderBtn.title = pics.length >= CAST_PICTURES ? "已达上限：" + CAST_PICTURES + "张图片" : "选择一张或多张图片";
    addHeaderBtn.addEventListener("click", triggerAddFiles);
    refHead.append(refTitle, countPill, addHeaderBtn);
    refSection.append(refHead);

    if (pics.length) {
      const active = pics[selectedIndex];
      const stage = document.createElement("div");
      stage.className = "cast-stage";

      const previewBtn = document.createElement("button");
      previewBtn.type = "button";
      previewBtn.className = "cast-stage-preview";
      previewBtn.dataset.key = "Inspect active picture";
      previewBtn.setAttribute("aria-label", "放大查看" + (selectedIndex === 0 ? "主参考图" : "参考图 " + (selectedIndex + 1)));
      previewBtn.title = "点击查看原尺寸";
      const heroImg = document.createElement("img");
      heroImg.src = assetUrl(active);
      heroImg.alt = person.name + (selectedIndex === 0 ? "（主参考图）" : "（参考图 " + (selectedIndex + 1) + ")");
      const badge = document.createElement("span");
      badge.className = "cast-slot-pill" + (selectedIndex === 0 ? " main" : "");
      badge.textContent = (selectedIndex === 0 ? "#1 Main" : "#" + (selectedIndex + 1)) + (active.view ? " · " + castViewLabel(active.view) : "");
      const zoomCue = document.createElement("span");
      zoomCue.className = "cast-zoom-cue";
      zoomCue.append(icon("expand"), "Inspect");
      previewBtn.append(heroImg, badge, zoomCue);
      previewBtn.addEventListener("click", () => {
        openCastLightbox(id, selectedIndex, {
          onSelect: (nextIdx) => {
            selectedIndex = nextIdx;
            redraw();
          },
        });
      });

      const stageBar = document.createElement("div");
      stageBar.className = "cast-stage-bar";

      const barLeft = document.createElement("div");
      barLeft.className = "cast-stage-actions";

      const inspectBtn = document.createElement("button");
      inspectBtn.type = "button";
      inspectBtn.className = "quiet small";
      inspectBtn.append(icon("expand"), "Inspect");
      inspectBtn.title = "打开可缩放的原图预览";
      inspectBtn.addEventListener("click", () => previewBtn.click());

      const replaceBtn = document.createElement("button");
      replaceBtn.type = "button";
      replaceBtn.className = "quiet small";
      replaceBtn.dataset.key = "Replace active picture";
      replaceBtn.append(icon("swap"), "Replace");
      replaceBtn.title = "替换图片，保留顺序和角度标签";
      replaceBtn.addEventListener("click", () => replacePersonPicture(person, selectedIndex));

      barLeft.append(inspectBtn, replaceBtn);

      if (selectedIndex > 0) {
        const mainBtn = document.createElement("button");
        mainBtn.type = "button";
        mainBtn.className = "quiet small";
        mainBtn.append(icon("star"), "Make main");
        mainBtn.title = "将此图片设为第 1 张主参考图";
        mainBtn.addEventListener("click", () => {
          checkpoint();
          if (promoteCastPicture(person, selectedIndex)) {
            selectedIndex = 0;
            save();
            renderAll();
            toast("已设为主参考图 · " + person.name + ".", false, undoAction);
          }
        });
        barLeft.append(mainBtn);
      }

      const removable = canRemoveCastPicture(person, pics.length);
      const removeBtn = iconButton("trash", removable ? "移除此图片" : "仅有图片的角色至少需要一张参考图，请使用「替换」", () => {
        if (!removable) return;
        checkpoint();
        if (removeCastPicture(person, selectedIndex)) {
          selectedIndex = Math.max(0, Math.min(selectedIndex, castPicturesOf(person).length - 1));
          save();
          renderAll();
          toast("已移除参考图 · " + person.name + ".", false, undoAction);
        }
      });
      removeBtn.classList.add("cast-stage-remove");
      removeBtn.disabled = !removable;
      barLeft.append(removeBtn);

      stageBar.append(barLeft);

      if (pics.length > 1) {
        const orderGroup = document.createElement("div");
        orderGroup.className = "cast-order-tools";
        const moveLeft = iconButton("left", "前移此图片", () => {
          checkpoint();
          if (moveCastPicture(person, selectedIndex, selectedIndex - 1)) {
            selectedIndex -= 1;
            save();
            renderAll();
          }
        });
        moveLeft.disabled = selectedIndex === 0;
        const moveRight = iconButton("right", "后移此图片", () => {
          checkpoint();
          if (moveCastPicture(person, selectedIndex, selectedIndex + 1)) {
            selectedIndex += 1;
            save();
            renderAll();
          }
        });
        moveRight.disabled = selectedIndex === pics.length - 1;
        orderGroup.append(moveLeft, moveRight);
        stageBar.append(orderGroup);
      }

      stage.append(previewBtn, stageBar);

      // Unified thumbnail strip (slot 0 Main + secondary slots + Add tile)
      const strip = document.createElement("div");
      strip.className = "cast-strip";
      strip.setAttribute("role", "list");
      strip.setAttribute("aria-label", "按优先顺序排列的参考图");

      const clearDropMarks = () => {
        for (const el of strip.querySelectorAll(".cast-tile")) el.classList.remove("drop-before", "drop-after");
      };

      pics.forEach((entry, idx) => {
        const tile = document.createElement("div");
        tile.className = "cast-tile" + (idx === selectedIndex ? " active" : "");
        tile.dataset.index = String(idx);
        tile.setAttribute("role", "listitem");
        tile.draggable = pics.length > 1;

        const thumbWrap = document.createElement("div");
        thumbWrap.className = "cast-tile-thumb";
        thumbWrap.title = pics.length > 1 ? "点击选中 · 双击查看 · 拖动排序" : "点击选中 · 双击查看";

        const imgBtn = document.createElement("button");
        imgBtn.type = "button";
        imgBtn.className = "cast-tile-hit";
        imgBtn.setAttribute("aria-label", (idx === 0 ? "主参考图" : "参考图 " + (idx + 1)) + (entry.view ? ", " + castViewLabel(entry.view) : ""));
        imgBtn.setAttribute("aria-pressed", String(idx === selectedIndex));
        const thumbImg = document.createElement("img");
        thumbImg.src = assetUrl(entry);
        thumbImg.alt = "";
        thumbImg.draggable = false;
        imgBtn.append(thumbImg);
        imgBtn.addEventListener("click", () => {
          if (selectedIndex !== idx) {
            selectedIndex = idx;
            redraw();
          }
        });
        imgBtn.addEventListener("dblclick", () => {
          selectedIndex = idx;
          openCastLightbox(id, idx, {
            onSelect: (nextIdx) => {
              selectedIndex = nextIdx;
              redraw();
            },
          });
        });

        const orderBadge = document.createElement("span");
        orderBadge.className = "cast-tile-badge" + (idx === 0 ? " main" : "");
        orderBadge.textContent = idx === 0 ? "主图" : "#" + (idx + 1);

        const quickActions = document.createElement("div");
        quickActions.className = "cast-tile-actions";

        const qZoom = document.createElement("button");
        qZoom.type = "button";
        qZoom.className = "cast-tile-act";
        qZoom.title = "查看原图";
        qZoom.setAttribute("aria-label", "查看参考图 " + (idx + 1));
        qZoom.append(icon("expand"));
        qZoom.addEventListener("click", (event) => {
          event.stopPropagation();
          selectedIndex = idx;
          openCastLightbox(id, idx, {
            onSelect: (nextIdx) => {
              selectedIndex = nextIdx;
              redraw();
            },
          });
        });

        const qReplace = document.createElement("button");
        qReplace.type = "button";
        qReplace.className = "cast-tile-act";
        qReplace.title = "替换此图片";
        qReplace.setAttribute("aria-label", "替换参考图 " + (idx + 1));
        qReplace.append(icon("swap"));
        qReplace.addEventListener("click", (event) => {
          event.stopPropagation();
          selectedIndex = idx;
          replacePersonPicture(person, idx);
        });

        quickActions.append(qZoom, qReplace);

        if (canRemoveCastPicture(person, pics.length)) {
          const qRemove = document.createElement("button");
          qRemove.type = "button";
          qRemove.className = "cast-tile-act danger";
          qRemove.title = "移除此图片";
          qRemove.setAttribute("aria-label", "移除参考图 " + (idx + 1));
          qRemove.append(icon("close"));
          qRemove.addEventListener("click", (event) => {
            event.stopPropagation();
            checkpoint();
            if (removeCastPicture(person, idx)) {
              const afterLen = castPicturesOf(person).length;
              if (selectedIndex >= afterLen) selectedIndex = Math.max(0, afterLen - 1);
              save();
              renderAll();
              toast("已移除参考图 · " + person.name + ".", false, undoAction);
            }
          });
          quickActions.append(qRemove);
        }

        thumbWrap.append(imgBtn, orderBadge, quickActions);

        const viewSelect = castViewSelect(person, idx, "角度标签 · " + (idx === 0 ? "主参考图" : "参考图 " + (idx + 1)) + " of " + person.name, () => redraw());

        // Drag-to-reorder listeners
        tile.addEventListener("dragstart", (event) => {
          if (event.target.closest("select")) {
            event.preventDefault();
            return;
          }
          dragFrom = idx;
          tile.classList.add("dragging");
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData(CAST_PICTURE_DRAG, String(idx));
        });
        tile.addEventListener("dragover", (event) => {
          if (dragFrom === null || dragFrom === idx) return;
          if (!event.dataTransfer?.types?.includes(CAST_PICTURE_DRAG)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "move";
          clearDropMarks();
          const rect = tile.getBoundingClientRect();
          const before = event.clientX < rect.left + rect.width / 2;
          tile.classList.add(before ? "drop-before" : "drop-after");
        });
        tile.addEventListener("dragleave", () => {
          tile.classList.remove("drop-before", "drop-after");
        });
        tile.addEventListener("drop", (event) => {
          if (dragFrom === null) return;
          if (!event.dataTransfer?.types?.includes(CAST_PICTURE_DRAG)) return;
          event.preventDefault();
          event.stopPropagation();
          const from = dragFrom;
          const rect = tile.getBoundingClientRect();
          const before = event.clientX < rect.left + rect.width / 2;
          let target = before ? idx : idx + 1;
          if (from < target) target -= 1;
          dragFrom = null;
          clearDropMarks();
          if (from !== target) {
            checkpoint();
            if (moveCastPicture(person, from, target)) {
              selectedIndex = target;
              save();
              renderAll();
            }
          }
        });
        tile.addEventListener("dragend", () => {
          dragFrom = null;
          tile.classList.remove("dragging");
          clearDropMarks();
        });

        tile.append(thumbWrap, viewSelect);
        strip.append(tile);
      });

      if (pics.length < CAST_PICTURES) {
        const addTile = document.createElement("button");
        addTile.type = "button";
        addTile.className = "cast-tile-add";
        addTile.disabled = Boolean(uploading);
        addTile.title = "添加更多图片，或拖入 PNG、JPEG 或 WebP";
        addTile.append(icon("plus"), Object.assign(document.createElement("span"), { textContent: uploading ? "正在添加…" : "添加或拖入" }));
        addTile.addEventListener("click", triggerAddFiles);
        strip.append(addTile);
      }

      const budgetHint = document.createElement("p");
      budgetHint.className = "hint cast-budget-hint";
      budgetHint.textContent = "主参考图优先，每个镜头共使用最多 9 张参考图。可拖动缩略图排序，也可拖入新图片。";

      refSection.append(stage, strip, budgetHint);
    } else {
      const emptyDrop = document.createElement("div");
      emptyDrop.className = "cast-empty-drop";
      emptyDrop.append(
        icon("picture"),
        Object.assign(document.createElement("b"), { textContent: "尚无参考图" }),
        Object.assign(document.createElement("span"), { textContent: "拖入 PNG、JPEG 或 WebP，最多可添加" + CAST_PICTURES + "张图片。" }),
      );
      const emptyAddBtn = document.createElement("button");
      emptyAddBtn.type = "button";
      emptyAddBtn.className = "quiet";
      emptyAddBtn.textContent = uploading ? "正在上传…" : "添加图片";
      emptyAddBtn.disabled = Boolean(uploading);
      emptyAddBtn.addEventListener("click", triggerAddFiles);
      emptyDrop.append(emptyAddBtn);
      refSection.append(emptyDrop);
    }

    const dropOverlay = document.createElement("div");
    dropOverlay.className = "cast-drop-overlay";
    dropOverlay.setAttribute("aria-hidden", "true");
    const remainingSlots = Math.max(0, CAST_PICTURES - pics.length);
    dropOverlay.append(
      icon("upload"),
      Object.assign(document.createElement("span"), {
        textContent: remainingSlots
          ? "拖入图片（还能添加" + remainingSlots + (remainingSlots === 1 ? "张）" : "张）")
          : "全部" + CAST_PICTURES + "个图片位置已占满",
      }),
    );

    dropPictureFiles(mediaCol, (files) => {
      const livePerson = live();
      if (!livePerson) return;
      addPicturesToPerson(livePerson, files, {
        onStart: (n) => { uploading = n; redraw(); },
        onEnd: () => { uploading = 0; redraw(); },
        onAdded: (firstIdx) => { selectedIndex = firstIdx; },
      });
    });

    mediaCol.append(refSection, dropOverlay);

    // --- RIGHT COLUMN: Identity, LLM-assisted Description, Catalog, Voice, RefMod ---
    const detailsCol = document.createElement("div");
    detailsCol.className = "panel-column cast-details-col";

    const nameField = field("名称", person.name, (v) => {
      person.name = v.trim() || person.name;
      $("panelDialogTitle").textContent = person.name;
      renderCast();
    });

    const isVisual = Boolean(person.file || person.refmod);
    let descField;
    if (isVisual && pics.length) {
      descField = document.createElement("div");
      descField.className = "field";
      const labelRow = document.createElement("div");
      labelRow.className = "label-row";
      const descId = "castDesc_" + id;
      const descLabel = document.createElement("label");
      descLabel.htmlFor = descId;
      descLabel.textContent = "外貌描述";

      const aiTools = document.createElement("span");
      aiTools.className = "cast-ai-tools";

      const describeBtn = document.createElement("button");
      describeBtn.type = "button";
      describeBtn.className = "label-tool cast-describe-btn";
      describeBtn.dataset.key = "Describe from pictures";
      describeBtn.disabled = aiState.busy;
      describeBtn.title = writer.ready()
        ? "请" + writer.settings().model + "描述" + person.name + "（依据参考图）"
        : "配置语言模型以描述" + person.name + "（依据参考图）";
      describeBtn.append(icon("sparkle"), Object.assign(document.createElement("span"), { textContent: aiState.busy ? "正在分析参考图…" : "根据图片生成描述" }));
      describeBtn.addEventListener("click", () => runDescribe());

      const modelBtn = document.createElement("button");
      modelBtn.type = "button";
      modelBtn.className = "icon-btn quiet cast-model-btn";
      modelBtn.setAttribute("aria-label", "选择语言模型");
      modelBtn.title = writer.ready() ? "语言模型：" + writer.settings().model + "（点击更换）" : "配置语言模型";
      modelBtn.append(icon("settings"));
      modelBtn.addEventListener("click", () => openWriterSetup(() => redraw()));

      aiTools.append(describeBtn, modelBtn);
      labelRow.append(descLabel, aiTools);

      const descInput = document.createElement("textarea");
      descInput.id = descId;
      descInput.className = "big";
      descInput.dataset.key = "What they look like";
      descInput.placeholder = "描述稳定的视觉特征，例如年龄、脸型、发型、服装和关键细节。也可从参考图生成。";
      descInput.value = person.description ?? "";
      descInput.addEventListener("focus", () => checkpoint(), { once: true });
      descInput.addEventListener("input", () => {
        person.description = descInput.value;
        save();
      });
      descField.append(labelRow, descInput);
    } else {
      descField = isVisual
        ? field("外貌描述", person.description, (v) => (person.description = v), {
            big: true,
            placeholder: "描述年龄、脸型、发型、服装和其他稳定的视觉特征。",
          })
        : field("音色描述", person.description, (v) => (person.description = v), {
            area: true,
            placeholder: "温和、从容的女性旁白",
          });
    }

    const aboutChildren = [nameField, descField];

    if (aiState.busy || aiState.error || aiState.status) {
      const statusRow = document.createElement("div");
      statusRow.className = "cast-ai-status" + (aiState.error ? " bad" : aiState.busy ? " busy" : "");
      statusRow.setAttribute("role", "status");
      statusRow.setAttribute("aria-live", "polite");
      const msg = document.createElement("span");
      msg.textContent = aiState.error || aiState.status;
      statusRow.append(msg);
      if (aiState.error) {
        const setupBtn = document.createElement("button");
        setupBtn.type = "button";
        setupBtn.className = "quiet small";
        setupBtn.textContent = "模型配置";
        setupBtn.addEventListener("click", () => openWriterSetup(() => redraw()));
        statusRow.append(setupBtn);
      }
      aboutChildren.push(statusRow);
    }

    if (aiState.suggestion) {
      const preview = document.createElement("div");
      preview.className = "cast-ai-preview";
      const head = document.createElement("div");
      head.className = "cast-ai-preview-head";
      head.append(icon("sparkle"), Object.assign(document.createElement("span"), { textContent: "建议描述" }));
      const body = document.createElement("p");
      body.className = "cast-ai-preview-text";
      body.textContent = aiState.suggestion;
      const actions = document.createElement("div");
      actions.className = "cast-ai-preview-actions";

      const useBtn = document.createElement("button");
      useBtn.type = "button";
      useBtn.className = "primary small";
      useBtn.textContent = "替换描述";
      useBtn.addEventListener("click", () => {
        const livePerson = live();
        if (!livePerson) return;
        checkpoint();
        livePerson.description = aiState.suggestion;
        aiState.suggestion = "";
        aiState.status = "Replaced description.";
        save();
        renderAll();
        toast("已更新角色描述 · " + livePerson.name + ".", false, undoAction);
      });

      const appendBtn = document.createElement("button");
      appendBtn.type = "button";
      appendBtn.className = "quiet small";
      appendBtn.textContent = "追加";
      appendBtn.addEventListener("click", () => {
        const livePerson = live();
        if (!livePerson) return;
        checkpoint();
        const existing = String(livePerson.description || "").trim();
        livePerson.description = existing ? existing + " " + aiState.suggestion : aiState.suggestion;
        aiState.suggestion = "";
        aiState.status = "Appended to description.";
        save();
        renderAll();
        toast("已追加角色描述 · " + livePerson.name + ".", false, undoAction);
      });

      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "quiet small";
      retryBtn.textContent = "重试";
      retryBtn.disabled = aiState.busy;
      retryBtn.addEventListener("click", () => runDescribe());

      const discardBtn = document.createElement("button");
      discardBtn.type = "button";
      discardBtn.className = "quiet small";
      discardBtn.textContent = "丢弃";
      discardBtn.addEventListener("click", () => {
        aiState.suggestion = "";
        aiState.status = "";
        redraw();
      });

      actions.append(useBtn, appendBtn, retryBtn, discardBtn);
      preview.append(head, body, actions);
      aboutChildren.push(preview);
    }

    aboutChildren.push(catalogRow(person));

    const rightSections = [
      dialogSection("基本信息", aboutChildren, "person"),
      dialogSection("音色", [voiceSection(person)], "speech"),
    ];
    if (!managedWorkflowMode() && (state.refmods.installed || person.refmod)) rightSections.push(dialogSection("RefMod", refmodSection(person), "layers"));
    detailsCol.append(...rightSections);

    return [mediaCol, detailsCol];
  }, true);
  $("panelDialog").classList.add("cast-editor");
}

const MERGE_FRAMES = 63;

// Replaces the end of one clip and the start of the next with a generated crossing.
// The scene keeps its length, because the new clip fills exactly what was trimmed away.
function mergeWithNext() {
  const item = selectedRendered();
  const next = item && followingItem(item);
  if (!item || !next || !activeTake(clipOf(next.clip))) return;
  if (next.start !== itemEnd(item)) {
    toast("将两个片段紧挨着放在时间线上，再合并。", true);
    return;
  }
  const away = Math.ceil(MERGE_FRAMES / 2);
  const rest = MERGE_FRAMES - away;
  if (speedOf(item) !== 1 || speedOf(next) !== 1) {
    toast("请先将两个片段都设为 100% 速度。", true);
    return;
  }
  if (item.out - item.in < HOLD + away || next.out - next.in < HOLD + rest) {
    toast("两个片段各需至少" + (HOLD + away) + "帧才能合并。", true);
    return;
  }
  const track = continuedTrack(clipOf(item.clip), item, "bridge", 0, item.out - away);
  if (track === false) return;
  checkpoint();
  item.out -= away;
  next.in += rest;
  next.start += rest;
  const source = clipOf(item.clip);
  // A merge keeps the scene's length, so its cuts stay where they are and are not moved onto the latent's grid.
  const link = { mode: "bridge", hold: HOLD, handover: HANDOVER };
  joinSide(link, "a", item, false);
  joinSide(link, "b", next, false);
  const clip = {
    id: uid("c"), name: "Merge from " + source.name,
    action: "One continuous shot that moves naturally from the opening frames into the closing frames.",
    camera: "", speaker: "", dialogue: "", sound: "", music: "", seconds: 2.625, takes: [], active: null,
    link,
  };
  if (source.cast?.length) clip.cast = [...source.cast];
  if (binOf(source.bin)) clip.bin = source.bin;
  // The new frames carry on the source's shot: the same model and LoRAs draw them, or the look changes at the join.
  if (source.profile) clip.profile = source.profile;
  if (source.loras?.length) clip.loras = structuredClone(source.loras);
  if (track) clip.track = track;
  state.project.clips.push(clip);
  const [first, last] = linkedRange(clip.link, linkedFrames(clip.link, clip.seconds));
  const placed = { id: uid("i"), clip: clip.id, start: itemEnd(item), in: first, out: last };
  // The handovers trimmed the two clips a little more, and the new clip is that much longer: the next one still
  // ends where it did.
  shiftFrom(next.start, placed.start + last - first - next.start);
  state.project.timeline.push(placed);
  state.clip = clip.id;
  state.person = null;
  state.item = placed.id;
  save();
  renderAll();
}

/* Timeline editing */

function gapAt(frame) {
  let end = 0;
  for (const item of sorted()) {
    if (frame >= end && frame < item.start) return { start: end, end: item.start };
    end = Math.max(end, itemEnd(item));
  }
  return null;
}

function closeGap() {
  if (!state.gap) return;
  checkpoint();
  const shift = state.gap.end - state.gap.start;
  for (const item of state.project.timeline) {
    if (item.start >= state.gap.end) item.start -= shift;
  }
  state.gap = null;
  save();
  renderTimeline();
  showFrame();
}

function rippleDelete() {
  const item = state.project.timeline.find((i) => i.id === state.item);
  if (!item) {
    toast("请先在时间线上选中一个片段。");
    return;
  }
  checkpoint();
  const end = itemEnd(item);
  const shift = itemLength(item) - (item.transition?.frames || 0);
  state.project.timeline = state.project.timeline.filter((i) => i !== item);
  for (const other of state.project.timeline) {
    if (other.start >= end - (other.transition?.frames || 0)) other.start -= shift;
  }
  state.item = null;
  save();
  renderTimeline();
  showFrame();
}

function editPoints() {
  const points = new Set([0]);
  for (const item of state.project.timeline) {
    points.add(item.start);
    points.add(itemEnd(item));
  }
  return [...points].sort((a, b) => a - b);
}

function jumpEdit(step) {
  setSource(null);
  const points = editPoints();
  const target = step > 0 ? points.find((p) => p > state.playhead) : points.filter((p) => p < state.playhead).at(-1);
  if (target !== undefined) seek(target);
}

function setZoom(value, anchor = null) {
  const scroller = $("tlScroll");
  const frame = anchor === null ? null : (scroller.scrollLeft + anchor) / state.zoom;
  state.zoom = Math.min(12, Math.max(0.1, value));
  $("zoom").value = String(state.zoom);
  renderTimeline();
  if (frame !== null) scroller.scrollLeft = frame * state.zoom - anchor;
}

function fitTimeline() {
  setZoom(($("tlScroll").clientWidth - 40) / Math.max(sceneEnd(), FPS));
  $("tlScroll").scrollLeft = 0;
}

function selectClip(clipId, itemId = null) {
  if (state.tab === "track") state.tab = clipId ? "shot" : "project";
  if (itemId || clipId !== state.source) setSource(null);
  state.clip = clipId;
  state.item = itemId;
  state.gap = null;
  state.person = null;
  state.bin = null;
  state.sound = null;
  state.effect = null;
  renderCast();
  renderBin();
  renderInspector();
  renderTimeline();
  showFrame();
}

function takeQualityLabel(take) {
  if (take.quality === "final") return take.final_ranges?.length ? "部分精修" : "成片";
  return { draft: "草稿", footage: "导入素材" }[take.quality] || take.quality || "—";
}

function clipStatus(clip) {
  const job = jobFor(clip.id);
  if (job) {
    if (state.running !== job) return { kind: "live", text: "排队中" };
    return { kind: "live", text: job.max ? "正在生成 " + Math.round((job.progress || 0) * 100) + "%" : "正在生成" };
  }
  if (clip.error) return { kind: "danger", text: "生成失败" };
  if (!clip.takes.length) return { kind: "muted", text: "尚未生成" };
  const take = activeTake(clip);
  if (clip.kind === "footage" && !take?.edit && take?.quality !== "draft" && !take?.final_ranges?.length) return { kind: "", text: "导入素材" };
  if (isStale(clip)) return { kind: "danger", text: "来源已变更" };
  const quality = take.upscaled ? "已放大"
    : take.quality === "final" && take.final_ranges?.length ? "部分精修"
    : take.quality === "final" ? "成片" : "草稿";
  return { kind: "", text: clip.takes.length > 1 ? quality + " · 版本 " + (clip.takes.indexOf(take) + 1) + "/" + clip.takes.length : quality };
}

function clipSeconds(clip) {
  const take = activeTake(clip);
  const src = clip.motion?.source;
  const frames = take ? take.frames : src && src.out > src.in ? src.out - src.in : null;
  return (frames != null ? frames / FPS : clip.sprite ? (clip.sprite.frames || 39) / FPS : clip.seconds).toFixed(1) + " s";
}

// Run the pointer across a thumbnail to scrub through the clip, frame strip permitting.
// fit is "cover" for the small thumbnails of the Clips panel, which crop to fill, or "contain" for a picture
// that must show whole, such as a take in the Takes tab.
function skim(thumb, take, fit = "cover", position = null) {
  const poster = "url(" + viewUrl(take.poster, take.subfolder) + ")";
  thumb.style.backgroundImage = poster;
  if (!take.strip) return;
  const sprite = "url(" + viewUrl(take.strip.sprite, take.subfolder) + ")";
  const line = document.createElement("span");
  line.className = "skim";
  line.hidden = true;
  thumb.append(line);
  thumb.addEventListener("pointermove", (event) => {
    const rect = thumb.getBoundingClientRect();
    const share = Math.min(0.999, Math.max(0, (event.clientX - rect.left) / rect.width));
    const { count, w, h } = take.strip;
    const frame = position?.(share);
    const index = frame === undefined ? Math.floor(share * count)
      : Math.min(count - 1, Math.floor(frame / (take.strip.step || take.frames / count)));
    // Each frame sits in the thumbnail as the poster does, cropped to cover it or shown whole, never squeezed.
    const scale = w && h ? (fit === "contain" ? Math.min : Math.max)(rect.width / w, rect.height / h) : 0;
    const tileW = scale ? w * scale : rect.width;
    const tileH = scale ? h * scale : rect.height;
    thumb.style.backgroundImage = sprite;
    thumb.style.backgroundSize = count * tileW + "px " + tileH + "px";
    if (fit === "contain") {
      // A frame smaller than the box would show its neighbours in the strip beside it: the picture is clipped
      // to a box of the frame's own size, in the middle.
      const sideX = Math.max(0, (rect.width - tileW) / 2);
      const sideY = Math.max(0, (rect.height - tileH) / 2);
      thumb.style.padding = sideY + "px " + sideX + "px";
      thumb.style.backgroundClip = "content-box";
      thumb.style.backgroundOrigin = "content-box";
      thumb.style.backgroundPosition = -index * tileW + "px 0px";
    } else {
      thumb.style.backgroundPosition = (rect.width - tileW) / 2 - index * tileW + "px " + (rect.height - tileH) / 2 + "px";
    }
    line.hidden = false;
    line.style.left = share * 100 + "%";
  });
  thumb.addEventListener("pointerleave", () => {
    thumb.style.backgroundImage = poster;
    thumb.style.backgroundSize = "";
    thumb.style.backgroundPosition = "";
    thumb.style.padding = "";
    thumb.style.backgroundClip = "";
    thumb.style.backgroundOrigin = "";
    line.hidden = true;
  });
}

// Bins are folders in the Clips panel. Folding one is a per-viewer convenience, kept in this browser only.
function loadFolded() {
  try {
    state.folded = new Set(JSON.parse(localStorage.getItem("h3take.folded." + state.folder) || "[]"));
  } catch (_) {
    state.folded = new Set();
  }
}

function saveFolded() {
  try { localStorage.setItem("h3take.folded." + state.folder, JSON.stringify([...state.folded])); } catch (_) {}
}

function focusInBin(selector) {
  $("clips").querySelector(selector)?.focus({ preventScroll: true });
}

function toggleBin(binId) {
  if (state.folded.has(binId)) state.folded.delete(binId);
  else state.folded.add(binId);
  saveFolded();
  renderBin();
  focusInBin('.bin-group[data-bin="' + CSS.escape(binId) + '"] .fold');
}

function selectBin(binId) {
  setSource(null);
  state.bin = binId;
  state.effect = null;
  state.sound = null;
  state.clip = null;
  state.item = null;
  state.person = null;
  state.gap = null;
  renderAll();
  focusInBin('.bin-group[data-bin="' + CSS.escape(binId) + '"] .bin-name');
}

function addBin() {
  checkpoint();
  state.project.bins = state.project.bins || [];
  let number = state.project.bins.length + 1;
  while (state.project.bins.some((b) => b.name === "Bin " + number)) number++;
  const bin = { id: uid("b"), name: "Bin " + number };
  state.project.bins.push(bin);
  save();
  setCollectionOpen("clips", true);
  selectBin(bin.id);
  const name = $("inspector").querySelector('[data-key="name"]');
  if (!name) return;
  // Naming a new bin is part of making it, so one undo takes back both.
  state.quiet = true;
  name.focus();
  state.quiet = false;
  name.select();
}

function deleteBin(bin) {
  checkpoint();
  const freed = state.project.clips.filter((c) => c.bin === bin.id);
  for (const clip of freed) delete clip.bin;
  state.project.bins = state.project.bins.filter((b) => b !== bin);
  if (state.bin === bin.id) state.bin = null;
  state.folded.delete(bin.id);
  saveFolded();
  save();
  renderAll();
  const kept = freed.length === 1 ? " Its clip stays in the list." : freed.length ? " Its " + freed.length + " clips stay in the list." : "";
  toast("已删除" + bin.name + "." + kept, false, undoAction);
}

function fileClip(clip, binId) {
  checkpoint();
  if (binId) clip.bin = binId;
  else delete clip.bin;
  save();
  renderBin();
  if (selectedBin()) renderInspector();
}

// Deletes the clip from the project, with its places on the timeline. Its render files stay on disk.
function deleteClip(clip) {
  if (!clip) return;
  if (jobFor(clip.id)) {
    toast(clip.name + "正在生成。请先取消生成，再删除。", true);
    return;
  }
  checkpoint();
  if (state.source === clip.id) setSource(null);
  const placed = state.project.timeline.some((i) => i.clip === clip.id);
  state.project.clips = state.project.clips.filter((c) => c !== clip);
  state.project.timeline = state.project.timeline.filter((i) => i.clip !== clip.id);
  if (state.project.notes) state.project.notes = state.project.notes.filter((n) => n.clip !== clip.id);
  if (state.clip === clip.id) state.clip = null;
  if (!state.project.timeline.some((i) => i.id === state.item)) state.item = null;
  save();
  renderAll();
  toast("已删除" + clip.name + (placed ? "并从时间线移除" : "") + ".", false, undoAction);
}

function trashButton(label, onClick) {
  const button = document.createElement("button");
  button.className = "icon delete";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15"/><path d="M9.5 7V4.8h5V7"/><path d="M6.5 7l.8 11.6a1.6 1.6 0 0 0 1.6 1.4h6.2a1.6 1.6 0 0 0 1.6-1.4L17.5 7"/><path d="M10.2 10.8v5.6M13.8 10.8v5.6"/></svg>';
  button.addEventListener("click", onClick);
  return button;
}

// The panel's icons: drawn on a 24 grid in one line weight, in the colour of the text around them.
const ICONS = {
  spectrum: '<path d="M4 19h16M6 16v-4m4 4V8m4 8V5m4 11V9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  shot: '<rect x="3.5" y="6.5" width="12" height="11" rx="1.5"/><path d="M15.5 10.5l5-3v9l-5-3"/>',
  takes: '<rect x="3.5" y="8.5" width="13" height="11" rx="1.5"/><path d="M7.5 5h11.5a1.5 1.5 0 0 1 1.5 1.5V16"/>',
  timeline: '<path d="M3.5 5.5h17M3.5 18.5h17"/><rect x="4.5" y="9" width="7" height="6" rx="1"/><rect x="13.5" y="9" width="6" height="6" rx="1"/>',
  project: '<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l2 2.2H19a1.5 1.5 0 0 1 1.5 1.5v7.8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
  person: '<circle cx="12" cy="8.8" r="3.6"/><path d="M5 19.5a7 7 0 0 1 14 0"/>',
  look: '<path d="M12 4a8 8 0 1 0 0 16c1.3 0 1.9-.9 1.5-2-.4-1.2.4-2.2 1.6-2.2H17a3.5 3.5 0 0 0 3.5-3.5C20.5 7.6 16.7 4 12 4z"/><circle class="solid" cx="8" cy="11.5" r="1.1"/><circle class="solid" cx="10.6" cy="7.8" r="1.1"/><circle class="solid" cx="15" cy="8.2" r="1.1"/>',
  format: '<rect x="3.5" y="6" width="17" height="12" rx="1.5"/><path d="M7 9.5v-1h2M17 14.5v1h-2"/>',
  model: '<path d="M12 3.5l7.5 4.2v8.6L12 20.5l-7.5-4.2V7.7z"/><path d="M4.8 7.9L12 12l7.2-4.1M12 12v8.3"/>',
  layers: '<path d="M12 4l8 4-8 4-8-4z"/><path d="M4 12l8 4 8-4M4 16l8 4 8-4"/>',
  speech: '<path d="M5 5.5h14A1.5 1.5 0 0 1 20.5 7v7.5A1.5 1.5 0 0 1 19 16h-7.5l-4.5 3.5V16H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5z"/>',
  wave: '<path d="M4 10.5v3M8 7.5v9M12 4.5v15M16 8.5v7M20 10.5v3"/>',
  pen: '<path d="M4.5 19.5l3.9-.9L18.7 8.3a1.9 1.9 0 0 0-2.7-2.7L5.4 15.6z"/><path d="M14.5 7.2l2.3 2.3"/>',
  sparkle: '<path d="M11 4l1.7 4.6L17.3 10.3l-4.6 1.7L11 16.6l-1.7-4.6-4.6-1.7 4.6-1.7z"/><path d="M18 14.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  note: '<path d="M6 4.5h8.5L18.5 8.5v11H6z"/><path d="M9 12h6.5M9 15.5h6.5"/>',
  upload: '<path d="M12 15V4.5M7.5 9L12 4.5 16.5 9"/><path d="M4.5 15v3A1.5 1.5 0 0 0 6 19.5h12a1.5 1.5 0 0 0 1.5-1.5v-3"/>',
  grab: '<rect x="3.5" y="6.5" width="17" height="11" rx="1.5"/><path d="M12 3.5v17"/><path d="M9.5 3.5h5"/>',
  picture: '<rect x="4" y="5" width="16" height="14" rx="1.5"/><circle cx="9" cy="10" r="1.6"/><path d="M4.5 17l4.5-4.5 3.5 3.5 2.5-2.5 4.5 4.5"/>',
  close: '<path d="M7 7l10 10M17 7L7 17"/>',
  chevron: '<path d="M7.5 10l4.5 4.5 4.5-4.5"/>',
  up: '<path d="M7.5 14l4.5-4.5 4.5 4.5"/>',
  patch: '<path d="M3.5 12h4M16.5 12h4"/><rect x="7.5" y="7.5" width="9" height="9" rx="1.5"/><circle class="solid" cx="12" cy="12" r="1.4"/>',
  pin: '<path d="M9 4h6l-.9 5.2 3.4 3.3H6.5l3.4-3.3z"/><path d="M12 12.5V20"/>',
  restore: '<path d="M5 12a7 7 0 1 0 2.1-5"/><path d="M5 4.5v3.7h3.7"/>',
  settings: '<path d="M4.5 7.5H13M17 7.5h2.5M4.5 16.5H7M11 16.5h8.5"/><circle cx="15" cy="7.5" r="2"/><circle cx="9" cy="16.5" r="2"/>',
  motion: '<circle cx="13.5" cy="5.5" r="2"/><path d="M8.5 11.5l3-2.5 3.5 1 2.5-2.5M11.5 9l-1 5.5 4.5 2 1.5 3.5M10.5 14.5l-3.5 4.5"/>',
  expand: '<path d="M4.5 9.5v-5h5M19.5 9.5v-5h-5M4.5 14.5v5h5M19.5 14.5v5h-5"/>',
  star: '<path d="M12 4l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 16.3l-4.8 2.6.9-5.4-3.9-3.8 5.4-.8z"/>',
  swap: '<path d="M15.5 4.5L19.5 8.5l-4 4M19.5 8.5H6.5M8.5 19.5l-4-4 4-4M4.5 15.5h13"/>',
  left: '<path d="M14.5 6.5L9 12l5.5 5.5"/>',
  right: '<path d="M9.5 6.5L15 12l-5.5 5.5"/>',
  trash: '<path d="M4.5 7h15"/><path d="M9.5 7V4.8h5V7"/><path d="M6.5 7l.8 11.6a1.6 1.6 0 0 0 1.6 1.4h6.2a1.6 1.6 0 0 0 1.6-1.4L17.5 7"/><path d="M10.2 10.8v5.6M13.8 10.8v5.6"/>',
  hybrid: '<rect x="3.5" y="4.5" width="7.5" height="7.5" rx="1.5"/><rect x="13" y="12" width="7.5" height="7.5" rx="1.5"/><path d="M14.5 6.5h4.5v4.5M19 6.5l-5 5M9.5 17.5H5V13M5 17.5l5-5"/>',
};

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("ic");
  svg.innerHTML = ICONS[name] || "";
  return svg;
}

// A small square button that is only an icon. Its name is its tip, and what a screen reader says.
function iconButton(name, label, run, kind = "quiet") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "icon-btn " + kind;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(icon(name));
  button.addEventListener("click", run);
  return button;
}

// One line that names a setting kept in a dialog, says what it is now, and opens the dialog.
function settingRow(iconName, label, value, run, action = "Edit", tip = "") {
  const row = document.createElement("div");
  row.className = "setting-row";
  const name = document.createElement("span");
  name.className = "setting-name";
  name.append(icon(iconName), label);
  const now = document.createElement("span");
  now.className = "setting-value";
  now.textContent = value;
  now.title = value;
  const open = document.createElement("button");
  open.type = "button";
  open.className = "quiet small";
  open.textContent = action;
  open.dataset.key = label + " " + action;
  open.setAttribute("aria-label", tip || action + " " + label.toLowerCase());
  if (tip) open.title = tip;
  open.addEventListener("click", run);
  row.append(name, now, open);
  return row;
}

/* The cast catalog: cast members kept once per ComfyUI install. A project takes a linked copy, and the
   link says whether the catalog has changed since, or the project has. */

const CATALOG_KEEP = ["name", "description", "file", "subfolder", "pictures", "voice", "refmod"];

function castSnapshot(person) {
  const out = {};
  for (const key of CATALOG_KEEP) {
    const value = person[key];
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length)) continue;
    out[key] = value;
  }
  return out;
}

// JSON with its keys in one order, to compare two snapshots whatever order their keys came in.
function stable(value) {
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map((k) => JSON.stringify(k) + ":" + stable(value[k])).join(",") + "}";
  return JSON.stringify(value);
}

// Mirrors catalog_state and cast_edited in project.py.
const castEdited = (person) => Boolean(person.catalog?.synced) && stable(person.catalog.synced) !== stable(castSnapshot(person));

function catalogState(person) {
  const link = person.catalog;
  if (!link?.id) return null;
  const entry = (state.catalog || []).find((e) => e.id === link.id);
  if (!entry) return "missing";
  if ((entry.version || 1) > (link.version || 0)) return "newer";
  return castEdited(person) ? "changed" : "current";
}

async function loadCatalog() {
  try {
    state.catalog = (await api("/cast-catalog")).cast || [];
  } catch (_) {
    // Kept as the project list last sent it.
  }
}

// Catalog operations copy files on the server, so they go through it and the project is read back.
async function catalogOps(ops, done) {
  try {
    await flush();
    checkpoint();
    const reply = await postJson("/project/" + state.folder + "/ops", { ops, client: clientId });
    adopt(await api("/project/" + state.folder));
    await loadCatalog();
    renderAll();
    toast(done(reply.results));
    return reply.results;
  } catch (error) {
    toast(error.message, true);
    return null;
  }
}

// The cast member's line about the catalog, and the one thing to do about it.
function catalogRow(person) {
  const save = (words) => () => catalogOps([{ op: "save_cast_to_catalog", cast: person.id }], () => words);
  const update = () => catalogOps([{ op: "update_cast_from_catalog", cast: person.id }],
    () => person.name + " now matches the catalog.");
  switch (catalogState(person)) {
    case "current":
      return settingRow("layers", "共享素材库", "Up to date", () => openCatalog(), "打开", "打开共享素材库");
    case "changed":
      return settingRow("layers", "共享素材库", "Changed here", save("Saved the changes to the catalog. Other projects can update " + person.name + " now."),
        "保存", "将这些变更保存到素材库，供其他项目使用");
    case "newer":
      return settingRow("layers", "共享素材库", castEdited(person) ? "Newer there, and changed here" : "Newer in the catalog", update, "更新",
        castEdited(person) ? "使用素材库版本替换此处改动，可撤销。" : "使用素材库版本");
    case "missing":
      return settingRow("layers", "共享素材库", "Removed from it", save("Saved " + person.name + " to the catalog again."), "保存", "重新保存到素材库");
    default:
      return settingRow("layers", "共享素材库", "Not in it", save("Saved " + person.name + " to the catalog. Any project can bring them in from Cast, Add."),
        "保存", "保存到素材库，供其他项目导入");
  }
}

// Everyone in the catalog, to bring into this project, to bring up to date everywhere, or to remove.
function openCatalog() {
  let removing = null;
  openPanelDialog("共享角色库", () => {
    const rows = state.catalog || [];
    if (!rows.length) {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = "共享角色库为空。选中角色后，点击素材库旁的「保存」，即可供其他项目导入。";
      return [empty];
    }
    const grid = document.createElement("div");
    grid.className = "catalog-grid";
    for (const entry of rows) {
      const card = document.createElement("div");
      card.className = "catalog-card";
      let picture;
      if (entry.file) {
        picture = document.createElement("img");
        picture.alt = "";
        picture.src = assetUrl(entry);
      } else if (entry.refmod) {
        picture = refmodVisual(entry.refmod.file, { alt: "" });
      } else {
        picture = document.createElement("span");
        picture.className = "voice-mark";
      }
      const text = document.createElement("div");
      text.className = "catalog-text";
      const name = document.createElement("b");
      name.textContent = entry.name;
      const has = [];
      const pictures = (entry.file ? 1 : 0) + (entry.pictures || []).length;
      if (pictures) has.push(pictures === 1 ? "1 picture" : pictures + " pictures");
      if (entry.voice) has.push("a voice");
      if (entry.refmod) has.push("RefMod: " + refmodLabel(entry.refmod.file));
      const facts = document.createElement("span");
      facts.className = "catalog-facts";
      facts.textContent = has.join(", ") + (entry.version > 1 ? ". Version " + entry.version : "");
      const about = document.createElement("p");
      about.className = "person-words";
      about.textContent = entry.description || "";
      text.append(name, facts, about);
      const tools = document.createElement("div");
      tools.className = "catalog-tools";
      const here = (state.project.cast || []).find((p) => p.catalog?.id === entry.id);
      const add = document.createElement("button");
      add.className = here ? "quiet small" : "primary small";
      add.textContent = here ? "已加入此项目" : "加入项目";
      add.disabled = Boolean(here);
      add.addEventListener("click", async () => {
        const done = await catalogOps([{ op: "add_cast_from_catalog", catalog: entry.id }], () => entry.name + " is in the cast.");
        const id = done?.[0]?.cast;
        if (id) {
          $("panelDialog").close();
          state.person = id;
          state.clip = null;
          state.item = null;
          renderAll();
        }
      });
      const spread = document.createElement("button");
      spread.className = "quiet small";
      spread.textContent = "更新所有项目";
      spread.title = "将各项目中的" + entry.name + "更新到当前版本。已在项目中单独改过的副本会保留。";
      spread.addEventListener("click", async () => {
        try {
          await flush();
          const reply = await postJson("/cast-catalog/spread", { id: entry.id, client: clientId });
          adopt(await api("/project/" + state.folder));
          renderAll();
          const n = reply.updated.length;
          const kept = reply.kept.length;
          toast((n ? "已更新" + entry.name + " in " + n + (n === 1 ? " project." : " projects.") : "所有项目都已使用当前版本 · " + entry.name + ".")
            + (kept ? " " + kept + (kept === 1 ? " copy was" : " copies were") + " changed in its project, so it was left alone." : ""));
        } catch (error) {
          toast(error.message, true);
        }
      });
      const remove = document.createElement("button");
      remove.className = removing === entry.id ? "primary danger small" : "icon delete";
      if (removing === entry.id) remove.textContent = "从共享库中移除";
      else remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15"/><path d="M9.5 7V4.8h5V7"/><path d="M6.5 7l.8 11.6a1.6 1.6 0 0 0 1.6 1.4h6.2a1.6 1.6 0 0 0 1.6-1.4L17.5 7"/><path d="M10.2 10.8v5.6M13.8 10.8v5.6"/></svg>';
      const removeWords = "Remove " + entry.name + " from the catalog. Projects keep their own copies";
      remove.setAttribute("aria-label", removeWords);
      remove.title = removeWords;
      remove.addEventListener("click", async () => {
        // The first press asks, the second removes: the catalog's own files go with it.
        if (removing !== entry.id) {
          removing = entry.id;
          drawPanelDialog();
          return;
        }
        try {
          state.catalog = (await postJson("/cast-catalog/remove", { id: entry.id })).cast || [];
          removing = null;
          renderInspector();
          toast("已移除" + entry.name + "已从素材库移除，项目各自的副本仍会保留。");
        } catch (error) {
          toast(error.message, true);
        }
      });
      tools.append(add, spread, remove);
      card.append(picture, text, tools);
      grid.append(card);
    }
    return [grid];
  }, false);
  $("panelDialog").classList.add("catalog");
  loadCatalog().then(() => $("panelDialog").open && drawPanelDialog());
}

// A dialog for settings too roomy for the panel: a cast member, a clip's LoRAs. It is drawn again
// whenever the panel is, so it always shows the project as it is.
let panelDialog = null;

function openPanelDialog(title, draw, wide = false) {
  panelDialog = { title, draw };
  const dialog = $("panelDialog");
  dialog.classList.toggle("two-col", wide);
  dialog.classList.remove("catalog", "cast-editor");
  drawPanelDialog();
  if (!dialog.open) dialog.showModal();
}

function drawPanelDialog() {
  const dialog = $("panelDialog");
  if (!panelDialog) return;
  const parts = panelDialog.draw();
  if (!parts) {
    dialog.close();
    return;
  }
  $("panelDialogTitle").textContent = typeof panelDialog.title === "function" ? panelDialog.title() : panelDialog.title;
  // Sections bring their own padding; anything else gets the dialog's.
  const framed = parts.every((part) => part.matches?.(".section, .panel-column"));
  if (framed) $("panelDialogBody").replaceChildren(...parts);
  else {
    const pad = document.createElement("div");
    pad.className = "panel-pad";
    pad.append(...parts);
    $("panelDialogBody").replaceChildren(pad);
  }
  tidyHints($("panelDialogBody"));
}

function renderBin() {
  const list = $("clips");
  const clips = state.project.clips;
  const bins = state.project.bins || [];
  $("clipCount").textContent = clips.length ? String(clips.length) : "";
  if (!clips.length && !bins.length) {
    list.innerHTML = '<p class="empty">新建片段，填写镜头描述，即可渲染草稿。</p>';
    return;
  }
  const filed = new Set(bins.map((b) => b.id));
  list.replaceChildren(
    ...bins.map((bin) => binGroup(bin, clips.filter((c) => c.bin === bin.id))),
    ...clips.filter((c) => !filed.has(c.bin)).map(clipRow),
  );
  list.querySelector(".clip.on, .bin-head.on")?.scrollIntoView({ block: "nearest" });
}

function binGroup(bin, inside) {
  const open = !state.folded.has(bin.id);
  const group = document.createElement("div");
  group.className = "bin-group";
  group.dataset.bin = bin.id;
  const head = document.createElement("div");
  head.className = "bin-head" + (selectedBin() === bin ? " on" : "") + (!open && inside.some((c) => c.id === state.clip) ? " holds" : "");
  const fold = document.createElement("button");
  fold.className = "fold";
  fold.setAttribute("aria-expanded", String(open));
  fold.setAttribute("aria-label", (open ? "折叠" : "展开") + bin.name);
  fold.title = open ? "折叠素材箱" : "展开素材箱";
  fold.addEventListener("click", () => toggleBin(bin.id));
  const name = document.createElement("button");
  name.className = "bin-name";
  name.addEventListener("click", () => selectBin(bin.id));
  name.innerHTML = '<svg class="folder" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.2a1.7 1.7 0 0 1 1.7-1.7h3.9l2 2.1h7.7a1.7 1.7 0 0 1 1.7 1.7v7.5a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7z"/></svg>';
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = bin.name;
  const count = document.createElement("span");
  count.className = "count";
  count.textContent = String(inside.length);
  name.append(label, count);
  head.append(fold, name);
  group.append(head);
  if (open) {
    const body = document.createElement("div");
    body.className = "bin-clips";
    if (inside.length) body.append(...inside.map(clipRow));
    else {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "把片段拖到这里。";
      body.append(empty);
    }
    group.append(body);
  }
  return group;
}

let draggedClip = null;
const TAKE_DRAG = "text/h3take";

function bindTakeDrag(element, clip, take) {
  element.dataset.take = take.id;
  element.dataset.clip = clip.id;
  element.draggable = true;
  element.addEventListener("dragstart", (event) => {
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(TAKE_DRAG, clip.id + ":" + take.id);
  });
}

function clipRow(clip) {
  const take = activeTake(clip);
  const status = clipStatus(clip);
  const button = document.createElement("button");
  button.className = "clip" + (clip.id === state.clip ? " on" : "");
  button.setAttribute("aria-pressed", String(clip.id === state.clip));
  button.dataset.clip = clip.id;
  button.draggable = true;
  let skimmed = null, returnFrame = null;
  const placements = state.project.timeline.filter(item => item.clip === clip.id);
  const placement = placements.find(item => item.id === state.item) || (placements.length === 1 ? placements[0] : null);
  button.addEventListener("click", () => {
    setSource(clip.id);
    if (skimmed !== null) state.sourceFrame = skimmed;
    selectClip(clip.id);
    focusInBin('.clip[data-clip="' + CSS.escape(clip.id) + '"]');
  });
  button.addEventListener("dragstart", (event) => {
    draggedClip = clip.id;
    event.dataTransfer.setData("text/h3clip", clip.id);
  });
  button.addEventListener("dragend", () => {
    draggedClip = null;
    showDrop(undefined);
  });
  const thumb = document.createElement("span");
  thumb.className = "thumb" + (take ? "" : " none");
  if (take) {
    thumb.classList.add("source-thumb");
    thumb.title = "移动鼠标预览缩略图，点击可在播放器查看这一帧";
    const stamp = document.createElement("span");
    stamp.className = "skim-time";
    stamp.hidden = true;
    thumb.append(stamp);
    skim(thumb, take, "contain", (share) => {
      const first = placement?.in ?? 0;
      const last = Math.min(take.frames, placement?.out ?? take.frames);
      skimmed = Math.min(take.frames - 1, first + Math.floor(share * Math.max(1, last - first)));
      stamp.textContent = timecode(skimmed);
      stamp.hidden = false;
      if (viewing()?.id === clip.id && !state.playing) {
        returnFrame ??= state.sourceFrame;
        seek(skimmed);
      }
      return skimmed;
    });
    thumb.addEventListener("pointerleave", () => {
      stamp.hidden = true;
      if (returnFrame !== null && viewing()?.id === clip.id && !state.playing) seek(returnFrame);
      skimmed = returnFrame = null;
    });
  }
  const text = document.createElement("span");
  text.className = "text";
  const title = document.createElement("span");
  title.className = "title";
  title.textContent = clip.name;
  const meta = document.createElement("span");
  meta.className = "meta";
  const length = document.createElement("span");
  length.textContent = clipSeconds(clip);
  const state_ = document.createElement("span");
  state_.className = "state " + status.kind;
  state_.dataset.status = clip.id;
  state_.textContent = status.text;
  meta.append(length, state_);
  const openNotes = notesOf().filter((n) => n.clip === clip.id && n.status !== "resolved").length;
  if (openNotes) {
    const count = document.createElement("span");
    count.className = "notes";
    count.textContent = openNotes === 1 ? "1 条批注" : openNotes + "条批注";
    meta.append(count);
  }
  text.append(title, meta);
  button.append(thumb, text);
  if (clip.takes.length < 2) return button;
  const entry = document.createElement("div");
  entry.className = "clip-entry";
  const head = document.createElement("div");
  head.className = "clip-entry-head";
  const open = state.expandedTakes.has(clip.id);
  const fold = document.createElement("button");
  fold.className = "fold";
  fold.dataset.takeFold = clip.id;
  fold.setAttribute("aria-expanded", String(open));
  const label = (open ? "Hide" : "Show") + " takes for " + clip.name;
  fold.setAttribute("aria-label", label);
  fold.title = label;
  fold.addEventListener("click", () => {
    if (open) state.expandedTakes.delete(clip.id);
    else state.expandedTakes.add(clip.id);
    renderBin();
    focusInBin('[data-take-fold="' + CSS.escape(clip.id) + '"]');
  });
  head.append(button, fold);
  entry.append(head);
  if (open) {
    const list = document.createElement("div");
    list.className = "clip-takes";
    clip.takes.forEach((take, index) => {
      const row = document.createElement("button");
      row.className = "clip-take";
      const label = document.createElement("span");
      label.textContent = "版本 " + (index + 1) + " · " + takeQualityLabel(take);
      row.setAttribute("aria-label", "追加" + label.textContent + " from " + clip.name + "为片段");
      row.title = "拖到时间线，或点击将此版本追加为独立片段";
      row.append(label, icon("plus"));
      bindTakeDrag(row, clip, take);
      row.addEventListener("click", () => {
        const item = placeTakeAsClip(clip, take.id);
        if (item) focusInBin('.clip[data-clip="' + CSS.escape(item.clip) + '"]');
      });
      list.append(row);
    });
    entry.append(list);
  }
  return entry;
}

// Where a clip dragged over the Clips panel would land: a bin, or null for the loose list.
function dropBin(event) {
  return event.target.closest?.(".bin-group")?.dataset.bin || null;
}

function showDrop(target) {
  const list = $("clips");
  list.classList.toggle("drop", target === null);
  for (const group of list.querySelectorAll(".bin-group")) group.classList.toggle("drop", group.dataset.bin === target);
}

function field(label, value, onInput, { big = false, area = false, type = "text", placeholder = "", key = label } = {}) {
  const wrap = document.createElement("label");
  wrap.className = "field";
  const title = document.createElement("span");
  title.textContent = label;
  const input = document.createElement(area || big ? "textarea" : "input");
  if (big) input.className = "big";
  if (!area && !big) input.type = type;
  if (placeholder) input.placeholder = placeholder;
  input.dataset.key = key;
  input.value = value ?? "";
  input.addEventListener("focus", () => checkpoint(), { once: true });
  input.addEventListener("input", () => {
    onInput(input.value);
    save();
  });
  wrap.append(title, input);
  return wrap;
}

function dialogSection(title, children, iconName = "") {
  const box = document.createElement("section");
  box.className = "section";
  const head = document.createElement("h3");
  if (iconName) head.append(icon(iconName));
  head.append(title);
  box.append(head, ...children);
  return box;
}

// Sidebar preferences are local to the browser and do not affect project data.
let opened = {};
try { opened = JSON.parse(localStorage.getItem("h3take.opened") || "{}") || {}; } catch (_) {}

function rememberSection(key, open) {
  if (opened[key] === open) return;
  opened[key] = open;
  try { localStorage.setItem("h3take.opened", JSON.stringify(opened)); } catch (_) {}
}

function setCollectionOpen(id, open) {
  const toggle = $(id + "Toggle");
  toggle.setAttribute("aria-expanded", String(open));
  $(id).hidden = !open;
  rememberSection("collection-" + id, open);
}

for (const id of ["clips", "cast"]) {
  const toggle = $(id + "Toggle");
  setCollectionOpen(id, opened["collection-" + id] !== false);
  toggle.addEventListener("click", () => setCollectionOpen(id, $(id).hidden));
}

function setClipsView(grid) {
  $("clips").dataset.view = grid ? "grid" : "list";
  $("clipsView").setAttribute("aria-pressed", String(grid));
  $("clipsView").title = grid ? "切换到列表视图" : "切换到网格视图";
}

let clipsView = "list";
try { clipsView = localStorage.getItem("h3take.clipsView"); } catch (_) {}
setClipsView(clipsView === "grid");
$("clipsView").addEventListener("click", () => {
  const list = $("clips");
  setClipsView(list.dataset.view !== "grid");
  if (list.hidden) setCollectionOpen("clips", true);
  list.querySelector(".clip.on, .bin-head.on")?.scrollIntoView({ block: "nearest" });
  try { localStorage.setItem("h3take.clipsView", list.dataset.view); } catch (_) {}
});

function section(title, children, iconName = "") {
  return disclosure(title, true, "", children, iconName);
}

function disclosure(title, open, note, children, iconName = "", key = title) {
  const box = document.createElement("details");
  box.className = "section";
  box.dataset.section = key;
  box.open = Object.hasOwn(opened, key) ? Boolean(opened[key]) : open;
  const summary = document.createElement("summary");
  summary.addEventListener("click", () => rememberSection(key, !box.open));
  if (iconName) summary.append(icon(iconName));
  summary.append(title);
  if (note) {
    const filled = document.createElement("span");
    filled.className = "filled";
    filled.textContent = note;
    summary.append(filled);
  }
  box.append(summary, ...children);
  return box;
}

// Follow a command that points to a control even if its owning section was folded.
function revealInspectorControl(selector) {
  const control = $("inspBody").querySelector(selector);
  const box = control?.closest("details.section");
  if (box && !box.open) {
    box.open = true;
    rememberSection(box.dataset.section, true);
  }
  return control;
}

const fileName = (file) => file.replaceAll("\\", "/").split("/").pop().replace(/\.(safetensors|gguf|ckpt|pt|pth)$/i, "");
const isCheckpoint = (row) => row && typeof row.id === "string" && typeof row.unet === "string" && row.unet !== "";

// A checkpoint of the user's own, shaped like the built-in profiles the server lists.
function asProfile(row) {
  const base = state.profiles.find((p) => p.id === (row.base || "h3"));
  const missing = [row.unet, row.unet_text].filter((f) => f && !state.checkpoints.some((c) => sameFile(c, f)));
  return {
    id: row.id, title: row.title || fileName(row.unet), own: true, available: !missing.length, missing,
    hint: "自选权重，沿用预设设置：" + (base?.title || "MiniMax H3") + ".",
  };
}

const ownProfiles = () => (state.project?.checkpoints || []).filter(isCheckpoint).map(asProfile);
const allProfiles = () => [...state.profiles, ...ownProfiles()];
const managedWorkflowMode = () => state.profiles.some((profile) => profile.managed_workflow === true);
const managedProfile = () => state.profiles.find((profile) => profile.id === "ahab_h3" && profile.managed_workflow === true);
// The presets this project has no copy of yet. They are offered wherever a model is picked.
const sparePresets = () => state.presets.filter((row) => isCheckpoint(row) && !(state.project?.checkpoints || []).some((r) => r && r.id === row.id));
const menuProfiles = () => [...allProfiles(), ...sparePresets().map(asProfile)];

// A project renders on its own copy of a preset, so picking one brings the copy in.
function adoptPreset(id) {
  if (managedWorkflowMode()) return;
  const preset = sparePresets().find((row) => row.id === id);
  if (preset) state.project.checkpoints = [...(state.project.checkpoints || []), structuredClone(preset)];
}

// What a checkpoint says, in one order, to tell a project's copy from the preset it came from.
const checkpointText = (row) => JSON.stringify([row.title || "", row.unet, row.unet_text || "", row.base || "h3",
  row.steps?.draft ?? null, row.steps?.final ?? null, row.sampler || "", row.scheduler || "", row.lora !== false]);

async function savePresets(rows, done) {
  try {
    state.presets = (await postJson("/presets", { checkpoints: rows }, "PUT")).checkpoints;
    toast(done);
  } catch (error) {
    toast(error.message, true);
  }
  renderInspector();
}
const profileOf = (id) => allProfiles().find((p) => p.id === id);
function recordedProfileTitle(models) {
  const id = models?.profile;
  return models?.profile_title || profileOf(id)?.title || (managedWorkflowMode() && ["ahab_pi", "pi_h3"].includes(id) ? "极速 pi-H3 1.5" : "");
}
const projectProfile = () => managedWorkflowMode() ? managedProfile()
  : profileOf(state.project?.profile) || state.profiles.find((profile) => profile.available) || state.profiles[0];
const effectiveProfile = (clip) => managedWorkflowMode() ? managedProfile() : profileOf(clip?.profile) || projectProfile();
const allowsReference = (clip, kind) => !managedWorkflowMode() || Boolean(effectiveProfile(clip)?.capabilities?.references?.includes(kind));
const allowsTailContinuation = (clip) => effectiveProfile(clip)?.capabilities?.continuation_mode === "first_frame";

function managedRenderBlock(clip) {
  const link = clip?.link;
  if (clip?.motion || clip?.sprite || clip?.mid_guides?.length
    || (link && !(link.mode === "extend_after" && link.anchor === "frame" && allowsTailContinuation(clip)))) {
    return "此镜头含旧工作流的生成设置。可以新建镜头再生成。";
  }
  if (!effectiveProfile(clip)?.available) return "二采 MiniMax H3 工作流暂不可用。";
  const cast = state.project?.cast || [];
  const people = cast.filter((person) => clip?.cast?.includes(person.id));
  if (people.some((person) => person.refmod && !person.file)) return "请给已选角色添加参考图，或从镜头移除该角色。";
  return "";
}

function choice(label, options, value, onChange) {
  const wrap = document.createElement("label");
  wrap.className = "choice";
  const title = document.createElement("span");
  title.textContent = label;
  const select = document.createElement("select");
  select.dataset.key = label;
  for (const [id, text] of options) {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = text;
    option.selected = id === value;
    select.append(option);
  }
  select.addEventListener("change", () => {
    checkpoint();
    onChange(select.value);
    save();
    renderInspector();
    if ($("models").open) renderModels();
  });
  wrap.append(title, select);
  return wrap;
}

function textEncoderValue(models) {
  if (models?.conditioner) return "conditioner:" + models.conditioner;
  if (models?.clip) return "clip:" + models.clip;
  return "";
}

function applyTextEncoderChoice(project, value) {
  const models = { ...(project.models || {}) };
  // The encoder server address belongs to this machine, never to a project.
  delete models.conditioner_url;
  if (String(value || "").startsWith("conditioner:")) {
    models.conditioner = value.slice("conditioner:".length);
    delete models.clip;
    delete models.projection;
  } else if (String(value || "").startsWith("clip:")) {
    models.clip = value.slice("clip:".length);
    delete models.conditioner;
  } else {
    delete models.clip;
    delete models.projection;
    delete models.conditioner;
  }
  if (Object.keys(models).length) project.models = models;
  else delete project.models;
}

// Unified Text encoder picker: chooses between Automatic local 32B, Universal Conditioner (encoder server),
// or a specific local text encoder (with Projection selector when a 4B/8B encoder has multiple projections).
function textEncoderControl({ showHint = false } = {}) {
  const localFiles = state.encoders.text_encoders || [];
  const adapters = state.encoders.conditioners || [];
  const currentCond = state.project.models?.conditioner || "";
  const currentClip = state.project.models?.clip || "";
  const current = textEncoderValue(state.project.models);
  // Nothing to choose between, and nothing chosen: no menu.
  if (localFiles.length < 2 && !adapters.length && !current) return [];

  const wrap = document.createElement("label");
  wrap.className = "choice";
  const title = document.createElement("span");
  title.textContent = "文本编码器";
  const select = document.createElement("select");
  select.dataset.key = "Text encoder";

  const auto = state.encoders.auto.text_encoder;
  select.append(new Option("自动选择" + (auto ? "：" + fileName(auto) : ""), ""));

  if (adapters.length || currentCond) {
    const grpServer = document.createElement("optgroup");
    grpServer.label = "Universal Conditioner（编码服务）";
    for (const f of adapters) grpServer.append(new Option(fileName(f) + "（使用编码服务）", "conditioner:" + f));
    if (currentCond && !adapters.some((f) => sameFile(f, currentCond))) {
      grpServer.append(new Option(fileName(currentCond) + "（编码服务未安装）", "conditioner:" + currentCond));
    }
    select.append(grpServer);
  }

  if (localFiles.length || currentClip) {
    const grpLocal = document.createElement("optgroup");
    grpLocal.label = "本地文本编码器";
    for (const f of localFiles) grpLocal.append(new Option(fileName(f) + smallEncoderNote("clip", f), "clip:" + f));
    if (currentClip && !localFiles.some((f) => sameFile(f, currentClip))) {
      grpLocal.append(new Option(fileName(currentClip) + "（未安装）", "clip:" + currentClip));
    }
    select.append(grpLocal);
  }

  select.value = current;
  select.addEventListener("change", () => {
    checkpoint();
    applyTextEncoderChoice(state.project, select.value);
    save();
    renderInspector();
    if ($("models").open) renderModels();
  });
  wrap.append(title, select);

  const out = [wrap];

  if (currentCond) {
    const addrWrap = document.createElement("label");
    addrWrap.className = "choice";
    const addrTitle = document.createElement("span");
    addrTitle.textContent = "服务地址";
    const input = document.createElement("input");
    input.type = "text";
    input.spellcheck = false;
    input.dataset.key = "Server address";
    input.placeholder = state.encoders.conditioner_url_default || "";
    input.value = state.encoders.conditioner_url || "";
    // Kept on this machine for every project, never in a project: prompts and pictures go to this address.
    input.addEventListener("change", async () => {
      try {
        const saved = await postJson("/encoder-server", { url: input.value.trim() }, "PUT");
        state.encoders.conditioner_url = saved.url || "";
        input.value = state.encoders.conditioner_url;
      } catch (error) {
        input.value = state.encoders.conditioner_url || "";
        toast(error.message, true);
      }
    });
    addrWrap.append(addrTitle, input);
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "提示词由该服务编码，本地无需加载文本编码器，可更快开始生成。"
      + "日语对白的准确度低于本地 32B 编码器。此地址保存在本机，各项目共用。";
    out.push(addrWrap, hint);
  } else {
    // A 4B or 8B local encoder renders through a projection: which one, when more than one fits it.
    const encoder = currentClip || auto;
    const fits = Object.entries(state.encoders.projections || {}).find(([f]) => sameFile(f, encoder || ""))?.[1] || [];
    const chosen = state.project.models?.projection || "";
    if (fits.length > 1 || (chosen && fits.length)) {
      const options = [["", "Automatic: " + fileName(fits[0])], ...fits.map((f) => [f, fileName(f)])];
      if (chosen && !fits.some((f) => sameFile(f, chosen))) options.push([chosen, fileName(chosen) + " (does not fit this encoder)"]);
      out.push(choice("投影权重", options, chosen, (value) => {
        const models = { ...(state.project.models || {}) };
        if (value) models.projection = value;
        else delete models.projection;
        if (Object.keys(models).length) state.project.models = models;
        else delete state.project.models;
      }));
    }
    if (showHint && adapters.length) {
      const hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = "选择本地编码器，或用 Universal Conditioner 将提示词编码交给其他服务。";
      out.push(hint);
    }
  }
  return out;
}

// H3's text encoder and video VAE come in several precisions. A project renders with the first
// one installed unless it names another here.
function encoderChoices() {
  const out = [...textEncoderControl()];
  const vaes = state.encoders.vaes || [];
  const currentVae = state.project.models?.vae || "";
  if (vaes.length >= 2 || currentVae) {
    const autoVae = state.encoders.auto.vae;
    const options = [["", "Automatic" + (autoVae ? ": " + fileName(autoVae) : "")], ...vaes.map((f) => [f, fileName(f)])];
    if (currentVae && !vaes.some((f) => sameFile(f, currentVae))) options.push([currentVae, fileName(currentVae) + "（未安装）"]);
    out.push(choice("视频 VAE", options, currentVae, (value) => {
      const models = { ...(state.project.models || {}) };
      if (value) models.vae = value;
      else delete models.vae;
      if (Object.keys(models).length) state.project.models = models;
      else delete state.project.models;
    }));
  }
  if (out.length) {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "INT8 和 NVFP4 文件更小、加载更快，BF16 和 FP16 保留完整精度。"
      + (state.encoders.text_encoders.some((f) => smallEncoderNote("clip", f))
        ? "4B 或 8B 编码器经投影使用，内存约为 32B 的三分之一，对特定人物和非英语对白的理解较弱。"
        : "")
      + "后续生成将使用这一选择。";
    out.push(hint);
  }
  return out;
}

// A Qwen3-VL 4B or 8B stands in for the 32B through a ClipProj projection: say so in the menu.
function smallEncoderNote(key, file) {
  if (key !== "clip") return "";
  const name = fileName(file).toLowerCase().replace(/-/g, "_");
  if (name.includes("minimax")) return "";
  const size = name.match(/qwen3_?vl_?(4|8)b/);
  return size ? " (" + size[1] + "B, through a projection)" : "";
}

// The checkpoint being edited in the Models dialog, or null while it shows the list.
let modelsEditing = null;

// What a model renders with, in one line: its file, steps, sampler, scheduler and any LoRA it brings.
function modelSummary(row) {
  const custom = isCheckpoint(row);
  const base = custom ? state.profiles.find((p) => p.id === (row.base || "h3")) || {} : row;
  const steps = (quality) => (custom && row.steps?.[quality]) || base.steps?.[quality] || "?";
  const lora = custom && row.lora === false ? null : base.lora;
  const parts = [
    steps("draft") + " and " + steps("final") + " steps",
    ((custom && row.sampler) || base.sampler || "") + " / " + ((custom && row.scheduler) || base.scheduler || "simple"),
  ];
  if (lora) parts.push("adds " + fileName(lora) + (base.lora_text ? " and " + fileName(base.lora_text) : ""));
  parts.push(fileName(row.unet || ""));
  return parts.filter(Boolean).join(", ");
}

function openModels(editing = null) {
  modelsEditing = editing;
  renderModels();
  if (!$("models").open) $("models").showModal();
}

// Every model the project can render with, in one place: the built-in ones, the presets kept
// for every project, and this project's own. A checkpoint of the user's is edited here too.
function renderModels() {
  const body = $("modelsBody");
  const foot = $("modelsFoot");
  const rows = (state.project.checkpoints || []).filter(isCheckpoint);
  const live = (id) => (state.project.checkpoints || []).find((r) => r && r.id === id) || {};
  const redraw = () => {
    renderInspector();
    renderModels();
  };
  const button = (text, run, kind = "quiet small") => {
    const made = document.createElement("button");
    made.className = kind;
    made.textContent = text;
    made.addEventListener("click", run);
    return made;
  };
  const use = (id) => {
    checkpoint();
    adoptPreset(id);
    state.project.profile = id;
    save();
    redraw();
  };
  const editing = rows.find((r) => r.id === modelsEditing);
  if (!editing) modelsEditing = null;

  if (editing) {
    const row = editing;
    const base = state.profiles.find((p) => p.id === (row.base || "h3")) || state.profiles[0] || { title: "MiniMax H3", steps: {} };
    const shown = ownProfiles().find((p) => p.id === row.id);
    const files = (current) => {
      const list = state.checkpoints.map((f) => [f, f]);
      if (current && !state.checkpoints.some((f) => sameFile(f, current))) list.unshift([current, current + "（未安装）"]);
      return list;
    };
    const text = (label, value, onInput, options) => {
      const made = field(label, value, onInput, options);
      // The name and the numbers show in the list and the panel, so both are drawn again once the field is left.
      made.querySelector("input").addEventListener("change", redraw);
      return made;
    };
    const steps = (quality, label) => text(label, row.steps?.[quality] ?? "", (v) => {
      const target = live(row.id);
      const count = Number(v);
      const kept = { ...(target.steps || {}) };
      if (v.trim() !== "" && Number.isInteger(count) && count >= 1 && count <= 100) kept[quality] = count;
      else delete kept[quality];
      if (Object.keys(kept).length) target.steps = kept;
      else delete target.steps;
    }, { type: "number", placeholder: String(base.steps?.[quality] ?? "") });
    const pair = document.createElement("div");
    pair.className = "halves";
    pair.append(steps("draft", "草稿采样步数"), steps("final", "成片采样步数"));
    const set = (key) => (value) => {
      if (value) live(row.id)[key] = value;
      else delete live(row.id)[key];
    };
    const back = button("所有模型", () => openModels(null), "quiet small");
    const title = document.createElement("h3");
    title.className = "model-editing";
    title.textContent = row.title || fileName(row.unet);
    const children = [
      back, title,
      text("Name", row.title || "", (v) => (live(row.id).title = v), { placeholder: fileName(row.unet) }),
      choice("模型文件", files(row.unet), row.unet, set("unet")),
      choice("纯提示词镜头所用模型", [["", "使用同一文件"], ...files(row.unet_text)], row.unet_text || "", set("unet_text")),
      choice("沿用的预设", state.profiles.map((p) => [p.id, p.title + ": " + modelSummary(p).split(", ").slice(1).join(", ")]), row.base || "h3", set("base")),
    ];
    if (base.lora) {
      // A family such as MiniMax H3 Turbo samples with a LoRA. A checkpoint with that built in must not get it twice.
      const keep = document.createElement("label");
      keep.className = "check";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = row.lora !== false;
      box.dataset.key = "Family LoRA";
      box.addEventListener("change", () => {
        checkpoint();
        if (box.checked) delete live(row.id).lora;
        else live(row.id).lora = false;
        save();
        redraw();
      });
      const label = document.createElement("span");
      // A family with a LoRA for each of its two files names both.
      label.textContent = base.lora_text
        ? "添加" + base.title + "'s LoRAs, " + fileName(base.lora) + "和" + fileName(base.lora_text)
        : "添加" + base.title + "'s LoRA, " + fileName(base.lora);
      keep.append(box, label);
      const why = document.createElement("p");
      why.className = "hint";
      why.textContent = "如果模型已内置加速权重，取消勾选。";
      children.push(keep, why);
    }
    children.push(pair, choice("采样器", [["", "沿用 " + base.title + "：" + (base.sampler || "")], ...state.samplers.map((n) => [n, n])], row.sampler || "", set("sampler")));
    if (/hyperflow/i.test(fileName(row.unet)) || /\.gguf$/i.test(row.unet)) {
      const own = document.createElement("p");
      own.className = "hint";
      own.textContent = "HyperFlow 使用专用采样调度，无需另外选择。";
      children.push(own);
    } else {
      children.push(choice("调度器", [["", "沿用 " + base.title + "：" + (base.scheduler || "simple")], ...state.schedulers.map((n) => [n, n])], row.scheduler || "", set("scheduler")));
    }
    const about = document.createElement("p");
    about.className = "hint" + (shown && !shown.available ? " bad" : "");
    about.textContent = shown && !shown.available
      ? "尚未安装，需要" + shown.missing.join(" and ") + "放入 models/diffusion_models。"
      : "生成设置：" + modelSummary(row) + ". Empty steps follow " + base.title + "，成片精修也沿用该预设。";
    children.push(about);
    body.replaceChildren(...children);

    const inUse = state.project.profile === row.id;
    const preset = state.presets.find((r) => r.id === row.id);
    const same = preset && checkpointText(preset) === checkpointText(row);
    const keep = button(!preset ? "Save as a preset" : same ? "Saved as a preset" : "Update the preset", async () => {
      await flush();
      const mine = structuredClone(live(row.id));
      await savePresets(preset ? state.presets.map((r) => (r.id === mine.id ? mine : r)) : [...state.presets, mine],
        preset ? "Updated the preset." : "Saved. Every project now offers it.");
      renderModels();
    }, "quiet");
    keep.disabled = Boolean(same);
    keep.title = "此预设可供所有项目使用";
    const go = button(inUse ? "The project renders with it" : "Render the project with it", () => use(row.id), "primary");
    go.disabled = inUse || (shown && !shown.available);
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    foot.replaceChildren(trashButton("移除" + (row.title || fileName(row.unet)) + "（仅此项目）", () => {
      checkpoint();
      state.project.checkpoints = state.project.checkpoints.filter((r) => !r || r.id !== row.id);
      // What rendered on it goes back to the first model installed, as the server would pick.
      if (inUse) state.project.profile = (state.profiles.find((p) => p.available) || state.profiles[0])?.id;
      modelsEditing = null;
      save();
      redraw();
    }), keep, spacer, go);
    return;
  }

  const current = projectProfile()?.id;
  const line = (row, status, actions) => {
    const item = document.createElement("div");
    item.className = "model-row" + (row.id === current ? " on" : "");
    const main = document.createElement("div");
    main.className = "model-main";
    const name = document.createElement("b");
    name.textContent = row.title || fileName(row.unet);
    const sub = document.createElement("p");
    sub.className = "model-sub" + (status.bad ? " bad" : "");
    sub.textContent = status.text;
    sub.title = status.text;
    main.append(name, sub);
    const side = document.createElement("div");
    side.className = "model-actions";
    if (row.id === current) {
      const badge = document.createElement("span");
      badge.className = "model-badge";
      badge.textContent = "正在使用";
      side.append(badge);
    }
    side.append(...actions);
    item.append(main, side);
    return item;
  };
  const group = (title, items, note) => {
    const box = document.createElement("div");
    box.className = "model-group";
    const head = document.createElement("h3");
    head.textContent = title;
    box.append(head);
    if (note) {
      const hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = note;
      box.append(hint);
    }
    box.append(...items);
    return box;
  };
  const builtIn = state.profiles.map((p) => line(p,
    p.available ? { text: modelSummary(p) } : { bad: true, text: "Not installed. Needs " + p.missing.join(" and ") + "." },
    p.available && p.id !== current ? [button("使用", () => use(p.id))] : []));
  const mine = rows.map((row) => {
    const shown = ownProfiles().find((p) => p.id === row.id);
    const ok = !shown || shown.available;
    return line(row, ok ? { text: modelSummary(row) } : { bad: true, text: "Not installed. Needs " + shown.missing.join(" and ") + "." }, [
      ...(ok && row.id !== current ? [button("使用", () => use(row.id))] : []),
      button("编辑", () => openModels(row.id)),
    ]);
  });
  const spare = sparePresets().map((row) => line(row, { text: modelSummary(row) }, [
    button("添加到项目", () => {
      checkpoint();
      adoptPreset(row.id);
      save();
      redraw();
    }),
    trashButton("删除预设" + (row.title || fileName(row.unet)), async () => {
      await savePresets(state.presets.filter((r) => r.id !== row.id), "Deleted the preset. Projects that use it keep their copy.");
      renderModels();
    }),
  ]));
  const groups = [group("Built in", builtIn)];
  if (mine.length) groups.push(group("In this project", mine));
  if (spare.length) groups.push(group("Your presets", spare, "Kept for every project. Adding one copies it into this project."));
  // The text encoder, video VAE and projection, which every model of this project renders with.
  const files = encoderChoices();
  if (files.length) {
    const box = group("Model files", []);
    box.classList.add("model-files");
    box.append(...files);
    groups.push(box);
  }
  body.replaceChildren(...groups);

  const add = button("添加模型", async () => {
    const file = await pickFile2("添加模型", state.checkpoints, "从 models/diffusion_models 选择 MiniMax H3 权重，可选社区微调模型。");
    if (!file) return;
    checkpoint();
    const id = "m" + crypto.randomUUID().replaceAll("-", "").slice(0, 8);
    state.project.checkpoints = [...(state.project.checkpoints || []), { id, title: fileName(file), unet: file, base: "h3" }];
    save();
    renderInspector();
    openModels(id);
  }, "quiet");
  const note = document.createElement("span");
  note.className = "model-note";
  note.textContent = "加入 MiniMax H3 权重，然后设置采样参数。";
  foot.replaceChildren(add, note);
}

// A clip renders on the project's model unless it picks its own here.
function clipModel(clip) {
  const wrap = document.createElement("label");
  wrap.className = "choice";
  const title = document.createElement("span");
  title.textContent = "模型";
  const select = document.createElement("select");
  select.dataset.key = "Clip model";
  const own = profileOf(clip.profile);
  const usual = document.createElement("option");
  usual.value = "";
  const fast = clip.sprite && !state.project.models?.unet
    && state.profiles.find(p => p.available && ["hyperflow", "h3_turbo"].includes(p.id));
  usual.textContent = fast ? "精灵动画草稿默认 · " + fast.title
    : "使用项目模型" + (projectProfile() ? ": " + projectProfile().title : "");
  usual.selected = !own;
  select.append(usual);
  for (const profile of menuProfiles()) {
    const option = document.createElement("option");
    option.value = profile.id;
    option.textContent = profile.available ? profile.title : profile.title + "（未安装）";
    option.disabled = !profile.available && profile.id !== own?.id;
    option.selected = profile.id === own?.id;
    select.append(option);
  }
  const hint = document.createElement("p");
  hint.className = "hint";
  const describe = () => {
    const picked = profileOf(select.value);
    if (!picked) hint.textContent = "可为此镜头单独选择模型，已有版本会保留各自的生成模型。";
    else if (!picked.available) hint.textContent = "尚未安装，需要" + picked.missing.join("、") + ".";
    else hint.textContent = picked.hint + "此镜头下次生成时生效。切换模型时需先加载新权重，可能会多等一会儿。";
  };
  describe();
  select.addEventListener("change", () => {
    checkpoint();
    const live = clipOf(clip.id);
    adoptPreset(select.value);
    if (select.value) live.profile = select.value;
    else delete live.profile;
    save();
    renderInspector();
  });
  wrap.append(title, select);
  return [wrap, hint];
}

// A strength slider with its number beside it. The fill runs from zero to the thumb, so a
// negative strength reads as one. Dragging saves without a re-render, so the thumb is never lost.
function strengthSlider(key, label, value, [min, max], usual, onChange) {
  const wrap = document.createElement("div");
  wrap.className = "strength";
  const range = document.createElement("input");
  range.type = "range";
  range.dataset.key = key;
  range.setAttribute("aria-label", label);
  range.title = "双击设为" + usual.toFixed(2);
  const amount = document.createElement("input");
  amount.type = "number";
  amount.className = "amount";
  amount.dataset.key = key + " amount";
  amount.setAttribute("aria-label", label + "（输入数值）");
  for (const input of [range, amount]) {
    input.min = min;
    input.max = max;
    input.addEventListener("focus", () => checkpoint(), { once: true });
  }
  range.step = 0.05;
  amount.step = 0.05;
  const show = (v, from) => {
    if (from !== range) range.value = v;
    if (from !== amount) amount.value = v.toFixed(2);
    const at = (x) => (Math.min(max, Math.max(min, x)) - min) / (max - min);
    range.style.setProperty("--from", Math.min(at(0), at(v)));
    range.style.setProperty("--to", Math.max(at(0), at(v)));
  };
  const set = (raw, from) => {
    const v = Math.round(Math.min(max, Math.max(min, Number(raw) || 0)) * 100) / 100;
    show(v, from);
    onChange(v);
    save();
  };
  show(value, null);
  range.addEventListener("input", () => set(range.value, range));
  range.addEventListener("dblclick", () => set(usual, null));
  amount.addEventListener("input", () => { if (amount.value !== "" && amount.validity.valid) set(amount.value, amount); });
  amount.addEventListener("change", () => set(amount.value, null));
  wrap.append(range, amount);
  return wrap;
}

// When a LoRA joins a render, drawn as the render itself: the bar runs from its first step on the
// left to its last on the right, and the lit part is where the LoRA works. The number is the start
// as the file stores it, a sigma: 1 joins at once, lower joins later. Three chips set the usual starts.
const LORA_STARTS = [[1, "At once"], [0.93, "After framing"], [0.7, "Details only"]];

// Renders sample with a video shift of 12, which keeps sigma high for most of the render: 0.93 is
// about halfway, 0.75 already four fifths in. The bar shows how far into the render a start is.
const VIDEO_SHIFT = 12;
const sigmaToProgress = (s) => 1 - s / (VIDEO_SHIFT - (VIDEO_SHIFT - 1) * s);
const progressToSigma = (p) => (VIDEO_SHIFT * (1 - p)) / (1 + (VIDEO_SHIFT - 1) * (1 - p));

function startControl(id, name, value, onChange) {
  const box = document.createElement("div");
  box.className = "lora-start";
  const chips = document.createElement("div");
  chips.className = "start-chips";
  chips.setAttribute("role", "group");
  chips.setAttribute("aria-label", "设置" + name + "加入采样的时机");
  const bar = document.createElement("div");
  bar.className = "strength start-bar";
  const range = document.createElement("input");
  range.type = "range";
  range.min = 0;
  range.max = 1;
  range.step = 0.01;
  range.dataset.key = "LoRA " + id + " start";
  range.setAttribute("aria-label", name + "在此采样进度加入");
  range.title = "向右拖动会推迟 LoRA 生效，先让底模确定构图。双击可设为立即生效。";
  const amount = document.createElement("input");
  amount.type = "number";
  amount.className = "amount";
  amount.min = 0;
  amount.max = 1;
  amount.step = 0.05;
  amount.dataset.key = "LoRA " + id + " start amount";
  amount.setAttribute("aria-label", name + "起点：1 为立即，数值越低越晚生效");
  for (const input of [range, amount]) input.addEventListener("focus", () => checkpoint(), { once: true });
  bar.append(range, amount);
  const ends = document.createElement("div");
  ends.className = "start-ends";
  const first = document.createElement("span");
  first.textContent = "第一步";
  const last = document.createElement("span");
  last.textContent = "最后一步";
  ends.append(first, last);
  const say = document.createElement("p");
  say.className = "start-say";
  const buttons = LORA_STARTS.map(([start, words]) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "start-chip";
    chip.textContent = words;
    chip.dataset.key = "LoRA " + id + " start " + start;
    chip.addEventListener("click", () => {
      checkpoint();
      set(start, null);
    });
    chips.append(chip);
    return [start, chip];
  });
  // The range runs the other way from the number: left is the start of the render, where 1 joins.
  const show = (v, from) => {
    if (from !== range) range.value = String(sigmaToProgress(v));
    if (from !== amount) amount.value = v.toFixed(2);
    range.style.setProperty("--from", String(sigmaToProgress(v)));
    range.style.setProperty("--to", "1");
    for (const [start, chip] of buttons) chip.setAttribute("aria-pressed", String(Math.abs(start - v) < 0.001));
    say.textContent = v >= 1 ? "从第一步起全程生效。"
      : v >= 0.88 ? "底模先确定构图和姿势，然后应用 LoRA。"
        : v >= 0.55 ? "仅在最后几步生效，轻微影响细节。"
          : "只在采样末尾生效，影响很小。";
  };
  const set = (raw, from) => {
    const v = Math.round(Math.min(1, Math.max(0, Number(raw) || 0)) * 100) / 100;
    show(v, from);
    onChange(v);
    save();
  };
  show(value, null);
  range.addEventListener("input", () => set(progressToSigma(Number(range.value)), range));
  range.addEventListener("dblclick", () => set(1, null));
  amount.addEventListener("input", () => { if (amount.value !== "" && amount.validity.valid) set(amount.value, amount); });
  amount.addEventListener("change", () => set(amount.value, null));
  box.append(chips, bar, ends, say);
  return box;
}

// A searchable list in a dialog, for folders that hold hundreds of files. Resolves to the file picked, or null.
// Files the user starred in a picker, kept on this browser under the picker's own key.
function starred(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key) || "[]")); } catch (_) { return new Set(); }
}

function pickFile2(title, files, hint, favoritesKey = null, show = null) {
  const dialog = $("picker");
  const search = $("pickerSearch");
  const list = $("pickerList");
  $("pickerTitle").textContent = title;
  $("pickerHint").textContent = hint;
  search.value = "";
  // A list of something other than files says how each entry reads: its name, where it is from, and the words a search finds it by.
  const nameOf = show?.name || loraName;
  const whereOf = show?.where || ((file) => file.replaceAll("\\", "/").split("/").slice(0, -1).join("/"));
  const textOf = show?.text || ((file) => file);
  search.placeholder = "搜索" + files.length + " " + (files.length === 1 ? show?.noun?.[0] || "文件" : show?.noun?.[1] || "文件");
  let active = 0;
  let shown = [];
  return new Promise((resolve) => {
    const finish = (file) => {
      search.removeEventListener("input", draw);
      search.removeEventListener("keydown", keys);
      dialog.removeEventListener("close", closed);
      $("pickerClose").removeEventListener("click", cancel);
      if (dialog.open) dialog.close();
      resolve(file);
    };
    const cancel = () => finish(null);
    const closed = () => finish(null);
    function draw(event) {
      if (event) active = 0;
      // Every word typed must be somewhere in the name, in any order.
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      shown = files.filter((f) => words.every((w) => textOf(f).toLowerCase().includes(w)));
      const stars = favoritesKey ? starred(favoritesKey) : null;
      // Favourites come first, each group in the order the folder lists them.
      if (stars) shown = [...shown.filter((f) => stars.has(f)), ...shown.filter((f) => !stars.has(f))];
      active = Math.min(active, Math.max(0, shown.length - 1));
      $("pickerCount").textContent = words.length ? shown.length + " of " + files.length : "";
      if (!shown.length) {
        const none = document.createElement("p");
        none.className = "empty";
        none.textContent = "没有匹配项。请缩短搜索词。";
        list.replaceChildren(none);
        return;
      }
      list.replaceChildren(...shown.map((file, index) => {
        const item = document.createElement("button");
        item.className = "picker-item" + (index === active ? " on" : "");
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(index === active));
        item.title = file;
        const name = document.createElement("b");
        name.textContent = nameOf(file);
        item.append(name);
        const folder = whereOf(file);
        if (folder) {
          const where = document.createElement("span");
          where.textContent = folder;
          item.append(where);
        }
        item.addEventListener("click", () => finish(file));
        if (!stars) return item;
        const row = document.createElement("div");
        row.className = "picker-row";
        const star = document.createElement("button");
        star.className = "picker-star";
        star.setAttribute("aria-pressed", String(stars.has(file)));
        star.setAttribute("aria-label", (stars.has(file) ? "移除" : "添加") + nameOf(file) + (stars.has(file) ? " from" : " to") + "收藏");
        star.title = stars.has(file) ? "已收藏，点击取消" : "添加收藏并置顶";
        star.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4.5l2.3 4.7 5.2.8-3.8 3.6.9 5.2-4.6-2.5-4.6 2.5.9-5.2-3.8-3.6 5.2-.8z"/></svg>';
        star.addEventListener("click", () => {
          if (stars.has(file)) stars.delete(file);
          else stars.add(file);
          try { localStorage.setItem(favoritesKey, JSON.stringify([...stars])); } catch (_) {}
          draw();
        });
        row.append(item, star);
        return row;
      }));
      list.children[active]?.scrollIntoView({ block: "nearest" });
    }
    function keys(event) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        active = Math.max(0, Math.min(shown.length - 1, active + (event.key === "ArrowDown" ? 1 : -1)));
        draw();
      } else if (event.key === "Enter" && shown[active]) {
        event.preventDefault();
        finish(shown[active]);
      }
    }
    search.addEventListener("input", draw);
    search.addEventListener("keydown", keys);
    dialog.addEventListener("close", closed);
    $("pickerClose").addEventListener("click", cancel);
    draw();
    dialog.showModal();
    search.focus();
  });
}

const loraName = (file) => file.replaceAll("\\", "/").split("/").pop().replace(/\.(safetensors|ckpt|pt|pth)$/i, "");
const sameFile = (a, b) => a.replaceAll("\\", "/") === b.replaceAll("\\", "/");

// Rows whose timing control is open, so it stays open while the panel is drawn again.
const loraTiming = new Set();

// The project's LoRAs, which every render samples with, or one clip's own, each at its own strength.
// A clip's LoRAs in a few words: their names and strengths, the switched-off ones left out.
function loraSummary(clip) {
  const rows = (clip.loras || []).filter((row) => row && typeof row.file === "string" && row.on !== false);
  if (!rows.length) return (clip.loras || []).length ? "All off" : "None";
  return rows.map((row) => loraName(row.file) + " " + (typeof row.strength === "number" ? row.strength : 1).toFixed(2)).join(", ");
}

function loraSection(clip = null) {
  // A save swaps the project for the server's copy, so the list is found again each time it is changed.
  const owner = () => (clip ? clipOf(clip.id) : state.project) || {};
  const rows = (owner().loras || []).filter((row) => row && typeof row.file === "string");
  const limits = state.realism || { lora_range: [-2, 2], range: [0, 3], limit: 8 };
  const change = (edit) => {
    checkpoint();
    edit();
    save();
    renderInspector();
  };
  const children = [];
  const list = document.createElement("div");
  list.className = "loras";
  if (!clip && state.realism?.installed) {
    const usual = state.realism.strength;
    // It can be switched off like any other LoRA: off is a strength of zero, and finals render without it.
    const on = state.project.realism !== 0;
    const row = document.createElement("div");
    row.className = "lora" + (on ? "" : " off");
    const head = document.createElement("div");
    head.className = "lora-head";
    const name = document.createElement("label");
    name.className = "lora-name";
    name.title = state.realism.file;
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = on;
    box.dataset.key = "Realism on";
    box.addEventListener("change", () => change(() => {
      if (box.checked) delete state.project.realism;
      else state.project.realism = 0;
    }));
    const label = document.createElement("span");
    label.textContent = "写实度";
    name.append(box, label);
    const note = document.createElement("span");
    note.className = "lora-note";
    note.textContent = on ? "仅成片" : "关闭";
    // Extensions, bridges and merges run half of it: the frames they carry on already have it.
    note.title = "应用于成片。续拍、桥接和合并使用一半强度，因为继承的帧已处理过，反复全量处理会累积过强的效果。";
    const reset = document.createElement("button");
    reset.className = "quiet small";
    reset.textContent = "重置";
    reset.title = "恢复为" + usual.toFixed(2);
    reset.hidden = !on || typeof state.project.realism !== "number" || state.project.realism === usual;
    reset.addEventListener("click", () => change(() => delete state.project.realism));
    head.append(name, note, reset);
    row.append(head, strengthSlider("Realism", "成片写实强度", state.project.realism ?? usual, limits.range, usual, (v) => {
      if (v === usual) delete state.project.realism;
      else state.project.realism = v;
      reset.hidden = v === usual || v === 0;
      // Dragging it to zero switches it off, and dragging it up switches it on again.
      box.checked = v !== 0;
      row.classList.toggle("off", v === 0);
      note.textContent = v === 0 ? "关闭" : "仅成片";
    }));
    list.append(row);
  }
  for (const entry of rows) {
    // A save swaps the project for the server's copy, so a control finds its row again when it changes it.
    const live = () => (owner().loras || []).find((r) => r && r.id === entry.id) || {};
    const row = document.createElement("div");
    const on = entry.on !== false;
    const found = state.loras.some((f) => sameFile(f, entry.file));
    row.className = "lora" + (on ? "" : " off");
    const head = document.createElement("div");
    head.className = "lora-head";
    const toggle = document.createElement("label");
    toggle.className = "lora-name";
    toggle.title = entry.file;
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = on;
    box.dataset.key = "LoRA " + entry.id + " on";
    box.addEventListener("change", () => change(() => (live().on = box.checked)));
    const name = document.createElement("span");
    name.textContent = loraName(entry.file);
    toggle.append(box, name);
    head.append(toggle);
    if (!found) {
      const note = document.createElement("span");
      note.className = "lora-note missing";
      note.textContent = "尚未安装";
      note.title = "生成时会跳过此项，直到" + entry.file + "位于 models/loras。";
      head.append(note);
    }
    // When it joins: on every step, or only after the first ones have set the composition.
    // The Start slider shows when a start is set, and the button folds it away or brings it back.
    const start = typeof entry.start_sigma === "number" ? entry.start_sigma : 1;
    const timed = (start < 1) !== loraTiming.has(entry.id);
    const when = document.createElement("button");
    when.className = "quiet small start-toggle";
    when.dataset.key = "LoRA " + entry.id + " timing";
    const startWords = (v) => (v < 1 ? "Starts at " + v.toFixed(2) : "Starts at once");
    const whenText = document.createElement("span");
    whenText.textContent = startWords(start);
    when.append(whenText, icon("chevron"));
    when.title = (timed ? "隐藏" : "设置") + "LoRA 生效时机：可从第一步起全程使用，也可等构图稳定后再加入";
    when.setAttribute("aria-expanded", String(timed));
    when.addEventListener("click", () => {
      if (loraTiming.has(entry.id)) loraTiming.delete(entry.id);
      else loraTiming.add(entry.id);
      renderInspector();
    });
    head.append(when);
    head.append(trashButton("移除" + loraName(entry.file), () => change(() => {
      owner().loras = owner().loras.filter((r) => r !== live());
      if (clip && !owner().loras.length) delete owner().loras;
    })));
    const strength = typeof entry.strength === "number" ? entry.strength : 1;
    row.append(head, strengthSlider("LoRA " + entry.id, loraName(entry.file) + "强度", strength, limits.lora_range, 1, (v) => (live().strength = v)));
    if (timed) {
      row.append(startControl(entry.id, loraName(entry.file), start, (v) => {
        if (v < 1) live().start_sigma = v;
        else delete live().start_sigma;
        whenText.textContent = startWords(v);
      }));
    }
    list.append(row);
  }
  if (list.children.length) children.push(list);
  const free = state.loras.filter((f) => !rows.some((r) => sameFile(r.file, f)) && !(state.realism && sameFile(state.realism.file, f)));
  if (rows.length >= limits.limit) {
    const full = document.createElement("p");
    full.className = "hint";
    full.textContent = (clip ? "一个镜头" : "一个项目") + "最多可用" + limits.limit + "个 LoRA。请先移除一个再添加。";
    children.push(full);
  } else if (free.length) {
    const add = document.createElement("button");
    add.className = "quiet wide";
    add.textContent = "添加 LoRA";
    add.dataset.key = clip ? "Add a LoRA to this clip" : "Add a LoRA";
    add.addEventListener("click", async () => {
      const file = await pickFile2(clip ? "添加 LoRA 到" + clip.name : "添加 LoRA", free,
        "从 models/loras 选择。仅 MiniMax H3 LoRA 会生效，收藏的文件优先显示。", "h3take.loraFavorites");
      if (!file) return;
      change(() => {
        owner().loras = [...(owner().loras || []), { id: "l" + crypto.randomUUID().replaceAll("-", "").slice(0, 8), file, strength: 1, on: true }];
      });
    });
    children.push(add);
  }
  const hint = document.createElement("p");
  hint.className = "hint";
  if (clip) hint.textContent = "这些 LoRA 只应用于当前镜头，在项目 LoRA 之后加载。可为同一个 LoRA 单独设置当前镜头的强度，也可取消勾选让此镜头跳过它。";
  else hint.textContent = state.loras.length
    ? "新生成的草稿和成片都会使用这些 LoRA，限 MiniMax H3 训练的权重。"
    : "将 MiniMax H3 LoRA 放入 models/loras，重新加载页面后即可添加。";
  children.push(hint);
  return clip ? children : section("LoRAs", children, "layers");
}

// Model patches: nodes of any installed pack that take the model and hand it back changed. A project
// lists the ones every render samples with, and each row's controls are drawn from the node's own
// definition, as the server reads it from ComfyUI. The editor does not know what any of them does.
const PATCH_LIMIT = 8;
const patchOf = (node) => state.patches.find((p) => p.node === node) || null;
const inputLabel = (name) => name.replaceAll("_", " ");
// Rows whose controls are folded away or shown against the usual, so they stay that way while the panel is drawn again.
const patchFolds = new Set();

// What a patch changes from its node's defaults, in a few words.
function patchSummary(entry, known) {
  const set = known.controls.filter((c) => Object.hasOwn(entry.inputs || {}, c.name) && entry.inputs[c.name] !== c.default);
  if (!set.length) return known.controls.length ? "Defaults" : "No settings";
  return set.map((c) => inputLabel(c.name) + " " + (typeof entry.inputs[c.name] === "boolean" ? (entry.inputs[c.name] ? "on" : "off") : entry.inputs[c.name])).join(", ");
}

// One input of a patch's node as a control: a number with its range and step, a switch, a menu or text.
function patchControl(entry, control, write) {
  const given = Object.hasOwn(entry.inputs || {}, control.name);
  const value = given ? entry.inputs[control.name] : control.default;
  const wrap = document.createElement("label");
  wrap.className = "patch-control" + (control.kind === "bool" ? " switch" : "");
  const title = document.createElement("span");
  title.textContent = inputLabel(control.name);
  const key = "Patch " + entry.id + " " + control.name;
  let input;
  if (control.kind === "choice") {
    input = document.createElement("select");
    const options = control.options.map(String);
    // A value the node no longer offers stays visible, so it is clear why a render is refused.
    const lost = value !== null && value !== undefined && !options.includes(String(value));
    for (const text of lost ? [String(value), ...options] : options) {
      const option = document.createElement("option");
      option.value = text;
      option.textContent = lost && text === String(value) ? text + "（不可用）" : text;
      option.selected = text === String(value);
      input.append(option);
    }
    input.addEventListener("change", () => {
      const at = options.indexOf(input.value);
      if (at < 0) return;
      checkpoint();
      write(control.options[at]);
    });
  } else if (control.kind === "bool") {
    input = document.createElement("input");
    input.type = "checkbox";
    input.checked = value === true;
    input.addEventListener("change", () => {
      checkpoint();
      write(input.checked);
    });
  } else if (control.kind === "text") {
    input = document.createElement(control.multiline ? "textarea" : "input");
    if (!control.multiline) input.type = "text";
    input.value = typeof value === "string" ? value : String(value ?? "");
    input.spellcheck = false;
    input.addEventListener("input", () => write(input.value));
  } else {
    input = document.createElement("input");
    input.type = "number";
    const whole = control.kind === "int";
    if (typeof control.min === "number") input.min = control.min;
    if (typeof control.max === "number") input.max = control.max;
    input.step = typeof control.step === "number" && control.step > 0 ? control.step : whole ? 1 : "any";
    input.value = typeof value === "number" ? value : "";
    const limits = [typeof control.min === "number" ? "from " + control.min : "", typeof control.max === "number" ? "to " + control.max : ""].filter(Boolean).join(" ");
    if (limits) input.placeholder = limits;
    const fits = (v) => Number.isFinite(v) && (!whole || Number.isInteger(v))
      && (typeof control.min !== "number" || v >= control.min) && (typeof control.max !== "number" || v <= control.max);
    // A number is saved once it is one the node takes. The node's step is for the arrows, not a rule.
    input.addEventListener("input", () => {
      if (input.value !== "" && fits(Number(input.value))) write(Number(input.value));
    });
    input.addEventListener("change", () => {
      let v = Number(input.value);
      if (input.value === "" || !Number.isFinite(v)) v = typeof control.default === "number" ? control.default : 0;
      if (whole) v = Math.round(v);
      if (typeof control.min === "number") v = Math.max(control.min, v);
      if (typeof control.max === "number") v = Math.min(control.max, v);
      input.value = v;
      write(v);
    });
  }
  input.dataset.key = key;
  if (control.kind !== "choice" && control.kind !== "bool") input.addEventListener("focus", () => checkpoint(), { once: true });
  const tip = [control.tooltip || "", control.kind === "int" || control.kind === "float"
    ? [typeof control.min === "number" ? "From " + control.min : "", typeof control.max === "number" ? "to " + control.max : ""].filter(Boolean).join(" ") : "",
  "Usual: " + (control.default === "" ? "empty" : typeof control.default === "boolean" ? (control.default ? "on" : "off") : control.default)]
    .filter(Boolean).map((part) => part.replace(/[.\s]+$/, "")).join(". ") + ".";
  wrap.title = tip;
  if (control.kind === "bool") wrap.append(input, title);
  else wrap.append(title, input);
  const parts = [wrap];
  if (control.tooltip) {
    // The node's own words for the input, shown with the other explanations.
    const hint = document.createElement("p");
    hint.className = "hint help patch-hint";
    hint.textContent = control.tooltip;
    parts.push(hint);
  }
  return parts;
}

function patchSection() {
  // A save swaps the project for the server's copy, so the list is found again each time it is changed.
  const rows = (state.project.patches || []).filter((row) => row && typeof row.node === "string" && typeof row.id === "string");
  if (!rows.length && !state.patches.length) return null;
  // Unlike a pointer, a keyboard must find its button again after the panel is drawn anew.
  const change = (edit) => {
    const focus = rememberFocus();
    checkpoint();
    edit();
    save();
    renderInspector();
    restoreFocus(focus);
  };
  const list = document.createElement("div");
  list.className = "loras patches";
  rows.forEach((entry, index) => {
    const live = () => (state.project.patches || []).find((r) => r && r.id === entry.id) || {};
    const known = patchOf(entry.node);
    const on = entry.on !== false;
    const title = known?.title || entry.node;
    const row = document.createElement("div");
    row.className = "lora patch" + (on && known ? "" : " off");
    const head = document.createElement("div");
    head.className = "lora-head";
    const toggle = document.createElement("label");
    toggle.className = "lora-name";
    toggle.title = known ? [title, known.pack, known.category, known.about].filter(Boolean).join("\n") : entry.node;
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = on;
    box.dataset.key = "Patch " + entry.id + " on";
    box.addEventListener("change", () => change(() => (live().on = box.checked)));
    const name = document.createElement("span");
    name.textContent = title;
    toggle.append(box, name);
    head.append(toggle);
    if (!known) {
      const note = document.createElement("span");
      note.className = "lora-note missing";
      note.textContent = "尚未安装";
      note.title = "生成会先跳过它，直到包含该节点的插件已安装：" + entry.node + "。";
      head.append(note);
    }
    // The order matters to some patches: each one gets the model as the one above left it.
    const move = (by) => {
      change(() => {
        const all = state.project.patches;
        const from = all.indexOf(live());
        const to = all.indexOf((state.project.patches || []).find((r) => r && r.id === rows[index + by]?.id));
        if (from < 0 || to < 0) return;
        all.splice(to, 0, all.splice(from, 1)[0]);
      });
      // At the top or the bottom its own button is spent, and the other one takes the focus.
      const mine = (way) => $("inspector").querySelector('[data-key="' + CSS.escape("Patch " + entry.id + " " + way) + '"]');
      const same = mine(by < 0 ? "up" : "down");
      (same && !same.disabled ? same : mine(by < 0 ? "down" : "up"))?.focus();
    };
    const up = iconButton("up", "移动" + title + "向上", () => move(-1));
    up.dataset.key = "Patch " + entry.id + " up";
    up.disabled = index === 0;
    const down = iconButton("chevron", "移动" + title + "向下", () => move(1));
    down.dataset.key = "Patch " + entry.id + " down";
    down.disabled = index === rows.length - 1;
    if (rows.length > 1) head.append(up, down);
    head.append(trashButton("移除" + title, () => change(() => {
      state.project.patches = state.project.patches.filter((r) => r !== live());
      if (!state.project.patches.length) delete state.project.patches;
    })));
    row.append(head);
    if (known?.about) {
      // What the node says about itself, shown with the other explanations.
      const about = document.createElement("p");
      about.className = "hint help patch-about";
      about.textContent = known.about;
      row.append(about);
    }
    if (known) {
      const stale = Object.keys(entry.inputs || {}).filter((n) => !known.controls.some((c) => c.name === n));
      if (stale.length) {
        const lost = document.createElement("div");
        lost.className = "patch-lost";
        const words = document.createElement("span");
        words.textContent = "该节点已不再接收" + stale.join(", ") + ". Renders are refused until " + (stale.length === 1 ? "it is" : "they are") + "，已移除。";
        const drop = document.createElement("button");
        drop.className = "quiet small";
        drop.textContent = "移除";
        drop.dataset.key = "Patch " + entry.id + " drop";
        drop.addEventListener("click", () => change(() => {
          for (const n of stale) delete live().inputs[n];
        }));
        lost.append(words, drop);
        row.append(lost);
      }
      if (known.controls.length) {
        // A patch with something set shows its controls. The button folds them away or brings them back.
        const open = (Object.keys(entry.inputs || {}).length > 0) !== patchFolds.has(entry.id);
        const fold = document.createElement("button");
        fold.className = "quiet small start-toggle patch-fold";
        fold.dataset.key = "Patch " + entry.id + " settings";
        const says = document.createElement("span");
        says.textContent = patchSummary(entry, known);
        fold.append(says, icon("chevron"));
        fold.title = (open ? "隐藏" : "显示") + "的设置 · " + title;
        fold.setAttribute("aria-expanded", String(open));
        fold.addEventListener("click", () => {
          const focus = rememberFocus();
          if (patchFolds.has(entry.id)) patchFolds.delete(entry.id);
          else patchFolds.add(entry.id);
          renderInspector();
          restoreFocus(focus);
        });
        const line = document.createElement("div");
        line.className = "patch-line";
        line.append(fold);
        const changed = known.controls.some((c) => Object.hasOwn(entry.inputs || {}, c.name));
        if (changed) {
          const reset = document.createElement("button");
          reset.className = "quiet small";
          reset.textContent = "重置";
          reset.title = "恢复节点默认设置";
          reset.dataset.key = "Patch " + entry.id + " reset";
          reset.addEventListener("click", () => change(() => {
            // The row stays folded or open as it is: with nothing set, the usual is the other way round.
            if (open) patchFolds.add(entry.id);
            else patchFolds.delete(entry.id);
            live().inputs = {};
          }));
          line.append(reset);
        }
        row.append(line);
        if (open) {
          const controls = document.createElement("div");
          controls.className = "patch-controls";
          for (const control of known.controls) {
            controls.append(...patchControl(entry, control, (v) => {
              // Typing saves without drawing the panel again, so the caret stays. The project names only what it changes.
              const mine = live();
              const was = Object.keys(mine.inputs || {}).length > 0;
              mine.inputs = { ...(mine.inputs || {}) };
              if (v === control.default) delete mine.inputs[control.name];
              else mine.inputs[control.name] = v;
              // The row keeps its controls open whether or not anything is still set.
              if ((Object.keys(mine.inputs).length > 0) !== was) {
                if (patchFolds.has(entry.id)) patchFolds.delete(entry.id);
                else patchFolds.add(entry.id);
              }
              says.textContent = patchSummary(mine, known);
              save();
            }));
          }
          row.append(controls);
        }
      }
    }
    list.append(row);
  });
  const children = [];
  if (list.children.length) children.push(list);
  if (rows.length >= PATCH_LIMIT) {
    const full = document.createElement("p");
    full.className = "hint";
    full.textContent = "一个项目最多使用" + PATCH_LIMIT + "个模型补丁。请先移除一个再添加。";
    children.push(full);
  } else if (state.patches.length) {
    const add = document.createElement("button");
    add.className = "quiet wide";
    add.textContent = "添加补丁";
    add.dataset.key = "Add a patch";
    add.addEventListener("click", async () => {
      const node = await pickFile2("添加模型补丁", state.patches.map((p) => p.node),
        "从已安装的插件中选择接收模型和普通参数、且返回模型的节点。MiniMax H3 和注意力相关节点优先显示，常用节点可收藏。",
        "h3take.patchFavorites", {
          name: (id) => patchOf(id)?.title || id,
          where: (id) => patchOf(id)?.pack || "",
          text: (id) => [id, patchOf(id)?.title, patchOf(id)?.pack, patchOf(id)?.category].join(" "),
          noun: ["node", "nodes"],
        });
      if (!node) return;
      checkpoint();
      state.project.patches = [...(state.project.patches || []), { id: "p" + crypto.randomUUID().replaceAll("-", "").slice(0, 8), node, inputs: {}, on: true }];
      save();
      renderInspector();
      $("inspector").querySelector('[data-key="Add a patch"]')?.focus();
    });
    children.push(add);
  }
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = "后续生成会在 LoRA 后按此顺序应用模型补丁。可分别在开启和关闭补丁时生成同一镜头，对比耗时与画面。";
  children.push(hint);
  const active = rows.filter((r) => r.on !== false && patchOf(r.node)).length;
  return disclosure("模型补丁", rows.length > 0, rows.length ? active + "已启用" : "", children, "patch");
}

const HYBRID_RECIPES = [
  { id: "light", title: "轻度保留身份", meta: "45–49 · AdaLN", blocks: "45-49", scope: "adaln", about: "Keeps FL2VA visual sharpness while pulling late-block reference conditioning from REF2VA." },
  { id: "balanced", title: "均衡", meta: "35–49 · AdaLN", blocks: "35-49", scope: "adaln", about: "Stronger reference adherence across the last 15 blocks' AdaLN layers." },
  { id: "strong", title: "强化身份", meta: "25–49 · AdaLN", blocks: "25-49", scope: "adaln", about: "Second-half AdaLN swap for tougher face and subject preservation." },
  { id: "full_late", title: "完整替换后段模型块", meta: "45–49 · All", blocks: "45-49", scope: "all", about: "Swaps attention, MLP, and AdaLN weights in the final 5 blocks." },
];
const hybridCheckCache = new Map();

function parseBlockSpec(spec, total = 50) {
  const set = new Set();
  const raw = String(spec || "").trim().toLowerCase();
  if (!raw) return set;
  if (raw === "all") { for (let i = 0; i < total; i++) set.add(i); return set; }
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (!token) continue;
    if (token.includes("-")) {
      const [a, b] = token.split("-").map((s) => Number(s.trim()));
      if (Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b < total && a <= b) {
        for (let i = a; i <= b; i++) set.add(i);
      }
    } else {
      const n = Number(token);
      if (Number.isInteger(n) && n >= 0 && n < total) set.add(n);
    }
  }
  return set;
}

function formatBlockSet(set) {
  const nums = [...set].sort((a, b) => a - b);
  if (!nums.length) return "";
  const ranges = [];
  let start = nums[0], end = nums[0];
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] === end + 1) end = nums[i];
    else { ranges.push(start === end ? String(start) : `${start}-${end}`); start = end = nums[i]; }
  }
  ranges.push(start === end ? String(start) : `${start}-${end}`);
  return ranges.join(", ");
}

function hybridSection() {
  const safetensors = (state.checkpoints || []).filter((f) => String(f).toLowerCase().endsWith(".safetensors"));
  const h3Models = safetensors.filter((f) => /h3|fl2v|ref2v/i.test(f) && !/hyperflow/i.test(f));
  const otherModels = safetensors.filter((f) => !h3Models.includes(f));
  const pool = h3Models.length >= 2 ? h3Models : safetensors;
  const current = state.project.hybrid && typeof state.project.hybrid === "object" ? state.project.hybrid : null;
  if (safetensors.length < 2 && !current) return null;

  const defaultBase = pool.find((f) => /fl2v/i.test(f)) || pool[0] || "";
  const siblingOverlay = defaultBase
    ? pool.find((f) => f !== defaultBase && sameFile(f, defaultBase.replace(/fl2va/i, "ref2va").replace(/fl2v/i, "ref2v")))
    : null;
  const defaultOverlay = siblingOverlay || pool.find((f) => f !== defaultBase && /ref2v/i.test(f)) || pool.find((f) => f !== defaultBase) || defaultBase;

  const hyb = {
    on: Boolean(current?.on),
    base: current?.base || defaultBase,
    overlay: current?.overlay || defaultOverlay,
    blocks: current?.blocks || "45-49",
    scope: current?.scope || "adaln",
    checkpoint: current?.checkpoint || "ref2va",
    weight_dtype: current?.weight_dtype || "default",
  };

  const commit = (patch) => {
    const focus = rememberFocus();
    checkpoint();
    const next = { ...hyb, ...patch };
    if (next.on && (!next.base || !next.overlay || next.base === next.overlay)) {
      toast("请为底模和叠加模型分别选择不同的 .safetensors 文件。", true);
      return;
    }
    state.project.hybrid = next;
    save();
    renderInspector();
    restoreFocus(focus);
  };

  const wrap = document.createElement("div");
  wrap.className = "hybrid-grid";

  const toggle = document.createElement("label");
  toggle.className = "check hybrid-toggle";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = hyb.on;
  box.addEventListener("change", () => commit({ on: box.checked }));
  toggle.append(box, "Swap transformer blocks on load (fl2va + ref2va)");
  wrap.append(toggle);

  const body = document.createElement("div");
  body.className = "hybrid-body" + (hyb.on ? "" : " off");

  const modelPicker = (labelText, key, value) => {
    const pick = document.createElement("label");
    pick.className = "choice";
    const span = document.createElement("span");
    span.textContent = labelText;
    const select = document.createElement("select");
    if (value && !safetensors.some((f) => sameFile(f, value))) {
      select.append(new Option(value + "（未安装）", value));
    }
    if (h3Models.length) {
      const grpH3 = document.createElement("optgroup");
      grpH3.label = "MiniMax H3";
      for (const f of h3Models) grpH3.append(new Option(f, f));
      select.append(grpH3);
      if (otherModels.length) {
        const grpOther = document.createElement("optgroup");
        grpOther.label = "其他扩散模型";
        for (const f of otherModels) grpOther.append(new Option(f, f));
        select.append(grpOther);
      }
    } else {
      for (const f of safetensors) select.append(new Option(f, f));
    }
    select.value = value;
    select.addEventListener("change", () => commit({ [key]: select.value }));
    pick.append(span, select);
    return pick;
  };

  body.append(
    modelPicker("Base model (usually fl2va)", "base", hyb.base),
    modelPicker("Overlay model (usually ref2va)", "overlay", hyb.overlay),
  );

  // One-click recipes
  const recipeWrap = document.createElement("div");
  recipeWrap.className = "hybrid-group";
  const recipeLabel = document.createElement("span");
  recipeLabel.className = "hybrid-label";
  recipeLabel.textContent = "预设";
  const recipeGrid = document.createElement("div");
  recipeGrid.className = "hybrid-recipes";
  const activeSet = parseBlockSpec(hyb.blocks);
  const canonicalBlocks = formatBlockSet(activeSet);
  for (const recipe of HYBRID_RECIPES) {
    const btn = document.createElement("button");
    btn.type = "button";
    const isMatch = canonicalBlocks === recipe.blocks && hyb.scope === recipe.scope;
    btn.className = "hybrid-recipe" + (isMatch ? " on" : "");
    btn.setAttribute("aria-pressed", String(isMatch));
    btn.title = recipe.about;
    const strong = document.createElement("strong");
    strong.textContent = recipe.title;
    const small = document.createElement("small");
    small.textContent = recipe.meta;
    btn.append(strong, small);
    btn.addEventListener("click", () => commit({ blocks: recipe.blocks, scope: recipe.scope }));
    recipeGrid.append(btn);
  }
  recipeWrap.append(recipeLabel, recipeGrid);
  body.append(recipeWrap);

  // Visual 50-block interactive map (click or drag to paint blocks 0-49)
  const mapWrap = document.createElement("div");
  mapWrap.className = "hybrid-map-wrap";

  const mapHead = document.createElement("div");
  mapHead.className = "hybrid-map-head";
  const legend = document.createElement("span");
  legend.className = "hybrid-map-legend";
  legend.innerHTML = '<span><i class="hybrid-dot base"></i>Base</span><span><i class="hybrid-dot swap"></i>Overlay</span>';
  const countEl = document.createElement("span");
  countEl.className = "hybrid-map-count";
  countEl.textContent = `${activeSet.size} / 50 个块`;
  mapHead.append(legend, countEl);

  const mapEl = document.createElement("div");
  mapEl.className = "hybrid-map";
  mapEl.title = "点击或拖过 0–49 号块，切换该块是否来自叠加模型";
  let dragMode = null;
  const draftSet = new Set(activeSet);
  const cells = [];
  for (let i = 0; i < 50; i++) {
    const cell = document.createElement("div");
    cell.className = "hybrid-cell" + (draftSet.has(i) ? " on" : "");
    cell.dataset.block = String(i);
    cell.title = `模型块 ${i} (${draftSet.has(i) ? "overlay" : "base"})`;
    const applyCell = (mode) => {
      if (mode) draftSet.add(i);
      else draftSet.delete(i);
      cell.classList.toggle("on", mode);
      cell.title = `模型块 ${i} (${mode ? "overlay" : "base"})`;
      countEl.textContent = `${draftSet.size} / 50 个块`;
    };
    cell.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      dragMode = !draftSet.has(i);
      applyCell(dragMode);
    });
    cell.addEventListener("pointerenter", () => {
      if (dragMode !== null) applyCell(dragMode);
    });
    cells.push(cell);
    mapEl.append(cell);
  }
  const finishDrag = () => {
    if (dragMode === null) return;
    dragMode = null;
    if (!draftSet.size) {
      toast("请至少选择一个需要替换的模型块，或关闭上方开关。", true);
      renderInspector();
      return;
    }
    const nextSpec = formatBlockSet(draftSet);
    if (nextSpec !== hyb.blocks) commit({ blocks: nextSpec });
  };
  mapEl.addEventListener("pointerup", finishDrag);
  mapEl.addEventListener("pointerleave", finishDrag);

  const ticks = document.createElement("div");
  ticks.className = "hybrid-ticks";
  ["0", "10", "20", "30", "40", "49"].forEach((t) => {
    const s = document.createElement("span");
    s.textContent = t;
    ticks.append(s);
  });
  mapWrap.append(mapHead, mapEl, ticks);
  body.append(mapWrap);

  // Range + Scope row
  const rowMain = document.createElement("div");
  rowMain.className = "hybrid-row-2";

  const blocksField = document.createElement("label");
  blocksField.className = "field";
  const blocksLabel = document.createElement("span");
  blocksLabel.textContent = "模型块范围";
  const blocksInput = document.createElement("input");
  blocksInput.type = "text";
  blocksInput.value = hyb.blocks;
  blocksInput.placeholder = "45-49 or 0-10, 45-49";
  blocksInput.addEventListener("change", () => {
    const val = blocksInput.value.trim();
    if (!val) { blocksInput.value = hyb.blocks; return; }
    commit({ blocks: val });
  });
  blocksField.append(blocksLabel, blocksInput);

  const scopeField = document.createElement("label");
  scopeField.className = "choice";
  const scopeLabel = document.createElement("span");
  scopeLabel.textContent = "张量范围";
  const scopeSelect = document.createElement("select");
  [
    ["adaln", "AdaLN (adaln)"],
    ["all", "All block tensors"],
    ["attn", "Attention (attn)"],
    ["mlp", "MLP / FFN (mlp)"],
    ["attn_mlp", "Attention + MLP"],
  ].forEach(([val, text]) => scopeSelect.append(new Option(text, val)));
  scopeSelect.value = hyb.scope;
  scopeSelect.addEventListener("change", () => commit({ scope: scopeSelect.value }));
  scopeField.append(scopeLabel, scopeSelect);

  rowMain.append(blocksField, scopeField);
  body.append(rowMain);

  // Live pre-flight compatibility check (reads safetensors headers only, zero weight RAM)
  const statusEl = document.createElement("div");
  statusEl.className = "hybrid-status";
  statusEl.setAttribute("role", "status");
  const cacheKey = `${hyb.base}|${hyb.overlay}|${hyb.blocks}|${hyb.scope}`;
  const showStatus = (res) => {
    if (!res) {
      statusEl.className = "hybrid-status";
      statusEl.textContent = "正在检查 safetensors 文件头…";
      return;
    }
    if (res.ok) {
      const totalBlocks = res.base_blocks || 50;
      cells.forEach((cell, idx) => cell.classList.toggle("out", idx >= totalBlocks));
      const matchedCount = [...draftSet].filter((idx) => idx < totalBlocks).length;
      countEl.textContent = `${matchedCount} / ${totalBlocks}个块`;
      statusEl.className = "hybrid-status ok";
      statusEl.textContent = `已就绪 · ${res.swaps}个张量（${res.families}类，分布在${res.blocks_count}个块：${res.blocks})`
        + (res.skipped_count ? ` · ${res.skipped_count}项不兼容，已跳过` : "");
    } else {
      cells.forEach((cell) => cell.classList.remove("out"));
      statusEl.className = "hybrid-status err";
      statusEl.textContent = res.error || "模型权重不兼容";
    }
  };
  if (hyb.base && hyb.overlay) {
    if (hybridCheckCache.has(cacheKey)) {
      showStatus(hybridCheckCache.get(cacheKey));
    } else {
      showStatus(null);
      postJson("/hybrid/check", { base: hyb.base, overlay: hyb.overlay, blocks: hyb.blocks, scope: hyb.scope })
        .then((res) => {
          hybridCheckCache.set(cacheKey, res);
          if (statusEl.isConnected) showStatus(res);
        })
        .catch((err) => {
          if (statusEl.isConnected) showStatus({ ok: false, error: err.message });
        });
    }
    body.append(statusEl);
  }

  // Secondary options row (Conditioning + Weight dtype)
  const rowAdv = document.createElement("div");
  rowAdv.className = "hybrid-row-2";

  const modeField = document.createElement("label");
  modeField.className = "choice";
  const modeLabel = document.createElement("span");
  modeLabel.textContent = "条件输入";
  const modeSelect = document.createElement("select");
  [["ref2va", "ref2va（多参考）"], ["fl2va", "fl2va（纯提示词）"]].forEach(([val, text]) => modeSelect.append(new Option(text, val)));
  modeSelect.value = hyb.checkpoint;
  modeSelect.addEventListener("change", () => commit({ checkpoint: modeSelect.value }));
  modeField.append(modeLabel, modeSelect);

  const dtypeField = document.createElement("label");
  dtypeField.className = "choice";
  const dtypeLabel = document.createElement("span");
  dtypeLabel.textContent = "权重数据类型";
  const dtypeSelect = document.createElement("select");
  [
    ["default", "默认"],
    ["fp8_e4m3fn", "fp8_e4m3fn"],
    ["fp8_e4m3fn_fast", "fp8_e4m3fn_fast"],
    ["fp8_e5m2", "fp8_e5m2"],
  ].forEach(([val, text]) => dtypeSelect.append(new Option(text, val)));
  dtypeSelect.value = hyb.weight_dtype;
  dtypeSelect.addEventListener("change", () => commit({ weight_dtype: dtypeSelect.value }));
  dtypeField.append(dtypeLabel, dtypeSelect);

  rowAdv.append(modeField, dtypeField);
  body.append(rowAdv);

  wrap.append(body);

  const hint = document.createElement("p");
  hint.className = "hint hybrid-hint";
  hint.textContent = "载入时，用叠加文件中选定块的张量替换底模，保留量化缩放系数。合并仅在内存中进行。";
  wrap.append(hint);

  const badge = hyb.on ? "已开启 · " + hyb.blocks + " (" + hyb.scope + ")" : "";
  return disclosure("混合模型块替换", hyb.on, badge, [wrap], "hybrid");
}

function formatOptions(select, current) {
  const labels = { "16:9": "横屏 16:9", "9:16": "竖屏 9:16", "1:1": "方形 1:1" };
  const presets = [...(state.formatPresets || Object.keys(labels))];
  if (!presets.includes(current)) presets.push(current);
  select.replaceChildren(...presets.map((format) => new Option(labels[format] || format, format)),
    new Option("自定义画幅…", "custom"));
  select.value = current;
}

async function fetchSize(format, target = {}) {
  const query = new URLSearchParams({ format, ...target });
  const result = await api("/sizes?" + query);
  (state.sizes ||= {})[result.format] = result.choices;
  return result;
}

const loadingFormats = new Set();
async function ensureFormatChoices(project) {
  const format = project.format || "16:9";
  if (state.sizes?.[format] || loadingFormats.has(format)) return;
  loadingFormats.add(format);
  try {
    await fetchSize(format);
    if (state.project?.format === format) renderAll();
  } catch (error) { toast(error.message, true); }
  finally { loadingFormats.delete(format); }
}

function renderScene(panel, selected = false) {
  const managed = managedWorkflowMode();
  const head = document.createElement("div");
  head.className = "inspector-head";
  const title = document.createElement("h2");
  title.textContent = "项目";
  // What the project holds, in one line at the top, where it used to be a section at the bottom.
  const rendered = state.project.clips.filter((c) => c.takes.length).length;
  const clips = state.project.clips.length;
  const cast = (state.project.cast || []).length;
  const line = document.createElement("p");
  line.className = "status";
  line.textContent = [
    timecode(sceneEnd()),
    clips + " 个镜头",
    clips ? "已生成 " + rendered + "/" + clips : "",
    cast ? cast + " 个角色" : "",
  ].filter(Boolean).join(", ");
  const about = document.createElement("p");
  about.className = "status";
  about.textContent = selected ? "设置应用于此项目的所有镜头。" : "选中镜头即可编辑。按 ? 查看快捷键。";
  head.append(title, line, about);
  const shape = document.createElement("label");
  shape.className = "choice";
  const shapeTitle = document.createElement("span");
  shapeTitle.textContent = "画幅";
  const shapes = document.createElement("select");
  shapes.dataset.key = "Format";
  formatOptions(shapes, state.project.format || "16:9");
  shapes.addEventListener("change", async () => {
    let format = shapes.value;
    if (format === "custom") {
      const folder = state.folder;
      shapes.value = state.project.format || "16:9";
      const text = await ask({ title: "自定义画幅", label: "宽 : 高", value: shapes.value,
        note: "输入宽高比，例如 5:4。", confirm: "设置画幅" });
      if (!text) return;
      try { format = (await fetchSize(text)).format; } catch (error) { toast(error.message, true); return; }
      if (state.folder !== folder) return;
    }
    checkpoint();
    state.project.format = format;
    save();
    renderAll();
  });
  shape.append(shapeTitle, shapes);
  const formatHint = document.createElement("p");
  formatHint.className = "hint";
  formatHint.textContent = "新生成和导入的素材默认使用此画幅。导出以剪辑中最宽版本的尺寸为准。";
  const model = document.createElement("label");
  model.className = "choice";
  const modelTitle = document.createElement("span");
  modelTitle.textContent = "模型";
  const models = document.createElement("select");
  models.dataset.key = "Model";
  // A project that names no model renders with the first one installed, as the server does.
  const current = projectProfile()?.id || "";
  for (const profile of menuProfiles()) {
    const option = document.createElement("option");
    option.value = profile.id;
    option.textContent = profile.available ? profile.title : profile.title + "（未安装）";
    option.disabled = !profile.available && profile.id !== current;
    option.selected = profile.id === current;
    models.append(option);
  }
  const modelHint = document.createElement("p");
  modelHint.className = "hint";
  const describeModel = () => {
    const profile = profileOf(models.value);
    if (!profile) modelHint.textContent = "";
    else if (profile.available) modelHint.textContent = [profile.hint + "。后续生成将使用此模型。", ...state.finals, ...state.encoders.missing].join(" ");
    else modelHint.textContent = "尚未安装，需要" + profile.missing.join("、") + ".";
  };
  describeModel();
  models.addEventListener("change", () => {
    checkpoint();
    adoptPreset(models.value);
    state.project.profile = models.value;
    describeModel();
    save();
    // The panel also lists the project's checkpoints and which one is in use.
    renderInspector();
  });
  model.append(modelTitle, models);
  // Every model, with its settings, and the user's own checkpoints, live in one dialog.
  if (!managed) {
    const manageModels = document.createElement("button");
    manageModels.type = "button";
    manageModels.className = "label-action";
    manageModels.textContent = "模型与参数";
    manageModels.dataset.key = "Models";
    manageModels.addEventListener("click", (event) => {
      event.preventDefault();
      openModels(null);
    });
    modelTitle.classList.add("label-row");
    modelTitle.append(manageModels);
  }
  // Format and language side by side: the two things a project is made in.
  const made = document.createElement("div");
  made.className = "pair";
  made.append(shape, field("对白语言", state.project.language || "", (v) => {
    if (v.trim()) state.project.language = v.trim();
    else delete state.project.language;
  }, { placeholder: "英语" }));
  // Text encoder (including Universal Conditioner when installed) sits right in the Model section;
  // Video VAE and full model file overrides stay reachable in the Models dialog.
  const textEncoders = !managed && state.profiles.length ? textEncoderControl({ showHint: true }) : [];
  const files = !managed && state.profiles.length && encoderChoices().length ? [settingRow("settings", "模型文件", modelFilesSummary(), () => {
    openModels(null);
    $("modelsBody").querySelector(".model-files")?.scrollIntoView({ block: "start" });
  })] : [];
  panel.replaceChildren(
    head,
    section("风格", lookFields(), "look"),
    section("画幅", [made, formatHint, ...sizeChoices()], "format"),
    ...(managed ? [section("生成工作流", [Object.assign(document.createElement("p"), {
      className: "hint",
      textContent: managedProfile()?.available ? "二采 MiniMax H3 · 支持人物参考图、参考音色和首尾帧。" : "二采 MiniMax H3 工作流暂不可用。",
    })], "model")] : state.profiles.length ? [section("模型", [model, modelHint, ...textEncoders, ...setupButton(), ...files], "model")] : []),
    ...(managed ? [] : [loraSection(), patchSection(), hybridSection()]).filter(Boolean),
    ...[writingSection(), notesSection()].filter(Boolean),
  );
}

function lookFields() {
  const row = document.createElement("div");
  row.className = "look-library";
  const label = document.createElement("label");
  label.className = "choice";
  const title = document.createElement("span");
  title.textContent = "风格库";
  const pick = document.createElement("select");
  pick.setAttribute("aria-label", "风格库");
  pick.dataset.key = "lookLibrary";
  pick.append(new Option("选择风格…", ""));
  const matched = state.looks.find((look) => look.style === state.project.style);
  for (const builtin of [false, true]) {
    const group = document.createElement("optgroup");
    group.label = builtin ? "内置风格" : "我的风格";
    for (const look of state.looks.filter((look) => Boolean(look.builtin) === builtin)) group.append(new Option(look.name, look.id));
    if (group.children.length) pick.append(group);
  }
  pick.value = matched?.id || state.lookSelection || "";
  pick.addEventListener("change", () => {
    const look = state.looks.find((look) => look.id === pick.value);
    if (!look) { state.lookSelection = null; return; }
    checkpoint();
    state.lookSelection = look.id;
    state.project.style = look.style;
    save();
    renderInspector();
  });
  label.append(title, pick);
  const saveLook = document.createElement("button");
  saveLook.className = "quiet";
  saveLook.textContent = "保存风格";
  saveLook.title = "保存此风格，供所有项目使用";
  saveLook.addEventListener("click", saveCurrentLook);
  row.append(label, saveLook);
  const selected = state.looks.find((look) => look.id === pick.value);
  if (selected && !selected.builtin) {
    const remove = document.createElement("button");
    remove.className = "label-action";
    remove.textContent = "移除已保存的风格";
    remove.addEventListener("click", async () => {
      const yes = await ask({ title: "移除" + selected.name + "?", confirm: "Remove look", danger: true,
        note: "Projects keep the style they already use. This removes only the saved look from your library." });
      if (!yes) return;
      try {
        state.looks = (await api("/looks/" + encodeURIComponent(selected.id), { method: "DELETE" })).looks;
        state.lookSelection = null;
        renderInspector();
      } catch (error) { toast(error.message, true); }
    });
    row.append(remove);
  }
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = "已保存的风格可供此 ComfyUI 中的所有项目使用。选择后可在下方编辑风格描述。";
  return [row, field(managedWorkflowMode() ? "所有镜头的风格（选填）" : "所有镜头的风格", state.project.style, (v) => (state.project.style = v), { area: true }), hint];
}

async function saveCurrentLook() {
  const style = state.project.style;
  if (!style?.trim()) return toast("请先填写风格描述。", true);
  const selected = state.looks.find((look) => look.id === state.lookSelection && !look.builtin);
  const name = await ask({ title: "保存风格", value: selected?.name || "", confirm: "Save look",
    note: selected ? "Keep the name to update this saved look, or give it a new name to save a copy." : "Give this style a name. It will be available in every project on this ComfyUI." });
  if (name === null) return;
  try {
    const id = selected && name.trim().toLowerCase() === selected.name.toLowerCase() ? selected.id : undefined;
    const result = await postJson("/looks", { name, style, id });
    state.looks = result.looks;
    state.lookSelection = result.look.id;
    renderInspector();
    toast("已保存" + result.look.name + "到风格库。");
  } catch (error) { toast(error.message, true); }
}

// The model files a project renders with, in a few words: automatic, or the ones it names.
function modelFilesSummary() {
  const chosen = state.project.models || {};
  const named = [
    chosen.conditioner ? "Server: " + fileName(chosen.conditioner) : "",
    !chosen.conditioner && chosen.clip ? fileName(chosen.clip) : "",
    !chosen.conditioner && chosen.projection ? fileName(chosen.projection) : "",
    chosen.vae ? fileName(chosen.vae) : "",
  ].filter(Boolean);
  return named.length ? named.join(", ") : "Automatic";
}

// The sizes drafts and finals render at. The first of each list is the usual one, and a project
// names a size only when it picks another.
function sizeChoices() {
  const table = state.sizes?.[state.project.format || "16:9"];
  if (!table) return [];
  const names = { small: "小", medium: "中", large: "大", full: "全尺寸", sharp: "锐化" };
  // A sharp final goes through RelayVSR, so it is on offer only where that is installed.
  const managed = managedWorkflowMode();
  const relay = !managed && (state.upscalers || []).find((row) => row.id === "relayvsr");
  // A size of the project's own is written "1024x576": what the server takes, checked the same way.
  const own = table.own;
  const ownSize = (name) => {
    const found = own && typeof name === "string" ? /^(\d+)x(\d+)$/.exec(name) : null;
    if (!found) return null;
    const sides = [Number(found[1]), Number(found[2])];
    return sides.every((side) => side >= own.min && side <= own.max && side % own.step === 0) ? sides : null;
  };
  const choice = (quality, title) => {
    const label = document.createElement("div");
    label.className = "choice";
    const name = document.createElement("span");
    name.textContent = title;
    const select = document.createElement("select");
    select.dataset.key = title;
    select.setAttribute("aria-label", title);
    const rows = managed ? table[quality].filter((row) => !["full", "sharp"].includes(row.id)) : table[quality];
    const usual = rows[0].id;
    const mine = ownSize(state.project.sizes?.[quality]);
    const current = mine ? "own" : rows.some((row) => row.id === state.project.sizes?.[quality]) ? state.project.sizes[quality] : usual;
    for (const row of rows) {
      const option = document.createElement("option");
      option.value = row.id;
      option.textContent = names[row.id] + ", " + row.out[0] + " × " + row.out[1];
      option.selected = row.id === current;
      if (row.id === "sharp" && relay && !relay.installed) {
        option.disabled = row.id !== current;
        option.textContent += "（需要 RelayVSR）";
      }
      select.append(option);
    }
    const ownOption = document.createElement("option");
    if (own) {
      ownOption.value = "own";
      // The boxes under the menu show the numbers: the menu is too narrow for both.
      ownOption.textContent = "自定义尺寸";
      ownOption.selected = !!mine;
      select.append(ownOption);
    }
    const setSize = (value) => {
      checkpoint();
      const sizes = { ...(state.project.sizes || {}) };
      if (value === usual) delete sizes[quality];
      else sizes[quality] = value;
      if (Object.keys(sizes).length) state.project.sizes = sizes;
      else delete state.project.sizes;
      save();
    };
    select.addEventListener("change", () => {
      // The first size of one's own is the one the server suggests for this shape.
      setSize(select.value === "own" ? own.first.join("x") : select.value);
      // The width and height boxes come and go with the choice.
      if (mine || select.value === "own") renderInspector();
    });
    label.append(name, select);
    if (!mine) return label;
    const sides = document.createElement("div");
    sides.className = "own-size";
    const note = document.createElement("span");
    const says = (size) => {
      const format = (state.project.format || "16:9").split(":").map(Number);
      const off = Math.abs(size[0] / size[1] - format[0] / format[1]) > 0.04;
      note.textContent = (size[0] * size[1] / 1e6).toFixed(2) + "百万像素" + (off ? ", not " + (state.project.format || "16:9") : "");
    };
    const boxes = mine.map((side, n) => {
      const box = document.createElement("input");
      box.type = "number";
      box.min = own.min;
      box.max = own.max;
      box.step = own.step;
      box.value = side;
      box.setAttribute("aria-label", title + (n ? "，高度" : "，宽度"));
      box.addEventListener("change", () => {
        // Onto the grid H3 needs, whatever was typed.
        const size = boxes.map((b) => Math.min(own.max, Math.max(own.min, Math.round((Number(b.value) || 0) / own.step) * own.step)));
        boxes.forEach((b, i) => { b.value = size[i]; });
        says(size);
        setSize(size.join("x"));
      });
      return box;
    });
    const times = document.createElement("span");
    times.textContent = "×";
    sides.append(boxes[0], times, boxes[1]);
    says(mine);
    label.append(sides, note);
    const fromRatio = document.createElement("button");
    fromRatio.type = "button";
    fromRatio.className = "quiet small";
    fromRatio.textContent = "按最长边或百万像素设置…";
    fromRatio.addEventListener("click", () => openSizeTarget(quality, mine, setSize));
    label.append(fromRatio);
    return label;
  };
  const hint = document.createElement("p");
  hint.className = "hint";
  const full = !managed && table.final.find((row) => row.id === "full");
  const sharp = !managed && table.final.find((row) => row.id === "sharp");
  hint.textContent = "新生成使用此尺寸。尺寸越小，显存占用越低，速度越快。"
    + (full ? " Full samples at " + full.width + " × " + full.height + ", then redraws its last steps at " + full.out[0] + " × " + full.out[1] + "." : "")
    + (sharp ? "锐化档按原尺寸采样一次，经 RelayVSR 放大两倍，再缩到"
      + sharp.out[0] + " × " + sharp.out[1] + "。比全尺寸精修更快，边缘更清晰，皮肤保留原采样尺寸的平滑度。"
      + (relay && !relay.installed ? " It needs " + relay.missing.join(" and ") + " from " + relay.source + "（Hugging Face）。" : "") : "")
    + (own ? "可自定义宽和高，范围为" + own.min + " to " + own.max + "，间隔为" + own.step
      + "，直接按设定尺寸生成。" : "")
    + (managed ? "" : "采样步数可在「模型与参数」里按模型设置。");
  const pair = document.createElement("div");
  pair.className = "pair";
  pair.append(choice("draft", "草稿尺寸"), choice("final", "成片尺寸"));
  return [pair, hint];
}

function openSizeTarget(quality, dimensions, setSize) {
  const dialog = $("sizeTarget"), method = $("sizeMethod"), target = $("sizeValue");
  const ratio = $("sizeRatio"), result = $("sizeResult"), apply = $("sizeApply");
  const folder = state.folder;
  let measured = null, sequence = 0;
  async function measure() {
    const turn = ++sequence;
    measured = null;
    apply.disabled = true;
    result.textContent = "";
    if (!ratio.value.trim() || !target.valueAsNumber || !target.validity.valid) return;
    try {
      const reply = await fetchSize(ratio.value, { [method.value]: target.value });
      if (turn !== sequence) return;
      measured = reply.size;
      result.textContent = measured.join(" × ") + " px · " + (measured[0] * measured[1] / 1e6).toFixed(2) + " MP";
      apply.disabled = false;
    } catch (error) {
      if (turn === sequence) result.textContent = error.message;
    }
  }
  function changeUnit() {
    const longest = method.value === "longest_side";
    target.step = longest ? "1" : "any";
    target.value = longest ? Math.max(...dimensions) : +(dimensions[0] * dimensions[1] / 1e6).toFixed(6);
    measure();
  }
  $("sizeTargetTitle").textContent = quality === "draft" ? "自定义草稿尺寸" : "自定义成片尺寸";
  ratio.value = state.project.format || "16:9";
  method.value = "longest_side";
  target.oninput = ratio.oninput = measure;
  method.onchange = changeUnit;
  $("sizeTargetForm").onsubmit = (event) => {
    event.preventDefault();
    if (!measured || state.folder !== folder) return;
    setSize(measured.join("x"));
    dialog.close();
    renderInspector();
  };
  $("sizeCancel").onclick = () => dialog.close();
  changeUnit();
  dialog.showModal();
  target.focus();
  target.select();
}

function renderBinPanel(panel, bin) {
  const inside = state.project.clips.filter((c) => c.bin === bin.id);
  const head = document.createElement("div");
  head.className = "inspector-head";
  const name = document.createElement("input");
  name.className = "name-input";
  name.value = bin.name;
  name.setAttribute("aria-label", "素材箱名称");
  name.dataset.key = "name";
  name.addEventListener("focus", () => checkpoint(), { once: true });
  name.addEventListener("input", () => {
    if (!name.value.trim()) return;
    bin.name = name.value;
    save();
    renderBin();
  });
  name.addEventListener("change", () => {
    if (!name.value.trim()) name.value = bin.name;
  });
  const row = document.createElement("div");
  row.className = "head-row";
  row.append(name, trashButton("删除素材箱", () => deleteBin(bin)));
  const line = document.createElement("p");
  line.className = "status";
  line.textContent = inside.length ? inside.length + (inside.length === 1 ? "个镜头" : "个镜头") : "空";
  head.append(row, line);
  const about = document.createElement("p");
  about.className = "hint";
  about.textContent = "在片段面板中，把片段拖入素材箱分类，或拖到素材箱下方的列表移出。选中素材箱时，新建或导入的片段会加入其中。";
  const keep = document.createElement("p");
  keep.className = "hint";
  keep.textContent = "删除素材箱会保留其中的片段。";
  panel.replaceChildren(head, section("素材箱", [about, keep]));
}

// What the inspector last showed, so a new selection starts at the top and on its own tab.
let inspected = "";

// The inspector's tabs: the parts of whatever is selected, then the project, which is always there.
const inspectorLabels = { Shot: "镜头", Footage: "素材", Takes: "版本", Timeline: "时间线", Motion: "动作", Project: "项目",
  "Cast member": "角色", Bin: "素材箱", Sound: "声音", Track: "音轨", VFX: "视效" };

function renderTabs(tabs) {
  const bar = $("inspTabs");
  const focused = bar.contains(document.activeElement);
  bar.replaceChildren(...tabs.map(([id, label, count]) => {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "insp-tab";
    tab.dataset.tab = id;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(state.tab === id));
    tab.tabIndex = state.tab === id ? 0 : -1;
    const mark = { Shot: "shot", Footage: "shot", Takes: "takes", Timeline: "timeline", Motion: "motion", Project: "project",
      "Cast member": "person", Bin: "project", Sound: "wave", Track: "wave", VFX: "sparkle" }[label];
    if (mark) tab.append(icon(mark));
    const name = inspectorLabels[label] ?? label;
    const words = document.createElement("span");
    words.className = "insp-label";
    words.textContent = name;
    tab.append(words);
    // In a narrow panel the words hide, so the tab keeps its name for screen readers and as a tip.
    tab.title = name;
    tab.setAttribute("aria-label", count ? name + "，" + count : name);
    if (count) {
      const number = document.createElement("span");
      number.className = "insp-count";
      number.textContent = count;
      tab.append(number);
    }
    tab.addEventListener("click", () => showTab(id));
    return tab;
  }));
  if (focused) bar.querySelector('[aria-selected="true"]')?.focus();
}

function showTab(id) {
  state.tab = id;
  renderInspector();
  $("inspector").scrollTop = 0;
}

// Explanations longer than this are help for people new to the editor: hidden unless Help is on, and kept as the
// tip of the control they explain. Shorter lines say what is the case, and always show.
const HELP_LONGER = 90;
let showHelp = false;
try { showHelp = localStorage.getItem("h3take.help") === "on"; } catch (_) {}

function tidyHints(panel) {
  $("inspector").classList.toggle("show-help", showHelp);
  for (const hint of panel.querySelectorAll(".hint")) {
    const text = hint.textContent.trim();
    if (text.length <= HELP_LONGER) continue;
    hint.classList.add("help");
    // The tip goes on what the explanation follows: a field, a choice, a button or a row of them.
    const before = hint.previousElementSibling;
    const target = before && (before.matches(".field, .choice, .pair, button, .ways, .row, .speeds, .voice, .picture-row, .cast-strip, h3") ? before : null);
    if (target && !target.title) target.title = text;
  }
}

function helpToggle() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "insp-help";
  button.setAttribute("aria-pressed", String(showHelp));
  button.setAttribute("aria-label", "帮助");
  button.title = showHelp ? "隐藏说明" : "显示每项设置下方的说明";
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.7M12 16.8h.01"/></svg>';
  button.addEventListener("click", () => {
    showHelp = !showHelp;
    try { localStorage.setItem("h3take.help", showHelp ? "on" : "off"); } catch (_) {}
    renderInspector();
  });
  return button;
}

function renderInspector() {
  drawInspector();
  tidyHints($("inspBody"));
  $("inspTabs").querySelector(".insp-help")?.remove();
  $("inspTabs").append(helpToggle());
  if ($("panelDialog").open) drawPanelDialog();
}

function shotGenerateActions(clip) {
  const blocked = managedRenderBlock(clip);
  if (blocked) {
    const notice = document.createElement("p");
    notice.className = "hint";
    notice.textContent = blocked;
    return notice;
  }
  const actions = document.createElement("div");
  actions.className = "shot-generate-actions";
  for (const [quality, label, title] of [["draft", "生成片段", "按项目的草稿尺寸生成当前镜头"],
    ["final", "生成成片", "按项目的成片尺寸生成当前镜头"]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = quality === "draft" ? "primary" : "quiet";
    button.textContent = label;
    button.title = title;
    button.addEventListener("click", async () => {
      const controls = [...actions.querySelectorAll("button")];
      controls.forEach(control => { control.disabled = true; });
      try { await renderClip(clip, quality); }
      finally { controls.forEach(control => { control.disabled = false; }); }
    });
    actions.append(button);
  }
  return actions;
}

function drawInspector() {
  const panel = $("inspBody");
  const managed = managedWorkflowMode();
  if (audioTrackMode !== null && ["track", "project"].includes(state.tab)) {
    renderTabs([["track", "Track"], ["project", "Project"]]);
    if (state.tab === "track") renderAudioTrack(panel, audioTrackMode);
    else renderScene(panel, true);
    return;
  }
  const effect = effectOf(state.effect);
  if (effect) {
    const own = "x" + effect.id;
    if (own !== inspected) {
      state.tab = "shot";
      inspected = own;
      $("inspector").scrollTop = 0;
    }
    if (state.tab !== "project") state.tab = "shot";
    renderTabs([["shot", "VFX"], ["project", "Project"]]);
    if (state.tab === "project") renderScene(panel, true);
    else renderEffect(panel, effect);
    return;
  }
  const person = (state.project.cast || []).find((c) => c.id === state.person);
  const clip = person ? null : clipOf(state.clip);
  const bin = !clip && !person ? selectedBin() : null;
  const sound = !clip && !person && !bin ? soundOf(state.sound) : null;
  // The Timeline tab shows wherever the clip is on the timeline, however it was selected: the place
  // selected there, or else its first place.
  const placed = clip ? state.project.timeline.find((i) => i.id === state.item && i.clip === clip.id)
    || sorted().find((i) => i.clip === clip.id) || null : null;
  const tabs = [];
  if (person) tabs.push(["shot", "Cast member"]);
  else if (bin) tabs.push(["shot", "Bin"]);
  else if (sound) tabs.push(["shot", "声音"]);
  else if (clip && clip.kind === "footage") tabs.push(["shot", "Footage"], ["takes", "Takes", clip.takes.length]);
  else if (clip) tabs.push(["shot", "Shot"], ["takes", "Takes", clip.takes.length]);
  if (placed) tabs.push(["timeline", "Timeline"]);
  if (!managed) tabs.push(["motion", "Motion"]);
  tabs.push(["project", "Project"]);
  const key = person ? "p" + person.id : clip ? "c" + clip.id : bin ? "b" + bin.id : sound ? "s" + sound.id : "";
  if (key !== inspected) {
    if (key && (state.tab === "project" || (person && state.tab === "motion"))) state.tab = "shot";
    inspected = key;
    $("inspector").scrollTop = 0;
  }
  if (!tabs.some(([id]) => id === state.tab)) state.tab = tabs[0][0];
  renderTabs(tabs);
  if (state.tab === "motion") {
    renderMotionTab(panel, clip);
    return;
  }
  if (state.tab === "project") {
    renderScene(panel, Boolean(key));
    return;
  }
  if (person) {
    renderPerson(panel, person);
    return;
  }
  if (bin) {
    renderBinPanel(panel, bin);
    return;
  }
  if (sound) {
    renderSoundPanel(panel, sound);
    return;
  }
  const job = jobFor(clip.id);
  const status = clipStatus(clip);

  const head = document.createElement("div");
  head.className = "inspector-head";
  const name = document.createElement("input");
  name.className = "name-input";
  name.value = clip.name;
  name.setAttribute("aria-label", "镜头名称");
  name.dataset.key = "name";
  name.addEventListener("focus", () => checkpoint(), { once: true });
  name.addEventListener("input", () => {
    clip.name = name.value;
    save();
    renderBin();
    renderTimeline();
  });
  const line = document.createElement("p");
  line.className = "status " + status.kind;
  line.dataset.status = clip.id;
  line.textContent = status.text + ", " + clipSeconds(clip);
  const row = document.createElement("div");
  row.className = "head-row";
  row.append(name, trashButton("删除镜头", () => deleteClip(clip)));
  head.append(row, line);
  if (managed && clip.kind !== "footage" && !job) head.append(shotGenerateActions(clip));
  if (managed && placed && activeTake(clip) && allowsTailContinuation(clip)) {
    const onward = document.createElement("button");
    onward.type = "button";
    onward.className = "quiet";
    onward.textContent = "从尾帧续拍";
    onward.title = "以前一段最后可见的一帧作为新镜头的首帧";
    onward.addEventListener("click", async () => {
      onward.disabled = true;
      try { await continueFromTail(placed); } finally { onward.disabled = false; }
    });
    head.append(onward);
  }

  const parts = [head];
  if (clip.error && !job) {
    const notice = document.createElement("p");
    notice.className = "notice";
    notice.textContent = "上次生成失败。" + clip.error;
    parts.push(notice);
  }
  if (isStale(clip) && !job) {
    const notice = document.createElement("p");
    notice.className = "notice";
    notice.textContent = "连接的镜头已变更，接缝可能可见。请重新生成。";
    parts.push(notice);
  }

  if (clip.kind === "footage") {
    const take = activeTake(clip);
    const source = document.createElement("p");
    source.className = "footage-source";
    source.textContent = "导入来源：" + (take?.source || take?.file || "文件");
    const about = document.createElement("p");
    about.className = "hint";
    about.textContent = managed ? "可在时间线上裁切、调速或添加转场。" : "在时间线中使用「生成」，可续拍素材、按提示词编辑，或桥接到下一镜头。";
    if (state.tab === "timeline") parts.push(section("时间线操作", timelineControls(placed)), clipEnvelopePanel(placed, take));
    else if (state.tab === "shot") parts.push(section("导入素材", [source, about]));
    if (state.tab === "takes" && clip.takes.length) {
      parts.push(section("版本", versions(clip)));
    }
    const foot = document.createElement("div");
    foot.className = "inspector-foot";
    const actions = document.createElement("div");
    actions.className = "actions";
    let upscale = null;
    if (job) {
      const progress = document.createElement("p");
      progress.className = "foot-status";
      progress.dataset.status = clip.id;
      progress.textContent = status.text;
      if (!queueUi.pendingOnly()) {
        const cancel = document.createElement("button");
        cancel.className = "quiet";
        cancel.textContent = job.upscaled ? "取消放大" : "取消生成";
        cancel.onclick = () => cancelJob(job);
        actions.append(cancel);
      }
      foot.append(progress);
    } else {
      if (!managed && !finishOff(clip, placed)) {
        const range = finishRange(clip, take, placed);
        const finish = document.createElement("button");
        finish.className = "primary";
        finish.textContent = range?.partial ? "精修选段" : "精修草稿";
        finish.title = range?.partial
          ? "仅生成" + timecode(range.a) + " – " + timecode(range.b - 1) + "的成片质量画面。有缓存时复用草稿潜空间，再贴回这个版本。"
          : "从这个草稿精修成片。有缓存时复用草稿潜空间。";
        finish.addEventListener("click", () => finishDraft(clip, placed));
        actions.append(finish);
        if (range?.partial) {
          const spanNote = document.createElement("p");
          spanNote.className = "hint";
          spanNote.textContent = "选段 " + timecode(range.a) + " – " + timecode(range.b - 1)
            + " · " + ((range.b - range.a) / FPS).toFixed(2) + " s";
          foot.append(spanNote);
        }
      }
      upscale = upscaleControls(clip);
    }
    if (actions.childElementCount) foot.append(actions);
    if (upscale) foot.append(upscale);
    if (foot.childElementCount) parts.push(foot);
    panel.replaceChildren(...parts);
    return;
  }
  if (state.tab === "timeline") {
    parts.push(section("时间线操作", timelineControls(placed)), clipEnvelopePanel(placed, activeTake(clip)));
    if (!managed) parts.push(styleMarkersSection(clip));
  }

  const timing = document.createElement("div");
  timing.className = "two";
  const motionFrames = clip.motion?.source ? clip.motion.source.out - clip.motion.source.in : 0;
  const duration = plainField("时长（秒）", clip.sprite ? Number(((clip.sprite.frames || 39) / FPS).toFixed(2)) : motionFrames > 0 ? Number((motionFrames / FPS).toFixed(3)) : clip.seconds, { type: "number" });
  Object.assign(duration.input, { min: "0.5", max: "60", step: "any", required: true });
  duration.input.disabled = Boolean(clip.sprite || clip.motion);
  duration.input.dataset.key = "Seconds";
  const durationHint = document.createElement("small");
  durationHint.id = "shotDurationHint";
  durationHint.className = "field-error";
  durationHint.setAttribute("aria-live", "polite");
  duration.input.setAttribute("aria-describedby", durationHint.id);
  function validateDuration() {
    duration.input.setCustomValidity("");
    if (duration.input.validity.valid && clip.mid_guides?.length) {
      const { first, last } = midGuideLimits(clip, duration.input.valueAsNumber);
      const outside = clip.mid_guides.find(g => g.frame < first || g.frame > last);
      if (outside) duration.input.setCustomValidity("请先移动或移除第 " + outside.frame + " 帧的引导图。");
    }
    const valid = duration.input.validity.valid;
    duration.input.setAttribute("aria-invalid", String(!valid));
    durationHint.textContent = valid ? "" : (duration.input.validity.customError ? duration.input.validationMessage : "请输入 0.5 到 60 秒。")
      + "当前镜头仍为 " + clip.seconds + " 秒。";
    return valid;
  }
  duration.input.addEventListener("input", validateDuration);
  duration.input.addEventListener("change", () => {
    if (!validateDuration() || duration.input.valueAsNumber === clip.seconds) return;
    checkpoint();
    clip.seconds = duration.input.valueAsNumber;
    resizePlanned(clip);
    line.textContent = clipStatus(clip).text + "，" + clipSeconds(clip);
    const guideSection = $("inspector").querySelector(".mid-guides");
    if (guideSection) updateGuideLimits(guideSection, clip);
    renderBin();
    save();
  });
  duration.wrap.append(durationHint);
  timing.append(
    field(managed ? "镜头语言（选填）" : "镜头语言", clip.camera, (v) => (clip.camera = v), { placeholder: "镜头缓慢推进" }),
    duration.wrap,
  );
  const structured = managed && /^(subject_definitions|integrated_multimodal_description)\s*:/i.test(String(clip.action || "").trim());
  const happens = field(clip.motion ? "角色或场景说明" : structured ? "H3 提示词" : "画面动作", clip.action, (v) => (clip.action = v), {
    key: clip.motion ? "Character / scene notes" : "What happens",
    big: true,
    placeholder: clip.motion
      ? "可选：简要描述发型、服装或风格。"
      : "按发生顺序描述画面和声音。输入 @ 可引用角色。",
  });
  const referenceImage = allowsReference(clip, "image");
  const referenceVoice = allowsReference(clip, "audio");
  const pictured = (state.project.cast || []).filter((person) => {
    if (!managed) return person.file || person.refmod;
    if ((clip.cast || []).includes(person.id)) return person.file || person.refmod;
    return referenceImage && person.file;
  });
  if (referenceImage) happens.querySelector("textarea").dataset.castMention = "visual";
  const happensLabel = happens.querySelector("span");
  happensLabel.classList.add("label-row");
  if (!clip.motion) happensLabel.append(rewriteButton(clip));
  if (managed && !clip.motion) happensLabel.append(convertH3Button(clip));
  if (!managed && state.tab === "shot" && clip.motion) parts.push(motionSection(clip));
  if (state.tab === "shot") parts.push(section("镜头", [
    happens,
    timing,
    ...(!clip.motion && pictured.length ? castPicker(clip, pictured, referenceImage) : []),
    ...framesFor(clip),
  ], "shot"));
  if (!managed && state.tab === "shot" && !clip.link && !clip.motion) parts.push(spriteSection(clip));
  const spriteTake = activeTake(clip);
  if (!managed && spriteTake?.sprite && ["shot", "takes"].includes(state.tab)) parts.push(spritePlayback(clip, spriteTake));
  if (!managed && state.tab === "shot") {
    parts.push(midGuidesSection(clip));
    if (!placed && clip.style_markers?.length) parts.push(styleMarkersSection(clip));
  }

  const voiced = ["speaker", "dialogue", "sound", "music"].filter((k) => String(clip[k] || "").trim()).length;
  const speakerField = field("说话人", clip.speaker, (v) => (clip.speaker = v), {
    placeholder: referenceVoice && (state.project.cast || []).some((p) => p.voice) ? "@" + state.project.cast.find((p) => p.voice).name + "（使用该角色音色）" : "年长的守门人，声音低沉沙哑",
  });
  if (referenceVoice) speakerField.querySelector("input").dataset.castMention = "voice";
  if (state.tab === "shot") parts.push(disclosure("对白与声音", voiced > 0, voiced ? "已设置 " + voiced + " 项" : "", [
    speakerField,
    field("台词", clip.dialogue, (v) => (clip.dialogue = v), { area: true }),
    field("对白语言", clip.language || "", (v) => {
      if (v.trim()) clip.language = v.trim();
      else delete clip.language;
    }, { placeholder: state.project.language || "English" }),
    field("声音", clip.sound, (v) => (clip.sound = v), { area: true, placeholder: "雨点落在玻璃上，远处响起雷声" }),
    field("音乐", clip.music, (v) => (clip.music = v), { placeholder: "无" }),
  ], "speech"));

  if (state.tab === "shot") {
    parts.push(disclosure(managed ? "成片音轨" : "按录音生成画面", Boolean(clip.track), clip.track ? "设置" : "", trackSection(clip, managed), "wave"));
  }
  if (!managed && state.tab === "shot") {
    // The clip's own model and LoRAs. The LoRAs, with their strengths and timing, are set in a dialog.
    const own = (clip.loras || []).length;
    const loras = state.loras.length || own
      ? [settingRow("layers", "LoRAs", loraSummary(clip), () => openPanelDialog(
        () => "LoRA 设置 · " + (clipOf(clip.id)?.name || "当前镜头"),
        () => (clipOf(clip.id) ? loraSection(clipOf(clip.id)) : null)))]
      : [];
    const custom = profileOf(clip.profile);
    parts.push(disclosure("模型与 LoRA", Boolean(custom) || own > 0,
      [custom?.title || "", own ? (own === 1 ? "1 LoRA" : own + " LoRAs") : ""].filter(Boolean).join(", "),
      [...clipModel(clip), ...loras], "model"));
  }

  const seed = field("随机种子", clip.seed ?? "", (v) => {
    clip.seed = v.trim() === "" ? null : Number(v);
  }, { type: "number", placeholder: "每次生成随机选择" });
  if (state.tab !== "takes") {
    // Only the Takes tab lists them.
  } else if (clip.takes.length) {
    parts.push(section("版本", [...versions(clip), seed]));
  } else {
    const none = document.createElement("p");
    none.className = "hint";
    none.textContent = "尚无版本，先生成一条草稿。";
    parts.push(section("版本", [none, seed]));
  }

  const foot = document.createElement("div");
  foot.className = "inspector-foot";
  const actions = document.createElement("div");
  actions.className = "actions";
  let upscale = null;
  if (job) {
    const progress = document.createElement("p");
    progress.className = "foot-status";
    progress.dataset.status = clip.id;
    progress.textContent = status.text;
    if (!queueUi.pendingOnly()) {
      const cancel = document.createElement("button");
      cancel.className = "quiet";
      cancel.textContent = "取消生成";
      cancel.addEventListener("click", () => cancelJob(job));
      actions.append(cancel);
    }
    foot.append(progress);
  } else if (!managed) {
    const primaryQuality = clip.takes.length ? "final" : "draft";
    for (const [quality, label] of [["draft", "生成草稿"], ["final", "生成成片"]]) {
      const button = document.createElement("button");
      button.className = quality === primaryQuality ? "primary" : "quiet";
      button.textContent = label;
      button.addEventListener("click", () => renderClip(clip, quality));
      actions.append(button);
    }
    if (!finishOff(clip, placed)) {
      const shown = activeTake(clip);
      const range = finishRange(clip, shown, placed);
      const finish = document.createElement("button");
      finish.className = "quiet";
      finish.textContent = range?.partial ? "精修选段" : "精修草稿";
      finish.title = shown?.sprite ? "以 512 × 768 精修，沿用已保存的循环节奏、比例和中心点。"
        : range?.partial ? "仅精修" + timecode(range.a) + " – " + timecode(range.b - 1) + "，复用草稿潜空间并贴回这个版本。"
        : "以所选成片尺寸精修当前草稿，保留镜头、构图、动作和声音。"
          + "只运行成片的后几步，速度比重新生成更快，并沿用原种子。";
      finish.addEventListener("click", () => finishDraft(clip, placed));
      actions.append(finish);
    }
    upscale = upscaleControls(clip);
  }
  if (actions.childElementCount) foot.append(actions);
  if (upscale) foot.append(upscale);
  if (foot.childElementCount) parts.push(foot);
  panel.replaceChildren(...parts);
}

function upscaleControls(clip) {
  if (managedWorkflowMode()) return null;
  const shown = activeTake(clip);
  const upscalers = (state.upscalers || []).filter((row) => row.installed || row.experimental);
  if (!shown || shown.upscaled || (!["final", "footage"].includes(shown.quality) && clip.kind !== "footage") || !upscalers.length) return null;
  const shape = takeShape(shown);
  const remembered = (key, fallback) => {
    try {
      return localStorage.getItem(key) || fallback;
    } catch (_) {
      return fallback;      // no storage: the choice lasts for this visit
    }
  };
  const remember = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch (_) {
      // Kept for this visit only.
    }
  };
  const which = document.createElement("select");
  which.setAttribute("aria-label", "放大模型");
  const stable = upscalers.filter((row) => row.installed && !row.experimental);
  const chosen = stable.find((row) => row.id === remembered("h3.upscaler", ""))?.id || stable[0]?.id || "";
  if (!chosen) which.append(new Option("选择放大模型", ""));
  for (const row of upscalers) {
    const option = document.createElement("option");
    option.value = row.id;
    option.textContent = row.title + (row.installed ? "" : " · 配置");
    option.selected = row.id === chosen;
    which.append(option);
  }
  // RelayVSR only: how much of the detail it adds is kept. All of it sharpens most, and can age a face.
  const detail = document.createElement("select");
  detail.setAttribute("aria-label", "放大新增细节的强度");
  detail.title = "控制保留多少放大新增的细节。数值越高越锐利，但可能让脸部毛孔和油光更明显。";
  const kept = remembered("h3.upscaleDetail", "0.5");
  for (const [value, label] of [["0.25", "A little detail"], ["0.5", "Some detail"], ["0.75", "More detail"], ["1", "All detail"]]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    option.selected = value === kept;
    detail.append(option);
  }
  detail.addEventListener("change", () => remember("h3.upscaleDetail", detail.value));
  const button = document.createElement("button");
  button.className = "quiet";
  button.textContent = "放大 2 倍";
  const note = document.createElement("p");
  note.className = "hint upscale-note";
  note.setAttribute("aria-live", "polite");
  const settle = () => {
    const row = upscalers.find((r) => r.id === which.value);
    detail.hidden = !row?.detail;
    button.disabled = !row?.installed;
    which.title = row?.about || "选择放大模型";
    button.title = row ? "将此成片放大到" + 2 * shape[0] + " x " + 2 * shape[1] + " with " + row.title + ". " + row.about : "";
    note.hidden = !row?.experimental;
    note.textContent = row?.experimental ? row.about + " " + row.setup : "";
    if (row?.experimental && !row.installed) {
      const link = document.createElement("a");
      link.href = row.source;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "插件配置";
      note.append(" ", link);
    }
  };
  which.addEventListener("change", () => {
    if (stable.some((row) => row.id === which.value)) remember("h3.upscaler", which.value);
    settle();
  });
  settle();
  button.addEventListener("click", () => renderClip(clip, "upscale", detail.hidden ? undefined : Number(detail.value), which.value));
  // Its own line under the render buttons: a choice made after a final, not a third way to render one.
  const upscale = document.createElement("div");
  upscale.className = "actions upscale-row";
  upscale.setAttribute("role", "group");
  upscale.setAttribute("aria-label", "放大此版本");
  upscale.append(which, detail, button, note);
  return upscale;
}

const SAVED_FIELDS = ["action", "camera", "speaker", "dialogue", "sound", "music", "seconds", "cast", "track", "style_markers", "mid_guides", "sprite", "motion"];

function restoreTakeFields(clip, saved) {
  for (const name of SAVED_FIELDS) {
    if (name in saved) clip[name] = structuredClone(saved[name]);
  }
  if (!saved.sprite) delete clip.sprite;
  if (!saved.motion) delete clip.motion;
  if (!saved.mid_guides?.length) delete clip.mid_guides;
}

function chooseTake(clip, take) {
  if (state.comparison) closeComparison();
  checkpoint();
  clip.active = take.id;
  const [, last] = linkedRange(clip.link, take.frames);
  for (const item of state.project.timeline) {
    if (item.clip === clip.id) item.out = Math.min(item.out, last);
  }
  save();
  renderAll();
}

function cycleTake(step) {
  const clip = clipOf(state.clip);
  if (!clip || clip.takes.length < 2) return;
  const index = clip.takes.indexOf(activeTake(clip));
  const take = clip.takes[(index + step + clip.takes.length) % clip.takes.length];
  chooseTake(clip, take);
  toast("版本 " + (clip.takes.indexOf(take) + 1) + "/" + clip.takes.length);
}

function versions(clip) {
  const takes = document.createElement("div");
  takes.className = "takes";
  const current = activeTake(clip);
  const comparison = comparisonTakes(clip);
  clip.takes.forEach((take, index) => {
    const button = document.createElement("button");
    button.className = "take" + (take === current ? " on" : "");
    button.title = "点击选中，按 Ctrl 或 Command 点击进行比较，也可拖到播放器或时间线。";
    if (comparison && (take === comparison.a || take === comparison.b)) {
      button.dataset.comparison = take === comparison.a ? "A" : "B";
      button.setAttribute("aria-label", "比较" + button.dataset.comparison + " · 版本 " + (index + 1));
    }
    bindTakeDrag(button, clip, take);
    // Its picture scrubs through the take as the pointer crosses it, like a clip in the Clips panel.
    const img = document.createElement("div");
    img.className = "take-thumb";
    // The box takes the project's shape, the same for every take so they line up, and the picture shows whole in it.
    const [wide, tall] = String(state.project.format || "16:9").split(":").map(Number);
    const shape = wide > 0 && tall > 0 ? wide / tall : 16 / 9;
    img.style.setProperty("--frame", String(shape));
    skim(img, take, "contain");
    const label = document.createElement("span");
    const editLabel = take.edit?.motion ? " · 动作迁移 · " : take.edit ? " · 提示词编辑 · " : " · ";
    const qualityLabel = takeQualityLabel(take);
    label.textContent = "版本 " + (index + 1) + editLabel + qualityLabel;
    const madeWith = recordedProfileTitle(take.models);
    const patched = (take.models?.patches || []).map((row) => patchOf(row.node)?.title || row.node);
    if (take.edit) label.title = take.edit.prompt;
    else if (madeWith) label.title = "生成配置：" + madeWith + (take.models?.steps ? ", " + take.models.steps + "步，" + take.models.sampler : "")
      + (patched.length ? "，已应用补丁" + patched.join(", ") : "");
    const seed = document.createElement("small");
    seed.textContent = "种子 " + take.seed;
    button.append(img, label, seed);
    button.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey) {
        toggleComparison(clip, take, true);
        $("inspBody").querySelector('.take[data-take="' + CSS.escape(take.id) + '"]')?.focus({ preventScroll: true });
      } else chooseTake(clip, take);
    });
    takes.append(button);
  });
  const tools = document.createElement("div");
  tools.className = "take-tools";
  const button = (text, run, disabled = false, mark = "", tip = "") => {
    const element = document.createElement("button");
    element.className = "quiet";
    if (mark) element.append(icon(mark));
    element.append(text);
    if (tip) element.title = tip;
    element.disabled = disabled;
    element.addEventListener("click", run);
    tools.append(element);
    return element;
  };
  const alternate = clip.takes.find(take => take.id === current.edit?.take)
    || clip.takes.findLast(take => take.edit?.take === current.id) || clip.takes.findLast(take => take !== current);
  const compare = button("比较版本", () => {
    if (comparison) closeComparison();
    else toggleComparison(clip, alternate);
    $("inspBody").querySelector("[data-compare-toggle]")?.focus({ preventScroll: true });
  }, !alternate, "", "拖动播放器中的分隔线，对比两个版本");
  compare.dataset.compareToggle = "";
  compare.setAttribute("aria-pressed", String(Boolean(comparison)));
  if (!managedWorkflowMode()) {
    button("用提示词编辑", () => openPromptEdit(clip), Boolean(jobFor(clip.id)));
    const motionOff = motionUnavailable(clip);
    button("动作迁移", () => openMotionTransfer(clip), Boolean(motionOff), "", motionOff);
  }
  if (clip.kind !== "footage") {
    button("保留种子", () => {
      checkpoint();
      clip.seed = current.seed;
      save();
      renderInspector();
      toast("此镜头后续生成使用种子 " + current.seed + ".");
    }, false, "pin", "下次生成此镜头时使用当前版本的种子");
    button("恢复提示词", () => {
      checkpoint();
      restoreTakeFields(clip, current.saved);
      save();
      renderInspector();
    }, !current.saved, "restore", "恢复该版本的镜头描述、时序、风格标记和中间帧引导");
  }
  button("另存为片段", () => {
    const item = placeTakeAsClip(clip, current.id);
    if (item) focusInBin('.clip[data-clip="' + CSS.escape(item.clip) + '"]');
  }, false, "plus", "将所选版本作为独立片段添加");
  // Deleting sits apart from the safe actions, at the end of the row.
  const spacer = document.createElement("span");
  spacer.className = "spacer";
  tools.append(spacer);
  button("管理版本…", () => openTakeManager(clip), clip.kind === "footage" && clip.takes.length < 2,
    "", "选择要从该镜头删除的版本");
  const summary = takeSummaryStrip(clip, current, comparison);
  return summary ? [takes, summary, tools] : [takes, tools];
}

function formatParamValue(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function takeParamSections(clip, take) {
  if (!take) return [];
  const m = take.models || {};
  const sections = [];
  const push = (title, rows) => {
    const clean = rows.filter((r) => r && r.value !== "" && r.value !== null && r.value !== undefined);
    if (clean.length) sections.push({ title, rows: clean });
  };

  // 1. Render
  const size = take.size || m.sample_size;
  const qualityLabel = takeQualityLabel(take);
  const renderRows = [
    { key: "quality", label: "质量", value: qualityLabel },
    take.seed !== undefined && take.seed !== null ? { key: "seed", label: "随机种子", value: String(take.seed) } : null,
    Array.isArray(size) && size.length >= 2 ? { key: "size", label: "尺寸", value: size[0] + " × " + size[1] } : null,
    take.frames ? { key: "frames", label: "时长", value: take.frames + " 帧（" + (take.frames / FPS).toFixed(2) + " 秒）" } : null,
    take.finished ? { key: "finished", label: "精修来源", value: "版本 " + ((clip.takes.findIndex((t) => t.id === take.finished) + 1) || take.finished) } : null,
    take.upscaler ? { key: "upscaler_name", label: "视频放大模型", value: take.upscaler + (take.detail !== undefined ? "（细节 " + take.detail + "）" : "") } : null,
    m.video_upscaler ? { key: "video_upscaler", label: "放大权重", value: m.video_upscaler } : null,
    take.edit ? { key: "edit", label: "编辑", value: (take.edit.motion ? "动作迁移" : "提示词编辑") + (take.edit.prompt ? " · " + take.edit.prompt : "") } : null,
  ];
  push("生成", renderRows);

  // 2. Model
  const profileName = recordedProfileTitle(m) || m.profile || "";
  const modelRows = [
    profileName ? { key: "profile", label: "模型预设", value: profileName } : null,
    m.unet ? { key: "unet", label: "扩散模型", value: m.unet } : null,
    m.checkpoint ? { key: "checkpoint", label: "模型模式", value: m.checkpoint } : null,
    m.hybrid ? {
      key: "hybrid",
      label: "混合模型块替换",
      value: `${fileName(m.hybrid.base)} + ${fileName(m.hybrid.overlay)} · blocks ${m.hybrid.blocks} (${m.hybrid.scope}${m.hybrid.weight_dtype && m.hybrid.weight_dtype !== "default" ? ", " + m.hybrid.weight_dtype : ""})`,
    } : null,
    m.text_encoder ? { key: "text_encoder", label: "文本编码器", value: m.text_encoder } : null,
    m.text_conditioner ? { key: "text_conditioner", label: "条件编码器", value: m.text_conditioner } : null,
    m.text_projection ? { key: "text_projection", label: "文本投影层", value: m.text_projection } : null,
    m.vae ? { key: "vae", label: "视频 VAE", value: m.vae } : null,
    m.audio_vae ? { key: "audio_vae", label: "音频 VAE", value: m.audio_vae } : null,
  ];
  push("模型", modelRows);

  // 3. Sampling
  const samplingRows = [
    m.steps !== undefined ? { key: "steps", label: "采样步数", value: String(m.steps) } : null,
    m.sampler ? { key: "sampler", label: "采样器", value: m.sampler } : null,
    m.sampler_inputs ? {
      key: "sampler_inputs",
      label: "采样器选项",
      value: Object.entries(m.sampler_inputs).map(([k, v]) => k + "=" + formatParamValue(v)).join(", "),
    } : null,
    m.scheduler ? { key: "scheduler", label: "调度器", value: String(m.scheduler) } : null,
    m.sigmas ? { key: "sigmas", label: "Sigma 序列", value: String(m.sigmas) } : null,
    m.shift !== undefined ? {
      key: "shift",
      label: "Sigma 偏移",
      value: "video " + m.shift + (m.shift_audio !== undefined ? ", audio " + m.shift_audio : ""),
    } : null,
    m.upscaler ? { key: "latent_upscaler", label: "潜空间放大模型", value: m.upscaler } : null,
    m.refine ? {
      key: "refine",
      label: "二采精修",
      value: [
        Array.isArray(m.refine.size) ? m.refine.size[0] + " × " + m.refine.size[1] : "",
        m.refine.steps ? m.refine.steps + " steps" : "",
        m.refine.from_step !== undefined ? "from step " + m.refine.from_step : "",
        m.refine.sampler || "",
        m.refine.sigmas ? "sigmas " + m.refine.sigmas : "",
      ].filter(Boolean).join(" · "),
    } : null,
  ];
  push("采样", samplingRows);

  // 4. LoRAs
  const loraRows = [];
  if (m.profile_lora) {
    loraRows.push({
      key: "profile_lora",
      label: "预设 LoRA",
      value: m.profile_lora + (m.profile_lora_strength !== undefined ? " @ " + m.profile_lora_strength : ""),
    });
  }
  if (m.lora) {
    loraRows.push({
      key: "realism_lora",
      label: "写实度",
      value: m.lora + (m.lora_strength !== undefined ? " @ " + m.lora_strength : ""),
    });
  }
  (m.loras || []).forEach((row, idx) => {
    const parts = [row.file, "@ " + row.strength];
    if (row.start_sigma !== undefined && row.start_sigma < 1) parts.push("start_sigma " + row.start_sigma);
    loraRows.push({ key: "lora_" + idx, label: "LoRA " + (idx + 1), value: parts.join(" ") });
  });
  push("LoRAs", loraRows);

  // 5. Model patches
  const patchRows = (m.patches || []).map((row, idx) => {
    const title = patchOf(row.node)?.title || row.node;
    const entries = Object.entries(row.inputs || {});
    const formatted = entries.length
      ? entries.map(([k, v]) => k + "=" + formatParamValue(v)).join(", ")
      : "（默认值）";
    return {
      key: "patch_" + idx + "_" + row.node,
      label: title,
      node: row.node,
      inputs: row.inputs || {},
      value: formatted,
    };
  });
  push("模型补丁", patchRows);

  // 6. RefMods
  const refmodRows = (m.refmods || []).map((row, idx) => ({
    key: "refmod_" + idx,
    label: "RefMod " + (idx + 1),
    value: row.file + " @ " + row.strength,
  }));
  push("RefMods", refmodRows);

  return sections;
}

function compareTakeParams(clip, takeA, takeB) {
  const secA = takeParamSections(clip, takeA);
  const secB = takeParamSections(clip, takeB);
  const order = [];
  const byTitle = new Map();
  const addFrom = (sections, side) => {
    for (const sec of sections) {
      if (!byTitle.has(sec.title)) {
        const bucket = { title: sec.title, rows: new Map() };
        byTitle.set(sec.title, bucket);
        order.push(bucket);
      }
      const bucket = byTitle.get(sec.title);
      for (const row of sec.rows) {
        if (!bucket.rows.has(row.key)) {
          bucket.rows.set(row.key, { key: row.key, label: row.label, a: "", b: "" });
        }
        bucket.rows.get(row.key)[side] = row.value;
      }
    }
  };
  addFrom(secA, "a");
  addFrom(secB, "b");
  const diffs = [];
  const merged = order.map((bucket) => {
    const rows = [...bucket.rows.values()].map((r) => {
      const diff = r.a !== r.b;
      if (diff) diffs.push({ section: bucket.title, ...r });
      return { ...r, diff };
    });
    return { title: bucket.title, rows };
  });
  return { sections: merged, diffs };
}

function takeSummaryStrip(clip, current, comparison) {
  if (!current) return null;
  const box = document.createElement("div");
  box.className = "take-summary" + (comparison ? " is-compare" : "");
  const body = document.createElement("div");
  body.className = "take-summary-body";
  const chips = document.createElement("div");
  chips.className = "take-summary-chips";
  const addChip = (text, cls = "") => {
    if (!text) return;
    const span = document.createElement("span");
    span.className = "take-chip" + (cls ? " " + cls : "");
    span.textContent = text;
    span.title = text;
    chips.append(span);
  };

  const action = document.createElement("button");
  action.type = "button";
  action.className = "quiet take-summary-action";

  if (comparison) {
    const idxA = clip.takes.indexOf(comparison.a) + 1;
    const idxB = clip.takes.indexOf(comparison.b) + 1;
    const { diffs } = compareTakeParams(clip, comparison.a, comparison.b);
    const title = document.createElement("div");
    title.className = "take-summary-title";
    title.textContent = `比较版本 ${idxA} 与版本 ${idxB} · `
      + (diffs.length ? `${diffs.length} 项差异` : "参数相同");
    body.append(title);
    if (diffs.length) {
      diffs.slice(0, 6).forEach((d) => addChip(d.label, "diff"));
      if (diffs.length > 6) addChip("+" + (diffs.length - 6) + " 项", "diff");
      body.append(chips);
    }
    action.textContent = "比较详情…";
    action.addEventListener("click", () => openTakeDetails(clip, comparison.a, comparison.b));
  } else {
    const m = current.models || {};
    const title = document.createElement("div");
    title.className = "take-summary-title";
    const idx = clip.takes.indexOf(current) + 1;
    title.textContent = `版本 ${idx} 的参数`;
    body.append(title);
    const profileName = recordedProfileTitle(m) || (m.unet ? fileName(m.unet) : "");
    if (profileName) addChip(profileName);
    if (m.hybrid) addChip("混合模型 " + m.hybrid.blocks + " (" + m.hybrid.scope + ")", "accent");
    else if (m.checkpoint) addChip(m.checkpoint);
    if (m.steps || m.sampler) addChip([m.steps ? m.steps + " 步" : "", m.sampler || ""].filter(Boolean).join(" · "));
    const sz = current.size || m.sample_size;
    if (Array.isArray(sz) && sz.length >= 2) addChip(sz[0] + "×" + sz[1]);
    const loraCount = (m.loras || []).length;
    if (loraCount) addChip(loraCount + (loraCount === 1 ? " LoRA" : " LoRAs"));
    const patchCount = (m.patches || []).length;
    if (patchCount) addChip(patchCount + " 个补丁");
    const refmodCount = (m.refmods || []).length;
    if (refmodCount) addChip(refmodCount + (refmodCount === 1 ? " RefMod" : " RefMods"));
    if (!chips.childElementCount) addChip(current.quality ? takeQualityLabel(current) + " · 种子 " + current.seed : "暂无已记录参数");
    body.append(chips);
    action.textContent = "详情…";
    action.addEventListener("click", () => openTakeDetails(clip, current));
  }
  box.append(body, action);
  return box;
}

function formatTakeParamsText(clip, take) {
  const idx = clip.takes.indexOf(take) + 1;
  const lines = [`${clip.name} · 版本 ${idx}`];
  for (const sec of takeParamSections(clip, take)) {
    lines.push("", `[${sec.title}]`);
    for (const row of sec.rows) {
      lines.push(`${row.label}: ${row.value}`);
    }
  }
  return lines.join("\n");
}

function formatTakeDiffText(clip, takeA, takeB) {
  const idxA = clip.takes.indexOf(takeA) + 1;
  const idxB = clip.takes.indexOf(takeB) + 1;
  const { diffs } = compareTakeParams(clip, takeA, takeB);
  const lines = [`${clip.name} · 版本 ${idxA} 与版本 ${idxB}（${diffs.length} 项差异）`];
  if (!diffs.length) {
    lines.push("参数相同。");
    return lines.join("\n");
  }
  for (const d of diffs) {
    lines.push(`${d.section} / ${d.label}:`);
    lines.push(`  A（版本 ${idxA}）：${d.a || "—"}`);
    lines.push(`  B（版本 ${idxB}）：${d.b || "—"}`);
  }
  return lines.join("\n");
}

function restoreTakeSettings(clip, take) {
  if (!take) return;
  const m = take.models || {};
  const restored = [];
  const warnings = [];
  checkpoint();

  if (take.seed !== undefined && take.seed !== null) {
    clip.seed = take.seed;
    restored.push("seed " + take.seed);
  }
  if (!managedWorkflowMode() && m.profile) {
    if (profileOf(m.profile)) {
      if (clip.profile) clip.profile = m.profile;
      else state.project.profile = m.profile;
      restored.push("profile " + recordedProfileTitle(m));
    } else {
      warnings.push("profile '" + m.profile + "' not found");
    }
  }
  if (m.lora && m.lora_strength !== undefined) {
    state.project.realism = m.lora_strength;
    restored.push("realism " + m.lora_strength);
  }
  if (Array.isArray(m.loras)) {
    const nextLoras = m.loras.map((row) => {
      if (state.loras?.length && !state.loras.some((f) => sameFile(f, row.file))) {
        warnings.push("LoRA " + fileName(row.file) + " not installed");
      }
      const entry = { id: "l" + crypto.randomUUID().replaceAll("-", "").slice(0, 8), file: row.file, strength: row.strength, on: true };
      if (row.start_sigma !== undefined && row.start_sigma < 1) entry.start_sigma = row.start_sigma;
      return entry;
    });
    if (nextLoras.length) {
      state.project.loras = nextLoras;
      restored.push(nextLoras.length + (nextLoras.length === 1 ? " LoRA" : " LoRAs"));
    }
  } else if (state.project.loras?.some((r) => r.on !== false)) {
    state.project.loras = state.project.loras.map((r) => ({ ...r, on: false }));
    restored.push("LoRAs off");
  }
  if (Array.isArray(m.patches)) {
    const nextPatches = m.patches.map((row) => {
      if (!patchOf(row.node)) warnings.push("patch " + row.node + " not installed");
      return {
        id: "p" + crypto.randomUUID().replaceAll("-", "").slice(0, 8),
        node: row.node,
        inputs: structuredClone(row.inputs || {}),
        on: true,
      };
    });
    if (nextPatches.length) {
      state.project.patches = nextPatches;
      restored.push(nextPatches.length + (nextPatches.length === 1 ? " patch" : " patches"));
    }
  } else if (state.project.patches?.some((r) => r.on !== false)) {
    state.project.patches = state.project.patches.map((r) => ({ ...r, on: false }));
    restored.push("patches off");
  }
  if (m.hybrid) {
    state.project.hybrid = {
      on: true,
      base: m.hybrid.base,
      overlay: m.hybrid.overlay,
      blocks: m.hybrid.blocks,
      scope: m.hybrid.scope || "adaln",
      checkpoint: m.checkpoint || "ref2va",
      weight_dtype: m.hybrid.weight_dtype || "default",
    };
    restored.push("hybrid swap (" + m.hybrid.blocks + ")");
  } else if (state.project.hybrid?.on) {
    state.project.hybrid = { ...state.project.hybrid, on: false };
    restored.push("hybrid off");
  }

  save();
  renderAll();
  const msg = "Restored " + (restored.length ? restored.join(", ") : "settings")
    + (warnings.length ? " — warning: " + warnings.join("; ") : ".");
  toast(msg, warnings.length > 0);
}

function openTakeDetails(clip, takeA, takeB = null) {
  const dialog = $("takeDetails");
  const title = $("takeDetailsTitle");
  const body = $("takeDetailsBody");
  const foot = $("takeDetailsFoot");
  const diffWrap = $("takeDiffToggleWrap");
  const diffOnly = $("takeDiffOnly");
  const isCompare = Boolean(takeB && takeA && takeA !== takeB);
  const idxA = clip.takes.indexOf(takeA) + 1;
  const idxB = isCompare ? clip.takes.indexOf(takeB) + 1 : 0;

  dialog.classList.toggle("is-compare", isCompare);
  diffWrap.hidden = !isCompare;
  if (isCompare) diffOnly.checked = false;
  title.textContent = isCompare
    ? `参数对照 · 版本 ${idxA}与版本 ${idxB} · ${clip.name}`
    : `版本 ${idxA}项参数 · ${clip.name}`;

  const renderBody = () => {
    body.replaceChildren();
    if (isCompare) {
      const { sections, diffs } = compareTakeParams(clip, takeA, takeB);
      const onlyDiffs = diffOnly.checked;
      if (onlyDiffs && !diffs.length) {
        const p = document.createElement("p");
        p.className = "hint";
        p.textContent = "版本 " + idxA + "与版本 " + idxB + "的记录参数相同。";
        body.append(p);
        return;
      }
      const table = document.createElement("table");
      table.className = "take-diff-table";
      const thead = document.createElement("thead");
      const hrow = document.createElement("tr");
      ["Parameter", `A · Take ${idxA}`, `B · Take ${idxB}`].forEach((text) => {
        const th = document.createElement("th");
        th.textContent = text;
        hrow.append(th);
      });
      thead.append(hrow);
      const tbody = document.createElement("tbody");
      for (const sec of sections) {
        const visible = onlyDiffs ? sec.rows.filter((r) => r.diff) : sec.rows;
        if (!visible.length) continue;
        const srow = document.createElement("tr");
        srow.className = "is-section";
        const std = document.createElement("td");
        std.colSpan = 3;
        std.textContent = sec.title;
        srow.append(std);
        tbody.append(srow);
        for (const r of visible) {
          const tr = document.createElement("tr");
          if (r.diff) tr.className = "is-diff";
          const tdLabel = document.createElement("td");
          tdLabel.textContent = r.label;
          const tdA = document.createElement("td");
          tdA.textContent = r.a || "—";
          if (!r.a) tdA.className = "is-empty";
          const tdB = document.createElement("td");
          tdB.textContent = r.b || "—";
          if (!r.b) tdB.className = "is-empty";
          tr.append(tdLabel, tdA, tdB);
          tbody.append(tr);
        }
      }
      table.append(thead, tbody);
      body.append(table);
      return;
    }

    const sections = takeParamSections(clip, takeA);
    if (!sections.length) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = "该版本没有生成参数记录。";
      body.append(p);
      return;
    }
    for (const sec of sections) {
      const wrap = document.createElement("div");
      wrap.className = "take-details-section";
      const h3 = document.createElement("h3");
      h3.textContent = sec.title;
      wrap.append(h3);
      if (sec.title === "Model patches") {
        const cards = document.createElement("div");
        cards.className = "take-details-sub";
        for (const row of sec.rows) {
          const card = document.createElement("div");
          card.className = "take-details-card";
          const head = document.createElement("div");
          head.className = "take-details-card-head";
          const strong = document.createElement("strong");
          strong.textContent = row.label;
          const small = document.createElement("small");
          small.textContent = row.node || "";
          head.append(strong, small);
          card.append(head);
          const entries = Object.entries(row.inputs || {});
          if (entries.length) {
            const dl = document.createElement("dl");
            dl.className = "take-details-kv";
            for (const [k, v] of entries) {
              const dt = document.createElement("dt");
              dt.textContent = k;
              const dd = document.createElement("dd");
              dd.textContent = formatParamValue(v);
              dl.append(dt, dd);
            }
            card.append(dl);
          } else {
            const p = document.createElement("p");
            p.className = "hint";
            p.textContent = "默认输入";
            card.append(p);
          }
          cards.append(card);
        }
        wrap.append(cards);
      } else {
        const dl = document.createElement("dl");
        dl.className = "take-details-grid";
        for (const row of sec.rows) {
          const dt = document.createElement("dt");
          dt.textContent = row.label;
          const dd = document.createElement("dd");
          dd.textContent = row.value;
          dl.append(dt, dd);
        }
        wrap.append(dl);
      }
      body.append(wrap);
    }
  };

  renderBody();
  diffOnly.onchange = renderBody;

  foot.replaceChildren();
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "quiet";
  copyBtn.textContent = isCompare ? "复制差异" : "复制参数";
  copyBtn.addEventListener("click", async () => {
    try {
      const text = isCompare ? formatTakeDiffText(clip, takeA, takeB) : formatTakeParamsText(clip, takeA);
      await navigator.clipboard.writeText(text);
      toast(isCompare ? "参数差异已复制。" : "版本参数已复制。");
    } catch {
      toast("无法复制到剪贴板。", true);
    }
  });
  foot.append(copyBtn);

  if (clip.kind !== "footage" && !managedWorkflowMode()) {
    const spacer = document.createElement("span");
    spacer.className = "spacer";
    foot.append(spacer);
    if (isCompare) {
      const restoreA = document.createElement("button");
      restoreA.type = "button";
      restoreA.className = "quiet";
      restoreA.textContent = "恢复版本 " + idxA;
      restoreA.addEventListener("click", () => { restoreTakeSettings(clip, takeA); dialog.close(); });
      const restoreB = document.createElement("button");
      restoreB.type = "button";
      restoreB.className = "primary";
      restoreB.textContent = "恢复版本 " + idxB;
      restoreB.addEventListener("click", () => { restoreTakeSettings(clip, takeB); dialog.close(); });
      foot.append(restoreA, restoreB);
    } else {
      const restoreBtn = document.createElement("button");
      restoreBtn.type = "button";
      restoreBtn.className = "primary";
      restoreBtn.textContent = "恢复设置";
      restoreBtn.title = "将此版本的模型、LoRA、补丁、混合模型块和种子应用到项目与当前镜头";
      restoreBtn.addEventListener("click", () => { restoreTakeSettings(clip, takeA); dialog.close(); });
      foot.append(restoreBtn);
    }
  }

  $("takeDetailsClose").onclick = () => dialog.close();
  dialog.showModal();
}

function openTakeManager(clip) {
  const dialog = $("takeManager"), list = $("takeManagerList"), hint = $("takeManagerHint"), apply = $("takeManagerRemove");
  const folder = state.folder, active = activeTake(clip).id;
  const selected = new Set();
  function update() {
    const all = selected.size === clip.takes.length;
    apply.disabled = !selected.size || (all && clip.kind === "footage");
    apply.textContent = selected.size ? "移除" + selected.size + (selected.size === 1 ? "个版本" : "个版本") : "移除选中版本";
    hint.textContent = all ? (clip.kind === "footage" ? "导入素材须至少保留一个版本。"
      : "清除此镜头的生成版本，保留提示词和时间线位置，方便重新生成。") : selected.has(active)
      ? "该镜头将播放剩余版本中最新的一个。其他独立放置的片段继续使用各自的版本。"
      : "从当前镜头移除版本。媒体文件保留，仍可由其他片段和项目历史使用。";
  }
  $("takeManagerTitle").textContent = "管理版本 · " + clip.name;
  list.replaceChildren();
  for (const [index, take] of clip.takes.entries()) {
    const row = document.createElement("label"), check = document.createElement("input");
    check.type = "checkbox";
    check.onchange = () => { if (check.checked) selected.add(take.id); else selected.delete(take.id); update(); };
    row.append(check);
    if (take.poster) {
      const image = document.createElement("img");
      image.src = viewUrl(take.poster, take.subfolder);
      image.alt = "";
      row.append(image);
    }
    row.append("版本 " + (index + 1) + " · " + takeQualityLabel(take) + (take.id === active ? " · 当前" : ""));
    list.append(row);
  }
  $("takeManagerClose").onclick = () => dialog.close();
  $("takeManagerForm").onsubmit = async (event) => {
    event.preventDefault();
    if (apply.disabled || folder !== state.folder) return;
    apply.disabled = true;
    const takes = [...selected];
    try {
      const clear = takes.length === clip.takes.length;
      if (clear && !await ask({ title: "清除全部版本 · " + clip.name + "?", confirm: "Clear takes", danger: true,
        note: "Keep the shot and its timeline edits. You can render a new take at any time." })) {
        update();
        return;
      }
      await flush();
      if (unsaved()) throw new Error("移除版本前请保存项目。");
      const latest = clipOf(clip.id);
      if (!latest || activeTake(latest)?.id !== active || latest.takes.length !== clip.takes.length)
        throw new Error("版本列表已变化，请关闭窗口后重新选择。");
      const path = "/project/" + folder;
      const previous = state.project.revision;
      const reply = await postJson(path + "/ops", { revision: previous, client: clientId,
        ops: [{ op: "remove_takes", clip: clip.id, takes, allow_empty: clear }] });
      dialog.close();
      await refreshProject(true);
      toast("已移除" + takes.length + (takes.length === 1 ? "个版本。" : "个版本。"), false, {
        label: "撤销", run: async () => {
          if (state.folder !== folder) return;
          try {
            await flush();
            if (unsaved()) throw new Error("撤销前请保存项目。");
            await postJson(path + "/restore", { revision: previous, if_revision: reply.revision, client: clientId });
            await refreshProject(true);
          } catch (error) { toast(error.message, true); }
        },
      });
    } catch (error) {
      hint.textContent = error.message;
      apply.disabled = false;
    }
  };
  update();
  dialog.showModal();
}

function setSpeed(item, speed) {
  const value = Math.min(4, Math.max(0.25, speed));
  const oldEnd = itemEnd(item);
  item.speed = value;
  const shift = itemEnd(item) - oldEnd;
  for (const other of state.project.timeline) {
    if (other !== item && other.start >= oldEnd - (other.transition?.frames || 0)) other.start += shift;
  }
  save();
  renderTimeline();
  showFrame();
}

function previousItem(item) {
  return sorted().filter((other) => other !== item && other.start < item.start).at(-1) || null;
}

function setTransition(item, type, frames) {
  const before = previousItem(item);
  const old = item.transition?.frames || 0;
  if (type !== "none" && (!before || itemEnd(before) < item.start + old)) {
    toast("请将此片段紧接在另一个片段后面，再添加转场。", true);
    renderInspector();
    return;
  }
  const limit = before ? Math.min(itemLength(before), itemLength(item)) - 1 : 0;
  const next = type === "none" ? 0 : Math.max(2, Math.min(frames, limit));
  const shift = next - old;
  for (const other of state.project.timeline) {
    if (other === item || other.start > item.start) other.start -= shift;
  }
  if (type === "none") delete item.transition;
  else item.transition = { type, frames: next };
  save();
  renderTimeline();
  renderInspector();
  showFrame();
}

function timelineControls(item) {
  const box = document.createElement("div");
  box.className = "on-timeline";

  const speeds = document.createElement("div");
  speeds.className = "speeds";
  const percent = document.createElement("input");
  percent.type = "number";
  percent.min = "25";
  percent.max = "400";
  percent.step = "5";
  percent.value = String(Math.round(speedOf(item) * 100));
  percent.setAttribute("aria-label", "播放速度百分比");
  percent.addEventListener("change", () => {
    checkpoint();
    setSpeed(item, Number(percent.value) / 100 || 1);
    percent.value = String(Math.round(speedOf(item) * 100));
  });
  const label = document.createElement("span");
  label.textContent = "速度 %";
  speeds.append(label, percent);
  for (const value of [50, 100, 200]) {
    const preset = document.createElement("button");
    preset.className = "quiet";
    preset.textContent = value + "%";
    preset.addEventListener("click", () => {
      checkpoint();
      setSpeed(item, value / 100);
      percent.value = String(value);
    });
    speeds.append(preset);
  }

  const row = document.createElement("div");
  row.className = "speeds transition";
  const name = document.createElement("span");
  name.textContent = "入场转场";
  const kind = document.createElement("select");
  kind.setAttribute("aria-label", "入场转场");
  for (const [value, text] of [["none", "无"], ["dissolve", "叠化"], ["black", "淡入淡出至黑场"], ["wipe", "擦除"]]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    option.selected = (item.transition?.type || "none") === value;
    kind.append(option);
  }
  const length = document.createElement("input");
  length.type = "number";
  length.min = "2";
  length.step = "2";
  length.value = String(item.transition?.frames || 12);
  length.setAttribute("aria-label", "转场时长（帧）");
  const apply = () => {
    checkpoint();
    setTransition(item, kind.value, Number(length.value) || 12);
  };
  kind.addEventListener("change", apply);
  length.addEventListener("change", apply);
  const unit = document.createElement("span");
  unit.textContent = "帧";
  row.append(name, kind, length, unit);
  const volume = document.createElement("div");
  volume.className = "clip-volume";
  const volumeTitle = document.createElement("span");
  volumeTitle.textContent = "音量";
  volume.title = "这里设置该片段的时间线音量。1 为原音量，0 为静音。高于 1 会提高导出音量，播放器预览最高为 1。";
  volume.append(volumeTitle, strengthSlider("Clip volume", (clipOf(item.clip)?.name || "片段") + "音量", gainOf(item), [0, 2], 1, (v) => {
    if (v === 1) delete item.gain;
    else item.gain = v;
    relevel();
    renderTimeline();
  }));
  const crop = document.createElement("button");
  crop.className = "quiet";
  crop.textContent = "裁切与重新构图";
  crop.disabled = !activeTake(clipOf(item.clip));
  crop.addEventListener("click", () => openPlacementCrop(item));
  box.append(speeds, row, volume, crop);
  const use = takeUse(item);
  if (use) box.append(use);
  return [box];
}

async function openPlacementCrop(item) {
  const take = activeTake(clipOf(item.clip));
  if (!take) return;
  if (state.playing) setPlaying(false);
  const folder = state.folder;
  const frame = Math.min(itemEnd(item) - 1, Math.max(item.start, state.playhead));
  const value = await editCrop(viewUrl(take.file, take.subfolder), sourceSeconds(item, frame) + STILL,
    takeShape(take), cutShape(), item.crop);
  const current = state.project.timeline.find(i => i.id === item.id);
  if (value === undefined || state.folder !== folder || !current) return;
  checkpoint();
  if (value) current.crop = value;
  else delete current.crop;
  save();
  renderAll();
}

// How much of its take a clip shows, and a window to drag: the clip stays where it is and shows another part.
function takeUse(item) {
  const room = takeRoom(item);
  if (!room) return null;
  const total = room.last - room.first;
  const box = document.createElement("div");
  box.className = "take-use";
  const title = document.createElement("span");
  title.textContent = "所用版本范围";
  const bar = document.createElement("div");
  bar.className = "take-bar";
  const win = document.createElement("div");
  win.className = "take-window";
  const place = () => {
    win.style.left = (100 * (item.in - room.first)) / total + "%";
    win.style.width = (100 * (item.out - item.in)) / total + "%";
  };
  place();
  bar.append(win);
  const note = document.createElement("p");
  note.className = "hint";
  const say = () => {
    const before = item.in - room.first;
    const after = room.last - item.out;
    note.textContent = !before && !after
      ? "当前片段使用整个版本。"
      : "Shows " + (item.out - item.in) + " of " + total + "帧：" + before + "帧未使用，前面有" + after + "帧在后面。"
        + "拖动范围窗口、按住 Alt 拖动片段，或按 , 和 . 切换所用范围。片段的位置和长度会保留。";
  };
  say();
  const free = room.before || room.after;
  win.tabIndex = free ? 0 : -1;
  win.setAttribute("role", "slider");
  win.setAttribute("aria-label", "当前片段使用的版本范围");
  win.setAttribute("aria-valuemin", "0");
  win.setAttribute("aria-valuemax", String(total - (item.out - item.in)));
  win.setAttribute("aria-valuenow", String(item.in - room.first));
  if (free) {
    win.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      const origin = { x: event.clientX, in: item.in, out: item.out };
      const scale = total / bar.getBoundingClientRect().width;
      let changed = false;
      const move = (ev) => {
        const delta = Math.round((ev.clientX - origin.x) * scale);
        if (delta !== 0 && !changed) {
          checkpoint();
          changed = true;
        }
        item.in = origin.in;
        item.out = origin.out;
        slipBy(item, delta);
        place();
        say();
        showFrame();
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (changed) {
          save();
          renderAll();
        }
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
    win.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      slipSelected((event.key === "ArrowRight" ? 1 : -1) * (event.shiftKey ? 12 : 1));
    });
  }
  box.append(title, bar, note);
  return box;
}

function framesFor(clip) {
  const frames = managedWorkflowMode() ? [["first", "首帧图"], ["last", "尾帧图"]] : [["first", "First frame"], ["last", "Last frame"]];
  const slots = frames.filter(([side]) => frameUsable(clip, side));
  if (!slots.length) return [];
  const row = document.createElement("div");
  row.className = "frames";
  row.append(...slots.map(([side, label]) => frameSlot(clip, side, label)));
  return [row];
}

function spriteChoice(label, options, value, choose) {
  const wrap = document.createElement("label");
  wrap.className = "choice";
  const title = document.createElement("span");
  title.textContent = label;
  const select = document.createElement("select");
  select.dataset.key = "Sprite " + label;
  select.setAttribute("aria-label", label);
  wrap.append(title, select);
  for (const [id, title] of options) select.append(new Option(title, id));
  select.value = value;
  select.onchange = () => choose(select.value);
  return wrap;
}

function motionSection(clip) {
  const m = clip.motion;
  const src = m.source || {};
  const frames = Math.max(0, (src.out || 0) - (src.in || 0));
  const win = motionWindowSummary(frames);
  const member = m.cast ? (state.project.cast || []).find((p) => p.id === m.cast) : null;
  const sourceClip = src.clip ? clipOf(src.clip) : null;
  const card = document.createElement("div");
  card.className = "motion-summary-card";

  const row = document.createElement("div");
  row.className = "motion-summary-row";
  if (m.character?.file) {
    const thumb = document.createElement("img");
    thumb.className = "motion-summary-thumb";
    thumb.src = viewUrl(m.character.file, m.character.subfolder || "");
    thumb.alt = member?.name || "角色参考图";
    row.append(thumb);
  }
  const info = document.createElement("div");
  info.className = "motion-summary-info";
  const title = document.createElement("b");
  title.textContent = member ? member.name : (m.character?.file || "角色图");
  const meta = document.createElement("span");
  meta.className = "motion-summary-meta";
  const sourceName = sourceClip?.name || src.file || "Source clip";
  meta.textContent = sourceName + " · " + timecode(src.in || 0) + " – " + timecode(Math.max(0, (src.out || 1) - 1))
    + " · " + (frames / FPS).toFixed(2) + " s";
  info.append(title, meta);
  row.append(info);
  card.append(row);

  const badges = document.createElement("div");
  badges.className = "motion-badges";
  const tags = [
    m.mode === "rescene"
      ? (Number(m.strength) > 0 ? "New scene + Pose lock" : "New scene")
      : m.mode === "choreography" ? "Pose choreography" : "Replace character",
  ];
  if (m.preset === "realism_fast") tags.push("Natural Skin · Fast (1088p)");
  else if (m.preset === "realism") tags.push("Natural Skin · Max (1088p)");
  else if (m.preset === "fast_sharp") tags.push("Fast Sharp · 2×");
  if (m.mode !== "choreography") tags.push(m.style === "photoreal" ? "Photoreal" : m.style === "preserve" ? "Keep style" : "Auto style");
  const winForPreset = motionWindowSummary(frames, m.preset);
  if (winForPreset.windows > 1) tags.push(winForPreset.label);
  if (m.mode === "replace" && m.plate !== false) tags.push("Zero-halo plate");
  if (m.preset !== "fast_sharp" && (m.sharp || state.project.sizes?.final === "sharp")) tags.push("Sharp 2x");
  for (const label of tags) {
    const badge = document.createElement("span");
    badge.className = "motion-badge";
    badge.textContent = label;
    badges.append(badge);
  }
  card.append(badges);

  const actions = document.createElement("div");
  actions.className = "motion-summary-actions";
  const busy = Boolean(jobFor(clip.id));
  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "quiet";
  editBtn.textContent = "编辑设置";
  editBtn.disabled = busy;
  editBtn.addEventListener("click", () => openMotionTransfer(clip));
  actions.append(editBtn);
  const pipeBtn = document.createElement("button");
  pipeBtn.type = "button";
  pipeBtn.className = "quiet";
  pipeBtn.textContent = "查看处理流程";
  pipeBtn.addEventListener("click", () => showTab("motion"));
  actions.append(pipeBtn);
  const current = activeTake(clip);
  if (current && current.quality === "draft" && !busy) {
    const finalBtn = document.createElement("button");
    finalBtn.type = "button";
    finalBtn.className = "quiet";
    finalBtn.textContent = (m.sharp || state.project.sizes?.final === "sharp") ? "重新生成锐化成片" : "重新生成成片";
    finalBtn.addEventListener("click", () => renderClip(clip, "final"));
    actions.append(finalBtn);
  }
  card.append(actions);
  return section("动作迁移", [card], "shot");
}

const motionTabState = {
  folder: null,
  clipId: null,
  seq: 0,
  report: null,
  error: null,
  loading: false,
};

function formatMotionBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1048576) return (n / 1048576).toFixed(2) + " MB";
  if (n >= 1024) return Math.round(n / 1024) + " KB";
  return n + " B";
}

function openMotionPreview(url, title, subtitle = "") {
  let dialog = $("motionPreviewDialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "motionPreviewDialog";
    dialog.className = "mp-preview-dialog";
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
    document.body.append(dialog);
  }
  const head = document.createElement("div");
  head.className = "mp-preview-dialog-head";
  const titles = document.createElement("div");
  const h = document.createElement("h3");
  h.textContent = title;
  titles.append(h);
  if (subtitle) {
    const p = document.createElement("p");
    p.textContent = subtitle;
    titles.append(p);
  }
  const closeBtn = iconButton("close", "关闭预览", () => dialog.close());
  head.append(titles, closeBtn);

  const body = document.createElement("div");
  body.className = "mp-preview-dialog-body";
  const img = document.createElement("img");
  img.src = url;
  img.alt = title;
  body.append(img);

  const foot = document.createElement("div");
  foot.className = "mp-preview-dialog-foot";
  const openLink = document.createElement("a");
  openLink.href = url;
  openLink.target = "_blank";
  openLink.rel = "noopener";
  openLink.textContent = "在新标签页打开原图";
  const doneBtn = document.createElement("button");
  doneBtn.type = "button";
  doneBtn.className = "quiet";
  doneBtn.textContent = "关闭";
  doneBtn.addEventListener("click", () => dialog.close());
  foot.append(openLink, doneBtn);

  dialog.replaceChildren(head, body, foot);
  if (!dialog.open) dialog.showModal();
}

function refreshMotionLive(job) {
  if (state.tab !== "motion" || !motionTabState.report) return;
  if (job && motionTabState.report.clip && job.clip === motionTabState.report.clip.id) {
    drawMotionReport($("inspBody"), motionTabState.report);
  }
}

function renderMotionTab(panel, selectedClip, force = false) {
  if (!state.folder || !state.project) {
    panel.replaceChildren();
    return;
  }
  const preferredId = (selectedClip && (selectedClip.motion || selectedClip.kind === "footage"))
    ? selectedClip.id
    : (motionTabState.folder === state.folder && motionTabState.clipId && clipOf(motionTabState.clipId))
      ? motionTabState.clipId
      : null;

  const sameTarget = !force
    && motionTabState.folder === state.folder
    && motionTabState.clipId === preferredId
    && motionTabState.report
    && !motionTabState.loading;

  if (sameTarget) {
    drawMotionReport(panel, motionTabState.report);
    return;
  }

  motionTabState.folder = state.folder;
  motionTabState.clipId = preferredId;
  motionTabState.loading = true;
  motionTabState.error = null;
  const seq = ++motionTabState.seq;
  const folder = state.folder;

  if (motionTabState.report && motionTabState.folder === folder) {
    drawMotionReport(panel, motionTabState.report);
  } else {
    const empty = document.createElement("p");
    empty.className = "mp-empty";
    empty.textContent = "正在读取动作迁移进度…";
    panel.replaceChildren(empty);
  }

  const query = preferredId ? "?clip=" + encodeURIComponent(preferredId) : "";
  api("/project/" + folder + "/motion" + query)
    .then((report) => {
      if (seq !== motionTabState.seq || state.folder !== folder) return;
      motionTabState.loading = false;
      motionTabState.report = report;
      if (report.clip?.id) motionTabState.clipId = report.clip.id;
      if (state.tab === "motion") drawMotionReport($("inspBody"), report);
    })
    .catch((error) => {
      if (seq !== motionTabState.seq || state.folder !== folder) return;
      motionTabState.loading = false;
      motionTabState.error = error.message;
      if (state.tab === "motion") {
        const msg = document.createElement("p");
        msg.className = "mp-empty";
        msg.textContent = "无法读取动作迁移进度：" + error.message;
        $("inspBody").replaceChildren(msg);
      }
    });
}

function drawMotionReport(panel, report) {
  const nodes = [];
  const inspectedClip = report.clip ? clipOf(report.clip.id) : null;
  const activeJob = inspectedClip ? jobFor(inspectedClip.id) : null;
  const liveStageId = activeJob ? motionStageForNode(report.clip?.stages, activeJob.node) : null;

  // Header & clip switcher
  const head = document.createElement("div");
  head.className = "mp-head";
  const headRow = document.createElement("div");
  headRow.className = "mp-head-row";
  const headTitle = document.createElement("div");
  headTitle.className = "mp-head-title";
  const h2 = document.createElement("h2");
  h2.textContent = "动作迁移流程";
  const sub = document.createElement("p");
  sub.className = "mp-head-sub";
  const mCount = (report.motion_clips || []).length;
  const cCount = (report.caches || []).length;
  sub.textContent = mCount + "个动作迁移片段" + (mCount === 1 ? "" : "s")
    + " · " + cCount + " 个缓存文件";
  headTitle.append(h2, sub);

  const headActions = document.createElement("div");
  headActions.className = "mp-head-actions";
  headActions.append(iconButton("restore", "刷新处理进度", () => {
    renderMotionTab(panel, inspectedClip, true);
  }));
  if (inspectedClip) {
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "quiet";
    editBtn.textContent = inspectedClip.motion ? "编辑" : "动作迁移…";
    editBtn.disabled = Boolean(activeJob);
    editBtn.addEventListener("click", () => openMotionTransfer(inspectedClip));
    headActions.append(editBtn);
  }
  headRow.append(headTitle, headActions);
  head.append(headRow);

  // Switch between motion clips and source footage clips
  const choices = [];
  for (const mc of report.motion_clips || []) {
    const modeLabel = mc.mode === "rescene" ? "New scene" : mc.mode === "choreography" ? "Pose" : "Replace";
    choices.push({ id: mc.id, label: mc.name + " · " + modeLabel + " (" + (mc.frames / FPS).toFixed(1) + "s)" });
  }
  for (const c of state.project.clips || []) {
    if (!c.motion && c.kind === "footage") {
      choices.push({ id: c.id, label: c.name + " · 原始素材" });
    }
  }
  if (choices.length) {
    const picker = document.createElement("div");
    picker.className = "mp-picker";
    const select = document.createElement("select");
    select.setAttribute("aria-label", "查看片段");
    for (const ch of choices) {
      const opt = document.createElement("option");
      opt.value = ch.id;
      opt.textContent = ch.label;
      if (report.clip && report.clip.id === ch.id) opt.selected = true;
      select.append(opt);
    }
    select.addEventListener("change", () => {
      motionTabState.clipId = select.value;
      const target = clipOf(select.value);
      if (target) selectClip(target.id);
      else renderMotionTab(panel, null, true);
    });
    picker.append(select);
    head.append(picker);
  }
  nodes.push(head);

  // Live execution banner when this clip is actively rendering
  if (activeJob) {
    const live = document.createElement("div");
    live.className = "mp-live";
    const row = document.createElement("div");
    row.className = "mp-live-row";
    const dot = document.createElement("span");
    dot.className = "mp-live-dot";
    const stageText = document.createElement("b");
    stageText.textContent = activeJob.stage || "正在处理动作迁移…";
    const nodeTag = document.createElement("span");
    nodeTag.className = "mp-live-node";
    nodeTag.textContent = (activeJob.max ? "步骤 " + (activeJob.step || 0) + "/" + activeJob.max + " · " : "")
      + (activeJob.node ? "#" + activeJob.node : "");
    row.append(dot, stageText, nodeTag);
    live.append(row);
    if (activeJob.max > 0) {
      const track = document.createElement("div");
      track.className = "mp-live-track";
      const fill = document.createElement("div");
      fill.className = "mp-live-fill";
      fill.style.width = Math.min(100, Math.round((activeJob.progress || 0) * 100)) + "%";
      track.append(fill);
      live.append(track);
    }
    nodes.push(live);
  }

  async function clearMotionCache(kind, file, label) {
    try {
      const res = await postJson("/project/" + state.folder + "/motion/cache/clear", { kind, file: file || "" });
      toast(res.removed ? "已清理" + label + " (" + res.removed + " file" + (res.removed === 1 ? "" : "s") + ")." : "没有可清理的缓存文件。");
      motionTabState.report = null;
      renderMotionTab($("inspBody"), inspectedClip, true);
    } catch (error) {
      toast(error.message, true);
    }
  }

  // Pipeline stage cards
  if (report.clip && Array.isArray(report.clip.stages) && report.clip.stages.length) {
    const stagesWrap = document.createElement("div");
    stagesWrap.className = "mp-stages";
    report.clip.stages.forEach((stage, idx) => {
      const isRunning = Boolean(liveStageId && liveStageId === stage.id);
      const effectiveStatus = isRunning ? "running" : (stage.status || "ready");
      const card = document.createElement("div");
      card.className = "mp-stage is-" + effectiveStatus;
      card.dataset.stage = stage.id;

      const top = document.createElement("div");
      top.className = "mp-stage-top";
      const idBox = document.createElement("div");
      idBox.className = "mp-stage-id";
      const num = document.createElement("span");
      num.className = "mp-stage-num";
      num.textContent = String(idx + 1);
      const titles = document.createElement("div");
      titles.className = "mp-stage-titles";
      const title = document.createElement("b");
      title.textContent = stage.title;
      const comp = document.createElement("span");
      comp.className = "mp-stage-comp";
      const nodeIds = (stage.nodes || []).length ? " · " + stage.nodes.map((n) => "#" + n).join(" ") : "";
      comp.textContent = (stage.component || "") + nodeIds;
      comp.title = comp.textContent;
      titles.append(title, comp);
      idBox.append(num, titles);

      const pill = document.createElement("span");
      pill.className = "mp-pill " + effectiveStatus;
      pill.textContent = isRunning ? (activeJob.stage || "处理中") : (stage.badge || effectiveStatus);
      top.append(idBox, pill);
      card.append(top);

      if (stage.detail) {
        const detail = document.createElement("p");
        detail.className = "mp-stage-detail";
        detail.textContent = stage.detail;
        card.append(detail);
      }

      if (stage.coverage && stage.coverage.total > 0) {
        const cov = document.createElement("div");
        cov.className = "mp-cov";
        const track = document.createElement("div");
        track.className = "mp-cov-track";
        const total = stage.coverage.total;
        for (const [a, b] of stage.coverage.spans || []) {
          const span = document.createElement("span");
          span.className = "mp-cov-span";
          span.style.left = ((a / total) * 100).toFixed(2) + "%";
          span.style.width = (Math.max(1, b - a) / total * 100).toFixed(2) + "%";
          span.title = "已缓存帧 " + a + "–" + (b - 1);
          track.append(span);
        }
        const meta = document.createElement("div");
        meta.className = "mp-cov-meta";
        const pct = Math.round((stage.coverage.cached / total) * 100);
        const left = document.createElement("span");
        left.textContent = "缓存范围：" + stage.coverage.cached + "/" + total + "f (" + pct + "%)";
        const right = document.createElement("span");
        right.textContent = (stage.coverage.spans || []).map(([a, b]) => a + "–" + (b - 1)).join(", ");
        meta.append(left, right);
        cov.append(track, meta);
        card.append(cov);
      }

      if (Array.isArray(stage.windows) && stage.windows.length) {
        const wins = document.createElement("div");
        wins.className = "mp-windows";
        for (const w of stage.windows) {
          const chip = document.createElement("span");
          chip.className = "mp-win-chip";
          chip.textContent = "W" + w.index + " " + w.start + "–" + Math.max(w.start, w.end - 1)
            + (w.overlap ? " (+" + w.overlap + "f)" : "");
          wins.append(chip);
        }
        card.append(wins);
      }

      // Visual output inspection per stage
      if (stage.id === "cutout" && (stage.preview_url || stage.original_url)) {
        const box = document.createElement("div");
        box.className = "mp-preview-box";
        const pair = document.createElement("div");
        pair.className = "mp-cutout-pair";
        const addThumb = (url, label) => {
          const holder = document.createElement("div");
          holder.className = "mp-cutout-card";
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "mp-preview-btn";
          btn.title = "查看" + label;
          const img = document.createElement("img");
          img.src = url;
          img.alt = label;
          img.loading = "lazy";
          btn.append(img);
          btn.addEventListener("click", () => openMotionPreview(url, stage.title + " · " + label, stage.detail || ""));
          const cap = document.createElement("span");
          cap.textContent = label;
          holder.append(btn, cap);
          pair.append(holder);
        };
        if (stage.original_url) addThumb(stage.original_url, "Original");
        if (stage.preview_url) addThumb(stage.preview_url, "SAM3 Cutout");
        box.append(pair);
        if (stage.cache) {
          const foot = document.createElement("div");
          foot.className = "mp-preview-foot";
          const note = document.createElement("span");
          note.textContent = "多次生成复用的抠图缓存";
          const clearBtn = document.createElement("button");
          clearBtn.type = "button";
          clearBtn.className = "mp-link danger";
          clearBtn.textContent = "清理缓存";
          clearBtn.addEventListener("click", () => clearMotionCache(stage.cache.kind, stage.cache.file, "character cutout cache"));
          foot.append(note, clearBtn);
          box.append(foot);
        }
        card.append(box);
      } else if (stage.preview_url) {
        const box = document.createElement("div");
        box.className = "mp-preview-box";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mp-preview-btn";
        btn.title = "点击查看原图";
        const img = document.createElement("img");
        img.src = stage.preview_url;
        img.alt = stage.title + "预览";
        img.loading = "lazy";
        btn.append(img);
        const legend = stage.id === "segmentation"
          ? "Cyan: raw SAM 3.1 mask · Amber: expanded edit halo"
          : stage.id === "pose"
            ? "RT-DETR + SDPose 18-joint skeleton overlay"
            : "Active rendered take filmstrip";
        btn.addEventListener("click", () => openMotionPreview(stage.preview_url, stage.title, legend));
        box.append(btn);
        const foot = document.createElement("div");
        foot.className = "mp-preview-foot";
        const cap = document.createElement("span");
        cap.textContent = legend;
        const acts = document.createElement("div");
        acts.className = "mp-mini-actions";
        const zoomBtn = document.createElement("button");
        zoomBtn.type = "button";
        zoomBtn.className = "mp-link";
        zoomBtn.textContent = "查看";
        zoomBtn.addEventListener("click", () => openMotionPreview(stage.preview_url, stage.title, legend));
        acts.append(zoomBtn);
        if (stage.cache) {
          const clearBtn = document.createElement("button");
          clearBtn.type = "button";
          clearBtn.className = "mp-link danger";
          clearBtn.textContent = "清除";
          clearBtn.addEventListener("click", () => clearMotionCache(stage.cache.kind, stage.cache.file, stage.title.toLowerCase() + " cache"));
          acts.append(clearBtn);
        }
        foot.append(cap, acts);
        box.append(foot);
        card.append(box);
      }

      stagesWrap.append(card);
    });
    nodes.push(stagesWrap);
  } else {
    const empty = document.createElement("p");
    empty.className = "mp-empty";
    empty.textContent = "项目中还没有动作迁移或原始素材。导入视频并选择「动作迁移」后，即可在这里查看各个步骤与中间结果。";
    nodes.push(empty);
  }

  // Project-wide stored caches inventory
  const cacheDetails = document.createElement("details");
  cacheDetails.className = "section";
  cacheDetails.open = true;
  const cacheSummary = document.createElement("summary");
  cacheSummary.textContent = "现有缓存";
  const cacheCount = document.createElement("span");
  cacheCount.className = "filled";
  const totalBytes = (report.caches || []).reduce((acc, c) => acc + (c.size_bytes || 0), 0);
  cacheCount.textContent = (report.caches || []).length
    ? report.caches.length + " · " + formatMotionBytes(totalBytes)
    : "空";
  cacheSummary.append(cacheCount);
  cacheDetails.append(cacheSummary);

  if ((report.caches || []).length) {
    const list = document.createElement("ul");
    list.className = "mp-cache-list";
    for (const c of report.caches) {
      const li = document.createElement("li");
      li.className = "mp-cache-row";
      const tag = document.createElement("span");
      tag.className = "mp-cache-tag " + c.kind;
      tag.textContent = c.kind === "mask" ? "SAM3" : c.kind === "pose" ? "姿态" : "抠图";
      const info = document.createElement("div");
      info.className = "mp-cache-info";
      const b = document.createElement("b");
      b.textContent = c.label || c.cache_file;
      const small = document.createElement("small");
      small.textContent = (c.total_frames ? c.cached_frames + "/" + c.total_frames + "f · " : "") + formatMotionBytes(c.size_bytes);
      info.append(b, small);
      li.append(tag, info);
      if (c.preview_url) {
        const viewBtn = document.createElement("button");
        viewBtn.type = "button";
        viewBtn.className = "mp-link";
        viewBtn.textContent = "查看";
        viewBtn.addEventListener("click", () => openMotionPreview(c.preview_url, (c.label || "Cache") + " · " + tag.textContent, c.cache_file || ""));
        li.append(viewBtn);
      }
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mp-link danger";
      delBtn.textContent = "清除";
      delBtn.addEventListener("click", () => clearMotionCache(c.kind, c.file, (c.label || c.kind) + " cache"));
      li.append(delBtn);
      list.append(li);
    }
    cacheDetails.append(list);
    const clearAll = document.createElement("button");
    clearAll.type = "button";
    clearAll.className = "quiet";
    clearAll.textContent = "清理全部动作迁移缓存";
    clearAll.addEventListener("click", () => clearMotionCache("all", "", "all motion caches"));
    cacheDetails.append(clearAll);
  } else {
    const none = document.createElement("p");
    none.className = "hint";
    none.textContent = "首次处理会自动缓存 SAM 3.1 遮罩、RT-DETR + SDPose 关键点和角色抠图，分段时可复用。";
    cacheDetails.append(none);
  }
  nodes.push(cacheDetails);

  // Pipeline models checklist
  const modelDetails = document.createElement("details");
  modelDetails.className = "section";
  const installedCount = (report.models || []).filter((m) => m.installed).length;
  const totalModels = (report.models || []).length;
  modelDetails.open = installedCount < totalModels;
  const modelSummary = document.createElement("summary");
  modelSummary.textContent = "流程模型";
  const modelCount = document.createElement("span");
  modelCount.className = "filled";
  modelCount.textContent = installedCount + "/" + totalModels + "已就绪";
  modelSummary.append(modelCount);
  modelDetails.append(modelSummary);

  const modelList = document.createElement("ul");
  modelList.className = "mp-model-list";
  for (const m of report.models || []) {
    const li = document.createElement("li");
    li.className = "mp-model-row";
    const dot = document.createElement("span");
    dot.className = "mp-model-dot" + (m.installed ? "" : " missing");
    const name = document.createElement("span");
    name.className = "mp-model-name";
    name.textContent = m.title;
    name.title = m.title;
    const st = document.createElement("span");
    st.className = "mp-model-state";
    st.textContent = m.installed ? "已就绪" : (m.bytes ? gb(m.bytes) : "缺失");
    li.append(dot, name, st);
    modelList.append(li);
  }
  modelDetails.append(modelList);
  const manageBtn = document.createElement("button");
  manageBtn.type = "button";
  manageBtn.className = "quiet";
  manageBtn.textContent = "管理模型…";
  manageBtn.addEventListener("click", () => openModels(null));
  modelDetails.append(manageBtn);
  nodes.push(modelDetails);

  panel.replaceChildren(...nodes);
}

function spriteSection(clip) {
  const config = clip.sprite;
  const label = document.createElement("label");
  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.dataset.key = "Enable Sprite Draft";
  toggle.checked = Boolean(config);
  label.className = "sprite-enable";
  label.append(toggle, "Enable Sprite Draft");
  function update(next) {
    const maxGuide = ((next && next.frames) || 39) - 2;
    if (next && clip.mid_guides?.some(g => g.frame > maxGuide)) {
      toggle.checked = Boolean(config);
      toast("请先移动或移除第" + maxGuide + "帧之后的参考图，再更新精灵动画草稿。", true);
      return;
    }
    checkpoint();
    if (next) clip.sprite = next;
    else delete clip.sprite;
    resizePlanned(clip);
    save();
    renderBin();
    renderInspector();
  }
  toggle.onchange = () => update(toggle.checked ? { direction: "S", camera: "rpg", poses: 7, canvas: "square" } : null);
  const children = [label];
  if (config) {
    const spriteFrames = config.frames || 39;
    const guides = new Map();
    function addGuide(asset, title) {
      const ref = { file: asset.file, subfolder: asset.subfolder || "" };
      guides.set(JSON.stringify(ref), title);
    }
    if (config.guide) addGuide(config.guide, config.guide.file);
    for (const other of state.project.clips) {
      if (other.id === clip.id) continue;
      for (const [index, take] of (other.takes || []).entries()) {
        if (take.file && take.frames >= spriteFrames) addGuide(take, other.name + " · take " + (index + 1));
      }
    }
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "在角色库标记正面、侧面、背面、左侧等角度。若要使用其他动作参考，请至少导入" + spriteFrames + "帧（24 fps）。";
    children.push(
      spriteChoice("朝向", [["S", "South"], ["E", "East"], ["N", "North"], ["W", "West"],
        ["NE", "Northeast"], ["NW", "Northwest"], ["SE", "Southeast"], ["SW", "Southwest"]],
        config.direction, direction => update({ ...config, direction })),
      spriteChoice("查看", [["rpg", "RPG · 45°"], ["overhead", "Overhead · 90°"], ["level", "Eye level"]],
        config.camera, camera => update({ ...config, camera })),
      spriteChoice("画布", [["square", "Square · 512×512"], ["portrait", "Portrait · 256×384"], ["landscape", "Landscape · 384×256"]],
        config.canvas || "portrait", canvas => update({ ...config, canvas })),
      spriteChoice("时长", [["39", "39 frames · 1.6 s"], ["56", "56 frames · 2.3 s"], ["73", "73 frames · 3.0 s"]],
        String(spriteFrames), value => {
          const next = { ...config };
          const n = Number(value);
          if (n !== 39) next.frames = n;
          else delete next.frames;
          update(next);
        }),
      spriteChoice("循环姿势数", Array.from({ length: 9 }, (_, i) => [String(i + 4), String(i + 4)]),
        String(config.poses), poses => update({ ...config, poses: Number(poses) })),
      spriteChoice("动作参考", [["", "Built-in jog"], ["idle", "Idle · planted stance"], ["prompt", "Use shot prompt"], ...guides],
        config.guide ? JSON.stringify({ file: config.guide.file, subfolder: config.guide.subfolder || "" }) : (config.motion || ""), key => {
          const next = { ...config };
          delete next.guide;
          delete next.motion;
          if (key !== "prompt") { delete next.animation; delete next.loop; }
          if (key === "prompt" || key === "idle") next.motion = key;
          else if (key) next.guide = JSON.parse(key);
          update(next);
        }),
      spriteChoice("抠图", [["auto", "Auto · prefer BiRefNet"], ["edge", "Background key"]],
        config.cutout || "auto", cutout => update({ ...config, cutout })),
      spriteChoice("边缘", [["soft", "Soft · smooth edge"], ["hard", "Hard · pixel art, no half-transparent pixels"]],
        config.alpha || "soft", alpha => {
          const next = { ...config };
          if (alpha === "hard") next.alpha = "hard";
          else delete next.alpha;
          update(next);
        }),
      spriteChoice("背景", [["white", "White"], ["green", "Green"], ["blue", "Blue"]],
        config.backdrop || "white", backdrop => {
          const next = { ...config };
          if (backdrop !== "white") next.backdrop = backdrop;
          else delete next.backdrop;
          update(next);
        }),
      ...(config.animation ? [spriteChoice("播放次数", [["once", "Once · a gesture"], ["loop", "As a cycle · steady speed"]],
        config.loop ? "loop" : "once", plays => {
          const next = { ...config };
          if (plays === "loop") next.loop = true;
          else delete next.loop;
          update(next);
        })] : []),
      spriteChoice("深度", [["off", "Off"], ["on", "On · needs Depth Pro 2 installed"]],
        config.depth || "off", depth => {
          const next = { ...config };
          if (depth === "on") next.depth = "on";
          else delete next.depth;
          update(next);
        }), hint,
    );
    if (config.self_pin) {
      const pinNote = document.createElement("p");
      pinNote.className = "hint";
      pinNote.textContent = "循环首尾锚定：" + config.self_pin.file + "（步距 " + config.self_pin.stride + ").";
      const clearPin = document.createElement("button");
      clearPin.type = "button";
      clearPin.className = "quiet";
      clearPin.textContent = "清除首尾锚定";
      clearPin.onclick = () => {
        const next = { ...config };
        delete next.self_pin;
        update(next);
      };
      children.push(pinNote, clearPin);
    }
    const open = document.createElement("button");
    open.className = "quiet";
    open.textContent = "在精灵动画中打开";
    open.onclick = () => spritesRoom.openClip(clip);
    children.push(open);
  }
  return disclosure("精灵动画草稿", Boolean(config), config ? config.direction + " · " + config.poses + "个姿势" : "", children);
}

const spriteExports = new Map();

function spritePlayback(clip, take) {
  let sheet = take.sprite;
  const folder = state.folder;
  const preference = ["h3take.sprite-size", folder, clip.id, take.id].join(".");
  const preview = document.createElement("div");
  preview.className = "sprite-loop";
  preview.style.width = preview.style.height = sheet.tile + "px";
  preview.role = "img";
  preview.setAttribute("aria-label", "按游戏尺寸预览循环");
  const frames = () => [{ backgroundPositionX: "0px" }, { backgroundPositionX: -(sheet.tile * sheet.poses) + "px" }];
  const timing = () => ({ duration: 1000 * sheet.poses / sheet.fps, easing: "steps(" + sheet.poses + ", end)", iterations: Infinity });
  const animation = preview.animate(frames(), timing());
  const play = document.createElement("button");
  play.type = "button";
  play.className = "quiet";
  function playback(running) {
    if (running) animation.play();
    else animation.pause();
    play.textContent = running ? "暂停循环" : "播放循环";
  }
  playback(!window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  play.onclick = () => playback(animation.playState !== "running");
  const download = document.createElement("a");
  download.textContent = "下载 PNG";
  let outputStyle = "illustrated";
  function show(style) {
    outputStyle = style;
    download.download = sheet[style];
    download.href = viewUrl(sheet[style], sheet.subfolder || take.subfolder);
    preview.style.backgroundImage = "url(" + download.href + ")";
  }
  show("illustrated");
  const style = spriteChoice("输出风格", [["illustrated", "Illustrated"], ["indexed", "Indexed · 15 colors"]],
    "illustrated", show);
  const controls = document.createElement("div");
  controls.className = "sprite-loop-actions";
  controls.append(play, download);
  const stage = document.createElement("div");
  stage.className = "sprite-loop-stage";
  stage.append(preview);
  const info = document.createElement("p");
  info.className = "hint";
  info.setAttribute("aria-live", "polite");
  const describe = () => sheet.poses + " frames · " + sheet.fps + " fps" + (sheet.cutout ? " · " + sheet.cutout + (sheet.depth ? " + depth" : "") : "");
  info.textContent = describe();
  let request = 0;
  const size = spriteChoice("导出尺寸", [64, 128, 160, 256].map(n => [String(n), n + " px"]), String(sheet.tile), changeExport);
  const rate = spriteChoice("帧率", [["", "Original · " + sheet.fps + " fps"], ["24", "24 fps"]], "", changeExport);
  const tileSelect = size.querySelector("select");
  const rateSelect = rate.querySelector("select");
  let appliedRate = "";
  function remember() {
    try {
      localStorage.setItem(preference, tileSelect.value);
      localStorage.setItem(preference + ".fps", rateSelect.value);
    } catch (_) {}
  }
  async function changeExport() {
    const ticket = ++request;
    const tile = Number(tileSelect.value), fps = Number(rateSelect.value) || null;
    const key = [preference, tile, fps || "original"].join(".");
    remember();
    try {
      let result = take.sprite;
      if (tile !== result.tile || fps) {
        info.textContent = "正在准备" + tile + "px PNG 序列…";
        download.hidden = true;
        if (!spriteExports.has(key)) {
          const pending = postJson("/project/" + folder + "/sprite-export", { clip: clip.id, take: take.id, tile, fps });
          spriteExports.set(key, pending.catch(error => { spriteExports.delete(key); throw error; }));
        }
        result = await spriteExports.get(key);
      }
      if (ticket !== request) return;
      sheet = result;
      appliedRate = rateSelect.value;
      preview.style.width = preview.style.height = sheet.tile + "px";
      animation.effect.setKeyframes(frames());
      animation.effect.updateTiming(timing());
      show(outputStyle);
      info.textContent = describe();
    } catch (error) {
      if (ticket !== request) return;
      tileSelect.value = String(sheet.tile);
      rateSelect.value = appliedRate;
      if (tileSelect.isConnected) {
        remember();
        info.textContent = error.message;
      }
    } finally {
      if (ticket === request) download.hidden = false;
    }
  }
  try {
    const remembered = localStorage.getItem(preference);
    if (["64", "128", "160", "256"].includes(remembered)) tileSelect.value = remembered;
    if (localStorage.getItem(preference + ".fps") === "24") rateSelect.value = "24";
  } catch (_) {}
  if (Number(tileSelect.value) !== sheet.tile || rateSelect.value) changeExport();
  return section("精灵动画循环", [size, rate, style, stage, controls, info]);
}

function midGuideLimits(clip, seconds = clip.seconds) {
  const link = clip.link;
  const length = link ? linkedFrames(link, seconds) : clip.sprite ? (clip.sprite.frames || 39) : snapFrames(seconds);
  let first = 1, last = length - 2, limit = 8;
  if (link?.mode === "extend_after" || link?.mode === "bridge") first = link.hold;
  if (link?.mode === "extend_before") last = length - link.hold - 1;
  if (link?.mode === "bridge" && !arrivesOnPin(link)) {
    last = length - endHold(link) - 1;
    if (endHold(link) === link.hold) limit--;
  }
  return { first, last, limit };
}

// Source frames are zero-based. A selected placement wins in a transition if it covers the
// playhead, even when another placement of this same shot is also on screen.
function guideFrameAtPlayhead(clip) {
  if (viewing()) return viewing().id === clip.id ? Math.round(state.sourceFrame) : null;
  const covers = (i) => i?.clip === clip.id && state.playhead >= i.start && state.playhead < itemEnd(i);
  const item = state.project.timeline.find((i) => i.id === state.item && covers(i)) || state.project.timeline.find(covers);
  return item ? Math.min(item.out - 1, Math.round(item.in + (state.playhead - item.start) * speedOf(item))) : null;
}

function updateGuideLimits(section, clip) {
  const { first, last, limit } = midGuideLimits(clip);
  section.querySelector(".hint").textContent = "最多使用" + limit + "张参考图，源帧范围为" + first + "–" + last
    + ". A guide steers the next render near its frame. It can cause a brief hold or jump.";
  for (const input of section.querySelectorAll("input")) {
    input.min = first;
    input.max = last;
  }
}

function midGuidesSection(clip) {
  const folder = state.folder;
  const guides = clip.mid_guides || [];
  const hint = document.createElement("p");
  hint.className = "hint";
  const number = (label, value) => {
    const input = document.createElement("input");
    input.type = "number"; input.step = "1";
    input.setAttribute("aria-label", label);
    input.value = value;
    return input;
  };
  const where = number("New guide source frame", "");
  where.placeholder = "播放头";
  const bar = document.createElement("div");
  bar.className = "mid-guide-add";
  const label = document.createElement("label");
  label.append("Source frame ", where);
  const act = (label, run) => {
    const button = document.createElement("button");
    button.type = "button"; button.className = "quiet"; button.textContent = label;
    button.onclick = run;
    return button;
  };
  function check(current, frame, previous) {
    const { first, last, limit } = midGuideLimits(current);
    if (!Number.isInteger(frame) || frame < first || frame > last)
      throw new Error("将播放头移到此镜头内，或输入源帧位置，起始为" + first + " to " + last + ".");
    const existing = current.mid_guides || [];
    if (!previous && existing.length >= limit) throw new Error("此镜头最多使用" + limit + "张中间帧参考图。");
    if (existing.some((g) => g.frame === frame && g.frame !== previous?.frame)) throw new Error("这一帧已有参考图。");
  }
  function change(previous, frame, asset) {
    const current = clipOf(clip.id);
    if (state.folder !== folder || !current) return;
    const rows = current.mid_guides || [];
    if (previous && !rows.some((g) => g.frame === previous.frame && g.file === previous.file && g.subfolder === previous.subfolder))
      throw new Error("参考图已更改，请重新选择。");
    if (asset) check(current, frame, previous);
    checkpoint();
    const next = rows.filter((g) => g.frame !== previous?.frame);
    if (asset) next.push({ frame, file: asset.file, subfolder: asset.subfolder || "" });
    if (next.length) current.mid_guides = next.sort((a, b) => a.frame - b.frame);
    else delete current.mid_guides;
    save();
    renderInspector();
  }
  async function add(kind, file) {
    try {
      const frame = where.value === "" ? guideFrameAtPlayhead(clip) : Number(where.value);
      check(clipOf(clip.id), frame, null);
      let asset;
      if (kind === "upload") {
        file = file || await pickFile($("frameFile"));
        if (!file || state.folder !== folder) return;
        if (!/\.(png|jpe?g|webp)$/i.test(file.name)) throw new Error("请选择 PNG、JPEG 或 WebP 格式的参考图。");
        asset = await uploadPicture(file);
      } else {
        const selectedFrame = guideFrameAtPlayhead(clip);
        const selectedTake = activeTake(clip);
        const target = selectedFrame !== null && selectedTake ? { take: selectedTake, frame: selectedFrame } : noteTarget();
        if (!target) throw new Error("将播放头移到已生成的画面，或上传参考图。");
        asset = await postJson("/project/" + folder + "/grab", { file: target.take.file, subfolder: target.take.subfolder, frame: target.frame });
      }
      change(null, frame, asset);
    } catch (error) { toast(error.message, true); }
  }
  const capture = act("Use playhead frame", () => add("grab"));
  capture.classList.add("capture-mid-guide");
  bar.append(label, act("Upload image", () => add("upload")), capture);
  dropTarget(bar, (file) => add("upload", file));
  const rows = guides.map((guide) => {
    const row = document.createElement("div");
    row.className = "mid-guide-row";
    const picture = inputPicture(clip, guide.frame, guide, "参考图位于第 " + guide.frame);
    const at = number("Guide source frame " + guide.frame, guide.frame);
    at.onchange = () => {
      try { change(guide, at.value === "" ? null : Number(at.value), guide); }
      catch (error) { at.value = guide.frame; toast(error.message, true); }
    };
    const remove = iconButton("close", "移除参考图，帧号：" + guide.frame, () => {
      try { change(guide, null, null); } catch (error) { toast(error.message, true); }
    });
    row.append(picture, "Frame", at, remove);
    return row;
  });
  const section = disclosure("中间帧参考图（实验性）", guides.length > 0, guides.length ? guides.length + "已设置" : "", [hint, bar, ...rows], "picture");
  section.classList.add("mid-guides");
  updateGuideLimits(section, clip);
  return section;
}

function addStyleMarker(clip = null) {
  const item = itemAt(state.playhead);
  clip = clip || viewing() || (item && clipOf(item.clip)) || clipOf(state.clip);
  if (!clip || clip.kind === "footage") return toast("将播放头移到已生成的镜头内，再添加风格标记。");
  const length = plannedFrames(clip);
  const frame = Math.max(0, Math.min(length - 1, Math.round(viewing() === clip ? state.sourceFrame
    : item?.clip === clip.id ? item.in + (state.playhead - item.start) * speedOf(item) : 0)));
  const placement = item?.clip === clip.id ? item : sorted().find(row => row.clip === clip.id);
  if ((clip.style_markers || []).some(marker => marker.frame === frame)) return editStyleMarker(clip, frame, placement);
  if ((clip.style_markers || []).length >= 32) return toast("一个镜头最多可添加 32 个风格标记。", true);
  checkpoint();
  const markers = clip.style_markers || (clip.style_markers = []);
  if (!markers.length && frame > 0) markers.push({ frame: 0, name: "Project look", style: state.project.style || "" });
  const preceding = markers.findLast(marker => marker.frame < frame);
  markers.push({ frame, name: "New look", style: preceding?.style ?? state.project.style ?? "" });
  markers.sort((a, b) => a.frame - b.frame);
  save();
  editStyleMarker(clip, frame, placement);
}

function editStyleMarker(clip, frame, item, seekMarker = false) {
  state.styleMarker = { clip: clip.id, frame };
  state.tab = item ? "timeline" : "shot";
  selectClip(clip.id, item?.id ?? null);
  if (seekMarker && item) seek(item.start + (frame - item.in) / speedOf(item));
  showWorkspacePanel("inspector");
  const editor = revealInspectorControl(".style-marker-editor input");
  editor?.focus();
}

function removeStyleMarker(clip, frame) {
  const current = clipOf(clip.id);
  if (!current?.style_markers?.some(marker => marker.frame === frame)) return;
  checkpoint();
  current.style_markers = current.style_markers.filter(marker => marker.frame !== frame);
  if (state.styleMarker?.clip === current.id && state.styleMarker.frame === frame) state.styleMarker = null;
  save();
  renderTimeline();
  renderInspector();
}

function styleMarkersSection(clip) {
  const markers = clip.style_markers || [];
  const hint = document.createElement("p");
  hint.className = "style-experiment";
  hint.textContent = "标记决定镜头逐渐转向的风格。编辑后请重新生成。";
  const add = document.createElement("button");
  add.className = "quiet";
  add.textContent = "在播放头处添加";
  add.onclick = () => addStyleMarker(clip);
  if (!markers.length) return section("风格标记（实验性）", [hint, add]);
  const selected = (state.styleMarker?.clip === clip.id
    ? markers.find(marker => marker.frame === state.styleMarker.frame) : null) || markers[0];
  const markersList = document.createElement("div");
  markersList.className = "style-marker-list";
  markersList.setAttribute("aria-label", "风格标记");
  markersList.append(...markers.map(marker => {
    const button = document.createElement("button");
    button.className = "quiet";
    button.textContent = (marker.name || "风格") + " · " + marker.frame;
    button.setAttribute("aria-pressed", String(marker === selected));
    button.onclick = () => {
      state.styleMarker = { clip: clip.id, frame: marker.frame };
      renderInspector();
      renderStyleMarkers();
      revealInspectorControl(".style-marker-editor input")?.focus();
    };
    return button;
  }));
  const form = document.createElement("form");
  form.className = "style-marker-editor";
  const name = plainField("Marker name", selected.name || "Style");
  name.input.maxLength = 80;
  const frame = plainField("Source frame", selected.frame, { type: "number" });
  Object.assign(frame.input, { min: 0, max: plannedFrames(clip) - 1, step: 1, required: true });
  const style = plainField("Style prompt", selected.style, { area: true });
  style.input.maxLength = 12000;
  const library = document.createElement("select");
  library.setAttribute("aria-label", "风格预设");
  library.append(new Option("选择风格…", ""), ...state.looks.map(look => new Option(look.name, look.id)));
  library.onchange = () => {
    const look = state.looks.find(row => row.id === library.value);
    if (look) {
      name.input.value = look.name;
      style.input.value = look.style;
    }
  };
  const actions = document.createElement("div");
  actions.className = "style-marker-actions";
  const apply = document.createElement("button");
  apply.className = "primary";
  apply.textContent = "保存标记";
  const remove = trashButton("移除风格标记", () => removeStyleMarker(clip, selected.frame));
  remove.type = "button";
  actions.append(apply, remove);
  const error = document.createElement("p");
  error.className = "field-error";
  error.setAttribute("role", "status");
  form.oninput = () => { error.textContent = ""; };
  form.onsubmit = (event) => {
    event.preventDefault();
    const at = frame.input.valueAsNumber;
    const current = clipOf(clip.id);
    const marker = current?.style_markers?.find(point => point.frame === selected.frame);
    if (!marker) return;
    const others = current.style_markers.filter(point => point !== marker);
    if (others.some(point => point.frame === at)) {
      error.textContent = "此帧已有标记，帧号：" + at + ".";
      frame.input.focus();
      return;
    }
    const styles = new Set([...others.map(point => point.style.trim()), style.input.value.trim()]);
    if (at !== 0 && !others.some(point => point.frame === 0)) styles.add((state.project.style || "").trim());
    if (styles.size > 4) {
      error.textContent = "一个镜头最多可融合四种风格，包含起始风格。";
      return;
    }
    checkpoint();
    Object.assign(marker, { name: name.input.value.trim() || "Style", frame: at, style: style.input.value.trim() });
    current.style_markers.sort((a, b) => a.frame - b.frame);
    state.styleMarker = { clip: clip.id, frame: at };
    save();
    renderTimeline();
    renderInspector();
    revealInspectorControl(".style-marker-editor input")?.focus();
  };
  const pair = document.createElement("div");
  pair.className = "pair";
  pair.append(name.wrap, frame.wrap);
  form.append(pair, library, style.wrap, error, actions);
  return section("风格标记（实验性）", [hint, add, markersList, form]);
}

function renderStyleMarkers() {
  const lane = $("laneStyle");
  if (managedWorkflowMode()) {
    lane.replaceChildren();
    return;
  }
  const markers = [];
  for (const item of sorted()) {
    const clip = clipOf(item.clip);
    for (const [index, marker] of (clip?.style_markers || []).entries()) {
      if (marker.frame < item.in || marker.frame >= item.out) continue;
      const at = item.start + (marker.frame - item.in) / speedOf(item);
      const button = document.createElement("button");
      button.className = "style-marker";
      button.dataset.styleItem = item.id;
      button.dataset.styleFrame = marker.frame;
      button.style.left = px(at) + "px";
      const next = clip.style_markers[index + 1];
      button.style.maxWidth = Math.max(12, Math.min(140, px(((next?.frame ?? item.out) - marker.frame) / speedOf(item)) - 2)) + "px";
      button.textContent = marker.name || "风格";
      button.setAttribute("aria-label", (marker.name || "风格") + "，帧号 " + marker.frame);
      button.setAttribute("aria-pressed", String(state.styleMarker?.clip === clip.id && state.styleMarker.frame === marker.frame));
      button.title = "拖动移动，点击编辑" + (marker.name || "style") + "，帧号 " + marker.frame;
      button.addEventListener("click", () => editStyleMarker(clip, marker.frame, item, true));
      button.addEventListener("pointerdown", event => {
        if (event.button !== 0) return;
        const folder = state.folder, origin = marker.frame;
        const min = Math.max(item.in, (clip.style_markers[index - 1]?.frame ?? -1) + 1);
        const max = Math.min(item.out - 1, (next?.frame ?? Infinity) - 1);
        let frame = origin;
        button.setPointerCapture(event.pointerId);
        const move = nextEvent => {
          if (nextEvent.pointerId !== event.pointerId || state.folder !== folder) return;
          const delta = nextEvent.clientX - event.clientX;
          frame = Math.abs(delta) < 3 ? origin
            : Math.max(min, Math.min(max, Math.round(origin + delta * speedOf(item) / state.zoom)));
          button.style.left = px(item.start + (frame - item.in) / speedOf(item)) + "px";
          button.classList.toggle("dragging", frame !== origin);
        };
        const finish = endEvent => {
          if (endEvent.pointerId !== event.pointerId) return;
          button.removeEventListener("pointermove", move);
          button.removeEventListener("pointerup", finish);
          button.removeEventListener("lostpointercapture", finish);
          button.classList.remove("dragging");
          button.style.left = px(at) + "px";
          if (endEvent.type !== "pointerup" || state.folder !== folder || frame === origin) return;
          const current = clipOf(clip.id);
          const live = current?.style_markers?.find(point => point.frame === origin);
          if (!live || current.style_markers.some(point => point.frame === frame)) return;
          checkpoint();
          live.frame = frame;
          save();
          editStyleMarker(current, frame, item, true);
        };
        button.addEventListener("pointermove", move);
        button.addEventListener("pointerup", finish);
        button.addEventListener("lostpointercapture", finish);
      });
      markers.push(button);
    }
  }
  lane.replaceChildren(...markers);
}

/* Frame strips and waveforms, made once per render on the server */

const peakCache = new Map();
const spectrumCache = new Map();

async function ensureStrips() {
  const project = state.project;
  for (const clip of project.clips) {
    for (const take of clip.takes) {
      if (take.strip || state.project !== project) continue;
      try {
        take.strip = await postJson("/strip", { filename: take.file, subfolder: take.subfolder, frames: take.frames });
      } catch (_) {
        continue;
      }
      save();
      renderBin();
      renderTimeline();
    }
  }
}

async function loadPeaks(take) {
  const key = viewUrl(take.file, take.subfolder);
  if (!peakCache.has(key)) {
    peakCache.set(key, fetch(viewUrl(take.strip.peaks, take.subfolder)).then((r) => r.json()).catch(() => []));
  }
  return peakCache.get(key);
}

// Real frames from across the clip, matched to the trim and speed rather than stretched.
function fillFilm(film, item, take, height) {
  if (!take.strip) {
    film.style.backgroundImage = "url(" + viewUrl(take.poster, take.subfolder) + ")";
    return;
  }
  const { count, step, w, h } = take.strip;
  const tile = height * (w / h);
  const width = px(itemLength(item));
  const sprite = "url(" + viewUrl(take.strip.sprite, take.subfolder) + ")";
  const tiles = [];
  for (let x = 0; x < width && tiles.length < 400; x += tile) {
    const frame = item.in + ((x + tile / 2) / state.zoom) * speedOf(item);
    const index = Math.min(count - 1, Math.max(0, Math.floor(frame / step)));
    const cell = document.createElement("div");
    cell.className = "tile";
    cell.style.left = x + "px";
    cell.style.width = tile + "px";
    cell.style.backgroundImage = sprite;
    cell.style.backgroundSize = count * tile + "px " + height + "px";
    cell.style.backgroundPosition = -index * tile + "px 0";
    tiles.push(cell);
  }
  film.replaceChildren(...tiles);
}

function drawWave(canvas, item, take, height, selected, display = state.soundDisplay) {
  const width = Math.max(1, Math.round(px(itemLength(item))));
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const scale = Math.min(1, 16000 / (width * ratio));
  canvas.width = Math.max(1, Math.round(width * ratio * scale));
  canvas.height = Math.max(1, Math.round(height * ratio));
  canvas.style.width = width + "px";
  canvas.style.height = height + "px";
  if (display === "spectrogram") {
    drawSpectrogram(canvas, item, take);
    return;
  }
  if (!take.strip) return;
  loadPeaks(take).then((peaks) => {
    if (!peaks.length || !canvas.isConnected) return;
    // Each clip is drawn against its own loudest moment, so quiet takes still read.
    const loudest = Math.max(35, ...peaks);
    const context = canvas.getContext("2d");
    context.setTransform(ratio * scale, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.fillStyle = selected ? "#8fd6c8" : "#5fae9f";
    const middle = height / 2;
    for (let x = 0; x < width; x += 2) {
      const frame = item.in + (x / state.zoom) * speedOf(item);
      const value = peaks[Math.min(peaks.length - 1, Math.max(0, Math.floor(frame)))] || 0;
      const bar = Math.max(1, (value / loudest) * (height - 6));
      context.fillRect(x, middle - bar / 2, 1.4, bar);
    }
  });
}

async function drawSpectrogram(canvas, item, take) {
  const key = viewUrl(take.file, take.subfolder);
  canvas.setAttribute("aria-label", "声音频谱图：下方为低频，上方为高频");
  const status = document.createElement("span");
  status.className = "sound-status";
  status.textContent = "正在加载频谱图…";
  // drawWave is also called before an extra sound's canvas is attached to its block.
  queueMicrotask(() => { if (canvas.isConnected) canvas.after(status); });
  try {
    if (!spectrumCache.has(key)) {
      const pending = postJson("/spectrogram", { filename: take.file, subfolder: take.subfolder }).then(async ({ spectrogram }) => {
        if (!spectrogram) return null;
        const picture = new Image();
        picture.src = viewUrl(spectrogram.filename, take.subfolder);
        await picture.decode();
        return { picture, frames: spectrogram.seconds * FPS };
      });
      spectrumCache.set(key, pending);
      pending.catch(() => spectrumCache.delete(key));
      while (spectrumCache.size > 100) spectrumCache.delete(spectrumCache.keys().next().value);
    }
    const spectrum = await spectrumCache.get(key);
    if (!canvas.isConnected) return;
    if (!spectrum) { status.textContent = "无声音"; return; }
    const { picture, frames } = spectrum;
    const from = Math.max(0, Math.min(frames, item.in));
    const to = Math.max(from, Math.min(frames, item.out));
    if (to > from) canvas.getContext("2d").drawImage(picture, from / frames * picture.width, 0,
      (to - from) / frames * picture.width, picture.height, 0, 0,
      canvas.width * (to - from) / (item.out - item.in), canvas.height);
    status.remove();
  } catch (error) {
    status.textContent = "频谱图不可用";
    status.title = error.message;
  }
}

/* Extra sound: music, narration or effects on lanes of their own, under the clips' own sound. */

const SOUND_LANES = 4;
const soundOf = (id) => (state.project?.sounds || []).find((s) => s.id === id) || null;
const soundPlayers = new Map();
const trackMix = new Map();
const trackDisplay = new Map();
let audioTrackMode = null;
const trackName = track => track ? "音轨 " + (track + 1) : "声音";
const trackRow = track => state.project?.audio_tracks?.[track];
const audioDb = gain => gain > 0 ? Math.max(-60, 20 * Math.log10(gain)) : -60;
const audioGain = db => db <= -60 ? 0 : Number(Math.min(2, 10 ** (db / 20)).toFixed(6));

function trackEnvelope(row) {
  const frames = Math.max(1, sceneEnd());
  const last = row.gain_points?.at(-1)?.frame ?? 0;
  return { ...row, track: true, start: 0, frames, seconds: Math.max(frames, last) / FPS };
}

function editableTrack(track) {
  const tracks = state.project.audio_tracks ||= {};
  return tracks[track] ||= { gain: 1, gain_points: [] };
}

function gainHeight(sound, gain) {
  if (!sound.track) return gain;
  const db = audioDb(gain);
  return db < 0 ? 0.75 * (1 + db / 60) : Math.min(1, 0.75 + db / 24);
}

function gainAtHeight(sound, height) {
  if (!sound.track) return height;
  return audioGain(height < 0.75 ? 80 * height - 60 : 24 * (height - 0.75));
}

function trackVolume(track, frame = state.playhead) {
  const row = trackRow(track);
  return row ? (row.gain ?? 1) * curveLevel({ ...row, track: true }, frame) : 1;
}

function monitoredTrack(track, frame) {
  return trackAudible(track) ? heard() * trackVolume(track, frame) : 0;
}

function openTrackVolume(track) {
  if (audioTrackMode === track) {
    audioTrackMode = null;
    state.tab = "project";
  } else {
    if (viewing()) setSource(null);
    audioTrackMode = track;
    state.tab = "track";
    showWorkspacePanel("inspector");
  }
  renderTimeline();
  renderInspector();
  showFrame();
}

function trackAudible(track) {
  if (!trackMix.size) return true;
  if (trackMix.get(track)?.mute) return false;
  const extra = Number($("tlContent").dataset.lanes || 0);
  return trackMix.get(track)?.solo || ![...trackMix].some(([id, mix]) => id <= extra && mix.solo);
}

function changeSoundDisplay(track) {
  const mode = (trackDisplay.get(track) || state.soundDisplay) === "spectrogram" ? "waveform" : "spectrogram";
  trackDisplay.set(track, mode);
  if (track === 0) {
    try { localStorage.setItem("h3take.soundDisplay", mode); } catch (_) {}
  }
  renderTimeline();
}

function soundTrackHead(head, track) {
  head.classList.add("sound-head");
  head.dataset.track = track;
  const label = trackName(track);
  const name = document.createElement("span");
  name.textContent = label;
  const title = document.createElement("div");
  title.className = "sound-head-title";
  const automation = iconButton("settings", "调整轨道音量 · " + label, () => openTrackVolume(track));
  automation.dataset.trackControl = "automation";
  title.append(name, automation);
  const display = iconButton("wave", label + "显示", () => changeSoundDisplay(track));
  display.dataset.trackControl = "display";
  const controls = [display];
  for (const [key, text, letter] of [["mute", "Mute", "M"], ["solo", "Solo", "S"]]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "quiet";
    button.textContent = letter;
    button.title = text + " " + label + "（播放器）";
    button.setAttribute("aria-label", text + " " + label);
    button.dataset.trackControl = key;
    button.onclick = () => {
      const mix = trackMix.get(track) || {};
      mix[key] = !mix[key];
      trackMix.set(track, mix);
      updateTrackHeads();
      relevel();
      syncSounds();
    };
    controls.push(button);
  }
  const bar = document.createElement("div");
  bar.className = "sound-tools";
  bar.append(...controls);
  head.replaceChildren(title, bar);
}

function updateTrackHeads() {
  const active = [...document.querySelectorAll(".sound-head")];
  const anySolo = active.some(head => trackMix.get(Number(head.dataset.track))?.solo);
  for (const head of active) {
    const track = Number(head.dataset.track);
    const mix = trackMix.get(track);
    const automation = head.querySelector('[data-track-control="automation"]');
    automation.setAttribute("aria-pressed", String(audioTrackMode === track));
    automation.classList.toggle("has-automation", Boolean(trackRow(track)?.gain_points?.length));
    const spectrum = (trackDisplay.get(track) || state.soundDisplay) === "spectrogram";
    const display = head.querySelector('[data-track-control="display"]');
    display.replaceChildren(icon(spectrum ? "spectrum" : "wave"));
    display.title = spectrum ? "显示波形" : "显示频谱图";
    display.setAttribute("aria-pressed", String(spectrum));
    for (const action of ["mute", "solo"]) {
      head.querySelector('[data-track-control="' + action + '"]').setAttribute("aria-pressed", String(Boolean(mix?.[action])));
    }
    const lane = track ? $("tlContent").querySelector('.lane.extra[data-lane="' + (track - 1) + '"]') : $("laneA");
    lane?.classList.toggle("track-silent", Boolean(mix?.mute || (anySolo && !mix?.solo)));
  }
}

// The lanes follow the sounds: as many as the highest lane in use, and none in a project without extra sound.
function layoutSoundLanes(count) {
  const heads = document.querySelector(".tl-heads");
  const content = $("tlContent");
  if (Number(content.dataset.lanes || 0) !== count) {
    content.dataset.lanes = count;
    for (const old of document.querySelectorAll(".tl-head.extra, .lane.extra")) old.remove();
    for (let n = 0; n < count; n++) {
      const head = document.createElement("div");
      head.className = "tl-head extra";
      soundTrackHead(head, n + 1);
      heads.append(head);
      const lane = document.createElement("div");
      lane.className = "lane a extra";
      lane.dataset.lane = n;
      content.insertBefore(lane, $("playhead"));
    }
    const rows = count ? "28px 28px 34px minmax(56px, 2fr) minmax(36px, 1fr)" + " 42px".repeat(count) : "";
    heads.style.gridTemplateRows = rows;
    content.style.gridTemplateRows = rows;
    // The timeline grows by its extra lanes, so the picture lane keeps its height.
    document.documentElement.style.setProperty("--tl-extra", count * 42 + "px");
  }
  updateTrackHeads();
  // The lanes scroll sideways and their names do not, so the names leave room for the scrollbar under the lanes.
  heads.style.paddingBottom = $("tlScroll").offsetHeight - $("tlScroll").clientHeight + "px";
  return [...content.querySelectorAll(".lane.extra")];
}

function renderSounds() {
  const sounds = (state.project.sounds || []).filter((s) => s && typeof s.file === "string");
  const count = Math.max(0, audioTrackMode ?? 0, ...Object.keys(state.project.audio_tracks || {}).map(Number),
    ...sounds.map(sound => (sound.lane || 0) + 1));
  const lanes = layoutSoundLanes(Math.min(SOUND_LANES, count));
  const focused = document.activeElement?.dataset?.sound || null;
  const made = lanes.map(() => []);
  for (const sound of sounds) {
    const block = document.createElement("div");
    const selected = sound.id === state.sound;
    block.className = "wave sound" + (selected ? " on" : "");
    block.dataset.sound = sound.id;
    block.style.left = px(sound.start) + "px";
    block.style.width = Math.max(10, px(sound.frames)) + "px";
    block.tabIndex = 0;
    block.setAttribute("role", "button");
    block.setAttribute("aria-pressed", String(selected));
    block.setAttribute("aria-label", sound.name + "，附加音轨 " + ((sound.lane || 0) + 2) + "，位置 " + timecode(sound.start) + "（时间线）");
    const canvas = document.createElement("canvas");
    // The waveform reads the same loudness file a clip's does, made when the sound was added.
    const from = (sound.offset || 0) * FPS;
    drawWave(canvas, { in: from, out: from + sound.frames }, { file: sound.file, subfolder: sound.subfolder,
      strip: { peaks: sound.file.replace(/\.[^.]+$/, "") + ".peaks.json" } }, 30, selected, trackDisplay.get((sound.lane || 0) + 1));
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = sound.name;
    block.append(canvas, name);
    drawSoundEnvelope(block, sound, selected);
    for (const side of ["l", "r"]) {
      const edge = document.createElement("div");
      edge.className = "edge " + side;
      block.append(edge);
    }
    bindWavePoints(block, () => soundOf(sound.id), row => row, () => selectSound(sound.id));
    bindSound(block, sound.id);
    (made[Math.min(lanes.length - 1, sound.lane || 0)] || made[0]).push(block);
  }
  lanes.forEach((lane, n) => lane.replaceChildren(...made[n]));
  renderTrackAutomation(lanes);
  if (focused) document.querySelector('.wave.sound[data-sound="' + CSS.escape(focused) + '"]')?.focus();
}

function renderTrackAutomation(lanes) {
  document.querySelectorAll(".lane.track-automation-on").forEach(lane => lane.classList.remove("track-automation-on"));
  const track = audioTrackMode;
  if (track === null) return;
  const lane = track ? lanes[track - 1] : $("laneA");
  if (!lane) return;
  lane.classList.add("track-automation-on");
  const block = document.createElement("div");
  block.className = "track-automation";
  block.dataset.automationTrack = track;
  const sound = trackEnvelope(trackRow(track) || {});
  block.style.width = Math.max(1, px(sound.frames)) + "px";
  block.title = "轨道音量。点击曲线，或按 Alt／Option 点击以添加关键帧。";
  const live = () => editableTrack(track);
  bindWavePoints(block, live, trackEnvelope, () => {
    state.tab = "track";
    renderTimeline();
    renderInspector();
  });
  drawSoundEnvelope(block, sound, true, live, trackEnvelope);
  lane.append(block);
}

function selectSound(id) {
  if (state.tab === "track") state.tab = "shot";
  setSource(null);
  state.effect = null;
  state.sound = id;
  state.clip = null;
  state.item = null;
  state.gap = null;
  state.person = null;
  state.bin = null;
  renderAll();
}

function waveformPosition(block, x) {
  const bounds = block.getBoundingClientRect();
  return Math.max(0, Math.min(1, (x - bounds.left) / bounds.width));
}

function addGainPoint(row, sound, position, gain) {
  if ((row.gain_points?.length || 0) >= 64) return toast("此片段已有 64 个音量关键帧。");
  const first = (sound.offset || 0) * FPS;
  const earliest = Math.ceil(first - 1e-6);
  const last = Math.min(Math.round(sound.seconds * FPS), Math.floor(first + sound.frames * (sound.rate || 1) + 1e-6));
  if (last < earliest) return toast("此处没有可编辑的源帧。");
  const frame = Math.max(earliest, Math.min(last,
    Math.round(first + position * sound.frames * (sound.rate || 1))));
  if (row.gain_points?.some(point => point.frame === frame)) return toast("这一帧已有关键帧。");
  checkpoint();
  const level = Math.round((gain ?? curveLevel(sound, frame)) * (sound.track ? 1e5 : 100)) / (sound.track ? 1e5 : 100);
  row.gain_points = [...row.gain_points || [], { frame, gain: level }].sort((a, b) => a.frame - b.frame);
  save();
  relevel();
  return true;
}

function bindWavePoints(block, live, read, select) {
  block.title = "按 Alt／Option 点击添加音量关键帧。拖动两端手柄调整淡入淡出。";
  block.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.target.closest("circle, [data-fade], .edge")) return;
    const line = event.target.classList.contains("gain-line-hit");
    if (!event.altKey && !line) return;
    const row = live();
    if (!row) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    const bounds = block.querySelector(".sound-envelope")?.getBoundingClientRect() || block.getBoundingClientRect();
    const sound = read(row);
    const height = Math.max(0, Math.min(1, (bounds.bottom - event.clientY) / bounds.height));
    const gain = line && !event.altKey ? undefined : gainAtHeight(sound, height);
    if (addGainPoint(row, sound, waveformPosition(block, event.clientX), gain)) select();
  });
}

function waveformPointAction(block, target, x, live, read) {
  const point = target.closest("[data-gain-frame]");
  const fade = target.closest("[data-fade]")?.dataset.fade;
  if (point || fade) {
    const frame = point ? Number(point.dataset.gainFrame) : null;
    const label = point ? "Remove volume point" : fade === "fade_in" ? "Reset fade in" : "Reset fade out";
    return act(label, () => {
      const row = live();
      if (!row) return;
      const index = row.gain_points?.findIndex(entry => entry.frame === frame) ?? -1;
      if (point ? index < 0 : !row[fade]) return;
      checkpoint();
      if (point) row.gain_points.splice(index, 1);
      else row[fade] = 0;
      save();
      relevel();
      renderTimeline();
      renderInspector();
    }, { danger: Boolean(point) });
  }
  const position = Number.isFinite(x) ? waveformPosition(block, x) : null;
  return act(position === null ? "Add volume point at playhead" : "Add volume point here", () => {
    const row = live();
    if (!row) return;
    const sound = read(row);
    const at = position ?? (state.playhead - sound.start) / sound.frames;
    if (at < 0 || at > 1) return toast("请先将播放头移到这段音频中。");
    if (addGainPoint(row, sound, at)) {
      renderTimeline();
      renderInspector();
    }
  });
}

function dragEnvelope(event, block, live, read, change) {
  if (event.button !== 0) return;
  event.stopPropagation();
  event.preventDefault();
  const folder = state.folder;
  let changed = false;
  const move = (next) => {
    if (next.pointerId !== event.pointerId || state.folder !== folder || !block.isConnected) return;
    const row = live();
    const edit = row && change(row, next);
    if (!edit) return;
    if (!changed) checkpoint();
    changed = true;
    edit();
    relevel();
    block.querySelector(".sound-envelope")?.remove();
    drawSoundEnvelope(block, read(row), block.matches(".on, .track-automation"), live, read);
  };
  const end = (next) => {
    if (next.pointerId !== event.pointerId) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    if (changed && state.folder === folder) {
      save();
      renderTimeline();
      renderInspector();
    }
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

function drawSoundEnvelope(block, sound, editable, liveSound = () => soundOf(sound.id), read = row => row) {
  const ns = "http://www.w3.org/2000/svg";
  const graph = document.createElementNS(ns, "svg");
  graph.classList.add("sound-envelope");
  graph.setAttribute("aria-hidden", "true");
  const first = (sound.offset || 0) * FPS;
  const span = sound.frames * (sound.rate || 1);
  const points = sound.gain_points || [];
  // Include every corner as well as samples through overlapping fades.
  const sample = new Set([0, sound.frames, Math.min(sound.frames, sound.fade_in || 0),
    Math.max(0, sound.frames - (sound.fade_out || 0))]);
  for (const point of points) {
    const at = (point.frame - first) / (sound.rate || 1);
    if (at >= 0 && at <= sound.frames) sample.add(at);
  }
  for (let n = 1; n < 32; n++) sample.add(n * sound.frames / 32);
  const path = document.createElementNS(ns, "svg");
  path.setAttribute("width", "100%");
  path.setAttribute("height", "100%");
  path.setAttribute("viewBox", "0 0 100 100");
  path.setAttribute("preserveAspectRatio", "none");
  const plot = (level, style) => {
    const line = document.createElementNS(ns, "polyline");
    line.classList.add(style);
    line.setAttribute("points", [...sample].sort((a, b) => a - b).map(at =>
      (100 * at / sound.frames) + "," + (100 - 100 * gainHeight(sound, level(at)))).join(" "));
    path.append(line);
    return line;
  };
  if (editable) {
    if (sound.fade_in || sound.fade_out) plot(at => soundEnvelope(sound, at), "gain-output");
    const line = plot(at => curveLevel(sound, first + at * (sound.rate || 1)), "gain-line");
    const hit = line.cloneNode();
    hit.classList.replace("gain-line", "gain-line-hit");
    path.append(hit);
  } else {
    plot(at => soundEnvelope(sound, at), "gain-line");
  }
  graph.append(path);
  if (editable) for (const [index, point] of points.entries()) {
    const x = (point.frame - first) / span;
    if (x < 0 || x > 1) continue;
    const dot = document.createElementNS(ns, "circle");
    dot.dataset.gainFrame = point.frame;
    dot.setAttribute("cx", (x * 100) + "%");
    const height = gainHeight(sound, point.gain);
    dot.setAttribute("cy", (100 - 100 * height) + "%");
    dot.setAttribute("r", 4);
    const title = document.createElementNS(ns, "title");
    const level = sound.track ? audioDb(point.gain).toFixed(1) + " dB" : Math.round(100 * point.gain) + "%";
    title.textContent = "音量关键帧 · " + level + " · 右键移除";
    dot.append(title);
    dot.addEventListener("pointerdown", (event) => {
      const bounds = graph.getBoundingClientRect();
      const min = Math.max(Math.ceil(first - 1e-6), (points[index - 1]?.frame ?? -1) + 1);
      const max = Math.min(Math.floor(first + span + 1e-6), Math.round(sound.seconds * FPS),
        (points[index + 1]?.frame ?? Infinity) - 1);
      let frame = point.frame;
      dragEnvelope(event, block, liveSound, read, (row, ev) => {
        const current = row.gain_points?.findIndex(point => point.frame === frame) ?? -1;
        if (current < 0) return;
        const next = {
          frame: Math.max(min, Math.min(max, Math.round(point.frame + (ev.clientX - event.clientX) / bounds.width * span))),
          gain: Math.round((sound.track ? 1e5 : 100) * gainAtHeight(sound,
            Math.max(0, Math.min(1, height + (event.clientY - ev.clientY) / bounds.height)))) / (sound.track ? 1e5 : 100),
        };
        if (next.frame === frame && next.gain === row.gain_points[current].gain) return;
        return () => { frame = next.frame; row.gain_points[current] = next; };
      });
    });
    graph.append(dot);
  }
  const handlesOverlap = Math.abs(sound.frames - Math.min(sound.frames, sound.fade_in || 0)
    - Math.min(sound.frames, sound.fade_out || 0)) < sound.frames * 0.1;
  if (!sound.track) for (const [key, label, direction] of [
    ["fade_in", "Fade in", 1], ["fade_out", "Fade out", -1],
  ]) {
    const fade = Math.min(sound.frames, sound[key] || 0);
    const handle = document.createElementNS(ns, "rect");
    handle.dataset.fade = key;
    const position = direction === 1 ? fade / sound.frames : 1 - fade / sound.frames;
    // Keep the whole handle inside the block, including at a zero-length fade.
    handle.style.x = "calc(" + (100 * position) + "% + " + (5 - 10 * position) + "px)";
    handle.setAttribute("y", key === "fade_out" && handlesOverlap ? "68%" : "22%");
    handle.setAttribute("width", 10);
    handle.setAttribute("height", 8);
    handle.setAttribute("rx", 2);
    const title = document.createElementNS(ns, "title");
    title.textContent = label + " · " + fade + "帧";
    handle.append(title);
    handle.addEventListener("pointerdown", event => {
      const width = Math.max(1, graph.getBoundingClientRect().width - 10);
      dragEnvelope(event, block, liveSound, read, (row, next) => {
        const delta = direction * (next.clientX - event.clientX) / width * sound.frames;
        const value = Math.max(0, Math.min(sound.frames, Math.round(fade + delta)));
        if (value === (row[key] || 0)) return;
        return () => { row[key] = value; };
      });
    });
    graph.append(handle);
  }
  block.append(graph);
}

function removeSound(id) {
  const sound = soundOf(id);
  if (!sound) return;
  checkpoint();
  state.project.sounds = state.project.sounds.filter((s) => s.id !== id);
  state.sound = null;
  save();
  renderAll();
  toast("已移除" + sound.name + "（时间线）。", false, undoAction);
}

function bindSound(block, id) {
  block.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    selectSound(id);
  });
  block.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    const edge = event.target.classList.contains("l") ? "l" : event.target.classList.contains("r") ? "r" : null;
    selectSound(id);
    const first = soundOf(id);
    if (!first) return;
    const origin = { x: event.clientX, start: first.start, offset: first.offset || 0, frames: first.frames };
    const points = snapPoints(null);
    let changed = false;
    const move = (ev) => {
      // A save can swap the project for the server's copy, so the sound is found again on every move.
      const sound = soundOf(id);
      const live = document.querySelector('.wave.sound[data-sound="' + CSS.escape(id) + '"]');
      if (!sound || !live) return;
      const delta = Math.round((ev.clientX - origin.x) / state.zoom);
      if (delta !== 0 && !changed) {
        checkpoint();
        changed = true;
      }
      if (edge === "l") {
        // The left end trims the start of the sound: it cannot go before the file begins, or before frame 0.
        const shift = Math.max(-Math.round(origin.offset * FPS), -origin.start, Math.min(delta, origin.frames - 6));
        sound.start = origin.start + shift;
        sound.offset = Math.max(0, origin.offset + shift / FPS);
        sound.frames = origin.frames - shift;
      } else if (edge === "r") {
        const room = Math.max(6, Math.round((sound.seconds - sound.offset) * FPS));
        sound.frames = Math.min(room, Math.max(6, origin.frames + delta));
      } else {
        const wanted = Math.max(0, origin.start + delta);
        const startSnap = snap(wanted, points);
        const endSnap = snap(wanted + sound.frames, points) - sound.frames;
        sound.start = Math.max(0, startSnap !== wanted ? startSnap : endSnap);
        // Dragged up or down onto another lane, it moves there.
        const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.(".lane.extra");
        if (over && Number(over.dataset.lane) !== (sound.lane || 0)) {
          sound.lane = Number(over.dataset.lane);
          over.append(live);
        }
      }
      live.style.left = px(sound.start) + "px";
      live.style.width = Math.max(10, px(sound.frames)) + "px";
      if (edge && live.querySelector(".sound-envelope")) {
        live.querySelector(".sound-envelope").remove();
        drawSoundEnvelope(live, sound, true);
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (changed) save();
      renderTimeline();
      renderInspector();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
}

// Lays a sound file under the cut at start (default playhead), on the first lane where nothing is in its way.
async function addSoundFiles(files, atFrame = null) {
  const list = [...(files || [])].filter(isAudioFile);
  if (!list.length) return toast("请拖入音频文件（WAV、MP3、FLAC、OGG、M4A）。", true);
  let nextStart = Math.max(0, Math.round(Number.isFinite(atFrame) ? atFrame : state.playhead));
  toast(list.length === 1 ? "正在添加" + list[0].name + "." : "正在添加" + list.length + "个音频文件…");
  try {
    let lastSound = null;
    for (const file of list) {
      const form = new FormData();
      form.append("file", file);
      const asset = await api("/project/" + state.folder + "/asset?sound=1", { method: "POST", body: form });
      const start = nextStart;
      const frames = Math.max(1, Math.round(asset.seconds * FPS));
      const sounds = state.project.sounds || [];
      const clear = (lane) => !sounds.some((s) => (s.lane || 0) === lane && s.start < start + frames && start < s.start + s.frames);
      const lane = [...Array(SOUND_LANES).keys()].find(clear) ?? 0;
      checkpoint();
      const sound = { id: uid("s"), name: file.name.replace(/\.[^.]+$/, "").slice(0, 80) || "Sound", file: asset.file, subfolder: asset.subfolder,
        seconds: asset.seconds, start, offset: 0, frames, gain: 1, lane };
      state.project.sounds = [...sounds, sound];
      lastSound = sound;
      nextStart = start + frames;
    }
    if (lastSound) {
      save();
      selectSound(lastSound.id);
      toast(list.length === 1
        ? lastSound.name + "已加入音轨 " + (lastSound.lane + 2) + "。拖动音频可移动，拖动两端可裁切。"
        : "已添加" + list.length + "段音频到时间线。");
    }
  } catch (error) {
    toast(error.message, true);
  }
}

async function addSound() {
  const [file] = await pickEditorMedia("audio", "soundFile");
  if (!file) return;
  await addSoundFiles([file], state.playhead);
}

function renderSoundPanel(panel, sound) {
  const live = () => soundOf(sound.id) || {};
  const head = document.createElement("div");
  head.className = "inspector-head";
  const name = document.createElement("input");
  name.className = "name-input";
  name.value = sound.name;
  name.setAttribute("aria-label", "音频名称");
  name.dataset.key = "name";
  name.addEventListener("focus", () => checkpoint(), { once: true });
  name.addEventListener("input", () => {
    live().name = name.value;
    save();
    renderTimeline();
  });
  const row = document.createElement("div");
  row.className = "head-row";
  row.append(name, trashButton("从时间线移除此音频", () => removeSound(sound.id)));
  const line = document.createElement("p");
  line.className = "status";
  line.textContent = "附加音频，" + (sound.frames / FPS).toFixed(1) + "秒，共 " + sound.seconds.toFixed(1) + "秒，起点 " + timecode(sound.start);
  head.append(row, line);
  const volume = document.createElement("label");
  volume.className = "field";
  const volumeTitle = document.createElement("span");
  volumeTitle.textContent = "音量";
  volume.append(volumeTitle);
  const lanes = [...Array(SOUND_LANES).keys()].map((n) => [String(n), "音轨 " + (n + 2)]);
  const lane = choice("轨道", lanes, String(sound.lane || 0), (value) => {
    live().lane = Number(value);
    renderTimeline();
  });
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = "拖动音频可移动位置，拖动两端可裁剪。";
  panel.replaceChildren(head, section("声音", [
    volume,
    strengthSlider("Sound volume", sound.name + "音量", typeof sound.gain === "number" ? sound.gain : 1, [0, 2], 1, (v) => (live().gain = v)),
    lane,
    hint,
  ]), soundEnvelopePanel(sound));
}

function clipEnvelope(item, take) {
  return { ...item, frames: itemLength(item), seconds: take.frames / FPS, offset: item.in / FPS, rate: speedOf(item),
    gain_points: item.gain_points?.filter(point => point.frame <= take.frames) };
}

function clipEnvelopePanel(item, take) {
  if (!take || !item) {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = "片段有生成版本后可调整音量曲线。";
    return section("音量曲线", [hint]);
  }
  return soundEnvelopePanel(clipEnvelope(item, take),
    () => state.project.timeline.find(row => row.id === item.id), row => clipEnvelope(row, take));
}

function renderAudioTrack(panel, track) {
  const head = document.createElement("div");
  head.className = "inspector-head";
  const title = document.createElement("h2");
  title.textContent = trackName(track) + " · 轨道音量";
  head.append(title);
  const fader = document.createElement("div");
  fader.className = "track-fader";
  const level = document.createElement("input");
  const number = document.createElement("input");
  const db = Math.round(audioDb(trackRow(track)?.gain ?? 1) * 10) / 10;
  Object.assign(level, { type: "range", min: "-60", max: "6", step: "0.1", value: db });
  Object.assign(number, { type: "number", min: "-60", max: "6", step: "0.1", value: db });
  level.setAttribute("aria-label", "轨道推子（分贝）");
  number.setAttribute("aria-label", "轨道电平（分贝）");
  let dragging = false;
  function adjust(value, duringDrag = false) {
    const row = editableTrack(track);
    const gain = audioGain(value);
    if (gain === (row.gain ?? 1)) return;
    if (!dragging) checkpoint();
    row.gain = gain;
    level.value = number.value = value;
    relevel();
    if (!duringDrag) save();
  }
  level.oninput = () => { adjust(level.valueAsNumber, true); dragging = true; };
  level.onchange = () => { if (dragging) save(); dragging = false; };
  number.onchange = () => {
    if (number.value && number.validity.valid) adjust(number.valueAsNumber);
    else number.value = level.value;
  };
  const unit = document.createElement("span");
  unit.textContent = "dB";
  fader.append(level, number, unit);
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = "移动片段时，轨道关键帧保留在原时间线位置。";
  panel.replaceChildren(head, section("轨道推子", [fader, hint]),
    soundEnvelopePanel(trackEnvelope(trackRow(track) || {}), () => editableTrack(track), trackEnvelope));
}

function soundEnvelopePanel(sound, live = () => soundOf(sound.id), read = row => row) {
  const edit = (change) => {
    const row = live();
    if (!row) return;
    checkpoint();
    change(row);
    save();
    renderTimeline();
    renderInspector();
  };
  const number = (label, value, min, max, apply, step = 1) => {
    const field = document.createElement("label");
    field.className = "field";
    const text = document.createElement("span");
    text.textContent = label;
    const input = document.createElement("input");
    Object.assign(input, { type: "number", value, min, max, step });
    input.addEventListener("change", () => {
      if (input.value !== "" && input.validity.valid) apply(Number(input.value));
      else input.value = value;
    });
    field.append(text, input);
    return field;
  };
  const fades = document.createElement("div");
  fades.className = "pair";
  if (!sound.track) for (const [key, label] of [["fade_in", "Fade in (frames)"], ["fade_out", "Fade out (frames)"]]) {
    fades.append(number(label, Math.min(sound.frames, sound[key] || 0), 0, sound.frames, (v) => edit((s) => { s[key] = v; })));
  }
  const list = document.createElement("div");
  list.className = "gain-points";
  const points = sound.gain_points || [];
  const length = Math.max(1, Math.round(sound.seconds * FPS));
  for (const [i, point] of points.entries()) {
    const row = document.createElement("div");
    row.className = "gain-point";
    const update = (field, value) => edit((s) => { s.gain_points[i] = { ...s.gain_points[i], [field]: value }; });
    row.append(number(sound.track ? "Timeline frame" : "Source frame", point.frame, (points[i - 1]?.frame ?? -1) + 1,
      (points[i + 1]?.frame ?? length + 1) - 1, (v) => update("frame", v)));
    row.append(sound.track
      ? number("Level (dB)", Number(audioDb(point.gain).toFixed(1)), -60, 6, v => update("gain", audioGain(v)), 0.1)
      : number("Level (%)", Math.round(point.gain * 100), 0, 100, (v) => update("gain", v / 100)),
    trashButton("移除音量关键帧，源帧号：" + point.frame, () => edit((s) => s.gain_points.splice(i, 1))));
    list.append(row);
  }
  const add = document.createElement("button");
  add.className = "quiet";
  add.textContent = "在播放头位置添加关键帧";
  add.disabled = points.length >= 64;
  add.addEventListener("click", () => {
    const row = live();
    if (!row) return;
    const s = read(row);
    const position = Math.round(state.playhead - s.start);
    if (position < 0 || position > s.frames) return toast("请先将播放头移到这段音频中。");
    if (addGainPoint(row, s, position / s.frames)) {
      renderTimeline();
      renderInspector();
    }
  });
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = sound.track ? "按 Alt／Option 点击添加关键帧。拖动调整，右键移除。"
    : "点击曲线，或按 Alt／Option 点击波形来添加关键帧。右键移除，拖动两端手柄调整淡入淡出。";
  return section(sound.track ? "轨道关键帧" : "音量曲线", [...(sound.track ? [] : [fades]), list, add, hint]);
}

// Keeps each extra sound in step with the playhead while the cut plays, and silent otherwise.
function syncSounds() {
  const sounds = state.project?.sounds || [];
  const known = new Set(sounds.map((s) => s.id));
  for (const [id, player] of soundPlayers) {
    if (known.has(id)) continue;
    player.pause();
    disconnectSound(player);
    soundPlayers.delete(id);
  }
  const running = state.playing && !viewing();
  for (const sound of sounds) {
    let player = soundPlayers.get(sound.id);
    if (!player) {
      player = new Audio(viewUrl(sound.file, sound.subfolder));
      player.preload = "auto";
      soundPlayers.set(sound.id, player);
    }
    const at = (state.playhead - sound.start) / FPS;
    const lane = (sound.lane || 0) + 1;
    if (!running || at < 0 || at >= sound.frames / FPS || sound.gain === 0 || !trackAudible(lane)) {
      if (!player.paused) player.pause();
      continue;
    }
    setSoundLevel(player, sound, at * FPS, monitoredTrack(lane), monitoredTrack(lane, state.playhead + 1));
    const wanted = (sound.offset || 0) + at;
    if (player.paused) {
      player.currentTime = wanted;
      player.play().catch(() => {});
    } else if (Math.abs(player.currentTime - wanted) > 0.2) {
      player.currentTime = wanted;
    }
  }
}

/* Timeline height */

function setTimelineHeight(value, keep = false) {
  // The viewer and the panels above keep enough room to work in, however short the window.
  const height = Math.round(Math.max(190, Math.min(window.innerHeight * 0.72, window.innerHeight - 394, value)));
  document.documentElement.style.setProperty("--tl-h", height + "px");
  if (keep) {
    try { localStorage.setItem("h3take.timeline", String(height)); } catch (_) {}
  }
  return height;
}

// The clips panel and the inspector are as wide as the user drags them, on this browser.
const SIDES = {
  splitBin: { name: "--bin-w", key: "h3take.bin", min: 200, max: 520, panel: () => document.querySelector(".bin"), sign: 1 },
  splitInspector: { name: "--insp-w", key: "h3take.inspector", min: 300, max: 680, panel: () => $("inspector"), sign: -1 },
};

function setSideWidth(side, width, keep = false) {
  // The viewer always keeps room for itself, whatever the panels ask for.
  const other = Object.values(SIDES).find((s) => s !== side).panel().getBoundingClientRect().width;
  const room = window.innerWidth - other - 12 - 360;
  const wide = Math.round(Math.max(side.min, Math.min(side.max, room, width)));
  document.documentElement.style.setProperty(side.name, wide + "px");
  if (keep) {
    try { localStorage.setItem(side.key, String(wide)); } catch (_) {}
  }
}

function bindSideSplitters() {
  for (const [id, side] of Object.entries(SIDES)) {
    const handle = $(id);
    try {
      const saved = Number(localStorage.getItem(side.key));
      if (saved) setSideWidth(side, saved);
    } catch (_) {}
    const settle = () => state.project && renderTimeline();
    handle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      handle.classList.add("dragging");
      const from = side.panel().getBoundingClientRect().width;
      const move = (ev) => setSideWidth(side, from + side.sign * (ev.clientX - event.clientX));
      const up = (ev) => {
        handle.classList.remove("dragging");
        setSideWidth(side, from + side.sign * (ev.clientX - event.clientX), true);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        settle();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
    handle.addEventListener("dblclick", () => {
      document.documentElement.style.removeProperty(side.name);
      try { localStorage.removeItem(side.key); } catch (_) {}
      settle();
    });
    handle.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const now = side.panel().getBoundingClientRect().width;
      setSideWidth(side, now + side.sign * (event.key === "ArrowRight" ? 24 : -24), true);
      settle();
    });
  }
}

function bindSplitter() {
  const handle = $("splitter");
  try {
    const saved = Number(localStorage.getItem("h3take.timeline"));
    if (saved) setTimelineHeight(saved);
  } catch (_) {}
  let frame = 0;
  const redraw = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => state.project && renderTimeline());
  };
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    handle.classList.add("dragging");
    const move = (ev) => {
      setTimelineHeight(window.innerHeight - ev.clientY - 3);
      redraw();
    };
    const up = (ev) => {
      handle.classList.remove("dragging");
      setTimelineHeight(window.innerHeight - ev.clientY - 3, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      redraw();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
  handle.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const now = $("timeline").getBoundingClientRect().height;
    setTimelineHeight(now + (event.key === "ArrowUp" ? 24 : -24), true);
    redraw();
  });
}

function renderRuler(width) {
  const ruler = $("ruler");
  const seconds = Math.ceil(width / px(FPS));
  const step = [1, 2, 5, 10, 30, 60].find((s) => px(FPS * s) >= 70) || 120;
  const ticks = [];
  for (let s = 0; s <= seconds; s += step) {
    const tick = document.createElement("div");
    tick.className = "tick";
    tick.style.left = px(s * FPS) + "px";
    tick.textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
    ticks.push(tick);
    const half = document.createElement("div");
    half.className = "tick minor";
    half.style.left = px((s + step / 2) * FPS) + "px";
    ticks.push(half);
  }
  ruler.replaceChildren(...ticks, ...noteMarks());
}

function renderTimeline() {
  const width = Math.max($("tlScroll").clientWidth, px(sceneEnd() + FPS * 20));
  $("tlContent").style.width = width + "px";
  renderRuler(width);
  const blocks = [];
  const waves = [];
  const filmHeight = Math.max(30, $("laneV").clientHeight - 20);
  const waveHeight = Math.max(16, $("laneA").clientHeight - 12);
  for (const item of state.project.timeline) {
    const clip = clipOf(item.clip);
    if (!clip) continue;
    const take = activeTake(clip);
    const job = jobFor(clip.id);
    const block = document.createElement("div");
    const status = job ? (state.running === job ? "rendering" : "queued") : !take ? "todo" : isStale(clip) ? "stale" : "";
    block.className = ("block " + status + (item.id === state.item ? " on" : "")).trim();
    block.style.left = px(item.start) + "px";
    block.style.width = Math.max(14, px(itemLength(item))) + "px";
    block.dataset.item = item.id;
    const room = take && takeRoom(item);
    if (room?.before) block.classList.add("more-before");
    if (room?.after) block.classList.add("more-after");
    block.tabIndex = 0;
    block.setAttribute("role", "button");
    block.setAttribute("aria-pressed", String(item.id === state.item));
    block.setAttribute("aria-label", clip.name + ", " + clipStatus(clip).text + "，位置 " + timecode(item.start) + "（时间线）");
    block.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      selectClip(clip.id, item.id);
    });
    const film = document.createElement("div");
    film.className = "film";
    if (job && state.running === job && job.motion) {
      const live = document.createElement("video");
      live.className = "livestrip";
      live.muted = true;
      live.loop = true;
      live.autoplay = true;
      live.playsInline = true;
      live.dataset.url = job.motion;
      live.src = job.motion;
      film.append(live);
    } else if (job?.preview) {
      film.classList.add("still");
      film.style.backgroundImage = "url(" + job.preview + ")";
    } else if (take) {
      fillFilm(film, item, take, filmHeight);
    }
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = status === "stale" ? clip.name + "，来源已变化" : clip.name;
    if (speedOf(item) !== 1) {
      const rate = document.createElement("span");
      rate.className = "rate";
      rate.textContent = " " + Math.round(speedOf(item) * 100) + "%";
      name.append(rate);
    }
    if (gainOf(item) !== 1) {
      const level = document.createElement("span");
      level.className = "rate";
      level.textContent = gainOf(item) === 0 ? "静音" : "音量 " + Math.round(gainOf(item) * 100) + "%";
      name.append(level);
    }
    block.append(film, name);
    const showGrade = take && (clip.kind !== "footage" || take.edit || take.quality === "draft" || take.final_ranges?.length);
    if (showGrade && px(itemLength(item)) >= 64) {
      // Whether this part of the take on the timeline is a draft, partially final, or a finished final.
      const status = takeRangeStatus(take, item.in, item.out);
      if (status && status !== "footage") {
        const grade = document.createElement("div");
        const final = status === "final";
        grade.className = "grade " + (final ? "final" : "draft");
        grade.textContent = final ? "成片" : status === "partial" ? "部分精修" : "草稿";
        grade.title = final ? "已生成成片"
          : status === "partial" ? "此片段只有一部分已精修"
          : "当前是草稿。镜头满意后，可精修选段或重新生成成片。";
        block.append(grade);
      }
    }
    if (item.transition) {
      const mark = document.createElement("div");
      mark.className = "tr";
      mark.style.width = px(item.transition.frames) + "px";
      mark.title = item.transition.type + ", " + item.transition.frames + "帧";
      block.append(mark);
    }
    if (job && state.running === job) {
      const bar = document.createElement("div");
      bar.className = "bar";
      bar.style.width = Math.round((job.progress || 0) * 100) + "%";
      block.append(bar);
    }
    for (const side of ["l", "r"]) {
      const edge = document.createElement("div");
      edge.className = "edge " + side;
      block.append(edge);
    }
    bindBlock(block, item, clip);
    blocks.push(block);

    const wave = document.createElement("div");
    wave.className = "wave" + (take ? "" : " todo") + (item.id === state.item ? " on" : "");
    wave.dataset.item = item.id;
    wave.tabIndex = 0;
    wave.setAttribute("role", "button");
    wave.setAttribute("aria-label", "片段音频 · " + clip.name);
    const editAudio = () => { selectClip(clip.id, item.id); showTab("timeline"); };
    wave.addEventListener("click", event => {
      if (!event.altKey && !event.target.closest(".sound-envelope")) editAudio();
    });
    wave.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      editAudio();
    });
    wave.style.left = block.style.left;
    wave.style.width = block.style.width;
    if (take) {
      const live = () => state.project.timeline.find(row => row.id === item.id);
      const read = row => clipEnvelope(row, take);
      bindWavePoints(wave, live, read, editAudio);
      const canvas = document.createElement("canvas");
      wave.append(canvas);
      drawWave(canvas, item, take, waveHeight, item.id === state.item, trackDisplay.get(0));
      drawSoundEnvelope(wave, read(item), item.id === state.item, live, read);
    }
    waves.push(wave);
  }
  const order = sorted();
  for (let i = 0; i + 1 < order.length; i++) {
    const before = order[i];
    const after = order[i + 1];
    const space = px(after.start - itemEnd(before));
    if (space < 40 || managedWorkflowMode() || !bridgeable(before, after)) continue;
    const hint = document.createElement("div");
    hint.className = "gap-hint";
    hint.style.left = px(itemEnd(before)) + "px";
    hint.style.width = space + "px";
    const go = document.createElement("button");
    go.className = "gap-bridge";
    const what = "Generate a bridge: a clip that connects " + clipOf(before.clip).name + " to " + clipOf(after.clip).name;
    go.setAttribute("aria-label", what);
    go.title = what;
    go.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12"/></svg>';
    if (space >= 170) {
      const label = document.createElement("span");
      label.textContent = "生成桥接镜头";
      go.append(label);
    }
    go.addEventListener("pointerdown", (event) => event.stopPropagation());
    go.addEventListener("click", () => {
      state.clip = before.clip;
      state.item = before.id;
      state.gap = null;
      addLinked("bridge");
    });
    hint.append(go);
    blocks.push(hint);
  }
  for (const cut of touchingCuts()) {
    const found = cutScores.get(cut.key);
    if (!found || found.score === null || found.score >= CUT_FINE) continue;
    const mark = document.createElement("button");
    mark.className = "cut-score" + (found.score < CUT_BAD ? " bad" : "");
    mark.style.left = px(cut.after.start) + "px";
    mark.textContent = found.score;
    const names = clipOf(cut.before.clip).name + " to " + clipOf(cut.after.clip).name;
    const why = found.kind === "jump"
      ? "Jump cut: " + (found.notes.join(", ") || "the same shot, not continuous") + ". Extend the first clip so the second continues from its last frame, or change the framing."
      : found.notes.join(", ") || found.kind;
    mark.title = "剪接评分 " + found.score + "/100，" + names + ". " + why;
    mark.setAttribute("aria-label", mark.title);
    mark.addEventListener("pointerdown", (event) => event.stopPropagation());
    mark.addEventListener("click", () => {
      state.clip = cut.before.clip;
      state.item = cut.before.id;
      state.gap = null;
      seek(cut.after.start - 1);
      renderAll();
    });
    blocks.push(mark);
  }
  for (const row of shownTakes()) {
    // An extension whose picture has moved away from where its shot began.
    const found = fineScores.get(row.key);
    if (!found || !found.drift || !found.drift.drifted) continue;
    const mark = document.createElement("button");
    mark.className = "soft-mark drift-mark";
    mark.style.left = px(row.item.start + (itemEnd(row.item) - row.item.start) / 2) + "px";
    mark.textContent = "画面漂移";
    const amount = Math.round(Math.abs(found.drift.change) * 100);
    const first = state.project.timeline.find((item) => item.id === found.drift.root);
    mark.title = clipOf(row.item.clip).name + "已偏离" + (first ? clipOf(first.clip).name : "the take its shot began with")
      + ": its picture is " + amount + "% " + (found.drift.change > 0 ? "更锐利，脸部油光和纹路更明显" : "更模糊")
      + ". Each extension adds to it on this model. Render these lines as a clip of their own from a first frame, or render the shot on a model that holds it.";
    mark.setAttribute("aria-label", mark.title);
    mark.addEventListener("pointerdown", (event) => event.stopPropagation());
    mark.addEventListener("click", () => {
      state.clip = row.item.clip;
      state.item = row.item.id;
      state.gap = null;
      renderAll();
    });
    blocks.push(mark);
  }
  for (const row of shownTakes()) {
    const found = fineScores.get(row.key);
    if (!found || !found.soft) continue;
    const mark = document.createElement("button");
    mark.className = "soft-mark";
    mark.style.left = px(row.item.start + (itemEnd(row.item) - row.item.start) / 2) + "px";
    mark.textContent = "清晰度偏低";
    const draft = row.take.quality === "draft";
    mark.title = clipOf(row.item.clip).name + "相比其他片段不够清晰：" + Math.round(found.part * 100) + "%的细节清晰度。"
      + (draft ? "此片段仍是草稿，请生成成片。" : "这一段的分辨率低于成片，或存在模糊。");
    mark.setAttribute("aria-label", mark.title);
    mark.addEventListener("pointerdown", (event) => event.stopPropagation());
    mark.addEventListener("click", () => {
      state.clip = row.item.clip;
      state.item = row.item.id;
      state.gap = null;
      seek(row.item.start);
      renderAll();
    });
    blocks.push(mark);
  }
  for (const row of cutExtras.effects) {
    const effect = effectOf(row.effect);
    if (!effect || activeTake(effect)?.id !== row.take || row.score === null || row.score >= CUT_FINE) continue;
    const at = row.edge === "start" ? effect.start : effect.start + effect.frames;
    const why = (row.edge === "start" ? "Cut into " : "Cut out of ") + effect.name + ". "
      + (row.kind === "jump" ? "Jump cut: " + (row.notes.join(", ") || "the same shot, not continuous") + ". Make the VFX clip start and end on the picture under it, or move it to a cut."
        : row.notes.join(", ") || row.kind);
    blocks.push(cutMark(at, row.score, "Cut score " + row.score + " of 100. " + why, () => selectEffect(effect.id)));
  }
  for (const row of cutExtras.inside) {
    const item = state.project.timeline.find((i) => i.id === row.item);
    if (!item || activeTake(clipOf(item.clip))?.id !== row.take || row.frame < item.in || row.frame >= item.out) continue;
    const at = item.start + Math.round((row.frame - item.in) / speedOf(item));
    if (row.frames) {
      blocks.push(...stillMarks(item, row, at));
      continue;
    }
    const why = clipOf(item.clip).name + " changes picture inside the take: " + row.notes.join(", ")
      + ". Trim the clip to end before it, or render it again with another seed.";
    blocks.push(cutMark(at, row.score, why, () => {
      state.clip = item.clip;
      state.item = item.id;
      state.gap = null;
      seek(Math.max(item.start, at - 1));
      renderAll();
    }));
  }
  refreshCutScores();
  refreshFineScores();
  if (state.gap) {
    const mark = document.createElement("div");
    mark.className = "gapmark";
    mark.style.left = px(state.gap.start) + "px";
    mark.style.width = px(state.gap.end - state.gap.start) + "px";
    blocks.push(mark);
  }
  // Drawing the lane again must not take the focus away from the clip that had it.
  const focusedLane = document.activeElement?.closest("#laneV, #laneA");
  const focused = focusedLane && document.activeElement.dataset.item;
  $("laneV").replaceChildren(...blocks);
  $("laneA").replaceChildren(...waves);
  renderEffects();
  renderStyleMarkers();
  showRange();
  renderSounds();
  if (focused) focusedLane.querySelector('[data-item="' + CSS.escape(focused) + '"]')?.focus({ preventScroll: true });
  placePlayhead();
  updateTools();
  renderChecks();
}

// Cut scores: the server measures each cut between two rendered clips that touch, from their pictures alone.
// Only cuts that need a look are marked: under CUT_FINE in amber, under CUT_BAD in red.
const CUT_FINE = 70;
const CUT_BAD = 40;
const cutScores = new Map();
let cutsAsked = "";
let cutsTimer = null;

// What else the server's cut scores hold: the cuts into and out of VFX clips, and takes that change picture inside.
const cutExtras = { effects: [], inside: [], soundInside: [], arrivals: [], lips: [], scene: [] };

function cutMark(frame, score, title, act) {
  const mark = document.createElement("button");
  mark.className = "cut-score" + (score < CUT_BAD ? " bad" : "");
  mark.style.left = px(frame) + "px";
  mark.textContent = score;
  mark.title = title;
  mark.setAttribute("aria-label", title);
  mark.addEventListener("pointerdown", (event) => event.stopPropagation());
  mark.addEventListener("click", act);
  return mark;
}

// Checks: every finding the timeline marks, in one list for the header. Each has a severity (bad: fix it; warn: look
// at it), the badge its mark wears on the timeline, what it is, where, and what a click on it does.
const RATING_LOOK = 70;

function findings() {
  const found = [];
  const jumpTo = (item, frame) => () => {
    state.clip = item.clip;
    state.item = item.id;
    state.gap = null;
    seek(frame);
    renderAll();
  };
  // What a cut sounds like, how the camera's move carries across it, and what stops or starts moving inside the frame.
  // Each is scored by itself (see listen.py and cuts.py), so a cut that looks clean can still be listed here.
  const beside = [
    ["sound", (row) => ({ "level jump": "Sound jumps", dropout: "Sound drops out", "new sound": "Sound changes" }[row.kind] || "Sound")],
    ["movement", () => "Camera move breaks"],
    ["parts", () => "Movement breaks"],
  ];
  for (const cut of touchingCuts()) {
    const scored = cutScores.get(cut.key);
    if (!scored) continue;
    for (const [key, title] of beside) {
      const row = scored[key];
      if (!row || row.score === null || row.score === undefined || row.score >= CUT_FINE) continue;
      found.push({ sev: row.score < CUT_BAD ? "bad" : "warn", badge: String(row.score), frame: cut.after.start,
        title: title(row) + ", " + clipOf(cut.before.clip).name + " to " + clipOf(cut.after.clip).name,
        detail: row.notes.join(", ") || row.kind, act: () => { jumpTo(cut.before, cut.after.start - 1)(); } });
    }
  }
  for (const row of cutExtras.arrivals) {
    const item = state.project.timeline.find((i) => i.id === row.item);
    if (!item || activeTake(clipOf(item.clip))?.id !== row.take || row.kind === "arrives" || row.score >= CUT_FINE) continue;
    const at = itemEnd(item);
    found.push({ sev: row.score < CUT_BAD ? "bad" : "warn", badge: String(row.score), frame: at,
      title: clipOf(item.clip).name + "未对齐下一镜头", detail: row.notes.join(", "), act: jumpTo(item, at - 1) });
  }
  for (const row of cutExtras.soundInside) {
    const item = state.project.timeline.find((i) => i.id === row.item);
    if (!item || activeTake(clipOf(item.clip))?.id !== row.take) continue;
    const name = clipOf(item.clip).name;
    const title = { chop: " has its sound cut off", dropout: " loses its sound", swell: " ends much louder than it begins",
      fade: " ends much quieter than it begins", "ends silent": " runs on after its sound ends" }[row.kind];
    if (!title) continue;
    // Its sound, or the track it was made to, ran out: the cure is to trim the clip there or make it shorter.
    const notes = row.kind === "ends silent" ? [...row.notes, "trim the clip there, or make it shorter"] : row.notes;
    // A sound cut off is a guess from the level alone, so it asks for a listen. A hole in the sound is certain.
    found.push({ sev: row.kind === "dropout" ? "bad" : "warn", badge: "Sound", word: true, frame: row.at, title: name + title,
      detail: notes.join(", "), act: jumpTo(item, row.at) });
  }
  // Whether the lips of a clip with words or a track follow its sound (see lips.py). The seed decides it far more
  // than any setting, so the cure is another render.
  for (const row of cutExtras.lips) {
    const item = state.project.timeline.find((i) => i.id === row.item);
    if (!item || row.kind === "in sync" || activeTake(clipOf(item.clip))?.id !== row.take) continue;
    const title = { "no match": " has lips that do not follow its sound", early: " has lips ahead of its sound",
      late: " has lips behind its sound" }[row.kind];
    if (!title) continue;
    found.push({ sev: row.kind === "no match" ? "bad" : "warn", badge: "Lips", word: true, frame: row.at,
      title: clipOf(item.clip).name + title, detail: row.notes.join(", "), act: jumpTo(item, row.at) });
  }
  // Whether the place behind the people stays the same place (see scene.py): a room that turns into another while
  // the face holds. An extension is also held against the start of its shot, so a chain that drifts is caught too.
  for (const row of cutExtras.scene) {
    const item = state.project.timeline.find((i) => i.id === row.item);
    if (!item || row.kind !== "changes" || activeTake(clipOf(item.clip))?.id !== row.take) continue;
    found.push({ sev: "bad", badge: "Place", word: true, frame: row.at,
      title: clipOf(item.clip).name + (row.since_shot ? "背景与镜头起始画面不一致" : "人物背后的场景发生变化"),
      detail: [...row.notes, ...(row.since_shot ? ["or make the shot one longer clip instead of a chain"] : [])].join(", "),
      act: jumpTo(item, row.at) });
  }
  for (const cut of touchingCuts()) {
    const row = cutScores.get(cut.key);
    if (!row || row.score === null || row.score >= CUT_FINE) continue;
    found.push({ sev: row.score < CUT_BAD ? "bad" : "warn", badge: String(row.score), frame: cut.after.start,
      title: (row.kind === "jump" ? "跳切，" : "切换，") + clipOf(cut.before.clip).name + " to " + clipOf(cut.after.clip).name,
      detail: row.notes.join(", ") || row.kind, act: () => { jumpTo(cut.before, cut.after.start - 1)(); } });
  }
  for (const row of cutExtras.effects) {
    const effect = effectOf(row.effect);
    if (!effect || activeTake(effect)?.id !== row.take || row.score === null || row.score >= CUT_FINE) continue;
    const at = row.edge === "start" ? effect.start : effect.start + effect.frames;
    found.push({ sev: row.score < CUT_BAD ? "bad" : "warn", badge: String(row.score), frame: at,
      title: (row.edge === "start" ? "切入" : "切出") + effect.name, detail: row.notes.join(", ") || row.kind,
      act: () => selectEffect(effect.id) });
  }
  for (const row of cutExtras.inside) {
    const item = state.project.timeline.find((i) => i.id === row.item);
    if (!item || activeTake(clipOf(item.clip))?.id !== row.take || row.frame < item.in || row.frame >= item.out) continue;
    const at = item.start + Math.round((row.frame - item.in) / speedOf(item));
    const name = clipOf(item.clip).name;
    const still = { frozen: "Frozen", still: "Still" }[row.kind];
    const long = row.length ? (row.length / FPS).toFixed(row.length < FPS ? 2 : 1) + " s" : "";
    found.push({ sev: row.kind === "still" ? "warn" : "bad", badge: still || String(row.score), word: Boolean(still), frame: at,
      title: still ? name + (row.kind === "frozen" ? "画面冻结在一帧" : "画面几乎不动")
        : name + (row.kind === "fade" ? "版本内部发生淡变" : "版本内部发生切换"),
      detail: row.kind === "frozen" ? "Held for " + long + ", " + row.length + " frames. Trim before it or render another seed"
        : row.kind === "still" ? "For " + long + ". Fine if the shot should be still"
        : row.notes.join(", "), act: jumpTo(item, at) });
  }
  for (const row of shownTakes()) {
    const fine = fineScores.get(row.key);
    if (!fine) continue;
    const name = clipOf(row.item.clip).name;
    if (fine.drift && fine.drift.drifted) {
      found.push({ sev: "bad", badge: "Drift", word: true, frame: row.item.start, title: name + "画面出现漂移",
        detail: Math.round(Math.abs(fine.drift.change) * 100) + "% " + (fine.drift.change > 0 ? "harsher" : "softer") + " than where its shot began",
        act: jumpTo(row.item, row.item.start) });
    }
    if (fine.soft) {
      found.push({ sev: "warn", badge: "Soft", word: true, frame: row.item.start, title: name + "画面不够清晰",
        detail: Math.round(fine.part * 100) + "% of the cut's detail" + (row.take.quality === "draft" ? ", a draft among finals" : ""),
        act: jumpTo(row.item, row.item.start) });
    }
  }
  for (const rating of state.project.ratings || []) {
    const mean = ratingMean(rating);
    if (mean === null || mean >= RATING_LOOK) continue;
    const low = (rating.rows || []).filter((r) => !r.error).sort((a, b) => a.part - b.part)[0];
    found.push({ sev: "warn", badge: mean + "%", frame: rating.from, title: "已评分 " + timecode(rating.from) + " to " + timecode(rating.to),
      detail: (low ? "Lowest: " + low.title + ", " + Math.round(low.part * 100) + "%. " : "") + "Rated " + String(rating.at || "").replace("T", " ").slice(0, 16),
      act: () => { seek(rating.from); renderAll(); } });
  }
  for (const f of found) f.detail = f.detail.charAt(0).toUpperCase() + f.detail.slice(1);
  return found.sort((a, b) => (a.sev === b.sev ? a.frame - b.frame : a.sev === "bad" ? -1 : 1));
}

// Whether the cut's scores have answered for this project yet: until then the header says it is checking, not clear.
let checksFor = null;
const checked = () => checksFor === state.folder;

function renderChecks() {
  const chip = $("checks");
  if (!state.project || !state.project.timeline.some((item) => activeTake(clipOf(item.clip)))) {
    chip.hidden = true;
    return;
  }
  const found = findings();
  const bad = found.filter((f) => f.sev === "bad").length;
  const warn = found.length - bad;
  chip.hidden = false;
  chip.className = "checks-chip" + (bad ? " bad" : warn ? " warn" : found.length || !checked() ? "" : " clear");
  const parts = [];
  if (bad) parts.push(bad + " to fix");
  if (warn) parts.push(warn + " to check");
  chip.textContent = parts.length ? parts.join(", ") + (checked() ? "" : "，正在检查") : checked() ? "未发现问题" : "正在检查";
  chip.title = found.length ? "剪辑检查结果" : "生成后将检查剪接、声音、运动、桥接、清晰度、漂移和冻结画面";
  $("checksSummary").textContent = found.length ? found.length + "项发现" : "";
  if (!$("checksPanel").matches(":popover-open")) return;
  $("checksList").replaceChildren(...(found.length ? found.map(checkRow) : [Object.assign(document.createElement("p"), {
    className: "checks-empty", textContent: checked() ? "已生成的剪接未发现冻结、漂移或清晰度问题。" : "正在分析剪辑。" })]));
}

function checkRow(f) {
  const row = document.createElement("button");
  row.className = "check-row";
  const badge = document.createElement("span");
  badge.className = "check-badge " + f.sev + (f.word ? " word" : "");
  badge.textContent = f.badge;
  const text = document.createElement("span");
  text.className = "check-text";
  const title = document.createElement("b");
  title.textContent = f.title;
  const detail = document.createElement("span");
  detail.textContent = f.detail;
  text.append(title, detail);
  const when = document.createElement("span");
  when.className = "check-time";
  when.textContent = timecode(f.frame);
  row.append(badge, text, when);
  row.addEventListener("click", () => {
    $("checksPanel").hidePopover();
    f.act();
  });
  return row;
}

// A stretch of a take where the picture stops: frozen (the same frame held) or still (almost nothing moves).
// A bar under the stretch shows how long it lasts, and a mark in its middle says what it is.
function stillMarks(item, row, at) {
  const shown = Math.max(1, Math.min(Math.round((row.frames || 1) / speedOf(item)), itemEnd(item) - at));
  const frozen = row.kind === "frozen";
  const seconds = (shown / FPS).toFixed(shown < FPS ? 2 : 1);
  const bar = document.createElement("div");
  bar.className = "still-span" + (frozen ? " frozen" : "");
  bar.style.left = px(at) + "px";
  bar.style.width = Math.max(2, px(shown)) + "px";
  const mark = document.createElement("button");
  mark.className = "soft-mark still-mark" + (frozen ? " frozen" : "");
  mark.style.left = px(at + shown / 2) + "px";
  mark.textContent = frozen ? "冻结" : "近乎静止";
  mark.title = clipOf(item.clip).name + (frozen
    ? "：画面冻结" + seconds + "秒。可将片段裁到冻结前，或换一个种子重新生成。"
    : "：画面近乎静止" + seconds + "秒。如果这里需要动作，可换一个种子重新生成，或缩短片段。");
  mark.setAttribute("aria-label", mark.title);
  mark.addEventListener("pointerdown", (event) => event.stopPropagation());
  mark.addEventListener("click", () => {
    state.clip = item.clip;
    state.item = item.id;
    state.gap = null;
    seek(at);
    renderAll();
  });
  return [bar, mark];
}

function touchingCuts() {
  const order = sorted();
  const found = [];
  for (let i = 0; i + 1 < order.length; i++) {
    const before = order[i];
    const after = order[i + 1];
    const takes = [activeTake(clipOf(before.clip)), activeTake(clipOf(after.clip))];
    if (itemEnd(before) !== after.start || !takes[0] || !takes[1]) continue;
    found.push({ before, after, key: [before.id, takes[0].id, before.out, after.id, takes[1].id, after.in].join("|") });
  }
  return found;
}

function refreshCutScores() {
  const wanted = touchingCuts();
  // Asked again whenever a cut, a shown take or a VFX clip changes: the answer covers all three.
  const signature = state.folder + "/" + wanted.map((c) => c.key).join(",") + "/" + shownTakes().map((c) => c.key).join(",") + "/"
    + (state.project.effects || []).map((e) => [e.id, activeTake(e)?.id, e.start, e.frames].join("|")).join(",");
  if (signature === cutsAsked) return;
  clearTimeout(cutsTimer);
  // Wait until the project is saved and still: the server scores what it has on disk.
  cutsTimer = setTimeout(async () => {
    if (unsaved()) return refreshCutScores();
    cutsAsked = signature;
    const folder = state.folder;
    try {
      const reply = await api("/project/" + encodeURIComponent(folder) + "/cuts");
      if (folder !== state.folder) return;
      const now = new Map(touchingCuts().map((c) => [c.before.id + ">" + c.after.id, c.key]));
      for (const cut of reply.cuts) {
        const key = now.get(cut.before + ">" + cut.after);
        if (key) cutScores.set(key, cut);
      }
      cutExtras.effects = reply.effects || [];
      cutExtras.inside = reply.inside || [];
      cutExtras.soundInside = reply.sound_inside || [];
      cutExtras.arrivals = reply.arrivals || [];
      cutExtras.lips = reply.lips || [];
      cutExtras.scene = reply.scene || [];
      checksFor = folder;
      renderTimeline();
    } catch (_) {
      // An older server has no cut scores; the timeline works without them.
    }
  }, 900);
}

// Detail: the server measures how sharp each rendered clip is at the size of the cut. A clip far under the level of
// the rest gets a mark: a draft left among finals, or footage smaller than the cut. Whether a clip is soft depends on
// the whole cut, so every answer replaces what was known.
const fineScores = new Map();
let fineAsked = "";
let fineTimer = null;

function shownTakes() {
  const shape = (cutShape() || []).join("x");
  const found = [];
  for (const item of sorted()) {
    const take = activeTake(clipOf(item.clip));
    if (take) found.push({ item, take, key: [item.id, take.id, item.in, item.out, shape].join("|") });
  }
  return found;
}

function refreshFineScores() {
  const wanted = shownTakes();
  const signature = state.folder + "/" + wanted.map((c) => c.key).join(",");
  if (signature === fineAsked || wanted.length < 2) return;
  clearTimeout(fineTimer);
  fineTimer = setTimeout(async () => {
    if (unsaved()) return refreshFineScores();
    fineAsked = signature;
    const folder = state.folder;
    try {
      const reply = await api("/project/" + encodeURIComponent(folder) + "/detail");
      if (folder !== state.folder) return;
      const now = new Map(shownTakes().map((c) => [c.item.id, c.key]));
      fineScores.clear();
      for (const row of reply.clips) {
        const key = now.get(row.item);
        if (key) fineScores.set(key, row);
      }
      renderTimeline();
    } catch (_) {
      // An older server has no detail scores; the timeline works without them.
    }
  }, 1200);
}

/* VFX: clips drawn by code, on a lane above the picture */

const effectOf = (id) => (state.project?.effects || []).find((e) => e.id === id) || null;
const effectAt = (frame) => (state.project?.effects || []).find((e) => frame >= e.start && frame < e.start + e.frames) || null;
const fx = { runtime: null, key: "", source: null, params: "", meta: null, busy: false, wanted: null, error: null, rendering: null };

// What a take of a VFX clip was made from: the same list the server stamps on the take, so the two can be compared.
function effectStamp(effect) {
  const first = effect.start, last = effect.start + effect.frames;
  const below = sorted().filter((item) => item.start < last && first < itemEnd(item)).map((item) => {
    const take = activeTake(clipOf(item.clip));
    const row = [item.clip, take ? take.id : null, item.start, item.in, item.out, speedOf(item), item.transition?.type ?? null, item.transition?.frames ?? null];
    if (item.crop) row.push({ x: item.crop.x, y: item.crop.y, w: item.crop.w, h: item.crop.h });
    return row;
  });
  return { rev: effect.rev || 0, start: effect.start, below };
}

function effectState(effect) {
  if (fx.rendering?.id === effect.id) return "busy";
  if (fx.error?.id === effect.id || effect.error) return "bad";
  const take = activeTake(effect);
  if (!take) return "todo";
  return JSON.stringify(take.stamp) === JSON.stringify(effectStamp(effect)) ? "" : "stale";
}

function touchEffect(effect) {
  effect.rev = (effect.rev || 0) + 1;      // what it draws changed: its take is out of date
  delete effect.error;
}

function selectEffect(id) {
  setSource(null);
  state.effect = id;
  state.clip = null;
  state.item = null;
  state.gap = null;
  state.person = null;
  state.bin = null;
  state.sound = null;
  renderAll();
}

function effectRoom(effect, start, frames) {
  // The lane holds one clip at a time: a move or a stretch stops at its neighbours.
  let low = 0, high = Infinity;
  for (const other of state.project.effects || []) {
    if (other.id === effect.id) continue;
    if (other.start + other.frames <= effect.start) low = Math.max(low, other.start + other.frames);
    else if (other.start >= effect.start + effect.frames) high = Math.min(high, other.start);
  }
  start = Math.max(low, start);
  frames = Math.max(6, Math.min(frames, high - start));
  if (start + frames > high) start = Math.max(low, high - frames);
  return [start, frames];
}

function addEffect() {
  checkpoint();
  const effects = state.project.effects || (state.project.effects = []);
  let start = Math.round(state.playhead);
  const frames = 3 * FPS;
  if (effects.some((e) => start < e.start + e.frames && e.start < start + frames)) start = Math.max(...effects.map((e) => e.start + e.frames));
  const effect = { id: "x" + Math.random().toString(16).slice(2, 10), name: "VFX " + (effects.length + 1), start, frames, source: EFFECT_STARTER,
    params: {}, rev: 1, takes: [], active: null };
  effects.push(effect);
  save();
  selectEffect(effect.id);
  toast("已添加视效片段，在画面上绘制标题。可在面板中编辑代码。");
}

function removeEffect(id) {
  const effect = effectOf(id);
  if (!effect) return;
  checkpoint();
  state.project.effects = state.project.effects.filter((e) => e.id !== id);
  state.effect = null;
  save();
  renderAll();
  toast("已移除" + effect.name + "（视效轨）。", false, undoAction);
}

function renderEffects() {
  const blocks = [];
  for (const effect of state.project.effects || []) {
    const block = document.createElement("div");
    const status = effectState(effect);
    block.className = ("fx " + status + (effect.id === state.effect ? " on" : "")).trim();
    block.dataset.effect = effect.id;
    block.style.left = px(effect.start) + "px";
    block.style.width = Math.max(12, px(effect.frames)) + "px";
    block.tabIndex = 0;
    block.setAttribute("role", "button");
    const what = { todo: "not rendered", stale: "out of date", bad: "has an error", busy: "rendering", "": "rendered" }[status];
    block.setAttribute("aria-label", effect.name + "，视效片段，" + what + "，位置 " + timecode(effect.start));
    block.title = effect.name + ": " + what;
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = effect.name;
    block.append(name);
    if (status === "busy") {
      // The render's progress, on the clip itself: a bar that fills, and how far along it is.
      const bar = document.createElement("div");
      bar.className = "fx-bar";
      bar.setAttribute("role", "progressbar");
      bar.setAttribute("aria-valuemin", "0");
      bar.setAttribute("aria-valuemax", "100");
      const note = document.createElement("div");
      note.className = "fx-note";
      block.append(bar, note);
    }
    for (const side of ["l", "r"]) {
      const edge = document.createElement("div");
      edge.className = "edge " + side;
      block.append(edge);
    }
    block.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      selectEffect(effect.id);
    });
    block.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const edge = event.target.classList.contains("l") ? "l" : event.target.classList.contains("r") ? "r" : null;
      if (state.effect !== effect.id) selectEffect(effect.id);
      const live = effectOf(effect.id);
      const origin = { x: event.clientX, start: live.start, frames: live.frames };
      let changed = false;
      const move = (ev) => {
        const delta = Math.round((ev.clientX - origin.x) / state.zoom);
        if (delta !== 0 && !changed) {
          checkpoint();
          changed = true;
        }
        if (edge === "l") {
          const shift = Math.min(delta, origin.frames - 6);
          [live.start, live.frames] = effectRoom(live, Math.max(0, origin.start + shift), origin.frames - shift);
        } else if (edge === "r") {
          [live.start, live.frames] = effectRoom(live, origin.start, Math.max(6, origin.frames + delta));
        } else {
          [live.start, live.frames] = effectRoom(live, Math.max(0, origin.start + delta), origin.frames);
        }
        const el = document.querySelector('.fx[data-effect="' + live.id + '"]');
        if (el) {
          el.style.left = px(live.start) + "px";
          el.style.width = Math.max(12, px(live.frames)) + "px";
        }
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (changed) {
          if (live.frames !== origin.frames) touchEffect(live);
          save();
          renderAll();
        }
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });
    blocks.push(block);
  }
  $("laneX").replaceChildren(...blocks);
  showEffectProgress();
}

// How far a VFX render has got, wherever it shows: on the clip, on the Render button and in the page's title, so it
// can be read from another tab.
function showEffectProgress() {
  const job = fx.rendering;
  if (!job) return;
  const part = job.total ? job.done / job.total : 0;
  const percent = Math.floor(part * 100);
  const spent = (performance.now() - job.began) / 1000;
  const left = job.done > 24 ? (spent / job.done) * (job.total - job.done) : null;
  const time = left === null ? "" : left >= 90 ? ", about " + Math.round(left / 60) + " min left" : ", about " + Math.max(1, Math.round(left)) + " s left";
  const block = document.querySelector('.fx[data-effect="' + job.id + '"]');
  if (block) {
    const bar = block.querySelector(".fx-bar");
    if (bar) {
      bar.style.width = percent + "%";
      bar.setAttribute("aria-valuenow", String(percent));
    }
    const note = block.querySelector(".fx-note");
    if (note) note.textContent = percent + "%" + time;
    block.title = job.name + "：正在渲染，帧号 " + job.done + " of " + job.total + time;
  }
  const label = document.querySelector("#inspBody .row button.primary");
  if (label && state.effect === job.id) label.textContent = "正在渲染 " + job.done + " of " + job.total + time;
  document.title = percent + "% " + job.name + " · " + job.title;
}

// A VFX render runs in this page. Closing or reloading it would throw the render away, so the browser asks first.
window.addEventListener("beforeunload", (event) => {
  if (!fx.rendering && !unsaved()) return;
  event.preventDefault();
  event.returnValue = "";
});

// A VFX clip's named pictures, read once each and handed to its code as fresh bitmaps (a bitmap given away is gone).
const inputBlobs = new Map();
async function effectInputs(effect) {
  const out = {};
  for (const [name, asset] of Object.entries(effect.inputs || {})) {
    const url = viewUrl(asset.file, asset.subfolder);
    if (!inputBlobs.has(url)) {
      inputBlobs.set(url, fetch(url).then((reply) => {
        if (!reply.ok) throw new Error("输入 " + name + " (" + asset.file + "）无法读取。");
        return reply.blob();
      }));
    }
    try {
      out[name] = await createImageBitmap(await inputBlobs.get(url));
    } catch (error) {
      inputBlobs.delete(url);
      throw error;
    }
  }
  return out;
}

// A clip's data can be large, so the preview tells one version from the next by a mark, not by comparing it whole.
const dataMarks = new WeakMap();
let dataMarkNext = 1;
function dataMark(effect) {
  if (!effect.data || typeof effect.data !== "object") return String(effect.data ?? "");
  if (!dataMarks.has(effect.data)) dataMarks.set(effect.data, dataMarkNext++);
  return "d" + dataMarks.get(effect.data);
}

function previewSize() {
  const shape = cutShape() || state.sizes?.[state.project.format || "16:9"]?.final?.[0]?.out || [1920, 1080];
  const w = Math.min(960, shape[0]);
  return [2 * Math.round(w / 2), 2 * Math.round((w * shape[1]) / shape[0] / 2)];
}

function renderSize() {
  const shape = cutShape() || state.sizes?.[state.project.format || "16:9"]?.final?.[0]?.out || [1920, 1080];
  return [2 * Math.round(shape[0] / 2), 2 * Math.round(shape[1] / 2)];
}

// The player can display proxy media that the browser will not let an effect worker read.
const effectBlockedSource = new WeakMap();

async function effectBelowBitmap(work, video, item, seconds, fullSize = false) {
  const clip = clipOf(item.clip), take = activeTake(clip);
  if (!take) return null;
  const url = viewUrl(take.file, take.subfolder);
  if (video.dataset.url === url && video.readyState >= 2 && !video.seeking && effectBlockedSource.get(video) !== url) {
    try {
      drawPlacement(work, video, item.crop);
      // createImageBitmap can preserve canvas taint. Probe before attempting to transfer the bitmap.
      work.getImageData(0, 0, 1, 1);
      return await createImageBitmap(work.canvas);
    } catch (error) {
      if (error.name !== "SecurityError") throw error;
      effectBlockedSource.set(video, url);
      work.canvas.width = work.canvas.width;
    }
  }
  const picture = await createImageBitmap(await fetchPreviewFrame(clip, take, seconds, fullSize));
  try {
    drawPlacement(work, picture, item.crop);
    return await createImageBitmap(work.canvas);
  } finally {
    picture.close();
  }
}

// The picture under the playhead, as the viewer is showing it.
async function belowNow(w, h, frame) {
  const item = leading(frame);
  if (!item || !sourceOf(item)) return null;
  const video = front;
  if (video.dataset.url === sourceOf(item) && (video.seeking || video.readyState < 2)) {
    // A long clip takes a moment to land on a frame it was just sent to: wait for it, but not for ever.
    await new Promise((resolve) => {
      const done = () => {
        video.removeEventListener("seeked", done);
        video.removeEventListener("canplay", done);
        resolve();
      };
      video.addEventListener("seeked", done);
      video.addEventListener("canplay", done);
      setTimeout(done, 2000);
    });
  }
  const canvas = new OffscreenCanvas(w, h);
  return effectBelowBitmap(canvas.getContext("2d"), video, item, sourceSeconds(item, frame) + STILL);
}

function showEffectError() {
  const box = document.getElementById("fxError");
  if (!box) return;
  const error = fx.error && fx.error.id === state.effect ? fx.error : null;
  box.hidden = !error;
  box.textContent = error ? (error.line ? "第 " + error.line + ": " : "") + error.message : "";
}

// Draws the VFX clip under the playhead into the viewer, live, from its code. Calls made while one frame is being
// drawn collapse into the latest, so scrubbing and playback never queue up.
async function previewEffect() {
  const canvas = $("vfx");
  const effect = viewing() ? null : effectAt(Math.floor(state.playhead));
  if (!effect) {
    canvas.hidden = true;
    fx.wanted = null;
    return;
  }
  fx.wanted = { id: effect.id, frame: Math.floor(state.playhead) };
  if (fx.busy) return;
  fx.busy = true;
  try {
    while (fx.wanted) {
      const want = fx.wanted;
      fx.wanted = null;
      const e = effectOf(want.id);
      if (!e) break;
      const [w, h] = previewSize();
      const key = [e.id, w, h, e.frames, JSON.stringify(e.inputs || {}), dataMark(e)].join("|");
      const params = JSON.stringify(e.params || {});
      try {
        if (fx.key !== key || fx.source !== e.source) {
          fx.runtime?.dispose();
          fx.runtime = new VfxRuntime();
          fx.key = "";
          fx.meta = await fx.runtime.load({ source: e.source, width: w, height: h, fps: FPS, frames: e.frames, params: e.params || {},
            inputs: await effectInputs(e), data: e.data ?? null });
          fx.key = key;
          fx.source = e.source;
          fx.params = params;
          if (fx.error?.id === e.id) fx.error = null;
          renderEffectControls();
        } else if (fx.params !== params) {
          await fx.runtime.setParams(e.params || {});
          fx.params = params;
        }
        const bitmap = await fx.runtime.frame(want.frame - e.start, await belowNow(w, h, want.frame));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        canvas.getContext("2d").drawImage(bitmap, 0, 0);
        bitmap.close();
        canvas.hidden = false;
        if (fx.error?.id === e.id) fx.error = null;
      } catch (error) {
        fx.error = { id: e.id, message: error.message || String(error), line: error.line ?? null };
        fx.source = null;          // try again when the code changes
        fx.key = "";
        canvas.hidden = true;
      }
      showEffectError();
    }
  } finally {
    fx.busy = false;
  }
}

function renderEffectControls() {
  const box = document.getElementById("fxControls");
  const effect = effectOf(state.effect);
  if (!box || !effect) return;
  const controls = fx.meta?.controls && fx.source === effect.source ? fx.meta.controls : {};
  const rows = [];
  for (const [key, c] of Object.entries(controls)) {
    const row = document.createElement("label");
    row.className = "fx-control";
    const label = document.createElement("span");
    label.textContent = c.label || key;
    const current = key in (effect.params || {}) ? effect.params[key] : c.default;
    const set = (value) => {
      if (!fx.editing) {
        checkpoint();
        fx.editing = true;
        setTimeout(() => { fx.editing = false; }, 800);
      }
      effect.params = { ...(effect.params || {}), [key]: value };
      touchEffect(effect);
      save();
      previewEffect();
    };
    row.append(label);
    if (c.type === "number" || c.type === "int") {
      const input = document.createElement("input");
      input.type = "range";
      input.min = c.min ?? 0;
      input.max = c.max ?? 1;
      input.step = c.step ?? (c.type === "int" ? 1 : 0.01);
      input.value = current;
      const out = document.createElement("output");
      out.textContent = String(current);
      input.addEventListener("input", () => { out.textContent = input.value; set(Number(input.value)); });
      row.append(input, out);
    } else if (c.type === "bool") {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = Boolean(current);
      input.addEventListener("change", () => set(input.checked));
      row.append(input);
    } else if (c.type === "enum") {
      const input = document.createElement("select");
      for (const option of c.options || []) {
        const o = document.createElement("option");
        o.value = o.textContent = option;
        o.selected = option === current;
        input.append(o);
      }
      input.addEventListener("change", () => set(input.value));
      row.append(input);
    } else if (c.type === "color") {
      const input = document.createElement("input");
      input.type = "color";
      input.value = current || "#ffffff";
      input.addEventListener("input", () => set(input.value));
      row.append(input);
    } else {
      const input = document.createElement("input");
      input.type = "text";
      input.value = current ?? "";
      input.addEventListener("input", () => set(input.value));
      row.append(input);
    }
    rows.push(row);
  }
  if (!rows.length) {
    const none = document.createElement("p");
    none.className = "hint";
    none.textContent = "代码没有定义控件。导出带 controls 的 meta 对象后，可在此显示滑块等控件。";
    rows.push(none);
  }
  box.replaceChildren(...rows);
}

function renderEffect(panel, effect) {
  const status = effectState(effect);
  const state_ = document.createElement("p");
  state_.className = "fx-state";
  state_.id = "fxState";
  const seconds = (effect.frames / FPS).toFixed(2).replace(/\.?0+$/, "");
  state_.textContent = "位于视效轨 · " + timecode(effect.start) + ", " + seconds + " s. "
    + ({ todo: "Not rendered: the export leaves it out until it is.", stale: "Out of date: it or the picture below changed since its render.",
      bad: "Its code has an error.", busy: "Rendering.", "": "Rendered." }[status]);

  const code = document.createElement("textarea");
  code.className = "code";
  code.spellcheck = false;
  code.value = effect.source;
  code.setAttribute("aria-label", "用于绘制此视效片段的代码");
  code.addEventListener("focus", () => checkpoint(), { once: true });
  let wait = null;
  code.addEventListener("input", () => {
    effect.source = code.value;
    touchEffect(effect);
    save();
    clearTimeout(wait);
    wait = setTimeout(previewEffect, 350);
  });
  code.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    event.preventDefault();
    code.setRangeText("  ", code.selectionStart, code.selectionEnd, "end");
    code.dispatchEvent(new Event("input"));
  });
  const error = document.createElement("p");
  error.className = "fx-error";
  error.id = "fxError";
  error.hidden = true;

  const controls = document.createElement("div");
  controls.className = "fx-controls";
  controls.id = "fxControls";

  const actions = document.createElement("div");
  actions.className = "row";
  const go = document.createElement("button");
  go.className = "primary";
  go.textContent = fx.rendering?.id === effect.id ? "正在渲染 " + fx.rendering.done + " of " + fx.rendering.total : "渲染";
  go.disabled = Boolean(fx.rendering);
  go.title = "逐帧绘制到下方画面上，并保存为此视效片段的版本";
  go.addEventListener("click", () => renderEffectTake(effect.id));
  const drop = document.createElement("button");
  drop.className = "quiet";
  drop.textContent = "移除";
  drop.addEventListener("click", () => removeEffect(effect.id));
  actions.append(go, drop);

  panel.replaceChildren(
    section("视效片段", [field("名称", effect.name, (v) => { effect.name = v || "VFX"; renderEffects(); }), state_]),
    section("控件", [controls]),
    ...(Object.keys(effect.inputs || {}).length ? [section("可用于绘制的图片", [Object.assign(document.createElement("p"), {
      className: "hint", textContent: Object.entries(effect.inputs).map(([name, asset]) => "env.inputs." + name + ": " + asset.file).join("\n"),
      style: "white-space: pre-wrap" })])] : []),
    section("代码", [code, error]),
    actions,
  );
  renderEffectControls();
  showEffectError();
}

// One exact frame of the picture lane, for a render: the clip under that frame of the timeline, at that frame.
const fxSource = document.createElement("video");
fxSource.muted = true;
fxSource.preload = "auto";
fxSource.playsInline = true;

async function exactBelow(frame, w, h, work) {
  const item = leading(frame);
  const url = item && frame < itemEnd(item) ? sourceOf(item) : null;
  if (!url) return null;
  const seconds = sourceSeconds(item, frame) + 0.5 / FPS;      // the middle of the frame, clear of rounding
  if (effectBlockedSource.get(fxSource) !== url) {
    if (fxSource.dataset.url !== url) {
      fxSource.dataset.url = url;
      fxSource.src = url;
      await new Promise((resolve) => {
        fxSource.addEventListener("loadeddata", resolve, { once: true });
        fxSource.addEventListener("error", () => {
          effectBlockedSource.set(fxSource, url);
          resolve();
        }, { once: true });
      });
    }
    if (effectBlockedSource.get(fxSource) !== url && Math.abs(fxSource.currentTime - seconds) > 1e-4) {
      await new Promise((resolve) => {
        fxSource.addEventListener("seeked", resolve, { once: true });
        fxSource.currentTime = seconds;
      });
    }
  }
  return effectBelowBitmap(work, fxSource, item, seconds, true);
}

// Renders a VFX clip: every frame drawn by its code over the exact picture below, sent to the server, made into a take.
async function renderEffectTake(id, claimed = null) {
  const effect = effectOf(id);
  if (!effect || fx.rendering) return;
  const folder = state.folder;
  fx.rendering = { id, done: 0, total: effect.frames, name: effect.name, began: performance.now(), title: document.title };
  renderAll();
  const runtime = new VfxRuntime();
  const path = "/project/" + encodeURIComponent(folder) + "/effect/" + encodeURIComponent(id);
  try {
    for (let tries = 0; unsaved() && tries < 60; tries++) await new Promise((r) => setTimeout(r, 150));
    if (unsaved()) throw new Error("项目正在保存，请稍后重试。");
    const [w, h] = renderSize();
    await runtime.load({ source: effect.source, width: w, height: h, fps: FPS, frames: effect.frames, params: effect.params || {},
      inputs: await effectInputs(effect), data: effect.data ?? null });
    const work = Object.assign(document.createElement("canvas"), { width: w, height: h }).getContext("2d");
    const out = Object.assign(document.createElement("canvas"), { width: w, height: h }).getContext("2d");
    const job = claimed || "j" + Math.random().toString(16).slice(2, 12);
    let batch = [];
    const send = async () => {
      if (!batch.length) return;
      const response = await fetch(serverURL("/h3take/api" + path + "/frames?job=" + job), { method: "POST", body: new Blob(batch) });
      if (!response.ok) throw new Error((await response.text()) || "服务器拒绝接收这些帧。");
      batch = [];
    };
    for (let k = 0; k < effect.frames; k++) {
      const bitmap = await runtime.frame(k, await exactBelow(effect.start + k, w, h, work));
      out.drawImage(bitmap, 0, 0, w, h);
      bitmap.close();
      const blob = await new Promise((resolve) => out.canvas.toBlob(resolve, "image/jpeg", 0.93));
      const size = new DataView(new ArrayBuffer(4));
      size.setUint32(0, blob.size);
      batch.push(size.buffer, blob);
      if (batch.length >= 24) await send();
      fx.rendering.done = k + 1;
      showEffectProgress();
    }
    await send();
    const result = await postJson(path + "/take", { job });
    if (folder === state.folder && !unsaved()) adopt(result.project);
    toast(effect.name + "渲染已完成。");
  } catch (error) {
    fx.error = { id, message: error.message || String(error), line: error.line ?? null };
    toast("视效渲染已停止：" + (error.message || error), true);
    if (claimed) {
      // An agent asked for this render: tell it why it failed, on the clip.
      const text = (error.line ? "Line " + error.line + ": " : "") + (error.message || String(error));
      postJson(path + "/take", { error: text }).then((result) => {
        if (folder === state.folder && !unsaved()) adopt(result.project);
      }).catch(() => {});
    }
  } finally {
    runtime.dispose();
    document.title = fx.rendering.title;
    fx.rendering = null;
    renderAll();
  }
}

// An agent asks for a VFX render with the render_effect operation. The code runs in a browser, so this editor looks
// for such requests, claims one so no other open editor does it too, and renders it.
async function serveEffectRequests() {
  if (!state.project || fx.rendering || unsaved()) return;
  const waiting = (state.project.effects || []).find((e) => e.queued === true);
  if (!waiting) return;
  const job = "j" + Math.random().toString(16).slice(2, 12);
  const folder = state.folder;
  try {
    const reply = await postJson("/project/" + encodeURIComponent(folder) + "/effect/" + encodeURIComponent(waiting.id) + "/take", { claim: job });
    if (!reply.claimed || folder !== state.folder) {
      waiting.queued = { job: "elsewhere" };      // another editor has it; the next project update says how it went
      return;
    }
    waiting.queued = { job };
    await renderEffectTake(waiting.id, job);
  } catch (_) {
    // The server was not reachable just now; the next look tries again.
  }
}
setInterval(serveEffectRequests, 2000);

const EFFECT_STARTER = `// A VFX clip is a module that draws each frame. frame(env, k) must depend only on k.
// env: canvas, width, height, fps, frames, params, THREE, below (the picture under this frame, or null)
export const meta = {
  controls: {
    text: { type: 'text', default: 'Title' },
    size: { type: 'number', min: 0.03, max: 0.3, step: 0.005, default: 0.09, label: 'Size' },
    color: { type: 'color', default: '#ece8df' },
  },
};

export function frame(env, k) {
  const c = env.canvas.getContext('2d');
  const { width: w, height: h } = env;
  c.clearRect(0, 0, w, h);
  if (env.below) c.drawImage(env.below, 0, 0, w, h);
  else { c.fillStyle = '#1b1e23'; c.fillRect(0, 0, w, h); }
  const t = Math.min(1, k / 12);                       // half a second in
  const ease = 1 - Math.pow(1 - t, 3);
  c.font = '700 ' + Math.round(h * env.params.size) + 'px "Segoe UI", system-ui, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.globalAlpha = ease;
  c.shadowColor = 'rgba(0,0,0,0.6)';
  c.shadowBlur = h * 0.02;
  c.fillStyle = env.params.color;
  c.fillText(env.params.text, w / 2, h * 0.5 + (1 - ease) * h * 0.04);
  c.globalAlpha = 1;
  c.shadowBlur = 0;
}
`;

/* Rating a range of the cut with Gemini Decision */

// The range marked on the timeline, in frames: I and O at the playhead, or a Shift-drag on the ruler.
function setRange(a, b) {
  const key = viewing() ? "sourceRange" : "range";
  state[key] = a === null || b === null ? null : boundedRange({ a, b }, viewEnd());
  showRange();
}

function boundedRange(range, end) {
  if (!range || end <= 0) return null;
  const a = Math.max(0, Math.min(end, Math.round(Math.min(range.a, range.b))));
  const b = Math.max(0, Math.min(end, Math.round(Math.max(range.a, range.b))));
  return b > a ? { a, b } : null;
}

function currentRange() {
  return boundedRange(viewing() ? state.sourceRange : state.range, viewEnd());
}

function promptEditRange(clip, take, selected) {
  if (viewing()?.id === clip.id && state.sourceRange) return boundedRange(state.sourceRange, take.frames);
  const placements = sorted().filter(item => item.clip === clip.id);
  const item = selected || placements.find(item => item.id === state.item) || placements[0];
  if (!item) return { a: 0, b: take.frames };
  if (!state.range) return boundedRange({ a: item.in, b: item.out }, take.frames);
  const a = Math.max(state.range.a, item.start), b = Math.min(state.range.b, itemEnd(item));
  if (a >= b) return null;
  const speed = speedOf(item);
  return boundedRange({
    a: Math.min(item.out, item.in + Math.round((a - item.start) * speed)),
    b: b === itemEnd(item) ? item.out : Math.min(item.out, item.in + Math.round((b - item.start) * speed)),
  }, take.frames);
}

let promptEditTarget = null;
function motionUnavailable(clip) {
  if (!clip) return "Select a clip first";
  if (!activeTake(clip) && !clip.motion) return "Render or import a take first";
  if (jobFor(clip.id)) return "The clip is rendering";
  return "";
}

function motionWindowSummary(frames, preset = "standard") {
  const total = Math.max(0, Math.round(Number(frames) || 0));
  const realismRefine = preset === "realism_fast" || preset === "realism";
  const maxWin = realismRefine ? 107 : 141;
  const stride = realismRefine ? 85 : 102;
  if (total <= maxWin) return { windows: 1, label: "Single pass" };
  let windows = 0;
  let pos = 0;
  while (pos < total) {
    windows += 1;
    if (total - pos <= maxWin) break;
    pos += stride;
  }
  return { windows, label: windows + (realismRefine ? "-window 1088p relay" : "-window relay") };
}

function motionRequiredGroups(mode, poseStrength, quality) {
  const groups = [];
  if (mode === "replace") {
    groups.push("replace");
    if (Number(poseStrength) > 0) groups.push("pose");
  } else if (mode === "rescene") {
    if (Number(poseStrength) > 0) groups.push("pose");
  } else {
    groups.push("pose");
  }
  if (quality === "sharp" || quality === "fast_sharp") groups.push("sharp");
  return groups;
}

function motionRangeBounds(clip, take, item) {
  if (clip.motion?.source) {
    const src = clip.motion.source;
    const total = Math.max(src.frames || 0, src.out || 0);
    return { a: src.in || 0, b: src.out || total, total, clamped: false };
  }
  if (!take) return null;
  const raw = promptEditRange(clip, take, item) || { a: 0, b: take.frames };
  const maxFrames = MOTION_MAX_SECONDS * FPS;
  const clamped = raw.b - raw.a > maxFrames;
  const b = clamped ? raw.a + maxFrames : raw.b;
  return { a: raw.a, b, total: take.frames, clamped };
}

function openPromptEdit(clip, item) {
  const take = activeTake(clip);
  if (!take || jobFor(clip.id)) return;
  const range = promptEditRange(clip, take, item);
  if (!range || range.b - range.a < 2 * FPS || range.b - range.a > 15 * FPS) {
    toast("Mark 2 to 15 seconds within this clip with In and Out, or trim it to that length.", true);
    return;
  }
  promptEditTarget = { folder: state.folder, clip: clip.id, take: take.id, in: range.a, out: range.b };
  $("promptEditForm").reset();
  $("promptEditTitle").textContent = "Edit with prompt";
  $("promptEditTextLabel").textContent = "What should change?";
  $("promptEditText").required = true;
  $("promptEditText").placeholder = "Turn the scene into black and white. Keep the same framing and movement.";
  $("promptEditImageLabel").textContent = "Replacement first frame (optional)";
  $("promptEditFirst").required = false;
  $("promptEditRange").textContent = clip.name + " · " + timecode(range.a) + " – " + timecode(range.b - 1)
    + " · " + ((range.b - range.a) / FPS).toFixed(2) + " s";
  $("promptEditStatus").textContent = "The edit appears in Takes and keeps the source audio.";
  $("promptEditStatus").classList.remove("bad");
  $("promptEdit").showModal();
}

$("promptEditCancel").addEventListener("click", () => $("promptEdit").close());
$("promptEdit").addEventListener("cancel", event => {
  if ($("promptEditRender").disabled) event.preventDefault();
});
$("promptEditForm").addEventListener("submit", async event => {
  event.preventDefault();
  const target = promptEditTarget;
  const status = $("promptEditStatus"), go = $("promptEditRender"), cancel = $("promptEditCancel");
  const prompt = $("promptEditText").value.trim();
  if (!prompt) {
    status.classList.add("bad");
    status.textContent = "Describe what should change.";
    $("promptEditText").focus();
    return;
  }
  const clip = clipOf(target.clip);
  go.disabled = cancel.disabled = true;
  status.classList.remove("bad");
  status.textContent = "Queueing prompt edit…";
  try {
    if (target.folder !== state.folder || !clip?.takes.some(take => take.id === target.take))
      throw new Error("The source take is unavailable. Reopen the render dialog.");
    const edit = { take: target.take, in: target.in, out: target.out, prompt };
    const file = $("promptEditFirst").files[0];
    if (file) edit.first = await uploadPicture(file);
    if (target.folder !== state.folder) throw new Error("The project changed. Reopen the render dialog.");
    if (!await renderClip(clip, $("promptEditQuality").value, undefined, undefined, edit))
      throw new Error("The edit was not queued. Check whether the clip is already rendering.");
    $("promptEdit").close();
    if (clip.id === state.clip) showTab("takes");
    toast("Prompt edit queued. The new take will appear in Takes.");
  } catch (error) {
    status.textContent = error.message;
    status.classList.add("bad");
  } finally {
    go.disabled = cancel.disabled = false;
  }
});

let motionTarget = null;
let motionSelectedCast = null;
let motionSelectedCatalog = null;
let motionDroppedFile = null;
let motionSwapTouched = false;
const motionSetup = { report: null, timer: 0, was: null, expanded: false };
const motionSetupJob = () => motionSetup.report?.job || null;
const motionSetupRunning = () => motionSetupJob()?.state === "running";

async function loadMotionSetup() {
  try {
    const report = await api("/models/motion");
    motionSetup.report = report;
    if (report?.motion) state.motion = report.motion;
  } catch (_) {
    motionSetup.report = null;
  }
  return motionSetup.report;
}

function watchMotionSetup() {
  if (motionSetup.timer) return;
  motionSetup.was = motionSetupJob()?.state || null;
  motionSetup.timer = setInterval(async () => {
    await loadMotionSetup();
    const now = motionSetupJob()?.state || null;
    if ($("motionTransferDialog").open) drawMotionModels();
    if (now === "running") return;
    clearInterval(motionSetup.timer);
    motionSetup.timer = 0;
    if (motionSetup.was !== "running") return;
    motionSetup.was = now;
    await refreshProjects(state.folder).catch(() => {});
    if ($("motionTransferDialog").open) drawMotionModels();
    updateTools();
    renderInspector();
    if (now === "done") toast("Motion transfer models are ready.");
    else if (now === "failed") toast("The motion model download stopped: " + (motionSetupJob()?.error || "it failed") + ".", true);
  }, 1000);
}

function defaultMotionSwapLora() {
  if ($("motionStyle")?.value === "preserve") return 0.5;
  const q = $("motionQuality")?.value || "";
  return (q === "realism_fast" || q === "realism" || q === "fast_sharp" || q === "draft") ? 0.85 : 1.0;
}

function updateMotionRangeSummary() {
  if (!motionTarget) return;
  const a = Math.max(0, Math.round(Number($("motionIn").value) || 0));
  const b = Math.max(a + 1, Math.round(Number($("motionOut").value) || 0));
  const frames = Math.max(0, b - a);
  const q = $("motionQuality")?.value || "standard";
  const win = motionWindowSummary(frames, (q === "realism_fast" || q === "realism") ? q : "standard");
  const suffix = win.windows > 1 ? " · " + win.label : "";
  $("motionDialogRange").textContent = motionTarget.sourceName + " · " + timecode(a) + " – " + timecode(Math.max(0, b - 1))
    + " · " + (frames / FPS).toFixed(2) + " s" + suffix;
}

function setMotionStrengthDisplay(value) {
  const out = $("motionStrengthValue");
  if (out) out.value = Number(value).toFixed(2);
}

function setMotionSwapDisplay(value) {
  const out = $("motionSwapLoraValue");
  if (out) out.value = Number(value).toFixed(2);
}

function syncMotionModeControls(resetStrength = false) {
  const mode = $("motionMode").value;
  const replace = mode === "replace";
  const rescene = mode === "rescene";
  const videoRef = replace || rescene;
  $("motionStyleField").hidden = !videoRef;
  $("motionSwapLoraField").hidden = !replace;
  $("motionPlateField").hidden = !replace;
  const strength = $("motionStrength");
  strength.min = videoRef ? "0" : "0.1";
  if (resetStrength) {
    strength.value = videoRef ? "0" : "1";
    $("motionIsolate").checked = !rescene;
  } else if (!videoRef && Number(strength.value) < 0.1) {
    strength.value = "1";
  }
  const label = $("motionStrengthLabel");
  if (label && label.firstChild) {
    label.firstChild.textContent = replace
      ? "Pose reinforcement (0 = fast video-ref) "
      : rescene
        ? "Pose lock for conflicting reference pose (0 = off, 0.75 = strong) "
        : "Pose strength ";
  }
  setMotionStrengthDisplay(strength.value);
  if (replace && !motionSwapTouched) {
    const val = defaultMotionSwapLora();
    $("motionSwapLora").value = String(val);
    setMotionSwapDisplay(val);
  }
  $("motionNotesLabel").textContent = rescene
    ? "New outfit & scene description (recommended)"
    : replace ? "Character / scene notes (optional)" : "Scene direction (optional)";
  $("motionNotes").placeholder = rescene
    ? "e.g. Wearing a white linen sundress on a sunlit Mediterranean stone terrace overlooking the sea."
    : replace
      ? "Optional: brief hair, outfit or style note (helpful when mapping a full-body still onto a close-up)."
      : "Full-body shot in a charcoal dance studio with a gray floor.";
  updateMotionRangeSummary();
  drawMotionModels();
}

function motionMemberPicture(person) {
  if (!person) return null;
  if (person.file) return { file: person.file, subfolder: person.subfolder || "" };
  const first = (person.pictures || []).find((row) => row?.file);
  return first ? { file: first.file, subfolder: first.subfolder || "" } : null;
}

function motionCastMembers(project, catalog) {
  const seenCatalog = new Set();
  const rows = [];
  for (const person of project?.cast || []) {
    if (person.catalog?.id) seenCatalog.add(person.catalog.id);
    const pic = motionMemberPicture(person);
    if (!pic) continue;
    rows.push({ kind: "cast", id: person.id, name: person.name, ...pic });
  }
  for (const entry of catalog || []) {
    if (seenCatalog.has(entry.id)) continue;
    const pic = motionMemberPicture(entry);
    if (!pic) continue;
    rows.push({ kind: "catalog", id: entry.id, name: entry.name, ...pic });
  }
  return rows;
}

let motionCharBlobUrl = null;

function revokeMotionBlob() {
  if (motionCharBlobUrl) {
    URL.revokeObjectURL(motionCharBlobUrl);
    motionCharBlobUrl = null;
  }
}

function updateMotionCharPreview() {
  const drop = $("motionCharDrop");
  const preview = $("motionCharPreview");
  const empty = $("motionCharEmpty");
  const thumb = $("motionCharThumb");
  const nameEl = $("motionCharName");
  const subEl = $("motionCharSub");
  const clearBtn = $("motionCharClear");
  if (!drop || !preview || !empty) return;
  revokeMotionBlob();

  const pickedFile = motionDroppedFile || $("motionCharFile").files?.[0];
  let thumbSrc = "";
  let title = "";
  let sub = "";
  let canClear = true;

  if (pickedFile) {
    motionCharBlobUrl = URL.createObjectURL(pickedFile);
    thumbSrc = motionCharBlobUrl;
    title = pickedFile.name;
    sub = "Uploaded image · drop another or click Upload image…";
  } else if (motionSelectedCast) {
    const member = (state.project?.cast || []).find((p) => p.id === motionSelectedCast);
    const pic = motionMemberPicture(member);
    if (member && pic) {
      thumbSrc = assetUrl(pic);
      title = member.name;
      sub = "Project Cast member";
    }
  } else if (motionSelectedCatalog) {
    const entry = (state.catalog || []).find((e) => e.id === motionSelectedCatalog);
    const pic = motionMemberPicture(entry);
    if (entry && pic) {
      thumbSrc = assetUrl(pic);
      title = entry.name;
      sub = "From Cast catalog · adds to project on render";
    }
  } else if (motionTarget?.existingCharacter?.file) {
    thumbSrc = assetUrl(motionTarget.existingCharacter);
    title = motionTarget.existingCharacter.file;
    sub = "Current character reference";
    canClear = false;
  }

  const hasChoice = Boolean(thumbSrc);
  drop.classList.toggle("has-choice", hasChoice);
  preview.hidden = !hasChoice;
  empty.hidden = hasChoice;
  if (hasChoice) {
    thumb.src = thumbSrc;
    nameEl.textContent = title;
    subEl.textContent = sub;
    if (clearBtn) clearBtn.hidden = !canClear;
  }
}

function drawMotionCastPicker() {
  const box = $("motionCastPicker");
  const members = motionCastMembers(state.project, state.catalog);
  box.replaceChildren();
  if (!members.length) {
    const empty = document.createElement("p");
    empty.className = "motion-cast-empty";
    empty.textContent = "No cast members with pictures yet — upload or drop an image below.";
    box.append(empty);
    updateMotionCharPreview();
    return;
  }
  for (const member of members) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "motion-cast-chip";
    chip.setAttribute("role", "radio");
    const active = member.kind === "cast"
      ? motionSelectedCast === member.id
      : motionSelectedCatalog === member.id;
    chip.setAttribute("aria-checked", String(active));
    const img = document.createElement("img");
    img.src = assetUrl(member);
    img.alt = "";
    const name = document.createElement("span");
    name.textContent = member.name;
    chip.append(img, name);
    if (member.kind === "catalog") {
      const tag = document.createElement("span");
      tag.className = "motion-cast-tag";
      tag.textContent = "Catalog";
      chip.append(tag);
    }
    chip.addEventListener("click", () => {
      if (member.kind === "cast") {
        motionSelectedCast = motionSelectedCast === member.id ? null : member.id;
        motionSelectedCatalog = null;
      } else {
        motionSelectedCatalog = motionSelectedCatalog === member.id ? null : member.id;
        motionSelectedCast = null;
      }
      if (motionSelectedCast || motionSelectedCatalog) {
        motionDroppedFile = null;
        $("motionCharFile").value = "";
      }
      drawMotionCastPicker();
    });
    box.append(chip);
  }
  updateMotionCharPreview();
}

function drawMotionModels() {
  const panel = $("motionModelsPanel");
  const mode = $("motionMode").value;
  const poseStrength = Number($("motionStrength").value) || 0;
  const quality = $("motionQuality").value;
  const needed = motionRequiredGroups(mode, poseStrength, quality);
  const report = motionSetup.report;
  const status = report?.motion || state.motion;
  const job = motionSetupJob();
  const running = job?.state === "running";
  const liveRows = new Map((job?.files || []).map((row) => [row.id, row]));

  const missingGroups = report
    ? needed.filter((g) => !(report.groups?.[g]?.installed))
    : [];
  const allMissingGroups = report
    ? Object.entries(report.groups || {}).filter(([, info]) => !info.installed).map(([g]) => g)
    : [];
  const showGroups = motionSetup.expanded ? ["replace", "pose", "sharp"] : needed;
  const needsModels = missingGroups.length > 0;

  let backendBlocked = "";
  if (status) {
    if (mode === "replace" && !status.replace) backendBlocked = "Character replacement needs " + status.replace_missing.join(", ") + ".";
    else if (mode === "rescene" && status.rescene === false) backendBlocked = "New-scene motion transfer needs " + (status.rescene_missing || []).join(", ") + ".";
    else if ((mode === "choreography" || poseStrength > 0) && !status.pose_control) backendBlocked = "Pose control needs " + status.pose_missing.join(", ") + ".";
    else if ((quality === "sharp" || quality === "fast_sharp") && !status.sharp_ready) backendBlocked = "Sharp 2x needs RelayVSR models.";
  }

  panel.hidden = !(needsModels || running || motionSetup.expanded || Boolean(backendBlocked));
  if (!report) {
    $("motionModelsTitle").textContent = "Motion models";
    $("motionModelsSummary").textContent = backendBlocked || "";
    $("motionModelsList").replaceChildren();
    $("motionModelsProgress").hidden = true;
    $("motionModelsDownload").hidden = true;
    $("motionModelsStop").hidden = true;
    $("motionModelsHint").textContent = "";
    $("motionDialogSubmit").disabled = Boolean(backendBlocked);
    return;
  }

  const shownFiles = report.files.filter((f) => showGroups.includes(f.group) || liveRows.has(f.id));
  const downloadGroups = missingGroups.length ? missingGroups : allMissingGroups;
  const missingIds = new Set(downloadGroups.flatMap((g) => report.groups?.[g]?.missing || []));
  const downloadBytes = report.files.filter((f) => missingIds.has(f.id))
    .reduce((sum, f) => sum + Math.max(0, f.bytes - (f.partial || 0)), 0);

  $("motionModelsTitle").textContent = needsModels ? "Missing motion models" : "Optional motion models";
  $("motionModelsSummary").textContent = needsModels
    ? gb(downloadBytes) + " needed for current settings"
    : allMissingGroups.length ? "Ready for current settings · " + gb(downloadBytes) + " optional remaining" : "All packs installed";

  $("motionModelsList").replaceChildren(...shownFiles.map((file) => {
    const row = document.createElement("li");
    const live = liveRows.get(file.id);
    const name = document.createElement("div");
    name.className = "setup-name";
    const title = document.createElement("b");
    title.textContent = file.title;
    const where = document.createElement("small");
    where.textContent = file.file + " in " + (file.folder_shown || "models/" + file.folder);
    where.title = file.file + " in " + (file.folder_path || "models/" + file.folder);
    const terms = document.createElement("small");
    const link = document.createElement("a");
    link.href = file.license.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = file.license.name;
    terms.append("License: ", link);
    name.append(title, where, terms);
    const size = document.createElement("span");
    size.className = "packer-size";
    size.textContent = gb(file.bytes);
    const say = document.createElement("span");
    say.className = "setup-state";
    if (live) {
      say.textContent = FILE_STATES[live.state] || live.state;
      if (live.state === "downloading" && live.done) say.textContent += ", " + Math.floor((100 * live.done) / live.bytes) + "%";
      if (live.error) say.textContent += ": " + live.error;
      say.classList.toggle("bad", live.state === "failed");
      say.classList.toggle("good", live.state === "done" || live.state === "skipped");
    } else if (file.installed) {
      say.textContent = "In place";
      say.classList.add("good");
    } else if (file.partial) {
      say.textContent = gb(file.partial) + " partial";
    } else {
      say.textContent = file.group === "replace" ? "Replace pack" : file.group === "pose" ? "Pose pack" : "Sharp 2x";
    }
    row.append(name, size, say);
    if (live && live.state !== "waiting" && live.state !== "not started") {
      const bar = document.createElement("div");
      bar.className = "opener-bar";
      const fill = document.createElement("i");
      fill.style.width = Math.floor((100 * live.done) / Math.max(1, live.bytes)) + "%";
      bar.append(fill);
      row.append(bar);
    }
    return row;
  }));

  const progress = $("motionModelsProgress");
  progress.hidden = !job;
  if (job) {
    const share = job.bytes ? job.done / job.bytes : 0;
    const pct = Math.floor(share * 100);
    $("motionModelsFill").style.width = pct + "%";
    progress.querySelector(".opener-bar")?.setAttribute("aria-valuenow", String(pct));
    const words = [gb(job.done) + " of " + gb(job.bytes)];
    if (running && job.rate) words.push(gb(job.rate) + "/s", timeLeft((job.bytes - job.done) / job.rate));
    if (job.state === "stopped") words.push("stopped (resumable)");
    if (job.state === "failed") words.push(job.error || "failed");
    $("motionModelsProgressText").textContent = words.filter(Boolean).join(", ") + ".";
  }

  const dl = $("motionModelsDownload");
  dl.hidden = running || !downloadGroups.length;
  dl.disabled = false;
  dl.dataset.groups = downloadGroups.join(",");
  dl.textContent = needsModels
    ? "Download required (" + gb(downloadBytes) + ")"
    : "Download optional packs (" + gb(downloadBytes) + ")";
  $("motionModelsStop").hidden = !running;
  const hint = $("motionModelsHint");
  hint.classList.remove("bad");
  if (backendBlocked && !needsModels) {
    hint.textContent = backendBlocked;
    hint.classList.add("bad");
  } else if (job?.state === "failed" && !running) {
    hint.textContent = job.error || "Download failed.";
    hint.classList.add("bad");
  } else {
    hint.textContent = needsModels ? "Downloads from Hugging Face with sha256 verification." : "";
  }
  $("motionDialogSubmit").disabled = Boolean(backendBlocked) || needsModels || running;
}

async function openMotionTransfer(clip, item = null) {
  const unavailable = motionUnavailable(clip);
  if (unavailable) return toast(unavailable, true);
  const editing = Boolean(clip.motion?.source);
  const take = activeTake(clip);
  const bounds = motionRangeBounds(clip, take, item);
  if (!bounds || bounds.total < 2 * FPS) {
    return toast("Select a clip of at least 2 seconds for motion transfer.", true);
  }
  if (bounds.b - bounds.a < 2 * FPS) {
    return toast("Mark 2 to 30 seconds within this clip with In and Out, or adjust the range.", true);
  }
  const sourceClip = editing && clip.motion.source.clip ? clipOf(clip.motion.source.clip) : clip;
  const anchorItem = editing ? null
    : (item || state.project.timeline.find((i) => i.id === state.item && i.clip === clip.id)
      || sorted().find((i) => i.clip === clip.id) || null);
  motionTarget = {
    folder: state.folder,
    editClip: editing ? clip.id : null,
    clip: editing ? (clip.motion.source.clip || clip.id) : clip.id,
    take: editing ? clip.motion.source.take : take.id,
    item: anchorItem?.id || null,
    source: editing ? structuredClone(clip.motion.source) : null,
    existingCharacter: editing ? structuredClone(clip.motion.character) : null,
    sourceName: sourceClip?.name || clip.motion?.source?.file || clip.name,
    total: bounds.total,
  };
  motionSetup.expanded = false;
  $("motionDialogForm").reset();
  $("motionAdvanced").open = false;

  const existing = editing ? clip.motion : null;
  const defaultMode = existing?.mode || (state.motion?.default_mode || "replace");
  $("motionDialogTitle").textContent = editing ? "Edit motion transfer" : "Motion transfer";
  $("motionDialogSubmit").textContent = editing ? "Save & render" : "Create & render";
  $("motionMode").value = defaultMode;
  $("motionStyle").value = existing?.style || "auto";
  const defaultQuality = existing?.preset && existing.preset !== "standard"
    ? existing.preset
    : existing?.sharp
      ? "sharp"
      : editing
        ? (activeTake(clip)?.quality === "final" ? "final" : "draft")
        : "realism_fast";
  $("motionQuality").value = defaultQuality;
  const placementField = $("motionPlacementField");
  if (placementField) {
    placementField.hidden = editing || !anchorItem;
    $("motionPlacement").value = "clips";
  }
  $("motionNotes").value = editing ? (clip.action || "") : "";
  $("motionIn").min = "0";
  $("motionIn").max = String(Math.max(0, bounds.total - 2 * FPS));
  $("motionIn").value = String(bounds.a);
  $("motionOut").min = String(2 * FPS);
  $("motionOut").max = String(bounds.total);
  $("motionOut").value = String(bounds.b);
  $("motionIsolate").checked = existing ? existing.isolate !== false : defaultMode !== "rescene";
  $("motionPlate").checked = existing ? existing.plate !== false : true;
  const defaultSwap = existing?.swap_lora ?? defaultMotionSwapLora();
  $("motionSwapLora").value = String(defaultSwap);
  setMotionSwapDisplay(defaultSwap);
  motionSwapTouched = existing?.swap_lora !== undefined;
  $("motionStrength").value = String(existing?.strength ?? (defaultMode === "choreography" ? 1 : 0));
  motionSelectedCast = existing?.cast || null;
  motionSelectedCatalog = null;
  motionDroppedFile = null;

  drawMotionCastPicker();
  updateMotionRangeSummary();
  syncMotionModeControls(false);

  const status = $("motionDialogStatus");
  status.classList.remove("bad");
  status.textContent = editing
    ? "Queues a new take on this clip."
    : bounds.clamped
      ? "Clamped to first 30 s · adjust In/Out in Advanced."
      : "Keeps source audio and leaves your timeline untouched.";

  $("motionTransferDialog").showModal();
  await Promise.all([loadMotionSetup(), loadCatalog()]);
  if ($("motionTransferDialog").open) {
    drawMotionCastPicker();
    if (!existing && state.motion?.default_mode && $("motionMode").value !== state.motion.default_mode) {
      $("motionMode").value = state.motion.default_mode;
      syncMotionModeControls(true);
    } else {
      drawMotionModels();
    }
    if (motionSetupRunning()) watchMotionSetup();
  }
}

$("motionDialogCancel").addEventListener("click", () => $("motionTransferDialog").close());
$("motionTransferDialog").addEventListener("close", revokeMotionBlob);
$("motionTransferDialog").addEventListener("cancel", (event) => {
  if ($("motionDialogSubmit").disabled && $("motionDialogCancel").disabled) event.preventDefault();
});
$("motionPlacement")?.addEventListener("change", () => {
  const status = $("motionDialogStatus");
  if (!status || status.classList.contains("bad") || motionTarget?.editClip) return;
  status.textContent = $("motionPlacement").value === "replace"
    ? "Swaps the selected timeline clip in place without shifting other clips."
    : "Keeps source audio and leaves your timeline untouched.";
});
$("motionMode").addEventListener("change", () => syncMotionModeControls(true));
$("motionStyle").addEventListener("change", () => {
  if (!motionSwapTouched) {
    const val = defaultMotionSwapLora();
    $("motionSwapLora").value = String(val);
    setMotionSwapDisplay(val);
  }
});
$("motionQuality").addEventListener("change", () => {
  if (!motionSwapTouched && $("motionMode").value === "replace") {
    const val = defaultMotionSwapLora();
    $("motionSwapLora").value = String(val);
    setMotionSwapDisplay(val);
  }
  updateMotionRangeSummary();
  drawMotionModels();
});
$("motionStrength").addEventListener("input", (event) => {
  setMotionStrengthDisplay(event.target.value);
  drawMotionModels();
});
$("motionSwapLora").addEventListener("input", (event) => {
  motionSwapTouched = true;
  setMotionSwapDisplay(event.target.value);
});
$("motionIn").addEventListener("input", updateMotionRangeSummary);
$("motionOut").addEventListener("input", updateMotionRangeSummary);
$("motionCharFile").addEventListener("change", () => {
  if ($("motionCharFile").files[0]) {
    motionDroppedFile = null;
    motionSelectedCast = null;
    motionSelectedCatalog = null;
    drawMotionCastPicker();
  } else {
    updateMotionCharPreview();
  }
});
$("motionCharPickBtn")?.addEventListener("click", () => $("motionCharFile").click());
$("motionCharDrop")?.addEventListener("click", (event) => {
  if (event.target.closest("button, input")) return;
  if (!$("motionCharDrop").classList.contains("has-choice")) $("motionCharFile").click();
});
$("motionCharDrop")?.addEventListener("keydown", (event) => {
  if ((event.key === "Enter" || event.key === " ") && !event.target.closest("button")) {
    event.preventDefault();
    $("motionCharFile").click();
  }
});
$("motionCharClear")?.addEventListener("click", (event) => {
  event.stopPropagation();
  motionDroppedFile = null;
  motionSelectedCast = null;
  motionSelectedCatalog = null;
  $("motionCharFile").value = "";
  drawMotionCastPicker();
});
dropTarget($("motionCharDrop"), (file) => {
  motionDroppedFile = file;
  motionSelectedCast = null;
  motionSelectedCatalog = null;
  $("motionCharFile").value = "";
  drawMotionCastPicker();
}, "a character picture");
$("motionModelsToggle").addEventListener("click", async () => {
  motionSetup.expanded = !motionSetup.expanded;
  if (!motionSetup.report) await loadMotionSetup();
  drawMotionModels();
});
$("motionModelsDownload").addEventListener("click", async () => {
  const btn = $("motionModelsDownload");
  const groups = (btn.dataset.groups || "replace").split(",").filter(Boolean);
  btn.disabled = true;
  try {
    motionSetup.report = await postJson("/models/motion/download", { groups });
    if (motionSetup.report?.motion) state.motion = motionSetup.report.motion;
    watchMotionSetup();
  } catch (error) {
    $("motionModelsHint").textContent = error.message;
    $("motionModelsHint").classList.add("bad");
  }
  btn.disabled = false;
  drawMotionModels();
});
$("motionModelsStop").addEventListener("click", async () => {
  $("motionModelsStop").disabled = true;
  try {
    motionSetup.report = await postJson("/models/motion/cancel", {});
    if (motionSetup.report?.motion) state.motion = motionSetup.report.motion;
  } catch (error) {
    toast(error.message, true);
  }
  $("motionModelsStop").disabled = false;
  drawMotionModels();
});

$("motionDialogForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const target = motionTarget;
  if (!target) return;
  const status = $("motionDialogStatus");
  const go = $("motionDialogSubmit");
  const cancel = $("motionDialogCancel");
  const inFrame = Math.round(Number($("motionIn").value));
  const outFrame = Math.round(Number($("motionOut").value));
  const span = outFrame - inFrame;
  if (!Number.isInteger(inFrame) || !Number.isInteger(outFrame) || inFrame < 0 || outFrame > target.total || outFrame <= inFrame) {
    status.classList.add("bad");
    status.textContent = "In and Out frames must fall inside the source clip (0 to " + target.total + ").";
    return;
  }
  if (span < 2 * FPS || span > MOTION_MAX_SECONDS * FPS) {
    status.classList.add("bad");
    status.textContent = "Select between 2 and " + MOTION_MAX_SECONDS + " seconds (" + (2 * FPS) + " to " + (MOTION_MAX_SECONDS * FPS) + " frames).";
    return;
  }
  const file = motionDroppedFile || $("motionCharFile").files[0];
  if (!motionSelectedCast && !motionSelectedCatalog && !file && !target.existingCharacter) {
    status.classList.add("bad");
    status.textContent = "Choose a cast member or upload a character reference image.";
    return;
  }
  go.disabled = cancel.disabled = true;
  status.classList.remove("bad");
  status.textContent = target.editClip ? "Saving motion transfer & queueing render…" : "Creating clip & queueing motion transfer…";
  try {
    if (target.folder !== state.folder) throw new Error("The project changed. Reopen the dialog.");
    await flush();
    if (target.folder !== state.folder) throw new Error("The project changed. Reopen the dialog.");
    let chosenCastId = motionSelectedCast;
    let character = target.existingCharacter;
    if (file) {
      character = await uploadPicture(file);
    } else if (motionSelectedCatalog) {
      const imported = await postJson("/project/" + target.folder + "/ops", {
        ops: [{ op: "add_cast_from_catalog", catalog: motionSelectedCatalog }],
        client: clientId,
      });
      if (target.folder !== state.folder) throw new Error("The project changed. Reopen the dialog.");
      const freshCast = await api("/project/" + target.folder);
      if (target.folder !== state.folder) throw new Error("The project changed. Reopen the dialog.");
      adopt(freshCast);
      chosenCastId = imported.results?.[0]?.cast || null;
      const member = (state.project.cast || []).find((p) => p.id === chosenCastId);
      const pic = motionMemberPicture(member);
      if (!pic) throw new Error("The selected catalog member has no picture.");
      character = pic;
    } else if (chosenCastId) {
      const member = (state.project.cast || []).find((p) => p.id === chosenCastId);
      const pic = motionMemberPicture(member);
      if (!pic) throw new Error("The selected cast member has no picture.");
      character = pic;
    }
    const mode = $("motionMode").value;
    const style = $("motionStyle").value;
    const qualityChoice = $("motionQuality").value;
    const renderQuality = qualityChoice === "draft" ? "draft" : "final";
    const presetChoice = (qualityChoice === "realism_fast" || qualityChoice === "realism" || qualityChoice === "fast_sharp")
      ? qualityChoice
      : qualityChoice === "draft"
        ? "realism_fast"
        : "standard";
    const notes = $("motionNotes").value.trim();
    const motionPayload = {
      mode,
      preset: presetChoice,
      style,
      strength: Number($("motionStrength").value),
      isolate: $("motionIsolate").checked,
      plate: mode === "replace" ? $("motionPlate").checked : false,
    };
    if (mode === "replace" && motionSwapTouched) {
      motionPayload.swap_lora = Number($("motionSwapLora").value);
    }
    if (qualityChoice === "sharp" || qualityChoice === "fast_sharp") motionPayload.sharp = true;
    if (chosenCastId) motionPayload.cast = chosenCastId;
    motionPayload.character = character;

    let ops;
    if (target.editClip) {
      motionPayload.source = { ...target.source, in: inFrame, out: outFrame };
      const fields = { motion: motionPayload, action: notes, seconds: Number((span / FPS).toFixed(3)) };
      fields.cast = chosenCastId ? [chosenCastId] : [];
      ops = [
        { op: "update_clip", clip: target.editClip, fields },
        { op: "render", clip: target.editClip, quality: renderQuality, client_id: clientId },
      ];
    } else {
      const placement = (!$("motionPlacementField")?.hidden && $("motionPlacement")?.value) || "clips";
      const replaceInPlace = placement === "replace" && Boolean(target.item);
      const addOp = {
        op: "add_motion_transfer",
        as: "mt",
        clip: target.clip,
        take: target.take,
        in: inFrame,
        out: outFrame,
        motion: motionPayload,
        action: notes,
        place: replaceInPlace,
        replace_item: replaceInPlace,
      };
      if (target.item) addOp.item = target.item;
      ops = [addOp, { op: "render", clip: "$mt", quality: renderQuality, client_id: clientId }];
    }
    const reply = await postJson("/project/" + target.folder + "/ops", { ops, client: clientId });
    if (target.folder !== state.folder) return;
    const fresh = await api("/project/" + target.folder);
    if (target.folder !== state.folder) return;
    adopt(fresh);
    const created = reply.results?.[0];
    const focusClip = target.editClip || created?.clip;
    const focusItem = target.editClip
      ? (state.project.timeline.find((i) => i.clip === target.editClip)?.id || null)
      : (created?.item || null);
    if (focusClip) {
      setCollectionOpen("clips", true);
      selectClip(focusClip, focusItem);
    }
    $("motionTransferDialog").close();
    toast(target.editClip
      ? "Motion transfer updated and queued."
      : focusItem
        ? "Replaced clip on the timeline and queued render."
        : "Created motion transfer clip in Clips and queued render.");
  } catch (error) {
    status.textContent = error.message;
    status.classList.add("bad");
  } finally {
    go.disabled = cancel.disabled = false;
    if ($("motionTransferDialog").open) drawMotionModels();
  }
});

function markIn() {
  const end = viewEnd();
  if (!end) return;
  const frame = Math.max(0, Math.min(end - 1, Math.round(here())));
  const range = currentRange();
  setRange(frame, range && range.b > frame ? range.b : end);
}

function markOut() {
  if (!viewEnd()) return;
  const frame = Math.max(1, Math.min(viewEnd(), Math.round(here()) + 1));
  const range = currentRange();
  setRange(range && range.a < frame ? range.a : 0, frame);
}

function setLoop(on) {
  state.loop = on;
  try { localStorage.setItem("h3take.loop", on ? "on" : "off"); } catch (_) {}
  showRange();
}

function showRange() {
  const band = $("range");
  state.range = boundedRange(state.range, sceneEnd());
  band.hidden = !state.range;
  if (state.range) {
    band.style.left = px(state.range.a) + "px";
    band.style.width = Math.max(2, px(state.range.b - state.range.a)) + "px";
  }
  const range = currentRange();
  $("loop").setAttribute("aria-pressed", String(state.loop));
  $("loop").title = "Loop " + (range ? "In to Out" : viewing() ? "the whole clip" : "the whole cut");
  $("markIn").disabled = $("markOut").disabled = !viewEnd();
  $("markIn").classList.toggle("marked", Boolean(range));
  $("markOut").classList.toggle("marked", Boolean(range));
  $("clearRange").hidden = $("rangeLabel").hidden = !range;
  $("rangeLabel").textContent = range ? timecode(range.a) + " – " + timecode(range.b - 1) : "";
  $("rangeLabel").title = "In to Out, including the Out frame";
  $("viewerMore").classList.toggle("marked", Boolean(range));
  $("viewerMore").title = range ? "Playback range " + $("rangeLabel").textContent + ", viewer volume and frame notes"
    : "Playback range, viewer volume and frame notes";
}

// What Rate will look at: the marked range, else the selected clip on the timeline, else the cut from its start.
const RATE_MOST = 180 * FPS;
function rateSpan() {
  if (state.range) return { a: state.range.a, b: state.range.b, what: "the marked range" };
  const item = state.project.timeline.find((i) => i.id === state.item);
  if (item) return { a: item.start, b: itemEnd(item), what: clipOf(item.clip).name };
  return { a: 0, b: Math.min(sceneEnd(), RATE_MOST), what: sceneEnd() > RATE_MOST ? "the first three minutes of the cut" : "the whole cut" };
}

const rater = { busy: false, key: null };

function raterKey() {
  const box = $("raterKey");
  const set = rater.key?.set;
  const note = document.createElement("span");
  note.textContent = set ? "A Gemini API key is set" + (rater.key.source === "environment" ? " in ComfyUI's environment." : ", saved with this ComfyUI.")
    : "Rating needs your Gemini API key. It is saved with this ComfyUI, never in a project.";
  const input = document.createElement("input");
  input.type = "password";
  input.autocomplete = "off";
  input.placeholder = set ? "Paste another key to replace it" : "Paste your Gemini API key";
  input.setAttribute("aria-label", "Gemini API key");
  const keep = document.createElement("button");
  keep.className = "quiet";
  keep.textContent = set ? "Replace" : "Save key";
  keep.addEventListener("click", async () => {
    if (!input.value.trim()) return;
    try {
      rater.key = (await postJson("/settings", { gemini_key: input.value.trim() }, "PUT")).gemini;
      $("raterResult").textContent = "The key is saved.";
    } catch (error) {
      $("raterResult").textContent = error.message;
    }
    raterKey();
  });
  box.replaceChildren(note, input, keep);
  $("raterGo").disabled = rater.busy || !rater.key?.set;
}

function raterRows(rating) {
  const rows = (rating?.rows || []).map((row) => {
    const box = document.createElement("div");
    box.className = "rater-row";
    const what = document.createElement("div");
    what.className = "what";
    what.textContent = row.title;
    const meter = document.createElement("div");
    meter.className = "meter";
    const num = document.createElement("div");
    num.className = "num";
    const level = document.createElement("div");
    level.className = "level";
    if (row.error) {
      num.textContent = "–";
      level.textContent = row.error;
    } else {
      const fill = document.createElement("i");
      fill.style.width = Math.round(row.part * 100) + "%";
      fill.className = row.part < 0.45 ? "low" : row.part < 0.7 ? "mid" : "";
      meter.append(fill);
      meter.setAttribute("role", "img");
      meter.setAttribute("aria-label", row.title + ": " + (row.of === 1 ? Math.round(row.part * 100) + "% likely" : row.score.toFixed(1) + " of " + row.of));
      // A check has two ends, so it reads as how likely the good one is. A scale reads as a level.
      num.textContent = row.of === 1 ? Math.round(row.part * 100) + "%" : row.score.toFixed(1) + " / " + row.of;
      level.textContent = row.level + (row.of === 1 || row.confidence === null || row.confidence === undefined ? "" : " · " + Math.round(row.confidence * 100) + "% sure");
    }
    box.append(what, meter, num, level);
    return box;
  });
  $("raterRows").replaceChildren(...rows);
}

const ratingMean = (rating) => {
  const parts = (rating.rows || []).filter((r) => !r.error).map((r) => r.part);
  return parts.length ? Math.round((100 * parts.reduce((a, b) => a + b, 0)) / parts.length) : null;
};

function raterPast(span) {
  // Earlier ratings that looked at some of the same frames: how this stretch scored before.
  const past = (state.project.ratings || []).filter((r) => r.from < span.b && span.a < r.to).slice(0, 6);
  $("raterPast").textContent = past.length
    ? "Earlier ratings here:\n" + past.map((r) => r.at.replace("T", " ") + "  " + timecode(r.from) + " to " + timecode(r.to) + "  " + (ratingMean(r) ?? "–") + "%").join("\n")
    : "";
  return past;
}

async function openRater() {
  await flush();
  const span = rateSpan();
  const seconds = (span.b - span.a) / FPS;
  $("raterSummary").textContent = "Rate " + span.what + ": " + timecode(span.a) + " to " + timecode(span.b) + ", " + seconds.toFixed(1) + " s."
    + (span.b - span.a > RATE_MOST ? " That is more than three minutes: mark a shorter range." : "");
  $("raterResult").textContent = "";
  const past = raterPast(span);
  const same = past.find((r) => r.from === span.a && r.to === span.b);
  raterRows(same || null);
  $("rater").showModal();
  try {
    rater.key = (await api("/settings")).gemini;
  } catch (_) {
    rater.key = { set: false };
    $("raterResult").textContent = "This ComfyUI is running an older H3 Editor: restart it to use ratings.";
  }
  raterKey();
  $("raterGo").onclick = async () => {
    rater.busy = true;
    $("raterGo").disabled = true;
    $("raterGo").textContent = "Rating";
    $("raterResult").textContent = "Exporting the range and sending it. A minute of video takes about half a minute.";
    const folder = state.folder;
    try {
      const reply = await postJson("/project/" + encodeURIComponent(folder) + "/rate", { from: span.a, to: span.b });
      if (folder === state.folder && !unsaved()) adopt(reply.project);
      raterRows(reply.rating);
      const mean = ratingMean(reply.rating);
      $("raterResult").textContent = (mean === null ? "" : "Overall " + mean + "%. ") + (reply.rating.tokens ? reply.rating.tokens.toLocaleString() + " tokens." : "");
      raterPast(span);
    } catch (error) {
      $("raterResult").textContent = error.message;
    }
    rater.busy = false;
    $("raterGo").textContent = "Rate";
    $("raterGo").disabled = !rater.key?.set;
  };
}

$("rate").addEventListener("click", openRater);

/* Writing with a language model. The calls are made by writer.js, from this browser. */
const writing = { busy: false, made: null, added: [], draw: null };

// Pictures for the writing model. The cast's own pictures always go, so it sees who it writes about; the user can
// add more for one dialog (a place, a product, a frame of the cut). Each is shrunk to a JPEG of at most 768 pixels.
const WRITER_CAST_MOST = 6;
const WRITER_ADDED_MOST = 4;
const shrunk = new Map();

async function shrinkPicture(source) {
  const key = typeof source === "string" ? source : null;
  if (key && shrunk.has(key)) return shrunk.get(key);
  const blob = typeof source === "string" ? await (await fetch(source)).blob() : source;
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, 768 / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const out = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
  const url = await new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result);
    reader.onerror = () => fail(new Error("Could not read a picture for the writing model."));
    reader.readAsDataURL(out);
  });
  const made = { blob: out, url };
  if (key) shrunk.set(key, made);
  return made;
}

const writerCast = () => (state.project.cast || []).filter((person) => person.file && person.name)
  .slice(0, state.managedWriter ? state.managedWriter.max_pictures - WRITER_ADDED_MOST : WRITER_CAST_MOST);

async function writerPictures() {
  const rows = [];
  for (const person of writerCast()) rows.push({ label: "@" + person.name + ", a cast member: how they look", ...(await shrinkPicture(assetUrl(person))) });
  for (const added of writing.added) rows.push({ label: "A writing reference picture" + (added.name ? ": " + added.name : ""), ...(await shrinkPicture(added.source)) });
  return rows;
}

function writerPicture(source, name) {
  return {source, name: name || "", thumb: typeof source === "string" ? source : URL.createObjectURL(source)};
}

function writerExamplePicture(reference) {
  if (!reference) return null;
  let source = reference.file ? assetUrl(reference) : "";
  if (reference.url) {
    try {
      const url = new URL(reference.url, location.href);
      if (url.origin === location.origin && /^https?:$/.test(url.protocol)) source = url.href;
    } catch (_) {}
  }
  return source ? writerPicture(source, reference.name || "杯子参考图") : null;
}

function addWriterPicture(source, name) {
  if (writing.added.length >= WRITER_ADDED_MOST) return toast("Up to " + WRITER_ADDED_MOST + " added pictures. Remove one first.", true);
  writing.added.push(writerPicture(source, name));
  writing.draw?.();
}

function workbenchMediaPickerURL() {
  if (!managedWorkflowMode()) return null;
  const embedded = window.parent !== window && new URLSearchParams(location.search).get("embed") === "ahab";
  const configured = state.managedWriter?.picker_url || (embedded ? new URL("../", location.href).href : "");
  if (!configured) return null;
  const picker = new URL(configured, location.href);
  if (!/^https?:$/.test(picker.protocol) || picker.username || picker.password) throw new Error("素材选择器地址无效。");
  return picker;
}

function pickedWorkbenchFile(blob, name, kind) {
  if (!(blob instanceof Blob) || !blob.size || typeof name !== "string" || !name.trim()) return null;
  const filename = name.split(/[/\\]/).at(-1);
  const acceptedMime = kind === "audio" ? /^audio\//i : /^image\/(?:png|jpeg|webp)$/i;
  const acceptedExtension = kind === "audio" ? AUDIO_EXT : PICTURE_EXT;
  const genericMime = !blob.type || blob.type === "application/octet-stream";
  if (!acceptedMime.test(blob.type) && !(genericMime && acceptedExtension.test(filename))) return null;
  return new File([blob], filename, {type: blob.type});
}

function pickWorkbenchMedia(picker, kind) {
  const requestId = crypto.randomUUID?.() || `${uid("wp")}-${Date.now()}`;
  picker.searchParams.set("ahab-editor-picker", requestId);
  picker.searchParams.set("ahab-picker-kind", kind);
  const dialog = document.createElement("dialog");
  dialog.className = "keys";
  dialog.style.width = "min(1020px, calc(100vw - 32px))";
  dialog.setAttribute("aria-labelledby", "writer-picker-title");
  const header = document.createElement("div");
  header.className = "keys-head";
  const title = document.createElement("h2");
  title.id = "writer-picker-title";
  title.textContent = kind === "audio" ? "选择音频" : "选择图片";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "quiet";
  close.textContent = "取消";
  close.addEventListener("click", () => dialog.close());
  header.append(title, close);
  const frame = document.createElement("iframe");
  frame.title = "ComfyUI 素材选择器";
  Object.assign(frame.style, {display: "block", width: "100%", height: "min(75dvh, 690px)", border: "0"});
  dialog.append(header, frame);
  return new Promise((resolve, reject) => {
    const listeners = new AbortController();
    let result = null;
    let failure;
    window.addEventListener("message", (event) => {
      const message = event.data;
      if (event.origin !== picker.origin || event.source !== frame.contentWindow
        || message?.type !== "h3-editor-media-picked" || message.requestId !== requestId || message.kind !== kind) return;
      if (message.error) failure = new Error(String(message.error));
      else if (!message.cancelled) {
        result = pickedWorkbenchFile(message.blob, message.name, kind);
        if (!result) failure = new Error(kind === "audio" ? "素材选择器未返回有效音频。" : "素材选择器未返回有效图片。");
      }
      dialog.close();
    }, {signal: listeners.signal});
    dialog.addEventListener("close", () => {
      listeners.abort();
      dialog.remove();
      if (failure) reject(failure);
      else resolve(result);
    }, {once: true});
    frame.src = picker.href;
    document.body.append(dialog);
    dialog.showModal();
  });
}

async function pickEditorMedia(kind, fallback, {multiple = false} = {}) {
  const folder = state.folder;
  try {
    const picker = workbenchMediaPickerURL();
    const files = picker ? [await pickWorkbenchMedia(picker, kind)].filter(Boolean) : await pickFiles($(fallback), {multiple});
    return state.folder === folder ? files : [];
  } catch (error) {
    toast(error.message, true);
    return [];
  }
}

async function fetchPreviewFrame(clip, take, mediaTime, fullSize = false) {
  const frame = Math.max(0, Math.min(take.frames - 1, Math.floor(mediaTime * FPS + 0.0001)));
  const params = new URLSearchParams({ clip: clip.id, take: take.id, frame });
  if (fullSize) params.set("full", "1");
  const response = await fetch(serverURL("/h3take/api/project/" + encodeURIComponent(state.folder) + "/preview-frame?" + params));
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
    throw new Error("无法截取当前预览帧，请重新载入片段后再试。");
  }
  return response.blob();
}

// The frame the viewer shows right now, as a picture.
async function viewerPicture() {
  const visible = Array.from(document.querySelectorAll("#screen video:is(.show,.under)"))
    .filter(video => video.readyState >= 2 && video.videoWidth && !video.seeking);
  const video = visible.includes(front) ? front : visible[0];
  if (!video) throw new Error("请将播放头停在已加载的成片画面上，再添加当前预览帧。");
  const mediaTime = video._shown?.url === video.dataset.url ? video._shown.media : video.currentTime;
  const url = video.dataset.url;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  try {
    canvas.getContext("2d").drawImage(video, 0, 0);
    return await new Promise((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(new Error("无法读取当前预览帧。")), "image/jpeg", 0.92));
  } catch (error) {
    if (error.name !== "SecurityError") throw error;
  }
  // A proxy may allow playback but make its video unreadable by the browser canvas.
  // Use the rendered take and media time that were visible when this button was pressed.
  for (const clip of state.project.clips) {
    const take = clip.takes.find(row => viewUrl(row.file, row.subfolder) === url);
    if (!take) continue;
    return fetchPreviewFrame(clip, take, mediaTime);
  }
  throw new Error("当前画面没有可截取的成片版本。");
}

function picturesStrip() {
  const managed = managedWorkflowMode();
  const box = document.createElement("div");
  box.className = "writer-pictures";
  const head = document.createElement("span");
  head.className = "writer-pictures-head";
  head.textContent = managed ? "写作参考图（选填）" : "Pictures it sees";
  const thumbs = document.createElement("div");
  thumbs.className = "writer-thumbs";
  const hint = document.createElement("p");
  hint.className = "hint";
  const tile = (src, caption, title, remove = null) => {
    const figure = document.createElement("figure");
    figure.className = "writer-thumb";
    figure.title = title;
    const image = document.createElement("img");
    image.alt = "";
    image.src = src;
    const label = document.createElement("figcaption");
    label.textContent = caption;
    figure.append(image, label);
    if (remove) {
      const drop = document.createElement("button");
      drop.type = "button";
      drop.className = "writer-thumb-remove";
      drop.setAttribute("aria-label", managed ? "移除此参考图" : "Remove this picture");
      drop.textContent = "\u00d7";
      drop.addEventListener("click", remove);
      figure.append(drop);
    }
    return figure;
  };
  const adder = (label, title, run) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "quiet writer-thumb-add";
    button.textContent = label;
    button.title = title;
    button.addEventListener("click", run);
    return button;
  };
  writing.draw = () => {
    const cast = writerCast();
    thumbs.replaceChildren(
      ...cast.map((person) => tile(assetUrl(person), "@" + person.name, managed ? "角色参考图" : "Always sent: how @" + person.name + " looks")),
      ...writing.added.map((added, index) => tile(added.thumb, added.name || (managed ? "参考图" : "Added"), managed ? "随此请求发送" : "Sent with this request", () => {
        URL.revokeObjectURL(added.thumb);
        writing.added.splice(index, 1);
        writing.draw();
      })),
      ...(writing.added.length < WRITER_ADDED_MOST ? [
        adder(managed ? "添加图片" : "Add picture", managed ? "选择图片供写作模型参考" : "Upload a picture for the model to look at", async (event) => {
          const button = event.currentTarget;
          const current = writing.added;
          const folder = state.folder;
          button.disabled = true;
          try {
            const [file] = await pickEditorMedia("image", "frameFile");
            if (!file || current !== writing.added || folder !== state.folder || !$("writer").open) return;
            addWriterPicture(file, file.name);
          } catch (error) {
            writerNote(error.message, true);
          } finally {
            button.disabled = false;
            if ($("writer").open) (button.isConnected ? button : box.querySelector(".writer-thumb-add"))?.focus();
          }
        }),
        adder(managed ? "当前预览帧" : "Playhead frame", managed ? "使用预览画面作为参考图" : "Add the frame the viewer shows", async () => {
          try {
            const label = timecode(viewing() ? state.sourceFrame : state.playhead);
            addWriterPicture(await viewerPicture(), (managed ? "预览帧 " : "Frame at ") + label);
          } catch (error) {
            toast(error.message, true);
          }
        }),
      ] : []),
    );
    hint.textContent = managed ? "可拖入或粘贴场景、道具或画面截图。"
      : (cast.length ? "The cast's pictures always go with it. " : "")
        + "Drop, paste or add a picture of a place, a product or a frame, and the model writes from what it shows.";
  };
  writing.draw();
  dropTarget(box, (file) => addWriterPicture(file, file.name), "a picture for the model");
  box.append(head, thumbs, hint);
  return box;
}

$("writer").addEventListener("paste", (event) => {
  const file = [...(event.clipboardData?.files || [])].find((f) => f.type.startsWith("image/"));
  if (!file || !writing.draw) return;
  event.preventDefault();
  addWriterPicture(file, "Pasted picture");
});

// A labelled input for a dialog. Unlike field(), it changes nothing in the project.
function plainField(label, value, { area = false, type = "text", placeholder = "" } = {}) {
  const wrap = document.createElement("label");
  wrap.className = "field";
  const title = document.createElement("span");
  title.textContent = label;
  const input = document.createElement(area ? "textarea" : "input");
  if (!area) input.type = type;
  if (placeholder) input.placeholder = placeholder;
  input.autocomplete = "off";
  input.spellcheck = area;
  input.value = value ?? "";
  wrap.append(title, input);
  return { wrap, input };
}

// The models the endpoint listed last, for the model picker. A new provider starts with none.
let writerModels = [];

// A text field that also offers a list to pick from: typing still takes any value, the chevron (or Down) opens the
// list, which narrows to what is typed and marks the value in use. The list is a popover inside the field, so it
// works inside a modal dialog. names() gives the choices; pick(name) is told what was picked.
function comboBox(field, names, pick) {
  const box = document.createElement("div");
  box.className = "combo";
  field.input.replaceWith(box);
  const input = field.input;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "combo-toggle";
  toggle.setAttribute("aria-label", "Show the listed models");
  toggle.tabIndex = -1;
  toggle.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg>';
  const list = document.createElement("div");
  list.className = "menu combo-list";
  list.id = "combo" + Math.random().toString(16).slice(2, 8);
  list.setAttribute("popover", "");
  list.setAttribute("role", "listbox");
  input.setAttribute("aria-controls", list.id);
  box.append(input, toggle, list);

  const options = () => [...list.querySelectorAll(".combo-option")];
  const choose = (name) => {
    input.value = name;
    pick(name);
    list.hidePopover();
    input.focus();
  };
  const fill = (all) => {
    const typed = input.value.trim().toLowerCase();
    const shown = all || !typed ? names() : names().filter((name) => name.toLowerCase().includes(typed));
    const rows = shown.map((name) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "combo-option";
      row.setAttribute("role", "option");
      const current = name === input.value.trim();
      row.setAttribute("aria-selected", String(current));
      row.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';
      const label = document.createElement("span");
      label.textContent = name;
      row.append(label);
      row.addEventListener("click", () => choose(name));
      return row;
    });
    list.replaceChildren(...(rows.length ? rows : [Object.assign(document.createElement("p"), { className: "combo-empty",
      textContent: names().length ? "No listed model has that in its name. Keep typing to use your own." : "Nothing listed yet. Press List models, or type a name." })]));
  };
  const place = () => {
    const at = input.getBoundingClientRect();
    list.style.width = at.width + "px";
    list.style.left = at.left + "px";
    const below = at.bottom + 4 + list.offsetHeight <= window.innerHeight - 8;
    list.style.top = (below ? at.bottom + 4 : at.top - 4 - list.offsetHeight) + "px";
  };
  const open = (all = false) => {
    fill(all);
    if (!list.matches(":popover-open")) list.showPopover();
    place();
    (options().find((row) => row.getAttribute("aria-selected") === "true") || options()[0])?.scrollIntoView({ block: "nearest" });
  };
  list.addEventListener("toggle", (event) => input.setAttribute("aria-expanded", String(event.newState === "open")));
  toggle.addEventListener("pointerdown", (event) => event.preventDefault());       // keep the caret in the field
  toggle.addEventListener("click", () => (list.matches(":popover-open") ? list.hidePopover() : (input.focus(), open(true))));
  input.addEventListener("input", () => {
    if (names().length) open();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" && names().length) {
      event.preventDefault();
      if (!list.matches(":popover-open")) open(true);
      options()[0]?.focus();
    } else if (event.key === "Escape" && list.matches(":popover-open")) {
      event.preventDefault();
      event.stopPropagation();                                                      // close the list, not the dialog
      list.hidePopover();
    }
  });
  list.addEventListener("keydown", (event) => {
    const rows = options();
    const at = rows.indexOf(document.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = at + (event.key === "ArrowDown" ? 1 : -1);
      if (next < 0) input.focus();
      else rows[Math.min(next, rows.length - 1)]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      list.hidePopover();
      input.focus();
    } else if (event.key.length === 1 || event.key === "Backspace") {
      input.focus();                                                                // typing goes on in the field
    }
  });
  return { open };
}

function writerNote(text, bad = false, target = "writerResult") {
  $(target).textContent = text;
  $(target).classList.toggle("bad", bad);
}

// What became of ComfyUI's GPU memory before the request, when the settings free it.
function freedNote(freed) {
  return { freed: " ComfyUI freed its GPU memory first; the next render loads its models again.",
    none: " ComfyUI had no models on the GPU to free.",
    busy: " ComfyUI was rendering, so its models stayed on the GPU.",
    failed: " ComfyUI did not free its GPU memory." }[freed] || "";
}

function openWriterSetup(then = null) {
  const draft = writer.settings();
  const note = (text, bad = false) => writerNote(text, bad, "writerSetupResult");
  const draw = () => {
    const kind = writer.provider(draft.type);
    const type = document.createElement("label");
    type.className = "choice";
    const typeTitle = document.createElement("span");
    typeTitle.textContent = "Provider";
    const types = document.createElement("select");
    for (const row of writer.PROVIDERS) {
      const option = document.createElement("option");
      option.value = row.id;
      option.textContent = row.title;
      option.selected = row.id === draft.type;
      types.append(option);
    }
    types.addEventListener("change", () => {
      // A model name belongs to its provider: a ComfyUI file means nothing to an endpoint, and the other way round.
      if (writer.provider(draft.type).local !== writer.provider(types.value).local) draft.model = "";
      draft.type = types.value;
      draft.url = "";
      writerModels = [];
      note("");
      if (writer.provider(draft.type).local && !draft.model) draft.model = writer.COMFY_MODEL;
      draw();
    });
    type.append(typeTitle, types);
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = kind.hint;
    if (kind.local && !draft.model) draft.model = writer.COMFY_MODEL;
    const address = plainField("Address", draft.url, { placeholder: kind.address || "Google's own address" });
    address.input.addEventListener("input", () => (draft.url = address.input.value));
    const model = plainField("Model", draft.model, { placeholder: kind.local ? "A file in models/text_encoders" : "The model's name, as the endpoint lists it" });
    const picker = comboBox(model, () => writerModels, (name) => (draft.model = name));
    model.input.addEventListener("input", () => (draft.model = model.input.value));
    const list = document.createElement("button");
    list.className = "quiet";
    list.textContent = "List models";
    list.addEventListener("click", async () => {
      note(kind.local ? "Asking ComfyUI for its text models." : "Asking the endpoint for its models.");
      list.disabled = true;
      try {
        writerModels = await writer.listModels(draft);
        note(writerModels.length ? writerModels.length + (writerModels.length === 1 ? " model" : " models") + ". Pick one, or type another name."
          : "The endpoint lists no models. Type the model's name.");
        if (writerModels.length) picker.open(true);
      } catch (error) {
        note(error.message, true);
      }
      list.disabled = false;
    });
    const modelRow = document.createElement("div");
    modelRow.className = "writer-model";
    modelRow.append(model.wrap, list);
    const key = plainField(kind.key ? "API key" : "API key, if the endpoint asks for one", draft.key, { type: "password", placeholder: "Paste your key" });
    key.input.addEventListener("input", () => (draft.key = key.input.value));
    // A model server on this machine shares the GPU with ComfyUI, so ComfyUI can make room for it first.
    const free = document.createElement("label");
    free.className = "writer-free";
    const freeBox = document.createElement("input");
    freeBox.type = "checkbox";
    freeBox.checked = Boolean(draft.freeVram);
    freeBox.addEventListener("change", () => (draft.freeVram = freeBox.checked));
    const freeText = document.createElement("span");
    const freeTitle = document.createElement("b");
    freeTitle.textContent = kind.id === "ollama"
      ? "Share the GPU with ComfyUI (unload between requests)"
      : "Free ComfyUI's GPU memory before each request";
    const freeHint = document.createElement("small");
    freeHint.textContent = kind.id === "ollama"
      ? "When the card is too small for both, ComfyUI unloads its models before the request (unless a render is running), "
        + "and Ollama is asked to unload its model as soon as it answers (keep_alive: 0) so the next render gets the card back."
      : "For a model server on this machine, such as llama.cpp, llama-swap or LM Studio, when the card is too small "
        + "for both. ComfyUI unloads its models first, unless a render is running, and the next render loads them again. "
        + "Have the server unload its own model when it is idle, so that render gets the card back.";
    freeText.append(freeTitle, freeHint);
    free.append(freeBox, freeText);
    // A model run by this ComfyUI has no address and needs no key.
    $("writerSetupFields").replaceChildren(...(kind.local ? [type, hint, modelRow]
      : [type, hint, address.wrap, modelRow, key.wrap, ...(kind.gpu ? [free] : [])]));
  };
  draw();
  note("");
  $("writerSetupTest").onclick = async () => {
    if (!writer.ready(draft)) return note("Name a model first" + (writer.provider(draft.type).key ? ", and paste a key." : "."), true);
    $("writerSetupTest").disabled = true;
    note("Asking the model.");
    try {
      note("It answered: " + (await writer.test(draft)) + freedNote(writer.lastSeen().freed));
    } catch (error) {
      note(error.message, true);
    }
    $("writerSetupTest").disabled = false;
  };
  $("writerSetupSave").onclick = () => {
    if (!writer.saveSettings(draft)) return note("This browser would not keep the settings.", true);
    $("writerSetup").close();
    renderInspector();
    if (then && writer.ready()) then();
  };
  $("writerSetup").showModal();
}

// One written shot, as a card: its name and length, then each field that holds something.
function shotCard(shot, title = null) {
  const card = document.createElement("div");
  card.className = "writer-shot";
  if (title) {
    const head = document.createElement("h3");
    head.textContent = title;
    if (shot.seconds) {
      const length = document.createElement("span");
      length.textContent = shot.seconds + " s";
      head.append(length);
    }
    card.append(head);
  }
  const list = document.createElement("dl");
  for (const key of writer.FIELDS) {
    if (!shot[key]) continue;
    const dt = document.createElement("dt");
    dt.textContent = writer.LABELS[key];
    const dd = document.createElement("dd");
    dd.textContent = shot[key];
    list.append(dt, dd);
  }
  card.append(list);
  return card;
}

// The writing dialog, for one clip or for a list of new ones. run asks the model and returns
// what it wrote, show draws that, and apply puts it into the project.
function openWriter(job) {
  const managed = managedWorkflowMode();
  const models = managed ? state.managedWriter?.models || [] : [];
  if (!writer.ready() && !models.some(model => model.available)) {
    return managed ? toast("内置写作模型暂未就绪。", true) : openWriterSetup(() => openWriter(job));
  }
  writing.made = null;
  $("writerTitle").textContent = job.title;
  // Which model writes, with a way to choose another without leaving for the Project tab.
  const given = writer.settings();
  const using = document.createElement("div");
  using.className = "writer-using";
  const named = document.createElement("span");
  named.textContent = managed ? "内置写作模型 · " + given.model
    : "Uses " + given.model + (writer.provider(given.type).local ? ", run by this ComfyUI." : " on " + writer.provider(given.type).title + ".");
  let modelSelect;
  if (models.length) {
    const label = document.createElement("label");
    label.className = "writer-managed-model";
    const title = document.createElement("span");
    title.textContent = "写作模型";
    modelSelect = document.createElement("select");
    for (const model of models) {
      const option = new Option(model.label + (model.available ? "" : "（暂不可用）"), model.id);
      option.disabled = !model.available;
      modelSelect.append(option);
    }
    modelSelect.value = given.model_id || (models.find(model => model.available)?.id || models[0].id);
    modelSelect.addEventListener("change", () => writer.setManagedModel(modelSelect.value));
    label.append(title, modelSelect);
    using.append(label);
  } else using.append(named);
  if (!managed) {
    const change = document.createElement("button");
    change.className = "quiet small";
    change.textContent = "Change";
    change.title = "Choose another model or provider";
    change.addEventListener("click", () => {
      if (writing.busy) return;
      $("writer").close();
      openWriterSetup(() => openWriter(job));
    });
    using.append(change);
  }
  for (const added of writing.added) URL.revokeObjectURL(added.thumb);
  writing.draw = null;
  const reference = writerExamplePicture(job.reference);
  writing.added = reference ? [reference] : [];
  $("writerAsk").replaceChildren(...job.fields, ...(job.pictures === false ? [] : [picturesStrip()]), using);
  for (const area of $("writerAsk").querySelectorAll("textarea")) area.dataset.castMention = "all";
  $("writerPreview").replaceChildren();
  $("writerGo").textContent = job.go;
  $("writerUse").textContent = job.use(null);
  $("writerUse").disabled = true;
  writerNote("");
  $("writerGo").onclick = async () => {
    if (writing.busy) return;
    if (managed && !writer.ready()) return writerNote("所选内置模型暂未就绪。", true);
    writing.busy = true;
    $("writerGo").disabled = true;
    $("writerUse").disabled = true;
    if (modelSelect) modelSelect.disabled = true;
    writerNote(managed ? "正在提交写作任务…" : "Writing. A local model can take a minute.");
    const folder = state.folder;
    const onStatus = managed ? (status) => {
      if (folder !== state.folder || !$("writer").open) return;
      const stage = typeof status === "string" ? status : status?.stage;
      if (stage === "queued") writerNote("写作任务已排队，等待 ComfyUI 执行…");
      if (stage === "running") writerNote("正在编写镜头内容…");
    } : undefined;
    try {
      const pictures = job.pictures === false ? [] : await writerPictures();
      if (!managed && pictures.length) writerNote("Writing, with " + pictures.length + (pictures.length === 1 ? " picture" : " pictures") + ". A local model can take a minute.");
      const made = await job.run(pictures, onStatus);
      if (folder !== state.folder || !$("writer").open) return;
      writing.made = made;
      $("writerPreview").replaceChildren(...job.show(made));
      $("writerUse").textContent = job.use(made);
      $("writerUse").disabled = false;
      $("writerGo").textContent = managed ? "重新编写" : "Write again";
      const seen = writer.lastSeen();
      writerNote(managed ? "请先检查结果，再应用到时间线。" : "Read it before you use it. Nothing has changed yet."
        + (seen.blind ? " This model takes no pictures, so it wrote from the text alone." : seen.pictures ? " It was sent " + seen.pictures + (seen.pictures === 1 ? " picture" : " pictures") + "; a model that cannot see writes from the text." : "")
        + freedNote(seen.freed));
    } catch (error) {
      writerNote(error.message, true);
    } finally {
      writing.busy = false;
      $("writerGo").disabled = false;
      if (modelSelect) modelSelect.disabled = false;
    }
  };
  $("writerUse").onclick = () => {
    if (!writing.made) return;
    job.apply(writing.made);
    writing.made = null;
    $("writer").close();
  };
  $("writer").showModal();
  $("writerAsk").querySelector("textarea")?.focus();
}

// The clips on either side of this one in the cut, so the model keeps the shot in step with them.
function neighbours(clip) {
  const placed = [...state.project.timeline].sort((a, b) => a.start - b.start);
  const at = placed.findIndex((item) => item.clip === clip.id);
  const other = (item) => (item ? clipOf(item.clip) || null : null);
  return at < 0 ? { before: null, after: null } : { before: other(placed[at - 1]), after: other(placed[at + 1]) };
}

// Cast members with a picture or a RefMod join a clip's cast when its text places them.
function castIn(text, clip) {
  if (!allowsReference(clip, "image")) return [];
  return (state.project.cast || [])
    .filter((person) => (person.file || (!managedWorkflowMode() && person.refmod)) && person.name
      && String(text).split("@" + person.name).slice(1).some((rest) => !/^[\w-]/.test(rest)))
    .map((person) => person.id);
}

function openRewrite(clip) {
  const managed = managedWorkflowMode();
  const empty = !String(clip.action || "").trim();
  const directions = plainField(managed ? (empty ? "镜头构想" : "修改要求（选填）") : (empty ? "What is this shot" : "What should change"), "", {
    area: true,
    placeholder: managed ? (empty ? "例如，守塔人在傍晚气喘吁吁地登上灯塔。" : "例如，改成夜景，镜头推进慢一点。")
      : (empty ? "A keeper climbs the lighthouse stairs at dusk, out of breath." : "Leave empty to tighten it as it is. Or: make it night, slow the camera, add a line."),
  });
  openWriter({
    title: (managed ? (empty ? "编写镜头 · " : "改写镜头 · ") : (empty ? "Write " : "Rewrite ")) + clip.name,
    fields: [directions.wrap],
    go: managed ? (empty ? "编写镜头" : "改写镜头") : (empty ? "Write" : "Rewrite"),
    use: () => managed ? "应用到当前镜头" : "Use it",
    run: (pictures, onStatus) => writer.rewrite({ project: state.project, clip, ...neighbours(clip), directions: directions.input.value, pictures, onStatus }),
    show: (made) => [shotCard(made)],
    apply: (made) => {
      const live = clipOf(clip.id);
      if (!live) return;
      checkpoint();
      for (const key of writer.FIELDS) live[key] = made[key];
      const placed = castIn(made.action, live).filter((id) => !(live.cast || []).includes(id));
      if (placed.length) live.cast = [...(live.cast || []), ...placed];
      save();
      renderAll();
      toast(managed ? "已更新「" + live.name + "」的镜头内容。" : (empty ? "Wrote " : "Rewrote ") + live.name + ". Ctrl+Z brings the old text back.");
    },
  });
}

function openConvertH3(clip) {
  const source = plainField("自然语言描述", clip.action, { area: true,
    placeholder: "描述当前镜头里的画面、动作、台词或声音。" });
  const directions = plainField("补充要求（选填）", "", { area: true });
  const result = plainField("H3 提示词", "", { area: true });
  result.input.rows = 9;
  result.input.addEventListener("input", () => { $("writerUse").disabled = !result.input.value.trim(); });
  openWriter({
    title: "转成 H3 提示词",
    pictures: false,
    fields: [source.wrap, directions.wrap],
    go: "生成 H3 提示词",
    use: () => "应用到当前镜头",
    run: async (_, onStatus) => {
      if (!source.input.value.trim()) throw new Error("请先填写自然语言描述。");
      const folder = state.folder;
      await flush();
      if (folder !== state.folder) throw new Error("项目已切换，请重新打开要转换的镜头。");
      return writer.convertH3({ folder, project: state.project, clip: { ...(clipOf(clip.id) || clip), action: source.input.value.trim() },
        directions: directions.input.value, onStatus });
    },
    show: (prompt) => {
      result.input.value = prompt;
      return [result.wrap];
    },
    apply: () => {
      const live = clipOf(clip.id);
      const prompt = result.input.value.trim();
      if (!live || !prompt) return;
      checkpoint();
      live.action = prompt;
      save();
      renderAll();
      toast("已将 H3 提示词应用到当前镜头。");
    },
  });
}

function convertH3Button(clip) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "label-tool";
  button.textContent = "转成 H3 提示词";
  button.addEventListener("click", (event) => {
    event.preventDefault();
    openConvertH3(clip);
  });
  return button;
}

function openWriteShots(continuation = false) {
  const managed = managedWorkflowMode();
  const title = continuation ? "智能续写" : managed ? "写分镜" : "Write shots";
  const predecessor = continuation ? [...sorted()].sort((a, b) => itemEnd(a) - itemEnd(b)).slice(-3).map(item => clipOf(item.clip)).filter(Boolean) : [];
  const last = predecessor.at(-1);
  if (continuation && !last) return toast("请先在时间线上放一个镜头，再续写。", true);
  const example = state.managedWriter?.default_example;
  const defaultExample = example && example.project === state.folder ? example : null;
  const exampleBrief = continuation ? "陌生客人推门进来，店主停下手里的动作。"
    : "清晨的茶馆里，店主擦拭一只陶瓷杯，把它放在木桌上。一位客人推门进来，问：‘还有热茶吗？’店主抬头说：‘有，刚泡好。’屋里能听见杯底碰桌和木门轻响。";
  const brief = plainField(continuation ? "接下来发生什么（选填）" : managed ? "故事梗概" : "Describe the video", defaultExample ? exampleBrief : "", {
    area: true,
    placeholder: continuation ? "例如，陌生客人推门进来，店主停下手里的动作。"
      : managed ? "描述人物、场景和要发生的事。例如，海边咖啡馆在黎明开门，店主遇到第一位客人。"
        : "Who is in it, where it happens, what happens, and what is said. For example: a 20 second teaser for a seaside cafe opening at dawn.",
  });
  brief.input.classList.add("big");
  const fields = [brief.wrap];
  if (last) {
    const from = document.createElement("p");
    from.className = "hint";
    from.textContent = "从时间线末尾的「" + last.name + "」接着写。确认后将新分镜加入时间线末尾。";
    fields.unshift(from);
  }
  openWriter({
    title,
    fields,
    go: title,
    reference: defaultExample?.picture,
    use: (made) => managed ? (made ? "加入 " + made.length + " 个镜头" : "加入时间线")
      : (made ? "Add " + made.length + (made.length === 1 ? " clip" : " clips") : "Add clips"),
    run: async (pictures, onStatus) => {
      const requested = brief.input.value.trim();
      if (!continuation && !requested) throw new Error(managed ? "请先填写故事梗概。" : "Describe the video first.");
      const context = predecessor.map(shot => ({ name: shot.name, action: String(shot.action || "").slice(0, 650),
        camera: String(shot.camera || "").slice(0, 120), dialogue: String(shot.dialogue || "").slice(0, 160) }));
      const prompt = continuation ? "Write only what happens next, directly after the last existing shot. Preserve the setting, cast and established events. "
        + "The existing shots in timeline order are context only:\n" + JSON.stringify(context) + "\n" + requested : requested;
      return writer.writeShots({ project: state.project, brief: prompt, pictures, onStatus });
    },
    show: (made) => made.map((shot) => shotCard(shot, shot.name)),
    apply: (made) => {
      checkpoint();
      const bin = selectedBin();
      let first = null;
      for (const shot of made) {
        const clip = { id: uid("c"), name: shot.name, action: shot.action, camera: shot.camera, speaker: shot.speaker, dialogue: shot.dialogue,
          sound: shot.sound, music: shot.music, seconds: shot.seconds, takes: [], active: null };
        const cast = castIn(shot.action);
        if (cast.length) clip.cast = cast;
        if (bin) clip.bin = bin.id;
        state.project.clips.push(clip);
        placeOnTimeline(clip, sceneEnd());
        first = first || clip;
      }
      state.clip = first.id;
      state.person = null;
      state.item = state.project.timeline.find((item) => item.clip === first.id)?.id || null;
      state.tab = "shot";
      save();
      renderAll();
      toast(managed ? "已添加 " + made.length + " 个镜头。选择镜头后点击「生成片段」。"
        : "Added " + made.length + (made.length === 1 ? " clip" : " clips") + " at the end of the cut. Render all drafts to see them.");
    },
  });
}

// It sits in the label of What happens, as a small button with its name beside the icon.
function rewriteButton(clip) {
  const managed = managedWorkflowMode();
  const button = document.createElement("button");
  button.type = "button";
  button.className = "label-tool";
  button.dataset.key = "Rewrite";
  const words = document.createElement("span");
  words.textContent = String(clip.action || "").trim() ? (managed ? "改写镜头" : "Rewrite") : (managed ? "编写镜头" : "Write");
  button.append(icon("sparkle"), words);
  button.title = managed ? "先预览写作结果，再应用到当前镜头" : "A language model writes this shot's text, for you to read before it replaces anything";
  button.addEventListener("click", (event) => {
    event.preventDefault();
    openRewrite(clip);
  });
  return button;
}

function writingSection() {
  const given = writer.settings();
  const set = writer.ready(given);
  const shots = document.createElement("button");
  shots.className = "quiet wide";
  shots.dataset.key = "Write shots";
  shots.textContent = "Write shots";
  shots.title = "Describe the video, and a language model writes its shots as new clips";
  shots.addEventListener("click", () => openWriteShots());
  if (managedWorkflowMode()) {
    shots.textContent = "写分镜";
    shots.title = "根据故事梗概编写分镜";
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = set ? "内置写作模型 · " + given.model : "内置写作模型暂未就绪。";
    return section("分镜写作", [shots, hint], "pen");
  }
  const setup = document.createElement("button");
  setup.className = "quiet wide";
  setup.dataset.key = "Writing setup";
  setup.textContent = set ? "Change the language model" : "Set up a language model";
  setup.addEventListener("click", () => openWriterSetup());
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = set ? "Writing uses " + given.model + (writer.provider(given.type).local ? ", run by this ComfyUI." : " on " + writer.provider(given.type).title + ", from this browser.")
    : "A language model can write a video's shots, or rewrite one clip: a text model run by this ComfyUI, or any OpenAI-compatible endpoint, Anthropic, Gemini or Ollama.";
  const pair = document.createElement("div");
  pair.className = "pair buttons";
  pair.append(shots, setup);
  return section("Writing", [pair, hint], "pen");
}

$("panelDialogClose").addEventListener("click", () => $("panelDialog").close());
$("panelDialog").addEventListener("close", () => {
  panelDialog = null;
  $("panelDialog").classList.remove("cast-editor", "catalog");
  $("panelDialogBody").replaceChildren();
  if ($("castLightbox")?.open) $("castLightbox").close();
});
$("writerClose").addEventListener("click", () => $("writer").close());
$("writerSetupClose").addEventListener("click", () => $("writerSetup").close());
$("raterClose").addEventListener("click", () => $("rater").close());

function placePlayhead() {
  $("playhead").style.left = px(state.playhead) + "px";
  updateClock();
}

function updateClock() {
  const now = timecode(here());
  const frames = document.createElement("span");
  frames.className = "frames-part";
  frames.textContent = now.slice(-3);
  $("time").replaceChildren(now.slice(0, -3), frames);
  $("total").textContent = "总时长 " + timecode(viewEnd());
  drawNotes();
}

function snapPoints(skip) {
  const points = [0, state.playhead];
  for (const item of state.project.timeline) {
    if (item !== skip) points.push(item.start, itemEnd(item));
  }
  return points;
}

function snap(frames, points) {
  const reach = 8 / state.zoom;
  let best = frames;
  let distance = reach;
  for (const point of points) {
    if (Math.abs(point - frames) < distance) {
      distance = Math.abs(point - frames);
      best = point;
    }
  }
  return best;
}

function bindBlock(block, item, clip) {
  block.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    selectClip(clip.id, item.id);
    const live = document.querySelector('.block[data-item="' + item.id + '"]');
    const sound = document.querySelector('.wave[data-item="' + item.id + '"]');
    const edge = event.target.classList.contains("l") ? "l" : event.target.classList.contains("r") ? "r" : null;
    const slipping = event.altKey && !edge;
    const origin = { x: event.clientX, start: item.start, in: item.in, out: item.out };
    const limit = activeTake(clip)?.frames ?? Infinity;
    const points = snapPoints(item);
    let changed = false;
    const move = (ev) => {
      const delta = Math.round((ev.clientX - origin.x) / state.zoom);
      if (delta !== 0 && !changed) {
        checkpoint();
        changed = true;
      }
      const rate = speedOf(item);
      if (slipping) {
        // The picture follows the pointer: dragging right brings in what came before.
        item.in = origin.in;
        item.out = origin.out;
        slipBy(item, -delta * rate);
        seek(Math.max(item.start, Math.min(itemEnd(item) - 1, state.playhead)));
        return;
      }
      if (edge === "l") {
        const shift = Math.max(-origin.in, Math.min(Math.round(delta * rate), origin.out - origin.in - 6));
        item.in = origin.in + shift;
        item.start = origin.start + Math.round(shift / rate);
      } else if (edge === "r") {
        item.out = Math.min(limit, Math.max(origin.in + 6, origin.out + Math.round(delta * rate)));
      } else {
        const wanted = Math.max(0, origin.start + delta);
        const startSnap = snap(wanted, points);
        const endSnap = snap(wanted + itemLength(item), points) - itemLength(item);
        item.start = Math.max(0, startSnap !== wanted ? startSnap : endSnap);
      }
      live.style.left = px(item.start) + "px";
      live.style.width = Math.max(14, px(itemLength(item))) + "px";
      if (sound) {
        sound.style.left = live.style.left;
        sound.style.width = live.style.width;
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (changed) {
        if (!slipping) settle(item);
        save();
      }
      if (slipping) renderAll();
      renderTimeline();
      showFrame();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
}

function splitAtPlayhead() {
  const item = itemAt(state.playhead);
  if (!item || state.playhead <= item.start || state.playhead >= itemEnd(item)) {
    toast("把播放头移到片段内再分割。");
    return;
  }
  checkpoint();
  const cut = Math.round(item.in + (state.playhead - item.start) * speedOf(item));
  const right = { ...item, id: uid("i"), start: state.playhead, in: cut };
  if (item.gain_points) right.gain_points = structuredClone(item.gain_points);
  delete right.transition;
  if (item.crop) right.crop = { ...item.crop };
  state.project.timeline.push(right);
  item.out = cut;
  save();
  renderTimeline();
}

function removeSelected() {
  if (state.gap) {
    closeGap();
    return;
  }
  if (state.sound && !state.item) {
    removeSound(state.sound);
    return;
  }
  if (state.effect && !state.item) {
    removeEffect(state.effect);
    return;
  }
  if (!state.item) {
    toast("请先选中时间线上的片段或空隙。");
    return;
  }
  checkpoint();
  state.project.timeline = state.project.timeline.filter((i) => i.id !== state.item);
  state.item = null;
  save();
  renderTimeline();
  showFrame();
}

/* Context menus: a right click on a clip, a block of the timeline, a VFX clip, a sound, a cast member or the viewer
   selects it and offers what can be done to it, the same actions as the buttons and keys. An action that cannot be
   done right now stays in the list, greyed, with the reason in its tip. */

// One row: a label, an optional key, and what it does. "-" is a separator.
const act = (label, run, { key = "", off = "", danger = false } = {}) => ({ label, run, key, off, danger });

function itemActions(item) {
  const managed = managedWorkflowMode();
  const clip = clipOf(item.clip);
  const rendered = Boolean(activeTake(clip));
  const busy = Boolean(jobFor(clip.id));
  const next = followingItem(item);
  const holdable = rendered && itemLength(item) >= HOLD;
  const inside = state.playhead > item.start && state.playhead < itemEnd(item);
  const generate = managed ? [] : [
    act("Extend forward", () => addLinked("extend_after"), { off: holdable ? "" : "Needs a rendered clip with " + HOLD + " frames" }),
    act("Extend back", () => addLinked("extend_before"), { off: holdable ? "" : "Needs a rendered clip with " + HOLD + " frames" }),
    act("Bridge to next", () => addLinked("bridge"), { off: bridgeable(item, next) ? "" : "Needs a rendered clip after it" }),
    act("Bridge into its movement", () => addLinked("bridge", "hold"), { off: bridgeable(item, next, "hold") ? "" : "Needs a longer rendered clip after it" }),
    act("Merge with next", mergeWithNext, { off: next && activeTake(clipOf(next.clip)) && next.start === itemEnd(item) ? "" : "Needs a rendered clip right after it" }),
  ];
  const shown = activeTake(clip);
  const finishSpan = managed ? null : finishRange(clip, shown, item);
  const finishLabel = finishSpan?.partial ? "Finish this part" : "Finish this draft";
  const finishRow = act(finishLabel, () => finishDraft(clip, item), { off: busy ? clip.name + " is rendering" : finishOff(clip, item) });
  const footageFinish = !managed && clip.kind === "footage" && shown && (shown.quality === "draft" || shown.final_ranges?.length)
    ? [finishRow] : [];
  const render = clip.kind === "footage" ? [] : [
    ...(managed && managedRenderBlock(clip) ? [] : [
      act(managed ? "生成片段" : "Render draft", () => renderClip(clip, "draft"), { off: busy ? (managed ? "当前镜头正在生成" : clip.name + " is rendering") : "" }),
      act(managed ? "生成成片" : "Render final", () => renderClip(clip, "final"), { off: busy ? clip.name + " is rendering" : "" }),
    ]),
    ...(managed ? [] : [finishRow]),
    "-",
    act(String(clip.action || "").trim() ? (managed ? "改写镜头" : "Rewrite with a language model")
      : (managed ? "编写镜头" : "Write with a language model"), () => openRewrite(clip)),
    "-",
  ];
  return [
    ...(managed ? [] : [
      act("Edit with prompt", () => openPromptEdit(clip, item), { off: !rendered ? "Render a take first" : busy ? "The clip is rendering" : "" }),
      act("Motion transfer", () => openMotionTransfer(clip, item), { off: motionUnavailable(clip) }),
      ...footageFinish, ...generate, "-",
    ]),
    ...render,
    act("Crop and reframe", () => openPlacementCrop(item), { off: rendered ? "" : "Render a take first" }),
    act("Split at the playhead", splitAtPlayhead, { key: "S", off: inside ? "" : "Move the playhead over this clip" }),
    act("Manage takes", () => openTakeManager(clip), { off: !rendered ? "Render a take first" : clip.kind === "footage" && clip.takes.length === 1 ? "Keep the source take of imported footage" : "" }),
    "-",
    act("Remove from the timeline", removeSelected, { key: "Delete" }),
    act("Ripple delete", rippleDelete, { key: "Shift+Delete", danger: true }),
  ];
}

function clipActions(clip) {
  const managed = managedWorkflowMode();
  const busy = Boolean(jobFor(clip.id));
  const shown = activeTake(clip);
  const finishRow = act("Finish this draft", () => finishDraft(clip, null), { off: busy ? clip.name + " is rendering" : finishOff(clip, null) });
  const footageFinish = !managed && clip.kind === "footage" && shown && (shown.quality === "draft" || shown.final_ranges?.length)
    ? [finishRow] : [];
  const render = clip.kind === "footage" ? [] : [
    ...(managed && managedRenderBlock(clip) ? [] : [
      act(managed ? "生成片段" : "Render draft", () => renderClip(clip, "draft"), { off: busy ? (managed ? "当前镜头正在生成" : clip.name + " is rendering") : "" }),
      act(managed ? "生成成片" : "Render final", () => renderClip(clip, "final"), { off: busy ? clip.name + " is rendering" : "" }),
    ]),
    ...(managed ? [] : [finishRow]),
    "-",
    act(String(clip.action || "").trim() ? (managed ? "改写镜头" : "Rewrite with a language model")
      : (managed ? "编写镜头" : "Write with a language model"), () => openRewrite(clip)),
    "-",
  ];
  return [
    act("Open in viewer", () => { setSource(clip.id); showFrame(); showWorkspacePanel("viewer"); }),
    act("Open in inspector", () => { showTab("shot"); showWorkspacePanel("inspector"); }),
    ...(managed ? [] : [
      act("Edit with prompt", () => openPromptEdit(clip), { off: !activeTake(clip) ? "Render a take first" : busy ? "The clip is rendering" : "" }),
      act("Motion transfer", () => openMotionTransfer(clip), { off: motionUnavailable(clip) }),
      ...footageFinish,
    ]),
    ...render,
    act("Add to the end of the cut", () => {
      checkpoint();
      placeOnTimeline(clip, sceneEnd());
      state.item = state.project.timeline.at(-1).id;
      save();
      renderAll();
    }),
    "-",
    act("Delete clip", () => deleteClip(clip), { danger: true }),
  ];
}

function viewerActions() {
  const clip = clipOf(state.clip);
  const compared = comparisonTakes(viewing());
  const shown = compared?.a || activeTake(viewing() || clipOf(itemAt(state.playhead)?.clip));
  const off = !clip || clip.kind === "footage" ? "Select a generated shot to give it this frame" : !shown ? "The viewer shows no rendered frame" : "";
  const rows = compared ? [act("Close take comparison", closeComparison, { key: "Escape" }), "-"] : [];
  for (const [side, label] of [["first", "First frame"], ["last", "Last frame"]]) {
    rows.push(act("Use as the " + label.toLowerCase() + (clip ? " of " + clip.name : ""), () => grabFrame(clip, side),
      { off: off || (frameUsable(clip, side) ? "" : clip.name + " carries on from another clip there") }));
  }
  if (!managedWorkflowMode() && clip && clip.kind !== "footage") {
    const frame = guideFrameAtPlayhead(clip);
    const { first, last } = midGuideLimits(clip);
    rows.push(act("Use as a mid-frame guide", () => {
      showTab("shot");
      revealInspectorControl(".capture-mid-guide")?.click();
    }, { off: off || (frame === null || frame < first || frame > last ? "Move the playhead to an interior frame of this shot" : "") }));
  }
  rows.push("-", act("Note on this frame", startNote, { key: "N", off: compared ? "Finish comparing takes first" : shown ? "" : "The viewer shows no rendered frame" }));
  return rows;
}

// What a right click landed on: the actions for it, after selecting it as a left click would.
function actionsAt(target, x) {
  const control = target.closest("select, input[type=range], input[type=checkbox], input[type=radio]");
  if (control) {
    const title = control.getAttribute("aria-label") || control.labels?.[0]?.innerText.trim() || "Control";
    if (control.tagName === "SELECT") {
      return { title, rows: [...control.options].filter(o => !o.hidden).map(option => act(option.textContent, () => {
        control.value = option.value;
        control.dispatchEvent(new Event("input", { bubbles: true }));
        control.dispatchEvent(new Event("change", { bubbles: true }));
      }, { off: option.disabled || control.disabled ? "Unavailable" : "" })) };
    }
    if (control.type === "range") {
      const adjust = direction => {
        if (direction > 0) control.stepUp(); else control.stepDown();
        control.dispatchEvent(new Event("input", { bubbles: true }));
        control.dispatchEvent(new Event("change", { bubbles: true }));
      };
      return { title, rows: [act("Increase", () => adjust(1)), act("Decrease", () => adjust(-1))] };
    }
    return { title, rows: [act(control.checked && control.type === "checkbox" ? "Uncheck" : "Select", () => control.click())] };
  }
  const projectRow = target.closest(".project-row[data-folder]");
  if (projectRow) return { title: projectRow.querySelector(".project-title")?.innerText || "Project",
    rows: [act("Open this project", () => pickProject(projectRow.dataset.folder))] };
  const overlay = target.closest("dialog, [popover]:popover-open");
  if (overlay) {
    const controls = [...overlay.querySelectorAll("button")].filter(b => b.offsetWidth && !b.closest("#contextMenu"));
    const rows = controls.map(buttonAction);
    if (!rows.length) rows.push(act("Close", () => overlay.matches("dialog") ? overlay.close() : overlay.hidePopover()));
    return { title: overlay.querySelector("h2")?.textContent || overlay.getAttribute("aria-label") || "Actions",
      rows };
  }
  const takeRow = target.closest("[data-take][data-clip]");
  if (takeRow) {
    const clip = clipOf(takeRow.dataset.clip), take = clip?.takes.find(t => t.id === takeRow.dataset.take);
    if (take) return { title: clip.name + " · Take " + (clip.takes.indexOf(take) + 1), rows: [
      act("Use this take", () => { selectClip(clip.id); chooseTake(clip, take); }),
      act("Append as a separate clip", () => placeTakeAsClip(clip, take.id)),
      act("Manage takes", () => openTakeManager(clip), { off: clip.kind === "footage" && clip.takes.length === 1 ? "Keep the source take" : "" }),
    ] };
  }
  const automation = target.closest("[data-automation-track]");
  if (automation) {
    const track = Number(automation.dataset.automationTrack);
    return { title: trackName(track) + " · Track volume", rows: [
      waveformPointAction(automation, target, x, () => editableTrack(track), trackEnvelope),
      act("Back to clip volume", () => { state.tab = "track"; openTrackVolume(track); }),
    ] };
  }
  const block = target.closest("#laneV [data-item], #laneA [data-item]");
  if (block) {
    const item = state.project.timeline.find((i) => i.id === block.dataset.item);
    if (!item) return null;
    const isAudio = block.closest("#laneA");
    const take = isAudio && activeTake(clipOf(item.clip));
    const envelopeAction = take && waveformPointAction(block, target, x,
      () => state.project.timeline.find(row => row.id === item.id), row => clipEnvelope(row, take));
    selectClip(item.clip, item.id);
    if (isAudio) {
      return { title: clipOf(item.clip).name + " · Sound", rows: [
        ...(envelopeAction ? [envelopeAction] : []),
        act("Edit fades and volume curve", () => {
          showWorkspacePanel("inspector"); showTab("timeline");
          revealInspectorControl(".gain-points")?.scrollIntoView({ block: "nearest" });
        }),
        act("Edit clip volume", () => {
          showWorkspacePanel("inspector"); showTab("timeline");
          revealInspectorControl('[data-key="Clip volume"]')?.focus();
        }),
        act(gainOf(item) ? "Mute this placement" : "Restore placement volume", () => {
          checkpoint();
          if (gainOf(item)) item.gain = 0; else delete item.gain;
          save(); relevel(); renderAll();
        }),
      ] };
    }
    return { title: clipOf(item.clip).name, rows: itemActions(item) };
  }
  const row = target.closest("#clips .clip[data-clip], #clips [data-take-fold]");
  if (row) {
    const clip = clipOf(row.dataset.clip || row.dataset.takeFold);
    if (!clip) return null;
    selectClip(clip.id);
    return { title: clip.name, rows: clipActions(clip) };
  }
  const effectBlock = target.closest("#laneX [data-effect]");
  if (effectBlock) {
    const effect = effectOf(effectBlock.dataset.effect);
    if (!effect) return null;
    selectEffect(effect.id);
    return { title: effect.name, rows: [act("Render", () => renderEffectTake(effect.id), { off: fx.rendering ? "A VFX clip is rendering" : "" }), "-",
      act("Remove from the VFX lane", () => removeEffect(effect.id), { key: "Delete" })] };
  }
  const sound = target.closest("[data-sound]");
  if (sound) {
    const found = (state.project.sounds || []).find((s) => s.id === sound.dataset.sound);
    if (!found) return null;
    const envelopeAction = waveformPointAction(sound, target, x, () => soundOf(found.id), row => row);
    selectSound(found.id);
    return { title: found.name || "Sound", rows: [envelopeAction, act("Edit fades and volume", () => {
      showWorkspacePanel("inspector"); showTab("shot");
      revealInspectorControl(".gain-points")?.scrollIntoView({ block: "nearest" });
    }), act("Remove from the sound lane", () => removeSound(found.id), { key: "Delete", danger: true })] };
  }
  const member = target.closest("#cast [data-person]");
  if (member) {
    const person = (state.project.cast || []).find((p) => p.id === member.dataset.person);
    if (!person) return null;
    member.click();
    return { title: person.name, rows: [
      act("Edit cast member", () => openPerson(person.id)),
      act("Use the voice of the clip under the playhead", () => grabVoice(person)), "-",
      act("Remove from the cast", () => removePerson(person), { danger: true })] };
  }
  if (target.closest(".stage")) return { title: "Viewer", rows: [
    byId("play", state.playing ? "Pause" : "Play"), byId("markIn", "Mark In at playhead"), byId("markOut", "Mark Out at playhead"), "-", ...viewerActions()] };
  const noteId = target.closest("[data-note]")?.dataset.note;
  const note = noteId && notesOf().find(n => n.id === noteId);
  if (note) return { title: "Frame note", rows: [
    act("Go to this frame", () => goToNote(note)),
    act("Show note in inspector", () => { showWorkspacePanel("inspector"); showNoteInList(note.id); }),
    act(note.status === "resolved" ? "Reopen note" : "Resolve note", () => setNoteStatus(note, note.status === "resolved")),
    act("Delete note", () => removeNote(note), { danger: true })] };
  const guide = target.closest(".mid-guide-row");
  if (guide) {
    const frame = guide.querySelector("input");
    return { title: "Guide at frame " + frame.value, rows: [
      act("Change source frame", () => { frame.focus(); frame.select(); }),
      buttonAction(guide.querySelector("button")),
    ] };
  }
  const check = target.closest("#tlContent button.soft-mark");
  if (check) return { title: "Timeline check", rows: [buttonAction(check, "Inspect this frame")] };
  const styleMarker = target.closest("[data-style-item]");
  if (styleMarker) {
    const item = state.project.timeline.find(row => row.id === styleMarker.dataset.styleItem);
    const clip = item && clipOf(item.clip);
    const frame = Number(styleMarker.dataset.styleFrame);
    const marker = clip?.style_markers?.find(point => point.frame === frame);
    if (marker) return { title: (marker.name || "Style") + " · frame " + frame, rows: [
      act("Edit style marker", () => editStyleMarker(clip, frame, item, true)),
      act("Go to marker", () => { setSource(null); seek(item.start + (frame - item.in) / speedOf(item)); }),
      act("Remove style marker", () => removeStyleMarker(clip, frame), { danger: true }),
    ] };
  }
  const bridge = target.closest(".gap-bridge");
  if (bridge) return { title: "Gap", rows: [buttonAction(bridge, "Generate a bridge")] };
  if (target.closest("#timeline")) return timelineSurfaceActions(target, x);
  const bin = binOf(target.closest(".bin-group")?.dataset.bin);
  if (bin) return { title: bin.name, rows: [
    act("Open bin in inspector", () => { selectBin(bin.id); showWorkspacePanel("inspector"); }),
    act("New clip in this bin", () => { selectBin(bin.id); addClip(); }),
    act("Delete bin", () => deleteBin(bin), { danger: true }),
  ] };
  if (target.closest("#cast, .cast-head")) return { title: "Cast", rows: [
    byId("castToggle", $("cast").hidden ? "Expand Cast" : "Collapse Cast"), "-",
    byId("addCast", "Add reference"), byId("addVoice", "Add voice"), byId("addFromCatalog", "From the catalog"),
    ...(!$("addRefmod").hidden ? [byId("addRefmod", "Add RefMod")] : [])] };
  if (target.closest(".bin")) return { title: "Clips", rows: [
    byId("clipsToggle", $("clips").hidden ? "Expand Clips" : "Collapse Clips"),
    byId("clipsView", $("clipsView").title), "-",
    byId("newClip", "New clip"), byId("importClip", "Import footage"), byId("newBin", "New bin")] };
  if (target.closest("#inspector")) {
    const controls = [...$("inspTabs").querySelectorAll('[role="tab"]')];
    const section = target.closest(".section, .inspector-foot, .inspector-head");
    const actions = section ? [...section.querySelectorAll("button")].filter(b => b.offsetWidth) : [];
    const summary = section?.querySelector(":scope > summary");
    if (summary) actions.unshift(summary);
    return { title: section?.querySelector("h3, summary")?.textContent || "Inspector",
      rows: [...actions.map(b => buttonAction(b, b === summary ? (section.open ? "Collapse section" : "Expand section") : undefined)),
        ...(actions.length ? ["-"] : []), ...controls.map(b => buttonAction(b, "Show " + b.title))] };
  }
  const splitter = target.closest('[role="separator"]');
  if (splitter) return { title: splitter.getAttribute("aria-label"), rows: [
    act("Reset panel size", () => {
      if (splitter.id !== "splitter") return splitter.dispatchEvent(new MouseEvent("dblclick"));
      document.documentElement.style.removeProperty("--tl-h");
      try { localStorage.removeItem("h3take.timeline"); } catch (_) {}
      renderTimeline();
    })] };
  if (target.closest(".workspace-panels")) return { title: "Workspace panels", rows: [...workspacePanels].map(buttonAction) };
  return { title: state.project.name || "Project", rows: [
    byId("project", "Switch project"), byId("newProject", "New project"), byId("export", "Export the cut"), byId("shortcuts", "Keyboard shortcuts")] };
}

function buttonAction(button, override) {
  const label = typeof override === "string" ? override : button.getAttribute("aria-label")
    || button.querySelector("b")?.textContent || button.textContent.trim() || button.title;
  return act(label, () => button.click(), { off: button.disabled ? button.title || "Unavailable for this selection" : "" });
}
const byId = (id, label) => buttonAction($(id), label);

function timelineSurfaceActions(target, x) {
  const managed = managedWorkflowMode();
  const head = target.closest(".tl-head");
  const lanes = [$("ruler"), $("laneStyle"), $("laneX"), $("laneV"), $("laneA"), ...$("tlContent").querySelectorAll(".lane.extra")];
  const lane = head ? lanes[[...head.parentElement.children].indexOf(head)] : target.closest(".lane, .ruler");
  const frame = Number.isFinite(x) && !head && target.closest("#tlContent")
    ? Math.max(0, Math.min(sceneEnd(), Math.floor((x - $("tlContent").getBoundingClientRect().left) / state.zoom))) : state.playhead;
  const move = () => { setSource(null); seek(frame); };
  const at = (label, run) => act(label, () => { move(); run(); });
  const timeline = [act("Move playhead here", move), at("Mark In here", markIn), at("Mark Out here", markOut), byId("fit", "Fit timeline")];
  if (!lane) return { title: "Timeline", rows: [
    ...(managed ? [] : [byId("generate", "Generate from selection")]),
    byId("addSound", "Add sound"), byId("addEffect", "Add VFX"), ...timeline] };
  if (lane === $("ruler")) return { title: "Timeline ruler", rows: timeline };
  if (lane === $("laneX")) return { title: "VFX lane", rows: [at("Add VFX here", addEffect), ...timeline] };
  if (lane === $("laneStyle")) return { title: "Look lane", rows: [
    ...(managed ? [] : [at("Add style marker here", addStyleMarker)]), ...timeline] };
  if (lane.classList.contains("a")) {
    const track = lane === $("laneA") ? 0 : Number(lane.dataset.lane) + 1;
    const controls = document.querySelector('.sound-head[data-track="' + track + '"]');
    return { title: controls.querySelector("span").textContent, rows: [at("Add sound here", addSound),
      ...[...controls.querySelectorAll("button")].map(button =>
        buttonAction(button, button.dataset.trackControl === "display" ? button.title : undefined)), ...timeline] };
  }
  const gap = gapAt(frame);
  const rows = [byId("newClip", "New clip at end"), byId("importClip", "Import footage")];
  if (gap) rows.push(act("Close this gap", () => { selectClip(null); state.gap = gap; closeGap(); }));
  return { title: gap ? "Picture gap" : "Picture lane", rows: [...rows, "-", ...timeline] };
}

let restoreContextFocus = null;
function openContextMenu(found, x, y, host, keyboard = false) {
  const menu = $("contextMenu");
  if (menu.matches(":popover-open")) menu.hidePopover();
  if (menu.parentElement !== host) host.append(menu);
  menu.scrollTop = 0;
  const head = document.createElement("p");
  head.className = "context-title";
  head.textContent = found.title;
  menu.replaceChildren(head, ...found.rows.map((row) => {
    if (row === "-") return Object.assign(document.createElement("hr"), { className: "context-rule" });
    const button = document.createElement("button");
    button.setAttribute("role", "menuitem");
    button.className = "context-row" + (row.danger ? " danger" : "");
    const label = document.createElement("span");
    label.textContent = row.label;
    button.append(label);
    if (row.key) {
      const key = document.createElement("kbd");
      key.textContent = row.key;
      button.append(key);
    }
    if (row.off) {
      button.setAttribute("aria-disabled", "true");
      button.title = row.off;
    }
    button.addEventListener("click", () => {
      if (row.off) return toast(row.off + ".");
      menu.hidePopover();
      row.run();
    });
    return button;
  }));
  menu.style.left = "0px";
  menu.style.top = "0px";
  menu.showPopover();
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)) + "px";
  // From the keyboard the first action takes the focus; from the mouse the menu does, so arrows still work.
  if (keyboard) (menu.querySelector(".context-row:not([aria-disabled])") || menu).focus();
  else menu.focus();
}

// Fields keep native text editing. A secondary press on a ruler, handle or clip must not begin a drag.
const nativeContext = "input:not([type=button],[type=submit],[type=checkbox],[type=radio],[type=range]), textarea, [contenteditable]:not([contenteditable=false])";
document.addEventListener("pointerdown", event => {
  // The right button can still be held when the menu opens. Dismiss on the next outside press.
  const menu = $("contextMenu");
  if (menu.matches(":popover-open") && !menu.contains(event.target)) menu.hidePopover();
  if (event.button === 2 && state.project && !event.target.closest(nativeContext)) event.stopPropagation();
}, true);

function requestContext(event, keyboard) {
  const target = keyboard ? document.activeElement : event.target;
  if (!state.project || !target || target.closest(nativeContext)) return;
  if (target.closest("#contextMenu")) { event.preventDefault(); return; }
  const origin = target.closest("button, [tabindex], a") || target;
  const region = target.closest("[id]")?.id;
  const data = [...origin.attributes].filter(a => a.name.startsWith("data-") && a.value);
  const selector = data.length ? origin.localName + [...origin.classList].slice(0, 1).map(c => "." + CSS.escape(c)).join("")
    + data.map(a => "[" + CSS.escape(a.name) + "=" + CSS.escape(a.value) + "]").join("") : null;
  const host = target.closest("dialog[open], [popover]:popover-open") || document.querySelector(".bar");
  const at = origin.getBoundingClientRect();
  const found = actionsAt(target, keyboard ? undefined : event.clientX);
  if (!found) return;
  event.preventDefault();
  restoreContextFocus = () => {
    const live = origin.isConnected ? origin : selector ? document.querySelector(selector) : $(region);
    const focus = live?.closest("button, [tabindex], a") || $(region) || $("timeline");
    if (!focus.matches("button, [tabindex], a")) focus.tabIndex = -1;
    focus.focus({ preventScroll: true });
  };
  openContextMenu(found, keyboard ? at.left + 12 : event.clientX, keyboard ? at.bottom - 4 : event.clientY, host, keyboard);
}
document.addEventListener("contextmenu", event => requestContext(event, false));
$("contextMenu").addEventListener("toggle", event => {
  const menu = event.currentTarget;
  if (event.newState === "closed" && !menu.matches(":popover-open") && menu.parentElement !== document.querySelector(".bar")) {
    document.querySelector(".bar").append(menu);
  }
});
document.addEventListener("keydown", event => {
  if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) requestContext(event, true);
});

$("contextMenu").addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    $("contextMenu").hidePopover();
    restoreContextFocus?.();
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const rows = [...$("contextMenu").querySelectorAll(".context-row:not([aria-disabled])")];
  if (!rows.length) return;
  const at = rows.indexOf(document.activeElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length]?.focus();
});

/* Player */

let front = $("videoA");
let back = $("videoB");
let lastTick = 0;
let tickGap = 1000 / 60;
let playbackRequest = 0;

// The frame each video last put on screen, and when: what the cut is timed from. A video keeps playing between two
// ticks of the page, so a cut decided on the tick after the out-point would show a frame from beyond it.
for (const video of [front, back]) {
  const seen = (now, meta) => {
    video._shown = { media: meta.mediaTime, at: meta.expectedDisplayTime, url: video.dataset.url };
    video.requestVideoFrameCallback(seen);
  };
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(seen);
}

// When, on the page's clock, the cut at the end of `item` is due: one frame after the item's last frame was shown.
// Null until that frame, or one just before it, has been shown.
function cutDue(item, video) {
  const shown = video._shown;
  if (!shown || shown.url !== sourceOf(item)) return null;
  const at = item.start + (shown.media * FPS - item.in) / speedOf(item);
  const left = itemEnd(item) - Math.round(at);
  return left >= 1 && left <= 2 ? shown.at + (left * 1000) / FPS : null;
}

function itemAt(frame) {
  return state.project.timeline.find((i) => frame >= i.start && frame < itemEnd(i)) || null;
}

function nextItem(frame) {
  return sorted().find((i) => i.start > frame) || null;
}

function sourceOf(item) {
  const take = activeTake(clipOf(item?.clip));
  return take ? viewUrl(take.file, take.subfolder) : null;
}

function load(video, url) {
  if (video.dataset.url !== url) {
    video.dataset.url = url;
    video.classList.remove("under");
    video.src = url;
    video.addEventListener("loadeddata", () => {
      if (!state.playing) showFrame();
    }, { once: true });
  }
}

// The viewer's own volume: what is heard here, never what the export holds. Kept in this browser.
let monitor = 1;
let monitorMuted = false;
try {
  const kept = localStorage.getItem("h3take.volume");
  if (kept !== null && Number(kept) >= 0 && Number(kept) <= 1) monitor = Number(kept);
  monitorMuted = localStorage.getItem("h3take.muted") === "on";
} catch (_) {}
const heard = () => (monitorMuted ? 0 : monitor);
// How loud a clip plays where it sits on the timeline: 1 is as rendered. The export applies it too.
const gainOf = (item) => (typeof item?.gain === "number" ? item.gain : 1);

// A video plays at its share of a transition, times its clip's volume, times the viewer's. The share is
// kept beside the element, since a clip that runs silent before its cut is told by it and not by the
// volume, which is also 0 when the viewer is muted. An element cannot play above 1: a clip set louder
// than that is louder in the export only.
function setMix(video, mix, item) {
  video._mix = mix;
  if (item !== undefined) video._gain = gainOf(item);
  const placement = viewing() ? null : (item ?? video._cropItem);
  const take = placement && activeTake(clipOf(placement.clip));
  const envelope = take && (placement.fade_in || placement.fade_out || placement.gain_points?.length)
    ? soundEnvelope(clipEnvelope(placement, take), state.playhead - placement.start) : 1;
  const level = mix * (video._gain ?? 1) * envelope;
  setMediaLevel(video, level * (viewing() ? heard() : monitoredTrack(0)),
    level * (viewing() ? heard() : monitoredTrack(0, state.playhead + 1)));
}

// After the viewer's volume or a clip's volume changed: everything that sounds takes its level again.
function relevel() {
  if (state.project && !viewing()) front._gain = gainOf(leading(state.playhead));
  for (const video of [front, back]) setMix(video, video._mix ?? 1);
  $("motion").volume = heard();
  for (const [id, player] of soundPlayers) {
    const sound = (state.project?.sounds || []).find((s) => s.id === id);
    if (sound) setSoundLevel(player, sound, state.playhead - sound.start, monitoredTrack((sound.lane || 0) + 1));
  }
}

function setMonitor(level, muted) {
  monitor = Math.min(1, Math.max(0, level));
  monitorMuted = muted;
  try {
    localStorage.setItem("h3take.volume", String(monitor));
    localStorage.setItem("h3take.muted", muted ? "on" : "off");
  } catch (_) {}
  const silent = muted || monitor === 0;
  const button = $("mute");
  button.setAttribute("aria-pressed", String(!silent));
  button.dataset.tip = silent ? "Unmute the viewer" : "Mute the viewer";
  const percent = Math.round((muted ? 0 : monitor) * 100) + "%";
  $("volume").value = String(muted ? 0 : monitor);
  $("volume").setAttribute("aria-valuetext", percent);
  $("volume").title = "Viewer volume, " + percent + ". The export is not changed";
  $("volumeValue").textContent = percent;
  relevel();
}

// The live preview loops a clip that is still being sampled, so its sound is off until asked for.
let liveSound = false;
try { liveSound = localStorage.getItem("h3take.liveSound") === "on"; } catch (_) {}

function setLiveSound(on) {
  liveSound = on;
  try { localStorage.setItem("h3take.liveSound", on ? "on" : "off"); } catch (_) {}
  $("motion").muted = !on;
  const button = $("liveSound");
  button.setAttribute("aria-pressed", String(on));
  button.dataset.tip = on ? "Mute the preview" : "Hear the preview";
}

function showLive(job) {
  const live = $("live");
  const image = $("preview");
  const showing = !!job && !state.playing;
  const motion = $("motion");
  live.hidden = !showing;
  image.hidden = !(showing && job.preview && !job.motion);
  motion.hidden = !(showing && job.motion);
  $("liveSound").hidden = motion.hidden;
  if (!showing) {
    motion.pause();
    return;
  }
  if (job.preview && !job.motion) image.src = job.preview;
  if (job.motion && motion.dataset.url !== job.motion) {
    const resume = motion.currentTime;
    motion.dataset.url = job.motion;
    motion.muted = !liveSound;
    motion.src = job.motion;
    motion.onloadedmetadata = () => {
      motion.currentTime = resume % (motion.duration || 1);
      motion.play().catch(() => {
        // The browser would not start it with sound: play it muted, and say so on the button.
        setLiveSound(false);
        motion.play().catch(() => {});
      });
    };
  }
  live.textContent = (clipOf(job.clip)?.name || "Clip") + ": " + (job.stage || "Waiting in the queue")
    + (job.max ? (job.upscaler === "vosr2" ? ", frame " : ", step ") + job.step + " of " + job.max : "");
}

setLiveSound(liveSound);
$("liveSound").addEventListener("click", () => setLiveSound(!liveSound));
$("mute").addEventListener("click", () => {
  // Unmuting a slider left at nothing would still be silent: it comes back at full.
  if (monitorMuted || monitor === 0) setMonitor(monitor || 1, false);
  else setMonitor(monitor, true);
});
$("volume").addEventListener("input", () => setMonitor(Number($("volume").value), false));
setMonitor(monitor, monitorMuted);

function speedOf(item) {
  return item?.speed || 1;
}

function sourceSeconds(item, frame) {
  return (item.in + (frame - item.start) * speedOf(item)) / FPS;
}

// The clip coming in over this frame, when a transition is running.
function incoming(frame) {
  return state.project.timeline.find((i) => i.transition && frame >= i.start && frame < i.start + i.transition.frames) || null;
}

// The clip the player follows. During a transition that is the one going out.
function leading(frame) {
  const coming = incoming(frame);
  const others = state.project.timeline.filter((i) => i !== coming && frame >= i.start && frame < itemEnd(i));
  return others[0] || coming;
}

// Seconds the next clip runs, silent, before its cut.
const PREROLL = 0.6;

function clearMix() {
  for (const video of [front, back]) {
    video.parentElement.style.opacity = "";
    video.parentElement.style.clipPath = "";
    setMix(video, 1);
    video.muted = false;
  }
  front.parentElement.style.zIndex = "1";
  back.parentElement.style.zIndex = "2";
}

function applyMix(item, frame) {
  const progress = Math.min(1, Math.max(0, (frame - item.start) / item.transition.frames));
  const kind = item.transition.type;
  const outgoing = front.parentElement.style, incoming = back.parentElement.style;
  outgoing.zIndex = "1";
  incoming.zIndex = "2";
  back.classList.add("show");
  back.muted = false;
  setMix(front, 1 - progress);
  setMix(back, progress, item);
  if (kind === "wipe") {
    incoming.opacity = "";
    incoming.clipPath = "inset(0 " + (100 - progress * 100) + "% 0 0)";
  } else if (kind === "black") {
    outgoing.opacity = String(Math.max(0, 1 - progress * 2));
    incoming.opacity = String(Math.max(0, progress * 2 - 1));
    incoming.clipPath = "";
  } else {
    incoming.opacity = String(progress);
    incoming.clipPath = "";
  }
}

// A paused video is put in the middle of its frame. A frame's start, k/24 of a second, is stored a hair short of
// itself, and a video held there shows the frame before.
const STILL = 0.5 / FPS;

function drawPlacement(ctx, source, crop) {
  const { width, height } = ctx.canvas;
  const sw = source.videoWidth || source.width, sh = source.videoHeight || source.height;
  const box = cropWindow([sw, sh], [width, height], crop);
  ctx.drawImage(source, box.x * sw, box.y * sh, box.w * sw, box.h * sh, 0, 0, width, height);
}

function framePlacement(video, item) {
  video._cropItem = item;
  if (!item?.crop) {
    if (video.style.width) Object.assign(video.style, { width: "", height: "", left: "", top: "", objectFit: "" });
    return;
  }
  const take = activeTake(clipOf(item.clip));
  const box = cropWindow(takeShape(take), cutShape(), item.crop);
  Object.assign(video.style, { left: -100 * box.x / box.w + "%", top: -100 * box.y / box.h + "%",
    width: 100 / box.w + "%", height: 100 / box.h + "%", objectFit: "fill" });
}

function place(video, item, frame, tolerance = 0.01) {
  load(video, sourceOf(item));
  framePlacement(video, item);
  if (video.playbackRate !== speedOf(item)) video.playbackRate = speedOf(item);
  const seconds = sourceSeconds(item, frame) + (state.playing ? 0 : STILL);
  if (Math.abs(video.currentTime - seconds) > tolerance) video.currentTime = seconds;
}

function comparisonTakes(clip) {
  const pair = state.comparison;
  if (!clip || pair?.clip !== clip.id) return null;
  const a = clip.takes.find(take => take.id === pair.a);
  const b = clip.takes.find(take => take.id === pair.take);
  return a && b && a !== b ? { a, b } : null;
}

function toggleComparison(clip, take, advance = false) {
  const previous = comparisonTakes(clip);
  if (previous && (take === previous.a || take === previous.b)) {
    closeComparison();
    return;
  }
  const a = previous ? (advance ? previous.b : previous.a) : activeTake(clip);
  if (!a || !take || take.id === a.id) return;
  if (noting.active) {
    toast("Save or cancel the frame note before comparing takes.", true);
    return;
  }
  const fromSource = viewing()?.id === clip.id;
  const placement = leading(state.playhead);
  const frame = fromSource ? state.sourceFrame : placement?.clip === clip.id
    ? Math.round(sourceSeconds(placement, state.playhead) * FPS) : 0;
  const range = fromSource ? state.sourceRange : state.range && placement?.clip === clip.id
    ? promptEditRange(clip, a, placement) : null;
  const returnToCut = previous ? state.comparison.returnToCut : !fromSource;
  if (state.playing) setPlaying(false);
  setSource(clip.id);
  if (clip.id !== state.clip) selectClip(clip.id);
  state.comparison = { clip: clip.id, a: a.id, take: take.id, returnToCut };
  state.sourceFrame = Math.min(frame, sourceEnd() - 1);
  state.sourceRange = boundedRange(range, sourceEnd());
  showWorkspacePanel("viewer");
  showFrame();
  renderInspector();
}

function closeComparison() {
  const pair = state.comparison;
  if (!pair) return;
  state.comparison = null;
  if (pair.returnToCut) setSource(null);
  if (state.playing) setPlaying(false);
  else showFrame();
  renderInspector();
}

function syncComparison(seconds) {
  const video = $("compareVideo");
  const playing = state.playing && !front.paused && !front.seeking;
  if (video.readyState >= 1 && !video.seeking && Math.abs(video.currentTime - seconds) > (playing ? 1 / FPS : 0.004)) {
    video.currentTime = seconds;
  }
  if (playing && (video.readyState >= 2 || video.seeking)) {
    if (video.paused) video.play().catch(() => {});
  } else if (!video.paused) video.pause();
}

function showComparison(clip, pair) {
  const wipe = $("compareWipe"), video = $("compareVideo");
  wipe.hidden = $("compareBar").hidden = !pair;
  if (!pair) {
    state.comparison = null;
    if (video.dataset.url) {
      video.pause();
      video.removeAttribute("src");
      video.load();
      delete video.dataset.url;
    }
    return;
  }
  const [width, height] = front.readyState >= 1 && front.videoHeight ? [front.videoWidth, front.videoHeight] : takeShape(pair.a);
  wipe.style.setProperty("--compare-frame", width / height);
  $("compareA").textContent = "A · Take " + (clip.takes.indexOf(pair.a) + 1);
  $("compareB").textContent = "B · Take " + (clip.takes.indexOf(pair.b) + 1);
  load(video, viewUrl(pair.b.file, pair.b.subfolder));
  syncComparison(state.sourceFrame / FPS + (state.playing ? 0 : STILL));
}

// Switches the viewer between the cut (null) and one clip on its own.
function setSource(clipId) {
  if (state.source === clipId) return;
  if (state.playing) setPlaying(false);
  state.comparison = null;
  state.source = clipId;
  state.sourceFrame = 0;
  state.sourceRange = null;
  showRange();
}

function showSource(clip) {
  framePlacement(front, null);
  const compared = comparisonTakes(clip);
  const take = compared?.a || activeTake(clip);
  const job = jobFor(clip.id);
  const slate = $("slate");
  clearMix();
  back.pause();
  back.classList.remove("show");
  if (take) {
    state.sourceFrame = Math.min(state.sourceFrame, sourceEnd() - 1);
    load(front, viewUrl(take.file, take.subfolder));
    front.playbackRate = 1;
    if (!state.playing && Math.abs(front.currentTime - state.sourceFrame / FPS - STILL) > 0.01) front.currentTime = state.sourceFrame / FPS + STILL;
    front.classList.add("show");
    slate.textContent = "";
  } else {
    front.classList.remove("show");
    slate.textContent = job ? "" : managedWorkflowMode() ? "此镜头还没有视频。点击右侧「生成片段」。"
      : "This clip has not been rendered yet. Press Render draft.";
  }
  showLive(compared ? null : job);
  updateClock();
}

// The cut has one shape, as the export does: that of its largest picture. Every clip fills it, so a draft and a
// final of slightly different proportions do not change the picture's height from one clip to the next.
function takeShape(take) {
  if (Array.isArray(take.size) && take.size[0] > 0 && take.size[1] > 0) return take.size;
  const rows = state.sizes?.[state.project.format || "16:9"]?.[take.quality === "draft" ? "draft" : "final"];
  return rows?.[0]?.out || [16, 9];
}

function cutShape() {
  let best = null;
  for (const item of state.project.timeline) {
    const take = activeTake(clipOf(item.clip));
    if (!take) continue;
    const shape = takeShape(take);
    if (!best || shape[0] > best[0]) best = shape;
  }
  return best;
}

function showFrame() {
  showPicture();
  previewEffect();
  showRange();
}

function showPicture() {
  const clip = viewing();
  const pair = comparisonTakes(clip);
  const shape = clip ? null : cutShape();
  $("screen").classList.toggle("cut", Boolean(shape));
  if (shape) $("screen").style.setProperty("--frame", String(shape[0] / shape[1]));
  $("sourceTag").hidden = !clip || Boolean(pair);
  $("timeline").classList.toggle("source", Boolean(clip));
  if (clip) {
    $("sourceName").textContent = clip.name;
    showSource(clip);
    showComparison(clip, pair);
    return;
  }
  showComparison(null, null);
  // Stopped on the very end of the cut, the viewer keeps the last frame instead of going empty.
  const end = sceneEnd();
  const frame = end && state.playhead >= end ? end - 1 : state.playhead;
  const item = leading(frame);
  const url = sourceOf(item);
  const job = state.running || jobFor(item?.clip || state.clip);
  const slate = $("slate");
  clearMix();
  front.classList.remove("under");
  back.classList.remove("under");
  if (url) {
    place(front, item, frame);
    front.classList.add("show");
    back.classList.remove("show");
    slate.textContent = "";
    const coming = incoming(frame);
    if (coming && coming !== item && sourceOf(coming)) {
      place(back, coming, frame);
      applyMix(coming, frame);
    }
  } else {
    front.classList.remove("show");
    back.classList.remove("show");
    if (item) slate.textContent = jobFor(item.clip) ? "" : managedWorkflowMode() ? "此镜头还没有视频。选中镜头后点击「生成片段」。"
      : "This clip has not been rendered yet. Select it and press Render draft.";
    else slate.textContent = state.project.clips.length ? "" : "新建片段并填写镜头描述，即可在这里预览草稿。";
  }
  showLive(job);
  placePlayhead();
}

// At a cut the next clip's video may still be seeking to its first frame, with nothing drawn yet, and the
// screen would show black for a moment. The clip that just ended stays underneath on its last frame until
// the next one has drawn a frame of its own.
// The same when the next clip, run ahead silent, has not yet shown its in-point (`first`, a frame of its source):
// its frame from before the cut stays hidden, and the clip that ended keeps its last frame a moment longer.
function cover(outgoing, coming, first = null) {
  const behind = (media) => first !== null && Math.round(media * FPS) < first;
  const lift = () => {
    outgoing.classList.remove("under");
    if (coming === front && state.playing) coming.classList.add("show");
  };
  const early = behind(coming._shown?.url === coming.dataset.url ? coming._shown.media : first / FPS);
  if (coming.readyState >= 2 && !coming.seeking && !early) return;
  outgoing.classList.add("under");
  if (early) coming.classList.remove("show");
  if (coming.requestVideoFrameCallback) {
    const wait = (now, meta) => (behind(meta.mediaTime) ? coming.requestVideoFrameCallback(wait) : lift());
    coming.requestVideoFrameCallback(wait);
  } else coming.addEventListener("seeked", lift, { once: true });
  setTimeout(lift, 500);                                   // never left behind if the next clip fails to load
}

function swap() {
  [front, back] = [back, front];
  front.classList.add("show");
  back.classList.remove("show");
  clearMix();
}

function setPlaying(on) {
  cancelAnimationFrame(playbackRequest);
  playbackRequest = 0;
  if (on && !viewEnd()) on = false;
  state.playing = on;
  $("play").classList.toggle("playing", on);
  $("play").setAttribute("aria-label", on ? "Pause" : "Play");
  if (!on) {
    front.pause();
    back.pause();
    syncSounds();
    showFrame();
    return;
  }
  // Whatever was shown while paused, the clip under the playhead starts at its own volume.
  if (!viewing()) resumeSoundMixer();
  relevel();
  const range = state.loop ? currentRange() : null;
  const start = range?.a || 0, end = range?.b || viewEnd();
  if (viewing()) {
    if (!sourceEnd()) {
      setPlaying(false);
      return;
    }
    if (state.sourceFrame >= end - (state.loop ? 0 : 1) || (range && state.sourceFrame < start)) state.sourceFrame = start;
    front.currentTime = state.sourceFrame / FPS;
    showFrame();
    // A clip on its own plays as rendered: its volume belongs to its place on the timeline.
    setMix(front, 1, null);
    front.play().catch(() => {});
    playbackRequest = requestAnimationFrame(tickSource);
    return;
  }
  if (state.playhead >= end || (range && state.playhead < start)) state.playhead = start;
  showFrame();
  lastTick = performance.now();
  const item = leading(state.playhead);
  if (item && sourceOf(item)) front.play().catch(() => {});
  playbackRequest = requestAnimationFrame(tick);
}

function restartPlayback(frame) {
  setPlaying(false);
  if (viewing()) state.sourceFrame = frame;
  else state.playhead = frame;
  showFrame();
  setPlaying(true);
}

function tick(now) {
  playbackRequest = 0;
  if (!state.playing) return;
  const item = leading(state.playhead);
  const url = sourceOf(item);
  if (url && !front.paused && front.dataset.url === url) {
    // Never before the clip's own start. A video's time can read a hair under its in-point, and a
    // playhead a hair before the cut would hand the picture back to the clip that just ended.
    state.playhead = Math.max(item.start, item.start + (front.currentTime * FPS - item.in) / speedOf(item));
  } else {
    state.playhead += ((now - lastTick) / 1000) * FPS;
  }
  if (now > lastTick) tickGap = Math.min(50, now - lastTick);
  lastTick = now;
  // A hard cut is made by the screen refresh it is due, timed from the outgoing video's last frame: what this tick
  // draws is shown at the next refresh. The browser's own estimate of when a frame reaches the screen can be a
  // refresh early, and a cut a refresh late would show a frame from past the out-point, so the cut comes a refresh
  // early: the last frame is a few milliseconds shorter instead. A cut under a transition keeps the playhead's timing.
  if (item && url && front.dataset.url === url && !incoming(state.playhead)) {
    const due = cutDue(item, front);
    const last = due !== null && itemEnd(item) >= sceneEnd();
    const next = due !== null && !last ? leading(itemEnd(item)) : null;
    // The end of the cut is timed the same way, so the last clip stops on its own last frame.
    if ((last || (next && next !== item && !next.transition)) && now + 2 * tickGap >= due - 2) state.playhead = Math.max(state.playhead, itemEnd(item));
  }
  const range = state.loop ? currentRange() : null;
  if (state.loop && viewEnd() > 0 && state.playhead >= (range?.b || sceneEnd())) {
    restartPlayback(range?.a || 0);
    return;
  }
  syncSounds();
  setMix(front, front._mix ?? 1, item);
  previewEffect();

  const coming = incoming(state.playhead);
  if (coming && coming !== item && sourceOf(coming)) {
    if (back.paused || back.dataset.url !== sourceOf(coming)) {
      place(back, coming, state.playhead, 0.08);
      back.play().catch(() => {});
    }
    if (back._cropItem !== coming) framePlacement(back, coming);
    applyMix(coming, state.playhead);
  } else {
    const following = item ? sorted().find((i) => i.start >= itemEnd(item) - (i.transition?.frames || 0) && i !== item) : nextItem(state.playhead);
    // The clip that just ended may still be covering the cut: it gets the next source once it is free.
    if (following && sourceOf(following) && back.paused && !back.classList.contains("under")) {
      load(back, sourceOf(following));
      // A video takes a moment to start, which would be a hole in the sound at every cut. So the
      // next clip waits a little before its in-point and starts early and silent, to be running
      // when the cut comes. A clip cut in at its very first frame has nothing before it to run.
      const rate = speedOf(following);
      const parked = Math.max(0, following.in / FPS - PREROLL * rate);
      const lead = (following.start - state.playhead) / FPS;
      if (lead > 0 && lead * rate <= following.in / FPS - parked && back.readyState >= 2 && !back.seeking) {
        setMix(back, 0, following);
        back.playbackRate = rate;
        back.play().catch(() => {});
      } else if (!back.seeking && Math.abs(back.currentTime - parked) > 0.01) {
        // Once is enough. Seeking again on every frame keeps the next clip from being ready.
        back.currentTime = parked;
      }
    } else if (following && back._mix === 0 && !back.paused && back.dataset.url === sourceOf(following)) {
      // While it runs silent, nudge its speed so it is on its in-point exactly when the cut comes:
      // early would skip a frame, late would show one from before the cut.
      // It settles at its own speed a little before the cut: a change of speed at the cut itself
      // makes the sound stumble.
      const rate = speedOf(following);
      const lead = (following.start - state.playhead) / FPS;
      // A quarter of a frame ahead: the frame shown at the cut is the in-point itself, never the one before it.
      const off = back.currentTime - ((following.in + 0.25) / FPS - lead * rate);
      const steer = lead < 0.08 ? 1 : off < -0.012 ? 1.3 : off > 0.012 ? 0.75 : 1;
      if (back.playbackRate !== rate * steer) back.playbackRate = rate * steer;
    }
  }

  const current = leading(state.playhead);
  if (current !== item) {
    if (current && sourceOf(current)) {
      const before = front;
      if (back.dataset.url === sourceOf(current)) swap();
      place(front, current, state.playhead, 0.08);
      front.classList.add("show");
      if (before !== front) cover(before, front, current.in);
      setMix(front, 1, current);
      front.play().catch(() => {});
      if (!incoming(state.playhead)) back.pause();
    } else {
      front.pause();
      front.classList.remove("show");
      clearMix();
    }
  }
  if (state.playhead >= sceneEnd()) {
    state.playhead = sceneEnd();
    setPlaying(false);
    return;
  }
  placePlayhead();
  const scroller = $("tlScroll");
  const x = px(state.playhead);
  if (x > scroller.scrollLeft + scroller.clientWidth - 40) scroller.scrollLeft = x - 80;
  playbackRequest = requestAnimationFrame(tick);
}

// A clip on its own plays straight through its active take, at its own speed.
function tickSource() {
  playbackRequest = 0;
  if (!state.playing) return;
  if (!viewing()) {
    setPlaying(false);
    return;
  }
  const range = state.loop ? currentRange() : null;
  const end = range?.b || sourceEnd();
  if (front.ended || front.currentTime * FPS >= end - 0.5) {
    if (state.loop && end > 0) {
      restartPlayback(range?.a || 0);
      return;
    }
    state.sourceFrame = end - 1;
    setPlaying(false);
    return;
  }
  state.sourceFrame = front.currentTime * FPS;
  if (state.comparison) syncComparison(front.currentTime);
  updateClock();
  playbackRequest = requestAnimationFrame(tickSource);
}

function seek(frame) {
  if (viewing()) state.sourceFrame = Math.max(0, Math.min(sourceEnd() - 1, Math.round(frame)));
  else state.playhead = Math.max(0, Math.round(frame));
  if (state.playing) setPlaying(false);
  showFrame();
}

/* Rendering */

function updateQueue(refresh = false) {
  queueUi.render();
  if (refresh) void queueUi.refresh();
}

function takeRangeStatus(take, first = 0, last = take?.frames || 0) {
  if (!take) return null;
  if (take.quality === "draft") {
    if (take.edit) {
      const lo = Math.max(first, take.edit.in), hi = Math.min(last, take.edit.out);
      if (lo >= hi) return "footage";
      return lo === first && hi === last ? "draft" : "partial";
    }
    return "draft";
  }
  if (take.quality === "final") {
    const ranges = take.final_ranges;
    if (Array.isArray(ranges) && ranges.length) {
      if (ranges.some(([a, b]) => a <= first && b >= last)) return "final";
      if (ranges.some(([a, b]) => Math.max(first, a) < Math.min(last, b))) return "partial";
      return "draft";
    }
    return "final";
  }
  return take.quality || "footage";
}

function finishRange(clip, take, selected) {
  if (!take || !take.frames) return null;
  let range = null;
  if (viewing()?.id === clip.id && state.sourceRange) {
    range = boundedRange(state.sourceRange, take.frames);
  } else if (selected === null) {
    range = { a: 0, b: take.frames };
  } else {
    const item = selected || sorted().find(i => i.clip === clip.id && i.id === state.item);
    if (!item) range = { a: 0, b: take.frames };
    else if (!state.range) range = boundedRange({ a: item.in, b: item.out }, take.frames);
    else {
      const a = Math.max(state.range.a, item.start), b = Math.min(state.range.b, itemEnd(item));
      if (a >= b) return null;
      const speed = speedOf(item);
      range = boundedRange({
        a: Math.min(item.out, item.in + Math.round((a - item.start) * speed)),
        b: b === itemEnd(item) ? item.out : Math.min(item.out, item.in + Math.round((b - item.start) * speed)),
      }, take.frames);
    }
  }
  if (!range) return null;
  return { ...range, partial: range.a > 0 || range.b < take.frames };
}

// Renders are queued by the server, which also attaches the finished take to the project.
// The editor only shows progress, so closing it never loses a render.
// The server also checks the draft's saved latents and the installed latent upscaler.
function finishOff(clip, item) {
  const shown = activeTake(clip);
  const hasDraft = Boolean(shown && (shown.quality === "draft" || (shown.quality === "final" && shown.final_ranges?.length)));
  if (!hasDraft) return "Choose a draft take to finish";
  if (shown.edit?.motion) return "Open Motion transfer and choose Final";
  if (clip.motion) return "Use Render final to render a motion transfer clip at final quality";
  if (clip.sprite && !shown.sprite) return "Choose a Sprite Draft take to finish with sprite settings";
  const range = finishRange(clip, shown, item);
  if (!range) return "Move the In and Out range over this clip to finish a part";
  if (shown.sprite && range.partial) return "Sprite Draft takes are finished whole";
  const status = takeRangeStatus(shown, range.a, range.b);
  if (status === "final") return range.partial ? "This part is already a final" : "This take is already a final";
  if (shown.edit && status === "footage") return "This part is outside the edited draft range";
  const final = state.project.sizes?.final;
  if (final === "sharp" && !shown.sprite && !shown.edit && !range.partial && !shown.final_ranges?.length)
    return "Choose Full, Large, Medium, Small or your own Final size to finish a draft";
  return "";
}

function finishDraft(clip, item) {
  const shown = activeTake(clip);
  const range = finishRange(clip, shown, item);
  const part = range?.partial ? { in: range.a, out: range.b } : undefined;
  return renderClip(clip, "finish", undefined, undefined, undefined, undefined, part);
}

async function renderClip(clip, quality, detail, upscaler, edit, seed, part) {
  const folder = state.folder;
  if (jobFor(clip.id)) return;
  const shown = activeTake(clip);
  if (!edit && quality !== "upscale" && !(quality === "finish" && (shown?.sprite || shown?.edit)) && !clip.motion && !clip.action.trim()) {
    selectClip(clip.id);
    if (managedWorkflowMode()) {
      showTab("shot");
      revealInspectorControl('textarea[data-key="What happens"]')?.focus();
      toast("请先填写当前镜头的画面动作。", true);
    } else toast("Describe what happens in " + clip.name + " before rendering it.", true);
    return;
  }
  try {
    await flush();
    if (folder !== state.folder) return;
    const body = { clip: clip.id, quality, client_id: clientId };
    if (seed !== undefined) body.seed = seed;
    if (detail !== undefined) body.detail = detail;
    if (upscaler) body.upscaler = upscaler;
    if (edit) body.edit = edit;
    if (part) body.part = part;
    const result = await postJson("/project/" + folder + "/render", body);
    if (folder !== state.folder) return;
    state.jobs.set(result.job.id, { ...result.job, step: 0, max: 0, progress: 0 });
    if (!unsaved()) adopt(result.project);
    updateQueue(true);
    renderAll();
    if (result.job?.finish_fallback) toast(result.job.finish_fallback);
    else if (result.job?.part) toast("Finishing " + timecode(result.job.part.in) + " – " + timecode(result.job.part.out - 1) + " from draft latents.");
    else if (managedWorkflowMode()) toast("已将「" + clip.name + "」加入生成队列。");
    return true;
  } catch (error) {
    if (edit) throw error;
    toast(error.message, true);
  }
}

async function cancelJob(job) {
  const folder = state.folder;
  try {
    await flush();
    if (folder !== state.folder) return;
    const result = await postJson("/project/" + folder + "/cancel", { job: job.id, client_id: clientId });
    if (folder !== state.folder) return;
    job.reported = true;
    state.jobs.delete(job.id);
    if (!unsaved()) adopt(result.project);
    updateQueue();
    renderAll();
    toast("Render cancelled.");
  } catch (error) {
    toast(error.message, true);
  }
}

// The jobs shown are the project's own record of what is rendering, wherever it was started.
function syncJobs() {
  const next = new Map();
  for (const job of state.project.pending || []) next.set(job.id, state.jobs.get(job.id) || { ...job, step: 0, max: 0, progress: 0 });
  for (const [id, job] of state.jobs) {
    if (next.has(id)) continue;
    if (state.running === job) state.running = null;
    if (job.preview) URL.revokeObjectURL(job.preview);
  }
  state.jobs = next;
  updateQueue();
}

function connect() {
  const address = new URL(serverURL("/ws?clientId=" + encodeURIComponent(clientId)));
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(address);
  socket.binaryType = "arraybuffer";
  socket.onclose = () => setTimeout(connect, 2000);
  // Anything missed while the connection was down is in the project.
  socket.onopen = () => refreshProject(false).catch(() => {});
  socket.onmessage = (event) => {
    if (typeof event.data === "string") onMessage(JSON.parse(event.data));
    else onBinary(event.data);
  };
}

function onBinary(buffer) {
  const view = new DataView(buffer);
  const kind = view.getUint32(0);
  let start;
  let mime = "image/jpeg";
  if (kind === 1) {
    mime = view.getUint32(4) === 2 ? "image/png" : "image/jpeg";
    start = 8;
  } else if (kind === 4) {
    const length = view.getUint32(4);
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
    mime = meta.image_type || mime;
    start = 8 + length;
  } else {
    return;
  }
  const job = state.running;
  if (!job) return;
  if (job.preview) URL.revokeObjectURL(job.preview);
  job.preview = URL.createObjectURL(new Blob([new Uint8Array(buffer, start)], { type: mime }));
  const still = document.querySelector(".block.rendering .film.still");
  if (still) still.style.backgroundImage = "url(" + job.preview + ")";
  showLive(job);
}

function onMessage({ type, data }) {
  if (type === "h3take_project") {
    if (data.source === "render") void queueUi.refresh();
    if (data.folder !== state.folder || data.client === clientId) return;
    if ((data.revision || 0) > (state.project?.revision || 0)) refreshProject(data.source !== "render").catch(() => {});
    return;
  }
  const job = data?.prompt_id ? state.jobs.get(data.prompt_id) : null;
  if (!job) return;
  if (type === "h3take_preview") {
    job.motion = viewUrl(data.filename, data.subfolder);
    showLive(job);
    const live = document.querySelector(".block.rendering video.livestrip");
    if (!live) renderTimeline();
    else if (live.dataset.url !== job.motion) {
      live.dataset.url = job.motion;
      live.src = job.motion;
      live.play().catch(() => {});
    }
    return;
  }
  if (state.running !== job) {
    state.running = job;
    updateQueue();
    renderTimeline();
    renderInspector();
  }
  if (type === "executing" && data.node) {
    const vosr = job.upscaler === "vosr2" && { "31": "正在加载 VOSR2", "19": "正在放大画面" }[data.node];
    job.node = String(data.node);
    job.stage = vosr || localizedStageForNode(data.node) || job.stage;
    if (!isSteppedNode(data.node)) job.max = 0;
    showFrame();
    refreshMotionLive(job);
  } else if ((type === "progress" && isSteppedNode(data.node)) || type === "h3take_upscale_frame") {
    if (data.node) job.node = String(data.node);
    job.step = data.value;
    job.max = data.max;
    job.stage = type === "h3take_upscale_frame" ? "正在放大画面" : localizedStageForNode(data.node);
    job.progress = data.value / data.max;
    updateQueue();
    const bar = document.querySelector(".block.rendering .bar");
    if (bar) bar.style.width = Math.round(job.progress * 100) + "%";
    const clip = clipOf(job.clip);
    if (clip) {
      const text = clipStatus(clip).text;
      document.querySelectorAll('[data-status="' + clip.id + '"]').forEach((el) => {
        el.textContent = el.classList.contains("status") ? text + ", " + clipSeconds(clip) : text;
      });
    }
    showLive(job);
    refreshMotionLive(job);
  } else if (type === "executed" && ["239", "240", "218"].includes(String(data.node))) {
    // Preprocessing cache just populated (cutout, SAM3 mask, or SDPose keypoints); refresh previews live if viewing Motion tab.
    motionTabState.report = null;
    if (state.tab === "motion") renderMotionTab($("inspBody"), clipOf(job.clip), true);
  } else if (type === "executed" && String(data.node) === "19") {
    job.node = "19";
    job.stage = "Adding the take";
    showFrame();
    refreshMotionLive(job);
  } else if (type === "execution_error") {
    job.reported = true;
    toast("The render of " + (clipOf(job.clip)?.name || "a clip") + " failed: " + (data.exception_message || "see the ComfyUI log"), true);
  }
}

/* Project */

function renderAll() {
  const focus = rememberFocus();
  renderCast();
  renderBin();
  renderInspector();
  renderTimeline();
  showFrame();
  restoreFocus(focus);
  spritesRoom.refresh();
}

// A re-render must not take the caret away from someone typing in the inspector.
function rememberFocus() {
  const el = document.activeElement;
  const root = el?.closest?.("#inspector, #panelDialog");
  if (!root || !el.dataset.key) return null;
  return { root: root.id, key: el.dataset.key, start: el.selectionStart, end: el.selectionEnd };
}

function restoreFocus(focus) {
  if (!focus) return;
  const el = $(focus.root).querySelector('[data-key="' + CSS.escape(focus.key) + '"]');
  if (!el) return;
  state.quiet = true;
  el.focus();
  state.quiet = false;
  try { el.setSelectionRange(focus.start, focus.end); } catch (_) {}
}

async function openProject(folder) {
  await flush();
  if (state.playing) setPlaying(false);
  state.folder = folder;
  trackMix.clear();
  trackDisplay.clear();
  audioTrackMode = null;
  state.project = await api("/project/" + folder);
  await ensureFormatChoices(state.project);
  drawProjectPicker();
  state.edits = state.savedEdits = 0;
  state.clip = null;
  state.item = null;
  state.bin = null;
  setSource(null);
  loadFolded();
  state.playhead = 0;
  state.range = state.sourceRange = null;
  state.lookSelection = null;
  state.styleMarker = null;
  state.expandedTakes.clear();
  undo = [];
  redo = [];
  try { localStorage.setItem("h3take.project", folder); } catch (_) {}
  state.running = null;
  syncJobs();
  renderAll();
  fitTimeline();
  ensureStrips();
}

async function refreshProjects(selected) {
  const { projects, titles, cards, profiles, finals, loras, patches, realism, checkpoints, samplers, schedulers, presets, refmods, encoders, sizes, upscalers, catalog, motion, managed_writer: managedWriter } = await api("/projects");
  state.motion = motion || null;
  state.encoders = encoders || { text_encoders: [], vaes: [], auto: {}, missing: [] };
  state.presets = presets || [];
  state.refmods = {
    installed: Boolean(refmods?.installed),
    files: refmods?.files || [],
    previews: refmods?.previews || {},
  };
  state.checkpoints = checkpoints || [];
  state.samplers = samplers || [];
  state.schedulers = schedulers || [];
  state.profiles = profiles || [];
  const managed = managedWorkflowMode();
  state.managedWriter = managed ? managedWriter || null : null;
  writer.configureManagedWriter?.(state.managedWriter);
  $("writeStoryboard").hidden = !managed;
  $("continueStoryboard").hidden = !managed;
  syncRefmodMenu();
  if (managed && spritesRoom.isOpen()) $("videoMode").click();
  $("spritesMode").disabled = managed;
  $("spritesMode").closest(".workspace-switch").hidden = managed;
  document.querySelector(".test-room-link").hidden = managed;
  $("generate").hidden = managed;
  $("addStyleMarker").hidden = managed;
  state.finals = finals || [];
  state.loras = loras || [];
  state.patches = patches || [];
  state.realism = realism || null;
  state.formatPresets = Object.keys(sizes || {});
  state.sizes = { ...state.sizes, ...sizes };
  state.upscalers = upscalers || [];
  state.catalog = catalog || [];
  state.projects = projects;
  state.titles = titles || {};
  state.cards = cards || {};
  drawProjectPicker();
  return projects;
}

// The project picker. The button in the top bar names the open project and shows a frame of it. Its list has every
// project with a frame, its shape, how many clips are on its timeline, how long it runs and when it last changed,
// the open one first and then the last changed, and narrows as a name is typed.
const projectPick = { shown: [], at: -1 };
const titleOf = (folder) => state.titles?.[folder] || folder.replaceAll("_", " ");

function runningTime(frames) {
  const seconds = Math.round(frames / FPS);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function sinceChange(when) {
  if (!when) return "";
  const gone = Math.max(0, Date.now() / 1000 - when);
  if (gone < 90) return "刚刚";
  if (gone < 3600) return Math.round(gone / 60) + " 分钟前";
  if (gone < 86400) return Math.round(gone / 3600) + " 小时前";
  if (gone < 86400 * 2) return "昨天";
  if (gone < 86400 * 14) return Math.floor(gone / 86400) + " 天前";
  return new Date(when * 1000).toLocaleDateString("zh-CN", { day: "numeric", month: "short", ...(gone > 86400 * 300 ? { year: "numeric" } : {}) });
}

function projectFacts(card) {
  const facts = [card.format || "16:9"];
  if (card.clips) facts.push(card.clips + " 个片段", runningTime(card.frames || 0));
  else facts.push("暂无片段");
  return facts;
}

function projectRow(folder, index) {
  const card = state.cards?.[folder] || {};
  const current = folder === state.folder;
  const row = document.createElement("div");
  row.className = "project-row";
  row.id = "projectRow" + index;
  row.dataset.folder = folder;
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", String(current));
  const shot = document.createElement("span");
  shot.className = "project-shot";
  if (card.picture) {
    const frame = document.createElement("img");
    frame.alt = "";
    frame.loading = "lazy";
    frame.decoding = "async";
    frame.addEventListener("error", () => { frame.remove(); shot.classList.add("empty"); });
    frame.src = viewUrl(card.picture.file, card.picture.subfolder);
    shot.append(frame);
  } else shot.classList.add("empty");
  const text = document.createElement("span");
  text.className = "project-text";
  const title = document.createElement("span");
  title.className = "project-title";
  const name = document.createElement("b");
  name.textContent = titleOf(folder);
  title.append(name);
  if (current) title.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>');
  const facts = document.createElement("span");
  facts.className = "project-facts";
  for (const fact of projectFacts(card)) facts.append(Object.assign(document.createElement("span"), { textContent: fact }));
  if (card.rendering) facts.append(Object.assign(document.createElement("span"), { className: "project-live", textContent: "生成中" }));
  text.append(title, facts);
  const when = Object.assign(document.createElement("span"), { className: "project-when", textContent: sinceChange(card.changed) });
  row.append(shot, text, when);
  row.setAttribute("aria-label", [titleOf(folder), current ? "当前项目" : "", ...projectFacts(card), card.rendering ? "生成中" : "",
    when.textContent ? "更新于" + when.textContent : ""].filter(Boolean).join("，"));
  return row;
}

// Marks one row as the one Enter opens. The field keeps the keyboard, so the row is named to it instead of focused.
function markProject(index, scroll = true) {
  const rows = [...$("projectRows").querySelectorAll(".project-row")];
  projectPick.at = rows.length ? Math.max(0, Math.min(index, rows.length - 1)) : -1;
  rows.forEach((row, i) => row.classList.toggle("active", i === projectPick.at));
  const row = rows[projectPick.at];
  if (row) $("projectFind").setAttribute("aria-activedescendant", row.id);
  else $("projectFind").removeAttribute("aria-activedescendant");
  if (row && scroll) row.scrollIntoView({ block: "nearest" });
}

// `keep` is the folder to leave marked, for a list drawn again under the pointer; otherwise the open project is marked.
function fillProjects(keep = null) {
  const typed = $("projectFind").value.trim().toLowerCase();
  // The open project leads, so the list opens at its top with the ones worked on lately right under it.
  const all = [...(state.projects || [])].sort((a, b) => (b === state.folder) - (a === state.folder)
    || (state.cards?.[b]?.changed || 0) - (state.cards?.[a]?.changed || 0) || titleOf(a).localeCompare(titleOf(b)));
  projectPick.shown = typed ? all.filter((folder) => titleOf(folder).toLowerCase().includes(typed) || folder.toLowerCase().includes(typed)) : all;
  const rows = projectPick.shown.map(projectRow);
  $("projectRows").replaceChildren(...(rows.length ? rows : [Object.assign(document.createElement("p"), { className: "project-none",
    textContent: "没有匹配的项目。" })]));
  $("projectCount").textContent = typed ? "找到 " + projectPick.shown.length + " 个，共 " + all.length + " 个项目" : all.length + " 个项目";
  projectPick.drawn = projectsRead();
  const marked = projectPick.shown.indexOf(keep || (typed ? null : state.folder));
  markProject(Math.max(0, marked), !keep);
}

const projectsRead = () => JSON.stringify([state.folder, state.projects, state.titles, state.cards]);

function drawProjectPicker() {
  const card = state.cards?.[state.folder];
  $("projectName").textContent = state.folder ? titleOf(state.folder) : "";
  $("projectShot").classList.toggle("empty", !card?.picture);
  $("projectShot").style.backgroundImage = card?.picture ? 'url("' + viewUrl(card.picture.file, card.picture.subfolder) + '")' : "";
  // An open list is drawn again only when what it shows changed, so its pictures do not blink.
  if ($("projectList").matches(":popover-open") && projectPick.drawn !== projectsRead()) fillProjects(projectPick.shown[projectPick.at]);
}

function pickProject(folder) {
  $("projectList").hidePopover();
  // The keyboard goes back to the timeline once a project is chosen, so Space plays instead of opening the list again.
  $("project").blur();
  if (folder && folder !== state.folder) openProject(folder);
}
// A list closed without a choice hands the keyboard back to its button. A press on the timeline or the viewer lets
// go of it: the ruler's drag does not move the focus, and Space there should play.
for (const id of ["timeline", "screen"]) $(id)?.addEventListener("pointerdown", () => {
  if (document.activeElement === $("project")) $("project").blur();
}, true);

$("projectList").addEventListener("toggle", (event) => {
  const open = event.newState === "open";
  $("project").setAttribute("aria-expanded", String(open));
  if (!open) return;
  const list = $("projectList");
  const at = $("project").getBoundingClientRect();
  $("projectFind").value = "";
  list.style.maxHeight = Math.max(180, Math.min(640, window.innerHeight - at.bottom - 14)) + "px";
  fillProjects();
  list.style.left = Math.max(8, Math.min(at.left, window.innerWidth - list.offsetWidth - 8)) + "px";
  list.style.top = at.bottom + 6 + "px";
  $("projectFind").focus();
  markProject(projectPick.at);
  // Another tab, or an agent, may have made or changed projects since the list was last read.
  refreshProjects(state.folder).catch(() => {});
});
$("projectFind").addEventListener("input", () => fillProjects());
$("projectFind").addEventListener("keydown", (event) => {
  const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 6, PageUp: -6 }[event.key];
  if (step) {
    event.preventDefault();
    markProject(projectPick.at + step);
  } else if (event.key === "Enter") {
    event.preventDefault();
    if (projectPick.shown[projectPick.at]) pickProject(projectPick.shown[projectPick.at]);
  }
});
$("projectRows").addEventListener("pointermove", (event) => {
  const row = event.target.closest(".project-row");
  const index = row ? projectPick.shown.indexOf(row.dataset.folder) : -1;
  if (index >= 0 && index !== projectPick.at) markProject(index, false);
});
$("projectRows").addEventListener("click", (event) => {
  const row = event.target.closest(".project-row");
  if (row) pickProject(row.dataset.folder);
});

async function createProject(name) {
  const { folder } = await postJson("/projects", { name });
  await refreshProjects(folder);
  await openProject(folder);
}

async function start() {
  try {
    state.loop = localStorage.getItem("h3take.loop") === "on";
    state.soundDisplay = localStorage.getItem("h3take.soundDisplay") === "spectrogram" ? "spectrogram" : "waveform";
  } catch (_) {}
  let remembered = null;
  try { remembered = localStorage.getItem("h3take.project"); } catch (_) {}
  const entry = new URLSearchParams(location.search);
  const requested = entry.get("project");
  const projects = await refreshProjects(requested || remembered);
  if (!projects.length) await createProject("第一个场景");
  else await openProject([requested, remembered, state.managedWriter?.default_example?.project]
    .find((folder) => projects.includes(folder)) || projects[0]);
  if (!managedWorkflowMode() && entry.get("workspace") === "sprites") spritesRoom.openClip(null);
  try {
    state.looks = (await api("/looks")).looks;
    renderInspector();
  } catch (error) { toast(error.message, true); }
  connect();
  firstRun();
}

// Get the models. On a ComfyUI that cannot render yet, the editor opens a panel that names the files the default
// model needs, how large they are and under which license, and downloads them into ComfyUI's models folders with
// one button. The server decides what and where from its own list: the editor sends nothing but go or stop.
const setup = { report: null, timer: 0, was: null };
const canRender = () => managedWorkflowMode() ? Boolean(managedProfile()?.available)
  : state.profiles.some((p) => p.available) && !(state.encoders?.missing || []).length;
const setupJob = () => setup.report?.job || null;
const setupRunning = () => setupJob()?.state === "running";
const FILE_STATES = { waiting: "Waiting", checking: "Checking what is already here", downloading: "Downloading", retrying: "The connection broke. Trying again",
  done: "In place", skipped: "Already there", failed: "Failed", stopped: "Stopped", "not started": "Not started" };

async function loadSetup() {
  try {
    setup.report = await api("/models/setup");
  } catch (_) {
    // A ComfyUI that started before this version has no such route: the panel stays away.
    setup.report = null;
  }
  return setup.report;
}

async function firstRun() {
  if (managedWorkflowMode()) return;
  const report = await loadSetup();
  if (!report) return;
  if (setupRunning()) watchSetup();
  if (new URLSearchParams(location.search).get("embed") !== "ahab" && ((report.missing.length && !canRender()) || setupRunning())) openSetup();
  renderInspector();
}

function openSetup() {
  drawSetup();
  if (!$("setup").open) $("setup").showModal();
  if (setupRunning()) watchSetup();
}

function watchSetup() {
  if (setup.timer) return;
  setup.was = setupJob()?.state || null;
  setup.timer = setInterval(async () => {
    await loadSetup();
    const now = setupJob()?.state || null;
    if ($("setup").open) drawSetup();
    if (now === "running") return;
    clearInterval(setup.timer);
    setup.timer = 0;
    if (setup.was !== "running") return;
    setup.was = now;
    // ComfyUI lists the new files now: the Model menu and the Project tab say what renders.
    await refreshProjects(state.folder);
    renderInspector();
    if (now === "done") toast(setup.report?.ready ? "模型已就绪，可以开始渲染。" : "下载完成。");
    else if (now === "failed") toast("模型下载已停止。原因是 " + (setupJob()?.error || "it failed") + ".", true);
  }, 1000);
}

// What is left to download: the missing files, less what a stopped download already wrote.
const setupLeft = (report) => report.files.filter((f) => report.missing.includes(f.id)).reduce((sum, f) => sum + f.bytes - (f.partial || 0), 0);
const gb = (bytes) => (bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(bytes / 1e6)) + " MB");

function timeLeft(seconds) {
  if (!isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 90) return "under 2 min left";
  if (seconds < 5400) return "about " + Math.round(seconds / 60) + " min left";
  return "about " + (seconds / 3600).toFixed(1) + " h left";
}

function drawSetup() {
  const report = setup.report;
  if (!report) return;
  const job = setupJob();
  const running = job?.state === "running";
  const rows = new Map((job?.files || []).map((row) => [row.id, row]));
  const missing = report.files.filter((f) => report.missing.includes(f.id));
  const lead = $("setupLead");
  if (running) lead.textContent = "正在从 Hugging Face 下载 " + report.profile + " 所需模型。关闭此窗口后下载仍会继续。";
  else if (!report.missing.length) lead.textContent = report.ready ? report.profile + " 的模型已就绪，可以开始渲染。" : "所需文件已下载。";
  else lead.innerHTML = "H3 Editor renders with <b></b>. These files are not in this ComfyUI yet. <b>Download</b> fetches them from Hugging Face, " +
    "puts each one in its folder under ComfyUI's models and checks it against the file published there. A file already in place is left as it is.";
  if (!running && report.missing.length) lead.querySelector("b").textContent = report.profile;
  const list = $("setupFiles");
  list.replaceChildren(...report.files.filter((f) => !f.installed || rows.has(f.id)).map((file) => {
    const row = document.createElement("li");
    const live = rows.get(file.id);
    const name = document.createElement("div");
    name.className = "setup-name";
    const title = document.createElement("b");
    title.textContent = file.title;
    const where = document.createElement("small");
    where.textContent = file.file + " in " + (file.folder_shown || "models/" + file.folder);
    where.title = file.file + " in " + (file.folder_path || "models/" + file.folder);
    const terms = document.createElement("small");
    const link = document.createElement("a");
    link.href = file.license.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = file.license.name;
    terms.append("License: ", link);
    name.append(title, where, terms);
    const size = document.createElement("span");
    size.className = "packer-size";
    size.textContent = gb(file.bytes);
    const say = document.createElement("span");
    say.className = "setup-state";
    if (live) {
      say.textContent = FILE_STATES[live.state] || live.state;
      if (live.state === "downloading" && live.done) say.textContent += ", " + Math.floor((100 * live.done) / live.bytes) + "%";
      if (live.error) say.textContent += ": " + live.error;
      say.classList.toggle("bad", live.state === "failed");
      say.classList.toggle("good", live.state === "done" || live.state === "skipped");
    } else if (file.page) say.textContent = "前往文件页面下载";
    else if (file.partial) say.textContent = gb(file.partial) + " 已下载，可继续";
    else say.textContent = file.for === "final" ? "成片所需" : "渲染所需";
    row.append(name, size, say);
    if (live && live.state !== "waiting" && live.state !== "not started") {
      const bar = document.createElement("div");
      bar.className = "opener-bar";
      const fill = document.createElement("i");
      fill.style.width = Math.floor((100 * live.done) / live.bytes) + "%";
      bar.append(fill);
      row.append(bar);
    }
    return row;
  }));
  // The whole download, in bytes and time.
  const overall = $("setupOverall");
  overall.hidden = !job;
  if (job) {
    const share = job.bytes ? job.done / job.bytes : 0;
    $("setupFill").style.width = Math.floor(share * 100) + "%";
    overall.querySelector(".opener-bar").setAttribute("aria-valuenow", String(Math.floor(share * 100)));
    const words = [gb(job.done) + " of " + gb(job.bytes)];
    if (running && job.rate) words.push(gb(job.rate) + "/s", timeLeft((job.bytes - job.done) / job.rate));
    if (job.state === "stopped") words.push("stopped. What came is kept: Download carries on from there");
    if (job.state === "failed") words.push("stopped by an error");
    $("setupProgress").textContent = words.filter(Boolean).join(", ") + ".";
  }
  // The Realism Slider is on Civitai, which asks for a signed-in account to download.
  const manual = report.files.filter((f) => report.manual.includes(f.id));
  const manualNote = $("setupManual");
  manualNote.hidden = !manual.length;
  manualNote.replaceChildren();
  for (const file of manual) {
    const link = document.createElement("a");
    link.href = file.page;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "its page on Civitai";
    manualNote.append("The " + file.title.split(",")[0] + " is on Civitai, which asks you to sign in to download it: get " + file.file + " from ", link,
      " and put it in " + (file.folder_shown || "models/" + file.folder) + ". Finals render without it until then. ");
  }
  $("setupTerms").textContent = missing.length || running
    ? "Each model comes under its own license, linked beside it, which this pack's license does not change. MiniMax H3 and HyperFlow H3 Flash come under the " +
      "MiniMax H3 Community License Agreement, which limits where they may be used: read it before you download."
    : "";
  const result = $("setupResult");
  result.classList.remove("bad");
  result.textContent = "";
  if (!running && report.short?.length) {
    const short = report.short[0];
    result.textContent = "There is not enough room for them: " + short.folder + " needs " + gb(short.needs) + " and has " + gb(short.free) + " free.";
    result.classList.add("bad");
  } else if (job?.state === "failed" && !running) {
    result.textContent = job.error + ".";
    result.classList.add("bad");
  } else if (job?.state === "done" && report.ready) result.textContent = "下载完成，可以关闭此窗口并渲染镜头。";
  const go = $("setupGo");
  const left = setupLeft(report);
  go.hidden = running;
  go.disabled = !!report.short?.length;
  go.textContent = !missing.length ? "关闭" : job?.state === "stopped" || job?.state === "failed" ? "继续下载 " + gb(left) : "下载 " + gb(left);
  $("setupStop").hidden = !running;
  $("setupClose").textContent = running ? "隐藏" : missing.length ? "稍后再说" : "关闭";
}

$("setupClose").addEventListener("click", () => $("setup").close());
$("setupStop").addEventListener("click", async () => {
  $("setupStop").disabled = true;
  try {
    setup.report = await postJson("/models/setup/cancel", {});
  } catch (error) {
    toast(error.message, true);
  }
  $("setupStop").disabled = false;
  drawSetup();
});
$("setupGo").addEventListener("click", async () => {
  if (!setup.report?.missing.length) return $("setup").close();
  const go = $("setupGo");
  go.disabled = true;
  try {
    setup.report = await postJson("/models/setup/download", {});
    watchSetup();
  } catch (error) {
    $("setupResult").textContent = error.message.charAt(0).toUpperCase() + error.message.slice(1) + ".";
    $("setupResult").classList.add("bad");
  }
  go.disabled = false;
  if (!$("setupResult").classList.contains("bad")) drawSetup();
});

// In the Project tab, under Model: the way back to the panel while the default model is missing files.
function setupButton() {
  const report = setup.report;
  if (!report || (!report.missing.length && !setupRunning())) return [];
  const button = document.createElement("button");
  button.type = "button";
  button.className = "quiet small setup-open";
  button.textContent = setupRunning() ? "正在下载模型" : report.ready ? "下载其余模型 · " + gb(setupLeft(report)) : "下载模型 · " + gb(setupLeft(report));
  button.addEventListener("click", openSetup);
  return [button];
}

// A new project is named in a dialog of the editor's own. The browser's prompt box does not
// open in every place the editor runs, such as an embedded browser.
$("newProject").addEventListener("click", () => {
  const hint = $("creatorHint");
  $("creatorName").value = "";
  formatOptions($("creatorFormat"), "16:9");
  $("creatorRatioField").hidden = true;
  $("creatorRatio").value = "5:4";
  hint.textContent = "项目名也会用作 ComfyUI 输出目录中的文件夹名。生成设置可稍后修改。";
  hint.classList.remove("bad");
  $("creatorGo").disabled = false;
  $("creator").showModal();
  $("creatorName").focus();
});
$("creatorClose").addEventListener("click", () => $("creator").close());
$("creatorFormat").addEventListener("change", () => {
  $("creatorRatioField").hidden = $("creatorFormat").value !== "custom";
});
$("creatorForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const hint = $("creatorHint");
  const name = $("creatorName").value.trim();
  const bad = (text) => {
    hint.textContent = text;
    hint.classList.add("bad");
    $("creatorName").focus();
  };
  if (!/[\p{L}\p{N}]/u.test(name)) return bad("请输入包含字母、数字或中文的名称。");
  const folder = Array.from(name.replace(/[^\p{L}\p{N} _-]/gu, "").trim().replaceAll(" ", "_")).slice(0, 64).join("");
  if ((state.projects || []).some((known) => known.toLowerCase() === folder.toLowerCase())) {
    return bad("已存在名为「" + folder.replaceAll("_", " ") + "」的项目，请换一个名称。");
  }
  $("creatorGo").disabled = true;
  try {
    const choice = $("creatorFormat").value;
    const format = choice === "custom" ? (await fetchSize($("creatorRatio").value)).format : choice;
    await createProject(name);
    if (format !== (state.project.format || "16:9")) {
      state.project.format = format;
      save();
      renderAll();
    }
    $("creator").close();
  } catch (error) {
    bad(error.message);
  }
  $("creatorGo").disabled = false;
});
// A small dialog that asks for a name, or only for a yes. Resolves to the name, to true, or to null when it is closed.
function ask({ title, label = "名称", value = null, note = "", confirm, danger = false }) {
  const dialog = $("asker");
  const input = $("askerInput");
  $("askerTitle").textContent = title;
  $("askerLabel").textContent = label;
  $("askerField").hidden = value === null;
  input.value = value ?? "";
  $("askerNote").textContent = note;
  $("askerNote").classList.remove("bad");
  $("askerGo").textContent = confirm;
  $("askerGo").classList.toggle("danger", danger);
  return new Promise((resolve) => {
    const finish = (answer) => {
      $("askerForm").removeEventListener("submit", submit);
      $("askerClose").removeEventListener("click", cancel);
      dialog.removeEventListener("close", cancel);
      if (dialog.open) dialog.close();
      resolve(answer);
    };
    const cancel = () => finish(null);
    function submit(event) {
      event.preventDefault();
      if (value === null) return finish(true);
      const name = input.value.trim();
      if (/[\p{L}\p{N}]/u.test(name)) return finish(name);
      $("askerNote").textContent = "请输入包含字母、数字或中文的名称。";
      $("askerNote").classList.add("bad");
      input.focus();
    }
    $("askerForm").addEventListener("submit", submit);
    $("askerClose").addEventListener("click", cancel);
    dialog.addEventListener("close", cancel);
    dialog.showModal();
    if (value === null) $("askerGo").focus();
    else {
      input.focus();
      input.select();
    }
  });
}

const projectTitle = () => state.project?.name || (state.folder || "").replaceAll("_", " ");

let storageVisit = 0;
$("storageClose").onclick = () => $("storage").close();
$("projectStorage").addEventListener("click", () => {
  const folder = state.folder;
  if (!folder) return;
  const visit = ++storageVisit;
  const dialog = $("storage"), clear = $("storageClear"), status = $("storageStatus");
  const all = $("storageAll"), unused = $("storageUnused"), refresh = $("storageRefresh");
  const path = "/project/" + encodeURIComponent(folder) + "/storage";
  const title = projectTitle();
  const current = () => dialog.open && visit === storageVisit && folder === state.folder;
  let report = null;
  unused.checked = true;
  $("storageSummary").textContent = title;
  $("storageUnusedSize").textContent = $("storageAllSize").textContent = "…";
  dialog.showModal();

  function updateControls() {
    const scope = all.checked ? "all" : "unused";
    $("storageImpact").hidden = !all.checked;
    clear.textContent = all.checked ? "清除全部潜变量缓存" : "清除闲置文件";
    clear.disabled = !report || report.rendering || !report[scope].files;
    all.disabled = unused.disabled = !report || !report.all.files;
  }

  async function measure(cleanup = false) {
    const scope = all.checked ? "all" : "unused";
    const version = report?.[scope].version;
    report = null;
    updateControls();
    refresh.disabled = true;
    status.classList.remove("bad");
    status.textContent = cleanup ? "正在清理潜变量缓存…" : "正在统计潜变量缓存…";
    try {
      await flush();
      if (!current()) return;
      if (unsaved()) throw new Error("Save the project, then refresh storage.");
      const result = cleanup ? await postJson(path, { scope, version }) : await api(path);
      if (!current()) return;
      report = result;
      const count = result.all.files;
      $("storageSummary").textContent = title + " · " + count + " .hold.safetensors " + (count === 1 ? "file" : "files")
        + " · " + sizeText(result.free_bytes) + " free on disk";
      $("storageUnusedSize").textContent = sizeText(result.unused.bytes);
      $("storageAllSize").textContent = sizeText(result.all.bytes);
      if (cleanup) {
        const removed = result.removed;
        status.textContent = "Cleared " + removed.files + (removed.files === 1 ? " file" : " files") + " (" + sizeText(removed.bytes) + ").";
        if (result.failed) {
          status.textContent += " Could not remove " + result.failed + ". Check file permissions or try again when the files are closed.";
          status.classList.add("bad");
        }
      } else if (result.rendering) {
        status.textContent = "请等当前项目渲染完成后刷新，再清理缓存。";
      } else {
        status.textContent = !count ? "当前项目没有潜变量缓存。"
          : !result.unused.files ? "Every cached file is referenced by this project." : "Clearing the cache keeps your videos and exports.";
      }
    } catch (error) {
      if (!current()) return;
      status.textContent = error.message;
      status.classList.add("bad");
    } finally {
      if (current()) {
        refresh.disabled = false;
        updateControls();
      }
    }
  }
  all.onchange = unused.onchange = updateControls;
  refresh.onclick = () => measure();
  clear.onclick = () => measure(true);
  measure();
});

$("projectRename").addEventListener("click", async () => {
  const name = await ask({ title: "Rename the project", value: projectTitle(), confirm: "Rename",
    note: "Only its name changes. Its folder in ComfyUI's output keeps the name it was made with." });
  if (!name || name === projectTitle()) return;
  try {
    await flush();
    const reply = await postJson("/project/" + state.folder + "/rename", { name, client_id: clientId });
    adopt(reply.project);
    await refreshProjects(state.folder);
    toast("项目已重命名为 " + name);
  } catch (error) {
    toast(error.message, true);
  }
});

$("projectDuplicate").addEventListener("click", async () => {
  const name = await ask({ title: "Duplicate the project", value: projectTitle() + " copy", confirm: "Duplicate",
    note: "The copy gets its own folder, with the clips, takes and pictures. A project with many finals takes a while to copy." });
  if (!name) return;
  try {
    await flush();
    toast("正在复制 " + projectTitle());
    const { folder } = await postJson("/project/" + state.folder + "/duplicate", { name, client_id: clientId });
    await refreshProjects(folder);
    await openProject(folder);
    toast("项目副本已保存为 " + name);
  } catch (error) {
    toast(error.message, true);
  }
});

// Project zips: Download as zip makes one to take the project to another machine, Open a project zip opens one as a
// new project. The zip is made and opened by the server (archive.py); the editor picks the level and shows progress.
const PACK_LEVELS = [
  ["all", "Everything", "Every take, the exports, the pictures and sounds"],
  ["cut", "What the cut uses", "The takes the timeline shows, footage, pictures and sounds"],
  ["text", "No renders", "The shots, the cast and its pictures, sounds and footage. Render the clips again after opening"],
];
function sizeText(bytes) {
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(2) + " GB";
  if (bytes >= 1e6) return (bytes / 1e6).toFixed(1) + " MB";
  if (bytes >= 1e3) return (bytes / 1e3).toFixed(1) + " kB";
  return bytes + " B";
}
const OLD_SERVER = "This ComfyUI started before H3 Editor was updated: restart ComfyUI to use project zips.";

$("projectDownload").addEventListener("click", async () => {
  try {
    await flush();
  } catch (_) {}
  const levels = $("packerLevels");
  const result = $("packerResult");
  $("packerTitle").textContent = "下载项目 · " + projectTitle();
  result.textContent = "正在统计项目大小。";
  result.classList.remove("bad");
  levels.replaceChildren();
  $("packerGo").disabled = true;
  $("packer").showModal();
  let sizes;
  try {
    sizes = (await api("/project/" + encodeURIComponent(state.folder) + "/archive")).levels;
  } catch (error) {
    result.textContent = /404|405|not found|method not allowed/i.test(error.message) ? OLD_SERVER : error.message;
    result.classList.add("bad");
    return;
  }
  let chosen = "cut";
  try { chosen = localStorage.getItem("h3take.packLevel") || "cut"; } catch (_) {}
  const say = (keep) => {
    const outside = sizes[keep]?.outside || 0;
    result.textContent = outside
      ? outside + (outside === 1 ? " file it uses is" : " files it uses are") + " in another project, and the zip cannot carry " + (outside === 1 ? "it." : "them.")
      : keep === "all" ? "Takes left out of the smaller zips can be rendered again: the shots, seeds and settings are in every zip." : "";
  };
  levels.replaceChildren(...PACK_LEVELS.map(([keep, title, about]) => {
    const row = document.createElement("label");
    row.className = "packer-level";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "packLevel";
    input.value = keep;
    input.checked = keep === chosen;
    input.addEventListener("change", () => say(keep));
    const text = document.createElement("span");
    const name = document.createElement("b");
    name.textContent = title;
    const line = document.createElement("small");
    line.textContent = about;
    text.append(name, line);
    const size = document.createElement("span");
    size.className = "packer-size";
    size.textContent = sizeText(sizes[keep]?.bytes || 0);
    row.append(input, text, size);
    return row;
  }));
  say(chosen);
  $("packerGo").disabled = false;
  $("packerGo").onclick = () => {
    const keep = levels.querySelector("input:checked")?.value || "cut";
    try { localStorage.setItem("h3take.packLevel", keep); } catch (_) {}
    // The browser downloads it: the server makes the zip first, so a large project takes a moment to start.
    const link = document.createElement("a");
    link.href = serverURL("/h3take/api/project/" + encodeURIComponent(state.folder) + "/archive?keep=" + keep);
    link.download = "";
    document.body.append(link);
    link.click();
    link.remove();
    $("packer").close();
    toast("Making the zip of " + projectTitle() + ", " + sizeText(sizes[keep]?.bytes || 0) + ". The download starts when it is ready.");
  };
});
$("packerClose").addEventListener("click", () => $("packer").close());

$("projectOpen").addEventListener("click", async () => {
  const file = await pickFile($("zipFile"));
  if (!file) return;
  try {
    await flush();
  } catch (_) {}
  const dialog = $("opener");
  const bar = dialog.querySelector(".opener-bar");
  const fill = $("openerFill");
  const result = $("openerResult");
  const cancel = $("openerCancel");
  $("openerFile").textContent = file.name + ", " + sizeText(file.size);
  bar.classList.remove("working");
  fill.style.width = "0%";
  result.textContent = "正在上传…";
  result.classList.remove("bad");
  cancel.textContent = "取消";
  dialog.showModal();
  const fail = (message) => {
    bar.classList.remove("working");
    result.textContent = message;
    result.classList.add("bad");
    cancel.textContent = "关闭";
    cancel.onclick = () => dialog.close();
  };
  // Sent as the body, as it is: the server writes it to disk as it arrives, whatever its size.
  const request = new XMLHttpRequest();
  request.open("POST", serverURL("/h3take/api/projects/open?client=" + encodeURIComponent(clientId)));
  request.setRequestHeader("Content-Type", "application/zip");
  request.upload.onprogress = (event) => {
    if (!event.lengthComputable) return;
    const share = event.loaded / event.total;
    fill.style.width = Math.round(share * 100) + "%";
    bar.setAttribute("aria-valuenow", String(Math.round(share * 100)));
    result.textContent = "正在上传 · " + sizeText(event.loaded) + " / " + sizeText(event.total);
  };
  request.upload.onload = () => {
    bar.classList.add("working");
    result.textContent = "正在解包项目。";
  };
  request.onerror = () => fail("The upload stopped. Is ComfyUI still running?");
  request.onload = async () => {
    let reply = {};
    try { reply = JSON.parse(request.responseText); } catch (_) {}
    if (request.status !== 200) {
      const said = reply.error ? reply.error.charAt(0).toUpperCase() + reply.error.slice(1) + "." : "";
      return fail(said || (request.status === 404 || request.status === 405 ? OLD_SERVER : "ComfyUI 无法导入 ZIP（" + request.status + ")."));
    }
    dialog.close();
    await refreshProjects(reply.folder);
    await openProject(reply.folder);
    const notes = [];
    if (reply.missing_loras?.length) notes.push("Not on this machine: " + reply.missing_loras.join(", ") + ".");
    if (reply.patches_off?.length) notes.push("Its model patches are switched off: tick the ones you trust in the Project tab to render with them.");
    if (reply.keep === "text") notes.push("It holds no renders: render its clips to see them.");
    toast("Opened " + reply.name + "." + (notes.length ? " " + notes.join(" ") : ""));
  };
  cancel.onclick = () => {
    request.abort();
    dialog.close();
    toast("Stopped opening " + file.name + ". Nothing was added.");
  };
  request.send(file);
});

$("projectDelete").addEventListener("click", async () => {
  const title = projectTitle();
  const sure = await ask({ title: "Delete " + title + "?", confirm: "Delete project", danger: true,
    note: "It moves to the .trash folder inside h3take_projects in ComfyUI's output, with all its renders. Nothing is erased: move the folder back by hand to have it again." });
  if (!sure) return;
  try {
    await flush();
    const { trash } = await api("/project/" + state.folder, { method: "DELETE" });
    const left = await refreshProjects(null);
    if (left.length) await openProject(left[0]);
    else await createProject("第一个场景");
    toast(title + " is in " + trash + ".");
  } catch (error) {
    toast(error.message, true);
  }
});

$("newClip").addEventListener("click", addClip);
$("writeStoryboard").addEventListener("click", () => openWriteShots());
$("continueStoryboard").addEventListener("click", () => openWriteShots(true));
$("addEffect").addEventListener("click", addEffect);
$("addStyleMarker").addEventListener("click", () => addStyleMarker());
$("addCast").addEventListener("click", addCastMember);
$("addVoice").addEventListener("click", addVoiceMember);
$("addFromCatalog").addEventListener("click", () => {
  $("castMenu").hidePopover?.();
  openCatalog();
});
$("addRefmod").addEventListener("click", () => {
  $("castMenu").hidePopover?.();
  openRefmodPicker();
});
$("importClip").addEventListener("click", importFootage);
$("newBin").addEventListener("click", addBin);

// Clips drag onto a bin to file them there, or onto the loose list to take them out of their bin.
// Dropping external video or image files onto Clips (or a bin) imports them directly without placing on the timeline.
const clipList = $("clips");
clipList.addEventListener("dragover", (event) => {
  const clip = clipOf(draggedClip);
  if (clip) {
    const target = dropBin(event);
    if ((binOf(clip.bin)?.id || null) === target) {
      showDrop(undefined);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    showDrop(target);
    return;
  }
  if (!isFileDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  clipList.classList.add("drop-file");
  showDrop(dropBin(event));
});
clipList.addEventListener("dragleave", (event) => {
  if (!clipList.contains(event.relatedTarget)) {
    clipList.classList.remove("drop-file");
    showDrop(undefined);
  }
});
clipList.addEventListener("drop", (event) => {
  const clip = clipOf(draggedClip);
  const target = dropBin(event);
  clipList.classList.remove("drop-file");
  showDrop(undefined);
  if (clip) {
    event.preventDefault();
    fileClip(clip, target);
    return;
  }
  if (!isFileDrag(event)) return;
  event.preventDefault();
  event.stopPropagation();
  void importFootageFiles([...(event.dataTransfer?.files || [])], { place: false, bin: target });
});

// Dropping images onto the Cast list adds them as cast members.
const castList = $("cast");
if (castList) {
  castList.addEventListener("dragover", (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    castList.classList.add("drop-hot");
  });
  castList.addEventListener("dragleave", (event) => {
    if (!castList.contains(event.relatedTarget)) castList.classList.remove("drop-hot");
  });
  castList.addEventListener("drop", (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    castList.classList.remove("drop-hot");
    void addCastFiles([...(event.dataTransfer?.files || [])]);
  });
}
$("close").addEventListener("click", async () => {
  const report = await window.h3EditorPrepareClose?.();
  if (report?.ok === false) toast(report.message, true);
  else window.parent.postMessage("h3-editor-close", location.origin);
});
let batchRendering = false;
async function renderTimelineClips(quality) {
  if (batchRendering) return;
  const folder = state.folder;
  const waiting = sorted().map((i) => clipOf(i.clip)).filter((c, i, all) => c && c.kind !== "footage" && all.indexOf(c) === i
    && (quality === "draft" ? !c.takes.length : activeTake(c)?.quality !== "final"));
  if (!waiting.length) return toast(quality === "draft" ? "时间线上的镜头都已渲染。" : "时间线上已生成的镜头都在显示成片。");
  const eligible = managedWorkflowMode() ? waiting.filter((clip) => !managedRenderBlock(clip)) : waiting;
  if (!eligible.length) return toast("待生成镜头暂不可用，请检查工作流和镜头设置。", true);
  const ready = eligible.filter((c) => (c.action.trim() || c.motion) && !jobFor(c.id));
  const blank = eligible.filter((c) => !c.action.trim() && !c.motion);
  batchRendering = true;
  try {
    if (ready.length) {
      try {
        await flush();
        if (folder !== state.folder) return;
        // One batch, so the server can run the clips that share a model one after another.
        const ops = ready.map((c) => ({ op: "render", clip: c.id, quality, client_id: clientId }));
        await postJson("/project/" + folder + "/ops", { ops });
        const project = await api("/project/" + folder);
        if (folder === state.folder && !unsaved()) adopt(project);
      } catch (error) {
        if (folder !== state.folder) return;
        // Refresh first: part of a batch may already be queued. Never queue those clips twice.
        try {
          const project = await api("/project/" + folder);
          if (folder !== state.folder || unsaved()) return;
          adopt(project);
        } catch (_) { return toast(error.message, true); }
        for (const clip of ready) {
          if (folder !== state.folder) return;
          const fresh = clipOf(clip.id);
          if (fresh && !jobFor(fresh.id)) await renderClip(fresh, quality);
        }
      }
    } else if (!blank.length) toast("这些镜头已在排队或渲染中。");
    if (blank.length) {
      toast((blank.length === 1 ? blank[0].name + " has" : blank.length + " clips have") + " nothing in What happens yet, so " + (blank.length === 1 ? "it was" : "they were") + " left out.", true);
    }
  } finally { batchRendering = false; }
}

let batchCancelling = false;
async function cancelRenders(quality = null) {
  if (batchCancelling) return;
  const folder = state.folder;
  batchCancelling = true;
  try {
    await flush();
    if (folder !== state.folder) return;
    const result = await postJson("/project/" + folder + "/cancel", { all: true, quality, client_id: clientId });
    if (!result.cancelled.length) return toast("没有可取消的渲染任务。");
    if (folder === state.folder) for (const id of result.cancelled) {
      const job = state.jobs.get(id);
      if (job) job.reported = true;
    }
    toast("Cancelled " + result.cancelled.length + (quality ? " final" : " render") + (result.cancelled.length === 1 ? "." : "s."));
  } catch (error) { toast(error.message, true); }
  finally {
    batchCancelling = false;
    if (folder === state.folder) {
      try {
        const project = await api("/project/" + folder);
        if (folder === state.folder && !unsaved()) adopt(project);
      } catch (_) {}
    }
  }
}

$("renderAll").addEventListener("click", () => renderTimelineClips("draft"));
$("renderFinals").addEventListener("click", () => renderTimelineClips("final"));
$("cancelRenders").addEventListener("click", () => cancelRenders());
$("cancelFinals").addEventListener("click", () => cancelRenders("final"));
// Export joins the timeline into one video file. The dialog says what will be in it first.
const megabytes = (bytes) => (bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + " GB" : Math.max(0.1, bytes / 1e6).toFixed(1) + " MB");

async function openExporter() {
  const dialog = $("exporter");
  const result = $("exporterResult");
  const go = $("exporterGo");
  clearTimeout(saveTimer);
  await flush();
  let plan, markedPlan;
  const range = boundedRange(state.range, sceneEnd());
  const span = range && { from: range.a, to: range.b };
  try {
    const endpoint = "/project/" + state.folder + "/export";
    [plan, markedPlan] = await Promise.all([postJson(endpoint, { plan: true }).then((r) => r.plan),
      span && postJson(endpoint, { plan: true, range: span }).then((r) => r.plan)]);
  } catch (error) {
    toast(error.message, true);
    return;
  }
  if (!plan.clips) {
    toast("时间线上没有可导出的已渲染片段。", true);
    return;
  }
  const full = [plan.width, plan.height];
  const even = (side, scale) => Math.max(2, 2 * Math.round((side * scale) / 2));
  $("exporterScale").replaceChildren(...[[1, "原始尺寸"], [0.75, "75%"], [0.5, "50%"]].map(([scale, label]) => {
    const option = document.createElement("option");
    option.value = String(scale);
    option.textContent = label + " · " + even(full[0], scale) + " × " + even(full[1], scale);
    return option;
  }));
  const scope = $("exporterSpan");
  $("exporterSpanRow").hidden = !span;
  scope.value = span ? "range" : "all";
  if (span) scope.options[1].textContent = "已标记区间 " + timecode(span.from) + " – " + timecode(span.to - 1);
  scope.onchange = () => {
    const current = scope.value === "range" ? markedPlan : plan;
    const notes = [];
    if (current.drafts) notes.push(current.drafts + " 个片段仍是草稿。");
    if (current.missing) notes.push(current.missing + " 个片段尚未生成画面。");
    if (current.gaps) notes.push("画面中有 " + current.gaps + " 处空隙。");
    if (current.effects_stale) notes.push("底层画面已变更，部分视效仍使用变更前的画面。");
    $("exporterSummary").textContent = timecode(current.frames) + "（" + current.seconds + " 秒） · " + current.clips + " 个片段 · 带声音的 MP4";
    $("exporterNotes").replaceChildren(...notes.map((text) => {
      const li = document.createElement("li");
      li.textContent = text;
      return li;
    }));
  };
  scope.onchange();
  scope.dataset.range = JSON.stringify(span);
  $("exporterName").value = state.folder;
  try { $("exporterDownload").checked = localStorage.getItem("h3take.export.download") !== "no"; } catch (_) {}
  result.textContent = "保存到 ComfyUI 输出目录下的 h3take_projects/" + state.folder + "/exports。";
  result.classList.remove("bad");
  $("exporterLink").hidden = true;
  go.disabled = false;
  go.textContent = "导出";
  dialog.showModal();
}

async function runExport() {
  const go = $("exporterGo");
  const result = $("exporterResult");
  const link = $("exporterLink");
  const download = $("exporterDownload").checked;
  try { localStorage.setItem("h3take.export.download", download ? "yes" : "no"); } catch (_) {}
  go.disabled = true;
  go.textContent = "正在导出";
  link.hidden = true;
  result.classList.remove("bad");
  result.textContent = "正在合并片段。较长的视频可能需要一两分钟。";
  try {
    const made = await postJson("/project/" + state.folder + "/export", {
      scale: Number($("exporterScale").value), quality: $("exporterQuality").value, name: $("exporterName").value.trim(),
      ...($("exporterSpan").value === "range" ? { range: JSON.parse($("exporterSpan").dataset.range) } : {}),
    });
    link.href = viewUrl(made.filename, made.subfolder);
    link.setAttribute("download", made.filename);
    link.hidden = false;
    link.textContent = download ? "重新下载" : "下载";
    result.textContent = "已保存 " + made.filename + "（" + megabytes(made.bytes) + "）到 ComfyUI 输出目录下的 " + made.subfolder + "。";
    if (download) link.click();
  } catch (error) {
    result.classList.add("bad");
    result.textContent = error.message;
  }
  go.disabled = false;
  go.textContent = "重新导出";
}

$("export").addEventListener("click", openExporter);
$("exporterGo").addEventListener("click", runExport);
$("exporterClose").addEventListener("click", () => $("exporter").close());
$("modelsClose").addEventListener("click", () => $("models").close());

// Keep a single set of inputs, including their current value and selection, as the viewer resizes.
function bindViewerTools() {
  const viewer = $("viewer"), more = $("viewerMore"), panel = $("viewerToolsPopover");
  const tools = $("viewerTools"), playback = $("viewerPlayback"), start = $("toStart");
  function place() {
    if (!panel.matches(":popover-open")) return;
    const at = more.getBoundingClientRect();
    const above = at.top - 14, below = window.innerHeight - at.bottom - 14;
    const opensUp = panel.scrollHeight + 2 <= above || above >= below;
    panel.style.maxHeight = Math.max(0, opensUp ? above : below) + "px";
    panel.style.top = (opensUp ? at.top - panel.offsetHeight - 6 : at.bottom + 6) + "px";
    panel.style.left = Math.max(8, Math.min(at.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 8)) + "px";
  }
  function arrange() {
    if (!viewer.clientWidth) {
      if (panel.matches(":popover-open")) panel.hidePopover();
      return;
    }
    const compact = more.offsetWidth > 0;
    const dock = compact ? panel : $("viewerToolsDock");
    // Leave room for full-size touch targets at the smallest pane widths.
    const startGroup = compact && viewer.clientWidth < 370 ? tools : playback;
    if (tools.parentElement !== dock || start.parentElement !== startGroup) {
      const focus = document.activeElement;
      const hadFocus = tools.contains(focus) || focus === start || focus === more;
      if (!compact && panel.matches(":popover-open")) panel.hidePopover();
      if (tools.parentElement !== dock) dock.append(tools);
      if (start.parentElement !== startGroup) startGroup.prepend(start);
      if (hadFocus) {
        const fallback = compact ? more : $("play");
        (focus.offsetWidth ? focus : fallback).focus({ preventScroll: true });
      }
    }
    place();
  }
  panel.addEventListener("toggle", event => {
    const open = event.newState === "open";
    more.setAttribute("aria-expanded", String(open));
    if (open) {
      place();
      if (more.matches(":focus-visible")) panel.querySelector("button:not(:disabled, [hidden])").focus({ preventScroll: true });
    }
  });
  panel.addEventListener("click", event => {
    if (event.target.closest("#addNote, #toStart")) panel.hidePopover();
  }, true);
  arrange();
  const observer = new ResizeObserver(arrange);
  observer.observe(viewer);
  observer.observe(panel);
}

bindViewerTools();
$("play").addEventListener("click", () => setPlaying(!state.playing));
$("loop").addEventListener("click", () => setLoop(!state.loop));
$("markIn").addEventListener("click", markIn);
$("markOut").addEventListener("click", markOut);
$("clearRange").addEventListener("click", () => {
  const focused = document.activeElement === $("clearRange");
  setRange(null, null);
  if (focused) $("markIn").focus({ preventScroll: true });
});
soundTrackHead($("pictureSoundHead"), 0);
$("shortcuts").addEventListener("click", () => $("keys").showModal());
$("keysClose").addEventListener("click", () => $("keys").close());
bindSplitter();
bindSideSplitters();
const workspace = document.querySelector(".work");
const workspacePanels = workspace.querySelectorAll(".workspace-panels button");
function showWorkspacePanel(name) {
  workspace.dataset.panel = name;
  for (const panel of workspacePanels) panel.setAttribute("aria-pressed", String(panel.dataset.panel === name));
}
for (const button of workspacePanels) {
  button.addEventListener("click", () => showWorkspacePanel(button.dataset.panel));
}
$("skipTimeline").addEventListener("click", () => {
  const item = $("laneV").querySelector(".block.on") || $("laneV").querySelector(".block[data-item]");
  (item || $("timeline")).focus();
});
$("toStart").addEventListener("click", () => seek(0));
$("back").addEventListener("click", () => seek(here() - 1));
$("forward").addEventListener("click", () => seek(here() + 1));
$("toTimeline").addEventListener("click", () => {
  setSource(null);
  showFrame();
});
$("split").addEventListener("click", splitAtPlayhead);
$("extendBack").addEventListener("click", () => addLinked("extend_before"));
$("editWithPrompt").addEventListener("click", () => openPromptEdit(clipOf(state.clip)));
$("motionTransfer").addEventListener("click", () => openMotionTransfer(clipOf(state.clip)));
$("extendForward").addEventListener("click", () => addLinked("extend_after"));
$("bridge").addEventListener("click", () => addLinked("bridge"));
$("bridgeHold").addEventListener("click", () => addLinked("bridge", "hold"));
$("merge").addEventListener("click", mergeWithNext);
$("ripple").addEventListener("click", rippleDelete);
$("closeGap").addEventListener("click", closeGap);
$("fit").addEventListener("click", fitTimeline);
$("addSound").addEventListener("click", addSound);
// A click on an empty part of a sound lane selects nothing.
// The keyboard belongs to the timeline once it is touched. A menu keeps the focus after a choice is made in it, and
// the ruler's drag does not take it (it prevents the default, so no text gets selected), so Space would open the
// menu again, or type into a field, where it should play. A press on the timeline or the viewer lets go of a field.
function releaseField() {
  const held = document.activeElement;
  if (held && /INPUT|TEXTAREA|SELECT/.test(held.tagName)) held.blur();
}
for (const id of ["timeline", "screen"]) $(id)?.addEventListener("pointerdown", releaseField, true);
// A menu that was just used with the mouse hands the keyboard back at once.
window.addEventListener("change", (event) => {
  if (event.target.tagName === "SELECT" && !event.target.matches(":focus-visible")) event.target.blur();
});

$("tlContent").addEventListener("pointerdown", (event) => {
  if (event.target.classList.contains("extra") && event.target.classList.contains("lane")) selectClip(null);
});
// A menu opens under its button, or over it when the window is short, and closes once something is chosen.
for (const [button, id] of [["generate", "generateMenu"], ["castAdd", "castMenu"], ["projectMore", "projectMenu"], ["renderMenuButton", "renderMenu"]]) {
  const menu = $(id);
  menu.addEventListener("toggle", (event) => {
    if (event.newState !== "open") return;
    const at = $(button).getBoundingClientRect();
    const below = at.bottom + 6 + menu.offsetHeight <= window.innerHeight;
    menu.style.left = Math.max(8, Math.min(at.left, window.innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = (below ? at.bottom + 6 : at.top - 6 - menu.offsetHeight) + "px";
  });
  menu.addEventListener("click", (event) => {
    if (event.target.closest("button")) menu.hidePopover();
  });
}
// The checks open under their chip, lined up with its right edge, and list what is found as it is.
$("checksPanel").addEventListener("toggle", (event) => {
  if (event.newState !== "open") return;
  const panel = $("checksPanel");
  panel.style.left = "0px";
  panel.style.top = "0px";
  renderChecks();
  const at = $("checks").getBoundingClientRect();
  panel.style.left = Math.max(8, Math.min(at.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 8)) + "px";
  panel.style.top = at.bottom + 6 + "px";
});
$("remove").addEventListener("click", removeSelected);
$("zoom").addEventListener("input", (event) => setZoom(Number(event.target.value)));
$("tlScroll").addEventListener("wheel", (event) => {
  if (!event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  const anchor = event.clientX - $("tlScroll").getBoundingClientRect().left;
  setZoom(state.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15), anchor);
}, { passive: false });

$("ruler").addEventListener("pointerdown", (event) => {
  // A drag along the ruler moves the playhead. It must not start a text selection across the page.
  event.preventDefault();
  const frameAt = (ev) => (ev.clientX - $("ruler").getBoundingClientRect().left) / state.zoom;
  setSource(null);
  seek(frameAt(event));
  // With Shift held, the drag also marks a range, from where it started to where it is.
  const from = event.shiftKey ? frameAt(event) : null;
  const move = (ev) => {
    seek(frameAt(ev));
    if (from !== null) setRange(from, frameAt(ev));
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
});

const lane = $("laneV");
$("comparePosition").addEventListener("input", event => {
  $("compareWipe").style.setProperty("--wipe", event.target.value + "%");
});
$("comparePosition").addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeComparison();
  }
});
$("compareParams").addEventListener("click", () => {
  const clip = clipOf(state.comparison?.clip);
  const pair = comparisonTakes(clip);
  if (clip && pair) openTakeDetails(clip, pair.a, pair.b);
});
$("compareClose").addEventListener("click", closeComparison);

// Viewer zoom, pan, and fullscreen (expressed in true native pixel % when video size is known)
const viewerZoom = { scale: 1, x: 0, y: 0, nativeSteps: [0.5, 1, 1.25, 1.5, 2, 3, 4] };
function viewerFitRatio() {
  const screen = $("screen");
  if (!screen) return 1;
  const rect = screen.getBoundingClientRect();
  if (!rect.width || !rect.height) return 1;
  const media = screen.querySelector("video.show") || (!($("preview")?.hidden) ? $("preview") : null);
  const nw = media?.videoWidth || media?.naturalWidth || 0;
  const nh = media?.videoHeight || media?.naturalHeight || 0;
  if (!nw || !nh) return 1;
  return Math.min(rect.width / nw, rect.height / nh);
}
function viewerMaxScale() {
  const fit = viewerFitRatio();
  return Math.max(6, 4 / Math.max(0.05, fit));
}
function applyViewerZoom() {
  const screen = $("screen"), stage = $("screenStage");
  if (!screen || !stage) return;
  const rect = screen.getBoundingClientRect();
  const s = viewerZoom.scale;
  const maxScale = viewerMaxScale();
  if (s <= 1.001) {
    viewerZoom.scale = 1;
    viewerZoom.x = 0;
    viewerZoom.y = 0;
  } else {
    viewerZoom.scale = Math.min(maxScale, s);
    const maxX = Math.max(0, (rect.width * (viewerZoom.scale - 1)) / 2);
    const maxY = Math.max(0, (rect.height * (viewerZoom.scale - 1)) / 2);
    viewerZoom.x = Math.max(-maxX, Math.min(maxX, viewerZoom.x));
    viewerZoom.y = Math.max(-maxY, Math.min(maxY, viewerZoom.y));
  }
  stage.style.transform = viewerZoom.scale > 1
    ? `translate(${viewerZoom.x.toFixed(1)}px, ${viewerZoom.y.toFixed(1)}px) scale(${viewerZoom.scale.toFixed(4)})`
    : "";
  screen.classList.toggle("is-zoomed", viewerZoom.scale > 1);
  const fit = viewerFitRatio();
  const nativePct = Math.round(viewerZoom.scale * fit * 100);
  const reset = $("viewerZoomReset");
  if (reset) {
    reset.textContent = viewerZoom.scale > 1 ? nativePct + "%" : "适应窗口";
    reset.title = viewerZoom.scale > 1
      ? `${nativePct}% native · click to reset to Fit`
      : `Fit (${Math.round(fit * 100)}% native) · click for 100% (1:1)`;
  }
  if ($("viewerZoomOut")) $("viewerZoomOut").disabled = viewerZoom.scale <= 1;
  if ($("viewerZoomIn")) $("viewerZoomIn").disabled = viewerZoom.scale >= maxScale - 0.01;
}
function setViewerZoom(nextScale, clientX = null, clientY = null) {
  const screen = $("screen");
  const clamped = Math.max(1, Math.min(viewerMaxScale(), nextScale));
  const prev = viewerZoom.scale;
  if (clamped <= 1.001) {
    viewerZoom.scale = 1;
    viewerZoom.x = 0;
    viewerZoom.y = 0;
  } else if (screen && clientX !== null && clientY !== null && prev > 0) {
    const rect = screen.getBoundingClientRect();
    const ox = clientX - (rect.left + rect.width / 2);
    const oy = clientY - (rect.top + rect.height / 2);
    const ratio = clamped / prev;
    viewerZoom.x = ox - (ox - viewerZoom.x) * ratio;
    viewerZoom.y = oy - (oy - viewerZoom.y) * ratio;
    viewerZoom.scale = clamped;
  } else {
    const ratio = clamped / (prev || 1);
    viewerZoom.x *= ratio;
    viewerZoom.y *= ratio;
    viewerZoom.scale = clamped;
  }
  applyViewerZoom();
}
function stepViewerZoom(dir) {
  const fit = viewerFitRatio();
  const curNative = viewerZoom.scale * fit;
  const maxScale = viewerMaxScale();
  if (dir > 0) {
    const nextNative = viewerZoom.nativeSteps.find((v) => v > curNative + 0.04);
    setViewerZoom(nextNative ? nextNative / fit : maxScale);
  } else {
    const prevNative = [...viewerZoom.nativeSteps].reverse().find((v) => v < curNative - 0.04 && v > fit + 0.02);
    setViewerZoom(prevNative ? prevNative / fit : 1);
  }
}
function toggleViewerOneToOne(clientX = null, clientY = null) {
  if (viewerZoom.scale > 1.05) {
    setViewerZoom(1);
    return;
  }
  const fit = viewerFitRatio();
  // Jump to true 100% (1:1 pixels) when Fit is smaller than native; otherwise 200%.
  setViewerZoom(fit < 0.95 ? 1 / fit : 2, clientX, clientY);
}
$("viewerZoomIn").addEventListener("click", () => stepViewerZoom(1));
$("viewerZoomOut").addEventListener("click", () => stepViewerZoom(-1));
$("viewerZoomReset").addEventListener("click", () => toggleViewerOneToOne());
$("viewerFullscreen").addEventListener("click", () => {
  const viewer = $("viewer");
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else viewer?.requestFullscreen?.().catch(() => {});
});
document.addEventListener("fullscreenchange", () => {
  const on = document.fullscreenElement === $("viewer");
  $("viewerFullscreen")?.setAttribute("aria-pressed", String(on));
  applyViewerZoom();
});
window.addEventListener("resize", applyViewerZoom);
$("videoA").addEventListener("loadedmetadata", applyViewerZoom);
$("videoB").addEventListener("loadedmetadata", applyViewerZoom);
$("screen").addEventListener("wheel", (event) => {
  if (event.target.closest("#noteBox")) return;
  event.preventDefault();
  const factor = event.ctrlKey ? Math.exp(-event.deltaY * 0.01) : (event.deltaY < 0 ? 1.18 : 1 / 1.18);
  setViewerZoom(viewerZoom.scale * factor, event.clientX, event.clientY);
}, { passive: false });
$("screen").addEventListener("dblclick", (event) => {
  if (noting.active || event.target.closest("button, input, textarea, #viewerZoom, #compareBar, #sourceTag, #noteBox, #noteTag")) return;
  toggleViewerOneToOne(event.clientX, event.clientY);
});
{
  let pan = null;
  const screen = $("screen");
  screen.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || viewerZoom.scale <= 1 || noting.active) return;
    if (event.target.closest("button, input, textarea, #viewerZoom, #compareBar, #sourceTag, #noteBox, #noteTag")) return;
    pan = { id: event.pointerId, sx: event.clientX, sy: event.clientY, ox: viewerZoom.x, oy: viewerZoom.y };
    screen.classList.add("is-panning");
    screen.setPointerCapture?.(event.pointerId);
  });
  screen.addEventListener("pointermove", (event) => {
    if (!pan || event.pointerId !== pan.id) return;
    viewerZoom.x = pan.ox + (event.clientX - pan.sx);
    viewerZoom.y = pan.oy + (event.clientY - pan.sy);
    applyViewerZoom();
  });
  const endPan = (event) => {
    if (!pan || event.pointerId !== pan.id) return;
    pan = null;
    screen.classList.remove("is-panning");
  };
  screen.addEventListener("pointerup", endPan);
  screen.addEventListener("pointercancel", endPan);
}
applyViewerZoom();
$("compareVideo").addEventListener("seeked", () => {
  if (state.comparison && !state.playing) syncComparison(state.sourceFrame / FPS + STILL);
});
$("compareVideo").addEventListener("error", () => {
  if (!state.comparison) return;
  closeComparison();
  toast("无法加载用于对比的版本 B。", true);
});
const viewerScreen = $("screen");
viewerScreen.addEventListener("dragover", event => {
  if (!event.dataTransfer.types.includes(TAKE_DRAG)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  viewerScreen.classList.add("compare-drop");
});
viewerScreen.addEventListener("dragleave", event => {
  if (!viewerScreen.contains(event.relatedTarget)) viewerScreen.classList.remove("compare-drop");
});
viewerScreen.addEventListener("drop", event => {
  viewerScreen.classList.remove("compare-drop");
  const value = event.dataTransfer.getData(TAKE_DRAG);
  if (!value) return;
  event.preventDefault();
  const [clipId, takeId] = value.split(":");
  const clip = clipOf(clipId);
  const take = clip?.takes.find(row => row.id === takeId);
  const pair = comparisonTakes(clip);
  if (take && take !== (pair?.a || activeTake(clip)) && take !== pair?.b) toggleComparison(clip, take);
});
const tlContent = $("tlContent");
const dropLine = $("dropLine");
const dropLineTime = $("dropLineTime");

function timelineDropFrame(event) {
  const rect = lane.getBoundingClientRect();
  const frame = Math.max(0, Math.round((event.clientX - rect.left) / state.zoom));
  return snap(frame, snapPoints(null));
}

function showTimelineDrop(start) {
  lane.classList.add("drop");
  if (!dropLine) return;
  dropLine.hidden = false;
  dropLine.style.left = px(start) + "px";
  if (dropLineTime) dropLineTime.textContent = timecode(start);
}

function clearTimelineDrop() {
  lane.classList.remove("drop");
  if (dropLine) dropLine.hidden = true;
}

tlContent.addEventListener("dragover", (event) => {
  const types = [...(event.dataTransfer?.types || [])];
  const internal = types.includes(TAKE_DRAG) || types.includes("text/h3clip");
  const files = isFileDrag(event);
  if (!internal && !files) return;
  if (internal && !event.target.closest("#laneV")) {
    clearTimelineDrop();
    return;
  }
  event.preventDefault();
  event.dataTransfer.dropEffect = (files || types.includes(TAKE_DRAG)) ? "copy" : "move";
  showTimelineDrop(timelineDropFrame(event));
});
tlContent.addEventListener("dragleave", (event) => {
  if (!tlContent.contains(event.relatedTarget)) clearTimelineDrop();
});
tlContent.addEventListener("drop", (event) => {
  const types = [...(event.dataTransfer?.types || [])];
  const internal = types.includes(TAKE_DRAG) || types.includes("text/h3clip");
  const files = isFileDrag(event);
  if (!internal && !files) return;
  event.preventDefault();
  event.stopPropagation();
  const start = timelineDropFrame(event);
  clearTimelineDrop();
  if (files) {
    const dropped = [...(event.dataTransfer?.files || [])];
    const footage = dropped.filter(isFootageFile);
    const audio = dropped.filter((f) => !isFootageFile(f) && isAudioFile(f));
    if (footage.length) void importFootageFiles(footage, { place: true, start });
    if (audio.length) void addSoundFiles(audio, start);
    if (!footage.length && !audio.length) {
      toast("请把视频（MP4、MOV、WebM、MKV）、图片（PNG、JPEG、WebP）或音频拖到时间线上。", true);
    }
    return;
  }
  const take = event.dataTransfer.getData(TAKE_DRAG);
  if (take) {
    const [clipId, takeId] = take.split(":");
    placeTakeAsClip(clipOf(clipId), takeId, start);
    return;
  }
  const clip = clipOf(event.dataTransfer.getData("text/h3clip"));
  if (!clip) return;
  checkpoint();
  placeOnTimeline(clip, start);
  save();
  renderTimeline();
});

// Prevent accidental full-window navigation if a dropped file lands just outside a drop zone.
window.addEventListener("dragover", (event) => {
  if (isFileDrag(event)) event.preventDefault();
});
window.addEventListener("drop", (event) => {
  if (isFileDrag(event)) event.preventDefault();
});
$("laneV").addEventListener("pointerdown", (event) => {
  if (event.target !== lane && !event.target.classList.contains("gapmark")) return;
  const frame = (event.clientX - lane.getBoundingClientRect().left) / state.zoom;
  selectClip(null);
  state.gap = gapAt(frame);
  renderTimeline();
});

window.addEventListener("keydown", (event) => {
  if (event.defaultPrevented) return;
  if (spritesRoom.isOpen()) return;
  if (event.key === "Escape" && noting.active) {
    if (document.querySelector("dialog[open], [popover]:popover-open")) return;
    closeNote();
    drawNotes();
    return;
  }
  if (/INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
  if (document.querySelector("dialog[open], [popover]:popover-open")) return;
  if (event.code === "Space" && event.target.matches("button:focus-visible, summary:focus-visible, a:focus-visible")) return;
  const tab = event.target.closest?.("#inspTabs .insp-tab");
  if (tab && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    // In the inspector's tabs the arrows move between tabs, as tabs do everywhere.
    event.preventDefault();
    const next = event.key === "ArrowLeft" ? tab.previousElementSibling : tab.nextElementSibling;
    if (next) showTab(next.dataset.tab);
    return;
  }
  if (event.key === "Escape") {
    if (state.comparison) {
      closeComparison();
      return;
    }
    if (state.clip || state.item || state.person || state.bin || state.gap || state.sound || state.effect) selectClip(null);
    else if (currentRange()) setRange(null, null);
  } else if (event.code === "Space") {
    event.preventDefault();
    setPlaying(!state.playing);
  } else if (event.key === "?") $("keys").showModal();
  else if (event.key.toLowerCase() === "k" && !event.ctrlKey && !event.metaKey) setPlaying(false);
  else if (event.key.toLowerCase() === "l" && !event.ctrlKey && !event.metaKey) {
    if (!state.playing) setPlaying(true);
  } else if (event.key.toLowerCase() === "j" && !event.ctrlKey && !event.metaKey) seek(here() - FPS);
  else if (event.key === "ArrowLeft") seek(here() - (event.shiftKey ? FPS : 1));
  else if (event.key === "ArrowRight") seek(here() + (event.shiftKey ? FPS : 1));
  else if (event.key === "ArrowUp") {
    event.preventDefault();
    jumpEdit(-1);
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    jumpEdit(1);
  } else if (event.key === "Home") seek(0);
  else if (event.key === "End") seek(viewEnd());
  else if (event.key === ",") slipSelected(event.shiftKey ? -12 : -1);
  else if (event.key === "." ) slipSelected(event.shiftKey ? 12 : 1);
  else if (event.key === "<") slipSelected(-12);
  else if (event.key === ">") slipSelected(12);
  else if (event.key.toLowerCase() === "i" && !event.ctrlKey && !event.metaKey && !event.altKey) markIn();
  else if (event.key.toLowerCase() === "o" && !event.ctrlKey && !event.metaKey && !event.altKey) markOut();
  else if (event.key === "[") cycleTake(-1);
  else if (event.key === "]") cycleTake(1);
  else if (event.key === "\\") fitTimeline();
  else if (event.key === "Delete" || event.key === "Backspace") {
    // In the Clips panel the key deletes the clip or bin that has focus. On the timeline it only removes the clip from there.
    const row = event.target.closest?.("#clips .clip");
    const bin = event.target.closest?.("#clips .bin-head");
    if (row) deleteClip(clipOf(row.dataset.clip));
    else if (bin) deleteBin(binOf(bin.closest(".bin-group").dataset.bin));
    else if (event.shiftKey) rippleDelete();
    else removeSelected();
  }
  else if (event.key.toLowerCase() === "s" && !event.ctrlKey && !event.metaKey) splitAtPlayhead();
  else if (event.key.toLowerCase() === "n" && !event.ctrlKey && !event.metaKey && !event.altKey) {
    // Kept from the note's text box, which takes focus as the key goes down.
    event.preventDefault();
    startNote();
  }
  else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    if (event.shiftKey) restore(redo, undo);
    else restore(undo, redo);
  }
});
window.addEventListener("resize", () => {
  for (const side of Object.values(SIDES)) {
    let saved = 0;
    try { saved = Number(localStorage.getItem(side.key)); } catch (_) {}
    if (saved) setSideWidth(side, saved);
  }
  // The timeline gives way too, and comes back to the height it was dragged to when there is room again.
  let tall = 0;
  try { tall = Number(localStorage.getItem("h3take.timeline")); } catch (_) {}
  setTimelineHeight(tall || $("timeline").getBoundingClientRect().height - (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tl-extra")) || 0));
  if (state.project) renderTimeline();
});

/* Notes pinned to frames. A reviewer stops on a moment, points at it with a pin, a box or a
   drawing, and writes what should change. A note keeps the clip, the take and the frame inside
   that take, so it stays on its picture when the clip moves on the timeline. Agents read the
   notes, with a still of each frame and the drawing on it, through the summary and h3.py notes. */
const noting = { active: null, selected: null };
const NOTE_INK = "#ffb547";

const notesOf = () => (state.project?.notes || []).filter((n) => n && n.id && clipOf(n.clip));

// The clip, the take and the frame inside it that the viewer shows now, or null where there is no picture.
function noteTarget() {
  const alone = viewing();
  if (alone) {
    const take = activeTake(alone);
    return take ? { clip: alone, take, frame: Math.max(0, Math.min(take.frames - 1, Math.round(state.sourceFrame))), item: null } : null;
  }
  const end = sceneEnd();
  const at = end && state.playhead >= end ? end - 1 : state.playhead;
  const item = leading(at);
  const clip = item && clipOf(item.clip);
  const take = clip && activeTake(clip);
  if (!take) return null;
  const frame = Math.max(0, Math.min(take.frames - 1, Math.round(item.in + (at - item.start) * speedOf(item))));
  return { clip, take, frame, item };
}

// Where a note's frame is on the timeline now, or null when the cut does not show that frame.
function notePlace(note) {
  for (const item of sorted()) {
    if (item.clip === note.clip && note.frame >= item.in && note.frame < item.out) return Math.round(item.start + (note.frame - item.in) / speedOf(item));
  }
  return null;
}

function notesHere(target = noteTarget()) {
  if (!target) return [];
  return notesOf().filter((n) => n.clip === target.clip.id
    && (n.range ? target.frame >= n.range.from && target.frame <= n.range.to : target.frame === n.frame));
}

// The picture's own rectangle inside the viewer, as the video element draws it.
function frameRect() {
  const video = front;
  if (!video.classList.contains("show") || !video.videoWidth) return null;
  const screen = $("screen").getBoundingClientRect();
  const box = video.getBoundingClientRect();
  const fit = viewing() ? Math.min : Math.max;
  const scale = fit(box.width / video.videoWidth, box.height / video.videoHeight);
  const width = video.videoWidth * scale, height = video.videoHeight * scale;
  return { left: box.left - screen.left + (box.width - width) / 2, top: box.top - screen.top + (box.height - height) / 2, width, height };
}

function drawShape(ctx, shape, rect, scale, faint = false) {
  if (!shape) return;
  const x = (v) => rect.left + v * rect.width, y = (v) => rect.top + v * rect.height;
  ctx.save();
  ctx.lineJoin = ctx.lineCap = "round";
  for (const [color, width] of [["rgba(0, 0, 0, 0.55)", 5 * scale], [NOTE_INK, 2.5 * scale]]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = faint ? 0.55 : 1;
    ctx.beginPath();
    if (shape.type === "pin") {
      ctx.arc(x(shape.x), y(shape.y), 11 * scale, 0, Math.PI * 2);
      ctx.moveTo(x(shape.x) + 2 * scale, y(shape.y));
      ctx.arc(x(shape.x), y(shape.y), 2 * scale, 0, Math.PI * 2);
    } else if (shape.type === "rect") {
      ctx.rect(x(shape.x), y(shape.y), shape.w * rect.width, shape.h * rect.height);
    } else {
      for (const path of shape.paths || []) {
        path.forEach(([px_, py], index) => (index ? ctx.lineTo(x(px_), y(py)) : ctx.moveTo(x(px_), y(py))));
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

// Called with every new frame in the viewer: the notes on this frame, and the one being written.
function drawNotes() {
  const layer = $("noteLayer");
  if (!layer || !state.project) return;
  const screen = $("screen");
  const ratio = window.devicePixelRatio || 1;
  const width = screen.clientWidth, height = screen.clientHeight;
  if (layer.width !== Math.round(width * ratio) || layer.height !== Math.round(height * ratio)) {
    layer.width = Math.round(width * ratio);
    layer.height = Math.round(height * ratio);
  }
  const ctx = layer.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const target = noteTarget();
  const writing = noting.active;
  if (writing && (!target || target.clip.id !== writing.clip || target.frame !== writing.frame)) closeNote();
  const rect = frameRect();
  const here = writing ? [] : notesHere(target);
  if (rect) {
    const plane = front.parentElement.getBoundingClientRect(), screenBox = screen.getBoundingClientRect();
    ctx.save();
    ctx.beginPath();
    ctx.rect(plane.left - screenBox.left, plane.top - screenBox.top, plane.width, plane.height);
    ctx.clip();
    for (const note of here) drawShape(ctx, note.shape, rect, 1, note.status === "resolved");
    if (noting.active?.shape) drawShape(ctx, noting.active.shape, rect, 1);
    ctx.restore();
  }
  // The box steps aside when the drawing reaches under it.
  const box = $("noteBox");
  const shape = noting.active?.shape;
  if (shape && rect && box.parentElement === screen && !box.hidden && !box.classList.contains("moved")) {
    const points = shape.type === "stroke" ? shape.paths.flat() : shape.type === "rect" ? [[shape.x, shape.y], [shape.x + shape.w, shape.y + shape.h]] : [[shape.x, shape.y]];
    const right = rect.left + Math.max(...points.map((p) => p[0])) * rect.width;
    const top = rect.top + Math.min(...points.map((p) => p[1])) * rect.height;
    if (right > screen.clientWidth - box.offsetWidth - 28 && top < box.offsetHeight + 28) box.classList.add("aside");
  } else if (!noting.active) box.classList.remove("aside");
  const tag = $("noteTag");
  tag.hidden = !here.length;
  tag.replaceChildren(...here.slice(0, 3).map((note) => {
    const line = document.createElement("button");
    line.className = "note-line" + (note.status === "resolved" ? " done" : "");
    line.textContent = note.text;
    line.title = (note.status === "resolved" ? "Resolved. " : "") + "Show this note in the Project tab";
    line.addEventListener("click", () => showNoteInList(note.id));
    return line;
  }));
}

// A short preview still needs its picture free for drawing and its note actions within reach.
function fitNoteBox() {
  const box = $("noteBox");
  if (box.hidden) return;
  const screen = $("screen"), rect = screen.getBoundingClientRect();
  const visible = window.visualViewport;
  const bottom = visible ? visible.offsetTop + visible.height : window.innerHeight;
  const short = rect.height > 0 && Math.min(rect.bottom, bottom) - Math.max(rect.top, visible?.offsetTop || 0) < 260;
  const host = short ? document.body : screen;
  if (box.parentElement !== host) {
    const focus = box.contains(document.activeElement) ? document.activeElement : null;
    box.classList.remove("aside", "moved");
    box.style.left = box.style.top = "";
    host.append(box);
    if (rect.height) focus?.focus({ preventScroll: true });
  }
  if (short) {
    box.style.setProperty("--note-right", Math.max(8, window.innerWidth - rect.right) + "px");
    box.style.setProperty("--note-bottom", Math.max(0, window.innerHeight - bottom) + 8 + "px");
    box.style.setProperty("--note-max-height", Math.max(44, (visible?.height || window.innerHeight) - 16) + "px");
  }
}

function startNote() {
  if (state.comparison) {
    toast("结束版本对比后即可添加帧备注。", true);
    return;
  }
  if (state.playing) setPlaying(false);
  const target = noteTarget();
  if (!target) {
    toast("暂停在已渲染的帧上即可添加备注。");
    return;
  }
  if (!frameRect()) {
    toast("画面加载后再按 N。");
    return;
  }
  let range = null;
  const span = state.range;
  if (!viewing() && span && target.item && state.playhead >= span.a && state.playhead < span.b) {
    // A marked range on the timeline becomes a range of the same take, kept inside the clip under the playhead.
    const item = target.item, speed = speedOf(item);
    const take = (frame) => Math.max(item.in, Math.min(item.out - 1, Math.round(item.in + (frame - item.start) * speed)));
    range = { from: take(Math.max(span.a, item.start)), to: take(Math.min(span.b, itemEnd(item)) - 1) };
    if (range.to <= range.from) range = null;
  }
  noting.active = { clip: target.clip.id, take: target.take.id, frame: range ? range.from : target.frame, range, tool: "rect", shape: null, drawing: null };
  if (range) {
    // The note opens on its first frame, so the still shows where the range starts.
    seek(viewing() ? range.from : notePlace({ clip: target.clip.id, frame: range.from }) ?? state.playhead);
    noting.active.frame = noteTarget()?.frame ?? range.from;
  }
  const box = $("noteBox");
  $("noteWhere").textContent = target.clip.name + ", " + (range ? "frames " + range.from + " to " + range.to : "frame " + noting.active.frame) + " of take " + (target.clip.takes.indexOf(target.take) + 1);
  $("noteText").value = "";
  setNoteTool("rect");
  box.classList.remove("aside", "moved");
  box.style.left = box.style.top = "";
  box.hidden = false;
  fitNoteBox();
  $("noteLayer").classList.add("drawing");
  $("noteText").focus();
  drawNotes();
}

function setNoteTool(tool) {
  if (!noting.active) return;
  noting.active.tool = tool;
  for (const button of document.querySelectorAll("#noteTools button")) button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
  $("noteHint").textContent = tool === "stroke" ? "可直接在画面上绘制标记。"
    : tool === "pin" ? "Click the picture to pin the spot." : "Drag a box on the picture, or click to pin a spot.";
}

function closeNote() {
  noting.active = null;
  const box = $("noteBox");
  box.hidden = true;
  if (box.parentElement !== $("screen")) $("screen").append(box);
  $("noteLayer").classList.remove("drawing");
}

// The frame as the viewer shows it, with the note's drawing on it, as a PNG.
function noteStill(shape) {
  const video = front;
  if (!video.videoWidth) return Promise.resolve(null);
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    drawShape(ctx, shape, { left: 0, top: 0, width: canvas.width, height: canvas.height }, Math.max(1, canvas.width / 900));
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), "image/png"));
  } catch (_) {
    return Promise.resolve(null);
  }
}

async function saveNote() {
  const writing = noting.active;
  if (!writing) return;
  const text = $("noteText").value.trim();
  if (!text) {
    $("noteHint").textContent = "输入要修改的内容，然后按回车。";
    $("noteText").focus();
    return;
  }
  const still = noteStill(writing.shape);
  const note = { id: uid("n"), clip: writing.clip, take: writing.take, frame: writing.frame, range: writing.range,
    shape: writing.shape, text, status: "open", created: new Date().toISOString() };
  checkpoint();
  state.project.notes = [...(state.project.notes || []), note];
  closeNote();
  save();
  renderTimeline();
  renderInspector();
  renderBin();
  drawNotes();
  toast("备注已保存，可通过 h3.py notes 查看。");
  const folder = state.folder;
  try {
    const blob = await still;
    if (!blob) return;
    const asset = await uploadPicture(new File([blob], note.id + ".png", { type: "image/png" }));
    const live = folder === state.folder && (state.project.notes || []).find((n) => n.id === note.id);
    if (live) {
      live.still = { file: asset.file, subfolder: asset.subfolder };
      save();
    }
  } catch (_) {
    // The note stands without its picture. An agent then takes the frame without the drawing.
  }
}

function goToNote(note) {
  noting.selected = note.id;
  const clip = clipOf(note.clip);
  const place = notePlace(note);
  if (place === null) {
    // Its frame is not in the cut: show it in the clip on its own.
    setSource(note.clip);
    selectClip(note.clip);
    seek(note.frame);
  } else {
    if (viewing()) setSource(null);
    const item = sorted().find((i) => i.clip === note.clip && note.frame >= i.in && note.frame < i.out);
    selectClip(clip.id, item?.id || null);
    seek(place);
  }
}

function setNoteStatus(note, open) {
  checkpoint();
  note.status = open ? "open" : "resolved";
  if (open) delete note.resolved;
  else note.resolved = new Date().toISOString();
  save();
  renderTimeline();
  renderInspector();
  renderBin();
  drawNotes();
}

function removeNote(note) {
  checkpoint();
  state.project.notes = (state.project.notes || []).filter((n) => n.id !== note.id);
  save();
  renderTimeline();
  renderInspector();
  renderBin();
  drawNotes();
  toast("备注已删除。", false, undoAction);
}

function showNoteInList(id) {
  noting.selected = id;
  showTab("project");
  requestAnimationFrame(() => revealInspectorControl('.note-row[data-note="' + CSS.escape(id) + '"]')?.scrollIntoView({ block: "nearest" }));
}

function notesSection() {
  const notes = notesOf();
  if (!notes.length) return null;
  const open = notes.filter((n) => n.status !== "resolved");
  const order = (n) => [n.status === "resolved" ? 1 : 0, notePlace(n) ?? 1e9];
  const rows = [...notes].sort((a, b) => order(a)[0] - order(b)[0] || order(a)[1] - order(b)[1]).map((note) => {
    const clip = clipOf(note.clip);
    const place = notePlace(note);
    const row = document.createElement("div");
    row.className = "note-row" + (note.status === "resolved" ? " done" : "") + (noting.selected === note.id ? " on" : "");
    row.dataset.note = note.id;
    const jump = document.createElement("button");
    jump.className = "note-jump";
    jump.title = "Go to this frame";
    const where = document.createElement("span");
    where.className = "note-where";
    const older = activeTake(clip)?.id !== note.take;
    where.textContent = clip.name + ", " + (place === null ? "not in the cut" : timecode(place)) + (note.range ? ", a range" : "") + (older ? ", on an earlier take" : "");
    const text = document.createElement("span");
    text.className = "note-text";
    text.textContent = note.text;
    jump.append(where, text);
    if (note.resolution) {
      const answer = document.createElement("span");
      answer.className = "note-answer";
      answer.textContent = note.resolution;
      jump.append(answer);
    }
    jump.addEventListener("click", () => goToNote(note));
    const done = document.createElement("button");
    done.className = "quiet";
    done.textContent = note.status === "resolved" ? "重新打开" : "标为已处理";
    done.addEventListener("click", () => setNoteStatus(note, note.status === "resolved"));
    row.append(jump, done, trashButton("Delete this note", () => removeNote(note)));
    return row;
  });
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = "暂停在指定帧并按 N 添加备注。AI 可通过 h3.py notes 读取备注及对应画面。";
  return disclosure("Notes", true, open.length ? open.length + " open" : "", [...rows, hint], "note");
}

// Marks on the ruler where each note's frame is in the cut.
function noteMarks() {
  return notesOf().map((note) => {
    const place = notePlace(note);
    if (place === null) return null;
    const mark = document.createElement("button");
    mark.className = "note-mark" + (note.status === "resolved" ? " done" : "");
    mark.dataset.note = note.id;
    mark.style.left = px(place) + "px";
    if (note.range) {
      const end = notePlace({ clip: note.clip, frame: note.range.to });
      if (end !== null && end > place) mark.style.width = Math.max(6, px(end - place)) + "px";
    }
    mark.title = (note.status === "resolved" ? "Resolved: " : "Note: ") + note.text;
    mark.setAttribute("aria-label", mark.title);
    mark.addEventListener("pointerdown", (event) => event.stopPropagation());
    mark.addEventListener("click", (event) => {
      event.stopPropagation();
      goToNote(note);
    });
    return mark;
  }).filter(Boolean);
}

function bindNoteLayer() {
  const layer = $("noteLayer");
  // The canvas only takes input while drawing. A fast stroke must not become a fling that eats the next tap.
  layer.addEventListener("touchstart", event => event.preventDefault(), { passive: false });
  const point = (event) => {
    const rect = frameRect();
    if (!rect) return null;
    const screen = $("screen").getBoundingClientRect();
    const clamp = (v) => Math.round(Math.max(0, Math.min(1, v)) * 10000) / 10000;
    return [clamp((event.clientX - screen.left - rect.left) / rect.width), clamp((event.clientY - screen.top - rect.top) / rect.height)];
  };
  layer.addEventListener("pointerdown", (event) => {
    const writing = noting.active;
    const at = writing && point(event);
    if (!at) return;
    event.preventDefault();
    layer.setPointerCapture(event.pointerId);
    writing.drawing = { start: at, path: [at] };
    if (writing.tool === "stroke") {
      const paths = writing.shape?.type === "stroke" ? writing.shape.paths : [];
      writing.shape = { type: "stroke", paths: [...paths, writing.drawing.path] };
    } else writing.shape = { type: "pin", x: at[0], y: at[1] };
    drawNotes();
  });
  layer.addEventListener("pointermove", (event) => {
    const writing = noting.active;
    if (!writing?.drawing) return;
    const at = point(event);
    if (!at) return;
    const [x0, y0] = writing.drawing.start;
    if (writing.tool === "stroke") {
      const last = writing.drawing.path.at(-1);
      if (Math.hypot(at[0] - last[0], at[1] - last[1]) > 0.002 && writing.drawing.path.length < 1900) writing.drawing.path.push(at);
    } else if (writing.tool === "rect" && Math.hypot(at[0] - x0, at[1] - y0) > 0.01) {
      writing.shape = { type: "rect", x: Math.min(x0, at[0]), y: Math.min(y0, at[1]), w: Math.abs(at[0] - x0), h: Math.abs(at[1] - y0) };
    }
    drawNotes();
  });
  const finish = () => {
    if (!noting.active?.drawing) return;
    noting.active.drawing = null;
    if (noting.active.shape?.type === "stroke") noting.active.shape.paths = noting.active.shape.paths.filter((p) => p.length);
    $("noteText").focus();
    drawNotes();
  };
  layer.addEventListener("pointerup", finish);
  layer.addEventListener("pointercancel", finish);
  for (const button of document.querySelectorAll("#noteTools button")) button.addEventListener("click", () => setNoteTool(button.dataset.tool));
  $("noteClear").addEventListener("click", () => {
    if (!noting.active) return;
    noting.active.shape = null;
    drawNotes();
    $("noteText").focus();
  });
  $("noteSave").addEventListener("click", saveNote);
  $("noteCancel").addEventListener("click", () => {
    closeNote();
    drawNotes();
  });
  $("noteText").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      saveNote();
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeNote();
      drawNotes();
    }
  });
  $("addNote").addEventListener("click", startNote);
  // The box moves by its header, off whatever part of the picture it covers.
  $("noteWhere").addEventListener("pointerdown", (event) => {
    const box = $("noteBox");
    const screen = $("screen");
    if (box.parentElement !== screen) return;
    const from = { x: event.clientX, y: event.clientY, left: box.offsetLeft, top: box.offsetTop };
    event.preventDefault();
    $("noteWhere").setPointerCapture(event.pointerId);
    const move = (moved) => {
      const left = Math.max(0, Math.min(screen.clientWidth - box.offsetWidth, from.left + moved.clientX - from.x));
      const top = Math.max(0, Math.min(screen.clientHeight - box.offsetHeight, from.top + moved.clientY - from.y));
      box.classList.add("moved");
      box.style.left = left + "px";
      box.style.top = top + "px";
    };
    const stop = () => {
      $("noteWhere").removeEventListener("pointermove", move);
      $("noteWhere").removeEventListener("pointerup", stop);
      $("noteText").focus();
    };
    $("noteWhere").addEventListener("pointermove", move);
    $("noteWhere").addEventListener("pointerup", stop);
  });
  new ResizeObserver(() => { fitNoteBox(); drawNotes(); }).observe($("screen"));
  window.visualViewport?.addEventListener("resize", fitNoteBox);
  window.visualViewport?.addEventListener("scroll", fitNoteBox);
  for (const video of [$("videoA"), $("videoB")]) video.addEventListener("seeked", () => drawNotes());
}
bindNoteLayer();

function clearSpriteExportsFor(folder, clipId, takeId) {
  const token = [folder, clipId, takeId].join(".");
  for (const key of spriteExports.keys()) {
    if (key.includes(token)) spriteExports.delete(key);
  }
}

function applySpritePoseUpdate(folder, clip, take, result) {
  if (folder !== state.folder || !result?.sprite) return;
  clearSpriteExportsFor(folder, clip.id, take.id);
  take.sprite = result.sprite;
  const liveClip = clipOf(clip.id);
  const liveTake = liveClip?.takes?.find((t) => t.id === take.id);
  if (liveTake) liveTake.sprite = result.sprite;
  if (Number.isFinite(result.revision) && state.project) {
    state.project.revision = Math.max(state.project.revision || 0, result.revision);
  } else if (!unsaved()) {
    void refreshProject(false).catch(() => {});
  }
}

const spritesRoom = installSprites({
  state, checkpoint, save() { save(); void flush(); }, toast, viewUrl, jobFor, uploadPicture, addCast: addCastMember, editCast: openPerson, inspectCast: (personId, idx = 0) => openCastLightbox(personId, idx),
  inspectImage(title, url) {
    const dialog = $("inputReview"), nav = $("inputReviewNav"), preview = $("inputReviewImage");
    $("inputReviewTitle").textContent = title || "预览";
    preview.alt = title || "";
    preview.src = url;
    nav.hidden = true;
    nav.replaceChildren();
    dialog.onkeydown = null;
    if (!dialog.open) dialog.showModal();
  },
  openShortcuts() { if (!$("keys").open) $("keys").showModal(); },
  refmodVisual, refmodLabel,
  stopVideo() { if (state.playing) setPlaying(false); },
  restoreVideo() { renderAll(); },
  activate(clip, take) { if (clip.active !== take.id) chooseTake(clip, take); },
  editClip(clip, take) {
    if (take && take.id !== clip.active) chooseTake(clip, take);
    state.tab = "shot";
    selectClip(clip.id);
    setSource(clip.id);
    showSource(clip);
  },
  makeClip(actor, name, camera, motion, direction, motionPrompt, extra = {}) {
    checkpoint();
    const cast = state.project.cast?.some(p => p.id === actor) ? [actor] : [];
    const clip = { id: uid("c"), name: [name, motion, direction].join(" · "), cast,
      action: motionPrompt ?? (motion === "idle" ? "Stand in place and breathe." : "Run in place with a steady stride."),
      camera: "", speaker: "", dialogue: "", sound: "", music: "", seconds: 5, takes: [], active: null,
      sprite: buildSpriteConfig({ camera, motion, direction, motionPrompt, canvas: extra.canvas, frames: extra.frames, style: extra.style,
        loop: extra.loop, backdrop: extra.backdrop }) };
    if (!cast.length) clip.sprite_group = actor;
    state.project.clips.push(clip);
    save();
    return clip;
  },
  render(clip, quality, seed) { return renderClip(clip, quality, undefined, undefined, undefined, seed); },
  async selfPin(clip, take, stride) {
    const folder = state.folder;
    await flush();
    if (folder !== state.folder) throw new Error("Project changed while preparing self-pin.");
    const body = { clip: clip.id, take: take.id };
    if (stride != null) body.stride = stride;
    return postJson("/project/" + encodeURIComponent(folder) + "/sprite-self-pin", body);
  },
  async inspectSprite(clip, take, tile = 256) {
    const folder = state.folder;
    const rev = take?.sprite?.rev || 0;
    const key = [folder, clip.id, take.id, tile, rev].join(".");
    if (!spriteExports.has(key)) {
      const pending = postJson("/project/" + encodeURIComponent(folder) + "/sprite-export", {
        clip: clip.id, take: take.id, tile, fps: null,
      });
      spriteExports.set(key, pending.catch((error) => { spriteExports.delete(key); throw error; }));
    }
    return spriteExports.get(key);
  },
  poseInfo(clip, take, pose) {
    const folder = state.folder;
    const qs = new URLSearchParams({ clip: clip.id, take: take.id, pose: String(pose) });
    return api("/project/" + encodeURIComponent(folder) + "/sprite-pose-info?" + qs.toString());
  },
  async fixPoseAlpha(clip, take, pose, body = {}) {
    const folder = state.folder;
    await flush();
    if (folder !== state.folder) throw new Error("Project changed while applying alpha fix.");
    const result = await postJson("/project/" + encodeURIComponent(folder) + "/sprite-fix-alpha", {
      clip: clip.id,
      take: take.id,
      pose,
      ...body,
    });
    applySpritePoseUpdate(folder, clip, take, result);
    return result;
  },
  async nudgePose(clip, take, pose, delta) {
    const folder = state.folder;
    await flush();
    if (folder !== state.folder) throw new Error("Project changed while nudging pose.");
    const payload = typeof delta === "object" && delta !== null
      ? { clip: clip.id, take: take.id, pose, ...delta }
      : { clip: clip.id, take: take.id, pose, delta };
    const result = await postJson("/project/" + encodeURIComponent(folder) + "/sprite-nudge-pose", payload);
    applySpritePoseUpdate(folder, clip, take, result);
    return result;
  },
  async fixPoseAi(clip, take, pose, body = {}) {
    const folder = state.folder;
    await flush();
    if (folder !== state.folder) throw new Error("Project changed while fixing pose.");
    const result = await postJson("/project/" + encodeURIComponent(folder) + "/sprite-fix-ai", {
      clip: clip.id,
      take: take.id,
      pose,
      ...body,
    });
    applySpritePoseUpdate(folder, clip, take, result);
    return result;
  },
  async revertPose(clip, take, pose) {
    const folder = state.folder;
    await flush();
    if (folder !== state.folder) throw new Error("Project changed while reverting pose.");
    const result = await postJson("/project/" + encodeURIComponent(folder) + "/sprite-revert-pose", {
      clip: clip.id,
      take: take.id,
      pose,
    });
    applySpritePoseUpdate(folder, clip, take, result);
    return result;
  },
  listProps() {
    return api("/project/" + encodeURIComponent(state.folder) + "/props");
  },
  addPropToCast(actorId, asset, view) {
    const person = (state.project.cast || []).find((p) => p.id === actorId);
    if (!person) return;
    checkpoint();
    const entry = { file: asset.file, subfolder: asset.subfolder || "" };
    if (view) entry.view = view;
    if (!person.file) {
      Object.assign(person, entry);
    } else {
      const existing = (person.pictures || []).find((p) => p.file === entry.file && (p.subfolder || "") === entry.subfolder);
      if (existing) {
        if (view) existing.view = view;
        else delete existing.view;
      } else {
        person.pictures = [...(person.pictures || []), entry].slice(0, CAST_PICTURES - 1);
      }
    }
    save();
    void flush();
    renderCast();
    toast("Added " + asset.file + (view ? " (" + view + ")" : "") + " to " + person.name + ".");
  },
  async queueProp(payload) {
    const folder = state.folder;
    await flush();
    if (folder !== state.folder) throw new Error("Project changed while queueing prop.");
    const res = await postJson("/project/" + encodeURIComponent(folder) + "/props", { ...payload, client_id: clientId });
    void queueUi.refresh();
    return res;
  },
  async download(name, options) {
    const folder = state.folder;
    await flush();
    if (folder !== state.folder) return;
    const response = await fetch(serverURL("/h3take/api/project/" + encodeURIComponent(folder) + "/sprite-atlas"), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(options),
    });
    if (!response.ok) throw new Error((await response.json()).error || "Could not export sprites");
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    const sizeLabel = Array.isArray(options.tile_size) ? options.tile_size.join("x") : String(options.tile);
    link.download = name + "-" + sizeLabel + "px-" + options.style + (options.fps ? "-" + options.fps + "fps" : "") + ".zip";
    link.href = url; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  },
});

const queueUi = installQueue({
  state,
  clipOf,
  toast,
  pendingOnly: managedWorkflowMode,
  fetchQueue: () => api("/queue"),
  cancelQueue: (body) => postJson("/queue/cancel", { ...body, client_id: clientId }),
  clearQueueHistory: () => postJson("/queue/clear-history", {}),
  async afterQueueCancel(cancelledIds) {
    for (const id of cancelledIds) state.jobs.delete(id);
    if (state.running && cancelledIds.includes(state.running.id)) state.running = null;
    await refreshProject(false).catch(() => {});
    renderAll();
  },
  openJobClip(clipId) {
    const clip = clipOf(clipId);
    if (!clip) return;
    if (spritesRoom.isOpen()) {
      if (clip.sprite) return spritesRoom.openClip(clip);
      $("videoMode").click();
    }
    selectClip(clip.id, state.project.timeline.find((i) => i.clip === clip.id)?.id ?? null);
  },
});

void queueUi.refresh();
start().catch((error) => toast(error.message, true));
