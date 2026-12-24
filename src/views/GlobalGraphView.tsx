import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowUpRight, FileText, Focus, Maximize2, Minus, Network, PanelLeftClose, PanelLeftOpen, Plus, Search, SlidersHorizontal, Unplug, X } from "lucide-react";
import { db } from "../db";
import { useUI } from "../store/ui";
import { extractWikiLinks, excerpt, noteTitle } from "../lib/util";
import { tagsOf } from "../lib/tags";
import { cn } from "../lib/util";
import type { Note } from "../types";
import "./globalGraph.css";

interface Point { x: number; y: number }
interface GraphNode extends Point {
  note: Note;
  linksOut: string[];
  linksIn: string[];
  degree: number;
}
interface GraphEdge { source: string; target: string }
type NodePositions = Record<string, Point>;

const WORLD = { width: 1200, height: 760 };
const NODE_W = 184;
const NODE_H = 70;

function normalize(value: string) {
  return value.trim().toLocaleLowerCase();
}

function hash(value: string) {
  let result = 0;
  for (let index = 0; index < value.length; index += 1) result = (result * 31 + value.charCodeAt(index)) >>> 0;
  return result;
}

function buildGraph(notes: Note[]): { nodes: GraphNode[]; edges: GraphEdge[]; dangling: string[] } {
  const sorted = notes.slice().sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const byTitle = new Map<string, Note>();
  sorted.forEach((note) => {
    const title = noteTitle(note.title);
    if (!byTitle.has(normalize(title))) byTitle.set(normalize(title), note);
  });
  const links = new Map<string, Set<string>>();
  const dangling = new Set<string>();
  for (const note of sorted) {
    const outgoing = new Set<string>();
    for (const target of extractWikiLinks(note.content)) {
      const linked = byTitle.get(normalize(target));
      if (linked && linked.id !== note.id) outgoing.add(linked.id);
      else if (!linked && normalize(target) !== normalize(noteTitle(note.title))) dangling.add(target);
    }
    links.set(note.id, outgoing);
  }
  const incoming = new Map<string, string[]>();
  sorted.forEach((note) => incoming.set(note.id, []));
  const edges: GraphEdge[] = [];
  links.forEach((targets, source) => {
    targets.forEach((target) => {
      edges.push({ source, target });
      incoming.get(target)?.push(source);
    });
  });
  // 稳定的同心圆布局。它保持每次打开图谱时节点位置可预测，且不会因笔记数量增长触发 O(n²) 的物理模拟。
  const positions = new Map<string, Point>();
  const ranked = sorted.slice().sort((a, b) => {
    const degreeA = (links.get(a.id)?.size ?? 0) + (incoming.get(a.id)?.length ?? 0);
    const degreeB = (links.get(b.id)?.size ?? 0) + (incoming.get(b.id)?.length ?? 0);
    return degreeB - degreeA || a.createdAt - b.createdAt || a.id.localeCompare(b.id);
  });
  ranked.forEach((note, index) => {
    if (index === 0) {
      positions.set(note.id, { x: WORLD.width / 2, y: WORLD.height / 2 });
      return;
    }
    const ring = Math.floor((index - 1) / 10);
    const slot = (index - 1) % 10;
    const slots = Math.min(10, Math.max(6, Math.ceil(Math.min(ranked.length - ring * 10, 10))));
    const angle = (slot / slots) * Math.PI * 2 + ((hash(note.id) % 20) / 20) * 0.18;
    const radius = 190 + ring * 132;
    positions.set(note.id, {
      x: Math.min(WORLD.width - NODE_W / 2 - 34, Math.max(NODE_W / 2 + 34, WORLD.width / 2 + Math.cos(angle) * radius)),
      y: Math.min(WORLD.height - NODE_H / 2 - 34, Math.max(NODE_H / 2 + 34, WORLD.height / 2 + Math.sin(angle) * radius)),
    });
  });
  const nodes = sorted.map((note) => {
    const linksOut = [...(links.get(note.id) ?? [])];
    const linksIn = incoming.get(note.id) ?? [];
    return { note, ...positions.get(note.id)!, linksOut, linksIn, degree: linksOut.length + linksIn.length };
  });
  return { nodes, edges, dangling: [...dangling].sort((a, b) => a.localeCompare(b, "zh-Hans-CN")) };
}

