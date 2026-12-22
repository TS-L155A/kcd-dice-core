/// <reference types="vite/client" />

interface Window {
  Telegram?: {
    WebApp?: {
      initData: string;
      ready(): void;
      expand(): void;
      disableVerticalSwipes?(): void;
      openTelegramLink?(url: string): void;
      HapticFeedback?: { impactOccurred(style: 'light' | 'medium' | 'heavy'): void };
    };
  };
}
