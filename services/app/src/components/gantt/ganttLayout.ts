import { Node } from "@/lib/types";

export interface GanttHoverContent {
  title: string;
  subtitle?: string;
  badge?: string;
  badgeColor?: string;
}

export interface GanttParentBox {
  id: string;
  parent: Node;
  startRow: number;
  rowCount: number;
}

export interface GanttNodeLayoutInfo {
  row: number;
  isChild: boolean;
  parentBoxId?: string;
}

export interface GanttLayout {
  globalRowsCount: number;
  parentBoxes: GanttParentBox[];
  nodeLayouts: Record<string, GanttNodeLayoutInfo>;
}

export interface OptimisticChange {
  leftOffset: number;
  widthOffset: number;
  rowOffset: number;
}

export const GANTT_ROW_HEIGHT = 48;

export function getBarGeometry(startCol: number, endCol: number | null, viewScale: "days" | "weeks") {
  const daysVal = endCol !== null ? Math.max(1, endCol - startCol + 1) : 3;
  if (viewScale === "days") {
    return { left: startCol * 40, width: daysVal * 40 };
  }
  return { left: (startCol / 7) * 140, width: (daysVal / 7) * 140 };
}

export function formatNodeDateRange(node: Node): string {
  const startText = new Date(node.startDate || node.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" });
  const endText = node.endDate ? new Date(node.endDate).toLocaleDateString(undefined, { dateStyle: "medium" }) : "No end date";
  return `${startText} – ${endText}`;
}

function sortByCreatedAt(list: Node[]): Node[] {
  return [...list].sort((a, b) => {
    const timeA = new Date(a.createdAt || a.id || 0).getTime();
    const timeB = new Date(b.createdAt || b.id || 0).getTime();
    return timeA - timeB;
  });
}

function getNodeDates(node: Node) {
  const start = new Date(node.startDate || node.createdAt);
  const end = node.endDate ? new Date(node.endDate) : new Date(start);
  return { start, end };
}

function groupGanttNodes(nodes: Node[], boardLevelView: string, rowTypeIds: string[], cardTypeIds: string[]) {
  if (!boardLevelView || boardLevelView === "flat") {
    return {
      parentNodes: [] as Node[],
      childByParentId: {} as Record<string, Node[]>,
      unparentedChildren: sortByCreatedAt(nodes),
    };
  }

  const parents = nodes.filter((n) => rowTypeIds.includes(n.nodeTypeId));
  const children = nodes.filter((n) => cardTypeIds.includes(n.nodeTypeId));
  const childByParentId: Record<string, Node[]> = {};

  for (const parent of parents) {
    const parentChildren = children.filter((c) => c.parentLinks?.some((pl) => pl.parentNode?.id === parent.id));
    childByParentId[parent.id] = sortByCreatedAt(parentChildren);
  }

  const parentIds = new Set(parents.map((p) => p.id));
  const childIds = new Set(children.map((c) => c.id));
  const unparented = nodes.filter(
    (n) => !parentIds.has(n.id) && (!childIds.has(n.id) || !n.parentLinks?.some((pl) => parentIds.has(pl.parentNode?.id))),
  );

  return {
    parentNodes: parents,
    childByParentId,
    unparentedChildren: sortByCreatedAt(unparented),
  };
}

function hasLaneOverlap(lane: Node[], start: Date, end: Date): boolean {
  return lane.some((other) => {
    const { start: oStart, end: oEnd } = getNodeDates(other);
    return start < oEnd && end > oStart;
  });
}

function packParentLanes(parentNodes: Node[]): Node[][] {
  // Sort parent nodes by createdAt to maintain stable order and prevent jumping/swapping during date edits
  const sortedParents = [...parentNodes].sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
  const lanes: Node[][] = [];

  for (const parent of sortedParents) {
    const { start, end } = getNodeDates(parent);
    const openLane = lanes.find((lane) => !hasLaneOverlap(lane, start, end));
    if (openLane) {
      openLane.push(parent);
    } else {
      lanes.push([parent]);
    }
  }
  return lanes;
}

export function computeGanttLayout(
  nodes: Node[],
  boardLevelView: string,
  rowTypeIds: string[],
  cardTypeIds: string[],
): GanttLayout {
  const { parentNodes, childByParentId, unparentedChildren } = groupGanttNodes(nodes, boardLevelView, rowTypeIds, cardTypeIds);

  if (!boardLevelView || boardLevelView === "flat" || parentNodes.length === 0) {
    const nodeLayouts: Record<string, GanttNodeLayoutInfo> = {};
    nodes.forEach((n, idx) => {
      nodeLayouts[n.id] = { row: idx, isChild: false };
    });
    return { globalRowsCount: nodes.length, parentBoxes: [], nodeLayouts };
  }

  const lanes = packParentLanes(parentNodes);
  const parentBoxes: GanttParentBox[] = [];
  const nodeLayouts: Record<string, GanttNodeLayoutInfo> = {};
  let currentGlobalRow = 0;

  for (const lane of lanes) {
    let maxLaneRows = 1;
    for (const parent of lane) {
      const children = childByParentId[parent.id] || [];
      maxLaneRows = Math.max(maxLaneRows, 1 + children.length);
      nodeLayouts[parent.id] = { row: currentGlobalRow, isChild: false };
      children.forEach((child, childIdx) => {
        nodeLayouts[child.id] = { row: currentGlobalRow + 1 + childIdx, isChild: true, parentBoxId: parent.id };
      });
      parentBoxes.push({ id: parent.id, parent, startRow: currentGlobalRow, rowCount: 1 + children.length });
    }
    currentGlobalRow += maxLaneRows;
  }

  for (const child of unparentedChildren) {
    nodeLayouts[child.id] = { row: currentGlobalRow, isChild: true };
    currentGlobalRow++;
  }

  return { globalRowsCount: currentGlobalRow, parentBoxes, nodeLayouts };
}
