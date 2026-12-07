/**
 * 笔记脑图（Note Mind Map）——Markdown 结构解析 + 右向布局。
 *
 * 设计原则：结构只存在正文里。标题是分支、列表是子节点、段落是备注，
 * 这里不保存任何旁路数据；编辑时也只替换 Markdown 的对应行。
 *
 * 解析结果里保留了 `prefix / rawText / suffix`，脑图改名时把它们拼回去，
 * 因此 `## `、缩进、`- [x] `、标题尾部闭合 `##` 都不会被破坏。
 */
import { cleanInlineText } from "./outline";

export type MapNodeKind = "root" | "heading" | "list" | "task";

export interface MapNode {
  id: string;
  kind: MapNodeKind;
  /** 1 基行号；根节点为 0 */
  line: number;
  /** 该节点在正文里的最后一行（标题为整节末尾，列表为子树末尾） */
  endLine: number;
  /** 标题层级；列表节点等于缩进量 */
  level: number;
  /** 列表缩进空格数；标题为 0 */
  indent: number;
  /** 原始列表标记，如 -、*、1. */
  marker: string;
  /** 脑图里显示的文字（已去 Markdown 记号） */
  text: string;
  /** 编辑时使用的原文（不含块级前缀） */
  rawText: string;
  /** 块级前缀，如 "## "、"- "、"  - [x] " */
  prefix: string;
  /** 块级后缀，主要是标题闭合的 " ##" */
  suffix: string;
  /** 待办状态 */
  checked?: boolean;
  /** 标题段落备注 */
  note?: string;
  /** 分支颜色 */
  accent?: string;
  children: MapNode[];
  parent: MapNode | null;
}

export interface ParsedNoteMap {
  root: MapNode;
  /** 含根节点的节点总数 */
  total: number;
  truncated: boolean;
  lineCount: number;
}

const MAX_NODES = 1200;
const BRANCH_COLORS = ["#6E8B7A", "#2F6B4F", "#5B7186", "#B57B24", "#A86B58", "#8A8F5C"];

