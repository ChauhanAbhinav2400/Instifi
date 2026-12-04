import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { failed: boolean };

export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("View render failed", error, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="page">
          <div className="panel" role="alert">
            <div className="panel-body stack stack-4">
              <h1>This view could not be rendered.</h1>
              <p className="muted">
                The page remains available. Reload to try again; if the problem persists, use the
                diagnostics page to inspect the deployment.
              </p>
              <button type="button" className="btn btn-primary btn-md" onClick={() => window.location.reload()}>
                Reload
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}