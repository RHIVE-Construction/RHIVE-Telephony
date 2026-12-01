import React, { useMemo, useState } from 'react';
import {
  Cpu,
  ShieldCheck,
  DollarSign,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  Play,
  Lock,
  Activity,
  Sparkles,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import type { SwarmStatusResponse } from '../types/telephony';

interface AiSwarmPortingViewProps {
  swarm: SwarmStatusResponse;
  onRefreshSwarm: () => Promise<void>;
}

const TICK_JOBS: Array<{
  job: 'port-sentinel' | 'cost-guard' | 'tech-radar' | 'mapek-optimize';
  label: string;
}> = [
  { job: 'port-sentinel', label: 'Run PortMaster' },
  { job: 'cost-guard', label: 'Run CostGuard' },
  { job: 'tech-radar', label: 'Run TechRadar' },
  { job: 'mapek-optimize', label: 'Run MAPE-K' },
];

export const AiSwarmPortingView: React.FC<AiSwarmPortingViewProps> = ({
  swarm,
  onRefreshSwarm,
}) => {
  const { role } = useAuth();
  const [runningJob, setRunningJob] = useState<string | null>(null);
  const [tickBanner, setTickBanner] = useState<string | null>(null);
  const [invariantFilter, setInvariantFilter] = useState<
    'ALL' | 'Intake' | 'Audio' | 'Compliance' | 'Routing'
  >('ALL');

  const filteredInvariants = useMemo(() => {
    if (invariantFilter === 'ALL') return swarm.invariants;
    return swarm.invariants.filter((inv) => inv.category === invariantFilter);
  }, [swarm.invariants, invariantFilter]);

  // Belt-and-suspenders RBAC guard
  if (role !== 'owner_admin') {
    return (
      <div
        data-testid="rbac-denied-swarm"
        className="h-full flex items-center justify-center p-6"
      >
        <div className="max-w-md rounded-2xl border border-rose-500/40 bg-rose-500/10 p-6 text-center space-y-2">
          <Lock className="h-6 w-6 text-rose-400 mx-auto" />
          <h1 className="text-sm font-bold text-white">Owner Admin Clearance Required</h1>
          <p className="text-xs text-zinc-400">
            AI Swarm, MAPE-K telemetry, and JustCall porting controls are restricted to{' '}
            <span className="font-mono text-zinc-200">owner_admin</span>.
          </p>
        </div>
      </div>
    );
  }

  const handleRunTick = async (
    job: 'port-sentinel' | 'cost-guard' | 'tech-radar' | 'mapek-optimize'
  ) => {
    setRunningJob(job);
    try {
      const res = await apiClient.triggerSwarmTick(job);
      setTickBanner(res.message);
      await onRefreshSwarm();
    } finally {
      setRunningJob(null);
    }
  };

  const passingInvariantsCount = swarm.invariants.filter((i) => i.status === 'pass').length;

  return (
    <div className="h-full overflow-y-auto p-5 space-y-5">
      {/* Header + Operating Mode + Manual Cloud Scheduler Triggers */}
      <header className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-lg font-bold tracking-tight text-white">
              AI Swarm, FinOps &amp; Porting Command
            </h1>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#EC028B]/40 bg-[#EC028B]/15 px-2.5 py-0.5 font-mono text-[10px] font-bold text-[#ff73c6]">
              <Activity className="h-3 w-3" />
              {swarm.mode}
            </span>
            <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2.5 py-0.5 font-mono text-[10px] text-zinc-400">
              OmniSwarm: {swarm.omniSwarmSpace}
            </span>
          </div>
          <p className="mt-1 text-xs text-zinc-400">
            24/7 Cloud-autonomous MAPE-K agents, zero-tax cost ledger, Waves 0–4 porting progress,
            and AQUA 18-invariant scorecard.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {TICK_JOBS.map((item) => (
            <button
              key={item.job}
              type="button"
              disabled={runningJob !== null}
              onClick={() => void handleRunTick(item.job)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 hover:border-[#EC028B]/50 hover:text-white disabled:opacity-50 px-3 py-2 font-mono text-[11px] font-semibold text-zinc-300 transition cursor-pointer"
            >
              <Play className="h-3 w-3 text-[#EC028B]" />
              <span>{runningJob === item.job ? 'Running...' : item.label}</span>
            </button>
          ))}
        </div>
      </header>

      {tickBanner && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 font-mono text-xs text-emerald-200">
          {tickBanner}
        </div>
      )}

      {/* Section 1: Twilio + Cloud Run Live Cost Tracker ($0 Recording/Storage Shield) */}
      <section className="rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/[0.07] via-zinc-900/70 to-zinc-950 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <DollarSign className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-bold text-white">
                Twilio + Cloud Run Live Cost Tracker
              </h2>
              <p className="text-[11px] font-mono text-zinc-400">
                {swarm.cost.monthLabel} · {swarm.cost.recordingsArchivedToDriveCount} recordings
                archived straight to Google Drive
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="zero-tax-shield-badge"
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/50 bg-emerald-500/15 px-3 py-1 font-mono text-xs font-bold text-emerald-300"
            >
              <ShieldCheck className="h-4 w-4" />
              $0 Recording &amp; Storage Shield ACTIVE
            </span>
            <span className="rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 font-mono text-[11px] text-zinc-300">
              --cpu-throttling: {swarm.cost.cloudRunCpuThrottlingEnabled ? 'ON' : 'ALERT'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
          {[
            {
              label: 'Twilio Recording',
              value: `$${swarm.cost.twilioRecordingCostUsd.toFixed(2)}`,
              sub: '$0.00/min client mix',
              good: true,
            },
            {
              label: 'Twilio Storage',
              value: `$${swarm.cost.twilioStorageCostUsd.toFixed(2)}`,
              sub: 'Drive zero-bleed',
              good: true,
            },
            {
              label: 'Human Stream Tax',
              value: `$${swarm.cost.twilioMediaStreamHumanTaxUsd.toFixed(2)}`,
              sub: 'Client /ws/copilot',
              good: true,
            },
            {
              label: '1:1 Conference Fee',
              value: `$${swarm.cost.twilioConferenceTaxUsd.toFixed(2)}`,
              sub: 'Plain <Dial> direct',
              good: true,
            },
            {
              label: 'Cloud Run Est./mo',
              value: `$${swarm.cost.cloudRunEstimatedMonthlyUsd.toFixed(2)}`,
              sub: 'Base Voice/SMS $18.40',
              good: false,
            },
            {
              label: 'Monthly Savings',
              value: `$${swarm.cost.projectedMonthlySavingsUsd.toFixed(2)}`,
              sub: `vs $${swarm.cost.legacyJustCallMonthlyUsd.toFixed(0)} JustCall`,
              good: true,
            },
          ].map((metric) => (
            <div
              key={metric.label}
              className="rounded-xl border border-zinc-800/90 bg-zinc-950/90 p-3 space-y-1"
            >
              <div className="font-mono text-[10px] uppercase text-zinc-500">{metric.label}</div>
              <div
                className={`font-mono text-xl font-bold ${
                  metric.good ? 'text-emerald-400' : 'text-white'
                }`}
              >
                {metric.value}
              </div>
              <div className="font-mono text-[10px] text-zinc-500">{metric.sub}</div>
            </div>
          ))}
        </div>
      </section>

      {/* Section 2: 24/7 Cloud Swarm Status & MAPE-K Monitor (5 Agents + Circuit Breakers) */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-[#EC028B]" />
            <h2 className="text-sm font-bold text-white">
              24/7 Cloud Swarm &amp; MAPE-K Autonomous Monitor
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-400">
            <span>
              Auto-Fixes:{' '}
              <strong className="text-white">
                {swarm.circuitBreakers.autoFixesUsedToday}/{swarm.circuitBreakers.maxAutoFixesPerDay}
              </strong>
            </span>
            <span>
              Draft PRs:{' '}
              <strong className="text-white">
                {swarm.circuitBreakers.draftPrsUsedToday}/{swarm.circuitBreakers.maxDraftPrsPerDay}
              </strong>
            </span>
            <span>
              Daily Spend:{' '}
              <strong className="text-emerald-400">
                ${swarm.circuitBreakers.dailySpendUsd.toFixed(2)} / $
                {swarm.circuitBreakers.dailySpendCeilingUsd.toFixed(2)}
              </strong>
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          {swarm.agents.map((agent) => (
            <div
              key={agent.id}
              className="rounded-xl border border-zinc-800 bg-zinc-950/90 p-3.5 flex flex-col justify-between gap-2.5"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-bold text-white">{agent.id}</span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 font-mono text-[9px] font-bold text-emerald-400 uppercase">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    {agent.mapekPhase}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-snug">{agent.role}</p>
              </div>

              <div className="pt-2 border-t border-zinc-800/80 space-y-1">
                <p className="text-[11px] text-zinc-200 leading-relaxed">{agent.lastOutcome}</p>
                <div className="flex items-center justify-between font-mono text-[10px] text-zinc-500">
                  <span>{agent.lastRunAt}</span>
                  <span>{agent.actionsToday} ops today</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Section 3: JustCall -> Twilio Porting Waves 0-4 Progress Board */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4 text-[#EC028B]" />
            <h2 className="text-sm font-bold text-white">
              JustCall -&gt; Twilio Porting Waves 0–4 Progress Board
            </h2>
          </div>
          <span className="font-mono text-[11px] text-zinc-400">
            Wave 0 Canary <strong className="text-[#ff73c6]">+17438876637</strong> unlocks Waves
            1–3 -&gt; Wave 4 JustCall Sunset
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-3">
          {swarm.portingWaves.map((item) => {
            const pct = Math.round((item.gatesPassed / item.gatesTotal) * 100);
            return (
              <div
                key={item.e164}
                className={`rounded-xl border p-4 space-y-3 ${
                  item.isCanary
                    ? 'border-[#EC028B]/50 bg-[#EC028B]/[0.07]'
                    : item.status === 'live_twilio'
                      ? 'border-emerald-500/30 bg-emerald-500/[0.05]'
                      : 'border-zinc-800 bg-zinc-950/90'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold text-white">{item.e164}</span>
                      {item.isCanary && (
                        <span className="rounded bg-[#EC028B] px-1.5 py-0.5 font-mono text-[9px] font-bold text-white">
                          CANARY
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-zinc-300 mt-0.5">{item.label}</div>
                    <div className="font-mono text-[10px] text-zinc-500">
                      {item.waveName} · {item.focDate}
                    </div>
                  </div>
                  <span className="font-mono text-xs font-bold text-zinc-200">
                    {item.gatesPassed}/{item.gatesTotal}
                  </span>
                </div>

                <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      item.status === 'live_twilio' ? 'bg-emerald-400' : 'bg-[#EC028B]'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  {item.milestones.map((m) => (
                    <div
                      key={m.key}
                      className="flex items-center gap-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-2 py-1 text-[10px] font-mono"
                    >
                      {m.status === 'passed' ? (
                        <CheckCircle2 className="h-3 w-3 text-emerald-400 shrink-0" />
                      ) : (
                        <Clock
                          className={`h-3 w-3 shrink-0 ${
                            m.status === 'in_progress' ? 'text-[#EC028B]' : 'text-zinc-600'
                          }`}
                        />
                      )}
                      <span
                        className={`truncate ${
                          m.status === 'passed'
                            ? 'text-zinc-200'
                            : m.status === 'in_progress'
                              ? 'text-[#ff73c6]'
                              : 'text-zinc-500'
                        }`}
                      >
                        {m.label}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 4: Honey AI Prompt Rules + AQUA 18-Invariant Scorecard */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <section className="xl:col-span-4 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#EC028B]" />
            <h2 className="text-sm font-bold text-white">Honey AI Prompt Governance</h2>
          </div>
          <div className="space-y-2.5">
            {swarm.honeyPromptRules.map((rule) => (
              <div
                key={rule.id}
                className="rounded-xl border border-zinc-800 bg-zinc-950/90 p-3.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">{rule.title}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-bold ${
                      rule.tier === 'Tier 2'
                        ? 'bg-[#EC028B]/20 text-[#ff73c6] border border-[#EC028B]/40'
                        : rule.tier === 'Tier 1'
                          ? 'bg-amber-500/15 text-amber-300'
                          : 'bg-emerald-500/15 text-emerald-300'
                    }`}
                  >
                    {rule.tier}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400 leading-relaxed">{rule.summary}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="xl:col-span-8 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-white">
                AQUA 18-Invariant Scorecard ({passingInvariantsCount}/{swarm.invariants.length}{' '}
                Passing)
              </h2>
              <p className="text-[11px] font-mono text-zinc-500">
                Canonical binary must-rules I-01 through I-18 enforced by AquaHarvester &amp;
                GoldfishRedTeam
              </p>
            </div>
            <div className="flex items-center gap-1">
              {(['ALL', 'Intake', 'Audio', 'Compliance', 'Routing'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setInvariantFilter(cat)}
                  className={`rounded-lg px-2.5 py-1 font-mono text-[10px] font-semibold cursor-pointer ${
                    invariantFilter === cat
                      ? 'bg-[#EC028B] text-white'
                      : 'bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {filteredInvariants.map((inv) => (
              <div
                key={inv.id}
                className="rounded-xl border border-zinc-800/90 bg-zinc-950/90 p-3 flex items-start justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] font-bold text-[#ff73c6]">{inv.id}</span>
                    <span className="text-xs font-semibold text-zinc-100 truncate">{inv.name}</span>
                  </div>
                  <p className="text-[11px] text-zinc-500 leading-snug">{inv.ruleSummary}</p>
                </div>
                <span
                  className={`shrink-0 rounded-md px-2 py-0.5 font-mono text-[10px] font-bold ${
                    inv.status === 'pass'
                      ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                  }`}
                >
                  {inv.passRatePct}%
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
