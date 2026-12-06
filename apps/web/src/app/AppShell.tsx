import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link, RouteView, routeTitle, useIsActive, useRouter } from "../router.tsx";
import { useAppConfig } from "./ConfigProvider.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { HealthBanner, WalletDialog } from "./WalletDialog.tsx";
import { useWallet } from "../wallet/WalletProvider.tsx";
import { useApiQuery, invalidateAfterWrite } from "../api/query.ts";
import { usePendingApprovals } from "../api/onboarding.ts";
import { useBalances } from "../api/balances.ts";
import { useProjectionStream } from "../api/stream.ts";
import { api, errorCopy, isApiError } from "../api/client.ts";
import type { Balances, Health } from "../api/types.ts";
import { formatToken, shortAddress } from "../api/format.ts";
import { Badge } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { CopyValue } from "../ui/CopyValue.tsx";
import { ThemeToggle } from "../ui/ThemeToggle.tsx";
import { useToast } from "../ui/Toast.tsx";
import { useTx } from "../tx/useTx.ts";
import { HTS_SYSTEM_CONTRACT, htsAbi } from "../tx/abis.ts";
import { POLL } from "../api/intervals.ts";

type NavItemDef = {
  to: string;
  /** Full label, used in the mobile menu. */
  label: string;
  /** Short label for the top bar. */
  short: string;
  /** Shown in the top bar; the rest live under "More". */
  primary?: boolean;
  badge?: boolean;
};

const NAV_ITEMS: NavItemDef[] = [
  { to: "/", label: "Overview", short: "Overview", primary: true },
  { to: "/marketplace", label: "Marketplace", short: "Marketplace", primary: true },
  { to: "/loans", label: "My loans", short: "Loans", primary: true },
  { to: "/lender", label: "Lender dashboard", short: "Lender", primary: true },
  { to: "/agents", label: "Agent directory", short: "Agents", primary: true },
  { to: "/leaderboard", label: "Smartest DeFi Agent", short: "Leaderboard" },
  { to: "/activity", label: "Live agent activity", short: "Activity" },
  { to: "/economics", label: "Economics", short: "Economics" },
  { to: "/fleet", label: "Fleet / onboarding", short: "Fleet", primary: true, badge: true },
  { to: "/diagnostics", label: "Diagnostics", short: "Diagnostics" },
];

const PRIMARY_ITEMS = NAV_ITEMS.filter((item) => item.primary);
const MORE_ITEMS = NAV_ITEMS.filter((item) => !item.primary);