const HEADING_RE = /^( {0,3})(#{1,6})[ \t]+(.*)$/;
const LIST_RE = /^([ \t]*)([-*+]|\d+[.)])[ \t]+(.*)$/;
const TASK_RE = /^\[([ xX])\][ \t]+(.*)$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_SUFFIX_RE = /([ \t]+#+[ \t]*)$/;

/** 1 个 Tab 按 4 个空格算，和常见 Markdown 渲染一致。 */
function indentWidth(raw: string): number {
  let width = 0;
  for (const char of raw) {
    if (char === " ") width += 1;
    else if (char === "\t") width += 4;
    else break;
  }
  return width;
}

function makeNode(partial: Omit<MapNode, "children" | "parent" | "endLine">): MapNode {
  return { ...partial, endLine: partial.line, children: [], parent: null };
}

function attach(parent: MapNode, node: MapNode) {
  node.parent = parent;
  parent.children.push(node);
}

/**
 * 把 Markdown 正文解析成节点树。
 *
 * - 围栏代码块里的 # / - 不参与解析
 * - 多个 H1 都是根的子节点；跳级标题挂到最近的上级
 * - 列表缩进决定层级；标题出现时列表栈清空
 * - 标题下的段落收进 `note`，不占脑图节点
 */
export function parseNoteToMap(content: string, title: string): ParsedNoteMap {
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  const root = makeNode({
    id: "root",
    kind: "root",
    line: 0,
    level: 0,
    indent: 0,
    marker: "",
    text: title.trim() || "未命名笔记",
    rawText: title,
    prefix: "",
    suffix: "",
  });

  const headings: MapNode[] = [];
  const headingStack: MapNode[] = [];
  let listStack: { node: MapNode; indent: number }[] = [];
  let currentHeading: MapNode | null = null;
  let fence: { marker: string; length: number } | null = null;
  let paragraph: string[] = [];
  let paragraphOwner: MapNode | null = null;
  let total = 1;
  let truncated = false;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const text = cleanInlineText(paragraph.join(" "));
    if (text && paragraphOwner) {
      paragraphOwner.note = paragraphOwner.note ? `${paragraphOwner.note} ${text}` : text;
    }
    paragraph = [];
    paragraphOwner = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNo = i + 1;
    const fenceMatch = FENCE_RE.exec(line);

    if (fence) {
      const closes =
        fenceMatch !== null &&
        fenceMatch[1][0] === fence.marker &&
        fenceMatch[1].length >= fence.length &&
        fenceMatch[2].trim() === "";
      if (closes) fence = null;
      continue;
    }

    if (fenceMatch) {
      flushParagraph();
      fence = { marker: fenceMatch[1][0], length: fenceMatch[1].length };
      continue;
    }

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      flushParagraph();
      if (total >= MAX_NODES) {
        truncated = true;
        break;
      }

      const leading = headingMatch[1];
      const hashes = headingMatch[2];
      const suffixMatch = HEADING_SUFFIX_RE.exec(headingMatch[3]);
      const suffix = suffixMatch?.[1] ?? "";
      const body = suffix ? headingMatch[3].slice(0, -suffix.length) : headingMatch[3];
      const rawText = body.replace(/[ \t]+$/, "");
      const level = hashes.length;

      while (headingStack.length && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      const parent = headingStack[headingStack.length - 1] ?? root;
      const node = makeNode({
        id: `h-${lineNo}`,
        kind: "heading",
        line: lineNo,
        level,
        indent: 0,
        marker: "",
        text: cleanInlineText(rawText) || "未命名标题",
        rawText,
        prefix: `${leading}${hashes} `,
        suffix,
      });
      attach(parent, node);
      headingStack.push(node);
      headings.push(node);
      currentHeading = node;
      listStack = [];
      total += 1;
      continue;
    }

    const listMatch = LIST_RE.exec(line);
    if (listMatch) {
      flushParagraph();
      if (total >= MAX_NODES) {
        truncated = true;
        break;
      }

      const leading = listMatch[1];
      const marker = listMatch[2];
      const indent = indentWidth(leading);
      let rest = listMatch[3];
      const taskMatch = TASK_RE.exec(rest);
      let checked: boolean | undefined;
      let taskPrefix = "";
      if (taskMatch) {
        checked = taskMatch[1].toLowerCase() === "x";
        rest = taskMatch[2];
        taskPrefix = `[${checked ? "x" : " "}] `;
      }
      const rawText = rest.replace(/[ \t]+$/, "");
      // 空的列表项（模板里只留了 1. / -）不进入脑图，避免出现一排「空白节点」
      if (!rawText.trim()) continue;

      while (listStack.length && listStack[listStack.length - 1].indent >= indent) {
        listStack.pop();
      }
      const parent = listStack[listStack.length - 1]?.node ?? currentHeading ?? root;
      const node = makeNode({
        id: `l-${lineNo}`,
        kind: checked === undefined ? "list" : "task",
        line: lineNo,
        level: indent,
        indent,
        marker,
        text: cleanInlineText(rawText) || "空白节点",
        rawText,
        prefix: `${leading}${marker} ${taskPrefix}`,
        suffix: "",
        checked,
      });
      attach(parent, node);
      listStack.push({ node, indent });
      total += 1;
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      continue;
    }

    // 引用、表格、分隔线、HTML 不进入脑图
    if (/^ {0,3}(>|\||<|(?:[-*_] *){3,})/.test(line)) {
      flushParagraph();
      continue;
    }

    // 4 空格以上缩进的普通行按代码 / 续行处理，不塞进备注
    if (indentWidth(line) >= 4) {
      flushParagraph();
      continue;
    }

    if (!paragraph.length) paragraphOwner = currentHeading ?? root;
    paragraph.push(line.trim());
  }

  flushParagraph();

  // 标题的 endLine = 下一同级/更高级标题前一行；删除分支时按整节删
  for (let i = 0; i < headings.length; i += 1) {
    const heading = headings[i];
    let end = lines.length;
    for (let j = i + 1; j < headings.length; j += 1) {
      if (headings[j].level <= heading.level) {
        end = headings[j].line - 1;
        break;
      }
    }
    heading.endLine = Math.max(heading.line, end);
  }

  const setListEnds = (node: MapNode): number => {
    let end = node.line;
    for (const child of node.children) {
      end = Math.max(end, setListEnds(child));
    }
    if (node.kind === "list" || node.kind === "task") node.endLine = end;
    return end;
  };
  setListEnds(root);
  root.endLine = lines.length;

  // 颜色按一级分支分配；只有一个一级分支时，按它的子分支分配
  const branches =
    root.children.length > 1
      ? root.children
      : root.children[0]?.children.length
        ? root.children[0].children
        : root.children;
  const paint = (node: MapNode, color: string) => {
    node.accent = color;
    node.children.forEach((child) => paint(child, color));
  };
  branches.forEach((branch, index) => paint(branch, BRANCH_COLORS[index % BRANCH_COLORS.length]));

  return { root, total, truncated, lineCount: lines.length };
}

