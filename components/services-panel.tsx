// Ballast service monitors (Phase 2): user-defined HTTP(S) targets the
// local guard probes on an interval. Local-host probes only: when a remote
// machine is selected this panel is read-only, mirroring the Relief tab.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/consumers";
import { cn } from "@/lib/utils";
import { formatAgo } from "@/lib/format";
import { toneBorder, toneFill, toneText, type Tone } from "@/lib/ui";
import type { MonitorState, MonitorStripPoint, MonitorWithUptime } from "@/lib/contract";

/**
 * Local view type: the backend worker is adding `strip90` (90 daily buckets)
 * to the monitorsList payload additively. Declaring it optional here keeps
 * this panel typecorrect and rendering against both the old payload (no
 * strip90: the 90d strip is simply not rendered) and the new one, without
 * editing lib/contract.ts from this slice.
 */
type MonitorView = MonitorWithUptime & { strip90?: MonitorStripPoint[] };

type MonitorDraft = {
  name: string;
  url: string;
  intervalSec: number;
  expectedMin: number;
  expectedMax: number;
  timeoutSec: number;
};
import type { rpcContract } from "../server";

const SERVICES_POLL_MS = 30_000;

const STATE_META: Record<MonitorState, { label: string; tone: Tone; icon: string }> = {
  up: { label: "Up", tone: "good", icon: "CircleCheck" },
  down: { label: "Down", tone: "critical", icon: "AlertTriangle" },
  paused: { label: "Paused", tone: "neutral", icon: "Info" },
  pending: { label: "Pending", tone: "neutral", icon: "Info" },
};

