import { CalendarDays, LayoutGrid, List } from "lucide-react";
import type { TaskViewMode } from "../types";

/** 任务页三种视图；侧栏（桌面）与移动端顶栏共用一份定义 */
export const TASK_VIEWS: { id: TaskViewMode; label: string; icon: typeof List }[] = [
  { id: "list", label: "列表视图", icon: List },
  { id: "matrix", label: "矩阵视图", icon: LayoutGrid },
  { id: "calendar", label: "日历视图", icon: CalendarDays },
];
