"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { createNode, getRootNodes, reorderNodes } from "@/lib/actions";
import { BacklogTree } from "./BacklogTree";
import { BacklogNodeRow } from "./BacklogNodeRow";
import { NodeSidePanel } from "./NodeSidePanel";
import { AnimatePresence, motion } from "framer-motion";
import { SearchX, Inbox } from "lucide-react";

import { BacklogToolbar, ColumnOption } from "./BacklogToolbar";
import { DragDropContext, Droppable, type DropResult } from "@hello-pangea/dnd";
import { ReorderContext, type ReorderList } from "./backlog/ReorderContext";
import { BulkBar } from "./backlog/BulkBar";
import { moveInList } from "@/lib/order";
import { PageHeader } from "./PageHeader";
import { useProject } from "./ProjectContext";
import { matchesAssignee, type AssigneeFilter } from "@/lib/assignee";
import { useUrlState } from "./ui/useUrlState";
import { useToast } from "./ui/Toast";
import { flagCodec, listCodec, stringCodec, stringWithDefault } from "@/lib/urlState";

import { Node, NodeType, Sprint } from "@/lib/types";

interface BacklogViewProps {
  readonly projectId: string;
  readonly rootNodes: Node[];
  readonly nodeTypes: NodeType[];
  readonly sprints: Sprint[];
  readonly allNodes: Node[];
}

const STANDARD_COLUMNS: ColumnOption[] = [
  { id: "status", label: "Status" },
  { id: "assignee", label: "Assignee" },
  { id: "sprintId", label: "Sprint" },
  { id: "startDate", label: "Start date" },
  { id: "endDate", label: "End date" },
];
const ASSIGNEE_CODEC = stringWithDefault("all");
const STANDARD_ORDER = ["title", "status", "assignee", "sprintId", "startDate", "endDate"];
const COLUMN_WIDTH: Record<string, string> = { status: "142px", assignee: "136px", sprintId: "150px", startDate: "84px", endDate: "84px" };

function buildColumnOptions(nodeTypes: NodeType[]): ColumnOption[] {
  const custom: ColumnOption[] = [];
  const seen = new Set<string>();
  for (const type of nodeTypes) {
    for (const field of type.fields ?? []) {
      if (seen.has(field.name)) continue;
      seen.add(field.name);
      custom.push({ id: field.name, label: field.name, group: type.name });
    }
  }
  return [...STANDARD_COLUMNS, ...custom];
}

function getAvailableRootTypes(nodeTypes: NodeType[]): NodeType[] {
  const childTypeIds = new Set(nodeTypes.flatMap((t) => t.allowedChildren?.map((ac) => ac.childNodeTypeId) || []));
  return nodeTypes.some((t) => !childTypeIds.has(t.id))
    ? nodeTypes.filter((t) => !childTypeIds.has(t.id))
    : nodeTypes;
}

function nextColumnList(selectedColumns: string[], colId: string, columnOptions: ColumnOption[]): string[] {
  const current = selectedColumns.filter((c) => c !== "title");
  const next = current.includes(colId) ? current.filter((c) => c !== colId) : [...current, colId];
  const customOrder = columnOptions.filter((o) => o.group).map((o) => o.id);
  next.sort((a, b) => {
    const ia = STANDARD_ORDER.indexOf(a);
    const ib = STANDARD_ORDER.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return customOrder.indexOf(a) - customOrder.indexOf(b);
  });
  return next.length ? next : ["none"];
}

function useBacklogReorder(params: {
  visibleRoots: Node[];
  setNodes: React.Dispatch<React.SetStateAction<Node[]>>;
  projectId: string;
  toast: ReturnType<typeof useToast>["toast"];
  refreshNodes: () => Promise<void>;
}) {
  const { visibleRoots, setNodes, projectId, toast, refreshNodes } = params;
  const lists = useRef(new Map<string, ReorderList>());
  const registry = useMemo(() => ({
    register: (listId: string, list: ReorderList) => {
      lists.current.set(listId, list);
      return () => { if (lists.current.get(listId) === list) lists.current.delete(listId); };
    },
  }), []);
  const rootsRef = useRef(visibleRoots);
  useEffect(() => { rootsRef.current = visibleRoots; });
  useEffect(() => registry.register("root", {
    ids: () => rootsRef.current.map((n) => n.id),
    apply: (ids) => setNodes((prev) => {
      const byId = new Map(prev.map((n) => [n.id, n]));
      return [...ids.map((id) => byId.get(id)).filter((n): n is Node => !!n), ...prev.filter((n) => !ids.includes(n.id))];
    }),
  }), [registry, setNodes]);

  const handleDragEnd = async (result: DropResult) => {
    const { source, destination } = result;
    if (!destination || destination.droppableId !== source.droppableId || destination.index === source.index) return;
    const list = lists.current.get(source.droppableId);
    if (!list) return;
    const next = moveInList(list.ids(), source.index, destination.index);
    list.apply(next);
    const res = await reorderNodes(projectId, next);
    if (res?.error) {
      toast({ kind: "error", message: res.error });
      await refreshNodes();
    }
  };

  return { registry, handleDragEnd };
}

