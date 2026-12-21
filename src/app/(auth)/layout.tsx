import Image from "next/image";
import Link from "next/link";

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-[#0c1018] px-4 py-8">
      {/* Subtle warm ambient gold aura */}
      <div
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-1/4 h-[420px] w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-20 blur-[120px]"
        style={{ background: "radial-gradient(circle, rgba(214,176,114,0.45), transparent 70%)" }}
      />

      <div className="relative z-10 w-full max-w-[390px]">
        {/* Brand mark */}
        <div className="mb-5 flex flex-col items-center">
          <div className="mb-2.5 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#131823] p-2 shadow-[8px_8px_18px_#06080d,-6px_-6px_14px_rgba(255,255,255,0.035)] ring-1 ring-brand-gold/25">
            <Image src="/logo.png" alt="Ruang Iman" width={42} height={42} className="rounded-xl object-contain" priority />
          </div>
          <h1
            className="text-base font-bold tracking-wide text-brand-gold"
            style={{ fontFamily: "'Lora', Georgia, serif" }}
          >
            Ruang Iman
          </h1>
        </div>

        {/* Soft Neumorphic Dark Card */}
        <div className="rounded-[32px] border border-white/[0.05] bg-[#131823] p-6 shadow-[16px_16px_34px_#06080d,-12px_-12px_28px_rgba(255,255,255,0.03)] sm:p-7">
          {children}
        </div>

        <p className="mt-5 text-center text-[11px] text-[#7c8394]">
          <Link href="/privacy" className="underline-offset-2 transition hover:text-brand-gold hover:underline">
            Kebijakan Privasi
          </Link>
          <span className="mx-2 opacity-40">·</span>
          <Link href="/hapus-akun" className="underline-offset-2 transition hover:text-brand-gold hover:underline">
            Hapus akun
          </Link>
        </p>
      </div>
    </div>
  );
}
