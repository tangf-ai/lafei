import { useEffect } from "react";
import type { CSSProperties } from "react";
import { Sidebar } from "./components/Sidebar";
import { WallpaperLayer } from "./components/Wallpaper";
import { MobileTopbar } from "./components/MobileTopbar";
import { MobileNav } from "./components/MobileNav";
import { CommandPalette } from "./components/CommandPalette";
import { TaskDetailModal } from "./components/TaskDetail";
import { Toasts } from "./components/Toasts";
import { QuickAssistant } from "./components/QuickAssistant";
import { InsightsView } from "./views/InsightsView";
import { NotesView } from "./views/NotesView";
import { TasksView } from "./views/TasksView";
import { TagView } from "./views/TagView";
import { GlobalGraphView } from "./views/GlobalGraphView";
import { AssistantView } from "./views/AssistantView";
import { SettingsView } from "./views/SettingsView";
import { useUI } from "./store/ui";
import { useIsMobile, useResolvedTheme } from "./lib/hooks";
import { applyFontScale } from "./lib/fontScale";
import { newNote } from "./lib/actions";
import { createTask } from "./db";
import { dayKey } from "./lib/util";
import { cn } from "./lib/util";

const THEME_COLORS: Record<string, string> = {
  light: "#F3F4F0",
  dark: "#161913",
  sunny: "#FBF2DF",
  mint: "#EAF3E5",
  sea: "#EDF4F6",
};

export default function App() {
  const view = useUI((state) => state.view);
  const activeNoteId = useUI((state) => state.activeNoteId);
  const theme = useUI((state) => state.theme);
  const fontScale = useUI((state) => state.fontScale);
  const setSettingsOpen = useUI((state) => state.setSettingsOpen);
  const setCommandOpen = useUI((state) => state.setCommandOpen);
  const setView = useUI((state) => state.setView);
  const setTaskDetailId = useUI((state) => state.setTaskDetailId);
  const toggleQuickAssistant = useUI((state) => state.toggleQuickAssistant);
  const sidebarCollapsed = useUI((state) => state.sidebarCollapsed);
  const sidebarWidth = useUI((state) => state.sidebarWidth);
  const resolvedTheme = useResolvedTheme(theme);
  const isMobile = useIsMobile();
  const editorOpen = isMobile && view === "notes" && Boolean(activeNoteId);

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.style.colorScheme = resolvedTheme === "dark" ? "dark" : "light";
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute("content", THEME_COLORS[resolvedTheme] ?? THEME_COLORS.light);
  }, [resolvedTheme]);

  useEffect(() => {
    applyFontScale(fontScale);
  }, [fontScale]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 编辑器已经处理过的组合键（例如 ⌘B / ⌘K / ⌘1）不要再触发全局动作
      if (event.defaultPrevented) return;
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setCommandOpen(true);
      } else if (key === "n") {
        event.preventDefault();
        if (event.shiftKey) {
          void createTask({ title: "", dueDate: dayKey() }).then((task) => {
            useUI.getState().setTaskFilter("all");
            setView("tasks");
            setTaskDetailId(task.id);
          });
        } else {
          void newNote();
        }
      } else if (key === ",") {
        event.preventDefault();
        setSettingsOpen(true);
      } else if (key === "j") {
        event.preventDefault();
        // 弹窗/命令面板开着时不抢焦点，避免浮窗出现在遮罩后面；完整助手页本身就不需要浮窗
        const ui = useUI.getState();
        if (ui.settingsOpen || ui.commandOpen || ui.taskDetailId || ui.view === "assistant") return;
        toggleQuickAssistant();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [setCommandOpen, setSettingsOpen, setTaskDetailId, setView, toggleQuickAssistant]);

  return (
    <>
      <WallpaperLayer />
      <div
        className={cn("app-shell", editorOpen && "editor-open", sidebarCollapsed && "wb-collapsed")}
        style={{ "--wb-side-w": `${sidebarCollapsed ? 64 : sidebarWidth}px` } as CSSProperties}
        data-tauri-drag-region
      >
        <Sidebar />
        <div className="app-main">
          {!editorOpen && <MobileTopbar />}
          {view === "today" && <InsightsView />}
          {view === "notes" && <NotesView />}
          {view === "tasks" && <TasksView />}
          {view === "tags" && <TagView />}
          {view === "graph" && <GlobalGraphView />}
          {view === "assistant" && <AssistantView />}
          {!editorOpen && <MobileNav />}
        </div>
        <CommandPalette />
        <SettingsView />
        <TaskDetailModal />
        <QuickAssistant />
        <Toasts />
      </div>
    </>
  );
}
