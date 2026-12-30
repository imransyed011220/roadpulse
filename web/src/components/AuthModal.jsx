import { useState } from "react";
import { Loader2, Lock, ShieldCheck, User, X } from "lucide-react";
import { loginUser, registerUser, storeAuth } from "../api/client";

export default function AuthModal({ open, onClose, onAuthSuccess }) {
  const [mode, setMode] = useState("login"); // "login" | "register"
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("user");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const res =
        mode === "register"
          ? await registerUser({
              name: name.trim(),
              email: email.trim(),
              password,
              role,
            })
          : await loginUser({ email: email.trim(), password });

      if (res?.access_token && res?.user) {
        storeAuth(res.access_token, res.user);
        onAuthSuccess?.(res.user);
        onClose?.();
      } else {
        setError("Unexpected response from server.");
      }
    } catch (err) {
      setError(
        err?.response?.data?.detail ||
          err?.message ||
          "Authentication failed. Check your credentials."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-bold text-white">
              {mode === "login" ? "Sign In to RoadPulse" : "Create Account"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Toggle */}
        <div className="px-5 pt-4">
          <div className="grid grid-cols-2 rounded-xl border border-slate-800 bg-slate-950 p-1">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
              }}
              className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                mode === "login"
                  ? "bg-sky-500 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setError(null);
              }}
              className={`rounded-lg py-1.5 text-xs font-semibold transition ${
                mode === "register"
                  ? "bg-sky-500 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Register
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5 p-5 text-xs">
          {mode === "register" && (
            <div>
              <label className="mb-1 block font-semibold text-slate-300">
                Full Name
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Priya Sharma"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block font-semibold text-slate-300">
              Email Address
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="authority@roadpulse.gov"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label className="mb-1 block font-semibold text-slate-300">
              Password
            </label>
            <input
              type="password"
              required
              minLength={mode === "register" ? 6 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-sky-500"
            />
          </div>

          {mode === "register" && (
            <div>
              <label className="mb-1.5 block font-semibold text-slate-300">
                Account Role
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setRole("user")}
                  className={`flex items-center gap-2 rounded-xl border p-2.5 text-left transition ${
                    role === "user"
                      ? "border-sky-500 bg-sky-500/15 text-sky-200"
                      : "border-slate-700 bg-slate-950 text-slate-400 hover:border-slate-600"
                  }`}
                >
                  <User className="h-4 w-4 shrink-0" />
                  <div>
                    <div className="font-bold">Citizen / Driver</div>
                    <div className="text-[10px] opacity-80">user</div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setRole("authority")}
                  className={`flex items-center gap-2 rounded-xl border p-2.5 text-left transition ${
                    role === "authority"
                      ? "border-emerald-500 bg-emerald-500/15 text-emerald-200"
                      : "border-slate-700 bg-slate-950 text-slate-400 hover:border-slate-600"
                  }`}
                >
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  <div>
                    <div className="font-bold">Transport Auth.</div>
                    <div className="text-[10px] opacity-80">authority</div>
                  </div>
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-red-500/40 bg-red-950/50 px-3 py-2 text-[11px] text-red-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 py-2.5 text-xs font-bold text-white shadow transition hover:bg-sky-400 disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {mode === "login" ? "Sign In" : "Create Account"}
          </button>

          <p className="text-center text-[10px] text-slate-500">
            All map, journey, and priority views remain readable without login.
            Sign in as <span className="text-emerald-400">Authority</span> to
            highlight maintenance workflow actions.
          </p>
        </form>
      </div>
    </div>
  );
}
