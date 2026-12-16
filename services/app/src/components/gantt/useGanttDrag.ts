"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Node } from "@/lib/types";
import { updateNode } from "@/lib/actions/nodes";
import { getBarGeometry, type OptimisticChange } from "./ganttLayout";

export interface ActiveInteraction {
  nodeId: string;
  type: "move" | "resize-left" | "resize-right";
  startX: number;
  startY: number;
  originalLeft: number;
  originalWidth: number;
  originalRow: number;
}

export interface PendingExtension {
  parentNodeId: string;
  parentTitle: string;
  childTitle: string;
  updatedParentStart: string;
  updatedParentEnd: string;
}

interface UseGanttDragParams {
  projectId: string;
  nodes: Node[];
  viewScale: "days" | "weeks";
  isReadOnly: boolean;
}

function getDirectChildIds(nodes: Node[], parentId: string): string[] {
  return nodes
    .filter((n) => n.parentLinks?.some((pl) => pl.parentNode?.id === parentId))
    .map((n) => n.id);
}

function getDescendantNodeIds(nodes: Node[], parentNodeId: string): string[] {
  const list: string[] = [];
  const visited = new Set<string>([parentNodeId]);
  const queue = [parentNodeId];
  while (queue.length > 0) {
    const currentId = queue.shift();
    if (!currentId) continue;
    for (const childId of getDirectChildIds(nodes, currentId)) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      list.push(childId);
      queue.push(childId);
    }
  }
  return list;
}

function computeOptimisticOffsets(
  interaction: ActiveInteraction,
  deltaPixels: number,
  unitPixels: number,
  descendants: string[],
  prev: Record<string, OptimisticChange>,
): Record<string, OptimisticChange> {
  const next = { ...prev };
  if (interaction.type === "move") {
    next[interaction.nodeId] = { leftOffset: deltaPixels, widthOffset: 0, rowOffset: 0 };
    for (const descId of descendants) {
      next[descId] = { leftOffset: deltaPixels, widthOffset: 0, rowOffset: 0 };
    }
    return next;
  }
  if (interaction.type === "resize-left") {
    const leftOffset = Math.min(deltaPixels, interaction.originalWidth - unitPixels);
    next[interaction.nodeId] = { leftOffset, widthOffset: -leftOffset, rowOffset: 0 };
    return next;
  }
  const widthOffset = Math.max(deltaPixels, unitPixels - interaction.originalWidth);
  next[interaction.nodeId] = { leftOffset: 0, widthOffset, rowOffset: 0 };
  return next;
}

function shiftNodeDates(
  node: Node,
  interactionType: ActiveInteraction["type"],
  deltaDays: number,
  deltaWidthDays: number,
): { newStart: Date; newEnd: Date } {
  const originalStart = new Date(node.startDate || node.createdAt);
  const originalEnd = node.endDate ? new Date(node.endDate) : new Date(originalStart);

  const newStart = new Date(originalStart);
  newStart.setDate(newStart.getDate() + deltaDays);

  const newEnd = new Date(originalEnd);
  if (interactionType === "move") {
    newEnd.setDate(newEnd.getDate() + deltaDays);
  } else if (interactionType === "resize-right") {
    newEnd.setDate(newEnd.getDate() + deltaWidthDays);
  } else {
    newEnd.setDate(newEnd.getDate() + deltaDays + deltaWidthDays);
  }
  return { newStart, newEnd };
}

async function shiftDescendantsSequentially(projectId: string, nodes: Node[], descendants: string[], deltaDays: number) {
  // Sequential: each update re-derives dependent timelines, so concurrent writes could interleave.
  for (const descId of descendants) {
    const descNode = nodes.find((n) => n.id === descId);
    if (!descNode) continue;
    const { newStart, newEnd } = shiftNodeDates(descNode, "move", deltaDays, 0);
    await updateNode(projectId, descNode.id, {
      startDate: newStart.toISOString(),
      endDate: newEnd.toISOString(),
    });
  }
}

function buildPendingExtension(targetNode: Node, newStart: Date, newEnd: Date): PendingExtension | null {
  const parentNode = targetNode.parentLinks?.[0]?.parentNode;
  if (!parentNode) return null;

  const parentStartVal = parentNode.startDate || parentNode.createdAt;
  const parentEndVal = parentNode.endDate || parentStartVal;
  const parentStart = new Date(parentStartVal);
  const parentEnd = new Date(parentEndVal);

  if (newStart >= parentStart && newEnd <= parentEnd) return null;

  const updatedParentStart = newStart < parentStart ? newStart : parentStart;
  const updatedParentEnd = newEnd > parentEnd ? newEnd : parentEnd;
  return {
    parentNodeId: parentNode.id,
    parentTitle: parentNode.title,
    childTitle: targetNode.title,
    updatedParentStart: updatedParentStart.toISOString(),
    updatedParentEnd: updatedParentEnd.toISOString(),
  };
}

function clearOptimisticKeys(
  prev: Record<string, OptimisticChange>,
  nodeId: string,
  descendants: string[],
): Record<string, OptimisticChange> {
  const next = { ...prev };
  delete next[nodeId];
  for (const descId of descendants) delete next[descId];
  return next;
}

