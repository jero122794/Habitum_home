"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import type { CapsuleHandle } from "./capsule-scene";
import habitum from "./habitum.png";

export default function Capsule() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<CapsuleHandle | null>(null);
  const [state, setState] = useState<"loading" | "live" | "still" | "image">("loading");

  useEffect(() => {
    let gone = false;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    import("./capsule-scene")
      .then(({ mountCapsule }) => {
        if (gone || !canvas.current) return;
        scene.current = mountCapsule(canvas.current, {
          still,
          onFirstFrame: () => setState(still ? "still" : "live"),
        });
      })
      .catch(() => !gone && setState("image"));
    return () => {
      gone = true;
      scene.current?.dispose();
      scene.current = null;
    };
  }, []);

  if (state === "image") {
    return <Image className="hero-image" src={habitum} alt="Símbolo de Habitum" fill quality={90} sizes="max(100vw, 184vh)" />;
  }
  return (
    <>
      <canvas ref={canvas} className="hero-canvas" data-ready={state !== "loading"} aria-hidden="true" />
      {state === "live" && (
        <button
          type="button"
          className="hero-hit"
          aria-label="Abrir la cápsula"
          onPointerEnter={(e) => e.pointerType === "mouse" && scene.current?.setHover(true)}
          onPointerLeave={() => scene.current?.setHover(false)}
          onClick={() => scene.current?.pulse()}
        />
      )}
    </>
  );
}
