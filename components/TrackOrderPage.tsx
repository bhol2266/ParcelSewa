"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { reviveDates, TRACK_SESSION_DAYS } from "@/lib/track-session";
import WhatsAppLink from "@/components/WhatsAppLink";
import { ARAMEX_LABEL_IMAGE, ARAMEX_OFFICES, ARAMEX_TRACK_URL } from "@/lib/aramex";
import { customerProfile, formatDay, groupProducts, handedOverAt, isCancelled, isDelivered, isWithCourier, orderDate, orderProducts, type Leg, type ProductTracking, type TrackingStep } from "@/lib/order-tracking";
import { ArrowPathIcon, ArrowTopRightOnSquareIcon, CalendarDaysIcon, ChevronDownIcon, ClockIcon, QuestionMarkCircleIcon, CheckIcon, LockClosedIcon, MapPinIcon, PhoneIcon, ShoppingBagIcon, SparklesIcon, TruckIcon, XCircleIcon } from "@heroicons/react/24/outline";
import { CheckBadgeIcon } from "@heroicons/react/24/solid";

const LAST_NUMBER_KEY = "parcelsewa:track-mobile";
// SMS (OTP) login is switched off for now: customers sign in with their number and last payment amount. Set to true
// to bring back "Send code", with the payment amount as the "No SMS?" option.
const SMS_LOGIN = false;
const RESEND_SECONDS = 60;
const LEGS: { leg: Leg; label: string; sub: string }[] = [
    { leg: "india", label: "India", sub: "Seller" },
    { leg: "border", label: "Raxaul", sub: "Border" },
    { leg: "nepal", label: "Birgunj", sub: "Hub" },
    { leg: "home", label: "Your door", sub: "Nepal" },
];
const legIndex = (leg: Leg) => LEGS.findIndex((l) => l.leg === leg);

type Status = "idle" | "loading" | "done" | "error";
// checking: looking for a saved login. phone/code: the two OTP steps. amount: signing in with a past payment
// instead of an SMS. in: signed in.
type Login = "checking" | "phone" | "code" | "amount" | "in";

// Error replies from /api/track/otp/* in plain words. Each SMS costs credit, so limits are explained, not retried.
const OTP_ERRORS: Record<string, string> = {
    "wrong-code": "That code isn't right. Check the SMS and try again.",
    expired: "That code has expired. Send a new one.",
    "too-many": "Too many wrong tries. Send a new code.",
    wait: "Please wait a minute before asking for another code.",
    "daily-limit": "Too many codes for this number today. Try again tomorrow, or message us on WhatsApp.",
    "invalid-number": "That number doesn't look right.",
    "not-configured": "SMS login isn't set up yet. Please message us on WhatsApp for now.",
    "sms-failed": "We couldn't send the SMS just now. Please try again in a minute, or message us on WhatsApp.",
    "verify-failed": "We couldn't check the code just now. Please try again in a minute.",
    "wrong-amount": "That amount doesn't match your last 3 orders. Check the advance or remaining payment and try again.",
    "invalid-amount": "Enter the amount in rupees, for example 2500.",
    "pay-limit": "Too many wrong amounts today. Use an SMS code instead, or message us on WhatsApp.",
};
const otpError = (code: string) => OTP_ERRORS[code] ?? "Something went wrong. Please try again in a minute, or message us on WhatsApp.";

async function post(url: string, body: unknown) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
}