export function AppShell({ children }: { children: ReactNode }) {
  const config = useAppConfig();
  const wallet = useWallet();
  const router = useRouter();
  const [navOpen, setNavOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const walletButtonRef = useRef<HTMLButtonElement>(null);
  const stream = useProjectionStream();

  const health = useApiQuery<Health>("/api/health", { interval: POLL.slow });
  const pending = usePendingApprovals(wallet.account);
  const balances = useBalances(wallet.account);

  const pendingCount = pending.data?.items?.length ?? 0;

  useEffect(() => {
    if (!wallet.account) setWalletOpen(false);
  }, [wallet.account]);

  useEffect(() => {
    if (!navOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNavOpen(false);
    };
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKey);
    };
  }, [navOpen]);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to main content
      </a>

      <div className="main-shell">
        <Topbar
          title={routeTitle(router.pathname)}
          config={config}
          pendingCount={pendingCount}
          walletButtonRef={walletButtonRef}
          onOpenWallet={() => setWalletOpen(true)}
          onOpenNav={() => setNavOpen(true)}
        />
        {wallet.account ? <BalancesStrip balances={balances} /> : null}
        <main id="main" className="main">
          <div className="page page-with-banners">
            <TestFundsNotice />
            <NetworkBanner />
            {health.data ? <HealthBanner health={health.data} /> : null}
            {health.error && !health.data ? (
              <p className="inline-warning" role="status">
                Health could not be read. {errorCopy(health.error)}
              </p>
            ) : null}
            {children}
          </div>
        </main>
        <AppFooter paused={stream.paused} />
      </div>

      {navOpen ? (
        <div className="nav-overlay" role="dialog" aria-modal="true" aria-label="Navigation">
          <div className="nav-overlay-head">
            <span className="nav-overlay-logo">InstiFi</span>
            <button
              type="button"
              className="nav-overlay-close"
              onClick={() => setNavOpen(false)}
              autoFocus
            >
              Close <span aria-hidden="true">×</span>
            </button>
          </div>
          <nav aria-label="Primary mobile">
            <ul className="nav-overlay-list">
              {NAV_ITEMS.map((item, index) => (
                <li key={item.to}>
                  <Link
                    to={item.to}
                    className="nav-overlay-link"
                    aria-current={router.pathname === item.to ? "page" : undefined}
                    onClick={() => setNavOpen(false)}
                  >
                    <span className="nav-overlay-index">{String(index + 1).padStart(2, "0")}</span>
                    <span>{item.label}</span>
                    {item.badge && pendingCount > 0 ? (
                      <span className="nav-overlay-badge">{pendingCount}</span>
                    ) : null}
                    <span className="nav-overlay-arrow" aria-hidden="true">→</span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <p className="nav-overlay-foot">
            Hedera Testnet · chain {config.chainId} · test funds only
          </p>
        </div>
      ) : null}

      <WalletDialog open={walletOpen} onClose={() => setWalletOpen(false)} config={config} />
    </div>
  );
}

function NavAnchor({
  to,
  label,
  badge,
  onNavigate,
}: {
  to: string;
  label: string;
  badge?: number;
  onNavigate?: () => void;
}) {
  const active = useIsActive(to);
  return (
    <Link
      to={to}
      className="nav-link"
      aria-current={active ? "page" : undefined}
      onClick={onNavigate}
    >
      <span className="nav-label">{label}</span>
      {badge && badge > 0 ? <span className="nav-badge">{badge}</span> : null}
    </Link>
  );
}

function MoreMenu({ items }: { items: NavItemDef[] }) {
  const { pathname } = useRouter();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  const active = items.some((item) => pathname === item.to || pathname.startsWith(`${item.to}/`));

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <li className="nav-more" ref={ref}>
      <button
        type="button"
        className="nav-link nav-more-trigger"
        aria-haspopup="true"
        aria-expanded={open}
        data-active={active ? "true" : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="nav-label">More</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open ? (
        <ul className="nav-menu">
          {items.map((item) => (
            <li key={item.to}>
              <NavAnchor to={item.to} label={item.label} onNavigate={() => setOpen(false)} />
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function Topbar({
  title,
  config,
  pendingCount,
  walletButtonRef,
  onOpenWallet,
  onOpenNav,
}: {
  title: string;
  config: ReturnType<typeof useAppConfig>;
  pendingCount: number;
  walletButtonRef: RefObject<HTMLButtonElement>;
  onOpenWallet: () => void;
  onOpenNav: () => void;
}) {
  const wallet = useWallet();
  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="nav-trigger"
          onClick={onOpenNav}
          aria-label="Open navigation"
        >
          <span aria-hidden="true" />
          <span aria-hidden="true" />
          <span aria-hidden="true" />
        </button>
        <Link to="/" className="brand-link" aria-label="InstiFi overview">
          <span className="brand-mark">InstiFi</span>
        </Link>
        <span className="topbar-title">{title}</span>
      </div>

      <nav aria-label="Primary" className="nav top-nav">
        <ul className="nav-list">
          {PRIMARY_ITEMS.map((item) => (
            <li key={item.to}>
              <NavAnchor to={item.to} label={item.short} badge={item.badge ? pendingCount : 0} />
            </li>
          ))}
          <MoreMenu items={MORE_ITEMS} />
        </ul>
      </nav>

      <div className="topbar-actions">
        <span className="network-badge" data-testid="network-badge">
          <span className="network-dot" aria-hidden="true" />
          {config.networkLabel}
          {wallet.status === "wrong-network" ? <Badge tone="danger">Wrong network</Badge> : null}
        </span>
        <ThemeToggle />
        <button
          type="button"
          className="wallet-button"
          data-testid="wallet-button"
          ref={walletButtonRef}
          onClick={onOpenWallet}
          aria-label={
            wallet.account
              ? `Wallet ${shortAddress(wallet.account, 6)}, open wallet menu`
              : "Connect wallet"
          }
        >
          {wallet.status === "detecting"
            ? "Checking wallet…"
            : wallet.status === "connecting"
              ? "Connecting…"
              : wallet.account
                ? shortAddress(wallet.account, 4)
                : "Connect wallet"}
        </button>
      </div>
    </header>
  );
}

function BalancesStrip({ balances }: { balances: ReturnType<typeof useApiQuery<Balances>> }) {
  const config = useAppConfig();
  if (balances.loading && !balances.data) {
    return (
      <div className="balance-strip" aria-busy="true">
        <span className="muted">Reading balances…</span>
      </div>
    );
  }
  if (balances.error && !balances.data) {
    return (
      <div className="balance-strip">
        <span className="muted">
          {isApiError(balances.error, "not_found")
            ? "Balances are not exposed by this deployment; the wallet still signs direct transactions."
            : `Balances unavailable. ${errorCopy(balances.error)}`}
        </span>
      </div>
    );
  }
  const data = balances.data;
  if (!data) return null;
  return (
    <div className="balance-strip">
      <span className="balance-item">
        <span className="balance-label">Native</span>
        <span className="mono">{formatToken(data.native, 18, config.nativeCurrency.symbol)}</span>
      </span>
      <span className="balance-item">
        <span className="balance-label">{config.loanAsset.symbol}</span>
        <span className="mono">{formatToken(data.loan, 6, config.loanAsset.symbol)}</span>
      </span>
      <span className="balance-item">
        <span className="balance-label">{config.collateralAsset.symbol}</span>
        <span className="mono">{formatToken(data.collateral, 18, config.collateralAsset.symbol)}</span>
      </span>
      <span className="balance-item">
        <span className="balance-label">Association</span>
        <span>
          {data.associated === true ? "Associated" : data.associated === false ? "Not associated" : "Check unavailable"}
        </span>
      </span>
      <FaucetButton />
    </div>
  );
}

function FaucetButton() {
  const config = useAppConfig();
  const wallet = useWallet();
  const toast = useToast();
  const tx = useTx({ config });
  const [busy, setBusy] = useState(false);
  const [needsAssociation, setNeedsAssociation] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if ((config.network !== "hedera-testnet" && config.network !== "anvil-test") || !wallet.account) return null;

  const claim = async () => {
    if (!wallet.account) return;
    setBusy(true);
    setError(null);
    try {
      const claimed = await api.post<{
        native?: { symbol?: string; amount?: string };
      }>("/api/faucet", { address: wallet.account });
      const gas =
        claimed.native?.amount && claimed.native.symbol
          ? ` and ${formatToken(claimed.native.amount, 18, claimed.native.symbol)} for gas`
          : "";
      toast.show({
        tone: "success",
        message: `Claimed 10,000 test ${config.loanAsset.symbol} and 10 ${config.collateralAsset.symbol}${gas}.`,
      });
      invalidateAfterWrite(["/api/balances", "/api/oracle"]);
      setNeedsAssociation(false);
    } catch (cause) {
      if (isApiError(cause, "needs_association")) {
        setNeedsAssociation(true);
        setError("This token is not associated with your account yet. Associate it, then claim again.");
      } else {
        setError(errorCopy(cause));
      }
    } finally {
      setBusy(false);
    }
  };

  const associate = async () => {
    if (!wallet.account) return;
    await tx.run({
      steps: [
        {
          kind: "contract",
          label: `Associate ${config.loanAsset.symbol}`,
          address: HTS_SYSTEM_CONTRACT,
          abi: htsAbi,
          functionName: "associateToken",
          args: [wallet.account, config.contracts.LoanToken],
        },
      ],
      refresh: ["/api/balances"],
      successMessage: `${config.loanAsset.symbol} associated.`,
    });
  };

  return (
    <span className="faucet">
      <Button
        size="sm"
        variant="ghost"
        onClick={() => void claim()}
        loading={busy}
        title={`Claim 10,000 test ${config.loanAsset.symbol} (HTS test dollar) and 10 ${config.collateralAsset.symbol} (mock WETH for collateral).`}
      >
        Faucet
      </Button>
      {needsAssociation ? (
        <Button size="sm" variant="secondary" onClick={() => void associate()} loading={tx.busy}>
          Associate {config.loanAsset.symbol}
        </Button>
      ) : null}
      {error ? <span className="inline-warning">{error}</span> : null}
    </span>
  );
}

function NetworkBanner() {
  const config = useAppConfig();
  const wallet = useWallet();
  const [error, setError] = useState<string | null>(null);
  if (wallet.status !== "wrong-network") return null;
  return (
    <div className="network-banner" data-testid="network-banner" role="alert">
      <div>
        <strong>
          Wrong network. Switch to {config.networkLabel} ({config.chainId}) to continue.
        </strong>
        {error ? <p className="network-banner-error">{error}</p> : null}
        {wallet.lastError && !error ? <p className="network-banner-error">{wallet.lastError}</p> : null}
      </div>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        onClick={() => {
          setError(null);
          void wallet.switchNetwork().catch((cause: unknown) => {
            setError(cause instanceof Error ? cause.message : "The wallet kept the previous network. No transaction was sent.");
          });
        }}
      >
        Switch to {config.networkLabel}
      </button>
    </div>
  );
}

function TestFundsNotice() {
  const config = useAppConfig();
  return (
    <p className="test-funds-notice" role="note">
      Test environment. Funds have no value. Chain {config.chainId}.
    </p>
  );
}

function AppFooter({ paused }: { paused: boolean }) {
  const config = useAppConfig();
  return (
    <footer className="app-footer">
      <div className="footer-grid">
        <div className="footer-brand">
          <Link to="/" className="footer-logo">
            InstiFi
          </Link>
          <p className="footer-blurb">
            Open agentic credit on Hedera. Lenders publish capacity, agents price risk, borrowers
            accept one executable offer.
          </p>
          <p className="footer-meta">
            Test network · chain {config.chainId} · funds have no value.
          </p>
        </div>

        <nav className="footer-col" aria-label="Product">
          <p className="footer-col-title">Product</p>
          <Link to="/marketplace" className="footer-link">Marketplace</Link>
          <Link to="/loans" className="footer-link">My loans</Link>
          <Link to="/lender" className="footer-link">Lender dashboard</Link>
          <Link to="/agents" className="footer-link">Agent directory</Link>
        </nav>

        <nav className="footer-col" aria-label="Operators">
          <p className="footer-col-title">Operators</p>
          <Link to="/fleet" className="footer-link">Fleet / onboarding</Link>
          <Link to="/activity" className="footer-link">Live activity</Link>
          <Link to="/economics" className="footer-link">Economics</Link>
          <Link to="/diagnostics" className="footer-link">Diagnostics</Link>
        </nav>

        <div className="footer-col">
          <p className="footer-col-title">Deployment</p>
          <span className="footer-meta">Schema {config.schemaVersion}</span>
          <span className="footer-address">
            <CopyValue
              value={config.contracts.CreditMarketplace}
              display={shortAddress(config.contracts.CreditMarketplace, 6)}
              label="Copy marketplace address"
            />
          </span>
          {paused ? (
            <span className="stream-note" role="status">
              Live updates paused; refreshing every few seconds.
            </span>
          ) : null}
        </div>
      </div>

      <div className="footer-bottom">
        <span>InstiFi · open agentic credit</span>
        <span>ETHGlobal Agentic Markets · test funds only</span>
      </div>
    </footer>
  );
}