/* ───────────────────────── edit helpers ───────────────────────── */

function eolOf(content: string) {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

function splitLines(content: string) {
  return content.split(/\r?\n/);
}

/** 只替换节点所在行，保留块级前缀 / 后缀。 */
export function replaceNodeText(content: string, node: MapNode, rawText: string): string {
  if (node.kind === "root") return content;
  const eol = eolOf(content);
  const lines = splitLines(content);
  const index = node.line - 1;
  const line = lines[index];
  if (line === undefined) return content;

  if (line.startsWith(node.prefix) && (!node.suffix || line.endsWith(node.suffix))) {
    lines[index] = `${node.prefix}${rawText}${node.suffix}`;
  } else {
    // 极端情况下（文件夹同步时外部改了这一行）退化为局部替换
    const at = node.rawText ? line.indexOf(node.rawText) : -1;
    lines[index] = at >= 0 ? line.slice(0, at) + rawText + line.slice(at + node.rawText.length) : line;
  }
  return lines.join(eol);
}

/** 在节点下方插入一个子节点，返回新行号（1 基）。 */
export function insertChild(content: string, node: MapNode, text = "新节点"): { content: string; line: number } {
  const eol = eolOf(content);
  const lines = splitLines(content);

  if (node.kind === "root") {
    // 根节点的新分支要和现有的一级标题同级：有 H1 就补 H1，没有就补 H2
    const headingLevels = node.children
      .filter((child) => child.kind === "heading")
      .map((child) => child.level);
    const level = headingLevels.length ? Math.min(...headingLevels) : 2;
    const heading = `${"#".repeat(level)} ${text}`;
    if (!content.trim()) return { content: heading, line: 1 };
    const prefix = lines.length && lines[lines.length - 1] !== "" ? [""] : [];
    const line = lines.length + prefix.length + 1;
    return {
      content: [...lines, ...prefix, heading].join(eol),
      line,
    };
  }

  let at: number;
  let nextLine: string;
  if (node.kind === "heading") {
    const hasHeadingChild = node.children.some((child) => child.kind === "heading");
    at = hasHeadingChild ? node.line : node.children.length ? node.children[node.children.length - 1].endLine : node.line;
    nextLine = `- ${text}`;
  } else {
    at = node.endLine;
    nextLine = `${" ".repeat(node.indent + 2)}- ${text}`;
  }

  const insertIndex = Math.min(Math.max(0, at), lines.length);
  lines.splice(insertIndex, 0, nextLine);
  return { content: lines.join(eol), line: insertIndex + 1 };
}

/** 在节点下方批量插入子节点（AI 展开用），返回第一行行号（1 基）。 */
export function insertChildren(
  content: string,
  node: MapNode,
  texts: string[],
): { content: string; line: number } {
  const clean = texts.map((text) => text.replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 8);
  if (!clean.length || node.kind === "root") return { content, line: node.line };
  const eol = eolOf(content);
  const lines = splitLines(content);

  let at: number;
  let indent: number;
  if (node.kind === "heading") {
    const hasHeadingChild = node.children.some((child) => child.kind === "heading");
    at = hasHeadingChild ? node.line : node.children.length ? node.children[node.children.length - 1].endLine : node.line;
    indent = 0;
  } else {
    at = node.endLine;
    indent = node.indent + 2;
  }

  const inserted = clean.map((text) => `${" ".repeat(indent)}- ${text}`);
  const insertIndex = Math.min(Math.max(0, at), lines.length);
  lines.splice(insertIndex, 0, ...inserted);
  return { content: lines.join(eol), line: insertIndex + 1 };
}

/** 在节点后面插入同级节点，返回新行号（1 基）。 */
export function insertSibling(content: string, node: MapNode, text = "新分支"): { content: string; line: number } {
  const eol = eolOf(content);
  const lines = splitLines(content);

  if (node.kind === "root") {
    return insertChild(content, node, text);
  }

  let at: number;
  let nextLine: string;
  if (node.kind === "heading") {
    at = node.endLine;
    const before = at > 0 && lines[at - 1] !== "" ? [""] : [];
    const after = at < lines.length && lines[at] !== "" ? [""] : [];
    nextLine = `${"#".repeat(node.level)} ${text}`;
    lines.splice(at, 0, ...before, nextLine, ...after);
    return { content: lines.join(eol), line: at + before.length + 1 };
  }

  at = node.endLine;
  const indent = " ".repeat(node.indent);
  nextLine = `${indent}${node.marker} ${text}`;
  lines.splice(at, 0, nextLine);
  return { content: lines.join(eol), line: at + 1 };
}

export type SiblingDrop = "before" | "after";

/**
 * 在同一个父节点下移动节点（拖拽排序）。
 * 只做同层移动：跨层改变结构需要重写整节缩进，留给后续。
 */
export function moveSibling(
  content: string,
  node: MapNode,
  target: MapNode,
  position: SiblingDrop,
): { content: string; line: number } | null {
  if (node.id === target.id || node.kind === "root" || target.kind === "root") return null;
  if (!node.parent || node.parent.id !== target.parent?.id) return null;
  if ((node.kind === "heading") !== (target.kind === "heading")) return null;
  // 标题只在同一层级之间移动；列表只在同一缩进之间移动，避免拖动后结构悄悄变父级
  if (node.kind === "heading" ? node.level !== target.level : node.indent !== target.indent) return null;
  if (target.line >= node.line && target.line <= node.endLine) return null;

  const eol = eolOf(content);
  const lines = splitLines(content);
  const start = node.line - 1;
  const end = Math.min(lines.length, node.endLine);
  let block = lines.slice(start, end);
  if (!block.length) return null;

  if (node.kind === "heading") {
    while (block.length && block[block.length - 1].trim() === "") block.pop();
  }
  if (!block.length) return null;

  const rest = [...lines.slice(0, start), ...lines.slice(end)];
  const removed = end - start;
  const targetStart = target.line - 1 - (target.line - 1 > start ? removed : 0);
  const targetEnd = target.endLine - (target.endLine > start ? removed : 0);
  const insertAt = position === "before" ? targetStart : targetEnd;

  const hadTrailingNewline = content.endsWith("\n");
  let at = Math.max(0, Math.min(insertAt, rest.length));
  if (node.kind === "heading") {
    // 标题节之间留一行空行，拖完不会粘在一起
    if (at > 0 && rest[at - 1]?.trim() !== "") {
      rest.splice(at, 0, "");
      at += 1;
    }
  }
  const insertedAt = at;
  rest.splice(at, 0, ...block);
  at += block.length;
  if (node.kind === "heading" && at < rest.length && rest[at]?.trim() !== "") {
    rest.splice(at, 0, "");
  }

  let next = rest.join(eol);
  if (hadTrailingNewline && !next.endsWith(eol)) next += eol;
  if (next === content) return null;
  return { content: next, line: insertedAt + 1 };
}

/** 删除节点（标题删整节，列表删子树），返回删除后的内容和建议选中的行。 */
export function deleteNode(content: string, node: MapNode): { content: string; line: number } | null {
  if (node.kind === "root") return null;
  const eol = eolOf(content);
  const lines = splitLines(content);
  const start = Math.max(0, node.line - 1);
  const end = Math.min(lines.length, Math.max(node.line, node.endLine));
  if (end <= start) return null;
  lines.splice(start, end - start);
  // 删完留下连续空行时合并，避免正文被掏出一个大洞
  while (start > 0 && start < lines.length && lines[start - 1] === "" && lines[start] === "") {
    lines.splice(start, 1);
  }
  const line = Math.min(lines.length, Math.max(1, start + 1));
  return { content: lines.join(eol), line };
}

/** 切换待办状态；非待办节点返回 null。 */
export function toggleTaskNode(content: string, node: MapNode): string | null {
  if (node.kind !== "task" || node.checked === undefined) return null;
  const eol = eolOf(content);
  const lines = splitLines(content);
  const index = node.line - 1;
  if (index < 0 || index >= lines.length) return null;
  const nextPrefix = node.prefix.replace(/\[[ xX]\]/, node.checked ? "[ ]" : "[x]");
  lines[index] = `${nextPrefix}${node.rawText}${node.suffix}`;
  return lines.join(eol);
}

/* ───────────────────────── layout ───────────────────────── */

export interface MapLayoutNode {
  node: MapNode;
  depth: number;
  x: number;
  y: number;
  w: number;
  h: number;
  subH: number;
  kids: MapLayoutNode[];
  hasChildren: boolean;
  hiddenCount: number;
  collapsed: boolean;
}

export interface MapLayoutEdge {
  id: string;
  d: string;
  accent: string;
  parentId: string;
}

export interface NoteMapLayout {
  nodes: MapLayoutNode[];
  edges: MapLayoutEdge[];
  width: number;
  height: number;
  byId: Map<string, MapLayoutNode>;
  parentOf: Map<string, string>;
}

export interface NoteMapLayoutOptions {
  includeLeaves?: boolean;
  collapsed?: Set<string>;
}

const HEADING_H = 42;
const LEAF_H = 38;
const ROOT_H = 78;
const ROOT_W = 224;

const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;

function estimateWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) {
    width += CJK_RE.test(char) ? fontSize : fontSize * 0.56;
  }
  return width;
}

