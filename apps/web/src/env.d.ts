/// <reference types="vite/client" />

type Eip1193RequestArguments = {
  method: string;
  params?: unknown[] | Record<string, unknown>;
};

type Eip1193Listener = (...args: unknown[]) => void;

interface Eip1193Provider {
  request(args: Eip1193RequestArguments): Promise<unknown>;
  on?(event: string, listener: Eip1193Listener): void;
  removeListener?(event: string, listener: Eip1193Listener): void;
}

interface Window {
  ethereum?: Eip1193Provider;
}
