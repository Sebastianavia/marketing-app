'use client';

import { useEffect, useRef } from 'react';

/**
 * Intervalo de polling consciente de la visibilidad de la pestaña:
 * - Pausa automáticamente cuando `document.hidden === true` (evita tráfico local y uso de CPU ocioso).
 * - Al volver a la pestaña, dispara un refresco inmediato (configurable) y reanuda el ciclo.
 */
export function useVisibilityInterval(
  callback: () => void | Promise<void>,
  delayMs: number | null,
  options: { refreshOnVisible?: boolean } = {}
) {
  const savedCallback = useRef(callback);
  // Siempre la última versión del callback (se actualiza tras cada render, no durante)
  useEffect(() => {
    savedCallback.current = callback;
  });
  const refreshOnVisible = options.refreshOnVisible ?? true;

  useEffect(() => {
    if (delayMs === null || delayMs <= 0) return;

    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void savedCallback.current();
    };

    const timer = setInterval(tick, delayMs);

    const onVisibilityChange = () => {
      if (refreshOnVisible && !document.hidden) {
        void savedCallback.current();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [delayMs, refreshOnVisible]);
}
