import { listWebhooks, getProject, getJiraIntegration } from "@/lib/actions";
import { WebhooksManager } from "@/components/WebhooksManager";
import { JiraIntegrationSettings } from "@/components/JiraIntegrationSettings";
import { appBaseUrl } from "@/lib/mail/config";

export const dynamic = 'force-dynamic';

export default async function IntegrationsPage({ params }: Readonly<{ params: Promise<{ projectId: string }> }>) {
  const { projectId } = await params;
  const project = await getProject(projectId);
  // Only the owner can list webhooks (they carry secrets); everyone else just sees the API part.
  const webhooks = project?.role === "OWNER" ? await listWebhooks(projectId) : [];
  const jiraIntegration = await getJiraIntegration(projectId);

  return (
    <div className="canvas-content flex flex-col gap-6 pb-12" style={{ maxWidth: 860 }}>
      <JiraIntegrationSettings projectId={projectId} initialIntegration={jiraIntegration} baseUrl={appBaseUrl()} />
      <WebhooksManager projectId={projectId} webhooks={webhooks} baseUrl={appBaseUrl()} />
    </div>
  );
}
