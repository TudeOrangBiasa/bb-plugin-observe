// Ballast service monitors (Phase 2): user-defined HTTP(S) targets the
// local guard probes on an interval. Local-host probes only: when a remote
// machine is selected this panel is read-only, mirroring the Relief tab.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { toneText } from "@/lib/ui";
import { GenuiRenderer } from "@/components/genui-renderer";
import type { UiAction, UiNode } from "@/lib/ui-spec";
import type { MonitorStripPoint, MonitorWithUptime } from "@/lib/contract";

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

/**
 * Clone a monitor card spec dropping the buttons `remove` rejects. The shell
 * uses this to hide Pause while editing and Edit/Pause while a delete
 * confirmation is open, exactly as the old handwritten MonitorCard did; the
 * spec itself is a snapshot and knows nothing about shell state.
 */
function filterMonitorButtons(node: UiNode, remove: (action: UiAction) => boolean): UiNode {
  if (node.kind === "card" || node.kind === "row" || node.kind === "stack") {
    return {
      ...node,
      children: node.children
        .map((child) => filterMonitorButtons(child, remove))
        .filter((child) => !(child.kind === "button" && remove(child.action))),
    };
  }
  return node;
}

/**
 * The monitor a spec card belongs to, read from its toggle/edit button
 * actions. Matching by monitorId (not by position or title) keeps cards
 * aligned when the builder orders by state or prepends diagnostic cards.
 */
function specCardMonitorId(node: UiNode): number | null {
  if (node.kind === "card" || node.kind === "row" || node.kind === "stack") {
    for (const child of node.children) {
      const found = specCardMonitorId(child);
      if (found !== null) return found;
    }
    return null;
  }
  if (
    node.kind === "button" &&
    (node.action.type === "monitor-toggle" || node.action.type === "monitor-edit")
  ) {
    return node.action.monitorId;
  }
  return null;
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

export function ServicesPanel({
  isRemote,
  machineName,
}: {
  isRemote: boolean;
  machineName?: string;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const [monitors, setMonitors] = useState<MonitorView[]>([]);
  const [spec, setSpec] = useState<UiNode | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [intervalDraft, setIntervalDraft] = useState("60");
  const [expectedMinDraft, setExpectedMinDraft] = useState("200");
  const [expectedMaxDraft, setExpectedMaxDraft] = useState("399");
  const [formError, setFormError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [diagnoseBusy, setDiagnoseBusy] = useState(false);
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
    // Monitor cards are spec-rendered; the handwritten shell keeps the add
    // form, the edit form, and the two-step delete confirm around them.
    rpc.call("uiSpec", { tab: "services" }).then(
      (result) => setSpec(result.spec),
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

  // The only actions a services spec can carry. Toggle goes through the
  // existing monitorsToggle RPC and refreshes both data and spec; edit opens
  // the existing handwritten edit form below that monitor's card.
  const handleSpecAction = (action: UiAction) => {
    if (action.type === "monitor-toggle") {
      setBusyId(action.monitorId);
      rpc.call("monitorsToggle", { id: action.monitorId, enabled: action.enabled }).then(
        () => {
          setBusyId(null);
          load();
        },
        (cause: unknown) => {
          setBusyId(null);
          setLoadError(errorMessage(cause));
        },
      );
      return;
    }
    if (action.type === "monitor-edit") {
      toggleEdit(action.monitorId);
      return;
    }
    if (action.type === "diagnose") {
      setDiagnoseBusy(true);
      rpc.call("escalate", { note: action.topic }).then(
        () => setDiagnoseBusy(false),
        (cause: unknown) => {
          setDiagnoseBusy(false);
          setLoadError(errorMessage(cause));
        },
      );
      return;
    }
    if (action.type === "refresh") load();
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

      {spec === null ? (
        <p className="px-1 text-sm text-muted-foreground">Loading monitors…</p>
      ) : monitors.length === 0 ? (
        <GenuiRenderer spec={spec} bare onAction={handleSpecAction} />
      ) : (
        <>
          {spec.kind === "stack"
            ? spec.children
                .filter((child) => child.kind === "card" && specCardMonitorId(child) === null)
                .map((child, index) => (
                  <GenuiRenderer
                    key={`spec-extra-${index}`}
                    spec={child}
                    bare
                    onAction={handleSpecAction}
                    disabledForAction={(action) => action.type === "diagnose" && diagnoseBusy}
                  />
                ))
            : null}
          <div className="flex items-baseline justify-between gap-2 px-1">
            <h2 className="text-sm font-medium">Monitors</h2>
            {downCount > 0 ? (
              <span className={cn("text-xs tabular-nums", toneText.critical)}>{downCount} down</span>
            ) : null}
          </div>
          {monitors.map((view, index) => {
            const id = view.monitor.id;
            const editing = editingId === id;
            const confirmingDelete = confirmDeleteId === id;
            const cardNode =
              spec.kind === "stack"
                ? spec.children.find(
                    (child) => child.kind === "card" && specCardMonitorId(child) === id,
                  )
                : undefined;
            const filtered =
              cardNode === undefined
                ? undefined
                : filterMonitorButtons(cardNode, (action) =>
                    (action.type === "monitor-toggle" || action.type === "monitor-edit") &&
                    action.monitorId === id &&
                    ((editing && action.type === "monitor-toggle") || confirmingDelete),
                  );
            return (
              <div key={id} className="space-y-2">
                {filtered !== undefined ? (
                  <GenuiRenderer
                    spec={filtered}
                    bare
                    onAction={handleSpecAction}
                    disabledForAction={(action) =>
                      busyId !== null &&
                      (action.type === "monitor-toggle" || action.type === "monitor-edit") &&
                      action.monitorId === busyId
                    }
                  />
                ) : null}
                {editing ? (
                  <Card className="p-4">
                    <MonitorEditForm
                      view={view}
                      busy={busyId === id}
                      errorText={editError}
                      onCancel={() => toggleEdit(id)}
                      onSave={(draft) => saveEdit(view, draft)}
                    />
                  </Card>
                ) : null}
                {confirmingDelete ? (
                  <Card className="p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm">Delete {view.monitor.name}?</span>
                      <span className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={busyId === id}
                          aria-label={`Confirm delete ${view.monitor.name}`}
                          onClick={() => remove(id)}
                        >
                          Confirm delete
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busyId === id}
                          aria-label={`Cancel delete ${view.monitor.name}`}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </Button>
                      </span>
                    </div>
                  </Card>
                ) : editing ? null : (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busyId === id}
                      aria-label={`Delete ${view.monitor.name}`}
                      onClick={() => setConfirmDeleteId(id)}
                    >
                      Delete
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
