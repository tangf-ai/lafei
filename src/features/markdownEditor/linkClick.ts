/**
 * 即时预览里的链接行为。
 *
 * - 网页链接（`[文字](https://…)`、裸 URL）：排版状态下单击就用系统默认浏览器打开，
 *   和阅读模式一致，不用再记快捷键。想改链接文字时把光标移进链接——源码露出后
 *   单击恢复成普通的落笔 / 选词，所以「编辑链接」和「打开链接」不会互相打扰。
 * - `[[双向链接]]` 仍然要 ⌘/Ctrl + 点击：目标笔记不存在时会被就地创建，
 *   不适合被单击误触。
 * - 源码模式没有排版装饰，单击不打开；⌘/Ctrl + 点击在两种模式下都能打开。
 */
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { EditorView } from "@codemirror/view";
import { openExternal, toExternalUrl } from "../../lib/external";

const WIKI_PATTERN = /\[\[([^\]\n]+?)(?:\|([^\]\n]+))?\]\]/g;

/** 光标/点击位置是否落在某个 `[[wiki 链接]]` 上，返回目标笔记标题 */
export function wikiLinkAt(state: EditorState, pos: number): string | null {
  const line = state.doc.lineAt(pos);
  WIKI_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WIKI_PATTERN.exec(line.text))) {
    const from = line.from + match.index;
    const to = from + match[0].length;
    if (pos >= from && pos <= to) return match[1].trim();
  }
  return null;
}

interface LinkTarget {
  /** 交给系统打开的地址 */
  url: string;
  /** 整条链接的源码范围，用来判断「光标是不是已经在链接里」 */
  from: number;
  to: number;
}

/**
 * 光标/点击位置上的网页链接。
 * 根据 Markdown 语法树定位，源码模式没有排版装饰也能用；
 * 图片的 `![alt](src)` 里同样有 URL 节点，但那不是链接，直接跳过。
 */
function webLinkAt(state: EditorState, pos: number): LinkTarget | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1);
  while (node) {
    const name = node.name;
    if (name === "Image") return null;
    if (name === "Link" || name === "Autolink") {
      const url = node.getChildren("URL")[0];
      if (url) {
        const value = toExternalUrl(state.sliceDoc(url.from, url.to));
        return value ? { url: value, from: node.from, to: node.to } : null;
      }
    }
    if (name === "URL") {
      const value = toExternalUrl(state.sliceDoc(node.from, node.to));
      return value ? { url: value, from: node.from, to: node.to } : null;
    }
    node = node.parent;
  }
  return null;
}

/**
 * 光标 / 选区是否已经在链接里——那时 livePreview 会露出源码，单击应该是编辑。
 * 判据与 livePreview 的 selectionInRange 一致。
 */
function isEditingLink(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.empty) {
      if (range.from > from && range.from < to) return true;
    } else if (range.to > from && range.from < to) {
      return true;
    }
  }
  return false;
}

/**
 * @param getWiki 读取打开 wiki 链接的回调（React 侧随时变化，用函数取最新值）
 */
export function linkClickHandler(
  getWiki: () => ((title: string) => void) | undefined,
): Extension {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      if (event.button !== 0) return false;
      // ⇧ / ⌥ 是选词、扩选之类的原生手势，不抢
      if (event.shiftKey || event.altKey) return false;
      const element = event.target instanceof Element ? event.target : null;
      if (!element) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      if (pos === null) return false;

      // ⌘/Ctrl + 点击：排版和源码模式下都算「明确要打开」
      if (event.metaKey || event.ctrlKey) {
        if (element.closest(".cm-md-wikilink")) {
          const wiki = wikiLinkAt(view.state, pos);
          if (wiki) {
            event.preventDefault();
            getWiki()?.(wiki);
            return true;
          }
        }
        const link = webLinkAt(view.state, pos);
        if (link) {
          event.preventDefault();
          void openExternal(link.url);
          return true;
        }
        return false;
      }

      // 单击：只处理正在排版显示的网页链接；源码已经露出时交给编辑器正常落笔
      if (!element.closest(".cm-md-link") || element.closest(".cm-md-wikilink")) return false;
      const link = webLinkAt(view.state, pos);
      if (!link || isEditingLink(view.state, link.from, link.to)) return false;
      event.preventDefault();
      void openExternal(link.url);
      return true;
    },
  });
}