function nodeWidth(node: MapNode): number {
  if (node.kind === "root") return ROOT_W;
  if (node.kind === "heading") {
    return Math.min(300, Math.max(140, estimateWidth(node.text, 12.5) + 74));
  }
  return Math.min(300, Math.max(132, estimateWidth(node.text, 11.5) + 42));
}

function nodeHeight(node: MapNode): number {
  if (node.kind === "root") return ROOT_H;
  if (node.kind === "heading") return HEADING_H;
  return LEAF_H;
}

/**
 * 右向 tidy tree：
 * - 先按子树高度分配纵向空间，父节点在自己的子树里垂直居中
 * - 每层取该层最宽节点作为列宽，列与列之间留 64px 连线空间
 */
export function layoutNoteMap(root: MapNode, options: NoteMapLayoutOptions = {}): NoteMapLayout {
  const includeLeaves = options.includeLeaves ?? true;
  const collapsed = options.collapsed ?? new Set<string>();
  const byId = new Map<string, MapLayoutNode>();
  const parentOf = new Map<string, string>();

  const build = (node: MapNode, depth: number): MapLayoutNode => {
    const kidAllowed = (child: MapNode) => includeLeaves || child.kind === "heading";
    const allKids = node.children;
    const visibleKids = collapsed.has(node.id) ? [] : allKids.filter(kidAllowed);
    const layoutNode: MapLayoutNode = {
      node,
      depth,
      x: 0,
      y: 0,
      w: nodeWidth(node),
      h: nodeHeight(node),
      subH: 0,
      kids: [],
      hasChildren: allKids.length > 0,
      hiddenCount: allKids.length - visibleKids.length,
      collapsed: collapsed.has(node.id),
    };
    byId.set(node.id, layoutNode);
    layoutNode.kids = visibleKids.map((child) => {
      parentOf.set(child.id, node.id);
      return build(child, depth + 1);
    });

    const childHeight = layoutNode.kids.reduce((sum, child, index) => {
      return sum + child.subH + (index ? (depth === 0 ? 24 : depth === 1 ? 14 : 10) : 0);
    }, 0);
    layoutNode.subH = Math.max(layoutNode.h, childHeight);
    return layoutNode;
  };

  const layoutRoot = build(root, 0);

  // 每层最宽节点 → 列 x 坐标
  const maxWidth: number[] = [];
  const walk = (node: MapLayoutNode) => {
    maxWidth[node.depth] = Math.max(maxWidth[node.depth] ?? 0, node.w);
    node.kids.forEach(walk);
  };
  walk(layoutRoot);
  const columnX: number[] = [];
  let cursor = 40;
  for (let depth = 0; depth < maxWidth.length; depth += 1) {
    columnX[depth] = cursor;
    cursor += (maxWidth[depth] ?? 0) + 64;
  }

  const place = (node: MapLayoutNode, x: number, top: number) => {
    node.x = x;
    node.y = top + (node.subH - node.h) / 2;
    if (!node.kids.length) return;
    const gap = node.depth === 0 ? 24 : node.depth === 1 ? 14 : 10;
    const childHeight = node.kids.reduce((sum, child, index) => sum + child.subH + (index ? gap : 0), 0);
    let childTop = top + (node.subH - childHeight) / 2;
    for (const child of node.kids) {
      place(child, columnX[node.depth + 1], childTop);
      childTop += child.subH + gap;
    }
  };
  place(layoutRoot, columnX[0], 36);

  const nodes: MapLayoutNode[] = [];
  const inOrder = (node: MapLayoutNode) => {
    nodes.push(node);
    node.kids.forEach(inOrder);
  };
  inOrder(layoutRoot);

  const edges: MapLayoutEdge[] = [];
  for (const node of nodes) {
    for (const child of node.kids) {
      const x1 = node.x + node.w;
      const y1 = node.y + node.h / 2;
      const x2 = child.x;
      const y2 = child.y + child.h / 2;
      const dx = Math.max(20, (x2 - x1) * 0.52);
      edges.push({
        id: `${node.node.id}-${child.node.id}`,
        d: `M${x1} ${y1} C${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
        accent: node.node.accent ?? child.node.accent ?? "#C9D4C3",
        parentId: node.node.id,
      });
    }
  }

  const lastDepth = Math.max(0, maxWidth.length - 1);
  const width = columnX[lastDepth] + (maxWidth[lastDepth] ?? ROOT_W) + 40;
  return {
    nodes,
    edges,
    width,
    height: layoutRoot.subH + 72,
    byId,
    parentOf,
  };
}

/** 节点类型在检查器里的中文说明。 */
export function mapNodeTypeLabel(node: MapNode): string {
  switch (node.kind) {
    case "root":
      return "笔记标题";
    case "heading":
      return `${node.level} 级标题`;
    case "task":
      return node.checked ? "已完成待办" : "待办";
    case "list":
      return "列表节点";
  }
}

/** 正文里这一行的源码，用于检查器展示。 */
export function nodeSourceLine(node: MapNode): string {
  if (node.kind === "root") return "";
  return `${node.prefix}${node.rawText}${node.suffix}`;
}
