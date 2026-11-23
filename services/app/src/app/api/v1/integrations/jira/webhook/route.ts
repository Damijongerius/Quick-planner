import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";
import { publishChange } from "@/lib/realtime/hub";
import { adfToText, mapJiraStatusToQP } from "@/lib/jira/client";
import { markNodeAsInboundSync } from "@/lib/jira/syncOutbound";
import { POSITION_STEP } from "@/lib/order";

export async function POST(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const projectId = searchParams.get("projectId");
    const secret = searchParams.get("secret");

    if (!projectId || !secret) {
      return NextResponse.json({ error: "Missing projectId or secret" }, { status: 400 });
    }

    const integration = await prisma.jiraIntegration.findUnique({
      where: { projectId },
      include: { project: { select: { id: true, userId: true } } },
    });

    if (!integration || !integration.enabled) {
      return NextResponse.json({ message: "Jira integration not enabled for this project" }, { status: 200 });
    }

    if (integration.webhookSecret !== secret) {
      return NextResponse.json({ error: "Unauthorized: invalid webhook secret" }, { status: 401 });
    }

    const body = await req.json().catch(() => null);
    if (!body || !body.issue) {
      return NextResponse.json({ message: "No issue payload received" }, { status: 200 });
    }

    const event = (body.webhookEvent as string) || "";
    const issue = body.issue as {
      id: string;
      key: string;
      fields?: {
        summary?: string;
        description?: unknown;
        status?: { name?: string };
        issuetype?: { name?: string };
        project?: { key?: string };
      };
    };

    // Verify project key matches if present
    if (issue.fields?.project?.key && issue.fields.project.key.toUpperCase() !== integration.projectKey.toUpperCase()) {
      return NextResponse.json({ message: "Ignored issue from different project" }, { status: 200 });
    }

    const jiraKey = issue.key;
    const jiraId = String(issue.id);
    const summary = (issue.fields?.summary || jiraKey).trim();
    const description = issue.fields?.description ? adfToText(issue.fields.description) : "";
    const jiraStatus = issue.fields?.status?.name || "To Do";
    const mappedStatus = mapJiraStatusToQP(jiraStatus, integration.statusMapping as Record<string, string> | null);

    // 1. Handle issue deleted
    if (event.includes("deleted")) {
      const existingLink = await prisma.jiraIssueLink.findFirst({
        where: { integrationId: integration.id, OR: [{ jiraKey }, { jiraId }] },
      });
      if (existingLink) {
        markNodeAsInboundSync(existingLink.nodeId);
        await prisma.node.update({
          where: { id: existingLink.nodeId },
          data: { isArchived: true },
        }).catch(() => {});
        await prisma.jiraIssueLink.delete({ where: { id: existingLink.id } }).catch(() => {});
        publishChange(projectId, "nodes", integration.project.userId, existingLink.nodeId);
      }
      return NextResponse.json({ ok: true, action: "deleted" });
    }

    // 2. Check existing link
    const existingLink = await prisma.jiraIssueLink.findFirst({
      where: { integrationId: integration.id, OR: [{ jiraKey }, { jiraId }] },
      include: { node: true },
    });

    if (existingLink) {
      // Issue updated
      markNodeAsInboundSync(existingLink.nodeId);
      await prisma.node.update({
        where: { id: existingLink.nodeId },
        data: {
          title: summary,
          description: description || null,
          status: mappedStatus,
          completedAt: mappedStatus === "DONE" ? (existingLink.node.completedAt || new Date()) : null,
        },
      });

      await prisma.jiraIssueLink.update({
        where: { id: existingLink.id },
        data: { lastSyncedAt: new Date() },
      });

      publishChange(projectId, "nodes", integration.project.userId, existingLink.nodeId);
      return NextResponse.json({ ok: true, action: "updated", nodeId: existingLink.nodeId });
    }

    // 3. Issue created in Jira
    // Find default node type for this project
    const nodeType = await prisma.nodeType.findFirst({
      where: { projectId },
      orderBy: { createdAt: "asc" },
    });

    if (!nodeType) {
      return NextResponse.json({ error: "No node types found in project" }, { status: 400 });
    }

    const last = await prisma.node.aggregate({ where: { projectId }, _max: { position: true } });
    const position = (last._max.position ?? 0) + POSITION_STEP;

    const newNode = await prisma.node.create({
      data: {
        projectId,
        userId: integration.project.userId,
        nodeTypeId: nodeType.id,
        title: summary,
        description: description || null,
        status: mappedStatus,
        completedAt: mappedStatus === "DONE" ? new Date() : null,
        position,
      },
    });

    markNodeAsInboundSync(newNode.id);

    await prisma.jiraIssueLink.create({
      data: {
        integrationId: integration.id,
        nodeId: newNode.id,
        jiraKey,
        jiraId,
        lastSyncedAt: new Date(),
      },
    });

    await prisma.jiraIntegration.update({
      where: { id: integration.id },
      data: { lastSyncAt: new Date() },
    });

    publishChange(projectId, "nodes", integration.project.userId, newNode.id);
    return NextResponse.json({ ok: true, action: "created", nodeId: newNode.id });
  } catch (error) {
    console.error("[jira-webhook] error processing payload:", error);
    return NextResponse.json(
      { error: "Internal server error processing webhook" },
      { status: 500 }
    );
  }
}
