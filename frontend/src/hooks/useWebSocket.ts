"use client";
import { useEffect, useRef } from "react";
import { ProgressData } from "@/lib/types";

const WS_BASE = "ws://127.0.0.1:8000";
const INITIAL_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

export function useWebSocket(
  clientId: string,
  onMessage: (data: ProgressData) => void
) {
  const onMessageRef = useRef(onMessage);
  useEffect(() => { onMessageRef.current = onMessage; });

  useEffect(() => {
    let websocket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryMs = INITIAL_RETRY_MS;
    let stopped = false;

    const connect = () => {
      if (stopped) return;
      websocket = new WebSocket(`${WS_BASE}/ws/${clientId}`);

      websocket.onopen = () => {
        retryMs = INITIAL_RETRY_MS;
      };
      websocket.onmessage = (event: MessageEvent) => {
        try {
          onMessageRef.current(JSON.parse(event.data as string) as ProgressData);
        } catch {
          // Ignore malformed local messages without killing reconnect logic.
        }
      };
      websocket.onclose = () => {
        if (stopped) return;
        const delay = retryMs;
        retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
        retryTimer = setTimeout(connect, delay);
      };
      websocket.onerror = () => websocket?.close();
    };

    connect();
    return () => {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      websocket?.close();
    };
  }, [clientId]);
}