function formatUptime(percent: number | null): string {
  return percent === null ? "--" : `${percent.toFixed(1)}%`;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Inline edit form for one monitor. Rendered only while editing, so its
 * draft state mounts fresh from the monitor each time the form opens and no
 * sync effect is needed when another monitor was edited before.
 */
function MonitorEditForm({
  view,
  busy,
  errorText,
  onCancel,
  onSave,
}: {
  view: MonitorView;
  busy: boolean;
  errorText: string | null;
  onCancel: () => void;
  onSave: (draft: MonitorDraft) => void;
}) {
  const { monitor } = view;
  const idPrefix = `ballast-monitor-edit-${monitor.id}`;
  const [name, setName] = useState(monitor.name);
  const [url, setUrl] = useState(monitor.url);
  const [intervalDraft, setIntervalDraft] = useState(String(monitor.intervalSec));
  const [expectedMinDraft, setExpectedMinDraft] = useState(String(monitor.expectedMin));
  const [expectedMaxDraft, setExpectedMaxDraft] = useState(String(monitor.expectedMax));
  const [timeoutDraft, setTimeoutDraft] = useState(String(monitor.timeoutSec));
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const intervalSec = Number(intervalDraft);
    const expectedMin = Number(expectedMinDraft);
    const expectedMax = Number(expectedMaxDraft);
    const timeoutSec = Number(timeoutDraft);
    if (
      ![intervalSec, expectedMin, expectedMax, timeoutSec].every((value) => Number.isFinite(value))
    ) {
      setLocalError("Interval, expected status, and timeout must be numbers.");
      return;
    }
    setLocalError(null);
    onSave({
      name: name.trim(),
      url: url.trim(),
      intervalSec: Math.round(intervalSec),
      expectedMin: Math.round(expectedMin),
      expectedMax: Math.round(expectedMax),
      timeoutSec: Math.round(timeoutSec),
    });
  };

  const labelClass = "block text-xs font-medium text-muted-foreground";
  const inputClass = "mt-1 h-8";
  const shownError = localError ?? errorText;

  return (
    <form onSubmit={submit} className="mt-3 space-y-3 border-t border-border pt-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_1.4fr]">
        <div>
          <label className={labelClass} htmlFor={`${idPrefix}-name`}>
            Name
          </label>
          <Input
            id={`${idPrefix}-name`}
            value={name}
            className={inputClass}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor={`${idPrefix}-url`}>
            URL
          </label>
          <Input
            id={`${idPrefix}-url`}
            value={url}
            inputMode="url"
            autoCapitalize="off"
            spellCheck={false}
            className={inputClass}
            onChange={(event) => setUrl(event.target.value)}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <label className={labelClass} htmlFor={`${idPrefix}-interval`}>
            Interval (seconds)
          </label>
          <Input
            id={`${idPrefix}-interval`}
            value={intervalDraft}
            inputMode="numeric"
            className={cn(inputClass, "tabular-nums")}
            onChange={(event) => setIntervalDraft(event.target.value)}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor={`${idPrefix}-expected-min`}>
            Expected min status
          </label>
          <Input
            id={`${idPrefix}-expected-min`}
            value={expectedMinDraft}
            inputMode="numeric"
            className={cn(inputClass, "tabular-nums")}
            onChange={(event) => setExpectedMinDraft(event.target.value)}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor={`${idPrefix}-expected-max`}>
            Expected max status
          </label>
          <Input
            id={`${idPrefix}-expected-max`}
            value={expectedMaxDraft}
            inputMode="numeric"
            className={cn(inputClass, "tabular-nums")}
            onChange={(event) => setExpectedMaxDraft(event.target.value)}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor={`${idPrefix}-timeout`}>
            Timeout (seconds)
          </label>
          <Input
            id={`${idPrefix}-timeout`}
            value={timeoutDraft}
            inputMode="numeric"
            className={cn(inputClass, "tabular-nums")}
            onChange={(event) => setTimeoutDraft(event.target.value)}
          />
        </div>
      </div>
      {shownError === null ? null : (
        <p className="rounded-md border border-destructive/40 px-3 py-2 text-xs text-destructive">
          {shownError}
        </p>
      )}
      <div className="flex items-center gap-1.5">
        <Button
          type="submit"
          size="sm"
          disabled={busy}
          aria-label={`Save changes to ${monitor.name}`}
        >
          {busy ? "Saving…" : "Save"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          aria-label={`Cancel editing ${monitor.name}`}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function MonitorCard({
  view,
  busy,
  confirmingDelete,
  editing,
  editError,
  onToggle,
  onDeleteRequest,
  onDeleteConfirm,
  onDeleteCancel,
  onEditToggle,
  onEditSave,
}: {
  view: MonitorView;
  busy: boolean;
  confirmingDelete: boolean;
  editing: boolean;
  editError: string | null;
  onToggle: () => void;
  onDeleteRequest: () => void;
  onDeleteConfirm: () => void;
  onDeleteCancel: () => void;
  onEditToggle: () => void;
  onEditSave: (draft: MonitorDraft) => void;
}) {
  const { monitor, state } = view;
  const meta = STATE_META[state];
  const downCount = monitor.consecutiveFailures;
  const stripSummary = `${monitor.name}: ${state}, 24h uptime ${formatUptime(view.uptime24h)}, last checked ${formatAgo(view.lastCheckedAtMs)}`;
  const strip90 = view.strip90 !== undefined && view.strip90.length > 0 ? view.strip90 : null;
  const strip90Summary =
    strip90 === null
      ? null
      : `${monitor.name}: last 90 days, ${strip90.filter((point) => point.ok === true).length} ok days, ${strip90.filter((point) => point.ok === false).length} failed days, ${strip90.filter((point) => point.ok === null).length} days without a probe`;
  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium">{monitor.name}</span>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
                toneBorder[meta.tone],
                toneText[meta.tone],
              )}
            >
              <Icon name={meta.icon} className="size-3.5" aria-hidden />
              {meta.label}
              {state === "down" && downCount > 0 ? ` · ${downCount} failures` : null}
            </span>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground" title={monitor.url}>
            {monitor.url}
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-1.5">
          {confirmingDelete ? null : (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                aria-pressed={editing}
                aria-label={`Edit ${monitor.name}`}
                onClick={onEditToggle}
              >
                Edit
              </Button>
              {editing ? null : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  aria-label={`${monitor.enabled ? "Pause" : "Resume"} ${monitor.name}`}
                  onClick={onToggle}
                >
                  {monitor.enabled ? "Pause" : "Resume"}
                </Button>
              )}
            </>
          )}
          {confirmingDelete ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={busy}
                aria-label={`Confirm delete ${monitor.name}`}
                onClick={onDeleteConfirm}
              >
                Confirm delete
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={`Cancel delete ${monitor.name}`}
                onClick={onDeleteCancel}
              >
                Cancel
              </Button>
            </>
          ) : editing ? null : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={`Delete ${monitor.name}`}
              onClick={onDeleteRequest}
            >
              Delete
            </Button>
          )}
        </span>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <span className="w-6 shrink-0 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
          24h
        </span>
        <div className="flex min-w-0 flex-1 gap-[2px]" role="img" aria-label={stripSummary}>
          {view.strip60.map((point, index) => (
            <div
              key={index}
              className={cn(
                "h-4 min-w-0 flex-1 rounded-[2px]",
                point.ok === null ? "bg-muted-foreground/15" : toneFill[point.ok ? "good" : "critical"],
              )}
              title={`${new Date(point.atMs).toLocaleString()} · ${
                point.ok === null ? "no probe" : point.ok ? "ok" : "failed"
              }`}
            />
          ))}
        </div>
      </div>

      {strip90 === null ? null : (
        <div className="mt-1.5 flex items-center gap-2">
          <span className="w-6 shrink-0 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            90d
          </span>
          <div className="flex min-w-0 flex-1 gap-[2px]" role="img" aria-label={strip90Summary ?? undefined}>
            {strip90.map((point, index) => (
              <div
                key={index}
                className={cn(
                  "h-2 min-w-0 flex-1 rounded-[2px]",
                  point.ok === null ? "bg-muted-foreground/15" : toneFill[point.ok ? "good" : "critical"],
                )}
                title={`${new Date(point.atMs).toLocaleDateString()} · ${
                  point.ok === null ? "no probe" : point.ok ? "ok" : "failed"
                }`}
              />
            ))}
          </div>
        </div>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
        <span>
          {view.lastLatencyMs === null ? "--" : `${view.lastLatencyMs} ms`}
          {" · "}
          {formatAgo(view.lastCheckedAtMs)}
        </span>
        <span>24h uptime {formatUptime(view.uptime24h)}</span>
        <span>7d uptime {formatUptime(view.uptime7d)}</span>
        <span>every {monitor.intervalSec}s</span>
        <span>
          status {monitor.expectedMin}-{monitor.expectedMax}
        </span>
      </div>

      {editing ? (
        <MonitorEditForm view={view} busy={busy} errorText={editError} onCancel={onEditToggle} onSave={onEditSave} />
      ) : null}
    </Card>
  );
}