function useBacklogData(projectId: string, initialNodes: Node[], showArchived: boolean, allNodes: Node[]) {
  const [nodes, setNodes] = useState<Node[]>(initialNodes);
  const [selectedNode, setSelectedNode] = useState<Node | null>(null);
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const [prevInitialNodes, setPrevInitialNodes] = useState(initialNodes);
  const [syncStamp, setSyncStamp] = useState(0);
  const [stampedFor, setStampedFor] = useState(initialNodes);
  const searchParams = useSearchParams();
  const router = useRouter();
  const urlNodeId = searchParams.get("nodeId");
  const [prevUrlNodeId, setPrevUrlNodeId] = useState<string | null>(null);

  if (initialNodes !== prevInitialNodes) {
    setPrevInitialNodes(initialNodes);
    if (!showArchived) setNodes(initialNodes);
  }
  if (stampedFor !== initialNodes) {
    setStampedFor(initialNodes);
    setSyncStamp((n) => n + 1);
  }
  if (urlNodeId !== prevUrlNodeId) {
    setPrevUrlNodeId(urlNodeId);
    const found = urlNodeId ? allNodes.find((n) => n.id === urlNodeId) : undefined;
    if (found) {
      setSelectedNode(found);
      setIsPanelOpen(true);
    }
  }

  const refreshNodes = async () => {
    const data = await getRootNodes(projectId, showArchived);
    setNodes(data);
    setSyncStamp(Date.now());
    router.refresh();
  };

  const hasLoadedOnce = useRef(showArchived);
  useEffect(() => {
    if (!hasLoadedOnce.current) {
      hasLoadedOnce.current = true;
      return;
    }
    getRootNodes(projectId, showArchived).then((data) => {
      setNodes(data);
      setSyncStamp(Date.now());
    });
  }, [showArchived, projectId]);

  return { nodes, setNodes, selectedNode, setSelectedNode, isPanelOpen, setIsPanelOpen, syncStamp, setSyncStamp, refreshNodes, router };
}

