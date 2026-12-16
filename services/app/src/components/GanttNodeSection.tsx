"use client";

import React, { useMemo } from "react";
import { Node } from "@/lib/types";
import { useProject } from "./ProjectContext";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { AlertCircle } from "lucide-react";
import { GANTT_ROW_HEIGHT, computeGanttLayout, type GanttHoverContent } from "./gantt/ganttLayout";
import { useGanttDrag, type PendingExtension } from "./gantt/useGanttDrag";
import { GanttGridBackground, GanttNodeRow, GanttParentBoxItem } from "./gantt/GanttNodeRow";

interface GanttNodeSectionProps {
  projectId: string;
  nodes: Node[];
  days: Date[];
  weeks: Date[];
  viewScale: "days" | "weeks";
  getDayOffset: (date: string | Date | null | undefined) => number | null;
  boardLevelView?: string;
  rowTypeIds?: string[];
  cardTypeIds?: string[];
  onNodeClick?: (nodeId: string) => void;
  onHover: (e: React.MouseEvent | null, content: GanttHoverContent | null) => void;
  onMouseMove: (e: React.MouseEvent) => void;
}

function ParentExtensionModal({
  extension,
  onClose,
  onConfirm,
}: Readonly<{
  extension: PendingExtension;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}>) {
  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Extend Parent Timeline?"
      subtitle="Timeline Alignment Warning"
      maxWidth="460px"
      footer={
        <div className="flex justify-end gap-2 w-full">
          <Button type="button" variant="ghost" onClick={onClose}>
            Keep Parent
          </Button>
          <Button type="button" variant="primary" onClick={onConfirm}>
            Yes, Extend Parent
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 py-md">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-lg bg-[rgba(235,87,87,0.1)] text-danger shrink-0 mt-1">
            <AlertCircle size={20} />
          </div>
          <div className="flex-1">
            <p className="text-sm font-semibold mb-1">Timeline conflict detected</p>
            <p className="text-xs text-secondary leading-relaxed">
              The item <strong className="text-fg">“{extension.childTitle}”</strong> now extends outside the timeline of its parent{" "}
              <strong className="text-fg">“{extension.parentTitle}”</strong>.
            </p>
          </div>
        </div>
        <div className="mt-2 p-3 rounded-lg bg-active border border-border flex flex-col gap-2">
          <div className="flex justify-between text-xs">
            <span className="text-secondary">Proposed Parent Start:</span>
            <span className="font-mono font-medium">
              {new Date(extension.updatedParentStart).toLocaleDateString(undefined, { dateStyle: "medium" })}
            </span>
          </div>
          <div className="flex justify-between text-xs">
            <span className="text-secondary">Proposed Parent End:</span>
            <span className="font-mono font-medium">
              {new Date(extension.updatedParentEnd).toLocaleDateString(undefined, { dateStyle: "medium" })}
            </span>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function GanttNodeSection({
  projectId,
  nodes,
  days,
  weeks,
  viewScale,
  getDayOffset,
  boardLevelView = "flat",
  rowTypeIds = [],
  cardTypeIds = [],
  onNodeClick,
  onHover,
  onMouseMove,
}: Readonly<GanttNodeSectionProps>) {
  const { isReadOnly } = useProject();
  const layout = useMemo(
    () => computeGanttLayout(nodes, boardLevelView, rowTypeIds, cardTypeIds),
    [nodes, boardLevelView, rowTypeIds, cardTypeIds],
  );
  const drag = useGanttDrag({ projectId, nodes, viewScale, isReadOnly });
  const handleBarClick = (nodeId: string) => {
    if (!drag.movedRef.current) onNodeClick?.(nodeId);
  };

  return (
    <div className="relative w-full" style={{ height: `${layout.globalRowsCount * GANTT_ROW_HEIGHT}px` }}>
      <GanttGridBackground days={days} weeks={weeks} viewScale={viewScale} totalRows={layout.globalRowsCount} />

      {layout.parentBoxes.map((box) => (
        <GanttParentBoxItem
          key={`box-${box.id}`}
          box={box}
          viewScale={viewScale}
          getDayOffset={getDayOffset}
          optimisticChange={drag.optimisticChanges[box.parent.id]}
          onHover={onHover}
          onMouseMove={onMouseMove}
        />
      ))}

      {nodes.map((node) => {
        const layoutInfo = layout.nodeLayouts[node.id];
        return (
          <GanttNodeRow
            key={`${node.id}-${layoutInfo?.isChild ? "child" : "parent"}`}
            node={node}
            layoutInfo={layoutInfo}
            viewScale={viewScale}
            getDayOffset={getDayOffset}
            optimisticChange={drag.optimisticChanges[node.id]}
            isDragging={drag.interaction?.nodeId === node.id}
            isReadOnly={isReadOnly}
            onMouseDown={drag.handleMouseDown}
            onClick={handleBarClick}
            onHover={onHover}
            onMouseMove={onMouseMove}
          />
        );
      })}

      {drag.pendingExtension && (
        <ParentExtensionModal
          extension={drag.pendingExtension}
          onClose={drag.dismissParentExtension}
          onConfirm={drag.confirmParentExtension}
        />
      )}
    </div>
  );
}