export function ServicesPanel({
  isRemote,
  machineName,
}: {
  isRemote: boolean;
  machineName?: string;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [monitors, setMonitors] = useState<MonitorView[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [intervalDraft, setIntervalDraft] = useState("60");
  const [expectedMinDraft, setExpectedMinDraft] = useState("200");
  const [expectedMaxDraft, setExpectedMaxDraft] = useState("399");
  const [formError, setFormError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (isRemote) return;
    rpc.call("monitorsList", {}).then(
      (result) => {
        // Defensive: strip90 is additive on the payload and not yet in the
        // contract type, hence the local MonitorView intersection above.
        setMonitors(result.monitors as MonitorView[]);
        setLoadError(null);
      },
      (cause: unknown) => setLoadError(errorMessage(cause)),
    );
  }, [rpc, isRemote]);

  useEffect(() => {
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, SERVICES_POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useRealtime("pressure", load);

  if (isRemote) {
    return (
      <div className="px-4 pt-4 md:px-5">
        <Card className="p-4">
          <p className="max-w-md text-sm text-muted-foreground">
            Service monitors are probes that run on this machine, so they are read-only while{" "}
            {machineName ?? "another machine"} is selected. Switch back to This machine to add,
            pause, or delete monitors.
          </p>
        </Card>
      </div>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const intervalSec = Number(intervalDraft);
    const expectedMin = Number(expectedMinDraft);
    const expectedMax = Number(expectedMaxDraft);
    if (!Number.isFinite(intervalSec)) {
      setFormError("Interval must be a number of seconds (minimum 30).");
      return;
    }
    if (!Number.isFinite(expectedMin) || !Number.isFinite(expectedMax)) {
      setFormError("Expected status range must be two numbers (for example 200 to 399).");
      return;
    }
    setAdding(true);
    setFormError(null);
    rpc
      .call("monitorsUpsert", {
        name: name.trim(),
        url: url.trim(),
        intervalSec: Math.round(intervalSec),
        expectedMin: Math.round(expectedMin),
        expectedMax: Math.round(expectedMax),
      })
      .then(
        () => {
          setName("");
          setUrl("");
          setAdding(false);
          load();
        },
        (cause: unknown) => {
          setAdding(false);
          setFormError(errorMessage(cause));
        },
      );
  };

  const toggleEdit = (id: number) => {
    setConfirmDeleteId(null);
    setEditError(null);
    setEditingId((current) => (current === id ? null : id));
  };

  const saveEdit = (view: MonitorView, draft: MonitorDraft) => {
    setBusyId(view.monitor.id);
    setEditError(null);
    rpc.call("monitorsUpsert", { id: view.monitor.id, ...draft }).then(
      () => {
        setBusyId(null);
        setEditingId(null);
        setEditError(null);
        load();
      },
      (cause: unknown) => {
        setBusyId(null);
        setEditError(errorMessage(cause));
      },
    );
  };

  const toggle = (view: MonitorView) => {
    setBusyId(view.monitor.id);
    rpc.call("monitorsToggle", { id: view.monitor.id, enabled: !view.monitor.enabled }).then(
      () => {
        setBusyId(null);
        load();
      },
      (cause: unknown) => {
        setBusyId(null);
        setLoadError(errorMessage(cause));
      },
    );
  };

  const remove = (id: number) => {
    setBusyId(id);
    rpc.call("monitorsDelete", { id }).then(
      () => {
        setBusyId(null);
        setConfirmDeleteId(null);
        setEditingId((current) => (current === id ? null : current));
        setEditError(null);
        load();
      },
      (cause: unknown) => {
        setBusyId(null);
        setLoadError(errorMessage(cause));
      },
    );
  };

  const downCount = monitors.filter((view) => view.state === "down").length;

  return (
    <div className="space-y-3 px-4 py-4 md:px-5">
      {loadError === null ? null : (
        <p className="rounded-md border border-destructive/40 px-3 py-2 text-xs text-destructive">
          {loadError}
        </p>
      )}

      <Card className="p-4">
        <form onSubmit={submit} className="space-y-3">
          <h3 className="text-sm font-medium">Add monitor</h3>
          <div className="grid items-end gap-3 sm:grid-cols-[1fr_1.4fr_7rem_6rem_6rem_auto]">
            <div>
              <label className="block text-xs font-medium text-muted-foreground" htmlFor="ballast-monitor-name">
                Name
              </label>
              <Input
                id="ballast-monitor-name"
                value={name}
                placeholder="Homelab health"
                className="mt-1 h-8"
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground" htmlFor="ballast-monitor-url">
                URL
              </label>
              <Input
                id="ballast-monitor-url"
                value={url}
                placeholder="https://nas.local/health"
                inputMode="url"
                autoCapitalize="off"
                spellCheck={false}
                className="mt-1 h-8"
                onChange={(event) => setUrl(event.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground" htmlFor="ballast-monitor-interval">
                Interval (seconds)
              </label>
              <Input
                id="ballast-monitor-interval"
                value={intervalDraft}
                inputMode="numeric"
                className="mt-1 h-8 tabular-nums"
                onChange={(event) => setIntervalDraft(event.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground" htmlFor="ballast-monitor-expected-min">
                Expected min status
              </label>
              <Input
                id="ballast-monitor-expected-min"
                value={expectedMinDraft}
                inputMode="numeric"
                className="mt-1 h-8 tabular-nums"
                onChange={(event) => setExpectedMinDraft(event.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-muted-foreground" htmlFor="ballast-monitor-expected-max">
                Expected max status
              </label>
              <Input
                id="ballast-monitor-expected-max"
                value={expectedMaxDraft}
                inputMode="numeric"
                className="mt-1 h-8 tabular-nums"
                onChange={(event) => setExpectedMaxDraft(event.target.value)}
              />
            </div>
            <Button type="submit" size="sm" disabled={adding} aria-label="Add monitor">
              {adding ? "Adding…" : "Add monitor"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Probed from this machine every interval (minimum 30s). A service counts as up when its
            status falls inside your expected range (default 200 to 399).
          </p>
          {formError === null ? null : (
            <p className="rounded-md border border-destructive/40 px-3 py-2 text-xs text-destructive">
              {formError}
            </p>
          )}
        </form>
      </Card>

      {monitors.length === 0 ? (
        <Card className="p-4">
          <EmptyState
            icon="Globe"
            title="No service monitors yet"
            body="Add your first monitor above. Ballast probes it from this machine on your interval (minimum 30 seconds) and keeps the last 90 days of probe history for the uptime figures."
          />
        </Card>
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-2 px-1">
            <h2 className="text-sm font-medium">Monitors</h2>
            {downCount > 0 ? (
              <span className={cn("text-xs tabular-nums", toneText.critical)}>{downCount} down</span>
            ) : null}
          </div>
          {monitors.map((view) => (
            <MonitorCard
              key={view.monitor.id}
              view={view}
              busy={busyId === view.monitor.id}
              confirmingDelete={confirmDeleteId === view.monitor.id}
              editing={editingId === view.monitor.id}
              editError={editingId === view.monitor.id ? editError : null}
              onToggle={() => toggle(view)}
              onDeleteRequest={() => setConfirmDeleteId(view.monitor.id)}
              onDeleteConfirm={() => remove(view.monitor.id)}
              onDeleteCancel={() => setConfirmDeleteId(null)}
              onEditToggle={() => toggleEdit(view.monitor.id)}
              onEditSave={(draft) => saveEdit(view, draft)}
            />
          ))}
        </>
      )}
    </div>
  );
}
