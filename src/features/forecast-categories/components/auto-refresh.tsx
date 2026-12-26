"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** GOL-05: the office screen reads the board again every few minutes. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = window.setInterval(() => router.refresh(), seconds * 1000);
    return () => window.clearInterval(timer);
  }, [router, seconds]);
  return null;
}
