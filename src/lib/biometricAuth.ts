"use client";

import { Capacitor, registerPlugin } from "@capacitor/core";

/**
 * Native Android BiometricPrompt bridge (RuangBiometricPlugin.java).
 * Supports Fingerprint, Face Unlock, AND Device PIN/Pattern in one unified Android prompt.
 */
interface RuangBiometricPlugin {
  isAvailable(): Promise<{ available: boolean; biometryType?: string }>;
  authenticate(options: {
    title: string;
    subtitle?: string;
    negativeButtonText?: string;
  }): Promise<{ verified: boolean }>;
}

const RuangBiometric = registerPlugin<RuangBiometricPlugin>("RuangBiometric");

const CRED_KEY = "ri_bio_cred_v1";
const KEY_MAT = "ri_bio_k_v1";
const WEBAUTHN_ID_KEY = "ri_bio_webauthn_id_v1";
const PIN_HASH_KEY = "ri_bio_pin_v1";

export type BiometricMethod = "native" | "webauthn" | "pin" | "none";

export interface SavedQuickLoginInfo {
  email: string;
  method: BiometricMethod;
  hasPin: boolean;
  savedAt: number;
}

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromB64(str: string): Uint8Array {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getOrCreateDeviceKey(): Promise<CryptoKey> {
  let rawB64 = localStorage.getItem(KEY_MAT);
  if (!rawB64) {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    rawB64 = toB64(raw);
    localStorage.setItem(KEY_MAT, rawB64);
  }
  const keyBytes = fromB64(rawB64);
  return crypto.subtle.importKey(
    "raw",
    keyBytes.buffer as ArrayBuffer,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Checks what biometric capabilities are available on this device right now. */
export async function detectBiometricSupport(): Promise<{
  nativeAvailable: boolean;
  webAuthnAvailable: boolean;
}> {
  let nativeAvailable = false;
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("RuangBiometric")) {
    try {
      const res = await RuangBiometric.isAvailable();
      nativeAvailable = Boolean(res?.available);
    } catch {
      nativeAvailable = false;
    }
  }

  let webAuthnAvailable = false;
  if (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function"
  ) {
    try {
      webAuthnAvailable = await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch {
      webAuthnAvailable = false;
    }
  }

  return { nativeAvailable, webAuthnAvailable };
}

/** Returns summary of saved quick-login (without exposing password). */
export function getSavedQuickLogin(): SavedQuickLoginInfo | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(CRED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { email?: string; method?: BiometricMethod; savedAt?: number };
    if (!parsed.email) return null;
    return {
      email: parsed.email,
      method: parsed.method ?? "pin",
      hasPin: Boolean(localStorage.getItem(PIN_HASH_KEY)),
      savedAt: parsed.savedAt ?? Date.now(),
    };
  } catch {
    return null;
  }
}

export function clearSavedQuickLogin() {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(CRED_KEY);
    localStorage.removeItem(WEBAUTHN_ID_KEY);
    localStorage.removeItem(PIN_HASH_KEY);
  } catch {
    /* ignore */
  }
}

/** Encrypts and stores credentials locally, gated behind Native Biometrics, WebAuthn, or a 4-digit PIN. */
export async function saveQuickLoginCredentials(params: {
  email: string;
  password: string;
  pin?: string;
}): Promise<{ ok: boolean; method: BiometricMethod; error?: string }> {
  try {
    const { nativeAvailable, webAuthnAvailable } = await detectBiometricSupport();
    let method: BiometricMethod = "pin";

    if (nativeAvailable) {
      const auth = await RuangBiometric.authenticate({
        title: "Aktifkan Login Biometrik",
        subtitle: "Gunakan sidik jari, wajah, atau PIN perangkat untuk masuk ke Ruang Iman",
        negativeButtonText: "Batal",
      });
      if (!auth?.verified) return { ok: false, method: "none", error: "Verifikasi biometrik dibatalkan." };
      method = "native";
    } else if (webAuthnAvailable && !params.pin) {
      try {
        const challenge = crypto.getRandomValues(new Uint8Array(32));
        const userId = new TextEncoder().encode(params.email.slice(0, 64));
        const cred = (await navigator.credentials.create({
          publicKey: {
            challenge,
            rp: { name: "Ruang Iman", id: window.location.hostname },
            user: {
              id: userId,
              name: params.email,
              displayName: params.email,
            },
            pubKeyCredParams: [
              { alg: -7, type: "public-key" },
              { alg: -257, type: "public-key" },
            ],
            authenticatorSelection: {
              authenticatorAttachment: "platform",
              userVerification: "required",
            },
            timeout: 60000,
          },
        })) as PublicKeyCredential | null;

        if (cred?.rawId) {
          localStorage.setItem(WEBAUTHN_ID_KEY, toB64(new Uint8Array(cred.rawId)));
          method = "webauthn";
        }
      } catch {
        // User cancelled WebAuthn or WebView restricted it — fall back to PIN if provided
        if (!params.pin) {
          return { ok: false, method: "none", error: "Perangkat tidak mengizinkan biometrik web. Gunakan PIN 4 digit." };
        }
      }
    }

    if (params.pin) {
      const pinHash = await sha256(`ri_pin_${params.email.toLowerCase()}_${params.pin}`);
      localStorage.setItem(PIN_HASH_KEY, pinHash);
    }

    const key = await getOrCreateDeviceKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(
      JSON.stringify({ email: params.email.trim().toLowerCase(), password: params.password })
    );
    const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);

    localStorage.setItem(
      CRED_KEY,
      JSON.stringify({
        email: params.email.trim().toLowerCase(),
        method,
        iv: toB64(iv),
        ct: toB64(new Uint8Array(cipherBuf)),
        savedAt: Date.now(),
      })
    );

    return { ok: true, method };
  } catch (e) {
    return { ok: false, method: "none", error: (e as Error).message || "Gagal menyimpan login cepat." };
  }
}

