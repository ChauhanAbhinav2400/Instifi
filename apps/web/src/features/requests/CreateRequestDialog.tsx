import { useEffect, useRef, useState } from "react";
import { useAppConfig } from "../../app/ConfigProvider.tsx";
import { useRouter } from "../../router.tsx";
import { useWallet } from "../../wallet/WalletProvider.tsx";
import { useApiQuery, invalidate } from "../../api/query.ts";
import type { AgentSummary, Balances, FinancingRequest, HcsActivity, Loan } from "../../api/types.ts";
import { formatBps, formatToken, parseBaseUnits, formatDateTime, isoOrNull } from "../../api/format.ts";
import { publicClientFromConfig, walletErrorMessage } from "../../wallet/chain.ts";
import { useTx } from "../../tx/useTx.ts";
import { erc20Abi, marketplaceAbi } from "../../tx/abis.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { TextField } from "../../ui/Field.tsx";
import { CopyValue } from "../../ui/CopyValue.tsx";
import { TxProgress } from "../../ui/TxProgress.tsx";
import { Alert, ErrorNote } from "../../ui/Feedback.tsx";
import { parseEventLogs } from "viem";
import type { Address } from "../../api/types.ts";

type FormState = {
  principal: string;
  months: string;
  maxApr: string;
  maxInstallment: string;
  maxCollateral: string;
  expiresAt: string;
};

type FormErrors = Partial<Record<keyof FormState, string>>;

