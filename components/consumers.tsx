import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { toneText } from "@/lib/ui";

/**
 * Shared empty/error state for the handwritten surfaces (panel load error,
 * settings). The observability tabs render their empty states from UI specs
 * built in lib/ui-builder.ts; this component remains for surfaces that are
 * not spec-driven.
 */
export function EmptyState({ icon, title, body }: { icon: string; title: string; body: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <Icon name={icon} className={cn("size-6", toneText.neutral)} />
      <p className="text-sm font-medium">{title}</p>
      <p className="max-w-sm text-xs text-muted-foreground">{body}</p>
    </div>
  );
}
