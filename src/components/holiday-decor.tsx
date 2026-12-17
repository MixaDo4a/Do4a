"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import Image from "next/image";

const HOLIDAY_END = new Date("2027-01-03T00:00:00+10:00").getTime();

export function HolidayDecor() {
  const pathname = usePathname();
  const [active, setActive] = useState(false);

  useEffect(() => {
    const update = () => setActive(Date.now() < HOLIDAY_END);
    update();

    const timer = window.setTimeout(update, Math.max(0, HOLIDAY_END - Date.now()));
    return () => window.clearTimeout(timer);
  }, []);

  if (!active || pathname === "/login" || pathname.startsWith("/auth")) {
    return null;
  }

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[88px] overflow-hidden sm:h-[108px] lg:h-[124px]"
    >
      <Image
        src="/holiday/new-year-garland.png"
        alt=""
        fill
        priority
        sizes="100vw"
        className="object-cover object-top opacity-70 mix-blend-screen"
        style={{
          maskImage: "linear-gradient(90deg, black 0%, black 26%, transparent 38%, transparent 60%, black 74%, black 100%)",
          WebkitMaskImage: "linear-gradient(90deg, black 0%, black 26%, transparent 38%, transparent 60%, black 74%, black 100%)",
        }}
      />
      <div className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-b from-transparent to-[#050404]/70" />
    </div>
  );
}
