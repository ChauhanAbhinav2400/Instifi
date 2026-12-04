import { AppShell } from "./app/AppShell.tsx";
import { ConfigProvider, useAppConfig } from "./app/ConfigProvider.tsx";
import { ErrorBoundary } from "./app/ErrorBoundary.tsx";
import { RouterProvider, RouteView } from "./router.tsx";
import { ToastProvider } from "./ui/Toast.tsx";
import { WalletProvider } from "./wallet/WalletProvider.tsx";

export default function App() {
  return (
    <ToastProvider>
      <ConfigProvider>
        <ConfiguredApp />
      </ConfigProvider>
    </ToastProvider>
  );
}

function ConfiguredApp() {
  const config = useAppConfig();
  return (
    <WalletProvider config={config}>
      <RouterProvider>
        <AppShell>
          <ErrorBoundary>
            <RouteView />
          </ErrorBoundary>
        </AppShell>
      </RouterProvider>
    </WalletProvider>
  );
}