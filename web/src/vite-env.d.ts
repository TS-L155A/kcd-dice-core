/// <reference types="vite/client" />

interface Window {
  Telegram?: {
    WebApp?: {
      initData: string;
      initDataUnsafe?: { start_param?: string; user?: { id: number; first_name?: string } };
      ready(): void;
      expand(): void;
      disableVerticalSwipes?(): void;
      openTelegramLink?(url: string): void;
      HapticFeedback?: { impactOccurred(style: 'light' | 'medium' | 'heavy'): void };
    };
  };
}