function defaultExpiry(): string {
  const date = new Date(Date.now() + 60 * 60_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const EMPTY_FORM: FormState = {
  principal: "",
  months: "6",
  maxApr: "18",
  maxInstallment: "",
  maxCollateral: "",
  expiresAt: defaultExpiry(),
};

export function CreateRequestDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const config = useAppConfig();
  const wallet = useWallet();
  const router = useRouter();
  const balances = useApiQuery<Balances>(
    wallet.account ? `/api/balances/${wallet.account}` : null,
    { interval: 5_000, enabled: Boolean(wallet.account) },
  );
  const tx = useTx({ config });
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const [preflight, setPreflight] = useState<string | null>(null);
  const summaryRef = useRef<HTMLDivElement | null>(null);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    if (open) {
      setErrors({});
      setPreflight(null);
      setSubmitted(false);
      setForm((current) => {
        const expiry = Date.parse(current.expiresAt);
        return Number.isFinite(expiry) && expiry > Date.now()
          ? current
          : { ...current, expiresAt: defaultExpiry() };
      });
      tx.reset();
    }
    // Reset only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const setField = (key: keyof FormState) => (value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  const maxCollateralBalance = (() => {
    if (!balances.data) return null;
    try {
      return BigInt(balances.data.collateral);
    } catch {
      return null;
    }
  })();

  const validate = (): { errors: FormErrors; parsed: null | { principal: bigint; months: number; maxAprBps: number; maxInstallment: bigint; maxCollateral: bigint; expiresUnix: bigint } } => {
    const next: FormErrors = {};
    const limits = config.requestLimits;
    const minPrincipal = BigInt(limits.minPrincipal);
    const maxPrincipal = BigInt(limits.maxPrincipal);
    const principal = parseBaseUnits(form.principal, config.loanAsset.decimals);
    if (principal === null || principal < minPrincipal || principal > maxPrincipal) {
      next.principal = `Enter a principal between ${formatToken(minPrincipal, config.loanAsset.decimals, config.loanAsset.symbol)} and ${formatToken(maxPrincipal, config.loanAsset.decimals, config.loanAsset.symbol)}.`;
    }
    const months = Number(form.months);
    if (!Number.isInteger(months) || months < limits.minMonths || months > limits.maxMonths) {
      next.months = `Term must be ${limits.minMonths} to ${limits.maxMonths} months.`;
    }
    const apr = Number(form.maxApr);
    const maxAprBps = Math.round(apr * 100);
    if (!Number.isFinite(apr) || apr < 0 || apr > 100 || maxAprBps > limits.maxAprBps) {
      next.maxApr = `APR must be between 0% and ${formatBps(limits.maxAprBps)}.`;
    }
    const maxInstallment = parseBaseUnits(form.maxInstallment, config.loanAsset.decimals);
    if (maxInstallment === null || maxInstallment <= 0n) {
      next.maxInstallment = "Enter a maximum installment above zero.";
    }
    const maxCollateral = parseBaseUnits(form.maxCollateral, config.collateralAsset.decimals);
    if (maxCollateral === null || maxCollateral <= 0n) {
      next.maxCollateral = "Enter a maximum collateral above zero.";
    } else if (maxCollateralBalance !== null && maxCollateral > maxCollateralBalance) {
      next.maxCollateral = `You hold ${formatToken(maxCollateralBalance, config.collateralAsset.decimals, config.collateralAsset.symbol)}; the request cannot exceed that.`;
    }
    const expiryMs = form.expiresAt ? Date.parse(form.expiresAt) : Number.NaN;
    if (!Number.isFinite(expiryMs) || expiryMs <= Date.now()) {
      next.expiresAt = "Expiry must be in the future.";
    } else if (expiryMs > Date.now() + 24 * 60 * 60_000) {
      next.expiresAt = "Expiry must be within 24 hours.";
    }
    setErrors(next);
    if (Object.keys(next).length > 0) {
      return { errors: next, parsed: null };
    }
    return {
      errors: next,
      parsed: {
        principal: principal as bigint,
        months,
        maxAprBps,
        maxInstallment: maxInstallment as bigint,
        maxCollateral: maxCollateral as bigint,
        expiresUnix: BigInt(Math.floor(expiryMs / 1000)),
      },
    };
  };

  const submit = async () => {
    setSubmitted(true);
    setPreflight(null);
    const { parsed } = validate();
    if (!parsed) {
      window.setTimeout(() => summaryRef.current?.focus(), 0);
      return;
    }
    if (!wallet.account) {
      setPreflight("Connect a wallet before creating a request.");
      return;
    }
    if (wallet.chainId !== config.chainId) {
      setPreflight(`Wrong network. Switch to ${config.networkLabel} before signing.`);
      return;
    }
    setPreflight("Checking the collateral allowance.");
    try {
      const publicClient = publicClientFromConfig(config);
      const allowance = (await publicClient.readContract({
        address: config.contracts.CollateralToken,
        abi: erc20Abi,
        functionName: "allowance",
        args: [wallet.account, config.contracts.CollateralEscrow],
      })) as bigint;

      const steps = [];
      if (allowance < parsed.maxCollateral) {
        steps.push({
          kind: "contract" as const,
          label: `Step 1 of 2: Approve ${config.collateralAsset.symbol}`,
          address: config.contracts.CollateralToken,
          abi: erc20Abi,
          functionName: "approve",
          args: [config.contracts.CollateralEscrow, parsed.maxCollateral],
        });
      }
      steps.push({
        kind: "contract" as const,
        label:
          steps.length > 0
            ? "Step 2 of 2: Create request"
            : "Create request",
        address: config.contracts.CreditMarketplace,
        abi: marketplaceAbi,
        functionName: "createRequest",
        args: [
          parsed.principal,
          parsed.months,
          parsed.maxAprBps,
          parsed.maxInstallment,
          parsed.maxCollateral,
          parsed.expiresUnix,
        ],
      });

      const outcome = await tx.run({
        steps,
        refresh: ["/api/market", "/api/requests", "/api/balances", "/api/loans"],
        successMessage: "Request published on-chain. Independent lenders can now discover it.",
        onConfirmed: ({ receipts }) => {
          for (const receipt of receipts) {
            const events = parseEventLogs({
              abi: marketplaceAbi,
              eventName: "RequestCreated",
              logs: receipt.logs,
            });
            const last = events[events.length - 1];
            if (last?.args?.requestId !== undefined) {
              const requestId = String(last.args.requestId);
              invalidate(["/api/market"]);
              onClose();
              router.navigate(`/marketplace/${requestId}`);
              return;
            }
          }
          invalidate(["/api/market"]);
          onClose();
        },
      });
      if (outcome) {
        setPreflight(null);
      }
    } catch (error) {
      setPreflight(walletErrorMessage(error));
    }
  };

  const errorList = Object.entries(errors).filter(([, value]) => Boolean(value)) as Array<[string, string]>;

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (tx.busy) return;
        onClose();
      }}
      title="New financing request"
      description="Publish terms on-chain. Lenders compete against your maximum APR and collateral cap."
      size="lg"
      dismissible={!tx.busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={tx.busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} loading={tx.busy}>
            Approve collateral and create request
          </Button>
        </>
      }
    >
      <div className="stack stack-4">
        {!wallet.account ? (
          <Alert tone="info" title="Connect a wallet">
            Reads stay available, but creating a request needs the borrower wallet.
          </Alert>
        ) : null}
        {tx.busy ? <p className="inline-note">A transaction is pending. The dialog stays open until it confirms.</p> : null}
        {submitted && errorList.length > 0 ? (
          <div
            className="form-error-summary"
            role="alert"
            tabIndex={-1}
            ref={summaryRef}
          >
            <strong>Check the highlighted fields and try again.</strong>
            <ul>
              {errorList.map(([key, message]) => (
                <li key={key}>{message}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {preflight ? <ErrorNote error={new Error(preflight)} /> : null}

        <div className="form-grid">
          <TextField
            label={`Principal (${config.loanAsset.symbol})`}
            value={form.principal}
            onChange={setField("principal")}
            inputMode="decimal"
            placeholder="450"
            hint={`Between ${formatToken(config.requestLimits.minPrincipal, config.loanAsset.decimals)} and ${formatToken(config.requestLimits.maxPrincipal, config.loanAsset.decimals)}.`}
            error={errors.principal}
            required
          />
          <TextField
            label="Term (months)"
            value={form.months}
            onChange={setField("months")}
            inputMode="numeric"
            placeholder="6"
            hint={`${config.requestLimits.minMonths} to ${config.requestLimits.maxMonths} months.`}
            error={errors.months}
            required
          />
          <TextField
            label="Maximum APR (%)"
            value={form.maxApr}
            onChange={setField("maxApr")}
            inputMode="decimal"
            placeholder="22"
            hint={`At or below ${formatBps(config.requestLimits.maxAprBps)}.`}
            error={errors.maxApr}
            required
          />
          <TextField
            label={`Maximum installment (${config.loanAsset.symbol})`}
            value={form.maxInstallment}
            onChange={setField("maxInstallment")}
            inputMode="decimal"
            placeholder="85"
            error={errors.maxInstallment}
            required
          />
          <TextField
            label={`Maximum collateral (${config.collateralAsset.symbol})`}
            value={form.maxCollateral}
            onChange={setField("maxCollateral")}
            inputMode="decimal"
            placeholder="0.8"
            hint={
              balances.data
                ? `Wallet balance: ${formatToken(balances.data.collateral, config.collateralAsset.decimals, config.collateralAsset.symbol)}`
                : balances.loading
                  ? "Reading the collateral balance…"
                  : "Collateral balance unavailable."
            }
            error={errors.maxCollateral}
            required
          />
          <div className="field">
            <span className="field-label">Collateral helper</span>
            <div className="cluster">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  if (maxCollateralBalance !== null) {
                    const decimals = config.collateralAsset.decimals;
                    const base = 10n ** BigInt(decimals);
                    const whole = maxCollateralBalance / base;
                    const fraction = (maxCollateralBalance % base).toString().padStart(decimals, "0").replace(/0+$/, "");
                    setField("maxCollateral")(fraction ? `${whole}.${fraction}` : whole.toString());
                  }
                }}
                disabled={maxCollateralBalance === null || maxCollateralBalance === 0n}
              >
                Max {config.collateralAsset.symbol}
              </Button>
              <span className="hint">Spendable balance is used as the collar for this request.</span>
            </div>
          </div>
          <TextField
            label="Request expires"
            type="datetime-local"
            value={form.expiresAt}
            onChange={setField("expiresAt")}
            hint="The contract accepts 5 minutes to 7 days; this form caps the window at 24 hours."
            error={errors.expiresAt}
            required
          />
          <TextField
            label="Borrower"
            value={wallet.account ?? ""}
            onChange={() => undefined}
            readOnly
            hint="The connected wallet becomes the request borrower."
          />
        </div>

        {wallet.account ? (
          <p className="inline-note">
            Collateral approval is requested for the exact maximum collateral, never unlimited.
            <span className="mono"> {wallet.account}</span>
          </p>
        ) : null}

        <TxProgress state={tx.state} explorerUrl={config.explorerUrl} />
      </div>
    </Dialog>
  );
}