async function decryptSavedCredentials(): Promise<{ email: string; password: string } | null> {
  const raw = localStorage.getItem(CRED_KEY);
  if (!raw) return null;
  const parsed = JSON.parse(raw) as { iv: string; ct: string };
  const key = await getOrCreateDeviceKey();
  const iv = fromB64(parsed.iv);
  const ct = fromB64(parsed.ct);
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv.buffer as ArrayBuffer },
    key,
    ct.buffer as ArrayBuffer
  );
  return JSON.parse(new TextDecoder().decode(plainBuf)) as { email: string; password: string };
}

/** Verifies Native BiometricPrompt or WebAuthn Face/Fingerprint and returns decrypted credentials. */
export async function unlockWithBiometrics(): Promise<{
  ok: boolean;
  credentials?: { email: string; password: string };
  error?: string;
  needsPin?: boolean;
}> {
  const info = getSavedQuickLogin();
  if (!info) return { ok: false, error: "Belum ada akun tersimpan untuk biometrik." };

  const { nativeAvailable, webAuthnAvailable } = await detectBiometricSupport();

  if (nativeAvailable) {
    try {
      const res = await RuangBiometric.authenticate({
        title: "Masuk ke Ruang Iman",
        subtitle: `Verifikasi sidik jari, wajah, atau PIN untuk ${info.email}`,
        negativeButtonText: "Gunakan Sandi",
      });
      if (!res?.verified) return { ok: false, error: "Verifikasi dibatalkan." };
      const credentials = await decryptSavedCredentials();
      if (!credentials) return { ok: false, error: "Data akun tidak ditemukan." };
      return { ok: true, credentials };
    } catch (e) {
      return { ok: false, error: (e as Error).message || "Biometrik gagal." };
    }
  }

  const credIdB64 = localStorage.getItem(WEBAUTHN_ID_KEY);
  if (webAuthnAvailable && credIdB64) {
    try {
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const allowId = fromB64(credIdB64);
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge,
          rpId: window.location.hostname,
          allowCredentials: [{ id: allowId.buffer as ArrayBuffer, type: "public-key" }],
          userVerification: "required",
          timeout: 60000,
        },
      });
      if (!assertion) return { ok: false, error: "Verifikasi dibatalkan." };
      const credentials = await decryptSavedCredentials();
      if (!credentials) return { ok: false, error: "Data akun tidak ditemukan." };
      return { ok: true, credentials };
    } catch {
      if (info.hasPin) return { ok: false, needsPin: true };
      return { ok: false, error: "Verifikasi biometrik dibatalkan." };
    }
  }

  if (info.hasPin) {
    return { ok: false, needsPin: true };
  }

  return { ok: false, error: "Perangkat ini belum mendukung biometrik. Silakan masuk dengan sandi." };
}

/** Verifies the user's 4-digit Quick PIN and returns decrypted credentials. */
export async function unlockWithPin(pin: string): Promise<{
  ok: boolean;
  credentials?: { email: string; password: string };
  error?: string;
}> {
  const info = getSavedQuickLogin();
  if (!info) return { ok: false, error: "Belum ada akun tersimpan." };
  const storedHash = localStorage.getItem(PIN_HASH_KEY);
  if (!storedHash) return { ok: false, error: "PIN belum diatur." };
  const attempt = await sha256(`ri_pin_${info.email.toLowerCase()}_${pin}`);
  if (attempt !== storedHash) {
    return { ok: false, error: "PIN salah. Coba lagi." };
  }
  const credentials = await decryptSavedCredentials();
  if (!credentials) return { ok: false, error: "Data akun tidak ditemukan." };
  return { ok: true, credentials };
}