export function BacklogView({ projectId, rootNodes: initialNodes, nodeTypes, sprints, allNodes }: BacklogViewProps) {
  const { isReadOnly, currentUserId, members } = useProject();
  const { toast } = useToast();
  const [showArchived, setShowArchived] = useUrlState("archived", flagCodec);
  const [showCompleted, setShowCompleted] = useUrlState("done", flagCodec);
  const [search, setSearch] = useUrlState("q", stringCodec);
  const [colList, setColList] = useUrlState("cols", listCodec);
  const [assigneeRaw, setAssigneeFilter] = useUrlState("assignee", ASSIGNEE_CODEC);
  const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());

  const { nodes, setNodes, selectedNode, setSelectedNode, isPanelOpen, setIsPanelOpen, syncStamp, setSyncStamp, refreshNodes, router } =
    useBacklogData(projectId, initialNodes, showArchived, allNodes);

  const hideCompleted = !showCompleted;
  const assigneeFilter = assigneeRaw as AssigneeFilter;
  const defaultColumns = members.length > 1 ? ["status", "assignee", "sprintId"] : ["status", "sprintId", "startDate"];
  const selectedColumns = ["title", ...(colList.length ? colList.filter((c) => c !== "none") : defaultColumns)];
  const columnOptions = useMemo(() => buildColumnOptions(nodeTypes), [nodeTypes]);
  const availableRootTypes = useMemo(() => getAvailableRootTypes(nodeTypes), [nodeTypes]);
  const typeById = useMemo(() => new Map(nodeTypes.map((t) => [t.id, t])), [nodeTypes]);
  const visibleRoots = useMemo(() => nodes.filter((n) => !(hideCompleted && n.status === "DONE")), [nodes, hideCompleted]);
  const query = search.trim().toLowerCase();
  const filtering = !!query || assigneeFilter !== "all";
  const searchResults = useMemo(() => {
    if (!filtering) return [];
    return allNodes.filter((n) =>
      !!n.isArchived === showArchived &&
      (!hideCompleted || n.status !== "DONE") &&
      matchesAssignee(n.assigneeId, assigneeFilter, currentUserId) &&
      (!query || n.title.toLowerCase().includes(query)),
    );
  }, [allNodes, filtering, query, showArchived, hideCompleted, assigneeFilter, currentUserId]);

  const { registry, handleDragEnd } = useBacklogReorder({ visibleRoots, setNodes, projectId, toast, refreshNodes });

  const openNode = (n: Node) => { setSelectedNode(n); setIsPanelOpen(true); };
  const toggleSelect = (id: string) => setSelection((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const clearSelection = () => setSelection(new Set());

  const handleCreateRoot = async (typeId: string, typeName: string) => {
    if (isReadOnly) return;
    try {
      const newNode = await createNode(projectId, null, typeId, `New ${typeName}`);
      setNodes(await getRootNodes(projectId, showArchived));
      setSyncStamp(Date.now());
      router.refresh();
      openNode(newNode as unknown as Node);
    } catch (error) {
      console.error("Failed to create item", error);
      toast({ kind: "error", message: "Could not create that item." });
    }
  };

  const gridTemplate = ["minmax(0,1fr)", ...selectedColumns.filter((c) => c !== "title").map((c) => `minmax(90px, ${COLUMN_WIDTH[c] ?? "130px"})`)].join(" ");
  const columnLabel = (id: string) => columnOptions.find((o) => o.id === id)?.label ?? id;

  return (
    <div>
      <PageHeader title="Backlog" description="Everything planned in this project, grouped by hierarchy." />
      <div className="mb-3">
        <BacklogToolbar
          availableRootTypes={availableRootTypes}
          onAddRoot={handleCreateRoot}
          hideCompleted={hideCompleted}
          onToggleHideCompleted={() => setShowCompleted(!showCompleted)}
          showArchived={showArchived}
          onToggleShowArchived={() => setShowArchived(!showArchived)}
          hasArchivedNodes={allNodes.some((n) => n.isArchived)}
          isReadOnly={isReadOnly}
          search={search}
          onSearchChange={setSearch}
          columnOptions={columnOptions}
          selectedColumns={selectedColumns}
          onToggleColumn={(colId) => setColList(nextColumnList(selectedColumns, colId, columnOptions))}
          assigneeFilter={assigneeFilter}
          onAssigneeFilterChange={setAssigneeFilter}
        />
      </div>

      <div className="flex items-start gap-4" style={{ "--backlog-cols": gridTemplate } as React.CSSProperties}>
        <div className="min-w-0 flex-1 overflow-x-auto rounded-lg border border-border bg-panel shadow-sm">
          <div className="min-w-[640px]">
            <div className="backlog-grid-header grid items-center border-b border-border bg-sidebar pl-10 pr-3 py-2 text-xs font-medium text-muted">
              <div className="pl-8">Title</div>
              {selectedColumns.filter((c) => c !== "title").map((col) => <div key={col}>{columnLabel(col)}</div>)}
            </div>
            {filtering ? (
              <BacklogSearchResults
                projectId={projectId}
                results={searchResults}
                query={query}
                search={search}
                typeById={typeById}
                selectedNodeId={selectedNode?.id ?? null}
                selectedColumns={selectedColumns}
                sprints={sprints}
                isReadOnly={isReadOnly}
                selection={selection}
                onOpenNode={openNode}
                onNodeUpdated={refreshNodes}
                onToggleSelect={toggleSelect}
              />
            ) : (
              <BacklogHierarchyList
                projectId={projectId}
                registry={registry}
                onDragEnd={handleDragEnd}
                visibleRoots={visibleRoots}
                totalNodesCount={nodes.length}
                selection={selection}
                onToggleSelect={isReadOnly ? undefined : toggleSelect}
                nodeTypes={nodeTypes}
                onSelect={openNode}
                selectedNodeId={selectedNode?.id || null}
                hideCompleted={hideCompleted}
                isReadOnly={isReadOnly}
                selectedColumns={selectedColumns}
                sprints={sprints}
                showArchived={showArchived}
                onNodeUpdated={refreshNodes}
                syncStamp={syncStamp}
              />
            )}
          </div>
        </div>

        {selection.size > 0 && !isReadOnly && (
          <BulkBar projectId={projectId} ids={[...selection]} sprints={sprints} showingArchived={showArchived} onClear={clearSelection} onChanged={refreshNodes} />
        )}

        <AnimatePresence mode="wait">
          {isPanelOpen && selectedNode && (
            <motion.div
              key={selectedNode.id}
              initial={{ opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 16 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 z-[200] bg-bg p-2 md:sticky md:inset-auto md:top-4 md:z-auto md:max-h-[calc(100vh-2rem)] md:w-[380px] md:shrink-0 md:bg-transparent md:p-0"
            >
              <NodeSidePanel projectId={projectId} node={selectedNode} isOpen={isPanelOpen} onClose={() => setIsPanelOpen(false)} sprints={sprints} allNodes={allNodes} nodeTypes={nodeTypes} onNodeUpdated={refreshNodes} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function BacklogSearchResults(props: Readonly<{
  projectId: string;
  results: Node[];
  query: string;
  search: string;
  typeById: Map<string, NodeType>;
  selectedNodeId: string | null;
  selectedColumns: string[];
  sprints: Sprint[];
  isReadOnly: boolean;
  selection: ReadonlySet<string>;
  onOpenNode: (n: Node) => void;
  onNodeUpdated: () => void;
  onToggleSelect: (id: string) => void;
}>) {
  if (props.results.length === 0) {
    return (
      <EmptyState
        icon={<SearchX size={22} />}
        title={props.query ? `No items match “${props.search.trim()}”` : "Nothing matches this filter"}
        hint="Try a different filter, or show completed items."
      />
    );
  }
  return (
    <>
      {props.results.map((n) => (
        <BacklogNodeRow
          key={n.id}
          projectId={props.projectId}
          node={n}
          nodeType={props.typeById.get(n.nodeTypeId) ?? n.type}
          depth={0}
          isOpen={false}
          isSelected={props.selectedNodeId === n.id}
          isLoadingChildren={false}
          hasChildren={false}
          isHovered={false}
          onToggle={() => {}}
          onSelect={() => props.onOpenNode(n)}
          progress={n.status === "DONE" ? 100 : 0}
          selectedColumns={props.selectedColumns}
          sprints={props.sprints}
          isReadOnly={props.isReadOnly}
          onNodeUpdated={props.onNodeUpdated}
          checked={props.selection.has(n.id)}
          anySelected={props.selection.size > 0}
          onToggleChecked={props.isReadOnly ? undefined : () => props.onToggleSelect(n.id)}
        />
      ))}
    </>
  );
}

function BacklogHierarchyList(props: Readonly<{
  projectId: string;
  registry: { register: (listId: string, list: ReorderList) => () => void };
  onDragEnd: (result: DropResult) => void;
  visibleRoots: Node[];
  totalNodesCount: number;
  selection: ReadonlySet<string>;
  onToggleSelect?: (id: string) => void;
  nodeTypes: NodeType[];
  onSelect: (n: Node) => void;
  selectedNodeId: string | null;
  hideCompleted: boolean;
  isReadOnly: boolean;
  selectedColumns: string[];
  sprints: Sprint[];
  showArchived: boolean;
  onNodeUpdated: () => void;
  syncStamp: number;
}>) {
  return (
    <>
      <ReorderContext.Provider value={props.registry}>
        <DragDropContext onDragEnd={props.onDragEnd}>
          <Droppable droppableId="root" type="list:root">
            {(dropProvided) => (
              <div ref={dropProvided.innerRef} {...dropProvided.droppableProps}>
                {props.visibleRoots.map((node, i) => (
                  <BacklogTree
                    key={node.id}
                    index={i}
                    selection={props.selection}
                    onToggleSelect={props.onToggleSelect}
                    projectId={props.projectId}
                    node={node}
                    nodeTypes={props.nodeTypes}
                    onSelect={props.onSelect}
                    selectedNodeId={props.selectedNodeId}
                    hideCompleted={props.hideCompleted}
                    isReadOnly={props.isReadOnly}
                    selectedColumns={props.selectedColumns}
                    sprints={props.sprints}
                    showArchived={props.showArchived}
                    onNodeUpdated={props.onNodeUpdated}
                    syncStamp={props.syncStamp}
                  />
                ))}
                {dropProvided.placeholder}
              </div>
            )}
          </Droppable>
        </DragDropContext>
      </ReorderContext.Provider>
      {props.totalNodesCount === 0 && (
        <EmptyState
          icon={<Inbox size={22} />}
          title={props.showArchived ? "Nothing archived" : "Your backlog is empty"}
          hint={props.showArchived ? "Archived items show up here." : props.isReadOnly ? "" : "Create your first item with “New item” above."}
        />
      )}
    </>
  );
}

function EmptyState({ icon, title, hint }: Readonly<{ icon: React.ReactNode; title: string; hint?: string }>) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-hover text-faint">{icon}</div>
      <p className="text-sm font-medium">{title}</p>
      {hint && <p className="max-w-xs text-sm text-muted">{hint}</p>}
    </div>
  );
}
