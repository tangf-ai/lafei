/**
 * 笔记脑图（M2）——从 Markdown 结构自动生成的右向脑图。
 *
 * 只读与编辑共用同一份节点树：
 * - 双击节点就地改名，只回写正文对应那一行
 * - Tab 新建子节点、Enter 新建同级、Delete 删除（标题删整节）
 * - 右侧检查器展示正文行号、段落备注、子节点
 * - 所有写回都带「撤销」，不引入第二份结构数据
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  ListTree,
  Loader2,
  Maximize2,
  Minus,
  Network,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { createTask } from "../db";
import { AIError, completeChat, isAIConfigured } from "../lib/ai";
import {
  deleteNode,
  insertChild,
  insertChildren,
  insertSibling,
  moveSibling,
  layoutNoteMap,
  mapNodeTypeLabel,
  nodeSourceLine,
  parseNoteToMap,
  replaceNodeText,
  toggleTaskNode,
  type MapNode,
  type SiblingDrop,
} from "../lib/noteMap";
import { buildMapSvg, svgToPng, type MapExportPalette } from "../lib/noteMapExport";
import { cn, isTauri } from "../lib/util";
import { toast, useUI } from "../store/ui";
import "./noteMindMap.css";

export interface NoteMindMapProps {
  noteId: string;
  title: string;
  tags: string[];
  content: string;
  isMobile: boolean;
  onChange: (content: string) => void;
  onTitleChange: (title: string) => void;
  onJumpToSource: (line: number) => void;
}

interface Viewport {
  x: number;
  y: number;
  s: number;
}

interface PendingFocus {
  line: number;
  edit: boolean;
}

type AIState = "idle" | "loading" | "preview" | "error";

const AI_INSTRUCTION =
  "请只输出 3–5 条短要点，每行一条；不要编号、不要 Markdown 标记、不要解释。每条 6–24 个汉字，必须和当前节点直接相关。";

function parseAISuggestions(raw: string): string[] {
  let source = raw.trim();
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) source = fenced[1].trim();
  // 模型偶尔会返回 JSON 数组，顺手兼容一下
  if (source.startsWith("[")) {
    try {
      const data = JSON.parse(source) as unknown;
      if (Array.isArray(data)) {
        source = data
          .map((item) =>
            typeof item === "string"
              ? item
              : typeof item === "object" && item
                ? String((item as { text?: unknown; title?: unknown }).text ?? (item as { title?: unknown }).title ?? "")
                : "",
          )
          .join("\n");
      }
    } catch {
      // 不是 JSON 就按普通文本处理
    }
  }

  const seen = new Set<string>();
  const lines: string[] = [];
  for (const rawLine of source.split(/\r?\n/)) {
    let line = rawLine
      .replace(/^\s*(?:[-*+•]|\d+[.)、])\s*/, "")
      .replace(/^["'“”]+|["'“”]+$/g, "")
      .replace(/\*\*/g, "")
      .replace(/`/g, "")
      .trim();
    if (!line || /^```/.test(line) || /^#{1,6}\s/.test(line)) continue;
    // 脑图节点要短：优先取第一句，仍然过长再截断
    const firstSentence = line.split(/[。！？；]/)[0]?.trim();
    if (firstSentence && firstSentence.length >= 4) line = firstSentence;
    if (line.length > 40) line = line.slice(0, 40).trim();
    if (line.length < 2 || seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
    if (lines.length >= 5) break;
  }
  return lines;
}

function buildAIContext(node: MapNode, content: string, title: string): string {
  const lines = content.split(/\r?\n/);
  const start = node.kind === "heading" ? node.line - 1 : Math.max(0, (node.parent?.line ?? node.line) - 1);
  const end = node.kind === "heading" ? node.endLine : Math.max(node.endLine, node.parent?.endLine ?? node.endLine);
  const section = lines.slice(start, end).join("\n").slice(0, 3500);
  return [
    `笔记：《${title || "未命名笔记"}》`,
    `当前节点：${node.text}`,
    `节点类型：${mapNodeTypeLabel(node)}`,
    node.note ? `节点备注：${node.note.slice(0, 600)}` : "",
    "",
    "上下文：",
    section,
  ]
    .filter(Boolean)
    .join("\n");
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 1.6;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function selectedStyle(node: MapNode): CSSProperties {
  return { "--map-accent": node.accent ?? "#6E8B7A" } as CSSProperties;
}

export function NoteMindMap({
  noteId,
  title,
  tags,
  content,
  isMobile,
  onChange,
  onTitleChange,
  onJumpToSource,
}: NoteMindMapProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [includeLeaves, setIncludeLeaves] = useState(() => !isMobile);
  const [view, setView] = useState<Viewport>({ x: 40, y: 40, s: 1 });
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [pending, setPending] = useState<PendingFocus | null>(null);
  const [panning, setPanning] = useState(false);
  const [undo, setUndo] = useState<{ before: string; message: string } | null>(null);
  const [aiState, setAiState] = useState<AIState>("idle");
  const [aiSuggestions, setAiSuggestions] = useState<string[]>([]);
  const [aiPicked, setAiPicked] = useState<boolean[]>([]);
  const [aiError, setAiError] = useState("");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; position: SiblingDrop } | null>(null);

  const parsed = useMemo(() => parseNoteToMap(content, title), [content, title]);
  const parsedById = useMemo(() => {
    const map = new Map<string, MapNode>();
    const walk = (node: MapNode) => {
      map.set(node.id, node);
      node.children.forEach(walk);
    };
    walk(parsed.root);
    return map;
  }, [parsed]);
  const layout = useMemo(
    () => layoutNoteMap(parsed.root, { includeLeaves, collapsed }),
    [parsed, includeLeaves, collapsed],
  );
  const selected = selectedId ? layout.byId.get(selectedId) : undefined;
  const selectedNode = selectedId ? parsedById.get(selectedId) ?? selected?.node : undefined;

  const computeFit = useCallback(() => {
    if (!stage.w || !stage.h) return null;
    // 手机端不把整张图缩成邮票：按高度适配，允许左右拖动看完整结构
    if (isMobile) {
      // 手机先看结构：默认只显示标题层，按整图适配；要看条目再点左上角的列表图标
      const scale = clamp(
        Math.min(
          (stage.w - 24) / Math.max(1, layout.width),
          (stage.h - 96) / Math.max(1, layout.height),
        ),
        0.35,
        0.9,
      );
      const scaledW = layout.width * scale;
      return {
        s: scale,
        x: scaledW <= stage.w - 16 ? (stage.w - scaledW) / 2 : 12,
        // 手机从顶部开始读，避免只有两三个节点时飘在画布正中
        y: 18,
      };
    }
    const widthFit = (stage.w - 64) / Math.max(1, layout.width);
    const heightFit = (stage.h - 64) / Math.max(1, layout.height);
    // 小图不要缩成邮票：窗口窄时保留一个可读的最小比例，允许左右拖动
    const minReadable =
      layout.width <= stage.w * 1.8 && layout.height <= stage.h * 1.8 ? 0.72 : MIN_SCALE;
    const scale = clamp(Math.min(widthFit, heightFit), minReadable, 1.12);
    const scaledW = layout.width * scale;
    const scaledH = layout.height * scale;
    return {
      s: scale,
      x: scaledW <= stage.w - 32 ? (stage.w - scaledW) / 2 : 24,
      y: scaledH <= stage.h - 32 ? (stage.h - scaledH) / 2 : 24,
    };
  }, [isMobile, layout.height, layout.width, stage.h, stage.w]);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const panRef = useRef<{
    id: number;
    sx: number;
    sy: number;
    vx: number;
    vy: number;
    moved: boolean;
  } | null>(null);
  const fittedNoteRef = useRef<string | null>(null);
  const fittedSizeRef = useRef({ w: 0, h: 0 });
  const fitRequestRef = useRef(false);
  const interactedRef = useRef(false);
  const committingRef = useRef(false);
  const draggingRef = useRef<string | null>(null);
  const lastNoteRef = useRef(noteId);
  const aiAbortRef = useRef<AbortController | null>(null);
  const exportRef = useRef<HTMLDetailsElement | null>(null);
  const mobileCollapsedNoteRef = useRef<string | null>(null);

  const applyEdit = useCallback(
    (next: string, message: string) => {
      if (next === content) return;
      setUndo({ before: content, message });
      onChange(next);
    },
    [content, onChange],
  );

  const undoEdit = useCallback(() => {
    if (!undo) return;
    onChange(undo.before);
    setUndo(null);
  }, [onChange, undo]);

  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 8000);
    return () => window.clearTimeout(timer);
  }, [undo]);

  const beginEdit = useCallback(
    (node: MapNode) => {
      setSelectedId(node.id);
      setEditingId(node.id);
      setEditValue(node.kind === "root" ? title : node.rawText);
      committingRef.current = false;
    },
    [title],
  );

  const cancelEdit = useCallback(() => {
    committingRef.current = true;
    setEditingId(null);
    setEditValue("");
    window.setTimeout(() => {
      committingRef.current = false;
    }, 0);
  }, []);

  const commitEdit = useCallback(() => {
    if (!editingId || committingRef.current) return;
    committingRef.current = true;
    const node = parsedById.get(editingId);
    const value = editValue.trim();
    setEditingId(null);
    setEditValue("");
    if (node && value) {
      if (node.kind === "root") {
        if (value !== title) onTitleChange(value);
      } else if (value !== node.rawText) {
        applyEdit(replaceNodeText(content, node, value), "已写回正文");
      }
    }
    window.setTimeout(() => {
      committingRef.current = false;
    }, 0);
  }, [applyEdit, content, editValue, editingId, onTitleChange, parsedById, title]);

  const focusStage = useCallback(() => {
    stageRef.current?.focus({ preventScroll: true });
  }, []);

  const handleEditKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        commitEdit();
        window.setTimeout(focusStage, 0);
      } else if (event.key === "Escape") {
        event.preventDefault();
        cancelEdit();
        window.setTimeout(focusStage, 0);
      } else if (event.key === "Tab") {
        event.preventDefault();
        commitEdit();
        window.setTimeout(focusStage, 0);
      }
    },
    [cancelEdit, commitEdit, focusStage],
  );

  const addChild = useCallback(
    (node: MapNode) => {
      if (node.kind !== "root" && !includeLeaves) {
        fitRequestRef.current = true;
        setIncludeLeaves(true);
      }
      const result = insertChild(content, node);
      applyEdit(result.content, "已新建子节点");
      setPending({ line: result.line, edit: true });
    },
    [applyEdit, content, includeLeaves],
  );

  const addSibling = useCallback(
    (node: MapNode) => {
      const result = insertSibling(content, node);
      applyEdit(result.content, "已新建同级节点");
      setPending({ line: result.line, edit: true });
    },
    [applyEdit, content],
  );

  const removeNode = useCallback(
    (node: MapNode) => {
      const result = deleteNode(content, node);
      if (!result) return;
      applyEdit(result.content, node.kind === "heading" ? "已删除这个分支" : "已删除节点");
      setEditingId(null);
      setSelectedId(null);
      setPending({ line: result.line, edit: false });
    },
    [applyEdit, content],
  );

  const toggleTask = useCallback(
    (node: MapNode) => {
      const next = toggleTaskNode(content, node);
      if (next) applyEdit(next, node.checked ? "已取消完成" : "已标记完成");
    },
    [applyEdit, content],
  );

  const convertTask = useCallback(
    async (node: MapNode) => {
      const text = node.text.trim();
      if (!text) return;
      await createTask({ title: text, noteId, tags: tags.slice(0, 3) });
      toast("已转为任务", "success");
    },
    [noteId, tags],
  );

  const toggleCollapse = useCallback((id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const expandAll = useCallback(() => {
    fitRequestRef.current = true;
    setCollapsed(new Set());
  }, []);

  const collapseToTwo = useCallback(() => {
    fitRequestRef.current = true;
    const next = new Set<string>();
    const walk = (node: MapNode, depth: number) => {
      if (node.children.length && depth >= 2) next.add(node.id);
      node.children.forEach((child) => walk(child, depth + 1));
    };
    walk(parsed.root, 0);
    setCollapsed(next);
  }, [parsed.root]);

  const selectById = useCallback(
    (id: string) => {
      setSelectedId(id);
      const node = layout.byId.get(id);
      if (!node) {
        // 检查器的子节点可能被折叠或「仅标题」藏住了，先把它露出来
        const parsedNode = parsedById.get(id);
        if (parsedNode) {
          if (parsedNode.kind === "list" || parsedNode.kind === "task") {
            fitRequestRef.current = true;
            setIncludeLeaves(true);
          }
          const ancestors: string[] = [];
          let parent = parsedNode.parent;
          while (parent) {
            ancestors.push(parent.id);
            parent = parent.parent;
          }
          if (ancestors.length) {
            setCollapsed((current) => {
              const next = new Set(current);
              ancestors.forEach((ancestor) => next.delete(ancestor));
              return next;
            });
          }
        }
        stageRef.current?.focus({ preventScroll: true });
        return;
      }
      const el = stageRef.current;
      if (!el) return;
      const current = viewRef.current;
      const x = current.x + (node.x + node.w / 2) * current.s;
      const y = current.y + (node.y + node.h / 2) * current.s;
      const margin = 90;
      let dx = 0;
      let dy = 0;
      if (x < margin) dx = margin - x;
      else if (x > el.clientWidth - margin) dx = el.clientWidth - margin - x;
      if (y < margin) dy = margin - y;
      else if (y > el.clientHeight - margin) dy = el.clientHeight - margin - y;
      if (dx || dy) {
        interactedRef.current = true;
        setView((next) => ({ ...next, x: next.x + dx, y: next.y + dy }));
      }
      stageRef.current?.focus({ preventScroll: true });
    },
    [layout, parsedById],
  );

  /** 新节点写回后，按行号找回它并进入改名状态 */
  useEffect(() => {
    if (!pending) return;
    const node = [...parsedById.values()].find((item) => item.line === pending.line);
    setPending(null);
    if (!node) return;
    // 新节点可能落在折叠的分支里：把祖先展开，保证它可见并可继续改名
    if (!layout.byId.has(node.id)) {
      const ancestors: string[] = [];
      let parent = node.parent;
      while (parent) {
        ancestors.push(parent.id);
        parent = parent.parent;
      }
      setCollapsed((current) => {
        const next = new Set(current);
        ancestors.forEach((id) => next.delete(id));
        return next;
      });
    }
    setSelectedId(node.id);
    if (pending.edit) beginEdit(node);
  }, [beginEdit, layout, parsedById, pending]);

  /** 选中的节点被折叠 / 「仅标题」隐藏时自动取消选中 */
  useEffect(() => {
    if (selectedId && !layout.byId.has(selectedId)) setSelectedId(null);
  }, [layout, selectedId]);

  /** 切到另一篇笔记时重置视图 */
  useEffect(() => {
    if (lastNoteRef.current === noteId) return;
    lastNoteRef.current = noteId;
    setSelectedId(null);
    setEditingId(null);
    setCollapsed(new Set());
    setIncludeLeaves(true);
    setUndo(null);
    fittedNoteRef.current = null;
    interactedRef.current = false;
  }, [noteId]);

  /** 选中节点变化 / 离开时，取消正在生成的 AI 请求并清掉旧预览 */
  useEffect(() => {
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    setAiState("idle");
    setAiSuggestions([]);
    setAiPicked([]);
    setAiError("");
  }, [selectedId, noteId]);

  useEffect(() => {
    return () => aiAbortRef.current?.abort();
  }, []);

  /** 手机端首次打开只展开到一级分支，点箭头再往下看 */
  useEffect(() => {
    if (!isMobile || mobileCollapsedNoteRef.current === noteId) return;
    mobileCollapsedNoteRef.current = noteId;
    const next = new Set<string>();
    parsed.root.children.forEach((child) => {
      if (child.children.length) next.add(child.id);
    });
    setCollapsed(next);
  }, [isMobile, noteId, parsed.root]);

  /** 舞台尺寸：观察编辑器区域变化 */
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setStage({ w: Math.round(rect.width), h: Math.round(rect.height) });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [isMobile]);

  /** 首次进入 / 切换笔记时适应画布；改字不重置视野，只有显式操作才重新适配 */
  useEffect(() => {
    if (!stage.w || !stage.h) return;
    const first = fittedNoteRef.current !== noteId;
    const resized =
      Math.abs(fittedSizeRef.current.w - stage.w) > 24 ||
      Math.abs(fittedSizeRef.current.h - stage.h) > 24;
    // 用户手动缩放 / 平移过就不再自动改视野；窗口尺寸变化时如果没动过则重新适配
    if (!first && !fitRequestRef.current && (!resized || interactedRef.current)) return;
    fittedNoteRef.current = noteId;
    fittedSizeRef.current = { w: stage.w, h: stage.h };
    fitRequestRef.current = false;
    const next = computeFit();
    if (!next) return;
    interactedRef.current = false;
    setView(next);
  }, [computeFit, noteId, stage.w, stage.h]);

  const fitView = useCallback(() => {
    const next = computeFit();
    if (!next) return;
    interactedRef.current = false;
    setView(next);
  }, [computeFit]);

  const zoomBy = useCallback(
    (factor: number) => {
      const cx = stage.w / 2;
      const cy = stage.h / 2;
      interactedRef.current = true;
      setView((current) => {
        const scale = clamp(current.s * factor, MIN_SCALE, MAX_SCALE);
        const ratio = scale / current.s;
        return {
          s: scale,
          x: cx - (cx - current.x) * ratio,
          y: cy - (cy - current.y) * ratio,
        };
      });
    },
    [stage.h, stage.w],
  );

  /** 滚轮平移；⌘ / Ctrl + 滚轮缩放 */
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      interactedRef.current = true;
      const rect = el.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      if (event.ctrlKey || event.metaKey) {
        const factor = Math.exp(-event.deltaY * 0.0022);
        setView((current) => {
          const scale = clamp(current.s * factor, MIN_SCALE, MAX_SCALE);
          const ratio = scale / current.s;
          return {
            s: scale,
            x: px - (px - current.x) * ratio,
            y: py - (py - current.y) * ratio,
          };
        });
      } else {
        setView((current) => ({
          ...current,
          x: current.x - event.deltaX,
          y: current.y - event.deltaY,
        }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    const target = event.target as HTMLElement;
    if (target.closest(".note-map-node, .note-map-inspector, button, input")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    panRef.current = {
      id: event.pointerId,
      sx: event.clientX,
      sy: event.clientY,
      vx: viewRef.current.x,
      vy: viewRef.current.y,
      moved: false,
    };
    setPanning(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.id !== event.pointerId) return;
    const dx = event.clientX - pan.sx;
    const dy = event.clientY - pan.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) pan.moved = true;
    if (!pan.moved) return;
    interactedRef.current = true;
    setView((current) => ({ ...current, x: pan.vx + dx, y: pan.vy + dy }));
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.id !== event.pointerId) return;
    panRef.current = null;
    setPanning(false);
    if (!pan.moved) setSelectedId(null);
  };

  const navigate = useCallback(
    (key: string) => {
      if (!selected) return;
      if (key === "ArrowLeft") {
        const parentId = layout.parentOf.get(selected.node.id);
        if (parentId) selectById(parentId);
        return;
      }
      if (key === "ArrowRight") {
        const child = selected.kids[0];
        if (child) selectById(child.node.id);
        return;
      }
      const index = layout.nodes.findIndex((item) => item.node.id === selected.node.id);
      const target = key === "ArrowDown" ? layout.nodes[index + 1] : layout.nodes[index - 1];
      if (target) selectById(target.node.id);
    },
    [layout, selectById, selected],
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (editingId) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "z" && undo) {
      event.preventDefault();
      undoEdit();
      return;
    }
    if (event.key === "Escape") {
      setSelectedId(null);
      return;
    }
    if (!selectedNode) return;
    if (event.key === "F2") {
      event.preventDefault();
      beginEdit(selectedNode);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      addChild(selectedNode);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      addSibling(selectedNode);
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      removeNode(selectedNode);
      return;
    }
    if (event.key.startsWith("Arrow")) {
      event.preventDefault();
      navigate(event.key);
    }
  };

  const runAIExpand = useCallback(
    async (node: MapNode) => {
      const settings = useUI.getState().ai;
      if (!isAIConfigured(settings)) {
        setAiState("error");
        setAiError("还没有配置 AI。到「设置 → AI 模型」填一下 Key，或者接一个本地模型。");
        return;
      }
      aiAbortRef.current?.abort();
      const controller = new AbortController();
      aiAbortRef.current = controller;
      setAiState("loading");
      setAiError("");
      setAiSuggestions([]);
      setAiPicked([]);
      try {
        const raw = await completeChat({
          settings,
          messages: [
            {
              role: "system",
              content:
                "你是 Lafei 的结构助手。你的任务是把一个笔记节点展开成更具体、可继续写的子要点。只输出要点本身，不要复述上下文。",
            },
            { role: "user", content: `${buildAIContext(node, content, title)}\n\n${AI_INSTRUCTION}` },
          ],
          signal: controller.signal,
          temperature: 0.55,
          maxTokens: 500,
        });
        if (controller.signal.aborted) return;
        const existing = new Set(node.children.map((child) => child.text));
        const suggestions = parseAISuggestions(raw).filter((line) => !existing.has(line));
        if (!suggestions.length) {
          setAiState("error");
          setAiError("AI 没有给出可用的新要点。换个节点，或再试一次。");
          return;
        }
        setAiSuggestions(suggestions);
        setAiPicked(suggestions.map(() => true));
        setAiState("preview");
      } catch (error) {
        if (controller.signal.aborted) return;
        setAiState("error");
        setAiError(
          error instanceof AIError ? error.message : "AI 展开时出了点问题，稍后再试。",
        );
      } finally {
        if (aiAbortRef.current === controller) aiAbortRef.current = null;
      }
    },
    [content, title],
  );

  const cancelAI = useCallback(() => {
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    setAiState("idle");
    setAiSuggestions([]);
    setAiPicked([]);
    setAiError("");
  }, []);

  const writeAISuggestions = useCallback(
    (node: MapNode) => {
      const picked = aiSuggestions.filter((_, index) => aiPicked[index]);
      if (!picked.length) return;
      const result = insertChildren(content, node, picked);
      if (result.content === content) return;
      applyEdit(result.content, `已写入 ${picked.length} 个 AI 子节点`);
      setPending({ line: result.line, edit: false });
      cancelAI();
    },
    [aiPicked, aiSuggestions, applyEdit, cancelAI, content],
  );

  const canReorder = useCallback(
    (dragged: MapNode | undefined, target: MapNode | undefined) => {
      if (!dragged || !target || dragged.id === target.id) return false;
      if (dragged.kind === "root" || target.kind === "root") return false;
      if (!dragged.parent || dragged.parent.id !== target.parent?.id) return false;
      if ((dragged.kind === "heading") !== (target.kind === "heading")) return false;
      if (dragged.kind === "heading" ? dragged.level !== target.level : dragged.indent !== target.indent) return false;
      if (target.line >= dragged.line && target.line <= dragged.endLine) return false;
      return true;
    },
    [],
  );

  const handleDragStart = (event: React.DragEvent<HTMLDivElement>, node: MapNode) => {
    if (editingId === node.id || node.kind === "root") {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", node.id);
    draggingRef.current = node.id;
    setDraggingId(node.id);
    setSelectedId(node.id);
    setDropTarget(null);
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>, node: MapNode) => {
    const currentId = draggingRef.current ?? draggingId;
    const dragged = currentId ? parsedById.get(currentId) : undefined;
    if (!canReorder(dragged, node)) {
      if (dropTarget?.id === node.id) setDropTarget(null);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const position: SiblingDrop = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    setDropTarget((current) =>
      current?.id === node.id && current.position === position ? current : { id: node.id, position },
    );
  };

  const finishDrag = () => {
    draggingRef.current = null;
    setDraggingId(null);
    setDropTarget(null);
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>, target: MapNode) => {
    event.preventDefault();
    const currentId = draggingRef.current ?? draggingId;
    const dragged = currentId ? parsedById.get(currentId) : undefined;
    if (!canReorder(dragged, target) || !dragged) {
      finishDrag();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const position: SiblingDrop = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    const result = moveSibling(content, dragged, target, position);
    if (result) {
      applyEdit(result.content, "已移动节点");
      setPending({ line: result.line, edit: false });
    }
    finishDrag();
  };

  const readPalette = (): MapExportPalette => {
    const style = getComputedStyle(document.documentElement);
    const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
    return {
      card: token("--wb-card", "#ffffff"),
      line: token("--wb-line", "#e1e5db"),
      ink: token("--wb-ink", "#151814"),
      ink2: token("--wb-ink-2", "#3b4139"),
      muted: token("--wb-muted", "#6b7168"),
      faint: token("--wb-faint", "#9aa096"),
      green: token("--wb-green", "#1f5c43"),
      greenSolid: token("--wb-green-solid", "#1f5c43"),
      chip: token("--wb-chip", "#f0f2eb"),
      accent: token("--wb-green", "#1f5c43"),
    };
  };

  const saveBytes = async (bytes: Uint8Array, filename: string, kind: "png" | "svg") => {
    if (isTauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      const path = await invoke<string | null>("save_binary_file", {
        filename,
        contents: Array.from(bytes),
        kind,
      });
      return Boolean(path);
    }
    const blob = new Blob(
      [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
      { type: kind === "png" ? "image/png" : "image/svg+xml" },
    );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    return true;
  };

  const exportMap = async (format: "png" | "svg") => {
    if (exportRef.current) exportRef.current.open = false;
    try {
      const { svg, width, height } = buildMapSvg(layout, title, tags, readPalette());
      const safeTitle =
        (title.trim() || "未命名笔记").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 60) || "未命名笔记";
      const filename = `${safeTitle}-脑图.${format}`;
      const pixelScale = Math.max(1, Math.min(2, Math.sqrt(24_000_000 / Math.max(1, width * height))));
      const bytes =
        format === "svg"
          ? new TextEncoder().encode(svg)
          : await svgToPng(svg, width, height, pixelScale);
      const saved = await saveBytes(bytes, filename, format);
      if (saved) toast(`已导出 ${format.toUpperCase()}`, "success");
    } catch {
      toast("导出失败，请重试", "error");
    }
  };

  const sourceLine = selectedNode ? nodeSourceLine(selectedNode) : "";
  const nodeCount = Math.max(0, parsed.total - 1);

  return (
    <div className={cn("note-map", panning && "is-panning")}>
      <div className="note-map-toolbar">
        <div className="note-map-tools">
          <span className="note-map-tool-label">布局</span>
          <span className="note-map-static">右向</span>
          <span className="note-map-tool-divider" />
          <button
            type="button"
            className={cn("note-map-tool", includeLeaves && "is-active")}
            onClick={() => {
              fitRequestRef.current = true;
              setIncludeLeaves((current) => !current);
            }}
            title={includeLeaves ? "只显示标题，收起列表" : "显示标题和列表"}
            aria-pressed={includeLeaves}
          >
            <ListTree size={14} />
            <span>{includeLeaves ? "标题 + 列表" : "仅标题"}</span>
          </button>
          <span className="note-map-tool-divider" />
          <button type="button" className="note-map-tool" onClick={expandAll} title="展开全部分支">
            <ChevronsUpDown size={14} />
            <span>展开全部</span>
          </button>
          <button type="button" className="note-map-tool" onClick={collapseToTwo} title="只保留前两级">
            <ChevronsDownUp size={14} />
            <span>折叠两级</span>
          </button>
        </div>
        <div className="note-map-tools note-map-tools-right">
          <span className="note-map-node-count">
            {parsed.truncated ? "结构较大 · 已截断" : `${nodeCount} 个节点`}
          </span>
          <details className="note-map-export" ref={exportRef}>
            <summary title="导出脑图">
              <Download size={14} />
              <span>导出</span>
            </summary>
            <div className="note-map-export-menu">
              <button type="button" onClick={() => void exportMap("png")}>
                PNG 图片
              </button>
              <button type="button" onClick={() => void exportMap("svg")}>
                SVG 矢量图
              </button>
            </div>
          </details>
          <button type="button" className="note-map-icon" onClick={() => zoomBy(0.85)} title="缩小">
            <Minus size={14} />
          </button>
          <span className="note-map-zoom">{Math.round(view.s * 100)}%</span>
          <button type="button" className="note-map-icon" onClick={() => zoomBy(1.18)} title="放大">
            <Plus size={14} />
          </button>
          <button type="button" className="note-map-icon" onClick={fitView} title="适应画布">
            <Maximize2 size={14} />
          </button>
        </div>
      </div>

      <div className="note-map-body">
        <div
          ref={stageRef}
          className={cn("note-map-stage", panning && "is-panning")}
          tabIndex={0}
          role="application"
          aria-label="笔记脑图"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={handleKeyDown}
        >
          <div className="note-map-note">
            <span className="note-map-pulse" />
            <b>自动生成</b>· 随正文更新
          </div>

          <div
            className="note-map-world"
            style={{
              width: layout.width,
              height: layout.height,
              transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.s})`,
            }}
          >
            <svg
              className="note-map-edges"
              width={layout.width}
              height={layout.height}
              aria-hidden="true"
            >
              {layout.edges.map((edge) => (
                <path
                  key={edge.id}
                  d={edge.d}
                  className={cn("note-map-edge", edge.parentId === selectedId && "is-active")}
                  style={{ "--map-edge": edge.accent } as CSSProperties}
                />
              ))}
            </svg>

            {layout.nodes.map((item) => {
              const node = item.node;
              const editing = editingId === node.id;
              const isSelected = selectedId === node.id;
              return (
                <div
                  key={node.id}
                  className={cn(
                    "note-map-node",
                    `is-${node.kind}`,
                    isSelected && "is-selected",
                    editing && "is-editing",
                    node.kind === "task" && node.checked && "is-done",
                    draggingId === node.id && "is-dragging",
                    dropTarget?.id === node.id && `is-drop-${dropTarget.position}`,
                  )}
                  style={{ ...selectedStyle(node), left: item.x, top: item.y, width: item.w, height: item.h }}
                  title={node.text}
                  draggable={node.kind !== "root" && !editing}
                  onDragStart={(event) => handleDragStart(event, node)}
                  onDragOver={(event) => handleDragOver(event, node)}
                  onDragLeave={(event) => {
                    if (dropTarget?.id === node.id && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      setDropTarget(null);
                    }
                  }}
                  onDrop={(event) => handleDrop(event, node)}
                  onDragEnd={finishDrag}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    setSelectedId(node.id);
                    stageRef.current?.focus({ preventScroll: true });
                  }}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    beginEdit(node);
                  }}
                >
                  {node.kind === "root" ? (
                    <>
                      <span className="note-map-kicker">笔记 · NOTE</span>
                      {editing ? (
                        <input
                          className="note-map-input note-map-root-input"
                          value={editValue}
                          autoFocus
                          onFocus={(event) => event.currentTarget.select()}
                          onChange={(event) => setEditValue(event.target.value)}
                          onBlur={commitEdit}
                          onKeyDown={handleEditKeyDown}
                          aria-label="笔记标题"
                        />
                      ) : (
                        <span className="note-map-root-title">{node.text}</span>
                      )}
                    </>
                  ) : (
                    <>
                      {node.kind === "task" ? (
                        <button
                          type="button"
                          className={cn("note-map-check", node.checked && "is-done")}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleTask(node);
                          }}
                          aria-label={node.checked ? "标记未完成" : "标记完成"}
                        >
                          {node.checked ? <Check size={9} /> : null}
                        </button>
                      ) : (
                        <span className="note-map-dot" />
                      )}
                      {editing ? (
                        <input
                          className="note-map-input"
                          value={editValue}
                          autoFocus
                          onFocus={(event) => event.currentTarget.select()}
                          onChange={(event) => setEditValue(event.target.value)}
                          onBlur={commitEdit}
                          onKeyDown={handleEditKeyDown}
                          aria-label="节点文字"
                        />
                      ) : (
                        <span className="note-map-text">{node.text}</span>
                      )}
                      {item.hiddenCount > 0 && (
                        <span className="note-map-count">+{item.hiddenCount}</span>
                      )}
                      {item.hasChildren && (
                        <button
                          type="button"
                          className="note-map-collapse"
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleCollapse(node.id);
                          }}
                          aria-label={item.collapsed ? "展开节点" : "收起节点"}
                        >
                          {item.collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                        </button>
                      )}
                    </>
                  )}
                </div>
              );
            })}

            {selected && !editingId && (
              <div
                className="note-map-node-menu"
                style={{
                  left: Math.max(4, Math.min(layout.width - 164, selected.x + selected.w / 2 - 78)),
                  top: Math.max(6, selected.y - 38),
                }}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <button type="button" onClick={() => addChild(selected.node)}>
                  <Plus size={11} />子节点
                </button>
                {selected.node.kind !== "root" && (
                  <button type="button" onClick={() => addSibling(selected.node)}>
                    <Plus size={11} />同级
                  </button>
                )}
                {selected.node.kind !== "root" && (
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => removeNode(selected.node)}
                    title="删除节点"
                    aria-label="删除节点"
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            )}
          </div>

          {layout.nodes.length === 1 && (
            <div className="note-map-empty">
              <Network size={20} />
              <p>这篇笔记还没有结构。</p>
              <span>写几个标题或列表，脑图会自动长出来。</span>
              <button type="button" onClick={() => onJumpToSource(1)}>
                去写正文
              </button>
            </div>
          )}

          {undo && (
            <div className="note-map-undo" role="status">
              <span className="note-map-undo-dot" />
              <span>{undo.message}</span>
              <button
                type="button"
                onClick={() => {
                  undoEdit();
                  window.setTimeout(focusStage, 0);
                }}
              >
                撤销
              </button>
            </div>
          )}

          {!isMobile && (
            <div className="note-map-hint">
              <span><b>拖动</b>排序</span>
              <span className="note-map-hint-sep" />
              <span><kbd>双击</kbd>改名</span>
              <span className="note-map-hint-sep" />
              <span><kbd>Tab</kbd>子节点</span>
              <span className="note-map-hint-sep" />
              <span><kbd>Enter</kbd>同级</span>
              <span className="note-map-hint-sep" />
              <span><kbd>⌘⇧M</kbd>回正文</span>
            </div>
          )}
        </div>

        {!isMobile && (
          <aside className="note-map-inspector" aria-label="节点详情">
            {selectedNode && selected ? (
              <>
                <div className="note-map-ins-head">
                  <div className="note-map-ins-headings">
                    <span className="note-map-ins-kicker">节点详情</span>
                    <h3>{selectedNode.kind === "root" ? title || "未命名笔记" : selectedNode.text}</h3>
                    <div className="note-map-ins-meta">
                      <span className="note-map-ins-type">{mapNodeTypeLabel(selectedNode)}</span>
                      {selectedNode.line > 0 && <span>正文第 {selectedNode.line} 行</span>}
                      <span>{selectedNode.children.length} 个子节点</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="note-map-ins-close"
                    onClick={() => setSelectedId(null)}
                    aria-label="关闭节点详情"
                  >
                    <X size={14} />
                  </button>
                </div>

                <div className="note-map-ins-scroll">
                  {selectedNode.line > 0 && (
                    <>
                      <div className="note-map-ins-label">正文来源</div>
                      <div className="note-map-source">
                        <span className="note-map-source-line">{selectedNode.line}</span>
                        <code>{sourceLine || " "}</code>
                      </div>
                    </>
                  )}

                  {selectedNode.note && (
                    <>
                      <div className="note-map-ins-label">备注（正文段落）</div>
                      <p className="note-map-ins-note">{selectedNode.note}</p>
                    </>
                  )}

                  {selectedNode.children.length > 0 && (
                    <>
                      <div className="note-map-ins-label">子节点 · {selectedNode.children.length}</div>
                      <div className="note-map-children">
                        {selectedNode.children.map((child) => (
                          <button
                            key={child.id}
                            type="button"
                            onClick={() => selectById(child.id)}
                          >
                            <span className={cn("note-map-child-dot", child.kind === "heading" && "is-heading")} />
                            <span>{child.text}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {selectedNode.kind !== "root" && (
                    <div className={cn("note-map-ai", aiState === "error" && "is-error")}>
                      <div className="note-map-ai-head">
                        <Sparkles size={12} />
                        <span>AI 展开这个分支</span>
                      </div>

                      {aiState === "loading" ? (
                        <div className="note-map-ai-loading">
                          <Loader2 size={12} className="spin" />
                          正在读这段上下文…
                        </div>
                      ) : aiState === "preview" ? (
                        <>
                          <p className="note-map-ai-hint">勾选要写进正文的要点：</p>
                          <div className="note-map-ai-list">
                            {aiSuggestions.map((line, index) => (
                              <label className="note-map-ai-item" key={`${index}-${line}`}>
                                <input
                                  type="checkbox"
                                  checked={aiPicked[index] ?? false}
                                  onChange={(event) =>
                                    setAiPicked((current) => {
                                      const next = [...current];
                                      next[index] = event.target.checked;
                                      return next;
                                    })
                                  }
                                />
                                <span>{line}</span>
                              </label>
                            ))}
                          </div>
                          <div className="note-map-ai-actions">
                            <button
                              type="button"
                              className="is-primary"
                              disabled={!aiPicked.some(Boolean)}
                              onClick={() => writeAISuggestions(selectedNode)}
                            >
                              写入 {aiPicked.filter(Boolean).length} 条
                            </button>
                            <button type="button" onClick={cancelAI}>
                              取消
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <p className="note-map-ai-hint">
                            基于当前上下文补 3–5 个子要点，先预览，确认后写成列表。
                          </p>
                          {aiState === "error" && <p className="note-map-ai-error">{aiError}</p>}
                          <button
                            type="button"
                            className="note-map-ai-run"
                            onClick={() => void runAIExpand(selectedNode)}
                          >
                            {aiState === "error" ? "再试一次" : "生成 3 个要点"}
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  <div className="note-map-ins-actions">
                    {selectedNode.line > 0 && (
                      <button type="button" onClick={() => onJumpToSource(selectedNode.line)}>
                        定位正文
                      </button>
                    )}
                    {selectedNode.kind !== "root" && (
                      <button type="button" onClick={() => void convertTask(selectedNode)}>
                        转为任务
                      </button>
                    )}
                    {selectedNode.kind !== "root" && (
                      <button
                        type="button"
                        className="is-danger"
                        onClick={() => removeNode(selectedNode)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="note-map-ins-empty">
                <Network size={18} />
                <p>选中一个节点</p>
                <span>查看它来自正文哪一行，或者直接在图上改。</span>
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
