import { useEffect, useId, useRef, type ReactNode } from "react";

export function Dialog({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  size = "md",
  dismissible = true,
  labelledBy,
}: {
  open: boolean;
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  dismissible?: boolean;
  labelledBy?: string;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const generated = useId();
  const titleId = labelledBy ?? `dialog-${generated}-title`;
  const descriptionId = description ? `dialog-${generated}-description` : undefined;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      if (dismissible) onCloseRef.current();
    };
    const handleClose = () => {
      onCloseRef.current();
    };
    dialog.addEventListener("cancel", handleCancel);
    dialog.addEventListener("close", handleClose);
    return () => {
      dialog.removeEventListener("cancel", handleCancel);
      dialog.removeEventListener("close", handleClose);
    };
  }, [dismissible]);

  return (
    <dialog
      ref={ref}
      className={`dialog dialog-${size}`}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={!dismissible || undefined}
      onClick={(event) => {
        if (event.target === ref.current && dismissible) onClose();
      }}
    >
      <div className="dialog-surface">
        <header className="dialog-header">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description ? (
              <div className="dialog-description" id={descriptionId}>
                {description}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="dialog-close"
            onClick={onClose}
            disabled={!dismissible}
            aria-label="Close dialog"
          >
            Close
          </button>
        </header>
        <div className="dialog-body">{children}</div>
        {footer ? <footer className="dialog-footer">{footer}</footer> : null}
      </div>
    </dialog>
  );
}