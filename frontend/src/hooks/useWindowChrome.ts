"use client";
import { useEffect, useState } from "react";

export function useWindowChrome() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        window.pywebview?.api.get_window_state?.().then(state => {
          if (!disposed) {
            setMaximized(state.maximized);
          }
        }).catch(() => {});
      }, 60);
    };
    refresh();
    window.addEventListener("pywebviewready", refresh);
    window.addEventListener("resize", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener("pywebviewready", refresh);
      window.removeEventListener("resize", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return { maximized };
}
