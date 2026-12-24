import { useMemo } from "react";
import type { CSSProperties } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowUpRight, BarChart3, BookOpen, CheckCircle2, CircleAlert, Clock3, FileText, Link2, ListChecks, Network, Tags, TrendingUp } from "lucide-react";
import { db } from "../db";
import { useUI } from "../store/ui";
import { collectTagCounts } from "../lib/tags";
import { cn, excerpt, extractWikiLinks, noteTitle, updatedLabel } from "../lib/util";
import type { Note } from "../types";
import "./insights.css";

const DAY = 24 * 60 * 60 * 1000;
const normalize = (value: string) => value.trim().toLocaleLowerCase();

export function InsightsView() {
  const notes = useLiveQuery(() => db.notes.toArray(), [], []);
  const tasks = useLiveQuery(() => db.tasks.toArray(), [], []);
  const setView = useUI((state) => state.setView);
  const openNote = useUI((state) => state.openNote);
  const setTaskFilter = useUI((state) => state.setTaskFilter);
  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  const weekAgo = now - 7 * DAY;
  const monthAgo = now - 30 * DAY;
  const noteMap = useMemo(() => new Map(notes.map((note) => [normalize(noteTitle(note.title)), note])), [notes]);
  const noteRelations = useMemo(() => {
    const result = new Map<string, Set<string>>();
    notes.forEach((note) => {
      const links = new Set<string>();
      extractWikiLinks(note.content).forEach((target) => {
        const linked = noteMap.get(normalize(target));
        if (linked && linked.id !== note.id) links.add(linked.id);
      });
      result.set(note.id, links);
    });
    return result;
  }, [noteMap, notes]);
  const connectedNotes = notes.filter((note) => {
    if ((noteRelations.get(note.id)?.size ?? 0) > 0) return true;
    return notes.some((other) => noteRelations.get(other.id)?.has(note.id));
  });
  const orphanNotes = notes.filter((note) => !connectedNotes.some((item) => item.id === note.id));
  const danglingLinks = useMemo(() => {
    const found = new Set<string>();
    notes.forEach((note) => extractWikiLinks(note.content).forEach((target) => { if (!noteMap.has(normalize(target))) found.add(target); }));
    return [...found];
  }, [noteMap, notes]);
  const openTasks = tasks.filter((task) => !task.done);
  const overdueTasks = openTasks.filter((task) => task.dueDate !== null && task.dueDate < today);
  const completedWeek = tasks.filter((task) => task.done && task.completedAt !== null && task.completedAt >= weekAgo);
  const unlinkedTasks = openTasks.filter((task) => !task.noteId);
  const recentNotes = notes.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5);
  const tagCount = collectTagCounts(notes, tasks).length;
  const connectedRate = notes.length === 0 ? 0 : Math.round((connectedNotes.length / notes.length) * 100);
  const newThisWeek = notes.filter((note) => note.createdAt >= weekAgo).length;
  const updatedThisWeek = notes.filter((note) => note.updatedAt >= weekAgo).length;
  const newThisMonth = notes.filter((note) => note.createdAt >= monthAgo).length;
  const updatedThisMonth = notes.filter((note) => note.updatedAt >= monthAgo).length;
  const emptyNotes = notes.filter((note) => !note.content.trim()).length;
  const highDegreeNotes = notes.map((note) => ({ note, degree: (noteRelations.get(note.id)?.size ?? 0) + notes.filter((item) => noteRelations.get(item.id)?.has(note.id)).length })).filter((item) => item.degree > 0).sort((a, b) => b.degree - a.degree).slice(0, 3);
  const attentionItems = [
    { label: "篇笔记还没有建立链接", count: orphanNotes.length, icon: Network, run: () => setView("graph"), tone: "green" },
    { label: "个链接目标还没有笔记", count: danglingLinks.length, icon: Link2, run: () => setView("graph"), tone: "gold" },
    { label: "个任务没有关联笔记", count: unlinkedTasks.length, icon: ListChecks, run: () => { setTaskFilter("all"); setView("tasks"); }, tone: "blue" },
    { label: "篇笔记还是空白", count: emptyNotes, icon: FileText, run: () => setView("notes"), tone: "muted" },
  ];

  return <div className="view-scroll"><div className="insights-page" data-tauri-drag-region>
    <section className="insights-overview" aria-label="知识库概览">
      <div className="insight-stat tone-notes">
        <span className="insight-stat-icon"><BookOpen size={16} /></span>
        <div className="insight-stat-main">
          <div className="insight-stat-line"><strong>{notes.length}</strong><span>篇笔记</span></div>
          <em>+{newThisWeek} 本周新增</em>
        </div>
      </div>
      <div className="insight-stat tone-tasks">
        <span className="insight-stat-icon"><ListChecks size={16} /></span>
        <div className="insight-stat-main">
          <div className="insight-stat-line"><strong>{openTasks.length}</strong><span>个未完成任务</span></div>
          <em className={cn(overdueTasks.length > 0 && "is-alert")}>{overdueTasks.length} 个逾期</em>
        </div>
      </div>
      <div className="insight-stat tone-tags">
        <span className="insight-stat-icon"><Tags size={16} /></span>
        <div className="insight-stat-main">
          <div className="insight-stat-line"><strong>{tagCount}</strong><span>个标签</span></div>
          <em>{updatedThisWeek} 篇本周更新</em>
        </div>
      </div>
      <div className="insight-stat tone-link">
        <span className="insight-stat-icon"><Link2 size={16} /></span>
        <div className="insight-stat-main">
          <div className="insight-stat-line"><strong>{connectedRate}%</strong><span>笔记连接率</span></div>
          <em>{orphanNotes.length} 篇孤立笔记</em>
        </div>
      </div>
    </section>
    <div className="insights-grid">
      <section className="insight-panel insight-trend-panel"><div className="insight-panel-head"><div><h2>知识库趋势</h2></div><BarChart3 size={16} /></div><div className="insight-trend-bars">{[newThisMonth, updatedThisMonth - newThisMonth, newThisWeek, updatedThisWeek - newThisWeek, notes.filter((note) => note.updatedAt >= now - 14 * DAY).length, notes.filter((note) => note.updatedAt >= now - 3 * DAY).length].map((value, index) => <div key={index} className="insight-trend-bar-wrap"><span style={{ height: Math.max(12, Math.min(100, value * 18)) + "%" }} /><small>{["30天", "30天", "7天", "7天", "14天", "3天"][index]}</small></div>)}</div><div className="insight-trend-legend"><span><i className="is-note" />新增笔记</span><span><i className="is-update" />更新笔记</span><strong>最近 30 天新增 {newThisMonth} 篇，更新 {updatedThisMonth} 篇</strong></div></section>
      <section className="insight-panel insight-structure-panel"><div className="insight-panel-head"><div><h2>知识结构</h2></div><Network size={16} /></div><div className="insight-connection-meter"><div className="insight-meter-ring" style={{ "--meter": connectedRate * 3.6 + "deg" } as CSSProperties}><strong>{connectedRate}%</strong><span>已连接</span></div><div><b>{connectedNotes.length} 篇</b><span>已经进入知识网络</span><b>{orphanNotes.length} 篇</b><span>还没有链接</span></div></div><div className="insight-panel-actions"><button type="button" onClick={() => setView("graph")}>查看关系图 <ArrowUpRight size={13} /></button></div></section>
      <section className="insight-panel insight-attention-panel"><div className="insight-panel-head"><div><h2>需要关注</h2></div><CircleAlert size={16} /></div><div className="insight-attention-list">{attentionItems.map((item) => { const Icon = item.icon; return <button key={item.label} type="button" onClick={item.run} className="insight-attention-row"><span className={cn("insight-attention-icon", "tone-" + item.tone)}><Icon size={14} /></span><strong>{item.count}</strong><span>{item.label}</span><ArrowUpRight size={13} /></button>; })}</div></section>
      <section className="insight-panel insight-action-panel"><div className="insight-panel-head"><div><h2>行动状态</h2></div><CheckCircle2 size={16} /></div><div className="insight-action-list"><div><span>未完成任务</span><strong>{openTasks.length}</strong></div><div><span>逾期任务</span><strong className={cn(overdueTasks.length > 0 && "is-alert")}>{overdueTasks.length}</strong></div><div><span>近 7 天完成</span><strong>{completedWeek.length}</strong></div><div><span>没有关联笔记</span><strong>{unlinkedTasks.length}</strong></div></div><button type="button" className="insight-panel-link" onClick={() => { setTaskFilter("all"); setView("tasks"); }}>进入任务页 <ArrowUpRight size={13} /></button></section>
      <section className="insight-panel insight-recent-panel"><div className="insight-panel-head"><div><h2>最近更新</h2></div><Clock3 size={16} /></div><div className="insight-recent-list">{recentNotes.map((note: Note) => <button key={note.id} type="button" onClick={() => openNote(note.id)}><span>{updatedLabel(note.updatedAt)}</span><strong>{noteTitle(note.title)}</strong><small>{excerpt(note.content, 80) || "空白笔记"}</small></button>)}</div></section>
      <section className="insight-panel insight-core-panel"><div className="insight-panel-head"><div><h2>知识网络中的核心笔记</h2></div><TrendingUp size={16} /></div>{highDegreeNotes.length > 0 ? <div className="insight-core-list">{highDegreeNotes.map(({ note, degree }) => <button key={note.id} type="button" onClick={() => openNote(note.id)}><span className="insight-core-degree">{degree}</span><span><strong>{noteTitle(note.title)}</strong><small>{excerpt(note.content, 72) || "空白笔记"}</small></span><ArrowUpRight size={13} /></button>)}</div> : <div className="insight-empty"><Network size={18} /><span>建立几条双向链接后，这里会显示知识网络中的核心笔记。</span></div>}</section>
    </div>
  </div></div>;
}
