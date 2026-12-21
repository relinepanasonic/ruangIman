"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Delete,
  Eye,
  EyeOff,
  Fingerprint,
  KeyRound,
  Lock,
  Mail,
  Phone,
  ShieldCheck,
  User,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import GoogleButton from "@/components/auth/GoogleButton";
import { friendlyAuthError } from "@/lib/authErrors";
import {
  clearSavedQuickLogin,
  detectBiometricSupport,
  getSavedQuickLogin,
  saveQuickLoginCredentials,
  unlockWithBiometrics,
  unlockWithPin,
  type SavedQuickLoginInfo,
} from "@/lib/biometricAuth";

type Mode = "signin" | "join";
type ViewState = "form" | "pin_unlock" | "pin_setup";

const GOLD = "#D6B072";
const RING_R = 48;
const RING_C = 2 * Math.PI * RING_R;

const softInset =
  "bg-[#0e121b] shadow-[inset_5px_5px_12px_#070a10,inset_-4px_-4px_10px_rgba(255,255,255,0.03)] border border-white/[0.04]";
const softRaised =
  "bg-[#161c29] shadow-[8px_8px_18px_#07090f,-6px_-6px_14px_rgba(255,255,255,0.04)] border border-white/[0.06]";

export default function SoftAuthCard({ initialMode = "signin" }: { initialMode?: Mode }) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [mode, setMode] = useState<Mode>(initialMode);
  const [view, setView] = useState<ViewState>("form");
  const [step, setStep] = useState<number>(0);

  // Sign-in & Join fields
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  // Status & animation
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  // Biometric & PIN state
  const [savedQuick, setSavedQuick] = useState<SavedQuickLoginInfo | null>(null);
  const [bioSupport, setBioSupport] = useState({ nativeAvailable: false, webAuthnAvailable: false });
  const [enableQuickLogin, setEnableQuickLogin] = useState(true);
  const [pinDigits, setPinDigits] = useState("");
  const [pendingCreds, setPendingCreds] = useState<{ email: string; password: string } | null>(null);

  // Default community for Join
  const [defaultCommunityId, setDefaultCommunityId] = useState<string | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setSavedQuick(getSavedQuickLogin());
    void detectBiometricSupport().then(setBioSupport);

    // Pre-fill email or community_id from query params if present
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const qEmail = sp.get("email");
      if (qEmail) setEmail(qEmail);
      const qComm = sp.get("community_id");
      if (qComm) setDefaultCommunityId(qComm);
    }

    // Load default Catholic Indonesia community for new accounts
    (async () => {
      const { data } = await supabase
        .from("communities")
        .select("id, name")
        .eq("is_public", true)
        .ilike("name", "Catholic Indonesia")
        .maybeSingle();
      if (data?.id) setDefaultCommunityId((prev) => prev ?? data.id);
    })();
  }, [supabase]);

  // Auto-focus active input on step/mode switch
  useEffect(() => {
    if (view === "form" && !success) {
      const t = setTimeout(() => inputRef.current?.focus(), 120);
      return () => clearTimeout(t);
    }
  }, [mode, step, view, success]);

  const totalSteps = mode === "signin" ? 2 : 3;

  // Progress arc percentage (smoothly animates like the reference video!)
  const progress = useMemo(() => {
    if (success) return 1;
    if (view === "pin_unlock" || view === "pin_setup") {
      return Math.max(0.15, pinDigits.length / 4);
    }
    if (mode === "signin") {
      if (step === 0) return email.trim().length > 2 ? 0.38 : 0.08;
      return password.length > 0 ? 0.82 : 0.55;
    }
    // Join mode (3 steps)
    if (step === 0) return fullName.trim().length > 1 ? 0.3 : 0.08;
    if (step === 1) return email.trim().length > 2 ? 0.62 : 0.4;
    return password.length >= 6 ? 0.88 : 0.7;
  }, [success, view, pinDigits.length, mode, step, email, password, fullName]);

  const dashOffset = RING_C * (1 - progress);

  function switchMode(next: Mode) {
    if (busy || success) return;
    setMode(next);
    setView("form");
    setStep(0);
    setError(null);
    setHint(null);
    setPinDigits("");
  }

  function redirectAfterLogin() {
    const next = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("next") : null;
    const safeNext =
      next && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "/";
    setTimeout(() => {
      router.push(safeNext);
      router.refresh();
    }, 850);
  }

  async function completePasswordSignIn(loginEmail: string, loginPassword: string, fromQuickUnlock = false) {
    setBusy(true);
    setError(null);
    setHint(null);
    const { error: authErr } = await supabase.auth.signInWithPassword({
      email: loginEmail.trim().toLowerCase(),
      password: loginPassword,
    });
    if (authErr) {
      setBusy(false);
      if (fromQuickUnlock) {
        setError("Sandi akun telah berubah. Silakan masuk ulang dengan kata sandi.");
        clearSavedQuickLogin();
        setSavedQuick(null);
        setView("form");
        setStep(1);
        setEmail(loginEmail);
      } else {
        setError(friendlyAuthError(authErr.message));
      }
      return;
    }

    // If user opted in to Biometric / PIN quick login on manual sign-in
    if (!fromQuickUnlock && enableQuickLogin) {
      const hasBio = bioSupport.nativeAvailable || bioSupport.webAuthnAvailable;
      if (hasBio) {
        const saved = await saveQuickLoginCredentials({
          email: loginEmail,
          password: loginPassword,
        });
        if (!saved.ok) {
          // Biometric prompt unavailable or cancelled — offer optional 4-digit PIN setup
          setBusy(false);
          setPendingCreds({ email: loginEmail, password: loginPassword });
          setPinDigits("");
          setView("pin_setup");
          return;
        }
        setSavedQuick(getSavedQuickLogin());
      } else if (!savedQuick?.hasPin) {
        // Device without biometrics: offer 4-digit PIN setup (with Skip button)
        setBusy(false);
        setPendingCreds({ email: loginEmail, password: loginPassword });
        setPinDigits("");
        setView("pin_setup");
        return;
      }
    }

    setBusy(false);
    setSuccess(true);
    redirectAfterLogin();
  }

  async function handleNextOrSubmit(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (busy || success) return;
    setError(null);
    setHint(null);

    if (mode === "signin") {
      if (step === 0) {
        const cleanEmail = email.trim();
        if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          setError("Masukkan alamat email yang valid.");
          return;
        }
        setStep(1);
        return;
      }
      if (password.length < 6) {
        setError("Kata sandi minimal 6 karakter.");
        return;
      }
      await completePasswordSignIn(email, password, false);
      return;
    }

    // Join mode (3 steps)
    if (step === 0) {
      if (fullName.trim().length < 2) {
        setError("Masukkan nama lengkapmu.");
        return;
      }
      setStep(1);
      return;
    }
    if (step === 1) {
      const cleanEmail = email.trim();
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        setError("Masukkan alamat email yang valid.");
        return;
      }
      if (phone.trim().length < 5) {
        setError("Masukkan nomor HP / WhatsApp.");
        return;
      }
      setStep(2);
      return;
    }
    if (password.length < 6) {
      setError("Kata sandi minimal 6 karakter.");
      return;
    }

    // Create account
    setBusy(true);
    const baseName = fullName.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 14) || "umat";
    const username = `${baseName}${Math.floor(100 + Math.random() * 900)}`;

    const { data: signUpData, error: signUpErr } = await supabase.auth.signUp({
      email: email.trim().toLowerCase(),
      password,
      options: {
        data: {
          full_name: fullName.trim(),
          username,
          phone: phone.trim(),
          community_id: defaultCommunityId,
          role: "member",
        },
      },
    });

    if (signUpErr) {
      setBusy(false);
      setError(friendlyAuthError(signUpErr.message));
      return;
    }
    if (signUpData.user && signUpData.user.identities && signUpData.user.identities.length === 0) {
      setBusy(false);
      setError("Email ini sudah terdaftar. Silakan masuk.");
      return;
    }

    setBusy(false);
    setSuccess(true);
    redirectAfterLogin();
  }

  /** Tapping the centerpiece Fingerprint dial triggers Face/Fingerprint/PIN quick unlock. */
  async function handleBiometricDialTap() {
    if (busy || success) return;
    setError(null);
    setHint(null);

    if (!savedQuick) {
      setHint(
        bioSupport.nativeAvailable || bioSupport.webAuthnAvailable
          ? "Masuk sekali dengan email & sandi untuk mengaktifkan Sidik Jari / Wajah / PIN."
          : "Masuk sekali dengan email & sandi untuk mengatur PIN cepat 4 digit."
      );
      return;
    }

    setBusy(true);
    const res = await unlockWithBiometrics();
    if (res.ok && res.credentials) {
      setEmail(res.credentials.email);
      await completePasswordSignIn(res.credentials.email, res.credentials.password, true);
      return;
    }
    setBusy(false);
    if (res.needsPin) {
      setPinDigits("");
      setView("pin_unlock");
      return;
    }
    if (res.error) setError(res.error);
  }

  async function onPinDigit(digit: string) {
    if (busy || success || pinDigits.length >= 4) return;
    const next = pinDigits + digit;
    setPinDigits(next);
    setError(null);

    if (next.length === 4) {
      if (view === "pin_setup" && pendingCreds) {
        setBusy(true);
        await saveQuickLoginCredentials({
          email: pendingCreds.email,
          password: pendingCreds.password,
          pin: next,
        });
        setSavedQuick(getSavedQuickLogin());
        setPendingCreds(null);
        setBusy(false);
        setSuccess(true);
        redirectAfterLogin();
        return;
      }

      if (view === "pin_unlock") {
        setBusy(true);
        const res = await unlockWithPin(next);
        if (res.ok && res.credentials) {
          setEmail(res.credentials.email);
          await completePasswordSignIn(res.credentials.email, res.credentials.password, true);
        } else {
          setBusy(false);
          setPinDigits("");
          setError(res.error || "PIN salah.");
        }
      }
    }
  }

  const hasBioHardware = bioSupport.nativeAvailable || bioSupport.webAuthnAvailable;

  return (
    <div className="flex flex-col items-center">
      {/* Top Segmented Pill Switcher: Masuk | Daftar */}
      {view === "form" && (
        <div className={`mb-7 grid w-full max-w-[230px] grid-cols-2 rounded-full p-1 ${softInset}`}>
          <button
            type="button"
            onClick={() => switchMode("signin")}
            className={`rounded-full py-2 text-xs font-bold tracking-wide transition-all duration-300 ${
              mode === "signin"
                ? `${softRaised} text-brand-gold`
                : "text-gray-500 hover:text-gray-300"
            }`}
          >
            Masuk
          </button>
          <button
            type="button"
            onClick={() => switchMode("join")}
            className={`rounded-full py-2 text-xs font-bold tracking-wide transition-all duration-300 ${
              mode === "join"
                ? `${softRaised} text-brand-gold`
                : "text-gray-500 hover:text-gray-300"
            }`}
          >
            Daftar
          </button>
        </div>
      )}

      {/* Centerpiece Neumorphic Circular Biometric / Progress Dial */}
      <button
        type="button"
        onClick={handleBiometricDialTap}
        aria-label={savedQuick ? "Masuk dengan Sidik Jari, Wajah, atau PIN" : "Biometrik Ruang Iman"}
        className={`group relative mb-6 flex h-28 w-28 items-center justify-center rounded-full transition-transform duration-300 active:scale-95 ${softRaised}`}
      >
        {/* SVG Animated Gold Progress Ring */}
        <svg
          viewBox="0 0 112 112"
          className={`pointer-events-none absolute inset-0 h-full w-full -rotate-90 ${busy ? "animate-spin" : ""}`}
          style={{ animationDuration: "1.6s" }}
        >
          <circle
            cx="56"
            cy="56"
            r={RING_R}
            fill="none"
            stroke="rgba(255,255,255,0.04)"
            strokeWidth="3"
          />
          <circle
            cx="56"
            cy="56"
            r={RING_R}
            fill="none"
            stroke={GOLD}
            strokeWidth="3.2"
            strokeLinecap="round"
            strokeDasharray={RING_C}
            strokeDashoffset={busy ? RING_C * 0.65 : dashOffset}
            style={{
              transition: "stroke-dashoffset 450ms cubic-bezier(0.22, 1, 0.36, 1)",
              filter: "drop-shadow(0 0 6px rgba(214,176,114,0.65))",
            }}
          />
        </svg>

        {/* Inner Soft Recessed Well */}
        <div
          className={`flex h-20 w-20 items-center justify-center rounded-full transition-all duration-300 ${softInset} ${
            savedQuick && !success ? "ring-1 ring-brand-gold/30 group-hover:ring-brand-gold/60" : ""
          }`}
        >
          {success ? (
            <Check className="h-8 w-8 text-brand-gold animate-in zoom-in duration-300" strokeWidth={2.6} />
          ) : view === "pin_unlock" || view === "pin_setup" ? (
            <KeyRound className="h-7 w-7 text-brand-gold" />
          ) : (
            <Fingerprint
              className={`h-8 w-8 transition-colors duration-300 ${
                savedQuick ? "text-brand-gold" : "text-gray-400 group-hover:text-brand-gold"
              }`}
              strokeWidth={1.7}
            />
          )}
        </div>
      </button>

      {/* Dynamic Title & Subtitle */}
      <div className="mb-6 text-center">
        {success ? (
          <>
            <h2 className="text-2xl font-bold text-white" style={{ fontFamily: "'Lora', Georgia, serif" }}>
              Berhasil masuk
            </h2>
            <p className="mt-1 text-xs text-brand-gold">Masuk dengan aman ke Ruang Iman</p>
          </>
        ) : view === "pin_setup" ? (
          <>
            <h2 className="text-xl font-bold text-white" style={{ fontFamily: "'Lora', Georgia, serif" }}>
              Atur PIN Cepat
            </h2>
            <p className="mt-1 text-xs text-brand-muted">Buat 4 digit PIN untuk masuk 1 sentuhan</p>
          </>
        ) : view === "pin_unlock" ? (
          <>
            <h2 className="text-xl font-bold text-white" style={{ fontFamily: "'Lora', Georgia, serif" }}>
              Masukkan PIN
            </h2>
            <p className="mt-1 truncate text-xs text-brand-muted">{savedQuick?.email}</p>
          </>
        ) : mode === "signin" ? (
          <>
            <h2 className="text-2xl font-bold text-white" style={{ fontFamily: "'Lora', Georgia, serif" }}>
              Selamat datang
            </h2>
            <p className="mt-1 text-xs text-brand-muted">
              {savedQuick
                ? "Ketuk sidik jari di atas atau masuk dengan email"
                : "Masuk ke ruang rohani dan komunitasmu"}
            </p>
          </>
        ) : (
          <>
            <h2 className="text-2xl font-bold text-white" style={{ fontFamily: "'Lora', Georgia, serif" }}>
              Buat akun baru
            </h2>
            <p className="mt-1 text-xs text-brand-muted">Hanya butuh beberapa detik</p>
          </>
        )}
      </div>

      {/* Error / Hint Banner */}
      {error && (
        <div className="mb-4 w-full rounded-2xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-center text-xs text-red-300">
          {error}
        </div>
      )}
      {hint && !error && (
        <div className="mb-4 w-full rounded-2xl border border-brand-gold/25 bg-brand-gold/10 px-3.5 py-2.5 text-center text-[11px] text-brand-gold">
          {hint}
        </div>
      )}

      {/* VIEW: 4-Digit Soft PIN Pad (Unlock or Setup) */}
      {(view === "pin_unlock" || view === "pin_setup") && !success && (
        <div className="w-full space-y-5">
          {/* 4 PIN dots */}
          <div className="flex items-center justify-center gap-4">
            {[0, 1, 2, 3].map((i) => (
              <span
                key={i}
                className={`h-3.5 w-3.5 rounded-full transition-all duration-200 ${
                  i < pinDigits.length
                    ? "scale-110 bg-brand-gold shadow-[0_0_10px_rgba(214,176,114,0.8)]"
                    : softInset
                }`}
              />
            ))}
          </div>

          {/* Soft circular number pad */}
          <div className="mx-auto grid max-w-[240px] grid-cols-3 gap-3">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((n) => (
              <button
                key={n}
                type="button"
                disabled={busy}
                onClick={() => void onPinDigit(n)}
                className={`flex h-14 w-14 mx-auto items-center justify-center rounded-full text-base font-bold text-white transition active:scale-90 hover:text-brand-gold ${softRaised}`}
              >
                {n}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                if (view === "pin_setup") {
                  setPendingCreds(null);
                  setSuccess(true);
                  redirectAfterLogin();
                } else {
                  setView("form");
                  setPinDigits("");
                  setError(null);
                }
              }}
              className="flex h-14 w-14 mx-auto items-center justify-center rounded-full text-[11px] font-semibold text-brand-muted hover:text-white"
            >
              {view === "pin_setup" ? "Lewati" : "Sandi"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onPinDigit("0")}
              className={`flex h-14 w-14 mx-auto items-center justify-center rounded-full text-base font-bold text-white transition active:scale-90 hover:text-brand-gold ${softRaised}`}
            >
              0
            </button>
            <button
              type="button"
              onClick={() => setPinDigits((p) => p.slice(0, -1))}
              aria-label="Hapus"
              className="flex h-14 w-14 mx-auto items-center justify-center rounded-full text-brand-muted hover:text-white"
            >
              <Delete className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}

      {/* VIEW: Soft Step-by-Step Form */}
      {view === "form" && !success && (
        <form onSubmit={handleNextOrSubmit} className="w-full space-y-4">
          {/* SIGN IN STEPS */}
          {mode === "signin" && step === 0 && (
            <div className={`relative flex items-center rounded-full px-4 py-2.5 ${softInset}`}>
              <Mail className="mr-3 h-4 w-4 shrink-0 text-brand-gold/80" />
              <div className="min-w-0 flex-1">
                <label className="block text-[9px] font-bold uppercase tracking-widest text-gray-500">
                  Email
                </label>
                <input
                  ref={inputRef}
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="email"
                  spellCheck={false}
                  placeholder="nama@email.com"
                  className="w-full bg-transparent text-sm text-white placeholder:text-gray-600 focus:outline-none"
                />
              </div>
            </div>
          )}

          {mode === "signin" && step === 1 && (
            <div className="space-y-3">
              {/* Clickable email chip to go back */}
              <button
                type="button"
                onClick={() => { setStep(0); setError(null); }}
                className="mx-auto flex max-w-full items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[11px] text-brand-muted transition hover:border-brand-gold/40 hover:text-white"
              >
                <ArrowLeft className="h-3 w-3 shrink-0 text-brand-gold" />
                <span className="truncate">{email}</span>
              </button>

              <div className={`relative flex items-center rounded-full px-4 py-2.5 ${softInset}`}>
                <Lock className="mr-3 h-4 w-4 shrink-0 text-brand-gold/80" />
                <div className="min-w-0 flex-1">
                  <label className="block text-[9px] font-bold uppercase tracking-widest text-gray-500">
                    Kata Sandi
                  </label>
                  <input
                    ref={inputRef}
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    placeholder="••••••••"
                    className="w-full bg-transparent text-sm text-white placeholder:text-gray-600 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  className="ml-2 text-gray-500 hover:text-white"
                  aria-label="Toggle password"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>

              <div className="flex items-center justify-between px-1 text-[11px]">
                <label className="flex cursor-pointer items-center gap-1.5 text-brand-muted hover:text-white">
                  <input
                    type="checkbox"
                    checked={enableQuickLogin}
                    onChange={(e) => setEnableQuickLogin(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-brand-gold"
                  />
                  <ShieldCheck className="h-3.5 w-3.5 text-brand-gold" />
                  <span>{hasBioHardware ? "Sidik Jari / Wajah / PIN" : "Simpan PIN Cepat"}</span>
                </label>
                <Link href="/forgot-password" className="font-semibold text-brand-gold hover:underline">
                  Lupa sandi?
                </Link>
              </div>
            </div>
          )}

          {/* JOIN (CREATE ACCOUNT) STEPS */}
          {mode === "join" && step === 0 && (
            <div className={`relative flex items-center rounded-full px-4 py-2.5 ${softInset}`}>
              <User className="mr-3 h-4 w-4 shrink-0 text-brand-gold/80" />
              <div className="min-w-0 flex-1">
                <label className="block text-[9px] font-bold uppercase tracking-widest text-gray-500">
                  Nama Lengkap
                </label>
                <input
                  ref={inputRef}
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  autoComplete="name"
                  placeholder="Yohanes Pembaptis"
                  className="w-full bg-transparent text-sm text-white placeholder:text-gray-600 focus:outline-none"
                />
              </div>
            </div>
          )}

          {mode === "join" && step === 1 && (
            <div className="space-y-3">
              <div className={`relative flex items-center rounded-full px-4 py-2.5 ${softInset}`}>
                <Mail className="mr-3 h-4 w-4 shrink-0 text-brand-gold/80" />
                <div className="min-w-0 flex-1">
                  <label className="block text-[9px] font-bold uppercase tracking-widest text-gray-500">
                    Email
                  </label>
                  <input
                    ref={inputRef}
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoCapitalize="none"
                    autoComplete="email"
                    placeholder="nama@email.com"
                    className="w-full bg-transparent text-sm text-white placeholder:text-gray-600 focus:outline-none"
                  />
                </div>
              </div>
              <div className={`relative flex items-center rounded-full px-4 py-2.5 ${softInset}`}>
                <Phone className="mr-3 h-4 w-4 shrink-0 text-brand-gold/80" />
                <div className="min-w-0 flex-1">
                  <label className="block text-[9px] font-bold uppercase tracking-widest text-gray-500">
                    No. HP / WhatsApp
                  </label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="0812..."
                    className="w-full bg-transparent text-sm text-white placeholder:text-gray-600 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {mode === "join" && step === 2 && (
            <div className={`relative flex items-center rounded-full px-4 py-2.5 ${softInset}`}>
              <Lock className="mr-3 h-4 w-4 shrink-0 text-brand-gold/80" />
              <div className="min-w-0 flex-1">
                <label className="block text-[9px] font-bold uppercase tracking-widest text-gray-500">
                  Kata Sandi (Min. 6)
                </label>
                <input
                  ref={inputRef}
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="••••••••"
                  className="w-full bg-transparent text-sm text-white placeholder:text-gray-600 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                className="ml-2 text-gray-500 hover:text-white"
                aria-label="Toggle password"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          )}

          {/* Step Dots Indicator (like the reference video) */}
          <div className="flex items-center justify-center gap-1.5 pt-1">
            {Array.from({ length: totalSteps }).map((_, i) => (
              <button
                key={i}
                type="button"
                onClick={() => { if (i < step) setStep(i); }}
                aria-label={`Step ${i + 1}`}
                className={`h-1.5 rounded-full transition-all duration-300 ${
                  i === step
                    ? "w-5 bg-brand-gold shadow-[0_0_8px_rgba(214,176,114,0.7)]"
                    : i < step
                    ? "w-1.5 bg-brand-gold/50"
                    : "w-1.5 bg-white/15"
                }`}
              />
            ))}
          </div>

          {/* Soft Circular Action Button (→) */}
          <div className="flex items-center justify-center gap-4 pt-1">
            {step > 0 && (
              <button
                type="button"
                onClick={() => { setStep((s) => Math.max(0, s - 1)); setError(null); }}
                aria-label="Kembali"
                className={`flex h-11 w-11 items-center justify-center rounded-full text-brand-muted transition active:scale-95 hover:text-white ${softRaised}`}
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <button
              type="submit"
              disabled={busy}
              aria-label={step < totalSteps - 1 ? "Lanjut" : mode === "signin" ? "Masuk" : "Daftar"}
              className={`flex h-14 w-14 items-center justify-center rounded-full text-brand-gold transition-all duration-200 active:scale-90 hover:border-brand-gold/40 hover:shadow-[0_0_20px_rgba(214,176,114,0.25)] disabled:opacity-50 ${softRaised}`}
            >
              <ArrowRight className="h-5 w-5" />
            </button>
          </div>

          {/* Quick Biometric / PIN Shortcut Pills (when saved on this device) */}
          {mode === "signin" && savedQuick && (
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleBiometricDialTap}
                className="inline-flex items-center gap-1.5 rounded-full border border-brand-gold/30 bg-brand-gold/10 px-3.5 py-1.5 text-[11px] font-bold text-brand-gold transition hover:bg-brand-gold/20"
              >
                <Fingerprint className="h-3.5 w-3.5" />
                {hasBioHardware ? "Sidik Jari / Wajah" : "Masuk dengan PIN"}
              </button>
              {savedQuick.hasPin && hasBioHardware && (
                <button
                  type="button"
                  onClick={() => { setPinDigits(""); setView("pin_unlock"); setError(null); }}
                  className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-[11px] font-semibold text-brand-muted hover:text-white"
                >
                  <KeyRound className="h-3 w-3" /> PIN
                </button>
              )}
            </div>
          )}

          {/* Subtle Divider + Google Login */}
          <div className="pt-2">
            <div className="mb-3 flex items-center gap-3">
              <div className="h-px flex-1 bg-white/[0.06]" />
              <span className="text-[10px] font-semibold uppercase tracking-widest text-gray-500">atau</span>
              <div className="h-px flex-1 bg-white/[0.06]" />
            </div>
            <GoogleButton
              label={mode === "join" ? "Daftar dengan Google" : "Lanjutkan dengan Google"}
              onError={setError}
            />
          </div>
        </form>
      )}
    </div>
  );
}