function edgePath(source: GraphNode, target: GraphNode) {
  const goesRight = target.x >= source.x;
  const sourceX = source.x + (goesRight ? NODE_W / 2 : -NODE_W / 2);
  const targetX = target.x - (goesRight ? NODE_W / 2 : -NODE_W / 2);
  const middle = (sourceX + targetX) / 2;
  return `M ${sourceX} ${source.y} C ${middle} ${source.y}, ${middle} ${target.y}, ${targetX} ${target.y}`;
}

export function GlobalGraphView() {
  const notes = useLiveQuery(() => db.notes.toArray(), [], []);
  const openNote = useUI((state) => state.openNote);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [scope, setScope] = useState<"global" | 1 | 2>("global");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [view, setView] = useState({ x: 0, y: 0, s: 0.82 });
  const [nodePositions, setNodePositions] = useState<NodePositions>({});
  const stageRef = useRef<HTMLDivElement | null>(null);
  const panRef = useRef<{ id: number; x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const nodeDragRef = useRef<{ id: string; pointerId: number; x: number; y: number; startX: number; startY: number; moved: boolean } | null>(null);
  const suppressNodeClickRef = useRef(false);
  const fittedRef = useRef(false);
  const graph = useMemo(() => buildGraph(notes), [notes]);
  const selected = graph.nodes.find((node) => node.note.id === selectedId) ?? null;
  const allTags = useMemo(() => [...new Set(notes.flatMap((note) => tagsOf(note)))].sort((a, b) => a.localeCompare(b, "zh-Hans-CN")), [notes]);
  const matches = useMemo(() => {
    const needle = normalize(query);
    return new Set(graph.nodes.filter((node) => {
      if (!needle) return true;
      const searchable = [noteTitle(node.note.title), node.note.content, ...tagsOf(node.note)].join(" ");
      return normalize(searchable).includes(needle);
    }).map((node) => node.note.id));
  }, [graph.nodes, query]);
  const visibleIds = useMemo(() => {
    const filtered = graph.nodes.filter((node) => (!tag || tagsOf(node.note).some((item) => normalize(item) === normalize(tag))) && matches.has(node.note.id));
    if (!selectedId || scope === "global") return new Set(filtered.map((node) => node.note.id));
    const center = graph.nodes.find((node) => node.note.id === selectedId);
    if (!center) return new Set(filtered.map((node) => node.note.id));
    const allowed = new Set([selectedId]);
    let frontier = [selectedId];
    for (let depth = 0; depth < scope; depth += 1) {
      const next: string[] = [];
      graph.edges.forEach((edge) => {
        if (frontier.includes(edge.source) && !allowed.has(edge.target)) { allowed.add(edge.target); next.push(edge.target); }
        if (frontier.includes(edge.target) && !allowed.has(edge.source)) { allowed.add(edge.source); next.push(edge.source); }
      });
      frontier = next;
    }
    return new Set(filtered.filter((node) => allowed.has(node.note.id)).map((node) => node.note.id));
  }, [graph.edges, graph.nodes, matches, scope, selectedId, tag]);
  const visibleEdges = graph.edges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target));
  const displayNodes = graph.nodes.map((node) => ({ ...node, ...(nodePositions[node.note.id] ?? { x: node.x, y: node.y }) }));
  const displayNodeMap = new Map(displayNodes.map((node) => [node.note.id, node]));
  const fitView = () => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    const visibleNodes = displayNodes.filter((node) => visibleIds.has(node.note.id));
    const nodes = visibleNodes.length > 0 ? visibleNodes : displayNodes;
    if (nodes.length === 0) return false;
    const minX = Math.min(...nodes.map((node) => node.x - NODE_W / 2));
    const maxX = Math.max(...nodes.map((node) => node.x + NODE_W / 2));
    const minY = Math.min(...nodes.map((node) => node.y - NODE_H / 2));
    const maxY = Math.max(...nodes.map((node) => node.y + NODE_H / 2));
    const contentWidth = Math.max(NODE_W, maxX - minX);
    const contentHeight = Math.max(NODE_H, maxY - minY);
    const s = Math.min(1.35, Math.max(0.35, Math.min((rect.width - 96) / contentWidth, (rect.height - 96) / contentHeight)));
    setView({
      s,
      x: (rect.width - (minX + maxX) * s) / 2,
      y: (rect.height - (minY + maxY) * s) / 2,
    });
    return true;
  };
  useEffect(() => {
    if (fittedRef.current || graph.nodes.length === 0) return;
    const stage = stageRef.current;
    if (!stage) return;
    const tryFit = () => {
      if (!fittedRef.current && fitView()) fittedRef.current = true;
    };
    tryFit();
    const observer = new ResizeObserver(tryFit);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [displayNodes.length]);
  const zoom = (factor: number) => setView((current) => ({ ...current, s: Math.min(1.5, Math.max(0.35, current.s * factor)) }));
  const zoomAt = (factor: number, clientX: number, clientY: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const current = view;
    const nextScale = Math.min(1.5, Math.max(0.35, current.s * factor));
    if (nextScale === current.s) return;
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;
    const worldX = (localX - current.x) / current.s;
    const worldY = (localY - current.y) / current.s;
    setView({
      s: nextScale,
      x: localX - worldX * nextScale,
      y: localY - worldY * nextScale,
    });
  };
  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (event.ctrlKey) return;
    event.preventDefault();
    const factor = Math.pow(0.92, event.deltaY / 40);
    zoomAt(factor, event.clientX, event.clientY);
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest(".global-graph-node, .global-graph-inspector, button, input, select")) return;
    panRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan) return;
    pan.moved = pan.moved || Math.abs(event.clientX - pan.x) + Math.abs(event.clientY - pan.y) > 4;
    setView((current) => ({ ...current, x: pan.vx + event.clientX - pan.x, y: pan.vy + event.clientY - pan.y }));
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panRef.current && event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    panRef.current = null;
  };
  const onNodePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, node: GraphNode) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    nodeDragRef.current = { id: node.note.id, pointerId: event.pointerId, x: event.clientX, y: event.clientY, startX: node.x, startY: node.y, moved: false };
    setSelectedId(node.note.id);
  };
  const onNodePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = nodeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    setNodePositions((current) => ({ ...current, [drag.id]: { x: drag.startX + dx / view.s, y: drag.startY + dy / view.s } }));
  };
  const onNodePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = nodeDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    suppressNodeClickRef.current = drag.moved;
    nodeDragRef.current = null;
  };
  const onNodeClick = (nodeId: string) => {
    if (suppressNodeClickRef.current) {
      suppressNodeClickRef.current = false;
      return;
    }
    setSelectedId(nodeId);
  };
  const openSelected = () => { if (selected) openNote(selected.note.id); };

  return (
    <section className="global-graph">
      <header className="global-graph-header" data-tauri-drag-region>
        <span className="eyebrow">知识图谱</span>
        <div className="global-graph-stats">
          <span><strong>{graph.nodes.length}</strong> 篇笔记</span>
          <span><strong>{graph.edges.length}</strong> 条连接</span>
          <span><strong>{graph.nodes.filter((node) => node.degree === 0).length}</strong> 篇孤立</span>
        </div>
      </header>
      <div className="global-graph-workspace">
        <button
          type="button"
          className="global-graph-filter-toggle"
          onClick={() => setFiltersOpen((current) => !current)}
          aria-label={filtersOpen ? "收起图谱筛选" : "展开图谱筛选"}
          title={filtersOpen ? "收起筛选" : "展开筛选"}
        >
          {filtersOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
          <span>{filtersOpen ? "收起" : "筛选"}</span>
        </button>
        <aside className={cn("global-graph-filters", !filtersOpen && "is-collapsed")}>
          <div className="global-graph-filter-heading"><SlidersHorizontal size={13} /><span>图谱筛选</span></div>
          <label className="global-graph-search"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索笔记" /></label>
          <label className="global-graph-select"><span>主题标签</span><select value={tag} onChange={(event) => setTag(event.target.value)}><option value="">全部标签</option>{allTags.map((item) => <option key={item} value={item}>#{item}</option>)}</select></label>
          <div className="global-graph-filter-label">查看范围</div>
          <div className="global-graph-scope" role="group" aria-label="查看范围">
            {[['global', '全局'], [1, '一层关系'], [2, '两层关系']].map(([value, label]) => <button key={String(value)} type="button" className={cn(scope === value && "is-active")} onClick={() => setScope(value as typeof scope)}>{label}</button>)}
          </div>
          <div className="global-graph-rule" />
          <div className="global-graph-filter-label">图谱提示</div>
          <p className="global-graph-help">点击节点查看它的入链和出链。双击节点打开笔记，拖动画布可以浏览全貌。</p>
          {graph.dangling.length > 0 && <div className="global-graph-dangling"><Unplug size={14} /><span>{graph.dangling.length} 个链接目标还没有笔记</span></div>}
        </aside>
        <div className="global-graph-main">
          <div className="global-graph-canvas-wrap">
            <div ref={stageRef} className="global-graph-canvas" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onWheel={onWheel}>
              <div className="global-graph-grid" />
              <div className="global-graph-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}>
                <svg className="global-graph-edges" viewBox={`0 0 ${WORLD.width} ${WORLD.height}`} aria-hidden="true">
                  <defs>
                    <marker id="global-graph-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="strokeWidth">
                      <path d="M 0 0 L 7 3.5 L 0 7 z" fill="currentColor" />
                    </marker>
                  </defs>
                  {visibleEdges.map((edge) => { const source = displayNodeMap.get(edge.source); const target = displayNodeMap.get(edge.target); if (!source || !target) return null; return <path key={edge.source + "-" + edge.target} d={edgePath(source, target)} className={cn((selectedId === edge.source || selectedId === edge.target) && "is-active")} markerEnd="url(#global-graph-arrow)" />; })}
                </svg>
                {displayNodes.map((node) => {
                  const visible = visibleIds.has(node.note.id);
                  const related = selectedId === node.note.id || selected?.linksIn.includes(node.note.id) || selected?.linksOut.includes(node.note.id);
                  return <button key={node.note.id} type="button" className={cn("global-graph-node", visible ? "is-visible" : "is-muted", selectedId === node.note.id && "is-selected", selectedId && related && "is-related", node.degree === 0 && "is-orphan")} style={{ left: node.x - NODE_W / 2, top: node.y - NODE_H / 2 } as CSSProperties} onPointerDown={(event) => onNodePointerDown(event, node)} onPointerMove={onNodePointerMove} onPointerUp={onNodePointerUp} onPointerCancel={onNodePointerUp} onClick={() => onNodeClick(node.note.id)} onDoubleClick={() => openNote(node.note.id)} title={`拖动「${noteTitle(node.note.title)}」，双击打开笔记`}>
                    <span className="global-graph-port global-graph-port-left" aria-hidden="true" />
                    <span className="global-graph-port global-graph-port-right" aria-hidden="true" />
                    <span className="global-graph-node-copy"><strong>{noteTitle(node.note.title)}</strong><small>{node.degree ? `${node.degree} 条连接` : "还没有连接"}</small></span>
                  </button>;
                })}
              </div>
              {graph.nodes.length === 0 && <div className="global-graph-empty"><Network size={24} /><strong>还没有笔记</strong><span>新建几篇笔记后，这里会出现它们之间的关系。</span></div>}
              <div className="global-graph-canvas-tools"><button type="button" onClick={() => zoom(0.82)} title="缩小"><Minus size={14} /></button><span>{Math.round(view.s * 100)}%</span><button type="button" onClick={() => zoom(1.22)} title="放大"><Plus size={14} /></button><button type="button" className="global-graph-fit-button" onClick={fitView} title="适应窗口"><Maximize2 size={14} /><span>适应窗口</span></button></div>
              <div className="global-graph-canvas-note">{scope === "global" ? "全局视图" : selected ? `围绕「${noteTitle(selected.note.title)}」${scope} 层` : "先选择一个节点"}</div>
            </div>
          </div>
          <aside className={cn("global-graph-inspector", !selected && "is-empty")}>
            {selected ? <><div className="global-graph-inspector-head"><span className="eyebrow">节点详情</span><button type="button" onClick={() => setSelectedId(null)} aria-label="关闭详情"><X size={15} /></button></div><h2>{noteTitle(selected.note.title)}</h2><div className="global-graph-inspector-meta"><span>{selected.degree} 条连接</span><span>{selected.linksIn.length} 入链</span><span>{selected.linksOut.length} 出链</span></div>{tagsOf(selected.note).length > 0 && <div className="global-graph-inspector-tags">{tagsOf(selected.note).map((item) => <span key={item}>#{item}</span>)}</div>}<p>{excerpt(selected.note.content, 180) || "这篇笔记还没有正文。"}</p><div className="global-graph-inspector-section"><span>关联笔记</span>{[...new Set([...selected.linksIn, ...selected.linksOut])].slice(0, 6).map((id) => { const related = displayNodeMap.get(id); return related ? <button key={id} type="button" onClick={() => setSelectedId(id)}><span>{noteTitle(related.note.title)}</span><ArrowUpRight size={13} /></button> : null; })}</div><button type="button" className="global-graph-open" onClick={openSelected}><FileText size={14} /> 打开这篇笔记</button></> : <div className="global-graph-inspector-empty"><Focus size={20} /><strong>选择一个节点</strong><span>这里会显示它引用了谁，以及谁引用了它。</span></div>}
          </aside>
        </div>
      </div>
    </section>
  );
}