export default function TrackOrderPage({ initialMobile = "", admin = false }: { initialMobile?: string; admin?: boolean }) {
    const [mobile, setMobile] = useState(initialMobile.replace(/\D/g, "").slice(-10));
    const [status, setStatus] = useState<Status>("idle");
    const [orders, setOrders] = useState<any[]>([]);
    const [searched, setSearched] = useState("");
    const valid = /^9\d{9}$/.test(mobile);

    const [login, setLogin] = useState<Login>("checking");
    const [code, setCode] = useState("");
    const [amount, setAmount] = useState("");
    const [busy, setBusy] = useState(false);
    const [loginError, setLoginError] = useState("");
    // The number was checked and has no orders, so no code was sent.
    const [noOrders, setNoOrders] = useState(false);
    const [resendIn, setResendIn] = useState(0);
    // A wrong payment amount brings up the SMS code as another way in.
    const [amountFailed, setAmountFailed] = useState(false);

    const showLogin = useCallback(() => {
        setLogin("phone");
        setStatus("idle");
        setOrders([]);
        setCode("");
        // A number from the link, or the last one used here, saves typing it again.
        try {
            const last = localStorage.getItem(LAST_NUMBER_KEY);
            if (last) setMobile((current) => current || last);
        } catch {}
    }, []);

    // The login cookie lives on the server; a 401 here just means "show the login form".
    const loadOrders = useCallback(async () => {
        setStatus("loading");
        try {
            const res = await fetch("/api/track/orders", { cache: "no-store" });
            const data = await res.json();
            if (res.status === 401) {
                // Past the 180 days: ask for a fresh OTP.
                if (data.error === "expired") setLoginError(`For your security, please verify your number again (every ${TRACK_SESSION_DAYS} days).`);
                showLogin();
                return;
            }
            if (!res.ok) throw new Error(data.error);
            const list = reviveDates<typeof orders>(data.orders);
            list.sort((a, b) => (orderDate(b)?.getTime() ?? 0) - (orderDate(a)?.getTime() ?? 0));
            setOrders(list);
            setSearched(String(data.phone).slice(-10));
            setMobile(String(data.phone).slice(-10));
            setLogin("in");
            setStatus("done");
        } catch {
            setLogin("in");
            setStatus("error");
        }
    }, [showLogin]);

    // A returning visitor with a saved login goes straight to their orders.
    useEffect(() => {
        const first = setTimeout(loadOrders, 0);
        return () => clearTimeout(first);
    }, [loadOrders]);

    useEffect(() => {
        if (resendIn <= 0) return;
        const timer = setTimeout(() => setResendIn((s) => s - 1), 1000);
        return () => clearTimeout(timer);
    }, [resendIn]);

    const sendCode = async () => {
        if (!valid || busy || resendIn > 0) return;
        setBusy(true);
        setLoginError("");
        setNoOrders(false);
        try {
            // The server only spends an SMS on a number that has orders to show.
            const { ok, data } = await post("/api/track/otp/send", { mobile });
            if (data.error === "no-orders") {
                setNoOrders(true);
                return;
            }
            if (data.error === "wait" && data.retryIn) setResendIn(data.retryIn);
            if (!ok) {
                setLoginError(otpError(data.error));
                return;
            }
            try { localStorage.setItem(LAST_NUMBER_KEY, mobile); } catch {}
            setCode("");
            setLogin("code");
            setResendIn(RESEND_SECONDS);
            setTimeout(() => document.getElementById("track-code")?.focus(), 100);
        } catch {
            setLoginError("No internet connection. Check it and try again.");
        } finally {
            setBusy(false);
        }
    };

    const verifyCode = async () => {
        if (code.length !== 6 || busy) return;
        setBusy(true);
        setLoginError("");
        try {
            const { ok, data } = await post("/api/track/otp/verify", { mobile, code });
            if (!ok) {
                setLoginError(otpError(data.error));
                return;
            }
            await loadOrders();
        } catch {
            setLoginError("No internet connection. Check it and try again.");
        } finally {
            setBusy(false);
        }
    };

    // No SMS needed: the advance or remaining payment of one of the last 3 orders (±Rs. 30) proves the number.
    const startAmount = () => {
        if (!valid || busy) return;
        setLoginError("");
        setNoOrders(false);
        setAmount("");
        setLogin("amount");
        setTimeout(() => document.getElementById("track-amount")?.focus(), 100);
    };

    const verifyAmount = async () => {
        if (!valid || (!amount && !admin) || busy) return;
        setBusy(true);
        setLoginError("");
        try {
            const { ok, data } = await post("/api/track/payment/verify", { mobile, amount });
            if (data.error === "no-orders") {
                setNoOrders(true);
                setLogin("phone");
                return;
            }
            if (!ok) {
                if (data.error === "wrong-amount" || data.error === "pay-limit") setAmountFailed(true);
                const left = data.error === "wrong-amount" && data.triesLeft ? ` ${data.triesLeft} ${data.triesLeft === 1 ? "try" : "tries"} left today.` : "";
                setLoginError(otpError(data.error) + left);
                return;
            }
            try { localStorage.setItem(LAST_NUMBER_KEY, mobile); } catch {}
            await loadOrders();
        } catch {
            setLoginError("No internet connection. Check it and try again.");
        } finally {
            setBusy(false);
        }
    };

    // Signing out means the next number needs its own OTP.
    const changeNumber = async () => {
        setMobile("");
        try { localStorage.removeItem(LAST_NUMBER_KEY); } catch {}
        window.history.replaceState(null, "", window.location.pathname);
        await post("/api/track/logout", {}).catch(() => null);
        showLogin();
        window.scrollTo({ top: 0, behavior: "smooth" });
        setTimeout(() => document.getElementById("track-mobile")?.focus(), 300);
    };

    const active = orders.filter((o) => !isDelivered(o) && !isCancelled(o));
    const past = orders.filter((o) => isDelivered(o) || isCancelled(o));
    // Once orders are showing, the hero shrinks so the tracking sits near the top.
    const showingResults = login === "in";

    return (
        <div className="min-h-[70vh] bg-[var(--store-soft)] pb-20 text-[var(--store-ink)]">
            {/* Hero + login */}
            <section className="relative overflow-hidden bg-gradient-to-br from-[#062c45] via-[#073856] to-[#0b4b70] text-white">
                <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-[#f48b28]/20 blur-3xl" />
                <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-20 h-72 w-72 rounded-full bg-sky-400/10 blur-3xl" />
                <div className={`relative mx-auto w-full max-w-3xl px-4 sm:px-6 ${showingResults ? "pb-16 pt-5 sm:pt-6 lg:max-w-6xl" : "pb-24 pt-12 sm:pt-16"}`}>
                    {!showingResults && <>
                    <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[.14em] text-white/80">
                        <TruckIcon className="size-4 text-[#ffab68]" aria-hidden /> India → Nepal tracking
                    </span>
                    <h1 className="mt-4 text-3xl font-bold tracking-tight sm:text-5xl">Where&apos;s my order?</h1>
                    <p className="mt-3 max-w-xl text-sm text-white/75 sm:text-base">
                        {login === "code"
                            ? <>We sent a 6-digit code by SMS to <strong className="text-white">+977 {mobile}</strong>.</>
                            : login === "amount"
                            ? <>Enter your last payment amount for <strong className="text-white">+977 {mobile}</strong>. It can be the advance or remaining payment from any of your last 3 orders.</>
                            : SMS_LOGIN
                            ? "Verify the mobile number you ordered with to see live tracking and all your ParcelSewa orders. You only do this once on this device."
                            : admin
                            ? "Admin mode: enter the customer's mobile number to see their orders."
                            : "Enter the mobile number you ordered with and your last payment amount to see live tracking and all your ParcelSewa orders. You only do this once on this device."}
                    </p>
                    </>}

                    {login === "checking" && (
                        <div className="mt-7 flex items-center gap-2 text-sm text-white/75"><ArrowPathIcon className="size-5 animate-spin" aria-hidden /> Loading…</div>
                    )}

                    {login === "phone" && !SMS_LOGIN && (
                        <form className="mt-7 max-w-xl space-y-3" onSubmit={(e) => { e.preventDefault(); verifyAmount(); }}>
                            <div>
                                <label htmlFor="track-mobile" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-white/70">Mobile number</label>
                                <div className="flex min-w-0 items-center rounded-2xl bg-white p-1.5 shadow-xl shadow-black/20 ring-1 ring-black/5 focus-within:ring-2 focus-within:ring-[#f48b28] dark:bg-[#111c2d]">
                                    <span className="flex items-center gap-1.5 rounded-xl bg-[var(--store-soft)] px-3 py-3 text-sm font-semibold text-[var(--store-ink)]">+977</span>
                                    <input
                                        id="track-mobile"
                                        type="tel"
                                        inputMode="numeric"
                                        autoComplete="tel-national"
                                        maxLength={10}
                                        placeholder="98XXXXXXXX"
                                        value={mobile}
                                        onChange={(e) => { setMobile(e.target.value.replace(/\D/g, "").slice(0, 10)); setNoOrders(false); setLoginError(""); setAmountFailed(false); }}
                                        className="min-w-0 flex-1 !border-0 !bg-transparent px-3 py-3 text-lg font-semibold tracking-wider text-[var(--store-ink)] outline-none placeholder:font-normal placeholder:tracking-normal placeholder:text-gray-400"
                                    />
                                    {mobile && (
                                        <span className={`mr-2 hidden text-xs font-medium sm:inline ${valid ? "text-emerald-600" : "text-gray-400"}`}>{mobile.length}/10</span>
                                    )}
                                </div>
                            </div>
                            {!admin && <div>
                                <label htmlFor="track-amount" className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-white/70">Enter your last payment amount</label>
                                <div className="flex min-w-0 items-center rounded-2xl bg-white p-1.5 shadow-xl shadow-black/20 ring-1 ring-black/5 focus-within:ring-2 focus-within:ring-[#f48b28] dark:bg-[#111c2d]">
                                    <span className="flex items-center gap-1.5 rounded-xl bg-[var(--store-soft)] px-3 py-3 text-sm font-semibold text-[var(--store-ink)]">Rs.</span>
                                    <input
                                        id="track-amount"
                                        type="text"
                                        inputMode="numeric"
                                        autoComplete="off"
                                        maxLength={8}
                                        placeholder="e.g. 2500"
                                        value={amount}
                                        onChange={(e) => { setAmount(e.target.value.replace(/\D/g, "").slice(0, 8)); setLoginError(""); }}
                                        className="min-w-0 flex-1 !border-0 !bg-transparent px-3 py-3 text-lg font-semibold tracking-wider text-[var(--store-ink)] outline-none placeholder:font-normal placeholder:tracking-normal placeholder:text-gray-400"
                                    />
                                </div>
                                <p className="mt-1.5 text-xs text-white/65">The advance or remaining payment from any of your last 3 orders.</p>
                            </div>}
                            <button
                                type="submit"
                                disabled={!valid || (!amount && !admin) || busy}
                                className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-[#f48b28] px-5 py-4 text-sm font-bold text-[#122235] shadow-lg shadow-[#f48b28]/30 transition hover:bg-[#ffad63] active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-60"
                            >
                                {busy ? <ArrowPathIcon className="size-5 animate-spin" aria-hidden /> : <LockClosedIcon className="size-5" aria-hidden />}
                                {admin ? "Track" : <>Verify &amp; track</>}
                            </button>
                            {!admin && amountFailed && valid && (
                                <div className="flex flex-col gap-2 rounded-2xl border border-white/15 bg-white/10 p-3 sm:flex-row sm:items-center sm:justify-between">
                                    <p className="text-sm text-white/85">Don&apos;t remember the amount? Get a 6-digit code by SMS on +977 {mobile}.</p>
                                    <button
                                        type="button"
                                        onClick={sendCode}
                                        disabled={busy || resendIn > 0}
                                        className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-bold text-[#122235] transition hover:bg-white/90 active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-60"
                                    >
                                        {resendIn > 0 ? `Send SMS code (${resendIn}s)` : "Send SMS code"}
                                    </button>
                                </div>
                            )}
                        </form>
                    )}

                    {login === "phone" && SMS_LOGIN && (
                        <form className="mt-7 flex flex-col gap-2 sm:flex-row sm:gap-3" onSubmit={(e) => { e.preventDefault(); sendCode(); }}>
                            <label htmlFor="track-mobile" className="sr-only">10-digit mobile number</label>
                            <div className="flex min-w-0 flex-1 items-center rounded-2xl bg-white p-1.5 shadow-xl shadow-black/20 ring-1 ring-black/5 focus-within:ring-2 focus-within:ring-[#f48b28] dark:bg-[#111c2d]">
                                <span className="flex items-center gap-1.5 rounded-xl bg-[var(--store-soft)] px-3 py-3 text-sm font-semibold text-[var(--store-ink)]">+977</span>
                                <input
                                    id="track-mobile"
                                    type="tel"
                                    inputMode="numeric"
                                    autoComplete="tel-national"
                                    maxLength={10}
                                    placeholder="98XXXXXXXX"
                                    value={mobile}
                                    onChange={(e) => { setMobile(e.target.value.replace(/\D/g, "").slice(0, 10)); setNoOrders(false); }}
                                    className="min-w-0 flex-1 !border-0 !bg-transparent px-3 py-3 text-lg font-semibold tracking-wider text-[var(--store-ink)] outline-none placeholder:font-normal placeholder:tracking-normal placeholder:text-gray-400"
                                />
                                {mobile && (
                                    <span className={`mr-2 hidden text-xs font-medium sm:inline ${valid ? "text-emerald-600" : "text-gray-400"}`}>{mobile.length}/10</span>
                                )}
                            </div>
                            <button
                                type="submit"
                                disabled={!valid || busy || resendIn > 0}
                                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-[#f48b28] px-5 py-4 sm:px-7 text-sm font-bold text-[#122235] shadow-lg shadow-[#f48b28]/30 transition hover:bg-[#ffad63] active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-60"
                            >
                                {busy ? <ArrowPathIcon className="size-5 animate-spin" aria-hidden /> : <LockClosedIcon className="size-5" aria-hidden />}
                                {resendIn > 0 ? `Send code (${resendIn}s)` : "Send code"}
                            </button>
                        </form>
                    )}

                    {login === "code" && (
                        <form className="mt-7 flex flex-col gap-2 sm:flex-row sm:gap-3" onSubmit={(e) => { e.preventDefault(); verifyCode(); }}>
                            <label htmlFor="track-code" className="sr-only">6-digit code</label>
                            <div className="flex min-w-0 flex-1 items-center rounded-2xl bg-white p-1.5 shadow-xl shadow-black/20 ring-1 ring-black/5 focus-within:ring-2 focus-within:ring-[#f48b28] dark:bg-[#111c2d]">
                                <input
                                    id="track-code"
                                    type="text"
                                    inputMode="numeric"
                                    autoComplete="one-time-code"
                                    maxLength={6}
                                    placeholder="6-digit code"
                                    value={code}
                                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                    className="min-w-0 flex-1 !border-0 !bg-transparent px-3 py-3 text-center text-xl font-semibold tracking-[.4em] text-[var(--store-ink)] outline-none placeholder:text-base placeholder:font-normal placeholder:tracking-normal placeholder:text-gray-400"
                                />
                            </div>
                            <button
                                type="submit"
                                disabled={code.length !== 6 || busy}
                                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-[#f48b28] px-5 py-4 sm:px-7 text-sm font-bold text-[#122235] shadow-lg shadow-[#f48b28]/30 transition hover:bg-[#ffad63] active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-60"
                            >
                                {busy ? <ArrowPathIcon className="size-5 animate-spin" aria-hidden /> : <CheckIcon className="size-5" aria-hidden />}
                                Verify &amp; track
                            </button>
                        </form>
                    )}
                    {login === "phone" && SMS_LOGIN && (
                        <div className="mt-3 text-xs text-white/75">
                            No SMS?{" "}
                            <button type="button" onClick={() => valid ? startAmount() : setLoginError("Enter your 10-digit mobile number first.")} disabled={busy} className="font-semibold text-white underline underline-offset-2 hover:text-[#ffab68]">
                                Enter your last payment amount
                            </button>
                        </div>
                    )}

                    {login === "amount" && (
                        <form className="mt-7 flex flex-col gap-2 sm:flex-row sm:gap-3" onSubmit={(e) => { e.preventDefault(); verifyAmount(); }}>
                            <label htmlFor="track-amount" className="sr-only">Your last payment amount in rupees</label>
                            <div className="flex min-w-0 flex-1 items-center rounded-2xl bg-white p-1.5 shadow-xl shadow-black/20 ring-1 ring-black/5 focus-within:ring-2 focus-within:ring-[#f48b28] dark:bg-[#111c2d]">
                                <span className="flex items-center gap-1.5 rounded-xl bg-[var(--store-soft)] px-3 py-3 text-sm font-semibold text-[var(--store-ink)]">Rs.</span>
                                <input
                                    id="track-amount"
                                    type="text"
                                    inputMode="numeric"
                                    autoComplete="off"
                                    maxLength={8}
                                    placeholder="Last payment amount"
                                    value={amount}
                                    onChange={(e) => setAmount(e.target.value.replace(/\D/g, "").slice(0, 8))}
                                    className="min-w-0 flex-1 !border-0 !bg-transparent px-3 py-3 text-lg font-semibold tracking-wider text-[var(--store-ink)] outline-none placeholder:text-base placeholder:font-normal placeholder:tracking-normal placeholder:text-gray-400"
                                />
                            </div>
                            <button
                                type="submit"
                                disabled={!amount || busy}
                                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-[#f48b28] px-5 py-4 sm:px-7 text-sm font-bold text-[#122235] shadow-lg shadow-[#f48b28]/30 transition hover:bg-[#ffad63] active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-60"
                            >
                                {busy ? <ArrowPathIcon className="size-5 animate-spin" aria-hidden /> : <CheckIcon className="size-5" aria-hidden />}
                                Verify &amp; track
                            </button>
                        </form>
                    )}
                    {login === "amount" && (
                        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-white/75">
                            <button type="button" onClick={() => { setLogin("phone"); setLoginError(""); }} className="font-semibold underline-offset-2 hover:text-white hover:underline">Change number</button>
                            {SMS_LOGIN && <button type="button" onClick={() => { setLogin("phone"); sendCode(); }} disabled={busy || resendIn > 0} className="font-semibold underline-offset-2 hover:text-white hover:underline disabled:opacity-60">
                                {resendIn > 0 ? `Get an SMS code instead (${resendIn}s)` : "Get an SMS code instead"}
                            </button>}
                        </div>
                    )}

                    {login === "code" && (
                        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-white/75">
                            <button type="button" onClick={() => { setLogin("phone"); setLoginError(""); }} className="font-semibold underline-offset-2 hover:text-white hover:underline">Change number</button>
                            {resendIn > 0
                                ? <span>Resend code in {resendIn}s</span>
                                : <button type="button" onClick={sendCode} disabled={busy} className="font-semibold underline-offset-2 hover:text-white hover:underline">Resend code</button>}
                        </div>
                    )}

                    {login === "phone" && mobile && !valid && mobile.length === 10 && <p className="mt-2 text-xs text-[#ffab68]">Nepal mobile numbers start with 9.</p>}
                    {loginError && !showingResults && <p role="alert" className="mt-3 text-sm font-medium text-[#ffab68]">{loginError}</p>}
                </div>
            </section>

            <div className={`relative mx-auto w-full max-w-3xl space-y-4 px-4 sm:px-6 ${showingResults ? "-mt-10 lg:max-w-6xl" : "-mt-14"}`}>
                {!showingResults && (noOrders ? (
                    <Panel className="text-center">
                        <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-[var(--store-soft)]"><ShoppingBagIcon className="size-7 text-[var(--store-text)]" aria-hidden /></div>
                        <p className="mt-4 text-lg font-semibold">No orders found for +977 {mobile}</p>
                        <p className="mx-auto mt-1 max-w-sm text-sm text-[var(--store-text)]">Make sure it&apos;s the number you gave when ordering. Still stuck? Message us and we&apos;ll check for you.</p>
                        <div className="mt-5 flex justify-center"><WhatsAppLink>Ask on WhatsApp</WhatsAppLink></div>
                    </Panel>
                ) : <HowItWorks />)}
                {showingResults && status === "loading" && <LoadingCards />}
                {status === "error" && (
                    <Panel className="text-center">
                        <XCircleIcon className="mx-auto size-10 text-rose-500" aria-hidden />
                        <p className="mt-3 font-semibold">We couldn&apos;t load your orders</p>
                        <p className="mt-1 text-sm text-[var(--store-text)]">Check your internet connection and try again.</p>
                        <button onClick={loadOrders} className="mt-4 rounded-xl bg-[#073856] px-5 py-2.5 text-sm font-semibold text-white dark:bg-[#f48b28] dark:text-[#122235]">Try again</button>
                    </Panel>
                )}
                {status === "done" && orders.length === 0 && (
                    <Panel className="text-center">
                        <div className="mx-auto flex size-14 items-center justify-center rounded-full bg-[var(--store-soft)]"><ShoppingBagIcon className="size-7 text-[var(--store-text)]" aria-hidden /></div>
                        <p className="mt-4 text-lg font-semibold">No orders found for +977 {searched}</p>
                        <p className="mx-auto mt-1 max-w-sm text-sm text-[var(--store-text)]">Make sure it&apos;s the number you gave when ordering. Still stuck? Message us and we&apos;ll check for you.</p>
                        <div className="mt-5 flex justify-center"><WhatsAppLink>Ask on WhatsApp</WhatsAppLink></div>
                        <button type="button" onClick={changeNumber} className="mt-4 text-sm font-semibold text-[var(--store-text)] underline-offset-2 hover:text-[var(--store-ink)] hover:underline">
                            Use a different number
                        </button>
                    </Panel>
                )}
                {status === "done" && orders.length > 0 && (
                    <>
                        <ProfileCard
                            orders={orders}
                            mobile={searched}
                            onChangeNumber={changeNumber}
                        />

                        {active.length > 0 && (
                            <section className="space-y-3">
                                <SectionTitle>On the way</SectionTitle>
                                {active.map((o) => <OrderCard key={o.id} order={o} />)}
                            </section>
                        )}
                        {past.length > 0 && (
                            <section className="space-y-3">
                                <SectionTitle>Previous orders</SectionTitle>
                                {past.map((o) => <OrderCard key={o.id} order={o} />)}
                            </section>
                        )}

                        <div className="flex flex-wrap items-center justify-center gap-3 pt-2 text-sm text-[var(--store-text)]">
                            Questions about a delivery?
                            <WhatsAppLink className="!min-h-0 !py-2 !text-xs">Chat on WhatsApp</WhatsAppLink>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}

// The customer's profile: who they are, how long they've shopped with us, and totals across their orders.
function ProfileCard({ orders, mobile, onChangeNumber }: { orders: any[]; mobile: string; onChangeNumber: () => void }) {
    const p = useMemo(() => customerProfile(orders), [orders]);
    return (
        <section aria-label="Your profile" className="overflow-hidden rounded-3xl border border-[var(--store-line)] bg-[var(--store-paper)] shadow-lg shadow-black/5">
            <div className="flex flex-wrap items-center gap-3 p-4 sm:gap-4 sm:p-5">
                <div className="flex size-12 shrink-0 sm:size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#f48b28] to-[#c85b13] text-lg font-bold text-white shadow-md shadow-[#f48b28]/30">
                    {p.initials}
                </div>
                <div className="min-w-0 flex-1">
                    <p className="truncate text-lg font-bold sm:text-xl"><span className="font-medium text-[var(--store-text)]">Namaste,</span> {p.name}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--store-text)]">
                        <span className="inline-flex items-center gap-1"><PhoneIcon className="size-3.5" aria-hidden />+977 {mobile}</span>
                        {p.city && <span className="inline-flex items-center gap-1"><MapPinIcon className="size-3.5" aria-hidden />{p.city}</span>}
                        {p.memberSince && <span className="inline-flex items-center gap-1"><CalendarDaysIcon className="size-3.5" aria-hidden />Since {p.memberSince.toLocaleDateString("en-GB", { month: "short", year: "numeric" })}</span>}
                        {p.stores.length > 0 && <span className="inline-flex items-center gap-1"><ShoppingBagIcon className="size-3.5" aria-hidden />{p.stores.join(", ")}</span>}
                    </div>
                </div>
                <div className="flex w-full items-center justify-between gap-3 sm:w-auto sm:flex-col sm:items-end">
                    <span title={p.tier.next ?? undefined} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-[#f48b28]/12 px-3 py-1 text-xs font-bold text-[#c85b13] ring-1 ring-[#f48b28]/30 dark:text-[#ffab68]">
                        <SparklesIcon className="size-3.5" aria-hidden />{p.tier.label}
                    </span>
                    <button type="button" onClick={onChangeNumber} className="whitespace-nowrap text-xs font-semibold text-[var(--store-text)] underline-offset-2 hover:text-[var(--store-ink)] hover:underline">
                        Not you? Change number
                    </button>
                </div>
            </div>

            <div className="grid grid-cols-5 border-t border-[var(--store-line)]">
                <ProfileStat label="Orders" value={p.orders} />
                <ProfileStat label="On the way" value={p.onTheWay} tone="amber" />
                <ProfileStat label="Delivered" value={p.delivered} tone="green" />
                <ProfileStat label="Items" value={p.items} />
                <ProfileStat label="Due (Rs.)" value={p.due.toLocaleString("en-IN")} tone={p.due > 0 ? "amber" : "green"} />
            </div>
        </section>
    );
}

function ProfileStat({ label, value, tone = "slate" }: { label: string; value: string | number; tone?: "amber" | "green" | "slate" }) {
    const color = { amber: "text-[#c85b13] dark:text-[#ffab68]", green: "text-emerald-600 dark:text-emerald-400", slate: "text-[var(--store-ink)]" }[tone];
    return (
        <div className="min-w-0 border-r border-[var(--store-line)] px-1 py-2.5 text-center last:border-r-0">
            <p className={`truncate text-sm font-bold sm:text-lg ${color}`}>{value}</p>
            <p className="truncate text-[9px] font-medium uppercase tracking-wide text-[var(--store-text)] sm:text-[10px]">{label}</p>
        </div>
    );
}

// Orders on the way are shown in full: header, route, delivery and payment details, every item, and the whole journey.
function OrderCard({ order }: { order: any }) {
    const groups = useMemo(() => groupProducts(order), [order]);
    const products = orderProducts(order);
    const cancelled = isCancelled(order);
    const delivered = isDelivered(order);
    const withCourier = isWithCourier(order);
    // The order moves at the pace of its slowest product.
    const headline = groups[0]?.tracking;
    // Once the order is marked delivered in /admin (handed to Aramex), no due is shown any more.
    const due = delivered || withCourier || cancelled ? 0 : Math.max((Number(order.totalAmount) || 0) - (Number(order.advancePayment) || 0), 0);
    const deliveredOn = delivered ? headline?.steps.at(-1)?.date ?? null : null;
    const trackingFor = new Map(groups.flatMap((g) => g.products.map((p) => [p.index, g.tracking] as const)));
    // Finished orders (delivered or cancelled) start as a short summary; the customer opens the rest if they want it.
    const finished = delivered || cancelled;
    const [open, setOpen] = useState(!finished);

    return (
        <article className="overflow-hidden rounded-2xl border border-[var(--store-line)] bg-[var(--store-paper)] shadow-sm">
            <div className="flex w-full items-center gap-3 p-4 text-left sm:gap-4">
                {products.length <= 1 && <Thumbs images={products.map((p) => p.image)} />}
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold">#{order.id.slice(0, 6).toUpperCase()}</span>
                        <StatusBadge cancelled={cancelled} delivered={delivered} withCourier={withCourier} />
                    </div>
                    <p className="mt-0.5 truncate text-xs text-[var(--store-text)]">
                        {order.storeName ? `${order.storeName} · ` : ""}{products.length} item{products.length === 1 ? "" : "s"} · Ordered {formatDay(orderDate(order))}
                    </p>
                    {!cancelled && headline && (
                        <p className="mt-1 truncate text-sm font-semibold">
                            {delivered ? `Delivered ${formatDay(deliveredOn)}` : headline.current.title}
                        </p>
                    )}
                    {due > 0 && <p className="mt-1 text-xs font-semibold text-[#c85b13] dark:text-[#ffab68]">Due on delivery: Rs. {due.toLocaleString("en-IN")}</p>}
                </div>
            </div>

            {products.length > 1 && <ProductStrip products={products} />}

            {!finished && headline && <div className="px-4 pb-4"><RouteBar tracking={headline} /></div>}

            {finished && (
                <button
                    type="button"
                    onClick={() => setOpen((o) => !o)}
                    aria-expanded={open}
                    className="flex w-full items-center justify-center gap-1.5 border-t border-[var(--store-line)] px-4 py-2.5 text-xs font-semibold text-[var(--store-text)] transition hover:bg-[var(--store-soft)] hover:text-[var(--store-ink)]"
                >
                    {open ? "Hide details" : "View details"}
                    <ChevronDownIcon className={`size-4 transition ${open ? "rotate-180" : ""}`} aria-hidden />
                </button>
            )}

            {/* On laptops the details and items sit on the left with the journey beside them; on phones it all stacks. */}
            {open && <div className={`grid items-start gap-3 border-t border-[var(--store-line)] bg-[var(--store-soft)]/60 p-3 sm:p-4 ${!cancelled && headline ? "lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:gap-4" : ""}`}>
                <div className="min-w-0 space-y-3">
                    {cancelled && (
                        <p className="rounded-2xl bg-rose-50 p-4 text-sm text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">This order was cancelled. Contact us on WhatsApp if you have any questions about it.</p>
                    )}
                    {!cancelled && <CourierReceipts order={order} />}
                    {withCourier && <CourierPanel handedOver={handedOverAt(order)} receipt={order.courierReceipts?.[0]} trackingNumber={order.courierTrackingNumber} />}
                    <OrderDetails order={order} delivered={delivered} withCourier={withCourier} cancelled={cancelled} deliveredOn={deliveredOn} due={due} />
                    <ItemList order={order} products={products} trackingFor={trackingFor} cancelled={cancelled} />
                </div>
                {/* One journey per order, following its slowest items; each item's own stage is in the list. */}
                {!cancelled && headline && <div className="min-w-0 lg:sticky lg:top-24"><ProductGroup images={groups[0].products} tracking={headline} single /></div>}
            </div>}
        </article>
    );
}

// The courier receipt we attached in /admin (bulk receipts): its photo, larger on tap, and the tracking number to copy.
function CourierReceipts({ order }: { order: any }) {
    const receipts: string[] = Array.isArray(order.courierReceipts) ? order.courierReceipts : [];
    const numbers: string[] = order.courierTrackingNumbers?.length ? order.courierTrackingNumbers : order.courierTrackingNumber ? [order.courierTrackingNumber] : [];
    const [large, setLarge] = useState<string | null>(null);
    const [copied, setCopied] = useState("");
    if (!receipts.length) return null;
    const copy = (n: string) => {
        navigator.clipboard?.writeText(n).then(() => { setCopied(n); setTimeout(() => setCopied(""), 2000); }).catch(() => {});
    };
    return (
        <section className="rounded-xl border border-sky-200 bg-sky-50 p-3 sm:p-4 dark:border-sky-900/60 dark:bg-sky-950/30">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--store-text)]">Your courier receipt</h3>
            {numbers.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-sm text-[var(--store-text)]">Tracking number</span>
                    {numbers.map((n) => (
                        <button key={n} type="button" onClick={() => copy(n)} title="Copy tracking number"
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--store-paper)] px-2.5 py-1 text-sm font-bold tracking-wide ring-1 ring-[var(--store-line)] transition hover:ring-sky-400">
                            {n}
                            <span className="text-[11px] font-semibold text-sky-700 dark:text-sky-300">{copied === n ? "Copied ✓" : "Copy"}</span>
                        </button>
                    ))}
                </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
                {receipts.map((url, i) => (
                    <button key={url} type="button" onClick={() => setLarge(url)} title="View the receipt"
                        className="block w-40 overflow-hidden rounded-lg bg-white ring-1 ring-[var(--store-line)] transition hover:ring-sky-400 sm:w-48">
                        <img src={url} alt={`Courier receipt ${i + 1}`} loading="lazy" className="h-auto w-full" />
                    </button>
                ))}
            </div>
            <p className="mt-2 text-xs text-[var(--store-text)]">Tap the receipt to see it larger. Keep the tracking number handy if the courier calls.</p>
            {large && (
                <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/85 p-4" onClick={() => setLarge(null)}>
                    <img src={large} alt="Courier receipt" className="max-h-[82vh] max-w-[94vw] rounded-xl bg-white object-contain" />
                    <div className="flex gap-2" onClick={(e) => e.stopPropagation()}>
                        <a href={large} target="_blank" rel="noopener noreferrer" className="rounded-xl bg-white px-4 py-2 text-sm font-semibold text-gray-800">Open full size</a>
                        <button type="button" onClick={() => setLarge(null)} className="rounded-xl bg-white/15 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/30">Close</button>
                    </div>
                </div>
            )}
        </section>
    );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="flex justify-between gap-4 py-1.5 text-sm">
            <dt className="shrink-0 text-[var(--store-text)]">{label}</dt>
            <dd className="min-w-0 text-right font-medium [overflow-wrap:anywhere]">{children}</dd>
        </div>
    );
}

// Delivery and payment details. Commission and the admin-only error notes stay internal.
function OrderDetails({ order, delivered, withCourier, cancelled, deliveredOn, due }: { order: any; delivered: boolean; withCourier: boolean; cancelled: boolean; deliveredOn: Date | null; due: number }) {
    const total = Number(order.totalAmount) || 0;
    const advance = Number(order.advancePayment) || 0;
    const rs = (n: number) => `Rs. ${n.toLocaleString("en-IN")}`;
    return (
        <div className="grid gap-3 sm:grid-cols-2">
            <section className="rounded-xl border border-[var(--store-line)] bg-[var(--store-paper)] p-3 sm:p-4">
                <h3 className="mb-1 text-xs font-bold uppercase tracking-wider text-[var(--store-text)]">Delivery</h3>
                <dl className="divide-y divide-[var(--store-line)]">
                    <DetailRow label="Order ID">#{order.id.toUpperCase()}</DetailRow>
                    {order.name && <DetailRow label="Name">{order.name}</DetailRow>}
                    {order.mobile && <DetailRow label="Phone">{String(order.mobile).replace(/^\+977/, "+977 ")}</DetailRow>}
                    {order.address && <DetailRow label="Address">{order.address}</DetailRow>}
                    {order.storeName && <DetailRow label="Store">{order.storeName}</DetailRow>}
                    <DetailRow label="Ordered">{formatDay(orderDate(order)) || "—"}</DetailRow>
                    <DetailRow label="Status">{cancelled ? "Cancelled" : delivered ? `Delivered${deliveredOn ? ` ${formatDay(deliveredOn)}` : ""}` : withCourier ? "With Aramex courier" : "On the way"}</DetailRow>
                    {order.notes && <DetailRow label="Notes">{order.notes}</DetailRow>}
                    {order.courierTrackingNumber && <DetailRow label="Tracking no.">{order.courierTrackingNumber}</DetailRow>}
                </dl>
            </section>
            <section className="rounded-xl border border-[var(--store-line)] bg-[var(--store-paper)] p-3 sm:p-4">
                <h3 className="mb-1 text-xs font-bold uppercase tracking-wider text-[var(--store-text)]">Payment</h3>
                <dl className="divide-y divide-[var(--store-line)]">
                    <DetailRow label="Order total">{rs(total)}</DetailRow>
                    <DetailRow label="Advance paid">{rs(advance)}</DetailRow>
                    {!withCourier && (
                        <DetailRow label={delivered ? "Balance" : "Due on delivery"}>
                            {cancelled
                                ? "—"
                                : due > 0
                                    ? <span className="font-bold text-[#c85b13] dark:text-[#ffab68]">{rs(due)}</span>
                                    : <span className="font-bold text-emerald-600 dark:text-emerald-400">Paid in full</span>}
                        </DetailRow>
                    )}
                </dl>
            </section>
        </div>
    );
}

// Every item with its quantity, where it is now, and links to its image and store page.
function ItemList({ order, products, trackingFor, cancelled }: { order: any; products: ReturnType<typeof orderProducts>; trackingFor: Map<number, ProductTracking>; cancelled: boolean }) {
    if (products.length === 0) return null;
    const statuses = products.map((p) => (cancelled ? null : itemStatus(trackingFor.get(p.index))));
    // How many items are at each stage, for the summary chips beside the heading.
    const counts = new Map<string, { status: ItemStatus; n: number }>();
    for (const s of statuses) if (s) counts.set(s.label, { status: s, n: (counts.get(s.label)?.n ?? 0) + 1 });
    return (
        <section className="rounded-xl border border-[var(--store-line)] bg-[var(--store-paper)] p-3 sm:p-4">
            <div className="mb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--store-text)]">Items ({products.length})</h3>
                {counts.size > 1 && [...counts.values()].map(({ status, n }) => (
                    <span key={status.label} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${status.pill}`}>
                        <span className={`size-1.5 rounded-full ${status.dot}`} aria-hidden />{n} · {status.label}
                    </span>
                ))}
            </div>
            <ul className="grid gap-2 sm:grid-cols-2">
                {products.map((p, i) => {
                    const status = statuses[i];
                    const page = order.productPageUrls?.[p.index];
                    return (
                        <li key={p.index} className={`flex items-center gap-2.5 rounded-lg border-l-4 p-2 ring-1 ring-[var(--store-line)] ${status ? status.tile : "border-l-[var(--store-line)]"}`}>
                            <a href={p.image} target="_blank" rel="noopener noreferrer" className="relative size-12 shrink-0 overflow-hidden rounded-md bg-[var(--store-soft)]">
                                <img src={p.image} alt={`Item ${i + 1}`} loading="lazy" className="h-full w-full object-cover" />
                            </a>
                            <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                                    <p className="whitespace-nowrap text-sm font-semibold">Item {i + 1} <span className="font-medium text-[var(--store-text)]">· Qty {p.quantity}</span></p>
                                    {status && (
                                        <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${status.pill}`}>
                                            {status.reached ? <CheckIcon className="size-3" strokeWidth={3} aria-hidden /> : <ClockIcon className="size-3" aria-hidden />}{status.label}
                                        </span>
                                    )}
                                </div>
                                <div className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] font-semibold">
                                    <a href={p.image} target="_blank" rel="noopener noreferrer" className="text-[#c85b13] hover:underline dark:text-[#ffab68]">View image</a>
                                    {page && <a href={page} target="_blank" rel="noopener noreferrer" className="text-[#c85b13] hover:underline dark:text-[#ffab68]">Product page</a>}
                                </div>
                            </div>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

type ItemStatus = { label: string; reached: boolean; pill: string; dot: string; tile: string };

// One short, coloured label per item: amber until it reaches our Raxaul facility, green once it has.
function itemStatus(tracking: ProductTracking | undefined): ItemStatus | null {
    if (!tracking) return null;
    const green = { reached: true, pill: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300", dot: "bg-emerald-500", tile: "border-l-emerald-500 bg-emerald-50/60 dark:bg-emerald-950/20" };
    if (tracking.delivered) return { label: "Delivered", ...green };
    const key = tracking.current.key;
    if (key === "courier") return { label: "With Aramex", reached: true, pill: "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300", dot: "bg-sky-500", tile: "border-l-sky-500 bg-sky-50/60 dark:bg-sky-950/20" };
    if (key === "birgunj") return { label: "At Birgunj hub", ...green };
    if (key === "raxaul") return { label: "At Raxaul border", ...green };
    return { label: "Not at border yet", reached: false, pill: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300", dot: "bg-amber-500", tile: "border-l-amber-400 bg-amber-50/50 dark:bg-amber-950/20" };
}

// Four-leg route with the truck sitting at the order's progress.
function RouteBar({ tracking }: { tracking: ProductTracking }) {
    const reached = legIndex(tracking.leg);
    const pct = Math.round(tracking.progress * 100);
    return (
        <div className="rounded-xl bg-gradient-to-br from-[var(--store-soft)] to-[var(--store-paper)] px-3 pb-2.5 pt-5 ring-1 ring-[var(--store-line)]">
            <div className="relative mx-3 h-1.5 rounded-full bg-[var(--store-line)]">
                <div className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-[#f48b28] to-emerald-500 transition-all duration-700" style={{ width: `${pct}%` }} />
                {LEGS.map((l, i) => (
                    <span
                        key={l.leg}
                        className={`absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 ${i <= reached || tracking.delivered ? "border-emerald-500 bg-emerald-500" : "border-[var(--store-line)] bg-[var(--store-paper)]"}`}
                        style={{ left: `${(i / 3) * 100}%` }}
                    />
                ))}
                {!tracking.delivered && (
                    <span className="absolute top-1/2 -translate-x-1/2 -translate-y-[130%] transition-all duration-700" style={{ left: `${pct}%` }}>
                        <span className="flex size-7 items-center justify-center rounded-full bg-[#073856] text-white shadow-lg ring-4 ring-[#f48b28]/25 dark:bg-[#f48b28] dark:text-[#122235]">
                            <TruckIcon className="size-4" aria-hidden />
                        </span>
                    </span>
                )}
            </div>
            <div className="mt-3 grid grid-cols-4 text-center">
                {LEGS.map((l, i) => (
                    <div key={l.leg} className={i === 0 ? "text-left" : i === 3 ? "text-right" : ""}>
                        <p className={`text-xs font-semibold ${i <= reached || tracking.delivered ? "text-[var(--store-ink)]" : "text-[var(--store-text)]/70"}`}>{l.label}</p>
                    </div>
                ))}
            </div>
        </div>
    );
}

// The whole journey, every step, top to bottom.
function ProductGroup({ images, tracking, single }: { images: { index: number; image: string; quantity: string }[]; tracking: ProductTracking; single: boolean }) {
    const shown = tracking.steps;
    const status = single ? null : itemStatus(tracking);

    return (
        <div className="rounded-xl border border-[var(--store-line)] bg-[var(--store-paper)] p-3 sm:p-4">
            {!single && (
                <div className="mb-3 flex items-center gap-3">
                    <div className="flex -space-x-3">
                        {images.slice(0, 4).map((p) => (
                            <div key={p.index} className="relative size-10 overflow-hidden rounded-lg border-2 border-[var(--store-paper)] bg-[var(--store-soft)] shadow-sm">
                                <img src={p.image} alt="" loading="lazy" className="h-full w-full object-cover" />
                                {p.quantity !== "1" && <span className="absolute bottom-0 right-0 rounded-full bg-black/70 px-1 text-[9px] font-bold text-white">×{p.quantity}</span>}
                            </div>
                        ))}
                        {images.length > 4 && <div className="flex size-10 items-center justify-center rounded-lg border-2 border-[var(--store-paper)] bg-[var(--store-soft)] text-xs font-bold">+{images.length - 4}</div>}
                    </div>
                    <p className="text-xs font-medium text-[var(--store-text)]">{images.length} item{images.length === 1 ? "" : "s"}</p>
                    {status && <span className={`ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${status.pill}`}>{status.reached ? <CheckIcon className="size-3" strokeWidth={3} aria-hidden /> : <ClockIcon className="size-3" aria-hidden />}{status.label}</span>}
                </div>
            )}
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-[var(--store-text)]">Journey</h3>
            <ol>
                {shown.map((step, i) => <TimelineStep key={step.key} step={step} last={i === shown.length - 1} />)}
            </ol>
        </div>
    );
}

function TimelineStep({ step, last }: { step: TrackingStep; last: boolean }) {
    const done = step.status === "done";
    const current = step.status === "current";
    const isHome = step.key === "home";
    return (
        <li className="relative flex gap-3 pb-3 last:pb-1">
            {!last && <span aria-hidden className={`absolute left-[15px] top-8 bottom-0 w-0.5 ${step.status === "upcoming" ? "border-l-2 border-dashed border-[var(--store-line)]" : "bg-emerald-500/60"}`} />}
            <span className="relative z-[1] flex size-8 shrink-0 items-center justify-center">
                {current ? (
                    <>
                        <span className="absolute inset-0 animate-ping rounded-full bg-[#f48b28]/40" />
                        <span className="relative flex size-8 items-center justify-center rounded-full bg-[#f48b28] text-white shadow-md"><TruckIcon className="size-4" aria-hidden /></span>
                    </>
                ) : done ? (
                    <span className="flex size-8 items-center justify-center rounded-full bg-emerald-500 text-white">{isHome ? <CheckBadgeIcon className="size-5" aria-hidden /> : <CheckIcon className="size-4" strokeWidth={3} aria-hidden />}</span>
                ) : (
                    <span className="size-3.5 rounded-full border-2 border-[var(--store-line)] bg-[var(--store-paper)]" />
                )}
            </span>
            <div className={`min-w-0 flex-1 ${current ? "-mt-0.5 rounded-xl bg-[#f48b28]/10 px-3 py-2 ring-1 ring-[#f48b28]/30" : "pt-1"}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <p className={`text-sm font-semibold ${step.status === "upcoming" ? "text-[var(--store-text)]/70" : ""}`}>{step.title}</p>
                    {step.date && step.status !== "upcoming" && <p className="text-xs font-medium text-[var(--store-text)]">{formatDay(step.date)}</p>}
                </div>
                <p className={`mt-0.5 text-xs leading-relaxed ${step.status === "upcoming" ? "text-[var(--store-text)]/70" : "text-[var(--store-text)]"}`}>{step.detail}</p>
                <p className={`mt-1 inline-flex items-center gap-1 text-[11px] ${isHome && done ? "font-semibold text-emerald-700 dark:text-emerald-400" : "text-[var(--store-text)]/80"}`}>
                    <MapPinIcon className="size-3.5 shrink-0" aria-hidden />{step.place}
                </p>
            </div>
        </li>
    );
}

// Every product in the order, in a row that scrolls sideways on small screens; tapping one opens the full image.
function ProductStrip({ products }: { products: { index: number; image: string; quantity: string }[] }) {
    return (
        // Phones swipe through the row (no visible scrollbar); wider screens wrap onto more rows instead.
        <div className="-mt-1 flex gap-2 overflow-x-auto px-4 pb-4 [scrollbar-width:none] sm:flex-wrap sm:overflow-visible [&::-webkit-scrollbar]:hidden">
            {products.map((p) => (
                <a key={p.index} href={p.image} target="_blank" rel="noopener noreferrer" className="relative size-16 shrink-0 overflow-hidden rounded-xl bg-[var(--store-soft)] ring-1 ring-[var(--store-line)] transition hover:ring-2 hover:ring-[#f48b28]">
                    <img src={p.image} alt={`Product ${p.index + 1}`} loading="lazy" className="h-full w-full object-cover" />
                    {p.quantity !== "1" && <span className="absolute bottom-0.5 right-0.5 rounded-full bg-black/70 px-1.5 text-[10px] font-bold text-white">×{p.quantity}</span>}
                </a>
            ))}
        </div>
    );
}

function Thumbs({ images }: { images: string[] }) {
    const first = images[0];
    return (
        <div className="relative size-16 shrink-0 overflow-hidden rounded-2xl bg-[var(--store-soft)] ring-1 ring-[var(--store-line)]">
            {first ? <img src={first} alt="" loading="lazy" className="h-full w-full object-cover" /> : <ShoppingBagIcon className="m-auto mt-4 size-8 text-[var(--store-text)]" aria-hidden />}
            {images.length > 1 && <span className="absolute bottom-1 right-1 rounded-full bg-black/70 px-1.5 text-[10px] font-bold text-white">+{images.length - 1}</span>}
        </div>
    );
}

function StatusBadge({ cancelled, delivered, withCourier }: { cancelled: boolean; delivered: boolean; withCourier: boolean }) {
    const [label, cls] = cancelled
        ? ["Cancelled", "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"]
        : delivered
            ? ["Delivered", "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"]
            : withCourier
                ? ["With Aramex", "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300"]
                : ["In transit", "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"];
    return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${cls}`}>{label}</span>;
}

// While Aramex has the parcel: track it on their site, call the nearest office, and where to find the tracking number.
function CourierPanel({ handedOver, receipt, trackingNumber }: { handedOver: Date | null; receipt?: string; trackingNumber?: string }) {
    const [open, setOpen] = useState<"" | "contacts" | "number">("");
    const toggle = (panel: "contacts" | "number") => setOpen((cur) => (cur === panel ? "" : panel));
    const btn = "inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-bold transition active:scale-[.98]";
    return (
        <section className="rounded-xl border border-sky-200 bg-sky-50 p-3 sm:p-4 dark:border-sky-900/60 dark:bg-sky-950/30">
            <div className="flex items-start gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[#e30613] text-white shadow-sm"><TruckIcon className="size-5" aria-hidden /></span>
                <div className="min-w-0">
                    <p className="text-sm font-bold">Your parcel is with Aramex courier</p>
                    <p className="mt-0.5 text-xs leading-relaxed text-[var(--store-text)]">
                        We handed it to Aramex Nepal{handedOver ? ` on ${formatDay(handedOver)}` : ""}. They usually deliver in 12-15 days and may call you before they come.
                    </p>
                </div>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">
                <a href={ARAMEX_TRACK_URL} target="_blank" rel="noopener noreferrer" className={`${btn} bg-[#e30613] text-white hover:bg-[#c10510]`}>
                    Track on Aramex <ArrowTopRightOnSquareIcon className="size-4" aria-hidden />
                </a>
                <button type="button" onClick={() => toggle("contacts")} aria-expanded={open === "contacts"} className={`${btn} bg-[var(--store-paper)] ring-1 ring-[var(--store-line)] hover:ring-sky-400`}>
                    <PhoneIcon className="size-4" aria-hidden /> Courier contacts <ChevronDownIcon className={`size-3.5 transition ${open === "contacts" ? "rotate-180" : ""}`} aria-hidden />
                </button>
                <button type="button" onClick={() => toggle("number")} aria-expanded={open === "number"} className={`${btn} bg-[var(--store-paper)] ring-1 ring-[var(--store-line)] hover:ring-sky-400`}>
                    <QuestionMarkCircleIcon className="size-4 shrink-0" aria-hidden /> Tracking number <ChevronDownIcon className={`size-3.5 transition ${open === "number" ? "rotate-180" : ""}`} aria-hidden />
                </button>
            </div>

            {open === "contacts" && (
                <ul className="mt-3 divide-y divide-[var(--store-line)] rounded-xl border border-[var(--store-line)] bg-[var(--store-paper)]">
                    {ARAMEX_OFFICES.map((o) => (
                        <li key={o.place} className="flex items-center gap-3 px-3 py-2.5">
                            <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold">{o.place}</p>
                                <p className="text-xs text-[var(--store-text)]">{o.area}</p>
                                <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-[var(--store-text)]/80"><ClockIcon className="size-3.5" aria-hidden />{o.hours}</p>
                            </div>
                            <a href={`tel:${o.tel}`} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700">
                                <PhoneIcon className="size-3.5" aria-hidden />{o.phone}
                            </a>
                        </li>
                    ))}
                </ul>
            )}

            {open === "number" && receipt && (
                <div className="mt-3 rounded-xl border border-[var(--store-line)] bg-[var(--store-paper)] p-3">
                    {trackingNumber
                        ? <p className="text-sm">Your tracking number: <strong className="select-all font-bold tracking-wide">{trackingNumber}</strong></p>
                        : <p className="text-xs leading-relaxed text-[var(--store-text)]">Your tracking number is the number printed <strong className="text-[var(--store-ink)]">under the barcode</strong> on your receipt below.</p>}
                    <a href={receipt} target="_blank" rel="noopener noreferrer" className="mx-auto mt-3 block max-w-[260px] overflow-hidden rounded-lg ring-1 ring-[var(--store-line)]">
                        <img src={receipt} alt="Your courier receipt" loading="lazy" className="h-auto w-full bg-white" />
                    </a>
                </div>
            )}
            {open === "number" && !receipt && (
                <div className="mt-3 rounded-xl border border-[var(--store-line)] bg-[var(--store-paper)] p-3">
                    <p className="text-xs leading-relaxed text-[var(--store-text)]">
                        We send you a photo of your Aramex receipt on <strong className="text-[var(--store-ink)]">WhatsApp</strong>. Your tracking number is the number printed <strong className="text-[var(--store-ink)]">under the barcode</strong> on it. Enter that number on the Aramex tracking page.
                    </p>
                    <p className="mt-1.5 text-xs font-semibold text-[var(--store-ink)]">Didn&apos;t get the receipt? Ask us on WhatsApp and we&apos;ll send it.</p>
                    <a href={ARAMEX_LABEL_IMAGE} target="_blank" rel="noopener noreferrer" className="mx-auto mt-3 block max-w-[260px] overflow-hidden rounded-lg ring-1 ring-[var(--store-line)]">
                        <img src={ARAMEX_LABEL_IMAGE} alt="Example Aramex receipt showing where the tracking number is, under the barcode" loading="lazy" className="h-auto w-full bg-white" />
                    </a>
                    <div className="mt-3 flex justify-center"><WhatsAppLink className="!min-h-0 !py-2 !text-xs">Ask for my receipt on WhatsApp</WhatsAppLink></div>
                </div>
            )}
        </section>
    );
}

function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
    return <div className={`rounded-3xl border border-[var(--store-line)] bg-[var(--store-paper)] p-6 shadow-sm ${className}`}>{children}</div>;
}

function SectionTitle({ children }: { children: React.ReactNode }) {
    return <h2 className="px-1 pt-2 text-xs font-bold uppercase tracking-[.14em] text-[var(--store-text)]">{children}</h2>;
}

function LoadingCards() {
    return (
        <div className="space-y-4" aria-busy="true" aria-label="Loading your orders">
            {[0, 1].map((i) => (
                <div key={i} className="animate-pulse rounded-3xl border border-[var(--store-line)] bg-[var(--store-paper)] p-5">
                    <div className="flex gap-4">
                        <div className="size-16 rounded-2xl bg-[var(--store-soft)]" />
                        <div className="flex-1 space-y-2 pt-1"><div className="h-3 w-1/3 rounded bg-[var(--store-soft)]" /><div className="h-3 w-2/3 rounded bg-[var(--store-soft)]" /><div className="h-3 w-1/2 rounded bg-[var(--store-soft)]" /></div>
                    </div>
                    <div className="mt-5 h-16 rounded-2xl bg-[var(--store-soft)]" />
                </div>
            ))}
        </div>
    );
}

function HowItWorks() {
    const steps = [
        { icon: "🛍️", title: "Ordered in India", text: "We buy from the store and the seller ships it." },
        { icon: "🛃", title: "Raxaul → Birgunj", text: "Your parcel crosses the border at our hub." },
        { icon: "🏠", title: "At your door", text: "Delivered to your address anywhere in Nepal." },
    ];
    return (
        <Panel>
            <p className="text-sm font-semibold">How your parcel travels</p>
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
                {steps.map((s, i) => (
                    <div key={s.title} className="flex gap-3 rounded-2xl bg-[var(--store-soft)] p-4 sm:flex-col">
                        <span className="text-2xl" aria-hidden>{s.icon}</span>
                        <div>
                            <p className="text-sm font-semibold"><span className="text-[var(--store-text)]">{i + 1}.</span> {s.title}</p>
                            <p className="mt-0.5 text-xs leading-relaxed text-[var(--store-text)]">{s.text}</p>
                        </div>
                    </div>
                ))}
            </div>
        </Panel>
    );
}
