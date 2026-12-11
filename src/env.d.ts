/// <reference types="vite/client" />

declare const __APP_VERSION__: string;
declare const __BUILD_VARIANT__: string;
declare const __REVIEW_MARKER__: string;

interface StationApi {
  bootTs: number;
  interactiveTs: number;
  submit(raw: string): Promise<number>;
  getP95(): number | null;
  getSamples(): number;
  shiftId(): string;
  lastReceipt(): {
    boxId: string;
    shiftId: string;
    seq: number;
    chute: string;
    accepted: boolean;
    reason?: string;
    at: number;
  } | null;
  variant: string;
  version: string;
  reviewMarker: string;
}

interface Window {
  __WS_STATION__: StationApi;
}
