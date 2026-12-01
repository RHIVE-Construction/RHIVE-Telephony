import React, { useState } from 'react';
import {
  UserPlus,
  Users,
  PhoneForwarded,
  ShieldCheck,
  Lock,
  Save,
  Trash2,
  Check,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import type {
  RoutingPolicy,
  TelephonyNumber,
  UserInvite,
  UserProfile,
  UserRole,
} from '../types/telephony';

interface AdminTeamViewProps {
  users: UserProfile[];
  invites: UserInvite[];
  numbers: TelephonyNumber[];
  onRefreshAdminData: () => Promise<void>;
}

const ROLE_OPTIONS: Array<{ value: UserRole; label: string }> = [
  { value: 'owner_admin', label: 'Owner Admin' },
  { value: 'office_dispatcher', label: 'Office Dispatcher' },
  { value: 'field_rep', label: 'Field Rep' },
];

export const AdminTeamView: React.FC<AdminTeamViewProps> = ({
  users,
  invites,
  numbers,
  onRefreshAdminData,
}) => {
  const { role, user: currentUser } = useAuth();

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<UserRole>('field_rep');
  const [inviteNumbers, setInviteNumbers] = useState<string[]>(['+18398676637']);
  const [submittingInvite, setSubmittingInvite] = useState(false);

  const [failoverDrafts, setFailoverDrafts] = useState<Record<string, string>>({});
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  if (role !== 'owner_admin') {
    return (
      <div
        data-testid="rbac-denied-admin"
        className="h-full flex items-center justify-center p-6"
      >
        <div className="max-w-md rounded-2xl border border-rose-500/40 bg-rose-500/10 p-6 text-center space-y-2">
          <Lock className="h-6 w-6 text-rose-400 mx-auto" />
          <h1 className="text-sm font-bold text-white">Owner Admin Clearance Required</h1>
          <p className="text-xs text-zinc-400">
            Team invites, RBAC role assignments, and DID routing policies are restricted to{' '}
            <span className="font-mono text-zinc-200">owner_admin</span>.
          </p>
        </div>
      </div>
    );
  }

  const toggleInviteDid = (e164: string) => {
    setInviteNumbers((prev) =>
      prev.includes(e164) ? prev.filter((n) => n !== e164) : [...prev, e164]
    );
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = inviteEmail.trim().toLowerCase();
    if (!cleaned || !cleaned.includes('@')) return;

    setSubmittingInvite(true);
    try {
      const created = await apiClient.createInvite({
        email: cleaned,
        role: inviteRole,
        assignedNumberIds: inviteNumbers.length > 0 ? inviteNumbers : ['+18398676637'],
        invitedBy: currentUser?.email ?? 'michael@rhiveconstruction.com',
      });
      setInviteEmail('');
      setStatusMessage(
        `Invited ${created.email} as ${created.role} (${
          created.isPersonalEmail ? 'Admin-invited personal email' : '@rhiveconstruction.com'
        }).`
      );
      await onRefreshAdminData();
    } finally {
      setSubmittingInvite(false);
    }
  };

  const handleRoleChange = async (uid: string, nextRole: UserRole) => {
    await apiClient.updateUser(uid, { role: nextRole });
    setStatusMessage(`Updated RBAC role for ${uid} -> ${nextRole}.`);
    await onRefreshAdminData();
  };

  const handleRevokeInvite = async (id: string) => {
    await apiClient.revokeInvite(id);
    setStatusMessage(`Revoked invite ${id}.`);
    await onRefreshAdminData();
  };

  const handleRoutingPolicyToggle = async (num: TelephonyNumber, nextPolicy: RoutingPolicy) => {
    await apiClient.updateNumber(num.e164, { routingPolicy: nextPolicy });
    setStatusMessage(`Set ${num.e164} routing policy -> ${nextPolicy}.`);
    await onRefreshAdminData();
  };

  const handleSaveFailover = async (num: TelephonyNumber) => {
    const draft = (failoverDrafts[num.e164] ?? num.failoverCellE164).trim();
    if (!draft) return;
    await apiClient.updateNumber(num.e164, { failoverCellE164: draft });
    setStatusMessage(`Updated failover cell for ${num.e164} -> ${draft}.`);
    await onRefreshAdminData();
  };

  return (
    <div className="h-full overflow-y-auto p-5 space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold tracking-tight text-white">
            Admin, Team RBAC &amp; 7-DID Routing Control
          </h1>
          <p className="mt-0.5 text-xs text-zinc-400">
            Invite @rhiveconstruction.com or personal emails, assign 3-tier RBAC roles, and map all
            7 RHIVE DIDs between Honey-First and Hybrid Sim-Ring with cell failover.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#EC028B]/40 bg-[#EC028B]/15 px-3 py-1 font-mono text-[11px] font-bold text-[#ff73c6]">
          <ShieldCheck className="h-3.5 w-3.5" />
          OWNER ADMIN · SOFT-DELETE PROTECTED
        </span>
      </header>

      {statusMessage && (
        <div
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 font-mono text-xs text-emerald-200 flex items-center gap-2"
        >
          <Check className="h-3.5 w-3.5 text-emerald-400" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Top Row: Invite User + Active Team Directory */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Invite User Panel */}
        <section className="xl:col-span-5 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
          <div className="flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-[#EC028B]" />
            <h2 className="text-sm font-bold text-white">Invite Team Member</h2>
          </div>

          <form onSubmit={(e) => void handleCreateInvite(e)} className="space-y-3.5">
            <div className="space-y-1">
              <label
                htmlFor="invite-email"
                className="block font-mono text-[10px] uppercase text-zinc-500"
              >
                Work (@rhiveconstruction.com) or Personal Email
              </label>
              <input
                id="invite-email"
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="rep@rhiveconstruction.com or personal@gmail.com"
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-[#EC028B] focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="invite-role"
                className="block font-mono text-[10px] uppercase text-zinc-500"
              >
                RBAC Role Tier
              </label>
              <select
                id="invite-role"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as UserRole)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-100 focus:border-[#EC028B] focus:outline-none"
              >
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label} ({opt.value})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <div className="font-mono text-[10px] uppercase text-zinc-500">
                Assign Outbound / Inbound DIDs
              </div>
              <div className="flex flex-wrap gap-1.5">
                {numbers.map((num) => {
                  const selected = inviteNumbers.includes(num.e164);
                  return (
                    <button
                      key={num.e164}
                      type="button"
                      onClick={() => toggleInviteDid(num.e164)}
                      className={`rounded-lg border px-2 py-1 font-mono text-[10px] transition cursor-pointer ${
                        selected
                          ? 'border-[#EC028B]/50 bg-[#EC028B]/20 text-white'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {num.e164}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              disabled={submittingInvite || !inviteEmail.trim()}
              className="w-full rounded-xl bg-[#EC028B] hover:bg-[#d4027d] disabled:opacity-40 py-2.5 text-xs font-bold text-white rhive-glow-sm transition cursor-pointer"
            >
              {submittingInvite ? 'Creating Firestore Invite...' : 'Send Sovereign Invite'}
            </button>
          </form>

          {/* Pending / Accepted Invites */}
          <div className="pt-3 border-t border-zinc-800/80 space-y-2">
            <div className="font-mono text-[10px] uppercase text-zinc-500">
              Invited Emails ({invites.length})
            </div>
            <div className="space-y-1.5">
              {invites.map((inv) => (
                <div
                  key={inv.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950/90 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] text-zinc-100 truncate">{inv.email}</div>
                    <div className="font-mono text-[10px] text-zinc-500">
                      {inv.role} · {inv.isPersonalEmail ? 'Personal Email' : 'RHIVE Domain'} ·{' '}
                      {inv.status}
                    </div>
                  </div>
                  {inv.status === 'pending' && (
                    <button
                      type="button"
                      aria-label={`Revoke invite for ${inv.email}`}
                      onClick={() => void handleRevokeInvite(inv.email)}
                      className="rounded-lg p-1.5 text-zinc-500 hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Active Team Directory & RBAC Role Assignment */}
        <section className="xl:col-span-7 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-bold text-white">
                Active Team &amp; 3-Tier RBAC Matrix ({users.length})
              </h2>
            </div>
            <span className="font-mono text-[10px] text-zinc-500">
              Changes sync live to /api/v2/users
            </span>
          </div>

          <div className="space-y-2.5">
            {users.map((member) => (
              <div
                key={member.uid}
                className="rounded-xl border border-zinc-800 bg-zinc-950/90 p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-white">{member.displayName}</span>
                    <span className="font-mono text-[11px] text-zinc-400 truncate">
                      {member.email}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-zinc-500">
                    <span>Identity: {member.twilioIdentity}</span>
                    <span>·</span>
                    <span>Presence: {member.presenceMode}</span>
                    {member.failoverCellE164 && (
                      <>
                        <span>·</span>
                        <span>Cell: {member.failoverCellE164}</span>
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1 pt-1">
                    {member.assignedNumberIds.map((did) => (
                      <span
                        key={did}
                        className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[9px] text-zinc-300"
                      >
                        {did}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="shrink-0">
                  <label className="sr-only" htmlFor={`role-${member.uid}`}>
                    Role for {member.displayName}
                  </label>
                  <select
                    id={`role-${member.uid}`}
                    value={member.role}
                    onChange={(e) => void handleRoleChange(member.uid, e.target.value as UserRole)}
                    className="rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-[#EC028B] focus:outline-none"
                  >
                    {ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Bottom: 7 RHIVE DIDs Routing Policy & Failover Cell Configuration */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <PhoneForwarded className="h-4 w-4 text-[#EC028B]" />
            <h2 className="text-sm font-bold text-white">
              RHIVE 7-DID Routing Policies &amp; Failover Cell Numbers
            </h2>
          </div>
          <span className="font-mono text-[10px] text-zinc-500">
            Plain &lt;Dial&gt; timeout=15s &rarr; Honey AI (zero carrier voicemail, zero conference fee)
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-zinc-800 font-mono text-[10px] uppercase text-zinc-500">
                <th className="py-2.5 pr-4">DID / Label</th>
                <th className="py-2.5 px-3">Carrier / Wave</th>
                <th className="py-2.5 px-3">Routing Policy</th>
                <th className="py-2.5 px-3">Carrier Shield</th>
                <th className="py-2.5 pl-3">Failover Cell E.164</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70 text-xs">
              {numbers.map((num) => {
                const draftVal = failoverDrafts[num.e164] ?? num.failoverCellE164;
                return (
                  <tr key={num.e164} className="hover:bg-zinc-950/60">
                    <td className="py-3 pr-4">
                      <div className="font-mono font-bold text-white">{num.e164}</div>
                      <div className="text-[11px] text-zinc-400">{num.label}</div>
                    </td>
                    <td className="py-3 px-3 font-mono text-[11px]">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          num.provider === 'twilio'
                            ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                            : num.provider === 'porting'
                              ? 'bg-[#EC028B]/20 text-[#ff73c6] border border-[#EC028B]/40'
                              : 'bg-zinc-800 text-zinc-400'
                        }`}
                      >
                        {num.provider} · W{num.wave}
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5">
                        {(['honey_first', 'hybrid_sim_ring'] as const).map((policy) => {
                          const active = num.routingPolicy === policy;
                          return (
                            <button
                              key={policy}
                              type="button"
                              onClick={() => void handleRoutingPolicyToggle(num, policy)}
                              className={`rounded-md px-2.5 py-1 font-mono text-[10px] font-semibold transition cursor-pointer ${
                                active
                                  ? 'bg-[#EC028B] text-white'
                                  : 'text-zinc-500 hover:text-zinc-200'
                              }`}
                            >
                              {policy === 'honey_first' ? 'Honey First' : 'Hybrid Sim-Ring'}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex flex-wrap gap-1 font-mono text-[9px]">
                        {[
                          { label: '10DLC', on: num.a2p10dlcAttached },
                          { label: 'CNAM', on: num.cnamAttached },
                          { label: 'STIR-A', on: num.shakenStirAttached },
                          { label: 'SHIELD', on: num.voiceIntegrityAttached },
                        ].map((flag) => (
                          <span
                            key={flag.label}
                            className={`rounded px-1.5 py-0.5 border ${
                              flag.on
                                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-600'
                            }`}
                          >
                            {flag.label}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-3 pl-3">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="tel"
                          aria-label={`Failover cell for ${num.e164}`}
                          value={draftVal}
                          onChange={(e) =>
                            setFailoverDrafts((prev) => ({ ...prev, [num.e164]: e.target.value }))
                          }
                          className="w-36 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-100 focus:border-[#EC028B] focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label={`Save failover cell for ${num.e164}`}
                          onClick={() => void handleSaveFailover(num)}
                          className="rounded-lg border border-zinc-700 bg-zinc-900 hover:border-emerald-500/50 hover:text-emerald-300 p-1.5 text-zinc-300 cursor-pointer"
                        >
                          <Save className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
