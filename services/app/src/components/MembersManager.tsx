"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Link2, Mail, Trash2, UserPlus } from "lucide-react";
import { inviteMember, removeMember, revokeInvite, updateMemberRole } from "@/lib/actions";
import type { InviteInfo, MemberInfo } from "@/lib/actions/members";
import { ROLE_HINT, ROLE_LABEL, INVITABLE_ROLES } from "@/lib/roles";
import { useProject } from "./ProjectContext";
import { PageHeader } from "./PageHeader";
import { Avatar } from "./ui/Avatar";
import { Button } from "./ui/Button";
import { Select } from "./ui/Select";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { useToast } from "./ui/Toast";

const ROLE_OPTIONS = INVITABLE_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }));

function inviteLink(token: string) {
  return `${window.location.origin}/invite/${token}`;
}

function MembersListSection({
  members,
  isOwner,
  onChangeRole,
  onRequestRemove,
}: Readonly<{
  members: MemberInfo[];
  isOwner: boolean;
  onChangeRole: (userId: string, newRole: string) => void;
  onRequestRemove: (member: MemberInfo) => void;
}>) {
  return (
    <section className="mb-6">
      <h2 className="mb-2 text-sm font-medium text-muted">
        People <span className="text-xs text-faint">{members.length}</span>
      </h2>
      <ul className="overflow-hidden rounded-lg border border-border bg-panel shadow-sm">
        {members.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 last:border-b-0">
            <Avatar src={m.image} name={m.name} size="md" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">
                {m.name || m.email}
                {m.isYou && <span className="ml-1.5 text-xs font-normal text-faint">(you)</span>}
              </p>
              {m.name && <p className="truncate text-xs text-muted">{m.email}</p>}
            </div>
            {isOwner && m.role !== "OWNER" ? (
              <>
                <div style={{ width: 120 }}>
                  <Select options={ROLE_OPTIONS} value={m.role} onChange={(v) => onChangeRole(m.id, v)} />
                </div>
                <button
                  type="button"
                  onClick={() => onRequestRemove(m)}
                  className="icon-button hover:!text-danger"
                  aria-label={`Remove ${m.name || m.email}`}
                >
                  <Trash2 size={15} />
                </button>
              </>
            ) : (
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${m.role === "OWNER" ? "bg-accent-soft text-accent" : "bg-hover text-muted"}`}>
                {ROLE_LABEL[m.role]}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function PendingInvitesSection({
  invites,
  copied,
  onCopy,
  onRevoke,
}: Readonly<{
  invites: InviteInfo[];
  copied: string | null;
  onCopy: (text: string, key: string) => void;
  onRevoke: (invite: InviteInfo) => void;
}>) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-medium text-muted">
        Pending invites <span className="text-xs text-faint">{invites.length}</span>
      </h2>
      <ul className="overflow-hidden rounded-lg border border-border bg-panel shadow-sm">
        {invites.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 last:border-b-0">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-hover text-faint"><Mail size={14} /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{i.email}</p>
              <p className="text-xs text-muted">{ROLE_LABEL[i.role]} · invited by {i.invitedByName}</p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => onCopy(inviteLink(i.token), i.id)}
              icon={copied === i.id ? <Check size={13} /> : <Link2 size={13} />}
            >
              {copied === i.id ? "Copied" : "Copy link"}
            </Button>
            <button
              type="button"
              onClick={() => onRevoke(i)}
              className="icon-button hover:!text-danger"
              aria-label={`Revoke invite for ${i.email}`}
            >
              <Trash2 size={15} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function MembersManager({ projectId, members, invites }: Readonly<{ projectId: string; members: MemberInfo[]; invites: InviteInfo[] }>) {
  const { isOwner, isArchived } = useProject();
  const router = useRouter();
  const { toast } = useToast();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<string>("EDITOR");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lastInvite, setLastInvite] = useState<{ email: string; link: string; emailed: boolean } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<MemberInfo | null>(null);
  const [removing, setRemoving] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(null), 1800);
    } catch {
      toast({ kind: "error", message: "Clipboard unavailable — copy the invite link manually." });
    }
  };

  const submitInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const result = await inviteMember(projectId, email, role);
    setBusy(false);
    if (result.error || !result.token) {
      setError(result.error ?? "Could not create the invite");
      return;
    }
    setLastInvite({ email: email.trim().toLowerCase(), link: inviteLink(result.token), emailed: !!result.emailed });
    setEmail("");
    router.refresh();
  };

  const changeRole = async (userId: string, newRole: string) => {
    const result = await updateMemberRole(projectId, userId, newRole);
    if (result.error) toast({ kind: "error", message: result.error });
    router.refresh();
  };

  const confirmRemove = async () => {
    if (!pendingRemove) return;
    setRemoving(true);
    try {
      const result = await removeMember(projectId, pendingRemove.id);
      if (result.error) toast({ kind: "error", message: result.error });
      setPendingRemove(null);
      router.refresh();
    } finally {
      setRemoving(false);
    }
  };

  const revoke = async (invite: InviteInfo) => {
    await revokeInvite(projectId, invite.id);
    router.refresh();
  };

  return (
    <div>
      <PageHeader
        title="Members"
        description={isOwner ? "Invite people to plan together. Everyone sees changes as they happen." : "The people who can open this project."}
      />

      {isOwner && !isArchived && (
        <section className="mb-6 rounded-lg border border-border bg-panel p-4 shadow-sm">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold"><UserPlus size={15} /> Invite someone</h2>
          <form onSubmit={submitInvite} className="flex flex-wrap items-start gap-2">
            <div className="min-w-[220px] flex-1">
              <label htmlFor="invite-email" className="sr-only">Email address</label>
              <input id="invite-email" type="email" required className="input-planner" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div style={{ width: 130 }}><Select options={ROLE_OPTIONS} value={role} onChange={setRole} /></div>
            <Button type="submit" loading={busy} icon={<Mail size={14} />}>Send invite</Button>
          </form>
          <p className="mt-2 text-xs text-muted">{ROLE_HINT[role === "VIEWER" ? "VIEWER" : "EDITOR"]}</p>
          {error && <p className="mt-2 text-sm text-danger" role="alert">{error}</p>}

          {lastInvite && (
            <div className="mt-3 rounded-md border border-success/30 bg-success-soft p-3 text-sm" role="status">
              <p className="font-medium text-success">Invite created for {lastInvite.email}</p>
              <p className="mt-1 text-xs text-muted">
                {lastInvite.emailed ? "We emailed them the invitation. " : ""}
                They join automatically when they sign in with that email, or you can send them this link:
              </p>
              <div className="mt-2 flex items-center gap-2">
                <code className="min-w-0 flex-1 select-all truncate rounded bg-panel px-2 py-1 text-xs">{lastInvite.link}</code>
                <Button type="button" size="sm" variant="secondary" onClick={() => copy(lastInvite.link, "last")} icon={copied === "last" ? <Check size={13} /> : <Copy size={13} />}>
                  {copied === "last" ? "Copied" : "Copy link"}
                </Button>
              </div>
            </div>
          )}
        </section>
      )}

      <MembersListSection members={members} isOwner={isOwner} onChangeRole={changeRole} onRequestRemove={setPendingRemove} />

      {isOwner && invites.length > 0 && (
        <PendingInvitesSection invites={invites} copied={copied} onCopy={copy} onRevoke={revoke} />
      )}

      <ConfirmDialog
        isOpen={!!pendingRemove}
        title={pendingRemove ? `Remove ${pendingRemove.name || pendingRemove.email}?` : "Remove member?"}
        message="Items assigned to them in this project will become unassigned."
        confirmLabel="Remove"
        variant="danger"
        loading={removing}
        onConfirm={confirmRemove}
        onCancel={() => setPendingRemove(null)}
      />
    </div>
  );
}
