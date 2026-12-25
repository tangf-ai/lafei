import { useEffect, useRef, useState } from "react";
import { Check, Code2, Copy, LoaderCircle, Network } from "lucide-react";
import "./mermaidDiagram.css";

let mermaidPromise: Promise<typeof import("mermaid")> | null = null;
let renderSequence = 0;

function loadMermaid() {
  if (!mermaidPromise) mermaidPromise = import("mermaid");
  return mermaidPromise;
}

function readCssVar(style: CSSStyleDeclaration, name: string, fallback: string) {
  return style.getPropertyValue(name).trim() || fallback;
}

function useDocumentTheme() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? "light");
  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(document.documentElement.dataset.theme ?? "light");
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

function buildMermaidConfig(theme: string) {
  const style = getComputedStyle(document.documentElement);
  const dark = theme === "dark";
  const green = readCssVar(style, "--wb-green", dark ? "#74b391" : "#316d50");
  const greenSoft = readCssVar(style, "--wb-green-soft", dark ? "#23322a" : "#e7f0e9");
  const gold = readCssVar(style, "--wb-gold", dark ? "#d8ae68" : "#b1873f");
  const goldSoft = readCssVar(style, "--wb-gold-bg", dark ? "#3a2f1c" : "#f1e7cd");
  const goldInk = readCssVar(style, "--wb-gold-ink", dark ? "#d8ae68" : "#8b6727");
  const ink = readCssVar(style, "--wb-ink", dark ? "#f2eee4" : "#18221c");
  const ink2 = readCssVar(style, "--wb-ink-2", dark ? "#d6d1c4" : "#3b4139");
  const muted = readCssVar(style, "--wb-muted", dark ? "#a2a899" : "#6b7168");
  const line = readCssVar(style, "--wb-line", dark ? "#2e342a" : "#e1e5db");
  const card = readCssVar(style, "--wb-card", dark ? "#21261d" : "#ffffff");
  const bg = readCssVar(style, "--wb-bg", dark ? "#161913" : "#f3f4f0");
  const chip = readCssVar(style, "--wb-chip", dark ? "#2b3128" : "#f0f2eb");
  const fontFamily = readCssVar(style, "--font-ui", "Inter, sans-serif");
  return {
    startOnLoad: false,
    securityLevel: "strict" as const,
    suppressErrorRendering: true,
    theme: "base" as const,
    darkMode: dark,
    fontFamily,
    fontSize: 13,
    flowchart: {
      useMaxWidth: true,
      curve: "basis" as const,
      padding: 14,
      nodeSpacing: 28,
      rankSpacing: 40,
    },
    sequence: { useMaxWidth: true },
    themeVariables: {
      fontFamily,
      fontSize: "13px",
      background: card,
      primaryColor: greenSoft,
      primaryTextColor: ink,
      primaryBorderColor: green,
      secondaryColor: chip,
      secondaryTextColor: ink2,
      secondaryBorderColor: line,
      tertiaryColor: bg,
      tertiaryTextColor: ink2,
      tertiaryBorderColor: line,
      lineColor: muted,
      textColor: ink2,
      mainBkg: greenSoft,
      nodeBorder: green,
      nodeTextColor: ink,
      clusterBkg: card,
      clusterBorder: line,
      edgeLabelBackground: card,
      actorBkg: greenSoft,
      actorBorder: green,
      actorTextColor: ink,
      actorLineColor: line,
      signalColor: muted,
      signalTextColor: ink2,
      labelBoxBkgColor: card,
      labelBoxBorderColor: line,
      labelTextColor: ink2,
      loopTextColor: ink2,
      noteBkgColor: goldSoft,
      noteBorderColor: gold,
      noteTextColor: goldInk,
      activationBkgColor: greenSoft,
      activationBorderColor: green,
      sequenceNumberColor: card,
      pie1: green,
      pie2: gold,
      pie3: readCssVar(style, "--blue", dark ? "#8ab1c9" : "#3b5f78"),
      pie4: muted,
    },
  };
}

function errorMessage(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  const cleaned = raw.replace(/\x1b\[[0-9;]*m/g, "");
  return cleaned.split("\n").map((line) => line.trim()).find(Boolean)?.slice(0, 220) ?? "请检查 Mermaid 语法";
}

async function copyText(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 剪贴板 API 被限制时走兜底
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function MermaidDiagram({ code, live = false }: { code: string; live?: boolean }) {
  const source = code.trim();
  const theme = useDocumentTheme();
  const [svg, setSvg] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(Boolean(source));
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  useEffect(() => {
    if (!source) {
      setSvg("");
      setError("");
      setLoading(false);
      return;
    }
    let cancelled = false;
    setError("");
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const mermaid = (await loadMermaid()).default;
        if (cancelled) return;
        mermaid.initialize(buildMermaidConfig(theme));
        renderSequence += 1;
        const result = await mermaid.render(`lafei-mermaid-${renderSequence}`, source);
        if (cancelled) return;
        setSvg(result.svg);
        setError("");
      } catch (err) {
        if (cancelled) return;
        setSvg("");
        setError(errorMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, live ? 280 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [source, theme, live]);

  const handleCopy = async () => {
    if (!(await copyText(source))) return;
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <figure className="mermaid-diagram">
      <div className="mermaid-diagram-head">
        <span className="mermaid-diagram-label"><Network size={12} />流程图</span>
        <div className="mermaid-diagram-actions">
          <button
            type="button"
            onClick={() => setShowSource((current) => !current)}
            title={showSource ? "显示流程图" : "查看 Mermaid 源码"}
          >
            {showSource ? <Network size={12} /> : <Code2 size={12} />}
            {showSource ? "图表" : "源码"}
          </button>
          <button type="button" onClick={() => void handleCopy()} title={copied ? "已复制" : "复制 Mermaid 源码"}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            {copied ? "已复制" : "复制"}
          </button>
        </div>
      </div>
      {showSource ? (
        <pre className="mermaid-diagram-source"><code>{source}</code></pre>
      ) : error ? (
        <div className="mermaid-diagram-error">
          <p>流程图暂时无法渲染：{error}</p>
          <pre className="mermaid-diagram-source"><code>{source}</code></pre>
        </div>
      ) : svg ? (
        <div className="mermaid-diagram-body" dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <div className="mermaid-diagram-loading">
          {loading ? <LoaderCircle size={14} className="spin" /> : <Network size={14} />}
          <span>{loading ? "正在绘制流程图…" : "没有可渲染的流程图内容"}</span>
        </div>
      )}
    </figure>
  );
}
