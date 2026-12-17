import Image from "next/image";
import habitum from "./habitum.png";

export default function Home() {
  return (
    <main className="hero">
      <h1 className="sr-only">Habitum</h1>
      <Image
        className="hero-image"
        src={habitum}
        alt="Símbolo de Habitum"
        fill
        preload
        quality={90}
        sizes="max(100vw, 184vh)"
      />
    </main>
  );
}
