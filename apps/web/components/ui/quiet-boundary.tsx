"use client";

import { Component, type ReactNode } from "react";

/**
 * An error boundary for an optional piece of chrome (a sidebar notice, a layout nicety): if anything inside throws, while
 * rendering or in a commit (an effect, a render loop that hits React's update limit, #185), it renders `fallback` (nothing
 * by default) for the rest of the visit instead of taking the page down with it.
 */
export class QuietBoundary extends Component<{ name: string; fallback?: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error(`[${this.props.name}] hidden after an error`, error);
  }

  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}
