/**
 * 脑图导出：把当前布局序列化成独立 SVG，再按需栅格化成 PNG。
 *
 * 不复用 DOM 节点，避免 foreignObject 在 Tauri / Safari 里的兼容问题；
 * 节点文字用近似字宽手动换行，和画布上的 2 行截断保持一致。
 */
import type { NoteMapLayout } from "./noteMap";

export interface MapExportPalette {
  card: string;
  line: string;
  ink: string;
  ink2: string;
  muted: string;
  faint: string;
  green: string;
  greenSolid: string;
  chip: string;
  accent: string;
}

const FONT = `'PingFang SC','Hiragino Sans GB','Microsoft YaHei','Noto Sans CJK SC',sans-serif`;
const SERIF = `'Songti SC','STSong','Noto Serif CJK SC',Georgia,serif`;
const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** 近似字宽换行；超出 maxLines 时在最后一行补省略号。 */
function wrapText(text: string, maxWidth: number, fontSize: number, maxLines: number): string[] {
  const chars = [...text];
  const lines: string[] = [];
  let line = "";
  let width = 0;
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index];
    const charWidth = CJK_RE.test(char) ? fontSize : fontSize * 0.56;
    if (line && width + charWidth > maxWidth) {
      lines.push(line);
      line = "";
      width = 0;
      if (lines.length >= maxLines) {
        const last = lines[maxLines - 1];
        lines[maxLines - 1] = `${last.slice(0, Math.max(0, last.length - 1))}…`;
        return lines;
      }
    }
    line += char;
    width += charWidth;
  }
  if (line) {
    if (lines.length >= maxLines) {
      const last = lines[maxLines - 1];
      lines[maxLines - 1] = `${last.slice(0, Math.max(0, last.length - 1))}…`;
    } else {
      lines.push(line);
    }
  }
  return lines.length ? lines : [""];
}

function nodeTextLines(text: string, width: number, fontSize: number, maxLines: number): string[] {
  return wrapText(text, Math.max(24, width), fontSize, maxLines);
}

export function buildMapSvg(
  layout: NoteMapLayout,
  title: string,
  tags: string[],
  palette: MapExportPalette,
): { svg: string; width: number; height: number } {
  const width = Math.max(640, layout.width);
  const height = Math.max(280, layout.height + 100);
  const headerTitle = wrapText(title.trim() || "未命名笔记", width - 120, 20, 1)[0];
  const tagLine = tags.map((tag) => `#${tag}`).join("   ");

  const edges = layout.edges
    .map(
      (edge) =>
        `<path d="${edge.d}" fill="none" stroke="${escapeXml(edge.accent)}" stroke-width="1.5" stroke-linecap="round" opacity="0.55"/>`,
    )
    .join("");

  const nodes = layout.nodes
    .map((item) => {
      const node = item.node;
      const x = item.x;
      const y = item.y;
      const w = item.w;
      const h = item.h;

      if (node.kind === "root") {
        const lines = nodeTextLines(node.text, w - 30, 14, 2);
        const titleY = y + (lines.length > 1 ? 32 : 40);
        return `<g>
          <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${escapeXml(palette.greenSolid)}"/>
          <text x="${x + 15}" y="${y + 17}" font-family="${FONT}" font-size="7" font-weight="600" letter-spacing="1.2" fill="rgba(247,251,244,.6)">笔记 · NOTE</text>
          ${lines
            .map(
              (line, index) =>
                `<text x="${x + 15}" y="${titleY + index * 20}" font-family="${SERIF}" font-size="14" font-weight="600" fill="#f7fbf4">${escapeXml(line)}</text>`,
            )
            .join("")}
        </g>`;
      }

      if (node.kind === "heading") {
        const lines = nodeTextLines(node.text, w - 54, 12.5, 1);
        const accent = node.accent ?? palette.green;
        const count =
          item.hiddenCount > 0
            ? `<g><rect x="${x + w - 26}" y="${y + h / 2 - 8}" width="18" height="16" rx="4" fill="${escapeXml(palette.chip)}"/><text x="${x + w - 17}" y="${y + h / 2 + 3}" text-anchor="middle" font-family="${FONT}" font-size="8" font-weight="600" fill="${escapeXml(palette.muted)}">+${item.hiddenCount}</text></g>`
            : "";
        return `<g>
          <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${escapeXml(palette.card)}" stroke="${escapeXml(palette.line)}"/>
          <circle cx="${x + 14}" cy="${y + h / 2}" r="3" fill="${escapeXml(accent)}"/>
          <text x="${x + 26}" y="${y + h / 2 + 4.5}" font-family="${FONT}" font-size="12.5" font-weight="600" fill="${escapeXml(palette.ink)}">${escapeXml(lines[0] ?? "")}</text>
          ${count}
        </g>`;
      }

      const lines = nodeTextLines(node.text, w - 34, 11.5, 2);
      const done = node.kind === "task" && node.checked;
      const textColor = done ? palette.faint : palette.muted;
      const dot =
        node.kind === "task"
          ? `<rect x="${x + 8}" y="${y + h / 2 - 6}" width="12" height="12" rx="3" fill="${done ? escapeXml(palette.green) : "none"}" stroke="${done ? escapeXml(palette.green) : escapeXml(palette.line)}"/>${
              done
                ? `<path d="M${x + 10.5} ${y + h / 2 + 0.5}l2 2 3.5-4" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`
                : ""
            }`
          : `<circle cx="${x + 12}" cy="${y + h / 2}" r="2" fill="${escapeXml(palette.faint)}"/>`;
      const textX = x + 26;
      const firstY = y + h / 2 - (lines.length - 1) * 7 + 4;
      return `<g>
        ${dot}
        ${lines
          .map(
            (line, index) =>
              `<text x="${textX}" y="${firstY + index * 14}" font-family="${FONT}" font-size="11.5" fill="${escapeXml(textColor)}"${done ? ' text-decoration="line-through"' : ""}>${escapeXml(line)}</text>`,
          )
          .join("")}
      </g>`;
    })
    .join("");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="${width}" height="${height}" fill="${escapeXml(palette.card)}"/>
    <text x="40" y="43" font-family="${SERIF}" font-size="20" font-weight="600" fill="${escapeXml(palette.ink)}">${escapeXml(headerTitle)}</text>
    ${tagLine ? `<text x="40" y="65" font-family="${FONT}" font-size="10" fill="${escapeXml(palette.muted)}">${escapeXml(tagLine)}</text>` : ""}
    <line x1="40" y1="82" x2="${width - 40}" y2="82" stroke="${escapeXml(palette.line)}"/>
    <g transform="translate(0,100)">
      ${edges}
      ${nodes}
    </g>
    <text x="${width - 40}" y="${height - 18}" text-anchor="end" font-family="${FONT}" font-size="9" fill="${escapeXml(palette.faint)}">lafei · 脑图</text>
  </svg>`;

  return { svg, width, height };
}

/** 把 SVG 栅格化成 PNG（2x），返回字节。 */
export function svgToPng(svg: string, width: number, height: number, scale = 2): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("canvas context unavailable");
        context.scale(scale, scale);
        context.drawImage(image, 0, 0, width, height);
        canvas.toBlob((result) => {
          URL.revokeObjectURL(url);
          if (!result) {
            reject(new Error("png encode failed"));
            return;
          }
          void result
            .arrayBuffer()
            .then((buffer) => resolve(new Uint8Array(buffer)))
            .catch(reject);
        }, "image/png");
      } catch (error) {
        URL.revokeObjectURL(url);
        reject(error);
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("svg load failed"));
    };
    image.src = url;
  });
}
