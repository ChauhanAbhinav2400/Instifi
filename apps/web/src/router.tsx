import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type AnchorHTMLAttributes,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from "react";

const OverviewPage = lazy(() => import("./features/overview/OverviewPage.tsx"));
const MarketplacePage = lazy(() => import("./features/marketplace/MarketplacePage.tsx"));
const LoansPage = lazy(() => import("./features/loans/LoansPage.tsx"));
const LenderPage = lazy(() => import("./features/lender/LenderPage.tsx"));
const FleetPage = lazy(() => import("./features/onboarding/FleetPage.tsx"));
const AgentDirectoryPage = lazy(() => import("./features/agents/AgentDirectoryPage.tsx"));
const AgentDetailPage = lazy(() => import("./features/agents/AgentDetailPage.tsx"));
const ActivityPage = lazy(() => import("./features/activity/ActivityPage.tsx"));
const EconomicsPage = lazy(() => import("./features/economics/EconomicsPage.tsx"));
const DiagnosticsPage = lazy(() => import("./features/diagnostics/DiagnosticsPage.tsx"));
const LeaderboardPage = lazy(() => import("./features/leaderboard/LeaderboardPage.tsx"));
const CollateralPage = lazy(() => import("./features/collateral/CollateralPage.tsx"));
const NotFoundPage = lazy(() => import("./features/notfound/NotFoundPage.tsx"));

type RouteDef = {
  path: string;
  title: string;
  page: LazyExoticComponent<ComponentType>;
};

const ROUTES: RouteDef[] = [
  { path: "/", title: "Overview", page: OverviewPage },
  { path: "/marketplace", title: "Marketplace", page: MarketplacePage },
  { path: "/marketplace/:requestId", title: "Marketplace", page: MarketplacePage },
  { path: "/loans", title: "My loans", page: LoansPage },
  { path: "/lender", title: "Lender dashboard", page: LenderPage },
  { path: "/fleet", title: "Fleet / onboarding", page: FleetPage },
  { path: "/agents", title: "Agent directory", page: AgentDirectoryPage },
  { path: "/agents/:agentId", title: "Agent detail", page: AgentDetailPage },
  { path: "/activity", title: "Live agent activity", page: ActivityPage },
  { path: "/economics", title: "Economics", page: EconomicsPage },
  { path: "/leaderboard", title: "Leaderboard", page: LeaderboardPage },
  { path: "/diagnostics", title: "Diagnostics", page: DiagnosticsPage },
  { path: "/collateral", title: "Collateral intelligence", page: CollateralPage },
  { path: "*", title: "Not found", page: NotFoundPage },
];

export type RouteContextValue = {
  pathname: string;
  search: string;
  params: Record<string, string>;
  navigate: (to: string, options?: { replace?: boolean }) => void;
  query: URLSearchParams;
};

const RouterContext = createContext<RouteContextValue | null>(null);

function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  if (pattern === "*") return {};
  const patternParts = pattern.split("/").filter(Boolean);
  const pathParts = pathname.split("/").filter(Boolean);
  if (patternParts.length !== pathParts.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < patternParts.length; index += 1) {
    const expected = patternParts[index];
    const actual = pathParts[index];
    if (expected.startsWith(":")) {
      if (!actual) return null;
      params[expected.slice(1)] = decodeURIComponent(actual);
    } else if (expected !== actual) {
      return null;
    }
  }
  return params;
}

function matchRoute(pathname: string): { route: RouteDef; params: Record<string, string> } {
  for (const route of ROUTES) {
    if (route.path === "*") continue;
    const params = matchPath(route.path, pathname);
    if (params) return { route, params };
  }
  return { route: ROUTES[ROUTES.length - 1], params: {} };
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState(() => ({
    pathname: window.location.pathname || "/",
    search: window.location.search,
  }));

  useEffect(() => {
    const onPop = () => {
      setLocation({ pathname: window.location.pathname || "/", search: window.location.search });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const target = new URL(to, window.location.origin);
    if (target.pathname === window.location.pathname && target.search === window.location.search) return;
    if (options?.replace) window.history.replaceState(null, "", `${target.pathname}${target.search}${target.hash}`);
    else window.history.pushState(null, "", `${target.pathname}${target.search}${target.hash}`);
    setLocation({ pathname: target.pathname || "/", search: target.search });
    window.scrollTo({ top: 0, behavior: "auto" });
  }, []);

  const value = useMemo<RouteContextValue>(() => {
    const matched = matchRoute(location.pathname);
    return {
      pathname: location.pathname,
      search: location.search,
      params: matched.params,
      navigate,
      query: new URLSearchParams(location.search),
    };
  }, [location.pathname, location.search, navigate]);

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

export function useRouter(): RouteContextValue {
  const context = useContext(RouterContext);
  if (!context) throw new Error("useRouter must be used inside RouterProvider");
  return context;
}

export function Link({
  to,
  children,
  onClick,
  ...rest
}: { to: string; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  const { navigate } = useRouter();
  return (
    <a
      {...rest}
      href={to}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}

export function RouteView() {
  const { pathname } = useRouter();
  const matched = useMemo(() => matchRoute(pathname), [pathname]);
  const Page = matched.route.page;
  return (
    <Suspense
      fallback={
        <div className="page">
          <div className="data-state" aria-busy="true">
            <p className="data-state-label">Loading this view…</p>
            <div className="skeleton-stack" aria-hidden="true">
              <span className="skeleton skeleton-title" />
              <span className="skeleton skeleton-row" />
              <span className="skeleton skeleton-row" />
            </div>
          </div>
        </div>
      }
    >
      <Page />
    </Suspense>
  );
}

export function routeTitle(pathname: string): string {
  return matchRoute(pathname).route.title;
}

export function useIsActive(path: string): boolean {
  const { pathname } = useRouter();
  if (path === "/") return pathname === "/";
  return pathname === path || pathname.startsWith(`${path}/`);
}