export function useGanttDrag({ projectId, nodes, viewScale, isReadOnly }: UseGanttDragParams) {
  // A drag ends with a click event too; this tells the bar's onClick it was a drag, not a click.
  const movedRef = useRef(false);
  const movedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [interaction, setInteraction] = useState<ActiveInteraction | null>(null);
  const [optimisticChanges, setOptimisticChanges] = useState<Record<string, OptimisticChange>>({});
  const optimisticRef = useRef<Record<string, OptimisticChange>>({});
  const [pendingExtension, setPendingExtension] = useState<PendingExtension | null>(null);

  useEffect(() => {
    optimisticRef.current = optimisticChanges;
  }, [optimisticChanges]);

  useEffect(() => () => {
    if (movedTimerRef.current) clearTimeout(movedTimerRef.current);
  }, []);

  const handleMouseDown = useCallback(
    (nodeId: string, startCol: number, endCol: number | null, e: React.MouseEvent) => {
      if (isReadOnly) return; // view-only or archived: bars can be hovered but not moved
      e.preventDefault();
      e.stopPropagation();

      const target = e.target as HTMLElement;
      let type: ActiveInteraction["type"] = "move";
      if (target.className.includes("handle-left")) type = "resize-left";
      else if (target.className.includes("handle-right")) type = "resize-right";

      const { left, width } = getBarGeometry(startCol, endCol, viewScale);
      setInteraction({
        nodeId,
        type,
        startX: e.clientX,
        startY: e.clientY,
        originalLeft: left,
        originalWidth: width,
        originalRow: 0,
      });
    },
    [viewScale, isReadOnly],
  );

  const commitDragChange = useCallback(
    async (active: ActiveInteraction, deltaDays: number, deltaWidthDays: number, descendants: string[]) => {
      const targetNode = nodes.find((n) => n.id === active.nodeId);
      if (!targetNode) return;

      const { newStart, newEnd } = shiftNodeDates(targetNode, active.type, deltaDays, deltaWidthDays);
      try {
        await updateNode(projectId, targetNode.id, {
          startDate: newStart.toISOString(),
          endDate: newEnd.toISOString(),
        });
        if (active.type === "move" && deltaDays !== 0 && descendants.length > 0) {
          await shiftDescendantsSequentially(projectId, nodes, descendants, deltaDays);
        }
        const extension = buildPendingExtension(targetNode, newStart, newEnd);
        if (extension) setPendingExtension(extension);
      } catch (err) {
        console.error("Error updating node timeline dates:", err);
      } finally {
        setOptimisticChanges((prev) => clearOptimisticKeys(prev, active.nodeId, descendants));
      }
    },
    [nodes, projectId],
  );

  useEffect(() => {
    if (!interaction) return;
    const unitPixels = viewScale === "days" ? 40 : 20;

    const handleMouseMove = (e: MouseEvent) => {
      const deltaDays = Math.round((e.clientX - interaction.startX) / unitPixels);
      const deltaPixels = deltaDays * unitPixels;
      const descendants = getDescendantNodeIds(nodes, interaction.nodeId);
      setOptimisticChanges((prev) => {
        const next = computeOptimisticOffsets(interaction, deltaPixels, unitPixels, descendants, prev);
        optimisticRef.current = next;
        return next;
      });
    };

    const handleMouseUp = async () => {
      const currentOpt = optimisticRef.current[interaction.nodeId];
      const deltaDays = currentOpt ? Math.round(currentOpt.leftOffset / unitPixels) : 0;
      const deltaWidthDays = currentOpt ? Math.round(currentOpt.widthOffset / unitPixels) : 0;
      const descendants = getDescendantNodeIds(nodes, interaction.nodeId);

      movedRef.current = deltaDays !== 0 || deltaWidthDays !== 0;
      if (movedTimerRef.current) clearTimeout(movedTimerRef.current);
      movedTimerRef.current = setTimeout(() => { movedRef.current = false; }, 0);
      setInteraction(null);

      if (deltaDays === 0 && deltaWidthDays === 0) {
        setOptimisticChanges((prev) => clearOptimisticKeys(prev, interaction.nodeId, descendants));
        return;
      }
      await commitDragChange(interaction, deltaDays, deltaWidthDays, descendants);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [interaction, nodes, viewScale, commitDragChange]);

  const confirmParentExtension = useCallback(async () => {
    if (!pendingExtension) return;
    try {
      await updateNode(projectId, pendingExtension.parentNodeId, {
        startDate: pendingExtension.updatedParentStart,
        endDate: pendingExtension.updatedParentEnd,
      });
    } catch (err) {
      console.error("Failed to extend parent node:", err);
    } finally {
      setPendingExtension(null);
    }
  }, [pendingExtension, projectId]);

  return {
    interaction,
    optimisticChanges,
    pendingExtension,
    movedRef,
    handleMouseDown,
    dismissParentExtension: () => setPendingExtension(null),
    confirmParentExtension,
  };
}
