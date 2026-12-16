"use client";

import React from "react";
import { Node } from "@/lib/types";
import {
  GANTT_ROW_HEIGHT,
  formatNodeDateRange,
  getBarGeometry,
  type GanttHoverContent,
  type GanttNodeLayoutInfo,
  type GanttParentBox,
  type OptimisticChange,
} from "./ganttLayout";

interface GanttGridBackgroundProps {
  days: Date[];
  weeks: Date[];
  viewScale: "days" | "weeks";
  totalRows: number;
}

export function GanttGridBackground({ days, weeks, viewScale, totalRows }: Readonly<GanttGridBackgroundProps>) {
  const items = viewScale === "days" ? days : weeks;
  const colWidth = viewScale === "days" ? 40 : 140;
  const rowKeys = Array.from({ length: totalRows }, (_, i) => `gantt-row-${i}`);

  return (
    <div className="absolute inset-0 pointer-events-none flex flex-col">
      {rowKeys.map((rowKey) => (
        <div key={rowKey} className="gantt-node-row flex-1 relative border-b border-[rgba(172,179,183,0.05)]">
          <div className="gantt-bg-grid">
            {items.map((item) => {
              const isWeekend = viewScale === "days" && (item.getDay() === 0 || item.getDay() === 6);
              return (
                <div
                  key={item.toISOString()}
                  className={`gantt-grid-cell ${isWeekend ? "weekend" : ""}`}
                  style={{ width: `${colWidth}px` }}
                />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

interface GanttParentBoxItemProps {
  box: GanttParentBox;
  viewScale: "days" | "weeks";
  getDayOffset: (date: string | Date | null | undefined) => number | null;
  optimisticChange?: OptimisticChange;
  onHover: (e: React.MouseEvent | null, content: GanttHoverContent | null) => void;
  onMouseMove: (e: React.MouseEvent) => void;
}

export function GanttParentBoxItem({
  box,
  viewScale,
  getDayOffset,
  optimisticChange,
  onHover,
  onMouseMove,
}: Readonly<GanttParentBoxItemProps>) {
  const parent = box.parent;
  const startCol = getDayOffset(parent.startDate || parent.createdAt);
  const endCol = getDayOffset(parent.endDate);
  if (startCol === null) return null;

  const { left, width } = getBarGeometry(startCol, endCol, viewScale);
  const finalLeft = left + (optimisticChange?.leftOffset ?? 0);
  const finalWidth = width + (optimisticChange?.widthOffset ?? 0);
  const top = box.startRow * GANTT_ROW_HEIGHT + 4;
  const height = box.rowCount * GANTT_ROW_HEIGHT - 8;
  const parentColor = parent.type?.color || "var(--accent)";

  return (
    <div
      className="gantt-parent-box cursor-help"
      style={{
        left: `${finalLeft}px`,
        width: `${finalWidth}px`,
        top: `${top}px`,
        height: `${height}px`,
        borderColor: parentColor,
        backgroundColor: `color-mix(in srgb, ${parentColor} 4%, transparent)`,
        pointerEvents: "auto",
      }}
      onMouseEnter={(e) =>
        onHover(e, {
          title: `${parent.title} (Parent Container)`,
          subtitle: formatNodeDateRange(parent),
          badge: parent.type?.name,
          badgeColor: parentColor,
        })
      }
      onMouseMove={onMouseMove}
      onMouseLeave={() => onHover(null, null)}
    />
  );
}

interface GanttNodeRowProps {
  node: Node;
  layoutInfo: GanttNodeLayoutInfo | undefined;
  viewScale: "days" | "weeks";
  getDayOffset: (date: string | Date | null | undefined) => number | null;
  optimisticChange?: OptimisticChange;
  isDragging: boolean;
  isReadOnly: boolean;
  onMouseDown: (nodeId: string, startCol: number, endCol: number | null, e: React.MouseEvent) => void;
  onClick: (nodeId: string) => void;
  onHover: (e: React.MouseEvent | null, content: GanttHoverContent | null) => void;
  onMouseMove: (e: React.MouseEvent) => void;
}

export function GanttNodeRow({
  node,
  layoutInfo,
  viewScale,
  getDayOffset,
  optimisticChange,
  isDragging,
  isReadOnly,
  onMouseDown,
  onClick,
  onHover,
  onMouseMove,
}: Readonly<GanttNodeRowProps>) {
  if (!layoutInfo) return null;
  const startCol = getDayOffset(node.startDate || node.createdAt);
  const endCol = getDayOffset(node.endDate);
  if (startCol === null) return null;

  const { left, width } = getBarGeometry(startCol, endCol, viewScale);
  const finalLeft = left + (optimisticChange?.leftOffset ?? 0);
  const finalWidth = width + (optimisticChange?.widthOffset ?? 0);
  const top = layoutInfo.row * GANTT_ROW_HEIGHT + (layoutInfo.isChild ? 14 : 10);
  const nodeColor = node.type?.color || "var(--accent)";
  const barClass = `gantt-node-bar ${layoutInfo.isChild ? "gantt-node-bar-child" : "gantt-node-bar-parent"} ${isDragging ? "is-dragging" : ""}`;

  return (
    <div
      data-gantt-node={node.id}
      className={barClass}
      style={{
        "--left": `${finalLeft + 4}px`,
        "--width": `${finalWidth - 8}px`,
        "--color": nodeColor,
        top: `${top}px`,
      } as React.CSSProperties}
      onMouseDown={(e) => onMouseDown(node.id, startCol, endCol, e)}
      onClick={() => onClick(node.id)}
      onMouseEnter={(e) =>
        onHover(e, {
          title: node.title,
          subtitle: formatNodeDateRange(node),
          badge: node.type?.name,
          badgeColor: nodeColor,
        })
      }
      onMouseMove={onMouseMove}
      onMouseLeave={() => onHover(null, null)}
    >
      {!isReadOnly && <div className="gantt-node-bar-handle-left" />}
      <span className="truncate">{layoutInfo.isChild ? `↳ ${node.title}` : node.title}</span>
      {!isReadOnly && <div className="gantt-node-bar-handle-right" />}
    </div>
  );
}
