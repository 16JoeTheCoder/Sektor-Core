import { Component, type ReactNode } from "react";
import { ErrorState } from "../ui/kit";

/** Keeps the shell usable when one module fails to load or render. */
export class ModuleBoundary extends Component<{ children: ReactNode }, { failed: string | null }> {
  override state: { failed: string | null } = { failed: null };
  static getDerivedStateFromError(error: unknown) {
    return { failed: error instanceof Error ? error.message : "Unknown error" };
  }
  override render() {
    if (this.state.failed === null) return this.props.children;
    return <ErrorState message={`This screen stopped working: ${this.state.failed}`} onRetry={() => location.reload()} />;
  }
}
